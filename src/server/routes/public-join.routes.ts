import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { decodeJavaPropertiesMotd } from '../../shared/mc-format.ts';
import type { PublicJoinInfo, PublicJoinModItem } from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { getPreferredLanIp, getRadminIp } from '../lib/fs-utils.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ContentService } from '../services/content-service.ts';
import type { FileService } from '../services/file-service.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import type { ServerInstaller } from '../services/server-installer.ts';
import type { TelemetryService } from '../services/telemetry-service.ts';
import { type AppEnv, getClientIp, getErrorStatus } from './helpers.ts';

const TOKEN_REGEX = /^[A-Za-z0-9_-]{12,64}$/;
const RATE_WINDOW_MS = 60_000;
const INFO_RATE_LIMIT = 60;
const MODPACK_RATE_LIMIT = 10;
const MODLIST_CACHE_TTL_MS = 60_000;

function checkRateLimit(
  buckets: Map<string, number[]>,
  ip: string,
  maxRequests: number,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (buckets.size > 2000) {
    for (const [key, stamps] of buckets.entries()) {
      const fresh = stamps.filter((ts) => now - ts < RATE_WINDOW_MS);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
  }

  const prev = buckets.get(ip) ?? [];
  const recent = prev.filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= maxRequests) {
    buckets.set(ip, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000),
    );
    return { allowed: false, retryAfterSeconds };
  }
  recent.push(now);
  buckets.set(ip, recent);
  return { allowed: true };
}

function stripMcFormatting(text: string): string {
  return String(text || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .trim();
}

export function createPublicJoinRoutes({
  db,
  serverPaths,
  serverInstaller,
  telemetryService,
  processManager,
  fileService,
  contentService,
  publicHost = '',
  getRadminIpFn = () => getRadminIp(),
  getLanIpFn = () => getPreferredLanIp(),
}: {
  db: DashboardDatabase;
  serverPaths: ServerPaths;
  serverInstaller: ServerInstaller;
  telemetryService: TelemetryService;
  processManager: ProcessManager;
  fileService: FileService;
  contentService: ContentService;
  publicHost?: string;
  getRadminIpFn?: () => string | null;
  getLanIpFn?: () => string;
}) {
  const router = new Hono<AppEnv>();
  const infoBuckets = new Map<string, number[]>();
  const modpackBuckets = new Map<string, number[]>();
  const modlistCache = new Map<
    string,
    { signature: string; expiresAt: number; mods: PublicJoinModItem[] }
  >();

  const resolveEnabledPublicConfig = (token: string) => {
    if (!TOKEN_REGEX.test(token)) return null;
    const cfg = db.getServerNetworkConfigByPublicToken(token);
    if (!cfg) return null;
    try {
      serverPaths.assertServerName(cfg.serverName);
      const serverDir = serverPaths.resolveServer(cfg.serverName);
      if (!fs.existsSync(serverDir)) return null;
    } catch {
      return null;
    }
    return cfg;
  };

  const getPublicClientMods = async (
    serverName: string,
  ): Promise<PublicJoinModItem[]> => {
    const { items: installed } = await contentService.listInstalled(serverName);
    const enabledMods = installed.filter(
      (item) => item.folder === 'mods' && item.enabled,
    );
    if (enabledMods.length === 0) {
      modlistCache.delete(serverName);
      return [];
    }

    const signature = enabledMods
      .map(
        (m) =>
          `${m.fileName}:${m.mtime}:${m.provider || ''}:${m.versionId || ''}`,
      )
      .join('|');
    const cached = modlistCache.get(serverName);
    const now = Date.now();
    if (cached && cached.signature === signature && cached.expiresAt > now) {
      return cached.mods;
    }

    const installedByFile = new Map(
      enabledMods.map((m) => [m.fileName, m] as const),
    );
    const clientModlist = await contentService.getClientModlist(serverName);
    const mods: PublicJoinModItem[] = clientModlist.items.map((item) => {
      const installedRow = installedByFile.get(item.fileName);
      const provider =
        item.source === 'modrinth'
          ? 'modrinth'
          : installedRow?.provider || 'custom';
      return {
        title: item.title,
        versionNumber: item.versionNumber ?? null,
        provider,
      };
    });

    modlistCache.set(serverName, {
      signature,
      expiresAt: now + MODLIST_CACHE_TTL_MS,
      mods,
    });
    return mods;
  };

  router.get('/public/join/:token', async (c) => {
    const ip = c.get('peerIp') || getClientIp(c);
    const rl = checkRateLimit(infoBuckets, ip, INFO_RATE_LIMIT);
    if (!rl.allowed) {
      return c.json(
        { success: false, error: 'คำขอถี่เกินไป กรุณารอสักครู่' },
        429,
        { 'Retry-After': String(rl.retryAfterSeconds) },
      );
    }

    const token = c.req.param('token');
    const cfg = resolveEnabledPublicConfig(token);
    if (!cfg) {
      return c.json(
        { success: false, error: 'ไม่พบหน้าชวนเพื่อนนี้' },
        404,
      );
    }

    try {
      const serverDir = serverPaths.resolveServer(cfg.serverName);
      const [props, meta, clientMods] = await Promise.all([
        readPropertiesFile(path.join(serverDir, 'server.properties')),
        serverInstaller.getServerMeta(cfg.serverName),
        getPublicClientMods(cfg.serverName),
      ]);

      const summary =
        telemetryService
          .getCachedSummaries()
          .find((s) => s.name === cfg.serverName) ?? null;

      const state =
        summary?.state ?? processManager.getLifecycleState(cfg.serverName, false);
      const loader = String(meta?.loader || summary?.loader || 'vanilla');
      const gameVersion = String(
        meta?.gameVersion || summary?.gameVersion || '',
      );
      const propMaxPlayers =
        Number.parseInt(props['max-players'] || '20', 10) || 20;
      const playersOnline = summary?.playersOnline ?? 0;
      const playersMax = summary?.playersMax || propMaxPlayers;

      const rawPort = Number.parseInt(
        props['server-port'] || summary?.port || '25565',
        10,
      );
      const port =
        Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
          ? rawPort
          : 25565;

      const radminIp = getRadminIpFn();
      const radminAddress = radminIp ? `${radminIp}:${port}` : null;
      const lanAddress = `${getLanIpFn()}:${port}`;
      const cleanPublicHost = String(publicHost || '').trim();
      const publicHostAddr = cleanPublicHost ? `${cleanPublicHost}:${port}` : '';
      const connectAddress =
        cfg.publicAddress.trim() ||
        publicHostAddr ||
        radminAddress ||
        lanAddress;

      const decodedMotd = decodeJavaPropertiesMotd(props.motd || '');
      const motd = stripMcFormatting(decodedMotd) || cfg.serverName;
      const motdFormatted = decodedMotd.trim() || cfg.serverName;
      const hasIcon = fs.existsSync(
        serverPaths.resolveServerFile(cfg.serverName, 'server-icon.png'),
      );
      const clientModCount = clientMods.length;
      const modpackAvailable = Boolean(
        cfg.publicJoinAllowModpack && clientModCount > 0,
      );

      const payload: PublicJoinInfo & { success: true } = {
        success: true,
        serverName: cfg.serverName,
        state,
        loader,
        gameVersion,
        playersOnline,
        playersMax,
        motd,
        motdFormatted,
        connectAddress,
        radminAddress,
        lanAddress,
        welcomeNote: cfg.welcomeNote || '',
        hasIcon,
        modpackAvailable,
        clientModCount,
        mods: clientMods,
      };

      return c.json(payload);
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 500),
      );
    }
  });

  router.get('/public/join/:token/icon', async (c) => {
    const ip = c.get('peerIp') || getClientIp(c);
    const rl = checkRateLimit(infoBuckets, ip, INFO_RATE_LIMIT);
    if (!rl.allowed) {
      return c.json(
        { success: false, error: 'คำขอถี่เกินไป กรุณารอสักครู่' },
        429,
        { 'Retry-After': String(rl.retryAfterSeconds) },
      );
    }

    const token = c.req.param('token');
    const cfg = resolveEnabledPublicConfig(token);
    if (!cfg) {
      return c.json(
        { success: false, error: 'ไม่พบหน้าชวนเพื่อนนี้' },
        404,
      );
    }

    const png = await fileService.readServerIcon(cfg.serverName);
    if (!png) {
      return c.json({ success: false, error: 'ไม่พบไอคอนเซิร์ฟเวอร์' }, 404);
    }

    return new Response(new Uint8Array(png), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=60',
      },
    });
  });

  router.get('/public/join/:token/modpack', async (c) => {
    const ip = c.get('peerIp') || getClientIp(c);
    const rl = checkRateLimit(modpackBuckets, ip, MODPACK_RATE_LIMIT);
    if (!rl.allowed) {
      return c.json(
        { success: false, error: 'ดาวน์โหลดถี่เกินไป กรุณารอสักครู่' },
        429,
        { 'Retry-After': String(rl.retryAfterSeconds) },
      );
    }

    const token = c.req.param('token');
    const cfg = resolveEnabledPublicConfig(token);
    if (!cfg || !cfg.publicJoinAllowModpack) {
      return c.json(
        { success: false, error: 'ไม่พบหน้าชวนเพื่อนนี้' },
        404,
      );
    }

    try {
      const exported = await contentService.exportClientModpack(
        cfg.serverName,
        { includeConfigs: false },
      );
      if (exported.summary.items.length === 0) {
        return c.json(
          { success: false, error: 'เซิร์ฟเวอร์นี้ไม่มีม็อดให้ดาวน์โหลด' },
          404,
        );
      }

      const safeFileName = exported.fileName.replace(/["\r\n]/g, '');
      return new Response(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/x-modrinth-modpack+zip',
          'Content-Disposition': `attachment; filename="${safeFileName}"`,
          'Cache-Control': 'no-store',
        },
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
