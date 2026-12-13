import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { NetworkService } from '../services/network-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createNetworkRoutes({
  networkService,
  db,
}: {
  networkService: NetworkService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/servers/:name/network/status', async (c) => {
    const serverName = c.req.param('name');
    try {
      const status = await networkService.getServerNetworkStatus(serverName);
      return c.json({ success: true, ...status });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put(
    '/servers/:name/network/share-config',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      const body = await readJsonBody<{
        publicAddress?: unknown;
        welcomeNote?: unknown;
        publicJoinEnabled?: unknown;
        publicJoinAllowModpack?: unknown;
        regeneratePublicToken?: unknown;
      }>(c);
      try {
        const shareConfig = await networkService.saveShareConfig(
          serverName,
          body,
        );
        recordAudit(db, c, 'network.share_config', serverName, {
          publicAddress: shareConfig.publicAddress,
          publicJoinEnabled: shareConfig.publicJoinEnabled,
          publicJoinAllowModpack: shareConfig.publicJoinAllowModpack,
          regeneratedPublicToken: body.regeneratePublicToken === true,
        });
        return c.json({ success: true, shareConfig });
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
