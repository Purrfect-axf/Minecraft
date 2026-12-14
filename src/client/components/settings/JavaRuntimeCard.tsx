import React, { useCallback, useEffect, useState } from 'react';
import type {
  JobProgress,
  ServerJavaStatus,
  ServerSummary,
} from '../../../shared/types.ts';
import { apiDelete, apiGet, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { FolderPickerModal } from '../FolderPickerModal.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

export function JavaRuntimeCard({
  serverName,
  summary,
  activeJob = null,
  canManageServers = true,
  isOwner = false,
  onConfirm,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  activeJob?: JobProgress | null;
  canManageServers?: boolean;
  isOwner?: boolean;
  onConfirm?: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [status, setStatus] = useState<ServerJavaStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installingMajor, setInstallingMajor] = useState<number | null>(null);
  const [deletingMajor, setDeletingMajor] = useState<number | null>(null);
  const [selectedPath, setSelectedPath] = useState('');
  const [otherMajorInput, setOtherMajorInput] = useState('');
  const [javaPickerOpen, setJavaPickerOpen] = useState(false);

  const loadStatus = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const res = await apiGet<ServerJavaStatus & { success?: boolean }>(
          `/api/servers/${encodeURIComponent(serverName)}/java/status${
            refresh ? '?refresh=true' : ''
          }`,
        );
        setStatus(res);
        setSelectedPath(res.configuredJavaPath || '');
      } catch {
        // Non-fatal if metadata is unavailable
      } finally {
        setLoading(false);
      }
    },
    [serverName],
  );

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
      await loadStatus(true);
      onToast('success', 'สแกนรายการ Java ในเครื่องและอัปเดตรุ่น Adoptium แล้ว');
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
  const installableMajors = status?.installableMajors ?? [8, 11, 16, 17, 21, 25];
  const ltsMajorsSet = new Set(
    status?.ltsMajors && status.ltsMajors.length > 0
      ? status.ltsMajors
      : [8, 11, 17, 21, 25],
  );
  const latestMajor =
    status?.latestMajor ??
    (installableMajors.length > 0 ? Math.max(...installableMajors) : 25);
  const canAutoInstallRecommended = installableMajors.includes(recommended);

  const quickMajorSet = new Set<number>();
  for (const m of [8, 17, 21, 25]) {
    if (installableMajors.includes(m)) quickMajorSet.add(m);
  }
  if (installableMajors.includes(latestMajor)) {
    quickMajorSet.add(latestMajor);
  }
  if (quickMajorSet.size === 0) {
    for (const m of installableMajors.slice(0, 4)) quickMajorSet.add(m);
  }
  const quickMajors = [...quickMajorSet].sort((a, b) => a - b);
  const otherMajors = installableMajors
    .filter((m) => !quickMajorSet.has(m))
    .sort((a, b) => a - b);

  const selectedOtherMajor = Number(otherMajorInput);
  const hasValidOtherMajor =
    Number.isInteger(selectedOtherMajor) &&
    otherMajors.includes(selectedOtherMajor);
  const showNonLtsNote =
    !ltsMajorsSet.has(latestMajor) ||
    (hasValidOtherMajor && !ltsMajorsSet.has(selectedOtherMajor));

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
          <label
            htmlFor="server-java-select"
            className="block text-[var(--text-secondary)] font-medium mb-1"
          >
            เลือก Java สำหรับเซิร์ฟนี้
          </label>
          <select
            id="server-java-select"
            aria-label="เลือก Java สำหรับเซิร์ฟนี้"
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

      {/* Install Java (LTS + Latest + Other versions) */}
      {canManageServers ? (
        <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)] text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--text-muted)]">
              ติดตั้งเพิ่ม (Adoptium):
            </span>
            {quickMajors.map((major) => {
              const managed = hasManagedMajor(major);
              const available = hasAnyMajor(major);
              const isLatest = major === latestMajor;
              const isLts = ltsMajorsSet.has(major);
              const badgeText =
                isLatest && !isLts
                  ? 'ล่าสุด'
                  : isLatest && isLts
                    ? 'LTS ล่าสุด'
                    : isLts
                      ? 'LTS'
                      : '';
              return (
                <TactileButton
                  key={major}
                  type="button"
                  className="btn btn-xs btn-secondary"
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
                  <span>
                    Java {major}
                    {badgeText ? ` · ${badgeText}` : ''}
                  </span>
                </TactileButton>
              );
            })}
          </div>

          {otherMajors.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="เลือกเวอร์ชัน Java อื่นเพิ่มเติม"
                className="input text-xs py-1.5 w-auto min-w-[200px]"
                disabled={isInstalling || loading}
                value={otherMajorInput}
                onChange={(e) => setOtherMajorInput(e.target.value)}
              >
                <option value="">เวอร์ชันอื่นทั้งหมด ({otherMajors.length} รุ่น)...</option>
                {otherMajors.map((major) => {
                  const isLts = ltsMajorsSet.has(major);
                  const available = hasAnyMajor(major);
                  return (
                    <option key={major} value={String(major)}>
                      Java {major}
                      {isLts ? ' (LTS)' : ''}
                      {available ? ' — มีในเครื่องแล้ว' : ''}
                    </option>
                  );
                })}
              </select>
              <TactileButton
                type="button"
                className="btn btn-xs btn-secondary shrink-0"
                pending={
                  hasValidOtherMajor && installingMajor === selectedOtherMajor
                }
                pendingText={`กำลังลง ${selectedOtherMajor}...`}
                disabled={isInstalling || !hasValidOtherMajor}
                onClick={() => {
                  if (hasValidOtherMajor) {
                    void handleInstallJava(selectedOtherMajor);
                  }
                }}
              >
                <Icons.Download size={12} />
                <span>ติดตั้งรุ่นที่เลือก</span>
              </TactileButton>
            </div>
          ) : null}

          {showNonLtsNote || status?.catalogSource === 'fallback' ? (
            <div className="text-[11px] text-[var(--text-muted)] space-y-0.5">
              {showNonLtsNote ? (
                <div>
                  * รุ่นล่าสุด (Non-LTS) เหมาะสำหรับทดสอบหรือเซิร์ฟรุ่นใหม่มาก —
                  Mod/Plugin เก่าบางตัวอาจยังไม่รองรับ
                </div>
              ) : null}
              {status?.catalogSource === 'fallback' ? (
                <div>
                  * แสดงรายการสำรอง (เชื่อมต่อ Adoptium ไม่ได้ชั่วคราว —
                  กดสแกนใหม่เมื่อต่อเน็ตเพื่อดึงรุ่นล่าสุด)
                </div>
              ) : null}
            </div>
          ) : null}

          {(() => {
            const managedRuntimes = (status?.runtimes || []).filter(
              (rt) => rt.source === 'managed',
            );
            if (managedRuntimes.length === 0) return null;
            return (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Java ที่ดาวน์โหลดผ่านโปรแกรม ({managedRuntimes.length} รุ่น):
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {managedRuntimes.map((rt) => (
                    <span
                      key={rt.id}
                      className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-[11px] text-slate-200"
                    >
                      <span>
                        Java {rt.major}{' '}
                        <span className="text-slate-400 mono">({rt.versionText})</span>
                      </span>
                      <button
                        type="button"
                        disabled={isInstalling || deletingMajor !== null}
                        title={`ลบ Java ${rt.major} ที่โหลดผ่านโปรแกรม`}
                        aria-label={`ลบ Java ${rt.major}`}
                        onClick={async () => {
                          if (onConfirm) {
                            const ok = await onConfirm({
                              title: `ลบ Java ${rt.major} ที่ดาวน์โหลดมา`,
                              description: `ลบไฟล์ Java ${rt.major} (${rt.versionText}) ออกจากโฟลเดอร์ runtimes เพื่อคืนพื้นที่ดิสก์? (หากมีเซิร์ฟเวอร์กำลังรันด้วยรุ่นนี้ระบบจะไม่อนุญาตให้ลบ)`,
                              confirmLabel: 'ลบ Java นี้',
                              variant: 'danger',
                            });
                            if (!ok.confirmed) return;
                          }
                          setDeletingMajor(rt.major);
                          try {
                            const res = await apiDelete<{ message?: string }>(
                              `/api/java/runtimes/${rt.major}`,
                            );
                            onToast('success', res.message || `ลบ Java ${rt.major} แล้ว`);
                            await loadStatus(true);
                          } catch (err) {
                            onToast('error', (err as Error).message);
                          } finally {
                            setDeletingMajor(null);
                          }
                        }}
                        className="p-0.5 rounded text-slate-400 hover:text-red-300 hover:bg-red-500/15 cursor-pointer bg-transparent border-0"
                      >
                        <Icons.Trash size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            );
          })()}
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
