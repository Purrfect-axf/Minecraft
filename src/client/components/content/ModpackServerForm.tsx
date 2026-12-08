import React, { useEffect, useState } from 'react';
import type { ContentVersionItem, JobProgress } from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

export function ModpackServerForm({
  projectId,
  projectTitle,
  version,
  existingServerNames,
  ramTotalGb,
  activeJob,
  onServerCreated,
  onToast,
  onCancel,
}: {
  projectId: string;
  projectTitle: string;
  version: ContentVersionItem | null;
  existingServerNames: string[];
  ramTotalGb: number | null;
  activeJob: JobProgress | null;
  onServerCreated: (serverName: string) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
  onCancel: () => void;
}) {
  const [newServerName, setNewServerName] = useState('');
  const [ram, setRam] = useState(4);
  const [port, setPort] = useState(25565);
  const [submitting, setSubmitting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [polledJob, setPolledJob] = useState<JobProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiGet<{ port: number }>('/api/servers/next-port')
      .then((res) => {
        if (!cancelled && res.port) setPort(res.port);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const effectiveJob =
    activeJob && activeJob.id === jobId ? activeJob : polledJob;

  useEffect(() => {
    if (!jobId) return;
    if (effectiveJob?.status === 'done' || effectiveJob?.status === 'error') {
      return;
    }

    const timer = setInterval(() => {
      apiGet<{ job: JobProgress }>(
        `/api/content/jobs/${encodeURIComponent(jobId)}`,
      )
        .then((res) => {
          if (res.job) setPolledJob(res.job);
        })
        .catch(() => {});
    }, 1200);

    return () => clearInterval(timer);
  }, [jobId, effectiveJob?.status]);

  useEffect(() => {
    if (!effectiveJob || effectiveJob.id !== jobId) return;
    if (effectiveJob.status === 'done') {
      setSubmitting(false);
      onToast(
        'success',
        effectiveJob.message ||
          `สร้างเซิร์ฟเวอร์ "${effectiveJob.serverName}" จาก Modpack สำเร็จ`,
      );
    } else if (effectiveJob.status === 'error') {
      setSubmitting(false);
      setErrorMsg(effectiveJob.error || 'สร้างเซิร์ฟเวอร์จาก Modpack ไม่สำเร็จ');
    }
  }, [effectiveJob?.status, effectiveJob?.id, jobId]);

  const trimmedName = newServerName.trim();
  const isFormatInvalid =
    trimmedName.length > 0 && !/^[a-zA-Z0-9_-]+$/.test(trimmedName);
  const isDuplicateName =
    trimmedName.length > 0 &&
    existingServerNames.some(
      (n) => n.toLowerCase() === trimmedName.toLowerCase(),
    );

  const sliderMaxRam = Math.max(16, ramTotalGb ? Math.ceil(ramTotalGb) : 16);
  const isOverRamThreshold = Boolean(ramTotalGb && ram > ramTotalGb * 0.8);
  const isDone = effectiveJob?.status === 'done' && effectiveJob.id === jobId;

  const detectedLoaders =
    version?.loaders && version.loaders.length > 0
      ? version.loaders.join(', ')
      : 'ตามค่าใน .mrpack';
  const detectedMcVersion =
    version?.gameVersions && version.gameVersions.length > 0
      ? version.gameVersions[0]
      : 'ตามค่าใน .mrpack';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedName || isFormatInvalid || isDuplicateName || submitting) return;

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await apiPost<{ jobId: string; job: JobProgress }>(
        '/api/content/install-modpack',
        {
          newServerName: trimmedName,
          projectId,
          versionId: version?.id,
          ram,
          port,
        },
      );
      setJobId(res.jobId);
      setPolledJob(res.job);
    } catch (err) {
      setErrorMsg((err as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-lg border border-blue-500/35 bg-[#0d1218] p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100 m-0">
            สร้างเซิร์ฟเวอร์ใหม่จาก Modpack: {projectTitle}
          </h3>
          <p className="text-xs text-slate-400 m-0 mt-0.5">
            ระบบจะสร้างเซิร์ฟเวอร์ใหม่แยกต่างหาก โดยไม่เขียนทับเซิร์ฟเวอร์เดิม
          </p>
        </div>
        {!submitting && !isDone ? (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
          >
            ย่อฟอร์ม
          </button>
        ) : null}
      </div>

      {/* Read-only Loader / MC Version Badges */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="px-2 py-1 rounded-md border border-slate-700 bg-[#151c26] text-slate-200">
          Loader: <strong className="mono">{detectedLoaders}</strong>
        </span>
        <span className="px-2 py-1 rounded-md border border-slate-700 bg-[#151c26] text-slate-200">
          MC Version: <strong className="mono">{detectedMcVersion}</strong>
        </span>
        {version ? (
          <span className="px-2 py-1 rounded-md border border-slate-700 bg-[#151c26] text-slate-300 mono">
            {version.versionNumber}
          </span>
        ) : null}
      </div>

      {!isDone ? (
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              ชื่อเซิร์ฟเวอร์ใหม่ * (ใช้ได้เฉพาะ a-z, A-Z, 0-9, _ และ -)
            </label>
            <input
              type="text"
              className="input mono"
              placeholder="เช่น Modpack_Season1"
              value={newServerName}
              onChange={(e) => setNewServerName(e.target.value.replace(/\s+/g, ''))}
              disabled={submitting}
              required
            />
            {isFormatInvalid ? (
              <p className="text-xs text-red-400 m-0 mt-1">
                ชื่อเซิร์ฟเวอร์ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข _ และ - เท่านั้น
              </p>
            ) : isDuplicateName ? (
              <p className="text-xs text-red-400 m-0 mt-1">
                มีเซิร์ฟเวอร์ชื่อ &quot;{trimmedName}&quot; อยู่แล้ว กรุณาตั้งชื่อใหม่
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between text-xs text-slate-300 mb-1">
                <label htmlFor="modpack-ram-range">กำหนด RAM</label>
                <span className="mono font-semibold text-slate-100 tabular-nums">
                  {ram} GB
                </span>
              </div>
              <input
                id="modpack-ram-range"
                type="range"
                min={2}
                max={sliderMaxRam}
                step={1}
                value={ram}
                disabled={submitting}
                onChange={(e) => setRam(Number(e.target.value) || 4)}
                className="w-full accent-blue-500 cursor-pointer"
              />
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {[2, 4, 6, 8, 12, 16].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={submitting}
                    onClick={() => setRam(preset)}
                    className={`px-2 py-0.5 rounded text-[11px] border cursor-pointer tabular-nums ${
                      ram === preset
                        ? 'border-blue-500 bg-blue-500/20 text-blue-200'
                        : 'border-slate-700 bg-[#151c26] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {preset} GB
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Server Port (แนะนำอัตโนมัติ)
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

          {isOverRamThreshold && ramTotalGb ? (
            <div
              className="rounded-md border px-3 py-2 text-xs flex items-center gap-2"
              style={{
                backgroundColor: 'var(--status-crashed-bg)',
                borderColor: 'var(--status-crashed-border)',
                color: '#fca5a5',
              }}
            >
              <Icons.AlertTriangle size={15} />
              <span>
                คำเตือน: RAM ที่เลือก ({ram} GB) เกิน 80% ของเครื่องทั้งหมด (
                {ramTotalGb.toFixed(1)} GB) อาจทำให้เครื่องค้างได้
              </span>
            </div>
          ) : null}

          {effectiveJob ? (
            <div className="rounded-md border border-slate-700 bg-[#151c26] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-blue-200 truncate">
                  {effectiveJob.step}
                </span>
                <span className="tabular-nums text-slate-200 font-mono">
                  {effectiveJob.progress}%
                </span>
              </div>
              <GpuProgressBar
                percent={effectiveJob.progress}
                label="ความคืบหน้าการสร้างเซิร์ฟเวอร์จาก Modpack"
              />
              <p className="text-xs text-slate-400 m-0">{effectiveJob.message}</p>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {errorMsg}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <TactileButton
              type="submit"
              className="btn btn-primary w-full sm:w-auto"
              pending={submitting}
              pendingText="กำลังติดตั้ง Modpack..."
              disabled={
                !trimmedName || isFormatInvalid || isDuplicateName || submitting
              }
            >
              <Icons.Plus size={15} />
              <span>เริ่มสร้างเซิร์ฟเวอร์จาก Modpack นี้</span>
            </TactileButton>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <div
            className="rounded-md border p-3 space-y-2"
            style={{
              backgroundColor: 'var(--status-online-bg)',
              borderColor: 'var(--status-online-border)',
            }}
          >
            <div className="flex items-center justify-between text-xs font-semibold text-emerald-300">
              <span>สร้างเซิร์ฟเวอร์ &quot;{effectiveJob.serverName}&quot; สำเร็จ!</span>
              <span className="mono">100%</span>
            </div>
            <GpuProgressBar
              percent={100}
              color="var(--status-online)"
              label="ติดตั้ง Modpack เสร็จสมบูรณ์"
            />
            <p className="text-xs text-slate-200 m-0">{effectiveJob.message}</p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <TactileButton
              type="button"
              className="btn btn-success w-full sm:w-auto"
              onClick={() => onServerCreated(effectiveJob.serverName)}
            >
              <Icons.Server size={15} />
              <span>สลับไปเซิร์ฟเวอร์ใหม่นี้</span>
            </TactileButton>
          </div>
        </div>
      )}
    </div>
  );
}
