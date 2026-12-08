import fs from 'node:fs';
import os from 'node:os';
import { Hono } from 'hono';
import {
  decodeJavaPropertiesMotd,
  parseMotdLines,
} from '../../shared/mc-format.ts';
import type { JvmPreset } from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import {
  applyJvmConfig,
  getHostRamBounds,
  readJvmConfig,
} from '../lib/jvm-flags.ts';
import {
  readPropertiesFile,
  writeServerMotd,
} from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

const ALLOWED_PRESETS = new Set<JvmPreset>(['standard', 'aikar', 'modded']);

export function createConfigRoutes({
  serverPaths,
  db,
}: {
  serverPaths: ServerPaths;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/servers/:name/motd', async (c) => {
    const serverName = c.req.param('name');
    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }
      const propPath = serverPaths.resolveServerFile(
        serverName,
        'server.properties',
      );
      const props = await readPropertiesFile(propPath);
      const rawEncoded = props.motd || '';
      const motd = decodeJavaPropertiesMotd(rawEncoded);
      const hasIcon = fs.existsSync(
        serverPaths.resolveServerFile(serverName, 'server-icon.png'),
      );
      return c.json({
        success: true,
        motd,
        lines: parseMotdLines(motd),
        rawEncoded,
        hasIcon,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/motd', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ motd?: unknown }>(c);
    if (typeof body.motd !== 'string') {
      return c.json({ success: false, error: 'กรุณาระบุข้อความ MOTD' }, 400);
    }
    if (body.motd.length > 512) {
      return c.json(
        { success: false, error: 'ข้อความ MOTD ยาวเกินกำหนด (สูงสุด 512 ตัวอักษร)' },
        400,
      );
    }

    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }
      const rawEncoded = await writeServerMotd(targetFolder, body.motd);
      const motd = decodeJavaPropertiesMotd(rawEncoded);
      const hasIcon = fs.existsSync(
        serverPaths.resolveServerFile(serverName, 'server-icon.png'),
      );
      recordAudit(db, c, 'server.motd_update', serverName, { rawEncoded });
      return c.json({
        success: true,
        motd,
        lines: parseMotdLines(motd),
        rawEncoded,
        hasIcon,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/jvm', async (c) => {
    const serverName = c.req.param('name');
    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }
      const config = await readJvmConfig(targetFolder);
      return c.json({ success: true, ...config });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/jvm', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ preset?: unknown; ramGb?: unknown }>(c);
    const preset = String(body.preset ?? '') as JvmPreset;
    const ramGb = Number(body.ramGb);

    if (!ALLOWED_PRESETS.has(preset)) {
      return c.json({ success: false, error: 'JVM preset ไม่ถูกต้อง' }, 400);
    }

    const { hostTotalRamGb } = getHostRamBounds(os.totalmem());
    if (!Number.isFinite(ramGb) || ramGb < 1 || ramGb > hostTotalRamGb) {
      return c.json(
        {
          success: false,
          error: `ค่า RAM ต้องอยู่ระหว่าง 1 ถึง ${Math.floor(hostTotalRamGb)} GB`,
        },
        400,
      );
    }

    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบเซิร์ฟเวอร์' }, 404);
      }
      const result = await applyJvmConfig(targetFolder, { preset, ramGb });
      recordAudit(db, c, 'server.jvm_update', serverName, {
        preset: result.preset,
        ramGb: result.ramGb,
        targetFile: result.targetFile,
        backupFile: result.backupFile,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
