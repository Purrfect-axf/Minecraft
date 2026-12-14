import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context } from 'hono';
import { Hono } from 'hono';
import type {
  SystemIntegrationProvider,
  SystemSettingsInfo,
} from '../../shared/types.ts';
import { type DashboardConfig, saveEnvValues } from '../config.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { getPreferredLanIp, getRadminIp } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import { requireRole, type SecurityManager } from '../middleware/auth.ts';
import type { CurseForgeProvider } from '../services/content-providers/curseforge-provider.ts';
import type { ModrinthProvider } from '../services/content-providers/modrinth-provider.ts';
import type { DiscoveryService } from '../services/discovery-service.ts';
import type { DiscordService } from '../services/discord-service.ts';
import type { FileService } from '../services/file-service.ts';
import type { HostFsService } from '../services/host-fs-service.ts';
import type { NodeProxyService } from '../services/node-proxy-service.ts';
import type { NotificationBus } from '../services/notification-bus.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import type { TelemetryService } from '../services/telemetry-service.ts';
import type { WorldService } from '../services/world-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';
import { resolveEffectivePort } from './setup.routes.ts';

function maskDiscordWebhook(rawUrl: string): string | null {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    const match = /^\/api\/webhooks\/([^/]+)/.exec(parsed.pathname);
    if (match && match[1]) {
      return `${parsed.origin}/api/webhooks/${match[1].slice(0, 6)}...`;
    }
    return `${parsed.origin}/api/webhooks/...`;
  } catch {
    return 'https://discord.com/api/webhooks/...';
  }
}

function validateDiscordWebhookUrl(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (/[\r\n\0\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('Discord Webhook URL มีอักขระที่ไม่อนุญาต');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('รูปแบบ Discord Webhook URL ไม่ถูกต้อง');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Discord Webhook URL ต้องขึ้นต้นด้วย https:// เท่านั้น');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'discord.com' && host !== 'discordapp.com') {
    throw new Error(
      'Discord Webhook URL ต้องเป็นโดเมน discord.com หรือ discordapp.com เท่านั้น',
    );
  }
  if (!/^\/api\/webhooks\/[^/]+\/[^/]+/.test(parsed.pathname)) {
    throw new Error(
      'Discord Webhook URL ต้องมีรูปแบบ https://discord.com/api/webhooks/...',
    );
  }
  return clean;
}

export function createSystemRoutes({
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
  getListeningPort,
  discoveryEnabled = false,
  discoveryPort = 3091,
}: {
  telemetryService: TelemetryService;
  notificationBus: NotificationBus;
  db: DashboardDatabase;
  config: DashboardConfig;
  envPath: string;
  security: SecurityManager;
  serverPaths: ServerPaths;
  processManager: ProcessManager;
  discordService: DiscordService;
  curseforgeProvider: CurseForgeProvider;
  modrinthProvider?: ModrinthProvider;
  nodeProxyService: NodeProxyService;
  discoveryService?: DiscoveryService;
  fileService?: FileService;
  worldService?: WorldService;
  hostFsService?: HostFsService;
  getListeningPort?: () => number;
  discoveryEnabled?: boolean;
  discoveryPort?: number;
}) {
  const router = new Hono<AppEnv>();

  const buildSettingsInfo = (c: Context<AppEnv>): SystemSettingsInfo => ({
    nodeName: config.nodeName || os.hostname(),
    serversPath: serverPaths.root,
    port: resolveEffectivePort(c, config, getListeningPort),
    host: config.host,
    maxUploadMb: config.maxUploadMb,
    discordWebhookConfigured: Boolean(config.discordWebhookUrl),
    discordWebhookPreview: maskDiscordWebhook(config.discordWebhookUrl),
    curseforgeApiKeyConfigured: Boolean(config.curseforgeApiKey),
    modrinthApiTokenConfigured: Boolean(config.modrinthApiToken),
    compiledBinary: Boolean(config.compiledBinary),
    machineId: nodeProxyService.getOrCreateMachineId(),
    radminIp: getRadminIp(),
    lanIp: getPreferredLanIp(),
    discoveryEnabled: Boolean(discoveryEnabled),
    discoveryPort,
  });

  router.get('/system', async (c) => {
    const snapshot = await telemetryService.getCurrentSnapshot();
    const {
      sample,
      servers,
      lanIps,
      primaryLanIp,
      maxUploadMb,
      discordWebhookConfigured,
    } = snapshot;

    return c.json({
      success: true,
      sample,
      servers,
      cpu: sample.cpu,
      ramUsedGb: sample.ramUsedGb,
      ramTotalGb: sample.ramTotalGb,
      ramPercent: sample.ramPercent,
      diskMount: sample.diskMount,
      diskFreeGb: sample.diskFreeGb,
      diskTotalGb: sample.diskTotalGb,
      lanIps,
      primaryLanIp,
      maxUploadMb,
      discordWebhookConfigured,
    });
  });

  router.get('/system/settings', requireRole('owner'), (c) => {
    return c.json({
      success: true,
      settings: buildSettingsInfo(c),
    });
  });

  router.put('/system/settings', requireRole('owner'), async (c) => {
    const body = await readJsonBody<{
      nodeName?: unknown;
      serversPath?: unknown;
      discordWebhookUrl?: unknown;
      curseforgeApiKey?: unknown;
      modrinthApiToken?: unknown;
      maxUploadMb?: unknown;
    }>(c);

    const envUpdates: Record<string, string> = {};
    const changedFields: string[] = [];

    let nextNodeName: string | undefined;
    if (body.nodeName !== undefined) {
      const clean = String(body.nodeName ?? '')
        .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
        .trim();
      if (clean.length < 1 || clean.length > 60) {
        return c.json(
          {
            success: false,
            error: 'ชื่อเครื่องต้องมีความยาว 1–60 ตัวอักษร',
          },
          400,
        );
      }
      nextNodeName = clean;
      envUpdates.NODE_NAME = clean;
      changedFields.push('nodeName');
    }

    let nextServersPath: string | undefined;
    if (body.serversPath !== undefined) {
      const raw = String(body.serversPath ?? '').trim();
      if (!raw || /[\r\n\0]/.test(raw)) {
        return c.json(
          {
            success: false,
            error: 'เส้นทางโฟลเดอร์เก็บเซิร์ฟเวอร์ไม่ถูกต้อง',
          },
          400,
        );
      }
      const resolved = path.resolve(raw);
      if (resolved !== path.resolve(serverPaths.root)) {
        if (processManager.hasAnyActiveServer()) {
          return c.json(
            {
              success: false,
              error:
                'กรุณาปิดเซิร์ฟเวอร์ Minecraft ที่กำลังทำงานอยู่ก่อนเปลี่ยนโฟลเดอร์เก็บเซิร์ฟเวอร์',
            },
            409,
          );
        }
        try {
          fs.mkdirSync(resolved, { recursive: true });
        } catch (err) {
          return c.json(
            {
              success: false,
              error: `ไม่สามารถสร้างโฟลเดอร์เก็บเซิร์ฟเวอร์ได้: ${(err as Error).message}`,
            },
            400,
          );
        }
        nextServersPath = resolved;
        envUpdates.MC_SERVERS_PATH = resolved;
        changedFields.push('serversPath');
      }
    }

    let nextWebhookUrl: string | undefined;
    if (body.discordWebhookUrl !== undefined) {
      if (typeof body.discordWebhookUrl !== 'string') {
        return c.json(
          { success: false, error: 'รูปแบบ Discord Webhook URL ไม่ถูกต้อง' },
          400,
        );
      }
      try {
        nextWebhookUrl = validateDiscordWebhookUrl(body.discordWebhookUrl);
      } catch (err) {
        return c.json(
          { success: false, error: (err as Error).message },
          400,
        );
      }
      envUpdates.DISCORD_WEBHOOK_URL = nextWebhookUrl;
      changedFields.push('discordWebhookUrl');
    }

    let nextCurseForgeKey: string | undefined;
    if (body.curseforgeApiKey !== undefined) {
      if (typeof body.curseforgeApiKey !== 'string') {
        return c.json(
          { success: false, error: 'รูปแบบ CurseForge API Key ไม่ถูกต้อง' },
          400,
        );
      }
      const cleanKey = body.curseforgeApiKey.trim();
      if (/[\r\n\0\x00-\x1f\x7f]/.test(cleanKey) || cleanKey.length > 512) {
        return c.json(
          { success: false, error: 'CurseForge API Key ไม่ถูกต้อง' },
          400,
        );
      }
      nextCurseForgeKey = cleanKey;
      envUpdates.CURSEFORGE_API_KEY = cleanKey;
      changedFields.push('curseforgeApiKey');
    }

    let nextModrinthToken: string | undefined;
    if (body.modrinthApiToken !== undefined) {
      if (typeof body.modrinthApiToken !== 'string') {
        return c.json(
          { success: false, error: 'รูปแบบ Modrinth API Token ไม่ถูกต้อง' },
          400,
        );
      }
      const cleanToken = body.modrinthApiToken.trim();
      if (/[\r\n\0\x00-\x1f\x7f]/.test(cleanToken) || cleanToken.length > 512) {
        return c.json(
          { success: false, error: 'Modrinth API Token ไม่ถูกต้อง' },
          400,
        );
      }
      nextModrinthToken = cleanToken;
      envUpdates.MODRINTH_API_TOKEN = cleanToken;
      changedFields.push('modrinthApiToken');
    }

    let nextMaxUploadMb: number | undefined;
    if (body.maxUploadMb !== undefined) {
      const num = Number(body.maxUploadMb);
      if (!Number.isFinite(num) || num < 10 || num > 4096) {
        return c.json(
          {
            success: false,
            error: 'ขนาดไฟล์อัปโหลดสูงสุดต้องอยู่ระหว่าง 10 ถึง 4096 MB',
          },
          400,
        );
      }
      nextMaxUploadMb = Math.round(num);
      envUpdates.MAX_UPLOAD_MB = String(nextMaxUploadMb);
      changedFields.push('maxUploadMb');
    }

    if (Object.keys(envUpdates).length > 0) {
      try {
        saveEnvValues(envPath, envUpdates);
      } catch (err) {
        return c.json(
          {
            success: false,
            error: `ไม่สามารถบันทึกไฟล์ .env ได้: ${(err as Error).message}`,
          },
          500,
        );
      }
    }

    if (nextNodeName !== undefined) {
      config.nodeName = nextNodeName;
      discoveryService?.sendBeaconNow();
    }
    if (nextServersPath !== undefined) {
      serverPaths.setRootPath(nextServersPath);
      config.serversPath = nextServersPath;
      void telemetryService.collectSample().catch(() => {});
    }
    if (nextWebhookUrl !== undefined) {
      config.discordWebhookUrl = nextWebhookUrl;
      discordService.setWebhookUrl(nextWebhookUrl);
      telemetryService.setDiscordWebhookConfigured(Boolean(nextWebhookUrl));
    }
    if (nextCurseForgeKey !== undefined) {
      config.curseforgeApiKey = nextCurseForgeKey;
      curseforgeProvider.setApiKey(nextCurseForgeKey);
    }
    if (nextModrinthToken !== undefined) {
      config.modrinthApiToken = nextModrinthToken;
      modrinthProvider?.setApiToken(nextModrinthToken);
    }
    if (nextMaxUploadMb !== undefined) {
      const nextBytes = Math.floor(nextMaxUploadMb * 1024 * 1024);
      config.maxUploadMb = nextMaxUploadMb;
      config.maxUploadBytes = nextBytes;
      telemetryService.setMaxUploadMb(nextMaxUploadMb);
      fileService?.setMaxUploadBytes(nextBytes);
      worldService?.setMaxUploadBytes(nextBytes);
    }

    recordAudit(db, c, 'system.settings_update', null, {
      changedFields,
      nodeName: config.nodeName,
      serversPath: serverPaths.root,
      maxUploadMb: config.maxUploadMb,
      discordWebhookConfigured: Boolean(config.discordWebhookUrl),
      curseforgeApiKeyConfigured: Boolean(config.curseforgeApiKey),
      modrinthApiTokenConfigured: Boolean(config.modrinthApiToken),
    });

    return c.json({
      success: true,
      settings: buildSettingsInfo(c),
    });
  });

  router.post('/system/integrations/test', requireRole('owner'), async (c) => {
    const body = await readJsonBody<{
      provider?: unknown;
      value?: unknown;
      sendTestMessage?: unknown;
    }>(c);

    const rawProvider = String(body.provider || '').trim().toLowerCase();
    if (
      rawProvider !== 'curseforge' &&
      rawProvider !== 'modrinth' &&
      rawProvider !== 'discord'
    ) {
      return c.json(
        {
          success: false,
          error: 'รองรับเฉพาะการทดสอบ curseforge, modrinth หรือ discord เท่านั้น',
        },
        400,
      );
    }
    const provider = rawProvider as SystemIntegrationProvider;

    let overrideValue: string | undefined;
    if (body.value !== undefined && body.value !== null) {
      if (typeof body.value !== 'string') {
        return c.json(
          { success: false, error: 'รูปแบบค่าที่จะทดสอบไม่ถูกต้อง' },
          400,
        );
      }
      const trimmed = body.value.trim();
      if (trimmed.length > 0) {
        if (/[\r\n\0\x00-\x1f\x7f]/.test(trimmed) || trimmed.length > 512) {
          return c.json(
            { success: false, error: 'ค่าที่จะทดสอบมีอักขระหรือความยาวไม่ถูกต้อง' },
            400,
          );
        }
        overrideValue = trimmed;
      }
    }

    if (provider === 'discord') {
      const targetUrl =
        overrideValue !== undefined
          ? overrideValue
          : String(config.discordWebhookUrl || '').trim();
      if (targetUrl) {
        try {
          validateDiscordWebhookUrl(targetUrl);
        } catch (err) {
          return c.json(
            { success: false, error: (err as Error).message },
            400,
          );
        }
      }
      const sendTestMessage = body.sendTestMessage === true;
      const result = await discordService.testWebhook(
        overrideValue,
        sendTestMessage,
      );
      recordAudit(db, c, 'system.integration_test', null, {
        provider,
        ok: result.ok,
        sendTestMessage,
      });
      return c.json({ success: true, result });
    }

    if (provider === 'curseforge') {
      const result = await curseforgeProvider.testApiKey(overrideValue);
      recordAudit(db, c, 'system.integration_test', null, {
        provider,
        ok: result.ok,
      });
      return c.json({ success: true, result });
    }

    if (!modrinthProvider) {
      return c.json(
        { success: false, error: 'ModrinthProvider ยังไม่พร้อมใช้งาน' },
        500,
      );
    }
    const result = await modrinthProvider.testToken(overrideValue);
    recordAudit(db, c, 'system.integration_test', null, {
      provider,
      ok: result.ok,
    });
    return c.json({ success: true, result });
  });

  router.post('/system/password', requireRole('owner'), async (c) => {
    const body = await readJsonBody<{
      currentPassword?: unknown;
      newPassword?: unknown;
    }>(c);

    const currentPassword =
      typeof body.currentPassword === 'string' ? body.currentPassword : '';
    if (!currentPassword || !security.verifyPassword(currentPassword)) {
      return c.json(
        { success: false, error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' },
        401,
      );
    }

    const newPassword =
      typeof body.newPassword === 'string' ? body.newPassword : '';
    if (
      /[\r\n\0]/.test(newPassword) ||
      newPassword.length < 6 ||
      newPassword.length > 256
    ) {
      return c.json(
        {
          success: false,
          error: 'รหัสผ่านใหม่ต้องมีความยาว 6–256 ตัวอักษร',
        },
        400,
      );
    }

    try {
      saveEnvValues(envPath, { DASHBOARD_PASSWORD: newPassword });
    } catch (err) {
      return c.json(
        {
          success: false,
          error: `ไม่สามารถบันทึกรหัสผ่านลง .env ได้: ${(err as Error).message}`,
        },
        500,
      );
    }

    security.setPassword(newPassword);
    config.password = newPassword;
    security.revokeSessionsByRole('owner', c.get('sessionToken'));

    recordAudit(db, c, 'system.password_change', null, {});

    return c.json({ success: true });
  });

  router.get('/system/fs/list', requireRole('owner'), async (c) => {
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

  router.post('/system/fs/mkdir', requireRole('owner'), async (c) => {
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
      recordAudit(db, c, 'system.fs_mkdir', null, { path: created.path });
      return c.json({ success: true, ...created });
    } catch (err) {
      return c.json(
        { success: false, error: (err as Error).message },
        getErrorStatus(err, 400),
      );
    }
  });

  router.get('/telemetry/history', (c) => {
    const rawRange = c.req.query('range') || '2m';
    const range: '2m' | '15m' | '1h' =
      rawRange === '1h' ? '1h' : rawRange === '15m' ? '15m' : '2m';
    const samples = telemetryService.getHistory(range);
    return c.json({ success: true, range, samples });
  });

  router.get('/notifications', (c) => {
    return c.json({ success: true, notifications: notificationBus.list() });
  });

  router.get('/audit', (c) => {
    try {
      const limit = Number.parseInt(c.req.query('limit') || '100', 10) || 100;
      const serverName = c.req.query('serverName') || undefined;
      const action = c.req.query('action') || undefined;
      const search = c.req.query('search') || undefined;
      const entries = db.queryAuditLogs({ limit, serverName, action, search });
      return c.json({ success: true, entries });
    } catch (e) {
      return c.json({ success: false, error: (e as Error).message }, 500);
    }
  });

  return router;
}
