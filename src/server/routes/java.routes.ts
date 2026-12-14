import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { JavaRuntimeService } from '../services/java-runtime-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createJavaRoutes({
  javaRuntimeService,
  db,
}: {
  javaRuntimeService: JavaRuntimeService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/java/runtimes', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    try {
      const runtimes = await javaRuntimeService.listRuntimes(refresh);
      return c.json({ success: true, runtimes });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 500),
      );
    }
  });

  router.get('/java/catalog', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    try {
      const catalog = await javaRuntimeService.getAvailableCatalog(refresh);
      return c.json({ success: true, ...catalog });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 500),
      );
    }
  });

  router.post(
    '/java/install',
    requireRole('owner', 'admin'),
    async (c) => {
      const body = await readJsonBody<{ major?: unknown }>(c);
      const major = Number(body.major);
      try {
        const runtime = await javaRuntimeService.installManagedJava(major);
        recordAudit(db, c, 'java.install', null, {
          major,
          path: runtime.path,
        });
        return c.json({ success: true, runtime });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.get('/servers/:name/java/status', async (c) => {
    const serverName = c.req.param('name');
    const refresh = c.req.query('refresh') === 'true';
    try {
      const status = await javaRuntimeService.getServerJavaStatus(
        serverName,
        refresh,
      );
      return c.json({ success: true, ...status });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put(
    '/servers/:name/java',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      const body = await readJsonBody<{ javaPath?: unknown }>(c);
      const javaPath =
        body.javaPath === undefined || body.javaPath === null
          ? ''
          : String(body.javaPath);
      try {
        const status = await javaRuntimeService.setServerJavaPath(
          serverName,
          javaPath,
        );
        recordAudit(db, c, 'server.java_set', serverName, {
          javaPath: status.configuredJavaPath || 'auto',
          resolvedMajor: status.resolvedRuntime?.major ?? null,
        });
        return c.json({ success: true, ...status });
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
