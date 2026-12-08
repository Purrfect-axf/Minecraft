import type { Server } from 'bun';
import { createConfig } from './config.ts';
import { getPreferredLanIp } from './lib/fs-utils.ts';
import { createDashboardRuntime } from './app.ts';
import type { WsClientData } from './services/ws-hub.ts';

function main() {
  const config = createConfig();
  let server: Server<WsClientData> | null = null;
  const runtime = createDashboardRuntime(config, {
    onRequestRestart: () => {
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

  // Warm up initial telemetry & external process scan asynchronously after listen
  void runtime.services.processManager.scanAllExternalProcesses().catch(() => {});
  void runtime.services.telemetryService.collectSample().catch(() => {});

  const lanIp = getPreferredLanIp();
  console.log(
    `MC Server Cockpit v2 listening on http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${server.port}`,
  );
  if (config.host === '0.0.0.0') {
    console.log(`LAN URL: http://${lanIp}:${server.port}`);
  }
  console.log(`Servers folder: ${config.serversPath}`);
  console.log(`SQLite data dir: ${config.dataDir}`);

  const gracefulShutdown = () => {
    runtime.shutdown();
    server.stop(true);
    process.exit(0);
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

main();
