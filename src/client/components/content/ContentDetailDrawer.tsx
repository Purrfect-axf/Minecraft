import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ContentProjectDetail,
  ContentProviderId,
  ContentVersionItem,
  JobProgress,
  ServerSummary,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { SafeMarkdown, sanitizeSafeUrl } from '../../lib/safe-markdown.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';
import {
  ContentIcon,
  formatBytes,
  formatCompactNumber,
  formatLoaderLabel,
  formatRelativeOrDate,
  formatShortDate,
  formatSideLabel,
  getEnvironmentBadge,
  getLoaderBadgeClass,
} from './content-utils.tsx';
import { GalleryLightbox } from './GalleryLightbox.tsx';
import { ModpackServerForm } from './ModpackServerForm.tsx';

export type DrawerInitialAction = 'view' | 'modpack-form';

export function ContentDetailDrawer({
  provider = 'modrinth',
  projectId,
  initialAction = 'view',
  serverName,
  serverSummary,
  serverLoader,
  serverGameVersion,
  existingServerNames,
  ramTotalGb,
  activeJob,
  installedProjectIds,
  onSelectProject,
  onClose,
  onInstalled,
  onServerCreated,
  onConfirm,
  onToast,
}: {
  provider?: ContentProviderId;
  projectId: string | null;
  initialAction?: DrawerInitialAction;
  serverName: string;
  serverSummary: ServerSummary | null;
  serverLoader?: string;
  serverGameVersion?: string;
  existingServerNames: string[];
  ramTotalGb: number | null;
  activeJob: JobProgress | null;
  installedProjectIds: Set<string>;
  onSelectProject?: (nextProjectId: string) => void;
  onClose: () => void;
  onInstalled: () => void;
  onServerCreated: (serverName: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [project, setProject] = useState<ContentProjectDetail | null>(null);
  const [versions, setVersions] = useState<ContentVersionItem[]>([]);

  const [drawerTab, setDrawerTab] = useState<'body' | 'gallery' | 'versions'>('body');
  const [channelFilter, setChannelFilter] = useState<'all' | 'release' | 'beta' | 'alpha'>('all');
  const [showAllGameVersions, setShowAllGameVersions] = useState(false);
  const [expandedChangelogId, setExpandedChangelogId] = useState<string | null>(null);
  const [copiedHashKey, setCopiedHashKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [mcFilter, setMcFilter] = useState('');
  const [loaderFilter, setLoaderFilter] = useState('');
  const [selectedVersionId, setSelectedVersionId] = useState<string>('');
  const [selectedDepIds, setSelectedDepIds] = useState<Set<string>>(new Set());

  const [requireResourcePack, setRequireResourcePack] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [modpackFormOpen, setModpackFormOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!projectId) {
      setProject(null);
      setVersions([]);
      setLoadError('');
      setLightboxIndex(null);
      setModpackFormOpen(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setDrawerTab('body');
    setChannelFilter('all');
    setShowAllGameVersions(false);
    setExpandedChangelogId(null);
    setCopiedHashKey(null);
    setRequireResourcePack(false);
    setModpackFormOpen(initialAction === 'modpack-form');

    Promise.all([
      apiGet<{ project: ContentProjectDetail }>(
        `/api/content/${provider}/projects/${encodeURIComponent(projectId)}`,
      ),
      apiGet<{ versions: ContentVersionItem[] }>(
        `/api/content/${provider}/projects/${encodeURIComponent(projectId)}/versions`,
      ),
    ])
      .then(([projRes, verRes]) => {
        if (cancelled) return;
        const proj = projRes.project;
        const verList = verRes.versions || [];
        setProject(proj);
        setVersions(verList);

        const hasServerMc = Boolean(
          serverGameVersion &&
            verList.some((v) => v.gameVersions.includes(serverGameVersion)),
        );
        const hasServerLoader = Boolean(
          serverLoader &&
            proj.projectType !== 'datapack' &&
            proj.projectType !== 'resourcepack' &&
            verList.some((v) =>
              v.loaders.some((l) => l.toLowerCase() === serverLoader.toLowerCase()),
            ),
        );

        setMcFilter(hasServerMc ? serverGameVersion! : '');
        setLoaderFilter(hasServerLoader ? serverLoader!.toLowerCase() : '');

        if (proj.projectType === 'modpack' && initialAction === 'modpack-form') {
          setModpackFormOpen(true);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError((err as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

      return () => {
      cancelled = true;
    };
  }, [provider, projectId, initialAction, serverGameVersion, serverLoader, reloadKey]);

  // Esc key closes drawer only if lightbox is closed
  useEffect(() => {
    if (!projectId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && lightboxIndex === null && !installing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [projectId, lightboxIndex, installing, onClose]);

  const availableMcVersions = useMemo(() => {
    const set = new Set<string>();
    for (const v of versions) {
      for (const gv of v.gameVersions) set.add(gv);
    }
    return [...set];
  }, [versions]);

  const availableLoaders = useMemo(() => {
    const set = new Set<string>();
    for (const v of versions) {
      for (const l of v.loaders) set.add(l.toLowerCase());
    }
    return [...set];
  }, [versions]);

  const filteredVersions = useMemo(() => {
    return versions.filter((v) => {
      if (channelFilter !== 'all' && v.versionType.toLowerCase() !== channelFilter) {
        return false;
      }
      if (mcFilter && !v.gameVersions.includes(mcFilter)) {
        return false;
      }
      if (
        loaderFilter &&
        !v.loaders.some((l) => l.toLowerCase() === loaderFilter.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [versions, channelFilter, mcFilter, loaderFilter]);

  useEffect(() => {
    if (filteredVersions.length === 0) {
      setSelectedVersionId('');
      return;
    }
    if (!filteredVersions.some((v) => v.id === selectedVersionId)) {
      const preferred =
        filteredVersions.find((v) => v.versionType === 'release') ||
        filteredVersions[0];
      setSelectedVersionId(preferred.id);
    }
  }, [filteredVersions, selectedVersionId]);

  const selectedVersion = useMemo(
    () => filteredVersions.find((v) => v.id === selectedVersionId) || null,
    [filteredVersions, selectedVersionId],
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyHash = async (key: string, hashValue: string) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(hashValue);
      } else {
        throw new Error('Clipboard unavailable');
      }
      setCopiedHashKey(key);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedHashKey((cur) => (cur === key ? null : cur));
      }, 1800);
    } catch {
      onToast('error', 'ไม่สามารถคัดลอกแฮชอัตโนมัติได้');
    }
  };

  const requiredDeps = useMemo(() => {
    if (!selectedVersion) return [];
    const seen = new Set<string>();
    return selectedVersion.dependencies.filter((d) => {
      if (d.dependencyType !== 'required' || !d.projectId) return false;
      if (seen.has(d.projectId)) return false;
      seen.add(d.projectId);
      return true;
    });
  }, [selectedVersion]);

  const optionalDeps = useMemo(() => {
    if (!selectedVersion) return [];
    const reqIds = new Set(requiredDeps.map((d) => d.projectId));
    const seen = new Set<string>();
    return selectedVersion.dependencies.filter((d) => {
      if (
        (d.dependencyType !== 'optional' && d.dependencyType !== 'embedded') ||
        !d.projectId
      ) {
        return false;
      }
      if (reqIds.has(d.projectId) || seen.has(d.projectId)) return false;
      seen.add(d.projectId);
      return true;
    });
  }, [selectedVersion, requiredDeps]);

  const incompatibleDeps = useMemo(() => {
    if (!selectedVersion) return [];
    const seen = new Set<string>();
    return selectedVersion.dependencies.filter((d) => {
      if (d.dependencyType !== 'incompatible' || !d.projectId) return false;
      if (seen.has(d.projectId)) return false;
      seen.add(d.projectId);
      return true;
    });
  }, [selectedVersion]);

  useEffect(() => {
    setSelectedDepIds(new Set(requiredDeps.map((d) => d.projectId)));
  }, [requiredDeps]);

  const displayProjectCategories = useMemo(() => {
    if (!project) return [];
    const loaderSet = new Set((project.loaders || []).map((l) => l.toLowerCase()));
    return (project.categories || []).filter(
      (c) => !loaderSet.has(c.toLowerCase()),
    );
  }, [project]);

  if (!projectId) return null;

  const primaryFile = selectedVersion
    ? selectedVersion.files.find((f) => f.primary) || selectedVersion.files[0]
    : undefined;

  const depsToInstallCount = requiredDeps.filter(
    (d) => selectedDepIds.has(d.projectId) && !installedProjectIds.has(d.projectId),
  ).length;

  const handleInstallSelected = async () => {
    if (!project || installing) return;

    if (project.projectType === 'resourcepack') {
      const confirmRes = await onConfirm({
        title: 'ยืนยันตั้งค่า Resource Pack',
        description: `ต้องการตั้งค่า Resource Pack "${project.title}" ให้เซิร์ฟเวอร์ "${serverName}" ใช่หรือไม่? (ค่า resource-pack เดิมใน server.properties จะถูกแทนที่)`,
        confirmLabel: 'ใช้กับเซิร์ฟเวอร์',
        variant: 'primary',
      });
      if (!confirmRes.confirmed) return;
    } else if (project.serverSide === 'unsupported') {
      const confirmRes = await onConfirm({
        title: 'คำเตือน: ม็อดฝั่ง Client-only',
        description: `"${project.title}" ระบุว่ารองรับเฉพาะฝั่ง Client การลงในเซิร์ฟเวอร์อาจทำให้เซิร์ฟเวอร์แครช ต้องการติดตั้งต่อหรือไม่?`,
        confirmLabel: 'ยืนยันติดตั้งต่อ',
        variant: 'warning',
      });
      if (!confirmRes.confirmed) return;
    }

    setInstalling(true);
    try {
      const res = await apiPost<{
        title: string;
        fileName: string;
        installedFiles?: Array<{ fileName: string }>;
      }>('/api/content/install', {
        serverName,
        provider,
        projectId: project.id,
        versionId: selectedVersion?.id,
        loader:
          project.projectType === 'datapack' || project.projectType === 'resourcepack'
            ? undefined
            : loaderFilter || serverLoader,
        gameVersion: mcFilter || serverGameVersion,
        installDependencies: selectedDepIds.size > 0,
        dependencyProjectIds: [...selectedDepIds],
        requireResourcePack:
          project.projectType === 'resourcepack' ? requireResourcePack : undefined,
      });

      const fileCount = res.installedFiles?.length || 1;
      onToast(
        'success',
        project.projectType === 'resourcepack'
          ? `ตั้งค่า Resource Pack "${res.title}" ลง server.properties แล้ว`
          : `ติดตั้ง "${res.title}" สำเร็จ (${fileCount} ไฟล์)`,
      );
      onInstalled();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setInstalling(false);
    }
  };

  const toggleDep = (depId: string) => {
    setSelectedDepIds((prev) => {
      const next = new Set(prev);
      if (next.has(depId)) next.delete(depId);
      else next.add(depId);
      return next;
    });
  };

  const activeInstallJob =
    activeJob &&
    activeJob.kind === 'content_install' &&
    activeJob.serverName === serverName &&
    activeJob.status !== 'done' &&
    activeJob.status !== 'error'
      ? activeJob
      : null;

  const activeProvider = project?.provider || provider;
  const providerLabel = activeProvider === 'curseforge' ? 'CurseForge' : 'Modrinth';
  const fallbackProjectUrl = project
    ? activeProvider === 'curseforge'
      ? `https://www.curseforge.com/minecraft/${
          project.projectType === 'modpack'
            ? 'modpacks'
            : project.projectType === 'resourcepack'
              ? 'texture-packs'
              : project.projectType === 'datapack'
                ? 'data-packs'
                : project.projectType === 'plugin'
                  ? 'bukkit-plugins'
                  : 'mc-mods'
        }/${encodeURIComponent(project.slug)}`
      : `https://modrinth.com/${encodeURIComponent(project.projectType)}/${encodeURIComponent(project.slug)}`
    : null;
  const projectPageUrl =
    (project?.websiteUrl ? sanitizeSafeUrl(project.websiteUrl) : null) ||
    fallbackProjectUrl;

  const authorText = project
    ? project.authors && project.authors.length > 0
      ? project.authors.join(', ')
      : project.author
    : null;

  const envBadge = project
    ? getEnvironmentBadge(project.clientSide, project.serverSide)
    : null;

  const externalLinks = project
    ? ([
        { label: 'Source', url: project.sourceUrl },
        { label: 'Wiki', url: project.wikiUrl },
        { label: 'Issues', url: project.issuesUrl },
        { label: 'Discord', url: project.discordUrl },
      ]
        .map((item) => ({
          label: item.label,
          href: item.url ? sanitizeSafeUrl(item.url) : null,
        }))
        .filter((x): x is { label: string; href: string } => Boolean(x.href)))
    : [];

  return (
    <>
      <div
        className="drawer-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={project ? project.title : 'รายละเอียดโปรเจกต์'}
        onClick={(e) => {
          if (e.target === e.currentTarget && !installing) onClose();
        }}
      >
        <div className="drawer-panel">
          {/* Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-default)] flex items-start justify-between gap-3 shrink-0">
            {project ? (
              <div className="flex items-start gap-3 min-w-0">
                <ContentIcon
                  iconUrl={project.iconUrl}
                  alt={project.title}
                  size={56}
                />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base sm:text-lg font-bold text-slate-100 m-0 truncate">
                      {project.title}
                    </h2>
                    {projectPageUrl ? (
                      <a
                        href={projectPageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:text-white"
                      >
                        <span>{providerLabel}</span>
                        <Icons.ExternalLink size={12} />
                      </a>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    {authorText ? <span>โดย {authorText} •</span> : null}
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Icons.Download size={12} />
                      <span>{formatCompactNumber(project.downloads)}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Icons.Heart size={12} className="text-rose-400" />
                      <span>{formatCompactNumber(project.followers)}</span>
                    </span>
                    {envBadge ? (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border ${envBadge.className}`}
                      >
                        {envBadge.isClientWarning ? (
                          <Icons.AlertTriangle size={11} />
                        ) : null}
                        <span>{envBadge.label}</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-sm font-semibold text-slate-300">
                กำลังโหลดรายละเอียด...
              </div>
            )}

            <button
              type="button"
              className="btn-icon shrink-0"
              disabled={installing}
              onClick={onClose}
              aria-label="ปิดรายละเอียดโปรเจกต์"
            >
              <Icons.X size={18} />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-20 rounded-lg bg-slate-800/70" />
                <div className="h-6 w-1/2 rounded bg-slate-800/70" />
                <div className="h-32 rounded-lg bg-slate-800/70" />
              </div>
            ) : loadError ? (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 space-y-3 text-center">
                <p className="text-sm text-red-200 m-0">{loadError}</p>
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setReloadKey((k) => k + 1)}
                >
                  <Icons.Refresh size={14} />
                  <span>ลองใหม่</span>
                </TactileButton>
              </div>
            ) : project ? (
              <>
                {/* Metadata Summary Grid */}
                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3.5 space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-500">ดาวน์โหลด</div>
                      <div className="font-semibold text-slate-100 tabular-nums mt-0.5">
                        {Number(project.downloads || 0).toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">ผู้ติดตาม</div>
                      <div className="font-semibold text-slate-100 tabular-nums mt-0.5">
                        {Number(project.followers || 0).toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">อัปเดตล่าสุด</div>
                      <div
                        className="font-medium text-slate-200 mt-0.5"
                        title={project.updated}
                      >
                        {formatRelativeOrDate(project.updated)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">เผยแพร่ครั้งแรก</div>
                      <div
                        className="font-medium text-slate-200 mt-0.5"
                        title={project.published}
                      >
                        {formatShortDate(project.published)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-2.5 border-t border-slate-800/80">
                    <div>
                      <span className="text-[11px] text-slate-500 block">
                        ผู้พัฒนา
                      </span>
                      <span className="text-slate-200 font-medium break-words">
                        {authorText || 'ไม่ระบุ'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">
                        License
                      </span>
                      <span className="text-slate-200 font-medium">
                        {project.license
                          ? project.license.name || project.license.id
                          : 'ไม่ระบุ'}
                      </span>
                    </div>
                    <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-500">Environment:</span>
                      <span className="px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-secondary)] text-slate-300">
                        Server: {formatSideLabel(project.serverSide)}
                      </span>
                      <span className="px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-secondary)] text-slate-300">
                        Client: {formatSideLabel(project.clientSide)}
                      </span>
                    </div>
                  </div>

                  {project.loaders.length > 0 ||
                  project.gameVersions.length > 0 ||
                  displayProjectCategories.length > 0 ? (
                    <div className="space-y-2 pt-2.5 border-t border-slate-800/80">
                      {project.loaders.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-slate-500 mr-1">
                            Loaders:
                          </span>
                          {project.loaders.map((ld) => (
                            <span
                              key={ld}
                              className={`text-[11px] font-medium px-2 py-0.5 rounded border ${getLoaderBadgeClass(ld)}`}
                            >
                              {formatLoaderLabel(ld)}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {project.gameVersions.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-slate-500 mr-1">
                            MC Versions:
                          </span>
                          {(showAllGameVersions
                            ? project.gameVersions
                            : project.gameVersions.slice(0, 8)
                          ).map((gv) => {
                            const matchesServer =
                              Boolean(serverGameVersion) &&
                              gv === serverGameVersion;
                            return (
                              <span
                                key={gv}
                                className={`text-[11px] px-1.5 py-0.5 rounded border mono ${
                                  matchesServer
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 font-semibold'
                                    : 'bg-[var(--bg-secondary)] text-slate-300 border-slate-700/80'
                                }`}
                                title={
                                  matchesServer
                                    ? `ตรงกับเซิร์ฟเวอร์ (${serverGameVersion})`
                                    : undefined
                                }
                              >
                                {gv}
                              </span>
                            );
                          })}
                          {project.gameVersions.length > 8 ? (
                            <button
                              type="button"
                              onClick={() => setShowAllGameVersions((v) => !v)}
                              className="text-[11px] text-blue-400 hover:text-blue-300 px-1.5 py-0.5 rounded border border-slate-700/80 bg-[var(--bg-secondary)] cursor-pointer"
                            >
                              {showAllGameVersions
                                ? 'ย่อลง'
                                : `+${project.gameVersions.length - 8} เวอร์ชันทั้งหมด`}
                            </button>
                          ) : null}
                        </div>
                      ) : null}

                      {displayProjectCategories.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-slate-500 mr-1">
                            หมวดหมู่:
                          </span>
                          {displayProjectCategories.map((cat) => (
                            <span
                              key={cat}
                              className="text-[11px] px-2 py-0.5 rounded border border-slate-700/80 bg-[var(--bg-secondary)] text-slate-400"
                            >
                              {cat}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Modpack New Server Mini-Form when expanded */}
                {project.projectType === 'modpack' && modpackFormOpen ? (
                  <ModpackServerForm
                    projectId={project.id}
                    projectTitle={project.title}
                    version={selectedVersion}
                    existingServerNames={existingServerNames}
                    ramTotalGb={ramTotalGb}
                    activeJob={activeJob}
                    onServerCreated={(newName) => {
                      onServerCreated(newName);
                      onClose();
                    }}
                    onToast={onToast}
                    onCancel={() => setModpackFormOpen(false)}
                  />
                ) : null}

                {/* Drawer Inner Tabs (3 tabs) */}
                <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] pb-2">
                  <button
                    type="button"
                    onClick={() => setDrawerTab('body')}
                    className={`btn btn-sm ${
                      drawerTab === 'body' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    รายละเอียด
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('gallery')}
                    className={`btn btn-sm ${
                      drawerTab === 'gallery' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    แกลเลอรี ({project.gallery.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('versions')}
                    className={`btn btn-sm ${
                      drawerTab === 'versions' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    เวอร์ชัน &amp; Changelog ({versions.length})
                  </button>
                </div>

                {drawerTab === 'body' ? (
                  <div className="space-y-4">
                    <SafeMarkdown content={project.body || project.description} />

                    {externalLinks.length > 0 ? (
                      <div className="pt-3 border-t border-[var(--border-default)] flex flex-wrap items-center gap-2 text-xs">
                        {externalLinks.map((lnk) => (
                          <a
                            key={lnk.label}
                            href={lnk.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-default)] bg-[var(--bg-input)] text-blue-300 hover:border-blue-500/60"
                          >
                            <span>{lnk.label}</span>
                            <Icons.ExternalLink size={11} />
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : drawerTab === 'gallery' ? (
                  project.gallery.length === 0 ? (
                    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-6 text-center text-xs text-slate-400">
                      โปรเจกต์นี้ไม่มีรูปภาพในแกลเลอรี
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {project.gallery.map((item, idx) => {
                        const safeThumb = sanitizeSafeUrl(item.url);
                        if (!safeThumb) return null;
                        return (
                          <div
                            key={`${safeThumb}-${idx}`}
                            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] overflow-hidden flex flex-col"
                          >
                            <button
                              type="button"
                              title={item.title || `รูปภาพที่ ${idx + 1}`}
                              onClick={() => setLightboxIndex(idx)}
                              className="group relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)] border-0 p-0 cursor-pointer text-left"
                            >
                              <img
                                src={safeThumb}
                                alt={item.title || project.title}
                                loading="lazy"
                                className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                              />
                              {item.featured ? (
                                <span className="absolute top-2 left-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/90 text-slate-950">
                                  Featured
                                </span>
                              ) : null}
                            </button>
                            {(item.title || item.description) ? (
                              <div className="p-2.5 space-y-1 border-t border-slate-800/80">
                                {item.title ? (
                                  <div className="text-xs font-semibold text-slate-100">
                                    {item.title}
                                  </div>
                                ) : null}
                                {item.description ? (
                                  <p className="text-[11px] text-slate-400 m-0 leading-relaxed">
                                    {item.description}
                                  </p>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : (
                  <div className="space-y-3">
                    {/* Version Filters */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['all', 'release', 'beta', 'alpha'] as const).map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => setChannelFilter(ch)}
                            className={`btn btn-xs ${
                              channelFilter === ch ? 'btn-primary' : 'btn-secondary'
                            }`}
                          >
                            {ch === 'all'
                              ? 'ทั้งหมด'
                              : ch[0].toUpperCase() + ch.slice(1)}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {availableMcVersions.length > 0 ? (
                          <select
                            className="input text-xs min-h-[34px] py-1 w-auto"
                            value={mcFilter}
                            onChange={(e) => setMcFilter(e.target.value)}
                            aria-label="กรองตาม MC Version"
                          >
                            <option value="">MC: ทั้งหมด</option>
                            {availableMcVersions.map((gv) => (
                              <option key={gv} value={gv}>
                                MC: {gv}
                              </option>
                            ))}
                          </select>
                        ) : null}

                        {availableLoaders.length > 0 &&
                        project.projectType !== 'datapack' &&
                        project.projectType !== 'resourcepack' ? (
                          <select
                            className="input text-xs min-h-[34px] py-1 w-auto"
                            value={loaderFilter}
                            onChange={(e) => setLoaderFilter(e.target.value)}
                            aria-label="กรองตาม Loader"
                          >
                            <option value="">Loader: ทั้งหมด</option>
                            {availableLoaders.map((ld) => (
                              <option key={ld} value={ld}>
                                {ld}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                    </div>

                    {/* Versions List */}
                    {filteredVersions.length === 0 ? (
                      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-4 text-center space-y-2">
                        <p className="text-xs text-slate-400 m-0">
                          ไม่พบเวอร์ชันที่ตรงกับตัวกรองที่เลือก
                        </p>
                        {(mcFilter || loaderFilter || channelFilter !== 'all') ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => {
                              setChannelFilter('all');
                              setMcFilter('');
                              setLoaderFilter('');
                            }}
                          >
                            แสดงทุกเวอร์ชัน
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[28rem] overflow-y-auto pr-1">
                        {filteredVersions.map((ver) => {
                          const file = ver.files.find((f) => f.primary) || ver.files[0];
                          const selected = ver.id === selectedVersion?.id;
                          const badgeColor =
                            ver.versionType === 'release'
                              ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                              : ver.versionType === 'beta'
                                ? 'text-amber-300 border-amber-500/40 bg-amber-500/10'
                                : 'text-red-300 border-red-500/40 bg-red-500/10';
                          const hasChangelog = Boolean(ver.changelog && ver.changelog.trim());
                          const changelogOpen = expandedChangelogId === ver.id;
                          const fileHashes = file
                            ? ([
                                { algo: 'SHA-1', value: file.hashes?.sha1 },
                                { algo: 'SHA-512', value: file.hashes?.sha512 },
                                { algo: 'MD5', value: file.hashes?.md5 },
                              ].filter(
                                (h): h is { algo: string; value: string } =>
                                  Boolean(h.value),
                              ))
                            : [];
                          return (
                            <div
                              key={ver.id}
                              className={`rounded-lg border p-2.5 transition-colors space-y-2 ${
                                selected
                                  ? 'border-blue-500 bg-blue-500/10'
                                  : 'border-[var(--border-default)] bg-[var(--bg-input)] hover:border-[var(--border-default)]'
                              }`}
                            >
                              <label className="flex items-start gap-2.5 cursor-pointer">
                                <input
                                  type="radio"
                                  name="selected-content-version"
                                  checked={selected}
                                  onChange={() => setSelectedVersionId(ver.id)}
                                  className="mt-1 accent-blue-500"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-sm font-semibold text-slate-100 mono">
                                      {ver.versionNumber}
                                    </span>
                                    <span
                                      className={`text-[10px] px-1.5 py-0.5 rounded border uppercase font-semibold ${badgeColor}`}
                                    >
                                      {ver.versionType}
                                    </span>
                                    {file ? (
                                      <span className="text-xs text-slate-400 mono truncate">
                                        • {file.filename}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="text-[11px] text-slate-400 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                                    {file ? <span>{formatBytes(file.size)}</span> : null}
                                    {Number.isFinite(ver.downloads) ? (
                                      <span className="inline-flex items-center gap-1">
                                        <span>• ⬇ {formatCompactNumber(ver.downloads)}</span>
                                      </span>
                                    ) : null}
                                    {ver.loaders.length > 0 ? (
                                      <span>
                                        • {ver.loaders.map(formatLoaderLabel).join(', ')}
                                      </span>
                                    ) : null}
                                    {ver.gameVersions.length > 0 ? (
                                      <span>
                                        • {ver.gameVersions.slice(0, 4).join(', ')}
                                        {ver.gameVersions.length > 4 ? '…' : ''}
                                      </span>
                                    ) : null}
                                    <span>• {formatShortDate(ver.datePublished)}</span>
                                  </div>
                                </div>
                              </label>

                              {(hasChangelog || fileHashes.length > 0) ? (
                                <div className="pl-6 space-y-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {hasChangelog ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedChangelogId((cur) =>
                                            cur === ver.id ? null : ver.id,
                                          )
                                        }
                                        className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-secondary)] text-slate-300 hover:text-white cursor-pointer"
                                      >
                                        <Icons.FileText size={11} />
                                        <span>Changelog</span>
                                        {changelogOpen ? (
                                          <Icons.ChevronUp size={11} />
                                        ) : (
                                          <Icons.ChevronDown size={11} />
                                        )}
                                      </button>
                                    ) : null}

                                    {fileHashes.map((h) => {
                                      const copyKey = `${ver.id}-${h.algo}`;
                                      const isCopied = copiedHashKey === copyKey;
                                      return (
                                        <button
                                          key={h.algo}
                                          type="button"
                                          title={`${h.algo}: ${h.value} (คลิกเพื่อคัดลอก)`}
                                          onClick={() => handleCopyHash(copyKey, h.value)}
                                          className="inline-flex items-center gap-1 text-[10px] mono px-1.5 py-0.5 rounded border border-slate-700/80 bg-[var(--bg-canvas)] text-slate-400 hover:text-slate-100 hover:border-slate-500 cursor-pointer"
                                        >
                                          {isCopied ? (
                                            <>
                                              <Icons.Check
                                                size={10}
                                                className="text-emerald-400"
                                              />
                                              <span className="text-emerald-300">
                                                {h.algo} คัดลอกแล้ว
                                              </span>
                                            </>
                                          ) : (
                                            <>
                                              <Icons.Copy size={10} />
                                              <span>
                                                {h.algo}: {h.value.slice(0, 8)}…
                                              </span>
                                            </>
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>

                                  {changelogOpen ? (
                                    <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-terminal)] p-2.5 text-xs">
                                      <SafeMarkdown content={ver.changelog} />
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Required Dependencies Checklist */}
                    {requiredDeps.length > 0 ? (
                      <div className="space-y-2 pt-2 border-t border-[var(--border-default)]">
                        <div className="text-xs font-medium text-slate-300">
                          Required Dependencies
                        </div>
                        <div className="space-y-1.5">
                          {requiredDeps.map((dep) => {
                            const checked = selectedDepIds.has(dep.projectId);
                            const alreadyInstalled = installedProjectIds.has(dep.projectId);
                            return (
                              <div
                                key={dep.projectId}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 min-h-[44px]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={installing}
                                    onChange={() => toggleDep(dep.projectId)}
                                    aria-label={`เลือกติดตั้ง ${dep.title || dep.projectId}`}
                                    className="w-4 h-4 accent-blue-500 shrink-0 cursor-pointer"
                                  />
                                  {onSelectProject ? (
                                    <button
                                      type="button"
                                      onClick={() => onSelectProject(dep.projectId)}
                                      className="text-xs font-medium text-blue-300 hover:text-blue-200 hover:underline truncate text-left bg-transparent border-0 p-0 cursor-pointer"
                                      title="คลิกเพื่อดูรายละเอียด Dependency นี้"
                                    >
                                      {dep.title || dep.projectId} (จำเป็น)
                                    </button>
                                  ) : (
                                    <span className="text-xs font-medium text-slate-200 truncate">
                                      {dep.title || dep.projectId} (จำเป็น)
                                    </span>
                                  )}
                                </div>
                                {alreadyInstalled ? (
                                  <span
                                    className="text-[11px] px-2 py-0.5 rounded-full border font-medium shrink-0"
                                    style={{
                                      color: 'var(--status-online)',
                                      backgroundColor: 'var(--status-online-bg)',
                                      borderColor: 'var(--status-online-border)',
                                    }}
                                  >
                                    ติดตั้งอยู่แล้ว ✓
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-blue-300 shrink-0">
                                    จะดาวน์โหลดเพิ่ม
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {/* Optional & Embedded Dependencies */}
                    {optionalDeps.length > 0 ? (
                      <div className="space-y-2 pt-2 border-t border-[var(--border-default)]">
                        <div className="text-xs font-medium text-slate-300">
                          Optional / Embedded Dependencies ({optionalDeps.length})
                        </div>
                        <div className="space-y-1.5">
                          {optionalDeps.map((dep) => {
                            const alreadyInstalled = installedProjectIds.has(dep.projectId);
                            const safeIcon = dep.iconUrl
                              ? sanitizeSafeUrl(dep.iconUrl)
                              : null;
                            const typeLabel =
                              dep.dependencyType === 'embedded'
                                ? 'รวมมาในตัว'
                                : 'เสริม (Optional)';
                            return (
                              <div
                                key={`${dep.dependencyType}-${dep.projectId}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  {safeIcon ? (
                                    <img
                                      src={safeIcon}
                                      alt={dep.title || dep.projectId}
                                      className="w-5 h-5 rounded object-cover shrink-0 border border-[var(--border-default)]"
                                    />
                                  ) : null}
                                  {onSelectProject ? (
                                    <button
                                      type="button"
                                      onClick={() => onSelectProject(dep.projectId)}
                                      className="text-xs font-medium text-blue-300 hover:text-blue-200 hover:underline truncate text-left bg-transparent border-0 p-0 cursor-pointer"
                                      title="คลิกเพื่อเปิดดูโปรเจกต์นี้ใน Drawer"
                                    >
                                      {dep.title || dep.projectId}
                                    </button>
                                  ) : (
                                    <span className="text-xs font-medium text-slate-200 truncate">
                                      {dep.title || dep.projectId}
                                    </span>
                                  )}
                                  <span className="text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-secondary)] text-slate-400 shrink-0">
                                    {typeLabel}
                                  </span>
                                </div>
                                {alreadyInstalled ? (
                                  <span
                                    className="text-[11px] px-2 py-0.5 rounded-full border font-medium shrink-0"
                                    style={{
                                      color: 'var(--status-online)',
                                      backgroundColor: 'var(--status-online-bg)',
                                      borderColor: 'var(--status-online-border)',
                                    }}
                                  >
                                    ติดตั้งอยู่แล้ว ✓
                                  </span>
                                ) : onSelectProject ? (
                                  <span className="text-[11px] text-slate-400 shrink-0">
                                    คลิกดูเพิ่ม →
                                  </span>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {/* Incompatible Dependencies Warning */}
                    {incompatibleDeps.length > 0 ? (
                      <div className="space-y-2 pt-2 border-t border-[var(--border-default)]">
                        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 space-y-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-red-300">
                            <Icons.AlertTriangle size={14} />
                            <span>
                              โปรเจกต์ที่เข้ากันไม่ได้ (Incompatible ⚠) ({incompatibleDeps.length})
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {incompatibleDeps.map((dep) => {
                              const conflictInstalled = installedProjectIds.has(
                                dep.projectId,
                              );
                              return (
                                <div
                                  key={dep.projectId}
                                  className="flex items-center justify-between gap-2 rounded-md border border-red-500/30 bg-[var(--bg-input)]/90 px-2.5 py-1.5 text-xs"
                                >
                                  {onSelectProject ? (
                                    <button
                                      type="button"
                                      onClick={() => onSelectProject(dep.projectId)}
                                      className="font-medium text-red-200 hover:underline truncate text-left bg-transparent border-0 p-0 cursor-pointer"
                                    >
                                      {dep.title || dep.projectId}
                                    </button>
                                  ) : (
                                    <span className="font-medium text-red-200 truncate">
                                      {dep.title || dep.projectId}
                                    </span>
                                  )}
                                  {conflictInstalled ? (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-500/25 text-red-200 border border-red-400/50 shrink-0">
                                      ติดตั้งอยู่แล้ว — อาจชนกัน!
                                    </span>
                                  ) : (
                                    <span className="text-[10px] text-red-300/80 shrink-0">
                                      ห้ามใช้ร่วมกัน
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </>
            ) : null}
          </div>

          {/* Type-Specific Fixed Footer */}
          {project && !loading && !loadError ? (
            <div className="px-4 sm:px-5 py-3.5 border-t border-[var(--border-default)] bg-[var(--bg-sidebar)] space-y-2.5 shrink-0">
              {project.projectType === 'resourcepack' ? (
                <>
                  <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-terminal)] p-2.5 text-[11px] mono text-slate-300 space-y-1 overflow-x-auto">
                    <div className="truncate">
                      resource-pack = {primaryFile?.url || '-'}
                    </div>
                    <div className="truncate">
                      resource-pack-sha1 = {primaryFile?.hashes?.sha1 || '-'}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer min-h-[36px]">
                    <input
                      type="checkbox"
                      checked={requireResourcePack}
                      disabled={installing}
                      onChange={(e) => setRequireResourcePack(e.target.checked)}
                      className="w-4 h-4 accent-blue-500"
                    />
                    <span>บังคับให้ผู้เล่นทุกคนโหลด (require-resource-pack=true)</span>
                  </label>
                  {serverSummary && serverSummary.state !== 'offline' ? (
                    <p className="text-[11px] text-amber-300 m-0">
                      หมายเหตุ: เซิร์ฟเวอร์กำลังเปิดอยู่ ค่าจะมีผลสำหรับผู้เล่นที่เข้าใหม่หลัง Restart
                    </p>
                  ) : null}
                </>
              ) : project.projectType === 'modpack' ? (
                <div className="rounded-md border border-blue-500/35 bg-blue-500/10 px-3 py-2 text-xs text-blue-200">
                  Modpack จะถูกสร้างเป็นเซิร์ฟเวอร์ใหม่แยกต่างหาก ไม่เขียนทับเซิร์ฟเวอร์ปัจจุบัน
                </div>
              ) : project.serverSide === 'unsupported' ? (
                <div
                  className="rounded-md border px-3 py-2 text-xs flex items-center gap-2"
                  style={{
                    backgroundColor: 'var(--status-starting-bg)',
                    borderColor: 'var(--status-starting-border)',
                    color: '#fde68a',
                  }}
                >
                  <Icons.AlertTriangle size={15} />
                  <span>
                    คำเตือน: โปรเจกต์นี้รองรับเฉพาะฝั่ง Client อาจทำให้เซิร์ฟเวอร์เปิดไม่ขึ้น
                  </span>
                </div>
              ) : null}

              {activeInstallJob ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-slate-300">
                    <span className="truncate">{activeInstallJob.step}</span>
                    <span className="mono tabular-nums">{activeInstallJob.progress}%</span>
                  </div>
                  <GpuProgressBar
                    percent={activeInstallJob.progress}
                    label="กำลังติดตั้งเนื้อหา"
                  />
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <TactileButton
                  type="button"
                  className="btn btn-secondary"
                  disabled={installing}
                  onClick={onClose}
                >
                  ปิด
                </TactileButton>

                {selectedVersion?.downloadRestricted &&
                sanitizeSafeUrl(
                  selectedVersion.manualDownloadUrl ||
                    project.manualDownloadUrl ||
                    '',
                ) ? (
                  <a
                    href={
                      sanitizeSafeUrl(
                        selectedVersion.manualDownloadUrl ||
                          project.manualDownloadUrl ||
                          '',
                      )!
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-warning"
                    title="หลังโหลดไฟล์ .jar แล้ว ให้นำไปอัปโหลดลงโฟลเดอร์ mods/ ในแท็บ จัดการไฟล์"
                  >
                    <Icons.ExternalLink size={15} />
                    <span>โหลดเอง</span>
                  </a>
                ) : project.projectType === 'modpack' ? (
                  !modpackFormOpen ? (
                    <TactileButton
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setModpackFormOpen(true)}
                    >
                      <Icons.Plus size={15} />
                      <span>สร้างเซิร์ฟจาก Modpack</span>
                    </TactileButton>
                  ) : null
                ) : project.projectType === 'resourcepack' ? (
                  <TactileButton
                    type="button"
                    className="btn btn-primary"
                    pending={installing}
                    pendingText="กำลังตั้งค่า..."
                    disabled={!selectedVersion}
                    onClick={handleInstallSelected}
                  >
                    <Icons.Check size={15} />
                    <span>ใช้ Resource Pack</span>
                  </TactileButton>
                ) : (
                  <TactileButton
                    type="button"
                    className={`btn ${
                      project.serverSide === 'unsupported' ? 'btn-warning' : 'btn-primary'
                    }`}
                    pending={installing}
                    pendingText="กำลังติดตั้ง..."
                    disabled={!selectedVersion}
                    onClick={handleInstallSelected}
                  >
                    <Icons.Download size={15} />
                    <span>
                      {selectedVersion
                        ? requiredDeps.length > 0 && selectedDepIds.size === 0
                          ? `ติดตั้งเฉพาะไฟล์หลัก (${selectedVersion.versionNumber})`
                          : depsToInstallCount > 0
                            ? `ติดตั้ง ${selectedVersion.versionNumber} (+${depsToInstallCount} Dependency)`
                            : `ติดตั้ง ${selectedVersion.versionNumber}`
                        : 'ไม่มีเวอร์ชันที่เลือก'}
                    </span>
                  </TactileButton>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {project && project.gallery.length > 0 ? (
        <GalleryLightbox
          items={project.gallery}
          index={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      ) : null}
    </>
  );
}
