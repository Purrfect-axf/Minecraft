import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CrashDiagnosis,
  CrashReportSummary,
  EntityCleanupTarget,
  EntityCountsReport,
  PerformanceReport,
} from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type { ConfirmDialogRequest, ConfirmDialogResult } from '../ConfirmDialog.tsx';
import type { ToastKind } from '../ToastHost.tsx';
import { GpuProgressBar, TactileButton } from '../UiPrimitives.tsx';

function getScoreMeta(score: number): { label: string; color: string } {
  if (score >= 90) return { label: 'เยี่ยม', color: 'var(--status-online)' };
  if (score >= 70) return { label: 'ดี / พอใช้', color: 'var(--status-backup)' };
  if (score >= 50) return { label: 'ควรปรับจูน', color: 'var(--status-starting)' };
  return { label: 'เสี่ยงแลคหนัก', color: 'var(--status-crashed)' };
}

const CLEANUP_ROWS: ReadonlyArray<{
  target: EntityCleanupTarget;
  label: string;
}> = [
  { target: 'items', label: 'ไอเทมตกพื้น (Dropped Items)' },
  { target: 'xp_orbs', label: 'ลูกแก้ว XP (XP Orbs)' },
  { target: 'arrows', label: 'ลูกธนูค้างฉาก (Arrows)' },
  { target: 'unnamed_hostiles', label: 'มอนสเตอร์ไร้ชื่อ (Unnamed Hostiles)' },
];

export function DiagnosticsAndTuningView({
  serverName,
  isOnlineHint,
  onConfirm,
  onToast,
  onJumpToGeneral,
}: {
  serverName: string;
  isOnlineHint: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
  onJumpToGeneral: () => void;
}) {
  const [perf, setPerf] = useState<PerformanceReport | null>(null);
  const [selectedTuningIds, setSelectedTuningIds] = useState<Set<string>>(
    new Set(),
  );
  const [applyingTuning, setApplyingTuning] = useState(false);

  const [entities, setEntities] = useState<EntityCountsReport | null>(null);
  const [scanningEntities, setScanningEntities] = useState(false);
  const [cleaningTarget, setCleaningTarget] = useState<EntityCleanupTarget | null>(
    null,
  );

  const [diagnoses, setDiagnoses] = useState<CrashDiagnosis[]>([]);
  const [reports, setReports] = useState<CrashReportSummary[]>([]);
  const [hasLatestLog, setHasLatestLog] = useState(false);
  const [scanningCrashes, setScanningCrashes] = useState(false);
  const [togglingSuspectKey, setTogglingSuspectKey] = useState<string | null>(
    null,
  );

  const [viewerData, setViewerData] = useState<{
    fileName: string;
    content: string;
    truncated: boolean;
    sizeBytes: number;
  } | null>(null);
  const [loadingFile, setLoadingFile] = useState<string | null>(null);

  const closeViewerRef = useRef(() => setViewerData(null));

  const loadPerformance = useCallback(async () => {
    try {
      const res = await apiGet<{ report: PerformanceReport }>(
        `/api/servers/${encodeURIComponent(serverName)}/diagnostics/performance`,
      );
      setPerf(res.report);
      const defaults = new Set<string>();
      for (const r of res.report.recommendations) {
        if (r.autoFixable && (r.severity === 'high' || r.severity === 'medium')) {
          defaults.add(r.id);
        }
      }
      setSelectedTuningIds(defaults);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  }, [serverName, onToast]);

  const loadEntities = useCallback(async () => {
    setScanningEntities(true);
    try {
      const res = await apiGet<{ entities: EntityCountsReport }>(
        `/api/servers/${encodeURIComponent(serverName)}/diagnostics/entities`,
      );
      setEntities(res.entities);
    } catch {
      setEntities(null);
    } finally {
      setScanningEntities(false);
    }
  }, [serverName]);

  const loadCrashes = useCallback(async () => {
    setScanningCrashes(true);
    try {
      const res = await apiGet<{
        diagnoses: CrashDiagnosis[];
        reports: CrashReportSummary[];
        hasLatestLog: boolean;
      }>(`/api/servers/${encodeURIComponent(serverName)}/diagnostics/crashes`);
      setDiagnoses(res.diagnoses || []);
      setReports(res.reports || []);
      setHasLatestLog(Boolean(res.hasLatestLog));
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setScanningCrashes(false);
    }
  }, [serverName, onToast]);

  useEffect(() => {
    void loadPerformance();
    void loadEntities();
    void loadCrashes();
  }, [serverName, isOnlineHint, loadPerformance, loadEntities, loadCrashes]);

  // Separate Esc listener for crash viewer modal (does not reset state on WS telemetry ticks)
  useEffect(() => {
    if (!viewerData) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        closeViewerRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewerData]);

  const handleToggleTuning = (id: string) => {
    setSelectedTuningIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplyTuning = async () => {
    const ids = [...selectedTuningIds];
    if (ids.length === 0 || !perf || applyingTuning) return;

    const chosenRecs = perf.recommendations.filter(
      (r) => r.autoFixable && selectedTuningIds.has(r.id),
    );
    const filesAffected = [...new Set(chosenRecs.map((r) => r.file))];
    const details = chosenRecs
      .map((r) => `• ${r.file} (${r.key}): ${r.currentValue} → ${r.recommendedValue}`)
      .join('\n');

    const ok = await onConfirm({
      title: `ยืนยันปรับจูนประสิทธิภาพอัตโนมัติ (${chosenRecs.length} รายการ)`,
      description: `ไฟล์ที่จะแก้ไข (${filesAffected.join(', ')}):\n${details}\n\nระบบจะสำรองไฟล์ .bak ก่อนเขียนทับเสมอ (ค่าใหม่มีผลหลัง Restart เซิร์ฟเวอร์)`,
      confirmLabel: 'ปรับจูนเลย (.bak)',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    setApplyingTuning(true);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/diagnostics/apply-tuning`,
        { recommendationIds: ids },
      );
      onToast('success', res.message);
      await loadPerformance();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setApplyingTuning(false);
    }
  };

  const handleCleanupEntity = async (
    target: EntityCleanupTarget,
    label: string,
    count: number | null,
  ) => {
    if (!entities?.online || cleaningTarget) return;
    const countText = count !== null ? ` (${count.toLocaleString()} รายการ)` : '';
    const ok = await onConfirm({
      title: `ยืนยันเคลียร์${label}${countText}`,
      description: `ระบบจะลบเฉพาะ${label} และจะไม่แตะผู้เล่น สัตว์เลี้ยง (Pets) Villager บอส หรือม็อบที่มีป้ายชื่อ (Name Tag) อย่างเด็ดขาด`,
      confirmLabel: 'เคลียร์ตอนนี้',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    setCleaningTarget(target);
    try {
      const res = await apiPost<{ message: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/diagnostics/cleanup`,
        { target },
      );
      onToast('success', res.message);
      await loadEntities();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setCleaningTarget(null);
    }
  };

  const handleDisableSuspect = async (
    diagId: string,
    folder: 'mods' | 'plugins',
    fileName: string,
  ) => {
    const ok = await onConfirm({
      title: `ยืนยันปิดใช้งาน "${fileName}" ชั่วคราว`,
      description: `ระบบจะเปลี่ยนชื่อไฟล์ใน ${folder}/ เป็น "${fileName}.disabled" เพื่อให้คุณทดสอบเปิดเซิร์ฟเวอร์อีกครั้ง (จะมีผลหลัง Restart)`,
      confirmLabel: 'ปิดใช้งาน (.disabled)',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    const key = `${diagId}:${folder}:${fileName}`;
    setTogglingSuspectKey(key);
    try {
      const res = await apiPost<{
        folder: string;
        fileName: string;
        enabled: boolean;
      }>(`/api/servers/${encodeURIComponent(serverName)}/content/toggle`, {
        folder,
        fileName,
      });
      setDiagnoses((prev) =>
        prev.map((d) =>
          d.id !== diagId
            ? d
            : {
                ...d,
                suspects: d.suspects.map((s) =>
                  s.folder === folder && s.fileName === fileName
                    ? { ...s, fileName: res.fileName, enabled: res.enabled }
                    : s,
                ),
              },
        ),
      );
      onToast('success', `ปิดใช้งาน ${fileName} → ${res.fileName} แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTogglingSuspectKey(null);
    }
  };

  const handleViewFile = async (fileName: string) => {
    setLoadingFile(fileName);
    try {
      const res = await apiGet<{
        fileName: string;
        content: string;
        truncated: boolean;
        sizeBytes: number;
      }>(
        `/api/servers/${encodeURIComponent(serverName)}/diagnostics/crashes/${encodeURIComponent(fileName)}`,
      );
      setViewerData(res);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoadingFile(null);
    }
  };

  const handleCopyText = async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast('success', msg);
    } catch {
      onToast('info', text);
    }
  };

  const score = perf?.healthScore ?? 0;
  const scoreMeta = getScoreMeta(score);
  const autoFixableSelectedCount =
    perf?.recommendations.filter(
      (r) => r.autoFixable && selectedTuningIds.has(r.id),
    ).length ?? 0;

  return (
    <div className="space-y-4">
      {/* Top 2-Column Row: Performance Doctor + Live Lag Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {/* 1. Performance Doctor */}
        <section className="panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold m-0">
                1. Performance Doctor (ตรวจสุขภาพความลื่นไหล)
              </h3>
              <p className="text-xs text-slate-400 m-0">
                เทียบค่าปรับตั้งกับสเปกฮาร์ดแวร์และค่า TPS ล่าสุด
              </p>
            </div>
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={loadPerformance}
            >
              <Icons.Refresh size={13} />
              <span>วิเคราะห์ใหม่</span>
            </TactileButton>
          </div>

          {!perf ? (
            <div className="space-y-2 animate-pulse">
              <div className="h-14 rounded-lg bg-[var(--bg-elevated)]" />
              <div className="h-28 rounded-lg bg-[var(--bg-elevated)]" />
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl font-bold tabular-nums text-slate-100">
                      {perf.healthScore}
                    </span>
                    <span className="text-xs text-slate-400">/ 100</span>
                    <span
                      className="text-xs font-semibold px-2 py-0.5 rounded-full border"
                      style={{
                        color: scoreMeta.color,
                        borderColor: scoreMeta.color,
                      }}
                    >
                      {scoreMeta.label}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 tabular-nums">
                    TPS: {perf.latestTps !== null ? perf.latestTps.toFixed(1) : '-'}
                  </div>
                </div>

                <GpuProgressBar
                  percent={perf.healthScore}
                  color={scoreMeta.color}
                  label="Health Score"
                />

                <div className="text-[11px] text-slate-400 tabular-nums">
                  CPU {perf.cpuCores} Cores • RAM {perf.allocatedRamGb}/{perf.hostTotalRamGb} GB ({perf.jvmPreset})
                </div>
              </div>

              {perf.recommendations.length === 0 ? (
                <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
                  การตั้งค่าเซิร์ฟเวอร์เหมาะสมดีแล้ว ไม่พบจุดคอขวดสำคัญ
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-300">
                    คำแนะนำลดแลค ({perf.recommendations.length} รายการ):
                  </div>

                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                    {perf.recommendations.map((rec) => {
                      const sevStyle =
                        rec.severity === 'high'
                          ? 'border-red-500/40 bg-red-500/15 text-red-200'
                          : rec.severity === 'medium'
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                            : 'border-sky-500/40 bg-sky-500/15 text-sky-200';
                      const sevLabel =
                        rec.severity === 'high'
                          ? 'สูง'
                          : rec.severity === 'medium'
                            ? 'กลาง'
                            : 'ต่ำ';

                      return (
                        <div
                          key={rec.id}
                          className="rounded-lg border border-slate-800 bg-[#0d1218] p-2.5 flex items-start gap-2.5"
                        >
                          {rec.autoFixable ? (
                            <input
                              type="checkbox"
                              className="w-4 h-4 mt-0.5 accent-emerald-500 shrink-0 cursor-pointer"
                              aria-label={`เลือกปรับจูน ${rec.key}`}
                              checked={selectedTuningIds.has(rec.id)}
                              onChange={() => handleToggleTuning(rec.id)}
                            />
                          ) : (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 shrink-0 mt-0.5">
                              ปรับเอง
                            </span>
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded border ${sevStyle}`}
                              >
                                {sevLabel}
                              </span>
                              <code className="text-[11px] text-slate-200 font-semibold">
                                {rec.file} • {rec.key}
                              </code>
                              <span className="text-[11px] text-emerald-300 mono">
                                {rec.currentValue} → {rec.recommendedValue}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 m-0">
                              {rec.reasonTh}
                            </p>
                            {!rec.autoFixable ? (
                              <button
                                type="button"
                                onClick={onJumpToGeneral}
                                className="text-[11px] text-sky-300 hover:underline"
                              >
                                → ไปปรับในแท็บ ตั้งค่าหลัก &amp; JVM
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {perf.recommendations.some((r) => r.autoFixable) ? (
                    <TactileButton
                      type="button"
                      className="btn btn-sm btn-primary w-full"
                      disabled={autoFixableSelectedCount === 0 || applyingTuning}
                      pending={applyingTuning}
                      pendingText="กำลังสำรอง .bak และปรับจูน..."
                      onClick={handleApplyTuning}
                    >
                      <Icons.Zap size={14} />
                      <span>
                        ปรับจูนที่เลือกอัตโนมัติ ({autoFixableSelectedCount} รายการ • สำรอง .bak)
                      </span>
                    </TactileButton>
                  ) : null}
                </div>
              )}
            </>
          )}
        </section>

        {/* 2. Live Lag Inspector & Safe Cleanup */}
        <section className="panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold m-0">
                2. Live Lag Inspector (ตรวจและเคลียร์ Entity สด)
              </h3>
              <p className="text-xs text-slate-400 m-0">
                สแกนจำนวน Entity ปัจจุบันผ่าน RCON และเลือกเคลียร์เฉพาะสิ่งที่ปลอดภัย
              </p>
            </div>
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              disabled={!isOnlineHint && !entities?.online}
              pending={scanningEntities}
              onClick={loadEntities}
            >
              <Icons.Refresh size={13} />
              <span>สแกน Entity สด</span>
            </TactileButton>
          </div>

          <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200 flex items-start gap-2">
            <Icons.Shield size={14} className="shrink-0 text-emerald-400 mt-0.5" />
            <span>
              ไม่ลบผู้เล่น, สัตว์เลี้ยง (Pets), Villager, บอส หรือม็อบที่มีป้ายชื่อ (Name Tag) อย่างเด็ดขาด
            </span>
          </div>

          {!entities?.online ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-3 text-xs text-amber-200">
              เซิร์ฟเวอร์ปิดอยู่ — เปิดเซิร์ฟเวอร์เพื่อสแกนจำนวน Entity สดผ่าน RCON
            </div>
          ) : null}

          <div className="space-y-2">
            {CLEANUP_ROWS.map((row) => {
              const count = entities ? entities[row.target] : null;
              const disabled = !entities?.online || cleaningTarget !== null;
              return (
                <div
                  key={row.target}
                  className="rounded-lg border border-slate-800 bg-[#0d1218] px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-200">
                      {row.label}
                    </div>
                    <div className="text-[11px] text-slate-400 tabular-nums">
                      พบในโลก:{' '}
                      <strong className="text-slate-100">
                        {count !== null ? count.toLocaleString() : '-'}
                      </strong>{' '}
                      รายการ
                    </div>
                  </div>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-warning shrink-0"
                    disabled={disabled || count === 0}
                    pending={cleaningTarget === row.target}
                    onClick={() =>
                      handleCleanupEntity(row.target, row.label, count)
                    }
                  >
                    <Icons.Trash size={12} />
                    <span>เคลียร์</span>
                  </TactileButton>
                </div>
              );
            })}

            {entities?.online ? (
              <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 tabular-nums">
                <span>Entity ทั้งหมดในโลกตอนนี้: {entities.totalEntities ?? '-'}</span>
                <span>
                  อัปเดตเมื่อ{' '}
                  {new Date(entities.scannedAt).toLocaleTimeString('th-TH')}
                </span>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      {/* 3. Crash Report Analyzer */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold m-0">
              3. Crash Report Analyzer (วิเคราะห์ crash-reports/ และ latest.log)
            </h3>
            <p className="text-xs text-slate-400 m-0">
              ตรวจจับสาเหตุหลัก 7 รูปแบบอัตโนมัติพร้อมจับคู่ม็อด/ปลั๊กอินต้นเหตุ
            </p>
          </div>
          <div className="flex items-center gap-2">
            {hasLatestLog ? (
              <TactileButton
                type="button"
                className="btn btn-xs btn-secondary"
                pending={loadingFile === 'latest.log'}
                onClick={() => handleViewFile('latest.log')}
              >
                <Icons.File size={13} />
                <span>เปิดดู latest.log</span>
              </TactileButton>
            ) : null}
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              pending={scanningCrashes}
              onClick={loadCrashes}
            >
              <Icons.Refresh size={13} />
              <span>สแกนใหม่</span>
            </TactileButton>
          </div>
        </div>

        {diagnoses.length === 0 && reports.length === 0 ? (
          <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-4 text-xs text-emerald-200">
            ไม่พบประวัติ Crash Report หรือ Error ร้ายแรงล่าสุด
          </div>
        ) : (
          <div className="space-y-2.5">
            {diagnoses.map((diag) => {
              const sevColor =
                diag.severity === 'critical'
                  ? 'border-red-500/45 bg-red-950/20'
                  : diag.severity === 'high'
                    ? 'border-amber-500/45 bg-amber-950/15'
                    : 'border-sky-500/40 bg-sky-950/15';
              const badgeColor =
                diag.severity === 'critical'
                  ? 'bg-red-500/20 border-red-500/40 text-red-200'
                  : diag.severity === 'high'
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                    : 'bg-sky-500/20 border-sky-500/40 text-sky-200';

              return (
                <div
                  key={diag.id}
                  className={`rounded-lg border p-3.5 space-y-2.5 ${sevColor}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold ${badgeColor}`}
                      >
                        {diag.titleTh}
                      </span>
                      <code className="text-xs text-slate-300 truncate">
                        {diag.sourceFile}
                      </code>
                    </div>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-secondary shrink-0"
                      pending={loadingFile === diag.sourceFile}
                      onClick={() => handleViewFile(diag.sourceFile)}
                    >
                      <Icons.File size={13} />
                      <span>ดูไฟล์ Crash Report เต็ม</span>
                    </TactileButton>
                  </div>

                  <div className="text-xs text-slate-200">{diag.summaryTh}</div>
                  <div className="text-xs text-emerald-200">
                    คำแนะนำ: {diag.suggestionTh}
                  </div>

                  {diag.evidenceLine ? (
                    <div className="rounded bg-[#070a0e] border border-slate-800 px-2.5 py-1.5 text-[11px] mono text-slate-300 overflow-x-auto">
                      {diag.evidenceLine}
                    </div>
                  ) : null}

                  {diag.coordinates ? (
                    <div className="flex items-center gap-2 text-xs text-amber-200 tabular-nums">
                      <span>
                        พิกัดที่พบปัญหา: X={diag.coordinates.x}, Y=
                        {diag.coordinates.y}, Z={diag.coordinates.z}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            `${diag.coordinates!.x} ${diag.coordinates!.y} ${diag.coordinates!.z}`,
                            'คัดลอกพิกัดแล้ว',
                          )
                        }
                        className="btn btn-xs btn-secondary"
                      >
                        <Icons.Copy size={12} />
                        <span>คัดลอกพิกัด</span>
                      </button>
                    </div>
                  ) : null}

                  {diag.suspects.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/80">
                      <span className="text-[11px] text-slate-400">
                        ไฟล์ต้องสงสัย:
                      </span>
                      {diag.suspects.map((s, idx) => {
                        const toggleKey = `${diag.id}:${s.folder}:${s.fileName}`;
                        return (
                          <div
                            key={`${s.name}-${idx}`}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-700 bg-[#0d1218] px-2 py-1 text-xs"
                          >
                            <span className="mono text-slate-100">
                              {s.fileName || s.name}
                            </span>
                            {s.folder && s.fileName ? (
                              s.enabled ? (
                                <TactileButton
                                  type="button"
                                  className="btn btn-xs btn-warning"
                                  pending={togglingSuspectKey === toggleKey}
                                  onClick={() =>
                                    handleDisableSuspect(
                                      diag.id,
                                      s.folder!,
                                      s.fileName!,
                                    )
                                  }
                                >
                                  <span>ปิดใช้งานชั่วคราว (.disabled)</span>
                                </TactileButton>
                              ) : (
                                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-emerald-300">
                                  ปิดใช้งานแล้ว (.disabled)
                                </span>
                              )
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {reports.length > 0 ? (
              <div className="pt-2 border-t border-slate-800 space-y-1.5">
                <div className="text-xs font-medium text-slate-400">
                  ไฟล์ใน crash-reports/ ({reports.length} ไฟล์ล่าสุด)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {reports.map((r) => (
                    <button
                      key={r.fileName}
                      type="button"
                      onClick={() => handleViewFile(r.fileName)}
                      className="px-2.5 py-1.5 rounded border border-slate-800 bg-[#0d1218] hover:border-slate-600 text-xs mono text-slate-300"
                    >
                      {r.fileName}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Plain-Text Crash Viewer Modal (no raw HTML injection) */}
      {viewerData ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="crash-viewer-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setViewerData(null);
          }}
        >
          <div className="modal-box max-w-3xl p-5 overflow-hidden">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div className="min-w-0">
                <h2
                  id="crash-viewer-title"
                  className="text-base font-semibold m-0 mono truncate"
                >
                  {viewerData.fileName}
                </h2>
                <p className="text-xs text-slate-400 m-0 tabular-nums">
                  {(viewerData.sizeBytes / 1024).toFixed(1)} KB
                  {viewerData.truncated
                    ? ' (แสดงส่วนหัว/ท้ายเพื่อความรวดเร็ว)'
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <TactileButton
                  type="button"
                  className="btn btn-xs btn-secondary"
                  onClick={() =>
                    handleCopyText(viewerData.content, 'คัดลอกเนื้อหา Crash Report แล้ว')
                  }
                >
                  <Icons.Copy size={13} />
                  <span>คัดลอกทั้งหมด</span>
                </TactileButton>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setViewerData(null)}
                  aria-label="ปิดหน้าต่างดู Crash Report"
                >
                  <Icons.X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto mt-3 rounded-lg border border-slate-800 bg-[var(--bg-terminal)] p-3">
              <pre className="m-0 text-xs leading-relaxed mono text-slate-200 whitespace-pre-wrap break-words">
                {viewerData.content}
              </pre>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
