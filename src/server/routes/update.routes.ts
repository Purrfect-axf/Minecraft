import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { UpdateService } from '../services/update-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createUpdateRoutes({
  updateService,
  db,
}: {
  updateService: UpdateService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/update/status', requireRole('owner', 'admin'), async (c) => {
    const fetchRemote =
      c.req.query('fetch') === '1' || c.req.query('fetch') === 'true';
    try {
      const status = await updateService.getStatus({ fetchRemote });
      return c.json({ success: true, status });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/update/apply', requireRole('owner'), async (c) => {
    const body = await readJsonBody<{
      allowWhileRunning?: unknown;
      restart?: unknown;
    }>(c);
    try {
      const result = await updateService.applyUpdate({
        allowWhileRunning: body.allowWhileRunning === true,
        restart: body.restart !== false,
      });
      recordAudit(db, c, 'system.update_apply', null, {
        updated: result.updated,
        previousCommit: result.previousCommit,
        currentCommit: result.currentCommit,
        installedDeps: result.installedDeps,
        restarting: result.restarting,
      });
      return c.json({ success: true, result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
