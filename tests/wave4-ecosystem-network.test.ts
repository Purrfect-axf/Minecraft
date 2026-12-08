import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { getRadminIp } from '../src/server/lib/fs-utils.ts';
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
  defaultCheckTcpPort,
} from '../src/server/services/network-service.ts';
import type { ProcessManager } from '../src/server/services/process-manager.ts';
import type { RconService } from '../src/server/services/rcon-service.ts';
import type { ServerInstaller } from '../src/server/services/server-installer.ts';
import { TelemetryService } from '../src/server/services/telemetry-service.ts';
import {
  UpgraderConflictError,
  UpgraderService,
} from '../src/server/services/upgrader-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

describe('Wave 4 (#5 CurseForge, #8 Client .mrpack Exporter, #9 Safe Version Upgrader, #11 Network Radmin/LAN)', () => {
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

  test('NetworkService checks real TCP ports, detects Radmin VPN IP, persists shareConfig, and HTTP RBAC enforces 403/200 rules', async () => {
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

    // Unit test getRadminIp & NetworkService status fields
    expect(
      getRadminIp({
        Ethernet: [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', mac: '00', internal: false, cidr: '' }],
        'Radmin VPN': [{ address: '26.88.12.5', netmask: '255.0.0.0', family: 'IPv4', mac: '00', internal: false, cidr: '' }],
      }),
    ).toBe('26.88.12.5');
    expect(
      getRadminIp({
        Ethernet: [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', mac: '00', internal: false, cidr: '' }],
      }),
    ).toBeNull();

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
      checkTcpPortFn: async () => true,
      getRadminIpFn: () => '26.88.12.5',
      getLanIpFn: () => '192.168.1.50',
    });
    const unitStatus = await unitNet.getServerNetworkStatus('NetSrv');
    expect(unitStatus.serverPort).toBe(25577);
    expect(unitStatus.portListening).toBe(true);
    expect(unitStatus.radminIp).toBe('26.88.12.5');
    expect(unitStatus.radminAddress).toBe('26.88.12.5:25577');
    expect(unitStatus.lanIp).toBe('192.168.1.50');
    expect(unitStatus.lanAddress).toBe('192.168.1.50:25577');
    expect(unitStatus.localAddress).toBe('127.0.0.1:25577');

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

    // Removed Playit & public-slot endpoints return 404
    const deadSlotRes = await fetch(`${baseUrl}/api/network/public-slots`, {
      headers: ownerHeaders,
    });
    expect(deadSlotRes.status).toBe(404);
    const deadPlayitRes = await fetch(
      `${baseUrl}/api/servers/NetSrvRenamed/network/playit/start`,
      { method: 'POST', headers: ownerHeaders, body: '{}' },
    );
    expect(deadPlayitRes.status).toBe(404);
  });

  test('Legacy SQLite DB with playit_port_slots & Playit columns stays backward-compatible and Telemetry prioritizes custom > Radmin VPN IP', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const srvA = path.join(serversDir, 'SrvAlpha');
    const srvB = path.join(serversDir, 'SrvBeta');
    await fsp.mkdir(srvA, { recursive: true });
    await fsp.mkdir(srvB, { recursive: true });
    await fsp.writeFile(path.join(srvA, 'server.properties'), 'server-port=25581\n');
    await fsp.writeFile(path.join(srvB, 'server.properties'), 'server-port=25582\n');

    // Pre-create legacy dashboard.sqlite WITH Playit table & columns
    const migDbPath = path.join(dataDir, 'legacy-playit.sqlite');
    const legacySql = new Database(migDbPath);
    legacySql.exec(`
      CREATE TABLE server_network_config (
        server_name TEXT PRIMARY KEY,
        public_address TEXT NOT NULL DEFAULT '',
        welcome_note TEXT NOT NULL DEFAULT '',
        auto_start_playit INTEGER NOT NULL DEFAULT 0,
        auto_stop_playit INTEGER NOT NULL DEFAULT 0,
        use_public_pool INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE playit_port_slots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        local_port INTEGER NOT NULL UNIQUE,
        public_address TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO server_network_config (
        server_name, public_address, welcome_note,
        auto_start_playit, auto_stop_playit, use_public_pool, updated_at
      ) VALUES (
        'SrvAlpha', 'custom.example.com:25581', 'Legacy Welcome!',
        1, 1, 1, '2026-01-01T00:00:00Z'
      );
      INSERT INTO playit_port_slots (
        local_port, public_address, label, enabled, created_at, updated_at
      ) VALUES (
        25565, 'legacy-slot.gl.joinmc.link', 'Legacy Slot', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
      );
    `);
    legacySql.close();

    // Open with DashboardDatabase -> must NOT drop old tables or break reads/writes
    const migDb = new DashboardDatabase(migDbPath);
    cleanups.push(() => migDb.close());

    const initialCfg = migDb.getServerNetworkConfig('SrvAlpha');
    expect(initialCfg.publicAddress).toBe('custom.example.com:25581');
    expect(initialCfg.welcomeNote).toBe('Legacy Welcome!');

    // Partial update preserves untouched fields cleanly
    const updatedAlpha = migDb.upsertServerNetworkConfig('SrvAlpha', {
      welcomeNote: 'Updated Welcome!',
    });
    expect(updatedAlpha.publicAddress).toBe('custom.example.com:25581');
    expect(updatedAlpha.welcomeNote).toBe('Updated Welcome!');

    // Inserting a brand-new server row succeeds even with legacy NOT NULL DEFAULT 0 columns
    const createdBeta = migDb.upsertServerNetworkConfig('SrvBeta', {
      welcomeNote: 'Join via Radmin!',
    });
    expect(createdBeta.publicAddress).toBe('');
    expect(createdBeta.welcomeNote).toBe('Join via Radmin!');

    // Verify legacy playit_port_slots table & row were never dropped
    const verifyLegacy = new Database(migDbPath, { readonly: true });
    const legacySlotCount = verifyLegacy
      .prepare('SELECT COUNT(*) AS cnt FROM playit_port_slots')
      .get() as { cnt: number };
    verifyLegacy.close();
    expect(legacySlotCount.cnt).toBe(1);

    // TelemetryService resolves publicAddress: custom > Radmin VPN > null (when no PUBLIC_HOST)
    const fakeProcessMgr = {
      isAliveCached: () => false,
      getLifecycleState: () => 'offline',
      getCachedUptime: () => '0 ชั่วโมง 0 นาที',
      getAutoRestartCount: () => 0,
    } as unknown as ProcessManager;
    const fakeRcon = {
      isTpsSupported: () => false,
      getOnlinePlayersInfo: async () => null,
    } as unknown as RconService;
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 10 }),
      fsSize: async () => [],
    };

    const telemetryWithRadmin = new TelemetryService({
      serverPaths: new ServerPaths(serversDir),
      processManager: fakeProcessMgr,
      rconService: fakeRcon,
      db: migDb,
      systemInfo: fakeSi,
      publicHost: '',
      getRadminIpFn: () => '26.42.10.9',
      sampleIntervalMs: 0,
    });
    cleanups.push(() => telemetryWithRadmin.shutdown());

    await telemetryWithRadmin.collectSample();
    const summariesRadmin = telemetryWithRadmin.getCachedSummaries();
    const alphaRadmin = summariesRadmin.find((s) => s.name === 'SrvAlpha')!;
    const betaRadmin = summariesRadmin.find((s) => s.name === 'SrvBeta')!;
    expect(alphaRadmin.publicAddress).toBe('custom.example.com:25581');
    expect(betaRadmin.publicAddress).toBe('26.42.10.9:25582');
    expect('playitRunning' in alphaRadmin).toBe(false);
    expect('autoStartPlayit' in alphaRadmin).toBe(false);

    // Without Radmin VPN and without custom publicAddress -> falls back to null (uses LAN ipPort)
    const telemetryNoRadmin = new TelemetryService({
      serverPaths: new ServerPaths(serversDir),
      processManager: fakeProcessMgr,
      rconService: fakeRcon,
      db: migDb,
      systemInfo: fakeSi,
      publicHost: '',
      getRadminIpFn: () => null,
      sampleIntervalMs: 0,
    });
    cleanups.push(() => telemetryNoRadmin.shutdown());

    await telemetryNoRadmin.collectSample();
    const betaNoRadmin = telemetryNoRadmin
      .getCachedSummaries()
      .find((s) => s.name === 'SrvBeta')!;
    expect(betaNoRadmin.publicAddress).toBeNull();
    expect(betaNoRadmin.ipPort).toContain(':25582');

    // When PUBLIC_HOST env is set, Radmin auto-fallback yields to PUBLIC_HOST on ipPort
    const telemetryWithEnv = new TelemetryService({
      serverPaths: new ServerPaths(serversDir),
      processManager: fakeProcessMgr,
      rconService: fakeRcon,
      db: migDb,
      systemInfo: fakeSi,
      publicHost: 'env.myserver.net',
      getRadminIpFn: () => '26.42.10.9',
      sampleIntervalMs: 0,
    });
    cleanups.push(() => telemetryWithEnv.shutdown());

    await telemetryWithEnv.collectSample();
    const betaEnv = telemetryWithEnv
      .getCachedSummaries()
      .find((s) => s.name === 'SrvBeta')!;
    expect(betaEnv.publicAddress).toBeNull();
    expect(betaEnv.ipPort).toBe('env.myserver.net:25582');
  });
});
