import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiPost, buildApiUrl, xhrUploadWithProgress } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from './UiPrimitives.tsx';

interface FileEntry {
  name: string;
  isDir: boolean;
  size: string;
  mtime: string;
}

const BINARY_EXTENSIONS = new Set([
  '.jar', '.zip', '.gz', '.tgz', '.tar', '.7z', '.rar',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.dat', '.dat_old', '.mca', '.mcr', '.nbt',
  '.db', '.sqlite', '.sqlite3', '.exe', '.dll', '.so', '.dylib',
  '.ogg', '.mp3', '.wav', '.class', '.pdf',
]);

function isBinaryEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot > 0 && BINARY_EXTENSIONS.has(lower.slice(dot));
}

export function FilesTab({
  serverName,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [subPath, setSubPath] = useState('');
  const [items, setItems] = useState<FileEntry[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const [dragOver, setDragOver] = useState(false);
  const [uploadState, setUploadState] = useState<{
    fileName: string;
    percent: number;
    loadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const uploadAbortRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [editor, setEditor] = useState<{
    filePath: string;
    content: string;
    isPartial: boolean;
    message?: string;
    saving: boolean;
  } | null>(null);

  const loadFiles = async (targetSub = subPath) => {
    if (!serverName) return;
    setLoading(true);
    try {
      const res = await apiPost<{ items: FileEntry[]; currentPath: string }>(
        '/api/files/list',
        { serverName, subPath: targetSub },
      );
      setItems(res.items || []);
      setSubPath(res.currentPath || '');
      setSelectedNames(new Set());
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSubPath('');
    setEditor(null);
    if (serverName) void loadFiles('');
  }, [serverName]);

  useEffect(() => {
    if (!editor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditor(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!editor.isPartial) void saveEditor();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, search]);

  if (!serverName) return null;

  const joinRel = (name: string) => (subPath ? `${subPath}/${name}` : name);

  const handleUploadFile = async (file: File) => {
    const formData = new FormData();
    formData.append('serverName', serverName);
    formData.append('subPath', subPath);
    formData.append('file', file);

    setUploadState({
      fileName: file.name,
      percent: 0,
      loadedBytes: 0,
      totalBytes: file.size,
    });

    const { promise, abort } = xhrUploadWithProgress<{ fileName: string }>({
      url: '/api/files/upload',
      formData,
      onProgress: (info) => {
        setUploadState({
          fileName: file.name,
          ...info,
        });
      },
    });
    uploadAbortRef.current = abort;

    try {
      const res = await promise;
      onToast('success', `อัปโหลด "${res.fileName}" สำเร็จ`);
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      uploadAbortRef.current = null;
      setUploadState(null);
    }
  };

  const openEditor = async (name: string) => {
    const rel = joinRel(name);
    try {
      const res = await apiPost<{
        content: string;
        isPartial: boolean;
        message?: string;
      }>('/api/files/read', { serverName, filePath: rel });
      setEditor({
        filePath: rel,
        content: res.content ?? '',
        isPartial: Boolean(res.isPartial),
        message: res.message,
        saving: false,
      });
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const saveEditor = async () => {
    if (!editor || editor.isPartial || editor.saving) return;
    setEditor((cur) => (cur ? { ...cur, saving: true } : cur));
    try {
      await apiPost('/api/files/write', {
        serverName,
        filePath: editor.filePath,
        content: editor.content,
      });
      onToast('success', `บันทึก "${editor.filePath}" เรียบร้อย`);
      setEditor(null);
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
      setEditor((cur) => (cur ? { ...cur, saving: false } : cur));
    }
  };

  const handleMkdir = async () => {
    const res = await onConfirm({
      title: 'สร้างโฟลเดอร์ใหม่',
      description: `สร้างในตำแหน่ง: /${subPath}`,
      confirmLabel: 'สร้างโฟลเดอร์',
      variant: 'primary',
      inputPrompt: {
        label: 'ชื่อโฟลเดอร์',
        placeholder: 'เช่น plugins หรือ config',
        required: true,
      },
    });
    if (!res.confirmed || !res.value) return;
    try {
      await apiPost('/api/files/mkdir', {
        serverName,
        subPath,
        folderName: res.value,
      });
      onToast('success', `สร้างโฟลเดอร์ "${res.value}" แล้ว`);
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleCreateFile = async () => {
    const res = await onConfirm({
      title: 'สร้างไฟล์ใหม่',
      description: `สร้างไฟล์ข้อความใหม่ใน: /${subPath}`,
      confirmLabel: 'สร้างและเปิดแก้ไข',
      variant: 'primary',
      inputPrompt: {
        label: 'ชื่อไฟล์ (เช่น bukkit.yml หรือ notes.txt)',
        placeholder: 'เช่น bukkit.yml',
        required: true,
      },
    });
    if (!res.confirmed || !res.value) return;
    try {
      const created = await apiPost<{ fileName: string; relativePath: string }>(
        '/api/files/create',
        {
          serverName,
          subPath,
          fileName: res.value.trim(),
          content: '',
        },
      );
      onToast('success', `สร้างไฟล์ "${created.fileName}" แล้ว`);
      await loadFiles(subPath);
      await openEditor(created.fileName);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const toggleSelect = (name: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedNames.size === filteredItems.length && filteredItems.length > 0) {
      setSelectedNames(new Set());
    } else {
      setSelectedNames(new Set(filteredItems.map((i) => i.name)));
    }
  };

  const handleBulkDelete = async () => {
    const names = [...selectedNames];
    if (names.length === 0 || bulkDeleting) return;
    const preview = names.slice(0, 5).join(', ');
    const more = names.length > 5 ? ` และอีก ${names.length - 5} รายการ` : '';
    const res = await onConfirm({
      title: `ลบที่เลือก (${names.length} รายการ)`,
      description: `ยืนยันการลบถาวร: ${preview}${more} (หากมีโฟลเดอร์จะลบข้อมูลข้างในทั้งหมด)`,
      confirmLabel: `ลบถาวร (${names.length})`,
      variant: 'danger',
    });
    if (!res.confirmed) return;
    setBulkDeleting(true);
    try {
      const paths = names.map((n) => joinRel(n));
      const result = await apiPost<{ deletedCount: number }>(
        '/api/files/bulk-delete',
        { serverName, paths },
      );
      onToast('success', `ลบเรียบร้อยแล้ว ${result.deletedCount} รายการ`);
      setSelectedNames(new Set());
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleRename = async (name: string) => {
    const res = await onConfirm({
      title: 'เปลี่ยนชื่อไฟล์/โฟลเดอร์',
      description: `ชื่อเดิม: ${name}`,
      confirmLabel: 'เปลี่ยนชื่อ',
      variant: 'primary',
      inputPrompt: {
        label: 'ชื่อใหม่',
        defaultValue: name,
        required: true,
      },
    });
    if (!res.confirmed || !res.value || res.value === name) return;
    try {
      await apiPost('/api/files/rename', {
        serverName,
        oldPath: joinRel(name),
        newName: res.value,
      });
      onToast('success', 'เปลี่ยนชื่อเรียบร้อย');
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleDelete = async (entry: FileEntry) => {
    const res = await onConfirm({
      title: 'ยืนยันการลบถาวร',
      description: `ต้องการลบ "${entry.name}" (${entry.size} KB) ออกจากเซิร์ฟเวอร์ใช่หรือไม่? ไม่สามารถย้อนกลับได้`,
      confirmLabel: 'ลบถาวร',
      variant: 'danger',
    });
    if (!res.confirmed) return;
    try {
      await apiPost('/api/files/delete', {
        serverName,
        filePath: joinRel(entry.name),
      });
      onToast('success', `ลบ "${entry.name}" แล้ว`);
      await loadFiles(subPath);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const breadcrumbs = subPath ? subPath.split('/').filter(Boolean) : [];

  return (
    <div
      className="space-y-4"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void handleUploadFile(file);
      }}
    >
      {/* Toolbar */}
      <div
        className={`panel space-y-3 transition-colors ${
          dragOver ? 'border-blue-400 bg-blue-950/20' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 text-xs mono">
            <button
              type="button"
              onClick={() => loadFiles('')}
              className="px-2 py-1 rounded hover:bg-slate-800 text-blue-300 cursor-pointer"
            >
              /{serverName}
            </button>
            {breadcrumbs.map((seg, idx) => {
              const target = breadcrumbs.slice(0, idx + 1).join('/');
              return (
                <React.Fragment key={target}>
                  <span className="text-slate-500">/</span>
                  <button
                    type="button"
                    onClick={() => loadFiles(target)}
                    className="px-2 py-1 rounded hover:bg-slate-800 text-slate-200 cursor-pointer"
                  >
                    {seg}
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedNames.size > 0 ? (
              <TactileButton
                type="button"
                className="btn btn-sm btn-danger"
                pending={bulkDeleting}
                pendingText="กำลังลบ..."
                onClick={() => void handleBulkDelete()}
              >
                <Icons.Trash size={14} />
                <span>ลบที่เลือก ({selectedNames.size})</span>
              </TactileButton>
            ) : null}

            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void handleCreateFile()}
            >
              <Icons.File size={14} />
              <span>ไฟล์ใหม่</span>
            </TactileButton>

            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={handleMkdir}
            >
              <Icons.FolderPlus size={14} />
              <span>โฟลเดอร์ใหม่</span>
            </TactileButton>

            <input
              ref={fileInputRef}
              type="file"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleUploadFile(file);
              }}
            />
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icons.Upload size={14} />
              <span>อัปโหลด</span>
            </TactileButton>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
              <Icons.Search size={14} />
            </span>
            <input
              type="search"
              className="input pl-8"
              placeholder="กรองชื่อไฟล์ในโฟลเดอร์..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            pending={loading}
            onClick={() => loadFiles(subPath)}
          >
            <Icons.Refresh size={14} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        {/* Upload Progress (GPU scaleX) */}
        {uploadState ? (
          <div className="rounded-lg border border-[var(--accent-soft-border)] bg-[var(--bg-input)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium truncate">
                กำลังอัปโหลด: {uploadState.fileName}
              </span>
              <span className="tabular-nums text-slate-300 shrink-0">
                {uploadState.percent}% ({(uploadState.loadedBytes / (1024 * 1024)).toFixed(1)} MB)
              </span>
            </div>
            <GpuProgressBar
              percent={uploadState.percent}
              label="ความคืบหน้าการอัปโหลด"
            />
            <div className="flex justify-end">
              <TactileButton
                type="button"
                className="btn btn-xs btn-danger-outline"
                onClick={() => uploadAbortRef.current?.()}
              >
                ยกเลิก
              </TactileButton>
            </div>
          </div>
        ) : null}
      </div>

      {/* Files List */}
      {filteredItems.length === 0 ? (
        <div className="panel py-12 text-center text-sm text-[var(--text-secondary)]">
          {search.trim()
            ? 'ไม่พบไฟล์'
            : 'โฟลเดอร์ว่าง (ลากไฟล์มาวางได้)'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="เลือกทั้งหมด"
                    checked={
                      filteredItems.length > 0 &&
                      selectedNames.size === filteredItems.length
                    }
                    onChange={toggleSelectAll}
                    className="rounded border-[var(--border-default)] accent-blue-500 cursor-pointer"
                  />
                </th>
                <th>ชื่อ</th>
                <th>ขนาด</th>
                <th className="text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((entry) => {
                const rel = joinRel(entry.name);
                const isZip = !entry.isDir && /\.zip$/i.test(entry.name);
                const isBinary = !entry.isDir && isBinaryEntryName(entry.name);
                const isChecked = selectedNames.has(entry.name);
                return (
                  <tr key={entry.name}>
                    <td className="w-8">
                      <input
                        type="checkbox"
                        aria-label={`เลือก ${entry.name}`}
                        checked={isChecked}
                        onChange={() => toggleSelect(entry.name)}
                        className="rounded border-[var(--border-default)] accent-blue-500 cursor-pointer"
                      />
                    </td>
                    <td className="max-w-[260px]">
                      {entry.isDir || !isBinary ? (
                        <button
                          type="button"
                          onClick={() =>
                            entry.isDir ? loadFiles(rel) : openEditor(entry.name)
                          }
                          className="flex items-center gap-2.5 min-w-0 w-full text-left cursor-pointer bg-transparent border-0 text-[var(--text-primary)] p-0 hover:text-[var(--accent-light)]"
                        >
                          <span className={entry.isDir ? 'text-amber-400 shrink-0' : 'text-[var(--text-secondary)] shrink-0'}>
                            {entry.isDir ? <Icons.Folder size={16} /> : <Icons.File size={16} />}
                          </span>
                          <span className="text-sm font-medium truncate">
                            {entry.name}
                          </span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-2.5 min-w-0 text-[var(--text-secondary)]">
                          <Icons.File size={16} className="shrink-0 opacity-70" />
                          <span className="text-sm font-medium truncate text-[var(--text-primary)]">
                            {entry.name}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] text-slate-400 shrink-0">
                            Binary
                          </span>
                        </div>
                      )}
                    </td>

                    <td className="tabular-nums whitespace-nowrap text-[var(--text-secondary)]">
                      {entry.isDir ? 'โฟลเดอร์' : `${entry.size} KB`}
                    </td>

                    <td className="text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1">
                        {!entry.isDir ? (
                          <>
                            {!isBinary ? (
                              <TactileButton
                                type="button"
                                className="btn btn-xs btn-secondary"
                                onClick={() => openEditor(entry.name)}
                              >
                                แก้ไข/ดู
                              </TactileButton>
                            ) : null}
                            <a
                              href={buildApiUrl(
                                `/api/download?serverName=${encodeURIComponent(
                                  serverName,
                                )}&type=file&path=${encodeURIComponent(rel)}`,
                              )}
                              className="btn btn-xs btn-secondary"
                            >
                              ดาวน์โหลด
                            </a>
                          </>
                        ) : null}

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          onClick={() => handleRename(entry.name)}
                        >
                          เปลี่ยนชื่อ
                        </TactileButton>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          onClick={async () => {
                            try {
                              await apiPost('/api/files/duplicate', {
                                serverName,
                                filePath: rel,
                              });
                              onToast('success', `ทำสำเนา "${entry.name}" แล้ว`);
                              await loadFiles(subPath);
                            } catch (err) {
                              onToast('error', (err as Error).message);
                            }
                          }}
                        >
                          ทำสำเนา
                        </TactileButton>

                        {isZip ? (
                          <TactileButton
                            type="button"
                            className="btn btn-xs btn-secondary"
                            onClick={async () => {
                              try {
                                const rep = await apiPost<{ extractedFiles: number }>(
                                  '/api/files/unzip',
                                  { serverName, filePath: rel },
                                );
                                onToast(
                                  'success',
                                  `แตกไฟล์สำเร็จ (${rep.extractedFiles} ไฟล์)`,
                                );
                                await loadFiles(subPath);
                              } catch (err) {
                                onToast('error', (err as Error).message);
                              }
                            }}
                          >
                            Unzip
                          </TactileButton>
                        ) : (
                          <TactileButton
                            type="button"
                            className="btn btn-xs btn-secondary"
                            onClick={async () => {
                              try {
                                await apiPost('/api/files/zip', {
                                  serverName,
                                  filePath: rel,
                                });
                                onToast('success', `บีบอัด "${entry.name}.zip" แล้ว`);
                                await loadFiles(subPath);
                              } catch (err) {
                                onToast('error', (err as Error).message);
                              }
                            }}
                          >
                            Zip
                          </TactileButton>
                        )}

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-danger-outline"
                          onClick={() => handleDelete(entry)}
                        >
                          ลบ
                        </TactileButton>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Text / Code Editor Modal */}
      {editor ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditor(null);
          }}
        >
          <div className="modal-box max-w-4xl p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-default)]">
              <div className="mono text-sm font-semibold truncate">
                {editor.filePath}
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setEditor(null)}
                aria-label="ปิดตัวแก้ไขไฟล์"
              >
                <Icons.X size={16} />
              </button>
            </div>

            {editor.isPartial ? (
              <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
                โหมดอ่านอย่างเดียว: ไฟล์เกิน 2 MB แสดงเฉพาะส่วนท้ายเพื่อไม่ให้เบราว์เซอร์ค้าง
              </div>
            ) : null}

            <textarea
              className="input mono mt-3 flex-1 min-h-[360px] text-xs leading-relaxed"
              style={{ backgroundColor: 'var(--bg-terminal)' }}
              value={editor.content}
              readOnly={editor.isPartial}
              onChange={(e) =>
                setEditor((cur) => (cur ? { ...cur, content: e.target.value } : cur))
              }
            />

            <div className="flex items-center justify-between gap-2 pt-3 mt-3 border-t border-[var(--border-default)]">
              <span className="text-xs text-slate-400">
                {editor.isPartial ? 'Read-Only Mode' : 'กด Ctrl+S เพื่อบันทึกเร็ว'}
              </span>
              <div className="flex items-center gap-2">
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => setEditor(null)}
                >
                  ปิด
                </TactileButton>
                {!editor.isPartial ? (
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-primary"
                    pending={editor.saving}
                    pendingText="กำลังบันทึก..."
                    onClick={saveEditor}
                  >
                    บันทึกไฟล์
                  </TactileButton>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
