import React, { useEffect, useState } from 'react';
import type { InventoryContainer, InventorySlotItem } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import { normalizeMcShortId } from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import { getSlotDisplayLabel } from './InventoryTypes.ts';

export function TransferItemModal({
  open,
  fromPlayer,
  sourceContainer,
  sourceSlot,
  item,
  onlinePlayers,
  submitting = false,
  onCancel,
  onRequestConfirmTransfer,
}: {
  open: boolean;
  fromPlayer: string;
  sourceContainer: InventoryContainer;
  sourceSlot: number;
  item: InventorySlotItem | null;
  onlinePlayers: string[];
  submitting?: boolean;
  onCancel: () => void;
  onRequestConfirmTransfer: (targetPlayer: string, amount: number) => void;
}) {
  const [targetPlayer, setTargetPlayer] = useState('');
  const [amount, setAmount] = useState(1);

  const candidates = onlinePlayers.filter((p) => p !== fromPlayer);

  useEffect(() => {
    if (!open || !item) return;
    setTargetPlayer(candidates[0] ?? '');
    setAmount(item.count);
  }, [open, item?.slot, item?.id, fromPlayer]);

  useEffect(() => {
    if (!open || !item) return;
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
  }, [open, item?.slot, submitting, onCancel]);

  if (!open || !item) return null;

  const shortItem = normalizeMcShortId(item.id);
  const safeTarget = targetPlayer.trim();
  const safeAmount = Math.max(1, Math.min(item.count, Math.trunc(amount || 1)));
  const isTargetSelf = safeTarget.toLowerCase() === fromPlayer.toLowerCase();
  const isTargetOnline = candidates.some(
    (p) => p.toLowerCase() === safeTarget.toLowerCase(),
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!safeTarget || isTargetSelf || submitting) return;
    onRequestConfirmTransfer(safeTarget, safeAmount);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="transfer-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-md p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <MinecraftItemIcon
              itemId={item.id}
              size={28}
              enchanted={Boolean(item.enchanted)}
            />
            <div className="min-w-0">
              <h2 id="transfer-modal-title" className="text-base font-semibold m-0 truncate">
                ส่งไอเทมให้ผู้เล่นอื่น
              </h2>
              <p className="text-xs text-slate-400 m-0 truncate">
                {item.customName || shortItem} x{item.count} •{' '}
                {getSlotDisplayLabel(sourceContainer, sourceSlot)}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onCancel}
            disabled={submitting}
            aria-label="ปิดหน้าต่างโอนไอเทม"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 pt-3">
          <div className="space-y-2">
            <label
              htmlFor="transfer-target-player"
              className="block text-xs font-semibold text-slate-200"
            >
              ผู้เล่นปลายทาง
            </label>
            {candidates.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {candidates.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setTargetPlayer(name)}
                    className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                      targetPlayer === name
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {name}
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-xs text-slate-400">
                ไม่มีผู้เล่นอื่นออนไลน์อยู่ในขณะนี้ (สามารถพิมพ์ชื่อผู้เล่นเองได้)
              </div>
            )}

            <input
              id="transfer-target-player"
              type="text"
              className="input"
              value={targetPlayer}
              onChange={(e) => setTargetPlayer(e.target.value)}
              placeholder="พิมพ์ชื่อผู้เล่นปลายทาง (เช่น Alex)"
            />

            {isTargetSelf ? (
              <div className="text-xs text-red-300">
                ผู้เล่นปลายทางต้องไม่ใช่ผู้เล่นต้นทาง ({fromPlayer})
              </div>
            ) : safeTarget && !isTargetOnline ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                คำเตือน: ไม่พบ {safeTarget} ในรายชื่อผู้เล่นออนไลน์ การส่งของผ่าน RCON อาจล้มเหลวหากผู้เล่นออฟไลน์
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">
                จำนวนที่โอน (สูงสุด {item.count})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  onClick={() => setAmount(1)}
                >
                  1
                </button>
                {item.count > 2 ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => setAmount(Math.ceil(item.count / 2))}
                  >
                    ครึ่งหนึ่ง
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  onClick={() => setAmount(item.count)}
                >
                  ทั้งหมด
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn btn-sm btn-secondary px-3"
                onClick={() => setAmount((a) => Math.max(1, a - 1))}
              >
                -
              </button>
              <input
                type="number"
                min={1}
                max={item.count}
                aria-label="จำนวนที่ต้องการโอน"
                className="input text-center tabular-nums"
                value={safeAmount}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(val)) {
                    setAmount(Math.max(1, Math.min(item.count, val)));
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-secondary px-3"
                onClick={() => setAmount((a) => Math.min(item.count, a + 1))}
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-default)]">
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
              disabled={!safeTarget || isTargetSelf}
            >
              <Icons.Send size={14} />
              <span>ยืนยันโอน</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}
