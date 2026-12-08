import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { BackupService } from '../src/server/services/backup-service.ts';
import { NotificationBus } from '../src/server/services/notification-bus.ts';
import type { ProcessManager } from '../src/server/services/process-manager.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import { RconService } from '../src/server/services/rcon-service.ts';
import { SchedulerService } from '../src/server/services/scheduler-service.ts';
import {
  WorldConflictError,
  WorldService,
} from '../src/server/services/world-service.ts';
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

describe('Wave 1A Backend (#1 Scheduler, #2 World Control, #7 World Switcher & Dynamic Backup)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-wave1a-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('BackupService reads dynamic level-name and pruneOldBackups removes only oldest world_*.zip files', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'DynSrv');
    await fsp.mkdir(path.join(srvDir, 'custom_smp', 'region'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'custom_smp_nether'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'custom_smp_the_end'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'unused_world'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'custom_smp', 'level.dat'),
      'leveldata',
    );
    await fsp.writeFile(
      path.join(srvDir, 'custom_smp', 'session.lock'),
      'locked',
    );
    await fsp.writeFile(
      path.join(srvDir, 'custom_smp_nether', 'data.bin'),
      'nether',
    );
    await fsp.writeFile(
      path.join(srvDir, 'custom_smp_the_end', 'data.bin'),
      'end',
    );
    await fsp.writeFile(
      path.join(srvDir, 'unused_world', 'level.dat'),
      'unused',
    );
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'level-name=custom_smp\nserver-port=25565\n',
    );

    const serverPaths = new ServerPaths(serversDir);
    const rconService = new RconService({ serverPaths });
    const backupService = new BackupService({ serverPaths, rconService });

    const res = await backupService.createBackup('DynSrv');
    expect(res.includedWorlds).toEqual([
      'custom_smp',
      'custom_smp_nether',
      'custom_smp_the_end',
    ]);

    const backupZipPath = path.join(srvDir, 'backups', res.fileName);
    const zipEntries = new AdmZip(backupZipPath)
      .getEntries()
      .map((e) => e.entryName.replace(/\\/g, '/'));
    expect(zipEntries).toContain('custom_smp/level.dat');
    expect(zipEntries).toContain('custom_smp_nether/data.bin');
    expect(zipEntries).toContain('custom_smp_the_end/data.bin');
    expect(zipEntries.some((n) => n.endsWith('session.lock'))).toBe(false);
    expect(zipEntries.some((n) => n.startsWith('unused_world/'))).toBe(false);

    // Seed older world_*.zip and a manual non-matching archive
    const backupsDir = path.join(srvDir, 'backups');
    const old1 = path.join(backupsDir, 'world_2025-01-01_00-00-00-000Z.zip');
    const old2 = path.join(backupsDir, 'world_2025-02-01_00-00-00-000Z.zip');
    const manualZip = path.join(backupsDir, 'manual_keep.zip');
    await fsp.writeFile(old1, 'old1');
    await fsp.writeFile(old2, 'old2');
    await fsp.writeFile(manualZip, 'manual');
    const nowSec = Date.now() / 1000;
    await fsp.utimes(old1, nowSec - 300, nowSec - 300);
    await fsp.utimes(old2, nowSec - 150, nowSec - 150);

    const pruned = await backupService.pruneOldBackups('DynSrv', 2);
    expect(pruned.deleted).toEqual(['world_2025-01-01_00-00-00-000Z.zip']);
    expect(pruned.kept).toBe(2);
    expect(fs.existsSync(old1)).toBe(false);
    expect(fs.existsSync(old2)).toBe(true);
    expect(fs.existsSync(backupZipPath)).toBe(true);
    expect(fs.existsSync(manualZip)).toBe(true);

    await expect(backupService.pruneOldBackups('DynSrv', 0)).rejects.toThrow();
  });

  test('SchedulerService computes interval/daily/cron nextRunAt, executes backup+prune, handles offline restart/command skip & shutdown abort', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'SchedSrv');
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'dat');
    await fsp.writeFile(path.join(srvDir, 'server.properties'), 'level-name=world\n');

    const db = new DashboardDatabase(path.join(dataDir, 'dashboard.sqlite'));
    cleanups.push(() => db.close());

    const serverPaths = new ServerPaths(serversDir);
    const rconService = new RconService({ serverPaths });
    const backupService = new BackupService({ serverPaths, rconService });
    const notificationBus = new NotificationBus();

    let serverOnline = false;
    let restartCalls = 0;
    const sentCommands: string[] = [];
    const mockProcessManager = {
      async getStatus() {
        return {
          isRunning: serverOnline,
          managed: serverOnline,
          state: serverOnline ? 'online' : 'offline',
          uptime: '0',
          message: serverOnline ? 'Online' : 'Offline',
        };
      },
      async restart() {
        restartCalls += 1;
      },
      async sendCommand(_srv: string, cmd: string) {
        sentCommands.push(cmd);
        return { via: 'stdin', response: 'ok' };
      },
    } as unknown as ProcessManager;

    let fixedNow = new Date(2026, 5, 15, 10, 20, 0, 0);
    const scheduler = new SchedulerService({
      db,
      serverPaths,
      backupService,
      processManager: mockProcessManager,
      notificationBus,
      tickIntervalMs: 0,
      nowFn: () => fixedNow,
    });
    cleanups.push(() => scheduler.shutdown());

    // nextRunAt: interval (+30 min)
    const nextInterval = scheduler.computeNextRunAt(
      { scheduleType: 'interval', intervalMinutes: 30, dailyTime: null, cronExpr: null },
      fixedNow,
    );
    expect(new Date(nextInterval).getTime() - fixedNow.getTime()).toBe(30 * 60_000);

    // nextRunAt: daily (future today vs already passed -> tomorrow)
    const nextDailyToday = scheduler.computeNextRunAt(
      { scheduleType: 'daily', intervalMinutes: null, dailyTime: '14:45', cronExpr: null },
      fixedNow,
    );
    const dtToday = new Date(nextDailyToday);
    expect(dtToday.getDate()).toBe(15);
    expect(dtToday.getHours()).toBe(14);
    expect(dtToday.getMinutes()).toBe(45);

    const nextDailyTomorrow = scheduler.computeNextRunAt(
      { scheduleType: 'daily', intervalMinutes: null, dailyTime: '09:00', cronExpr: null },
      fixedNow,
    );
    const dtTom = new Date(nextDailyTomorrow);
    expect(dtTom.getDate()).toBe(16);
    expect(dtTom.getHours()).toBe(9);

    // nextRunAt: cron 5-field (*/15 * * * *)
    const nextCron = scheduler.computeNextRunAt(
      { scheduleType: 'cron', intervalMinutes: null, dailyTime: null, cronExpr: '*/15 * * * *' },
      fixedNow,
    );
    expect(new Date(nextCron).getMinutes()).toBe(30);

    // Reject command injection
    expect(() =>
      scheduler.createTask('SchedSrv', {
        name: 'Bad Cmd',
        action: 'command',
        scheduleType: 'interval',
        intervalMinutes: 10,
        payload: { command: 'say hi\nstop' },
      }),
    ).toThrow(/ขึ้นบรรทัดใหม่/);

    // Execute backup + prune via tick()
    const backupTask = scheduler.createTask('SchedSrv', {
      name: 'Auto Backup Keep 1',
      action: 'backup',
      scheduleType: 'interval',
      intervalMinutes: 10,
      payload: { keepBackups: 1 },
      enabled: true,
    });
    const backupsDir = path.join(srvDir, 'backups');
    await fsp.mkdir(backupsDir, { recursive: true });
    await fsp.writeFile(
      path.join(backupsDir, 'world_2025-01-01_00-00-00-000Z.zip'),
      'old',
    );

    fixedNow = new Date(fixedNow.getTime() + 11 * 60_000);
    await scheduler.tick();
    const afterBackup = db.getScheduledTask(backupTask.id, 'SchedSrv')!;
    expect(afterBackup.lastStatus).toBe('success');
    const remainingZips = (await fsp.readdir(backupsDir)).filter((f) =>
      f.startsWith('world_'),
    );
    expect(remainingZips).toHaveLength(1);
    expect(notificationBus.list().length).toBeGreaterThanOrEqual(1);

    // Restart skipped when server offline
    const restartTask = scheduler.createTask('SchedSrv', {
      name: 'Nightly Restart',
      action: 'restart',
      scheduleType: 'daily',
      dailyTime: '04:00',
      payload: { countdownSeconds: 0 },
    });
    const skippedRes = await scheduler.executeTask(restartTask.id);
    expect(skippedRes.lastStatus).toBe('skipped');
    expect(restartCalls).toBe(0);

    // Restart runs when online; command runs when online
    serverOnline = true;
    const cmdTask = scheduler.createTask('SchedSrv', {
      name: 'Announce',
      action: 'command',
      scheduleType: 'interval',
      intervalMinutes: 5,
      payload: { command: 'say hello world' },
    });
    const cmdRes = await scheduler.executeTask(cmdTask.id);
    expect(cmdRes.lastStatus).toBe('success');
    expect(sentCommands).toContain('say hello world');

    const immediateRestartRes = await scheduler.executeTask(restartTask.id);
    expect(immediateRestartRes.lastStatus).toBe('success');
    expect(restartCalls).toBe(1);

    // Rename & delete schedules in SQLite
    db.renameServerSchedules('SchedSrv', 'RenamedSrv');
    expect(db.listScheduledTasks('RenamedSrv')).toHaveLength(3);
    db.deleteServerSchedules('RenamedSrv');
    expect(db.listScheduledTasks('RenamedSrv')).toHaveLength(0);

    // Countdown restart cancelled on shutdown() without invoking restart()
    const cdTask = scheduler.createTask('SchedSrv', {
      name: 'Countdown Restart',
      action: 'restart',
      scheduleType: 'interval',
      intervalMinutes: 15,
      payload: { countdownSeconds: 30, warningMessage: 'รีบูต' },
    });
    const pendingRun = scheduler.executeTask(cdTask.id);
    await new Promise((r) => setTimeout(r, 30));
    scheduler.shutdown();
    const aborted = await pendingRun;
    expect(aborted.lastStatus).toBe('skipped');
    expect(restartCalls).toBe(1);
  });

  test('WorldService handles Gamerule allowlist & snake_case fallback, broadcast sanitization, world switch 409/200, Zip upload, and mandatory-backup resetDimension', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'WorldSrv');
    await fsp.mkdir(path.join(srvDir, 'world', 'region'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world', 'DIM-1'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world_nether'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world_the_end'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'pvp_arena'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'mods'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'overworld');
    await fsp.writeFile(path.join(srvDir, 'world', 'region', 'r.0.0.mca'), 'chunk');
    await fsp.writeFile(path.join(srvDir, 'world', 'DIM-1', 'nether.mca'), 'nether');
    await fsp.writeFile(path.join(srvDir, 'world_nether', 'dim.dat'), 'paper_nether');
    await fsp.writeFile(path.join(srvDir, 'world_the_end', 'dim.dat'), 'paper_end');
    await fsp.writeFile(path.join(srvDir, 'pvp_arena', 'level.dat'), 'arena');
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'level-name=world\nenable-rcon=true\nrcon.port=25575\nrcon.password=secret\n',
    );

    const serverPaths = new ServerPaths(serversDir);
    const sentCmds: string[] = [];
    const rconClass = createMockRconFactory((cmd) => {
      if (cmd === 'worldborder get') {
        return 'The current world border is currently 2500.0 blocks wide.';
      }
      if (cmd === 'gamerule keepInventory') {
        return 'Unknown game rule keepInventory';
      }
      if (cmd === 'gamerule keep_inventory') {
        return 'Gamerule keep_inventory is currently set to: true';
      }
      if (cmd.startsWith('gamerule keepInventory ')) {
        return 'Incorrect argument for command';
      }
      if (cmd.startsWith('gamerule keep_inventory ')) {
        return 'Gamerule keep_inventory is now set to: true';
      }
      if (cmd === 'gamerule pvp' || cmd.startsWith('gamerule pvp ')) {
        return 'Unknown game rule pvp';
      }
      if (cmd.startsWith('gamerule ')) {
        return 'Gamerule is currently set to: false';
      }
      return 'OK';
    }, sentCmds);

    const rconService = new RconService({ serverPaths, rconClass });
    const backupService = new BackupService({ serverPaths, rconService });
    let isOnline = true;
    const mockProcessManager = {
      async getStatus() {
        return {
          isRunning: isOnline,
          managed: isOnline,
          state: isOnline ? 'online' : 'offline',
          uptime: '0',
          message: isOnline ? 'Online' : 'Offline',
        };
      },
    } as unknown as ProcessManager;

    const worldService = new WorldService({
      serverPaths,
      processManager: mockProcessManager,
      rconService,
      backupService,
    });

    // Online: getWorldState reads border + gamerule snake_case fallback + unsupported flag
    const state = await worldService.getWorldState('WorldSrv');
    expect(state.online).toBe(true);
    expect(state.activeWorld).toBe('world');
    expect(state.worldBorderSize).toBe(2500);
    const keepInv = state.gamerules.find((g) => g.name === 'keepInventory');
    expect(keepInv?.value).toBe(true);
    expect(keepInv?.resolvedName).toBe('keep_inventory');
    const pvpRule = state.gamerules.find((g) => g.name === 'pvp');
    expect(pvpRule?.supported).toBe(false);

    // Gamerule allowlist & snake_case set
    const ruleRes = await worldService.setGamerule('WorldSrv', 'keepInventory', true);
    expect(ruleRes.resolvedRule).toBe('keep_inventory');
    await expect(
      worldService.setGamerule('WorldSrv', 'hackRule;stop', true),
    ).rejects.toThrow();
    await expect(
      worldService.setGamerule('WorldSrv', 'randomTickSpeed', null as unknown as number),
    ).rejects.toThrow();

    // Time, Weather, Border & Broadcast JSON sanitization
    await worldService.setTime('WorldSrv', 'noon');
    await worldService.setWeather('WorldSrv', 'rain', 120);
    await worldService.setWorldBorder('WorldSrv', 4000, 30);
    await worldService.broadcastMessage('WorldSrv', {
      mode: 'title',
      message: 'สวัสดี\nผู้เล่นทุกคน',
      subtitle: 'กิจกรรมบอสเริ่มแล้ว',
      color: 'gold',
    });
    expect(sentCmds).toContain('time set noon');
    expect(sentCmds).toContain('weather rain 120');
    expect(sentCmds).toContain('worldborder set 4000 30');
    expect(sentCmds).toContain(
      'title @a subtitle {"text":"กิจกรรมบอสเริ่มแล้ว","color":"gold"}',
    );
    expect(sentCmds).toContain(
      'title @a title {"text":"สวัสดี ผู้เล่นทุกคน","color":"gold"}',
    );

    // Online conflict (409) when attempting switchWorld or resetDimension
    await expect(
      worldService.switchWorld('WorldSrv', { worldName: 'pvp_arena' }),
    ).rejects.toBeInstanceOf(WorldConflictError);
    await expect(
      worldService.resetDimension('WorldSrv', 'nether'),
    ).rejects.toBeInstanceOf(WorldConflictError);

    // Switch offline succeeds; system folder rejected
    isOnline = false;
    await expect(
      worldService.switchWorld('WorldSrv', { worldName: 'mods' }),
    ).rejects.toThrow();
    const switchRes = await worldService.switchWorld('WorldSrv', {
      worldName: 'pvp_arena',
    });
    expect(switchRes.activeWorld).toBe('pvp_arena');

    // Switch back to 'world' and test Upload ZIP (nested 1 level) + Zip Slip rejection
    await worldService.switchWorld('WorldSrv', { worldName: 'world' });

    const validZip = new AdmZip();
    validZip.addFile('skyblock/level.dat', Buffer.from('sky_dat'));
    validZip.addFile('skyblock/region/r.0.0.mca', Buffer.from('chunk'));
    const validZipBuf = validZip.toBuffer();
    const uploadOk = await worldService.uploadWorldZip('WorldSrv', 'skyblock_map', {
      name: 'skyblock.zip',
      size: validZipBuf.length,
      async arrayBuffer() {
        return Uint8Array.from(validZipBuf).buffer;
      },
    });
    expect(uploadOk.worldName).toBe('skyblock_map');
    expect(fs.existsSync(path.join(srvDir, 'skyblock_map', 'level.dat'))).toBe(true);
    expect(
      (await fsp.readdir(srvDir)).some((f) => f.startsWith('.tmp-world-upload-')),
    ).toBe(false);

    // Zip Slip archive must reject (mutate entryName because AdmZip.addFile normalizes internally)
    const evilZip = new AdmZip();
    evilZip.addFile('level.dat', Buffer.from('pwned'));
    evilZip.getEntries()[0].entryName = '../../evil.txt';
    const evilBuf = evilZip.toBuffer();
    await expect(
      worldService.uploadWorldZip('WorldSrv', 'evil_map', {
        name: 'evil.zip',
        size: evilBuf.length,
        async arrayBuffer() {
          return Uint8Array.from(evilBuf).buffer;
        },
      }),
    ).rejects.toThrow(/Zip Slip/);

    // ZIP without level.dat must reject and clean up temp directory
    const noLevelZip = new AdmZip();
    noLevelZip.addFile('readme.txt', Buffer.from('not a minecraft world'));
    const noLevelBuf = noLevelZip.toBuffer();
    await expect(
      worldService.uploadWorldZip('WorldSrv', 'bad_map', {
        name: 'bad.zip',
        size: noLevelBuf.length,
        async arrayBuffer() {
          return Uint8Array.from(noLevelBuf).buffer;
        },
      }),
    ).rejects.toThrow(/level\.dat/);
    expect(
      (await fsp.readdir(srvDir)).some((f) => f.startsWith('.tmp-world-upload-')),
    ).toBe(false);

    // resetDimension aborts if backup fails -> nether remains intact!
    const failingBackupWorldService = new WorldService({
      serverPaths,
      processManager: mockProcessManager,
      rconService,
      backupService: {
        async createBackup() {
          throw new Error('Disk Full');
        },
      } as unknown as BackupService,
    });
    await expect(
      failingBackupWorldService.resetDimension('WorldSrv', 'nether'),
    ).rejects.toThrow('Disk Full');
    expect(fs.existsSync(path.join(srvDir, 'world_nether'))).toBe(true);
    expect(fs.existsSync(path.join(srvDir, 'world', 'DIM-1'))).toBe(true);

    // resetDimension creates backup first, deletes BOTH Paper (world_nether) & Vanilla (world/DIM-1), never touches overworld
    const resetRes = await worldService.resetDimension('WorldSrv', 'nether');
    expect(resetRes.backupFile).toMatch(/^world_.*\.zip$/);
    expect(resetRes.deletedPaths).toContain('world_nether');
    expect(resetRes.deletedPaths).toContain('world/DIM-1');
    expect(fs.existsSync(path.join(srvDir, 'backups', resetRes.backupFile))).toBe(true);
    expect(fs.existsSync(path.join(srvDir, 'world_nether'))).toBe(false);
    expect(fs.existsSync(path.join(srvDir, 'world', 'DIM-1'))).toBe(false);
    // Overworld intact!
    expect(fs.existsSync(path.join(srvDir, 'world', 'level.dat'))).toBe(true);
    expect(fs.existsSync(path.join(srvDir, 'world', 'region', 'r.0.0.mca'))).toBe(true);
  });

  test('HTTP World & Scheduler API routes require Auth, propagate server rename/delete, and enforce offline guards', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'SrvA');
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.mkdir(path.join(srvDir, 'world_the_end'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'dat');
    await fsp.writeFile(path.join(srvDir, 'world_the_end', 'end.dat'), 'end');
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'level-name=world\nmotd=SrvA\n',
    );

    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'wave1-test-password',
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

    // Unauthenticated rejected
    expect((await fetch(`${baseUrl}/api/servers/SrvA/schedules`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/servers/SrvA/worlds`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/servers/SrvA/world/state`)).status).toBe(401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wave1-test-password' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const headers = {
      Cookie: `dashboard_session=${cookie}`,
      'Content-Type': 'application/json',
    };

    // Scheduler CRUD + manual trigger
    const createRes = await fetch(`${baseUrl}/api/servers/SrvA/schedules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Hourly Backup',
        action: 'backup',
        scheduleType: 'interval',
        intervalMinutes: 60,
        payload: { keepBackups: 2 },
      }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      task: { id: string; enabled: boolean };
    };
    const taskId = createdJson.task.id;

    const listRes = await fetch(`${baseUrl}/api/servers/SrvA/schedules`, { headers });
    expect(((await listRes.json()) as { tasks: unknown[] }).tasks).toHaveLength(1);

    const runRes = await fetch(
      `${baseUrl}/api/servers/SrvA/schedules/${taskId}/run`,
      { method: 'POST', headers },
    );
    expect(runRes.status).toBe(200);
    const runJson = (await runRes.json()) as { task: { lastStatus: string } };
    expect(runJson.task.lastStatus).toBe('success');

    // Rename server migrates schedules to SrvB
    const renameRes = await fetch(`${baseUrl}/api/servers/rename`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ oldName: 'SrvA', newName: 'SrvB' }),
    });
    expect(renameRes.status).toBe(200);
    const renamedList = (await (
      await fetch(`${baseUrl}/api/servers/SrvB/schedules`, { headers })
    ).json()) as { tasks: Array<{ id: string }> };
    expect(renamedList.tasks.some((t) => t.id === taskId)).toBe(true);

    // Offline world state + upload zip + reset dimension
    const worldStateJson = (await (
      await fetch(`${baseUrl}/api/servers/SrvB/world/state`, { headers })
    ).json()) as { state: { activeWorld: string; online: boolean } };
    expect(worldStateJson.state.activeWorld).toBe('world');
    expect(worldStateJson.state.online).toBe(false);

    // Calling set-time while offline returns 409 Conflict
    const offlineTimeRes = await fetch(`${baseUrl}/api/servers/SrvB/world/time`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ preset: 'day' }),
    });
    expect(offlineTimeRes.status).toBe(409);

    // Multipart upload world zip
    const worldZip = new AdmZip();
    worldZip.addFile('level.dat', Buffer.from('parkour_dat'));
    const form = new FormData();
    form.append('worldName', 'parkour');
    form.append(
      'file',
      new File([new Uint8Array(worldZip.toBuffer())], 'parkour.zip', {
        type: 'application/zip',
      }),
    );
    const uploadRes = await fetch(`${baseUrl}/api/servers/SrvB/worlds/upload`, {
      method: 'POST',
      headers: { Cookie: `dashboard_session=${cookie}` },
      body: form,
    });
    expect(uploadRes.status).toBe(200);

    const worldsJson = (await (
      await fetch(`${baseUrl}/api/servers/SrvB/worlds`, { headers })
    ).json()) as { worlds: Array<{ name: string; isActive: boolean }> };
    expect(worldsJson.worlds.map((w) => w.name)).toContain('parkour');

    // Reset The End via HTTP
    const resetRes = await fetch(
      `${baseUrl}/api/servers/SrvB/worlds/reset-dimension`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ dimension: 'end' }),
      },
    );
    expect(resetRes.status).toBe(200);
    expect(fs.existsSync(path.join(serversDir, 'SrvB', 'world_the_end'))).toBe(
      false,
    );

    // Delete server removes its schedules
    const delSrvRes = await fetch(`${baseUrl}/api/servers/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'SrvB' }),
    });
    expect(delSrvRes.status).toBe(200);
    expect(runtime.services.db.listScheduledTasks('SrvB')).toHaveLength(0);
  });
});
