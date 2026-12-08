import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { PathValidationError, ServerPaths } from '../src/server/lib/server-paths.ts';
import {
  DiagnosticsConflictError,
  DiagnosticsService,
  updateYamlScalarPreservingComments,
} from '../src/server/services/diagnostics-service.ts';
import type { ProcessManager } from '../src/server/services/process-manager.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import { RconService } from '../src/server/services/rcon-service.ts';
import type { TelemetryService } from '../src/server/services/telemetry-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

function createMockRconFactory(
  handler: (cmd: string) => string,
  sentCommands: string[],
): RconConstructorLike {
  return {
    async connect() {
      return {
        async send(cmd: string) {
          sentCommands.push(cmd);
          return handler(cmd);
        },
        async end() {},
        on() {},
        off() {},
      };
    },
  };
}

describe('Wave 2 (#3 Full Properties + Crash Analyzer, #10 Performance Doctor + Entity Inspector)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-wave2-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('DiagnosticsService manages Full server.properties with RCON masking, validation, custom keys, and .bak backup', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'PropSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    const initialProps = [
      'gamemode=survival',
      'view-distance=12',
      'enable-rcon=true',
      'rcon.port=25575',
      'rcon.password=SuperSecretRcon123',
      'pause-when-empty-seconds=60',
    ].join('\n');
    await fsp.writeFile(path.join(srvDir, 'server.properties'), `${initialProps}\n`);

    const serverPaths = new ServerPaths(serversDir);
    const service = new DiagnosticsService({
      serverPaths,
      processManager: {
        async getStatus() {
          return { isRunning: false, state: 'offline' };
        },
      } as unknown as ProcessManager,
      rconService: new RconService({ serverPaths }),
      telemetryService: {
        getCachedSummaries: () => [],
      } as unknown as TelemetryService,
    });

    const loaded = await service.getFullProperties('PropSrv');
    expect(loaded.online).toBe(false);
    expect(loaded.fields.length).toBeGreaterThanOrEqual(40);

    const rconPwd = loaded.fields.find((f) => f.key === 'rcon.password')!;
    expect(rconPwd.masked).toBe(true);
    expect(rconPwd.locked).toBe(true);
    expect(rconPwd.value).toBe('••••••••');
    expect(rconPwd.value).not.toContain('SuperSecretRcon123');

    const customField = loaded.fields.find(
      (f) => f.key === 'pause-when-empty-seconds',
    )!;
    expect(customField.category).toBe('custom');
    expect(customField.custom).toBe(true);
    expect(customField.value).toBe('60');

    // Sensitive & invalid updates rejected
    await expect(
      service.updateFullProperties('PropSrv', { 'rcon.password': 'hack' }),
    ).rejects.toThrow(/rcon\.password/);
    await expect(
      service.updateFullProperties('PropSrv', { 'enable-rcon': 'false' }),
    ).rejects.toThrow(/rcon\.password/);
    await expect(
      service.updateFullProperties('PropSrv', { 'server-port': '80' }),
    ).rejects.toThrow();
    await expect(
      service.updateFullProperties('PropSrv', { motd: 'bad\nline' }),
    ).rejects.toThrow(/ขึ้นบรรทัดใหม่/);

    // Valid bulk update writes server.properties.bak before modifying
    const saved = await service.updateFullProperties('PropSrv', {
      'view-distance': '8',
      difficulty: 'hard',
      'online-mode': 'false',
    });
    expect(saved.updatedKeys).toEqual(['view-distance', 'difficulty', 'online-mode']);
    expect(saved.backupFile).toBe('server.properties.bak');

    const bakContent = await fsp.readFile(
      path.join(srvDir, 'server.properties.bak'),
      'utf8',
    );
    expect(bakContent).toContain('view-distance=12');
    const updatedContent = await fsp.readFile(
      path.join(srvDir, 'server.properties'),
      'utf8',
    );
    expect(updatedContent).toContain('view-distance=8');
    expect(updatedContent).toContain('rcon.password=SuperSecretRcon123');
  });

  test('Crash Report Analyzer detects all 7 patterns, matches real .jar suspects, and blocks path traversal', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'CrashSrv');
    await fsp.mkdir(path.join(srvDir, 'crash-reports'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'plugins'), { recursive: true });

    await fsp.writeFile(
      path.join(srvDir, 'mods', 'iris-mc1.21-1.7.0.jar'),
      'jar',
    );
    await fsp.writeFile(
      path.join(srvDir, 'plugins', 'EssentialsX-2.20.jar'),
      'jar',
    );

    await fsp.writeFile(
      path.join(srvDir, 'crash-reports', 'crash-2026-12-08_01.txt'),
      [
        '---- Minecraft Crash Report ----',
        'java.lang.UnsupportedClassVersionError: net/minecraft/server/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0)',
        'Caused by: java.lang.NoClassDefFoundError: net/minecraft/client/Minecraft',
        "Mod ID: 'iris' (iris-mc1.21-1.7.0.jar)",
        'Description: Ticking entity',
        'Entity Type: minecraft:zombie',
        'Exact location: 142.4, 64.0, -88.7',
      ].join('\n'),
    );

    await fsp.writeFile(
      path.join(srvDir, 'logs', 'latest.log'),
      [
        '[02:00:00 ERROR]: java.lang.OutOfMemoryError: Java heap space',
        '[02:00:01 ERROR]: MissingOrUnsupportedMandatoryDependencies: ModResolutionException requires fabric-api',
        '[02:00:02 ERROR]: Could not pass event PlayerJoinEvent to EssentialsX v2.20',
        '[02:00:03 ERROR]: Failed to check session lock, aborting chunk load',
      ].join('\n'),
    );

    const serverPaths = new ServerPaths(serversDir);
    const service = new DiagnosticsService({
      serverPaths,
      processManager: {
        async getStatus() {
          return { isRunning: false, state: 'offline' };
        },
      } as unknown as ProcessManager,
      rconService: new RconService({ serverPaths }),
      telemetryService: {
        getCachedSummaries: () => [],
      } as unknown as TelemetryService,
    });

    const result = await service.analyzeCrashes('CrashSrv');
    const categories = new Set(result.diagnoses.map((d) => d.category));
    expect(categories.has('oom')).toBe(true);
    expect(categories.has('java_version')).toBe(true);
    expect(categories.has('client_mod')).toBe(true);
    expect(categories.has('missing_dep')).toBe(true);
    expect(categories.has('ticking_entity')).toBe(true);
    expect(categories.has('plugin_error')).toBe(true);
    expect(categories.has('world_lock')).toBe(true);

    const clientDiag = result.diagnoses.find((d) => d.category === 'client_mod')!;
    expect(
      clientDiag.suspects.some(
        (s) =>
          s.folder === 'mods' &&
          s.fileName === 'iris-mc1.21-1.7.0.jar' &&
          s.enabled === true,
      ),
    ).toBe(true);

    const pluginDiag = result.diagnoses.find(
      (d) => d.category === 'plugin_error',
    )!;
    expect(
      pluginDiag.suspects.some(
        (s) =>
          s.folder === 'plugins' &&
          s.fileName === 'EssentialsX-2.20.jar' &&
          s.enabled === true,
      ),
    ).toBe(true);

    const tickDiag = result.diagnoses.find(
      (d) => d.category === 'ticking_entity',
    )!;
    expect(tickDiag.coordinates).toEqual({ x: 142, y: 64, z: -89 });

    // Read valid crash report + reject traversal
    const full = await service.readCrashReportFile(
      'CrashSrv',
      'crash-2026-12-08_01.txt',
    );
    expect(full.content).toContain('Ticking entity');

    await expect(
      service.readCrashReportFile('CrashSrv', '../server.properties'),
    ).rejects.toThrow(PathValidationError);
  });

  test('Performance Doctor scores & tunes server.properties + YAML preserving comments with .bak, and Live Entity Inspector enforces safe allowlist', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'PerfSrv');
    await fsp.mkdir(path.join(srvDir, 'config'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      [
        'view-distance=14',
        'simulation-distance=12',
        'sync-chunk-writes=true',
        'network-compression-threshold=-1',
        'max-tick-time=60000',
        'enable-rcon=true',
        'rcon.port=25575',
        'rcon.password=secret',
      ].join('\n'),
    );
    await fsp.writeFile(path.join(srvDir, '.panel-meta.json'), '{"loader":"fabric"}');
    await fsp.writeFile(path.join(srvDir, 'user_jvm_args.txt'), '-Xms2G\n-Xmx2G\n');
    await fsp.writeFile(
      path.join(srvDir, 'spigot.yml'),
      [
        '# Spigot Config Header',
        'world-settings:',
        '  default:',
        '    entity-activation-range:',
        '      animals: 32 # active animal radius',
        '    merge-radius:',
        '      item: 2.5 # item merge range',
      ].join('\n'),
    );
    await fsp.writeFile(
      path.join(srvDir, 'config', 'paper-world-defaults.yml'),
      [
        '# Paper Config Comment',
        'chunks:',
        '  max-auto-save-chunks-per-tick: 24 # autosave cap',
      ].join('\n'),
    );

    const serverPaths = new ServerPaths(serversDir);
    const sentCmds: string[] = [];
    let serverOnline = true;
    const rconClass = createMockRconFactory((cmd) => {
      if (cmd === 'execute if entity @e') return 'Test passed, count: 520';
      if (cmd === 'execute if entity @e[type=minecraft:item]') {
        return 'Test passed, count: 412';
      }
      if (cmd === 'execute if entity @e[type=minecraft:experience_orb]') {
        return 'Test passed, count: 85';
      }
      if (cmd === 'execute if entity @e[type=minecraft:arrow]') {
        return 'Test passed, count: 12';
      }
      if (cmd.startsWith('execute as @e[type=minecraft:zombie] unless data entity @s CustomName')) {
        if (cmd.includes('run kill @s')) return 'Killed 10 entities';
        return 'Test passed, count: 10';
      }
      if (cmd.startsWith('execute ')) return 'Test failed';
      if (cmd === 'kill @e[type=minecraft:item]') return 'Killed 412 entities';
      return 'No entity was found';
    }, sentCmds);

    const service = new DiagnosticsService({
      serverPaths,
      processManager: {
        async getStatus() {
          return {
            isRunning: serverOnline,
            state: serverOnline ? 'online' : 'offline',
          };
        },
      } as unknown as ProcessManager,
      rconService: new RconService({ serverPaths, rconClass }),
      telemetryService: {
        getCachedSummaries: () => [
          {
            name: 'PerfSrv',
            state: 'online',
            loader: 'fabric',
            gameVersion: '1.21.1',
            port: '25565',
            ipPort: '127.0.0.1:25565',
            playersOnline: 2,
            playersMax: 20,
            tps: 16.5,
            uptime: '10m',
            autoRestartCount: 0,
          },
        ],
      } as unknown as TelemetryService,
    });

    const report = await service.getPerformanceReport('PerfSrv');
    expect(report.healthScore).toBeLessThan(80);
    expect(report.latestTps).toBe(16.5);
    const autoIds = report.recommendations
      .filter((r) => r.autoFixable)
      .map((r) => r.id);
    expect(autoIds).toContain('prop:view-distance');
    expect(autoIds).toContain('spigot:activation-animals');
    expect(autoIds).toContain('paper:max-autosave');

    // Apply all auto-fixable tuning & assert .bak + preserved comments
    const tuned = await service.applyTuning('PerfSrv', autoIds);
    expect(tuned.backupFiles).toContain('server.properties.bak');
    expect(tuned.backupFiles).toContain('spigot.yml.bak');
    expect(tuned.backupFiles).toContain('config/paper-world-defaults.yml.bak');

    const spigotAfter = await fsp.readFile(path.join(srvDir, 'spigot.yml'), 'utf8');
    expect(spigotAfter).toContain('# Spigot Config Header');
    expect(spigotAfter).toContain('animals: 16 # active animal radius');
    expect(spigotAfter).toContain('item: 3.5 # item merge range');

    const paperAfter = await fsp.readFile(
      path.join(srvDir, 'config', 'paper-world-defaults.yml'),
      'utf8',
    );
    expect(paperAfter).toContain('# Paper Config Comment');
    expect(paperAfter).toContain('max-auto-save-chunks-per-tick: 6 # autosave cap');

    // Direct YAML helper test
    const yamlCheck = updateYamlScalarPreservingComments(
      'chunks:\n  max-auto-save-chunks-per-tick: 24 # keep me\n',
      [['chunks', 'max-auto-save-chunks-per-tick']],
      '6',
    );
    expect(yamlCheck.changed).toBe(true);
    expect(yamlCheck.updated).toContain('max-auto-save-chunks-per-tick: 6 # keep me');

    // Live entity scan & safe allowlist cleanup
    const counts = await service.scanEntities('PerfSrv');
    expect(counts.online).toBe(true);
    expect(counts.items).toBe(412);
    expect(counts.xp_orbs).toBe(85);
    expect(counts.arrows).toBe(12);
    expect(counts.unnamed_hostiles).toBe(10);

    const itemClean = await service.cleanupEntities('PerfSrv', 'items');
    expect(itemClean.killedCount).toBe(412);

    const hostileClean = await service.cleanupEntities(
      'PerfSrv',
      'unnamed_hostiles',
    );
    expect(hostileClean.killedCount).toBe(10);
    // Verify safe selector excluding CustomName and zero villagers/pets/players
    expect(
      sentCmds.some(
        (c) =>
          c ===
          'execute as @e[type=minecraft:zombie] unless data entity @s CustomName run kill @s',
      ),
    ).toBe(true);
    expect(sentCmds.some((c) => c.includes('villager') || c.includes('@e[type=!'))).toBe(
      false,
    );

    // Reject disallowed cleanup target
    await expect(
      service.cleanupEntities('PerfSrv', 'villagers'),
    ).rejects.toThrow();

    // Offline returns 409 conflict on cleanup
    serverOnline = false;
    await expect(
      service.cleanupEntities('PerfSrv', 'items'),
    ).rejects.toBeInstanceOf(DiagnosticsConflictError);
  });

  test('HTTP Diagnostics & Properties routes enforce Auth, validate security rules, and support 1-click jar disable', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'DiagHttpSrv');
    await fsp.mkdir(path.join(srvDir, 'crash-reports'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'view-distance=16\nrcon.password=HiddenSecret\nenable-rcon=true\nrcon.port=25575\n',
    );
    await fsp.writeFile(path.join(srvDir, 'mods', 'sodium-client.jar'), 'modjar');
    await fsp.writeFile(
      path.join(srvDir, 'crash-reports', 'crash-01.txt'),
      "NoClassDefFoundError: net/minecraft/client/Minecraft\nMod ID: 'sodium-client' (sodium-client.jar)\n",
    );

    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'wave2-test-password',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      publicHost: 'localhost',
      allowedOrigins: [],
      maxUploadMb: 50,
      maxUploadBytes: 50 * 1024 * 1024,
    };

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      runtime.shutdown();
      server.stop(true);
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // 401 when unauthenticated
    expect(
      (await fetch(`${baseUrl}/api/servers/DiagHttpSrv/properties`)).status,
    ).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/servers/DiagHttpSrv/diagnostics/crashes`)).status,
    ).toBe(401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wave2-test-password' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const headers = {
      Cookie: `dashboard_session=${cookie}`,
      'Content-Type': 'application/json',
    };

    // GET properties masks RCON password
    const propsJson = (await (
      await fetch(`${baseUrl}/api/servers/DiagHttpSrv/properties`, { headers })
    ).json()) as { fields: Array<{ key: string; value: string; masked?: boolean }> };
    const pwdField = propsJson.fields.find((f) => f.key === 'rcon.password')!;
    expect(pwdField.masked).toBe(true);
    expect(pwdField.value).toBe('••••••••');

    // Attempted RCON write returns 400
    const badPropRes = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/properties`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ updates: { 'rcon.password': 'hacked' } }),
      },
    );
    expect(badPropRes.status).toBe(400);

    // Performance report + apply-tuning + crash analysis + traversal block + toggle jar
    const perfJson = (await (
      await fetch(`${baseUrl}/api/servers/DiagHttpSrv/diagnostics/performance`, {
        headers,
      })
    ).json()) as { report: { recommendations: Array<{ id: string }> } };
    expect(
      perfJson.report.recommendations.some((r) => r.id === 'prop:view-distance'),
    ).toBe(true);

    const tuneRes = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/diagnostics/apply-tuning`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ recommendationIds: ['prop:view-distance'] }),
      },
    );
    expect(tuneRes.status).toBe(200);
    expect(
      fs.existsSync(path.join(srvDir, 'server.properties.bak')),
    ).toBe(true);

    const crashRes = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/diagnostics/crashes`,
      { headers },
    );
    expect(crashRes.status).toBe(200);
    const crashJson = (await crashRes.json()) as {
      diagnoses: Array<{
        suspects: Array<{ folder?: string; fileName?: string; enabled?: boolean }>;
      }>;
    };
    const suspect = crashJson.diagnoses[0].suspects[0];
    expect(suspect.fileName).toBe('sodium-client.jar');

    // Traversal block on reading crash report
    const badCrashRead = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/diagnostics/crashes/..%2Fserver.properties`,
      { headers },
    );
    expect(badCrashRead.status).toBe(400);

    // 1-click disable suspect mod via /content/toggle
    const toggleRes = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/content/toggle`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          folder: suspect.folder,
          fileName: suspect.fileName,
        }),
      },
    );
    expect(toggleRes.status).toBe(200);
    expect(
      fs.existsSync(path.join(srvDir, 'mods', 'sodium-client.jar.disabled')),
    ).toBe(true);

    // Cleanup while offline returns 409
    const cleanRes = await fetch(
      `${baseUrl}/api/servers/DiagHttpSrv/diagnostics/cleanup`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'items' }),
      },
    );
    expect(cleanRes.status).toBe(409);
  });
});
