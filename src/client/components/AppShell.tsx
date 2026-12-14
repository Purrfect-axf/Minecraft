import React, { useEffect, useState } from 'react';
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
import type { SystemSettingsSubTab } from './SystemSettingsView.tsx';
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
  | 'overview'
  | 'console'
  | 'world'
  | 'players'
  | 'files'
  | 'backups'
  | 'mods'
  | 'settings';

export type WorkspaceView = 'server' | 'system';

const TAB_LABELS: Record<DashboardTabId, string> = {
  overview: 'ภาพรวม',
  console: 'Console',
  players: 'ผู้เล่น',
  files: 'ไฟล์',
  world: 'โลก',
  mods: 'ม็อด',
  backups: 'Backup',
  settings: 'ตั้งค่า',
};

const SYSTEM_LABELS: Record<SystemSettingsSubTab, string> = {
  nodes: 'เครื่องเพื่อน',
  general: 'ตั้งค่าระบบ',
  integrations: 'API & การเชื่อมต่อ',
  staff: 'ผู้ช่วย',
  update: 'อัปเดต',
  audit: 'ประวัติ',
};

const SIDEBAR_COLLAPSED_KEY = 'mc_v2_sidebar_collapsed';

export function AppShell({
  servers,
  activeServer,
  activeSummary,
  latestSample,
  wsState,
  onReconnectWs,
  notifications,
  activeTab,
  workspaceView = 'server',
  activeSystemSubTab = 'general',
  pendingPairCount = 0,
  currentUser,
  permissions,
  activeNodeId = 'local',
  activeRemoteNode = null,
  remoteNodes = [],
  onSelectNode,
  onOpenNodeSettings,
  onSelectWorkspaceView,
  onOpenSystemSubTab,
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
  workspaceView?: WorkspaceView;
  activeSystemSubTab?: SystemSettingsSubTab;
  pendingPairCount?: number;
  currentUser?: AuthUser | null;
  permissions?: DashboardPermissions;
  activeNodeId?: string;
  activeRemoteNode?: RemoteNodeSummary | null;
  remoteNodes?: RemoteNodeSummary[];
  onSelectNode?: (nodeId: string) => void;
  onOpenNodeSettings?: () => void;
  onSelectWorkspaceView?: (view: WorkspaceView) => void;
  onOpenSystemSubTab?: (subTab: SystemSettingsSubTab) => void;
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
  const canManageUsers = permissions ? permissions.canManageUsers : true;
  const isOwner = currentUser?.role === 'owner';
  const roleMeta = getRoleBadgeMeta(currentUser?.role || 'owner');
  const displayUsername = currentUser?.username || 'owner';

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  useEffect(() => {
    if (!drawerOpen && !notifOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, notifOpen]);

  const cpu = latestSample?.cpu ?? 0;
  const ramPct = latestSample?.ramPercent ?? 0;
  const diskFree = latestSample?.diskFreeGb ?? null;

  const state = activeSummary?.state ?? 'offline';
  const isOnlineOrStarting = state === 'online' || state === 'starting';
  const isStopping = state === 'stopping';
  const isOfflineOrCrashed = state === 'offline' || state === 'crashed';

  const primaryAddress =
    activeSummary?.publicAddress || activeSummary?.ipPort || '';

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

  const wsPill =
    wsState === 'open' ? (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
        title="เชื่อมต่อสดแล้ว"
      >
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--status-online)' }}
        />
        <span className="hidden sm:inline">เชื่อมต่อแล้ว</span>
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
          className="w-2 h-2 rounded-full animate-pulse shrink-0"
          style={{ backgroundColor: 'var(--status-starting)' }}
        />
        <span className="hidden sm:inline">กำลังเชื่อมใหม่...</span>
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
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--status-crashed)' }}
        />
        <span>หลุด (เชื่อมใหม่)</span>
      </button>
    );

  const navigateServerTab = (tab: DashboardTabId) => {
    onSelectWorkspaceView?.('server');
    onSelectTab(tab);
    setDrawerOpen(false);
  };

  const navigateSystemTab = (subTab: SystemSettingsSubTab) => {
    if (onOpenSystemSubTab) {
      onOpenSystemSubTab(subTab);
    } else {
      onSelectWorkspaceView?.('system');
    }
    setDrawerOpen(false);
  };

  const defaultGeneralSubTab: SystemSettingsSubTab = isOwner
    ? 'general'
    : currentUser?.role === 'admin'
      ? 'update'
      : 'audit';

  const renderSidebar = (isMobileDrawer: boolean) => {
    const collapsed = isMobileDrawer ? false : sidebarCollapsed;

    const renderNavButton = ({
      id,
      label,
      icon,
      active,
      badge,
      badgeTone = 'blue',
      disabled = false,
      onClick,
    }: {
      id: string;
      label: string;
      icon: React.ReactNode;
      active: boolean;
      badge?: number;
      badgeTone?: 'blue' | 'amber';
      disabled?: boolean;
      onClick: () => void;
    }) => (
      <button
        key={id}
        type="button"
        disabled={disabled}
        title={collapsed ? label : undefined}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        className={`sidebar-nav-item ${active ? 'is-active' : ''} ${
          collapsed ? 'justify-center px-0' : 'justify-between'
        } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
      >
        <span className={`flex items-center gap-2.5 min-w-0 ${collapsed ? 'justify-center' : ''}`}>
          <span
            className="shrink-0"
            style={{ color: active ? 'var(--accent-light)' : 'var(--text-secondary)' }}
          >
            {icon}
          </span>
          {!collapsed ? <span className="truncate">{label}</span> : null}
        </span>

        {!collapsed && badge && badge > 0 ? (
          <span
            className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold tabular-nums shrink-0 ${
              badgeTone === 'amber'
                ? 'bg-amber-500 text-slate-950'
                : 'bg-[var(--accent-primary)] text-white'
            }`}
          >
            {badge}
          </span>
        ) : null}

        {collapsed && badge && badge > 0 ? (
          <span
            className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${
              badgeTone === 'amber' ? 'bg-amber-400' : 'bg-[var(--accent-primary)]'
            }`}
          />
        ) : null}
      </button>
    );

    const groupHeader = (title: string) =>
      collapsed ? (
        <div
          className="my-2 mx-2 border-t"
          style={{ borderColor: 'var(--border-subtle)' }}
          aria-hidden="true"
        />
      ) : (
        <div className="px-2.5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {title}
        </div>
      );

    return (
      <div className="flex flex-col h-full select-none">
        {/* Brand + Collapse Toggle */}
        <div
          className={`h-14 px-3 flex items-center border-b shrink-0 ${
            collapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
          style={{ borderColor: 'var(--border-default)' }}
        >
          {!collapsed ? (
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="/voxelyth-emblem.png"
                alt="Voxelyth"
                className="w-8 h-8 rounded-lg object-cover border shrink-0"
                style={{ borderColor: 'var(--accent-soft-border)' }}
              />
              <span className="font-bold tracking-tight text-sm text-[var(--text-primary)] truncate">
                Voxelyth
              </span>
            </div>
          ) : null}

          {isMobileDrawer ? (
            <button
              type="button"
              className="btn-icon"
              onClick={() => setDrawerOpen(false)}
              aria-label="ปิดเมนู"
            >
              <Icons.X size={16} />
            </button>
          ) : (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title={collapsed ? 'กางแถบข้าง' : 'พับแถบข้าง'}
              aria-label={collapsed ? 'กางแถบข้าง' : 'พับแถบข้าง'}
              className="btn-icon !min-w-[34px] !min-h-[34px]"
            >
              <Icons.PanelLeft size={16} />
            </button>
          )}
        </div>

        {/* Server Selector + Node Switcher */}
        <div
          className={`p-3 border-b space-y-2 shrink-0 ${collapsed ? 'px-2' : ''}`}
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {!collapsed ? (
            <>
              {isOwner && remoteNodes.length > 0 && onSelectNode ? (
                <div className="flex items-center gap-1.5">
                  <Icons.Globe size={13} className="text-[var(--accent-light)] shrink-0" />
                  <select
                    aria-label="เลือกเครื่องที่ควบคุม"
                    value={activeNodeId}
                    onChange={(e) => {
                      setDrawerOpen(false);
                      onSelectNode(e.target.value);
                    }}
                    className="input !min-h-[32px] !py-1 !px-2 text-xs flex-1"
                  >
                    <option value="local">เครื่องนี้</option>
                    {remoteNodes.map((n) => (
                      <option key={n.id} value={n.id} disabled={!n.enabled}>
                        {n.name}
                        {!n.enabled
                          ? ' (ปิด)'
                          : n.online === false
                            ? ' (ออฟไลน์)'
                            : n.online === true
                              ? ` (${n.serverCount ?? 0})`
                              : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {servers.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      เซิร์ฟเวอร์ ({servers.length})
                    </span>
                    {canManageServers ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerOpen(false);
                          onOpenCreateWizard();
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-light)] hover:text-[var(--text-primary)] cursor-pointer bg-transparent border-0 p-0"
                      >
                        <Icons.Plus size={13} />
                        <span>สร้างเซิร์ฟ</span>
                      </button>
                    ) : null}
                  </div>

                  {servers.length > 1 && servers.length <= 6 ? (
                    <div className="space-y-1">
                      {servers.map((srv) => {
                        const isSelected = srv.name === activeServer;
                        const isLive =
                          srv.state === 'online' || srv.state === 'starting';
                        return (
                          <button
                            key={srv.name}
                            type="button"
                            onClick={() => {
                              onSelectServer(srv.name);
                              onSelectWorkspaceView?.('server');
                              setDrawerOpen(false);
                            }}
                            className={`w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--text-primary)]'
                                : 'bg-[var(--bg-input)] border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <StatusDot state={srv.state} />
                              <span className="text-xs font-semibold truncate">
                                {srv.name}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0 text-[10px] tabular-nums">
                              {srv.autoStart ? (
                                <span
                                  className="px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold"
                                  title="เปิดอัตโนมัติเมื่อเปิดโปรแกรม"
                                >
                                  AUTO
                                </span>
                              ) : null}
                              {isLive ? (
                                <span className="text-emerald-300 font-medium">
                                  {srv.playersOnline}/{srv.playersMax}
                                </span>
                              ) : null}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : servers.length > 6 ? (
                    <div className="space-y-1.5">
                      <div className="relative flex items-center gap-2 rounded-lg border px-2.5 py-1.5 bg-[var(--bg-input)] border-[var(--border-default)]">
                        <StatusDot state={activeSummary?.state ?? 'offline'} />
                        <select
                          aria-label="เลือกเซิร์ฟเวอร์"
                          value={activeServer || ''}
                          onChange={(e) => {
                            onSelectServer(e.target.value);
                            onSelectWorkspaceView?.('server');
                            setDrawerOpen(false);
                          }}
                          className="w-full bg-transparent text-sm font-semibold text-[var(--text-primary)] focus:outline-none cursor-pointer"
                        >
                          {servers.map((srv) => (
                            <option
                              key={srv.name}
                              value={srv.name}
                              style={{ backgroundColor: 'var(--bg-elevated)' }}
                            >
                              {srv.state === 'online' ? '● ' : srv.state === 'starting' ? '◐ ' : '○ '}
                              {srv.name}
                              {srv.state === 'online'
                                ? ` (${srv.playersOnline}/${srv.playersMax})`
                                : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] px-1 tabular-nums">
                        ออนไลน์ {servers.filter((s) => s.state === 'online').length} / {servers.length} เซิร์ฟ
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (activeServer) {
                          onSelectServer(activeServer);
                          onSelectWorkspaceView?.('server');
                        }
                        setDrawerOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 bg-[var(--bg-input)] border-[var(--border-default)] text-left hover:border-[var(--border-strong)] cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <StatusDot state={activeSummary?.state ?? 'offline'} />
                        <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                          {activeSummary?.name}
                        </span>
                      </div>
                      {activeSummary?.loader ? (
                        <span className="text-[11px] text-[var(--text-secondary)] shrink-0">
                          {activeSummary.loader}
                        </span>
                      ) : null}
                    </button>
                  )}
                </div>
              ) : (
                canManageServers ? (
                  <TactileButton
                    type="button"
                    className="btn btn-primary btn-sm w-full"
                    onClick={() => {
                      setDrawerOpen(false);
                      onOpenCreateWizard();
                    }}
                  >
                    <Icons.Plus size={14} />
                    <span>สร้างเซิร์ฟ</span>
                  </TactileButton>
                ) : (
                  <div className="text-xs text-[var(--text-muted)] text-center py-1">
                    ยังไม่มีเซิร์ฟเวอร์
                  </div>
                )
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-2">
              {activeSummary ? (
                <button
                  type="button"
                  onClick={toggleSidebarCollapsed}
                  title={`${activeSummary.name} (${activeSummary.state})`}
                  aria-label={`เซิร์ฟเวอร์ ${activeSummary.name}`}
                  className="w-10 h-10 rounded-lg border flex items-center justify-center bg-[var(--bg-input)] border-[var(--border-default)] hover:border-[var(--border-strong)] cursor-pointer relative"
                >
                  <Icons.Server size={16} className="text-[var(--text-secondary)]" />
                  <span className="absolute -top-1 -right-1">
                    <StatusDot state={activeSummary.state} />
                  </span>
                </button>
              ) : null}
              {canManageServers ? (
                <button
                  type="button"
                  onClick={onOpenCreateWizard}
                  title="สร้างเซิร์ฟ"
                  aria-label="สร้างเซิร์ฟ"
                  className="w-10 h-10 rounded-lg border flex items-center justify-center bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-light)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Icons.Plus size={16} />
                </button>
              ) : null}
            </div>
          )}
        </div>

        {/* Grouped Navigation */}
        <nav
          className={`flex-1 overflow-y-auto py-2 space-y-0.5 ${
            collapsed ? 'px-2' : 'px-2.5'
          }`}
          aria-label="เมนูหลัก"
        >
          {groupHeader('ภาพรวม')}
          {renderNavButton({
            id: 'overview',
            label: 'ภาพรวม',
            icon: <Icons.LayoutGrid size={17} />,
            active: workspaceView === 'server' && activeTab === 'overview',
            disabled: !activeServer,
            onClick: () => navigateServerTab('overview'),
          })}

          {activeServer ? (
            <>
              {groupHeader('จัดการเซิร์ฟ')}
              {renderNavButton({
                id: 'console',
                label: 'Console',
                icon: <Icons.Terminal size={17} />,
                active: workspaceView === 'server' && activeTab === 'console',
                onClick: () => navigateServerTab('console'),
              })}
              {renderNavButton({
                id: 'players',
                label: 'ผู้เล่น',
                icon: <Icons.Users size={17} />,
                active: workspaceView === 'server' && activeTab === 'players',
                badge: activeSummary?.playersOnline || undefined,
                onClick: () => navigateServerTab('players'),
              })}
              {renderNavButton({
                id: 'files',
                label: 'ไฟล์',
                icon: <Icons.Folder size={17} />,
                active: workspaceView === 'server' && activeTab === 'files',
                onClick: () => navigateServerTab('files'),
              })}
              {renderNavButton({
                id: 'world',
                label: 'โลก',
                icon: <Icons.Globe size={17} />,
                active: workspaceView === 'server' && activeTab === 'world',
                onClick: () => navigateServerTab('world'),
              })}
              {renderNavButton({
                id: 'mods',
                label: 'ม็อด',
                icon: <Icons.PackageBox size={17} />,
                active: workspaceView === 'server' && activeTab === 'mods',
                onClick: () => navigateServerTab('mods'),
              })}

              {groupHeader('ปฏิบัติการ')}
              {renderNavButton({
                id: 'backups',
                label: 'Backup',
                icon: <Icons.Archive size={17} />,
                active: workspaceView === 'server' && activeTab === 'backups',
                onClick: () => navigateServerTab('backups'),
              })}
              {renderNavButton({
                id: 'settings',
                label: 'ตั้งค่า',
                icon: <Icons.SlidersHorizontal size={17} />,
                active: workspaceView === 'server' && activeTab === 'settings',
                onClick: () => navigateServerTab('settings'),
              })}
            </>
          ) : null}

          {groupHeader('ระบบ')}
          {isOwner
            ? renderNavButton({
                id: 'sys-nodes',
                label: 'เครื่องเพื่อน',
                icon: <Icons.Globe size={17} />,
                active: workspaceView === 'system' && activeSystemSubTab === 'nodes',
                badge: pendingPairCount > 0 ? pendingPairCount : undefined,
                badgeTone: 'amber',
                onClick: () => navigateSystemTab('nodes'),
              })
            : null}
          {canManageUsers
            ? renderNavButton({
                id: 'sys-staff',
                label: 'ผู้ช่วย',
                icon: <Icons.UserPlus size={17} />,
                active: workspaceView === 'system' && activeSystemSubTab === 'staff',
                onClick: () => navigateSystemTab('staff'),
              })
            : null}
          {renderNavButton({
            id: 'sys-general',
            label: 'ตั้งค่าระบบ',
            icon: <Icons.Settings size={17} />,
            active:
              workspaceView === 'system' &&
              activeSystemSubTab !== 'nodes' &&
              activeSystemSubTab !== 'staff',
            onClick: () => navigateSystemTab(defaultGeneralSubTab),
          })}
        </nav>

        {/* Footer: Host Summary + User Profile & Logout */}
        <div
          className={`border-t p-3 space-y-2.5 shrink-0 ${collapsed ? 'px-2' : ''}`}
          style={{ borderColor: 'var(--border-default)' }}
        >
          {!collapsed ? (
            <div className="rounded-lg border px-2.5 py-2 space-y-1.5 text-xs bg-[var(--bg-input)] border-[var(--border-subtle)]">
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>CPU / RAM</span>
                <span className="tabular-nums font-semibold text-[var(--text-primary)]">
                  {cpu.toFixed(0)}% / {ramPct.toFixed(0)}%
                </span>
              </div>
              <GpuProgressBar
                percent={ramPct}
                color={ramPct > 85 ? 'var(--status-crashed)' : 'var(--chart-ram)'}
                label="RAM เครื่อง"
              />
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>พื้นที่ว่าง</span>
                <span className="tabular-nums text-[var(--text-secondary)]">
                  {diskFree !== null ? `${diskFree.toFixed(0)} GB` : '-'}
                </span>
              </div>
            </div>
          ) : (
            <div
              className="flex flex-col items-center gap-1 py-1"
              title={`CPU ${cpu.toFixed(0)}% • RAM ${ramPct.toFixed(0)}% • ว่าง ${diskFree !== null ? `${diskFree.toFixed(0)} GB` : '-'}`}
            >
              <span className="text-[10px] font-semibold tabular-nums text-[var(--text-secondary)]">
                {ramPct.toFixed(0)}%
              </span>
              <div className="w-8">
                <GpuProgressBar
                  percent={ramPct}
                  color={ramPct > 85 ? 'var(--status-crashed)' : 'var(--chart-ram)'}
                  label="RAM เครื่อง"
                />
              </div>
            </div>
          )}

          {!collapsed ? (
            <div className="flex items-center justify-between gap-2">
              <span
                className={`role-badge ${roleMeta.className} truncate`}
                title={`${displayUsername} · ${roleMeta.label}`}
              >
                <Icons.Shield size={11} />
                <span className="truncate">
                  {displayUsername} · {roleMeta.label}
                </span>
              </span>
              <button
                type="button"
                onClick={onLogout}
                title="ออกจากระบบ"
                aria-label="ออกจากระบบ"
                className="btn-icon !min-w-[34px] !min-h-[34px] shrink-0"
              >
                <Icons.Logout size={15} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onLogout}
              title={`ออกจากระบบ (${displayUsername} · ${roleMeta.label})`}
              aria-label="ออกจากระบบ"
              className="btn-icon w-full !min-h-[36px]"
            >
              <Icons.Logout size={15} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const breadcrumbSection =
    workspaceView === 'system'
      ? `ระบบ / ${SYSTEM_LABELS[activeSystemSubTab] || 'ตั้งค่าระบบ'}`
      : activeSummary
        ? `${activeSummary.name} / ${TAB_LABELS[activeTab] || 'ภาพรวม'}`
        : 'Voxelyth';

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Grouped Collapsible Sidebar */}
      <aside
        className={`hidden lg:flex shrink-0 flex-col border-r sticky top-0 h-screen transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[256px]'
        }`}
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border-default)',
        }}
      >
        {renderSidebar(false)}
      </aside>

      {/* Mobile Slide-over Drawer */}
      {drawerOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
          style={{ backgroundColor: 'rgba(5, 8, 13, 0.72)' }}
        >
          <aside
            className="w-[256px] max-w-[85vw] h-full border-r"
            style={{
              backgroundColor: 'var(--bg-sidebar)',
              borderColor: 'var(--border-default)',
            }}
          >
            {renderSidebar(true)}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Sticky Top Bar */}
        <header className="topbar px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Drawer btn + Breadcrumbs + Status + Version + Copy IP */}
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="btn-icon lg:hidden !min-w-[36px] !min-h-[36px]"
              aria-label="เปิดเมนู"
            >
              <Icons.Menu size={17} />
            </button>

            <span className="text-sm font-semibold text-[var(--text-primary)] truncate max-w-[180px] sm:max-w-[260px]">
              {breadcrumbSection}
            </span>

            {workspaceView === 'server' && activeSummary ? (
              <>
                <StatusBadge state={state} compact />
                {activeSummary.loader || activeSummary.gameVersion ? (
                  <span
                    className="hidden md:inline-flex text-xs px-2 py-0.5 rounded-md border font-medium"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {[activeSummary.loader, activeSummary.gameVersion]
                      .filter(Boolean)
                      .join(' ')}
                  </span>
                ) : null}
                {primaryAddress ? (
                  <button
                    type="button"
                    onClick={copyIp}
                    title={`คลิกเพื่อคัดลอก ${primaryAddress}`}
                    className={`btn btn-xs btn-secondary btn-copy-ip mono ${
                      copiedIp ? 'is-copied' : ''
                    }`}
                  >
                    {copiedIp ? <Icons.Check size={12} /> : <Icons.Copy size={12} />}
                    <span className="max-w-[140px] truncate">{primaryAddress}</span>
                  </button>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Right: Power Actions (single source) + WS Pill + Notifications */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {workspaceView === 'server' && activeSummary ? (
              <div className="flex items-center gap-1.5">
                {isOfflineOrCrashed ? (
                  <TactileButton
                    type="button"
                    className="btn btn-success btn-sm btn-power"
                    pending={powerPending === 'start'}
                    pendingText="กำลังเปิด..."
                    disabled={!canControlLifecycle || Boolean(powerPending)}
                    title={!canControlLifecycle ? 'สิทธิ์ Viewer ดูได้อย่างเดียว' : undefined}
                    onClick={() => onPowerAction('start')}
                  >
                    <Icons.Play size={13} />
                    <span>เปิดเซิร์ฟ</span>
                  </TactileButton>
                ) : null}

                {isOnlineOrStarting ? (
                  <>
                    <TactileButton
                      type="button"
                      className="btn btn-warning btn-sm btn-power"
                      pending={powerPending === 'restart'}
                      pendingText="กำลังรีสตาร์ต..."
                      disabled={!canControlLifecycle || Boolean(powerPending)}
                      title={!canControlLifecycle ? 'สิทธิ์ Viewer ดูได้อย่างเดียว' : undefined}
                      onClick={() => onPowerAction('restart')}
                    >
                      <Icons.RotateCw size={13} />
                      <span>รีสตาร์ต</span>
                    </TactileButton>
                    <TactileButton
                      type="button"
                      className="btn btn-danger-outline btn-sm btn-power"
                      pending={powerPending === 'stop'}
                      pendingText="กำลังปิด..."
                      disabled={!canControlLifecycle || Boolean(powerPending)}
                      title={!canControlLifecycle ? 'สิทธิ์ Viewer ดูได้อย่างเดียว' : undefined}
                      onClick={() => onPowerAction('stop')}
                    >
                      <Icons.Square size={13} />
                      <span>ปิดเซิร์ฟ</span>
                    </TactileButton>
                  </>
                ) : null}

                {canForceKill && isStopping ? (
                  <TactileButton
                    type="button"
                    className="btn btn-danger btn-sm btn-power"
                    pending={powerPending === 'force-kill'}
                    pendingText="กำลังบังคับปิด..."
                    disabled={Boolean(powerPending)}
                    onClick={() => onPowerAction('force-kill')}
                  >
                    <Icons.Zap size={13} />
                    <span>บังคับปิด</span>
                  </TactileButton>
                ) : null}
              </div>
            ) : null}

            {wsPill}

            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              className="btn-icon relative !min-w-[36px] !min-h-[36px]"
              aria-label="การแจ้งเตือน"
              aria-expanded={notifOpen}
            >
              <Icons.Bell size={16} />
              {notifications.length > 0 ? (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--accent-primary)]" />
              ) : null}
            </button>
          </div>
        </header>

        {/* Fixed Notifications Popover (never clipped by overflow) */}
        {notifOpen ? (
          <div
            className="fixed top-14 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border p-3.5 max-h-80 overflow-y-auto space-y-2 shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
            }}
            role="dialog"
            aria-label="การแจ้งเตือน"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                การแจ้งเตือน ({notifications.length})
              </span>
              <button
                type="button"
                className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer bg-transparent border-0"
                onClick={() => setNotifOpen(false)}
              >
                ปิด
              </button>
            </div>
            {notifications.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)] m-0">ยังไม่มีการแจ้งเตือน</p>
            ) : (
              notifications.slice(0, 12).map((n) => (
                <div
                  key={n.id}
                  className="text-xs border-t pt-2 space-y-0.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="font-semibold text-[var(--text-primary)]">{n.title}</div>
                  <div className="text-[var(--text-secondary)]">{n.message}</div>
                </div>
              ))
            )}
          </div>
        ) : null}

        {activeNodeId !== 'local' ? (
          <div className="bg-amber-950/45 border-b border-amber-500/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100">
            <div className="flex items-center gap-2 min-w-0">
              <Icons.Globe size={15} className="text-amber-300 shrink-0" />
              <span className="truncate">
                กำลังควบคุม:{' '}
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
                  <span>จัดการ</span>
                </button>
              ) : null}
              {onSelectNode ? (
                <button
                  type="button"
                  onClick={() => onSelectNode('local')}
                  className="btn btn-xs btn-warning"
                >
                  <Icons.ArrowLeftRight size={13} />
                  <span>กลับเครื่องนี้</span>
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
