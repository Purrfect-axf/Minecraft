import React, { useEffect, useState } from 'react';
import type {
  JobProgress,
  ServerSummary,
  UpgradeCompatibilityPlan,
  UpgradeModCompatibilityItem,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

function GroupList({
  title,
  badgeClass,
  items,
  emptyText,
}: {
  title: string;
  badgeClass: string;
  items: UpgradeModCompatibilityItem[];
  emptyText: string;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${badgeClass}`}>
            {title}: {items.length}
          </span>
        </div>
        {items.length > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
          >
            {expanded ? 'ซ่อนรายชื่อ' : 'คลี่ดูรายชื่อ'}
          </button>
        ) : null}
      </div>

      {expanded ? (
        items.length === 0 ? (
          <p className="text-xs text-slate-500 m-0">{emptyText}</p>
        ) : (
          <div className="max-h-52 overflow-y-auto space-y-1.5 pt-1 border-t border-slate-800/80 text-xs">
            {items.map((item) => (
              <div
                key={`${item.folder}:${item.fileName}`}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-900/60"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-200 truncate">
                    {item.title}
                  </div>
                  <div className="text-[11px] text-slate-400 mono truncate">
                    {item.folder}/{item.fileName}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  {item.targetVersionNumber ? (
                    <span className="text-emerald-300 mono">
                      {item.currentVersionNumber || '?'} → {item.targetVersionNumber}
                    </span>
                  ) : (
                    <span className="text-slate-400 text-[11px]">
                      {item.reason || '-'}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}

export function VersionUpgraderView({
  serverName,
  serverSummary,
  activeJob,
  canManageServers = true,
  onCompleted,
  onConfirm,
  onToast,
}: {
  serverName: string;
  serverSummary: ServerSummary | null;
  activeJob: JobProgress | null;
  canManageServers?: boolean;
  onCompleted: () => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [plan, setPlan] = useState<UpgradeCompatibilityPlan | null>(null);
  const [selectedTarget, setSelectedTarget] = useState('');
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [upgradeMods, setUpgradeMods] = useState(true);
  const [disableIncompatibleMods, setDisableIncompatibleMods] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const loadInitialPlan = async () => {
    setLoadingPlan(true);
    try {
      const res = await apiGet<UpgradeCompatibilityPlan & { success: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/upgrade/plan`,
      );
      setPlan(res);
      if (res.availableVersions.length > 0) {
        const nextPick =
          res.availableVersions.find((v) => v !== res.currentVersion) ||
          res.availableVersions[0];
        setSelectedTarget(nextPick);
      } else {
        setSelectedTarget('');
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoadingPlan(false);
    }
  };

  useEffect(() => {
    void loadInitialPlan();
  }, [serverName]);

  const handleScan = async (target = selectedTarget) => {
    if (!target.trim() || scanning) return;
    setScanning(true);
    try {
      const res = await apiGet<UpgradeCompatibilityPlan & { success: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/upgrade/plan?targetVersion=${encodeURIComponent(
          target.trim(),
        )}`,
      );
      setPlan(res);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const isRunning = Boolean(
    plan?.isRunning ||
      (serverSummary &&
        serverSummary.state !== 'offline' &&
        serverSummary.state !== 'crashed'),
  );

  const activeUpgradeJob =
    activeJob &&
    activeJob.kind === 'upgrade' &&
    activeJob.serverName === serverName &&
    activeJob.status !== 'done' &&
    activeJob.status !== 'error'
      ? activeJob
      : null;

  const handleExecute = async () => {
    if (!selectedTarget.trim() || executing || isRunning || !canManageServers) {
      return;
    }

    const compatCount = plan?.compatible.length ?? 0;
    const incompatCount = plan?.incompatible.length ?? 0;

    const confirmRes = await onConfirm({
      title: `ยืนยันอัปเกรด ${serverName} เป็นเวอร์ชัน ${selectedTarget}`,
      description: `เปลี่ยนจาก ${plan?.currentVersion || '-'} เป็น ${selectedTarget} (${plan?.loader || 'server'})\n• ระบบจะสร้าง Full Backup อัตโนมัติก่อนทุกครั้ง (หาก Backup ล้มเหลวจะหยุดทันที)\n• อัปเดตม็อดที่รองรับ: ${upgradeMods ? `${compatCount} ตัว` : 'ปิดไว้'}\n• ปิดใช้งานม็อดที่ยังไม่รองรับชั่วคราว: ${disableIncompatibleMods ? `${incompatCount} ตัว` : 'ปิดไว้'}`,
      confirmLabel: `เริ่มอัปเกรดเป็น ${selectedTarget}`,
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setExecuting(true);
    try {
      const res = await apiPost<{
        targetVersion: string;
        backupFile: string;
        upgradedModsCount: number;
        disabledModsCount: number;
      }>(`/api/servers/${encodeURIComponent(serverName)}/upgrade/execute`, {
        targetVersion: selectedTarget.trim(),
        upgradeMods,
        disableIncompatibleMods,
      });
      onToast(
        'success',
        `อัปเกรดเป็น ${res.targetVersion} สำเร็จ (Backup: ${res.backupFile}, อัปเดตม็อด ${res.upgradedModsCount} ตัว)`,
      );
      onCompleted();
      await loadInitialPlan();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setExecuting(false);
    }
  };

  const handleRollback = async () => {
    if (rollingBack || isRunning || !canManageServers) return;
    const confirmRes = await onConfirm({
      title: `ยืนยัน Rollback "${serverName}" กลับเวอร์ชันเดิม`,
      description: `ระบบจะคืนค่าไฟล์แกนเซิร์ฟเวอร์และ .panel-meta.json กลับเป็น ${
        plan?.rollback.fromVersion || 'เวอร์ชันก่อนหน้า'
      } จากโฟลเดอร์ .upgrade-rollback/`,
      confirmLabel: 'ยืนยัน Rollback เวอร์ชันเดิม',
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setRollingBack(true);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/upgrade/rollback`,
        {},
      );
      onToast('success', res.message);
      onCompleted();
      await loadInitialPlan();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setRollingBack(false);
    }
  };

  if (loadingPlan && !plan) {
    return (
      <div className="panel py-12 text-center text-sm text-slate-400">
        กำลังโหลดข้อมูลเวอร์ชันเซิร์ฟเวอร์...
      </div>
    );
  }

  const versionOptions = plan?.availableVersions.slice(0, 60) || [];

  return (
    <div className="space-y-4">
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold m-0">
              Safe Version Upgrader (อัปเกรดเวอร์ชันปลอดภัย)
            </h2>
            <p className="text-xs text-slate-400 m-0 mt-0.5">
              เวอร์ชันปัจจุบัน:{' '}
              <strong className="text-slate-200">
                {plan?.loader || 'server'} {plan?.currentVersion || 'ไม่ระบุ'}
              </strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="เลือกเวอร์ชันเป้าหมาย"
              className="input !w-auto !min-h-[38px] text-xs"
              value={selectedTarget}
              disabled={executing || scanning || versionOptions.length === 0}
              onChange={(e) => setSelectedTarget(e.target.value)}
            >
              {versionOptions.length === 0 ? (
                <option value="">ไม่พบรายการเวอร์ชัน</option>
              ) : (
                versionOptions.map((ver) => (
                  <option key={ver} value={ver}>
                    {ver}
                    {ver === plan?.currentVersion ? ' (ปัจจุบัน)' : ''}
                  </option>
                ))
              )}
            </select>

            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              pending={scanning}
              pendingText="กำลังสแกน..."
              disabled={!selectedTarget || executing}
              onClick={() => void handleScan(selectedTarget)}
            >
              <Icons.Search size={14} />
              <span>สแกนความเข้ากันได้</span>
            </TactileButton>
          </div>
        </div>

        {isRunning ? (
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
              กรุณาปิดเซิร์ฟเวอร์ให้สนิทก่อนอัปเกรดหรือ Rollback เวอร์ชัน
            </span>
          </div>
        ) : null}

        {!canManageServers ? (
          <div className="rounded-lg border border-slate-700 bg-slate-900/60 px-3.5 py-2.5 text-xs text-slate-300">
            เฉพาะบัญชี Owner หรือ Admin เท่านั้นที่สามารถสั่งอัปเกรดหรือ Rollback ได้ (คุณสามารถสแกนดูความเข้ากันได้ของม็อดได้)
          </div>
        ) : null}

        {plan?.targetVersion ? (
          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <div className="text-xs font-semibold text-slate-300">
              ผลตรวจความเข้ากันได้ของเนื้อหาสำหรับ {plan.loader}{' '}
              <span className="text-blue-300">{plan.targetVersion}</span>:
            </div>

            <div className="grid grid-cols-1 gap-2.5">
              <GroupList
                title="อัปเกรดอัตโนมัติได้ (Modrinth)"
                badgeClass="bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                items={plan.compatible}
                emptyText="ไม่มีม็อดที่รองรับเวอร์ชันเป้าหมายในกลุ่มนี้"
              />
              <GroupList
                title="ยังไม่รองรับเวอร์ชันเป้าหมาย"
                badgeClass="bg-red-500/15 text-red-300 border-red-500/35"
                items={plan.incompatible}
                emptyText="ทุกม็อดบน Modrinth รองรับเวอร์ชันนี้แล้ว!"
              />
              <GroupList
                title="อัปโหลดเอง / CurseForge"
                badgeClass="bg-slate-700/40 text-slate-300 border-slate-600"
                items={plan.unmanaged}
                emptyText="ไม่มีไฟล์ที่อัปโหลดเอง"
              />
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-3.5 space-y-2 text-xs">
              <div className="font-semibold text-slate-200">
                ตัวเลือกความปลอดภัยระหว่างอัปเกรด:
              </div>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={upgradeMods}
                  disabled={executing}
                  onChange={(e) => setUpgradeMods(e.target.checked)}
                  className="w-4 h-4 accent-blue-500"
                />
                <span>
                  อัปเดตม็อดกลุ่มที่รองรับ ({plan.compatible.length} ตัว) ให้ตรงเวอร์ชันใหม่
                </span>
              </label>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={disableIncompatibleMods}
                  disabled={executing}
                  onChange={(e) => setDisableIncompatibleMods(e.target.checked)}
                  className="w-4 h-4 accent-blue-500"
                />
                <span>
                  ปิดใช้งานม็อดที่ยังไม่รองรับชั่วคราว (.jar.disabled) เพื่อกันเซิร์ฟเวอร์แครช
                </span>
              </label>
              <div className="text-[11px] text-emerald-300 flex items-center gap-1.5 pt-1">
                <Icons.Shield size={13} />
                <span>
                  ระบบจะสร้าง Full Backup + สำรองแกนเดิม (.upgrade-rollback/) ก่อนเปลี่ยนไฟล์เสมอ
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-800 py-8 text-center text-xs text-slate-400">
            เลือกเวอร์ชันเป้าหมายด้านบน แล้วกด &quot;สแกนความเข้ากันได้&quot; เพื่อตรวจสอบม็อดทั้งหมดก่อนอัปเกรด
          </div>
        )}

        {activeUpgradeJob ? (
          <div className="rounded-lg border border-blue-500/40 bg-[#0d1218] p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-blue-200">
                {activeUpgradeJob.step}
              </span>
              <span className="mono tabular-nums text-slate-300">
                {activeUpgradeJob.progress}%
              </span>
            </div>
            <GpuProgressBar
              percent={activeUpgradeJob.progress}
              label="ความคืบหน้าการอัปเกรดเซิร์ฟเวอร์"
            />
            <p className="text-xs text-slate-400 m-0">{activeUpgradeJob.message}</p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
          <div>
            {plan?.rollback.available ? (
              <TactileButton
                type="button"
                className="btn btn-warning btn-sm"
                pending={rollingBack}
                pendingText="กำลัง Rollback..."
                disabled={!canManageServers || isRunning || executing}
                onClick={() => void handleRollback()}
              >
                <Icons.RotateCcw size={14} />
                <span>
                  ย้อนกลับเวอร์ชันเดิม ({plan.rollback.fromVersion || 'Rollback'})
                </span>
              </TactileButton>
            ) : null}
          </div>

          <TactileButton
            type="button"
            className="btn btn-primary"
            pending={executing}
            pendingText="กำลังอัปเกรด..."
            disabled={
              !canManageServers ||
              isRunning ||
              !selectedTarget ||
              rollingBack
            }
            onClick={() => void handleExecute()}
          >
            <Icons.Zap size={15} />
            <span>
              เริ่มอัปเกรดเป็น {selectedTarget || '...'}
            </span>
          </TactileButton>
        </div>
      </section>
    </div>
  );
}
