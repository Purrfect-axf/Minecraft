import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ContentCategoryFilterMode,
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentProjectDetail,
  ContentProviderId,
  ContentSearchHit,
  ContentSortOption,
  ContentType,
  ContentVersionItem,
  JobProgress,
  ServerSummary,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { sanitizeSafeUrl } from '../../lib/safe-markdown.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';
import {
  CONTENT_PAGE_LIMITS,
  CONTENT_SORT_OPTIONS,
  CONTENT_TYPES,
  ContentIcon,
  ENVIRONMENT_FILTER_OPTIONS,
  MIN_DOWNLOAD_OPTIONS,
  UPDATED_WITHIN_OPTIONS,
  formatCategoryLabel,
  formatCompactNumber,
  formatGameVersionRange,
  formatLoaderLabel,
  formatRelativeOrDate,
  getDefaultFacetsForType,
  getEnvironmentBadge,
  getLoaderBadgeClass,
  getSmartDefaultContentType,
  getTypeMismatchNotice,
} from './content-utils.tsx';
import {
  ContentDetailDrawer,
  type DrawerInitialAction,
} from './ContentDetailDrawer.tsx';
import {
  ContentFilterSidebar,
  type InstallStatusFilter,
} from './ContentFilterSidebar.tsx';
import {
  type DependencyConfirmState,
  DependencyInstallModal,
} from './DependencyInstallModal.tsx';

export function ContentBrowseView({
  serverName,
  serverSummary,
  serverMeta,
  metaLoaded,
  installedProjectIds,
  existingServerNames,
  ramTotalGb,
  activeJob,
  onInstalled,
  onServerCreated,
  onConfirm,
  onToast,
}: {
  serverName: string;
  serverSummary: ServerSummary | null;
  serverMeta: { loader?: string; gameVersion?: string } | null;
  metaLoaded: boolean;
  installedProjectIds: Set<string>;
  existingServerNames: string[];
  ramTotalGb: number | null;
  activeJob: JobProgress | null;
  onInstalled: () => void;
  onServerCreated: (serverName: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const effectiveServerLoader = serverMeta?.loader || serverSummary?.loader || '';
  const effectiveServerMc =
    serverMeta?.gameVersion || serverSummary?.gameVersion || '';
  const hasServerMeta = Boolean(effectiveServerLoader || effectiveServerMc);

  const [provider, setProvider] = useState<ContentProviderId>('modrinth');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      return window.localStorage.getItem('mc_v2_content_view') === 'list'
        ? 'list'
        : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [providerStatus, setProviderStatus] = useState<
    Record<ContentProviderId, { configured: boolean }>
  >({
    modrinth: { configured: true },
    curseforge: { configured: false },
  });

  const [contentType, setContentType] = useState<ContentType>(() =>
    getSmartDefaultContentType(effectiveServerLoader),
  );
  const [filterLocked, setFilterLocked] = useState<boolean>(true);
  const [selectedLoaders, setSelectedLoaders] = useState<string[]>(() =>
    effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
  );
  const [selectedGameVersions, setSelectedGameVersions] = useState<string[]>(() =>
    effectiveServerMc ? [effectiveServerMc] : [],
  );
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [includedCategories, setIncludedCategories] = useState<string[]>([]);
  const [excludedCategories, setExcludedCategories] = useState<string[]>([]);
  const [categoryMode, setCategoryMode] =
    useState<ContentCategoryFilterMode>('and');
  const [environment, setEnvironment] = useState<ContentEnvironmentFilter>(() =>
    getSmartDefaultContentType(effectiveServerLoader) === 'mod'
      ? 'server'
      : 'all',
  );
  const [updatedWithinDays, setUpdatedWithinDays] = useState(0);
  const [minDownloads, setMinDownloads] = useState(0);
  const [openSourceOnly, setOpenSourceOnly] = useState(false);
  const [license, setLicense] = useState('');
  const [authorInput, setAuthorInput] = useState('');
  const [debouncedAuthor, setDebouncedAuthor] = useState('');
  const [installFilter, setInstallFilter] =
    useState<InstallStatusFilter>('all');

  const [sort, setSort] = useState<ContentSortOption>('relevance');
  const [pageLimit, setPageLimit] = useState<number>(18);
  const [queryInput, setQueryInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);

  const [facets, setFacets] = useState<ContentFacetsResponse>(() =>
    getDefaultFacetsForType(getSmartDefaultContentType(effectiveServerLoader)),
  );
  const [facetsLoading, setFacetsLoading] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hits, setHits] = useState<ContentSearchHit[]>([]);
  const [totalHits, setTotalHits] = useState(0);
  const [searchTrigger, setSearchTrigger] = useState(0);

  const [drawerProjectId, setDrawerProjectId] = useState<string | null>(null);
  const [drawerAction, setDrawerAction] = useState<DrawerInitialAction>('view');

  const [quickBusyId, setQuickBusyId] = useState<string | null>(null);
  const [depModalRequest, setDepModalRequest] =
    useState<DependencyConfirmState | null>(null);
  const [depInstalling, setDepInstalling] = useState(false);

  const prevServerRef = useRef<string | null>(null);
  const syncedMetaServerRef = useRef<string | null>(null);

  // Smart default type + one-time auto-sync per server (immune to 2s telemetry ticks)
  useEffect(() => {
    if (!metaLoaded) return;
    const isNewServer = prevServerRef.current !== serverName;
    prevServerRef.current = serverName;

    if (isNewServer) {
      const smartType = getSmartDefaultContentType(effectiveServerLoader);
      setContentType(smartType);
      setEnvironment(smartType === 'mod' ? 'server' : 'all');
      setIncludedCategories([]);
      setExcludedCategories([]);
      setCategoryMode('and');
      setUpdatedWithinDays(0);
      setMinDownloads(0);
      setOpenSourceOnly(false);
      setLicense('');
      setAuthorInput('');
      setDebouncedAuthor('');
      setInstallFilter('all');
      setPage(1);
    }

    if (syncedMetaServerRef.current !== serverName || isNewServer) {
      syncedMetaServerRef.current = serverName;
      if (hasServerMeta) {
        setFilterLocked(true);
        setSelectedLoaders(
          effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
        );
        setSelectedGameVersions(effectiveServerMc ? [effectiveServerMc] : []);
      } else {
        setFilterLocked(false);
        setSelectedLoaders([]);
        setSelectedGameVersions([]);
      }
    }
  }, [
    serverName,
    metaLoaded,
    hasServerMeta,
    effectiveServerLoader,
    effectiveServerMc,
  ]);

  // Debounce search text input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery((prev) => {
        if (prev !== queryInput.trim()) {
          setPage(1);
        }
        return queryInput.trim();
      });
    }, 320);
    return () => clearTimeout(timer);
  }, [queryInput]);

  // Debounce author filter input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedAuthor((prev) => {
        if (prev !== authorInput.trim()) {
          setPage(1);
        }
        return authorInput.trim();
      });
    }, 320);
    return () => clearTimeout(timer);
  }, [authorInput]);

  // Fetch dynamic facets per provider & contentType
  useEffect(() => {
    let cancelled = false;
    setFacets(getDefaultFacetsForType(contentType));
    setFacetsLoading(true);
    apiGet<ContentFacetsResponse>(
      `/api/content/facets?provider=${encodeURIComponent(provider)}&type=${encodeURIComponent(contentType)}`,
    )
      .then((res) => {
        if (cancelled) return;
        if (res && res.categoriesByHeader && Array.isArray(res.gameVersions)) {
          setFacets({
            categoriesByHeader: res.categoriesByHeader,
            loaders: Array.isArray(res.loaders) ? res.loaders : [],
            gameVersions: res.gameVersions,
          });
        }
      })
      .catch(() => {
        // Keep built-in fallback facets silently
      })
      .finally(() => {
        if (!cancelled) setFacetsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, contentType]);

  const effectiveLoaders = useMemo(() => {
    if (contentType === 'datapack' || contentType === 'resourcepack') {
      return [];
    }
    if (filterLocked) {
      return effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [];
    }
    return selectedLoaders;
  }, [contentType, filterLocked, effectiveServerLoader, selectedLoaders]);

  const effectiveGameVersions = useMemo(() => {
    if (filterLocked) {
      return effectiveServerMc ? [effectiveServerMc] : [];
    }
    return selectedGameVersions;
  }, [filterLocked, effectiveServerMc, selectedGameVersions]);

  const handleSelectType = (nextType: ContentType) => {
    setContentType(nextType);
    setIncludedCategories([]);
    setExcludedCategories([]);
    setPage(1);
    setEnvironment(nextType === 'mod' ? 'server' : 'all');
  };

  const handleToggleLock = () => {
    if (filterLocked) {
      setSelectedLoaders(
        effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
      );
      setSelectedGameVersions(effectiveServerMc ? [effectiveServerMc] : []);
      setFilterLocked(false);
    } else {
      setFilterLocked(true);
      setSelectedLoaders(
        effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
      );
      setSelectedGameVersions(effectiveServerMc ? [effectiveServerMc] : []);
      setPage(1);
    }
  };

  const handleRelockServerFilters = () => {
    setFilterLocked(true);
    setSelectedLoaders(
      effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
    );
    setSelectedGameVersions(effectiveServerMc ? [effectiveServerMc] : []);
    setPage(1);
  };

  const handleToggleLoader = (loaderSlug: string) => {
    const clean = loaderSlug.toLowerCase();
    const baseLoaders = filterLocked
      ? effectiveServerLoader
        ? [effectiveServerLoader.toLowerCase()]
        : []
      : selectedLoaders;
    if (filterLocked) {
      setSelectedGameVersions(effectiveServerMc ? [effectiveServerMc] : []);
      setFilterLocked(false);
    }
    const next = baseLoaders.includes(clean)
      ? baseLoaders.filter((l) => l !== clean)
      : [...baseLoaders, clean];
    setSelectedLoaders(next);
    setPage(1);
  };

  const handleToggleGameVersion = (version: string) => {
    const baseVersions = filterLocked
      ? effectiveServerMc
        ? [effectiveServerMc]
        : []
      : selectedGameVersions;
    if (filterLocked) {
      setSelectedLoaders(
        effectiveServerLoader ? [effectiveServerLoader.toLowerCase()] : [],
      );
      setFilterLocked(false);
    }
    const next = baseVersions.includes(version)
      ? baseVersions.filter((v) => v !== version)
      : [...baseVersions, version];
    setSelectedGameVersions(next);
    setPage(1);
  };

  const handleCycleCategory = (cat: string) => {
    const clean = cat.toLowerCase();
    const isInc = includedCategories.includes(clean);
    const isExc = excludedCategories.includes(clean);
    if (!isInc && !isExc) {
      setIncludedCategories((prev) => [...prev, clean]);
    } else if (isInc) {
      setIncludedCategories((prev) => prev.filter((c) => c !== clean));
      setExcludedCategories((prev) => [...prev, clean]);
    } else {
      setExcludedCategories((prev) => prev.filter((c) => c !== clean));
    }
    setPage(1);
  };

  const handleSetCategoryState = (
    cat: string,
    target: 'include' | 'exclude' | 'clear',
  ) => {
    const clean = cat.toLowerCase();
    if (target === 'include') {
      setExcludedCategories((prev) => prev.filter((c) => c !== clean));
      setIncludedCategories((prev) =>
        prev.includes(clean) ? prev : [...prev, clean],
      );
    } else if (target === 'exclude') {
      setIncludedCategories((prev) => prev.filter((c) => c !== clean));
      setExcludedCategories((prev) =>
        prev.includes(clean) ? prev : [...prev, clean],
      );
    } else {
      setIncludedCategories((prev) => prev.filter((c) => c !== clean));
      setExcludedCategories((prev) => prev.filter((c) => c !== clean));
    }
    setPage(1);
  };

  const handleResetAllFilters = () => {
    setFilterLocked(false);
    setSelectedLoaders([]);
    setSelectedGameVersions([]);
    setIncludedCategories([]);
    setExcludedCategories([]);
    setCategoryMode('and');
    setEnvironment('all');
    setUpdatedWithinDays(0);
    setMinDownloads(0);
    setOpenSourceOnly(false);
    setLicense('');
    setAuthorInput('');
    setDebouncedAuthor('');
    setInstallFilter('all');
    setQueryInput('');
    setDebouncedQuery('');
    setPage(1);
  };

  // Check configured content providers (Modrinth & CurseForge)
  useEffect(() => {
    apiGet<{
      providers: Array<{ id: ContentProviderId; configured: boolean }>;
    }>('/api/content/providers')
      .then((res) => {
        if (!Array.isArray(res.providers)) return;
        setProviderStatus((prev) => {
          const next = { ...prev };
          for (const p of res.providers) {
            if (p.id === 'modrinth' || p.id === 'curseforge') {
              next[p.id] = { configured: Boolean(p.configured) };
            }
          }
          return next;
        });
      })
      .catch(() => {});
  }, []);

  // Search Modrinth / CurseForge API
  useEffect(() => {
    if (!metaLoaded) return;
    if (provider === 'curseforge' && !providerStatus.curseforge.configured) {
      setLoading(false);
      setErrorMsg('');
      setHits([]);
      setTotalHits(0);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMsg('');

    const params = new URLSearchParams({
      provider,
      type: contentType,
      query: debouncedQuery,
      sort,
      page: String(page),
      limit: String(pageLimit),
    });
    if (effectiveLoaders.length > 0) {
      params.set('loaders', effectiveLoaders.join(','));
    }
    if (effectiveGameVersions.length > 0) {
      params.set('gameVersions', effectiveGameVersions.join(','));
    }
    if (includedCategories.length > 0) {
      params.set('categories', includedCategories.join(','));
      params.set('categoryMode', categoryMode);
    }
    if (excludedCategories.length > 0) {
      params.set('excludeCategories', excludedCategories.join(','));
    }
    if (
      contentType !== 'datapack' &&
      contentType !== 'resourcepack' &&
      environment !== 'all'
    ) {
      params.set('environment', environment);
    }
    if (openSourceOnly) params.set('openSourceOnly', 'true');
    if (license) params.set('license', license);
    if (debouncedAuthor) params.set('author', debouncedAuthor);
    if (minDownloads > 0) params.set('minDownloads', String(minDownloads));
    if (updatedWithinDays > 0) {
      params.set('updatedWithinDays', String(updatedWithinDays));
    }

    apiGet<{ hits: ContentSearchHit[]; totalHits: number }>(
      `/api/content/search?${params.toString()}`,
    )
      .then((res) => {
        if (cancelled) return;
        setHits(res.hits || []);
        setTotalHits(Number(res.totalHits || 0));
      })
      .catch((err) => {
        if (cancelled) return;
        setHits([]);
        setTotalHits(0);
        setErrorMsg((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    metaLoaded,
    provider,
    providerStatus.curseforge.configured,
    contentType,
    debouncedQuery,
    effectiveLoaders,
    effectiveGameVersions,
    includedCategories,
    excludedCategories,
    categoryMode,
    environment,
    openSourceOnly,
    license,
    debouncedAuthor,
    minDownloads,
    updatedWithinDays,
    sort,
    page,
    pageLimit,
    searchTrigger,
  ]);

  const activeLoader = effectiveLoaders[0] || '';
  const activeMcVersion = effectiveGameVersions[0] || '';

  const executeInstall = useCallback(
    async ({
      projectId,
      versionId,
      depIds,
      requireRp,
    }: {
      projectId: string;
      versionId?: string;
      depIds?: string[];
      requireRp?: boolean;
    }) => {
      const res = await apiPost<{
        title: string;
        contentType: string;
        installedFiles?: Array<{ fileName: string }>;
      }>('/api/content/install', {
        serverName,
        provider,
        projectId,
        versionId,
        loader:
          contentType === 'datapack' || contentType === 'resourcepack'
            ? undefined
            : activeLoader || undefined,
        gameVersion: activeMcVersion || undefined,
        installDependencies: depIds ? depIds.length > 0 : true,
        dependencyProjectIds: depIds,
        requireResourcePack: requireRp,
      });

      const count = res.installedFiles?.length || 1;
      onToast(
        'success',
        res.contentType === 'resourcepack'
          ? `ตั้งค่า Resource Pack "${res.title}" ลง server.properties แล้ว`
          : `ติดตั้ง "${res.title}" สำเร็จ (${count} ไฟล์)`,
      );
      onInstalled();
    },
    [serverName, provider, contentType, activeLoader, activeMcVersion, onToast, onInstalled],
  );

  const handleCardPrimaryAction = async (
    e: React.MouseEvent,
    hit: ContentSearchHit,
  ) => {
    e.stopPropagation();

    if (hit.serverSide === 'unsupported' && contentType !== 'resourcepack') {
      setDrawerAction('view');
      setDrawerProjectId(hit.id);
      return;
    }

    if (hit.projectType === 'modpack' || contentType === 'modpack') {
      setDrawerAction('modpack-form');
      setDrawerProjectId(hit.id);
      return;
    }

    if (hit.projectType === 'resourcepack' || contentType === 'resourcepack') {
      const confirmRes = await onConfirm({
        title: 'ยืนยันใช้ Resource Pack',
        description: `ต้องการตั้งค่า Resource Pack "${hit.title}" ให้เซิร์ฟเวอร์ "${serverName}" ใช่หรือไม่? (ค่า resource-pack เดิมจะถูกแทนที่)`,
        confirmLabel: 'ใช้กับเซิร์ฟเวอร์',
        variant: 'primary',
      });
      if (!confirmRes.confirmed) return;

      setQuickBusyId(hit.id);
      try {
        await executeInstall({ projectId: hit.id, requireRp: false });
      } catch (err) {
        onToast('error', (err as Error).message);
      } finally {
        setQuickBusyId(null);
      }
      return;
    }

    // Mods / Plugins / Datapacks quick install -> check compatible versions & required dependencies first
    setQuickBusyId(hit.id);
    try {
      const qParams = new URLSearchParams();
      if (contentType !== 'datapack' && activeLoader) {
        qParams.set('loader', activeLoader);
      }
      if (activeMcVersion) {
        qParams.set('gameVersion', activeMcVersion);
      }

      let verRes = await apiGet<{ versions: ContentVersionItem[] }>(
        `/api/content/${provider}/projects/${encodeURIComponent(hit.id)}/versions?${qParams.toString()}`,
      );
      let candidateVersions = verRes.versions || [];

      if (candidateVersions.length === 0) {
        verRes = await apiGet<{ versions: ContentVersionItem[] }>(
          `/api/content/${provider}/projects/${encodeURIComponent(hit.id)}/versions`,
        );
        candidateVersions = verRes.versions || [];
      }

      if (candidateVersions.length === 0) {
        throw new Error('ไม่พบเวอร์ชันที่พร้อมดาวน์โหลด');
      }

      const downloadable = candidateVersions.filter((v) => !v.downloadRestricted);
      if (downloadable.length === 0 && hit.manualDownloadUrl) {
        setDrawerAction('view');
        setDrawerProjectId(hit.id);
        return;
      }

      const pool = downloadable.length > 0 ? downloadable : candidateVersions;
      const chosen =
        pool.find((v) => v.versionType === 'release') || pool[0];

      // Deduplicate required deps
      const seenDeps = new Set<string>();
      const requiredDeps = chosen.dependencies.filter((d) => {
        if (d.dependencyType !== 'required' || !d.projectId) return false;
        if (seenDeps.has(d.projectId)) return false;
        seenDeps.add(d.projectId);
        return true;
      });

      if (requiredDeps.length > 0) {
        // Hydrate project detail if missing icons/titles cleanly in background, fallback uses what version returned
        let hydratedIcon = hit.iconUrl;
        if (!hydratedIcon) {
          try {
            const p = await apiGet<{ project: ContentProjectDetail }>(
              `/api/content/${provider}/projects/${encodeURIComponent(hit.id)}`,
            );
            hydratedIcon = p.project.iconUrl;
          } catch {
            // ignore
          }
        }
        setDepModalRequest({
          projectId: hit.id,
          projectTitle: hit.title,
          projectIconUrl: hydratedIcon,
          version: chosen,
          requiredDeps,
        });
        return;
      }

      await executeInstall({ projectId: hit.id, versionId: chosen.id });
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setQuickBusyId(null);
    }
  };

  const handleConfirmDepsInstall = async (selectedDepIds: string[]) => {
    if (!depModalRequest) return;
    setDepInstalling(true);
    try {
      await executeInstall({
        projectId: depModalRequest.projectId,
        versionId: depModalRequest.version.id,
        depIds: selectedDepIds,
      });
      setDepModalRequest(null);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setDepInstalling(false);
    }
  };

  const mismatchNotice = getTypeMismatchNotice(
    contentType,
    effectiveServerLoader,
  );
  const totalPages = Math.max(1, Math.ceil(totalHits / pageLimit));
  const rangeStart = totalHits === 0 ? 0 : (page - 1) * pageLimit + 1;
  const rangeEnd = Math.min(totalHits, page * pageLimit);

  const displayedHits = useMemo(() => {
    if (installFilter === 'installed') {
      return hits.filter((h) => installedProjectIds.has(h.id));
    }
    if (installFilter === 'not_installed') {
      return hits.filter((h) => !installedProjectIds.has(h.id));
    }
    return hits;
  }, [hits, installFilter, installedProjectIds]);

  const activeChips = useMemo(() => {
    const chips: Array<{
      key: string;
      label: string;
      variant: 'default' | 'exclude' | 'lock';
      onRemove: () => void;
    }> = [];

    for (const ld of effectiveLoaders) {
      chips.push({
        key: `loader:${ld}`,
        label: `Loader: ${formatLoaderLabel(ld)}`,
        variant: filterLocked ? 'lock' : 'default',
        onRemove: () => handleToggleLoader(ld),
      });
    }
    for (const gv of effectiveGameVersions) {
      chips.push({
        key: `mc:${gv}`,
        label: `MC: ${gv}`,
        variant: filterLocked ? 'lock' : 'default',
        onRemove: () => handleToggleGameVersion(gv),
      });
    }
    if (
      contentType !== 'datapack' &&
      contentType !== 'resourcepack' &&
      environment !== 'all'
    ) {
      const envOpt = ENVIRONMENT_FILTER_OPTIONS.find((e) => e.id === environment);
      chips.push({
        key: `env:${environment}`,
        label: `ฝั่ง: ${envOpt?.shortLabel || environment}`,
        variant: 'default',
        onRemove: () => {
          setEnvironment('all');
          setPage(1);
        },
      });
    }
    for (const cat of includedCategories) {
      chips.push({
        key: `inc:${cat}`,
        label: `+ ${formatCategoryLabel(cat)}`,
        variant: 'default',
        onRemove: () => handleSetCategoryState(cat, 'clear'),
      });
    }
    for (const exc of excludedCategories) {
      chips.push({
        key: `exc:${exc}`,
        label: `− ตัด ${formatCategoryLabel(exc)}`,
        variant: 'exclude',
        onRemove: () => handleSetCategoryState(exc, 'clear'),
      });
    }
    if (updatedWithinDays > 0) {
      const opt = UPDATED_WITHIN_OPTIONS.find(
        (u) => u.value === updatedWithinDays,
      );
      chips.push({
        key: `upd:${updatedWithinDays}`,
        label: `อัปเดต: ${opt?.label || `${updatedWithinDays} วัน`}`,
        variant: 'default',
        onRemove: () => {
          setUpdatedWithinDays(0);
          setPage(1);
        },
      });
    }
    if (minDownloads > 0) {
      const opt = MIN_DOWNLOAD_OPTIONS.find((d) => d.value === minDownloads);
      chips.push({
        key: `dl:${minDownloads}`,
        label: `ดาวน์โหลด: ${opt?.label || minDownloads}`,
        variant: 'default',
        onRemove: () => {
          setMinDownloads(0);
          setPage(1);
        },
      });
    }
    if (openSourceOnly) {
      chips.push({
        key: 'oss',
        label: 'เฉพาะ Open-Source',
        variant: 'default',
        onRemove: () => {
          setOpenSourceOnly(false);
          setPage(1);
        },
      });
    }
    if (license) {
      chips.push({
        key: `lic:${license}`,
        label: `License: ${license}`,
        variant: 'default',
        onRemove: () => {
          setLicense('');
          setPage(1);
        },
      });
    }
    if (debouncedAuthor) {
      chips.push({
        key: `author:${debouncedAuthor}`,
        label: `ผู้พัฒนา: ${debouncedAuthor}`,
        variant: 'default',
        onRemove: () => {
          setAuthorInput('');
          setDebouncedAuthor('');
          setPage(1);
        },
      });
    }
    if (installFilter !== 'all') {
      chips.push({
        key: `inst:${installFilter}`,
        label:
          installFilter === 'installed' ? 'เฉพาะติดตั้งแล้ว' : 'เฉพาะยังไม่ติดตั้ง',
        variant: 'default',
        onRemove: () => setInstallFilter('all'),
      });
    }

    return chips;
  }, [
    effectiveLoaders,
    effectiveGameVersions,
    filterLocked,
    contentType,
    environment,
    includedCategories,
    excludedCategories,
    updatedWithinDays,
    minDownloads,
    openSourceOnly,
    license,
    debouncedAuthor,
    installFilter,
  ]);

  const activeFilterCount = activeChips.length;

  const activeContentJob =
    activeJob &&
    activeJob.kind === 'content_install' &&
    activeJob.serverName === serverName &&
    activeJob.status !== 'done' &&
    activeJob.status !== 'error'
      ? activeJob
      : null;

  return (
    <div className="space-y-4">
      {/* Provider Switcher: Modrinth | CurseForge */}
      <div className="panel py-2.5 px-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400 font-medium">แหล่งข้อมูล:</span>
          <TactileButton
            type="button"
            className={`btn btn-xs ${
              provider === 'modrinth' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => {
              setProvider('modrinth');
              setPage(1);
            }}
          >
            <span>Modrinth (พร้อมใช้)</span>
          </TactileButton>

          <TactileButton
            type="button"
            className={`btn btn-xs ${
              provider === 'curseforge' ? 'btn-primary' : 'btn-secondary'
            }`}
            onClick={() => {
              setProvider('curseforge');
              setPage(1);
            }}
          >
            <span>
              CurseForge{' '}
              {providerStatus.curseforge.configured
                ? '(พร้อมใช้)'
                : '(ต้องใส่ API Key ใน .env)'}
            </span>
          </TactileButton>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-slate-400 mr-1 hidden sm:inline">
            {provider === 'curseforge' ? 'CurseForge v1 Store' : 'Modrinth v2 Store'}
          </span>
          <div
            className="inline-flex rounded-lg border border-slate-700/80 bg-[#0d1218] p-0.5"
            role="group"
            aria-label="สลับมุมมองรายการเนื้อหา"
          >
            <button
              type="button"
              onClick={() => {
                setViewMode('grid');
                try {
                  window.localStorage.setItem('mc_v2_content_view', 'grid');
                } catch {
                  // Ignore storage quota errors
                }
              }}
              aria-pressed={viewMode === 'grid'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                viewMode === 'grid'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icons.LayoutGrid size={13} />
              <span>แบบการ์ด (Grid)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('list');
                try {
                  window.localStorage.setItem('mc_v2_content_view', 'list');
                } catch {
                  // Ignore storage quota errors
                }
              }}
              aria-pressed={viewMode === 'list'}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                viewMode === 'list'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icons.List size={13} />
              <span>แบบรายการ (List)</span>
            </button>
          </div>
        </div>
      </div>

      {/* 5 Type Pills */}
      <div
        className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap pb-1"
        role="tablist"
        aria-label="ประเภทเนื้อหา"
      >
        {CONTENT_TYPES.map((item) => {
          const active = contentType === item.id;
          return (
            <TactileButton
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleSelectType(item.id)}
              className={`btn btn-sm min-h-[44px] sm:min-h-[40px] shrink-0 ${
                active ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              <span>{item.label}</span>
              <span className="text-[11px] opacity-75 hidden sm:inline">
                ({item.targetHint})
              </span>
            </TactileButton>
          );
        })}
      </div>

      {/* Missing .panel-meta.json Banner */}
      {metaLoaded && !hasServerMeta ? (
        <div
          className="rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-2"
          style={{
            backgroundColor: 'var(--status-starting-bg)',
            borderColor: 'var(--status-starting-border)',
            color: '#fde68a',
          }}
        >
          <Icons.AlertTriangle size={15} />
          <span>
            ไม่พบข้อมูล Loader/Version อัตโนมัติ (เซิร์ฟเวอร์เก่าไม่มี .panel-meta.json) กรุณาเลือกตัวกรองด้วยตนเอง
          </span>
        </div>
      ) : null}

      {/* Smart Mismatch Info Notice */}
      {mismatchNotice ? (
        <div
          className="rounded-lg border px-3.5 py-2.5 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'rgba(96, 165, 250, 0.35)',
            color: '#bfdbfe',
          }}
        >
          <Icons.Info size={15} />
          <span>{mismatchNotice}</span>
        </div>
      ) : null}

      {/* Top Search Bar + Filter Toggle + Sort + Page Limit */}
      <section className="panel space-y-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setDebouncedQuery(queryInput.trim());
            setSearchTrigger((k) => k + 1);
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            onClick={() => {
              if (
                typeof window !== 'undefined' &&
                window.matchMedia('(min-width: 1024px)').matches
              ) {
                setDesktopSidebarOpen((v) => !v);
              } else {
                setMobileFilterOpen(true);
              }
            }}
            aria-expanded={desktopSidebarOpen || mobileFilterOpen}
            className={`btn btn-sm min-h-[40px] shrink-0 ${
              activeFilterCount > 0 || desktopSidebarOpen
                ? 'btn-secondary border-blue-500/40'
                : 'btn-secondary'
            }`}
            title={
              desktopSidebarOpen
                ? 'ซ่อน/เปิดแผงตัวกรองด้านซ้าย'
                : 'เปิดแผงตัวกรองด้านซ้าย'
            }
          >
            <Icons.SlidersHorizontal size={14} className="text-blue-400" />
            <span>ตัวกรอง</span>
            {activeFilterCount > 0 ? (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600 text-white text-[10px] font-semibold tabular-nums">
                {activeFilterCount}
              </span>
            ) : null}
          </button>

          <div className="relative flex-1 min-w-[200px]">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
              <Icons.Search size={15} />
            </span>
            <input
              type="search"
              className="input pl-9 pr-9"
              placeholder={`ค้นหา ${
                CONTENT_TYPES.find((t) => t.id === contentType)?.label || 'เนื้อหา'
              } บน ${provider === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
            />
            {queryInput ? (
              <button
                type="button"
                aria-label="ล้างคำค้นหา"
                onClick={() => {
                  setQueryInput('');
                  setDebouncedQuery('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer p-1"
              >
                <Icons.X size={14} />
              </button>
            ) : null}
          </div>

          <select
            className="input w-auto max-w-full text-xs sm:text-sm min-h-[40px]"
            aria-label="เรียงลำดับ"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as ContentSortOption);
              setPage(1);
            }}
          >
            {CONTENT_SORT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                เรียง: {opt.label}
              </option>
            ))}
          </select>

          <select
            className="input w-auto max-w-full text-xs sm:text-sm min-h-[40px]"
            aria-label="จำนวนต่อหน้า"
            value={pageLimit}
            onChange={(e) => {
              setPageLimit(Number(e.target.value) || 18);
              setPage(1);
            }}
          >
            {CONTENT_PAGE_LIMITS.map((sz) => (
              <option key={sz} value={sz}>
                แสดง: {sz} / หน้า
              </option>
            ))}
          </select>

          <TactileButton
            type="submit"
            className="btn btn-primary min-h-[40px]"
            pending={loading}
            pendingText="กำลังค้นหา..."
          >
            <Icons.Search size={15} />
            <span>ค้นหา</span>
          </TactileButton>
        </form>
      </section>

      {/* 2-Column Browse Workspace: Filter Sidebar (Left) + Results (Right) */}
      <div className="flex flex-col lg:flex-row items-start gap-4">
        <ContentFilterSidebar
          facets={facets}
          facetsLoading={facetsLoading}
          provider={provider}
          contentType={contentType}
          filterLocked={filterLocked}
          hasServerMeta={hasServerMeta}
          effectiveServerLoader={effectiveServerLoader}
          effectiveServerMc={effectiveServerMc}
          selectedLoaders={selectedLoaders}
          selectedGameVersions={selectedGameVersions}
          showSnapshots={showSnapshots}
          includedCategories={includedCategories}
          excludedCategories={excludedCategories}
          categoryMode={categoryMode}
          environment={environment}
          updatedWithinDays={updatedWithinDays}
          minDownloads={minDownloads}
          openSourceOnly={openSourceOnly}
          license={license}
          authorFilter={authorInput}
          installFilter={installFilter}
          desktopVisible={desktopSidebarOpen}
          mobileOpen={mobileFilterOpen}
          activeFilterCount={activeFilterCount}
          totalHits={totalHits}
          onCloseMobile={() => setMobileFilterOpen(false)}
          onToggleLock={handleToggleLock}
          onRelockServer={handleRelockServerFilters}
          onToggleLoader={handleToggleLoader}
          onToggleGameVersion={handleToggleGameVersion}
          onToggleShowSnapshots={setShowSnapshots}
          onCycleCategory={handleCycleCategory}
          onSetCategoryState={handleSetCategoryState}
          onChangeCategoryMode={(mode) => {
            setCategoryMode(mode);
            setPage(1);
          }}
          onChangeEnvironment={(env) => {
            setEnvironment(env);
            setPage(1);
          }}
          onChangeUpdatedWithinDays={(days) => {
            setUpdatedWithinDays(days);
            setPage(1);
          }}
          onChangeMinDownloads={(min) => {
            setMinDownloads(min);
            setPage(1);
          }}
          onToggleOpenSourceOnly={(only) => {
            setOpenSourceOnly(only);
            setPage(1);
          }}
          onChangeLicense={(lic) => {
            setLicense(lic);
            setPage(1);
          }}
          onChangeAuthorFilter={setAuthorInput}
          onChangeInstallFilter={setInstallFilter}
          onResetAll={handleResetAllFilters}
        />

        <div className="flex-1 min-w-0 w-full space-y-4">
          {/* Active Filter Chips Bar */}
          {activeChips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.onRemove}
                  className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-full border cursor-pointer transition-colors ${
                    chip.variant === 'exclude'
                      ? 'bg-red-500/15 border-red-500/45 text-red-200 hover:bg-red-500/25'
                      : chip.variant === 'lock'
                        ? 'bg-blue-500/15 border-blue-500/40 text-blue-200 hover:bg-blue-500/25'
                        : 'bg-[#111822] border-slate-700 text-slate-200 hover:border-slate-500'
                  }`}
                  title="คลิกเพื่อลบเงื่อนไขนี้"
                >
                  {chip.variant === 'lock' ? (
                    <Icons.Lock size={10} className="text-blue-300" />
                  ) : null}
                  <span>{chip.label}</span>
                  <Icons.X size={11} className="opacity-80" />
                </button>
              ))}
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="text-[11px] text-sky-400 hover:text-sky-300 px-2 py-1 rounded-full border border-slate-700/80 bg-[#0d1218] cursor-pointer"
              >
                ล้างตัวกรองทั้งหมด
              </button>
            </div>
          ) : null}

      {/* Active Content Download Job Progress */}
      {activeContentJob ? (
        <div className="panel border-blue-500/40 bg-[#0d1218] space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-blue-200 truncate">
              {activeContentJob.step}
            </span>
            <span className="mono tabular-nums text-slate-300">
              {activeContentJob.progress}%
            </span>
          </div>
          <GpuProgressBar
            percent={activeContentJob.progress}
            label="ความคืบหน้าการดาวน์โหลดเนื้อหา"
          />
          <p className="text-xs text-slate-400 m-0">{activeContentJob.message}</p>
        </div>
      ) : null}

      {/* CurseForge Setup Card OR Card Grid / Loading / Error / Empty */}
      {provider === 'curseforge' && !providerStatus.curseforge.configured ? (
        <div className="panel border-amber-500/35 bg-amber-950/15 py-8 px-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0">
              <Icons.Key size={20} />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-amber-200 m-0">
                ยังไม่ได้ตั้งค่า CurseForge API Key
              </h3>
              <p className="text-xs text-slate-300 m-0 leading-relaxed">
                เพื่อความปลอดภัย Dashboard จะไม่อนุญาตให้กรอก API Key บนหน้าเว็บหรือ localStorage แต่จะอ่านจากไฟล์ <code className="mono">.env</code> บนเครื่องเซิร์ฟเวอร์เท่านั้น
              </p>
            </div>
          </div>

          <ol className="text-xs text-slate-200 space-y-1.5 pl-5 m-0 list-decimal">
            <li>
              ขอ API Key ฟรีได้ที่{' '}
              <a
                href="https://console.curseforge.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 hover:underline"
              >
                console.curseforge.com
              </a>
            </li>
            <li>
              เพิ่มบรรทัด <code className="mono text-amber-300">CURSEFORGE_API_KEY=your_key_here</code> ลงในไฟล์ <code className="mono">.env</code>
            </li>
            <li>รีสตาร์ต Dashboard แล้วกลับมาเลือก CurseForge อีกครั้ง</li>
          </ol>

          <div>
            <TactileButton
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setProvider('modrinth');
                setPage(1);
              }}
            >
              <span>กลับไปใช้งาน Modrinth</span>
            </TactileButton>
          </div>
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="panel space-y-3 animate-pulse bg-[#111720]"
            >
              <div className="flex items-start gap-3">
                <div className="w-12 h-12 rounded-lg bg-slate-800 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-2/3 rounded bg-slate-800" />
                  <div className="h-3 w-1/2 rounded bg-slate-800" />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded bg-slate-800" />
                <div className="h-3 w-4/5 rounded bg-slate-800" />
              </div>
              <div className="h-8 w-full rounded bg-slate-800" />
            </div>
          ))}
        </div>
      ) : errorMsg ? (
        <div className="panel border-red-500/40 bg-red-500/10 py-8 text-center space-y-3">
          <p className="text-sm text-red-200 m-0">{errorMsg}</p>
          <TactileButton
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setSearchTrigger((k) => k + 1)}
          >
            <Icons.Refresh size={14} />
            <span>ลองใหม่</span>
          </TactileButton>
        </div>
      ) : displayedHits.length === 0 ? (
        <div className="panel py-12 text-center space-y-3">
          <h3 className="text-base font-semibold text-slate-200 m-0">
            ไม่พบโปรเจกต์ที่ตรงกับเงื่อนไข
          </h3>
          <p className="text-xs text-slate-400 m-0">
            ลองปลดล็อกตัวกรองเวอร์ชัน ปรับเงื่อนไขด้านซ้าย หรือล้างคำค้นหา
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {filterLocked && hasServerMeta ? (
              <TactileButton
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleToggleLock()}
              >
                <Icons.Unlock size={14} />
                <span>ปลดล็อกตัวกรอง</span>
              </TactileButton>
            ) : null}
            {activeFilterCount > 0 || queryInput ? (
              <TactileButton
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleResetAllFilters}
              >
                <span>ล้างตัวกรองทั้งหมด</span>
              </TactileButton>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className={
            viewMode === 'list'
              ? 'space-y-3'
              : desktopSidebarOpen
                ? 'grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3'
                : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3'
          }
        >
          {displayedHits.map((hit) => {
            const isInstalled = installedProjectIds.has(hit.id);
            const isClientOnly = hit.serverSide === 'unsupported';
            const isBusy = quickBusyId === hit.id;
            const actionLabel =
              isClientOnly && contentType !== 'resourcepack'
                ? 'ดูรายละเอียด'
                : CONTENT_TYPES.find((t) => t.id === contentType)
                    ?.cardActionLabel || 'ติดตั้งด่วน';
            const safeCover = hit.featuredGallery
              ? sanitizeSafeUrl(hit.featuredGallery)
              : null;
            const envBadge = getEnvironmentBadge(
              hit.clientSide,
              hit.serverSide,
            );
            const loaders = hit.loaders || [];
            const displayCategories =
              hit.displayCategories && hit.displayCategories.length > 0
                ? hit.displayCategories
                : hit.categories;
            const mcRange = formatGameVersionRange(hit.gameVersions);
            const matchesCurrentMc = Boolean(
              effectiveServerMc &&
                hit.gameVersions &&
                hit.gameVersions.includes(effectiveServerMc),
            );
            const updatedLabel = formatRelativeOrDate(hit.dateModified);
            const manualSafeUrl = hit.manualDownloadUrl
              ? sanitizeSafeUrl(hit.manualDownloadUrl)
              : null;

            const statusBadges = (
              <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                {isInstalled ? (
                  <span
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap"
                    style={{
                      color: 'var(--status-online)',
                      backgroundColor: 'var(--status-online-bg)',
                      borderColor: 'var(--status-online-border)',
                    }}
                  >
                    ติดตั้งแล้ว ✓
                  </span>
                ) : null}
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${envBadge.className}`}
                >
                  {envBadge.isClientWarning ? (
                    <Icons.AlertTriangle size={11} />
                  ) : null}
                  <span>{envBadge.label}</span>
                </span>
                {hit.downloadRestricted ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-300 whitespace-nowrap">
                    <span>โหลดเองผ่านเว็บ</span>
                  </span>
                ) : null}
              </div>
            );

            const actionButtons = (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDrawerAction('view');
                    setDrawerProjectId(hit.id);
                  }}
                >
                  ดูรายละเอียด
                </TactileButton>

                {hit.downloadRestricted && manualSafeUrl ? (
                  <a
                    href={manualSafeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="btn btn-warning btn-sm inline-flex"
                    title="หลังโหลด .jar แล้ว ให้นำไปอัปโหลดลง mods/ ในแท็บ จัดการไฟล์"
                  >
                    <Icons.ExternalLink size={14} />
                    <span>เปิดหน้า CurseForge โหลดเอง</span>
                  </a>
                ) : (
                  <TactileButton
                    type="button"
                    className={`btn btn-sm ${
                      isClientOnly && contentType !== 'resourcepack'
                        ? 'btn-warning'
                        : isInstalled && contentType !== 'modpack'
                          ? 'btn-success'
                          : 'btn-primary'
                    }`}
                    pending={isBusy}
                    pendingText="กำลังเตรียม..."
                    onClick={(e) => handleCardPrimaryAction(e, hit)}
                  >
                    {contentType === 'modpack' ? (
                      <Icons.Plus size={14} />
                    ) : isClientOnly && contentType !== 'resourcepack' ? (
                      <Icons.AlertTriangle size={14} />
                    ) : (
                      <Icons.Zap size={14} />
                    )}
                    <span>{actionLabel}</span>
                  </TactileButton>
                )}
              </div>
            );

            const compatRow = (
              <div className="flex flex-wrap items-center gap-1.5">
                {loaders.slice(0, viewMode === 'list' ? 5 : 3).map((ld) => (
                  <span
                    key={ld}
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${getLoaderBadgeClass(ld)}`}
                  >
                    {formatLoaderLabel(ld)}
                  </span>
                ))}
                {loaders.length > (viewMode === 'list' ? 5 : 3) ? (
                  <span className="text-[10px] text-slate-400">
                    +{loaders.length - (viewMode === 'list' ? 5 : 3)}
                  </span>
                ) : null}

                {matchesCurrentMc ? (
                  <span
                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded border whitespace-nowrap"
                    style={{
                      color: 'var(--status-online)',
                      backgroundColor: 'var(--status-online-bg)',
                      borderColor: 'var(--status-online-border)',
                    }}
                  >
                    ✓ รองรับ {effectiveServerMc}
                  </span>
                ) : mcRange ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700/80 bg-[#0d1218] text-slate-300 tabular-nums whitespace-nowrap">
                    {mcRange}
                  </span>
                ) : null}
              </div>
            );

            const statsRow = (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                <span title="ยอดดาวน์โหลดทั้งหมด">
                  ⬇ <strong className="text-slate-200">{formatCompactNumber(hit.downloads)}</strong>
                </span>
                <span className="inline-flex items-center gap-1" title="ผู้ติดตาม / ถูกใจ">
                  <Icons.Heart size={11} className="text-rose-400" />
                  <strong className="text-slate-200">{formatCompactNumber(hit.follows)}</strong>
                </span>
                <span title={`อัปเดตล่าสุด: ${hit.dateModified || '-'}`}>
                  อัปเดต {updatedLabel}
                </span>
              </div>
            );

            if (viewMode === 'list') {
              return (
                <article
                  key={hit.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setDrawerAction('view');
                    setDrawerProjectId(hit.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setDrawerAction('view');
                      setDrawerProjectId(hit.id);
                    }
                  }}
                  className="panel content-card flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 cursor-pointer text-left"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    {safeCover ? (
                      <div className="hidden sm:block w-36 h-24 rounded-lg overflow-hidden border border-slate-700/80 bg-[#070a0e] shrink-0">
                        <img
                          src={safeCover}
                          alt={`ภาพตัวอย่าง ${hit.title}`}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ) : null}

                    <ContentIcon
                      iconUrl={hit.iconUrl}
                      alt={hit.title}
                      size={48}
                    />

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                          <h3 className="text-sm sm:text-base font-semibold text-slate-100 truncate m-0">
                            {hit.title}
                          </h3>
                          <span className="text-xs text-slate-400 truncate">
                            โดย {hit.author || 'ไม่ระบุ'}
                          </span>
                          {hit.license ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700 bg-[#0d1218] text-slate-400">
                              {hit.license}
                            </span>
                          ) : null}
                        </div>
                        {statusBadges}
                      </div>

                      <p className="text-xs text-slate-300 leading-relaxed line-clamp-3 m-0">
                        {hit.description || 'ไม่มีคำอธิบายย่อ'}
                      </p>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
                        {statsRow}
                        {compatRow}
                        {displayCategories.slice(0, 4).map((cat) => (
                          <span
                            key={cat}
                            className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700/80 bg-[#0d1218] text-slate-400"
                          >
                            {cat}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="lg:w-56 shrink-0 pt-2 lg:pt-0 lg:pl-3 border-t lg:border-t-0 lg:border-l border-slate-800/80 flex flex-col justify-center">
                    {actionButtons}
                  </div>
                </article>
              );
            }

            return (
              <article
                key={hit.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setDrawerAction('view');
                  setDrawerProjectId(hit.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setDrawerAction('view');
                    setDrawerProjectId(hit.id);
                  }
                }}
                className="panel content-card flex flex-col justify-between gap-3 cursor-pointer text-left overflow-hidden"
              >
                <div className="space-y-2.5">
                  {safeCover ? (
                    <div className="-mx-4 -mt-4 mb-2 h-24 overflow-hidden border-b border-slate-800 bg-[#070a0e]">
                      <img
                        src={safeCover}
                        alt={`ภาพตัวอย่าง ${hit.title}`}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ) : null}

                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-3 min-w-0">
                      <ContentIcon
                        iconUrl={hit.iconUrl}
                        alt={hit.title}
                        size={48}
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-100 truncate m-0">
                          {hit.title}
                        </h3>
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          โดย {hit.author || 'ไม่ระบุ'}
                        </div>
                      </div>
                    </div>

                    {statusBadges}
                  </div>

                  {statsRow}

                  <p className="text-xs text-slate-300 leading-relaxed line-clamp-2 m-0 min-h-[2.4em]">
                    {hit.description || 'ไม่มีคำอธิบายย่อ'}
                  </p>
                </div>

                <div className="space-y-2.5 pt-2 border-t border-slate-800/80">
                  {compatRow}

                  {displayCategories.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {displayCategories.slice(0, 3).map((cat) => (
                        <span
                          key={cat}
                          className="text-[10px] px-1.5 py-0.5 rounded border border-slate-700/80 bg-[#0d1218] text-slate-400"
                        >
                          {cat}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {actionButtons}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Pagination Bar */}
      {totalHits > 0 ? (
        <div className="panel py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-400 tabular-nums">
            แสดง {rangeStart.toLocaleString()}–{rangeEnd.toLocaleString()} จาก{' '}
            {totalHits.toLocaleString()} รายการ
            {installFilter !== 'all' ? (
              <span className="text-sky-300">
                {' '}
                (กรองสถานะในหน้านี้เหลือ {displayedHits.length} รายการ)
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <TactileButton
              type="button"
              className="btn btn-secondary btn-sm min-h-[44px] sm:min-h-[34px]"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <Icons.ChevronLeft size={14} />
              <span>ก่อนหน้า</span>
            </TactileButton>

            <span className="text-xs font-medium text-slate-200 px-2.5 tabular-nums">
              หน้า {page} / {totalPages}
            </span>

            <TactileButton
              type="button"
              className="btn btn-secondary btn-sm min-h-[44px] sm:min-h-[34px]"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              <span>ถัดไป</span>
              <Icons.ChevronRight size={14} />
            </TactileButton>
          </div>
        </div>
      ) : null}
        </div>
      </div>

      {/* Detail Slide-over Drawer */}
      <ContentDetailDrawer
        provider={provider}
        projectId={drawerProjectId}
        initialAction={drawerAction}
        serverName={serverName}
        serverSummary={serverSummary}
        serverLoader={activeLoader || effectiveServerLoader || undefined}
        serverGameVersion={activeMcVersion || effectiveServerMc || undefined}
        existingServerNames={existingServerNames}
        ramTotalGb={ramTotalGb}
        activeJob={activeJob}
        installedProjectIds={installedProjectIds}
        onSelectProject={(nextProjectId) => {
          setDrawerAction('view');
          setDrawerProjectId(nextProjectId);
        }}
        onClose={() => setDrawerProjectId(null)}
        onInstalled={onInstalled}
        onServerCreated={onServerCreated}
        onConfirm={onConfirm}
        onToast={onToast}
      />

      {/* Quick Install Required Dependencies Modal */}
      <DependencyInstallModal
        request={depModalRequest}
        installedProjectIds={installedProjectIds}
        installing={depInstalling}
        onCancel={() => setDepModalRequest(null)}
        onConfirmInstall={handleConfirmDepsInstall}
      />
    </div>
  );
}
