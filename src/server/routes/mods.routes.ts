import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { ModService } from '../services/mod-service.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createModsRoutes({
  modService,
  processManager,
  db,
}: {
  modService: ModService;
  processManager: ProcessManager;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/mods/search', async (c) => {
    const query = c.req.query('query') || '';
    const loader = c.req.query('loader') || 'fabric';
    const gameVersion = c.req.query('gameVersion') || '';
    try {
      const results = await modService.searchModrinth({
        query,
        loader,
        gameVersion,
      });
      return c.json({ success: true, results });
    } catch (e) {
      return c.json({ success: false, error: (e as Error).message }, 502);
    }
  });

  router.post('/mods/install', async (c) => {
    const { serverName, projectId, loader = 'fabric', gameVersion } =
      await readJsonBody<{
        serverName?: string;
        projectId?: string;
        loader?: string;
        gameVersion?: string;
      }>(c);
    if (!serverName || !projectId) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }
    try {
      const installed = await modService.installModrinth({
        serverName,
        projectId,
        loader,
        gameVersion,
      });
      recordAudit(db, c, 'mod.install', serverName, {
        projectId,
        fileName: installed.fileName,
        folder: installed.folder,
      });
      return c.json({
        success: true,
        message: `ติดตั้ง "${installed.title}" (${installed.fileName}) สำเร็จ`,
        fileName: installed.fileName,
        folder: installed.folder,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/heal', async (c) => {
    const { serverName } = await readJsonBody<{ serverName?: string }>(c);
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุชื่อเซิร์ฟเวอร์' }, 400);
    }
    try {
      const result = await modService.runAutoHeal(serverName, {
        ensureStoppedFn: (name) => processManager.ensureServerFullyStopped(name),
      });
      recordAudit(db, c, 'server.heal', serverName, {
        totalQuarantined: result.totalQuarantined,
      });
      return c.json({
        success: true,
        message: `ตรวจสอบและซ่อมแซมเรียบร้อย (กักกันไฟล์ทั้งหมด ${result.totalQuarantined} รายการ)`,
        result,
      });
    } catch (error) {
      return c.json(
        { success: false, error: (error as Error).message },
        getErrorStatus(error, 400),
      );
    }
  });

  return router;
}
