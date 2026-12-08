import React, { useEffect, useRef, useState } from 'react';
import type {
  AuthUser,
  DashboardPermissions,
  DashboardRole,
  NotificationItem,
  RemoteNodeSummary,
  ServerSummary,
  TelemetrySample,
} from '../../shared/types.ts';
import { Icons } from '../lib/icons.tsx';
import type { WsConnectionState } from '../lib/ws-client.ts';
import {
  GpuProgressBar,
  StatusBadge,
  StatusDot,
  TactileButton,
} from './UiPrimitives.tsx';

function getRoleBadgeMeta(role: DashboardRole): {
  label: string;
  className: string;
} {
  switch (role) {
    case 'owner':
      return { label: 'Owner', className: 'role-badge-owner' };
    case 'admin':
      return { label: 'Admin', className: 'role-badge-admin' };
    case 'moderator':
      return { label: 'Mod', className: 'role-badge-moderator' };
    case 'viewer':
    default:
      return { label: 'Viewer', className: 'role-badge-viewer' };
  }
}

export type DashboardTabId =
  | 'console'
  | 'world'
  | 'players'
  | 'files'
  | 'backups'
  | 'mods'
  | 'settings';

const NAV_TABS: Array<{ id: DashboardTabId; label: string }> = [
  { id: 'console', label: 'Console' },
  { id: 'world', label: 'โลก & อัตโนมัติ' },
  { id: 'players', label: 'ผู้เล่น' },
  { id: 'files', label: 'จัดการไฟล์' },
  { id: 'backups', label: 'Backup' },
  { id: 'mods', label: 'เนื้อหา & ม็อด' },
  { id: 'settings', label: 'ตั้งค่า' },
];

export function AppShell({
  servers,
  activeServer,
  activeSummary,
  latestSample,
  wsState,
  onReconnectWs,
  notifications,
  activeTab,
  currentUser,
  permissions,
  activeNodeId = 'local',
  activeRemoteNode = null,
  remoteNodes = [],
  onSelectNode,
  onOpenNodeSettings,
  onSelectServer,
  onSelectTab,
  onOpenCreateWizard,
  onPowerAction,
  powerPending,
  onLogout,
  children,
}: {
  servers: ServerSummary[];
  activeServer: string | null;
  activeSummary: ServerSummary | null;
  latestSample: TelemetrySample | null;
  wsState: WsConnectionState;
  onReconnectWs: () => void;
  notifications: NotificationItem[];
  activeTab: DashboardTabId;
  currentUser?: AuthUser | null;
  permissions?: DashboardPermissions;
  activeNodeId?: string;
  activeRemoteNode?: RemoteNodeSummary | null;
  remoteNodes?: RemoteNodeSummary[];
  onSelectNode?: (nodeId: string) => void;
  onOpenNodeSettings?: () => void;
  onSelectServer: (name: string) => void;
  onSelectTab: (tab: DashboardTabId) => void;
  onOpenCreateWizard: () => void;
  onPowerAction: (action: 'start' | 'restart' | 'stop' | 'force-kill') => void;
  powerPending: string | null;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const canControlLifecycle = permissions ? permissions.canControlLifecycle : true;
  const canForceKill = permissions ? permissions.canForceKill : true;
  const canManageServers = permissions ? permissions.canManageServers : true;
  const isOwner = currentUser?.role === 'owner';
  const roleMeta = getRoleBadgeMeta(currentUser?.role || 'owner');
  const displayUsername = currentUser?.username || 'owner';
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [copiedLan, setCopiedLan] = useState(false);

  const tabsBarRef = useRef<HTMLDivElement | null>(null);
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const updateIndicator = () => {
      const bar = tabsBarRef.current;
      const btn = tabBtnRefs.current[activeTab];
      if (!bar || !btn || bar.clientWidth === 0) return;
      const x = btn.offsetLeft;
      const scale = btn.offsetWidth / bar.clientWidth;
      bar.style.setProperty('--tab-x', `${x}px`);
      bar.style.setProperty('--tab-scale', String(scale));
    };
    const raf = requestAnimationFrame(updateIndicator);
    const activeBtn = tabBtnRefs.current[activeTab];
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      activeBtn.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        inline: 'nearest',
        block: 'nearest',
      });
    }
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [activeTab, servers.length, activeSummary?.playersOnline]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const cpu = latestSample?.cpu ?? 0;
  const ramPct = latestSample?.ramPercent ?? 0;
  const diskMount = latestSample?.diskMount || 'Disk';
  const diskFree = latestSample?.diskFreeGb ?? null;

  const state = activeSummary?.state ?? 'offline';
  const isOnlineOrStarting = state === 'online' || state === 'starting';
  const isStopping = state === 'stopping';
  const isOfflineOrCrashed = state === 'offline' || state === 'crashed';

  const primaryAddress =
    activeSummary?.publicAddress || activeSummary?.ipPort || '';
  const hasPublicAddress = Boolean(activeSummary?.publicAddress);
  const showLanAddress = Boolean(
    hasPublicAddress &&
      activeSummary?.ipPort &&
      activeSummary.ipPort !== primaryAddress,
  );

  const copyIp = async () => {
    if (!primaryAddress) return;
    try {
      await navigator.clipboard.writeText(primaryAddress);
      setCopiedIp(true);
      setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const copyLanIp = async () => {
    if (!activeSummary?.ipPort) return;
    try {
      await navigator.clipboard.writeText(activeSummary.ipPort);
      setCopiedLan(true);
      setTimeout(() => setCopiedLan(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const wsPill =
    wsState === 'open' ? (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        <span
          className="w-2 h-2 rounded-full"
          style={{ backgroundColor: 'var(--status-online)' }}
        />
        <span>เชื่อมต่อสด</span>
      </span>
    ) : wsState === 'reconnecting' ? (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap"
        style={{
          backgroundColor: 'var(--status-starting-bg)',
          borderColor: 'var(--status-starting-border)',
          color: '#fde68a',
        }}
      >
        <span
          className="w-2 h-2 rounded-full animate-pulse"
          style={{ backgroundColor: 'var(--status-starting)' }}
        />
        <span>กำลังเชื่อมต่อใหม่...</span>
      </span>
    ) : (
      <button
        type="button"
        onClick={onReconnectWs}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap cursor-pointer"
        style={{
          backgroundColor: 'var(--status-crashed-bg)',
          borderColor: 'var(--status-crashed-border)',
          color: '#fca5a5',
        }}
      >
        <span
          className="w-2 h-2 rounded-full"
          style={{ backgroundColor: 'var(--status-crashed)' }}
        />
        <span>ขาดการเชื่อมต่อ (แตะเพื่อเชื่อมใหม่)</span>
      </button>
    );

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="px-4 py-4 border-b border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold tracking-tight text-slate-100">
            MC Cockpit v2
          </span>
          <button
            type="button"
            className="btn-icon lg:hidden"
            onClick={() => setDrawerOpen(false)}
            aria-label="ปิดรายการเซิร์ฟเวอร์"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between text-slate-400">
            <span>Host CPU / RAM</span>
            <span className="tabular-nums font-semibold text-slate-200">
              {cpu.toFixed(0)}% / {ramPct.toFixed(0)}%
            </span>
          </div>
          <GpuProgressBar
            percent={ramPct}
            color={ramPct > 85 ? 'var(--status-crashed)' : 'var(--chart-ram)'}
            label="การใช้งาน RAM เครื่อง"
          />
          <div className="flex items-center justify-between text-slate-400">
            <span>พื้นที่ {diskMount}</span>
            <span className="tabular-nums text-slate-300">
              {diskFree !== null ? `${diskFree.toFixed(0)} GB ว่าง` : '-'}
            </span>
          </div>
        </div>
      </div>

      <div className="px-4 py-3 border-b border-slate-800/80 space-y-2">
        {isOwner && onSelectNode ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Icons.Globe size={12} className="text-sky-400" />
                <span>เครื่องที่ควบคุม</span>
              </span>
              {onOpenNodeSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    onOpenNodeSettings();
                  }}
                  className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  จัดการเครื่องลูก
                </button>
              ) : null}
            </div>
            <select
              aria-label="เลือกเครื่องที่ควบคุม"
              value={activeNodeId}
              onChange={(e) => {
                setDrawerOpen(false);
                onSelectNode(e.target.value);
              }}
              className="field-input w-full text-xs py-1.5"
            >
              <option value="local">เครื่องนี้ (Local)</option>
              {remoteNodes.map((n) => (
                <option key={n.id} value={n.id} disabled={!n.enabled}>
                  {n.name}
                  {!n.enabled
                    ? ' (ปิดใช้งาน)'
                    : n.online === false
                      ? ' (ออฟไลน์)'
                      : n.online === true
                        ? ` (${n.serverCount ?? 0} srv)`
                        : ''}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      <div className="px-4 py-3 flex items-center justify-between border-b border-slate-800/80">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          เซิร์ฟเวอร์ ({servers.length})
        </span>
        {canManageServers ? (
          <TactileButton
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              setDrawerOpen(false);
              onOpenCreateWizard();
            }}
          >
            <Icons.Plus size={14} />
            <span>สร้างเซิร์ฟเวอร์</span>
          </TactileButton>
        ) : null}
      </div>

      <nav className="flex-1 overflow-y-auto p-2.5 space-y-1" aria-label="รายชื่อเซิร์ฟเวอร์">
        {servers.map((srv) => {
          const isSelected = srv.name === activeServer;
          const subtitle =
            srv.state === 'online'
              ? `${srv.loader || 'server'} ${srv.gameVersion || ''} • ${srv.playersOnline}/${srv.playersMax}`
              : `${srv.loader || 'server'} ${srv.gameVersion || ''} • ${
                  srv.state === 'starting'
                    ? 'กำลังเปิด'
                    : srv.state === 'stopping'
                      ? 'กำลังปิด'
                      : srv.state === 'backing-up'
                        ? 'Backup'
                        : 'ปิดอยู่'
                }`;
          return (
            <button
              key={srv.name}
              type="button"
              onClick={() => {
                onSelectServer(srv.name);
                setDrawerOpen(false);
              }}
              className={`server-card ${isSelected ? 'is-active' : ''}`}
            >
              <div className="flex items-center gap-2.5">
                <StatusDot state={srv.state} />
                <span className="font-semibold text-sm truncate">{srv.name}</span>
              </div>
              <div className="text-xs text-slate-400 pl-5 mt-0.5 truncate tabular-nums">
                {subtitle.trim()}
              </div>
            </button>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Sidebar */}
      <aside
        className="hidden lg:flex w-[260px] shrink-0 flex-col border-r"
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
          style={{ backgroundColor: 'rgba(5, 8, 13, 0.72)' }}
        >
          <aside
            className="w-72 max-w-[85vw] h-full border-r"
            style={{
              backgroundColor: 'var(--bg-sidebar)',
              borderColor: 'var(--border-default)',
            }}
          >
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile Top Bar */}
        <div
          className="lg:hidden flex items-center justify-between gap-2 px-3 py-2.5 border-b"
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="btn btn-secondary btn-sm"
          >
            <Icons.Menu size={16} />
            <span>เซิร์ฟเวอร์</span>
          </button>

          <div className="flex items-center gap-1.5">
            <span
              className={`role-badge ${roleMeta.className} text-[11px]`}
              title={`เข้าสู่ระบบในชื่อ ${displayUsername}`}
            >
              {displayUsername} · {roleMeta.label}
            </span>
            {wsPill}
            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              className="btn-icon relative"
              aria-label="การแจ้งเตือน"
            >
              <Icons.Bell size={16} />
              {notifications.length > 0 ? (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-500" />
              ) : null}
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="btn-icon"
              aria-label="ออกจากระบบ"
            >
              <Icons.Logout size={16} />
            </button>
          </div>
        </div>

        {/* Active Server Header */}
        <header
          className="border-b px-4 lg:px-6 pt-4 pb-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {activeSummary ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <StatusBadge state={state} />
                  <h1 className="text-lg lg:text-xl font-bold truncate m-0">
                    {activeSummary.name}
                  </h1>
                  {activeSummary.loader ? (
                    <span
                      className="text-xs px-2 py-0.5 rounded-md border font-medium"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {activeSummary.loader}{' '}
                      {activeSummary.gameVersion || ''}
                    </span>
                  ) : null}
                </div>

                {/* Desktop User Role Badge, WS Pill, Notifications & Logout */}
                <div className="hidden lg:flex items-center gap-2 relative">
                  <span
                    className={`role-badge ${roleMeta.className}`}
                    title={`ผู้ใช้: ${displayUsername} (${roleMeta.label})`}
                  >
                    <Icons.Shield size={12} />
                    <span>{displayUsername}</span>
                    <span className="opacity-70">·</span>
                    <span>{roleMeta.label}</span>
                  </span>
                  {wsPill}
                  <button
                    type="button"
                    onClick={() => setNotifOpen((v) => !v)}
                    className="btn-icon relative"
                    aria-label="การแจ้งเตือน"
                  >
                    <Icons.Bell size={16} />
                    {notifications.length > 0 ? (
                      <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-500" />
                    ) : null}
                  </button>
                  <TactileButton
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onLogout}
                  >
                    <Icons.Logout size={15} />
                    <span>ออก</span>
                  </TactileButton>
                </div>
              </div>

              {/* Notifications Popover */}
              {notifOpen ? (
                <div
                  className="rounded-lg border p-3 max-h-60 overflow-y-auto space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-default)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">
                      การแจ้งเตือนล่าสุด ({notifications.length})
                    </span>
                    <button
                      type="button"
                      className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                      onClick={() => setNotifOpen(false)}
                    >
                      ปิด
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-400 m-0">ยังไม่มีการแจ้งเตือน</p>
                  ) : (
                    notifications.slice(0, 10).map((n) => (
                      <div
                        key={n.id}
                        className="text-xs border-t border-slate-700/60 pt-2"
                      >
                        <div className="font-semibold text-slate-200">{n.title}</div>
                        <div className="text-slate-400">{n.message}</div>
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {/* Connection Info & Power Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 text-sm">
                  {hasPublicAddress ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 text-[11px] font-semibold">
                      Public
                    </span>
                  ) : null}
                  {activeSummary.playitRunning ? (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 text-[11px] font-medium">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      <span>{hasPublicAddress ? 'Playit' : 'Playit รันอยู่'}</span>
                    </span>
                  ) : null}
                  <span
                    className={`mono text-xs sm:text-sm ${
                      hasPublicAddress
                        ? 'font-semibold text-emerald-200'
                        : 'text-slate-300'
                    }`}
                  >
                    {primaryAddress}
                  </span>
                  <TactileButton
                    type="button"
                    onClick={copyIp}
                    className={`btn btn-secondary btn-sm btn-copy-ip ${
                      copiedIp ? 'is-copied' : ''
                    }`}
                  >
                    {copiedIp ? <Icons.Check size={14} /> : <Icons.Copy size={14} />}
                    <span>{copiedIp ? 'คัดลอกแล้ว' : 'คัดลอก IP'}</span>
                  </TactileButton>
                  {showLanAddress ? (
                    <button
                      type="button"
                      onClick={copyLanIp}
                      title="คลิกเพื่อคัดลอก LAN IP"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700/80 bg-[#0d1218] text-[11px] text-slate-400 hover:text-slate-200 hover:border-slate-500 mono cursor-pointer"
                    >
                      <span>LAN: {activeSummary.ipPort}</span>
                      {copiedLan ? (
                        <Icons.Check size={11} className="text-emerald-400" />
                      ) : (
                        <Icons.Copy size={11} />
                      )}
                    </button>
                  ) : null}
                  <span className="text-xs text-slate-400 tabular-nums">
                    ผู้เล่น: <strong className="text-slate-200">{activeSummary.playersOnline}/{activeSummary.playersMax}</strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <TactileButton
                    type="button"
                    className="btn btn-success btn-sm btn-power"
                    pending={powerPending === 'start'}
                    pendingText="กำลังเปิด..."
                    disabled={!canControlLifecycle || !isOfflineOrCrashed || Boolean(powerPending)}
                    title={!canControlLifecycle ? 'บัญชีระดับ Viewer ดูสถานะได้อย่างเดียว' : undefined}
                    onClick={() => onPowerAction('start')}
                  >
                    <Icons.Play size={14} />
                    <span>Start</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-warning btn-sm btn-power"
                    pending={powerPending === 'restart'}
                    pendingText="รีสตาร์ท..."
                    disabled={!canControlLifecycle || !isOnlineOrStarting || Boolean(powerPending)}
                    title={!canControlLifecycle ? 'บัญชีระดับ Viewer ดูสถานะได้อย่างเดียว' : undefined}
                    onClick={() => onPowerAction('restart')}
                  >
                    <Icons.RotateCw size={14} />
                    <span>Restart</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-danger-outline btn-sm btn-power"
                    pending={powerPending === 'stop'}
                    pendingText="กำลังปิด..."
                    disabled={!canControlLifecycle || !isOnlineOrStarting || Boolean(powerPending)}
                    title={!canControlLifecycle ? 'บัญชีระดับ Viewer ดูสถานะได้อย่างเดียว' : undefined}
                    onClick={() => onPowerAction('stop')}
                  >
                    <Icons.Square size={14} />
                    <span>Stop</span>
                  </TactileButton>

                  {canForceKill ? (
                    <TactileButton
                      type="button"
                      className={`btn btn-danger btn-sm btn-power ${
                        isOfflineOrCrashed ? 'hidden sm:inline-flex' : ''
                      }`}
                      pending={powerPending === 'force-kill'}
                      pendingText="Force Kill..."
                      disabled={(!isOnlineOrStarting && !isStopping) || Boolean(powerPending)}
                      onClick={() => onPowerAction('force-kill')}
                    >
                      <Icons.Zap size={14} />
                      <span>Force Kill</span>
                    </TactileButton>
                  ) : null}
                </div>
              </div>

              {/* 7 Main Nav Tabs with GPU Indicator */}
              <div ref={tabsBarRef} className="tabs-bar" role="tablist">
                {NAV_TABS.map((t) => {
                  const isActive = t.id === activeTab;
                  const countBadge =
                    t.id === 'players' && activeSummary.playersOnline > 0
                      ? ` (${activeSummary.playersOnline})`
                      : '';
                  return (
                    <button
                      key={t.id}
                      ref={(el) => {
                        tabBtnRefs.current[t.id] = el;
                      }}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => onSelectTab(t.id)}
                      className={`nav-tab ${isActive ? 'is-active' : ''}`}
                    >
                      {t.id === 'world' ? <Icons.Globe size={14} /> : null}
                      <span>{t.label}{countBadge}</span>
                    </button>
                  );
                })}
                <div className="tabs-indicator" aria-hidden="true" />
              </div>
            </div>
          ) : (
            <div className="py-4 flex items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold m-0">
                  {activeNodeId !== 'local'
                    ? `ยังไม่มีเซิร์ฟเวอร์ในเครื่องลูก "${activeRemoteNode?.name || activeNodeId}"`
                    : 'ยังไม่มีเซิร์ฟเวอร์ในระบบ'}
                </h1>
                <p className="text-xs text-slate-400 m-0">
                  {activeNodeId !== 'local'
                    ? 'หากเครื่องลูกยังไม่ตอบสนอง ลองตรวจสอบสถานะหรือสลับกลับเครื่องนี้ได้ทันที'
                    : 'เริ่มต้นสร้างเซิร์ฟเวอร์แรกของคุณได้ทันที'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {canManageServers ? (
                  <TactileButton
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onOpenCreateWizard}
                  >
                    <Icons.Plus size={14} />
                    <span>สร้างเซิร์ฟเวอร์แรก</span>
                  </TactileButton>
                ) : null}
                <div className="hidden lg:flex items-center gap-2">
                  <span className={`role-badge ${roleMeta.className}`}>
                    {displayUsername} · {roleMeta.label}
                  </span>
                  {wsPill}
                  <TactileButton
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onLogout}
                  >
                    <Icons.Logout size={14} />
                    <span>ออก</span>
                  </TactileButton>
                </div>
              </div>
            </div>
          )}
        </header>

        {activeNodeId !== 'local' ? (
          <div className="bg-amber-950/50 border-b border-amber-500/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100">
            <div className="flex items-center gap-2 min-w-0">
              <Icons.Globe size={15} className="text-amber-300 shrink-0" />
              <span className="truncate">
                กำลังควบคุมระยะไกล (Remote):{' '}
                <strong className="text-amber-200">
                  {activeRemoteNode?.name || activeNodeId}
                </strong>
                {activeRemoteNode?.baseUrl ? (
                  <span className="hidden sm:inline text-amber-300/80 font-mono ml-2">
                    ({activeRemoteNode.baseUrl})
                  </span>
                ) : null}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onOpenNodeSettings ? (
                <button
                  type="button"
                  onClick={onOpenNodeSettings}
                  className="btn btn-xs btn-secondary"
                >
                  <span>จัดการเครื่องลูก</span>
                </button>
              ) : null}
              {onSelectNode ? (
                <button
                  type="button"
                  onClick={() => onSelectNode('local')}
                  className="btn btn-xs btn-warning"
                >
                  <Icons.ArrowLeftRight size={13} />
                  <span>กลับเครื่องนี้ (Local)</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Main Workspace */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
