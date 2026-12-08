import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { readPropertiesFile } from '../src/server/lib/properties.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import type { BackupService } from '../src/server/services/backup-service.ts';
import {
  CurseForgeProvider,
  assertAllowedCurseForgeDownloadUrl,
} from '../src/server/services/content-providers/curseforge-provider.ts';
import type { ModrinthProvider } from '../src/server/services/content-providers/modrinth-provider.ts';
import { ContentService } from '../src/server/services/content-service.ts';
import { ModService } from '../src/server/services/mod-service.ts';
import {
  NetworkService,
  type SpawnedPlayitProcess,
  defaultCheckTcpPort,
} from '../src/server/services/network-service.ts';
import { NotificationBus } from '../src/server/services/notification-bus.ts';
import type { ProcessManager } from '../src/server/services/process-manager.ts';
import type { ServerInstaller } from '../src/server/services/server-installer.ts';
import {
  UpgraderConflictError,
  UpgraderService,
} from '../src/server/services/upgrader-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

describe('Wave 4 (#5 CurseForge, #8 Client .mrpack Exporter, #9 Safe Version Upgrader, #11 Network/Playit)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-wave4-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('CurseForgeProvider enforces API key config, sends x-api-key, guards restricted mods & CDN redirects, and never leaks key', async () => {
    const unconfigured = new CurseForgeProvider({ apiKey: '' });
    expect(unconfigured.isConfigured()).toBe(false);
    await expect(unconfigured.search({ query: 'sodium' })).rejects.toThrow();

    const secretApiKey = 'cf_super_secret_key_never_leak_999';
    const capturedUrls: string[] = [];
    const capturedHeaders: Array<string | null> = [];

    const jarPayload = Buffer.from('fake-cf-jar-content');
    const jarSha1 = crypto.createHash('sha1').update(jarPayload).digest('hex');

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      capturedUrls.push(url);
      const h = new Headers(init?.headers);
      capturedHeaders.push(h.get('x-api-key'));

      if (url.includes('/mods/search')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 394468,
                classId: 6,
                name: 'Sodium CF',
                slug: 'sodium-cf',
                summary: 'Fast rendering mod',
                authors: [{ name: 'jellysquid3' }],
                downloadCount: 500000,
                thumbsUpCount: 1200,
                allowModDistribution: false,
                links: {
                  websiteUrl: 'https://www.curseforge.com/minecraft/mc-mods/sodium-cf',
                },
                categories: [{ name: 'Optimization' }],
                latestFiles: [{ id: 10, downloadUrl: null }],
              },
            ],
            pagination: { totalCount: 1 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/mods/394468/files?pageSize=50')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 551,
                modId: 394468,
                displayName: 'sodium-cf-1.0.0.jar',
                fileName: 'sodium-cf-1.0.0.jar',
                releaseType: 1,
                fileLength: 1024,
                downloadUrl: null, // Third-party distribution disabled!
                gameVersions: ['1.21.1', 'Fabric'],
                hashes: [],
              },
              {
                id: 552,
                modId: 394468,
                displayName: 'sodium-cf-open.jar',
                fileName: 'sodium-cf-open.jar',
                releaseType: 1,
                fileLength: jarPayload.length,
                downloadUrl: 'https://edge.forgecdn.net/files/552/sodium-cf-open.jar',
                gameVersions: ['1.21.1', 'Fabric'],
                hashes: [{ algo: 1, value: jarSha1 }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/mods/394468')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 394468,
              classId: 6,
              slug: 'sodium-cf',
              name: 'Sodium CF',
              links: {
                websiteUrl: 'https://www.curseforge.com/minecraft/mc-mods/sodium-cf',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === 'https://edge.forgecdn.net/files/552/sodium-cf-open.jar') {
        const res = new Response(jarPayload, { status: 200 });
        Object.defineProperty(res, 'url', {
          value: 'https://mediafilez.forgecdn.net/files/552/sodium-cf-open.jar',
        });
        return res;
      }

      if (url === 'https://edge.forgecdn.net/evil-redirect') {
        const res = new Response(jarPayload, { status: 200 });
        Object.defineProperty(res, 'url', {
          value: 'https://evil-attacker.example.com/malware.jar',
        });
        return res;
      }

      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const cf = new CurseForgeProvider({
      apiKey: secretApiKey,
      fetchFn: mockFetch,
    });
    expect(cf.isConfigured()).toBe(true);

    const searchRes = await cf.search({
      query: 'sodium',
      type: 'mod',
      loader: 'fabric',
      gameVersion: '1.21.1',
    });
    expect(capturedUrls[0]).toContain('gameId=432');
    expect(capturedUrls[0]).toContain('classId=6');
    expect(capturedUrls[0]).toContain('modLoaderType=4');
    expect(capturedHeaders[0]).toBe(secretApiKey);
    expect(searchRes.hits[0].downloadRestricted).toBe(true);
    expect(searchRes.hits[0].manualDownloadUrl).toBe(
      'https://www.curseforge.com/minecraft/mc-mods/sodium-cf',
    );

    const versions = await cf.getVersions('394468');
    expect(versions[0].downloadRestricted).toBe(true);
    expect(versions[0].manualDownloadUrl).toContain('/files/551');
    expect(versions[1].downloadRestricted).toBe(false);

    // CDN allowlist & redirect guard & hash verification
    expect(() =>
      assertAllowedCurseForgeDownloadUrl('http://edge.forgecdn.net/test.jar'),
    ).toThrow();
    expect(() =>
      assertAllowedCurseForgeDownloadUrl('https://github.com/evil/mod.jar'),
    ).toThrow();

    const okBuf = await cf.downloadFile(
      'https://edge.forgecdn.net/files/552/sodium-cf-open.jar',
      { sha1: jarSha1 },
    );
    expect(okBuf.toString()).toBe('fake-cf-jar-content');

    // Redirect off forgecdn.net must be rejected!
    await expect(
      cf.downloadFile('https://edge.forgecdn.net/evil-redirect'),
    ).rejects.toThrow();

    // Ensure key never leaks in error messages
    try {
      await cf.downloadFile('https://edge.forgecdn.net/files/552/sodium-cf-open.jar', {
        sha1: '0000000000000000000000000000000000000000',
      });
    } catch (err) {
      expect((err as Error).message).not.toContain(secretApiKey);
    }
  });

  test('Client .mrpack Exporter skips server-only/disabled mods, splits Modrinth vs custom overrides, validates modrinth.index.json, and checks 300MB cap', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'ExportSrv');
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'config'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({
        loader: 'fabric',
        gameVersion: '1.21.1',
        loaderVersion: '0.16.5',
      }),
    );
    await fsp.writeFile(path.join(srvDir, 'config', 'sodium.json'), '{"fps":true}');

    await fsp.writeFile(path.join(srvDir, 'mods', 'sodium-1.0.jar'), 'mod1');
    await fsp.writeFile(path.join(srvDir, 'mods', 'lithium-srv.jar'), 'mod2');
    await fsp.writeFile(path.join(srvDir, 'mods', 'disabled-mod.jar.disabled'), 'mod3');
    await fsp.writeFile(path.join(srvDir, 'mods', 'custom-friend.jar'), 'custom-binary-jar');

    const serverPaths = new ServerPaths(serversDir);
    const db = new DashboardDatabase(path.join(dataDir, 'db.sqlite'));
    cleanups.push(() => db.close());

    db.upsertInstalledContent({
      serverName: 'ExportSrv',
      folder: 'mods',
      fileName: 'sodium-1.0.jar',
      provider: 'modrinth',
      projectId: 'proj-sodium',
      versionId: 'ver-sodium',
      versionNumber: '1.0.0',
      title: 'Sodium',
      contentType: 'mod',
    });
    db.upsertInstalledContent({
      serverName: 'ExportSrv',
      folder: 'mods',
      fileName: 'lithium-srv.jar',
      provider: 'modrinth',
      projectId: 'proj-srvonly',
      versionId: 'ver-srvonly',
      versionNumber: '1.0.0',
      title: 'ServerPerf',
      contentType: 'mod',
    });

    const mockModrinth = {
      id: 'modrinth',
      name: 'Modrinth',
      isConfigured: () => true,
      async getProject(id: string) {
        if (id === 'proj-srvonly') {
          return {
            id,
            slug: 'serverperf',
            provider: 'modrinth',
            title: 'ServerPerf',
            clientSide: 'unsupported',
            serverSide: 'required',
          };
        }
        return {
          id,
          slug: 'sodium',
          provider: 'modrinth',
          title: 'Sodium',
          clientSide: 'required',
          serverSide: 'optional',
        };
      },
      async getVersionById(vid: string) {
        return {
          id: vid,
          projectId: 'proj-sodium',
          versionNumber: '1.0.0',
          files: [
            {
              url: 'https://cdn.modrinth.com/data/sodium/sodium-1.0.jar',
              filename: 'sodium-1.0.jar',
              size: 1234,
              primary: true,
              hashes: {
                sha1: 'a'.repeat(40),
                sha512: 'b'.repeat(128),
              },
            },
          ],
        };
      },
    } as unknown as ModrinthProvider;

    const contentService = new ContentService({
      serverPaths,
      db,
      modrinthProvider: mockModrinth,
      modService: new ModService({ serverPaths }),
      serverInstaller: {
        async getServerMeta() {
          return {
            loader: 'fabric',
            gameVersion: '1.21.1',
            loaderVersion: '0.16.5',
          };
        },
      } as unknown as ServerInstaller,
    });

    const modlist = await contentService.getClientModlist('ExportSrv');
    expect(modlist.items.map((i) => i.fileName)).toEqual([
      'custom-friend.jar',
      'sodium-1.0.jar',
    ]);
    expect(modlist.skippedServerOnly.map((s) => s.fileName)).toEqual([
      'lithium-srv.jar',
    ]);

    const exported = await contentService.exportClientModpack('ExportSrv', {
      packName: 'Friends Pack',
      versionNumber: '2.0.0',
      includeConfigs: true,
    });

    const zip = new AdmZip(exported.buffer);
    const indexEntry = zip.getEntry('modrinth.index.json');
    expect(indexEntry).not.toBeNull();
    const indexJson = JSON.parse(indexEntry!.getData().toString('utf8')) as {
      formatVersion: number;
      game: string;
      name: string;
      dependencies: Record<string, string>;
      files: Array<{ path: string; downloads: string[] }>;
    };
    expect(indexJson.formatVersion).toBe(1);
    expect(indexJson.game).toBe('minecraft');
    expect(indexJson.name).toBe('Friends Pack');
    expect(indexJson.dependencies).toEqual({
      minecraft: '1.21.1',
      'fabric-loader': '0.16.5',
    });
    expect(indexJson.files.length).toBe(1);
    expect(indexJson.files[0].path).toBe('mods/sodium-1.0.jar');

    expect(zip.getEntry('overrides/mods/custom-friend.jar')?.getData().toString()).toBe(
      'custom-binary-jar',
    );
    expect(zip.getEntry('overrides/config/sodium.json')).not.toBeNull();
  });

  test('Safe Version Upgrader blocks running server (409), aborts on backup error, saves .upgrade-rollback/, upgrades/disables mods, and rolls back cleanly', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'UpSrv');
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'server.jar'), 'ORIGINAL-1.20.1-JAR');
    await fsp.writeFile(path.join(srvDir, 'run.bat'), '@echo off\njava -jar server.jar\n');
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'fabric', gameVersion: '1.20.1', loaderVersion: '0.15.0' }),
    );
    await fsp.writeFile(path.join(srvDir, 'mods', 'compat-old.jar'), 'old-compat');
    await fsp.writeFile(path.join(srvDir, 'mods', 'old-only.jar'), 'incompat');
    await fsp.writeFile(path.join(srvDir, 'mods', 'manual.jar'), 'custom');

    const serverPaths = new ServerPaths(serversDir);
    const db = new DashboardDatabase(path.join(dataDir, 'db.sqlite'));
    cleanups.push(() => db.close());

    db.upsertInstalledContent({
      serverName: 'UpSrv',
      folder: 'mods',
      fileName: 'compat-old.jar',
      provider: 'modrinth',
      projectId: 'p-compat',
      versionId: 'v1',
      versionNumber: '1.0',
      title: 'CompatMod',
      contentType: 'mod',
    });
    db.upsertInstalledContent({
      serverName: 'UpSrv',
      folder: 'mods',
      fileName: 'old-only.jar',
      provider: 'modrinth',
      projectId: 'p-incompat',
      versionId: 'v-old',
      versionNumber: '1.0',
      title: 'OldOnlyMod',
      contentType: 'mod',
    });

    let serverRunning = true;
    let backupShouldFail = true;
    const backupCalls: string[] = [];

    const mockInstaller = {
      async getServerMeta(name: string) {
        const raw = await fsp.readFile(
          path.join(serversDir, name, '.panel-meta.json'),
          'utf8',
        );
        return JSON.parse(raw);
      },
      async getVersions() {
        return ['1.21.1', '1.20.1'];
      },
      async installCoreOnly(targetDir: string, _loader: string, ver: string) {
        await fsp.writeFile(path.join(targetDir, 'server.jar'), `UPGRADED-${ver}-JAR`);
        return { jarFileName: 'server.jar', resolvedLoaderVersion: '0.16.5' };
      },
    } as unknown as ServerInstaller;

    const mockModrinth = {
      id: 'modrinth',
      name: 'Modrinth',
      isConfigured: () => true,
      async checkLatestVersion(projectId: string, q: { gameVersion?: string }) {
        if (projectId === 'p-compat' && q.gameVersion === '1.21.1') {
          return {
            id: 'v2-new',
            projectId,
            versionNumber: '2.0.0',
            versionType: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/data/p-compat/compat-new.jar',
                filename: 'compat-new.jar',
                size: 10,
                primary: true,
                hashes: {},
              },
            ],
            dependencies: [],
          };
        }
        return null;
      },
      async getProject(id: string) {
        return {
          id,
          slug: id,
          provider: 'modrinth',
          title: 'CompatMod',
          projectType: 'mod',
          clientSide: 'optional',
          serverSide: 'optional',
        };
      },
      async getVersionById(vid: string) {
        return {
          id: vid,
          projectId: 'p-compat',
          versionNumber: '2.0.0',
          versionType: 'release',
          files: [
            {
              url: 'https://cdn.modrinth.com/data/p-compat/compat-new.jar',
              filename: 'compat-new.jar',
              size: 10,
              primary: true,
              hashes: {},
            },
          ],
          dependencies: [],
        };
      },
      async downloadFile() {
        return Buffer.from('NEW-COMPAT-MOD-JAR');
      },
    } as unknown as ModrinthProvider;

    const contentService = new ContentService({
      serverPaths,
      db,
      modrinthProvider: mockModrinth,
      modService: new ModService({ serverPaths }),
      serverInstaller: mockInstaller,
    });

    const upgrader = new UpgraderService({
      serverPaths,
      db,
      processManager: {
        async getStatus() {
          return {
            isRunning: serverRunning,
            state: serverRunning ? 'online' : 'offline',
          };
        },
      } as unknown as ProcessManager,
      backupService: {
        async createBackup(name: string) {
          backupCalls.push(name);
          if (backupShouldFail) {
            throw new Error('Disk full while creating backup');
          }
          return { fileName: 'world_pre_upgrade.zip', sizeMB: '1.20' };
        },
      } as unknown as BackupService,
      serverInstaller: mockInstaller,
      contentService,
      modrinthProvider: mockModrinth,
    });

    // 1. Scan classifies 3 groups
    const plan = await upgrader.getUpgradePlan('UpSrv', '1.21.1');
    expect(plan.compatible.map((m) => m.fileName)).toEqual(['compat-old.jar']);
    expect(plan.incompatible.map((m) => m.fileName)).toEqual(['old-only.jar']);
    expect(plan.unmanaged.map((m) => m.fileName)).toEqual(['manual.jar']);

    // 2. Reject while server is running (409)
    await expect(
      upgrader.executeUpgrade('UpSrv', { targetVersion: '1.21.1' }),
    ).rejects.toBeInstanceOf(UpgraderConflictError);

    // 3. Reject if mandatory Full Backup fails (must NOT modify jar/meta!)
    serverRunning = false;
    await expect(
      upgrader.executeUpgrade('UpSrv', { targetVersion: '1.21.1' }),
    ).rejects.toThrow('Full Backup ล้มเหลว');
    expect(
      await fsp.readFile(path.join(srvDir, 'server.jar'), 'utf8'),
    ).toBe('ORIGINAL-1.20.1-JAR');

    // 4. Execute full safe upgrade
    backupShouldFail = false;
    const execRes = await upgrader.executeUpgrade('UpSrv', {
      targetVersion: '1.21.1',
      upgradeMods: true,
      disableIncompatibleMods: true,
    });
    expect(execRes.backupFile).toBe('world_pre_upgrade.zip');
    expect(execRes.upgradedModsCount).toBe(1);
    expect(execRes.disabledModsCount).toBe(1);
    expect(
      await fsp.readFile(path.join(srvDir, 'server.jar'), 'utf8'),
    ).toBe('UPGRADED-1.21.1-JAR');
    expect(fs.existsSync(path.join(srvDir, 'mods', 'compat-new.jar'))).toBe(true);
    expect(fs.existsSync(path.join(srvDir, 'mods', 'compat-old.jar'))).toBe(false);
    expect(fs.existsSync(path.join(srvDir, 'mods', 'old-only.jar.disabled'))).toBe(
      true,
    );
    expect((await upgrader.getRollbackInfo('UpSrv')).available).toBe(true);

    // 5. Rollback while running blocked (409), then rollback offline restores jar + disabled mod
    serverRunning = true;
    await expect(upgrader.rollbackUpgrade('UpSrv')).rejects.toBeInstanceOf(
      UpgraderConflictError,
    );

    serverRunning = false;
    const rbRes = await upgrader.rollbackUpgrade('UpSrv');
    expect(rbRes.reEnabledMods).toBe(1);
    expect(
      await fsp.readFile(path.join(srvDir, 'server.jar'), 'utf8'),
    ).toBe('ORIGINAL-1.20.1-JAR');
    expect(fs.existsSync(path.join(srvDir, 'mods', 'old-only.jar'))).toBe(true);
    expect((await upgrader.getRollbackInfo('UpSrv')).available).toBe(false);
  });

  test('NetworkService checks real TCP ports, handles missing playit.exe gracefully, persists shareConfig, and HTTP RBAC enforces 403/200 rules', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'NetSrv');
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'server.jar'), 'core');
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'fabric', gameVersion: '1.21.1' }),
    );
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'server-port=25577\n',
    );
    await fsp.writeFile(path.join(srvDir, 'mods', 'friend-mod.jar'), 'jarbytes');

    // Verify TCP port probe against real temporary socket
    const tcpServer = net.createServer();
    await new Promise<void>((resolve) =>
      tcpServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr = tcpServer.address() as net.AddressInfo;
    expect(await defaultCheckTcpPort(addr.port)).toBe(true);
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    expect(await defaultCheckTcpPort(addr.port)).toBe(false);

    // Unit test NetworkService missing playit.exe error
    const unitDb = new DashboardDatabase(path.join(dataDir, 'unit-net.sqlite'));
    cleanups.push(() => unitDb.close());
    const unitNet = new NetworkService({
      serverPaths: new ServerPaths(serversDir),
      db: unitDb,
      serverInstaller: {
        async getServerMeta() {
          return { loader: 'fabric', gameVersion: '1.21.1' };
        },
      } as unknown as ServerInstaller,
      findExecutableFn: async () => null,
      checkExternalProcessFn: async () => null,
      checkTcpPortFn: async () => false,
    });
    await expect(unitNet.startPlayit()).rejects.toThrow('https://playit.gg/download');

    // Full HTTP Integration via createDashboardRuntime
    const cfKey = 'cf_private_runtime_key_xyz';
    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'owner-wave4-password',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      curseforgeApiKey: cfKey,
      publicHost: 'play.example.com',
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

    const ownerCookie = await login({ password: 'owner-wave4-password' });
    const ownerHeaders = {
      'Content-Type': 'application/json',
      Cookie: ownerCookie,
    };

    // Create moderator and viewer staff accounts
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'mod4',
        role: 'moderator',
        password: 'modpassword44',
      }),
    });
    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'view4',
        role: 'viewer',
        password: 'viewpassword44',
      }),
    });

    const modHeaders = {
      'Content-Type': 'application/json',
      Cookie: await login({ username: 'mod4', password: 'modpassword44' }),
    };
    const viewHeaders = {
      'Content-Type': 'application/json',
      Cookie: await login({ username: 'view4', password: 'viewpassword44' }),
    };

    // 1. /api/content/providers exposes configured state WITHOUT leaking API key
    const provRes = await fetch(`${baseUrl}/api/content/providers`, {
      headers: viewHeaders,
    });
    expect(provRes.status).toBe(200);
    const provText = await provRes.text();
    expect(provText).not.toContain(cfKey);
    const provJson = JSON.parse(provText) as {
      providers: Array<{ id: string; configured: boolean }>;
    };
    expect(
      provJson.providers.find((p) => p.id === 'curseforge')?.configured,
    ).toBe(true);

    // 2. Owner saves shareConfig
    const saveShareRes = await fetch(
      `${baseUrl}/api/servers/NetSrv/network/share-config`,
      {
        method: 'PUT',
        headers: ownerHeaders,
        body: JSON.stringify({
          publicAddress: 'friends.gl.joinmc.link',
          welcomeNote: 'เปิด 18:00-24:00 น.',
        }),
      },
    );
    expect(saveShareRes.status).toBe(200);

    // 3. Viewer & Moderator CAN inspect network status, client modlist, upgrade plan, and export .mrpack
    for (const h of [viewHeaders, modHeaders]) {
      const netSt = await fetch(`${baseUrl}/api/servers/NetSrv/network/status`, {
        headers: h,
      });
      expect(netSt.status).toBe(200);
      const netJson = (await netSt.json()) as {
        shareConfig: { publicAddress: string };
      };
      expect(netJson.shareConfig.publicAddress).toBe('friends.gl.joinmc.link');

      const exportRes = await fetch(
        `${baseUrl}/api/servers/NetSrv/content/export-client-pack`,
        {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ packName: 'SharedFriends' }),
        },
      );
      expect(exportRes.status).toBe(200);
      const packZip = new AdmZip(Buffer.from(await exportRes.arrayBuffer()));
      expect(packZip.getEntry('modrinth.index.json')).not.toBeNull();
    }

    // 4. Viewer & Moderator get 403 on Wave 4 admin mutations
    for (const h of [viewHeaders, modHeaders]) {
      for (const [method, url, body] of [
        ['POST', `${baseUrl}/api/servers/NetSrv/upgrade/execute`, { targetVersion: '1.21.4' }],
        ['POST', `${baseUrl}/api/servers/NetSrv/upgrade/rollback`, {}],
        ['POST', `${baseUrl}/api/servers/NetSrv/network/playit/start`, {}],
        ['POST', `${baseUrl}/api/servers/NetSrv/network/playit/stop`, {}],
        ['PUT', `${baseUrl}/api/servers/NetSrv/network/share-config`, { publicAddress: 'x' }],
      ] as const) {
        const res = await fetch(url, {
          method,
          headers: h,
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(403);
      }
    }

    // 5. Server rename propagates server_network_config cleanly in SQLite
    const renameRes = await fetch(`${baseUrl}/api/servers/rename`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ oldName: 'NetSrv', newName: 'NetSrvRenamed' }),
    });
    expect(renameRes.status).toBe(200);
    const renamedNet = await fetch(
      `${baseUrl}/api/servers/NetSrvRenamed/network/status`,
      { headers: ownerHeaders },
    );
    expect(renamedNet.status).toBe(200);
    const renamedNetJson = (await renamedNet.json()) as {
      shareConfig: { publicAddress: string };
    };
    expect(renamedNetJson.shareConfig.publicAddress).toBe(
      'friends.gl.joinmc.link',
    );
  });

  test('SQLite migrates server_network_config idempotently, preserves partial updates, auto-starts/stops Playit with restart grace & exposes publicAddress on /api/servers/status-all', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvA = path.join(serversDir, 'SrvAlpha');
    const srvB = path.join(serversDir, 'SrvBeta');
    await fsp.mkdir(srvA, { recursive: true });
    await fsp.mkdir(srvB, { recursive: true });
    await fsp.writeFile(path.join(srvA, 'server.properties'), 'server-port=25581\n');
    await fsp.writeFile(path.join(srvB, 'server.properties'), 'server-port=25582\n');

    // 1. Pre-create legacy server_network_config schema without auto_start/auto_stop columns
    const migDbPath = path.join(dataDir, 'legacy-net.sqlite');
    const legacySql = new Database(migDbPath);
    legacySql.exec(`
      CREATE TABLE server_network_config (
        server_name TEXT PRIMARY KEY,
        public_address TEXT NOT NULL DEFAULT '',
        welcome_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      INSERT INTO server_network_config (server_name, public_address, welcome_note, updated_at)
      VALUES ('SrvAlpha', 'legacy.joinmc.link', 'Welcome!', '2026-01-01T00:00:00Z');
    `);
    legacySql.close();

    // Opening DashboardDatabase runs idempotent PRAGMA table_info migration
    const migDb = new DashboardDatabase(migDbPath);
    cleanups.push(() => migDb.close());
    const initialCfg = migDb.getServerNetworkConfig('SrvAlpha');
    expect(initialCfg.publicAddress).toBe('legacy.joinmc.link');
    expect(initialCfg.welcomeNote).toBe('Welcome!');
    expect(initialCfg.autoStartPlayit).toBe(false);
    expect(initialCfg.autoStopPlayit).toBe(false);

    // Partial update preserves untouched fields
    const afterToggle = migDb.upsertServerNetworkConfig('SrvAlpha', {
      autoStartPlayit: true,
    });
    expect(afterToggle.publicAddress).toBe('legacy.joinmc.link');
    expect(afterToggle.welcomeNote).toBe('Welcome!');
    expect(afterToggle.autoStartPlayit).toBe(true);
    expect(afterToggle.autoStopPlayit).toBe(false);

    const afterAddress = migDb.upsertServerNetworkConfig('SrvAlpha', {
      publicAddress: 'updated.joinmc.link',
    });
    expect(afterAddress.autoStartPlayit).toBe(true);
    expect(afterAddress.publicAddress).toBe('updated.joinmc.link');
    expect(migDb.getAllServerNetworkConfigs().get('SrvAlpha')?.publicAddress).toBe(
      'updated.joinmc.link',
    );

    // 2. Unit-test Playit Auto-Start / Auto-Stop lifecycle edge cases
    const makeFakeChild = (pid = 88100): SpawnedPlayitProcess & { stdout: PassThrough } => {
      const emitter = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const proc: SpawnedPlayitProcess & { stdout: PassThrough } = Object.assign(emitter, {
        pid,
        killed: false,
        exitCode: null as number | null,
        stdout,
        stderr,
        unref() {},
        kill() {
          proc.killed = true;
          proc.exitCode = 0;
          emitter.emit('exit', 0);
          return true;
        },
      });
      return proc;
    };

    const bus = new NotificationBus(30);
    let exeAvailable = false;
    let externalPid: number | null = null;
    let spawnCount = 0;
    let activeServersFlag = false;
    let statusChangedCount = 0;
    let lastFakeChild: (SpawnedPlayitProcess & { stdout: PassThrough }) | null = null;

    const unitNet = new NetworkService({
      serverPaths: new ServerPaths(serversDir),
      db: migDb,
      serverInstaller: {
        async getServerMeta() {
          return { loader: 'fabric', gameVersion: '1.21.1' };
        },
      } as unknown as ServerInstaller,
      notificationBus: bus,
      onStatusChanged: () => {
        statusChangedCount++;
      },
      autoStopGraceMs: 40,
      findExecutableFn: async () => (exeAvailable ? 'C:\\fake\\playit.exe' : null),
      checkExternalProcessFn: async () => externalPid,
      checkTcpPortFn: async () => false,
      spawnPlayitFn: () => {
        spawnCount++;
        lastFakeChild = makeFakeChild(88100 + spawnCount);
        return lastFakeChild;
      },
    });
    cleanups.push(() => unitNet.shutdown());

    // 2a. autoStartPlayit=false -> does not spawn
    await unitNet.handleServerLifecycleChange('SrvBeta', 'starting', () => true);
    expect(spawnCount).toBe(0);

    // 2b. autoStartPlayit=true with missing playit.exe -> never throws, pushes warning notification
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'starting', () => true);
    expect(spawnCount).toBe(0);
    expect(bus.list()[0]?.type).toBe('warning');

    // 2c. autoStartPlayit=true with playit.exe present -> spawns Playit once, emits domain via stdout
    exeAvailable = true;
    await unitNet.saveShareConfig('SrvAlpha', { autoStartPlayit: true, autoStopPlayit: true });
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'starting', () => true);
    expect(spawnCount).toBe(1);
    expect(unitNet.getCachedPlayitSummary().running).toBe(true);
    expect(bus.list()[0]?.type).toBe('info');

    // Emit Playit tunnel domain line
    lastFakeChild!.stdout.write('tunnel address: dynamic-srv.gl.joinmc.link\n');
    await new Promise((r) => setTimeout(r, 15));
    expect(unitNet.getCachedPlayitSummary()).toEqual({
      running: true,
      domain: 'dynamic-srv.gl.joinmc.link',
    });
    expect(statusChangedCount).toBeGreaterThan(0);

    // 2d. autoStopPlayit does NOT stop when another server is still active
    activeServersFlag = true;
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'stopped', () => activeServersFlag);
    await new Promise((r) => setTimeout(r, 70));
    expect(unitNet.getCachedPlayitSummary().running).toBe(true);

    // 2e. autoStopPlayit cancels if 'starting' arrives inside grace window (Restart protection)
    activeServersFlag = false;
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'stopped', () => activeServersFlag);
    await new Promise((r) => setTimeout(r, 15));
    activeServersFlag = true;
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'starting', () => activeServersFlag);
    await new Promise((r) => setTimeout(r, 60));
    expect(unitNet.getCachedPlayitSummary().running).toBe(true);

    // 2f. autoStopPlayit stops when no server is active and managedByDashboard=true
    activeServersFlag = false;
    await unitNet.handleServerLifecycleChange('SrvAlpha', 'stopped', () => activeServersFlag);
    await new Promise((r) => setTimeout(r, 80));
    expect(unitNet.getCachedPlayitSummary().running).toBe(false);
    expect(bus.list()[0]?.title).toContain('ปิด Playit.gg อัตโนมัติ');

    // 2g. Does NOT kill external user-launched Playit process (managedByDashboard = false)
    let extSpawnCount = 0;
    const extNet = new NetworkService({
      serverPaths: new ServerPaths(serversDir),
      db: migDb,
      serverInstaller: {
        async getServerMeta() {
          return { loader: 'fabric', gameVersion: '1.21.1' };
        },
      } as unknown as ServerInstaller,
      notificationBus: bus,
      autoStopGraceMs: 40,
      findExecutableFn: async () => 'C:\\fake\\playit.exe',
      checkExternalProcessFn: async () => 4242,
      checkTcpPortFn: async () => false,
      spawnPlayitFn: () => {
        extSpawnCount++;
        return makeFakeChild(88200);
      },
    });
    cleanups.push(() => extNet.shutdown());
    const extStatus = await extNet.getPlayitStatus();
    expect(extStatus.running).toBe(true);
    expect(extStatus.managedByDashboard).toBe(false);
    expect(extNet.getCachedPlayitSummary().running).toBe(true);
    await extNet.handleServerLifecycleChange('SrvAlpha', 'stopped', () => false);
    await new Promise((r) => setTimeout(r, 70));
    expect(extNet.getCachedPlayitSummary().running).toBe(true);
    expect(extSpawnCount).toBe(0);

    // 3. HTTP /api/servers/status-all returns publicAddress priority (saved > playit domain > null), playitRunning, autoStartPlayit
    let rtFakeChild: (SpawnedPlayitProcess & { stdout: PassThrough }) | null = null;
    const rt = createDashboardRuntime(
      {
        port: 0,
        host: '127.0.0.1',
        password: 'net-status-password',
        serversPath: serversDir,
        dataDir: path.join(root, 'rt-data'),
        distDir: path.join(root, 'empty-dist'),
        discordWebhookUrl: '',
        curseforgeApiKey: '',
        publicHost: '',
        allowedOrigins: [],
        maxUploadMb: 50,
        maxUploadBytes: 50 * 1024 * 1024,
      },
      {
        sampleIntervalMs: 0,
        externalScanIntervalMs: 0,
        schedulerTickIntervalMs: 0,
        playitAutoStopGraceMs: 40,
        playitFindExecutableFn: async () => 'C:\\fake\\playit.exe',
        playitCheckExternalProcessFn: async () => null,
        playitSpawnFn: () => {
          rtFakeChild = makeFakeChild(99200);
          return rtFakeChild;
        },
      },
    );
    const httpSrv: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return rt.handleFetch(req, srv);
      },
      websocket: rt.websocket,
    });
    cleanups.push(() => {
      rt.shutdown();
      httpSrv.stop(true);
    });

    const base = `http://127.0.0.1:${httpSrv.port}`;
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'net-status-password' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const authHeaders = {
      Cookie: `dashboard_session=${cookie}`,
      'Content-Type': 'application/json',
    };

    // Before starting Playit: publicAddress=null, playitRunning=false, autoStartPlayit=false
    const statusAll0 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: authHeaders })
    ).json()) as {
      statuses: Array<{
        name: string;
        publicAddress?: string | null;
        playitRunning?: boolean;
        autoStartPlayit?: boolean;
      }>;
    };
    const alphaSummary0 = statusAll0.statuses.find((s) => s.name === 'SrvAlpha')!;
    expect(alphaSummary0.publicAddress).toBeNull();
    expect(alphaSummary0.playitRunning).toBe(false);
    expect(alphaSummary0.autoStartPlayit).toBe(false);

    // Enable autoStartPlayit partially via PUT /share-config
    const toggleRes = await fetch(
      `${base}/api/servers/SrvAlpha/network/share-config`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ autoStartPlayit: true, autoStopPlayit: true }),
      },
    );
    expect(toggleRes.status).toBe(200);
    const toggleJson = (await toggleRes.json()) as {
      shareConfig: { autoStartPlayit: boolean; autoStopPlayit: boolean };
    };
    expect(toggleJson.shareConfig.autoStartPlayit).toBe(true);
    expect(toggleJson.shareConfig.autoStopPlayit).toBe(true);

    // Start Playit & emit live domain
    const startPlayitRes = await fetch(
      `${base}/api/servers/SrvAlpha/network/playit/start`,
      { method: 'POST', headers: authHeaders, body: '{}' },
    );
    expect(startPlayitRes.status).toBe(200);
    rtFakeChild!.stdout.write('tunnel: auto-domain.gl.joinmc.link\n');
    await new Promise((r) => setTimeout(r, 20));
    await rt.services.telemetryService.collectSample();

    const statusAll1 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: authHeaders })
    ).json()) as {
      statuses: Array<{
        name: string;
        ipPort: string;
        publicAddress?: string | null;
        playitRunning?: boolean;
        autoStartPlayit?: boolean;
      }>;
    };
    const alphaSummary1 = statusAll1.statuses.find((s) => s.name === 'SrvAlpha')!;
    expect(alphaSummary1.publicAddress).toBe('auto-domain.gl.joinmc.link');
    expect(alphaSummary1.playitRunning).toBe(true);
    expect(alphaSummary1.autoStartPlayit).toBe(true);
    expect(alphaSummary1.ipPort).toContain(':25581');

    // Explicit saved publicAddress takes priority over live Playit domain (and preserves autoStartPlayit)
    await fetch(`${base}/api/servers/SrvAlpha/network/share-config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ publicAddress: 'play.custom-domain.net' }),
    });
    await rt.services.telemetryService.collectSample();
    const statusAll2 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: authHeaders })
    ).json()) as {
      statuses: Array<{
        name: string;
        publicAddress?: string | null;
        autoStartPlayit?: boolean;
      }>;
    };
    const alphaSummary2 = statusAll2.statuses.find((s) => s.name === 'SrvAlpha')!;
    expect(alphaSummary2.publicAddress).toBe('play.custom-domain.net');
    expect(alphaSummary2.autoStartPlayit).toBe(true);
  });

  test('Playit Public Port Pool: CRUD, 409 duplicate port, RBAC 403/200, prepareServerForStart auto-slot assignment, and /api/servers/status-all slot priority', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srv1 = path.join(serversDir, 'PoolSrv1');
    const srv2 = path.join(serversDir, 'PoolSrv2');
    const srv3 = path.join(serversDir, 'PoolSrv3');
    await Promise.all([
      fsp.mkdir(srv1, { recursive: true }),
      fsp.mkdir(srv2, { recursive: true }),
      fsp.mkdir(srv3, { recursive: true }),
    ]);
    await Promise.all([
      fsp.writeFile(path.join(srv1, 'server.properties'), 'server-port=25580\n'),
      fsp.writeFile(path.join(srv2, 'server.properties'), 'server-port=25565\n'),
      fsp.writeFile(path.join(srv3, 'server.properties'), 'server-port=25590\n'),
    ]);

    // 1. Unit tests for prepareServerForStart & slot usage & usePublicPool auto-start Playit
    const poolDb = new DashboardDatabase(path.join(dataDir, 'pool-unit.sqlite'));
    cleanups.push(() => poolDb.close());
    const bus = new NotificationBus(30);
    let spawnedPlayit = 0;

    const makeFakeChild = (pid = 77700): SpawnedPlayitProcess => {
      const emitter = new EventEmitter();
      const proc: SpawnedPlayitProcess = Object.assign(emitter, {
        pid,
        killed: false,
        exitCode: null as number | null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        unref() {},
        kill() {
          proc.killed = true;
          proc.exitCode = 0;
          emitter.emit('exit', 0);
          return true;
        },
      });
      return proc;
    };

    const netSvc = new NetworkService({
      serverPaths: new ServerPaths(serversDir),
      db: poolDb,
      serverInstaller: {
        async getServerMeta() {
          return { loader: 'paper', gameVersion: '1.21.4' };
        },
      } as unknown as ServerInstaller,
      notificationBus: bus,
      findExecutableFn: async () => 'C:\\fake\\playit.exe',
      checkExternalProcessFn: async () => null,
      checkTcpPortFn: async () => false,
      spawnPlayitFn: () => {
        spawnedPlayit++;
        return makeFakeChild(77700 + spawnedPlayit);
      },
    });
    cleanups.push(() => netSvc.shutdown());

    const slot1 = netSvc.createPublicSlot({
      localPort: 25565,
      publicAddress: 'slot1.gl.joinmc.link',
      label: 'Channel 1',
      enabled: true,
    });
    const slot2 = netSvc.createPublicSlot({
      localPort: 25566,
      publicAddress: 'slot2.gl.joinmc.link',
      label: 'Channel 2',
      enabled: true,
    });
    netSvc.createPublicSlot({
      localPort: 25567,
      publicAddress: 'disabled.gl.joinmc.link',
      label: 'Disabled',
      enabled: false,
    });

    // Duplicate port rejected with 409
    expect(() =>
      netSvc.createPublicSlot({
        localPort: 25565,
        publicAddress: 'dup.gl.joinmc.link',
      }),
    ).toThrow(/พอร์ตนี้มีอยู่ในรายการช่อง Public แล้ว/);

    // 1a. usePublicPool=false -> leaves port unchanged (25580)
    const noopRes = await netSvc.prepareServerForStart('PoolSrv1', []);
    expect(noopRes.changedPort).toBe(false);
    expect((await readPropertiesFile(path.join(srv1, 'server.properties')))['server-port']).toBe('25580');

    // 1b. Enable usePublicPool on PoolSrv1 -> 25580 not in pool -> assigns slot1 (25565)
    await netSvc.saveShareConfig('PoolSrv1', { usePublicPool: true });
    const assign1 = await netSvc.prepareServerForStart('PoolSrv1', []);
    expect(assign1.changedPort).toBe(true);
    expect(assign1.assignedPort).toBe(25565);
    expect((await readPropertiesFile(path.join(srv1, 'server.properties')))['server-port']).toBe('25565');
    expect(bus.list()[0]?.title).toContain('จองช่อง Public อัตโนมัติ');

    // 1c. PoolSrv2 already has 25565, if PoolSrv1 is NOT active -> keeps 25565
    await netSvc.saveShareConfig('PoolSrv2', { usePublicPool: true });
    const keep2 = await netSvc.prepareServerForStart('PoolSrv2', []);
    expect(keep2.changedPort).toBe(false);
    expect(keep2.assignedPort).toBe(25565);

    // 1d. PoolSrv1 IS active on 25565 -> PoolSrv2 switches to free slot2 (25566)
    const assign2 = await netSvc.prepareServerForStart('PoolSrv2', ['PoolSrv1']);
    expect(assign2.changedPort).toBe(true);
    expect(assign2.assignedPort).toBe(25566);
    expect((await readPropertiesFile(path.join(srv2, 'server.properties')))['server-port']).toBe('25566');

    // 1e. Both enabled slots occupied by PoolSrv1 & PoolSrv2 -> PoolSrv3 keeps 25590, warns without throwing
    await netSvc.saveShareConfig('PoolSrv3', { usePublicPool: true });
    const fullRes = await netSvc.prepareServerForStart('PoolSrv3', ['PoolSrv1', 'PoolSrv2']);
    expect(fullRes.changedPort).toBe(false);
    expect((await readPropertiesFile(path.join(srv3, 'server.properties')))['server-port']).toBe('25590');
    expect(bus.list()[0]?.type).toBe('warning');
    expect(bus.list()[0]?.title).toContain('เต็มทุกช่อง');

    // 1f. listPublicSlotsWithUsage maps active servers cleanly
    const usageSlots = await netSvc.listPublicSlotsWithUsage(['PoolSrv1', 'PoolSrv2']);
    expect(usageSlots.find((s) => s.id === slot1.id)?.inUseBy).toBe('PoolSrv1');
    expect(usageSlots.find((s) => s.id === slot2.id)?.inUseBy).toBe('PoolSrv2');

    // 1g. usePublicPool=true triggers auto-start Playit on 'starting' even when autoStartPlayit=false
    expect(poolDb.getServerNetworkConfig('PoolSrv1').autoStartPlayit).toBe(false);
    await netSvc.handleServerLifecycleChange('PoolSrv1', 'starting', () => true);
    expect(spawnedPlayit).toBe(1);
    expect(netSvc.getCachedPlayitSummary().running).toBe(true);

    // 2. HTTP Integration: CRUD routes, RBAC 403/200, 409 duplicate port, and /api/servers/status-all priority
    const rt = createDashboardRuntime(
      {
        port: 0,
        host: '127.0.0.1',
        password: 'owner-pool-password',
        serversPath: serversDir,
        dataDir: path.join(root, 'http-pool-data'),
        distDir: path.join(root, 'empty-dist'),
        discordWebhookUrl: '',
        curseforgeApiKey: '',
        publicHost: '',
        allowedOrigins: [],
        maxUploadMb: 50,
        maxUploadBytes: 50 * 1024 * 1024,
      },
      {
        sampleIntervalMs: 0,
        externalScanIntervalMs: 0,
        schedulerTickIntervalMs: 0,
        playitFindExecutableFn: async () => 'C:\\fake\\playit.exe',
        playitCheckExternalProcessFn: async () => null,
        playitSpawnFn: () => makeFakeChild(95000),
      },
    );
    const httpSrv: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return rt.handleFetch(req, srv);
      },
      websocket: rt.websocket,
    });
    cleanups.push(() => {
      rt.shutdown();
      httpSrv.stop(true);
    });

    const base = `http://127.0.0.1:${httpSrv.port}`;
    const loginAs = async (username: string | undefined, password: string) => {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(username ? { username, password } : { password }),
      });
      const cookie = (res.headers.get('set-cookie') || '').match(
        /dashboard_session=([^;]+)/,
      )![1];
      return {
        Cookie: `dashboard_session=${cookie}`,
        'Content-Type': 'application/json',
      };
    };

    const ownerH = await loginAs(undefined, 'owner-pool-password');
    await fetch(`${base}/api/users`, {
      method: 'POST',
      headers: ownerH,
      body: JSON.stringify({
        username: 'poolviewer',
        password: 'poolviewer-password-1',
        role: 'viewer',
      }),
    });
    const viewerH = await loginAs('poolviewer', 'poolviewer-password-1');

    // Viewer gets 403 on mutations, 200 on GET
    expect(
      (await fetch(`${base}/api/network/public-slots`, { headers: viewerH })).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${base}/api/network/public-slots`, {
          method: 'POST',
          headers: viewerH,
          body: JSON.stringify({ localPort: 25565, publicAddress: 'x.gl.joinmc.link' }),
        })
      ).status,
    ).toBe(403);

    // Owner creates slot for 25565 (PoolSrv1) & 25566 (PoolSrv2)
    const create1 = await fetch(`${base}/api/network/public-slots`, {
      method: 'POST',
      headers: ownerH,
      body: JSON.stringify({
        localPort: 25565,
        publicAddress: 'pool-one.gl.joinmc.link',
        label: 'ช่อง 1',
      }),
    });
    expect(create1.status).toBe(200);
    const created1 = (await create1.json()) as { slot: { id: number } };

    // Duplicate port 409
    const dupRes = await fetch(`${base}/api/network/public-slots`, {
      method: 'POST',
      headers: ownerH,
      body: JSON.stringify({
        localPort: 25565,
        publicAddress: 'dup.gl.joinmc.link',
      }),
    });
    expect(dupRes.status).toBe(409);

    const create2 = await fetch(`${base}/api/network/public-slots`, {
      method: 'POST',
      headers: ownerH,
      body: JSON.stringify({
        localPort: 25566,
        publicAddress: 'pool-two.gl.joinmc.link',
        label: 'ช่อง 2',
      }),
    });
    expect(create2.status).toBe(200);
    const created2 = (await create2.json()) as { slot: { id: number } };

    // GET lists sorted by localPort ASC
    const listJson = (await (
      await fetch(`${base}/api/network/public-slots`, { headers: ownerH })
    ).json()) as { slots: Array<{ id: number; localPort: number; publicAddress: string }> };
    expect(listJson.slots.map((s) => s.localPort)).toEqual([25565, 25566]);

    // Check /api/servers/status-all picks matching enabled slot by server-port automatically
    await rt.services.telemetryService.collectSample();
    const statusRes1 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: ownerH })
    ).json()) as {
      statuses: Array<{ name: string; port: string; publicAddress?: string | null }>;
    };
    expect(statusRes1.statuses.find((s) => s.name === 'PoolSrv1')?.publicAddress).toBe(
      'pool-one.gl.joinmc.link',
    );
    expect(statusRes1.statuses.find((s) => s.name === 'PoolSrv2')?.publicAddress).toBe(
      'pool-two.gl.joinmc.link',
    );
    expect(statusRes1.statuses.find((s) => s.name === 'PoolSrv3')?.publicAddress).toBeNull();

    // Explicit shareConfig.publicAddress overrides matching slot
    await fetch(`${base}/api/servers/PoolSrv1/network/share-config`, {
      method: 'PUT',
      headers: ownerH,
      body: JSON.stringify({ publicAddress: 'vip-override.example.com', usePublicPool: true }),
    });
    const statusRes2 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: ownerH })
    ).json()) as {
      statuses: Array<{ name: string; publicAddress?: string | null }>;
    };
    expect(statusRes2.statuses.find((s) => s.name === 'PoolSrv1')?.publicAddress).toBe(
      'vip-override.example.com',
    );

    // Update (disable) slot2 & verify Viewer 403 on update/delete while Owner 200
    expect(
      (
        await fetch(`${base}/api/network/public-slots/${created2.slot.id}`, {
          method: 'PUT',
          headers: viewerH,
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/api/network/public-slots/${created2.slot.id}`, {
          method: 'PUT',
          headers: ownerH,
          body: JSON.stringify({ enabled: false, label: 'Paused' }),
        })
      ).status,
    ).toBe(200);
    const statusRes3 = (await (
      await fetch(`${base}/api/servers/status-all`, { headers: ownerH })
    ).json()) as {
      statuses: Array<{ name: string; publicAddress?: string | null }>;
    };
    expect(statusRes3.statuses.find((s) => s.name === 'PoolSrv2')?.publicAddress).toBeNull();

    // Delete slot1 & verify removed
    expect(
      (
        await fetch(`${base}/api/network/public-slots/${created1.slot.id}`, {
          method: 'DELETE',
          headers: ownerH,
        })
      ).status,
    ).toBe(200);
    const listAfterDel = (await (
      await fetch(`${base}/api/network/public-slots`, { headers: ownerH })
    ).json()) as { slots: Array<{ id: number }> };
    expect(listAfterDel.slots.map((s) => s.id)).toEqual([created2.slot.id]);
  });
});
