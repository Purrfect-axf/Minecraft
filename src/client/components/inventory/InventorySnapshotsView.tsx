import React, { useEffect, useState } from 'react';
import type { InventorySnapshot } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import { formatEnchantListDisplay, normalizeMcShortId } from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import { getSlotDisplayLabel } from './InventoryTypes.ts';

export function CreateSnapshotModal({
  open,
  playerName,
  submitting = false,
  onCancel,
  onCreate,
}: {
  open: boolean;
  playerName: string;
  submitting?: boolean;
  onCancel: () => void;
  onCreate: (payload: { label: string; includeEnderChest: boolean }) => Promise<void> | void;
}) {
  const [label, setLabel] = useState('');
  const [includeEnderChest, setIncludeEnderChest] = useState(true);

  useEffect(() => {
    if (!open) return;
    const nowLabel = `สำรองคลัง ${playerName} (${new Date().toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
    })})`;
    setLabel(nowLabel);
    setIncludeEnderChest(true);
  }, [open, playerName]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, submitting, onCancel]);

  if (!open) return null;

  const trimmed = label.trim();

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-snapshot-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-md p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <h2 id="create-snapshot-title" className="text-base font-semibold m-0">
            บันทึก Snapshot คลังตอนนี้
          </h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onCancel}
            disabled={submitting}
            aria-label="ปิดหน้าต่างบันทึก Snapshot"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!trimmed || submitting) return;
            await onCreate({ label: trimmed, includeEnderChest });
          }}
          className="space-y-4 pt-3"
        >
          <p className="text-xs text-slate-300 m-0">
            บันทึกคลังปัจจุบันของ <strong className="text-slate-100">{playerName}</strong> เพื่อคืนสภาพหรือแจกเป็น Kit ภายหลัง (รองรับทั้งออนไลน์และออฟไลน์)
          </p>

          <div>
            <label
              htmlFor="snapshot-label-input"
              className="block text-xs font-semibold text-slate-200 mb-1.5"
            >
              ชื่อ Snapshot / Kit
            </label>
            <input
              id="snapshot-label-input"
              type="text"
              maxLength={80}
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="เช่น ก่อนอีเวนต์ PvP, Starter Kit"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none min-h-[32px]">
            <input
              type="checkbox"
              className="w-4 h-4 accent-emerald-500"
              checked={includeEnderChest}
              onChange={(e) => setIncludeEnderChest(e.target.checked)}
            />
            <span>รวมไอเทมใน Ender Chest ด้วย</span>
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={submitting}
              onClick={onCancel}
            >
              ยกเลิก
            </TactileButton>
            <TactileButton
              type="submit"
              className="btn btn-sm btn-primary"
              pending={submitting}
              disabled={!trimmed}
            >
              <Icons.Camera size={14} />
              <span>บันทึก Snapshot</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}

export function RestoreSnapshotModal({
  snapshot,
  defaultTargetPlayer,
  onlinePlayers,
  submitting = false,
  onCancel,
  onRestore,
}: {
  snapshot: InventorySnapshot | null;
  defaultTargetPlayer: string;
  onlinePlayers: string[];
  submitting?: boolean;
  onCancel: () => void;
  onRestore: (payload: {
    snapshot: InventorySnapshot;
    targetPlayer: string;
    clearBeforeRestore: boolean;
    restoreEnderChest: boolean;
  }) => Promise<void> | void;
}) {
  const [targetPlayer, setTargetPlayer] = useState(defaultTargetPlayer);
  const [clearBeforeRestore, setClearBeforeRestore] = useState(false);
  const [restoreEnderChest, setRestoreEnderChest] = useState(true);

  useEffect(() => {
    if (!snapshot) return;
    setTargetPlayer(defaultTargetPlayer);
    setClearBeforeRestore(false);
    setRestoreEnderChest(Boolean(snapshot.includeEnderChest));
  }, [snapshot?.id, defaultTargetPlayer]);

  useEffect(() => {
    if (!snapshot) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [snapshot?.id, submitting, onCancel]);

  if (!snapshot) return null;

  const trimmedTarget = targetPlayer.trim();
  const isTargetOnline = onlinePlayers.some(
    (p) => p.toLowerCase() === trimmedTarget.toLowerCase(),
  );

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-snapshot-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-md p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="min-w-0">
            <h2 id="restore-snapshot-title" className="text-base font-semibold m-0 truncate">
              คืนคลังจาก Snapshot / แจก Kit
            </h2>
            <p className="text-xs text-slate-400 m-0 truncate">
              &quot;{snapshot.label}&quot; • {snapshot.itemCount} ชิ้น
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onCancel}
            disabled={submitting}
            aria-label="ปิดหน้าต่างกู้คืน Snapshot"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!trimmedTarget || submitting) return;
            await onRestore({
              snapshot,
              targetPlayer: trimmedTarget,
              clearBeforeRestore,
              restoreEnderChest: snapshot.includeEnderChest ? restoreEnderChest : false,
            });
          }}
          className="space-y-4 pt-3"
        >
          <div className="space-y-2">
            <label
              htmlFor="restore-target-input"
              className="block text-xs font-semibold text-slate-200"
            >
              ผู้เล่นปลายทาง
            </label>
            {onlinePlayers.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {onlinePlayers.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setTargetPlayer(p)}
                    className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                      targetPlayer === p
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-slate-700 bg-[#0d1218] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            ) : null}

            <input
              id="restore-target-input"
              type="text"
              className="input"
              value={targetPlayer}
              onChange={(e) => setTargetPlayer(e.target.value)}
              placeholder="ระบุชื่อผู้เล่นปลายทาง"
            />

            {trimmedTarget && !isTargetOnline ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                คำเตือน: ไม่พบ {trimmedTarget} ในผู้เล่นออนไลน์ การกู้คืนต้องส่งคำสั่งให้ผู้เล่นที่ออนไลน์อยู่เท่านั้น
              </div>
            ) : null}
          </div>

          <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0d1218] p-3">
            <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-4 h-4 mt-0.5 accent-amber-500 shrink-0"
                checked={clearBeforeRestore}
                onChange={(e) => setClearBeforeRestore(e.target.checked)}
              />
              <span>
                ล้างคลังเดิมก่อนกู้คืน (Clear before restore)
                <span className="block text-[11px] text-slate-400 mt-0.5">
                  ค่าเริ่มต้นปิดไว้เพื่อไม่ให้เผลอลบของเดิมในกระเป๋าของผู้รับ
                </span>
              </span>
            </label>

            {clearBeforeRestore ? (
              <div className="rounded-md border border-orange-500/50 bg-orange-500/15 px-2.5 py-2 text-xs text-orange-200">
                คำเตือนสำคัญ: ไอเทมทั้งหมดในกระเป๋าปัจจุบันของ {trimmedTarget || 'ผู้รับ'} จะถูกล้างออกก่อนวางของจาก Snapshot!
              </div>
            ) : null}

            {snapshot.includeEnderChest ? (
              <label className="flex items-center gap-2 text-xs text-purple-200 cursor-pointer select-none pt-1 border-t border-slate-800">
                <input
                  type="checkbox"
                  className="w-4 h-4 accent-purple-500 shrink-0"
                  checked={restoreEnderChest}
                  onChange={(e) => setRestoreEnderChest(e.target.checked)}
                />
                <span>กู้คืนช่อง Ender Chest จาก Snapshot นี้ด้วย</span>
              </label>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={submitting}
              onClick={onCancel}
            >
              ยกเลิก
            </TactileButton>
            <TactileButton
              type="submit"
              className={`btn btn-sm ${
                clearBeforeRestore ? 'btn-warning' : 'btn-primary'
              }`}
              pending={submitting}
              disabled={!trimmedTarget}
            >
              <Icons.RotateCcw size={14} />
              <span>คืนคลังจาก Snapshot &quot;{snapshot.label}&quot; ให้ {trimmedTarget || '...'}</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}

export function InventorySnapshotsView({
  playerName,
  snapshots,
  filterMode,
  loading,
  onFilterModeChange,
  onOpenCreate,
  onOpenRestore,
  onDeleteSnapshot,
}: {
  playerName: string;
  snapshots: InventorySnapshot[];
  filterMode: 'player' | 'all';
  loading: boolean;
  onFilterModeChange: (mode: 'player' | 'all') => void;
  onOpenCreate: () => void;
  onOpenRestore: (snapshot: InventorySnapshot) => void;
  onDeleteSnapshot: (snapshot: InventorySnapshot) => void;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <TactileButton
            type="button"
            className={`btn btn-xs ${
              filterMode === 'player' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => onFilterModeChange('player')}
          >
            เฉพาะ {playerName}
          </TactileButton>
          <TactileButton
            type="button"
            className={`btn btn-xs ${
              filterMode === 'all' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => onFilterModeChange('all')}
          >
            ทุกผู้เล่น (Kit กลาง)
          </TactileButton>
        </div>

        <TactileButton
          type="button"
          className="btn btn-sm btn-success"
          onClick={onOpenCreate}
        >
          <Icons.Camera size={14} />
          <span>บันทึก Snapshot คลังตอนนี้</span>
        </TactileButton>
      </div>

      {loading && snapshots.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-400">
          กำลังโหลดรายการ Snapshot...
        </div>
      ) : snapshots.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-8 text-center space-y-1.5">
          <div className="text-sm font-medium text-slate-200">
            ยังไม่มี Snapshot คลังสำหรับ{filterMode === 'player' ? ` ${playerName}` : 'เซิร์ฟเวอร์นี้'}
          </div>
          <div className="text-xs text-slate-400">
            กดปุ่ม &quot;บันทึก Snapshot คลังตอนนี้&quot; เพื่อเก็บชุดไอเทมไว้คืนสภาพหรือแจกเป็น Kit ภายหลัง
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {snapshots.map((snap) => {
            const expanded = expandedId === snap.id;
            return (
              <div
                key={snap.id}
                className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-slate-100 truncate">
                        {snap.label}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 tabular-nums">
                        {snap.itemCount} ชิ้น
                      </span>
                      {snap.includeEnderChest ? (
                        <span className="text-[11px] px-2 py-0.5 rounded-full border border-purple-400/40 bg-purple-950/40 text-purple-200">
                          รวม Ender Chest
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-400 tabular-nums">
                      ผู้เล่นต้นฉบับ: {snap.playerName} •{' '}
                      {new Date(snap.createdAt).toLocaleString('th-TH')}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-secondary"
                      onClick={() => setExpandedId(expanded ? null : snap.id)}
                    >
                      <Icons.Eye size={13} />
                      <span>{expanded ? 'ซ่อนรายการ' : 'ดูไอเทม'}</span>
                    </TactileButton>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() => onOpenRestore(snap)}
                    >
                      <Icons.RotateCcw size={13} />
                      <span>กู้คืน / แจก Kit</span>
                    </TactileButton>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => onDeleteSnapshot(snap)}
                      aria-label={`ลบ Snapshot ${snap.label}`}
                    >
                      <Icons.Trash size={13} />
                    </TactileButton>
                  </div>
                </div>

                {expanded ? (
                  <div className="pt-2 border-t border-slate-800/90 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-1">
                    {snap.slots.length === 0 ? (
                      <div className="text-xs text-slate-500 col-span-full py-2">
                        Snapshot นี้บันทึกไว้ขณะคลังว่าง
                      </div>
                    ) : (
                      snap.slots.map((s, idx) => {
                        const enchSummary =
                          s.traitsSummary ||
                          formatEnchantListDisplay(s.enchantments) ||
                          (s.unbreakable ? 'Unbreakable' : '');
                        return (
                          <div
                            key={`${snap.id}-${idx}-${s.container}-${s.slot}`}
                            className="flex items-center gap-2 rounded border border-slate-800 bg-[#131b26] px-2 py-1.5 min-w-0"
                          >
                            <MinecraftItemIcon
                              itemId={s.id}
                              size={24}
                              enchanted={Boolean(s.enchanted)}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs text-slate-100 truncate">
                                {s.customName || normalizeMcShortId(s.id)}{' '}
                                <span className="text-amber-300 tabular-nums">
                                  x{s.count}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {getSlotDisplayLabel(s.container, s.slot)}
                                {enchSummary ? ` • ${enchSummary}` : ''}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
