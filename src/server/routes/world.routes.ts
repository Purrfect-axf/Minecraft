import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { UploadedFileLike } from '../services/file-service.ts';
import type {
  ScheduleInputPayload,
  SchedulerService,
} from '../services/scheduler-service.ts';
import type { WorldService } from '../services/world-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

function isUploadedFileLike(value: unknown): value is UploadedFileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'arrayBuffer' in value &&
    typeof (value as UploadedFileLike).arrayBuffer === 'function' &&
    'size' in value
  );
}

export function createWorldRoutes({
  schedulerService,
  worldService,
  db,
}: {
  schedulerService: SchedulerService;
  worldService: WorldService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  // === #1 Task Scheduler ===
  router.get('/servers/:name/schedules', (c) => {
    const serverName = c.req.param('name');
    try {
      const tasks = schedulerService.listTasks(serverName);
      return c.json({ success: true, tasks });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/schedules', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<ScheduleInputPayload & Record<string, unknown>>(c);
    try {
      const task = schedulerService.createTask(serverName, body);
      recordAudit(db, c, 'scheduler.create', serverName, {
        taskId: task.id,
        name: task.name,
        action: task.action,
        scheduleType: task.scheduleType,
      });
      return c.json({ success: true, task }, 201);
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put('/servers/:name/schedules/:id', async (c) => {
    const serverName = c.req.param('name');
    const id = c.req.param('id');
    const body = await readJsonBody<ScheduleInputPayload & Record<string, unknown>>(c);
    try {
      const task = schedulerService.updateTask(serverName, id, body);
      recordAudit(db, c, 'scheduler.update', serverName, {
        taskId: task.id,
        name: task.name,
        enabled: task.enabled,
      });
      return c.json({ success: true, task });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.delete('/servers/:name/schedules/:id', (c) => {
    const serverName = c.req.param('name');
    const id = c.req.param('id');
    try {
      schedulerService.deleteTask(serverName, id);
      recordAudit(db, c, 'scheduler.delete', serverName, { taskId: id });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/schedules/:id/run', async (c) => {
    const serverName = c.req.param('name');
    const id = c.req.param('id');
    try {
      const task = await schedulerService.executeTask(id, {
        trigger: 'manual',
        serverName,
      });
      recordAudit(db, c, 'scheduler.trigger', serverName, {
        taskId: task.id,
        status: task.lastStatus,
      });
      return c.json({ success: true, task });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  // === #2 World Control & Gamerules ===
  router.get('/servers/:name/world/state', async (c) => {
    const serverName = c.req.param('name');
    try {
      const state = await worldService.getWorldState(serverName);
      return c.json({ success: true, state });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/world/time', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ preset?: string }>(c);
    try {
      const result = await worldService.setTime(serverName, body.preset || '');
      recordAudit(db, c, 'world.time', serverName, { preset: result.preset });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/world/weather', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      weather?: string;
      durationSeconds?: number;
    }>(c);
    try {
      const result = await worldService.setWeather(
        serverName,
        body.weather || '',
        body.durationSeconds,
      );
      recordAudit(db, c, 'world.weather', serverName, {
        weather: result.weather,
        durationSeconds: result.durationSeconds,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/world/gamerule', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      rule?: string;
      value?: boolean | number;
    }>(c);
    try {
      const result = await worldService.setGamerule(
        serverName,
        body.rule || '',
        body.value as boolean | number,
      );
      recordAudit(db, c, 'world.gamerule', serverName, {
        rule: result.rule,
        resolvedRule: result.resolvedRule,
        value: result.value,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/world/border', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      size?: number;
      transitionSeconds?: number;
    }>(c);
    try {
      const result = await worldService.setWorldBorder(
        serverName,
        body.size as number,
        body.transitionSeconds,
      );
      recordAudit(db, c, 'world.border', serverName, {
        size: result.size,
        transitionSeconds: result.transitionSeconds,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/world/broadcast', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      mode?: string;
      message?: string;
      subtitle?: string;
      color?: string;
    }>(c);
    try {
      const result = await worldService.broadcastMessage(serverName, body);
      recordAudit(db, c, 'world.broadcast', serverName, {
        mode: result.mode,
        message: result.message,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  // === #7 World Switcher & Dimension Reset ===
  router.get('/servers/:name/worlds', async (c) => {
    const serverName = c.req.param('name');
    try {
      const data = await worldService.listWorlds(serverName);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/worlds/switch', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      worldName?: string;
      createIfMissing?: boolean;
    }>(c);
    try {
      const result = await worldService.switchWorld(serverName, {
        worldName: body.worldName || '',
        createIfMissing: Boolean(body.createIfMissing),
      });
      recordAudit(db, c, 'world.switch', serverName, {
        worldName: result.activeWorld,
        createIfMissing: Boolean(body.createIfMissing),
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/worlds/upload', async (c) => {
    const serverName = c.req.param('name');
    try {
      const body = await c.req.parseBody();
      const worldName = String(body.worldName ?? '');
      const rawFile = body.file;
      const uploaded = isUploadedFileLike(rawFile) ? rawFile : null;

      const result = await worldService.uploadWorldZip(
        serverName,
        worldName,
        uploaded,
      );
      recordAudit(db, c, 'world.upload', serverName, {
        worldName: result.worldName,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/worlds/reset-dimension', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ dimension?: string }>(c);
    try {
      const result = await worldService.resetDimension(
        serverName,
        body.dimension || '',
      );
      recordAudit(db, c, 'world.reset_dimension', serverName, {
        dimension: result.dimension,
        backupFile: result.backupFile,
        deletedPaths: result.deletedPaths,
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
