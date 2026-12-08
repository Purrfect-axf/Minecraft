import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { NotificationBus } from '../services/notification-bus.ts';
import type { TelemetryService } from '../services/telemetry-service.ts';
import type { AppEnv } from './helpers.ts';

export function createSystemRoutes({
  telemetryService,
  notificationBus,
  db,
}: {
  telemetryService: TelemetryService;
  notificationBus: NotificationBus;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/system', async (c) => {
    const snapshot = await telemetryService.getCurrentSnapshot();
    const { sample, servers, lanIps, primaryLanIp, maxUploadMb, discordWebhookConfigured } =
      snapshot;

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
