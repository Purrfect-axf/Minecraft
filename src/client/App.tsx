import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  AuthUser,
  ChatMessageEntry,
  DashboardPermissions,
  JobProgress,
  NotificationItem,
  RemoteNodeSummary,
  ServerSummary,
  SetupStatus,
  TelemetrySample,
  WsServerMessage,
} from '../shared/types.ts';
import { AppShell, type DashboardTabId } from './components/AppShell.tsx';
import { AuthModal, type AuthSuccessPayload } from './components/AuthModal.tsx';
import {
  ConfirmDialog,
  type ConfirmDialogRequest,
  type ConfirmDialogResult,
} from './components/ConfirmDialog.tsx';
import { CreateServerWizard } from './components/CreateServerWizard.tsx';
import type { SettingsSubTab } from './components/SettingsTab.tsx';
import { SetupWizard } from './components/SetupWizard.tsx';
import { TelemetryCharts } from './components/TelemetryCharts.tsx';
import { ToastHost, type ToastItem, type ToastKind } from './components/ToastHost.tsx';
import { VirtualConsole } from './components/VirtualConsole.tsx';
import { useDashboardWs } from './hooks/useDashboardWs.ts';
import {
  apiGet,
  apiPost,
  setActiveNodeId,
  setUnauthorizedHandler,
} from './lib/api.ts';

const WorldAutomationTab = lazy(() =>
  import('./components/WorldAutomationTab.tsx').then((m) => ({
    default: m.WorldAutomationTab,
  })),
);
const PlayersTab = lazy(() =>
  import('./components/PlayersTab.tsx').then((m) => ({ default: m.PlayersTab })),
);
const FilesTab = lazy(() =>
  import('./components/FilesTab.tsx').then((m) => ({ default: m.FilesTab })),
);
const BackupsTab = lazy(() =>
  import('./components/BackupsTab.tsx').then((m) => ({ default: m.BackupsTab })),
);
const ModsTab = lazy(() =>
  import('./components/ModsTab.tsx').then((m) => ({ default: m.ModsTab })),
);
const SettingsTab = lazy(() =>
  import('./components/SettingsTab.tsx').then((m) => ({ default: m.SettingsTab })),
);

function TabSkeleton() {
  return (
    <div
      className="panel min-h-[360px] space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="กำลังโหลดแท็บ"
    >
      <div className="h-7 w-48 rounded-md bg-[var(--bg-elevated)]" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="h-28 rounded-lg bg-[var(--bg-elevated)]" />
        <div className="h-28 rounded-lg bg-[var(--bg-elevated)]" />
      </div>
      <div className="h-36 rounded-lg bg-[var(--bg-elevated)]" />
    </div>
  );
}

const MAX_CONSOLE_LINES = 5000;
const MAX_CHAT_MESSAGES = 300;
const MAX_TELEMETRY_POINTS = 120;

const DEFAULT_PERMISSIONS: DashboardPermissions = {
  canControlLifecycle: true,
  canForceKill: true,
  canSendCommand: true,
  canSendChat: true,
  canModeratePlayers: true,
  canManageServers: true,
  canManageFiles: true,
  canManageMods: true,
  canDeleteBackups: true,
  canManageUsers: true,
};

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [authReason, setAuthReason] = useState('');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] =
    useState<DashboardPermissions>(DEFAULT_PERMISSIONS);
  const authWaitersRef = useRef<Array<() => void>>([]);

  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [activeServer, setActiveServer] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DashboardTabId>('console');
  const [discordWebhookConfigured, setDiscordWebhookConfigured] = useState(false);

  const [activeNodeId, setActiveNodeState] = useState<string>('local');
  const [remoteNodes, setRemoteNodes] = useState<RemoteNodeSummary[]>([]);
  const [requestedSettingsSubTab, setRequestedSettingsSubTab] =
    useState<SettingsSubTab | null>(null);

  const [liveSamples, setLiveSamples] = useState<TelemetrySample[]>([]);
  const [latestSample, setLatestSample] = useState<TelemetrySample | null>(null);
  const [consoleBuffers, setConsoleBuffers] = useState<Record<string, string[]>>({});
  const [chatBuffers, setChatBuffers] = useState<Record<string, ChatMessageEntry[]>>({});
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [activeJob, setActiveJob] = useState<JobProgress | null>(null);

  const [powerPending, setPowerPending] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmDialogRequest | null>(null);
  const confirmResolverRef = useRef<((res: ConfirmDialogResult) => void) | null>(null);

  const pushToast = useCallback((kind: ToastKind, message: string) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-4), { id, kind, message }]);
    if (kind !== 'error') {
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4000);
    }
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const confirmDialog = useCallback(
    (req: ConfirmDialogRequest): Promise<ConfirmDialogResult> => {
      return new Promise((resolve) => {
        confirmResolverRef.current = resolve;
        setConfirmRequest(req);
      });
    },
    [],
  );

  const resolveConfirm = useCallback((res: ConfirmDialogResult) => {
    setConfirmRequest(null);
    confirmResolverRef.current?.(res);
    confirmResolverRef.current = null;
  }, []);

  // Wire global 401 re-auth prompt
  useEffect(() => {
    setUnauthorizedHandler((reason) => {
      setAuthenticated(false);
      setCurrentUser(null);
      setAuthReason(reason);
      return new Promise<void>((resolve) => {
        authWaitersRef.current.push(resolve);
      });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const loadSnapshot = useCallback(async () => {
    const [sysRes, histRes, notifRes] = await Promise.all([
      apiGet<{
        sample: TelemetrySample;
        servers: ServerSummary[];
        discordWebhookConfigured: boolean;
      }>('/api/system'),
      apiGet<{ samples: TelemetrySample[] }>('/api/telemetry/history?range=2m').catch(
        () => ({ samples: [] as TelemetrySample[] }),
      ),
      apiGet<{ notifications: NotificationItem[] }>('/api/notifications').catch(
        () => ({ notifications: [] as NotificationItem[] }),
      ),
    ]);

    const list = sysRes.servers || [];
    setServers(list);
    setDiscordWebhookConfigured(Boolean(sysRes.discordWebhookConfigured));
    if (sysRes.sample) {
      setLatestSample(sysRes.sample);
      const merged =
        histRes.samples && histRes.samples.length > 0
          ? histRes.samples.slice(-MAX_TELEMETRY_POINTS)
          : [sysRes.sample];
      setLiveSamples(merged);
    }
    setNotifications(notifRes.notifications || []);

    setActiveServer((cur) => {
      if (cur && list.some((s) => s.name === cur)) return cur;
      const saved = window.localStorage.getItem('mc_v2_active_server');
      if (saved && list.some((s) => s.name === saved)) return saved;
      return list[0]?.name || null;
    });
  }, []);

  // Initial setup + session check
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const setupRes = await apiGet<{ success?: boolean } & SetupStatus>(
          '/api/setup/status',
          { skipAuthPrompt: true },
        );
        if (cancelled) return;
        if (setupRes.setupRequired) {
          setSetupStatus(setupRes);
          setAuthenticated(false);
          setCurrentUser(null);
          setAuthReady(true);
          return;
        }
        setSetupStatus(null);
      } catch {
        // Fallback to normal session check if setup status check fails
      }

      try {
        const res = await apiGet<{
          user?: AuthUser;
          permissions?: DashboardPermissions;
        }>('/api/auth/session', { skipAuthPrompt: true });
        if (cancelled) return;
        if (res.user) setCurrentUser(res.user);
        if (res.permissions) setPermissions(res.permissions);
        setAuthenticated(true);
        setAuthReady(true);
        await loadSnapshot();
      } catch {
        if (cancelled) return;
        setAuthenticated(false);
        setCurrentUser(null);
        setAuthReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSnapshot]);

  useEffect(() => {
    if (authenticated && currentUser?.role === 'owner') {
      void apiGet<{ nodes: RemoteNodeSummary[] }>('/api/nodes?probe=1')
        .then((res) => setRemoteNodes(res.nodes || []))
        .catch(() => {});
      return;
    }
    setRemoteNodes([]);
    setActiveNodeId('local');
    setActiveNodeState('local');
  }, [authenticated, currentUser?.role]);

  const handleSelectNode = useCallback(
    (nextNodeId: string) => {
      const normalized = String(nextNodeId || '').trim() || 'local';
      if (normalized === activeNodeId) return;
      setActiveNodeId(normalized);
      setActiveNodeState(normalized);
      setServers([]);
      setActiveServer(null);
      setLiveSamples([]);
      setLatestSample(null);
      setConsoleBuffers({});
      setChatBuffers({});
      setNotifications([]);
      setActiveJob(null);
      void loadSnapshot().catch((err) => {
        pushToast('error', (err as Error).message);
      });
    },
    [activeNodeId, loadSnapshot, pushToast],
  );

  const handleOpenNodeSettings = useCallback(() => {
    setActiveTab('settings');
    setRequestedSettingsSubTab('nodes');
  }, []);

  const handleSelectServer = useCallback((name: string) => {
    setActiveServer(name);
    window.localStorage.setItem('mc_v2_active_server', name);
  }, []);

  const handleWsMessage = useCallback((msg: WsServerMessage) => {
    switch (msg.type) {
      case 'telemetry:tick': {
        setLatestSample(msg.sample);
        setLiveSamples((prev) => {
          const next = [...prev, msg.sample];
          return next.length > MAX_TELEMETRY_POINTS
            ? next.slice(next.length - MAX_TELEMETRY_POINTS)
            : next;
        });
        break;
      }
      case 'servers:status': {
        setServers(msg.servers);
        break;
      }
      case 'console:replay': {
        setConsoleBuffers((prev) => ({
          ...prev,
          [msg.serverName]: msg.lines.slice(-MAX_CONSOLE_LINES),
        }));
        break;
      }
      case 'console:lines': {
        setConsoleBuffers((prev) => {
          const cur = prev[msg.serverName] || [];
          const combined = [...cur, ...msg.lines];
          const clipped =
            combined.length > MAX_CONSOLE_LINES
              ? combined.slice(combined.length - MAX_CONSOLE_LINES)
              : combined;
          return { ...prev, [msg.serverName]: clipped };
        });
        break;
      }
      case 'job:progress': {
        setActiveJob(msg.job);
        break;
      }
      case 'notification:new': {
        setNotifications((prev) => [msg.notification, ...prev].slice(0, 50));
        break;
      }
      case 'chat:message': {
        setChatBuffers((prev) => {
          const cur = prev[msg.serverName] || [];
          if (cur.some((item) => item.id === msg.entry.id)) {
            return prev;
          }
          const next = [...cur, msg.entry].slice(-MAX_CHAT_MESSAGES);
          return { ...prev, [msg.serverName]: next };
        });
        break;
      }
      case 'nodes:updated': {
        setRemoteNodes((prev) => {
          const idx = prev.findIndex((n) => n.id === msg.node.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = { ...copy[idx], ...msg.node };
            return copy;
          }
          return [...prev, msg.node];
        });
        pushToast(
          'info',
          msg.action === 'registered'
            ? `เครื่องเพื่อน "${msg.node.name}" เชื่อมต่อเข้ามาแล้ว`
            : `อัปเดตการเชื่อมต่อเครื่องเพื่อน "${msg.node.name}" แล้ว`,
        );
        break;
      }
      default:
        break;
    }
  }, [pushToast]);

  const { wsState, reconnectNow } = useDashboardWs({
    enabled: authenticated,
    activeNodeId,
    activeServer,
    onMessage: handleWsMessage,
    onReconnectOpen: () => {
      void loadSnapshot().catch(() => {});
    },
  });

  const handleChatHistoryLoaded = useCallback(
    (serverName: string, loaded: ChatMessageEntry[]) => {
      setChatBuffers((prev) => {
        const cur = prev[serverName] || [];
        const seen = new Set(loaded.map((m) => m.id));
        const merged = [
          ...loaded,
          ...cur.filter((m) => !seen.has(m.id)),
        ].slice(-MAX_CHAT_MESSAGES);
        return { ...prev, [serverName]: merged };
      });
    },
    [],
  );

  const handleChatMessageSent = useCallback(
    (serverName: string, entry: ChatMessageEntry) => {
      setChatBuffers((prev) => {
        const cur = prev[serverName] || [];
        if (cur.some((m) => m.id === entry.id)) return prev;
        return {
          ...prev,
          [serverName]: [...cur, entry].slice(-MAX_CHAT_MESSAGES),
        };
      });
    },
    [],
  );

  const activeSummary = useMemo(
    () => servers.find((s) => s.name === activeServer) || null,
    [servers, activeServer],
  );

  const activeRemoteNode = useMemo(
    () =>
      activeNodeId === 'local'
        ? null
        : remoteNodes.find((n) => n.id === activeNodeId) || null,
    [activeNodeId, remoteNodes],
  );

  const handleAuthSuccess = (payload?: AuthSuccessPayload) => {
    if (payload?.user) setCurrentUser(payload.user);
    if (payload?.permissions) setPermissions(payload.permissions);
    setAuthenticated(true);
    setAuthReason('');
    const waiters = authWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve();
    if (!payload?.user || !payload?.permissions) {
      void apiGet<{ user?: AuthUser; permissions?: DashboardPermissions }>(
        '/api/auth/session',
        { skipAuthPrompt: true },
      )
        .then((res) => {
          if (res.user) setCurrentUser(res.user);
          if (res.permissions) setPermissions(res.permissions);
        })
        .catch(() => {});
    }
    void loadSnapshot().catch(() => {});
  };

  const handleLogout = async () => {
    try {
      await apiPost('/api/auth/logout', {}, { skipAuthPrompt: true });
    } catch {
      // Ignore logout network error
    }
    setActiveNodeId('local');
    setActiveNodeState('local');
    setRemoteNodes([]);
    setAuthenticated(false);
    setCurrentUser(null);
    setAuthReason('');
  };

  const handlePowerAction = async (
    action: 'start' | 'restart' | 'stop' | 'force-kill',
  ) => {
    if (!activeServer || powerPending) return;
    if (action === 'force-kill') {
      const ok = await confirmDialog({
        title: `ยืนยัน Force Kill เซิร์ฟเวอร์ "${activeServer}"`,
        description:
          'การบังคับปิดทันที (taskkill) อาจทำให้โลกหรือข้อมูลผู้เล่นที่ยังไม่ได้ save เสียหาย ควรใช้เมื่อคำสั่ง Stop ค้างเท่านั้น',
        confirmLabel: 'บังคับปิดทันที',
        variant: 'danger',
      });
      if (!ok.confirmed) return;
    }

    setPowerPending(action);
    try {
      const res = await apiPost<{ message: string }>('/api/control', {
        serverName: activeServer,
        action,
      });
      pushToast('success', res.message);
    } catch (err) {
      pushToast('error', (err as Error).message);
    } finally {
      setPowerPending(null);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-slate-400 text-sm">
        กำลังตรวจสอบสถานะระบบ...
      </div>
    );
  }

  if (setupStatus?.setupRequired) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)]">
        <SetupWizard
          status={setupStatus}
          onCompleted={(payload) => {
            setSetupStatus(null);
            handleAuthSuccess(payload);
          }}
          onToast={pushToast}
        />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)]">
        <AuthModal open={true} reason={authReason} onSuccess={handleAuthSuccess} />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  return (
    <>
      <AppShell
        servers={servers}
        activeServer={activeServer}
        activeSummary={activeSummary}
        latestSample={latestSample}
        wsState={wsState}
        onReconnectWs={reconnectNow}
        notifications={notifications}
        activeTab={activeTab}
        currentUser={currentUser}
        permissions={permissions}
        activeNodeId={activeNodeId}
        activeRemoteNode={activeRemoteNode}
        remoteNodes={remoteNodes}
        onSelectNode={handleSelectNode}
        onOpenNodeSettings={handleOpenNodeSettings}
        onSelectServer={handleSelectServer}
        onSelectTab={setActiveTab}
        onOpenCreateWizard={() => {
          if (permissions.canManageServers) setWizardOpen(true);
        }}
        onPowerAction={handlePowerAction}
        powerPending={powerPending}
        onLogout={handleLogout}
      >
        {!activeServer ? (
          activeTab === 'settings' && currentUser?.role === 'owner' ? (
            <Suspense fallback={<TabSkeleton />}>
              <SettingsTab
                serverName={null}
                summary={null}
                discordWebhookConfigured={discordWebhookConfigured}
                currentUser={currentUser}
                permissions={permissions}
                activeNodeId={activeNodeId}
                requestedSubTab={requestedSettingsSubTab}
                onRequestedSubTabHandled={() => setRequestedSettingsSubTab(null)}
                remoteNodes={remoteNodes}
                onSelectNode={handleSelectNode}
                onNodesUpdated={setRemoteNodes}
                onServerRenamed={() => {}}
                onServerDeleted={() => {}}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            </Suspense>
          ) : activeNodeId !== 'local' ? (
            <div className="panel py-14 text-center space-y-3">
              <h2 className="text-lg font-semibold m-0">
                ยังไม่มีเซิร์ฟเวอร์ในเครื่องลูก &quot;{activeRemoteNode?.name || activeNodeId}&quot; หรือเชื่อมต่อไม่สำเร็จ
              </h2>
              <p className="text-sm text-slate-400 m-0">
                ลองเชื่อมต่อใหม่อีกครั้ง หรือสลับกลับมาเครื่องหลัก (Local)
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void loadSnapshot().catch((err) => pushToast('error', (err as Error).message))}
                  className="btn btn-sm btn-secondary"
                >
                  ลองโหลดอีกครั้ง
                </button>
                <button
                  type="button"
                  onClick={handleOpenNodeSettings}
                  className="btn btn-sm btn-secondary"
                >
                  จัดการเครื่องลูก
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectNode('local')}
                  className="btn btn-sm btn-warning"
                >
                  กลับเครื่องนี้ (Local)
                </button>
              </div>
            </div>
          ) : (
            <div className="panel py-16 text-center space-y-3">
              <h2 className="text-lg font-semibold m-0">ยังไม่มีเซิร์ฟเวอร์ในระบบ</h2>
              <p className="text-sm text-slate-400 m-0">
                กดปุ่ม &quot;สร้างเซิร์ฟเวอร์แรก&quot; ด้านบนเพื่อเริ่มต้นติดตั้งเซิร์ฟเวอร์ Minecraft
              </p>
              {currentUser?.role === 'owner' ? (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleOpenNodeSettings}
                    className="btn btn-sm btn-secondary"
                  >
                    จัดการเครื่องลูก &amp; รีโมต (Multi-Node)
                  </button>
                </div>
              ) : null}
            </div>
          )
        ) : activeTab === 'console' ? (
          <div className="space-y-4">
            <TelemetryCharts
              liveSamples={liveSamples}
              latestSample={latestSample}
              activeServer={activeServer}
              activeSummary={activeSummary}
            />
            <VirtualConsole
              serverName={activeServer}
              lines={consoleBuffers[activeServer] || []}
              chatMessages={chatBuffers[activeServer] || []}
              summary={activeSummary}
              canSendCommand={permissions.canSendCommand}
              canSendChat={permissions.canSendChat}
              onClear={() =>
                setConsoleBuffers((prev) => ({
                  ...prev,
                  [activeServer]: [],
                }))
              }
              onStartServer={() => void handlePowerAction('start')}
              onChatHistoryLoaded={handleChatHistoryLoaded}
              onChatMessageSent={handleChatMessageSent}
              onToast={pushToast}
            />
          </div>
        ) : (
          <Suspense fallback={<TabSkeleton />}>
            {activeTab === 'world' ? (
              <WorldAutomationTab
                serverName={activeServer}
                summary={activeSummary}
                activeJob={activeJob}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : activeTab === 'players' ? (
              <PlayersTab
                serverName={activeServer}
                ipPort={activeSummary?.ipPort || '127.0.0.1:25565'}
                canModeratePlayers={permissions.canModeratePlayers}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : activeTab === 'files' ? (
              <FilesTab
                serverName={activeServer}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : activeTab === 'backups' ? (
              <BackupsTab
                serverName={activeServer}
                activeJob={activeJob}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : activeTab === 'mods' ? (
              <ModsTab
                serverName={activeServer}
                summary={activeSummary}
                activeJob={activeJob}
                ramTotalGb={latestSample?.ramTotalGb ?? null}
                existingServerNames={servers.map((s) => s.name)}
                canManageServers={permissions.canManageServers}
                onServerCreated={(newName) => {
                  setActiveServer(newName);
                  window.localStorage.setItem('mc_v2_active_server', newName);
                  void loadSnapshot();
                }}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : (
              <SettingsTab
                serverName={activeServer}
                summary={activeSummary}
                discordWebhookConfigured={discordWebhookConfigured}
                currentUser={currentUser}
                permissions={permissions}
                activeNodeId={activeNodeId}
                requestedSubTab={requestedSettingsSubTab}
                onRequestedSubTabHandled={() => setRequestedSettingsSubTab(null)}
                remoteNodes={remoteNodes}
                onSelectNode={handleSelectNode}
                onNodesUpdated={setRemoteNodes}
                onServerRenamed={(_oldName, newName) => {
                  setActiveServer(newName);
                  window.localStorage.setItem('mc_v2_active_server', newName);
                  void loadSnapshot();
                }}
                onServerDeleted={() => {
                  setActiveServer(null);
                  void loadSnapshot();
                }}
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            )}
          </Suspense>
        )}
      </AppShell>

      <CreateServerWizard
        open={wizardOpen}
        activeJob={activeJob}
        onClose={() => setWizardOpen(false)}
        onCreated={(newName) => {
          setActiveServer(newName);
          window.localStorage.setItem('mc_v2_active_server', newName);
          void loadSnapshot();
        }}
        onToast={pushToast}
      />

      <AuthModal
        open={!authenticated}
        reason={authReason}
        onSuccess={handleAuthSuccess}
      />

      <ConfirmDialog request={confirmRequest} onResolve={resolveConfirm} />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
