import React, { useEffect, useMemo, useState } from 'react';
import type { InventoryEnchantment } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import {
  MC_TEXT_COLORS,
  type McTextColorId,
  formatEnchantDisplay,
  getEnchantCatalogEntry,
  normalizeMcShortId,
  searchEnchantments,
} from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import type { ItemEnchantDraft } from './InventoryTypes.ts';

const QUICK_ENCHANT_IDS = ['sharpness', 'unbreaking', 'mending'] as const;

export function ItemEnchantEditorModal({
  open,
  mode,
  itemId,
  count,
  initialCustomName,
  initialEnchantments,
  initialUnbreakable = false,
  initialDamage = 0,
  slotLabel,
  submitting = false,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  mode: 'edit' | 'create';
  itemId: string;
  count: number;
  initialCustomName?: string;
  initialEnchantments?: InventoryEnchantment[];
  initialUnbreakable?: boolean;
  initialDamage?: number;
  slotLabel?: string;
  submitting?: boolean;
  onCancel: () => void;
  onSubmit: (draft: ItemEnchantDraft) => Promise<void> | void;
}) {
  const [customName, setCustomName] = useState('');
  const [nameColor, setNameColor] = useState<McTextColorId>('gold');
  const [unbreakable, setUnbreakable] = useState(false);
  const [repair, setRepair] = useState(false);
  const [enchantMap, setEnchantMap] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    setCustomName(initialCustomName ?? '');
    setNameColor('gold');
    setUnbreakable(Boolean(initialUnbreakable));
    setRepair(false);
    const nextMap: Record<string, number> = {};
    for (const ench of initialEnchantments || []) {
      const short = normalizeMcShortId(ench.id);
      if (short) {
        nextMap[short] = Math.max(1, Math.min(255, Math.trunc(ench.level || 1)));
      }
    }
    setEnchantMap(nextMap);
    setSearchQuery('');
  }, [open, itemId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onCancel]);

  const filteredCatalog = useMemo(
    () => searchEnchantments(searchQuery),
    [searchQuery],
  );

  const activeEnchants: InventoryEnchantment[] = useMemo(
    () =>
      Object.entries(enchantMap)
        .filter(([, level]) => level > 0)
        .map(([id, level]) => ({ id, level })),
    [enchantMap],
  );

  if (!open) return null;

  const shortItem = normalizeMcShortId(itemId);
  const selectedColorOption =
    MC_TEXT_COLORS.find((c) => c.id === nameColor) ?? MC_TEXT_COLORS[0];
  const trimmedName = customName.trim();

  const toggleOrAddEnchant = (enchId: string, defaultLevel = 1) => {
    setEnchantMap((prev) => {
      const next = { ...prev };
      if (next[enchId]) {
        delete next[enchId];
      } else {
        const entry = getEnchantCatalogEntry(enchId);
        next[enchId] = Math.min(255, Math.max(1, entry?.maxLevel ?? defaultLevel));
      }
      return next;
    });
  };

  const setEnchantLevel = (enchId: string, level: number) => {
    const safeLevel = Math.max(1, Math.min(255, Math.trunc(level || 1)));
    setEnchantMap((prev) => ({ ...prev, [enchId]: safeLevel }));
  };

  const removeEnchant = (enchId: string) => {
    setEnchantMap((prev) => {
      const next = { ...prev };
      delete next[enchId];
      return next;
    });
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    await onSubmit({
      customName: trimmedName.length > 0 ? trimmedName : null,
      customNameColor: nameColor,
      unbreakable,
      repair,
      enchantments: activeEnchants,
    });
  };

  const summaryParts: string[] = [];
  if (trimmedName) {
    summaryParts.push(`ชื่อ "${trimmedName}" (${selectedColorOption.labelTh})`);
  } else if (initialCustomName) {
    summaryParts.push('ล้างชื่อกำหนดเองกลับเป็นค่าเริ่มต้น');
  }
  if (activeEnchants.length > 0) {
    summaryParts.push(`Enchant ${activeEnchants.length} รายการ`);
  } else if ((initialEnchantments?.length ?? 0) > 0) {
    summaryParts.push('ลบ Enchant ทั้งหมด');
  }
  if (unbreakable) summaryParts.push('Unbreakable');
  if (repair && initialDamage > 0) summaryParts.push('ซ่อมเต็ม (Damage = 0)');

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ench-editor-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-xl p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <MinecraftItemIcon
              itemId={itemId}
              size={30}
              enchanted={activeEnchants.length > 0}
            />
            <div className="min-w-0">
              <h2 id="ench-editor-title" className="text-base font-semibold m-0 truncate">
                {mode === 'edit' ? 'ตั้งชื่อ & Enchant ไอเทม' : 'กำหนดชื่อ & Enchant ก่อนเสก'}
              </h2>
              <p className="text-xs text-slate-400 m-0 truncate">
                {shortItem} x{count}
                {slotLabel ? ` • ${slotLabel}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onCancel}
            disabled={submitting}
            aria-label="ปิดตัวแก้ไข Enchant"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="flex-1 overflow-y-auto pr-1 pt-3 space-y-4">
          {/* Custom Name & 16 Color Picker */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="mc-custom-name-input"
                className="text-xs font-semibold text-slate-200"
              >
                ชื่อไอเทมกำหนดเอง
              </label>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {customName.length}/80
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="mc-custom-name-input"
                type="text"
                maxLength={80}
                className="input flex-1"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={`เว้นว่างเพื่อใช้ชื่อเดิม (${shortItem})`}
              />
              {customName ? (
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary shrink-0"
                  onClick={() => setCustomName('')}
                >
                  ล้างชื่อ
                </TactileButton>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>สีชื่อไอเทม</span>
                <span style={{ color: selectedColorOption.hex }} className="font-semibold">
                  {trimmedName || shortItem} ({selectedColorOption.labelTh})
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="สีชื่อไอเทม">
                {MC_TEXT_COLORS.map((c) => {
                  const selected = c.id === nameColor;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      title={`${c.labelTh} (${c.id})`}
                      onClick={() => setNameColor(c.id)}
                      className={`w-6 h-6 rounded-full border transition-transform ${
                        selected
                          ? 'border-white ring-2 ring-emerald-400 scale-110'
                          : 'border-slate-600 hover:scale-105'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none min-h-[32px]">
                <input
                  type="checkbox"
                  className="w-4 h-4 accent-emerald-500"
                  checked={unbreakable}
                  onChange={(e) => setUnbreakable(e.target.checked)}
                />
                <span>ไม่พัง (Unbreakable)</span>
              </label>

              {mode === 'edit' && initialDamage > 0 ? (
                <label className="inline-flex items-center gap-2 text-xs text-amber-200 cursor-pointer select-none min-h-[32px]">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-amber-500"
                    checked={repair}
                    onChange={(e) => setRepair(e.target.checked)}
                  />
                  <span>ซ่อมเต็ม (Damage {initialDamage} → 0)</span>
                </label>
              ) : null}
            </div>
          </div>

          {/* Active Enchantments List with 1..255 stepper */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Enchantments ที่เลือก ({activeEnchants.length})
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_ENCHANT_IDS.map((qid) => {
                  const entry = getEnchantCatalogEntry(qid);
                  const added = Boolean(enchantMap[qid]);
                  return (
                    <button
                      key={qid}
                      type="button"
                      onClick={() => toggleOrAddEnchant(qid, entry?.maxLevel ?? 1)}
                      className={`px-2 py-1 rounded text-[11px] border transition-colors ${
                        added
                          ? 'border-purple-400/70 bg-purple-950/60 text-purple-200'
                          : 'border-[var(--border-default)] bg-slate-900 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {added ? '✓ ' : '+ '}
                      {entry?.nameEn ?? qid}
                    </button>
                  );
                })}
              </div>
            </div>

            {activeEnchants.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">
                ยังไม่ได้เลือก Enchantment — ค้นหาและกดเพิ่มด้านล่าง (รองรับเลเวล 1–255)
              </div>
            ) : (
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {activeEnchants.map((ench) => {
                  const info = getEnchantCatalogEntry(ench.id);
                  const normalMax = info?.maxLevel ?? 5;
                  return (
                    <div
                      key={ench.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-purple-500/35 bg-purple-950/20 px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-purple-200 truncate">
                          {formatEnchantDisplay(ench)}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {info?.nameTh || ench.id} (ปกติสูงสุด Lv.{normalMax})
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary px-2"
                          onClick={() => setEnchantLevel(ench.id, ench.level - 1)}
                          aria-label={`ลดเลเวล ${ench.id}`}
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={255}
                          aria-label={`เลเวล ${ench.id}`}
                          className="input !min-h-[28px] w-14 text-center text-xs px-1 tabular-nums"
                          value={ench.level}
                          onChange={(e) => {
                            const parsed = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(parsed)) {
                              setEnchantLevel(ench.id, parsed);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary px-2"
                          onClick={() => setEnchantLevel(ench.id, ench.level + 1)}
                          aria-label={`เพิ่มเลเวล ${ench.id}`}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary"
                          title={`ตั้งเป็นเลเวลสูงสุดปกติ (${normalMax})`}
                          onClick={() => setEnchantLevel(ench.id, normalMax)}
                        >
                          Max
                        </button>
                        <button
                          type="button"
                          className="btn-icon text-red-400 hover:text-red-300"
                          onClick={() => removeEnchant(ench.id)}
                          aria-label={`ลบ ${ench.id}`}
                        >
                          <Icons.Trash size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Searchable Standard Enchantments (~40+) */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                <Icons.Search size={14} />
              </span>
              <input
                type="text"
                className="input pl-9 text-xs"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหา Enchantment เช่น Sharpness, คม, Mending, ขุดเร็ว..."
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-1">
              {filteredCatalog.map((ench) => {
                const currentLevel = enchantMap[ench.id];
                const isSelected = Boolean(currentLevel);
                return (
                  <button
                    key={ench.id}
                    type="button"
                    onClick={() => toggleOrAddEnchant(ench.id, ench.maxLevel)}
                    className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left transition-colors ${
                      isSelected
                        ? 'border-purple-400/70 bg-purple-950/40 text-purple-100'
                        : 'border-[var(--border-default)] bg-[#131b26] text-slate-200 hover:border-slate-600'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{ench.nameEn}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {ench.nameTh} • Max {ench.maxLevel}
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold shrink-0 text-purple-300 tabular-nums">
                      {isSelected ? `Lv.${currentLevel}` : '+ เพิ่ม'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Change Summary */}
          <div className="rounded-lg border border-[var(--border-default)] bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
            <span className="font-semibold text-slate-200">สรุปที่จะบันทึก: </span>
            {summaryParts.length > 0
              ? summaryParts.join(' • ')
              : 'ไม่มีการเปลี่ยนแปลงเพิ่มเติม'}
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
            >
              <Icons.Sparkles size={14} />
              <span>{mode === 'edit' ? 'บันทึกการแก้ไข' : 'เสกไอเทมพร้อม Enchant'}</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}
