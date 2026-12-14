import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import {
  BackupConflictError,
  type BackupService,
} from '../services/backup-service.ts';
import type { FileService } from '../services/file-service.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createBackupsRoutes({
  backupService,
  fileService,
  processManager,
  db,
}: {
  backupService: BackupService;
  fileService: FileService;
  processManager?: ProcessManager;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.post('/backup', async (c) => {
    const body = await readJsonBody<{ serverName?: string; async?: boolean }>(c);
    const { serverName } = body;
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }

    if (backupService.isBackupInProgress(serverName)) {
      return c.json(
        {
          success: false,
          error: 'เซิร์ฟเวอร์นี้กำลังทำการ Backup อยู่ กรุณารอให้เสร็จก่อน',
        },
        409,
      );
    }

    if (body.async) {
      void backupService
        .createBackup(serverName)
        .then((result) => {
          recordAudit(db, c, 'backup.create', serverName, {
            fileName: result.fileName,
            includedWorlds: result.includedWorlds,
          });
        })
        .catch(() => {});
      return c.json(
        {
          success: true,
          started: true,
          message: 'กำลังทำการ Backup แบบพื้นหลัง...',
        },
        202,
      );
    }

    try {
      const result = await backupService.createBackup(serverName);
      recordAudit(db, c, 'backup.create', serverName, {
        fileName: result.fileName,
        includedWorlds: result.includedWorlds,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof BackupConflictError) {
        return c.json({ success: false, error: error.message }, 409);
      }
      return c.json(
        { success: false, error: `Backup ล้มเหลว: ${(error as Error).message}` },
        getErrorStatus(error, 400),
      );
    }
  });

  router.post('/backups/list', async (c) => {
    const { serverName } = await readJsonBody<{ serverName?: string }>(c);
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const backups = await backupService.listBackups(serverName);
      return c.json({ success: true, backups });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/backups/delete', async (c) => {
    const { serverName, fileName } = await readJsonBody<{
      serverName?: string;
      fileName?: string;
    }>(c);
    if (!serverName || !fileName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }
    try {
      await backupService.deleteBackup(serverName, fileName);
      recordAudit(db, c, 'backup.delete', serverName, { fileName });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post(
    '/backups/restore',
    requireRole('owner', 'admin'),
    async (c) => {
      const { serverName, fileName } = await readJsonBody<{
        serverName?: string;
        fileName?: string;
      }>(c);
      if (!serverName || !fileName) {
        return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
      }
      try {
        const result = await backupService.restoreBackup(serverName, fileName, {
          isServerRunning: () => {
            if (!processManager) return false;
            if (processManager.isAliveCached(serverName)) return true;
            const st = processManager.getLifecycleState(serverName, false);
            return st === 'starting' || st === 'online' || st === 'stopping';
          },
        });
        recordAudit(db, c, 'backup.restore', serverName, {
          fileName,
          restoredWorlds: result.restoredWorlds,
          safetyBackupFile: result.safetyBackupFile,
        });
        return c.json({ success: true, ...result });
      } catch (e) {
        if (e instanceof BackupConflictError) {
          return c.json({ success: false, error: e.message }, 409);
        }
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.get('/download', (c) => {
    const serverName = c.req.query('serverName') || '';
    const type = c.req.query('type') || '';
    const targetPath = c.req.query('path') || '';

    try {
      const fullPath = fileService.resolveDownload(serverName, type, targetPath);
      if (!fs.existsSync(fullPath)) {
        return c.text('File not found', 404);
      }
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        return c.text('Cannot download a directory directly', 400);
      }
      const baseName = path.basename(fullPath).replace(/["\r\n]/g, '_');
      return new Response(Bun.file(fullPath), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${baseName}"`,
        },
      });
    } catch (e) {
      return c.text((e as Error).message, getErrorStatus(e, 400));
    }
  });

  return router;
}
