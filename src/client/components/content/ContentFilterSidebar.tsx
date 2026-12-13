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
  CONTENT_PAGE_LIMITS,
  ENVIRONMENT_FILTER_OPTIONS,
  LICENSE_FILTER_OPTIONS,
  MIN_DOWNLOAD_OPTIONS,
  UPDATED_WITHIN_OPTIONS,
  formatCategoryLabel,
  formatFacetHeaderLabel,
  formatLoaderLabel,
} from './content-utils.tsx';

export type InstallStatusFilter = 'all' | 'not_installed' | 'installed';

const INITIAL_VISIBLE_VERSIONS = 12;
const INITIAL_VISIBLE_CATEGORIES = 20;
const PRIMARY_LOADERS = new Set([
  'fabric',
  'forge',
  'neoforge',
  'quilt',
  'paper',
  'purpur',
  'spigot',
  'folia',
  'velocity',
]);

const SHORT_UPDATED_LABELS: Record<number, string> = {
  0: 'ทั้งหมด',
  7: '7 วัน',
  30: '30 วัน',
  90: '90 วัน',
  365: '1 ปี',
};

function FilterSection({
  icon,
  title,
  badgeCount = 0,
  defaultOpen = true,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  badgeCount?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="border-t border-[var(--border-subtle)] pt-4 first:border-t-0 first:pt-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-2 text-left py-1 bg-transparent border-0 cursor-pointer group"
      >
        <span className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--text-muted)] group-hover:text-[var(--accent-light)] transition-colors">
            {icon}
          </span>
          <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
            {title}
          </span>
          {badgeCount > 0 ? (
            <span className="px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-light)] text-[10px] font-semibold leading-none tabular-nums">
              {badgeCount}
            </span>
          ) : null}
        </span>
        <Icons.ChevronDown
          size={15}
          className={`text-[var(--text-muted)] group-hover:text-[var(--text-primary)] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
      {open ? <div className="mt-3 space-y-2.5">{children}</div> : null}
    </section>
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
  pageLimit: number;
  open: boolean;
  activeFilterCount: number;
  totalHits: number;
  onClose: () => void;
  onToggleLock: () => void;
  onRelockServer: () => void;
  onToggleLoader: (loader: string) => void;
  onToggleGameVersion: (version: string) => void;
  onToggleShowSnapshots: (show: boolean) => void;
  onCycleCategory: (cat: string) => void;
  onSetCategoryState: (
    cat: string,
    target: 'include' | 'exclude' | 'clear',
  ) => void;
  onChangeCategoryMode: (mode: ContentCategoryFilterMode) => void;
  onChangeEnvironment: (env: ContentEnvironmentFilter) => void;
  onChangeUpdatedWithinDays: (days: number) => void;
  onChangeMinDownloads: (min: number) => void;
  onToggleOpenSourceOnly: (only: boolean) => void;
  onChangeLicense: (lic: string) => void;
  onChangeAuthorFilter: (author: string) => void;
  onChangeInstallFilter: (status: InstallStatusFilter) => void;
  onChangePageLimit: (limit: number) => void;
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
    pageLimit,
    open,
    activeFilterCount,
    totalHits,
    onClose,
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
    onChangePageLimit,
    onResetAll,
  } = props;

  const [versionSearch, setVersionSearch] = useState('');
  const [showAllVersions, setShowAllVersions] = useState(false);
  const [showAllLoaders, setShowAllLoaders] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [showAllCategories, setShowAllCategories] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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

  const filteredGameVersions = useMemo(() => {
    const search = versionSearch.trim().toLowerCase();
    const list = facets.gameVersions.filter((gv) => {
      if (!showSnapshots && gv.type !== 'release') return false;
      if (search && !gv.version.toLowerCase().includes(search)) return false;
      return true;
    });
    return search ? list.slice(0, 60) : list.slice(0, 48);
  }, [facets.gameVersions, showSnapshots, versionSearch]);

  const displayedGameVersions = useMemo(() => {
    if (versionSearch.trim() || showAllVersions) {
      return filteredGameVersions;
    }
    const pinned = filteredGameVersions.filter(
      (v) =>
        activeVersionsSet.has(v.version) ||
        (Boolean(effectiveServerMc) && v.version === effectiveServerMc),
    );
    const pinnedSet = new Set(pinned.map((v) => v.version));
    const restCount = Math.max(0, INITIAL_VISIBLE_VERSIONS - pinned.length);
    const rest = filteredGameVersions
      .filter((v) => !pinnedSet.has(v.version))
      .slice(0, restCount);
    return [...pinned, ...rest];
  }, [
    filteredGameVersions,
    versionSearch,
    showAllVersions,
    activeVersionsSet,
    effectiveServerMc,
  ]);

  const { displayedLoaders, hiddenLoaderCount } = useMemo(() => {
    if (showAllLoaders || facets.loaders.length <= 10) {
      return { displayedLoaders: facets.loaders, hiddenLoaderCount: 0 };
    }
    const serverLd = effectiveServerLoader.toLowerCase();
    const primary = facets.loaders.filter((ld) => {
      const clean = ld.toLowerCase();
      return (
        PRIMARY_LOADERS.has(clean) ||
        activeLoadersSet.has(clean) ||
        (Boolean(serverLd) && clean === serverLd)
      );
    });
    if (primary.length === 0 || primary.length >= facets.loaders.length - 1) {
      return { displayedLoaders: facets.loaders, hiddenLoaderCount: 0 };
    }
    return {
      displayedLoaders: primary,
      hiddenLoaderCount: facets.loaders.length - primary.length,
    };
  }, [facets.loaders, showAllLoaders, effectiveServerLoader, activeLoadersSet]);

  const orderedEnvironmentOptions = useMemo(() => {
    const featured = ENVIRONMENT_FILTER_OPTIONS.filter((o) => o.id === 'server');
    const rest = ENVIRONMENT_FILTER_OPTIONS.filter((o) => o.id !== 'server');
    return [...featured, ...rest];
  }, []);

  const categoryEntries = useMemo(() => {
    const q = categorySearch.trim().toLowerCase();
    return Object.entries(facets.categoriesByHeader || {})
      .map(([header, items]) => {
        const list = Array.isArray(items) ? items : [];
        if (!q) return [header, list] as const;
        const matched = list.filter((cat) => {
          const clean = cat.toLowerCase();
          return (
            clean.includes(q) ||
            formatCategoryLabel(clean).toLowerCase().includes(q)
          );
        });
        return [header, matched] as const;
      })
      .filter(([, items]) => items.length > 0);
  }, [facets.categoriesByHeader, categorySearch]);

  const totalCategoryCount = useMemo(
    () => categoryEntries.reduce((sum, [, items]) => sum + items.length, 0),
    [categoryEntries],
  );

  if (!open) return null;

  const isPopularityActive = updatedWithinDays > 0 || minDownloads > 0;
  const isAdvancedActive =
    openSourceOnly || Boolean(license) || Boolean(authorFilter.trim());
  const isDisplayActive = installFilter !== 'all' || pageLimit !== 18;

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="ตัวกรองละเอียด"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel max-w-[440px] bg-[var(--bg-secondary)]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-default)] bg-[var(--bg-sidebar)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-light)] flex items-center justify-center shrink-0">
              <Icons.SlidersHorizontal size={15} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)] m-0 truncate">
                  ตัวกรองละเอียด
                </h2>
                {activeFilterCount > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-[var(--accent-primary)] text-white text-[10px] font-semibold leading-none tabular-nums">
                    {activeFilterCount}
                  </span>
                ) : null}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] m-0 tabular-nums">
                พบ {totalHits.toLocaleString()} รายการที่ตรงเงื่อนไข
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="ปิดหน้าต่างตัวกรอง"
          >
            <Icons.X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Server Compatibility Strip */}
          {hasServerMeta ? (
            <div
              className={`rounded-xl border px-3.5 py-3 transition-colors ${
                filterLocked
                  ? 'bg-[var(--accent-soft)]/55 border-[var(--accent-soft-border)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-default)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                      filterLocked
                        ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-light)]'
                        : 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-muted)]'
                    }`}
                  >
                    {filterLocked ? (
                      <Icons.Lock size={13} />
                    ) : (
                      <Icons.Unlock size={13} />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {filterLocked ? 'ล็อกตรงกับเซิร์ฟนี้' : 'กำลังเลือกเวอร์ชันเอง'}
                    </div>
                    <div className="text-xs font-semibold text-[var(--text-primary)] mono truncate">
                      {effectiveServerLoader
                        ? formatLoaderLabel(effectiveServerLoader)
                        : 'Any'}{' '}
                      • MC {effectiveServerMc || 'ทุกเวอร์ชัน'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!filterLocked ? (
                    <button
                      type="button"
                      onClick={onRelockServer}
                      className="btn btn-primary btn-xs"
                    >
                      ใช้ค่าเซิร์ฟ
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onToggleLock}
                      className="btn btn-secondary btn-xs"
                    >
                      ปลดล็อก
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 flex items-center gap-2 text-xs text-amber-200">
              <Icons.Info size={14} className="shrink-0" />
              <span>เลือก Loader และเวอร์ชัน Minecraft ด้านล่างเอง</span>
            </div>
          )}

          {/* 1. Minecraft Versions */}
          <FilterSection
            icon={<Icons.Layers size={14} />}
            title="เวอร์ชัน Minecraft"
            badgeCount={activeVersionsSet.size}
            defaultOpen
          >
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Icons.Search
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                />
                <input
                  type="search"
                  value={versionSearch}
                  onChange={(e) => setVersionSearch(e.target.value)}
                  placeholder="ค้นหา เช่น 1.21.1"
                  aria-label="ค้นหาเวอร์ชัน Minecraft ในตัวกรอง"
                  className="input mono text-xs min-h-[34px] py-1 pl-8 pr-7"
                />
                {versionSearch ? (
                  <button
                    type="button"
                    aria-label="ล้างคำค้นหาเวอร์ชัน"
                    onClick={() => setVersionSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white bg-transparent border-0 p-0.5 cursor-pointer"
                  >
                    <Icons.X size={12} />
                  </button>
                ) : null}
              </div>

              <button
                type="button"
                aria-pressed={showSnapshots}
                onClick={() => onToggleShowSnapshots(!showSnapshots)}
                className={`px-2.5 min-h-[34px] rounded-lg border text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  showSnapshots
                    ? 'bg-amber-500/15 border-amber-500/45 text-amber-200'
                    : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                }`}
              >
                Snapshot
              </button>
            </div>

            {displayedGameVersions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] py-4 text-center text-xs text-[var(--text-muted)]">
                {facetsLoading ? 'กำลังโหลดเวอร์ชัน...' : 'ไม่พบเวอร์ชันที่ค้นหา'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                  {displayedGameVersions.map((gv) => {
                    const checked = activeVersionsSet.has(gv.version);
                    const isServerMc =
                      Boolean(effectiveServerMc) &&
                      gv.version === effectiveServerMc;
                    return (
                      <button
                        key={gv.version}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => onToggleGameVersion(gv.version)}
                        title={
                          isServerMc
                            ? `เวอร์ชันของเซิร์ฟนี้ (${gv.version})`
                            : gv.version
                        }
                        className={`relative flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-xs mono cursor-pointer transition-all ${
                          checked
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white font-semibold'
                            : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        <span className="truncate">{gv.version}</span>
                        {isServerMc ? (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {!versionSearch.trim() &&
                filteredGameVersions.length > INITIAL_VISIBLE_VERSIONS ? (
                  <button
                    type="button"
                    onClick={() => setShowAllVersions((v) => !v)}
                    className="w-full py-1.5 rounded-lg border border-[var(--border-subtle)] bg-transparent hover:bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  >
                    {showAllVersions
                      ? 'ย่อรายการเวอร์ชัน'
                      : `ดูเวอร์ชันทั้งหมด (${filteredGameVersions.length})`}
                  </button>
                ) : null}
              </>
            )}
          </FilterSection>

          {/* 2. Loaders */}
          {supportsLoaders ? (
            <FilterSection
              icon={<Icons.Puzzle size={14} />}
              title="Loader"
              badgeCount={activeLoadersSet.size}
              defaultOpen
            >
              <div className="flex flex-wrap gap-1.5">
                {displayedLoaders.map((ld) => {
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
                      title={
                        isServerLd ? 'Loader ของเซิร์ฟเวอร์ปัจจุบัน' : undefined
                      }
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-all ${
                        active
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white'
                          : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      {active ? (
                        <Icons.Check
                          size={12}
                          className="text-[var(--accent-light)]"
                        />
                      ) : null}
                      <span>{formatLoaderLabel(clean)}</span>
                      {isServerLd ? (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-emerald-400"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
                {hiddenLoaderCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowAllLoaders(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-dashed border-[var(--border-default)] bg-transparent text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                  >
                    <Icons.Plus size={11} />
                    <span>อื่นๆ ({hiddenLoaderCount})</span>
                  </button>
                ) : showAllLoaders && facets.loaders.length > 10 ? (
                  <button
                    type="button"
                    onClick={() => setShowAllLoaders(false)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-dashed border-[var(--border-default)] bg-transparent text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                  >
                    <span>ย่อ</span>
                  </button>
                ) : null}
              </div>
            </FilterSection>
          ) : null}

          {/* 3. Environment */}
          {supportsEnv ? (
            <FilterSection
              icon={<Icons.Server size={14} />}
              title="ฝั่งการทำงาน"
              badgeCount={environment !== 'all' ? 1 : 0}
              defaultOpen
            >
              <div
                className="grid grid-cols-2 gap-1.5"
                role="radiogroup"
                aria-label="ฝั่งการทำงานของม็อด"
              >
                {orderedEnvironmentOptions.map((opt) => {
                  const selected = environment === opt.id;
                  const fullSpan = opt.id === 'server';
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onChangeEnvironment(opt.id)}
                      className={`text-left px-3 py-2 rounded-lg border cursor-pointer transition-all ${
                        fullSpan ? 'col-span-2' : ''
                      } ${
                        selected
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white'
                          : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">
                          {opt.label}
                        </span>
                        {selected ? (
                          <Icons.Check
                            size={13}
                            className="text-[var(--accent-light)] shrink-0"
                          />
                        ) : null}
                      </div>
                      {opt.hint && fullSpan ? (
                        <div
                          className={`text-[11px] mt-0.5 ${
                            selected
                              ? 'text-blue-200/80'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {opt.hint}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </FilterSection>
          ) : null}

          {/* 4. Categories (Tri-State Chips + AND/OR) */}
          <FilterSection
            icon={<Icons.LayoutGrid size={14} />}
            title="หมวดหมู่"
            badgeCount={includedCategories.length + excludedCategories.length}
            defaultOpen
          >
            <div className="flex flex-col gap-2">
              <div
                className="grid grid-cols-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5 text-[11px]"
                role="group"
                aria-label="โหมดรวมหมวดหมู่"
              >
                <button
                  type="button"
                  aria-pressed={categoryMode === 'and'}
                  onClick={() => onChangeCategoryMode('and')}
                  className={`px-2 py-1.5 rounded-md text-center cursor-pointer transition-colors ${
                    categoryMode === 'and'
                      ? 'bg-[var(--accent-primary)] text-white font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  ตรงทุกหมวด (AND)
                </button>
                <button
                  type="button"
                  aria-pressed={categoryMode === 'or'}
                  onClick={() => onChangeCategoryMode('or')}
                  className={`px-2 py-1.5 rounded-md text-center cursor-pointer transition-colors ${
                    categoryMode === 'or'
                      ? 'bg-[var(--accent-primary)] text-white font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  อย่างใดอย่างหนึ่ง (OR)
                </button>
              </div>

              {totalCategoryCount > 10 || categorySearch ? (
                <div className="relative">
                  <Icons.Search
                    size={13}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                  />
                  <input
                    type="search"
                    value={categorySearch}
                    onChange={(e) => setCategorySearch(e.target.value)}
                    placeholder="ค้นหาหมวดหมู่..."
                    aria-label="ค้นหาหมวดหมู่"
                    className="input text-xs min-h-[34px] py-1 pl-8 pr-7"
                  />
                  {categorySearch ? (
                    <button
                      type="button"
                      aria-label="ล้างคำค้นหาหมวดหมู่"
                      onClick={() => setCategorySearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white bg-transparent border-0 p-0.5 cursor-pointer"
                    >
                      <Icons.X size={12} />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {categoryEntries.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] py-3 text-center text-xs text-[var(--text-muted)]">
                ไม่พบหมวดหมู่ที่ค้นหา
              </div>
            ) : (
              <div className="space-y-3">
                {categoryEntries.map(([header, catList]) => {
                  const shouldSlice =
                    !categorySearch.trim() &&
                    !showAllCategories &&
                    categoryEntries.length === 1 &&
                    catList.length > INITIAL_VISIBLE_CATEGORIES + 3;
                  const visibleList = shouldSlice
                    ? [
                        ...catList.filter((c) => {
                          const cl = c.toLowerCase();
                          return includeSet.has(cl) || excludeSet.has(cl);
                        }),
                        ...catList
                          .filter((c) => {
                            const cl = c.toLowerCase();
                            return !includeSet.has(cl) && !excludeSet.has(cl);
                          })
                          .slice(0, INITIAL_VISIBLE_CATEGORIES),
                      ]
                    : catList;

                  return (
                    <div key={header} className="space-y-1.5">
                      {categoryEntries.length > 1 || header !== 'categories' ? (
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">
                          {formatFacetHeaderLabel(header)}
                        </div>
                      ) : null}
                      <div className="flex flex-wrap gap-1.5">
                        {visibleList.map((cat) => {
                          const clean = cat.toLowerCase();
                          const isInc = includeSet.has(clean);
                          const isExc = excludeSet.has(clean);
                          const label = formatCategoryLabel(clean);
                          return (
                            <div
                              key={`${header}-${clean}`}
                              className={`inline-flex items-center rounded-lg border transition-all ${
                                isInc
                                  ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-blue-100'
                                  : isExc
                                    ? 'bg-red-500/15 border-red-500/50 text-red-200'
                                    : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => onCycleCategory(clean)}
                                title={
                                  isInc
                                    ? 'คลิกเพื่อเปลี่ยนเป็นตัดหมวดนี้ (−)'
                                    : isExc
                                      ? 'คลิกเพื่อยกเลิก'
                                      : 'คลิกเพื่อรวมหมวดนี้ (+)'
                                }
                                className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 text-[11px] font-medium bg-transparent border-0 text-inherit cursor-pointer"
                              >
                                {isInc ? (
                                  <Icons.Plus
                                    size={11}
                                    className="text-[var(--accent-light)]"
                                  />
                                ) : isExc ? (
                                  <Icons.Minus
                                    size={11}
                                    className="text-red-300"
                                  />
                                ) : null}
                                <span className={isExc ? 'line-through' : ''}>
                                  {label}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onSetCategoryState(
                                    clean,
                                    isExc ? 'clear' : 'exclude',
                                  )
                                }
                                aria-label={
                                  isExc
                                    ? `ยกเลิกตัดหมวด ${label}`
                                    : `ตัดหมวด ${label} ออก`
                                }
                                title={
                                  isExc ? 'ยกเลิกตัดหมวดออก' : 'ตัดหมวดนี้ออก'
                                }
                                className={`pr-2 pl-1 py-1.5 bg-transparent border-0 cursor-pointer transition-colors ${
                                  isExc
                                    ? 'text-red-300 hover:text-white'
                                    : 'text-[var(--text-muted)] hover:text-red-300'
                                }`}
                              >
                                <Icons.Minus size={10} />
                              </button>
                            </div>
                          );
                        })}
                      </div>

                      {!categorySearch.trim() &&
                      categoryEntries.length === 1 &&
                      catList.length > INITIAL_VISIBLE_CATEGORIES + 3 ? (
                        <button
                          type="button"
                          onClick={() => setShowAllCategories((v) => !v)}
                          className="w-full mt-1 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-transparent hover:bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          {showAllCategories
                            ? 'ย่อหมวดหมู่'
                            : `ดูหมวดหมู่ทั้งหมด (${catList.length})`}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            <p className="text-[11px] text-[var(--text-muted)] m-0">
              คลิกชื่อเพื่อรวม (+) · คลิกซ้ำหรือกด − เพื่อตัดหมวดออก
            </p>
          </FilterSection>

          {/* 5. Updated Within & Min Downloads */}
          <FilterSection
            icon={<Icons.Clock size={14} />}
            title="ช่วงอัปเดต & ความนิยม"
            badgeCount={
              (updatedWithinDays > 0 ? 1 : 0) + (minDownloads > 0 ? 1 : 0)
            }
            defaultOpen={isPopularityActive}
          >
            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
                  อัปเดตล่าสุดภายใน
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {UPDATED_WITHIN_OPTIONS.map((opt) => {
                    const active = updatedWithinDays === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChangeUpdatedWithinDays(opt.value)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white'
                            : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {SHORT_UPDATED_LABELS[opt.value] ?? opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
                  ยอดดาวน์โหลดขั้นต่ำ
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {MIN_DOWNLOAD_OPTIONS.map((opt) => {
                    const active = minDownloads === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChangeMinDownloads(opt.value)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white'
                            : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </FilterSection>

          {/* 6. Status & Display */}
          <FilterSection
            icon={<Icons.PackageBox size={14} />}
            title="สถานะในเซิร์ฟ & จำนวนต่อหน้า"
            badgeCount={installFilter !== 'all' ? 1 : 0}
            defaultOpen={isDisplayActive}
          >
            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
                  สถานะการติดตั้ง
                </div>
                <div
                  className="grid grid-cols-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5 text-xs"
                  role="group"
                  aria-label="กรองตามสถานะการติดตั้ง"
                >
                  {(
                    [
                      { id: 'all', label: 'ทั้งหมด' },
                      { id: 'not_installed', label: 'ยังไม่ลง' },
                      { id: 'installed', label: 'ลงแล้ว' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-pressed={installFilter === st.id}
                      onClick={() => onChangeInstallFilter(st.id)}
                      className={`px-2 py-1.5 rounded-md text-center cursor-pointer transition-colors ${
                        installFilter === st.id
                          ? 'bg-[var(--accent-primary)] text-white font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
                  จำนวนแสดงต่อหน้า
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {CONTENT_PAGE_LIMITS.map((sz) => {
                    const active = pageLimit === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChangePageLimit(sz)}
                        className={`py-1.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-white'
                            : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {sz}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </FilterSection>

          {/* 7. License & Author */}
          <FilterSection
            icon={<Icons.Shield size={14} />}
            title="สัญญาอนุญาต & ผู้พัฒนา"
            badgeCount={
              (openSourceOnly ? 1 : 0) +
              (license ? 1 : 0) +
              (authorFilter.trim() ? 1 : 0)
            }
            defaultOpen={isAdvancedActive}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    เฉพาะ Open-Source
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    แสดงเฉพาะโปรเจกต์ที่เปิดซอร์สโค้ด
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={openSourceOnly}
                  aria-label="เฉพาะ Open-Source"
                  onClick={() => onToggleOpenSourceOnly(!openSourceOnly)}
                  className={`content-toggle shrink-0 ${
                    openSourceOnly ? 'is-on' : ''
                  }`}
                >
                  <span className="content-toggle-thumb" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="filter-license"
                    className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1"
                  >
                    License
                  </label>
                  <select
                    id="filter-license"
                    className="input text-xs min-h-[36px] py-1"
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
                    className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1"
                  >
                    ผู้พัฒนา (Author)
                  </label>
                  <div className="relative">
                    <input
                      id="filter-author"
                      type="text"
                      className="input text-xs min-h-[36px] py-1 pr-7"
                      placeholder="เช่น jellysquid3"
                      value={authorFilter}
                      onChange={(e) => onChangeAuthorFilter(e.target.value)}
                    />
                    {authorFilter ? (
                      <button
                        type="button"
                        aria-label="ล้างชื่อผู้พัฒนา"
                        onClick={() => onChangeAuthorFilter('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white bg-transparent border-0 p-0.5 cursor-pointer"
                      >
                        <Icons.X size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </FilterSection>
        </div>

        {/* Sticky Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--border-default)] bg-[var(--bg-sidebar)] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={activeFilterCount === 0}
            onClick={onResetAll}
            className="btn btn-secondary btn-sm disabled:opacity-40"
          >
            <Icons.RotateCcw size={13} />
            <span>ล้างทั้งหมด</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-primary btn-sm flex-1 justify-center tabular-nums"
          >
            ดูผลลัพธ์ ({totalHits.toLocaleString()})
          </button>
        </div>
      </div>
    </div>
  );
}
