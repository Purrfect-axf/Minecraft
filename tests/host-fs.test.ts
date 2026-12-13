import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import { createConfig, type DashboardConfig } from '../src/server/config.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { HostFsService } from '../src/server/services/host-fs-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';
import type { HostFsListResponse } from '../src/shared/types.ts';

describe('Web Directory Browser (HostFsService & Routes)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-hostfs-'));
    const appRoot = path.join(root, 'app');
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(appRoot, { recursive: true });
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, appRoot, serversDir, dataDir };
  }

  test('listDirectories lists subdirs sorted A-Z, filters files/hidden, handles truncation, and builds breadcrumbs', async () => {
    const { root, appRoot, serversDir } = await makeTempWorkspace();
    const browseDir = path.join(root, 'browse');
    await fsp.mkdir(path.join(browseDir, 'zeta'), { recursive: true });
    await fsp.mkdir(path.join(browseDir, 'Alpha'), { recursive: true });
    await fsp.mkdir(path.join(browseDir, 'beta'), { recursive: true });
    await fsp.mkdir(path.join(browseDir, '.hidden-dir'), { recursive: true });
    await fsp.writeFile(path.join(browseDir, 'not-a-folder.txt'), 'hello');

    const svc = new HostFsService({
      appRoot,
      serverPaths: new ServerPaths(serversDir),
    });

    if (process.platform === 'win32') {
      const drives = await svc.listDirectories('');
      expect(drives.isRoot).toBe(true);
      expect(drives.currentPath).toBe('');
      expect(drives.parentPath).toBeNull();
      expect(drives.breadcrumbs).toEqual([]);
      expect(drives.entries.length).toBeGreaterThan(0);
      expect(drives.entries.every((e) => e.isDrive === true)).toBe(true);
    }

    const res = await svc.listDirectories(browseDir);
    expect(res.isRoot).toBe(false);
    expect(res.currentPath).toBe(path.resolve(browseDir));
    expect(res.parentPath).toBe(path.dirname(path.resolve(browseDir)));
    expect(res.entries.map((e) => e.name)).toEqual(['Alpha', 'beta', 'zeta']);
    expect(res.truncated).toBe(false);
    expect(res.breadcrumbs.length).toBeGreaterThanOrEqual(2);
    expect(res.breadcrumbs[res.breadcrumbs.length - 1]).toEqual({
      label: 'browse',
      path: path.resolve(browseDir),
    });
    expect(res.quickPaths.some((q) => q.kind === 'servers')).toBe(true);
    expect(res.quickPaths.some((q) => q.kind === 'app')).toBe(true);

    const hiddenRes = await svc.listDirectories(browseDir, { showHidden: true });
    expect(hiddenRes.entries.map((e) => e.name)).toEqual([
      '.hidden-dir',
      'Alpha',
      'beta',
      'zeta',
    ]);

    if (process.platform === 'win32') {
      const driveRoot = path.parse(browseDir).root;
      const rootRes = await svc.listDirectories(driveRoot);
      expect(rootRes.parentPath).toBe('');
      expect(rootRes.isRoot).toBe(false);
    }

    // Truncation at 500 entries
    const manyDir = path.join(root, 'many');
    await fsp.mkdir(manyDir, { recursive: true });
    await Promise.all(
      Array.from({ length: 505 }, (_, i) =>
        fsp.mkdir(path.join(manyDir, `dir-${String(i).padStart(3, '0')}`)),
      ),
    );
    const manyRes = await svc.listDirectories(manyDir);
    expect(manyRes.entries.length).toBe(500);
    expect(manyRes.truncated).toBe(true);

    // Invalid inputs
    await expect(
      svc.listDirectories(path.join(browseDir, 'missing-dir')),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      svc.listDirectories(path.join(browseDir, 'not-a-folder.txt')),
    ).rejects.toMatchObject({ status: 400 });
    await expect(svc.listDirectories('C:\\bad\0path')).rejects.toMatchObject({
      status: 400,
    });
  });

  test('listDirectories detects Java executables in mode="java"', async () => {
    const { root, appRoot, serversDir } = await makeTempWorkspace();
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const javaRoot = path.join(root, 'java-vendors');
    const jdkHome = path.join(javaRoot, 'jdk-21');
    const directBin = path.join(javaRoot, 'direct-bin');
    const emptyDir = path.join(javaRoot, 'empty');

    await fsp.mkdir(path.join(jdkHome, 'bin'), { recursive: true });
    await fsp.writeFile(path.join(jdkHome, 'bin', exeName), 'fake-java');

    await fsp.mkdir(directBin, { recursive: true });
    await fsp.writeFile(path.join(directBin, exeName), 'fake-java');

    await fsp.mkdir(emptyDir, { recursive: true });

    const svc = new HostFsService({
      appRoot,
      serverPaths: new ServerPaths(serversDir),
      extraJavaQuickRoots: [javaRoot],
    });

    const vendorList = await svc.listDirectories(javaRoot, { mode: 'java' });
    expect(vendorList.hasJava).toBe(false);
    expect(vendorList.quickPaths.some((q) => q.kind === 'java')).toBe(true);
    expect(vendorList.entries).toEqual([
      { name: 'direct-bin', path: directBin, hasJava: true },
      { name: 'empty', path: emptyDir, hasJava: false },
      { name: 'jdk-21', path: jdkHome, hasJava: true },
    ]);

    const insideJdk = await svc.listDirectories(jdkHome, { mode: 'java' });
    expect(insideJdk.hasJava).toBe(true);
    expect(insideJdk.entries).toEqual([
      { name: 'bin', path: path.join(jdkHome, 'bin'), hasJava: true },
    ]);
  });

  test('createDirectory creates valid folders and rejects duplicates, traversal, illegal chars, and Windows reserved names', async () => {
    const { root, appRoot, serversDir } = await makeTempWorkspace();
    const svc = new HostFsService({
      appRoot,
      serverPaths: new ServerPaths(serversDir),
    });

    const created = await svc.createDirectory(root, 'MyServers');
    expect(created).toEqual({
      path: path.join(root, 'MyServers'),
      name: 'MyServers',
    });

    await expect(svc.createDirectory(root, 'MyServers')).rejects.toMatchObject({
      status: 409,
    });

    const invalidNames = [
      '',
      '   ',
      '..',
      'foo..bar',
      'a/b',
      'a\\b',
      'bad:name',
      'bad*name',
      'bad?name',
      'bad<name>',
      'bad|name',
      'bad"name',
      'trailing.',
      'CON',
      'prn',
      'NUL',
      'COM1',
      'lpt9',
      'con.txt',
      'a'.repeat(101),
      'bad\nname',
    ];
    for (const bad of invalidNames) {
      await expect(svc.createDirectory(root, bad)).rejects.toMatchObject({
        status: 400,
      });
    }

    await expect(
      svc.createDirectory(path.join(root, 'does-not-exist'), 'NewDir'),
    ).rejects.toMatchObject({ status: 404 });
  });

  test('Setup FS routes enforce localhost + setupRequired, and System FS routes enforce owner-only RBAC', async () => {
    const { root, appRoot, serversDir, dataDir } = await makeTempWorkspace();

    // 1. Setup mode from localhost
    const setupConfig = createConfig({
      loadEnv: false,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot,
      envPath: path.join(root, 'setup.env'),
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      host: '127.0.0.1',
      port: 0,
    });
    const setupRuntime = createDashboardRuntime(setupConfig, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
      testRemoteIp: '127.0.0.1',
    });
    const setupServer: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return setupRuntime.handleFetch(req, srv);
      },
      websocket: setupRuntime.websocket,
    });
    cleanups.push(() => {
      setupRuntime.shutdown();
      setupServer.stop(true);
    });

    const setupBaseUrl = `http://127.0.0.1:${setupServer.port}`;
    const setupListRes = await fetch(
      `${setupBaseUrl}/api/setup/fs/list?path=${encodeURIComponent(root)}`,
    );
    expect(setupListRes.status).toBe(200);
    const setupListJson = (await setupListRes.json()) as HostFsListResponse;
    expect(setupListJson.success).toBe(true);
    expect(setupListJson.entries.some((e) => e.name === 'servers')).toBe(true);

    const setupMkdirRes = await fetch(`${setupBaseUrl}/api/setup/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath: root, folderName: 'SetupPicked' }),
    });
    expect(setupMkdirRes.status).toBe(200);

    // 2. Setup mode from non-localhost (even with spoofed XFF) -> 403
    expect(
      (
        await setupRuntime.app.fetch(
          new Request(`${setupBaseUrl}/api/setup/fs/list`, {
            headers: { 'X-Forwarded-For': '127.0.0.1' },
          }),
          { peerIp: '192.168.1.99', clientIp: '192.168.1.99' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await setupRuntime.app.fetch(
          new Request(`${setupBaseUrl}/api/setup/fs/mkdir`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': '127.0.0.1',
            },
            body: JSON.stringify({ parentPath: root, folderName: 'Blocked' }),
          }),
          { peerIp: '192.168.1.99', clientIp: '192.168.1.99' },
        )
      ).status,
    ).toBe(403);

    // 3. Configured mode: setup FS routes return 409, system FS routes allow owner only
    const activeConfig: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'owner-fs-password',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      curseforgeApiKey: '',
      publicHost: '',
      allowedOrigins: [],
      maxUploadMb: 50,
      maxUploadBytes: 50 * 1024 * 1024,
      appRoot,
      setupRequired: false,
    };
    const runtime = createDashboardRuntime(activeConfig, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
      testRemoteIp: '127.0.0.1',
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

    // Post-setup lock on /api/setup/fs/*
    expect((await fetch(`${baseUrl}/api/setup/fs/list`)).status).toBe(409);
    expect(
      (
        await fetch(`${baseUrl}/api/setup/fs/mkdir`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentPath: root, folderName: 'Blocked2' }),
        })
      ).status,
    ).toBe(409);

    // Unauthenticated -> 401
    expect((await fetch(`${baseUrl}/api/system/fs/list`)).status).toBe(401);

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
      Cookie: await login({ password: 'owner-fs-password' }),
    };

    for (const [uname, role] of [
      ['adminfs', 'admin'],
      ['modfs', 'moderator'],
      ['viewfs', 'viewer'],
    ] as const) {
      await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          username: uname,
          role,
          password: `${uname}-pass-123`,
        }),
      });
      const cookie = await login({
        username: uname,
        password: `${uname}-pass-123`,
      });
      const headers = { 'Content-Type': 'application/json', Cookie: cookie };
      expect(
        (
          await fetch(
            `${baseUrl}/api/system/fs/list?path=${encodeURIComponent(root)}`,
            { headers },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${baseUrl}/api/system/fs/mkdir`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ parentPath: root, folderName: `No-${role}` }),
          })
        ).status,
      ).toBe(403);
    }

    // Owner succeeds
    const ownerList = await fetch(
      `${baseUrl}/api/system/fs/list?path=${encodeURIComponent(root)}`,
      { headers: ownerHeaders },
    );
    expect(ownerList.status).toBe(200);
    const ownerListJson = (await ownerList.json()) as HostFsListResponse;
    expect(ownerListJson.entries.some((e) => e.name === 'SetupPicked')).toBe(
      true,
    );

    const ownerMkdir = await fetch(`${baseUrl}/api/system/fs/mkdir`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ parentPath: root, folderName: 'OwnerCreated' }),
    });
    expect(ownerMkdir.status).toBe(200);
    const ownerMkdirJson = (await ownerMkdir.json()) as {
      success: boolean;
      path: string;
    };
    expect(ownerMkdirJson.path).toBe(path.join(root, 'OwnerCreated'));

    const auditRes = await fetch(`${baseUrl}/api/audit?action=system.fs_mkdir`, {
      headers: ownerHeaders,
    });
    const auditJson = (await auditRes.json()) as {
      entries: Array<{ action: string }>;
    };
    expect(auditJson.entries.length).toBeGreaterThanOrEqual(1);
  });
});
