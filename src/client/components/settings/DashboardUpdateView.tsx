import React, { useEffect, useState } from 'react';
import type {
  DashboardUpdateApplyResult,
  DashboardUpdateStatus,
  RemoteNodeSummary,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

function formatThaiDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('th-TH');
}

function formatMegabytes(bytes: number | null | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DashboardUpdateView({
  activeNodeId,
  remoteNodes,
  canApplyUpdate,
  onConfirm,
  onToast,
}: {
  activeNodeId: string;
  remoteNodes: RemoteNodeSummary[];
  canApplyUpdate: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [updateStatus, setUpdateStatus] = useState<DashboardUpdateStatus | null>(null);
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateApplying, setUpdateApplying] = useState(false);
  const [updateResult, setUpdateResult] =
    useState<DashboardUpdateApplyResult | null>(null);
  const [updateActionError, setUpdateActionError] = useState('');

  const activeTargetLabel =
    activeNodeId === 'local'
      ? 'เครื่องนี้ (Local)'
      : remoteNodes.find((n) => n.id === activeNodeId)?.name || activeNodeId;

  const loadUpdateStatus = async (fetchRemote = false) => {
    if (fetchRemote) {
      setUpdateChecking(true);
    } else {
      setUpdateLoading(true);
    }
    setUpdateActionError('');
    try {
      const res = await apiGet<{ status: DashboardUpdateStatus }>(
        `/api/update/status${fetchRemote ? '?fetch=1' : ''}`,
      );
      setUpdateStatus(res.status);
      if (fetchRemote) {
        if (res.status.error) {
          onToast('warning', res.status.error);
        } else if (res.status.updateAvailable) {
          onToast(
            'info',
            res.status.mode === 'release'
              ? `พบเวอร์ชันใหม่ ${res.status.latestVersion || ''} บน GitHub Releases`
              : `พบอัปเดตใหม่ ${res.status.behindCount} commit (${res.status.remoteCommit || ''})`,
          );
        } else {
          onToast('success', 'แดชบอร์ดเครื่องนี้เป็นเวอร์ชันล่าสุดแล้ว');
        }
      }
    } catch (err) {
      const msg = (err as Error).message;
      setUpdateActionError(msg);
      if (fetchRemote) {
        onToast('error', msg);
      }
    } finally {
      setUpdateLoading(false);
      setUpdateChecking(false);
    }
  };

  useEffect(() => {
    setUpdateStatus(null);
    setUpdateResult(null);
    setUpdateActionError('');
    void loadUpdateStatus(false);
  }, [activeNodeId]);

  const handleApplyUpdate = async () => {
    if (!updateStatus || !canApplyUpdate) return;
    const hasRunning = updateStatus.activeServers.length > 0;
    const isReleaseMode = updateStatus.mode === 'release';
    const isDesktopMode = Boolean(updateStatus.desktopMode);
    const confirmRes = await onConfirm({
      title: isDesktopMode
        ? `ดาวน์โหลดตัวติดตั้งอัปเดตสำหรับ "${activeTargetLabel}"?`
        : `อัปเดตและรีสตาร์ตแดชบอร์ดบน "${activeTargetLabel}"?`,
      description: isReleaseMode
        ? isDesktopMode
          ? hasRunning
            ? `คำเตือน: พบเซิร์ฟเวอร์กำลังรันอยู่ (${updateStatus.activeServers.join(', ')}) — ระบบจะดาวน์โหลดตัวติดตั้งเวอร์ชัน ${updateStatus.latestVersion || 'ใหม่'}, ตรวจ SHA-256 และเปิดหน้าต่างตัวติดตั้งเวอร์ชันใหม่ (ตัวเซิร์ฟเวอร์ Minecraft ที่เปิดอยู่จะไม่ถูกปิด แต่ตัวโปรแกรม Desktop อาจต้องปิดชั่วคราวระหว่างติดตั้ง) ยืนยันหรือไม่?`
            : `ระบบจะดาวน์โหลดตัวติดตั้งเวอร์ชัน ${updateStatus.latestVersion || 'ใหม่'}, ตรวจความถูกต้องด้วย SHA-256 และเปิดหน้าต่างตัวติดตั้งเวอร์ชันใหม่ให้คุณกดทำตามขั้นตอนบนหน้าจอ`
          : hasRunning
            ? `คำเตือน: พบเซิร์ฟเวอร์กำลังรันอยู่ (${updateStatus.activeServers.join(', ')}) — ตัวเซิร์ฟเวอร์ Minecraft จะไม่ถูกปิด แต่ตัวโปรแกรม Dashboard จะดาวน์โหลด ${updateStatus.latestVersion || 'เวอร์ชันใหม่'}, ตรวจ SHA-256 และรีสตาร์ตตัวเองชั่วคราว ~5-10 วินาที ยืนยันอัปเดตขณะรันหรือไม่?`
            : `ระบบจะดาวน์โหลดไฟล์ .exe เวอร์ชัน ${updateStatus.latestVersion || 'ใหม่'}, ตรวจความถูกต้องด้วย SHA-256 แล้วสลับไฟล์และรีสตาร์ตโปรแกรมให้อัตโนมัติ`
        : hasRunning
          ? `คำเตือน: พบเซิร์ฟเวอร์กำลังรันอยู่ (${updateStatus.activeServers.join(', ')}) — ตัวเซิร์ฟเวอร์ Minecraft จะไม่ถูกปิด แต่หน้าเว็บ Dashboard จะรีสตาร์ตและตัดการเชื่อมต่อชั่วคราว ~5-10 วินาที ยืนยันอัปเดตขณะรันหรือไม่?`
          : `ระบบจะดึงโค้ดใหม่ ${updateStatus.behindCount} commit (${updateStatus.remoteCommit || ''}), Build หน้าเว็บใหม่ และรีสตาร์ต Dashboard อัตโนมัติ (ใช้เวลาประมาณ 5-15 วินาที)`,
      confirmLabel: hasRunning
        ? 'ยืนยันอัปเดตขณะรัน'
        : isDesktopMode
          ? 'ดาวน์โหลดและเปิดตัวติดตั้ง'
          : 'อัปเดตและรีสตาร์ต',
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setUpdateApplying(true);
    setUpdateActionError('');
    try {
      const res = await apiPost<{ result: DashboardUpdateApplyResult }>(
        '/api/update/apply',
        {
          allowWhileRunning: hasRunning,
          restart: true,
        },
      );
      setUpdateResult(res.result);
      onToast('success', res.result.message);
      if (res.result.restarting) {
        setTimeout(() => {
          void loadUpdateStatus(false);
        }, 4500);
      } else {
        await loadUpdateStatus(false);
      }
    } catch (err) {
      const msg = (err as Error).message;
      setUpdateActionError(msg);
      onToast('error', msg);
    } finally {
      setUpdateApplying(false);
    }
  };

  return (
    <section className="panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold m-0 flex items-center gap-2">
          <Icons.ArrowUpCircle size={17} className="text-violet-400" />
          <span>อัปเดตโปรแกรม ({activeTargetLabel})</span>
        </h2>

        <TactileButton
          type="button"
          className="btn btn-xs btn-secondary"
          disabled={updateChecking || updateApplying || updateLoading}
          onClick={() => void loadUpdateStatus(true)}
        >
          <Icons.Refresh
            size={13}
            className={updateChecking ? 'animate-spin' : ''}
          />
          <span>
            {updateChecking ? 'กำลังเช็ก...' : 'เช็กอัปเดต'}
          </span>
        </TactileButton>
      </div>

      {updateLoading && !updateStatus ? (
        <div className="text-xs text-slate-400 py-2">
          กำลังโหลด...
        </div>
      ) : updateStatus ? (
        <div className="space-y-3">
          {updateStatus.mode === 'release' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                <div className="text-slate-400">เวอร์ชันปัจจุบัน</div>
                <div className="font-medium text-slate-100">
                  v{updateStatus.appVersion}
                </div>
                <div className="text-[11px] text-emerald-300">
                  {updateStatus.desktopMode
                    ? 'โหมด Desktop App (Installer)'
                    : 'โหมด Standalone (.exe)'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                <div className="text-slate-400">เวอร์ชันล่าสุดบน GitHub</div>
                <div className="font-mono text-slate-100 truncate">
                  {updateStatus.latestVersion || 'ยังไม่ได้เช็ก'}
                </div>
                {updateStatus.remoteCommitDate ? (
                  <div className="text-[11px] text-slate-400 truncate">
                    เผยแพร่เมื่อ {formatThaiDateTime(updateStatus.remoteCommitDate)}
                  </div>
                ) : null}
              </div>

              <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                <div className="text-slate-400">คลัง GitHub Releases</div>
                {updateStatus.releaseRepo ? (
                  <a
                    href={`https://github.com/${updateStatus.releaseRepo}/releases`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-blue-300 hover:underline inline-flex items-center gap-1 truncate max-w-full"
                  >
                    <span className="truncate">{updateStatus.releaseRepo}</span>
                    <Icons.ExternalLink size={11} />
                  </a>
                ) : (
                  <div className="font-mono text-slate-400">-</div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                  <div className="text-slate-400">เวอร์ชัน &amp; Branch</div>
                  <div className="font-medium text-slate-100">
                    v{updateStatus.appVersion}
                    {updateStatus.branch ? ` • ${updateStatus.branch}` : ''}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                  <div className="text-slate-400">Commit ปัจจุบัน</div>
                  <div className="font-mono text-slate-100 truncate">
                    {updateStatus.currentCommit || '-'}
                    {updateStatus.currentCommitDate
                      ? ` (${formatThaiDateTime(updateStatus.currentCommitDate)})`
                      : ''}
                  </div>
                  {updateStatus.currentCommitMessage ? (
                    <div className="text-[11px] text-slate-400 truncate">
                      {updateStatus.currentCommitMessage}
                    </div>
                  ) : null}
                </div>

                <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
                  <div className="text-slate-400">Remote Repository</div>
                  <div className="font-mono text-slate-200 truncate">
                    {updateStatus.remoteUrl || 'ยังไม่ตั้ง origin'}
                  </div>
                </div>
              </div>

              {!updateStatus.isGitRepo ? (
                <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-3 text-xs text-amber-200 space-y-1">
                  <div className="font-medium flex items-center gap-1.5">
                    <Icons.Info size={14} className="text-amber-300 shrink-0" />
                    <span>ยังไม่พบประวัติ Git (.git) ในโฟลเดอร์นี้</span>
                  </div>
                  <div className="text-amber-100/90">
                    หากต้องการใช้ Auto-Update จาก GitHub ให้ติดตั้งโปรเจกต์ด้วยคำสั่ง{' '}
                    <code className="px-1.5 py-0.5 rounded bg-black/30 font-mono">
                      git clone &lt;GitHub Repo URL&gt;
                    </code>{' '}
                    (ดูขั้นตอนเพิ่มเติมในไฟล์ <span className="font-mono">FRIEND-SETUP.md</span>)
                  </div>
                </div>
              ) : null}

              {updateStatus.dirty ? (
                <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-3 text-xs text-rose-200 space-y-1">
                  <div className="font-medium">
                    พบไฟล์โค้ดที่ถูกแก้ไขค้างไว้ในเครื่อง ({updateStatus.dirtyFiles.length} ไฟล์)
                  </div>
                  <div className="font-mono text-[11px] text-rose-200/90 max-h-20 overflow-y-auto">
                    {updateStatus.dirtyFiles.join(', ')}
                  </div>
                  <div className="text-rose-200/80">
                    กรุณา commit/discard การแก้ไขโค้ดในเครื่องก่อนอัปเดต เพื่อป้องกันข้อมูลหาย
                  </div>
                </div>
              ) : null}
            </>
          )}

          {updateStatus.activeServers.length > 0 ? (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-2.5 text-xs text-amber-200">
              เซิร์ฟเวอร์ที่กำลังรันอยู่ตอนนี้:{' '}
              <strong>{updateStatus.activeServers.join(', ')}</strong> (ควรปิดก่อน หรือยืนยันอัปเดตเฉพาะตัว Dashboard)
            </div>
          ) : null}

          {updateStatus.error ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-2.5 text-xs text-rose-200">
              {updateStatus.error}
            </div>
          ) : null}

          {updateActionError ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-2.5 text-xs text-rose-200">
              {updateActionError}
            </div>
          ) : null}

          {updateResult ? (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/20 p-3 text-xs text-emerald-200 space-y-1">
              <div className="font-medium">{updateResult.message}</div>
              {updateResult.steps.length > 0 ? (
                <div className="text-[11px] text-emerald-300/90">
                  {updateResult.steps.join(' -> ')}
                </div>
              ) : null}
            </div>
          ) : null}

          {!canApplyUpdate ? (
            <div className="text-xs text-amber-300">
              บัญชีระดับ Admin สามารถตรวจสอบสถานะอัปเดตได้ (เฉพาะ Owner เท่านั้นที่สั่งติดตั้งอัปเดตได้)
            </div>
          ) : null}

          {updateStatus.mode === 'release' ? (
            updateStatus.updateAvailable ? (
              <div className="rounded-xl border border-violet-500/45 bg-violet-950/20 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-violet-200 flex items-center gap-2 flex-wrap">
                      <span>พบเวอร์ชันใหม่ {updateStatus.latestVersion}</span>
                      {formatMegabytes(updateStatus.assetSizeBytes) ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] bg-violet-500/20 text-violet-200 border border-violet-400/30">
                          {formatMegabytes(updateStatus.assetSizeBytes)}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-300 flex flex-wrap items-center gap-2">
                      {updateStatus.assetName ? (
                        <span className="font-mono text-[11px] text-slate-300">
                          {updateStatus.assetName}
                        </span>
                      ) : null}
                      {updateStatus.releaseUrl ? (
                        <a
                          href={updateStatus.releaseUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-300 hover:underline inline-flex items-center gap-1"
                        >
                          <span>ดูรายละเอียด Release</span>
                          <Icons.ExternalLink size={12} />
                        </a>
                      ) : null}
                    </div>
                  </div>

                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!canApplyUpdate || updateApplying || updateStatus.updating}
                    onClick={() => void handleApplyUpdate()}
                  >
                    <Icons.Download size={15} />
                    <span>
                      {updateApplying || updateStatus.updating
                        ? 'กำลังอัปเดต...'
                        : 'อัปเดตเลย'}
                    </span>
                  </TactileButton>
                </div>

                {updateStatus.releaseNotes ? (
                  <div className="rounded-lg border border-slate-700/70 bg-slate-950/50 p-2.5 text-[11px] text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                    {updateStatus.releaseNotes}
                  </div>
                ) : null}
              </div>
            ) : updateStatus.latestVersion ? (
              <div className="text-xs text-emerald-300 flex items-center gap-1.5">
                <Icons.Check size={14} />
                <span>
                  เวอร์ชันตรงกับ Release ล่าสุดแล้ว ({updateStatus.latestVersion})
                </span>
              </div>
            ) : null
          ) : updateStatus.isGitRepo && updateStatus.gitAvailable ? (
            updateStatus.updateAvailable ? (
              <div className="rounded-xl border border-violet-500/45 bg-violet-950/20 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs sm:text-sm font-semibold text-violet-200">
                    มีอัปเดตใหม่กว่า {updateStatus.behindCount} commit (
                    <span className="font-mono">
                      {updateStatus.remoteCommit || 'origin'}
                    </span>
                    )
                  </div>
                  {updateStatus.remoteCommitMessage ? (
                    <div className="text-xs text-slate-300 truncate">
                      ล่าสุด: {updateStatus.remoteCommitMessage}
                      {updateStatus.remoteCommitDate
                        ? ` • ${formatThaiDateTime(updateStatus.remoteCommitDate)}`
                        : ''}
                    </div>
                  ) : null}
                </div>

                <TactileButton
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={
                    !canApplyUpdate ||
                    updateApplying ||
                    updateStatus.dirty ||
                    updateStatus.updating
                  }
                  onClick={() => void handleApplyUpdate()}
                >
                  <Icons.ArrowUpCircle size={15} />
                  <span>
                    {updateApplying || updateStatus.updating
                      ? 'กำลังอัปเดต...'
                      : 'อัปเดตและรีสตาร์ต'}
                  </span>
                </TactileButton>
              </div>
            ) : updateStatus.remoteCommit ? (
              <div className="text-xs text-emerald-300 flex items-center gap-1.5">
                <Icons.Check size={14} />
                <span>
                  เวอร์ชันตรงกับ GitHub ล่าสุดแล้ว ({updateStatus.remoteCommit})
                </span>
              </div>
            ) : null
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
