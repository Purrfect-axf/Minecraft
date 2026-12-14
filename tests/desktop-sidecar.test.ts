import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import { createConfig, resolveAppRoot } from '../src/server/config.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

describe('Desktop Sidecar Mode (MC_APP_ROOT, MC_DESKTOP_MODE, /api/health)', () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    for (const dir of tempDirs.splice(0)) {
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  test('resolveAppRoot and createConfig honor MC_APP_ROOT & MC_DESKTOP_MODE=1 when not isolated', async () => {
    const tempParent = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-desk-'));
    tempDirs.push(tempParent);
    const customAppRoot = path.join(tempParent, 'MC Server Cockpit');

    const prevAppRoot = process.env.MC_APP_ROOT;
    const prevDesktopMode = process.env.MC_DESKTOP_MODE;
    const prevServersPath = process.env.MC_SERVERS_PATH;
    const prevDataDir = process.env.MC_DATA_DIR;
    const prevPassword = process.env.DASHBOARD_PASSWORD;
    try {
      process.env.MC_APP_ROOT = customAppRoot;
      process.env.MC_DESKTOP_MODE = '1';
      delete process.env.MC_SERVERS_PATH;
      delete process.env.MC_DATA_DIR;
      delete process.env.DASHBOARD_PASSWORD;

      expect(resolveAppRoot()).toBe(path.resolve(customAppRoot));
      expect(fs.existsSync(customAppRoot)).toBe(false);

      const cfg = createConfig({ loadEnv: false, allowSetupMode: true });
      expect(fs.existsSync(customAppRoot)).toBe(true);
      expect(cfg.appRoot).toBe(path.resolve(customAppRoot));
      expect(cfg.envPath).toBe(path.join(customAppRoot, '.env'));
      expect(cfg.dataDir).toBe(path.join(customAppRoot, 'data'));
      expect(cfg.serversPath).toBe(path.join(customAppRoot, 'servers'));
      expect(cfg.desktopMode).toBe(true);

      // isolatedEnv ignores MC_APP_ROOT and MC_DESKTOP_MODE from process.env
      const isolatedCfg = createConfig({
        loadEnv: false,
        isolatedEnv: true,
        allowSetupMode: true,
        appRoot: tempParent,
      });
      expect(isolatedCfg.appRoot).toBe(path.resolve(tempParent));
      expect(isolatedCfg.desktopMode).toBe(false);
    } finally {
      if (prevAppRoot === undefined) delete process.env.MC_APP_ROOT;
      else process.env.MC_APP_ROOT = prevAppRoot;

      if (prevDesktopMode === undefined) delete process.env.MC_DESKTOP_MODE;
      else process.env.MC_DESKTOP_MODE = prevDesktopMode;

      if (prevServersPath === undefined) delete process.env.MC_SERVERS_PATH;
      else process.env.MC_SERVERS_PATH = prevServersPath;

      if (prevDataDir === undefined) delete process.env.MC_DATA_DIR;
      else process.env.MC_DATA_DIR = prevDataDir;

      if (prevPassword === undefined) delete process.env.DASHBOARD_PASSWORD;
      else process.env.DASHBOARD_PASSWORD = prevPassword;
    }
  });

  test('GET /api/health returns desktopMode and listening port', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-health-'));
    tempDirs.push(tempRoot);
    const distDir = path.join(tempRoot, 'dist');
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(path.join(distDir, 'index.html'), '<html></html>', 'utf8');

    const config = createConfig({
      loadEnv: false,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot: tempRoot,
      envPath: path.join(tempRoot, '.env'),
      serversPath: path.join(tempRoot, 'servers'),
      dataDir: path.join(tempRoot, 'data'),
      distDir,
      host: '127.0.0.1',
      port: 0,
      desktopMode: true,
      discoveryEnabled: false,
    });

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    if (server.port) {
      runtime.setListeningPort(server.port);
    }
    cleanups.push(() => {
      server.stop(true);
      runtime.shutdown();
    });

    const res = await fetch(`http://127.0.0.1:${server.port}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      ok: boolean;
      setupRequired: boolean;
      desktopMode: boolean;
      port: number;
    };
    expect(body.success).toBe(true);
    expect(body.ok).toBe(true);
    expect(body.setupRequired).toBe(true);
    expect(body.desktopMode).toBe(true);
    expect(server.port).toBeGreaterThan(0);
    expect(body.port).toBe(server.port!);
  });

  test('Voxelyth branding, Tauri updater config, Splash UI helpers, and release workflow are properly wired', () => {
    const projectRoot = path.resolve(import.meta.dir, '..');
    const pkg = JSON.parse(
      fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
    ) as { version?: string };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);

    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(projectRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    ) as {
      productName?: string;
      version?: string;
      identifier?: string;
      app?: { windows?: Array<{ title?: string }> };
      bundle?: {
        createUpdaterArtifacts?: boolean;
        publisher?: string;
        homepage?: string;
        license?: string;
        licenseFile?: string;
        windows?: {
          nsis?: {
            template?: string;
            installerIcon?: string;
            uninstallerIcon?: string;
            headerImage?: string;
            sidebarImage?: string;
          };
          wix?: {
            bannerPath?: string;
            dialogImagePath?: string;
          };
        };
      };
      plugins?: {
        updater?: {
          pubkey?: string;
          endpoints?: string[];
          windows?: { installMode?: string };
        };
      };
    };

    expect(tauriConf.productName).toBe('Voxelyth');
    expect(tauriConf.version).toBe(pkg.version);
    expect(tauriConf.identifier).toBe('com.purrfect.voxelyth');
    expect(tauriConf.app?.windows?.[0]?.title).toBe('Voxelyth');
    expect(tauriConf.bundle?.createUpdaterArtifacts).toBe(true);
    expect(tauriConf.bundle?.publisher).toBe('Purrfect-axf');
    expect(tauriConf.bundle?.homepage).toBe('https://github.com/Purrfect-axf/Voxelyth');
    expect(tauriConf.bundle?.license).toBe('MIT');
    expect(tauriConf.bundle?.licenseFile).toBe('../LICENSE');
    expect(tauriConf.bundle?.windows?.nsis?.template).toBe('nsis/installer.nsi');
    expect(tauriConf.bundle?.windows?.nsis?.installerIcon).toBe('icons/icon.ico');
    expect(tauriConf.bundle?.windows?.nsis?.uninstallerIcon).toBe('icons/icon.ico');
    expect(tauriConf.bundle?.windows?.nsis?.headerImage).toBe('icons/nsis-header.bmp');
    expect(tauriConf.bundle?.windows?.nsis?.sidebarImage).toBe('icons/nsis-sidebar.bmp');
    expect(tauriConf.bundle?.windows?.wix?.bannerPath).toBe('icons/wix-banner.bmp');
    expect(tauriConf.bundle?.windows?.wix?.dialogImagePath).toBe('icons/wix-dialog.bmp');
    for (const relAsset of [
      'nsis/installer.nsi',
      'icons/icon.ico',
      'icons/nsis-header.bmp',
      'icons/nsis-sidebar.bmp',
      'icons/wix-banner.bmp',
      'icons/wix-dialog.bmp',
    ]) {
      expect(fs.existsSync(path.join(projectRoot, 'src-tauri', relAsset))).toBe(true);
    }
    const nsisTemplate = fs.readFileSync(
      path.join(projectRoot, 'src-tauri', 'nsis', 'installer.nsi'),
      'utf8',
    );
    expect(nsisTemplate).toContain('Page custom PageInstallOptions PageLeaveInstallOptions');
    expect(nsisTemplate).not.toContain('MUI_FINISHPAGE_NOAUTOCLOSE');
    expect(nsisTemplate).not.toContain('MUI_FINISHPAGE_SHOWREADME');
    expect(tauriConf.plugins?.updater?.pubkey).toBe(
      'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDVCNEIzNzVBNzlFMkRDMDAKUldRQTNPSjVXamRMVzgvZDFUNkNmQ25wK2huLzY4YkxIc29MUkRxUW9CVDByU25GcUU3MkVzbkIK',
    );
    expect(tauriConf.plugins?.updater?.endpoints).toEqual([
      'https://github.com/Purrfect-axf/Voxelyth/releases/latest/download/latest.json',
    ]);
    expect(tauriConf.plugins?.updater?.windows?.installMode).toBe('passive');

    const cargoToml = fs.readFileSync(
      path.join(projectRoot, 'src-tauri', 'Cargo.toml'),
      'utf8',
    );
    expect(cargoToml).toContain('name = "voxelyth"');
    expect(cargoToml).toContain(`version = "${pkg.version}"`);
    expect(cargoToml).toContain('name = "voxelyth_lib"');

    const splashHtml = fs.readFileSync(
      path.join(projectRoot, 'src-tauri', 'splash', 'index.html'),
      'utf8',
    );
    expect(splashHtml).toContain('voxelyth-logo.jpg');
    expect(splashHtml).toContain('VOXELYTH');
    expect(splashHtml).toContain('window.__setSplashStatus');
    expect(splashHtml).toContain('window.__showStartupError');
    expect(splashHtml).not.toMatch(/https?:\/\//i);
    expect(
      fs.existsSync(path.join(projectRoot, 'src-tauri', 'splash', 'voxelyth-logo.jpg')),
    ).toBe(true);

    const releaseYml = fs.readFileSync(
      path.join(projectRoot, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    expect(releaseYml).toContain('TAURI_SIGNING_PRIVATE_KEY');
    expect(releaseYml).toContain('TAURI_SIGNING_PRIVATE_KEY_PASSWORD');
    expect(releaseYml).toContain('latest.json');
    expect(releaseYml).toContain('release/*.sig');
    expect(releaseYml).toContain('windows-x86_64');
    expect(releaseYml).toContain('Voxelyth-Setup.exe');
    expect(releaseYml).toContain('voxelyth-win-x64-bundles');
  });

  test('dist/client/voxelyth-emblem.png exists and GET /voxelyth-emblem.png serves image/png with status 200', async () => {
    const projectRoot = path.resolve(import.meta.dir, '..');
    const builtEmblemPath = path.join(projectRoot, 'dist', 'client', 'voxelyth-emblem.png');
    const sourceEmblemPath = path.join(projectRoot, 'assets', 'branding', 'voxelyth-emblem-128.png');
    expect(fs.existsSync(builtEmblemPath)).toBe(true);

    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-asset-'));
    tempDirs.push(tempRoot);

    const config = createConfig({
      loadEnv: false,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot: tempRoot,
      envPath: path.join(tempRoot, '.env'),
      serversPath: path.join(tempRoot, 'servers'),
      dataDir: path.join(tempRoot, 'data'),
      distDir: path.join(projectRoot, 'dist', 'client'),
      host: '127.0.0.1',
      port: 0,
      desktopMode: true,
      discoveryEnabled: false,
    });

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      server.stop(true);
      runtime.shutdown();
    });

    const res = await fetch(`http://127.0.0.1:${server.port}/voxelyth-emblem.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const servedBytes = Buffer.from(await res.arrayBuffer());
    const expectedBytes = fs.readFileSync(sourceEmblemPath);
    expect(servedBytes.equals(expectedBytes)).toBe(true);
  });
});
