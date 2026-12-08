import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import {
  ProcessManager,
  type ProcessStateEvent,
} from '../src/server/services/process-manager.ts';
import {
  type RconConstructorLike,
  RconService,
} from '../src/server/services/rcon-service.ts';
import { TelemetryService } from '../src/server/services/telemetry-service.ts';

describe('TelemetryService + ProcessManager stop/offline state', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  async function setupHarness({
    delayLoadMs = 0,
    initialRconOnline = true,
  }: {
    delayLoadMs?: number;
    initialRconOnline?: boolean;
  } = {}) {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-tele-'));
    const serversRoot = path.join(tempRoot, 'servers');
    const srvDir = path.join(serversRoot, 'Survival');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'server-port=25565\nmax-players=20\nenable-rcon=true\nrcon.port=25575\nrcon.password=pw\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'paper', gameVersion: '1.21.4' }),
      'utf8',
    );

    let rconReachable = initialRconOnline;
    let loadDelay = delayLoadMs;

    const fakeRcon: RconConstructorLike = {
      async connect() {
        if (!rconReachable) {
          throw new Error('ECONNREFUSED');
        }
        return {
          async send(cmd: string) {
            if (!rconReachable) {
              throw new Error('ECONNRESET');
            }
            if (cmd === 'list') {
              return 'There are 2 of a max of 20 players online: Steve, Alex';
            }
            if (cmd === 'tps') {
              return 'TPS from last 1m, 5m, 15m: *20.0, 20.0, 20.0';
            }
            if (cmd === 'stop') {
              rconReachable = false;
              return 'Stopping the server';
            }
            return 'OK';
          },
          async end() {},
        };
      },
    };

    const serverPaths = new ServerPaths(serversRoot);
    const db = new DashboardDatabase(path.join(tempRoot, 'db.sqlite'));
    const rconService = new RconService({
      serverPaths,
      rconClass: fakeRcon,
      idleTimeoutMs: 5000,
    });
    const processManager = new ProcessManager({
      serverPaths,
      rconService,
      gracefulStopTimeoutMs: 100,
      externalScanIntervalMs: 0,
      discordRefreshIntervalMs: 0,
    });
    const telemetryService = new TelemetryService({
      serverPaths,
      processManager,
      rconService,
      db,
      sampleIntervalMs: 0,
      systemInfo: {
        async currentLoad() {
          if (loadDelay > 0) {
            await new Promise((r) => setTimeout(r, loadDelay));
          }
          return { currentLoad: 12.5 };
        },
        async fsSize() {
          return [{ mount: 'C:', available: 100 * 1024 ** 3, size: 250 * 1024 ** 3 }];
        },
      },
    });

    const events: Array<{ name: string; event?: ProcessStateEvent }> = [];
    processManager.setOnStateChange((serverName, event) => {
      events.push({ name: serverName, event });
      if (event === 'stopped' || event === 'crashed') {
        telemetryService.markServerStopped(serverName);
      }
      void telemetryService.collectSample({ forceRcon: true }).catch(() => {});
    });

    cleanups.push(async () => {
      telemetryService.shutdown();
      processManager.shutdown();
      await rconService.closeAll();
      db.close();
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    });

    return {
      processManager,
      telemetryService,
      rconService,
      events,
      setRconReachable(v: boolean) {
        rconReachable = v;
      },
      setLoadDelay(ms: number) {
        loadDelay = ms;
      },
    };
  }

  test('external server shutdown flips online state to offline on next RCON poll even when isAliveCached is false', async () => {
    const h = await setupHarness({ initialRconOnline: true });

    const s1 = await h.telemetryService.collectSample({ forceRcon: true });
    expect(s1.servers.Survival.online).toBe(true);
    expect(s1.servers.Survival.state).toBe('online');
    expect(s1.servers.Survival.playersOnline).toBe(2);
    expect(s1.servers.Survival.tps).toBe(20);

    // Server stops externally (RCON unreachable, process not tracked in memory)
    h.setRconReachable(false);
    await h.rconService.invalidateConnection('Survival');

    const s2 = await h.telemetryService.collectSample({ forceRcon: true });
    expect(s2.servers.Survival.online).toBe(false);
    expect(s2.servers.Survival.state).toBe('offline');
    expect(s2.servers.Survival.playersOnline).toBe(0);
    expect(s2.servers.Survival.tps).toBeNull();
  });

  test('ProcessManager.stop() emits stopped event, invalidates RCON, and clears TelemetryService state immediately', async () => {
    const h = await setupHarness({ initialRconOnline: true });

    const initial = await h.telemetryService.collectSample({ forceRcon: true });
    expect(initial.servers.Survival.online).toBe(true);

    const stopRes = await h.processManager.stop('Survival');
    expect(stopRes.stopped).toBe(true);
    expect(h.events.some((e) => e.name === 'Survival' && e.event === 'stopping')).toBe(
      true,
    );
    expect(h.events.some((e) => e.name === 'Survival' && e.event === 'stopped')).toBe(
      true,
    );

    // Cached summary & latest sample update via markServerStopped + forced collectSample
    await new Promise((r) => setTimeout(r, 30));
    const latest = h.telemetryService.getCachedSample()!;
    expect(latest.servers.Survival.online).toBe(false);
    expect(latest.servers.Survival.state).toBe('offline');
    expect(latest.servers.Survival.playersOnline).toBe(0);
    expect(latest.servers.Survival.tps).toBeNull();
  });

  test('pendingResample re-runs collectSample after concurrent stop while an earlier sample was still in-flight', async () => {
    const h = await setupHarness({ delayLoadMs: 40, initialRconOnline: true });

    await h.telemetryService.collectSample({ forceRcon: true });

    // Start slow sample while server still reachable
    const inFlight = h.telemetryService.collectSample({ forceRcon: true });

    // Mid-flight, server stops cleanly & calls markServerStopped + collectSample
    await new Promise((r) => setTimeout(r, 10));
    h.setRconReachable(false);
    await h.rconService.invalidateConnection('Survival');
    h.telemetryService.markServerStopped('Survival');
    void h.telemetryService.collectSample({ forceRcon: true });

    await inFlight;
    h.setLoadDelay(0);
    await new Promise((r) => setTimeout(r, 60));

    const finalSample = h.telemetryService.getCachedSample()!;
    expect(finalSample.servers.Survival.online).toBe(false);
    expect(finalSample.servers.Survival.state).toBe('offline');
    expect(finalSample.servers.Survival.playersOnline).toBe(0);
  });
});
