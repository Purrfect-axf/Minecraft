import React, { useEffect, useMemo, useState } from 'react';
import { Icons } from '../../lib/icons.tsx';
import {
  ITEM_CATEGORIES,
  type ItemCatalogCategory,
  getItemCatalogEntry,
  isValidMcResourceId,
  normalizeMcShortId,
  searchCatalogItems,
} from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import type { ItemEnchantDraft } from './InventoryTypes.ts';
import { ItemEnchantEditorModal } from './ItemEnchantEditorModal.tsx';

export interface PlaceItemPayload {
  itemId: string;
  count: number;
  enchantDraft?: ItemEnchantDraft;
}

export function ItemPickerModal({
  open,
  playerName,
  targetSlotLabel,
  submitting = false,
  onCancel,
  onConfirmPlace,
}: {
  open: boolean;
  playerName: string;
  targetSlotLabel?: string;
  submitting?: boolean;
  onCancel: () => void;
  onConfirmPlace: (payload: PlaceItemPayload) => Promise<void> | void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | ItemCatalogCategory>('all');
  const [selectedId, setSelectedId] = useState<string>('diamond');
  const [count, setCount] = useState<number>(1);
  const [configureEnchant, setConfigureEnchant] = useState(false);
  const [enchantStepOpen, setEnchantStepOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('all');
    setSelectedId('diamond');
    setCount(1);
    setConfigureEnchant(false);
    setEnchantStepOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open || enchantStepOpen) return;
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
  }, [open, enchantStepOpen, submitting, onCancel]);

  const filteredItems = useMemo(
    () => searchCatalogItems(query, category),
    [query, category],
  );

  if (!open) return null;

  const trimmedQuery = query.trim().toLowerCase();
  const customValid = isValidMcResourceId(trimmedQuery);
  const exactInCatalog = Boolean(
    trimmedQuery &&
      filteredItems.some(
        (i) => i.id === normalizeMcShortId(trimmedQuery),
      ),
  );
  const showCustomFallbackCard =
    Boolean(trimmedQuery) && customValid && !exactInCatalog;

  const selectedEntry = getItemCatalogEntry(selectedId);
  const displaySelectedId = normalizeMcShortId(selectedId);
  const safeCount = Math.max(1, Math.min(64, Math.trunc(count || 1)));

  const handlePrimaryConfirm = async () => {
    if (!isValidMcResourceId(selectedId) || submitting) return;
    if (configureEnchant) {
      setEnchantStepOpen(true);
      return;
    }
    await onConfirmPlace({
      itemId: selectedId,
      count: safeCount,
    });
  };

  return (
    <>
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="item-picker-title"
        onClick={(e) => {
          if (e.target === e.currentTarget && !submitting) onCancel();
        }}
      >
        <div className="modal-box max-w-3xl p-5 overflow-hidden">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
            <div className="min-w-0">
              <h2 id="item-picker-title" className="text-base font-semibold m-0 truncate">
                เสกไอเทมให้ {playerName}
              </h2>
              <p className="text-xs text-slate-400 m-0 truncate">
                {targetSlotLabel
                  ? `ปลายทาง: ${targetSlotLabel}`
                  : 'ปลายทาง: ช่องว่างถัดไปในกระเป๋า (/give)'}
              </p>
            </div>
            <button
              type="button"
              className="btn-icon"
              onClick={onCancel}
              disabled={submitting}
              aria-label="ปิดหน้าต่างเลือกไอเทม"
            >
              <Icons.X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto pr-1 pt-3 space-y-3">
            {/* Search input */}
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                <Icons.Search size={15} />
              </span>
              <input
                type="text"
                autoFocus
                className="input pl-9"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ค้นหาชื่อไอเทม หรือ ID..."
              />
            </div>

            {/* Category filter pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
              {ITEM_CATEGORIES.map((cat) => {
                const active = category === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategory(cat.id)}
                    className={`px-2.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap border transition-colors ${
                      active
                        ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            {/* Custom ID fallback card when user types valid ID */}
            {showCustomFallbackCard ? (
              <button
                type="button"
                onClick={() => setSelectedId(trimmedQuery)}
                className={`w-full flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  selectedId === trimmedQuery
                    ? 'border-emerald-400 bg-emerald-500/15'
                    : 'border-blue-500/50 bg-blue-950/25 hover:border-blue-400'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <MinecraftItemIcon itemId={trimmedQuery} size={28} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-blue-200 truncate">
                      ใช้รหัสที่พิมพ์เอง: &quot;{trimmedQuery}&quot;
                    </div>
                    <div className="text-[11px] text-slate-400">
                      รองรับทั้งไอเทม Minecraft และไอเทมม็อด เช่น namespace:item_id
                    </div>
                  </div>
                </div>
                <span className="text-xs font-semibold text-emerald-300 shrink-0">
                  {selectedId === trimmedQuery ? '✓ เลือกอยู่' : 'เลือกใช้'}
                </span>
              </button>
            ) : null}

            {/* Curated Item Grid */}
            {filteredItems.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-6 text-center text-xs text-slate-400 space-y-1">
                <div>ไม่พบไอเทมในรายการแนะนำสำหรับ &quot;{query.trim()}&quot;</div>
                {trimmedQuery && !customValid ? (
                  <div className="text-amber-300">
                    หากต้องการพิมพ์รหัสไอเทมเอง ให้ใช้ตัวพิมพ์เล็ก a-z, 0-9, _, : เท่านั้น (เช่น minecraft:diamond)
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-1.5 max-h-64 overflow-y-auto pr-1">
                {filteredItems.map((item) => {
                  const isSel = normalizeMcShortId(selectedId) === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      title={`${item.nameTh} (${item.nameEn}) — ${item.id}`}
                      className={`rounded-md border p-2 flex flex-col items-center justify-center gap-1 text-center transition-colors ${
                        isSel
                          ? 'border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50'
                          : 'border-[var(--border-default)] bg-[var(--bg-input)] hover:border-slate-600'
                      }`}
                    >
                      <MinecraftItemIcon itemId={item.id} size={32} />
                      <span className="text-[11px] leading-tight text-slate-100 truncate w-full">
                        {item.nameTh}
                      </span>
                      <span className="text-[10px] leading-none text-slate-500 truncate w-full">
                        {item.id}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Selected Preview + Count Stepper + Enchant toggle */}
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <MinecraftItemIcon itemId={selectedId} size={32} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">
                      {selectedEntry ? `${selectedEntry.nameTh} (${selectedEntry.nameEn})` : displaySelectedId}
                    </div>
                    <div className="text-[11px] text-slate-400 mono truncate">
                      {selectedId.includes(':') ? selectedId : `minecraft:${selectedId}`}
                    </div>
                  </div>
                </div>

                {/* Quantity Stepper */}
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-slate-400 mr-1">จำนวน:</span>
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary px-2"
                    onClick={() => setCount((c) => Math.max(1, c - 1))}
                    aria-label="ลดจำนวน"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={64}
                    aria-label="จำนวนไอเทม"
                    className="input !min-h-[30px] w-14 text-center text-xs px-1 tabular-nums"
                    value={safeCount}
                    onChange={(e) => {
                      const val = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        setCount(Math.max(1, Math.min(64, val)));
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary px-2"
                    onClick={() => setCount((c) => Math.min(64, c + 1))}
                    aria-label="เพิ่มจำนวน"
                  >
                    +
                  </button>
                  {([1, 16, 64] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCount(preset)}
                      className={`btn btn-xs ${
                        safeCount === preset ? 'btn-primary' : 'btn-secondary'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-purple-200 cursor-pointer select-none min-h-[32px]">
                <input
                  type="checkbox"
                  className="w-4 h-4 accent-purple-500"
                  checked={configureEnchant}
                  onChange={(e) => setConfigureEnchant(e.target.checked)}
                />
                <span>ตั้งชื่อ / ใส่ Enchant ก่อนเสก</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 mt-3 border-t border-[var(--border-default)]">
            <div className="text-xs text-slate-400 truncate">
              ยืนยันเสก <strong className="text-slate-200">{displaySelectedId}</strong> x
              <strong className="text-amber-300 tabular-nums">{safeCount}</strong>
              {targetSlotLabel ? ` → ${targetSlotLabel}` : ''}
            </div>
            <div className="flex items-center gap-2">
              <TactileButton
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={submitting}
                onClick={onCancel}
              >
                ยกเลิก
              </TactileButton>
              <TactileButton
                type="button"
                className="btn btn-sm btn-success"
                pending={submitting}
                disabled={!isValidMcResourceId(selectedId)}
                onClick={handlePrimaryConfirm}
              >
                {configureEnchant ? (
                  <>
                    <Icons.Sparkles size={14} />
                    <span>ถัดไป: Enchant</span>
                  </>
                ) : (
                  <>
                    <Icons.Plus size={14} />
                    <span>เสกไอเทม</span>
                  </>
                )}
              </TactileButton>
            </div>
          </div>
        </div>
      </div>

      <ItemEnchantEditorModal
        open={enchantStepOpen}
        mode="create"
        itemId={selectedId}
        count={safeCount}
        slotLabel={targetSlotLabel}
        submitting={submitting}
        onCancel={() => setEnchantStepOpen(false)}
        onSubmit={async (draft) => {
          await onConfirmPlace({
            itemId: selectedId,
            count: safeCount,
            enchantDraft: draft,
          });
        }}
      />
    </>
  );
}
