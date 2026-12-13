import React, { useEffect, useState } from 'react';
import type {
  DashboardPermissions,
  PlayerEntry,
  ServerJavaStatus,
  ServerLifecycleState,
  ServerNetworkStatus,
  ServerSummary,
  TelemetrySample,
  TelemetryServerMetrics,
} from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type { DashboardTabId } from './AppShell.tsx';
import { TelemetryCharts } from './TelemetryCharts.tsx';
import { GpuProgressBar, PixelAvatar, TactileButton } from './UiPrimitives.tsx';

function getThresholdBarColor(percent: number, normalColor: string): string {
  if (percent > 85) return 'var(--status-crashed)';
  if (percent > 75) return 'var(--status-starting)';
  return normalColor;
}

function formatUpdatedClock(ts: number | undefined): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '-';
  }
}

export function OverviewTab({
  serverName,
  summary,
  liveSamples = [],
  latestSample,
  permissions,
  onNavigateTab,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  liveSamples?: TelemetrySample[];
  latestSample: TelemetrySample | null;
  permissions: DashboardPermissions;
  onNavigateTab: (tab: DashboardTabId) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const canManageServers = permissions.canManageServers;
  const state: ServerLifecycleState = summary?.state ?? 'offline';

  const cpu = latestSample?.cpu ?? 0;
  const ramPct = latestSample?.ramPercent ?? 0;
  const ramUsed = latestSample?.ramUsedGb ?? 0;
  const ramTotal = latestSample?.ramTotalGb ?? 0;

  const diskFree = latestSample?.diskFreeGb ?? null;
  const diskTotal = latestSample?.diskTotalGb ?? null;
  const diskMount = latestSample?.diskMount || 'Disk';
  const diskUsedPct =
    diskFree !== null && diskTotal !== null && diskTotal > 0
      ? Math.max(0, Math.min(100, ((diskTotal - diskFree) / diskTotal) * 100))
      : null;

  const serverMetrics: TelemetryServerMetrics | null =
    latestSample?.servers?.[serverName] ?? null;

  const playersOnline =
    serverMetrics?.playersOnline ?? summary?.playersOnline ?? 0;
  const playersMax = serverMetrics?.playersMax ?? summary?.playersMax ?? 20;
  const playersPct =
    playersMax > 0 ? Math.min(100, (playersOnline / playersMax) * 100) : 0;

  const tpsValue = serverMetrics?.tps ?? summary?.tps ?? null;
  const showTpsCard = Boolean(
    serverMetrics?.tpsSupported || tpsValue !== null,
  );
  const tpsColor =
    tpsValue === null
      ? 'var(--text-secondary)'
      : tpsValue >= 18
        ? 'var(--status-online)'
        : tpsValue >= 15
          ? 'var(--status-starting)'
          : 'var(--status-crashed)';

  const primaryAddress =
    summary?.publicAddress || summary?.ipPort || '127.0.0.1:25565';
  const lanAddress = summary?.ipPort || '';
  const hasPublicAddress = Boolean(summary?.publicAddress);
  const isRadminAddress = Boolean(
    summary?.publicAddress &&
      /^26\.\d+\.\d+\.\d+(:\d+)?$/.test(summary.publicAddress),
  );
  const hasSeparateLan = Boolean(
    hasPublicAddress && lanAddress && lanAddress !== primaryAddress,
  );

  const [copiedIp, setCopiedIp] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedJoinLink, setCopiedJoinLink] = useState(false);
  const [publicJoinUrl, setPublicJoinUrl] = useState<string | null>(null);
  const [javaStatus, setJavaStatus] = useState<ServerJavaStatus | null>(null);
  const [onlinePlayers, setOnlinePlayers] = useState<PlayerEntry[]>([]);
  const [loadingPlayers, setLoadingPlayers] = useState(false);

  const [quickSettings, setQuickSettings] = useState({
    gamemode: 'survival',
    difficulty: 'normal',
    'max-players': '20',
    pvp: 'true',
    'online-mode': 'false',
    'white-list': 'false',
  });
  const [loadingQuick, setLoadingQuick] = useState(false);
  const [savingQuick, setSavingQuick] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingQuick(true);
    apiPost<{ settings: Record<string, string> }>(
      '/api/servers/quick-settings/get',
      { serverName },
    )
      .then((res) => {
        if (cancelled || !res.settings) return;
        setQuickSettings((prev) => ({
          gamemode: res.settings.gamemode || prev.gamemode,
          difficulty: res.settings.difficulty || prev.difficulty,
          'max-players': res.settings['max-players'] || prev['max-players'],
          pvp: res.settings.pvp || prev.pvp,
          'online-mode': res.settings['online-mode'] || prev['online-mode'],
          'white-list': res.settings['white-list'] || prev['white-list'],
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingQuick(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverName]);

  useEffect(() => {
    let cancelled = false;
    setJavaStatus(null);
    apiGet<ServerJavaStatus & { success?: boolean }>(
      `/api/servers/${encodeURIComponent(serverName)}/java/status`,
    )
      .then((res) => {
        if (!cancelled) setJavaStatus(res);
      })
      .catch(() => {
        if (!cancelled) setJavaStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serverName]);

  useEffect(() => {
    let cancelled = false;
    setPublicJoinUrl(null);
    apiGet<ServerNetworkStatus & { success?: boolean }>(
      `/api/servers/${encodeURIComponent(serverName)}/network/status`,
    )
      .then((res) => {
        if (cancelled) return;
        const cfg = res.shareConfig;
        if (cfg?.publicJoinEnabled && cfg.publicJoinToken) {
          setPublicJoinUrl(
            `${window.location.origin}/join/${cfg.publicJoinToken}`,
          );
        } else {
          setPublicJoinUrl(null);
        }
      })
      .catch(() => {
        if (!cancelled) setPublicJoinUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serverName]);

  useEffect(() => {
    let cancelled = false;
    const loadOnlinePlayers = () => {
      setLoadingPlayers(true);
      apiGet<{ players: PlayerEntry[] }>(
        `/api/servers/${encodeURIComponent(serverName)}/players`,
      )
        .then((res) => {
          if (cancelled) return;
          setOnlinePlayers((res.players || []).filter((p) => p.online));
        })
        .catch(() => {
          if (!cancelled) setOnlinePlayers([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingPlayers(false);
        });
    };
    loadOnlinePlayers();
    const timer = setInterval(loadOnlinePlayers, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [serverName, playersOnline]);

  const handleCopyIp = async () => {
    try {
      await navigator.clipboard.writeText(primaryAddress);
      setCopiedIp(true);
      onToast('success', 'คัดลอก IP แล้ว');
      setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      onToast('error', 'คัดลอกไม่สำเร็จ');
    }
  };

  const handleCopyInviteText = async () => {
    const versionText = [summary?.loader, summary?.gameVersion]
      .filter(Boolean)
      .join(' ');
    const ipLine = hasSeparateLan
      ? `IP (Radmin / ภายนอก): ${primaryAddress} | LAN: ${lanAddress}`
      : `IP เข้าเล่น: ${primaryAddress}`;
    const inviteMsg = [
      `ชวนมาเล่น Minecraft เซิร์ฟเวอร์ "${serverName}"${versionText ? ` (${versionText})` : ''}`,
      ipLine,
      'วิธีเข้า: 1. เข้าวง Wi-Fi หรือ Radmin VPN เดียวกัน -> 2. เปิด Minecraft ไปที่ Multiplayer -> 3. วาง IP แล้วเข้าเล่นเลย!',
    ].join('\n');

    try {
      await navigator.clipboard.writeText(inviteMsg);
      setCopiedInvite(true);
      onToast('success', 'คัดลอกคำชวนแล้ว');
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      onToast('error', 'คัดลอกไม่สำเร็จ');
    }
  };

  const handleCopyPublicJoinUrl = async () => {
    if (!publicJoinUrl) return;
    try {
      await navigator.clipboard.writeText(publicJoinUrl);
      setCopiedJoinLink(true);
      onToast('success', 'คัดลอกลิงก์ชวนเพื่อนแล้ว');
      setTimeout(() => setCopiedJoinLink(false), 1800);
    } catch {
      onToast('error', 'คัดลอกไม่สำเร็จ');
    }
  };

  const handleSaveQuickSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageServers || savingQuick) return;
    setSavingQuick(true);
    try {
      await apiPost('/api/servers/quick-settings/set', {
        serverName,
        settings: quickSettings,
      });
      onToast('success', 'บันทึกตั้งค่าเกมแล้ว');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingQuick(false);
    }
  };

  return (
    <div className="space-y-4">
      {javaStatus && !javaStatus.compatible ? (
        <div
          className="rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{
            backgroundColor: 'var(--status-starting-bg)',
            borderColor: 'var(--status-starting-border)',
            color: '#fde68a',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Icons.AlertTriangle size={16} className="shrink-0" />
            <span>
              เซิร์ฟนี้ต้องใช้ Java {javaStatus.recommendedMajor} แต่ยังไม่พร้อมใช้งาน
            </span>
          </div>
          <TactileButton
            type="button"
            className="btn btn-xs btn-primary shrink-0"
            onClick={() => onNavigateTab('settings')}
          >
            <Icons.Download size={13} />
            <span>ไปติดตั้ง Java</span>
          </TactileButton>
        </div>
      ) : null}

      {/* Row 1: Server Identity & Invite Strip (No duplicate power controls) */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <h1 className="text-lg font-bold text-[var(--text-primary)] m-0 truncate">
              {serverName}
            </h1>
            {summary?.loader || summary?.gameVersion ? (
              <span
                className="text-xs px-2.5 py-0.5 rounded-md border font-medium"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                {[summary?.loader, summary?.gameVersion]
                  .filter(Boolean)
                  .join(' ')}
              </span>
            ) : null}
            <span className="text-xs px-2 py-0.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 font-medium">
              {hasPublicAddress
                ? isRadminAddress
                  ? 'Radmin VPN'
                  : 'Public'
                : 'IP เข้าเล่น'}
            </span>
            <span className="mono text-sm font-semibold text-[var(--text-primary)] select-all break-all">
              {primaryAddress}
            </span>
            {hasSeparateLan ? (
              <span className="text-xs text-[var(--text-secondary)] mono">
                (LAN: {lanAddress})
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className={`btn btn-sm ${copiedIp ? 'btn-success' : 'btn-primary'}`}
              onClick={() => void handleCopyIp()}
            >
              {copiedIp ? <Icons.Check size={14} /> : <Icons.Copy size={14} />}
              <span>{copiedIp ? 'คัดลอกแล้ว' : 'คัดลอก IP'}</span>
            </TactileButton>

            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void handleCopyInviteText()}
            >
              {copiedInvite ? (
                <Icons.Check size={14} className="text-emerald-400" />
              ) : (
                <Icons.Clipboard size={14} />
              )}
              <span>{copiedInvite ? 'คัดลอกแล้ว' : 'คัดลอกคำชวน'}</span>
            </TactileButton>

            {publicJoinUrl ? (
              <TactileButton
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => void handleCopyPublicJoinUrl()}
              >
                {copiedJoinLink ? (
                  <Icons.Check size={14} className="text-emerald-400" />
                ) : (
                  <Icons.ExternalLink size={14} />
                )}
                <span>
                  {copiedJoinLink ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์ชวนเพื่อน'}
                </span>
              </TactileButton>
            ) : null}

            <span className="text-[11px] text-[var(--text-muted)] tabular-nums ml-1">
              อัปเดต {formatUpdatedClock(latestSample?.ts)}
            </span>
          </div>
        </div>

        <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-secondary)]">
          <summary className="font-medium text-[var(--text-primary)] cursor-pointer select-none">
            วิธีเข้าเล่น
          </summary>
          <ol className="m-0 mt-1.5 pl-4 space-y-0.5">
            <li>กดเปิดเซิร์ฟให้ขึ้นสถานะเปิดอยู่</li>
            <li>เข้า Wi-Fi หรือห้อง Radmin เดียวกัน</li>
            <li>เปิด Minecraft → Multiplayer → วาง IP</li>
          </ol>
        </details>
      </section>

      {/* Row 2: Performance KPI Cards Grid */}
      <section
        className={`grid grid-cols-2 md:grid-cols-3 gap-3 ${
          showTpsCard ? 'xl:grid-cols-6' : 'xl:grid-cols-5'
        }`}
        aria-label="ตัวชี้วัดเซิร์ฟเวอร์"
      >
        <div className="kpi-card">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>ผู้เล่น</span>
            <Icons.Users size={14} className="text-[var(--accent-light)]" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-[var(--text-primary)]">
            {playersOnline}
            <span className="text-sm font-medium text-[var(--text-secondary)]">
              /{playersMax}
            </span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-input)]">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${playersPct}%`,
                backgroundColor: 'var(--accent-primary)',
              }}
            />
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>CPU</span>
            <Icons.Activity size={14} className="text-[var(--chart-cpu)]" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-[var(--text-primary)]">
            {cpu.toFixed(0)}%
          </div>
          <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-input)]">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, cpu))}%`,
                backgroundColor: getThresholdBarColor(cpu, 'var(--chart-cpu)'),
              }}
            />
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>RAM</span>
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {ramUsed.toFixed(1)}/{ramTotal.toFixed(0)} GB
            </span>
          </div>
          <div className="text-2xl font-bold tabular-nums text-[var(--text-primary)]">
            {ramPct.toFixed(0)}%
          </div>
          <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-input)]">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, ramPct))}%`,
                backgroundColor: getThresholdBarColor(ramPct, 'var(--chart-ram)'),
              }}
            />
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>พื้นที่ Disk</span>
            <Icons.HardDrive size={14} className="text-[var(--text-muted)]" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-[var(--text-primary)]">
            {diskFree !== null ? `${diskFree.toFixed(0)} GB` : '-'}
          </div>
          <div className="space-y-1">
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-input)]">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${diskUsedPct ?? 0}%`,
                  backgroundColor: getThresholdBarColor(
                    diskUsedPct ?? 0,
                    'var(--accent-light)',
                  ),
                }}
              />
            </div>
            <div className="text-[11px] text-[var(--text-muted)] truncate tabular-nums">
              {diskTotal !== null && diskFree !== null
                ? `ว่าง ${diskFree.toFixed(0)}/${diskTotal.toFixed(0)} GB (${diskMount})`
                : diskMount}
            </div>
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Uptime</span>
            <Icons.Clock size={14} className="text-[var(--text-muted)]" />
          </div>
          <div className="text-lg sm:text-xl font-bold tabular-nums text-[var(--text-primary)] truncate">
            {state === 'online' && summary?.uptime ? summary.uptime : 'ปิดอยู่'}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] mono tabular-nums">
            Port {summary?.port || '-'}
          </div>
        </div>

        {showTpsCard ? (
          <div className="kpi-card">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>TPS</span>
              <span style={{ color: tpsColor }}>
                <Icons.Zap size={14} />
              </span>
            </div>
            <div
              className="text-2xl font-bold tabular-nums"
              style={{ color: tpsColor }}
            >
              {tpsValue !== null ? tpsValue.toFixed(1) : '-'}
            </div>
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-input)]">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${tpsValue !== null ? Math.min(100, (tpsValue / 20) * 100) : 0}%`,
                  backgroundColor: tpsColor,
                }}
              />
            </div>
          </div>
        ) : null}
      </section>

      {/* Row 3: Performance Charts (8 cols) + Online Players Card (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-8">
          <TelemetryCharts
            liveSamples={liveSamples}
            latestSample={latestSample}
            activeServer={serverName}
            activeSummary={summary}
            alwaysExpanded
          />
        </div>

        <section className="xl:col-span-4 panel flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold m-0 flex items-center gap-2 text-[var(--text-primary)]">
                <Icons.Users size={16} className="text-[var(--accent-light)]" />
                <span>ผู้เล่นออนไลน์</span>
              </h2>
              <span className="text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                {playersOnline}/{playersMax}
              </span>
            </div>

            {loadingPlayers && onlinePlayers.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                กำลังโหลด...
              </div>
            ) : onlinePlayers.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] py-7 px-3 text-center space-y-1">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  ยังไม่มีผู้เล่นออนไลน์
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mono">
                  {primaryAddress}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[210px] overflow-y-auto pr-0.5">
                {onlinePlayers.map((p) => (
                  <div
                    key={p.name}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PixelAvatar name={p.name} size={28} />
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {p.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {p.isOp ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35">
                          OP
                        </span>
                      ) : null}
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: 'var(--status-online)' }}
                        title="ออนไลน์"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary w-full"
            onClick={() => onNavigateTab('players')}
          >
            <Icons.Users size={14} />
            <span>จัดการผู้เล่น</span>
          </TactileButton>
        </section>
      </div>

      {/* Row 4: Quick Game Settings */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <Icons.SlidersHorizontal size={16} className="text-[var(--accent-light)]" />
            <span>ตั้งค่าเกมด่วน</span>
          </h2>
          {loadingQuick ? (
            <span className="text-xs text-[var(--text-muted)]">กำลังโหลด...</span>
          ) : null}
        </div>

        <form onSubmit={(e) => void handleSaveQuickSettings(e)} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                โหมดเกม
              </label>
              <select
                className="input"
                disabled={!canManageServers || savingQuick}
                value={quickSettings.gamemode}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, gamemode: e.target.value }))
                }
              >
                <option value="survival">Survival</option>
                <option value="creative">Creative</option>
                <option value="adventure">Adventure</option>
                <option value="spectator">Spectator</option>
              </select>
            </div>

            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                ความยาก
              </label>
              <select
                className="input"
                disabled={!canManageServers || savingQuick}
                value={quickSettings.difficulty}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, difficulty: e.target.value }))
                }
              >
                <option value="peaceful">Peaceful</option>
                <option value="easy">Easy</option>
                <option value="normal">Normal</option>
                <option value="hard">Hard</option>
              </select>
            </div>

            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                ผู้เล่นสูงสุด
              </label>
              <input
                type="number"
                min={1}
                disabled={!canManageServers || savingQuick}
                className="input tabular-nums"
                value={quickSettings['max-players']}
                onChange={(e) =>
                  setQuickSettings((p) => ({
                    ...p,
                    'max-players': e.target.value,
                  }))
                }
              />
            </div>

            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                PvP
              </label>
              <select
                className="input"
                disabled={!canManageServers || savingQuick}
                value={quickSettings.pvp}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, pvp: e.target.value }))
                }
              >
                <option value="true">เปิด</option>
                <option value="false">ปิด</option>
              </select>
            </div>

            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                ไอดีเถื่อน
              </label>
              <select
                className="input"
                disabled={!canManageServers || savingQuick}
                value={quickSettings['online-mode']}
                onChange={(e) =>
                  setQuickSettings((p) => ({
                    ...p,
                    'online-mode': e.target.value,
                  }))
                }
              >
                <option value="false">อนุญาต</option>
                <option value="true">เฉพาะไอดีแท้</option>
              </select>
              <span className="text-[11px] text-amber-300/85 mt-1 block">
                * มีผลหลังรีสตาร์ต
              </span>
            </div>

            <div>
              <label className="block text-[var(--text-secondary)] font-medium mb-1">
                Whitelist
              </label>
              <select
                className="input"
                disabled={!canManageServers || savingQuick}
                value={quickSettings['white-list']}
                onChange={(e) =>
                  setQuickSettings((p) => ({
                    ...p,
                    'white-list': e.target.value,
                  }))
                }
              >
                <option value="false">ปิด</option>
                <option value="true">เปิด</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {!canManageServers ? (
              <span className="text-xs text-amber-300">
                เฉพาะ Owner/Admin แก้ไขได้
              </span>
            ) : (
              <span />
            )}
            <TactileButton
              type="submit"
              className="btn btn-primary"
              pending={savingQuick}
              pendingText="กำลังบันทึก..."
              disabled={!canManageServers || loadingQuick}
            >
              <Icons.Check size={16} />
              <span>บันทึก</span>
            </TactileButton>
          </div>
        </form>
      </section>
    </div>
  );
}
