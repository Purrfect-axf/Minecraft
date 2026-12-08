import fs from 'node:fs';
import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import { getForbiddenMessage } from '../middleware/auth.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createConsoleRoutes({
  serverPaths,
  processManager,
  db,
}: {
  serverPaths: ServerPaths;
  processManager: ProcessManager;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.post('/control', async (c) => {
    const body = await readJsonBody<{ serverName?: string; action?: string }>(c);
    const { serverName, action } = body;
    if (!serverName) {
      return c.json({ success: false, error: 'ยังไม่ได้เลือกเซิร์ฟเวอร์' }, 400);
    }

    try {
      const targetFolder = serverPaths.resolveServer(serverName);
      if (!fs.existsSync(targetFolder)) {
        return c.json({ success: false, error: 'ไม่พบโฟลเดอร์' }, 404);
      }

      if (action === 'stop') {
        await processManager.stop(serverName);
        recordAudit(db, c, 'server.stop', serverName);
        return c.json({
          success: true,
          message: 'ส่งคำสั่งปิดเซิร์ฟเวอร์เรียบร้อย',
        });
      }
      if (action === 'start') {
        await processManager.start(serverName, { manual: true });
        recordAudit(db, c, 'server.start', serverName);
        return c.json({
          success: true,
          message: 'กำลังเปิดเซิร์ฟเวอร์...',
        });
      }
      if (action === 'restart') {
        await processManager.restart(serverName);
        recordAudit(db, c, 'server.restart', serverName);
        return c.json({
          success: true,
          message: 'กำลังรีสตาร์ท...',
        });
      }
      if (action === 'force-kill' || action === 'kill') {
        const actor = c.get('user');
        if (actor && actor.role !== 'owner' && actor.role !== 'admin') {
          return c.json(
            { success: false, error: getForbiddenMessage(actor.role) },
            403,
          );
        }
        await processManager.forceKill(serverName);
        recordAudit(db, c, 'server.force_kill', serverName);
        return c.json({
          success: true,
          message: 'บังคับปิดเซิร์ฟเวอร์แล้ว',
        });
      }

      return c.json({ success: false, error: 'ไม่รู้จัก action นี้' }, 400);
    } catch (error) {
      return c.json(
        { success: false, error: (error as Error).message },
        getErrorStatus(error, 400),
      );
    }
  });

  router.post('/status', async (c) => {
    const body = await readJsonBody<{ serverName?: string }>(c);
    if (!body.serverName) {
      return c.json(
        { success: false, message: 'ยังไม่ได้เลือกเซิร์ฟเวอร์' },
        400,
      );
    }
    try {
      const status = await processManager.getStatus(body.serverName);
      return c.json({
        success: status.isRunning,
        ...status,
      });
    } catch (e) {
      return c.json(
        {
          success: false,
          message: 'Offline',
          isRunning: false,
          error: (e as Error).message,
        },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/command', async (c) => {
    const body = await readJsonBody<{ serverName?: string; command?: string }>(
      c,
    );
    if (!body.serverName) {
      return c.json({ success: false, error: 'ยังไม่ได้เลือกเซิร์ฟเวอร์' }, 400);
    }
    if (!body.command || !String(body.command).trim()) {
      return c.json({ success: false, error: 'กรุณาระบุคำสั่ง' }, 400);
    }
    try {
      const result = await processManager.sendCommand(body.serverName, body.command);
      recordAudit(db, c, 'server.command', body.serverName, {
        command: String(body.command).slice(0, 120),
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 500),
      );
    }
  });

  router.post('/logs', async (c) => {
    const body = await readJsonBody<{ serverName?: string; limit?: number }>(c);
    if (!body.serverName) {
      return c.json({ success: false, error: 'ยังไม่ได้เลือกเซิร์ฟเวอร์' }, 400);
    }
    try {
      const limit = Math.max(10, Math.min(500, Number(body.limit) || 200));
      const lines = await processManager.getRecentLogs(body.serverName, limit);
      if (!lines.length) {
        const logPath = serverPaths.resolveServerFile(
          body.serverName,
          'logs/latest.log',
        );
        if (!fs.existsSync(logPath)) {
          return c.json({ success: false, error: 'ยังไม่มีไฟล์ log' });
        }
      }
      return c.json({ success: true, lines, logs: lines.join('\n') });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
