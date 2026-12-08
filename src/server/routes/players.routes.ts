import { Hono } from 'hono';
import type {
  InventoryContainer,
  InventoryEnchantment,
  PlayerStatsSortBy,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { ItemIconService } from '../services/item-icon-service.ts';
import type { PlayerService } from '../services/player-service.ts';
import type { PlayerStatsService } from '../services/player-stats-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

const VALID_STATS_SORTS = new Set<PlayerStatsSortBy>([
  'playTime',
  'kills',
  'deaths',
  'blocksMined',
  'distance',
]);

export function createPlayersRoutes({
  playerService,
  playerStatsService,
  itemIconService,
  db,
}: {
  playerService: PlayerService;
  playerStatsService?: PlayerStatsService;
  itemIconService?: ItemIconService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/items/icon/:itemId', async (c) => {
    if (!itemIconService) {
      return c.json({ success: false, error: 'Item icon service unavailable' }, 404);
    }
    const itemId = c.req.param('itemId');
    const pngBuffer = await itemIconService.getItemIcon(itemId);
    if (!pngBuffer) {
      return c.json({ success: false, error: 'Item icon not found' }, 404);
    }
    return new Response(new Uint8Array(pngBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=604800, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  router.get('/servers/:name/players', async (c) => {
    const serverName = c.req.param('name');
    try {
      const overview = await playerService.getOverview(serverName);
      return c.json({ success: true, ...overview });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/players/stats', async (c) => {
    if (!playerStatsService) {
      return c.json(
        { success: false, error: 'Player stats service unavailable' },
        503,
      );
    }
    const serverName = c.req.param('name');
    const rawSort = c.req.query('sort') || 'playTime';
    const sortBy: PlayerStatsSortBy = VALID_STATS_SORTS.has(
      rawSort as PlayerStatsSortBy,
    )
      ? (rawSort as PlayerStatsSortBy)
      : 'playTime';

    if (c.req.query('refresh') === '1') {
      playerStatsService.invalidate(serverName);
    }

    try {
      const stats = await playerStatsService.getStats(serverName, sortBy);
      return c.json({ success: true, ...stats });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/players/action', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      action?: string;
      playerName?: string;
      reason?: string;
      gamemode?: string;
      targetPlayer?: string;
      x?: number;
      y?: number;
      z?: number;
    }>(c);

    if (!body.action || !body.playerName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await playerService.performAction(serverName, body.action, {
        playerName: body.playerName,
        reason: body.reason,
        gamemode: body.gamemode,
        targetPlayer: body.targetPlayer,
        x: body.x,
        y: body.y,
        z: body.z,
      });
      recordAudit(db, c, `player.${body.action}`, serverName, {
        playerName: body.playerName,
        command: result.command,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/players/:player/inventory', async (c) => {
    const serverName = c.req.param('name');
    const playerName = c.req.param('player');
    try {
      const result = await playerService.readOnlineInventory(
        serverName,
        playerName,
      );
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/players/:player/inventory/slot', async (c) => {
    const serverName = c.req.param('name');
    const playerName = c.req.param('player');
    const container = (c.req.query('container') || 'inventory') as InventoryContainer;
    const rawSlot = c.req.query('slot');
    const slotNum = rawSlot !== undefined ? Number.parseInt(rawSlot, 10) : Number.NaN;
    if (Number.isNaN(slotNum)) {
      return c.json({ success: false, error: 'กรุณาระบุหมายเลขช่อง (slot)' }, 400);
    }
    try {
      const inspection = await playerService.inspectSlot(
        serverName,
        playerName,
        container,
        slotNum,
      );
      return c.json({ success: true, inspection });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/inventory/confiscate', async (c) => {
    const { serverName, playerName, itemId, amount, slot, container } =
      await readJsonBody<{
        serverName?: string;
        playerName?: string;
        itemId?: string;
        amount?: number | string;
        slot?: number;
        container?: InventoryContainer;
      }>(c);
    if (!serverName || !playerName || !itemId || amount === undefined) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await playerService.confiscateItem(serverName, {
        playerName,
        itemId,
        amount,
        slot,
        container,
      });
      recordAudit(db, c, 'inventory.confiscate', serverName, {
        playerName: result.entry.playerName,
        itemId: result.entry.itemId,
        amount: result.entry.amount,
        slot: result.entry.slot,
        container: result.entry.container || 'inventory',
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/inventory/slot-action', async (c) => {
    const body = await readJsonBody<{
      serverName?: string;
      action?: string;
      playerName?: string;
      container?: InventoryContainer;
      slot?: number;
      expectedItemId?: string;
      count?: number;
      targetPlayer?: string;
      amount?: number;
      fromContainer?: InventoryContainer;
      fromSlot?: number;
      toContainer?: InventoryContainer;
      toSlot?: number;
      enchantments?: InventoryEnchantment[];
      customName?: string | null;
      customNameColor?: string | null;
      unbreakable?: boolean;
      repair?: boolean;
      itemId?: string;
      sourcePlayer?: string;
      sourceContainer?: InventoryContainer;
      sourceSlot?: number;
      targetContainer?: InventoryContainer;
      targetSlot?: number;
    }>(c);

    if (!body.serverName || !body.action || !body.playerName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await playerService.performSlotAction(body.serverName, {
        action: body.action,
        playerName: body.playerName,
        container: body.container,
        slot: body.slot,
        expectedItemId: body.expectedItemId,
        count: body.count,
        targetPlayer: body.targetPlayer,
        amount: body.amount,
        fromContainer: body.fromContainer,
        fromSlot: body.fromSlot,
        toContainer: body.toContainer,
        toSlot: body.toSlot,
        enchantments: body.enchantments,
        customName: body.customName,
        customNameColor: body.customNameColor,
        unbreakable: body.unbreakable,
        repair: body.repair,
        itemId: body.itemId,
        sourcePlayer: body.sourcePlayer,
        sourceContainer: body.sourceContainer,
        sourceSlot: body.sourceSlot,
        targetContainer: body.targetContainer,
        targetSlot: body.targetSlot,
      });
      recordAudit(db, c, `inventory.slot.${body.action}`, body.serverName, {
        playerName: body.playerName,
        action: body.action,
        container: body.container ?? body.toContainer,
        slot: body.slot ?? body.toSlot,
        itemId: body.expectedItemId ?? body.itemId,
        targetPlayer: body.targetPlayer,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/inventory/bulk-action', async (c) => {
    const body = await readJsonBody<{
      serverName?: string;
      action?: string;
      playerName?: string;
      level?: number;
    }>(c);

    if (!body.serverName || !body.action || !body.playerName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await playerService.performBulkAction(body.serverName, {
        action: body.action,
        playerName: body.playerName,
        level: body.level,
      });
      recordAudit(db, c, `inventory.bulk.${body.action}`, body.serverName, {
        playerName: body.playerName,
        level: body.level,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/inventory/snapshots', (c) => {
    const serverName = c.req.param('name');
    const playerName = c.req.query('playerName') || undefined;
    try {
      const snapshots = playerService.listInventorySnapshots(
        serverName,
        playerName,
      );
      return c.json({ success: true, snapshots });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/inventory/snapshots', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      playerName?: string;
      label?: string;
      includeEnderChest?: boolean;
    }>(c);
    if (!body.playerName) {
      return c.json({ success: false, error: 'กรุณาระบุชื่อผู้เล่น' }, 400);
    }
    try {
      const snapshot = await playerService.createInventorySnapshot(serverName, {
        playerName: body.playerName,
        label: body.label,
        includeEnderChest: body.includeEnderChest,
      });
      recordAudit(db, c, 'inventory.snapshot.create', serverName, {
        snapshotId: snapshot.id,
        playerName: snapshot.playerName,
        label: snapshot.label,
        itemCount: snapshot.itemCount,
      });
      return c.json({ success: true, snapshot });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/inventory/snapshots/:id/restore', async (c) => {
    const serverName = c.req.param('name');
    const snapshotId = c.req.param('id');
    const body = await readJsonBody<{
      targetPlayer?: string;
      clearBeforeRestore?: boolean;
      restoreEnderChest?: boolean;
    }>(c);
    if (!body.targetPlayer) {
      return c.json({ success: false, error: 'กรุณาระบุผู้เล่นปลายทาง' }, 400);
    }
    try {
      const result = await playerService.restoreInventorySnapshot(
        serverName,
        snapshotId,
        {
          targetPlayer: body.targetPlayer,
          clearBeforeRestore: body.clearBeforeRestore,
          restoreEnderChest: body.restoreEnderChest,
        },
      );
      recordAudit(db, c, 'inventory.snapshot.restore', serverName, {
        snapshotId,
        targetPlayer: body.targetPlayer,
        restoredCount: result.restoredCount,
        clearBeforeRestore: Boolean(body.clearBeforeRestore),
        restoreEnderChest: Boolean(body.restoreEnderChest),
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.delete('/servers/:name/inventory/snapshots/:id', (c) => {
    const serverName = c.req.param('name');
    const snapshotId = c.req.param('id');
    try {
      playerService.deleteInventorySnapshot(serverName, snapshotId);
      recordAudit(db, c, 'inventory.snapshot.delete', serverName, {
        snapshotId,
      });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/inventory/history', async (c) => {
    const { serverName, playerName } = await readJsonBody<{
      serverName?: string;
      playerName?: string;
    }>(c);
    if (!serverName) {
      return c.json({ success: false, error: 'ไม่ระบุเซิร์ฟเวอร์' }, 400);
    }
    try {
      const history = await playerService.getInventoryHistory(
        serverName,
        playerName,
      );
      return c.json({ success: true, history });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/inventory/undo', async (c) => {
    const { serverName, historyId } = await readJsonBody<{
      serverName?: string;
      historyId?: string;
    }>(c);
    if (!serverName || !historyId) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await playerService.undoInventoryAction(
        serverName,
        historyId,
      );
      recordAudit(db, c, 'inventory.undo', serverName, {
        historyId,
        playerName: result.entry.playerName,
        itemId: result.entry.itemId,
        amount: result.entry.amount,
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
