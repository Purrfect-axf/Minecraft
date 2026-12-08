import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { DiagnosticsService } from '../services/diagnostics-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createDiagnosticsRoutes({
  diagnosticsService,
  db,
}: {
  diagnosticsService: DiagnosticsService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  // === #3 Full server.properties Editor ===
  router.get('/servers/:name/properties', async (c) => {
    const serverName = c.req.param('name');
    try {
      const data = await diagnosticsService.getFullProperties(serverName);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/properties', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ updates?: Record<string, unknown> }>(c);
    try {
      const result = await diagnosticsService.updateFullProperties(
        serverName,
        body.updates ?? {},
      );
      recordAudit(db, c, 'server.properties_bulk_update', serverName, {
        updatedKeys: result.updatedKeys,
        backupFile: result.backupFile,
      });
      return c.json({
        success: true,
        updatedKeys: result.updatedKeys,
        backupFile: result.backupFile,
        message: `บันทึก server.properties (${result.updatedKeys.length} คีย์) และสำรอง .bak แล้ว`,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  // === #3 Crash Report Analyzer ===
  router.get('/servers/:name/diagnostics/crashes', async (c) => {
    const serverName = c.req.param('name');
    try {
      const data = await diagnosticsService.analyzeCrashes(serverName);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/diagnostics/crashes/:fileName', async (c) => {
    const serverName = c.req.param('name');
    const fileName = c.req.param('fileName');
    try {
      const data = await diagnosticsService.readCrashReportFile(
        serverName,
        fileName,
      );
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  // === #10 Performance Doctor & Live Lag Inspector ===
  router.get('/servers/:name/diagnostics/performance', async (c) => {
    const serverName = c.req.param('name');
    try {
      const report = await diagnosticsService.getPerformanceReport(serverName);
      return c.json({ success: true, report });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/diagnostics/apply-tuning', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ recommendationIds?: string[] }>(c);
    try {
      const result = await diagnosticsService.applyTuning(
        serverName,
        Array.isArray(body.recommendationIds) ? body.recommendationIds : [],
      );
      recordAudit(db, c, 'diagnostics.apply_tuning', serverName, result);
      return c.json({
        success: true,
        ...result,
        message: `ปรับจูนสำเร็จ ${result.appliedIds.length} รายการ (สำรอง .bak แล้ว)`,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/diagnostics/entities', async (c) => {
    const serverName = c.req.param('name');
    try {
      const entities = await diagnosticsService.scanEntities(serverName);
      return c.json({ success: true, entities });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/diagnostics/cleanup', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ target?: string }>(c);
    try {
      const result = await diagnosticsService.cleanupEntities(
        serverName,
        body.target || '',
      );
      recordAudit(db, c, 'diagnostics.entity_cleanup', serverName, result);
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
