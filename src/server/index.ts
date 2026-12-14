import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { Server } from 'bun';
import { createDashboardRuntime } from './app.ts';
import { createConfig } from './config.ts';
import { getPreferredLanIp, getRadminIp } from './lib/fs-utils.ts';
import type { WsClientData } from './services/ws-hub.ts';

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function openBrowserOnce(port: number, desktopMode = false): void {
  if (
    desktopMode ||
    process.argv.includes('--no-browser') ||
    process.env.NO_AUTO_OPEN === '1'
  ) {
    return;
  }
  if (process.platform !== 'win32') return;
  try {
    const child = spawn(
      'cmd',
      ['/c', 'start', '', `http://127.0.0.1:${port}`],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.unref();
  } catch {
    // Non-fatal if OS browser launch fails
  }
}

export function startDashboardServer(): void {
  const config = createConfig({ allowSetupMode: true });

  if (config.compiledBinary) {
    try {
      const oldExePath = `${process.execPath}.old`;
      if (fs.existsSync(oldExePath)) {
        fs.unlinkSync(oldExePath);
      }
    } catch {
      // Ignore if previous executable handle is still closing
    }
  }

  let server: Server<WsClientData> | null = null;
  const runtime = createDashboardRuntime(config, {
    discoveryEnabled: config.discoveryEnabled,
    discoveryPort: config.discoveryPort,
    onRequestRestart: () => {
      if (config.compiledBinary) {
        console.log('Update complete. Relaunching standalone executable...');
        if (process.platform === 'win32') {
          try {
            const psScript = [
              'Start-Sleep -Milliseconds 1200',
              `Start-Process -FilePath '${escapePowerShellSingleQuoted(process.execPath)}' -ArgumentList '--no-browser' -WorkingDirectory '${escapePowerShellSingleQuoted(config.appRoot)}'`,
            ].join('; ');
            const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
            const child = spawn(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-WindowStyle',
                'Hidden',
                '-EncodedCommand',
                encoded,
              ],
              {
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                cwd: config.appRoot,
              },
            );
            child.unref();
          } catch (err) {
            console.error('Failed to spawn standalone relaunch helper:', err);
          }
        }
        try {
          runtime.shutdown();
        } catch {}
        try {
          server?.stop(true);
        } catch {}
        process.exit(0);
      }

      console.log('Update complete. Restarting dashboard (exit code 42)...');
      try {
        runtime.shutdown();
      } catch {}
      try {
        server?.stop(true);
      } catch {}
      process.exit(42);
    },
  });

  server = Bun.serve<WsClientData>({
    hostname: config.host,
    port: config.port,
    fetch(req, srv) {
      return runtime.handleFetch(req, srv);
    },
    websocket: runtime.websocket,
  });

  if (server.port) {
    runtime.setListeningPort(server.port);
    if (config.discoveryEnabled) {
      runtime.services.discoveryService.sendBeaconNow();
    }
    console.log(`MC_COCKPIT_READY_URL=http://127.0.0.1:${server.port}`);
  }

  if (config.compiledBinary && server.port) {
    openBrowserOnce(server.port, config.desktopMode);
  }

  // Warm up initial telemetry & external process scan asynchronously after listen
  void runtime.services.processManager
    .scanAllExternalProcesses()
    .then(async () => {
      if (config.setupRequired || !fs.existsSync(config.serversPath)) return;
      try {
        const entries = fs.readdirSync(config.serversPath, { withFileTypes: true });
        const toStart: string[] = [];
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
          const meta = await runtime.services.serverInstaller.getServerMeta(entry.name);
          if (meta?.autoStart === true) {
            toStart.push(entry.name);
          }
        }
        for (const srvName of toStart) {
          if (runtime.services.processManager.isAliveCached(srvName)) continue;
          try {
            console.log(`[auto-start] Starting server "${srvName}"...`);
            await runtime.services.processManager.start(srvName);
          } catch (err) {
            console.warn(
              `[auto-start] Failed to start "${srvName}": ${(err as Error).message}`,
            );
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      } catch {
        // Non-fatal auto-start scan error
      }
    })
    .catch(() => {});
  void runtime.services.telemetryService.collectSample().catch(() => {});

  const radminIp = getRadminIp();
  const lanIp = getPreferredLanIp();
  console.log(
    `Voxelyth listening on http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${server.port}`,
  );
  if (config.host === '0.0.0.0') {
    if (radminIp) {
      console.log(`Radmin VPN URL: http://${radminIp}:${server.port}`);
    }
    console.log(`LAN URL: http://${lanIp}:${server.port}`);
  }
  if (config.setupRequired) {
    console.log(
      `First-run setup required! Open http://127.0.0.1:${server.port} in your browser to complete setup.`,
    );
  }
  console.log(`Servers folder: ${config.serversPath}`);
  console.log(`SQLite data dir: ${config.dataDir}`);

  let shuttingDown = false;
  const gracefulShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      runtime.shutdown();
    } catch {}
    try {
      server?.stop(true);
    } catch {}
    process.exit(0);
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);

  if (process.argv.includes('--exit-on-stdin-eof')) {
    process.stdin.resume();
    process.stdin.on('end', gracefulShutdown);
    process.stdin.on('close', gracefulShutdown);
    process.stdin.on('error', gracefulShutdown);
  }
}

if (import.meta.main) {
  startDashboardServer();
}
