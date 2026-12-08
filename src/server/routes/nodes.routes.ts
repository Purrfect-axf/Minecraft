import type { Context } from 'hono';
import { Hono } from 'hono';
import { encodePairingCode } from '../../shared/pairing.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { NodeProxyService } from '../services/node-proxy-service.ts';
import {
  type AppEnv,
  getClientIp,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createPublicAutoRegisterRoutes({
  nodeProxyService,
  getOwnerName,
}: {
  nodeProxyService: NodeProxyService;
  getOwnerName: () => string;
}) {
  const router = new Hono<AppEnv>();

  router.post('/nodes/auto-register', async (c) => {
    const body = await readJsonBody<{
      name?: unknown;
      baseUrl?: unknown;
      nodeToken?: unknown;
      inviteToken?: unknown;
      machineId?: unknown;
    }>(c);
    const clientIp = c.get('peerIp') || getClientIp(c);
    try {
      const res = nodeProxyService.handleAutoRegister(
        body,
        clientIp,
        getOwnerName(),
      );
      return c.json({
        success: true,
        node: res.node,
        ownerName: res.ownerName,
        action: res.action,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}

export function createNodesRoutes({
  nodeProxyService,
  db,
  getSelfIdentity,
}: {
  nodeProxyService: NodeProxyService;
  db: DashboardDatabase;
  getSelfIdentity?: (c: Context<AppEnv>) => {
    nodeName: string;
    baseUrl: string;
  };
}) {
  const router = new Hono<AppEnv>();

  const resolveIdentity = (c: Context<AppEnv>) =>
    getSelfIdentity?.(c) ?? {
      nodeName: 'Owner',
      baseUrl: new URL(c.req.url).origin,
    };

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
    const identity = resolveIdentity(c);
    const pairingCode = encodePairingCode({
      name: identity.nodeName,
      baseUrl: identity.baseUrl,
      token: res.token,
    });
    recordAudit(db, c, 'nodes.local_token_rotate', null, {});
    return c.json({
      success: true,
      ...res,
      pairingCode,
      nodeName: identity.nodeName,
      baseUrl: identity.baseUrl,
    });
  });

  router.get('/nodes/invite', (c) => {
    const identity = resolveIdentity(c);
    try {
      const invite = nodeProxyService.getOwnerInviteInfo({
        ownerName: identity.nodeName,
        ownerUrl: identity.baseUrl,
      });
      return c.json({ success: true, invite });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/nodes/invite/rotate', (c) => {
    const identity = resolveIdentity(c);
    try {
      const invite = nodeProxyService.rotateOwnerInvite({
        ownerName: identity.nodeName,
        ownerUrl: identity.baseUrl,
      });
      recordAudit(db, c, 'nodes.invite_rotate', null, {});
      return c.json({ success: true, invite });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.put('/nodes/invite/toggle', async (c) => {
    const body = await readJsonBody<{ enabled?: unknown }>(c);
    const enabled = Boolean(body.enabled);
    const identity = resolveIdentity(c);
    try {
      const invite = nodeProxyService.setOwnerInviteEnabled(enabled, {
        ownerName: identity.nodeName,
        ownerUrl: identity.baseUrl,
      });
      recordAudit(db, c, 'nodes.invite_toggle', null, { enabled });
      return c.json({ success: true, invite });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/nodes/auto-register/status', (c) => {
    return c.json({
      success: true,
      status: nodeProxyService.getAutoRegisterStatus(),
    });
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
