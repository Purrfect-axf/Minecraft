import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import {
  JavaRuntimeService,
  getRequiredJavaForMc,
  parseJavaMajorVersion,
} from '../src/server/services/java-runtime-service.ts';
import { ProcessManager } from '../src/server/services/process-manager.ts';
import type { RconService } from '../src/server/services/rcon-service.ts';
import type { ServerInstaller } from '../src/server/services/server-installer.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

describe('Feature 3: Java Version Manager', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-java-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('getRequiredJavaForMc maps MC versions across all ranges accurately', () => {
    expect(getRequiredJavaForMc('1.12.2')).toEqual({
      minMajor: 8,
      recommendedMajor: 8,
      maxMajor: 17,
    });
    expect(getRequiredJavaForMc('1.16.5')).toEqual({
      minMajor: 8,
      recommendedMajor: 8,
      maxMajor: 17,
    });
    expect(getRequiredJavaForMc('1.17.1')).toEqual({
      minMajor: 16,
      recommendedMajor: 17,
    });
    expect(getRequiredJavaForMc('1.18.2')).toEqual({
      minMajor: 17,
      recommendedMajor: 17,
    });
    expect(getRequiredJavaForMc('1.20.4')).toEqual({
      minMajor: 17,
      recommendedMajor: 17,
    });
    expect(getRequiredJavaForMc('1.20.5')).toEqual({
      minMajor: 21,
      recommendedMajor: 21,
    });
    expect(getRequiredJavaForMc('1.21.4')).toEqual({
      minMajor: 21,
      recommendedMajor: 21,
    });
    expect(getRequiredJavaForMc('26.1')).toEqual({
      minMajor: 25,
      recommendedMajor: 25,
    });
    expect(getRequiredJavaForMc('26.4')).toEqual({
      minMajor: 25,
      recommendedMajor: 25,
    });
    expect(getRequiredJavaForMc(undefined)).toEqual({
      minMajor: 17,
      recommendedMajor: 21,
    });
  });

  test('parseJavaMajorVersion parses Java 8, 17, 21 outputs cleanly', () => {
    expect(
      parseJavaMajorVersion('java version "1.8.0_412"\nJava(TM) SE Runtime'),
    ).toBe(8);
    expect(
      parseJavaMajorVersion('openjdk version "17.0.12" 2024-07-16'),
    ).toBe(17);
    expect(
      parseJavaMajorVersion('openjdk version "21.0.5" 2024-10-15 LTS'),
    ).toBe(21);
    expect(parseJavaMajorVersion('not a java version')).toBeNull();
  });

  test('validateJavaExecutable rejects unsafe names, shell metacharacters, and missing files', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const serverPaths = new ServerPaths(serversDir);
    const svc = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: {
        getServerMeta: async () => null,
      } as unknown as ServerInstaller,
      probeJavaFn: async () => 'openjdk version "21.0.5"',
      systemSearchRoots: [],
      includePathJava: false,
    });

    const badExe = path.join(root, 'notepad.exe');
    await fsp.writeFile(badExe, 'dummy');
    await expect(svc.validateJavaExecutable(badExe)).rejects.toThrow();

    await expect(
      svc.validateJavaExecutable('C:\\java\\bin\\java.exe & calc'),
    ).rejects.toThrow();

    await expect(
      svc.validateJavaExecutable(path.join(root, 'missing', 'java.exe')),
    ).rejects.toThrow();

    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';
    const goodDir = path.join(root, 'custom-jdk', 'bin');
    await fsp.mkdir(goodDir, { recursive: true });
    const goodExe = path.join(goodDir, exeName);
    await fsp.writeFile(goodExe, 'dummy-java');

    const validated = await svc.validateJavaExecutable(goodExe);
    expect(validated.major).toBe(21);
    expect(validated.path).toBe(path.resolve(goodExe));
  });

  test('validateJavaExecutable and setServerJavaPath accept JDK home and bin folders and reject folders without Java', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const serverPaths = new ServerPaths(serversDir);
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const srvDir = path.join(serversDir, 'FolderJavaSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'fabric', gameVersion: '1.21.4' }),
      'utf8',
    );

    const jdkHome = path.join(root, 'temurin-21');
    const jdkBin = path.join(jdkHome, 'bin');
    await fsp.mkdir(jdkBin, { recursive: true });
    const javaExe = path.join(jdkBin, exeName);
    await fsp.writeFile(javaExe, 'fake-java-21');

    const emptyFolder = path.join(root, 'not-java-dir');
    await fsp.mkdir(emptyFolder, { recursive: true });

    const svc = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: {
        getServerMeta: async (name: string) => {
          const raw = await fsp.readFile(
            path.join(serversDir, name, '.panel-meta.json'),
            'utf8',
          );
          return JSON.parse(raw);
        },
      } as unknown as ServerInstaller,
      probeJavaFn: async () => 'openjdk version "21.0.5"',
      systemSearchRoots: [],
      includePathJava: false,
    });

    // JDK home folder resolves to bin/java(.exe)
    const fromHome = await svc.validateJavaExecutable(jdkHome);
    expect(fromHome.major).toBe(21);
    expect(fromHome.path).toBe(path.resolve(javaExe));

    // bin folder resolves directly to java(.exe)
    const fromBin = await svc.validateJavaExecutable(jdkBin);
    expect(fromBin.major).toBe(21);
    expect(fromBin.path).toBe(path.resolve(javaExe));

    // Empty folder is rejected
    await expect(svc.validateJavaExecutable(emptyFolder)).rejects.toMatchObject({
      status: 400,
    });

    // setServerJavaPath with JDK home saves executable path into .panel-meta.json
    const status = await svc.setServerJavaPath('FolderJavaSrv', jdkHome);
    expect(status.configuredJavaPath).toBe(path.resolve(javaExe));
    expect(status.compatible).toBe(true);

    const savedMeta = JSON.parse(
      await fsp.readFile(path.join(srvDir, '.panel-meta.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(savedMeta.javaPath).toBe(path.resolve(javaExe));
  });

  test('installManagedJava verifies SHA-256, rejects bad checksum/URL/major, and installs into <dataDir>/runtimes/java-<major>', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const serverPaths = new ServerPaths(serversDir);
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const zip = new AdmZip();
    zip.addFile(`jdk-21.0.5+11-jre/bin/${exeName}`, Buffer.from('fake-jre-bin'));
    const zipBuffer = zip.toBuffer();
    const validSha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

    let checksumMode: 'valid' | 'bad' | 'bad-host' | 'http' = 'valid';

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.adoptium.net/v3/assets/latest/21/hotspot')) {
        const link =
          checksumMode === 'bad-host'
            ? 'https://evil.example.com/java21.zip'
            : checksumMode === 'http'
              ? 'http://github.com/adoptium/java21.zip'
              : 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.5/OpenJDK21U-jre_x64.zip';
        return new Response(
          JSON.stringify([
            {
              binary: {
                package: {
                  name: 'OpenJDK21U-jre_x64.zip',
                  link,
                  checksum:
                    checksumMode === 'bad'
                      ? '0'.repeat(64)
                      : validSha256,
                },
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://github.com/adoptium/')) {
        return new Response(new Uint8Array(zipBuffer), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: {
        getServerMeta: async () => ({ loader: 'fabric', gameVersion: '1.21.1' }),
      } as unknown as ServerInstaller,
      fetchFn: mockFetch,
      probeJavaFn: async () => 'openjdk version "21.0.5"',
      systemSearchRoots: [],
      includePathJava: false,
    });

    // Unsupported major rejected
    await expect(svc.installManagedJava(99)).rejects.toThrow();
    await expect(svc.installManagedJava(7)).rejects.toThrow();

    // Bad SHA-256 rejected
    checksumMode = 'bad';
    await expect(svc.installManagedJava(21)).rejects.toThrow(/SHA-256/);

    // Non-allowlist host rejected
    checksumMode = 'bad-host';
    await expect(svc.installManagedJava(21)).rejects.toThrow();

    // Non-HTTPS rejected
    checksumMode = 'http';
    await expect(svc.installManagedJava(21)).rejects.toThrow(/HTTPS/);

    // Valid download + SHA-256 succeeds
    checksumMode = 'valid';
    const installed = await svc.installManagedJava(21);
    expect(installed.major).toBe(21);
    expect(installed.source).toBe('managed');
    expect(fs.existsSync(installed.path)).toBe(true);
    expect(installed.path.startsWith(path.join(dataDir, 'runtimes', 'java-21'))).toBe(
      true,
    );

    const runtimes = await svc.listRuntimes(true);
    expect(runtimes.some((r) => r.source === 'managed' && r.major === 21)).toBe(
      true,
    );
  });

  test('getAvailableCatalog loads Adoptium releases dynamically, installs latest Java (e.g. 27), and falls back offline', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const serverPaths = new ServerPaths(serversDir);
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const srvDir = path.join(serversDir, 'LatestSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'paper', gameVersion: '1.21.4' }),
    );

    const zip = new AdmZip();
    zip.addFile(`jdk-27.0.1+1-jre/bin/${exeName}`, Buffer.from('fake-jre-27'));
    const zipBuffer = zip.toBuffer();
    const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

    let catalogFails = false;
    let catalogCalls = 0;

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.adoptium.net/v3/info/available_releases')) {
        catalogCalls += 1;
        if (catalogFails) {
          throw new Error('offline');
        }
        return new Response(
          JSON.stringify({
            available_releases: [8, 11, 16, 17, 21, 25, 26, 27],
            available_lts_releases: [8, 11, 17, 21, 25],
            most_recent_feature_release: 27,
            most_recent_lts: 25,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('api.adoptium.net/v3/assets/latest/27/hotspot')) {
        return new Response(
          JSON.stringify([
            {
              binary: {
                package: {
                  name: 'OpenJDK27U-jre_x64.zip',
                  link: 'https://github.com/adoptium/temurin27-binaries/releases/download/jdk-27/OpenJDK27U-jre_x64.zip',
                  checksum: sha256,
                },
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://github.com/adoptium/temurin27-binaries/')) {
        return new Response(new Uint8Array(zipBuffer), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: {
        getServerMeta: async () => ({ loader: 'paper', gameVersion: '1.21.4' }),
      } as unknown as ServerInstaller,
      fetchFn: mockFetch,
      probeJavaFn: async () => 'openjdk version "27.0.1"',
      systemSearchRoots: [],
      includePathJava: false,
    });

    const status = await svc.getServerJavaStatus('LatestSrv');
    expect(status.catalogSource).toBe('adoptium');
    expect(status.installableMajors).toEqual([8, 11, 16, 17, 21, 25, 26, 27]);
    expect(status.ltsMajors).toEqual([8, 11, 17, 21, 25]);
    expect(status.latestMajor).toBe(27);
    expect(status.latestLtsMajor).toBe(25);
    expect(catalogCalls).toBe(1);

    // Cached on second read
    await svc.getAvailableCatalog();
    expect(catalogCalls).toBe(1);

    // Install latest non-LTS version (27)
    const installed27 = await svc.installManagedJava(27);
    expect(installed27.major).toBe(27);
    expect(installed27.source).toBe('managed');
    expect(fs.existsSync(installed27.path)).toBe(true);

    // Offline fallback on force refresh
    catalogFails = true;
    const fallbackStatus = await svc.getServerJavaStatus('LatestSrv', true);
    expect(fallbackStatus.catalogSource).toBe('fallback');
    expect(fallbackStatus.installableMajors).toEqual([8, 11, 16, 17, 21, 25]);
    expect(fallbackStatus.latestMajor).toBe(25);
    expect(fallbackStatus.ltsMajors).toEqual([8, 11, 17, 21, 25]);
  });

  test('ProcessManager uses resolved Java path for direct Java and sets PATH/JAVA_HOME for run.bat', async () => {
    const { serversDir, dataDir } = await makeTempWorkspace();
    const serverPaths = new ServerPaths(serversDir);
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const managedBin = path.join(dataDir, 'runtimes', 'java-21', 'bin');
    await fsp.mkdir(managedBin, { recursive: true });
    const managedJavaExe = path.join(managedBin, exeName);
    await fsp.writeFile(managedJavaExe, 'dummy-java-21');

    // Direct server.jar server
    const srvDirect = path.join(serversDir, 'DirectSrv');
    await fsp.mkdir(srvDirect, { recursive: true });
    await fsp.writeFile(path.join(srvDirect, 'server.jar'), 'jar');
    await fsp.writeFile(
      path.join(srvDirect, '.panel-meta.json'),
      JSON.stringify({ loader: 'paper', gameVersion: '1.21.4' }),
    );

    // Non-direct run.bat server (e.g. Forge @libraries/args)
    const srvBat = path.join(serversDir, 'BatSrv');
    await fsp.mkdir(srvBat, { recursive: true });
    await fsp.writeFile(
      path.join(srvBat, 'run.bat'),
      '@echo off\r\ncustom_wrapper.bat\r\n',
    );
    await fsp.writeFile(
      path.join(srvBat, '.panel-meta.json'),
      JSON.stringify({ loader: 'forge', gameVersion: '1.21.4' }),
    );

    const javaSvc = new JavaRuntimeService({
      dataDir,
      serverPaths,
      serverInstaller: {
        getServerMeta: async (name: string) => {
          const raw = await fsp.readFile(
            path.join(serversDir, name, '.panel-meta.json'),
            'utf8',
          );
          return JSON.parse(raw);
        },
      } as unknown as ServerInstaller,
      probeJavaFn: async () => 'openjdk version "21.0.5"',
      systemSearchRoots: [],
      includePathJava: false,
    });

    const capturedSpawns: Array<{
      command: string;
      args: string[];
      env?: NodeJS.ProcessEnv;
    }> = [];

    const fakeSpawn = ((command: string, args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
      capturedSpawns.push({ command, args, env: opts?.env });
      const ee = new EventEmitter();
      Object.assign(ee, {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
        pid: 99999,
        exitCode: null,
        unref: () => ee,
      });
      // Emit exit soon after so no lingering handle
      queueMicrotask(() => {
        ee.emit('exit', 0);
      });
      return ee as unknown as import('node:child_process').ChildProcess;
    }) as unknown as typeof import('node:child_process').spawn;

    const fakeRcon = {
      resetTpsSupport: () => {},
      invalidateConnection: async () => {},
      isTpsSupported: () => false,
    } as unknown as RconService;

    const pm = new ProcessManager({
      serverPaths,
      rconService: fakeRcon,
      javaRuntimeService: javaSvc,
      spawnFn: fakeSpawn,
      externalScanIntervalMs: 0,
      discordRefreshIntervalMs: 0,
    });
    cleanups.push(() => pm.shutdown());

    await pm.start('DirectSrv', { manual: true, notifyDiscord: false });
    expect(capturedSpawns[0].command).toBe(path.resolve(managedJavaExe));

    if (process.platform === 'win32') {
      await pm.start('BatSrv', { manual: true, notifyDiscord: false });
      expect(capturedSpawns[1].command).toBe('cmd.exe');
      expect(capturedSpawns[1].env?.JAVA_HOME).toBe(
        path.resolve(dataDir, 'runtimes', 'java-21'),
      );
      expect(capturedSpawns[1].env?.PATH?.startsWith(path.resolve(managedBin))).toBe(
        true,
      );
    }
  });

  test('Java HTTP routes support listing, installing, per-server config preserving .panel-meta.json, and RBAC', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const exeName = process.platform === 'win32' ? 'java.exe' : 'java';

    const srvDir = path.join(serversDir, 'JavaSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({
        loader: 'forge',
        gameVersion: '1.12.2',
        customField: 'keep-me',
      }),
      'utf8',
    );

    const detectedBin = path.join(root, 'detected-jdk-17', 'bin');
    await fsp.mkdir(detectedBin, { recursive: true });
    const java17Exe = path.join(detectedBin, exeName);
    await fsp.writeFile(java17Exe, 'fake-17');

    const zip8 = new AdmZip();
    zip8.addFile(`jdk8u412/bin/${exeName}`, Buffer.from('fake-java-8'));
    const zip8Buf = zip8.toBuffer();
    const sha8 = crypto.createHash('sha256').update(zip8Buf).digest('hex');

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.adoptium.net/v3/assets/latest/8/hotspot')) {
        return new Response(
          JSON.stringify([
            {
              binary: {
                package: {
                  name: 'OpenJDK8U-jre.zip',
                  link: 'https://github.com/adoptium/temurin8/jre8.zip',
                  checksum: sha8,
                },
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://github.com/adoptium/temurin8/jre8.zip') {
        return new Response(new Uint8Array(zip8Buf), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const mockProbe = async (p: string) => {
      const rel = path.relative(root, p).toLowerCase();
      if (rel.includes('java-8') || rel.includes('jdk8') || rel.includes('extracted')) {
        return 'openjdk version "1.8.0_412"';
      }
      return 'openjdk version "17.0.12"';
    };

    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'owner-java-password',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      curseforgeApiKey: '',
      publicHost: '',
      allowedOrigins: [],
      maxUploadMb: 50,
      maxUploadBytes: 50 * 1024 * 1024,
    };

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
      javaFetchFn: mockFetch,
      javaProbeFn: mockProbe,
      javaSystemSearchRoots: [path.join(root, 'detected-jdk-17')],
      javaIncludePath: false,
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
      Cookie: await login({ password: 'owner-java-password' }),
    };

    await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'viewerjava',
        role: 'viewer',
        password: 'viewerpassword99',
      }),
    });
    const viewerHeaders = {
      'Content-Type': 'application/json',
      Cookie: await login({
        username: 'viewerjava',
        password: 'viewerpassword99',
      }),
    };

    // Initially only Java 17 is detected -> Forge 1.12.2 warns incompatible
    const initStatusRes = await fetch(
      `${baseUrl}/api/servers/JavaSrv/java/status`,
      { headers: viewerHeaders },
    );
    expect(initStatusRes.status).toBe(200);
    const initStatus = (await initStatusRes.json()) as {
      recommendedMajor: number;
      compatible: boolean;
      warning: string | null;
      runtimes: Array<{ major: number }>;
    };
    expect(initStatus.recommendedMajor).toBe(8);
    expect(initStatus.compatible).toBe(false);
    expect(initStatus.warning).toBeTruthy();

    // Viewer cannot install Java or set server Java
    expect(
      (
        await fetch(`${baseUrl}/api/java/install`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ major: 8 }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/servers/JavaSrv/java`, {
          method: 'PUT',
          headers: viewerHeaders,
          body: JSON.stringify({ javaPath: java17Exe }),
        })
      ).status,
    ).toBe(403);

    // Owner installs Java 8 -> now auto-resolves to Java 8 and becomes compatible!
    const installRes = await fetch(`${baseUrl}/api/java/install`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ major: 8 }),
    });
    expect(installRes.status).toBe(200);

    const afterStatusRes = await fetch(
      `${baseUrl}/api/servers/JavaSrv/java/status`,
      { headers: ownerHeaders },
    );
    const afterStatus = (await afterStatusRes.json()) as {
      compatible: boolean;
      resolvedRuntime: { major: number; path: string } | null;
    };
    expect(afterStatus.compatible).toBe(true);
    expect(afterStatus.resolvedRuntime?.major).toBe(8);

    // Owner explicitly sets Java 17 -> preserves .panel-meta.json fields and warns incompatible
    const setRes = await fetch(`${baseUrl}/api/servers/JavaSrv/java`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ javaPath: java17Exe }),
    });
    expect(setRes.status).toBe(200);
    const setJson = (await setRes.json()) as {
      compatible: boolean;
      configuredJavaPath: string;
    };
    expect(setJson.compatible).toBe(false);
    expect(setJson.configuredJavaPath).toBe(path.resolve(java17Exe));

    const savedMeta = JSON.parse(
      await fsp.readFile(path.join(srvDir, '.panel-meta.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(savedMeta.customField).toBe('keep-me');
    expect(savedMeta.loader).toBe('forge');
    expect(savedMeta.gameVersion).toBe('1.12.2');
    expect(savedMeta.javaPath).toBe(path.resolve(java17Exe));

    // Reset back to auto ('') -> compatible with Java 8 again
    const resetRes = await fetch(`${baseUrl}/api/servers/JavaSrv/java`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ javaPath: '' }),
    });
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as {
      compatible: boolean;
      configuredJavaPath: string;
      resolvedRuntime: { major: number } | null;
    };
    expect(resetJson.configuredJavaPath).toBe('');
    expect(resetJson.compatible).toBe(true);
    expect(resetJson.resolvedRuntime?.major).toBe(8);

    // GET /api/java/runtimes
    const runtimesRes = await fetch(`${baseUrl}/api/java/runtimes?refresh=true`, {
      headers: viewerHeaders,
    });
    expect(runtimesRes.status).toBe(200);
    const runtimesJson = (await runtimesRes.json()) as {
      runtimes: Array<{ major: number }>;
    };
    expect(runtimesJson.runtimes.some((r) => r.major === 8)).toBe(true);
    expect(runtimesJson.runtimes.some((r) => r.major === 17)).toBe(true);
  });
});
