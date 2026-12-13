import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  InventoryContainer,
  InventoryHistoryEntry,
  InventorySlotInspection,
  InventorySlotItem,
  InventorySnapshot,
  PlayerVitals,
} from '../../shared/types.ts';
import { apiDelete, apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import {
  formatDimensionLabel,
  formatEnchantDisplay,
  formatEnchantListDisplay,
  getItemCatalogEntry,
  getItemMaxDurability,
  normalizeMcShortId,
} from '../lib/mc-item-catalog.ts';
import type { ConfirmDialogRequest, ConfirmDialogResult } from './ConfirmDialog.tsx';
import { MinecraftItemIcon } from './MinecraftItemIcon.tsx';
import { TactileButton } from './UiPrimitives.tsx';
import {
  InventoryContextMenu,
  type SlotContextAction,
} from './inventory/InventoryContextMenu.tsx';
import {
  CreateSnapshotModal,
  InventorySnapshotsView,
  RestoreSnapshotModal,
} from './inventory/InventorySnapshotsView.tsx';
import {
  type ContextMenuState,
  type InventoryClipboardItem,
  type InventorySubTab,
  type SelectedSlotRef,
  getSlotDisplayLabel,
} from './inventory/InventoryTypes.ts';
import { ItemEnchantEditorModal } from './inventory/ItemEnchantEditorModal.tsx';
import { ItemPickerModal, type PlaceItemPayload } from './inventory/ItemPickerModal.tsx';
import { MoveSlotModal } from './inventory/MoveSlotModal.tsx';
import { TransferItemModal } from './inventory/TransferItemModal.tsx';

type InventorySource = 'rcon' | 'playerdata' | 'none';

export function InventoryModal({
  open,
  serverName,
  playerName,
  onlinePlayers = [],
  onClose,
  onConfirm,
  onToast,
}: {
  open: boolean;
  serverName: string;
  playerName: string | null;
  onlinePlayers?: string[];
  onClose: () => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<InventorySubTab>('inventory');
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [invMap, setInvMap] = useState<Record<number, InventorySlotItem>>({});
  const [enderMap, setEnderMap] = useState<Record<number, InventorySlotItem>>({});
  const [vitals, setVitals] = useState<PlayerVitals | null>(null);
  const [source, setSource] = useState<InventorySource>('rcon');
  const [history, setHistory] = useState<InventoryHistoryEntry[]>([]);
  const [snapshots, setSnapshots] = useState<InventorySnapshot[]>([]);
  const [snapshotFilter, setSnapshotFilter] = useState<'player' | 'all'>('player');
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [selectedSlot, setSelectedSlot] = useState<SelectedSlotRef | null>(null);
  const [inspected, setInspected] = useState<InventorySlotInspection | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const inspectSeqRef = useRef(0);

  const [clipboard, setClipboard] = useState<InventoryClipboardItem | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragSource, setDragSource] = useState<{
    container: InventoryContainer;
    slot: number;
    item: InventorySlotItem;
  } | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const [enchantEditTarget, setEnchantEditTarget] = useState<{
    container: InventoryContainer;
    slot: number;
    item: InventorySlotItem;
  } | null>(null);
  const [pickerTarget, setPickerTarget] = useState<{
    container: InventoryContainer;
    slot: number | null;
  } | null>(null);
  const [moveTarget, setMoveTarget] = useState<{
    container: InventoryContainer;
    slot: number;
    item: InventorySlotItem;
  } | null>(null);
  const [transferTarget, setTransferTarget] = useState<{
    container: InventoryContainer;
    slot: number;
    item: InventorySlotItem;
  } | null>(null);
  const [createSnapshotOpen, setCreateSnapshotOpen] = useState(false);
  const [restoreSnapshotTarget, setRestoreSnapshotTarget] =
    useState<InventorySnapshot | null>(null);

  const confirmBusyRef = useRef(false);
  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<InventorySubTab, HTMLButtonElement | null>>({
    inventory: null,
    enderchest: null,
    history: null,
    snapshots: null,
  });

  const safeConfirm = useCallback(
    async (req: ConfirmDialogRequest): Promise<ConfirmDialogResult> => {
      confirmBusyRef.current = true;
      try {
        return await onConfirm(req);
      } finally {
        // Delay clearing flag slightly so Esc keyup/keydown doesn't bubble back to parent close
        setTimeout(() => {
          confirmBusyRef.current = false;
        }, 40);
      }
    },
    [onConfirm],
  );

  const loadSnapshots = useCallback(
    async (mode: 'player' | 'all' = snapshotFilter) => {
      if (!serverName || !playerName) return;
      setSnapshotsLoading(true);
      try {
        const query =
          mode === 'player'
            ? `?playerName=${encodeURIComponent(playerName)}`
            : '';
        const res = await apiGet<{ snapshots: InventorySnapshot[] }>(
          `/api/servers/${encodeURIComponent(serverName)}/inventory/snapshots${query}`,
        );
        setSnapshots(res.snapshots || []);
      } catch (err) {
        onToast('error', (err as Error).message);
      } finally {
        setSnapshotsLoading(false);
      }
    },
    [serverName, playerName, snapshotFilter, onToast],
  );

  const inspectSlot = useCallback(
    async (container: InventoryContainer, slot: number, hasItem: boolean) => {
      if (!serverName || !playerName || !hasItem) {
        inspectSeqRef.current += 1;
        setInspected(null);
        setInspectLoading(false);
        return;
      }
      const seq = ++inspectSeqRef.current;
      setInspectLoading(true);
      try {
        const res = await apiGet<{ inspection: InventorySlotInspection | null }>(
          `/api/servers/${encodeURIComponent(serverName)}/players/${encodeURIComponent(playerName)}/inventory/slot?container=${encodeURIComponent(container)}&slot=${slot}`,
        );
        if (inspectSeqRef.current === seq) {
          setInspected(res.inspection ?? null);
        }
      } catch {
        if (inspectSeqRef.current === seq) {
          setInspected(null);
        }
      } finally {
        if (inspectSeqRef.current === seq) {
          setInspectLoading(false);
        }
      }
    },
    [serverName, playerName],
  );

  const loadData = useCallback(async () => {
    if (!serverName || !playerName) return;
    setLoading(true);
    setLoadError('');
    try {
      const snapQuery =
        snapshotFilter === 'player'
          ? `?playerName=${encodeURIComponent(playerName)}`
          : '';
      const [invRes, histRes, snapRes] = await Promise.all([
        apiGet<{
          source: InventorySource;
          supported: boolean;
          items: InventorySlotItem[];
          enderItems?: InventorySlotItem[];
          vitals?: PlayerVitals;
          raw: string;
        }>(
          `/api/servers/${encodeURIComponent(serverName)}/players/${encodeURIComponent(playerName)}/inventory`,
        ),
        apiPost<{ history: InventoryHistoryEntry[] }>('/api/inventory/history', {
          serverName,
          playerName,
        }),
        apiGet<{ snapshots: InventorySnapshot[] }>(
          `/api/servers/${encodeURIComponent(serverName)}/inventory/snapshots${snapQuery}`,
        ),
      ]);

      const nextInvMap: Record<number, InventorySlotItem> = {};
      for (const item of invRes.items || []) {
        nextInvMap[item.slot] = item;
      }
      const nextEnderMap: Record<number, InventorySlotItem> = {};
      for (const item of invRes.enderItems || []) {
        nextEnderMap[item.slot] = item;
      }

      setInvMap(nextInvMap);
      setEnderMap(nextEnderMap);
      setVitals(invRes.vitals ?? null);
      setSource(invRes.source || 'none');
      setHistory(histRes.history || []);
      setSnapshots(snapRes.snapshots || []);
      if (!invRes.supported) {
        setLoadError('เซิร์ฟเวอร์เวอร์ชันนี้ไม่รองรับคำสั่งอ่านคลังผ่าน RCON');
      }

      if (selectedSlot) {
        const refreshedItem =
          selectedSlot.container === 'enderchest'
            ? nextEnderMap[selectedSlot.slot]
            : nextInvMap[selectedSlot.slot];
        void inspectSlot(
          selectedSlot.container,
          selectedSlot.slot,
          Boolean(refreshedItem),
        );
      }
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [serverName, playerName, snapshotFilter, selectedSlot, inspectSlot]);

  useEffect(() => {
    if (!open || !playerName) return;
    setSubTab('inventory');
    setSelectedSlot(null);
    setInspected(null);
    setContextMenu(null);
    setEnchantEditTarget(null);
    setPickerTarget(null);
    setMoveTarget(null);
    setTransferTarget(null);
    setCreateSnapshotOpen(false);
    setRestoreSnapshotTarget(null);
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, playerName, serverName]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        confirmBusyRef.current ||
        contextMenu ||
        enchantEditTarget ||
        pickerTarget ||
        moveTarget ||
        transferTarget ||
        createSnapshotOpen ||
        restoreSnapshotTarget
      ) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    open,
    onClose,
    contextMenu,
    enchantEditTarget,
    pickerTarget,
    moveTarget,
    transferTarget,
    createSnapshotOpen,
    restoreSnapshotTarget,
  ]);

  useEffect(() => {
    setContextMenu(null);
  }, [subTab]);

  // GPU sliding indicator measurement for 4 sub-tabs
  useLayoutEffect(() => {
    if (!open) return;
    const updateIndicator = () => {
      const bar = subTabsBarRef.current;
      const btn = subTabBtnRefs.current[subTab];
      if (!bar || !btn || bar.clientWidth === 0) return;
      const x = btn.offsetLeft;
      const scale = btn.offsetWidth / bar.clientWidth;
      bar.style.setProperty('--tab-x', `${x}px`);
      bar.style.setProperty('--tab-scale', String(scale));
    };

    updateIndicator();
    const raf = requestAnimationFrame(updateIndicator);
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [open, subTab, history.length, snapshots.length]);

  if (!open || !playerName) return null;

  const isReadOnlyOffline = source !== 'rcon';

  const getSlotItem = (
    container: InventoryContainer,
    slot: number,
  ): InventorySlotItem | null => {
    return (container === 'enderchest' ? enderMap[slot] : invMap[slot]) ?? null;
  };

  const selectedItem = selectedSlot
    ? getSlotItem(selectedSlot.container, selectedSlot.slot)
    : null;

  const runSlotAction = async (
    body: Record<string, unknown>,
    fallbackToast: string,
  ): Promise<boolean> => {
    setMutating(true);
    try {
      const res = await apiPost<{ message?: string }>(
        '/api/inventory/slot-action',
        { serverName, playerName, ...body },
      );
      onToast('success', res.message || fallbackToast);
      await loadData();
      return true;
    } catch (err) {
      onToast('error', (err as Error).message);
      return false;
    } finally {
      setMutating(false);
    }
  };

  const handleCopyText = async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast('success', msg);
    } catch {
      onToast('info', text);
    }
  };

  const handleCopyGiveCommand = async (
    container: InventoryContainer,
    slot: number,
    item: InventorySlotItem,
  ) => {
    if (
      inspected &&
      inspected.container === container &&
      inspected.slot === slot &&
      inspected.giveCommand
    ) {
      await handleCopyText(inspected.giveCommand, 'คัดลอกคำสั่ง /give แล้ว');
      return;
    }
    try {
      const res = await apiGet<{ inspection: InventorySlotInspection | null }>(
        `/api/servers/${encodeURIComponent(serverName)}/players/${encodeURIComponent(playerName)}/inventory/slot?container=${encodeURIComponent(container)}&slot=${slot}`,
      );
      if (res.inspection) {
        setInspected(res.inspection);
        await handleCopyText(res.inspection.giveCommand, 'คัดลอกคำสั่ง /give แล้ว');
        return;
      }
    } catch {
      // Fallback below if slot endpoint fails transiently
    }
    const shortId = normalizeMcShortId(item.id);
    await handleCopyText(
      `/give ${playerName} minecraft:${shortId} ${item.count}`,
      'คัดลอกคำสั่ง /give พื้นฐานแล้ว',
    );
  };

  const handleMoveConfirm = async (
    fromContainer: InventoryContainer,
    fromSlot: number,
    fromItem: InventorySlotItem,
    toContainer: InventoryContainer,
    toSlot: number,
  ) => {
    if (isReadOnlyOffline) return;
    if (fromContainer === toContainer && fromSlot === toSlot) return;
    const toItem = getSlotItem(toContainer, toSlot);
    const shortFrom = normalizeMcShortId(fromItem.id);
    const fromLabel = getSlotDisplayLabel(fromContainer, fromSlot);
    const toLabel = getSlotDisplayLabel(toContainer, toSlot);

    const res = await safeConfirm({
      title: toItem ? 'สลับตำแหน่งไอเทม' : 'ย้ายไอเทมไปยังช่องใหม่',
      description: toItem
        ? `ต้องการสลับ "${fromItem.customName || shortFrom}" (${fromLabel}) กับ "${toItem.customName || normalizeMcShortId(toItem.id)}" (${toLabel}) ใช่หรือไม่?`
        : `ต้องการย้าย "${fromItem.customName || shortFrom}" x${fromItem.count} จาก ${fromLabel} ไปยัง ${toLabel} ใช่หรือไม่?`,
      confirmLabel: toItem ? 'สลับไอเทม' : 'ย้ายไอเทม',
      variant: 'primary',
    });
    if (!res.confirmed) return;

    const ok = await runSlotAction(
      {
        action: 'move',
        fromContainer,
        fromSlot,
        toContainer,
        toSlot,
      },
      'ย้ายไอเทมเรียบร้อยแล้ว',
    );
    if (ok) {
      setSelectedSlot({ container: toContainer, slot: toSlot });
      setMoveTarget(null);
    }
  };

  const handleSlotMenuAction = async (
    action: SlotContextAction,
    menu: ContextMenuState,
  ) => {
    const { container, slot, item } = menu;
    const slotLabel = getSlotDisplayLabel(container, slot);

    switch (action) {
      case 'inspect':
        setSelectedSlot({ container, slot });
        void inspectSlot(container, slot, Boolean(item));
        return;

      case 'copy-give':
        if (item) await handleCopyGiveCommand(container, slot, item);
        return;

      case 'copy':
        if (!item) return;
        setClipboard({
          sourcePlayer: playerName,
          sourceContainer: container,
          sourceSlot: slot,
          itemId: item.id,
          count: item.count,
          enchanted: Boolean(item.enchanted),
          customName: item.customName,
        });
        onToast(
          'info',
          `คัดลอก ${item.customName || normalizeMcShortId(item.id)} x${item.count} จาก ${slotLabel} แล้ว`,
        );
        return;

      case 'paste': {
        if (!clipboard || isReadOnlyOffline) return;
        const copiedName =
          clipboard.customName || normalizeMcShortId(clipboard.itemId);
        const existingItem = item;
        const confirmRes = await safeConfirm({
          title: existingItem ? 'วางทับไอเทมในช่องนี้' : 'วางไอเทมที่คัดลอก',
          description: existingItem
            ? `ช่อง ${slotLabel} มี "${existingItem.customName || normalizeMcShortId(existingItem.id)}" x${existingItem.count} อยู่แล้ว ต้องการวางทับด้วย "${copiedName}" x${clipboard.count} ใช่หรือไม่?`
            : `ต้องการวาง "${copiedName}" x${clipboard.count} ลงใน ${slotLabel} ใช่หรือไม่?`,
          confirmLabel: existingItem ? 'วางทับไอเทม' : 'วางไอเทม',
          variant: existingItem ? 'warning' : 'primary',
        });
        if (!confirmRes.confirmed) return;

        await runSlotAction(
          {
            action: 'paste',
            sourcePlayer: clipboard.sourcePlayer,
            sourceContainer: clipboard.sourceContainer,
            sourceSlot: clipboard.sourceSlot,
            targetContainer: container,
            targetSlot: slot,
          },
          `วาง ${copiedName} เรียบร้อย`,
        );
        return;
      }

      case 'edit':
        if (!item || isReadOnlyOffline) return;
        setEnchantEditTarget({ container, slot, item });
        return;

      case 'set-count': {
        if (!item || isReadOnlyOffline) return;
        const shortId = normalizeMcShortId(item.id);
        const res = await safeConfirm({
          title: `เปลี่ยนจำนวนไอเทม (${slotLabel})`,
          description: `ระบุจำนวนใหม่สำหรับ "${item.customName || shortId}" (1–64 ชิ้น)`,
          confirmLabel: 'บันทึกจำนวน',
          variant: 'primary',
          inputPrompt: {
            label: 'จำนวนใหม่ (1–64)',
            defaultValue: String(item.count),
            required: true,
          },
        });
        if (!res.confirmed) return;
        const parsed = Number.parseInt(res.value, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) {
          onToast('error', 'จำนวนไอเทมต้องอยู่ระหว่าง 1–64');
          return;
        }
        await runSlotAction(
          {
            action: 'set-count',
            container,
            slot,
            expectedItemId: item.id,
            count: parsed,
          },
          `ตั้งจำนวนเป็น x${parsed} แล้ว`,
        );
        return;
      }

      case 'repair': {
        if (!item || isReadOnlyOffline) return;
        const shortId = normalizeMcShortId(item.id);
        const res = await safeConfirm({
          title: 'ซ่อมแซมไอเทม',
          description: `ต้องการซ่อมแซม "${item.customName || shortId}" (${slotLabel}) ให้ความทนทานเต็ม 100% (Damage → 0) ใช่หรือไม่?`,
          confirmLabel: 'ซ่อมเต็ม',
          variant: 'primary',
        });
        if (!res.confirmed) return;
        await runSlotAction(
          {
            action: 'repair',
            container,
            slot,
            expectedItemId: item.id,
          },
          'ซ่อมไอเทมเรียบร้อยแล้ว',
        );
        return;
      }

      case 'duplicate': {
        if (!item || isReadOnlyOffline) return;
        const shortId = normalizeMcShortId(item.id);
        const res = await safeConfirm({
          title: 'ทำซ้ำไอเทมลงช่องว่าง',
          description: `ต้องการสร้างสำเนา "${item.customName || shortId}" x${item.count} ลงในช่องว่างถัดไปของ ${container === 'enderchest' ? 'Ender Chest' : 'คลังหลัก'} ใช่หรือไม่?`,
          confirmLabel: 'ทำซ้ำไอเทม',
          variant: 'primary',
        });
        if (!res.confirmed) return;
        await runSlotAction(
          {
            action: 'duplicate',
            container,
            slot,
            expectedItemId: item.id,
          },
          'ทำซ้ำไอเทมเรียบร้อยแล้ว',
        );
        return;
      }

      case 'move':
        if (!item || isReadOnlyOffline) return;
        setMoveTarget({ container, slot, item });
        return;

      case 'transfer':
        if (!item || isReadOnlyOffline) return;
        setTransferTarget({ container, slot, item });
        return;

      case 'confiscate': {
        if (!item || isReadOnlyOffline) return;
        const shortId = normalizeMcShortId(item.id);
        const enchText = formatEnchantListDisplay(item.enchantments);
        const extraParts: string[] = [];
        if (item.customName) extraParts.push(`ชื่อ "${item.customName}"`);
        if (enchText) extraParts.push(`Enchant: ${enchText}`);
        else if (item.enchanted) extraParts.push('มี Enchant');
        if (item.damage) extraParts.push(`Damage ${item.damage}`);
        const traitInfo =
          extraParts.length > 0 ? ` [${extraParts.join(' • ')}]` : '';

        const res = await safeConfirm({
          title: `ยึดไอเทมจาก ${playerName}`,
          description: `ต้องการยึด "${shortId}"${traitInfo} (มี ${item.count} ชิ้นใน ${slotLabel}) ใช่หรือไม่? ระบบจะเก็บคุณสมบัติ/Enchant ไว้เพื่อให้คืนกลับมาเหมือนเดิมได้`,
          confirmLabel: 'ยึดไอเทม',
          variant: 'warning',
          inputPrompt: {
            label: `จำนวนที่ต้องการยึด (1–${item.count})`,
            defaultValue: String(item.count),
            required: true,
          },
        });
        if (!res.confirmed) return;
        const amount = Math.min(
          item.count,
          Math.max(1, Number.parseInt(res.value, 10) || item.count),
        );
        setMutating(true);
        try {
          const result = await apiPost<{ message: string }>(
            '/api/inventory/confiscate',
            {
              serverName,
              playerName,
              itemId: item.id,
              amount,
              slot,
              container,
            },
          );
          onToast('success', result.message || 'ยึดไอเทมเรียบร้อย');
          await loadData();
        } catch (err) {
          onToast('error', (err as Error).message);
        } finally {
          setMutating(false);
        }
        return;
      }

      case 'delete': {
        if (!item || isReadOnlyOffline) return;
        const shortId = normalizeMcShortId(item.id);
        const res = await safeConfirm({
          title: 'ลบไอเทมออกจากคลังถาวร',
          description: `ต้องการลบ "${item.customName || shortId}" x${item.count} ใน ${slotLabel} ถาวรใช่หรือไม่? (การลบนี้ไม่เก็บประวัติ Undo)`,
          confirmLabel: 'ลบไอเทมถาวร',
          variant: 'danger',
        });
        if (!res.confirmed) return;
        await runSlotAction(
          {
            action: 'delete',
            container,
            slot,
            expectedItemId: item.id,
          },
          'ลบไอเทมเรียบร้อยแล้ว',
        );
        return;
      }

      case 'place':
        if (isReadOnlyOffline) return;
        setPickerTarget({ container, slot });
        return;
    }
  };

  // Vitals Bulk Actions
  const handleHealPlayer = async () => {
    if (isReadOnlyOffline) return;
    const res = await safeConfirm({
      title: `รักษา & เติมอาหารให้ ${playerName}`,
      description: `ต้องการเติมเลือดและอาหารของ ${playerName} ให้เต็ม (Instant Health + Saturation) ใช่หรือไม่?`,
      confirmLabel: 'รักษาเต็ม',
      variant: 'primary',
    });
    if (!res.confirmed) return;

    setMutating(true);
    try {
      const apiRes = await apiPost<{ message?: string }>(
        '/api/inventory/bulk-action',
        { serverName, action: 'heal', playerName },
      );
      onToast('success', apiRes.message || 'รักษาผู้เล่นเรียบร้อย');
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setMutating(false);
    }
  };

  const handleSetXpPlayer = async () => {
    if (isReadOnlyOffline) return;
    const res = await safeConfirm({
      title: `ตั้งค่า XP ของ ${playerName}`,
      description: 'ระบุระดับเลเวล XP ใหม่ที่ต้องการตั้งค่า (ตั้งแต่ 0 ขึ้นไป)',
      confirmLabel: 'ตั้งค่า XP',
      variant: 'primary',
      inputPrompt: {
        label: 'เลเวล XP',
        defaultValue: String(vitals?.xpLevel ?? 0),
        required: true,
      },
    });
    if (!res.confirmed) return;
    const level = Number.parseInt(res.value, 10);
    if (!Number.isInteger(level) || level < 0 || level > 2147483) {
      onToast('error', 'ระดับ XP ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
      return;
    }

    setMutating(true);
    try {
      const apiRes = await apiPost<{ message?: string }>(
        '/api/inventory/bulk-action',
        { serverName, action: 'set-xp', playerName, level },
      );
      onToast('success', apiRes.message || `ตั้งค่า XP เป็น ${level} แล้ว`);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setMutating(false);
    }
  };

  const handleClearAllPlayer = async () => {
    if (isReadOnlyOffline) return;
    const res = await safeConfirm({
      title: `ล้างคลังทั้งหมดของ ${playerName}`,
      description: `คำเตือน: การล้างคลังจะลบไอเทมทั้งหมดในคลังหลักของ ${playerName} ทิ้งทันทีและไม่สามารถกู้คืนได้ (แนะนำให้บันทึก Snapshot ก่อน)`,
      confirmLabel: 'ยืนยันล้างคลังทั้งหมด',
      variant: 'danger',
      requireExactMatch: {
        expected: 'CLEAR',
        label: 'พิมพ์ "CLEAR" เพื่อยืนยันการล้างคลังทั้งหมด',
        placeholder: 'CLEAR',
      },
    });
    if (!res.confirmed) return;

    setMutating(true);
    try {
      const apiRes = await apiPost<{ message?: string }>(
        '/api/inventory/bulk-action',
        { serverName, action: 'clear-all', playerName },
      );
      onToast('success', apiRes.message || 'ล้างคลังผู้เล่นแล้ว');
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setMutating(false);
    }
  };

  const handleUndo = async (entry: InventoryHistoryEntry) => {
    const shortItem = normalizeMcShortId(entry.itemId);
    const res = await safeConfirm({
      title: 'คืนของจากประวัติการยึด (Undo)',
      description: `ต้องการคืน "${entry.customName || shortItem}" x${entry.amount} ให้ ${entry.playerName} ใช่หรือไม่?`,
      confirmLabel: 'คืนของ',
      variant: 'primary',
    });
    if (!res.confirmed) return;

    setMutating(true);
    try {
      await apiPost('/api/inventory/undo', {
        serverName,
        historyId: entry.id,
      });
      onToast('success', `คืน ${shortItem} x${entry.amount} แล้ว`);
      await loadData();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setMutating(false);
    }
  };

  const openInspectorMenu = (anchorEl?: HTMLElement | null) => {
    if (!selectedSlot) return;
    const item = getSlotItem(selectedSlot.container, selectedSlot.slot);
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 1024;
    if (isDesktop && anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      setContextMenu({
        mode: 'desktop',
        x: rect.left - 180,
        y: rect.bottom + 6,
        container: selectedSlot.container,
        slot: selectedSlot.slot,
        item,
      });
      return;
    }
    setContextMenu({
      mode: 'mobile-sheet',
      x: 0,
      y: 0,
      container: selectedSlot.container,
      slot: selectedSlot.slot,
      item,
    });
  };

  const renderSlotTile = (
    container: InventoryContainer,
    slotId: number,
    fallbackLabel: string,
  ) => {
    const item = getSlotItem(container, slotId);
    const isSelected =
      selectedSlot?.container === container && selectedSlot?.slot === slotId;
    const isCopiedSource =
      Boolean(clipboard) &&
      clipboard?.sourcePlayer === playerName &&
      clipboard?.sourceContainer === container &&
      clipboard?.sourceSlot === slotId;
    const isDragSource =
      dragSource?.container === container && dragSource?.slot === slotId;
    const isDragOver = dragOverKey === `${container}:${slotId}`;

    const stateClasses = [
      'inv-slot h-14 sm:h-16 p-1 flex flex-col items-center justify-center text-center select-none border',
      !isReadOnlyOffline ? 'inv-slot--interactive' : 'cursor-pointer opacity-95',
      isSelected ? 'inv-slot--selected' : '',
      isCopiedSource ? 'inv-slot--copied-source' : '',
      isDragSource ? 'inv-slot--drag-source' : '',
      isDragOver ? 'inv-slot--drag-over' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const selectAndMaybeInspect = () => {
      setContextMenu(null);
      setSelectedSlot({ container, slot: slotId });
      void inspectSlot(container, slotId, Boolean(item));
    };

    const handleRightClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setSelectedSlot({ container, slot: slotId });
      void inspectSlot(container, slotId, Boolean(item));
      setContextMenu({
        mode: window.innerWidth < 1024 ? 'mobile-sheet' : 'desktop',
        x: e.clientX,
        y: e.clientY,
        container,
        slot: slotId,
        item,
      });
    };

    const dragProps = !isReadOnlyOffline
      ? {
          draggable: Boolean(item),
          onDragStart: (e: React.DragEvent<HTMLButtonElement>) => {
            if (!item) return;
            setContextMenu(null);
            setDragSource({ container, slot: slotId, item });
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', `${container}:${slotId}`);
          },
          onDragEnd: () => {
            setDragSource(null);
            setDragOverKey(null);
          },
          onDragOver: (e: React.DragEvent<HTMLButtonElement>) => {
            if (!dragSource) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const nextKey = `${container}:${slotId}`;
            if (dragOverKey !== nextKey) setDragOverKey(nextKey);
          },
          onDrop: (e: React.DragEvent<HTMLButtonElement>) => {
            e.preventDefault();
            const currentDrag = dragSource;
            setDragSource(null);
            setDragOverKey(null);
            if (!currentDrag) return;
            void handleMoveConfirm(
              currentDrag.container,
              currentDrag.slot,
              currentDrag.item,
              container,
              slotId,
            );
          },
        }
      : {};

    if (!item) {
      return (
        <button
          key={`${container}:${slotId}`}
          type="button"
          onClick={selectAndMaybeInspect}
          onContextMenu={handleRightClick}
          {...dragProps}
          title={
            isReadOnlyOffline
              ? `${fallbackLabel} (ว่าง)`
              : `${fallbackLabel} (ว่าง — คลิกขวาหรือเลือกเพื่อเสก/วางไอเทม)`
          }
          className={`${stateClasses} border-slate-800/80 bg-[var(--bg-input)] text-[11px] text-slate-600`}
        >
          <span>{fallbackLabel}</span>
        </button>
      );
    }

    const shortId = normalizeMcShortId(item.id);
    const catalogEntry = getItemCatalogEntry(item.id);
    const maxDurability = getItemMaxDurability(item.id);
    const damageVal = item.damage ?? 0;
    const hasDamage = damageVal > 0;
    const durabilityRatio =
      hasDamage && maxDurability
        ? Math.max(0.04, Math.min(1, 1 - damageVal / maxDurability))
        : hasDamage
          ? 0.5
          : 1;
    const durabilityColor =
      durabilityRatio > 0.6
        ? '#22c55e'
        : durabilityRatio > 0.25
          ? '#f59e0b'
          : '#ef4444';

    const enchText = formatEnchantListDisplay(item.enchantments);
    const details = [
      `${getSlotDisplayLabel(container, slotId)}: ${item.customName ? `${item.customName} (${shortId})` : catalogEntry ? `${catalogEntry.nameTh} (${shortId})` : shortId} x${item.count}`,
    ];
    if (enchText) details.push(`Enchant: ${enchText}`);
    if (hasDamage) {
      details.push(
        maxDurability
          ? `Durability ${Math.max(0, maxDurability - damageVal)}/${maxDurability}`
          : `Damage ${damageVal}`,
      );
    }
    if (item.unbreakable) details.push('Unbreakable');

    return (
      <button
        key={`${container}:${slotId}`}
        type="button"
        onClick={selectAndMaybeInspect}
        onContextMenu={handleRightClick}
        {...dragProps}
        title={details.join(' • ')}
        className={`${stateClasses} ${
          item.enchanted
            ? 'border-purple-400/60 bg-purple-950/30'
            : 'border-[var(--border-default)] bg-[var(--bg-elevated)]'
        }`}
      >
        <MinecraftItemIcon
          itemId={item.id}
          size={28}
          enchanted={Boolean(item.enchanted)}
        />
        <span className="text-[10px] leading-tight text-slate-200 truncate w-full mt-0.5 px-0.5">
          {item.customName || shortId}
        </span>

        {item.enchanted ? (
          <span
            className="absolute top-0.5 left-1 text-[10px] leading-none text-purple-300"
            aria-label="Enchanted"
          >
            <Icons.Sparkles size={10} />
          </span>
        ) : null}
        {item.count > 1 ? (
          <span className="absolute top-0.5 right-1 text-[10px] font-bold text-amber-300 tabular-nums">
            {item.count}
          </span>
        ) : null}

        {hasDamage ? (
          <div className="inv-durability-track" aria-hidden="true">
            <div
              className="inv-durability-fill"
              style={
                {
                  '--durability': durabilityRatio,
                  backgroundColor: durabilityColor,
                } as React.CSSProperties
              }
            />
          </div>
        ) : null}
      </button>
    );
  };

  // Render Right Desktop Inspector Panel & Mobile Sticky Inspector Bar content
  const renderInspectorSection = () => {
    const isSlotActive = Boolean(selectedSlot);
    const currentItem = selectedItem;
    const slotLabel = selectedSlot
      ? getSlotDisplayLabel(selectedSlot.container, selectedSlot.slot)
      : '';

    const shortId = currentItem ? normalizeMcShortId(currentItem.id) : '';
    const catalogEntry = currentItem ? getItemCatalogEntry(currentItem.id) : undefined;
    const enchList =
      inspected &&
      selectedSlot &&
      inspected.container === selectedSlot.container &&
      inspected.slot === selectedSlot.slot
        ? inspected.enchantments
        : currentItem?.enchantments ?? [];
    const loreList =
      inspected &&
      selectedSlot &&
      inspected.container === selectedSlot.container &&
      inspected.slot === selectedSlot.slot
        ? inspected.lore
        : currentItem?.lore ?? [];
    const maxDurability = currentItem ? getItemMaxDurability(currentItem.id) : undefined;
    const damageNum = currentItem?.damage ?? 0;

    return (
      <>
        {/* Desktop Side Panel (>=1024px, width 280px) */}
        <aside className="hidden lg:flex w-[280px] shrink-0 flex-col rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--border-default)] pb-2">
            <span className="text-xs font-semibold text-slate-300">
              ตรวจสอบช่องไอเทม
            </span>
            {isSlotActive ? (
              <span className="text-[11px] text-slate-400 tabular-nums">
                {slotLabel}
              </span>
            ) : null}
          </div>

          {!selectedSlot ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-2 text-xs text-slate-500 space-y-2">
              <Icons.Info size={20} className="text-slate-600" />
              <p className="m-0">
                คลิกซ้ายที่ช่องใดก็ได้เพื่อดูรายละเอียด หรือคลิกขวาเพื่อเปิดเมนูจัดการ
              </p>
            </div>
          ) : !currentItem ? (
            <div className="flex-1 flex flex-col justify-between space-y-3">
              <div className="py-6 text-center space-y-1.5">
                <div className="text-xs font-semibold text-slate-300">
                  ช่องว่าง ({slotLabel})
                </div>
                <div className="text-[11px] text-slate-500">
                  {isReadOnlyOffline
                    ? 'ไม่มีไอเทมในช่องนี้'
                    : 'สามารถวางไอเทมที่คัดลอก หรือเสกไอเทมใหม่ลงช่องนี้ได้'}
                </div>
              </div>
              {!isReadOnlyOffline ? (
                <div className="space-y-1.5">
                  {clipboard ? (
                    <TactileButton
                      type="button"
                      className="btn btn-sm btn-primary w-full"
                      pending={mutating}
                      onClick={() =>
                        handleSlotMenuAction('paste', {
                          mode: 'desktop',
                          x: 0,
                          y: 0,
                          container: selectedSlot.container,
                          slot: selectedSlot.slot,
                          item: null,
                        })
                      }
                    >
                      <Icons.Clipboard size={14} />
                      <span>วาง {normalizeMcShortId(clipboard.itemId)}</span>
                    </TactileButton>
                  ) : null}
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-success w-full"
                    onClick={() =>
                      setPickerTarget({
                        container: selectedSlot.container,
                        slot: selectedSlot.slot,
                      })
                    }
                  >
                    <Icons.Plus size={14} />
                    <span>เสกไอเทมใส่ช่องนี้...</span>
                  </TactileButton>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex-1 flex flex-col justify-between space-y-3 min-h-0">
              <div className="space-y-2.5 overflow-y-auto pr-0.5">
                <div className="flex items-start gap-2.5">
                  <MinecraftItemIcon
                    itemId={currentItem.id}
                    size={36}
                    enchanted={Boolean(currentItem.enchanted)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-100 break-words">
                      {currentItem.customName || catalogEntry?.nameTh || shortId}
                    </div>
                    <div className="text-[11px] text-slate-400 mono break-all">
                      {shortId} • x{currentItem.count}
                    </div>
                  </div>
                </div>

                {inspectLoading ? (
                  <div className="text-[11px] text-slate-400">
                    กำลังอ่านข้อมูล NBT/Components...
                  </div>
                ) : null}

                {currentItem.unbreakable || inspected?.unbreakable ? (
                  <div className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] bg-blue-500/15 border border-blue-500/35 text-blue-200">
                    <Icons.Shield size={11} />
                    <span>Unbreakable</span>
                  </div>
                ) : null}

                {damageNum > 0 ? (
                  <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 tabular-nums">
                    {maxDurability
                      ? `Durability: ${Math.max(0, maxDurability - damageNum)} / ${maxDurability} (เสีย ${damageNum})`
                      : `Damage: ${damageNum}`}
                  </div>
                ) : null}

                {enchList.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-purple-300">
                      Enchantments ({enchList.length})
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {enchList.map((e, i) => (
                        <span
                          key={`${e.id}-${i}`}
                          className="text-[11px] px-2 py-0.5 rounded bg-purple-950/60 border border-purple-400/40 text-purple-200"
                        >
                          {formatEnchantDisplay(e)}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {loreList.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-400">
                      Lore
                    </div>
                    <div className="rounded bg-slate-900/80 border border-[var(--border-default)] p-2 text-[11px] text-slate-300 space-y-0.5 break-words">
                      {loreList.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="space-y-1.5 pt-2 border-t border-[var(--border-default)]">
                <TactileButton
                  type="button"
                  className="btn btn-xs btn-secondary w-full"
                  onClick={() =>
                    handleCopyGiveCommand(
                      selectedSlot.container,
                      selectedSlot.slot,
                      currentItem,
                    )
                  }
                >
                  <Icons.Copy size={13} />
                  <span>คัดลอกคำสั่ง /give</span>
                </TactileButton>

                {!isReadOnlyOffline ? (
                  <div className="grid grid-cols-2 gap-1.5">
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() =>
                        setEnchantEditTarget({
                          container: selectedSlot.container,
                          slot: selectedSlot.slot,
                          item: currentItem,
                        })
                      }
                    >
                      <Icons.Sparkles size={12} />
                      <span>Enchant</span>
                    </TactileButton>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-secondary"
                      onClick={(e) => openInspectorMenu(e.currentTarget)}
                    >
                      <Icons.MoreHorizontal size={13} />
                      <span>เมนูทั้งหมด</span>
                    </TactileButton>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </aside>

        {/* Mobile Sticky Bottom Inspector Bar (<1024px) */}
        {selectedSlot ? (
          <div className="lg:hidden sticky bottom-0 z-10 rounded-lg border border-[var(--border-default)] bg-[#121a24] p-2.5 shadow-lg">
            {currentItem ? (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <MinecraftItemIcon
                    itemId={currentItem.id}
                    size={28}
                    enchanted={Boolean(currentItem.enchanted)}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">
                      {currentItem.customName || shortId} x{currentItem.count}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {slotLabel}
                      {enchList.length > 0 ? ` • ${formatEnchantListDisplay(enchList)}` : ''}
                    </div>
                  </div>
                </div>
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-primary shrink-0"
                  onClick={(e) => openInspectorMenu(e.currentTarget)}
                >
                  <Icons.MoreHorizontal size={14} />
                  <span>เมนูทั้งหมด</span>
                </TactileButton>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-200 truncate">
                    ช่องว่าง • {slotLabel}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {isReadOnlyOffline ? 'อ่านอย่างเดียว' : 'กดเมนูเพื่อวางหรือเสกไอเทม'}
                  </div>
                </div>
                {!isReadOnlyOffline ? (
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-success shrink-0"
                    onClick={(e) => openInspectorMenu(e.currentTarget)}
                  >
                    <Icons.MoreHorizontal size={14} />
                    <span>เมนูทั้งหมด</span>
                  </TactileButton>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </>
    );
  };

  // Vitals metrics
  const hpMax = vitals?.maxHealth || 20;
  const hpRatio =
    vitals?.health !== null && vitals?.health !== undefined
      ? Math.max(0, Math.min(1, vitals.health / hpMax))
      : 0;
  const foodRatio =
    vitals?.foodLevel !== null && vitals?.foodLevel !== undefined
      ? Math.max(0, Math.min(1, vitals.foodLevel / 20))
      : 0;

  return (
    <>
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inv-modal-title"
        onClick={(e) => {
          if (e.target === e.currentTarget && !mutating) onClose();
        }}
      >
        <div className="modal-box max-w-4xl p-4 sm:p-5 overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 id="inv-modal-title" className="text-base font-semibold m-0 truncate">
                คลัง: {playerName}
              </h2>
              {source === 'rcon' ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                  ออนไลน์
                </span>
              ) : source === 'playerdata' ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-200">
                  ออฟไลน์ (อ่านอย่างเดียว)
                </span>
              ) : (
                <span className="text-[11px] px-2 py-0.5 rounded-full border border-[var(--border-default)] bg-slate-800 text-slate-400">
                  ไม่พบข้อมูล
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <TactileButton
                type="button"
                className="btn btn-sm btn-secondary"
                pending={loading}
                onClick={loadData}
              >
                <Icons.Refresh size={14} />
                <span className="hidden sm:inline">รีเฟรช</span>
              </TactileButton>
              <button
                type="button"
                className="btn-icon"
                onClick={onClose}
                aria-label="ปิดหน้าต่างคลัง"
              >
                <Icons.X size={16} />
              </button>
            </div>
          </div>

          {/* Player Vitals Bar */}
          <div className="py-2.5 px-3 mt-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 min-w-0">
              {/* HP */}
              <div className="w-28 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 text-red-300 font-medium">
                    <Icons.HeartPulse size={12} /> HP
                  </span>
                  <span className="tabular-nums text-slate-200">
                    {vitals?.health !== null && vitals?.health !== undefined
                      ? `${Math.round(vitals.health * 10) / 10}/${hpMax}`
                      : '-'}
                  </span>
                </div>
                <div className="mc-vital-track">
                  <div
                    className="mc-vital-fill"
                    style={
                      {
                        '--vital': hpRatio,
                        backgroundColor: 'var(--status-crashed)',
                      } as React.CSSProperties
                    }
                  />
                </div>
              </div>

              {/* Food */}
              <div className="w-28 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-amber-300 font-medium">อาหาร</span>
                  <span className="tabular-nums text-slate-200">
                    {vitals?.foodLevel !== null && vitals?.foodLevel !== undefined
                      ? `${vitals.foodLevel}/20`
                      : '-'}
                  </span>
                </div>
                <div className="mc-vital-track">
                  <div
                    className="mc-vital-fill"
                    style={
                      {
                        '--vital': foodRatio,
                        backgroundColor: 'var(--status-starting)',
                      } as React.CSSProperties
                    }
                  />
                </div>
              </div>

              {/* XP & Position */}
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-semibold tabular-nums">
                  Lv. {vitals?.xpLevel ?? '-'}
                </span>
                <span className="text-slate-400">
                  {formatDimensionLabel(vitals?.dimension)}
                </span>
                {vitals?.pos ? (
                  <button
                    type="button"
                    title="คัดลอกพิกัด X Y Z"
                    onClick={() =>
                      handleCopyText(
                        `${Math.round(vitals.pos!.x)} ${Math.round(vitals.pos!.y)} ${Math.round(vitals.pos!.z)}`,
                        'คัดลอกพิกัดผู้เล่นแล้ว',
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-default)] bg-slate-900 text-[11px] text-slate-200 hover:border-slate-500 tabular-nums"
                  >
                    <span>
                      {Math.round(vitals.pos.x)}, {Math.round(vitals.pos.y)},{' '}
                      {Math.round(vitals.pos.z)}
                    </span>
                    <Icons.Copy size={11} className="text-slate-400" />
                  </button>
                ) : null}
              </div>
            </div>

            {/* 4 Bulk Action Shortcuts */}
            <div className="flex flex-wrap items-center gap-1.5">
              <TactileButton
                type="button"
                className="btn btn-xs btn-secondary"
                disabled={isReadOnlyOffline || mutating}
                onClick={handleHealPlayer}
              >
                <Icons.HeartPulse size={12} />
                <span>รักษาเต็ม</span>
              </TactileButton>
              <TactileButton
                type="button"
                className="btn btn-xs btn-secondary"
                disabled={isReadOnlyOffline || mutating}
                onClick={handleSetXpPlayer}
              >
                <Icons.Zap size={12} />
                <span>ตั้ง XP</span>
              </TactileButton>
              <TactileButton
                type="button"
                className="btn btn-xs btn-primary"
                disabled={mutating}
                onClick={() => setCreateSnapshotOpen(true)}
              >
                <Icons.Camera size={12} />
                <span>บันทึก Snapshot</span>
              </TactileButton>
              <TactileButton
                type="button"
                className="btn btn-xs btn-danger"
                disabled={isReadOnlyOffline || mutating}
                onClick={handleClearAllPlayer}
              >
                <Icons.Trash size={12} />
                <span>ล้างคลังทั้งหมด</span>
              </TactileButton>
            </div>
          </div>

          {/* 4 Sub-tabs with GPU sliding indicator */}
          <div className="pt-2">
            <div
              ref={subTabsBarRef}
              className="tabs-bar"
              role="tablist"
              aria-label="หมวดจัดการคลังผู้เล่น"
            >
              {(
                [
                  { id: 'inventory', label: 'คลังหลัก' },
                  { id: 'enderchest', label: 'Ender Chest' },
                  { id: 'history', label: `ประวัติ (${history.length})` },
                  { id: 'snapshots', label: `Snapshot (${snapshots.length})` },
                ] as const
              ).map((tab) => {
                const active = subTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      subTabBtnRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSubTab(tab.id)}
                    className={`nav-tab text-xs sm:text-sm tabular-nums ${
                      active ? 'is-active' : ''
                    }`}
                  >
                    <span>{tab.label}</span>
                  </button>
                );
              })}
              <div className="tabs-indicator" aria-hidden="true" />
            </div>
          </div>

          {/* Main Scrollable Content */}
          <div className="flex-1 overflow-y-auto pr-1 pt-3 space-y-3">
            {source === 'playerdata' ? (
              <div className="rounded-lg p-2.5 text-xs border border-amber-500/40 bg-amber-500/10 text-amber-200">
                ออฟไลน์ — ดูคลังและบันทึก Snapshot ได้อย่างเดียว
              </div>
            ) : source === 'none' && !loadError && !loading ? (
              <div className="rounded-lg p-3 text-xs border border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300">
                ยังไม่มีข้อมูลคลัง
              </div>
            ) : null}

            {clipboard && !isReadOnlyOffline && (subTab === 'inventory' || subTab === 'enderchest') ? (
              <div className="rounded-lg px-3 py-2 text-xs border border-blue-500/40 bg-blue-500/10 text-blue-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <MinecraftItemIcon
                    itemId={clipboard.itemId}
                    size={20}
                    enchanted={clipboard.enchanted}
                  />
                  <span className="truncate">
                    กำลังถือสำเนา:{' '}
                    <strong>
                      {clipboard.customName || normalizeMcShortId(clipboard.itemId)}
                    </strong>{' '}
                    x{clipboard.count} ({clipboard.sourcePlayer} •{' '}
                    {getSlotDisplayLabel(clipboard.sourceContainer, clipboard.sourceSlot)}) — คลิกขวาหรือใช้เมนูช่องเพื่อวาง
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-xs btn-secondary shrink-0"
                  onClick={() => setClipboard(null)}
                >
                  ล้างคลิปบอร์ด
                </button>
              </div>
            ) : null}

            {loadError ? (
              <div className="rounded-lg p-3 text-sm border border-red-500/40 bg-red-500/10 text-red-200">
                {loadError}
              </div>
            ) : null}

            {subTab === 'inventory' ? (
              <div className="flex flex-col lg:flex-row gap-3 items-stretch">
                <div className="flex-1 min-w-0 space-y-3">
                  <div>
                    <div className="text-xs font-medium text-slate-400 mb-1.5">
                      ชุดเกราะ &amp; มือซ้าย
                    </div>
                    <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
                      {[
                        [103, 'หมวก'],
                        [102, 'เสื้อ'],
                        [101, 'กางเกง'],
                        [100, 'รองเท้า'],
                        [-106, 'มือซ้าย'],
                      ].map(([slot, label]) =>
                        renderSlotTile('inventory', Number(slot), String(label)),
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-400 mb-1.5 flex items-center justify-between gap-2">
                      <span>คลังหลัก (27 ช่อง)</span>
                      {!isReadOnlyOffline ? (
                        <span className="text-[11px] text-slate-500 hidden sm:inline">
                          คลิกซ้ายตรวจสอบ • ลากเพื่อย้าย/สลับ • คลิกขวาเปิดเมนู
                        </span>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-5 sm:grid-cols-9 gap-1.5">
                      {Array.from({ length: 27 }, (_, i) =>
                        renderSlotTile('inventory', 9 + i, `#${9 + i}`),
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-400 mb-1.5">
                      Hotbar (9 ช่อง)
                    </div>
                    <div className="grid grid-cols-5 sm:grid-cols-9 gap-1.5">
                      {Array.from({ length: 9 }, (_, i) =>
                        renderSlotTile('inventory', i, `#${i}`),
                      )}
                    </div>
                  </div>
                </div>

                {renderInspectorSection()}
              </div>
            ) : subTab === 'enderchest' ? (
              <div className="flex flex-col lg:flex-row gap-3 items-stretch">
                <div className="flex-1 min-w-0 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-purple-200">
                      Ender Chest (27 ช่อง)
                    </span>
                    {!isReadOnlyOffline ? (
                      <span className="text-[11px] text-slate-500">
                        ย้ายไปมาได้ทั้งใน Ender Chest และข้ามไปคลังหลักผ่านเมนู &quot;ย้ายไปช่อง...&quot;
                      </span>
                    ) : null}
                  </div>
                  {Object.keys(enderMap).length === 0 && !loading ? (
                    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 text-xs text-slate-400">
                      ยังไม่มีไอเทมใน Ender Chest ของ {playerName}
                    </div>
                  ) : null}
                  <div className="grid grid-cols-5 sm:grid-cols-9 gap-1.5">
                    {Array.from({ length: 27 }, (_, i) =>
                      renderSlotTile('enderchest', i, `#${i}`),
                    )}
                  </div>
                </div>

                {renderInspectorSection()}
              </div>
            ) : subTab === 'history' ? (
              history.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">
                  ยังไม่มีประวัติการยึดของสำหรับผู้เล่นนี้
                </div>
              ) : (
                <div className="space-y-2">
                  {history.map((entry) => {
                    const shortItem = normalizeMcShortId(entry.itemId);
                    const hasPreservedData = Boolean(
                      entry.enchanted ||
                        entry.giveComponents ||
                        entry.giveLegacyNbt,
                    );
                    const traitLine =
                      entry.traitsSummary ||
                      formatEnchantListDisplay(entry.enchantments) ||
                      (entry.damage ? `Damage ${entry.damage}` : '');
                    return (
                      <div
                        key={entry.id}
                        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <MinecraftItemIcon
                            itemId={entry.itemId}
                            size={32}
                            enchanted={Boolean(entry.enchanted)}
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-slate-100">
                                {entry.customName
                                  ? `${entry.customName} (${shortItem})`
                                  : shortItem}{' '}
                                x{entry.amount}
                              </span>
                              {hasPreservedData ? (
                                <span className="text-[11px] px-2 py-0.5 rounded-full border border-purple-400/50 bg-purple-950/50 text-purple-200">
                                  เก็บ Enchant/คุณสมบัติไว้แล้ว
                                </span>
                              ) : null}
                            </div>

                            {traitLine ? (
                              <div className="text-xs text-purple-200/90 break-words">
                                {traitLine}
                              </div>
                            ) : null}

                            <div className="text-xs text-slate-400 tabular-nums">
                              {entry.slot !== undefined
                                ? `${getSlotDisplayLabel(entry.container || 'inventory', entry.slot)} • `
                                : ''}
                              {new Date(entry.time).toLocaleString('th-TH')}
                            </div>
                          </div>
                        </div>

                        {entry.status === 'restored' ? (
                          <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 shrink-0">
                            คืนของแล้ว
                          </span>
                        ) : (
                          <TactileButton
                            type="button"
                            className="btn btn-sm btn-primary shrink-0"
                            pending={mutating}
                            onClick={() => handleUndo(entry)}
                          >
                            คืนของ (Undo)
                          </TactileButton>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <InventorySnapshotsView
                playerName={playerName}
                snapshots={snapshots}
                filterMode={snapshotFilter}
                loading={snapshotsLoading}
                onFilterModeChange={(nextMode) => {
                  setSnapshotFilter(nextMode);
                  void loadSnapshots(nextMode);
                }}
                onOpenCreate={() => setCreateSnapshotOpen(true)}
                onOpenRestore={(snap) => setRestoreSnapshotTarget(snap)}
                onDeleteSnapshot={async (snap) => {
                  const res = await safeConfirm({
                    title: 'ลบ Snapshot',
                    description: `ต้องการลบ Snapshot "${snap.label}" ออกจากเซิร์ฟเวอร์ถาวรใช่หรือไม่?`,
                    confirmLabel: 'ลบ Snapshot',
                    variant: 'danger',
                  });
                  if (!res.confirmed) return;
                  setMutating(true);
                  try {
                    await apiDelete(
                      `/api/servers/${encodeURIComponent(serverName)}/inventory/snapshots/${encodeURIComponent(snap.id)}`,
                    );
                    onToast('success', `ลบ Snapshot "${snap.label}" แล้ว`);
                    await loadSnapshots();
                  } catch (err) {
                    onToast('error', (err as Error).message);
                  } finally {
                    setMutating(false);
                  }
                }}
              />
            )}
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 mt-3 border-t border-[var(--border-default)]">
            {!isReadOnlyOffline ? (
              <TactileButton
                type="button"
                className="btn btn-sm btn-success"
                disabled={mutating}
                onClick={() => setPickerTarget({ container: 'inventory', slot: null })}
              >
                <Icons.Plus size={14} />
                <span>เสกไอเทม (/give)...</span>
              </TactileButton>
            ) : (
              <span className="text-xs text-slate-500">
                อ่านอย่างเดียวขณะออฟไลน์ (บันทึก Snapshot ยังใช้งานได้)
              </span>
            )}
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={onClose}
            >
              ปิด
            </TactileButton>
          </div>
        </div>
      </div>

      {/* Floating Desktop Context Menu & Mobile Bottom Sheet */}
      <InventoryContextMenu
        state={contextMenu}
        isOfflineReadOnly={isReadOnlyOffline}
        clipboard={clipboard}
        onAction={(action, state) => {
          void handleSlotMenuAction(action, state);
        }}
        onClose={() => setContextMenu(null)}
      />

      {/* Enchant & Rename Editor */}
      <ItemEnchantEditorModal
        open={Boolean(enchantEditTarget)}
        mode="edit"
        itemId={enchantEditTarget?.item.id ?? 'diamond'}
        count={enchantEditTarget?.item.count ?? 1}
        initialCustomName={enchantEditTarget?.item.customName}
        initialEnchantments={
          inspected &&
          enchantEditTarget &&
          inspected.container === enchantEditTarget.container &&
          inspected.slot === enchantEditTarget.slot
            ? inspected.enchantments
            : enchantEditTarget?.item.enchantments
        }
        initialUnbreakable={Boolean(enchantEditTarget?.item.unbreakable)}
        initialDamage={enchantEditTarget?.item.damage ?? 0}
        slotLabel={
          enchantEditTarget
            ? getSlotDisplayLabel(enchantEditTarget.container, enchantEditTarget.slot)
            : undefined
        }
        submitting={mutating}
        onCancel={() => setEnchantEditTarget(null)}
        onSubmit={async (draft) => {
          if (!enchantEditTarget) return;
          const ok = await runSlotAction(
            {
              action: 'edit',
              container: enchantEditTarget.container,
              slot: enchantEditTarget.slot,
              expectedItemId: enchantEditTarget.item.id,
              customName: draft.customName,
              customNameColor: draft.customNameColor,
              unbreakable: draft.unbreakable,
              repair: draft.repair,
              enchantments: draft.enchantments,
            },
            'อัปเดตคุณสมบัติไอเทมแล้ว',
          );
          if (ok) setEnchantEditTarget(null);
        }}
      />

      {/* Visual Item Picker (/give & empty slot place) */}
      <ItemPickerModal
        open={Boolean(pickerTarget)}
        playerName={playerName}
        targetSlotLabel={
          pickerTarget && pickerTarget.slot !== null
            ? getSlotDisplayLabel(pickerTarget.container, pickerTarget.slot)
            : undefined
        }
        submitting={mutating}
        onCancel={() => setPickerTarget(null)}
        onConfirmPlace={async (payload: PlaceItemPayload) => {
          if (!pickerTarget) return;
          const ok = await runSlotAction(
            {
              action: 'place',
              container: pickerTarget.container,
              slot: pickerTarget.slot,
              itemId: payload.itemId,
              count: payload.count,
              customName: payload.enchantDraft?.customName ?? undefined,
              customNameColor: payload.enchantDraft?.customNameColor,
              unbreakable: payload.enchantDraft?.unbreakable,
              enchantments: payload.enchantDraft?.enchantments,
            },
            'เสกไอเทมเรียบร้อยแล้ว',
          );
          if (ok) setPickerTarget(null);
        }}
      />

      {/* Cross-container Move Slot Picker */}
      <MoveSlotModal
        open={Boolean(moveTarget)}
        sourceContainer={moveTarget?.container ?? 'inventory'}
        sourceSlot={moveTarget?.slot ?? 0}
        sourceItem={moveTarget?.item ?? null}
        inventoryMap={invMap}
        enderMap={enderMap}
        submitting={mutating}
        onCancel={() => setMoveTarget(null)}
        onSelectDestination={(toContainer, toSlot) => {
          if (!moveTarget) return;
          void handleMoveConfirm(
            moveTarget.container,
            moveTarget.slot,
            moveTarget.item,
            toContainer,
            toSlot,
          );
        }}
      />

      {/* Transfer to Another Player Modal */}
      <TransferItemModal
        open={Boolean(transferTarget)}
        fromPlayer={playerName}
        sourceContainer={transferTarget?.container ?? 'inventory'}
        sourceSlot={transferTarget?.slot ?? 0}
        item={transferTarget?.item ?? null}
        onlinePlayers={onlinePlayers}
        submitting={mutating}
        onCancel={() => setTransferTarget(null)}
        onRequestConfirmTransfer={async (targetPlayer, amount) => {
          if (!transferTarget) return;
          const { container, slot, item } = transferTarget;
          const shortId = normalizeMcShortId(item.id);
          const res = await safeConfirm({
            title: 'ยืนยันการโอนไอเทมให้ผู้เล่นอื่น',
            description: `ต้องการโอน "${item.customName || shortId}" x${amount} จาก ${playerName} ไปยัง ${targetPlayer} ใช่หรือไม่?`,
            confirmLabel: 'โอนไอเทม',
            variant: 'primary',
          });
          if (!res.confirmed) return;

          const ok = await runSlotAction(
            {
              action: 'transfer',
              container,
              slot,
              expectedItemId: item.id,
              targetPlayer,
              amount,
            },
            `โอนไอเทมให้ ${targetPlayer} เรียบร้อย`,
          );
          if (ok) setTransferTarget(null);
        }}
      />

      {/* Create Snapshot Modal */}
      <CreateSnapshotModal
        open={createSnapshotOpen}
        playerName={playerName}
        submitting={mutating}
        onCancel={() => setCreateSnapshotOpen(false)}
        onCreate={async ({ label, includeEnderChest }) => {
          setMutating(true);
          try {
            const res = await apiPost<{ snapshot: InventorySnapshot }>(
              `/api/servers/${encodeURIComponent(serverName)}/inventory/snapshots`,
              { playerName, label, includeEnderChest },
            );
            onToast('success', `บันทึก Snapshot "${res.snapshot.label}" แล้ว`);
            setCreateSnapshotOpen(false);
            await loadSnapshots();
          } catch (err) {
            onToast('error', (err as Error).message);
          } finally {
            setMutating(false);
          }
        }}
      />

      {/* Restore Snapshot Modal */}
      <RestoreSnapshotModal
        snapshot={restoreSnapshotTarget}
        defaultTargetPlayer={playerName}
        onlinePlayers={onlinePlayers}
        submitting={mutating}
        onCancel={() => setRestoreSnapshotTarget(null)}
        onRestore={async ({
          snapshot,
          targetPlayer,
          clearBeforeRestore,
          restoreEnderChest,
        }) => {
          setMutating(true);
          try {
            const res = await apiPost<{ restoredCount: number }>(
              `/api/servers/${encodeURIComponent(serverName)}/inventory/snapshots/${encodeURIComponent(snapshot.id)}/restore`,
              { targetPlayer, clearBeforeRestore, restoreEnderChest },
            );
            onToast(
              'success',
              `กู้คืน Snapshot "${snapshot.label}" ให้ ${targetPlayer} แล้ว (${res.restoredCount} ช่อง)`,
            );
            setRestoreSnapshotTarget(null);
            await loadData();
          } catch (err) {
            onToast('error', (err as Error).message);
          } finally {
            setMutating(false);
          }
        }}
      />
    </>
  );
}
