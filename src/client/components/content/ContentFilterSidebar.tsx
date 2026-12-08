import React, { useEffect, useMemo, useState } from 'react';
import type {
  ContentCategoryFilterMode,
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentProviderId,
  ContentType,
} from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import {
  ENVIRONMENT_FILTER_OPTIONS,
  LICENSE_FILTER_OPTIONS,
  MIN_DOWNLOAD_OPTIONS,
  UPDATED_WITHIN_OPTIONS,
  formatCategoryLabel,
  formatFacetHeaderLabel,
  formatLoaderLabel,
  getLoaderBadgeClass,
} from './content-utils.tsx';

export type InstallStatusFilter = 'all' | 'not_installed' | 'installed';

function FilterAccordionSection({
  title,
  badgeCount = 0,
  defaultOpen = true,
  children,
}: {
  title: string;
  badgeCount?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="border-t border-slate-800/80 pt-3 first:border-t-0 first:pt-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-2 text-left text-xs font-semibold text-slate-200 hover:text-white cursor-pointer py-0.5 bg-transparent border-0"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="truncate">{title}</span>
          {badgeCount > 0 ? (
            <span className="px-1.5 py-0.2 rounded-full bg-blue-500/20 border border-blue-500/40 text-blue-300 text-[10px] tabular-nums">
              {badgeCount}
            </span>
          ) : null}
        </span>
        {open ? (
          <Icons.ChevronUp size={14} className="text-slate-400 shrink-0" />
        ) : (
          <Icons.ChevronDown size={14} className="text-slate-400 shrink-0" />
        )}
      </button>
      {open ? <div className="mt-2.5 space-y-2">{children}</div> : null}
    </div>
  );
}

export interface ContentFilterSidebarProps {
  facets: ContentFacetsResponse;
  facetsLoading: boolean;
  provider: ContentProviderId;
  contentType: ContentType;
  filterLocked: boolean;
  hasServerMeta: boolean;
  effectiveServerLoader: string;
  effectiveServerMc: string;
  selectedLoaders: string[];
  selectedGameVersions: string[];
  showSnapshots: boolean;
  includedCategories: string[];
  excludedCategories: string[];
  categoryMode: ContentCategoryFilterMode;
  environment: ContentEnvironmentFilter;
  updatedWithinDays: number;
  minDownloads: number;
  openSourceOnly: boolean;
  license: string;
  authorFilter: string;
  installFilter: InstallStatusFilter;
  desktopVisible: boolean;
  mobileOpen: boolean;
  activeFilterCount: number;
  totalHits: number;
  onCloseMobile: () => void;
  onToggleLock: () => void;
  onRelockServer: () => void;
  onToggleLoader: (loader: string) => void;
  onToggleGameVersion: (version: string) => void;
  onToggleShowSnapshots: (show: boolean) => void;
  onCycleCategory: (cat: string) => void;
  onSetCategoryState: (cat: string, target: 'include' | 'exclude' | 'clear') => void;
  onChangeCategoryMode: (mode: ContentCategoryFilterMode) => void;
  onChangeEnvironment: (env: ContentEnvironmentFilter) => void;
  onChangeUpdatedWithinDays: (days: number) => void;
  onChangeMinDownloads: (min: number) => void;
  onToggleOpenSourceOnly: (only: boolean) => void;
  onChangeLicense: (lic: string) => void;
  onChangeAuthorFilter: (author: string) => void;
  onChangeInstallFilter: (status: InstallStatusFilter) => void;
  onResetAll: () => void;
}

export function ContentFilterSidebar(props: ContentFilterSidebarProps) {
  const {
    facets,
    facetsLoading,
    contentType,
    filterLocked,
    hasServerMeta,
    effectiveServerLoader,
    effectiveServerMc,
    selectedLoaders,
    selectedGameVersions,
    showSnapshots,
    includedCategories,
    excludedCategories,
    categoryMode,
    environment,
    updatedWithinDays,
    minDownloads,
    openSourceOnly,
    license,
    authorFilter,
    installFilter,
    desktopVisible,
    mobileOpen,
    activeFilterCount,
    totalHits,
    onCloseMobile,
    onToggleLock,
    onRelockServer,
    onToggleLoader,
    onToggleGameVersion,
    onToggleShowSnapshots,
    onCycleCategory,
    onSetCategoryState,
    onChangeCategoryMode,
    onChangeEnvironment,
    onChangeUpdatedWithinDays,
    onChangeMinDownloads,
    onToggleOpenSourceOnly,
    onChangeLicense,
    onChangeAuthorFilter,
    onChangeInstallFilter,
    onResetAll,
  } = props;

  const [versionSearch, setVersionSearch] = useState('');

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const visibleGameVersions = useMemo(() => {
    const search = versionSearch.trim().toLowerCase();
    const list = facets.gameVersions.filter((gv) => {
      if (!showSnapshots && gv.type !== 'release') return false;
      if (search && !gv.version.toLowerCase().includes(search)) return false;
      return true;
    });
    return search ? list.slice(0, 60) : list.slice(0, 40);
  }, [facets.gameVersions, showSnapshots, versionSearch]);

  const supportsLoaders =
    contentType !== 'datapack' &&
    contentType !== 'resourcepack' &&
    facets.loaders.length > 0;
  const supportsEnv =
    contentType !== 'datapack' && contentType !== 'resourcepack';

  const activeLoadersSet = useMemo(() => {
    if (filterLocked && effectiveServerLoader) {
      return new Set([effectiveServerLoader.toLowerCase()]);
    }
    return new Set(selectedLoaders.map((l) => l.toLowerCase()));
  }, [filterLocked, effectiveServerLoader, selectedLoaders]);

  const activeVersionsSet = useMemo(() => {
    if (filterLocked && effectiveServerMc) {
      return new Set([effectiveServerMc]);
    }
    return new Set(selectedGameVersions);
  }, [filterLocked, effectiveServerMc, selectedGameVersions]);

  const includeSet = useMemo(
    () => new Set(includedCategories.map((c) => c.toLowerCase())),
    [includedCategories],
  );
  const excludeSet = useMemo(
    () => new Set(excludedCategories.map((c) => c.toLowerCase())),
    [excludedCategories],
  );

  const categoryEntries = useMemo(
    () =>
      Object.entries(facets.categoriesByHeader || {}).filter(
        ([, items]) => Array.isArray(items) && items.length > 0,
      ),
    [facets.categoriesByHeader],
  );

  const sidebarBody = (
    <div className="space-y-3.5 text-xs">
      {/* Header inside Sidebar */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Icons.SlidersHorizontal size={14} className="text-blue-400" />
          <span>ตัวกรองละเอียด</span>
          {activeFilterCount > 0 ? (
            <span className="px-1.5 py-0.2 rounded-full bg-blue-600/25 border border-blue-500/40 text-blue-200 text-[10px] tabular-nums">
              {activeFilterCount}
            </span>
          ) : null}
        </div>
        {activeFilterCount > 0 ? (
          <button
            type="button"
            onClick={onResetAll}
            className="text-[11px] text-sky-400 hover:text-sky-300 bg-transparent border-0 p-0 cursor-pointer"
          >
            ล้างตัวกรอง
          </button>
        ) : null}
      </div>

      {/* 1. Server Compatibility Auto-Sync */}
      <FilterAccordionSection title="ความเข้ากันได้กับเซิร์ฟเวอร์" defaultOpen>
        {hasServerMeta ? (
          <div className="rounded-lg border border-slate-800 bg-[#0b0f15] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">โปรไฟล์ .panel-meta.json</span>
              <span
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
                  filterLocked
                    ? 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                {filterLocked ? 'ล็อกตรงเซิร์ฟเวอร์' : 'ปรับแต่งเอง'}
              </span>
            </div>
            <div className="text-xs font-medium text-slate-200 mono">
              {effectiveServerLoader || '-'} • MC {effectiveServerMc || 'ทุกเวอร์ชัน'}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={onToggleLock}
                className="btn btn-secondary btn-xs"
              >
                {filterLocked ? <Icons.Unlock size={12} /> : <Icons.Lock size={12} />}
                <span>{filterLocked ? 'ปลดล็อกเพื่อเลือกเอง' : 'ล็อกตามเซิร์ฟเวอร์'}</span>
              </button>
              {!filterLocked ? (
                <button
                  type="button"
                  onClick={onRelockServer}
                  className="btn btn-secondary btn-xs"
                >
                  กลับไปใช้ค่าเซิร์ฟเวอร์
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-amber-300/90 m-0 leading-relaxed">
            เซิร์ฟเวอร์นี้ไม่มี .panel-meta.json สามารถเลือก Loader และ MC Version ด้านล่างได้อิสระ
          </p>
        )}
      </FilterAccordionSection>

      {/* 2. Minecraft Versions (Multi-Select) */}
      <FilterAccordionSection
        title="เวอร์ชัน Minecraft"
        badgeCount={activeVersionsSet.size}
        defaultOpen
      >
        <input
          type="search"
          value={versionSearch}
          onChange={(e) => setVersionSearch(e.target.value)}
          placeholder="ค้นหาเวอร์ชัน เช่น 1.21..."
          aria-label="ค้นหาเวอร์ชัน Minecraft ในตัวกรอง"
          className="input mono text-xs min-h-[34px] py-1"
        />
        <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer py-0.5">
          <input
            type="checkbox"
            checked={showSnapshots}
            onChange={(e) => onToggleShowSnapshots(e.target.checked)}
            className="w-3.5 h-3.5 accent-blue-500"
          />
          <span>แสดง Snapshot / Pre-release</span>
        </label>

        <div className="max-h-44 overflow-y-auto pr-1 space-y-1">
          {visibleGameVersions.length === 0 ? (
            <div className="text-[11px] text-slate-500 py-2 text-center">
              {facetsLoading ? 'กำลังโหลดเวอร์ชัน...' : 'ไม่พบเวอร์ชันที่ค้นหา'}
            </div>
          ) : (
            visibleGameVersions.map((gv) => {
              const checked = activeVersionsSet.has(gv.version);
              const isServerMc =
                Boolean(effectiveServerMc) && gv.version === effectiveServerMc;
              return (
                <label
                  key={gv.version}
                  className={`flex items-center justify-between gap-2 px-2 py-1 rounded border cursor-pointer transition-colors ${
                    checked
                      ? 'bg-blue-500/15 border-blue-500/45 text-slate-100'
                      : 'border-transparent hover:bg-slate-800/60 text-slate-300'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggleGameVersion(gv.version)}
                      className="w-3.5 h-3.5 accent-blue-500 shrink-0"
                    />
                    <span className="mono text-xs truncate">{gv.version}</span>
                    {gv.type !== 'release' ? (
                      <span className="text-[9px] px-1 rounded bg-slate-800 text-amber-300 border border-slate-700">
                        {gv.type}
                      </span>
                    ) : null}
                  </span>
                  {isServerMc ? (
                    <span className="text-[10px] text-emerald-300 font-medium shrink-0">
                      ✓ เซิร์ฟเวอร์
                    </span>
                  ) : null}
                </label>
              );
            })
          )}
        </div>
      </FilterAccordionSection>

      {/* 3. Loaders (Multi-Select) */}
      {supportsLoaders ? (
        <FilterAccordionSection
          title="Loaders (เลือกได้หลายตัว)"
          badgeCount={activeLoadersSet.size}
          defaultOpen
        >
          <div className="flex flex-wrap gap-1.5">
            {facets.loaders.map((ld) => {
              const clean = ld.toLowerCase();
              const active = activeLoadersSet.has(clean);
              const isServerLd =
                Boolean(effectiveServerLoader) &&
                effectiveServerLoader.toLowerCase() === clean;
              return (
                <button
                  key={ld}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleLoader(clean)}
                  className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border cursor-pointer transition-colors ${
                    active
                      ? 'bg-blue-600/25 border-blue-400 text-white'
                      : `${getLoaderBadgeClass(clean)} opacity-85 hover:opacity-100`
                  }`}
                  title={isServerLd ? 'Loader ของเซิร์ฟเวอร์ปัจจุบัน' : undefined}
                >
                  {active ? <Icons.Check size={11} /> : null}
                  <span>{formatLoaderLabel(clean)}</span>
                  {isServerLd ? <span className="text-emerald-300">•</span> : null}
                </button>
              );
            })}
          </div>
        </FilterAccordionSection>
      ) : null}

      {/* 4. Environment */}
      {supportsEnv ? (
        <FilterAccordionSection
          title="ฝั่งการทำงาน (Environment)"
          badgeCount={environment !== 'all' ? 1 : 0}
          defaultOpen
        >
          <div className="space-y-1">
            {ENVIRONMENT_FILTER_OPTIONS.map((opt) => {
              const selected = environment === opt.id;
              return (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2 px-2 py-1.5 rounded border cursor-pointer transition-colors ${
                    selected
                      ? 'bg-blue-500/15 border-blue-500/45 text-slate-100'
                      : 'border-transparent hover:bg-slate-800/60 text-slate-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="content-env-filter"
                    checked={selected}
                    onChange={() => onChangeEnvironment(opt.id)}
                    className="mt-0.5 accent-blue-500 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs leading-tight">{opt.label}</div>
                    {opt.hint ? (
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {opt.hint}
                      </div>
                    ) : null}
                  </div>
                </label>
              );
            })}
          </div>
        </FilterAccordionSection>
      ) : null}

      {/* 5. Categories & Exclude (Tri-State + AND/OR) */}
      <FilterAccordionSection
        title="หมวดหมู่ & ตัดหมวดหมู่"
        badgeCount={includedCategories.length + excludedCategories.length}
        defaultOpen
      >
        <div
          className="grid grid-cols-2 rounded-md border border-slate-700/80 bg-[#0b0f15] p-0.5 text-[11px]"
          role="group"
          aria-label="โหมดรวมหมวดหมู่"
        >
          <button
            type="button"
            aria-pressed={categoryMode === 'and'}
            onClick={() => onChangeCategoryMode('and')}
            className={`px-2 py-1 rounded text-center cursor-pointer transition-colors ${
              categoryMode === 'and'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ตรงทุกหมวด (AND)
          </button>
          <button
            type="button"
            aria-pressed={categoryMode === 'or'}
            onClick={() => onChangeCategoryMode('or')}
            className={`px-2 py-1 rounded text-center cursor-pointer transition-colors ${
              categoryMode === 'or'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            อย่างใดอย่างหนึ่ง (OR)
          </button>
        </div>

        <p className="text-[10px] text-slate-500 m-0 leading-snug">
          คลิกเพื่อรวม (+ ฟ้า) / คลิกซ้ำหรือกด − เพื่อตัดหมวดออก (− แดง)
        </p>

        <div className="max-h-60 overflow-y-auto pr-1 space-y-2.5">
          {categoryEntries.map(([header, catList]) => (
            <div key={header} className="space-y-1">
              {(categoryEntries.length > 1 || header !== 'categories') ? (
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-1 pt-0.5">
                  {formatFacetHeaderLabel(header)}
                </div>
              ) : null}
              <div className="space-y-1">
                {catList.map((cat) => {
                  const clean = cat.toLowerCase();
                  const isInc = includeSet.has(clean);
                  const isExc = excludeSet.has(clean);
                  return (
                    <div
                      key={`${header}-${clean}`}
                      className={`flex items-center justify-between gap-1 rounded border px-1.5 py-1 transition-colors ${
                        isInc
                          ? 'bg-blue-500/15 border-blue-500/50 text-blue-200'
                          : isExc
                            ? 'bg-red-500/15 border-red-500/50 text-red-200'
                            : 'border-slate-800/80 bg-[#0b0f15] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onCycleCategory(clean)}
                        className="flex-1 flex items-center gap-1.5 text-left min-w-0 bg-transparent border-0 p-0 cursor-pointer text-inherit"
                        title={
                          isInc
                            ? 'คลิกเพื่อเปลี่ยนเป็นตัดหมวดนี้ (−)'
                            : isExc
                              ? 'คลิกเพื่อยกเลิก'
                              : 'คลิกเพื่อรวมหมวดนี้ (+)'
                        }
                      >
                        <span className="w-3.5 flex items-center justify-center shrink-0">
                          {isInc ? (
                            <Icons.Plus size={12} className="text-blue-300" />
                          ) : isExc ? (
                            <Icons.Minus size={12} className="text-red-300" />
                          ) : (
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-600" />
                          )}
                        </span>
                        <span
                          className={`text-[11px] truncate ${
                            isExc ? 'line-through' : ''
                          }`}
                        >
                          {formatCategoryLabel(clean)}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onSetCategoryState(clean, isExc ? 'clear' : 'exclude')
                        }
                        aria-label={
                          isExc
                            ? `ยกเลิกตัดหมวด ${formatCategoryLabel(clean)}`
                            : `ตัดหมวด ${formatCategoryLabel(clean)} ออก`
                        }
                        title={isExc ? 'ยกเลิกตัดหมวดออก' : 'ตัดหมวดนี้ออก (−)'}
                        className={`p-1 rounded border text-[10px] shrink-0 cursor-pointer ${
                          isExc
                            ? 'border-red-400/60 bg-red-500/25 text-red-200'
                            : 'border-transparent text-slate-500 hover:text-red-300 hover:bg-red-500/10'
                        }`}
                      >
                        <Icons.Minus size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </FilterAccordionSection>

      {/* 6. Updated Within & Min Downloads */}
      <FilterAccordionSection
        title="ช่วงอัปเดต & ความนิยม"
        badgeCount={(updatedWithinDays > 0 ? 1 : 0) + (minDownloads > 0 ? 1 : 0)}
        defaultOpen={false}
      >
        <div className="space-y-2.5">
          <div>
            <label
              htmlFor="filter-updated-within"
              className="text-[11px] text-slate-400 block mb-1"
            >
              อัปเดตล่าสุดภายใน
            </label>
            <select
              id="filter-updated-within"
              className="input text-xs min-h-[34px] py-1"
              value={updatedWithinDays}
              onChange={(e) => onChangeUpdatedWithinDays(Number(e.target.value) || 0)}
            >
              {UPDATED_WITHIN_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-min-downloads"
              className="text-[11px] text-slate-400 block mb-1"
            >
              ยอดดาวน์โหลดขั้นต่ำ
            </label>
            <select
              id="filter-min-downloads"
              className="input text-xs min-h-[34px] py-1"
              value={minDownloads}
              onChange={(e) => onChangeMinDownloads(Number(e.target.value) || 0)}
            >
              {MIN_DOWNLOAD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </FilterAccordionSection>

      {/* 7. License, Author & Installed Status */}
      <FilterAccordionSection
        title="สัญญาอนุญาต, ผู้พัฒนา & สถานะ"
        badgeCount={
          (openSourceOnly ? 1 : 0) +
          (license ? 1 : 0) +
          (authorFilter.trim() ? 1 : 0) +
          (installFilter !== 'all' ? 1 : 0)
        }
        defaultOpen={false}
      >
        <div className="space-y-2.5">
          <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer py-0.5">
            <input
              type="checkbox"
              checked={openSourceOnly}
              onChange={(e) => onToggleOpenSourceOnly(e.target.checked)}
              className="w-3.5 h-3.5 accent-blue-500"
            />
            <span>เฉพาะ Open-Source</span>
          </label>

          <div>
            <label
              htmlFor="filter-license"
              className="text-[11px] text-slate-400 block mb-1"
            >
              License
            </label>
            <select
              id="filter-license"
              className="input text-xs min-h-[34px] py-1"
              value={license}
              onChange={(e) => onChangeLicense(e.target.value)}
            >
              {LICENSE_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-author"
              className="text-[11px] text-slate-400 block mb-1"
            >
              ชื่อผู้พัฒนา (Author)
            </label>
            <div className="relative">
              <input
                id="filter-author"
                type="text"
                className="input text-xs min-h-[34px] py-1 pr-7"
                placeholder="เช่น jellysquid3"
                value={authorFilter}
                onChange={(e) => onChangeAuthorFilter(e.target.value)}
              />
              {authorFilter ? (
                <button
                  type="button"
                  aria-label="ล้างชื่อผู้พัฒนา"
                  onClick={() => onChangeAuthorFilter('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white bg-transparent border-0 p-0.5 cursor-pointer"
                >
                  <Icons.X size={12} />
                </button>
              ) : null}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-400 mb-1">
              สถานะในเซิร์ฟเวอร์
            </div>
            <div
              className="grid grid-cols-3 rounded-md border border-slate-700/80 bg-[#0b0f15] p-0.5 text-[10px]"
              role="group"
              aria-label="กรองตามสถานะการติดตั้ง"
            >
              {(
                [
                  { id: 'all', label: 'ทั้งหมด' },
                  { id: 'not_installed', label: 'ยังไม่ลง' },
                  { id: 'installed', label: 'ติดตั้งแล้ว' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  aria-pressed={installFilter === st.id}
                  onClick={() => onChangeInstallFilter(st.id)}
                  className={`px-1.5 py-1 rounded text-center cursor-pointer transition-colors ${
                    installFilter === st.id
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </FilterAccordionSection>
    </div>
  );

  return (
    <>
      {/* Desktop Sticky Sidebar (>= 1024px) */}
      {desktopVisible ? (
        <aside
          aria-label="ตัวกรองเนื้อหาด้านข้าง"
          className="hidden lg:block w-72 shrink-0"
        >
          <div className="panel p-3.5 lg:sticky lg:top-4 max-h-[calc(100vh-2rem)] overflow-y-auto">
            {sidebarBody}
          </div>
        </aside>
      ) : null}

      {/* Mobile Slide-Over Filter Drawer (< 1024px) */}
      {mobileOpen ? (
        <div
          className="drawer-backdrop lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="ตัวกรองละเอียด"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseMobile();
          }}
        >
          <div className="drawer-panel max-w-sm">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 font-semibold text-sm text-slate-100">
                <Icons.SlidersHorizontal size={15} className="text-blue-400" />
                <span>ตัวกรองละเอียด</span>
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={onCloseMobile}
                aria-label="ปิดหน้าต่างตัวกรอง"
              >
                <Icons.X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3">{sidebarBody}</div>

            <div className="px-4 py-3 border-t border-slate-800 bg-[#0f141b] flex items-center justify-between gap-2 shrink-0">
              {activeFilterCount > 0 ? (
                <button
                  type="button"
                  onClick={onResetAll}
                  className="btn btn-secondary btn-sm"
                >
                  ล้างทั้งหมด
                </button>
              ) : (
                <span className="text-xs text-slate-400">พร้อมใช้งาน</span>
              )}
              <button
                type="button"
                onClick={onCloseMobile}
                className="btn btn-primary btn-sm"
              >
                ดูผลลัพธ์ ({totalHits.toLocaleString()})
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
