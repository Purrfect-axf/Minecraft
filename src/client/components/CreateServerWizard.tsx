import React, { useEffect, useRef, useState } from 'react';
import type { JobProgress } from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { GpuProgressBar, TactileButton } from './UiPrimitives.tsx';

type LoaderOption = 'vanilla' | 'paper' | 'fabric' | 'forge' | 'neoforge' | 'modpack';

const PRIMARY_LOADERS: Array<{ id: LoaderOption; name: string; desc: string }> = [
  {
    id: 'paper',
    name: 'Paper (แนะนำ)',
    desc: 'ลื่น รองรับปลั๊กอิน',
  },
  {
    id: 'fabric',
    name: 'Fabric',
    desc: 'ม็อดยุคใหม่ เบาเร็ว',
  },
  {
    id: 'forge',
    name: 'Forge',
    desc: 'ม็อดคลาสสิก',
  },
  {
    id: 'modpack',
    name: 'Modpack (.zip)',
    desc: 'URL หรือไฟล์ .zip',
  },
];

const SECONDARY_LOADERS: Array<{ id: LoaderOption; name: string }> = [
  { id: 'vanilla', name: 'Vanilla' },
  { id: 'neoforge', name: 'NeoForge' },
];

const RAM_PRESETS: Array<{ gb: number; label: string }> = [
  { gb: 2, label: '2 GB' },
  { gb: 4, label: '4 GB (แนะนำ)' },
  { gb: 6, label: '6 GB' },
  { gb: 8, label: '8 GB' },
];

export function CreateServerWizard({
  open,
  activeJob,
  ramTotalGb = null,
  onClose,
  onCreated,
  onToast,
}: {
  open: boolean;
  activeJob: JobProgress | null;
  ramTotalGb?: number | null;
  onClose: () => void;
  onCreated: (serverName: string) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [name, setName] = useState('');
  const [loader, setLoader] = useState<LoaderOption>('paper');
  const [versions, setVersions] = useState<string[]>([]);
  const [gameVersion, setGameVersion] = useState('');
  const [loaderVersions, setLoaderVersions] = useState<string[]>([]);
  const [loaderVersion, setLoaderVersion] = useState('');
  const [ram, setRam] = useState(4);
  const [port, setPort] = useState(25565);
  const [onlineMode, setOnlineMode] = useState(false);

  const [modpackSourceMode, setModpackSourceMode] = useState<'url' | 'file'>('url');
  const [modpackUrl, setModpackUrl] = useState('');
  const [modpackFile, setModpackFile] = useState<File | null>(null);

  const [loadingVersions, setLoadingVersions] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [polledJob, setPolledJob] = useState<JobProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Reset & initialize on open
  useEffect(() => {
    if (!open) {
      setName('');
      setLoader('paper');
      setLoaderVersion('');
      setRam(4);
      setOnlineMode(false);
      setModpackSourceMode('url');
      setModpackUrl('');
      setSubmitting(false);
      setJobId(null);
      setPolledJob(null);
      setErrorMsg('');
      setModpackFile(null);
      return;
    }

    let cancelled = false;
    apiGet<{ port: number }>('/api/servers/next-port')
      .then((res) => {
        if (!cancelled && res.port) setPort(res.port);
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open || loader === 'modpack') {
      setVersions([]);
      setGameVersion('');
      return;
    }
    let cancelled = false;
    setLoadingVersions(true);
    apiGet<{ versions: string[] }>(
      `/api/servers/versions?loader=${encodeURIComponent(loader)}`,
    )
      .then((res) => {
        if (cancelled) return;
        const list = res.versions || [];
        setVersions(list);
        setGameVersion(list[0] || '');
      })
      .catch(() => {
        if (!cancelled) setVersions([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingVersions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, loader]);

  useEffect(() => {
    if (
      !open ||
      !gameVersion ||
      (loader !== 'paper' && loader !== 'fabric' && loader !== 'forge')
    ) {
      setLoaderVersions([]);
      setLoaderVersion('');
      return;
    }
    let cancelled = false;
    apiGet<{ versions: string[] }>(
      `/api/servers/loader-versions?loader=${encodeURIComponent(
        loader,
      )}&gameVersion=${encodeURIComponent(gameVersion)}`,
    )
      .then((res) => {
        if (!cancelled) {
          setLoaderVersions(res.versions || []);
          setLoaderVersion('');
        }
      })
      .catch(() => {
        if (!cancelled) setLoaderVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, loader, gameVersion]);

  const effectiveJob =
    activeJob && activeJob.id === jobId ? activeJob : polledJob;

  // Fallback status poll while job running (completes even if WS drops mid-install)
  useEffect(() => {
    if (!open || !jobId) return;
    if (effectiveJob?.status === 'done' || effectiveJob?.status === 'error') return;

    const timer = setInterval(() => {
      apiGet<{ job: JobProgress }>(`/api/servers/create-status/${jobId}`)
        .then((res) => {
          if (res.job) setPolledJob(res.job);
        })
        .catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [open, jobId, effectiveJob?.status]);

  useEffect(() => {
    if (!effectiveJob || effectiveJob.id !== jobId) return;
    if (effectiveJob.status === 'done') {
      onToast('success', effectiveJob.message || `สร้างเซิร์ฟเวอร์ "${effectiveJob.serverName}" สำเร็จ`);
      onCreated(effectiveJob.serverName);
      onClose();
    } else if (effectiveJob.status === 'error') {
      setErrorMsg(effectiveJob.error || 'สร้างเซิร์ฟเวอร์ไม่สำเร็จ');
      setSubmitting(false);
    }
  }, [effectiveJob?.status, effectiveJob?.id, jobId]);

  if (!open) return null;

  const trimmedName = name.trim();
  const isNameInvalid = trimmedName.length > 0 && !/^[a-zA-Z0-9_-]+$/.test(trimmedName);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedName || isNameInvalid || submitting) return;

    setSubmitting(true);
    setErrorMsg('');
    try {
      let res: { jobId: string; job: JobProgress };
      if (loader === 'modpack' && modpackSourceMode === 'file') {
        if (!modpackFile) {
          throw new Error('กรุณาเลือกไฟล์ .zip ของ Modpack');
        }
        const formData = new FormData();
        formData.append('name', trimmedName);
        formData.append('loader', loader);
        formData.append('ram', String(ram));
        formData.append('port', String(port));
        formData.append('onlineMode', onlineMode ? 'true' : 'false');
        formData.append('modpackFile', modpackFile);
        res = await apiPost('/api/servers/create', formData);
      } else {
        res = await apiPost('/api/servers/create', {
          name: trimmedName,
          loader,
          gameVersion,
          loaderVersion: loaderVersion || undefined,
          ram,
          port,
          onlineMode,
          modpackUrl: loader === 'modpack' ? modpackUrl.trim() : undefined,
        });
      }
      setJobId(res.jobId);
      setPolledJob(res.job);
    } catch (err) {
      setErrorMsg((err as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-wizard-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box max-w-2xl p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-default)]">
          <h2 id="create-wizard-title" className="text-base font-semibold m-0">
            สร้างเซิร์ฟใหม่
          </h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="ปิดหน้าต่างสร้างเซิร์ฟเวอร์"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto py-4 space-y-4 pr-1">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              ชื่อเซิร์ฟ
            </label>
            <input
              type="text"
              className="input mono"
              placeholder="เช่น Survival_2026"
              value={name}
              onChange={(e) => setName(e.target.value.replace(/\s+/g, '_'))}
              disabled={submitting}
              required
            />
            {isNameInvalid ? (
              <p className="text-xs text-red-400 m-0 mt-1">
                ใช้ได้เฉพาะ a-z, 0-9, _ -
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-300">
              รูปแบบเซิร์ฟ
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PRIMARY_LOADERS.map((item) => {
                const selected = loader === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={submitting}
                    onClick={() => setLoader(item.id)}
                    className={`interactive-row text-left rounded-lg border p-2.5 cursor-pointer ${
                      selected
                        ? 'border-blue-500 bg-blue-500/15'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)]'
                    }`}
                  >
                    <div className="text-sm font-semibold text-slate-100">
                      {item.name}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {item.desc}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="text-[11px] text-slate-400">
                อื่น:
              </span>
              {SECONDARY_LOADERS.map((item) => {
                const selected = loader === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={submitting}
                    onClick={() => setLoader(item.id)}
                    className={`btn btn-xs ${
                      selected ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    {item.name}
                  </button>
                );
              })}
            </div>
          </div>

          {loader === 'modpack' ? (
            <div className="space-y-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModpackSourceMode('url')}
                  className={`btn btn-xs ${
                    modpackSourceMode === 'url' ? 'btn-primary' : 'btn-secondary'
                  }`}
                >
                  ลิงก์ URL
                </button>
                <button
                  type="button"
                  onClick={() => setModpackSourceMode('file')}
                  className={`btn btn-xs ${
                    modpackSourceMode === 'file' ? 'btn-primary' : 'btn-secondary'
                  }`}
                >
                  อัปโหลด .zip
                </button>
              </div>

              {modpackSourceMode === 'url' ? (
                <input
                  type="url"
                  className="input mono"
                  placeholder="https://example.com/modpack-server.zip"
                  value={modpackUrl}
                  onChange={(e) => setModpackUrl(e.target.value)}
                  disabled={submitting}
                  required
                />
              ) : (
                <input
                  type="file"
                  accept=".zip,application/zip"
                  className="input"
                  disabled={submitting}
                  onChange={(e) => setModpackFile(e.target.files?.[0] || null)}
                />
              )}
            </div>
          ) : (
            <div>
              <label
                htmlFor="wizard-game-version"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                {loader === 'neoforge' ? 'เวอร์ชัน NeoForge (ระบุรุ่นเกมในเลขรุ่น)' : 'เวอร์ชันเกม'}{' '}
                {loadingVersions ? '(โหลด...)' : ''}
              </label>
              <select
                id="wizard-game-version"
                aria-label={loader === 'neoforge' ? 'เวอร์ชัน NeoForge' : 'เวอร์ชันเกม'}
                className="input mono"
                value={gameVersion}
                disabled={submitting || loadingVersions}
                onChange={(e) => setGameVersion(e.target.value)}
              >
                {versions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-300">
                RAM
              </span>
              {ramTotalGb ? (
                <span className="text-[11px] text-slate-400 tabular-nums">
                  เครื่องมี {ramTotalGb.toFixed(1)} GB
                </span>
              ) : null}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {RAM_PRESETS.map((preset) => {
                const selected = ram === preset.gb;
                return (
                  <button
                    key={preset.gb}
                    type="button"
                    disabled={submitting}
                    onClick={() => setRam(preset.gb)}
                    className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                      selected
                        ? 'border-blue-500 bg-blue-500/15 text-blue-200'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:border-[var(--border-default)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            {ramTotalGb && ram > ramTotalGb * 0.5 ? (
              <p className="text-[11px] text-amber-300/90 m-0">
                เกินครึ่งของเครื่อง อาจทำให้เกมหน่วง
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">
              โหมดไอดีผู้เล่น (online-mode)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setOnlineMode(false)}
                className={`text-left rounded-lg border px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                  !onlineMode
                    ? 'border-blue-500 bg-blue-500/15 text-blue-200'
                    : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300'
                }`}
              >
                <div className="font-semibold">อนุญาตไอดีเถื่อน (Offline Mode)</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  เข้าได้ทั้งไอดีแท้และเถื่อน (เหมาะกับวงเพื่อน Radmin/LAN)
                </div>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setOnlineMode(true)}
                className={`text-left rounded-lg border px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                  onlineMode
                    ? 'border-blue-500 bg-blue-500/15 text-blue-200'
                    : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300'
                }`}
              >
                <div className="font-semibold">เฉพาะไอดีแท้ (Online Mode)</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  ตรวจสิทธิ์กับ Mojang ทุกครั้ง ปลอดภัยกว่าสำหรับเซิร์ฟเปิดกว้าง
                </div>
              </button>
            </div>
          </div>

          <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2.5">
            <summary className="text-xs font-medium text-slate-300 cursor-pointer select-none">
              ขั้นสูง (Build / Port / RAM)
            </summary>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
              {loader !== 'modpack' && loaderVersions.length > 0 ? (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Build Version
                  </label>
                  <select
                    className="input mono text-xs"
                    value={loaderVersion}
                    disabled={submitting}
                    onChange={(e) => setLoaderVersion(e.target.value)}
                  >
                    <option value="">ล่าสุด (อัตโนมัติ)</option>
                    {loaderVersions.slice(0, 40).map((lv) => (
                      <option key={lv} value={lv}>
                        {lv}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  RAM (GB)
                </label>
                <input
                  type="number"
                  min={1}
                  max={64}
                  className="input tabular-nums"
                  value={ram}
                  disabled={submitting}
                  onChange={(e) => setRam(Math.max(1, Number(e.target.value) || 4))}
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Port
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  className="input mono tabular-nums"
                  value={port}
                  disabled={submitting}
                  onChange={(e) => setPort(Number(e.target.value) || 25565)}
                />
              </div>
            </div>
          </details>

          {effectiveJob ? (
            <div className="rounded-lg border border-blue-500/35 bg-[var(--bg-input)] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-blue-200">
                  {effectiveJob.step}
                </span>
                <span className="tabular-nums text-slate-300">
                  {effectiveJob.progress}%
                </span>
              </div>
              <GpuProgressBar
                percent={effectiveJob.progress}
                label="ความคืบหน้าการสร้างเซิร์ฟเวอร์"
              />
              <p className="text-xs text-slate-400 m-0">{effectiveJob.message}</p>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {errorMsg}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-default)]">
            <TactileButton
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
            >
              ปิด
            </TactileButton>
            <TactileButton
              type="submit"
              className="btn btn-primary"
              pending={submitting}
              pendingText="กำลังติดตั้ง..."
              disabled={!trimmedName || isNameInvalid || submitting}
            >
              <Icons.Plus size={15} />
              <span>สร้างเซิร์ฟ</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}
