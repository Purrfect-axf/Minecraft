import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'bun';
import { Hono } from 'hono';
import { type DashboardConfig, resolveAppRoot } from './config.ts';
import { DashboardDatabase } from './db/sqlite.ts';
import {
  getEmbeddedClientAsset,
  hasEmbeddedClientAssets,
} from './lib/embedded-assets.ts';
import { getRadminIp } from './lib/fs-utils.ts';
import { readPropertiesFile } from './lib/properties.ts';
import { PathValidationError, ServerPaths } from './lib/server-paths.ts';
import {
  rbacMiddleware,
  SecurityManager,
} from './middleware/auth.ts';
import { createOriginMiddleware, isOriginAllowed } from './middleware/origin.ts';
import { createAuthRoutes } from './routes/auth.routes.ts';
import { createBackupsRoutes } from './routes/backups.routes.ts';
import { createChatRoutes } from './routes/chat.routes.ts';
import { createConfigRoutes } from './routes/config.routes.ts';
import { createConsoleRoutes } from './routes/console.routes.ts';
import { createContentRoutes } from './routes/content.routes.ts';
import { createDiagnosticsRoutes } from './routes/diagnostics.routes.ts';
import { createFilesRoutes } from './routes/files.routes.ts';
import { type AppEnv } from './routes/helpers.ts';
import { createJavaRoutes } from './routes/java.routes.ts';
import { createModsRoutes } from './routes/mods.routes.ts';
import { createNetworkRoutes } from './routes/network.routes.ts';
import {
  createNodesRoutes,
  createPublicAutoRegisterRoutes,
  createPublicPairRoutes,
} from './routes/nodes.routes.ts';
import { createPlayersRoutes } from './routes/players.routes.ts';
import { createPublicJoinRoutes } from './routes/public-join.routes.ts';
import { createServersRoutes } from './routes/servers.routes.ts';
import {
  createSetupRoutes,
  resolveEffectivePort,
  resolveReachableHost,
} from './routes/setup.routes.ts';
import { createSystemRoutes } from './routes/system.routes.ts';
import { createUpdateRoutes } from './routes/update.routes.ts';
import { createUsersRoutes } from './routes/users.routes.ts';
import { createWorldRoutes } from './routes/world.routes.ts';
import { BackupService } from './services/backup-service.ts';
import { ChatService } from './services/chat-service.ts';
import { CurseForgeProvider } from './services/content-providers/curseforge-provider.ts';
import { ModrinthProvider } from './services/content-providers/modrinth-provider.ts';
import { ContentService } from './services/content-service.ts';
import { DiagnosticsService } from './services/diagnostics-service.ts';
import { DiscoveryService } from './services/discovery-service.ts';
import { DiscordService } from './services/discord-service.ts';
import { FileService } from './services/file-service.ts';
import { HostFsService } from './services/host-fs-service.ts';
import { ItemIconService } from './services/item-icon-service.ts';
import {
  JavaRuntimeService,
  type ProbeJavaFn,
} from './services/java-runtime-service.ts';
import { ModService } from './services/mod-service.ts';
import { NetworkService } from './services/network-service.ts';
import { NodeProxyService } from './services/node-proxy-service.ts';
import { NotificationBus } from './services/notification-bus.ts';
import { PlayerService } from './services/player-service.ts';
import { PlayerStatsService } from './services/player-stats-service.ts';
import { ProcessManager } from './services/process-manager.ts';
import { type RconConstructorLike, RconService } from './services/rcon-service.ts';
import { SchedulerService } from './services/scheduler-service.ts';
import { ServerInstaller } from './services/server-installer.ts';
import {
  type SystemInfoProvider,
  TelemetryService,
} from './services/telemetry-service.ts';
import { UpgraderService } from './services/upgrader-service.ts';
import {
  type RunCommandFn,
  type UpdateMode,
  UpdateService,
} from './services/update-service.ts';
import { WorldService } from './services/world-service.ts';
import { type WsClientData, WsHub } from './services/ws-hub.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface DashboardRuntimeOptions {
  systemInfo?: SystemInfoProvider;
  rconClass?: RconConstructorLike;
  contentFetchFn?: typeof fetch;
  modrinthApiToken?: string;
  curseforgeFetchFn?: typeof fetch;
  curseforgeApiKey?: string;
  discordFetchFn?: typeof fetch;
  itemIconFetchFn?: typeof fetch;
  sampleIntervalMs?: number;
  externalScanIntervalMs?: number;
  wsBatchIntervalMs?: number;
  schedulerTickIntervalMs?: number;
  rootDir?: string;
  updateRunCmdFn?: RunCommandFn;
  updateMode?: UpdateMode;
  updateDesktopMode?: boolean;
  updateAppVersion?: string;
  updateReleaseRepo?: string;
  updateExecPath?: string;
  updateFetchFn?: typeof fetch;
  onRequestRestart?: () => void;
  autoRegisterRetryMs?: number;
  pairPollIntervalMs?: number;
  discoveryEnabled?: boolean;
  discoveryPort?: number;
  discoveryBeaconIntervalMs?: number;
  discoveryPeerTtlMs?: number;
  testRemoteIp?: string;
  javaFetchFn?: typeof fetch;
  javaProbeFn?: ProbeJavaFn;
  javaSystemSearchRoots?: string[];
  javaIncludePath?: boolean;
}

const DEFAULT_PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

export function createDashboardRuntime(
  config: DashboardConfig,
  options: DashboardRuntimeOptions = {},
) {
  const appRoot = config.appRoot || resolveAppRoot();
  const envPath = config.envPath || path.join(appRoot, '.env');
  let listeningPort = config.port;

  fs.mkdirSync(config.serversPath, { recursive: true });
  fs.mkdirSync(config.dataDir, { recursive: true });

  const serverPaths = new ServerPaths(config.serversPath);
  const db = new DashboardDatabase(path.join(config.dataDir, 'dashboard.sqlite'));
  const security = new SecurityManager(config.password, {
    ownerUsername: config.ownerUsername,
    lookupUser: (username) => db.getDashboardUserAuth(username),
    onStaffLogin: (userId) => db.touchDashboardUserLogin(userId),
    sessionStore: {
      save: (tokenHash, session) => db.saveSession(tokenHash, session),
      get: (tokenHash) => db.getSessionByHash(tokenHash),
      delete: (tokenHash) => db.deleteSessionByHash(tokenHash),
      deleteByUsername: (username) => db.deleteSessionsByUsername(username),
      deleteByRole: (role, exceptTokenHash) =>
        db.deleteSessionsByRole(role, exceptTokenHash),
      pruneExpired: (nowMs) => db.pruneExpiredSessions(nowMs),
    },
  });
  const wsHub = new WsHub({
    batchIntervalMs: options.wsBatchIntervalMs ?? 50,
  });
  const notificationBus = new NotificationBus(50, wsHub);
  const nodeProxyService = new NodeProxyService({
    db,
    remoteNodeTokenEnv: config.remoteNodeToken,
    wsHub,
    notificationBus,
    autoRegisterRetryMs: options.autoRegisterRetryMs,
    pairPollIntervalMs: options.pairPollIntervalMs,
  });
  security.setNodeTokenValidator((token) =>
    nodeProxyService.verifyIncomingToken(token),
  );
  const discoveryEnabled = options.discoveryEnabled ?? false;
  const discoveryPort = options.discoveryPort ?? config.discoveryPort ?? 3091;
  const discoveryService = new DiscoveryService({
    enabled: discoveryEnabled,
    discoveryPort,
    beaconIntervalMs: options.discoveryBeaconIntervalMs,
    peerTtlMs: options.discoveryPeerTtlMs,
    getMachineId: () => nodeProxyService.getOrCreateMachineId(),
    getNodeName: () => config.nodeName || os.hostname(),
    getHttpPort: () => (listeningPort > 0 ? listeningPort : config.port),
    isPairingOpen: () => nodeProxyService.isPairingOpen(),
    getPairedNodeIdByMachineId: (machineId) =>
      nodeProxyService.getPairedNodeIdByMachineId(machineId),
    onPairedPeerSeen: (machineId, baseUrl) =>
      nodeProxyService.tryUpdatePairedNodeBaseUrl(machineId, baseUrl),
    wsHub,
  });
  const rconService = new RconService({
    serverPaths,
    rconClass: options.rconClass,
  });
  const modService = new ModService({
    serverPaths,
    notificationBus,
  });

  let installerRef: ServerInstaller;
  const discordService = new DiscordService({
    webhookUrl: config.discordWebhookUrl,
    fetchFn: options.discordFetchFn,
    getServerIpPort: async (serverName) => {
      const pub = db.getServerNetworkConfig(serverName).publicAddress.trim();
      if (pub) return pub;
      if (!config.publicHost) {
        const radminIp = getRadminIp();
        if (radminIp) {
          try {
            const props = await readPropertiesFile(
              path.join(serverPaths.resolveServer(serverName), 'server.properties'),
            );
            const port =
              Number.parseInt(props['server-port'] || '25565', 10) || 25565;
            return `${radminIp}:${port}`;
          } catch {
            // Fall back to installer helper
          }
        }
      }
      return installerRef.getServerIpPort(serverName);
    },
  });

  installerRef = new ServerInstaller({
    serverPaths,
    modService,
    discordService,
    wsHub,
    publicHost: config.publicHost,
  });

  const javaRuntimeService = new JavaRuntimeService({
    dataDir: config.dataDir,
    serverPaths,
    serverInstaller: installerRef,
    wsHub,
    fetchFn: options.javaFetchFn,
    probeJavaFn: options.javaProbeFn,
    systemSearchRoots: options.javaSystemSearchRoots,
    includePathJava: options.javaIncludePath,
  });

  const hostFsService = new HostFsService({
    appRoot,
    serverPaths,
    javaRuntimesDir: javaRuntimeService.runtimesDir,
    extraJavaQuickRoots: options.javaSystemSearchRoots,
  });

  const backupService = new BackupService({
    serverPaths,
    rconService,
    wsHub,
  });

  const processManager = new ProcessManager({
    serverPaths,
    rconService,
    wsHub,
    modService,
    discordService,
    notificationBus,
    javaRuntimeService,
    externalScanIntervalMs: options.externalScanIntervalMs ?? 10000,
    discordRefreshIntervalMs: options.externalScanIntervalMs === 0 ? 0 : 30000,
  });

  wsHub.setReplayProvider((serverName, limit) =>
    processManager.getRecentLogs(serverName, limit),
  );

  const telemetryService = new TelemetryService({
    serverPaths,
    processManager,
    rconService,
    db,
    wsHub,
    systemInfo: options.systemInfo,
    publicHost: config.publicHost,
    maxUploadMb: config.maxUploadMb,
    discordWebhookConfigured: Boolean(config.discordWebhookUrl),
    isBackupInProgressFn: (name) => backupService.isBackupInProgress(name),
    sampleIntervalMs: options.sampleIntervalMs ?? 2000,
  });

  processManager.setOnStateChange((serverName, event) => {
    if (event === 'stopped' || event === 'crashed') {
      telemetryService.markServerStopped(serverName);
    }
    void telemetryService.collectSample({ forceRcon: true }).catch(() => {});
  });

  const fileService = new FileService({
    serverPaths,
    maxUploadBytes: config.maxUploadBytes,
  });

  const playerService = new PlayerService({
    serverPaths,
    rconService,
    notificationBus,
    db,
  });

  const playerStatsService = new PlayerStatsService({
    serverPaths,
    rconService,
  });

  const chatService = new ChatService({
    serverPaths,
    processManager,
    wsHub,
  });

  processManager.setOnConsoleLine((serverName, line) => {
    chatService.ingestConsoleLine(serverName, line);
  });

  const itemIconService = new ItemIconService({
    dataDir: config.dataDir,
    fetchFn: options.itemIconFetchFn,
  });

  const modrinthProvider = new ModrinthProvider({
    apiToken: options.modrinthApiToken ?? config.modrinthApiToken ?? '',
    fetchFn: options.contentFetchFn,
  });
  const curseforgeProvider = new CurseForgeProvider({
    apiKey: options.curseforgeApiKey ?? config.curseforgeApiKey ?? '',
    fetchFn: options.curseforgeFetchFn,
  });
  const contentService = new ContentService({
    serverPaths,
    db,
    modrinthProvider,
    curseforgeProvider,
    modService,
    serverInstaller: installerRef,
    wsHub,
    notificationBus,
  });

  const upgraderService = new UpgraderService({
    serverPaths,
    db,
    processManager,
    backupService,
    serverInstaller: installerRef,
    contentService,
    modrinthProvider,
    wsHub,
    notificationBus,
  });

  const networkService = new NetworkService({
    serverPaths,
    db,
    serverInstaller: installerRef,
    publicHost: config.publicHost,
    onStatusChanged: () => telemetryService.refreshCachedNetworkState(),
  });

  const schedulerService = new SchedulerService({
    db,
    serverPaths,
    backupService,
    processManager,
    notificationBus,
    tickIntervalMs: options.schedulerTickIntervalMs ?? 15_000,
  });

  const worldService = new WorldService({
    serverPaths,
    processManager,
    rconService,
    backupService,
    maxUploadBytes: config.maxUploadBytes,
  });

  const diagnosticsService = new DiagnosticsService({
    serverPaths,
    processManager,
    rconService,
    telemetryService,
  });

  const updateService = new UpdateService({
    rootDir:
      options.rootDir ??
      (config.compiledBinary ? appRoot : DEFAULT_PROJECT_ROOT),
    mode: options.updateMode ?? (config.compiledBinary ? 'release' : 'git'),
    desktopMode: options.updateDesktopMode ?? Boolean(config.desktopMode),
    appVersion: options.updateAppVersion,
    releaseRepo: options.updateReleaseRepo,
    execPath: options.updateExecPath,
    fetchFn: options.updateFetchFn,
    processManager,
    notificationBus,
    runCmdFn: options.updateRunCmdFn,
    onRequestRestart: options.onRequestRestart,
  });

  const socketIpMap = new WeakMap<Request, string>();
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const socketIp =
      socketIpMap.get(c.req.raw) ??
      c.env?.peerIp ??
      options.testRemoteIp ??
      '';
    const ipFromEnv = c.env?.clientIp;
    const xff = c.req.header('x-forwarded-for');
    const clientIp =
      socketIp ||
      ipFromEnv ||
      (xff ? xff.split(',')[0].trim() : '') ||
      c.req.header('x-real-ip') ||
      '127.0.0.1';
    c.set('peerIp', socketIp);
    c.set('clientIp', clientIp);
    return next();
  });

  app.use(
    '/api/*',
    createOriginMiddleware({
      host: config.host,
      port: config.port,
      allowedOrigins: config.allowedOrigins,
    }),
  );

  app.use('/api/*', async (c, next) => {
    if (!config.setupRequired) return next();
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api/health' ||
      pathname === '/api/setup' ||
      pathname.startsWith('/api/setup/')
    ) {
      return next();
    }
    return c.json(
      {
        success: false,
        setupRequired: true,
        error: 'กรุณาตั้งค่าเริ่มต้นก่อนใช้งาน',
      },
      503,
    );
  });

  app.get('/api/health', (c) =>
    c.json({
      success: true,
      ok: true,
      setupRequired: Boolean(config.setupRequired),
      desktopMode: Boolean(config.desktopMode),
      port: listeningPort > 0 ? listeningPort : config.port,
    }),
  );

  app.route(
    '/api/setup',
    createSetupRoutes({
      config,
      appRoot,
      envPath,
      db,
      security,
      serverPaths,
      nodeProxyService,
      telemetryService,
      discoveryService,
      hostFsService,
      getListeningPort: () => listeningPort,
    }),
  );

  app.route(
    '/api',
    createPublicAutoRegisterRoutes({
      nodeProxyService,
      getOwnerName: () => config.nodeName || os.hostname(),
    }),
  );

  app.route(
    '/api',
    createPublicPairRoutes({
      nodeProxyService,
      getSelfName: () => config.nodeName || os.hostname(),
    }),
  );

  app.route(
    '/api',
    createPublicJoinRoutes({
      db,
      serverPaths,
      serverInstaller: installerRef,
      telemetryService,
      processManager,
      fileService,
      contentService,
      publicHost: config.publicHost,
    }),
  );

  app.use('/api/*', security.honoMiddleware());
  app.use('/api/*', rbacMiddleware());

  app.route('/api/auth', createAuthRoutes({ security, db }));
  app.route(
    '/api',
    createNodesRoutes({
      nodeProxyService,
      discoveryService,
      db,
      getSelfIdentity: (c) => {
        const port = resolveEffectivePort(c, config, () => listeningPort);
        const hostIp = resolveReachableHost(config);
        return {
          nodeName: config.nodeName || os.hostname(),
          baseUrl: `http://${hostIp}:${port}`,
        };
      },
    }),
  );

  app.use('/api/*', async (c, next) => {
    const targetNode = (
      c.req.header('x-target-node') ||
      c.req.query('_node') ||
      ''
    ).trim();
    if (!targetNode || targetNode === 'local') {
      return next();
    }
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api/health' ||
      pathname === '/api/setup' ||
      pathname.startsWith('/api/setup/') ||
      pathname === '/api/auth' ||
      pathname.startsWith('/api/auth/') ||
      pathname === '/api/nodes' ||
      pathname.startsWith('/api/nodes/') ||
      pathname === '/api/pair' ||
      pathname.startsWith('/api/pair/') ||
      pathname === '/api/system/settings' ||
      pathname === '/api/system/password'
    ) {
      return next();
    }
    const user = c.get('user');
    if (!user || user.role !== 'owner') {
      return c.json(
        { success: false, error: 'เฉพาะ Owner เท่านั้นที่ควบคุมเครื่องลูกได้' },
        403,
      );
    }
    return nodeProxyService.proxyHttpRequest(c.req.raw, targetNode);
  });
  app.route('/api', createUsersRoutes({ db, security, wsHub }));
  app.route('/api', createChatRoutes({ chatService, db }));
  app.route(
    '/api',
    createServersRoutes({
      serverPaths,
      processManager,
      serverInstaller: installerRef,
      rconService,
      telemetryService,
      discordService,
      chatService,
      playerStatsService,
      db,
      maxUploadBytes: config.maxUploadBytes,
      getMaxUploadBytes: () => config.maxUploadBytes,
    }),
  );
  app.route(
    '/api',
    createConsoleRoutes({
      serverPaths,
      processManager,
      db,
    }),
  );
  app.route(
    '/api',
    createFilesRoutes({
      fileService,
      db,
    }),
  );
  app.route(
    '/api',
    createBackupsRoutes({
      backupService,
      fileService,
      processManager,
      db,
    }),
  );
  app.route(
    '/api',
    createModsRoutes({
      modService,
      processManager,
      db,
    }),
  );
  app.route(
    '/api',
    createContentRoutes({
      contentService,
      upgraderService,
      db,
    }),
  );
  app.route(
    '/api',
    createNetworkRoutes({
      networkService,
      db,
    }),
  );
  app.route(
    '/api',
    createPlayersRoutes({
      playerService,
      playerStatsService,
      itemIconService,
      db,
    }),
  );
  app.route(
    '/api',
    createConfigRoutes({
      serverPaths,
      db,
    }),
  );
  app.route(
    '/api',
    createSystemRoutes({
      telemetryService,
      notificationBus,
      db,
      config,
      envPath,
      security,
      serverPaths,
      processManager,
      discordService,
      curseforgeProvider,
      modrinthProvider,
      nodeProxyService,
      discoveryService,
      fileService,
      worldService,
      hostFsService,
      getListeningPort: () => listeningPort,
      discoveryEnabled,
      discoveryPort,
    }),
  );
  app.route(
    '/api',
    createUpdateRoutes({
      updateService,
      db,
    }),
  );
  app.route(
    '/api',
    createWorldRoutes({
      schedulerService,
      worldService,
      db,
    }),
  );
  app.route(
    '/api',
    createDiagnosticsRoutes({
      diagnosticsService,
      db,
    }),
  );
  app.route(
    '/api',
    createJavaRoutes({
      javaRuntimeService,
      processManager,
      db,
    }),
  );

  app.all('/api/*', (c) =>
    c.json({ success: false, error: 'ไม่พบ API Endpoint นี้' }, 404),
  );

  // Strict embedded/dist client static serving (never exposes source, .env, or sqlite files)
  app.get('*', (c) => {
    let rawPath = c.req.path;
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch {
      return c.text('Bad Request', 400);
    }

    if (rawPath.includes('\\') || rawPath.includes('\0')) {
      return c.text('Not Found', 404);
    }

    const rel = rawPath.replace(/^\/+/, '') || 'index.html';
    const segments = rel.split('/');
    if (segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) {
      return c.text('Not Found', 404);
    }

    // SPA HTML5 fallback only for clean routes without file extension
    const hasExtension = path.extname(rel).length > 0;
    const isInternalPrefix =
      rel.startsWith('src/') ||
      rel.startsWith('data/') ||
      rel.startsWith('tests/') ||
      rel.startsWith('node_modules/');

    if (hasEmbeddedClientAssets()) {
      const embeddedPath = getEmbeddedClientAsset(rel);
      if (embeddedPath) {
        const ext = path.extname(rel).toLowerCase();
        return new Response(Bun.file(embeddedPath), {
          status: 200,
          headers: {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          },
        });
      }

      if (!hasExtension && !isInternalPrefix) {
        const indexEmbedded = getEmbeddedClientAsset('index.html');
        if (indexEmbedded) {
          return new Response(Bun.file(indexEmbedded), {
            status: 200,
            headers: { 'Content-Type': MIME_TYPES['.html'] },
          });
        }
      }

      return c.text('Not Found', 404);
    }

    if (!fs.existsSync(config.distDir)) {
      return c.text('Not Found', 404);
    }

    let resolved: string;
    try {
      resolved = serverPaths.resolveWithin(config.distDir, rel);
    } catch (err) {
      if (err instanceof PathValidationError) {
        return c.text('Not Found', 404);
      }
      return c.text('Bad Request', 400);
    }

    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      return new Response(Bun.file(resolved), {
        status: 200,
        headers: {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        },
      });
    }

    if (!hasExtension && !isInternalPrefix) {
      const indexHtml = path.join(config.distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return new Response(Bun.file(indexHtml), {
          status: 200,
          headers: { 'Content-Type': MIME_TYPES['.html'] },
        });
      }
    }

    return c.text('Not Found', 404);
  });

  const proxyUpstreams = new Set<WebSocket>();

  function handleFetch(req: Request, server: Server<WsClientData>): Response | Promise<Response | undefined> | undefined {
    if (server.port) {
      listeningPort = server.port;
    }
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
      if (config.setupRequired) {
        return new Response('Setup required', { status: 503 });
      }
      const origin = req.headers.get('origin');
      const hostHeader = req.headers.get('host');
      if (
        !isOriginAllowed(origin, hostHeader, {
          host: config.host,
          port: server.port ?? config.port,
          allowedOrigins: config.allowedOrigins,
        })
      ) {
        return new Response('Forbidden Origin', { status: 403 });
      }

      const valid = security.validateRequest(req);
      if (!valid) {
        return new Response('Unauthorized', { status: 401 });
      }

      const targetNode = (url.searchParams.get('node') || '').trim();
      if (targetNode && targetNode !== 'local') {
        if (valid.session.role !== 'owner') {
          return new Response('Forbidden', { status: 403 });
        }
        let upstreamInfo: { ws: WebSocket; nodeName: string };
        try {
          upstreamInfo = nodeProxyService.createUpstreamWebSocket(targetNode);
        } catch (err) {
          const status = (err as { status?: number })?.status || 404;
          const message = err instanceof Error ? err.message : 'Node unavailable';
          return new Response(message, { status });
        }

        const pendingMessages: Array<string | Buffer> = [];
        proxyUpstreams.add(upstreamInfo.ws);

        const upgraded = server.upgrade(req, {
          data: {
            username: valid.session.username,
            role: valid.session.role,
            subscriptions: new Set<string>(),
            proxyNodeId: targetNode,
            upstreamWs: upstreamInfo.ws,
            pendingMessages,
            proxyClosed: false,
          },
        });
        if (upgraded) return undefined;

        proxyUpstreams.delete(upstreamInfo.ws);
        try {
          upstreamInfo.ws.close();
        } catch {}
        return new Response('WebSocket upgrade failed', { status: 400 });
      }

      const upgraded = server.upgrade(req, {
        data: {
          username: valid.session.username,
          role: valid.session.role,
          subscriptions: new Set<string>(),
        },
      });
      if (upgraded) return undefined;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }

    const socketIp = server.requestIP(req)?.address || '';
    socketIpMap.set(req, socketIp);
    return app.fetch(req, { clientIp: socketIp, peerIp: socketIp });
  }

  const websocket = {
    open(ws: import('bun').ServerWebSocket<WsClientData>) {
      const { proxyNodeId, upstreamWs } = ws.data;
      if (!proxyNodeId || !upstreamWs) {
        wsHub.onOpen(ws);
        return;
      }

      const flushPending = () => {
        const queued = ws.data.pendingMessages;
        if (!queued || queued.length === 0) return;
        ws.data.pendingMessages = [];
        for (const item of queued) {
          try {
            if (upstreamWs.readyState === WebSocket.OPEN) {
              upstreamWs.send(item);
            }
          } catch {}
        }
      };

      const closeDownstream = (code?: number, reason?: string) => {
        if (ws.data.proxyClosed) return;
        ws.data.proxyClosed = true;
        ws.data.pendingMessages = [];
        proxyUpstreams.delete(upstreamWs);
        const safeCode =
          typeof code === 'number' &&
          code >= 1000 &&
          code <= 4999 &&
          code !== 1005 &&
          code !== 1006 &&
          code !== 1015
            ? code
            : 1011;
        try {
          ws.close(safeCode, reason || 'Upstream disconnected');
        } catch {}
      };

      upstreamWs.addEventListener('open', () => {
        if (ws.data.proxyClosed) {
          proxyUpstreams.delete(upstreamWs);
          try {
            upstreamWs.close();
          } catch {}
          return;
        }
        flushPending();
      });

      upstreamWs.addEventListener('message', (event) => {
        if (ws.data.proxyClosed) return;
        try {
          const payload =
            event.data instanceof ArrayBuffer
              ? new Uint8Array(event.data)
              : (event.data as string | Buffer);
          ws.send(payload);
        } catch {}
      });

      upstreamWs.addEventListener('close', (event) => {
        closeDownstream(event.code, event.reason);
      });

      upstreamWs.addEventListener('error', () => {
        closeDownstream(1011, 'Upstream connection error');
      });

      if (upstreamWs.readyState === WebSocket.OPEN) {
        flushPending();
      } else if (
        upstreamWs.readyState === WebSocket.CLOSING ||
        upstreamWs.readyState === WebSocket.CLOSED
      ) {
        closeDownstream(1011, 'Upstream closed');
      }
    },
    close(ws: import('bun').ServerWebSocket<WsClientData>) {
      if (ws.data.proxyNodeId && ws.data.upstreamWs) {
        ws.data.proxyClosed = true;
        ws.data.pendingMessages = [];
        proxyUpstreams.delete(ws.data.upstreamWs);
        try {
          if (
            ws.data.upstreamWs.readyState === WebSocket.CONNECTING ||
            ws.data.upstreamWs.readyState === WebSocket.OPEN
          ) {
            ws.data.upstreamWs.close();
          }
        } catch {}
        return;
      }
      wsHub.onClose(ws);
    },
    message(ws: import('bun').ServerWebSocket<WsClientData>, message: string | Buffer) {
      if (ws.data.proxyNodeId && ws.data.upstreamWs) {
        if (ws.data.proxyClosed) return;
        const upstream = ws.data.upstreamWs;
        if (upstream.readyState === WebSocket.OPEN) {
          try {
            upstream.send(message);
          } catch {}
        } else if (upstream.readyState === WebSocket.CONNECTING) {
          ws.data.pendingMessages?.push(
            typeof message === 'string' ? message : Buffer.from(message),
          );
        }
        return;
      }
      void wsHub.onMessage(ws, message);
    },
  };

  function setListeningPort(port: number) {
    if (Number.isInteger(port) && port > 0) {
      listeningPort = port;
    }
  }

  function shutdown() {
    discoveryService.shutdown();
    nodeProxyService.shutdown();
    updateService.shutdown();
    schedulerService.shutdown();
    telemetryService.shutdown();
    processManager.shutdown();
    void rconService.closeAll().catch(() => {});
    for (const upstream of proxyUpstreams) {
      try {
        upstream.close();
      } catch {}
    }
    proxyUpstreams.clear();
    security.destroy();
    wsHub.closeAll();
    db.close();
  }

  return {
    app,
    handleFetch,
    websocket,
    setListeningPort,
    shutdown,
    services: {
      db,
      security,
      nodeProxyService,
      discoveryService,
      wsHub,
      notificationBus,
      rconService,
      modService,
      discordService,
      serverInstaller: installerRef,
      javaRuntimeService,
      backupService,
      processManager,
      telemetryService,
      fileService,
      playerService,
      playerStatsService,
      chatService,
      itemIconService,
      modrinthProvider,
      curseforgeProvider,
      contentService,
      upgraderService,
      networkService,
      schedulerService,
      worldService,
      diagnosticsService,
      updateService,
      serverPaths,
    },
  };
}
