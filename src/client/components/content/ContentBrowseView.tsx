import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ContentCategoryFilterMode,
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentProviderId,
  ContentSearchHit,
  ContentSortOption,
  ContentType,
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
  CATEGORIES_BY_TYPE,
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

interface QueuedInstallTask {
  key: string;
  projectId: string;
  title: string;
  serverName: string;
  provider: ContentProviderId;
  contentType: ContentType;
  loader?: string;
  gameVersion?: string;
}

function formatQuickInstallToast(
  title: string,
  installedFiles?: Array<{ fileName: string; title?: string; isDependency?: boolean }>,
): string {
  const deps = (installedFiles || []).filter((f) => f.isDependency);
  const depNames = [
    ...new Set(deps.map((d) => d.title || d.fileName).filter(Boolean)),
  ];
  if (depNames.length === 0) {
    return `ติดตั้ง "${title}" แล้ว`;
  }
  if (depNames.length === 1) {
    return `ติดตั้ง "${title}" (+${depNames[0]}) แล้ว`;
  }
  if (depNames.length === 2) {
    return `ติดตั้ง "${title}" (+${depNames[0]}, ${depNames[1]}) แล้ว`;
  }
  return `ติดตั้ง "${title}" (+${depNames[0]}, ${depNames[1]} และอีก ${depNames.length - 2}) แล้ว`;
}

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
  onOpenIntegrations,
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
  onOpenIntegrations?: () => void;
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
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hits, setHits] = useState<ContentSearchHit[]>([]);
  const [totalHits, setTotalHits] = useState(0);
  const [searchTrigger, setSearchTrigger] = useState(0);

  const [drawerProjectId, setDrawerProjectId] = useState<string | null>(null);
  const [drawerAction, setDrawerAction] = useState<DrawerInitialAction>('view');

  const [installQueue, setInstallQueue] = useState<QueuedInstallTask[]>([]);
  const [resourcePackBusyId, setResourcePackBusyId] = useState<string | null>(null);

  const currentServerRef = useRef<string>(serverName);
  const processingQueueRef = useRef<boolean>(false);
  const prevServerRef = useRef<string | null>(null);
  const syncedMetaServerRef = useRef<string | null>(null);

  // Clear install queue immediately when switching servers
  useEffect(() => {
    currentServerRef.current = serverName;
    setInstallQueue([]);
    setResourcePackBusyId(null);
  }, [serverName]);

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

  // Sequential install queue worker for 1-click install with auto dependencies
  useEffect(() => {
    if (processingQueueRef.current || installQueue.length === 0) return;
    const task = installQueue[0];
    processingQueueRef.current = true;

    apiPost<{
      title: string;
      contentType: string;
      installedFiles?: Array<{
        fileName: string;
        title?: string;
        isDependency?: boolean;
      }>;
    }>('/api/content/install', {
      serverName: task.serverName,
      provider: task.provider,
      projectId: task.projectId,
      loader:
        task.contentType === 'datapack' ? undefined : task.loader || undefined,
      gameVersion: task.gameVersion || undefined,
      installDependencies: true,
    })
      .then((res) => {
        if (currentServerRef.current !== task.serverName) return;
        onToast(
          'success',
          formatQuickInstallToast(res.title || task.title, res.installedFiles),
        );
        onInstalled();
      })
      .catch((err) => {
        if (currentServerRef.current !== task.serverName) return;
        onToast('error', `${task.title}: ${(err as Error).message}`);
      })
      .finally(() => {
        processingQueueRef.current = false;
        setInstallQueue((prev) => prev.filter((item) => item.key !== task.key));
      });
  }, [installQueue, onInstalled, onToast]);

  const handleCardPrimaryAction = async (
    e: React.MouseEvent,
    hit: ContentSearchHit,
    isInstalled: boolean,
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

    if (isInstalled) {
      setDrawerAction('view');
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

      setResourcePackBusyId(hit.id);
      try {
        const res = await apiPost<{ title: string }>('/api/content/install', {
          serverName,
          provider,
          projectId: hit.id,
          gameVersion: activeMcVersion || undefined,
          installDependencies: false,
          requireResourcePack: false,
        });
        onToast(
          'success',
          `ตั้งค่า Resource Pack "${res.title || hit.title}" ลง server.properties แล้ว`,
        );
        onInstalled();
      } catch (err) {
        onToast('error', (err as Error).message);
      } finally {
        setResourcePackBusyId(null);
      }
      return;
    }

    // Mods / Plugins / Datapacks -> enqueue 1-click sequential install with automatic required dependencies
    const taskKey = `${serverName}:${provider}:${hit.id}`;
    setInstallQueue((prev) => {
      if (prev.some((item) => item.key === taskKey)) return prev;
      return [
        ...prev,
        {
          key: taskKey,
          projectId: hit.id,
          title: hit.title,
          serverName,
          provider,
          contentType,
          loader: contentType === 'datapack' ? undefined : activeLoader || undefined,
          gameVersion: activeMcVersion || undefined,
        },
      ];
    });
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

  const quickCategoryOptions = CATEGORIES_BY_TYPE[contentType] || CATEGORIES_BY_TYPE.mod;
  const quickCategoryValue = useMemo(() => {
    if (includedCategories.length === 0) return '';
    if (
      includedCategories.length === 1 &&
      quickCategoryOptions.some((c) => c.id === includedCategories[0])
    ) {
      return includedCategories[0];
    }
    return '__custom__';
  }, [includedCategories, quickCategoryOptions]);

  const activeChips = useMemo(() => {
    const chips: Array<{
      key: string;
      label: string;
      variant: 'default' | 'exclude';
      onRemove: () => void;
    }> = [];

    if (!filterLocked) {
      for (const ld of effectiveLoaders) {
        chips.push({
          key: `loader:${ld}`,
          label: `Loader: ${formatLoaderLabel(ld)}`,
          variant: 'default',
          onRemove: () => handleToggleLoader(ld),
        });
      }
      for (const gv of effectiveGameVersions) {
        chips.push({
          key: `mc:${gv}`,
          label: `MC: ${gv}`,
          variant: 'default',
          onRemove: () => handleToggleGameVersion(gv),
        });
      }
    }
    const defaultEnv: ContentEnvironmentFilter =
      contentType === 'mod' ? 'server' : 'all';
    if (
      contentType !== 'datapack' &&
      contentType !== 'resourcepack' &&
      environment !== 'all' &&
      environment !== defaultEnv
    ) {
      const envOpt = ENVIRONMENT_FILTER_OPTIONS.find((e) => e.id === environment);
      chips.push({
        key: `env:${environment}`,
        label: `ฝั่ง: ${envOpt?.shortLabel || environment}`,
        variant: 'default',
        onRemove: () => {
          setEnvironment(defaultEnv);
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
    <div className="space-y-3.5">
      {/* Unified Search & Type Toolbar Panel */}
      <section className="panel p-3.5 space-y-3">
        {/* Top Row: 5 Content Type Tabs + Provider Switch + View Mode Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap"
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
                  className={`btn btn-sm shrink-0 ${
                    active ? 'btn-primary' : 'btn-secondary'
                  }`}
                >
                  <span>{item.label}</span>
                </TactileButton>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <div
              className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5 text-xs"
              role="group"
              aria-label="แหล่งเนื้อหา"
            >
              <button
                type="button"
                aria-pressed={provider === 'modrinth'}
                onClick={() => {
                  setProvider('modrinth');
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  provider === 'modrinth'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Modrinth
              </button>
              <button
                type="button"
                aria-pressed={provider === 'curseforge'}
                onClick={() => {
                  setProvider('curseforge');
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  provider === 'curseforge'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title={
                  providerStatus.curseforge.configured
                    ? 'CurseForge'
                    : 'CurseForge (ต้องตั้งค่า API Key)'
                }
              >
                CurseForge{providerStatus.curseforge.configured ? '' : ' *'}
              </button>
            </div>

            <div
              className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5"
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
                aria-label="มุมมองการ์ด"
                title="มุมมองการ์ด"
                className={`inline-flex items-center justify-center w-8 h-7 rounded-md cursor-pointer transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icons.LayoutGrid size={14} />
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
                aria-label="มุมมองรายการ"
                title="มุมมองรายการ"
                className={`inline-flex items-center justify-center w-8 h-7 rounded-md cursor-pointer transition-colors ${
                  viewMode === 'list'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icons.List size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Row: Search Input + Quick Category + Sort + Filter Drawer Button */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setDebouncedQuery(queryInput.trim());
            setSearchTrigger((k) => k + 1);
          }}
          className="flex flex-wrap items-center gap-2"
        >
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
            aria-label="หมวดหมู่ด่วน"
            value={quickCategoryValue}
            onChange={(e) => {
              const val = e.target.value;
              if (val === '__custom__') return;
              if (!val) {
                setIncludedCategories([]);
              } else {
                setExcludedCategories((prev) => prev.filter((c) => c !== val));
                setIncludedCategories([val]);
              }
              setPage(1);
            }}
          >
            {quickCategoryOptions.map((cat) => (
              <option key={cat.id || 'all'} value={cat.id}>
                {cat.label}
              </option>
            ))}
            {quickCategoryValue === '__custom__' ? (
              <option value="__custom__">
                {includedCategories.length === 1
                  ? formatCategoryLabel(includedCategories[0])
                  : `เลือก ${includedCategories.length} หมวด`}
              </option>
            ) : null}
          </select>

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
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setFilterDrawerOpen(true)}
            aria-expanded={filterDrawerOpen}
            className={`btn btn-sm min-h-[40px] shrink-0 ${
              activeFilterCount > 0
                ? 'btn-secondary border-blue-500/45'
                : 'btn-secondary'
            }`}
          >
            <Icons.SlidersHorizontal size={14} className="text-blue-400" />
            <span>ตัวกรอง</span>
            {activeFilterCount > 0 ? (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600 text-white text-[10px] font-semibold tabular-nums">
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        </form>
      </section>

      {/* Thin Server Compatibility Status + Custom Active Filter Chips */}
      {(hasServerMeta || activeChips.length > 0) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {hasServerMeta ? (
              filterLocked ? (
                <div className="inline-flex items-center gap-2 text-slate-300">
                  <span className="inline-flex items-center gap-1 text-emerald-300/90">
                    <Icons.Lock size={12} />
                    <span>
                      รองรับ {effectiveServerLoader}
                      {effectiveServerMc ? ` ${effectiveServerMc}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilterDrawerOpen(true)}
                    className="text-[11px] text-blue-400 hover:text-blue-300 bg-transparent border-0 p-0 cursor-pointer underline-offset-2 hover:underline"
                  >
                    ปรับตัวกรอง
                  </button>
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 text-slate-400">
                  <span>ปลดล็อกตัวกรองเซิร์ฟอยู่</span>
                  <button
                    type="button"
                    onClick={handleRelockServerFilters}
                    className="text-[11px] text-blue-400 hover:text-blue-300 bg-transparent border-0 p-0 cursor-pointer underline-offset-2 hover:underline"
                  >
                    ล็อกตามเซิร์ฟ
                  </button>
                </div>
              )
            ) : null}

            {activeChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={chip.onRemove}
                className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                  chip.variant === 'exclude'
                    ? 'bg-red-500/15 border-red-500/45 text-red-200 hover:bg-red-500/25'
                    : 'bg-[var(--bg-surface)] border-[var(--border-default)] text-slate-200 hover:border-[var(--border-strong)]'
                }`}
                title="คลิกเพื่อลบเงื่อนไขนี้"
              >
                <span>{chip.label}</span>
                <Icons.X size={11} className="opacity-80" />
              </button>
            ))}

            {activeChips.length > 0 ? (
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="text-[11px] text-blue-400 hover:text-blue-300 px-2 py-0.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-input)] cursor-pointer"
              >
                ล้าง
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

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
          <span>ไม่พบข้อมูล Loader/Version — กดปุ่มตัวกรองเพื่อเลือกเอง</span>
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

      {/* Active Content Download Job Progress */}
      {activeContentJob ? (
        <div className="panel border-blue-500/40 bg-[var(--bg-input)] space-y-2">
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
                เจ้าของเครื่อง (Owner) สามารถวางและทดสอบ CurseForge Core API Key ได้ทันทีที่หน้า{' '}
                <strong className="text-slate-100">ตั้งค่าระบบ → API &amp; การเชื่อมต่อ</strong>{' '}
                (ระบบบันทึกลง <code className="mono">.env</code> และมีผลทันทีโดยไม่ต้องรีสตาร์ต)
              </p>
            </div>
          </div>

          <ol className="text-xs text-slate-200 space-y-1.5 pl-5 m-0 list-decimal">
            <li>
              ขอ Core API Key ฟรี (ขึ้นต้นด้วย <code className="mono text-amber-300">$2a$10$</code>) ได้ที่{' '}
              <a
                href="https://console.curseforge.com/#/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 hover:underline"
              >
                console.curseforge.com/#/api-keys
              </a>
            </li>
            <li>
              ไปที่ <strong className="text-slate-100">ตั้งค่าระบบ → API &amp; การเชื่อมต่อ</strong> วางคีย์ กดทดสอบ แล้วกดบันทึก
            </li>
            <li>กลับมาเลือก CurseForge ในหน้านี้ได้ทันที</li>
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenIntegrations ? (
              <TactileButton
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onOpenIntegrations}
              >
                <Icons.Key size={14} />
                <span>ไปตั้งค่า API Key</span>
              </TactileButton>
            ) : null}
            <TactileButton
              type="button"
              className={`btn btn-sm ${onOpenIntegrations ? 'btn-secondary' : 'btn-primary'}`}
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
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="panel space-y-3 animate-pulse bg-[var(--bg-surface)]"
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
            ไม่พบโปรเจกต์
          </h3>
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
                <span>ล้างตัวกรอง</span>
              </TactileButton>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className={
            viewMode === 'list'
              ? 'space-y-2.5'
              : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5'
          }
        >
          {displayedHits.map((hit) => {
            const isInstalled = installedProjectIds.has(hit.id);
            const isClientOnly = hit.serverSide === 'unsupported';
            const isServerOnly =
              hit.clientSide === 'unsupported' && !isClientOnly;
            const taskKey = `${serverName}:${provider}:${hit.id}`;
            const queueIndex = installQueue.findIndex(
              (item) => item.key === taskKey,
            );
            const isActiveInstall =
              queueIndex === 0 || resourcePackBusyId === hit.id;
            const isQueuedInstall = queueIndex > 0;

            const displayCategories = (
              hit.displayCategories && hit.displayCategories.length > 0
                ? hit.displayCategories
                : hit.categories || []
            ).slice(0, 2);
            const mcRange = !filterLocked
              ? formatGameVersionRange(hit.gameVersions)
              : '';
            const updatedLabel = formatRelativeOrDate(hit.dateModified);
            const manualSafeUrl = hit.manualDownloadUrl
              ? sanitizeSafeUrl(hit.manualDownloadUrl)
              : null;

            const singleActionButton =
              hit.downloadRestricted && manualSafeUrl ? (
                <a
                  href={manualSafeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="btn btn-warning btn-sm inline-flex shrink-0"
                  title="หลังโหลด .jar แล้ว ให้นำไปอัปโหลดลง mods/ ในแท็บ ไฟล์"
                >
                  <span>โหลดเอง ↗</span>
                </a>
              ) : contentType === 'modpack' ? (
                <TactileButton
                  type="button"
                  className="btn btn-primary btn-sm shrink-0"
                  onClick={(e) => handleCardPrimaryAction(e, hit, isInstalled)}
                >
                  <Icons.Plus size={14} />
                  <span>สร้างเซิร์ฟ</span>
                </TactileButton>
              ) : isClientOnly && contentType !== 'resourcepack' ? (
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm shrink-0"
                  onClick={(e) => handleCardPrimaryAction(e, hit, isInstalled)}
                >
                  <span>ดูรายละเอียด</span>
                </TactileButton>
              ) : isActiveInstall ? (
                <TactileButton
                  type="button"
                  className="btn btn-primary btn-sm shrink-0"
                  pending
                  pendingText="กำลังลง..."
                  disabled
                  onClick={(e) => e.stopPropagation()}
                >
                  <span>กำลังลง...</span>
                </TactileButton>
              ) : isQueuedInstall ? (
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm shrink-0"
                  disabled
                  onClick={(e) => e.stopPropagation()}
                >
                  <span>รอคิว...</span>
                </TactileButton>
              ) : isInstalled ? (
                <TactileButton
                  type="button"
                  className="btn btn-success btn-sm shrink-0"
                  onClick={(e) => handleCardPrimaryAction(e, hit, true)}
                >
                  <span>ลงแล้ว ✓</span>
                </TactileButton>
              ) : (
                <TactileButton
                  type="button"
                  className="btn btn-primary btn-sm shrink-0"
                  onClick={(e) => handleCardPrimaryAction(e, hit, false)}
                >
                  <Icons.Download size={14} />
                  <span>ติดตั้ง</span>
                </TactileButton>
              );

            const metaLine = (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                <span title="ยอดดาวน์โหลดทั้งหมด">
                  ⬇{' '}
                  <strong className="text-slate-200">
                    {formatCompactNumber(hit.downloads)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span title={`อัปเดตล่าสุด: ${hit.dateModified || '-'}`}>
                  {updatedLabel}
                </span>
                {mcRange ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-300">{mcRange}</span>
                  </>
                ) : null}
                {isClientOnly && contentType !== 'resourcepack' ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded border border-amber-500/40 bg-amber-500/15 text-amber-300 font-medium">
                    Client-only ⚠
                  </span>
                ) : null}
                {hit.downloadRestricted ? (
                  <span className="inline-flex items-center px-1.5 py-0.2 rounded border border-amber-500/40 bg-amber-500/15 text-amber-300 font-medium">
                    โหลดเอง
                  </span>
                ) : null}
              </div>
            );

            const bottomLeftTags = (
              <div className="flex items-center gap-1 min-w-0 overflow-hidden">
                {isServerOnly ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded border border-teal-500/35 bg-teal-500/10 text-teal-300 shrink-0">
                    Server-only
                  </span>
                ) : null}
                {displayCategories.slice(0, isServerOnly ? 1 : 2).map((cat) => (
                  <span
                    key={cat}
                    className="text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-input)] text-slate-400 truncate max-w-[110px]"
                  >
                    {formatCategoryLabel(cat)}
                  </span>
                ))}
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
                  className="panel content-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer text-left"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <ContentIcon
                      iconUrl={hit.iconUrl}
                      alt={hit.title}
                      size={48}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                        <h3 className="text-sm font-semibold text-slate-100 truncate m-0">
                          {hit.title}
                        </h3>
                        <span className="text-xs text-slate-400 truncate">
                          โดย {hit.author || 'ไม่ระบุ'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed line-clamp-2 m-0">
                        {hit.description || 'ไม่มีคำอธิบายย่อ'}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                        {metaLine}
                        {bottomLeftTags}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-end shrink-0">
                    {singleActionButton}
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
                className="panel content-card p-4 flex flex-col justify-between gap-3 cursor-pointer text-left"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <ContentIcon
                      iconUrl={hit.iconUrl}
                      alt={hit.title}
                      size={48}
                    />
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold text-slate-100 truncate m-0">
                        {hit.title}
                      </h3>
                      <div className="text-xs text-slate-400 truncate mt-0.5">
                        โดย {hit.author || 'ไม่ระบุ'}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-300 leading-relaxed line-clamp-2 m-0 min-h-[2.6em]">
                    {hit.description || 'ไม่มีคำอธิบายย่อ'}
                  </p>

                  {metaLine}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[var(--border-subtle)]">
                  {bottomLeftTags}
                  {singleActionButton}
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
              <span className="text-blue-300">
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

      {/* Slide-over Filter Drawer (All Screen Sizes) */}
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
        pageLimit={pageLimit}
        open={filterDrawerOpen}
        activeFilterCount={activeFilterCount}
        totalHits={totalHits}
        onClose={() => setFilterDrawerOpen(false)}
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
        onChangePageLimit={(limit) => {
          setPageLimit(limit);
          setPage(1);
        }}
        onResetAll={handleResetAllFilters}
      />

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
    </div>
  );
}
