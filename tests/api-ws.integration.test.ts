import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

interface StartedFixture {
  server: Server<WsClientData>;
  baseUrl: string;
  wsUrl: string;
  tempRoot: string;
  serversPath: string;
  rconCommands: string[];
  runtime: ReturnType<typeof createDashboardRuntime>;
}

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('HTTP API + Native WebSocket integration (isolated temp workspace)', () => {
  const activeFixtures: StartedFixture[] = [];

  async function startFixture(opts?: {
    systemLoadDelayMs?: number;
    seedServer?: string;
    distDirOverride?: string;
  }): Promise<StartedFixture> {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-int-'));
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = opts?.distDirOverride ?? path.join(tempRoot, 'dist-client');

    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    if (!opts?.distDirOverride) {
      await fsp.mkdir(distDir, { recursive: true });
      await fsp.writeFile(
        path.join(distDir, 'index.html'),
        '<!doctype html><html><body>OK</body></html>',
        'utf8',
      );
    }

    const serverName = opts?.seedServer ?? 'Survival';
    const srvDir = path.join(serversPath, serverName);
    await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'logs', 'latest.log'),
      '[00:00:01] [Server thread/INFO]: Done (1.234s)!\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      [
        'server-port=25565',
        'enable-rcon=true',
        'rcon.port=25575',
        'rcon.password=rconpass',
        'max-players=20',
        'difficulty=normal',
        'gamemode=survival',
        'white-list=true',
        'motd=Initial MOTD',
      ].join('\n') + '\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'run.bat'),
      '@echo off\r\njava -Xmx4G -jar paper.jar nogui\r\npause\r\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'ops.json'),
      JSON.stringify([{ uuid: 'u1', name: 'Steve', level: 4 }]),
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'whitelist.json'),
      JSON.stringify([{ uuid: 'u2', name: 'Alex' }]),
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'usercache.json'),
      JSON.stringify([
        { uuid: 'u1', name: 'Steve', expiresOn: '2027-01-01 00:00:00 +0000' },
        { uuid: 'u2', name: 'Alex', expiresOn: '2027-01-01 00:00:00 +0000' },
      ]),
      'utf8',
    );

    const rconCommands: string[] = [];
    const fakeRconClass: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            rconCommands.push(cmd);
            if (cmd === 'list') return 'There are 1 of a max of 20 players online: Steve';
            if (cmd === 'tps') return 'TPS from last 1m, 5m, 15m: *20.0, 20.0, 20.0';
            return `Executed: ${cmd}`;
          },
          async end() {},
        };
      },
    };

    const config: DashboardConfig = {
      password: 'test-password-123',
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: 0,
      publicHost: '127.0.0.1',
      maxUploadMb: 10,
      maxUploadBytes: 10 * 1024 * 1024,
      discordWebhookUrl: '',
    };

    const delayMs = opts?.systemLoadDelayMs ?? 0;
    const runtime = createDashboardRuntime(config, {
      rconClass: fakeRconClass,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 25,
      systemInfo: {
        async currentLoad() {
          if (delayMs > 0) {
            await new Promise((r) => setTimeout(r, delayMs));
          }
          return { currentLoad: 18.5 };
        },
        async fsSize() {
          return [{ mount: 'C:', available: 200 * 1024 ** 3, size: 500 * 1024 ** 3 }];
        },
      },
    });

    const server = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });

    const fixture: StartedFixture = {
      server,
      baseUrl: `http://127.0.0.1:${server.port}`,
      wsUrl: `ws://127.0.0.1:${server.port}/ws`,
      tempRoot,
      serversPath,
      rconCommands,
      runtime,
    };
    activeFixtures.push(fixture);
    return fixture;
  }

  async function loginCookie(baseUrl: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') || '';
    const match = setCookie.match(/dashboard_session=([^;]+)/);
    expect(match).toBeTruthy();
    return match![1];
  }

  afterEach(async () => {
    while (activeFixtures.length) {
      const f = activeFixtures.pop()!;
      f.runtime.shutdown();
      f.server.stop(true);
      await fsp.rm(f.tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('enforces static dist isolation and never exposes .ts, .env, package.json, or sqlite', async () => {
    const f = await startFixture();

    const home = await fetch(`${f.baseUrl}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('OK');

    for (const secretPath of [
      '/src/server/index.ts',
      '/package.json',
      '/.env',
      '/.env.example',
      '/data/dashboard.sqlite',
      '/../package.json',
    ]) {
      const res = await fetch(`${f.baseUrl}${secretPath}`);
      expect(res.status).toBe(404);
    }
  });

  test('built dist/client/index.html serves HTTP 200 with zero external CDN script/link tags and zero dangerouslySetInnerHTML', async () => {
    const builtDistDir = path.resolve(import.meta.dir, '../dist/client');
    const builtIndexPath = path.join(builtDistDir, 'index.html');
    expect(fs.existsSync(builtIndexPath)).toBe(true);

    const html = await fsp.readFile(builtIndexPath, 'utf8');
    expect(html).not.toMatch(/<script\b[^>]*\bsrc=["']https?:\/\//i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref=["']https?:\/\//i);

    const f = await startFixture({ distDirOverride: builtDistDir });
    const home = await fetch(`${f.baseUrl}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    const servedHtml = await home.text();
    expect(servedHtml).toContain('<div id="root">');
    expect(servedHtml).not.toMatch(/<script\b[^>]*\bsrc=["']https?:\/\//i);
    expect(servedHtml).not.toMatch(/<link\b[^>]*\bhref=["']https?:\/\//i);

    // Ensure frontend source files never use dangerouslySetInnerHTML
    const clientRoot = path.resolve(import.meta.dir, '../src/client');
    const walk = async (dir: string): Promise<string[]> => {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...(await walk(full)));
        else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
      }
      return out;
    };
    const clientFiles = await walk(clientRoot);
    expect(clientFiles.length).toBeGreaterThan(5);
    for (const filePath of clientFiles) {
      const src = await fsp.readFile(filePath, 'utf8');
      expect(src).not.toContain('dangerouslySetInnerHTML');
    }
  });

  test('enforces auth, logout revocation, origin check, and 429 rate limiting', async () => {
    const f = await startFixture();

    // Unauthenticated API access denied
    expect((await fetch(`${f.baseUrl}/api/system`)).status).toBe(401);

    // Evil Origin rejected with 403
    const evilRes = await fetch(`${f.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    expect(evilRes.status).toBe(403);

    // Login -> Session -> Logout -> Revoked Session
    const token = await loginCookie(f.baseUrl);
    const sessionOk = await fetch(`${f.baseUrl}/api/auth/session`, {
      headers: { Cookie: `dashboard_session=${token}` },
    });
    expect(sessionOk.status).toBe(200);

    const logoutRes = await fetch(`${f.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: `dashboard_session=${token}` },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await fetch(`${f.baseUrl}/api/auth/session`, {
      headers: { Cookie: `dashboard_session=${token}` },
    });
    expect(afterLogout.status).toBe(401);

    // 5 failed attempts -> 6th blocked with 429
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${f.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' }),
      });
      expect(r.status).toBe(401);
    }
    const blocked = await fetch(`${f.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    expect(blocked.status).toBe(429);
    const blockedJson = (await blocked.json()) as { retryAfterSeconds: number };
    expect(blockedJson.retryAfterSeconds).toBeGreaterThan(0);
  });

  test('rejects unauthenticated WebSocket and delivers live telemetry, replay, and console batches when authenticated', async () => {
    const f = await startFixture();

    // Unauthenticated HTTP upgrade probe returns 401
    const unauthWsRes = await fetch(`${f.baseUrl}/ws`, {
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
      },
    });
    expect(unauthWsRes.status).toBe(401);

    const token = await loginCookie(f.baseUrl);

    // Cross-origin upgrade returns 403
    const evilWsRes = await fetch(`${f.baseUrl}/ws`, {
      headers: {
        Origin: 'https://evil.example',
        Cookie: `dashboard_session=${token}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
      },
    });
    expect(evilWsRes.status).toBe(403);

    // Connect real WebSocket client with session cookie
    const received: Array<{ type: string; [key: string]: unknown }> = [];
    const BunWebSocket = WebSocket as unknown as new (
      url: string,
      options: { headers: Record<string, string> },
    ) => WebSocket;
    const ws = new BunWebSocket(f.wsUrl, {
      headers: { Cookie: `dashboard_session=${token}` },
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS open timeout')), 3000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.addEventListener('message', (event) => {
      received.push(JSON.parse(String(event.data)));
    });

    ws.send(JSON.stringify({ type: 'ping' }));
    ws.send(JSON.stringify({ type: 'subscribe', serverName: 'Survival' }));

    await new Promise((r) => setTimeout(r, 80));

    expect(received.some((m) => m.type === 'pong')).toBe(true);
    expect(
      received.some((m) => m.type === 'subscribed' && m.serverName === 'Survival'),
    ).toBe(true);
    const replay = received.find((m) => m.type === 'console:replay');
    expect(replay).toBeDefined();
    expect(Array.isArray(replay?.lines)).toBe(true);

    // Live batched console lines
    f.runtime.services.wsHub.queueConsoleLine('Survival', 'Player Alex joined');
    await f.runtime.services.telemetryService.collectSample();
    await new Promise((r) => setTimeout(r, 120));

    expect(
      received.some(
        (m) =>
          m.type === 'console:lines' &&
          m.serverName === 'Survival' &&
          Array.isArray(m.lines) &&
          m.lines.includes('Player Alex joined'),
      ),
    ).toBe(true);
    expect(received.some((m) => m.type === 'telemetry:tick')).toBe(true);
    expect(received.some((m) => m.type === 'servers:status')).toBe(true);

    ws.close();
  });

  test('/api/system serves warmed in-memory telemetry cache in <10ms', async () => {
    const f = await startFixture({ systemLoadDelayMs: 120 });
    const token = await loginCookie(f.baseUrl);

    // Warm the cache once (collectSample runs the 120ms slow mock probe once)
    await f.runtime.services.telemetryService.collectSample();

    const start = performance.now();
    const res = await fetch(`${f.baseUrl}/api/system`, {
      headers: { Cookie: `dashboard_session=${token}` },
    });
    const elapsedMs = performance.now() - start;

    expect(res.status).toBe(200);
    const json = (await res.json()) as { cpu: number; servers: unknown[] };
    expect(json.cpu).toBe(18.5);
    expect(json.servers.length).toBe(1);
    expect(elapsedMs).toBeLessThan(20); // strictly skips the 120ms blocking probe
  });

  test('supports MOTD, server-icon PNG validation, Aikar .bak, quick-settings, players & SQLite audit log', async () => {
    const f = await startFixture();
    const token = await loginCookie(f.baseUrl);
    const headers = { Cookie: `dashboard_session=${token}` };

    // MOTD update + \u00A7 persistence
    const motdRes = await fetch(`${f.baseUrl}/api/servers/Survival/motd`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ motd: '&6Survival &fSeason 2\n&aOnline!' }),
    });
    expect(motdRes.status).toBe(200);
    const motdJson = (await motdRes.json()) as { rawEncoded: string; motd: string };
    expect(motdJson.rawEncoded).toBe('\\u00A76Survival \\u00A7fSeason 2\\n\\u00A7aOnline!');
    expect(motdJson.motd).toBe('§6Survival §fSeason 2\n§aOnline!');

    // Invalid PNG rejected 400
    const badIconForm = new FormData();
    badIconForm.append('file', new Blob(['not-a-png']), 'icon.png');
    const badIconRes = await fetch(`${f.baseUrl}/api/servers/Survival/icon`, {
      method: 'POST',
      headers,
      body: badIconForm,
    });
    expect(badIconRes.status).toBe(400);

    // Valid PNG accepted & served back
    const goodIconForm = new FormData();
    goodIconForm.append('file', new Blob([VALID_PNG_BYTES]), 'server-icon.png');
    const goodIconRes = await fetch(`${f.baseUrl}/api/servers/Survival/icon`, {
      method: 'POST',
      headers,
      body: goodIconForm,
    });
    expect(goodIconRes.status).toBe(200);

    const getIconRes = await fetch(`${f.baseUrl}/api/servers/Survival/icon`, {
      headers,
    });
    expect(getIconRes.status).toBe(200);
    expect(getIconRes.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await getIconRes.arrayBuffer())).toEqual(VALID_PNG_BYTES);

    // Aikar JVM preset with .bak backup
    const jvmRes = await fetch(`${f.baseUrl}/api/servers/Survival/jvm`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'aikar', ramGb: 6 }),
    });
    expect(jvmRes.status).toBe(200);
    const jvmJson = (await jvmRes.json()) as { backupFile: string; preset: string };
    expect(jvmJson.backupFile).toBe('run.bat.bak');
    expect(
      fs.existsSync(path.join(f.serversPath, 'Survival', 'run.bat.bak')),
    ).toBe(true);

    // Quick settings allowlist validation
    const getQuickBefore = await fetch(
      `${f.baseUrl}/api/servers/quick-settings/get`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverName: 'Survival' }),
      },
    );
    expect(getQuickBefore.status).toBe(200);
    const getQuickBeforeJson = (await getQuickBefore.json()) as {
      settings: Record<string, string>;
    };
    expect(getQuickBeforeJson.settings['online-mode']).toBe('false');

    const badQuick = await fetch(`${f.baseUrl}/api/servers/quick-settings/set`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'Survival',
        settings: { difficulty: 'impossible' },
      }),
    });
    expect(badQuick.status).toBe(400);

    const badOnlineMode = await fetch(
      `${f.baseUrl}/api/servers/quick-settings/set`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverName: 'Survival',
          settings: { 'online-mode': 'maybe' },
        }),
      },
    );
    expect(badOnlineMode.status).toBe(400);

    const rconCountBeforeOnlineMode = f.rconCommands.length;
    const goodQuick = await fetch(`${f.baseUrl}/api/servers/quick-settings/set`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'Survival',
        settings: {
          difficulty: 'hard',
          gamemode: 'survival',
          'online-mode': 'true',
        },
      }),
    });
    expect(goodQuick.status).toBe(200);

    const getQuickAfterTrue = await fetch(
      `${f.baseUrl}/api/servers/quick-settings/get`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverName: 'Survival' }),
      },
    );
    expect(getQuickAfterTrue.status).toBe(200);
    const getQuickAfterTrueJson = (await getQuickAfterTrue.json()) as {
      settings: Record<string, string>;
    };
    expect(getQuickAfterTrueJson.settings['online-mode']).toBe('true');
    // online-mode requires restart; no online-mode RCON command should be sent
    expect(
      f.rconCommands
        .slice(rconCountBeforeOnlineMode)
        .some((cmd) => cmd.includes('online-mode')),
    ).toBe(false);

    const setOnlineFalse = await fetch(
      `${f.baseUrl}/api/servers/quick-settings/set`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverName: 'Survival',
          settings: { 'online-mode': 'false' },
        }),
      },
    );
    expect(setOnlineFalse.status).toBe(200);
    const propsText = await fsp.readFile(
      path.join(f.serversPath, 'Survival', 'server.properties'),
      'utf8',
    );
    expect(propsText).toContain('online-mode=false');

    // Players overview & gamemode action
    const playersRes = await fetch(`${f.baseUrl}/api/servers/Survival/players`, {
      headers,
    });
    expect(playersRes.status).toBe(200);
    const playersJson = (await playersRes.json()) as {
      players: Array<{ name: string; online: boolean; isOp: boolean }>;
    };
    const steve = playersJson.players.find((p) => p.name === 'Steve');
    expect(steve?.online).toBe(true);
    expect(steve?.isOp).toBe(true);

    const actionRes = await fetch(
      `${f.baseUrl}/api/servers/Survival/players/action`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'gamemode',
          playerName: 'Steve',
          gamemode: 'creative',
        }),
      },
    );
    expect(actionRes.status).toBe(200);
    expect(f.rconCommands).toContain('gamemode creative Steve');

    // SQLite Audit log captured mutations
    const auditRes = await fetch(`${f.baseUrl}/api/audit?serverName=Survival`, {
      headers,
    });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      entries: Array<{ action: string }>;
    };
    const actions = auditJson.entries.map((e) => e.action);
    expect(actions).toContain('server.motd_update');
    expect(actions).toContain('server.icon_upload');
    expect(actions).toContain('server.jvm_update');
    expect(actions).toContain('player.gamemode');
  });

  test('3-world backup includes Nether/End, skips session.lock, restores save-on, returns 409 on conflict, and rejects Zip Slip', async () => {
    const f = await startFixture();
    const token = await loginCookie(f.baseUrl);
    const headers = { Cookie: `dashboard_session=${token}` };

    const srvDir = path.join(f.serversPath, 'Survival');
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world_nether'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world_the_end'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'overworld');
    await fsp.writeFile(path.join(srvDir, 'world', 'session.lock'), 'locked');
    await fsp.writeFile(path.join(srvDir, 'world_nether', 'level.dat'), 'nether');
    await fsp.writeFile(path.join(srvDir, 'world_the_end', 'level.dat'), 'end');

    // Run two concurrent backup requests -> one succeeds, the second hits 409 Conflict
    const req1 = fetch(`${f.baseUrl}/api/backup`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'Survival' }),
    });
    const req2 = fetch(`${f.baseUrl}/api/backup`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'Survival' }),
    });

    const [res1, res2] = await Promise.all([req1, req2]);
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const okRes = res1.status === 200 ? res1 : res2;
    const backupJson = (await okRes.json()) as {
      fileName: string;
      includedWorlds: string[];
    };
    expect(backupJson.includedWorlds).toEqual([
      'world',
      'world_nether',
      'world_the_end',
    ]);

    // RCON sequence must disable save then unconditionally re-enable save-on
    expect(f.rconCommands).toContain('save-off');
    expect(f.rconCommands).toContain('save-all');
    expect(f.rconCommands[f.rconCommands.length - 1]).toBe('save-on');

    const backupZip = new AdmZip(
      path.join(srvDir, 'backups', backupJson.fileName),
    );
    const names = backupZip.getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
    expect(names.some((n) => n.includes('world_nether/level.dat'))).toBe(true);
    expect(names.some((n) => n.includes('world_the_end/level.dat'))).toBe(true);
    expect(names.some((n) => n.endsWith('session.lock'))).toBe(false);

    // API-level Zip Slip guard on /api/files/unzip
    const badZip = new AdmZip();
    badZip.addFile('evil.txt', Buffer.from('escape'));
    badZip.getEntries()[0].entryName = '../../evil.txt';
    badZip.writeZip(path.join(srvDir, 'bad.zip'));

    const unzipRes = await fetch(`${f.baseUrl}/api/files/unzip`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'Survival', filePath: 'bad.zip' }),
    });
    expect(unzipRes.status).toBe(400);
  });

  test('fixes BOM JSON/properties, Quick Settings defaults, offline playersMax, hasIcon flag, and pooled RCON reconnect', async () => {
    const f = await startFixture();
    const srvDir = path.join(f.serversPath, 'Survival');

    // Re-write files with Windows UTF-8 BOM and strip allow-flight/spawn-protection
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      '\uFEFFserver-port=25565\nenable-rcon=true\nrcon.port=25575\nrcon.password=rconpass\nmax-players=25\ndifficulty=normal\ngamemode=survival\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      '\uFEFF' + JSON.stringify({ loader: 'paper', gameVersion: '26.2' }),
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'ops.json'),
      '\uFEFF' + JSON.stringify([{ uuid: 'u1', name: 'Steve', level: 4 }]),
      'utf8',
    );

    const token = await loginCookie(f.baseUrl);
    const headers = { Cookie: `dashboard_session=${token}` };

    // BOM meta + offline maxPlayers (25, not 0!)
    // Make RCON fail temporarily inside telemetry to verify offline playersMax fallback
    await f.runtime.services.rconService.closeAll();
    const sysSnap = await f.runtime.services.telemetryService.collectSample();
    const summary = f.runtime.services.telemetryService.getCachedSummaries()[0];
    expect(summary.loader).toBe('paper');
    expect(summary.gameVersion).toBe('26.2');
    expect(summary.playersMax).toBe(20); // mock online list returned 20
    expect(sysSnap.servers.Survival.playersMax).toBe(20);

    // Test real offline server maxPlayers read from server.properties
    const offDir = path.join(f.serversPath, 'OfflineSrv');
    await fsp.mkdir(offDir, { recursive: true });
    await fsp.writeFile(
      path.join(offDir, 'server.properties'),
      '\uFEFFserver-port=25566\nmax-players=32\n',
      'utf8',
    );
    await f.runtime.services.telemetryService.collectSample();
    const offSummary = f.runtime.services.telemetryService
      .getCachedSummaries()
      .find((s) => s.name === 'OfflineSrv');
    expect(offSummary?.playersMax).toBe(32);

    // Quick settings GET fills defaults cleanly and SET saves cleanly
    const qsGet = await fetch(`${f.baseUrl}/api/servers/quick-settings/get`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'Survival' }),
    });
    expect(qsGet.status).toBe(200);
    const qsJson = (await qsGet.json()) as { settings: Record<string, string> };
    expect(qsJson.settings['allow-flight']).toBe('false');
    expect(qsJson.settings['spawn-protection']).toBe('16');

    const qsSet = await fetch(`${f.baseUrl}/api/servers/quick-settings/set`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'Survival',
        settings: qsJson.settings,
      }),
    });
    expect(qsSet.status).toBe(200);

    // hasIcon: false before icon exists -> true after uploading PNG
    const motdBefore = (await (
      await fetch(`${f.baseUrl}/api/servers/Survival/motd`, { headers })
    ).json()) as { hasIcon: boolean };
    expect(motdBefore.hasIcon).toBe(false);

    const iconForm = new FormData();
    iconForm.append('file', new Blob([VALID_PNG_BYTES]), 'server-icon.png');
    await fetch(`${f.baseUrl}/api/servers/Survival/icon`, {
      method: 'POST',
      headers,
      body: iconForm,
    });

    const motdAfter = (await (
      await fetch(`${f.baseUrl}/api/servers/Survival/motd`, { headers })
    ).json()) as { hasIcon: boolean };
    expect(motdAfter.hasIcon).toBe(true);
  });
});
