import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { NodeProxyService } from '../services/node-proxy-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createNodesRoutes({
  nodeProxyService,
  db,
}: {
  nodeProxyService: NodeProxyService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  // Owner-only protection across ALL /api/nodes* endpoints
  router.use('/nodes', requireRole('owner'));
  router.use('/nodes/*', requireRole('owner'));

  router.get('/nodes/local-token/status', (c) => {
    return c.json({
      success: true,
      status: nodeProxyService.getLocalTokenStatus(),
    });
  });

  router.post('/nodes/local-token/rotate', (c) => {
    const res = nodeProxyService.rotateLocalToken();
    recordAudit(db, c, 'nodes.local_token_rotate', null, {});
    return c.json({ success: true, ...res });
  });

  router.delete('/nodes/local-token', (c) => {
    const status = nodeProxyService.revokeLocalToken();
    recordAudit(db, c, 'nodes.local_token_revoke', null, {});
    return c.json({ success: true, status });
  });

  router.get('/nodes', async (c) => {
    const probe = c.req.query('probe') === '1' || c.req.query('probe') === 'true';
    try {
      const nodes = await nodeProxyService.listNodesWithProbe(probe);
      return c.json({ success: true, nodes });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/nodes', async (c) => {
    const body = await readJsonBody<{
      name?: unknown;
      baseUrl?: unknown;
      tokenSecret?: unknown;
      enabled?: unknown;
    }>(c);
    try {
      const node = nodeProxyService.createRemoteNode(body);
      recordAudit(db, c, 'nodes.create', null, {
        nodeId: node.id,
        name: node.name,
        baseUrl: node.baseUrl,
      });
      return c.json({ success: true, node });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put('/nodes/:id', async (c) => {
    const id = c.req.param('id');
    const body = await readJsonBody<{
      name?: unknown;
      baseUrl?: unknown;
      tokenSecret?: unknown;
      enabled?: unknown;
    }>(c);
    try {
      const node = nodeProxyService.updateRemoteNode(id, body);
      recordAudit(db, c, 'nodes.update', null, {
        nodeId: node.id,
        name: node.name,
        baseUrl: node.baseUrl,
        enabled: node.enabled,
      });
      return c.json({ success: true, node });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.delete('/nodes/:id', (c) => {
    const id = c.req.param('id');
    try {
      nodeProxyService.deleteRemoteNode(id);
      recordAudit(db, c, 'nodes.delete', null, { nodeId: id });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/nodes/:id/test', async (c) => {
    const id = c.req.param('id');
    try {
      const node = await nodeProxyService.probeNode(id);
      return c.json({ success: true, node });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
