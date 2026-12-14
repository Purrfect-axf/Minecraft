import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { fsOpWithRetry, isLockError } from '../lib/fs-utils.ts';
import { requireRole } from '../middleware/auth.ts';
import {
  readPropertiesFile,
  setServerProperty,
  updatePropertiesFile,
} from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ChatService } from '../services/chat-service.ts';
import type { DiscordService } from '../services/discord-service.ts';
import type { PlayerStatsService } from '../services/player-stats-service.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import type { RconService } from '../services/rcon-service.ts';
import type { CreateServerPayload, ServerInstaller } from '../services/server-installer.ts';
import type { TelemetryService } from '../services/telemetry-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export const QUICK_SETTINGS_KEYS = [
  'gamemode',
  'difficulty',
  'max-players',
  'pvp',
  'online-mode',
  'allow-flight',
  'white-list',
  'spawn-protection',
] as const;

export const QUICK_SETTINGS_DEFAULTS: Record<
  (typeof QUICK_SETTINGS_KEYS)[number],
  string
> = {
  gamemode: 'survival',
  difficulty: 'normal',
  'max-players': '20',
  pvp: 'true',
  'online-mode': 'false',
  'allow-flight': 'false',
  'white-list': 'false',
  'spawn-protection': '16',
};

const ALLOWED_DIFFICULTIES = new Set(['peaceful', 'easy', 'normal', 'hard']);
const ALLOWED_GAMEMODES = new Set(['survival', 'creative', 'adventure', 'spectator']);
const BOOLEAN_SETTINGS = new Set(['pvp', 'online-mode', 'allow-flight', 'white-list']);
const INTEGER_SETTINGS = new Set(['max-players', 'spawn-protection']);

function validateQuickSettingsUpdates(
  settings: Record<string, unknown>,
): Record<string, string> {
  const updates: Record<string, string> = {};
  for (const key of QUICK_SETTINGS_KEYS) {
    if (settings[key] === undefined) continue;
    const val = String(settings[key]).trim();

    if (key === 'difficulty') {
      const lower = val.toLowerCase();
      if (!ALLOWED_DIFFICULTIES.has(lower)) {
        throw new Error('ค่า difficulty ไม่ถูกต้อง');
      }
      updates[key] = lower;
      continue;
    }

    if (key === 'gamemode') {
      const lower = val.toLowerCase();
      if (!ALLOWED_GAMEMODES.has(lower)) {
        throw new Error('ค่า gamemode ไม่ถูกต้อง');
      }
      updates[key] = lower;
      continue;
    }

    if (BOOLEAN_SETTINGS.has(key)) {
      const lower = val.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        throw new Error(`ค่า ${key} ต้องเป็น true หรือ false`);
      }
      updates[key] = lower;
      continue;
    }

    if (INTEGER_SETTINGS.has(key)) {
      const num = Number.parseInt(val, 10);
      if (!Number.isInteger(num) || num < 0 || String(num) !== val) {
        throw new Error(`ค่า ${key} ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป`);
      }
      if (key === 'max-players' && num < 1) {
        throw new Error('ค่า max-players ต้องมากกว่าหรือเท่ากับ 1');
      }
      updates[key] = String(num);
    }
  }
  return updates;
}

export function createServersRoutes({
  serverPaths,
  processManager,
  serverInstaller,
  rconService,
  telemetryService,
  discordService,
  chatService,
  playerStatsService,
  db,
  maxUploadBytes = 500 * 1024 * 1024,
  getMaxUploadBytes,
}: {
  serverPaths: ServerPaths;
  processManager: ProcessManager;
  serverInstaller: ServerInstaller;
  rconService: RconService;
  telemetryService: TelemetryService;
  discordService: DiscordService;
  chatService?: ChatService;
  playerStatsService?: PlayerStatsService;
  db: DashboardDatabase;
  maxUploadBytes?: number;
  getMaxUploadBytes?: () => number;
}) {
  const router = new Hono<AppEnv>();

  router.get('/servers', async (c) => {
    try {
      if (!fs.existsSync(serverPaths.root)) {
        return c.json({ success: true, servers: [] });
      }
      const entries = await fsp.readdir(serverPaths.root, {
        withFileTypes: true,
      });
      const servers = entries
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b));
      return c.json({ success: true, servers });
    } catch (e) {
      return c.json({ success: false, error: (e as Error).message }, 500);
    }
  });

  router.get('/servers/status-all', async (c) => {
    const cached = telemetryService.getCachedSummaries();
    if (cached.length > 0 || telemetryService.getCachedSample() !== null) {
      return c.json({ success: true, statuses: cached });
    }
    const snap = await telemetryService.getCurrentSnapshot();
    return c.json({ success: true, statuses: snap.servers });
  });

  router.get('/servers/versions', async (c) => {
    try {
      const loader = c.req.query('loader') || '';
      const versions = await serverInstaller.getVersions(loader);
      return c.json({ success: true, versions });
    } catch (e) {
      return c.json({ success: false, error: (e as Error).message }, 400);
    }
  });

  router.get('/servers/loader-versions', async (c) => {
    try {
      const loader = c.req.query('loader') || '';
      const gameVersion = c.req.query('gameVersion') || '';
      const versions = await serverInstaller.getLoaderVersions(loader, gameVersion);
      return c.json({ success: true, versions });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message, versions: [] },
        400,
      );
    }
  });

  router.get('/servers/meta', async (c) => {
    const name = c.req.query('name');
    if (!name) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      serverPaths.assertServerName(name);
      const targetFolder = serverPaths.resolveServer(name);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }
      const meta = await serverInstaller.getServerMeta(name);
      return c.json({ success: true, meta });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/next-port', async (c) => {
    try {
      const port = await serverInstaller.getNextPort();
      return c.json({ success: true, port });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message, port: 25565 },
        500,
      );
    }
  });

  router.post('/servers/create', async (c) => {
    let tempModpackPath: string | undefined;
    try {
      const contentType = c.req.header('content-type') || '';
      let payload: CreateServerPayload & Record<string, unknown>;

      if (contentType.includes('multipart/form-data')) {
        const parsed = await c.req.parseBody();
        const rawFile = parsed.modpackFile ?? parsed.file;
        if (
          rawFile &&
          typeof rawFile === 'object' &&
          'arrayBuffer' in rawFile &&
          typeof rawFile.arrayBuffer === 'function'
        ) {
          const currentMaxUploadBytes = getMaxUploadBytes?.() ?? maxUploadBytes;
          if (rawFile.size > currentMaxUploadBytes) {
            return c.json(
              {
                success: false,
                error: `ไฟล์ใหญ่เกินกำหนด (สูงสุด ${Math.round(currentMaxUploadBytes / (1024 * 1024))} MB)`,
              },
              413,
            );
          }
          const tempDir = path.join(serverPaths.root, '.tmp-uploads');
          await fsp.mkdir(tempDir, { recursive: true });
          tempModpackPath = path.join(
            tempDir,
            `${Date.now()}-${crypto.randomUUID()}.zip`,
          );
          await fsp.writeFile(
            tempModpackPath,
            new Uint8Array(await rawFile.arrayBuffer()),
          );
        }

        payload = {
          name: String(parsed.name ?? ''),
          loader: String(parsed.loader ?? 'vanilla'),
          gameVersion: String(parsed.gameVersion ?? ''),
          ram: String(parsed.ram ?? '4'),
          port: String(parsed.port ?? '25565'),
          modpackUrl: parsed.modpackUrl ? String(parsed.modpackUrl) : undefined,
          modpackLocalZipPath: tempModpackPath,
          loaderVersion: parsed.loaderVersion
            ? String(parsed.loaderVersion)
            : undefined,
          onlineMode:
            String(parsed.onlineMode ?? '').toLowerCase() === 'true' ||
            String(parsed.onlineMode ?? '') === '1',
        };
      } else {
        payload = await readJsonBody<CreateServerPayload & Record<string, unknown>>(c);
      }

      const job = serverInstaller.startCreateJob(payload);
      recordAudit(db, c, 'server.create', job.serverName, {
        loader: payload.loader,
        gameVersion: payload.gameVersion,
        port: payload.port,
      });
      return c.json(
        {
          success: true,
          jobId: job.id,
          job,
          message: 'เริ่มสร้างเซิร์ฟเวอร์แล้ว',
        },
        202,
      );
    } catch (e) {
      if (tempModpackPath && fs.existsSync(tempModpackPath)) {
        await fsp.unlink(tempModpackPath).catch(() => {});
      }
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/create-status/:jobId', (c) => {
    const job = serverInstaller.getJob(c.req.param('jobId'));
    if (!job) {
      return c.json({ success: false, error: 'ไม่พบงานติดตั้งนี้' }, 404);
    }
    return c.json({ success: true, job });
  });

  router.post('/servers/delete', async (c) => {
    const body = await readJsonBody<{ serverName?: string }>(c);
    const serverName = body.serverName;
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์นี้' }, 404);
      }

      await processManager.ensureServerFullyStopped(serverName);
      if (processManager.isAliveCached(serverName)) {
        return c.json(
          {
            success: false,
            error:
              'ไม่สามารถลบได้: เซิร์ฟเวอร์ยังทำงานอยู่และปิดไม่สำเร็จ กรุณาปิดเซิร์ฟเวอร์ด้วยตนเองก่อนแล้วลองใหม่อีกครั้ง',
          },
          409,
        );
      }

      await fsOpWithRetry(() =>
        fsp.rm(targetFolder, { recursive: true, force: true }),
      );
      processManager.deleteServerState(serverName);
      chatService?.deleteServer(serverName);
      playerStatsService?.invalidate(serverName);
      db.deleteAllInstalledContentForServer(serverName);
      db.deleteServerSnapshots(serverName);
      db.deleteServerSchedules(serverName);
      db.deleteServerNetworkConfig(serverName);
      discordService.sendStatus(
        serverName,
        'ลบเซิร์ฟเวอร์แล้ว',
        `**${serverName}** ถูกลบออกจากระบบ`,
        '#F87171',
        '',
        false,
      );
      recordAudit(db, c, 'server.delete', serverName);
      return c.json({
        success: true,
        message: `ลบเซิร์ฟเวอร์ "${serverName}" สำเร็จ`,
      });
    } catch (e) {
      const hint = isLockError(e)
        ? ' — ไฟล์ยังถูกล็อกโดยโปรแกรมอื่น (เช่น File Explorer หรือโปรแกรมแอนตี้ไวรัส) กรุณาปิดแล้วลองใหม่'
        : '';
      return c.json(
        { success: false, error: (e as Error).message + hint },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/rename', async (c) => {
    const body = await readJsonBody<{ oldName?: string; newName?: string }>(c);
    const { oldName, newName } = body;
    if (!oldName || !newName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      serverPaths.assertServerName(oldName);
      if (/\s/.test(newName)) {
        return c.json({ success: false, error: 'ชื่อใหม่ห้ามมีเว้นวรรค' }, 400);
      }
      serverPaths.assertServerName(newName);

      const oldFolder = serverPaths.resolveServer(oldName);
      const newFolder = serverPaths.resolveServer(newName);
      if (!fs.existsSync(oldFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์เดิม' }, 404);
      }
      if (fs.existsSync(newFolder)) {
        return c.json({ success: false, error: 'มีชื่อนี้อยู่แล้ว' }, 409);
      }

      await processManager.ensureServerFullyStopped(oldName);
      if (processManager.isAliveCached(oldName)) {
        return c.json(
          {
            success: false,
            error:
              'ไม่สามารถเปลี่ยนชื่อได้: เซิร์ฟเวอร์ยังทำงานอยู่และปิดไม่สำเร็จ กรุณาปิดเซิร์ฟเวอร์ด้วยตนเองก่อนแล้วลองใหม่อีกครั้ง',
          },
          409,
        );
      }

      await fsOpWithRetry(() => fsp.rename(oldFolder, newFolder));
      await setServerProperty(newFolder, 'motd', newName);
      processManager.renameServerState(oldName, newName);
      chatService?.renameServer(oldName, newName);
      playerStatsService?.renameServer(oldName, newName);
      db.renameServerInInstalledContent(oldName, newName);
      db.renameServerSnapshots(oldName, newName);
      db.renameServerSchedules(oldName, newName);
      db.renameServerNetworkConfig(oldName, newName);
      recordAudit(db, c, 'server.rename', newName, { oldName, newName });

      return c.json({
        success: true,
        message: `เปลี่ยนชื่อเป็น "${newName}" สำเร็จ`,
      });
    } catch (e) {
      const hint = isLockError(e)
        ? ' — ไฟล์ยังถูกล็อกโดยโปรแกรมอื่น กรุณาปิดแล้วลองใหม่'
        : '';
      return c.json(
        { success: false, error: (e as Error).message + hint },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/connection-info', async (c) => {
    const body = await readJsonBody<{ serverName?: string }>(c);
    if (!body.serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const info = await serverInstaller.getConnectionInfo(body.serverName);
      return c.json({ success: true, ...info });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/quick-settings/get', async (c) => {
    const body = await readJsonBody<{ serverName?: string }>(c);
    if (!body.serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const propPath = serverPaths.resolveServerFile(
        body.serverName,
        'server.properties',
      );
      if (!fs.existsSync(propPath)) {
        return c.json(
          { success: false, error: 'ไม่พบไฟล์ server.properties' },
          404,
        );
      }
      const lines = await readPropertiesFile(propPath);
      const settings: Record<string, string> = {};
      for (const k of QUICK_SETTINGS_KEYS) {
        const rawVal = lines[k];
        settings[k] =
          rawVal !== undefined && String(rawVal).trim() !== ''
            ? rawVal
            : QUICK_SETTINGS_DEFAULTS[k];
      }
      return c.json({ success: true, settings });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/quick-settings/set', async (c) => {
    const body = await readJsonBody<{
      serverName?: string;
      settings?: Record<string, unknown>;
    }>(c);
    const { serverName, settings } = body;
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }

      const updates = validateQuickSettingsUpdates(settings || {});
      const propPath = path.join(targetFolder, 'server.properties');
      await updatePropertiesFile(propPath, updates);

      try {
        if (updates.difficulty) {
          await rconService.sendCommand(
            serverName,
            `difficulty ${updates.difficulty}`,
          );
        }
        if (updates.gamemode) {
          await rconService.sendCommand(
            serverName,
            `defaultgamemode ${updates.gamemode}`,
          );
        }
        if (updates.pvp !== undefined) {
          await rconService.sendCommand(serverName, `pvp ${updates.pvp}`);
        }
        if (updates['white-list'] !== undefined) {
          await rconService.sendCommand(
            serverName,
            `whitelist ${updates['white-list'] === 'true' ? 'on' : 'off'}`,
          );
        }
      } catch {
        // Server offline or RCON unavailable; property file is saved
      }

      recordAudit(db, c, 'server.quick_settings', serverName, updates);
      return c.json({
        success: true,
        message: 'บันทึกการตั้งค่าเรียบร้อย',
        settings: updates,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put(
    '/servers/:name/auto-start',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      const body = await readJsonBody<{ autoStart?: unknown }>(c);
      const autoStart = Boolean(body.autoStart);
      try {
        serverPaths.assertServerName(serverName);
        const serverDir = serverPaths.resolveServer(serverName);
        if (!fs.existsSync(serverDir)) {
          return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
        }
        const metaPath = path.join(serverDir, '.panel-meta.json');
        const existing = (await serverInstaller.getServerMeta(serverName)) || {};
        const nextMeta = { ...existing, autoStart };
        await fsp.writeFile(
          metaPath,
          `${JSON.stringify(nextMeta, null, 2)}\n`,
          'utf8',
        );
        telemetryService.setServerAutoStartCached(serverName, autoStart);
        recordAudit(db, c, 'server.auto_start', serverName, { autoStart });
        return c.json({ success: true, serverName, autoStart });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  return router;
}
