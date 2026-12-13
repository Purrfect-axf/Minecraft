import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HostFsListResponse } from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { TactileButton } from './UiPrimitives.tsx';

export type FolderPickerScope = 'setup' | 'local' | 'active-node';
export type FolderPickerMode = 'folder' | 'java';

export interface FolderPickerModalProps {
  open: boolean;
  title?: string;
  description?: string;
  initialPath?: string;
  scope: FolderPickerScope;
  mode?: FolderPickerMode;
  allowCreateFolder?: boolean;
  confirmLabel?: string;
  onSelect: (selectedPath: string) => void;
  onClose: () => void;
}

export function FolderPickerModal({
  open,
  title = 'เลือกโฟลเดอร์',
  description,
  initialPath = '',
  scope,
  mode = 'folder',
  allowCreateFolder = true,
  confirmLabel = 'เลือกโฟลเดอร์นี้',
  onSelect,
  onClose,
}: FolderPickerModalProps) {
  const [data, setData] = useState<HostFsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filterQuery, setFilterQuery] = useState('');

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingPending, setCreatingPending] = useState(false);
  const [createError, setCreateError] = useState('');

  const requestSeqRef = useRef(0);
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);

  const buildRequestOptions = useCallback(() => {
    if (scope === 'setup') {
      return { skipAuthPrompt: true };
    }
    if (scope === 'local') {
      return { headers: { 'X-Target-Node': 'local' } };
    }
    return {};
  }, [scope]);

  const listEndpoint =
    scope === 'setup' ? '/api/setup/fs/list' : '/api/system/fs/list';
  const mkdirEndpoint =
    scope === 'setup' ? '/api/setup/fs/mkdir' : '/api/system/fs/mkdir';

  const loadDirectory = useCallback(
    async (targetPath: string, allowRootFallback = false) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError('');

      const fetchList = async (p: string) => {
        const params = new URLSearchParams();
        if (p) params.set('path', p);
        params.set('mode', mode);
        return apiGet<HostFsListResponse>(
          `${listEndpoint}?${params.toString()}`,
          buildRequestOptions(),
        );
      };

      try {
        const res = await fetchList(targetPath);
        if (requestSeqRef.current !== seq) return;
        setData(res);
        setFilterQuery('');
        setCreatingFolder(false);
        setCreateError('');
      } catch (err) {
        if (allowRootFallback && targetPath.trim() !== '') {
          try {
            const rootRes = await fetchList('');
            if (requestSeqRef.current !== seq) return;
            setData(rootRes);
            setFilterQuery('');
            setCreatingFolder(false);
            setCreateError('');
            return;
          } catch (rootErr) {
            if (requestSeqRef.current !== seq) return;
            setError((rootErr as Error).message || 'ไม่สามารถอ่านรายการโฟลเดอร์ได้');
            return;
          }
        }
        if (requestSeqRef.current !== seq) return;
        setError((err as Error).message || 'ไม่สามารถอ่านรายการโฟลเดอร์ได้');
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [listEndpoint, mode, buildRequestOptions],
  );

  useEffect(() => {
    if (!open) return;
    setCreatingFolder(false);
    setNewFolderName('');
    setCreateError('');
    setFilterQuery('');
    void loadDirectory(initialPath.trim(), true);
  }, [open, initialPath, loadDirectory]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (creatingFolder) {
      const timer = setTimeout(() => {
        newFolderInputRef.current?.focus();
      }, 10);
      return () => clearTimeout(timer);
    }
  }, [creatingFolder]);

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return data.entries;
    return data.entries.filter((entry) =>
      entry.name.toLowerCase().includes(q),
    );
  }, [data, filterQuery]);

  if (!open) return null;

  const canCreateHere = Boolean(allowCreateFolder && data && !data.isRoot && data.currentPath);
  const canGoUp = Boolean(!loading && data && data.parentPath !== null);
  const canConfirm = Boolean(!loading && data && data.currentPath);

  const handleCreateFolder = async () => {
    if (!canCreateHere || !data || creatingPending) return;
    const cleanName = newFolderName.trim();
    if (!cleanName) {
      setCreateError('กรุณากรอกชื่อโฟลเดอร์');
      return;
    }

    setCreatingPending(true);
    setCreateError('');
    try {
      const created = await apiPost<{
        success: boolean;
        path: string;
        name: string;
      }>(
        mkdirEndpoint,
        { parentPath: data.currentPath, folderName: cleanName },
        buildRequestOptions(),
      );
      setCreatingFolder(false);
      setNewFolderName('');
      await loadDirectory(created.path, false);
    } catch (err) {
      setCreateError((err as Error).message || 'ไม่สามารถสร้างโฟลเดอร์ได้');
    } finally {
      setCreatingPending(false);
    }
  };

  return (
    <div
      className="modal-backdrop p-3 sm:p-4"
      style={{ zIndex: 70 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-picker-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal-box max-w-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-[var(--border-default)]">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center border shrink-0 mt-0.5"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-soft-border)',
                color: 'var(--accent-light)',
              }}
            >
              <Icons.Folder size={18} />
            </div>
            <div className="min-w-0">
              <h2
                id="folder-picker-title"
                className="text-base font-semibold text-[var(--text-primary)] m-0"
              >
                {title}
              </h2>
              {description ? (
                <p className="text-xs text-[var(--text-secondary)] m-0 mt-0.5">
                  {description}
                </p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className="btn-icon shrink-0"
            onClick={onClose}
            aria-label="ปิดหน้าต่างเลือกโฟลเดอร์"
          >
            <Icons.X size={16} />
          </button>
        </div>

        {/* Quick Paths */}
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {data?.platform === 'win32' ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDirectory('')}
              className={`btn btn-xs shrink-0 ${
                data.currentPath === '' ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              <Icons.HardDrive size={12} />
              <span>ไดรฟ์ทั้งหมด</span>
            </button>
          ) : null}
          {data?.quickPaths.map((qp) => {
            const active =
              data.currentPath &&
              data.currentPath.toLowerCase() === qp.path.toLowerCase();
            return (
              <button
                key={qp.path}
                type="button"
                disabled={loading}
                onClick={() => void loadDirectory(qp.path)}
                className={`btn btn-xs shrink-0 ${
                  active ? 'btn-primary' : 'btn-secondary'
                }`}
                title={qp.path}
              >
                {qp.kind === 'servers' ? (
                  <Icons.Server size={12} />
                ) : (
                  <Icons.Folder size={12} />
                )}
                <span>{qp.label}</span>
              </button>
            );
          })}
        </div>

        {/* Toolbar + Breadcrumbs */}
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary shrink-0"
              disabled={!canGoUp}
              onClick={() => {
                if (data && data.parentPath !== null) {
                  void loadDirectory(data.parentPath);
                }
              }}
              aria-label="ขึ้นไปหนึ่งชั้น"
            >
              <Icons.ChevronUp size={13} />
              <span>ขึ้น</span>
            </TactileButton>

            <div className="relative flex-1 min-w-[140px]">
              <Icons.Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
              />
              <input
                type="text"
                className="input !min-h-[32px] !py-1 !pl-8 !pr-2.5 text-xs"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="กรองชื่อโฟลเดอร์..."
                aria-label="กรองชื่อโฟลเดอร์"
              />
            </div>

            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary shrink-0"
              disabled={loading}
              onClick={() => void loadDirectory(data?.currentPath ?? '')}
              aria-label="รีเฟรชรายการโฟลเดอร์"
            >
              <Icons.Refresh
                size={13}
                className={loading ? 'animate-spin' : ''}
              />
              <span className="hidden sm:inline">รีเฟรช</span>
            </TactileButton>

            {canCreateHere ? (
              <TactileButton
                type="button"
                className="btn btn-xs btn-secondary shrink-0"
                disabled={loading}
                onClick={() => {
                  setCreatingFolder((v) => !v);
                  setCreateError('');
                }}
              >
                <Icons.FolderPlus size={13} />
                <span>โฟลเดอร์ใหม่</span>
              </TactileButton>
            ) : null}
          </div>

          {/* Breadcrumbs + Java indicator */}
          <div className="flex items-center justify-between gap-2 min-h-[26px]">
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar text-xs min-w-0">
              {data?.platform === 'win32' ? (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadDirectory('')}
                  className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
                >
                  เครื่องนี้
                </button>
              ) : null}
              {data?.breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.path}>
                  {(data.platform === 'win32' || idx > 0) ? (
                    <Icons.ChevronRight
                      size={12}
                      className="text-[var(--text-muted)] shrink-0"
                    />
                  ) : null}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadDirectory(crumb.path)}
                    className={`px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer max-w-[160px] truncate ${
                      idx === data.breadcrumbs.length - 1
                        ? 'text-[var(--text-primary)] font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                    title={crumb.path}
                  >
                    {crumb.label}
                  </button>
                </React.Fragment>
              ))}
            </div>

            {mode === 'java' && data?.hasJava ? (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0"
                style={{
                  color: 'var(--status-online)',
                  backgroundColor: 'var(--status-online-bg)',
                  borderColor: 'var(--status-online-border)',
                }}
              >
                <Icons.Check size={11} />
                <span>พบ Java</span>
              </span>
            ) : null}
          </div>

          {/* Inline Create Folder Bar */}
          {creatingFolder && canCreateHere ? (
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-2.5 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={newFolderInputRef}
                  type="text"
                  className="input !min-h-[34px] !py-1 text-xs flex-1 min-w-[160px]"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateFolder();
                    }
                  }}
                  placeholder="ชื่อโฟลเดอร์ใหม่"
                  maxLength={100}
                  disabled={creatingPending}
                />
                <TactileButton
                  type="button"
                  className="btn btn-xs btn-primary shrink-0"
                  pending={creatingPending}
                  pendingText="กำลังสร้าง..."
                  onClick={() => void handleCreateFolder()}
                >
                  <Icons.Check size={12} />
                  <span>สร้าง</span>
                </TactileButton>
                <TactileButton
                  type="button"
                  className="btn btn-xs btn-secondary shrink-0"
                  disabled={creatingPending}
                  onClick={() => {
                    setCreatingFolder(false);
                    setNewFolderName('');
                    setCreateError('');
                  }}
                >
                  <span>ยกเลิก</span>
                </TactileButton>
              </div>
              {createError ? (
                <div className="text-xs text-rose-300">{createError}</div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Directory Entries List */}
        <div className="p-3 overflow-y-auto flex-1 min-h-[240px] max-h-[48vh] space-y-1">
          {error ? (
            <div
              role="alert"
              className="rounded-lg border px-3 py-2.5 text-xs flex items-center gap-2"
              style={{
                backgroundColor: 'var(--status-crashed-bg)',
                borderColor: 'var(--status-crashed-border)',
                color: '#fca5a5',
              }}
            >
              <Icons.AlertTriangle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {loading && !data ? (
            <div className="py-10 text-center text-xs text-[var(--text-secondary)]">
              กำลังโหลดรายการโฟลเดอร์...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              {filterQuery.trim()
                ? `ไม่พบโฟลเดอร์ที่ตรงกับ "${filterQuery.trim()}"`
                : 'ไม่มีโฟลเดอร์ย่อยในตำแหน่งนี้'}
            </div>
          ) : (
            filteredEntries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                disabled={loading}
                onClick={() => void loadDirectory(entry.path)}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-transparent hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {entry.isDrive ? (
                    <Icons.HardDrive
                      size={16}
                      className="text-[var(--accent-light)] shrink-0"
                    />
                  ) : (
                    <Icons.Folder
                      size={16}
                      className="text-amber-300 shrink-0"
                    />
                  )}
                  <span className="text-xs sm:text-sm text-[var(--text-primary)] truncate">
                    {entry.name}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {mode === 'java' && entry.hasJava ? (
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                      style={{
                        color: 'var(--status-online)',
                        backgroundColor: 'var(--status-online-bg)',
                        borderColor: 'var(--status-online-border)',
                      }}
                    >
                      <Icons.Check size={10} />
                      <span>พบ Java</span>
                    </span>
                  ) : null}
                  <Icons.ChevronRight
                    size={14}
                    className="text-[var(--text-muted)]"
                  />
                </div>
              </button>
            ))
          )}

          {data?.truncated ? (
            <div className="pt-2 px-2 text-[11px] text-[var(--text-muted)] text-center">
              แสดงสูงสุด 500 โฟลเดอร์แรก
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--border-default)] bg-[var(--bg-secondary)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] text-[var(--text-muted)]">
              ตำแหน่งที่เลือก:
            </div>
            <div
              className="text-xs font-mono text-[var(--text-primary)] truncate"
              title={data?.currentPath || ''}
            >
              {data?.currentPath ||
                (data?.platform === 'win32' ? 'กรุณาเปิดเข้าไปในไดรฟ์ก่อน' : '/')}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 shrink-0">
            <TactileButton
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
            >
              <span>ยกเลิก</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!canConfirm}
              onClick={() => {
                if (data?.currentPath) {
                  onSelect(data.currentPath);
                  onClose();
                }
              }}
            >
              <Icons.Check size={14} />
              <span>{confirmLabel}</span>
            </TactileButton>
          </div>
        </div>
      </div>
    </div>
  );
}
