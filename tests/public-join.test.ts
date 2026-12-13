import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('Feature 1: Public Join Page (No-Login Share Link)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-pubjoin-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('SQLite migrates legacy server_network_config backward-compatibly and defaults publicJoinEnabled to false', async () => {
    const { dataDir } = await makeTempWorkspace();
    const dbPath = path.join(dataDir, 'legacy-join.sqlite');

    const rawSql = new Database(dbPath);
    rawSql.exec(`
      CREATE TABLE server_network_config (
        server_name TEXT PRIMARY KEY,
        public_address TEXT NOT NULL DEFAULT '',
        welcome_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      INSERT INTO server_network_config (server_name, public_address, welcome_note, updated_at)
      VALUES ('OldServer', 'play.old.example:25565', 'Welcome!', '2026-01-01T00:00:00Z');
    `);
    rawSql.close();

    const db = new DashboardDatabase(dbPath);
    cleanups.push(() => db.close());

    const cfg = db.getServerNetworkConfig('OldServer');
    expect(cfg.publicAddress).toBe('play.old.example:25565');
    expect(cfg.welcomeNote).toBe('Welcome!');
    expect(cfg.publicJoinEnabled).toBe(false);
    expect(cfg.publicJoinToken).toBe('');
    expect(cfg.publicJoinAllowModpack).toBe(true);
    expect(db.getServerNetworkConfigByPublicToken('anything-token-123')).toBeNull();

    const enabledCfg = db.upsertServerNetworkConfig('OldServer', {
      publicJoinEnabled: true,
    });
    expect(enabledCfg.publicJoinEnabled).toBe(true);
    expect(enabledCfg.publicJoinToken.length).toBeGreaterThanOrEqual(16);

    const byToken = db.getServerNetworkConfigByPublicToken(enabledCfg.publicJoinToken);
    expect(byToken?.serverName).toBe('OldServer');
  });

  test('Public join routes enforce 404 when disabled, expose only safe fields, strip configs from .mrpack, invalidate regenerated tokens, and enforce RBAC', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'FriendsSMP');
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'config'), { recursive: true });

    const rconSecret = 'SUPER_SECRET_RCON_PASS_999';
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      [
        'server-port=25569',
        'max-players=30',
        'motd=§aWelcome §bFriends',
        'enable-rcon=true',
        `rcon.password=${rconSecret}`,
      ].join('\n') + '\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'fabric', gameVersion: '1.21.1' }),
      'utf8',
    );
    await fsp.writeFile(path.join(srvDir, 'server-icon.png'), VALID_PNG_BYTES);
    await fsp.writeFile(
      path.join(srvDir, 'mods', 'sodium-fabric.jar'),
      Buffer.from('fake-mod-jar'),
    );
    await fsp.writeFile(
      path.join(srvDir, 'config', 'secret-token.toml'),
      'api_secret = "DO_NOT_LEAK_CONFIG"\n',
      'utf8',
    );

    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'owner-pubjoin-password',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      curseforgeApiKey: '',
      publicHost: 'friends.example.com',
      allowedOrigins: [],
      maxUploadMb: 50,
      maxUploadBytes: 50 * 1024 * 1024,
    };

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const httpServer: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      runtime.shutdown();
      httpServer.stop(true);
    });

    const baseUrl = `http://127.0.0.1:${httpServer.port}`;
    async function login(body: { username?: string; password: string }) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return r.headers.get('set-cookie')?.split(';')[0] ?? '';
    }

    const ownerHeaders = {
      'Content-Type': 'application/json',
      Cookie: await login({ password: 'owner-pubjoin-password' }),
    };

    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'viewer1',
        role: 'viewer',
        password: 'viewerpassword11',
      }),
    });
    const viewerHeaders = {
      'Content-Type': 'application/json',
      Cookie: await login({ username: 'viewer1', password: 'viewerpassword11' }),
    };

    // Invalid / disabled token -> 404 with uniform message
    const badFormatRes = await fetch(`${baseUrl}/api/public/join/short`);
    expect(badFormatRes.status).toBe(404);
    const badFormatJson = (await badFormatRes.json()) as { error: string };
    expect(badFormatJson.error).toBe('ไม่พบหน้าชวนเพื่อนนี้');

    const unknownRes = await fetch(`${baseUrl}/api/public/join/nonexistent_token_12345`);
    expect(unknownRes.status).toBe(404);
    const unknownJson = (await unknownRes.json()) as { error: string };
    expect(unknownJson.error).toBe('ไม่พบหน้าชวนเพื่อนนี้');

    // RBAC: viewer cannot enable public join
    const viewerPut = await fetch(
      `${baseUrl}/api/servers/FriendsSMP/network/share-config`,
      {
        method: 'PUT',
        headers: viewerHeaders,
        body: JSON.stringify({ publicJoinEnabled: true }),
      },
    );
    expect(viewerPut.status).toBe(403);

    // Owner enables public join -> token generated automatically
    const enableRes = await fetch(
      `${baseUrl}/api/servers/FriendsSMP/network/share-config`,
      {
        method: 'PUT',
        headers: ownerHeaders,
        body: JSON.stringify({
          publicAddress: 'smp.play.example:25569',
          welcomeNote: 'เปิด 19:00-23:00',
          publicJoinEnabled: true,
          publicJoinAllowModpack: true,
        }),
      },
    );
    expect(enableRes.status).toBe(200);
    const enableJson = (await enableRes.json()) as {
      shareConfig: {
        publicJoinEnabled: boolean;
        publicJoinToken: string;
        publicJoinAllowModpack: boolean;
      };
    };
    const token1 = enableJson.shareConfig.publicJoinToken;
    expect(enableJson.shareConfig.publicJoinEnabled).toBe(true);
    expect(token1).toMatch(/^[A-Za-z0-9_-]{12,64}$/);

    // Unauthenticated GET /api/public/join/:token
    const infoRes = await fetch(`${baseUrl}/api/public/join/${token1}`);
    expect(infoRes.status).toBe(200);
    const infoRaw = await infoRes.text();
    expect(infoRaw).not.toContain(rconSecret);
    expect(infoRaw).not.toContain(serversDir);
    expect(infoRaw).not.toContain('cpu');
    expect(infoRaw).not.toContain('ramUsedGb');

    const infoJson = JSON.parse(infoRaw) as {
      serverName: string;
      loader: string;
      gameVersion: string;
      motd: string;
      connectAddress: string;
      welcomeNote: string;
      hasIcon: boolean;
      modpackAvailable: boolean;
      clientModCount: number;
      mods: Array<{ title: string; versionNumber: string | null; provider: string }>;
    };
    expect(infoJson.serverName).toBe('FriendsSMP');
    expect(infoJson.loader).toBe('fabric');
    expect(infoJson.gameVersion).toBe('1.21.1');
    expect(infoJson.motd).toBe('Welcome Friends');
    expect(infoJson.connectAddress).toBe('smp.play.example:25569');
    expect(infoJson.welcomeNote).toBe('เปิด 19:00-23:00');
    expect(infoJson.hasIcon).toBe(true);
    expect(infoJson.modpackAvailable).toBe(true);
    expect(infoJson.clientModCount).toBe(1);
    expect(infoJson.mods[0]?.title).toBe('sodium-fabric');

    // Icon endpoint
    const iconRes = await fetch(`${baseUrl}/api/public/join/${token1}/icon`);
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get('content-type')).toBe('image/png');
    expect(iconRes.headers.get('cache-control')).toContain('max-age=60');
    const iconBytes = Buffer.from(await iconRes.arrayBuffer());
    expect(iconBytes.equals(VALID_PNG_BYTES)).toBe(true);

    // Modpack download MUST exclude overrides/config/
    const packRes = await fetch(`${baseUrl}/api/public/join/${token1}/modpack`);
    expect(packRes.status).toBe(200);
    expect(packRes.headers.get('content-disposition')).toContain('.mrpack');
    const packZip = new AdmZip(Buffer.from(await packRes.arrayBuffer()));
    const entryNames = packZip.getEntries().map((e) => e.entryName);
    expect(entryNames).toContain('modrinth.index.json');
    expect(entryNames).toContain('overrides/mods/sodium-fabric.jar');
    expect(entryNames.some((n) => n.startsWith('overrides/config/'))).toBe(false);

    // Disabling allowModpack hides modpack & returns 404 on /modpack
    const disablePackRes = await fetch(
      `${baseUrl}/api/servers/FriendsSMP/network/share-config`,
      {
        method: 'PUT',
        headers: ownerHeaders,
        body: JSON.stringify({ publicJoinAllowModpack: false }),
      },
    );
    expect(disablePackRes.status).toBe(200);
    const infoNoPack = (await (
      await fetch(`${baseUrl}/api/public/join/${token1}`)
    ).json()) as { modpackAvailable: boolean };
    expect(infoNoPack.modpackAvailable).toBe(false);
    expect((await fetch(`${baseUrl}/api/public/join/${token1}/modpack`)).status).toBe(404);

    // Regenerating token invalidates token1 immediately
    const regenRes = await fetch(
      `${baseUrl}/api/servers/FriendsSMP/network/share-config`,
      {
        method: 'PUT',
        headers: ownerHeaders,
        body: JSON.stringify({
          regeneratePublicToken: true,
          publicJoinAllowModpack: true,
        }),
      },
    );
    expect(regenRes.status).toBe(200);
    const regenJson = (await regenRes.json()) as {
      shareConfig: { publicJoinToken: string };
    };
    const token2 = regenJson.shareConfig.publicJoinToken;
    expect(token2).not.toBe(token1);
    expect((await fetch(`${baseUrl}/api/public/join/${token1}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/public/join/${token1}/icon`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/public/join/${token1}/modpack`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/public/join/${token2}`)).status).toBe(200);

    // Turning off publicJoinEnabled makes token2 return 404
    await fetch(`${baseUrl}/api/servers/FriendsSMP/network/share-config`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ publicJoinEnabled: false }),
    });
    expect((await fetch(`${baseUrl}/api/public/join/${token2}`)).status).toBe(404);
  });
});
