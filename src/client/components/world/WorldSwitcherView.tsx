import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DimensionResetResult, WorldFolderInfo } from '../../../shared/types.ts';
import { apiGet, apiPost, xhrUploadWithProgress } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type { ConfirmDialogRequest, ConfirmDialogResult } from '../ConfirmDialog.tsx';
import type { ToastKind } from '../ToastHost.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

const WORLD_NAME_RE = /^[a-zA-Z0-9_-]{1,40}$/;
const SYSTEM_DIRS = new Set([
  'logs',
  'mods',
  'plugins',
  'backups',
  'config',
  'cache',
  'libraries',
  'versions',
  'crash-reports',
  'quarantined-client-mods',
  'world_data',
  'bundler',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function validateClientWorldName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'กรุณาระบุชื่อโลก';
  if (!WORLD_NAME_RE.test(trimmed) || SYSTEM_DIRS.has(trimmed.toLowerCase())) {
    return 'ชื่อโลกต้องเป็นภาษาอังกฤษ ตัวเลข - หรือ _ (1–40 ตัวอักษร) และห้ามใช้ชื่อโฟลเดอร์ระบบ';
  }
  return null;
}

export function WorldSwitcherView({
  serverName,
  isOnlineHint,
  onConfirm,
  onToast,
}: {
  serverName: string;
  isOnlineHint: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [worlds, setWorlds] = useState<WorldFolderInfo[]>([]);
  const [activeWorld, setActiveWorld] = useState<string>('world');
  const [serverRunning, setServerRunning] = useState<boolean>(isOnlineHint);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Create World modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newWorldName, setNewWorldName] = useState('');

  // Upload ZIP modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadWorldName, setUploadWorldName] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const abortUploadRef = useRef<(() => void) | null>(null);

  const loadWorlds = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await apiGet<{
        activeWorld: string;
        serverRunning: boolean;
        worlds: WorldFolderInfo[];
      }>(`/api/servers/${encodeURIComponent(serverName)}/worlds`);
      setActiveWorld(res.activeWorld || 'world');
      setServerRunning(Boolean(res.serverRunning));
      setWorlds(res.worlds || []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [serverName]);

  useEffect(() => {
    void loadWorlds();
  }, [loadWorlds, isOnlineHint]);

  // Separate Esc listeners for create & upload modals (never reset input on telemetry ticks)
  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        if (!busy) setCreateOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createOpen, busy]);

  useEffect(() => {
    if (!uploadOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        if (!uploading) setUploadOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [uploadOpen, uploading]);

  const effectiveRunning = serverRunning || isOnlineHint;
  const activeWorldInfo = worlds.find((w) => w.name === activeWorld) ?? null;

  const handleSwitchWorld = async (targetWorld: string) => {
    if (effectiveRunning || busy) return;
    const ok = await onConfirm({
      title: `สลับโลกหลักของ ${serverName}`,
      description: `ต้องการเปลี่ยนค่า level-name ใน server.properties จาก "${activeWorld}" เป็น "${targetWorld}" ใช่หรือไม่? (จะเริ่มใช้เมื่อเปิดเซิร์ฟเวอร์ครั้งถัดไป)`,
      confirmLabel: 'สลับโลกหลัก',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    setBusy(true);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/worlds/switch`,
        { worldName: targetWorld },
      );
      onToast('success', res.message || `สลับเป็นโลก "${targetWorld}" แล้ว`);
      await loadWorlds();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationErr = validateClientWorldName(newWorldName);
    if (validationErr) {
      onToast('error', validationErr);
      return;
    }
    const cleanName = newWorldName.trim();
    if (worlds.some((w) => w.name.toLowerCase() === cleanName.toLowerCase())) {
      onToast('error', `มีโลกชื่อ "${cleanName}" อยู่ในเซิร์ฟเวอร์นี้แล้ว`);
      return;
    }

    const ok = await onConfirm({
      title: `สร้างและสลับไปใช้โลกใหม่ "${cleanName}"`,
      description: `ระบบจะตั้งค่า level-name=${cleanName} ใน server.properties เพื่อให้เซิร์ฟเวอร์สร้างโลกใหม่เมื่อเปิดครั้งถัดไป (โลกเดิม "${activeWorld}" ยังคงอยู่ครบ)`,
      confirmLabel: 'ยืนยันสร้างโลกใหม่',
      variant: 'primary',
    });
    if (!ok.confirmed) return;

    setBusy(true);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/worlds/switch`,
        { worldName: cleanName, createIfMissing: true },
      );
      onToast('success', res.message);
      setCreateOpen(false);
      setNewWorldName('');
      await loadWorlds();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploading) return;
    const validationErr = validateClientWorldName(uploadWorldName);
    if (validationErr) {
      onToast('error', validationErr);
      return;
    }
    if (!uploadFile) {
      onToast('error', 'กรุณาเลือกไฟล์โลก (.zip)');
      return;
    }
    if (!uploadFile.name.toLowerCase().endsWith('.zip')) {
      onToast('error', 'รองรับเฉพาะไฟล์ .zip เท่านั้น');
      return;
    }

    const formData = new FormData();
    formData.append('worldName', uploadWorldName.trim());
    formData.append('file', uploadFile);

    setUploading(true);
    setUploadPercent(0);

    const { promise, abort } = xhrUploadWithProgress<{ message: string }>({
      url: `/api/servers/${encodeURIComponent(serverName)}/worlds/upload`,
      formData,
      onProgress: (info) => setUploadPercent(info.percent),
    });
    abortUploadRef.current = abort;

    try {
      const res = await promise;
      onToast('success', res.message || 'นำเข้าโลกสำเร็จ');
      setUploadOpen(false);
      setUploadFile(null);
      setUploadWorldName('');
      await loadWorlds();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      abortUploadRef.current = null;
      setUploading(false);
      setUploadPercent(0);
    }
  };

  const handleResetDimension = async (dimension: 'nether' | 'end') => {
    if (effectiveRunning || busy) return;
    const dimLabel = dimension === 'nether' ? 'Nether' : 'The End';

    const res = await onConfirm({
      title: `รีเซ็ตมิติ ${dimLabel} ของโลก "${activeWorld}"`,
      description:
        `คำเตือนสำคัญ:\n` +
        `1) ระบบจะสร้าง Backup อัตโนมัติเต็มรูปแบบก่อนลบเสมอ (หาก Backup ล้มเหลว จะยกเลิกการลบทันที)\n` +
        `2) ลบเฉพาะโฟลเดอร์มิติ ${dimLabel} (ทั้ง Paper ${dimension === 'nether' ? `${activeWorld}_nether` : `${activeWorld}_the_end`} และ Vanilla/Fabric ${dimension === 'nether' ? 'DIM-1' : 'DIM1'}) ไม่แตะ Overworld / level.dat / region\n` +
        `3) เซิร์ฟเวอร์จะสร้างมิติ ${dimLabel} ใหม่ทั้งหมดเมื่อเปิดครั้งถัดไป`,
      confirmLabel: `สร้าง Backup และรีเซ็ต ${dimLabel}`,
      variant: 'danger',
      requireExactMatch: {
        expected: activeWorld,
        label: `พิมพ์ชื่อโลก "${activeWorld}" เพื่อยืนยัน`,
        placeholder: activeWorld,
      },
    });
    if (!res.confirmed) return;

    setBusy(true);
    try {
      const result = await apiPost<DimensionResetResult & { message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/worlds/reset-dimension`,
        { dimension },
      );
      onToast('success', result.message);
      await loadWorlds();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {effectiveRunning ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-start gap-2">
          <Icons.AlertTriangle size={16} className="shrink-0 text-amber-400 mt-0.5" />
          <span>
            เซิร์ฟเวอร์เปิดอยู่ — การสลับโลก สร้างโลกใหม่ หรือรีเซ็ตมิติ ต้องปิดเซิร์ฟเวอร์ให้สนิทก่อน
          </span>
        </div>
      ) : null}

      {errorMsg ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      ) : null}

      {/* Header & Actions */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold m-0">
              โลกทั้งหมดในเซิร์ฟเวอร์ ({worlds.length})
            </h3>
            <p className="text-xs text-slate-400 m-0">
              โลกหลักปัจจุบัน:{' '}
              <strong className="text-slate-100">{activeWorld}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              pending={loading}
              onClick={loadWorlds}
            >
              <Icons.Refresh size={14} />
              <span>รีเฟรช</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              disabled={effectiveRunning || busy}
              onClick={() => {
                setNewWorldName('');
                setCreateOpen(true);
              }}
            >
              <Icons.Plus size={14} />
              <span>สร้างโลกใหม่</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-sm btn-success"
              disabled={busy}
              onClick={() => {
                setUploadWorldName('');
                setUploadFile(null);
                setUploadOpen(true);
              }}
            >
              <Icons.Upload size={14} />
              <span>อัปโหลดโลก .zip</span>
            </TactileButton>
          </div>
        </div>

        {loading && worlds.length === 0 ? (
          <div className="space-y-2 animate-pulse">
            <div className="h-16 rounded-lg bg-[var(--bg-elevated)]" />
            <div className="h-16 rounded-lg bg-[var(--bg-elevated)]" />
          </div>
        ) : worlds.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-6 text-center text-xs text-slate-400">
            ยังไม่พบโฟลเดอร์โลกในเซิร์ฟเวอร์ (เปิดเซิร์ฟเวอร์ 1 ครั้งเพื่อให้เกมสร้างโลก หรืออัปโหลดไฟล์ .zip)
          </div>
        ) : (
          <div className="space-y-2">
            {worlds.map((w) => (
              <div
                key={w.name}
                className={`rounded-lg border p-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 ${
                  w.isActive
                    ? 'border-emerald-500/45 bg-emerald-500/10'
                    : 'border-slate-800 bg-[#0d1218]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-100">
                      {w.name}
                    </span>
                    {w.isActive ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 font-medium">
                        กำลังใช้งานอยู่
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
                    <span>ขนาด: {formatBytes(w.sizeBytes)}</span>
                    <span>•</span>
                    <span>แก้ไขล่าสุด: {new Date(w.mtime).toLocaleDateString('th-TH')}</span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1">
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                        Overworld
                      </span>
                      {w.hasNether ? (
                        <span className="px-1.5 py-0.5 rounded bg-red-950/60 border border-red-500/30 text-red-200 text-[10px]">
                          Nether
                        </span>
                      ) : null}
                      {w.hasEnd ? (
                        <span className="px-1.5 py-0.5 rounded bg-purple-950/60 border border-purple-500/30 text-purple-200 text-[10px]">
                          The End
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>

                {!w.isActive ? (
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-secondary shrink-0"
                    disabled={effectiveRunning || busy}
                    onClick={() => handleSwitchWorld(w.name)}
                  >
                    <Icons.ArrowLeftRight size={14} />
                    <span>สลับมาใช้โลกนี้</span>
                  </TactileButton>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Danger Zone: Dimension Reset */}
      <section className="panel border-red-500/35 bg-red-950/15 space-y-3">
        <div className="flex items-start gap-2.5">
          <span className="text-red-400 mt-0.5">
            <Icons.Flame size={18} />
          </span>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-red-200 m-0">
              Danger Zone — รีเซ็ตเฉพาะมิติ (Nether / The End)
            </h3>
            <p className="text-xs text-slate-300 m-0">
              ความปลอดภัย: บังคับปิดเซิร์ฟเวอร์ + สร้าง Backup อัตโนมัติก่อนลบเสมอ (หาก Backup ล้มเหลว จะไม่ลบไฟล์)
            </p>
            <p className="text-xs text-slate-400 m-0">
              โลกเป้าหมายปัจจุบัน:{' '}
              <strong className="text-slate-200">{activeWorld}</strong> — ลบเฉพาะมิติที่เลือก (รองรับทั้ง Paper และ Vanilla/Fabric ไม่กระทบ Overworld / level.dat / region/)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <TactileButton
            type="button"
            className="btn btn-sm btn-danger"
            disabled={effectiveRunning || busy || !activeWorldInfo?.hasNether}
            onClick={() => handleResetDimension('nether')}
          >
            <Icons.Flame size={14} />
            <span>
              รีเซ็ตเฉพาะ Nether
              {!activeWorldInfo?.hasNether ? ' (ยังไม่มีมิติ)' : ''}
            </span>
          </TactileButton>

          <TactileButton
            type="button"
            className="btn btn-sm btn-danger"
            disabled={effectiveRunning || busy || !activeWorldInfo?.hasEnd}
            onClick={() => handleResetDimension('end')}
          >
            <Icons.Sparkles size={14} />
            <span>
              รีเซ็ตเฉพาะ The End
              {!activeWorldInfo?.hasEnd ? ' (ยังไม่มีมิติ)' : ''}
            </span>
          </TactileButton>
        </div>
      </section>

      {/* Create New World Modal */}
      {createOpen ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-world-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setCreateOpen(false);
          }}
        >
          <div className="modal-box max-w-md p-5 overflow-hidden">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <h2 id="create-world-title" className="text-base font-semibold m-0">
                สร้างโลกใหม่
              </h2>
              <button
                type="button"
                className="btn-icon"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
                aria-label="ปิดหน้าต่างสร้างโลกใหม่"
              >
                <Icons.X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateWorld} className="space-y-4 pt-3">
              <div>
                <label
                  htmlFor="new-world-name"
                  className="block text-xs font-semibold text-slate-200 mb-1.5"
                >
                  ชื่อโฟลเดอร์โลกใหม่
                </label>
                <input
                  id="new-world-name"
                  type="text"
                  autoFocus
                  className="input mono"
                  value={newWorldName}
                  onChange={(e) => setNewWorldName(e.target.value)}
                  placeholder="เช่น season2 หรือ skyblock"
                />
                <p className="text-[11px] text-slate-400 mt-1 mb-0">
                  ใช้ภาษาอังกฤษ ตัวเลข - หรือ _ (1–40 ตัวอักษร) ระบบจะสลับ level-name ไปใช้ชื่อนี้เพื่อให้เกม generate โลกใหม่เมื่อเปิดเซิร์ฟเวอร์
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={busy}
                  onClick={() => setCreateOpen(false)}
                >
                  ยกเลิก
                </TactileButton>
                <TactileButton
                  type="submit"
                  className="btn btn-sm btn-primary"
                  pending={busy}
                  disabled={!newWorldName.trim()}
                >
                  <Icons.Plus size={14} />
                  <span>สร้างและตั้งเป็นโลกหลัก</span>
                </TactileButton>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Upload World ZIP Modal */}
      {uploadOpen ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-world-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !uploading) setUploadOpen(false);
          }}
        >
          <div className="modal-box max-w-md p-5 overflow-hidden">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <h2 id="upload-world-title" className="text-base font-semibold m-0">
                อัปโหลดโลก (.zip)
              </h2>
              <button
                type="button"
                className="btn-icon"
                disabled={uploading}
                onClick={() => setUploadOpen(false)}
                aria-label="ปิดหน้าต่างอัปโหลดโลก"
              >
                <Icons.X size={16} />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} className="space-y-4 pt-3">
              <div>
                <label
                  htmlFor="upload-world-file"
                  className="block text-xs font-semibold text-slate-200 mb-1.5"
                >
                  ไฟล์โลก (.zip)
                </label>
                <input
                  id="upload-world-file"
                  type="file"
                  accept=".zip,application/zip"
                  disabled={uploading}
                  className="input text-xs py-2"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setUploadFile(file);
                    if (file && !uploadWorldName.trim()) {
                      const suggested = file.name
                        .replace(/\.zip$/i, '')
                        .replace(/[^a-zA-Z0-9_-]/g, '_')
                        .slice(0, 40);
                      setUploadWorldName(suggested);
                    }
                  }}
                />
                <p className="text-[11px] text-slate-400 mt-1 mb-0">
                  รองรับทั้งไฟล์ .zip ที่มี level.dat ที่ root หรือซ้อนโฟลเดอร์ 1 ชั้น
                </p>
              </div>

              <div>
                <label
                  htmlFor="upload-world-name"
                  className="block text-xs font-semibold text-slate-200 mb-1.5"
                >
                  ตั้งชื่อโฟลเดอร์ปลายทาง
                </label>
                <input
                  id="upload-world-name"
                  type="text"
                  disabled={uploading}
                  className="input mono"
                  value={uploadWorldName}
                  onChange={(e) => setUploadWorldName(e.target.value)}
                  placeholder="เช่น custom_map_2026"
                />
              </div>

              {uploading ? (
                <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-300">
                    <span>
                      {uploadPercent < 100
                        ? `กำลังอัปโหลด ${uploadFile?.name || ''} (${uploadPercent}%)`
                        : 'กำลังตรวจสอบความปลอดภัย (Zip Slip) และหา level.dat...'}
                    </span>
                    <button
                      type="button"
                      className="text-red-300 hover:underline text-xs"
                      onClick={() => abortUploadRef.current?.()}
                    >
                      ยกเลิกอัปโหลด
                    </button>
                  </div>
                  <GpuProgressBar
                    percent={uploadPercent}
                    indeterminate={uploadPercent >= 100}
                    label="ความคืบหน้าการอัปโหลดโลก"
                  />
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={uploading}
                  onClick={() => setUploadOpen(false)}
                >
                  ปิด
                </TactileButton>
                <TactileButton
                  type="submit"
                  className="btn btn-sm btn-success"
                  pending={uploading}
                  disabled={!uploadFile || !uploadWorldName.trim()}
                >
                  <Icons.Upload size={14} />
                  <span>อัปโหลดและแตกไฟล์</span>
                </TactileButton>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
