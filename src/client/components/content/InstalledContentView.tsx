import React, { useMemo, useRef, useState } from 'react';
import type {
  ContentUpdateInfo,
  InstalledContentItem,
  ServerSummary,
} from '../../../shared/types.ts';
import { apiFetch, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';
import { ClientExportModal } from './ClientExportModal.tsx';
import { formatBytes } from './content-utils.tsx';

export interface InstalledResourcePackInfo {
  url: string | null;
  sha1: string | null;
  requireResourcePack: boolean;
  title: string | null;
  projectId: string | null;
  versionId: string | null;
  versionNumber: string | null;
}

type FolderFilter = 'all' | 'mods' | 'plugins' | 'datapacks';

const PLUGIN_LOADERS = new Set([
  'paper',
  'purpur',
  'spigot',
  'bukkit',
  'folia',
  'velocity',
]);

function extractResourcePackFileName(url: string | null): string {
  if (!url) return 'resourcepack.zip';
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
  } catch {
    // ignore malformed URL
  }
  return 'resourcepack.zip';
}

export function InstalledContentView({
  serverName,
  serverSummary,
  serverLoader = '',
  items,
  resourcePack,
  loading,
  onRefresh,
  onGoBrowse,
  onConfirm,
  onToast,
}: {
  serverName: string;
  serverSummary: ServerSummary | null;
  serverLoader?: string;
  items: InstalledContentItem[];
  resourcePack: InstalledResourcePackInfo | null;
  loading: boolean;
  onRefresh: () => Promise<void> | void;
  onGoBrowse: () => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [folderFilter, setFolderFilter] = useState<FolderFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatesByKey, setUpdatesByKey] = useState<Record<string, ContentUpdateInfo>>({});
  const [togglingKeys, setTogglingKeys] = useState<Set<string>>(new Set());
  const [updatingKeys, setUpdatingKeys] = useState<Set<string>>(new Set());
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);

  const [dragActive, setDragActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    fileName: string;
  } | null>(null);
  const [bulkUpdateProgress, setBulkUpdateProgress] = useState<{
    current: number;
    total: number;
    title: string;
  } | null>(null);
  const jarInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);

  const counts = useMemo(() => {
    let mods = 0;
    let plugins = 0;
    let datapacks = 0;
    for (const item of items) {
      if (item.folder === 'mods') mods++;
      else if (item.folder === 'plugins') plugins++;
      else if (item.folder === 'datapacks') datapacks++;
    }
    return { mods, plugins, datapacks };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (folderFilter !== 'all' && item.folder !== folderFilter) return false;
      if (!q) return true;
      return (
        item.fileName.toLowerCase().includes(q) ||
        (item.title || '').toLowerCase().includes(q) ||
        (item.detectedModId || '').toLowerCase().includes(q) ||
        (item.projectId || '').toLowerCase().includes(q)
      );
    });
  }, [items, folderFilter, searchQuery]);

  const isPluginServer = PLUGIN_LOADERS.has(
    (serverLoader || serverSummary?.loader || '').toLowerCase(),
  );

  const uploadTargetFolder: 'mods' | 'plugins' | null =
    folderFilter === 'plugins'
      ? 'plugins'
      : folderFilter === 'mods'
        ? 'mods'
        : folderFilter === 'all'
          ? isPluginServer
            ? 'plugins'
            : 'mods'
          : null;

  const updatableItems = useMemo(
    () =>
      items
        .map((item) => ({
          item,
          update: updatesByKey[`${item.folder}:${item.fileName}`],
        }))
        .filter(
          (
            entry,
          ): entry is {
            item: InstalledContentItem;
            update: ContentUpdateInfo;
          } =>
            Boolean(
              entry.update?.hasUpdate &&
                entry.item.provider === 'modrinth' &&
                entry.item.projectId,
            ),
        ),
    [items, updatesByKey],
  );

  const handleUploadJarFiles = async (rawFiles: FileList | File[]) => {
    if (!uploadTargetFolder || uploadProgress) return;
    const list = Array.from(rawFiles);
    if (list.length === 0) return;

    const jarFiles = list.filter((f) => f.name.toLowerCase().endsWith('.jar'));
    const skippedCount = list.length - jarFiles.length;
    if (skippedCount > 0) {
      onToast(
        'warning',
        `ข้ามไฟล์ที่ไม่ใช่ .jar จำนวน ${skippedCount} ไฟล์`,
      );
    }
    if (jarFiles.length === 0) return;

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < jarFiles.length; i++) {
      const file = jarFiles[i];
      setUploadProgress({
        current: i + 1,
        total: jarFiles.length,
        fileName: file.name,
      });
      try {
        const fd = new FormData();
        fd.append('serverName', serverName);
        fd.append('subPath', uploadTargetFolder);
        fd.append('file', file);
        await apiPost('/api/files/upload', fd);
        successCount++;
      } catch (err) {
        failCount++;
        onToast('error', `อัปโหลด "${file.name}" ไม่สำเร็จ: ${(err as Error).message}`);
      }
    }

    setUploadProgress(null);
    if (jarInputRef.current) {
      jarInputRef.current.value = '';
    }

    if (successCount > 0) {
      await onRefresh();
      onToast(
        failCount > 0 ? 'warning' : 'success',
        failCount > 0
          ? `อัปโหลดเข้า ${uploadTargetFolder}/ สำเร็จ ${successCount} ไฟล์, ล้มเหลว ${failCount} ไฟล์`
          : `อัปโหลดเข้า ${uploadTargetFolder}/ สำเร็จ ${successCount} ไฟล์`,
      );
    }
  };

  const handleUpdateAll = async () => {
    if (bulkUpdateProgress || checkingUpdates || updatableItems.length === 0) {
      return;
    }

    const targets = [...updatableItems];
    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const { item, update } = targets[i];
      if (!item.projectId) continue;
      const key = `${item.folder}:${item.fileName}`;

      setBulkUpdateProgress({
        current: i + 1,
        total: targets.length,
        title: item.title || item.fileName,
      });
      setUpdatingKeys((prev) => new Set(prev).add(key));

      try {
        await apiPost('/api/content/install', {
          serverName,
          provider: item.provider || 'modrinth',
          projectId: item.projectId,
          versionId: update.latestVersionId,
          replaceOldFileName: item.fileName,
        });
        setUpdatesByKey((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        successCount++;
      } catch {
        failCount++;
      } finally {
        setUpdatingKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }

    setBulkUpdateProgress(null);
    await onRefresh();

    if (failCount === 0) {
      onToast('success', `อัปเดตทั้งหมดสำเร็จ ${successCount} รายการ`);
    } else {
      onToast(
        'warning',
        `อัปเดตสำเร็จ ${successCount} รายการ, ล้มเหลว ${failCount} รายการ`,
      );
    }
  };

  const handleCheckUpdates = async () => {
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    try {
      const res = await apiPost<{ updates: ContentUpdateInfo[] }>(
        `/api/servers/${encodeURIComponent(serverName)}/content/check-updates`,
        {},
      );
      const nextMap: Record<string, ContentUpdateInfo> = {};
      let availableCount = 0;
      for (const u of res.updates || []) {
        nextMap[`${u.folder}:${u.fileName}`] = u;
        if (u.hasUpdate) availableCount++;
      }
      setUpdatesByKey(nextMap);
      if (availableCount > 0) {
        onToast('info', `พบอัปเดตใหม่ ${availableCount} รายการบน Modrinth`);
      } else {
        onToast('success', 'เนื้อหาจาก Modrinth ทั้งหมดเป็นเวอร์ชันล่าสุดแล้ว');
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleToggle = async (item: InstalledContentItem) => {
    const key = `${item.folder}:${item.fileName}`;
    if (togglingKeys.has(key)) return;

    setTogglingKeys((prev) => new Set(prev).add(key));
    try {
      const res = await apiPost<{
        fileName: string;
        enabled: boolean;
      }>(
        `/api/servers/${encodeURIComponent(serverName)}/content/toggle`,
        {
          folder: item.folder,
          fileName: item.fileName,
        },
      );
      onToast(
        'success',
        res.enabled
          ? `เปิดใช้งาน ${res.fileName} แล้ว`
          : `ปิดใช้งาน ${item.fileName} ชั่วคราวแล้ว`,
      );
      await onRefresh();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTogglingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleOneClickUpdate = async (
    item: InstalledContentItem,
    update: ContentUpdateInfo,
  ) => {
    if (!item.projectId) return;
    const key = `${item.folder}:${item.fileName}`;
    if (updatingKeys.has(key)) return;

    setUpdatingKeys((prev) => new Set(prev).add(key));
    try {
      await apiPost('/api/content/install', {
        serverName,
        provider: item.provider || 'modrinth',
        projectId: item.projectId,
        versionId: update.latestVersionId,
        replaceOldFileName: item.fileName,
      });
      setUpdatesByKey((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      onToast(
        'success',
        `อัปเดต ${item.title || item.fileName} เป็น v${update.latestVersionNumber} สำเร็จ`,
      );
      await onRefresh();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setUpdatingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleDeleteItem = async (folder: string, fileName: string) => {
    const key = `${folder}:${fileName}`;
    if (deletingKeys.has(key)) return;

    const onlineNote =
      serverSummary && serverSummary.state !== 'offline'
        ? ' (จะมีผลหลัง Restart เซิร์ฟเวอร์)'
        : '';
    const confirmRes = await onConfirm({
      title: 'ยืนยันลบเนื้อหา',
      description: `ต้องการลบ "${fileName}" ออกจากเซิร์ฟเวอร์ "${serverName}" อย่างถาวรใช่หรือไม่?${onlineNote}`,
      confirmLabel: 'ลบถาวร',
      variant: 'danger',
    });
    if (!confirmRes.confirmed) return;

    setDeletingKeys((prev) => new Set(prev).add(key));
    try {
      const qs = new URLSearchParams({ folder, fileName });
      await apiFetch(
        `/api/servers/${encodeURIComponent(serverName)}/content/item?${qs.toString()}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ folder, fileName }),
        },
      );
      onToast('success', `ลบ "${fileName}" ออกจากเซิร์ฟเวอร์แล้ว`);
      await onRefresh();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setDeletingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const emptyFolderLabel =
    folderFilter === 'all'
      ? 'mods / plugins / datapacks'
      : folderFilter;

  const isServerOnline = Boolean(
    serverSummary && serverSummary.state !== 'offline',
  );

  return (
    <div className="space-y-4">
      {/* Category Pills & Check Updates */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap pb-1"
          role="tablist"
          aria-label="หมวดหมู่เนื้อหาที่ติดตั้งแล้ว"
        >
          {(
            [
              { id: 'all', label: `ทั้งหมด (${items.length})` },
              { id: 'mods', label: `Mods (${counts.mods})` },
              { id: 'plugins', label: `Plugins (${counts.plugins})` },
              { id: 'datapacks', label: `Datapacks (${counts.datapacks})` },
            ] as const
          ).map((tab) => {
            const active = folderFilter === tab.id;
            return (
              <TactileButton
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFolderFilter(tab.id)}
                className={`btn btn-sm min-h-[44px] sm:min-h-[36px] shrink-0 tabular-nums ${
                  active ? 'btn-primary' : 'btn-secondary'
                }`}
              >
                {tab.label}
              </TactileButton>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {updatableItems.length > 0 ? (
            <TactileButton
              type="button"
              className="btn btn-primary btn-sm flex-1 sm:flex-initial tabular-nums"
              pending={bulkUpdateProgress !== null}
              pendingText={
                bulkUpdateProgress
                  ? `กำลังอัปเดต ${bulkUpdateProgress.current}/${bulkUpdateProgress.total}...`
                  : undefined
              }
              disabled={checkingUpdates}
              onClick={() => void handleUpdateAll()}
            >
              <Icons.ArrowUpCircle size={14} />
              <span>อัปเดตทั้งหมด ({updatableItems.length})</span>
            </TactileButton>
          ) : null}

          <TactileButton
            type="button"
            className="btn btn-secondary btn-sm flex-1 sm:flex-initial"
            pending={checkingUpdates}
            pendingText="กำลังเช็ก..."
            disabled={bulkUpdateProgress !== null}
            onClick={handleCheckUpdates}
          >
            <Icons.Refresh size={14} />
            <span>เช็กอัปเดต</span>
          </TactileButton>

          <TactileButton
            type="button"
            className="btn btn-secondary btn-sm flex-1 sm:flex-initial"
            onClick={() => setExportOpen(true)}
          >
            <Icons.Download size={14} />
            <span>ส่งออก .mrpack</span>
          </TactileButton>
        </div>
      </div>

      {bulkUpdateProgress ? (
        <div className="rounded-lg border border-blue-500/35 bg-[var(--bg-secondary)] px-3.5 py-2.5 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 text-blue-200">
            <span className="truncate">
              กำลังอัปเดต {bulkUpdateProgress.current}/{bulkUpdateProgress.total}:{' '}
              <strong>{bulkUpdateProgress.title}</strong>
            </span>
            <span className="tabular-nums shrink-0">
              {Math.round(
                (bulkUpdateProgress.current / bulkUpdateProgress.total) * 100,
              )}
              %
            </span>
          </div>
          <GpuProgressBar
            percent={
              (bulkUpdateProgress.current / bulkUpdateProgress.total) * 100
            }
            label="ความคืบหน้าอัปเดตทั้งหมด"
          />
        </div>
      ) : null}

      {/* Drag & Drop .jar Upload Zone */}
      {uploadTargetFolder ? (
        <div
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dragCounterRef.current += 1;
            setDragActive(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
            if (dragCounterRef.current === 0) {
              setDragActive(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dragCounterRef.current = 0;
            setDragActive(false);
            if (e.dataTransfer?.files?.length) {
              void handleUploadJarFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-xl border border-dashed px-4 py-3 transition-colors ${
            dragActive
              ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-default)] bg-[var(--bg-input)]'
          }`}
        >
          <input
            ref={jarInputRef}
            type="file"
            accept=".jar"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleUploadJarFiles(e.target.files);
              }
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2.5 min-w-0 text-[var(--text-secondary)]">
              <Icons.Upload size={16} className="text-[var(--accent-light)] shrink-0" />
              <span className="truncate">
                {uploadProgress
                  ? `กำลังอัปโหลด ${uploadProgress.current}/${uploadProgress.total}: ${uploadProgress.fileName}`
                  : `ลากไฟล์ .jar มาวางที่นี่ เพื่อลงใน ${uploadTargetFolder}/`}
              </span>
            </div>

            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary shrink-0"
              pending={uploadProgress !== null}
              pendingText="กำลังอัปโหลด..."
              onClick={() => jarInputRef.current?.click()}
            >
              <Icons.Upload size={13} />
              <span>เลือกไฟล์</span>
            </TactileButton>
          </div>

          {uploadProgress ? (
            <div className="mt-2">
              <GpuProgressBar
                percent={(uploadProgress.current / uploadProgress.total) * 100}
                label="ความคืบหน้าการอัปโหลด"
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Search Bar */}
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
          <Icons.Search size={15} />
        </span>
        <input
          type="search"
          className="input pl-9 pr-9"
          placeholder="ค้นหาไฟล์ที่ติดตั้งแล้ว (ชื่อม็อด, ชื่อไฟล์)..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {searchQuery ? (
          <button
            type="button"
            aria-label="ล้างคำค้นหาไฟล์"
            onClick={() => setSearchQuery('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer p-1"
          >
            <Icons.X size={14} />
          </button>
        ) : null}
      </div>

      {/* Online Server Warning Banner */}
      {isServerOnline ? (
        <div
          className="rounded-lg border px-3.5 py-2.5 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--status-starting-bg)',
            borderColor: 'var(--status-starting-border)',
            color: '#fde68a',
          }}
        >
          <Icons.AlertTriangle size={15} />
          <span>
            เซิร์ฟเปิดอยู่ — การเปลี่ยนค่ามีผลหลังรีสตาร์ต
          </span>
        </div>
      ) : null}

      {/* Configured Resource Pack Section */}
      {resourcePack ? (
        <section className="panel border-blue-500/35 bg-[var(--bg-secondary)] space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                  Resource Pack (server.properties)
                </span>
                {resourcePack.projectId ? (
                  <span className="text-[11px] px-2 py-0.5 rounded border border-blue-500/40 bg-blue-500/15 text-blue-200">
                    Modrinth
                  </span>
                ) : null}
                {resourcePack.requireResourcePack ? (
                  <span className="text-[11px] px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200">
                    บังคับโหลด (require=true)
                  </span>
                ) : null}
              </div>

              <div className="text-sm font-semibold text-slate-100 truncate">
                {resourcePack.title || extractResourcePackFileName(resourcePack.url)}
                {resourcePack.versionNumber ? (
                  <span className="text-xs text-slate-400 mono ml-2">
                    v{resourcePack.versionNumber}
                  </span>
                ) : null}
              </div>

              {resourcePack.url ? (
                <div className="text-[11px] mono text-slate-400 break-all">
                  URL: {resourcePack.url}
                </div>
              ) : null}
              {resourcePack.sha1 ? (
                <div className="text-[11px] mono text-slate-500 break-all">
                  SHA-1: {resourcePack.sha1}
                </div>
              ) : null}
            </div>

            <TactileButton
              type="button"
              className="btn btn-danger-outline btn-sm shrink-0"
              onClick={() =>
                handleDeleteItem(
                  'resourcepacks',
                  extractResourcePackFileName(resourcePack.url),
                )
              }
            >
              <Icons.Trash size={14} />
              <span>ล้าง Resource Pack</span>
            </TactileButton>
          </div>
        </section>
      ) : null}

      {/* Installed Files List */}
      {loading && items.length === 0 ? (
        <div className="space-y-2.5">
          {Array.from({ length: 4 }, (_, i) => (
            <div
              key={i}
              className="panel h-20 animate-pulse bg-[var(--bg-surface)]"
            />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="panel py-10 text-center space-y-3">
          {searchQuery ? (
            <>
              <p className="text-sm text-slate-300 m-0">
                ไม่พบไฟล์ที่ตรงกับ &quot;{searchQuery}&quot;
              </p>
              <TactileButton
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSearchQuery('')}
              >
                ล้างคำค้นหา
              </TactileButton>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-300 m-0">
                ยังไม่มีไฟล์ในโฟลเดอร์ {emptyFolderLabel}
              </p>
              <TactileButton
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onGoBrowse}
              >
                <Icons.Search size={14} />
                <span>ไปเลือกจากร้านค้า Modrinth</span>
              </TactileButton>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredItems.map((item) => {
            const key = `${item.folder}:${item.fileName}`;
            const isToggling = togglingKeys.has(key);
            const isUpdating = updatingKeys.has(key);
            const isDeleting = deletingKeys.has(key);
            const updateInfo = updatesByKey[key];
            const isFromModrinth =
              item.provider === 'modrinth' && Boolean(item.projectId);
            const displayTitle =
              item.title || item.detectedModId || item.fileName;

            return (
              <div
                key={key}
                className={`rounded-lg border p-3.5 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  item.enabled
                    ? 'border-[var(--border-default)] bg-[var(--bg-input)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] opacity-75'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className="w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 text-slate-400"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-surface)',
                    }}
                    aria-hidden="true"
                  >
                    <Icons.PackageBox size={18} />
                  </div>

                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-slate-100 truncate max-w-[260px] sm:max-w-none">
                        {displayTitle}
                      </span>

                      {isFromModrinth ? (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded border border-blue-500/40 bg-blue-500/15 text-blue-200">
                          Modrinth
                        </span>
                      ) : (
                        <>
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-slate-300">
                            อัปโหลดเอง
                          </span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded text-slate-400">
                            ไม่อยู่ในระบบร้านค้า
                          </span>
                        </>
                      )}

                      {!item.enabled ? (
                        <span
                          className="text-[11px] font-medium px-2 py-0.5 rounded-full border"
                          style={{
                            color: 'var(--status-offline)',
                            backgroundColor: 'var(--status-offline-bg)',
                            borderColor: 'var(--status-offline-border)',
                          }}
                        >
                          ปิดใช้งานชั่วคราว
                        </span>
                      ) : null}

                      {updateInfo?.hasUpdate ? (
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                          style={{
                            color: '#fde68a',
                            backgroundColor: 'var(--status-starting-bg)',
                            borderColor: 'var(--status-starting-border)',
                          }}
                        >
                          มีเวอร์ชันใหม่ (v{updateInfo.latestVersionNumber})
                        </span>
                      ) : null}
                    </div>

                    <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mono tabular-nums">
                      <span>{item.folder}/</span>
                      <span className="text-slate-300 break-all">{item.fileName}</span>
                      <span>• {formatBytes(item.sizeBytes)}</span>
                      {item.versionNumber || item.detectedVersion ? (
                        <span>
                          • v{item.versionNumber || item.detectedVersion}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* Controls: Update / Toggle / Delete */}
                <div className="flex flex-wrap items-center justify-end gap-2.5 shrink-0">
                  {updateInfo?.hasUpdate && isFromModrinth ? (
                    <TactileButton
                      type="button"
                      className="btn btn-primary btn-sm"
                      pending={isUpdating}
                      pendingText="กำลังอัปเดต..."
                      disabled={bulkUpdateProgress !== null || isDeleting || isToggling}
                      onClick={() => handleOneClickUpdate(item, updateInfo)}
                    >
                      <Icons.ArrowUpCircle size={14} />
                      <span>อัปเดต 1 คลิก</span>
                    </TactileButton>
                  ) : null}

                  <label className="content-toggle-wrap">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.enabled}
                      aria-label={`สลับสถานะ ${item.fileName}`}
                      disabled={isToggling || isDeleting || isUpdating}
                      onClick={() => handleToggle(item)}
                      className={`content-toggle ${item.enabled ? 'is-on' : ''} ${
                        isToggling ? 'is-pending' : ''
                      }`}
                    >
                      <span className="content-toggle-thumb" />
                    </button>
                    <span className="text-xs font-medium text-slate-300 min-w-[64px]">
                      {item.enabled ? 'เปิดใช้งาน' : 'ปิดอยู่'}
                    </span>
                  </label>

                  <TactileButton
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    pending={isDeleting}
                    pendingText="กำลังลบ..."
                    disabled={isToggling || isUpdating}
                    onClick={() => handleDeleteItem(item.folder, item.fileName)}
                    aria-label={`ลบ ${item.fileName}`}
                  >
                    <Icons.Trash size={14} />
                    <span>ลบ</span>
                  </TactileButton>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ClientExportModal
        open={exportOpen}
        serverName={serverName}
        onClose={() => setExportOpen(false)}
        onToast={onToast}
      />
    </div>
  );
}
