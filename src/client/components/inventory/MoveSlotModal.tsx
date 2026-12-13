import React, { useEffect, useState } from 'react';
import type { InventoryContainer, InventorySlotItem } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import { normalizeMcShortId } from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import { getSlotDisplayLabel } from './InventoryTypes.ts';

export function MoveSlotModal({
  open,
  sourceContainer,
  sourceSlot,
  sourceItem,
  inventoryMap,
  enderMap,
  submitting = false,
  onCancel,
  onSelectDestination,
}: {
  open: boolean;
  sourceContainer: InventoryContainer;
  sourceSlot: number;
  sourceItem: InventorySlotItem | null;
  inventoryMap: Record<number, InventorySlotItem>;
  enderMap: Record<number, InventorySlotItem>;
  submitting?: boolean;
  onCancel: () => void;
  onSelectDestination: (toContainer: InventoryContainer, toSlot: number) => void;
}) {
  const [targetContainer, setTargetContainer] = useState<InventoryContainer>('enderchest');

  useEffect(() => {
    if (!open) return;
    setTargetContainer(sourceContainer === 'inventory' ? 'enderchest' : 'inventory');
  }, [open, sourceContainer, sourceSlot]);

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

  if (!open || !sourceItem) return null;

  const targetMap = targetContainer === 'enderchest' ? enderMap : inventoryMap;
  const slotsList =
    targetContainer === 'enderchest'
      ? Array.from({ length: 27 }, (_, i) => i)
      : [
          103, 102, 101, 100, -106,
          ...Array.from({ length: 27 }, (_, i) => 9 + i),
          ...Array.from({ length: 9 }, (_, i) => i),
        ];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-slot-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-2xl p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <MinecraftItemIcon
              itemId={sourceItem.id}
              size={28}
              enchanted={Boolean(sourceItem.enchanted)}
            />
            <div className="min-w-0">
              <h2 id="move-slot-title" className="text-base font-semibold m-0 truncate">
                ย้าย / สลับช่องไอเทม
              </h2>
              <p className="text-xs text-slate-400 m-0 truncate">
                ต้นทาง: {getSlotDisplayLabel(sourceContainer, sourceSlot)} •{' '}
                {sourceItem.customName || normalizeMcShortId(sourceItem.id)} x{sourceItem.count}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onCancel}
            disabled={submitting}
            aria-label="ปิดหน้าต่างย้ายช่อง"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <div className="flex items-center gap-2 py-3">
          <TactileButton
            type="button"
            className={`btn btn-sm ${
              targetContainer === 'inventory' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => setTargetContainer('inventory')}
          >
            คลังหลัก
          </TactileButton>
          <TactileButton
            type="button"
            className={`btn btn-sm ${
              targetContainer === 'enderchest' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => setTargetContainer('enderchest')}
          >
            Ender Chest
          </TactileButton>
        </div>

        <div className="flex-1 overflow-y-auto pr-1 space-y-2">
          <div className="text-xs text-slate-400">
            เลือกช่องปลายทางที่ต้องการย้ายไปวาง (หากมีไอเทมอยู่ ระบบจะสลับตำแหน่งให้อัตโนมัติหลังยืนยัน)
          </div>

          <div className="grid grid-cols-5 sm:grid-cols-9 gap-1.5">
            {slotsList.map((destSlot) => {
              const isSame =
                targetContainer === sourceContainer && destSlot === sourceSlot;
              const destItem = targetMap[destSlot];
              return (
                <button
                  key={`${targetContainer}:${destSlot}`}
                  type="button"
                  disabled={isSame || submitting}
                  onClick={() => onSelectDestination(targetContainer, destSlot)}
                  title={
                    isSame
                      ? 'ช่องต้นทางปัจจุบัน'
                      : destItem
                        ? `สลับกับ ${normalizeMcShortId(destItem.id)} x${destItem.count} (${getSlotDisplayLabel(targetContainer, destSlot)})`
                        : `ย้ายไปยังช่องว่าง ${getSlotDisplayLabel(targetContainer, destSlot)}`
                  }
                  className={`h-14 rounded-md border p-1 flex flex-col items-center justify-center text-center relative transition-colors ${
                    isSame
                      ? 'border-emerald-400 bg-emerald-500/15 opacity-55 cursor-not-allowed'
                      : destItem
                        ? 'border-amber-500/40 bg-[#1a2230] hover:border-amber-400 cursor-pointer'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)] hover:border-emerald-400/70 cursor-pointer'
                  }`}
                >
                  {destItem ? (
                    <>
                      <MinecraftItemIcon
                        itemId={destItem.id}
                        size={22}
                        enchanted={Boolean(destItem.enchanted)}
                      />
                      <span className="text-[9px] text-amber-200 truncate w-full">
                        {normalizeMcShortId(destItem.id)}
                      </span>
                    </>
                  ) : (
                    <span className="text-[10px] text-slate-500">
                      #{destSlot}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end pt-3 mt-3 border-t border-[var(--border-default)]">
          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={submitting}
            onClick={onCancel}
          >
            ยกเลิก
          </TactileButton>
        </div>
      </div>
    </div>
  );
}
