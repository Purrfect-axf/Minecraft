import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import type { NetworkService } from '../services/network-service.ts';
import type { ProcessManager } from '../services/process-manager.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

function parseSlotId(raw: string): number {
  const id = Number.parseInt(String(raw || ''), 10);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('รหัสช่อง Public ไม่ถูกต้อง') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  return id;
}

export function createNetworkRoutes({
  networkService,
  processManager,
  db,
}: {
  networkService: NetworkService;
  processManager?: ProcessManager;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/network/public-slots', async (c) => {
    try {
      const slots = await networkService.listPublicSlotsWithUsage(
        processManager?.getActiveServerNames() ?? [],
      );
      return c.json({ success: true, slots });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post(
    '/network/public-slots',
    requireRole('owner', 'admin'),
    async (c) => {
      const body = await readJsonBody<{
        localPort?: unknown;
        publicAddress?: unknown;
        label?: unknown;
        enabled?: unknown;
      }>(c);
      try {
        const slot = networkService.createPublicSlot(body);
        recordAudit(db, c, 'network.public_slot_create', null, {
          slotId: slot.id,
          localPort: slot.localPort,
          publicAddress: slot.publicAddress,
        });
        return c.json({ success: true, slot });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.put(
    '/network/public-slots/:id',
    requireRole('owner', 'admin'),
    async (c) => {
      try {
        const id = parseSlotId(c.req.param('id'));
        const body = await readJsonBody<{
          localPort?: unknown;
          publicAddress?: unknown;
          label?: unknown;
          enabled?: unknown;
        }>(c);
        const slot = networkService.updatePublicSlot(id, body);
        recordAudit(db, c, 'network.public_slot_update', null, {
          slotId: slot.id,
          localPort: slot.localPort,
          publicAddress: slot.publicAddress,
          enabled: slot.enabled,
        });
        return c.json({ success: true, slot });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.delete(
    '/network/public-slots/:id',
    requireRole('owner', 'admin'),
    async (c) => {
      try {
        const id = parseSlotId(c.req.param('id'));
        networkService.deletePublicSlot(id);
        recordAudit(db, c, 'network.public_slot_delete', null, {
          slotId: id,
        });
        return c.json({ success: true });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.get('/servers/:name/network/status', async (c) => {
    const serverName = c.req.param('name');
    try {
      const status = await networkService.getServerNetworkStatus(
        serverName,
        processManager?.getActiveServerNames() ?? [],
      );
      return c.json({ success: true, ...status });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post(
    '/servers/:name/network/playit/start',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      try {
        const res = await networkService.startPlayit();
        recordAudit(db, c, 'network.playit_start', serverName, {
          pid: res.playit.pid,
          alreadyRunning: Boolean(res.alreadyRunning),
        });
        return c.json({ success: true, ...res });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.post(
    '/servers/:name/network/playit/stop',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      try {
        const res = await networkService.stopPlayit();
        recordAudit(db, c, 'network.playit_stop', serverName, {
          stopped: res.stopped,
        });
        return c.json({ success: true, ...res });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.put(
    '/servers/:name/network/share-config',
    requireRole('owner', 'admin'),
    async (c) => {
      const serverName = c.req.param('name');
      const body = await readJsonBody<{
        publicAddress?: unknown;
        welcomeNote?: unknown;
        autoStartPlayit?: unknown;
        autoStopPlayit?: unknown;
        usePublicPool?: unknown;
      }>(c);
      try {
        const shareConfig = await networkService.saveShareConfig(
          serverName,
          body,
        );
        recordAudit(db, c, 'network.share_config', serverName, {
          publicAddress: shareConfig.publicAddress,
          autoStartPlayit: shareConfig.autoStartPlayit,
          autoStopPlayit: shareConfig.autoStopPlayit,
          usePublicPool: shareConfig.usePublicPool,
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
