import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  PropertyCategory,
  ServerPropertyFieldMeta,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type { ConfirmDialogRequest, ConfirmDialogResult } from '../ConfirmDialog.tsx';
import type { ToastKind } from '../ToastHost.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

const CATEGORY_TABS: ReadonlyArray<{
  id: 'all' | PropertyCategory;
  label: string;
}> = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'gameplay', label: 'การเล่นเกม' },
  { id: 'world_perf', label: 'โลก & ประสิทธิภาพ' },
  { id: 'players_network', label: 'ผู้เล่น & เครือข่าย' },
  { id: 'resource_other', label: 'Resource Pack & MOTD' },
  { id: 'custom', label: 'อื่นๆ / Custom' },
];

export function FullPropertiesView({
  serverName,
  onConfirm,
  onToast,
}: {
  serverName: string;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [fields, setFields] = useState<ServerPropertyFieldMeta[]>([]);
  const [online, setOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<'all' | PropertyCategory>('all');
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const loadProperties = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await apiGet<{
        online: boolean;
        fields: ServerPropertyFieldMeta[];
      }>(`/api/servers/${encodeURIComponent(serverName)}/properties`);
      setOnline(Boolean(res.online));
      setFields(res.fields || []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [serverName]);

  useEffect(() => {
    setDrafts({});
    void loadProperties();
  }, [loadProperties]);

  const dirtyEntries = useMemo(() => {
    const out: Array<{ field: ServerPropertyFieldMeta; nextValue: string }> = [];
    for (const f of fields) {
      if (f.locked || f.masked) continue;
      if (!Object.prototype.hasOwnProperty.call(drafts, f.key)) continue;
      const draftVal = drafts[f.key];
      if (draftVal !== f.value) {
        out.push({ field: f, nextValue: draftVal });
      }
    }
    return out;
  }, [fields, drafts]);

  const filteredFields = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return fields.filter((f) => {
      if (category !== 'all' && f.category !== category) return false;
      if (!needle) return true;
      return (
        f.key.toLowerCase().includes(needle) ||
        f.labelTh.toLowerCase().includes(needle) ||
        f.descriptionTh.toLowerCase().includes(needle)
      );
    });
  }, [fields, category, searchQuery]);

  const setFieldDraft = (field: ServerPropertyFieldMeta, nextValue: string) => {
    if (field.locked || field.masked) return;
    setDrafts((prev) => {
      if (nextValue === field.value) {
        const clone = { ...prev };
        delete clone[field.key];
        return clone;
      }
      return { ...prev, [field.key]: nextValue };
    });
  };

  const handleSaveAll = async () => {
    if (dirtyEntries.length === 0 || saving) return;

    const riskyDirty = dirtyEntries.filter((d) => d.field.risky);
    if (riskyDirty.length > 0) {
      const summaryLines = riskyDirty
        .map(
          (d) =>
            `• ${d.field.key}: "${d.field.value || '(ว่าง)'}" → "${d.nextValue || '(ว่าง)'}"`,
        )
        .join('\n');
      const ok = await onConfirm({
        title: 'ยืนยันแก้ไขคีย์สำคัญใน server.properties',
        description: `คีย์ต่อไปนี้มีผลต่อพอร์ต ระบบไอดีผู้เล่น หรือโฟลเดอร์โลก:\n${summaryLines}\n\nระบบจะสำรองไฟล์ server.properties.bak ก่อนเขียนทับเสมอ ต้องการบันทึกหรือไม่?`,
        confirmLabel: 'ยืนยันบันทึก (.bak)',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }

    const updates: Record<string, string> = {};
    for (const d of dirtyEntries) {
      updates[d.field.key] = d.nextValue;
    }

    setSaving(true);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/properties`,
        { updates },
      );
      onToast(
        'success',
        res.message || `บันทึก ${dirtyEntries.length} การตั้งค่าเรียบร้อย`,
      );
      setDrafts({});
      await loadProperties();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {online ? (
        <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200 flex items-start gap-2">
          <Icons.Info size={16} className="shrink-0 text-sky-400 mt-0.5" />
          <span>
            เซิร์ฟเวอร์กำลังเปิดอยู่ — การแก้ไขค่าส่วนใหญ่ใน server.properties จะมีผลหลัง Restart เซิร์ฟเวอร์
          </span>
        </div>
      ) : null}

      {errorMsg ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      ) : null}

      {/* Search & Category Filter */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
              <Icons.Search size={15} />
            </span>
            <input
              type="text"
              className="input pl-9 pr-8"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหาคีย์หรือคำอธิบาย เช่น view-distance, ระยะมองเห็น, pvp..."
            />
            {searchQuery ? (
              <button
                type="button"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                onClick={() => setSearchQuery('')}
                aria-label="ล้างคำค้นหา"
              >
                <Icons.X size={14} />
              </button>
            ) : null}
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            pending={loading}
            onClick={loadProperties}
          >
            <Icons.Refresh size={14} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {CATEGORY_TABS.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-2.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap border transition-colors ${
                  active
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-[#0d1218] text-slate-300 hover:border-slate-500'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Sticky Dirty Save Bar */}
      {dirtyEntries.length > 0 ? (
        <div className="sticky top-2 z-20 rounded-lg border border-amber-500/50 bg-[#1c160d]/95 backdrop-blur px-3.5 py-2.5 shadow-lg flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-amber-200 min-w-0">
            <strong className="tabular-nums">
              มีการแก้ไขที่ยังไม่บันทึก {dirtyEntries.length} รายการ:
            </strong>{' '}
            <span className="mono text-amber-300">
              {dirtyEntries
                .slice(0, 4)
                .map((d) => d.field.key)
                .join(', ')}
              {dirtyEntries.length > 4
                ? ` (+${dirtyEntries.length - 4})`
                : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              disabled={saving}
              onClick={() => setDrafts({})}
            >
              ยกเลิกที่แก้
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              pending={saving}
              pendingText="กำลังบันทึก..."
              onClick={handleSaveAll}
            >
              <Icons.Check size={14} />
              <span>บันทึกทั้งหมด (.bak)</span>
            </TactileButton>
          </div>
        </div>
      ) : null}

      {/* Properties List */}
      {loading && fields.length === 0 ? (
        <div className="space-y-2 animate-pulse">
          {Array.from({ length: 6 }, (_, idx) => (
            <div
              key={idx}
              className="h-20 rounded-lg bg-[var(--bg-elevated)]"
            />
          ))}
        </div>
      ) : filteredFields.length === 0 ? (
        <div className="panel py-8 text-center space-y-2">
          <div className="text-xs text-slate-400">
            ไม่พบคีย์ที่ตรงกับ &quot;{searchQuery.trim()}&quot;
          </div>
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            onClick={() => {
              setSearchQuery('');
              setCategory('all');
            }}
          >
            ล้างตัวกรอง
          </TactileButton>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredFields.map((field) => {
            const currentVal = Object.prototype.hasOwnProperty.call(
              drafts,
              field.key,
            )
              ? drafts[field.key]
              : field.value;
            const isDirty = !field.locked && currentVal !== field.value;

            return (
              <div
                key={field.key}
                className={`rounded-lg border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  isDirty
                    ? 'border-amber-500/55 bg-amber-950/15'
                    : 'border-slate-800 bg-[#0d1218]'
                }`}
              >
                <div className="min-w-0 space-y-1 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-100">
                      {field.labelTh}
                    </span>
                    <code className="text-[11px] px-1.5 py-0.5 rounded bg-slate-900 text-sky-300">
                      {field.key}
                    </code>
                    {field.locked || field.masked ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border border-slate-700 bg-slate-800 text-slate-300">
                        <Icons.Lock size={10} />
                        <span>ป้องกันความปลอดภัย</span>
                      </span>
                    ) : null}
                    {field.risky ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border border-amber-500/45 bg-amber-500/15 text-amber-200">
                        <Icons.AlertTriangle size={10} />
                        <span>คีย์สำคัญ</span>
                      </span>
                    ) : null}
                    {field.custom ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full border border-purple-500/35 bg-purple-950/40 text-purple-200">
                        Custom
                      </span>
                    ) : null}
                    {isDirty ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200">
                        แก้แล้ว (เดิม: {field.value || 'ว่าง'})
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-400 m-0 break-words">
                    {field.descriptionTh}
                    {field.type === 'number' &&
                    field.min !== undefined &&
                    field.max !== undefined
                      ? ` • ช่วง ${field.min}–${field.max}`
                      : ''}
                  </p>
                </div>

                {/* Control */}
                <div className="shrink-0 sm:w-56 flex items-center sm:justify-end">
                  {field.type === 'boolean' ? (
                    <label className="content-toggle-wrap">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={currentVal === 'true'}
                        aria-label={field.key}
                        disabled={Boolean(field.locked)}
                        onClick={() =>
                          setFieldDraft(
                            field,
                            currentVal === 'true' ? 'false' : 'true',
                          )
                        }
                        className={`content-toggle ${
                          currentVal === 'true' ? 'is-on' : ''
                        }`}
                      >
                        <span className="content-toggle-thumb" />
                      </button>
                      <span className="text-xs text-slate-300">
                        {currentVal === 'true' ? 'เปิด (true)' : 'ปิด (false)'}
                      </span>
                    </label>
                  ) : field.type === 'enum' && field.options ? (
                    <select
                      aria-label={field.key}
                      disabled={Boolean(field.locked)}
                      className="input text-xs"
                      value={currentVal}
                      onChange={(e) => setFieldDraft(field, e.target.value)}
                    >
                      {field.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : field.type === 'number' ? (
                    <input
                      type="number"
                      aria-label={field.key}
                      disabled={Boolean(field.locked)}
                      min={field.min}
                      max={field.max}
                      className="input text-xs mono tabular-nums"
                      value={currentVal}
                      onChange={(e) => setFieldDraft(field, e.target.value)}
                    />
                  ) : (
                    <input
                      type="text"
                      aria-label={field.key}
                      disabled={Boolean(field.locked || field.masked)}
                      className="input text-xs mono"
                      value={currentVal}
                      onChange={(e) => setFieldDraft(field, e.target.value)}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
