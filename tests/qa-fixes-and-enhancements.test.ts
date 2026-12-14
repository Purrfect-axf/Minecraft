import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import { createConfig } from '../src/server/config.ts';
import { applyJvmConfig, readJvmConfig } from '../src/server/lib/jvm-flags.ts';
import { readPropertiesFile, writeServerProperties } from '../src/server/lib/properties.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { BackupConflictError, BackupService } from '../src/server/services/backup-service.ts';
import { FileService } from '../src/server/services/file-service.ts';
import { JavaRuntimeService, getRequiredJavaForMc } from '../src/server/services/java-runtime-service.ts';
import { PlayerService } from '../src/server/services/player-service.ts';
import { ProcessManager } from '../src/server/services/process-manager.ts';
import { RconService } from '../src/server/services/rcon-service.ts';
import { ServerInstaller } from '../src/server/services/server-installer.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(async () => {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

describe('QA Bug Fixes & Enhancements', () => {
  test('MC 26.x+ requires Java 25 and writeServerProperties supports onlineMode', async () => {
    expect(getRequiredJavaForMc('26.1')).toEqual({ minMajor: 25, recommendedMajor: 25 });
    expect(getRequiredJavaForMc('26.4')).toEqual({ minMajor: 25, recommendedMajor: 25 });

    const dir = await makeTempDir('mc-props-');
    await writeServerProperties(dir, {
      port: 25565,
      rconPort: 25575,
      rconPassword: 'pw',
      motd: 'OnlineSrv',
      onlineMode: true,
    });
    const props = await readPropertiesFile(path.join(dir, 'server.properties'));
    expect(props['online-mode']).toBe('true');

    const dir2 = await makeTempDir('mc-props-off-');
    await writeServerProperties(dir2, {
      port: 25565,
      rconPort: 25575,
      rconPassword: 'pw',
    });
    const props2 = await readPropertiesFile(path.join(dir2, 'server.properties'));
    expect(props2['online-mode']).toBe('false');
  });

  test('FileService blocks binary read, creates text files, and bulk-deletes safely', async () => {
    const root = await makeTempDir('mc-files-qa-');
    const srvDir = path.join(root, 'Srv1');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'server.jar'), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    await fsp.writeFile(path.join(srvDir, 'mystery.bin'), Buffer.from([0x41, 0x00, 0x42, 0x43]));

    const fileService = new FileService({ serverPaths: new ServerPaths(root) });

    // Binary extension rejected
    await expect(fileService.read('Srv1', 'server.jar')).rejects.toThrow(/Binary/i);
    // Null byte binary content rejected even with unknown extension
    await expect(fileService.read('Srv1', 'mystery.bin')).rejects.toThrow(/Binary/i);

    // Create text file
    const created = await fileService.createFile('Srv1', '', 'notes.txt', 'hello');
    expect(created.fileName).toBe('notes.txt');
    expect((await fileService.read('Srv1', 'notes.txt')).content).toBe('hello');

    // Duplicate create rejected (409)
    await expect(fileService.createFile('Srv1', '', 'notes.txt')).rejects.toThrow(/อยู่แล้ว/);
    // Binary create rejected (400)
    await expect(fileService.createFile('Srv1', '', 'bad.jar')).rejects.toThrow(/Binary/i);

    // Bulk delete
    await fileService.createFile('Srv1', '', 'temp1.txt', '1');
    await fileService.createFile('Srv1', '', 'temp2.txt', '2');
    const delRes = await fileService.removeMany('Srv1', ['temp1.txt', 'temp2.txt']);
    expect(delRes.deletedCount).toBe(2);
    expect(fs.existsSync(path.join(srvDir, 'temp1.txt'))).toBe(false);
    expect(fs.existsSync(path.join(srvDir, 'temp2.txt'))).toBe(false);
  });

  test('BackupService.restoreBackup creates safety backup, restores world, and blocks running server', async () => {
    const root = await makeTempDir('mc-bkp-restore-');
    const srvDir = path.join(root, 'WorldSrv');
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'server.properties'), 'level-name=world\n', 'utf8');
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'version-1', 'utf8');

    const serverPaths = new ServerPaths(root);
    const rconService = new RconService({ serverPaths });
    const backupService = new BackupService({ serverPaths, rconService });

    const created = await backupService.createBackup('WorldSrv');
    expect(created.fileName).toMatch(/^world_.*\.zip$/);

    // Mutate current world to version-2
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'version-2', 'utf8');

    // Running server must reject restore with 409
    await expect(
      backupService.restoreBackup('WorldSrv', created.fileName, {
        isServerRunning: () => true,
      }),
    ).rejects.toBeInstanceOf(BackupConflictError);

    // Offline restore succeeds, restores version-1, and creates pre-restore safety zip
    const restored = await backupService.restoreBackup('WorldSrv', created.fileName, {
      isServerRunning: () => false,
    });
    expect(restored.restoredWorlds).toContain('world');
    expect(restored.safetyBackupFile).toMatch(/^pre-restore_.*\.zip$/);
    expect(
      await fsp.readFile(path.join(srvDir, 'world', 'level.dat'), 'utf8'),
    ).toBe('version-1');
    expect(
      fs.existsSync(path.join(srvDir, 'backups', restored.safetyBackupFile!)),
    ).toBe(true);
  });

  test('PlayerService pardon works offline by updating banned-players.json', async () => {
    const root = await makeTempDir('mc-pardon-');
    const srvDir = path.join(root, 'BanSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'banned-players.json'),
      JSON.stringify([
        { uuid: 'u1', name: 'Griefer', reason: 'TNT', created: '2026-12-01', expires: 'forever' },
        { uuid: 'u2', name: 'OtherBan', reason: 'Spam', created: '2026-12-02', expires: 'forever' },
      ]),
      'utf8',
    );

    const serverPaths = new ServerPaths(root);
    const rconService = new RconService({ serverPaths });
    const playerService = new PlayerService({ serverPaths, rconService });

    const before = await playerService.getOverview('BanSrv');
    expect(before.banned.length).toBe(2);

    const res = await playerService.performAction('BanSrv', 'pardon', {
      playerName: 'Griefer',
    });
    expect(res.response).toContain('Griefer');

    const after = await playerService.getOverview('BanSrv');
    expect(after.banned.map((b) => b.name)).toEqual(['OtherBan']);
  });

  test('ProcessManager and jvm-flags support start.bat when run.bat is absent', async () => {
    const root = await makeTempDir('mc-startbat-');
    const srvDir = path.join(root, 'LegacySrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'start.bat'),
      '@echo off\r\njava -Xms2G -Xmx6G -jar fabric-server-launch.jar nogui\r\n',
      'utf8',
    );

    const serverPaths = new ServerPaths(root);
    const pm = new ProcessManager({
      serverPaths,
      rconService: new RconService({ serverPaths }),
      externalScanIntervalMs: 0,
      discordRefreshIntervalMs: 0,
    });
    const parsed = await pm.parseLaunchCommand(srvDir);
    expect(parsed.isDirectJava).toBe(true);
    expect(parsed.args).toContain('fabric-server-launch.jar');

    const jvmState = await readJvmConfig(srvDir, 16 * 1024 ** 3);
    expect(jvmState.targetFile).toBe('start.bat');
    expect(jvmState.ramGb).toBe(6);

    const applied = await applyJvmConfig(srvDir, {
      preset: 'aikar',
      ramGb: 4,
      totalRamBytes: 16 * 1024 ** 3,
    });
    expect(applied.targetFile).toBe('start.bat');
    expect(applied.backupFile).toBe('start.bat.bak');
    expect(fs.existsSync(path.join(srvDir, 'start.bat.bak'))).toBe(true);
  });

  test('JavaRuntimeService.deleteManagedJava blocks active server and deletes unused runtime', async () => {
    const root = await makeTempDir('mc-java-del-');
    const serversPath = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    const srvDir = path.join(serversPath, 'SrvJava');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'paper', gameVersion: '26.4' }),
      'utf8',
    );

    const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';
    const managed25Bin = path.join(dataDir, 'runtimes', 'java-25', 'jdk-25', 'bin');
    await fsp.mkdir(managed25Bin, { recursive: true });
    await fsp.writeFile(path.join(managed25Bin, javaExe), 'stub', 'utf8');

    const serverPaths = new ServerPaths(serversPath);
    const service = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: new ServerInstaller({ serverPaths }),
      systemSearchRoots: [],
      includePathJava: false,
      probeJavaFn: async () => 'openjdk version "25.0.1" 2025-10-21 LTS',
    });

    // Blocked when SrvJava is running with Java 25
    await expect(
      service.deleteManagedJava(25, { isServerRunning: (n) => n === 'SrvJava' }),
    ).rejects.toThrow(/กำลังใช้งานอยู่/);

    // Allowed when offline
    const deleted = await service.deleteManagedJava(25, {
      isServerRunning: () => false,
    });
    expect(deleted.deletedMajor).toBe(25);
    expect(fs.existsSync(path.join(dataDir, 'runtimes', 'java-25'))).toBe(false);
  });

  test('HTTP routes: public-join MOTD decode, auto-start toggle, files create/bulk-delete, backup restore', async () => {
    const root = await makeTempDir('mc-http-qa-');
    const serversPath = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    const srvDir = path.join(serversPath, 'HttpQA');
    await fsp.mkdir(path.join(srvDir, 'world'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'server-port=25565\nmotd=\\u00A7aHello \\u00A7bQA!\nlevel-name=world\n',
      'utf8',
    );
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'orig', 'utf8');
    await fsp.writeFile(path.join(srvDir, 'fabric-server-launch.jar'), Buffer.from([0x50, 0x4b, 0x00, 0x01]));

    const cfg = createConfig({
      isolatedEnv: true,
      loadEnv: false,
      password: 'TestPassword123!',
      serversPath,
      dataDir,
      host: '127.0.0.1',
      port: 0,
      discoveryEnabled: false,
    });
    const runtime = createDashboardRuntime(cfg, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      javaSystemSearchRoots: [],
      javaIncludePath: false,
    });
    const server: Server<WsClientData> = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => runtime.handleFetch(req, srv),
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      runtime.shutdown();
      server.stop(true);
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Login as owner
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ username: 'owner', password: 'TestPassword123!' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    const headers = {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: cookie,
    };

    // Enable public join & verify MOTD unescaping + motdFormatted
    const netRes = await fetch(`${baseUrl}/api/servers/HttpQA/network/share-config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ publicJoinEnabled: true }),
    });
    expect(netRes.status).toBe(200);
    const { shareConfig } = (await netRes.json()) as {
      shareConfig: { publicJoinToken: string };
    };
    const joinRes = await fetch(
      `${baseUrl}/api/public/join/${shareConfig.publicJoinToken}`,
    );
    expect(joinRes.status).toBe(200);
    const joinJson = (await joinRes.json()) as {
      motd: string;
      motdFormatted: string;
    };
    expect(joinJson.motd).toBe('Hello QA!');
    expect(joinJson.motdFormatted).toBe('§aHello §bQA!');

    // Ensure initial telemetry cache is populated, then toggle auto-start
    await runtime.services.telemetryService.collectSample();
    const asRes = await fetch(`${baseUrl}/api/servers/HttpQA/auto-start`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ autoStart: true }),
    });
    expect(asRes.status).toBe(200);
    const summaries = runtime.services.telemetryService.getCachedSummaries();
    const s = summaries.find((item) => item.name === 'HttpQA');
    expect(s?.autoStart).toBe(true);
    expect(s?.loader).toBe('fabric');

    // Binary file read rejected via HTTP
    const binRes = await fetch(`${baseUrl}/api/files/read`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'HttpQA', filePath: 'fabric-server-launch.jar' }),
    });
    expect(binRes.status).toBe(400);

    // Create + bulk delete via HTTP
    const createRes = await fetch(`${baseUrl}/api/files/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'HttpQA', subPath: '', fileName: 'readme.txt', content: 'hi' }),
    });
    expect(createRes.status).toBe(200);
    const bulkDelRes = await fetch(`${baseUrl}/api/files/bulk-delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'HttpQA', paths: ['readme.txt'] }),
    });
    expect(bulkDelRes.status).toBe(200);

    // Backup & Restore via HTTP
    const bkpRes = await fetch(`${baseUrl}/api/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'HttpQA' }),
    });
    expect(bkpRes.status).toBe(200);
    const { fileName } = (await bkpRes.json()) as { fileName: string };
    await fsp.writeFile(path.join(srvDir, 'world', 'level.dat'), 'changed', 'utf8');
    const restoreRes = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverName: 'HttpQA', fileName }),
    });
    expect(restoreRes.status).toBe(200);
    expect(
      await fsp.readFile(path.join(srvDir, 'world', 'level.dat'), 'utf8'),
    ).toBe('orig');
  });
});
