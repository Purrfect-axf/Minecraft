import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { encodePairingCode, parseInviteCode } from '../../shared/pairing.ts';
import type {
  OwnerInviteFile,
  SetupDetectedInvite,
} from '../../shared/types.ts';
import { type DashboardConfig, saveEnvValues } from '../config.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { getPreferredLanIp, getRadminIp } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  type SecurityManager,
} from '../middleware/auth.ts';
import type { DiscoveryService } from '../services/discovery-service.ts';
import type { HostFsService } from '../services/host-fs-service.ts';
import type { NodeProxyService } from '../services/node-proxy-service.ts';
import type { TelemetryService } from '../services/telemetry-service.ts';
import {
  type AppEnv,
  getClientIp,
  getErrorStatus,
  readJsonBody,
} from './helpers.ts';

export function isLoopbackIp(ip: string | null | undefined): boolean {
  const clean = String(ip || '').trim().toLowerCase();
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '::ffff:127.0.0.1'
  );
}

export function resolveReachableHost(config: DashboardConfig): string {
  if (config.publicHost && config.publicHost.trim()) {
    return config.publicHost.trim();
  }
  const host = String(config.host || '').trim();
  if (host && host !== '0.0.0.0' && host !== '::') {
    return host;
  }
  return getRadminIp() || getPreferredLanIp();
}

export function resolveEffectivePort(
  c: Context,
  config: DashboardConfig,
  getListeningPort?: () => number,
): number {
  const livePort = getListeningPort?.() ?? 0;
  if (livePort > 0) return livePort;
  if (config.port > 0) return config.port;
  try {
    const reqUrl = new URL(c.req.url);
    const parsedPort = Number.parseInt(reqUrl.port, 10);
    if (Number.isInteger(parsedPort) && parsedPort > 0) {
      return parsedPort;
    }
  } catch {
    // ignore URL parse error
  }
  return 3090;
}

export function readDetectedInviteFile(
  appRoot: string,
): OwnerInviteFile | null {
  const invitePath = path.join(appRoot, 'owner-invite.json');
  if (!fs.existsSync(invitePath)) return null;
  try {
    const raw = fs.readFileSync(invitePath, 'utf8').replace(/^\uFEFF/, '');
    return parseInviteCode(raw);
  } catch {
    return null;
  }
}

export function createSetupRoutes({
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
  getListeningPort,
}: {
  config: DashboardConfig;
  appRoot: string;
  envPath: string;
  db: DashboardDatabase;
  security: SecurityManager;
  serverPaths: ServerPaths;
  nodeProxyService: NodeProxyService;
  telemetryService?: TelemetryService;
  discoveryService?: DiscoveryService;
  hostFsService?: HostFsService;
  getListeningPort?: () => number;
}) {
  const router = new Hono<AppEnv>();

  router.get('/status', (c) => {
    const fileInvite = readDetectedInviteFile(appRoot);
    // Security: NEVER expose inviteToken in GET /api/setup/status
    const detectedInvite: SetupDetectedInvite | null = fileInvite
      ? {
          ownerUrl: fileInvite.ownerUrl,
          ownerName: fileInvite.ownerName,
          source: 'file',
        }
      : null;

    return c.json({
      success: true,
      setupRequired: Boolean(config.setupRequired),
      defaultOwnerUsername: config.ownerUsername || 'owner',
      defaultNodeName: config.nodeName || os.hostname(),
      defaultServersPath: serverPaths.root,
      detectedHostIp: resolveReachableHost(config),
      port: resolveEffectivePort(c, config, getListeningPort),
      detectedInvite,
    });
  });

  const guardSetupLocalAccess = (c: Context<AppEnv>) => {
    if (!config.setupRequired) {
      return c.json(
        {
          success: false,
          error: 'ระบบตั้งค่าเริ่มต้นเสร็จสมบูรณ์แล้ว',
        },
        409,
      );
    }
    const peerIp = c.get('peerIp') || '';
    if (!isLoopbackIp(peerIp)) {
      return c.json(
        {
          success: false,
          error: 'อนุญาตให้ตั้งค่าเริ่มต้นได้เฉพาะจากเครื่องนี้ (localhost) เท่านั้น',
        },
        403,
      );
    }
    return null;
  };

  router.get('/fs/list', async (c) => {
    const blocked = guardSetupLocalAccess(c);
    if (blocked) return blocked;
    if (!hostFsService) {
      return c.json({ success: false, error: 'HostFsService ยังไม่พร้อมใช้งาน' }, 500);
    }
    const rawPath = c.req.query('path') ?? '';
    const mode = c.req.query('mode') === 'java' ? 'java' : 'folder';
    const showHidden = c.req.query('showHidden') === 'true';
    try {
      const data = await hostFsService.listDirectories(rawPath, {
        mode,
        showHidden,
      });
      return c.json(data);
    } catch (err) {
      return c.json(
        { success: false, error: (err as Error).message },
        getErrorStatus(err, 400),
      );
    }
  });

  router.post('/fs/mkdir', async (c) => {
    const blocked = guardSetupLocalAccess(c);
    if (blocked) return blocked;
    if (!hostFsService) {
      return c.json({ success: false, error: 'HostFsService ยังไม่พร้อมใช้งาน' }, 500);
    }
    const body = await readJsonBody<{
      parentPath?: unknown;
      folderName?: unknown;
    }>(c);
    const parentPath =
      typeof body.parentPath === 'string' ? body.parentPath : '';
    const folderName =
      typeof body.folderName === 'string' ? body.folderName : '';
    try {
      const created = await hostFsService.createDirectory(
        parentPath,
        folderName,
      );
      return c.json({ success: true, ...created });
    } catch (err) {
      return c.json(
        { success: false, error: (err as Error).message },
        getErrorStatus(err, 400),
      );
    }
  });

  router.post('/complete', async (c) => {
    if (!config.setupRequired) {
      return c.json(
        {
          success: false,
          error: 'ระบบตั้งค่าเริ่มต้นเสร็จสมบูรณ์แล้ว',
        },
        409,
      );
    }

    const peerIp = c.get('peerIp') || '';
    if (!isLoopbackIp(peerIp)) {
      return c.json(
        {
          success: false,
          error: 'อนุญาตให้ตั้งค่าเริ่มต้นได้เฉพาะจากเครื่องนี้ (localhost) เท่านั้น',
        },
        403,
      );
    }

    const body = await readJsonBody<{
      password?: unknown;
      ownerUsername?: unknown;
      nodeName?: unknown;
      serversPath?: unknown;
      enableRemoteOwner?: unknown;
      inviteCode?: unknown;
    }>(c);

    const password = typeof body.password === 'string' ? body.password : '';
    if (/[\r\n\0]/.test(password) || password.length < 6) {
      return c.json(
        {
          success: false,
          error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร',
        },
        400,
      );
    }

    const rawOwnerUsername =
      typeof body.ownerUsername === 'string' ? body.ownerUsername.trim() : '';
    let cleanOwnerUsername = 'owner';
    if (rawOwnerUsername) {
      if (
        rawOwnerUsername.length < 2 ||
        rawOwnerUsername.length > 32 ||
        !/^[a-zA-Z0-9._-]+$/.test(rawOwnerUsername)
      ) {
        return c.json(
          {
            success: false,
            error:
              'ชื่อผู้ดูแลต้องยาว 2–32 ตัวอักษร และใช้ได้เฉพาะ a-z, A-Z, 0-9, ., _, -',
          },
          400,
        );
      }
      if (db.getDashboardUserAuth(rawOwnerUsername)) {
        return c.json(
          {
            success: false,
            error: `ชื่อผู้ใช้ "${rawOwnerUsername}" ซ้ำกับบัญชีทีมงานที่มีอยู่แล้ว`,
          },
          409,
        );
      }
      cleanOwnerUsername = rawOwnerUsername;
    }

    const rawNodeName =
      typeof body.nodeName === 'string' && body.nodeName.trim()
        ? body.nodeName
        : config.nodeName || os.hostname();
    const cleanNodeName = rawNodeName
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 60);
    if (!cleanNodeName) {
      return c.json(
        {
          success: false,
          error: 'กรุณาระบุชื่อเครื่องที่ถูกต้อง',
        },
        400,
      );
    }

    const rawServersPath =
      typeof body.serversPath === 'string' && body.serversPath.trim()
        ? body.serversPath.trim()
        : serverPaths.root;
    if (/[\r\n\0]/.test(rawServersPath)) {
      return c.json(
        {
          success: false,
          error: 'เส้นทางโฟลเดอร์เก็บเซิร์ฟเวอร์ไม่ถูกต้อง',
        },
        400,
      );
    }

    let resolvedServersPath: string;
    try {
      resolvedServersPath = path.resolve(rawServersPath);
      fs.mkdirSync(resolvedServersPath, { recursive: true });
    } catch (err) {
      return c.json(
        {
          success: false,
          error: `ไม่สามารถสร้างโฟลเดอร์เก็บเซิร์ฟเวอร์ได้: ${(err as Error).message}`,
        },
        400,
      );
    }

    const enableRemoteOwner = body.enableRemoteOwner !== false;
    const rawInviteCode =
      typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';

    let invite: OwnerInviteFile | null = null;
    if (rawInviteCode) {
      try {
        invite = parseInviteCode(rawInviteCode);
      } catch (err) {
        return c.json(
          {
            success: false,
            error: (err as Error).message,
          },
          400,
        );
      }
    } else {
      invite = readDetectedInviteFile(appRoot);
    }

    const effectivePort = resolveEffectivePort(c, config, getListeningPort);
    const portForEnv = config.port > 0 ? config.port : effectivePort;

    try {
      saveEnvValues(envPath, {
        PORT: String(portForEnv),
        HOST: '0.0.0.0',
        DASHBOARD_PASSWORD: password,
        MC_SERVERS_PATH: resolvedServersPath,
        NODE_NAME: cleanNodeName,
        OWNER_USERNAME: cleanOwnerUsername,
      });

      serverPaths.setRootPath(resolvedServersPath);
      config.serversPath = resolvedServersPath;
      config.password = password;
      config.ownerUsername = cleanOwnerUsername;
      config.nodeName = cleanNodeName;
      config.setupRequired = false;
      security.setPassword(password);
      security.setOwnerUsername(cleanOwnerUsername);

      void telemetryService?.collectSample().catch(() => {});

      let pairingCode: string | null = null;
      const autoRegister = {
        attempted: false,
        registered: false,
        pending: false,
        ownerUrl: invite?.ownerUrl ?? null,
        ownerName: invite?.ownerName ?? null,
        error: null as string | null,
      };

      if (enableRemoteOwner) {
        const rotated = nodeProxyService.rotateLocalToken();
        const hostIp = resolveReachableHost(config);
        const selfBaseUrl = `http://${hostIp}:${effectivePort}`;
        pairingCode = encodePairingCode({
          name: cleanNodeName,
          baseUrl: selfBaseUrl,
          token: rotated.token,
        });

        if (invite) {
          autoRegister.attempted = true;
          const regResult = await nodeProxyService.registerWithOwner({
            ownerUrl: invite.ownerUrl,
            ownerName: invite.ownerName,
            inviteToken: invite.inviteToken,
            nodeName: cleanNodeName,
            selfBaseUrl,
            nodeToken: rotated.token,
          });
          autoRegister.registered = regResult.registered;
          autoRegister.pending = regResult.state === 'pending';
          autoRegister.ownerName = regResult.ownerName ?? invite.ownerName;
          autoRegister.error = regResult.lastError;
        }
      }

      discoveryService?.sendBeaconNow();

      const session = security.createOwnerSession();
      c.header(
        'Set-Cookie',
        `dashboard_session=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DEFAULT_SESSION_TTL_SECONDS}`,
      );

      try {
        db.insertAuditLog({
          user: session.user.username,
          role: session.user.role,
          ip: getClientIp(c),
          action: 'setup.complete',
          serverName: null,
          details: {
            nodeName: cleanNodeName,
            serversPath: resolvedServersPath,
            enableRemoteOwner,
            autoRegisterAttempted: autoRegister.attempted,
            autoRegisterSuccess: autoRegister.registered,
          },
        });
      } catch {
        // Non-fatal audit log failure
      }

      return c.json({
        success: true,
        user: session.user,
        permissions: session.permissions,
        nodeName: cleanNodeName,
        serversPath: resolvedServersPath,
        pairingCode,
        autoRegister,
      });
    } catch (err) {
      return c.json(
        {
          success: false,
          error: (err as Error).message,
        },
        getErrorStatus(err, 500),
      );
    }
  });

  return router;
}
