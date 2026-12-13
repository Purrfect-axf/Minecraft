import React, { useCallback, useEffect, useState } from 'react';
import type {
  JobProgress,
  ServerJavaStatus,
  ServerSummary,
} from '../../../shared/types.ts';
import { apiGet, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { FolderPickerModal } from '../FolderPickerModal.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

export function JavaRuntimeCard({
  serverName,
  summary,
  activeJob = null,
  canManageServers = true,
  isOwner = false,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  activeJob?: JobProgress | null;
  canManageServers?: boolean;
  isOwner?: boolean;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [status, setStatus] = useState<ServerJavaStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installingMajor, setInstallingMajor] = useState<number | null>(null);
  const [selectedPath, setSelectedPath] = useState('');
  const [javaPickerOpen, setJavaPickerOpen] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<ServerJavaStatus & { success?: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/java/status`,
      );
      setStatus(res);
      setSelectedPath(res.configuredJavaPath || '');
    } catch {
      // Non-fatal if metadata is unavailable
    } finally {
      setLoading(false);
    }
  }, [serverName]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (
      activeJob &&
      activeJob.kind === 'java_install' &&
      activeJob.status === 'done'
    ) {
      void loadStatus();
    }
  }, [activeJob?.status, activeJob?.updatedAt, activeJob?.kind, loadStatus]);

  const handleRescan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      await apiGet('/api/java/runtimes?refresh=true');
      await loadStatus();
      onToast('success', 'สแกนรายการ Java ในเครื่องแล้ว');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const handleSave = async () => {
    if (!canManageServers || saving) return;
    setSaving(true);
    try {
      const res = await apiPut<ServerJavaStatus & { success?: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/java`,
        { javaPath: selectedPath },
      );
      setStatus(res);
      setSelectedPath(res.configuredJavaPath || '');
      onToast(
        'success',
        res.configuredJavaPath
          ? `ตั้งค่า Java ${res.resolvedRuntime?.major ?? ''} ให้เซิร์ฟนี้แล้ว`
          : 'ตั้งค่าใช้ Java อัตโนมัติแล้ว',
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePickJavaFolder = async (pickedDir: string) => {
    if (!canManageServers || !isOwner || saving) return;
    setSaving(true);
    try {
      const res = await apiPut<ServerJavaStatus & { success?: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/java`,
        { javaPath: pickedDir },
      );
      setStatus(res);
      setSelectedPath(res.configuredJavaPath || '');
      onToast(
        'success',
        `ตั้งค่า Java ${res.resolvedRuntime?.major ?? ''} ให้เซิร์ฟนี้แล้ว`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleInstallJava = async (major: number) => {
    if (!canManageServers || installingMajor !== null) return;
    setInstallingMajor(major);
    try {
      await apiPost('/api/java/install', { major });
      await loadStatus();
      onToast('success', `ติดตั้ง Java ${major} สำเร็จแล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setInstallingMajor(null);
    }
  };

  const javaJobActive = Boolean(
    activeJob &&
      activeJob.kind === 'java_install' &&
      activeJob.status !== 'done' &&
      activeJob.status !== 'error',
  );
  const isInstalling = installingMajor !== null || javaJobActive;

  const recommended = status?.recommendedMajor ?? 21;
  const installableMajors = status?.installableMajors ?? [8, 17, 21];
  const canAutoInstallRecommended = installableMajors.includes(recommended);

  const hasManagedMajor = (major: number) =>
    Boolean(
      status?.runtimes.some(
        (r) => r.major === major && r.source === 'managed',
      ),
    );
  const hasAnyMajor = (major: number) =>
    Boolean(status?.runtimes.some((r) => r.major === major));

  return (
    <section id="section-java" className="panel space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold m-0 text-[var(--text-primary)]">
            Java Runtime
          </h3>
          {status ? (
            status.compatible && status.resolvedRuntime ? (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border"
                style={{
                  color: 'var(--status-online)',
                  backgroundColor: 'var(--status-online-bg)',
                  borderColor: 'var(--status-online-border)',
                }}
              >
                <Icons.Check size={12} />
                <span>
                  Java {status.resolvedRuntime.major} (ตรงกับ MC{' '}
                  {status.gameVersion || 'นี้'})
                </span>
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border"
                style={{
                  color: 'var(--status-starting)',
                  backgroundColor: 'var(--status-starting-bg)',
                  borderColor: 'var(--status-starting-border)',
                }}
              >
                <Icons.AlertTriangle size={12} />
                <span>ต้องใช้ Java {recommended}</span>
              </span>
            )
          ) : null}
        </div>

        <TactileButton
          type="button"
          className="btn btn-xs btn-secondary"
          pending={scanning}
          pendingText="กำลังสแกน..."
          disabled={loading || isInstalling}
          onClick={() => void handleRescan()}
        >
          <Icons.Refresh size={13} />
          <span>สแกนใหม่</span>
        </TactileButton>
      </div>

      {summary && summary.state !== 'offline' ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
          <Icons.AlertTriangle size={14} />
          <span>เซิร์ฟเปิดอยู่ — เปลี่ยน Java แล้วจะมีผลหลังรีสตาร์ต</span>
        </div>
      ) : null}

      {status && !status.compatible ? (
        <div
          className="rounded-lg border px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{
            backgroundColor: 'var(--status-starting-bg)',
            borderColor: 'var(--status-starting-border)',
            color: '#fde68a',
          }}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="font-semibold">
              ต้องใช้ Java {recommended}
            </div>
            {status.warning ? (
              <div className="text-amber-100/85">{status.warning}</div>
            ) : null}
          </div>

          {canManageServers && canAutoInstallRecommended ? (
            <TactileButton
              type="button"
              className="btn btn-primary btn-sm shrink-0"
              pending={installingMajor === recommended}
              pendingText={`กำลังติดตั้ง Java ${recommended}...`}
              disabled={isInstalling}
              onClick={() => void handleInstallJava(recommended)}
            >
              <Icons.Download size={14} />
              <span>ติดตั้ง Java {recommended} อัตโนมัติ</span>
            </TactileButton>
          ) : null}
        </div>
      ) : null}

      {isInstalling ? (
        <div className="rounded-lg border border-blue-500/35 bg-[var(--bg-input)] px-3.5 py-2.5 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 text-blue-200">
            <span className="truncate">
              {activeJob?.kind === 'java_install'
                ? activeJob.step
                : `กำลังติดตั้ง Java ${installingMajor}...`}
            </span>
            <span className="tabular-nums shrink-0">
              {activeJob?.kind === 'java_install'
                ? `${Math.round(activeJob.progress)}%`
                : ''}
            </span>
          </div>
          <GpuProgressBar
            percent={
              activeJob?.kind === 'java_install'
                ? activeJob.progress
                : undefined
            }
            indeterminate={activeJob?.kind !== 'java_install'}
            label="ความคืบหน้าการติดตั้ง Java"
          />
        </div>
      ) : null}

      {/* Selector */}
      <div className="flex flex-col sm:flex-row sm:items-end gap-2.5 text-xs">
        <div className="flex-1 min-w-0">
          <label className="block text-[var(--text-secondary)] font-medium mb-1">
            เลือก Java สำหรับเซิร์ฟนี้
          </label>
          <select
            className="input"
            disabled={!canManageServers || saving || loading}
            value={selectedPath}
            onChange={(e) => setSelectedPath(e.target.value)}
          >
            <option value="">
              อัตโนมัติ (แนะนำ{status?.resolvedRuntime && !status.configuredJavaPath ? ` — Java ${status.resolvedRuntime.major}` : ''})
            </option>
            {status?.runtimes.map((rt) => (
              <option key={rt.id} value={rt.path}>
                {rt.label}
              </option>
            ))}
            {selectedPath &&
            !status?.runtimes.some((rt) => rt.path === selectedPath) ? (
              <option value={selectedPath}>
                {status?.resolvedRuntime &&
                status.resolvedRuntime.path === selectedPath
                  ? status.resolvedRuntime.label
                  : `กำหนดเอง (${selectedPath})`}
              </option>
            ) : null}
          </select>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canManageServers && isOwner ? (
            <TactileButton
              type="button"
              className="btn btn-secondary btn-sm shrink-0"
              disabled={loading || saving}
              onClick={() => setJavaPickerOpen(true)}
            >
              <Icons.Folder size={14} />
              <span>เลือกโฟลเดอร์</span>
            </TactileButton>
          ) : null}

          <TactileButton
            type="button"
            className="btn btn-primary btn-sm shrink-0"
            pending={saving}
            pendingText="กำลังบันทึก..."
            disabled={!canManageServers || loading}
            onClick={() => void handleSave()}
          >
            <Icons.Check size={14} />
            <span>บันทึก</span>
          </TactileButton>
        </div>
      </div>

      {status?.resolvedRuntime ? (
        <div className="text-[11px] mono text-[var(--text-muted)] break-all">
          กำลังใช้: {status.resolvedRuntime.path}
        </div>
      ) : null}

      {/* Compact LTS install buttons */}
      {canManageServers ? (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-subtle)] text-xs">
          <span className="text-[var(--text-muted)]">ติดตั้งเพิ่ม (Adoptium):</span>
          {installableMajors.map((major) => {
            const managed = hasManagedMajor(major);
            const available = hasAnyMajor(major);
            return (
              <TactileButton
                key={major}
                type="button"
                className={`btn btn-xs ${
                  managed ? 'btn-secondary' : 'btn-secondary'
                }`}
                pending={installingMajor === major}
                pendingText={`กำลังลง ${major}...`}
                disabled={isInstalling}
                onClick={() => void handleInstallJava(major)}
              >
                {managed || available ? (
                  <Icons.Check size={12} className="text-emerald-400" />
                ) : (
                  <Icons.Download size={12} />
                )}
                <span>Java {major}</span>
              </TactileButton>
            );
          })}
        </div>
      ) : null}

      <FolderPickerModal
        open={javaPickerOpen}
        scope="active-node"
        mode="java"
        allowCreateFolder={false}
        title="เลือกโฟลเดอร์ Java (JDK / JRE)"
        description="เลือกโฟลเดอร์หลักของ Java หรือโฟลเดอร์ bin ที่มีไฟล์ java.exe"
        onSelect={(pickedDir) => void handlePickJavaFolder(pickedDir)}
        onClose={() => setJavaPickerOpen(false)}
      />
    </section>
  );
}
