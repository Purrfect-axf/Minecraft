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
  DiscoveredPeer,
  IncomingPairRequest,
  JobProgress,
  NotificationItem,
  OutgoingPairSession,
  PairedControllerSummary,
  RemoteNodeSummary,
  ServerSummary,
  SetupStatus,
  TelemetrySample,
  WsServerMessage,
} from '../shared/types.ts';
import {
  AppShell,
  type DashboardTabId,
  type WorkspaceView,
} from './components/AppShell.tsx';
import { AuthModal, type AuthSuccessPayload } from './components/AuthModal.tsx';
import {
  ConfirmDialog,
  type ConfirmDialogRequest,
  type ConfirmDialogResult,
} from './components/ConfirmDialog.tsx';
import { CreateServerWizard } from './components/CreateServerWizard.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { PublicJoinPage } from './components/PublicJoinPage.tsx';
import type { SettingsSubTab } from './components/SettingsTab.tsx';
import { SetupWizard } from './components/SetupWizard.tsx';
import type { SystemSettingsSubTab } from './components/SystemSettingsView.tsx';
import { ToastHost, type ToastItem, type ToastKind } from './components/ToastHost.tsx';
import { TactileButton } from './components/UiPrimitives.tsx';
import { VirtualConsole } from './components/VirtualConsole.tsx';
import { useDashboardWs } from './hooks/useDashboardWs.ts';
import {
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
  setActiveNodeId,
  setUnauthorizedHandler,
} from './lib/api.ts';
import { Icons } from './lib/icons.tsx';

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
const SystemSettingsView = lazy(() =>
  import('./components/SystemSettingsView.tsx').then((m) => ({
    default: m.SystemSettingsView,
  })),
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

const PUBLIC_JOIN_PATH_RE = /^\/join\/([A-Za-z0-9_-]{12,64})\/?$/;

export default function App() {
  const match =
    typeof window !== 'undefined'
      ? window.location.pathname.match(PUBLIC_JOIN_PATH_RE)
      : null;
  if (match) {
    return <PublicJoinPage token={match[1]} />;
  }
  return <DashboardApp />;
}

function DashboardApp() {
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
  const [activeTab, setActiveTab] = useState<DashboardTabId>('overview');
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('server');

  const [activeNodeId, setActiveNodeState] = useState<string>('local');
  const [remoteNodes, setRemoteNodes] = useState<RemoteNodeSummary[]>([]);
  const [requestedSettingsSubTab, setRequestedSettingsSubTab] =
    useState<SettingsSubTab | null>(null);
  const [requestedSystemSubTab, setRequestedSystemSubTab] =
    useState<SystemSettingsSubTab | null>(null);
  const [activeSystemSubTab, setActiveSystemSubTab] =
    useState<SystemSettingsSubTab>('general');

  const [discoveredPeers, setDiscoveredPeers] = useState<DiscoveredPeer[]>([]);
  const [incomingPairRequests, setIncomingPairRequests] = useState<
    IncomingPairRequest[]
  >([]);
  const [outgoingPairSessions, setOutgoingPairSessions] = useState<
    OutgoingPairSession[]
  >([]);
  const [pairingOpen, setPairingOpen] = useState(true);
  const [pairedControllers, setPairedControllers] = useState<
    PairedControllerSummary[]
  >([]);
  const [globalPairBusyId, setGlobalPairBusyId] = useState<string | null>(null);
  const [pairNowMs, setPairNowMs] = useState(() => Date.now());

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
    const durationMs = kind === 'error' ? 8500 : 4000;
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, durationMs);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearAllToasts = useCallback(() => {
    setToasts([]);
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

  const loadDiscoveryAndPair = useCallback(async () => {
    if (!authenticated || currentUser?.role !== 'owner') return;
    const [discRes, outRes, inRes] = await Promise.all([
      apiGet<{ peers: DiscoveredPeer[]; pairingOpen: boolean }>(
        '/api/nodes/discovered',
      ).catch(() => null),
      apiGet<{ sessions: OutgoingPairSession[] }>(
        '/api/nodes/pair/outgoing',
      ).catch(() => null),
      apiGet<{
        pairingOpen: boolean;
        requests: IncomingPairRequest[];
        controllers: PairedControllerSummary[];
      }>('/api/nodes/pair/incoming').catch(() => null),
    ]);
    if (discRes) {
      setDiscoveredPeers(discRes.peers || []);
      setPairingOpen(discRes.pairingOpen !== false);
    }
    if (outRes) {
      setOutgoingPairSessions(outRes.sessions || []);
    }
    if (inRes) {
      setPairingOpen(inRes.pairingOpen !== false);
      setIncomingPairRequests(inRes.requests || []);
      setPairedControllers(inRes.controllers || []);
    }
  }, [authenticated, currentUser?.role]);

  useEffect(() => {
    if (authenticated && currentUser?.role === 'owner') {
      void apiGet<{ nodes: RemoteNodeSummary[] }>('/api/nodes?probe=1')
        .then((res) => setRemoteNodes(res.nodes || []))
        .catch(() => {});
      void loadDiscoveryAndPair();
      return;
    }
    setRemoteNodes([]);
    setDiscoveredPeers([]);
    setIncomingPairRequests([]);
    setOutgoingPairSessions([]);
    setPairedControllers([]);
    setPairingOpen(true);
    setActiveNodeId('local');
    setActiveNodeState('local');
  }, [authenticated, currentUser?.role, loadDiscoveryAndPair]);

  useEffect(() => {
    if (incomingPairRequests.length === 0) return;
    setPairNowMs(Date.now());
    const timer = setInterval(() => {
      setPairNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [incomingPairRequests.length]);

  const activeIncomingPairRequests = useMemo(
    () =>
      incomingPairRequests.filter(
        (req) =>
          req.status === 'pending' &&
          new Date(req.expiresAt).getTime() > pairNowMs,
      ),
    [incomingPairRequests, pairNowMs],
  );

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
    setWorkspaceView('system');
    setRequestedSystemSubTab('nodes');
    setActiveSystemSubTab('nodes');
  }, []);

  const handleOpenSystemSubTab = useCallback((subTab: SystemSettingsSubTab) => {
    setWorkspaceView('system');
    setRequestedSystemSubTab(subTab);
    setActiveSystemSubTab(subTab);
  }, []);

  const handleSelectServer = useCallback((name: string) => {
    setActiveServer(name);
    setWorkspaceView('server');
    window.localStorage.setItem('mc_v2_active_server', name);
  }, []);

  const handleInitiatePairing = useCallback(
    async (payload: { baseUrl: string; name?: string; machineId?: string }) => {
      try {
        const res = await apiPost<{ session: OutgoingPairSession }>(
          '/api/nodes/pair/initiate',
          payload,
        );
        setOutgoingPairSessions((prev) => {
          const filtered = prev.filter(
            (s) => s.sessionId !== res.session.sessionId,
          );
          return [res.session, ...filtered];
        });
        pushToast(
          'info',
          `ส่งคำขอเชื่อมต่อไปยัง "${res.session.peerName}" แล้ว (รหัสยืนยัน ${res.session.confirmCode})`,
        );
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [pushToast],
  );

  const handleCancelOutgoingPair = useCallback(
    async (sessionId: string) => {
      try {
        await apiDelete(
          `/api/nodes/pair/outgoing/${encodeURIComponent(sessionId)}`,
        );
      } catch {
        // Session may already be resolved/cleared
      }
      setOutgoingPairSessions((prev) =>
        prev.filter((s) => s.sessionId !== sessionId),
      );
    },
    [],
  );

  const handleTogglePairingOpen = useCallback(
    async (open: boolean) => {
      try {
        const res = await apiPut<{ pairingOpen: boolean }>(
          '/api/nodes/pair/toggle',
          { open },
        );
        setPairingOpen(res.pairingOpen);
        pushToast(
          'info',
          res.pairingOpen
            ? 'เปิดรับคำขอเชื่อมต่อจาก LAN / Radmin แล้ว'
            : 'ปิดรับคำขอเชื่อมต่อจาก LAN / Radmin แล้ว',
        );
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [pushToast],
  );

  const handleApprovePairRequest = useCallback(
    async (requestId: string) => {
      setGlobalPairBusyId(requestId);
      try {
        const res = await apiPost<{
          request: IncomingPairRequest;
          controller: PairedControllerSummary;
        }>(`/api/nodes/pair/incoming/${encodeURIComponent(requestId)}/approve`, {});
        setIncomingPairRequests((prev) =>
          prev.filter((r) => r.requestId !== requestId),
        );
        if (res.controller) {
          setPairedControllers((prev) => {
            const filtered = prev.filter((c) => c.id !== res.controller.id);
            return [res.controller, ...filtered];
          });
        }
        pushToast(
          'success',
          `อนุญาตเครื่อง "${res.request?.requesterName || ''}" เข้าควบคุมเครื่องนี้แล้ว`,
        );
      } catch (err) {
        pushToast('error', (err as Error).message);
      } finally {
        setGlobalPairBusyId(null);
      }
    },
    [pushToast],
  );

  const handleRejectPairRequest = useCallback(
    async (requestId: string) => {
      setGlobalPairBusyId(requestId);
      try {
        const res = await apiPost<{ request: IncomingPairRequest }>(
          `/api/nodes/pair/incoming/${encodeURIComponent(requestId)}/reject`,
          {},
        );
        setIncomingPairRequests((prev) =>
          prev.filter((r) => r.requestId !== requestId),
        );
        pushToast(
          'info',
          `ปฏิเสธคำขอเชื่อมต่อจาก "${res.request?.requesterName || ''}" แล้ว`,
        );
      } catch (err) {
        pushToast('error', (err as Error).message);
      } finally {
        setGlobalPairBusyId(null);
      }
    },
    [pushToast],
  );

  const handleRevokeController = useCallback(
    async (controllerId: string) => {
      try {
        await apiDelete(
          `/api/nodes/pair/controllers/${encodeURIComponent(controllerId)}`,
        );
        setPairedControllers((prev) =>
          prev.filter((c) => c.id !== controllerId),
        );
        pushToast('info', 'ยกเลิกสิทธิ์การควบคุมเครื่องดังกล่าวแล้ว');
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [pushToast],
  );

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
        void apiGet<{ peers: DiscoveredPeer[] }>('/api/nodes/discovered')
          .then((res) => setDiscoveredPeers(res.peers || []))
          .catch(() => {});
        pushToast(
          'info',
          msg.action === 'registered'
            ? `เครื่องเพื่อน "${msg.node.name}" เชื่อมต่อเข้ามาแล้ว`
            : `อัปเดตการเชื่อมต่อเครื่องเพื่อน "${msg.node.name}" แล้ว`,
        );
        break;
      }
      case 'discovery:peers': {
        setDiscoveredPeers(msg.peers || []);
        break;
      }
      case 'pair:request': {
        setIncomingPairRequests((prev) => {
          const filtered = prev.filter(
            (r) => r.requestId !== msg.request.requestId,
          );
          return [msg.request, ...filtered];
        });
        pushToast(
          'info',
          `มีคำขอเชื่อมต่อจาก "${msg.request.requesterName}" (รหัสยืนยัน ${msg.request.confirmCode})`,
        );
        break;
      }
      case 'pair:resolved': {
        setIncomingPairRequests((prev) =>
          prev.filter((r) => r.requestId !== msg.requestId),
        );
        if (msg.status === 'approved') {
          void apiGet<{
            pairingOpen: boolean;
            requests: IncomingPairRequest[];
            controllers: PairedControllerSummary[];
          }>('/api/nodes/pair/incoming')
            .then((res) => {
              setPairingOpen(res.pairingOpen !== false);
              setIncomingPairRequests(res.requests || []);
              setPairedControllers(res.controllers || []);
            })
            .catch(() => {});
        }
        break;
      }
      case 'pair:outgoing': {
        setOutgoingPairSessions((prev) => {
          const idx = prev.findIndex(
            (s) => s.sessionId === msg.session.sessionId,
          );
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = msg.session;
            return copy;
          }
          return [msg.session, ...prev];
        });
        if (msg.session.status === 'approved') {
          pushToast('success', `จับคู่กับ "${msg.session.peerName}" สำเร็จแล้ว!`);
          void apiGet<{ peers: DiscoveredPeer[] }>('/api/nodes/discovered')
            .then((res) => setDiscoveredPeers(res.peers || []))
            .catch(() => {});
        } else if (msg.session.status === 'rejected') {
          pushToast('warning', `"${msg.session.peerName}" ปฏิเสธคำขอเชื่อมต่อ`);
        } else if (msg.session.status === 'expired') {
          pushToast(
            'warning',
            `คำขอเชื่อมต่อถึง "${msg.session.peerName}" หมดเวลาแล้ว`,
          );
        } else if (msg.session.status === 'error' && msg.session.error) {
          pushToast('error', msg.session.error);
        }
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
    setWorkspaceView('server');
    setRemoteNodes([]);
    setDiscoveredPeers([]);
    setIncomingPairRequests([]);
    setOutgoingPairSessions([]);
    setPairedControllers([]);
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
        title: `บังคับปิด "${activeServer}"`,
        description:
          'อาจทำให้โลกหรือข้อมูลผู้เล่นที่ยังไม่ได้บันทึกเสียหาย ใช้เมื่อปิดปกติค้างเท่านั้น',
        confirmLabel: 'บังคับปิด',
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
        <ToastHost
        toasts={toasts}
        onDismiss={dismissToast}
        onClearAll={clearAllToasts}
      />
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)]">
        <AuthModal open={true} reason={authReason} onSuccess={handleAuthSuccess} />
        <ToastHost
        toasts={toasts}
        onDismiss={dismissToast}
        onClearAll={clearAllToasts}
      />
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
        workspaceView={workspaceView}
        activeSystemSubTab={activeSystemSubTab}
        pendingPairCount={activeIncomingPairRequests.length}
        currentUser={currentUser}
        permissions={permissions}
        activeNodeId={activeNodeId}
        activeRemoteNode={activeRemoteNode}
        remoteNodes={remoteNodes}
        onSelectNode={handleSelectNode}
        onOpenNodeSettings={handleOpenNodeSettings}
        onSelectWorkspaceView={setWorkspaceView}
        onOpenSystemSubTab={handleOpenSystemSubTab}
        onSelectServer={handleSelectServer}
        onSelectTab={setActiveTab}
        onOpenCreateWizard={() => {
          if (permissions.canManageServers) setWizardOpen(true);
        }}
        onPowerAction={handlePowerAction}
        powerPending={powerPending}
        onLogout={handleLogout}
      >
        {workspaceView === 'system' ? (
          <Suspense fallback={<TabSkeleton />}>
            <SystemSettingsView
              currentUser={currentUser}
              permissions={permissions}
              activeNodeId={activeNodeId}
              remoteNodes={remoteNodes}
              discoveredPeers={discoveredPeers}
              incomingPairRequests={activeIncomingPairRequests}
              outgoingPairSessions={outgoingPairSessions}
              pairingOpen={pairingOpen}
              pairedControllers={pairedControllers}
              requestedSubTab={requestedSystemSubTab}
              onRequestedSubTabHandled={() => setRequestedSystemSubTab(null)}
              onSubTabChange={setActiveSystemSubTab}
              onSelectNode={handleSelectNode}
              onNodesUpdated={setRemoteNodes}
              onRefreshDiscoveryAndPair={loadDiscoveryAndPair}
              onInitiatePairing={handleInitiatePairing}
              onCancelOutgoingPair={handleCancelOutgoingPair}
              onTogglePairingOpen={handleTogglePairingOpen}
              onApprovePairRequest={handleApprovePairRequest}
              onRejectPairRequest={handleRejectPairRequest}
              onRevokeController={handleRevokeController}
              onConfirm={confirmDialog}
              onToast={pushToast}
            />
          </Suspense>
        ) : !activeServer ? (
          activeNodeId !== 'local' ? (
            <div className="panel py-14 text-center space-y-3">
              <h2 className="text-lg font-semibold m-0">
                ยังไม่มีเซิร์ฟใน &quot;{activeRemoteNode?.name || activeNodeId}&quot;
              </h2>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void loadSnapshot().catch((err) => pushToast('error', (err as Error).message))}
                  className="btn btn-sm btn-secondary"
                >
                  รีเฟรช
                </button>
                <button
                  type="button"
                  onClick={handleOpenNodeSettings}
                  className="btn btn-sm btn-secondary"
                >
                  จัดการเครื่องเพื่อน
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectNode('local')}
                  className="btn btn-sm btn-warning"
                >
                  กลับเครื่องนี้
                </button>
              </div>
            </div>
          ) : (
            <div className="panel py-10 px-6 max-w-2xl mx-auto space-y-5 text-center">
              <div className="space-y-1.5">
                <img
                  src="/voxelyth-emblem.png"
                  alt="Voxelyth"
                  className="w-12 h-12 mx-auto rounded-2xl object-cover border"
                  style={{ borderColor: 'var(--accent-soft-border)' }}
                />
                <h2 className="text-xl font-bold m-0">ยินดีต้อนรับสู่ Voxelyth</h2>
                <p className="text-sm text-[var(--text-secondary)] m-0">
                  สร้างเซิร์ฟแรกใน 3 ขั้นตอน
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left text-xs">
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)] p-3.5 space-y-1">
                  <div className="font-semibold text-[var(--accent-light)]">1. ตั้งชื่อ &amp; รูปแบบ</div>
                  <p className="text-[var(--text-secondary)] m-0">
                    เลือก Paper หรือลงม็อด/Modpack
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)] p-3.5 space-y-1">
                  <div className="font-semibold text-emerald-300">2. เปิดเซิร์ฟเวอร์</div>
                  <p className="text-[var(--text-secondary)] m-0">
                    ระบบโหลดและตั้งค่าให้อัตโนมัติ
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)] p-3.5 space-y-1">
                  <div className="font-semibold text-amber-300">3. ชวนเพื่อนเล่น</div>
                  <p className="text-[var(--text-secondary)] m-0">
                    คัดลอก IP ส่งให้เพื่อนในวงเดียวกัน
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {permissions.canManageServers ? (
                  <TactileButton
                    type="button"
                    className="btn btn-primary px-5 py-2.5 text-sm font-semibold"
                    onClick={() => setWizardOpen(true)}
                  >
                    <Icons.Plus size={16} />
                    <span>สร้างเซิร์ฟแรก</span>
                  </TactileButton>
                ) : null}
                {currentUser?.role === 'owner' ? (
                  <button
                    type="button"
                    onClick={handleOpenNodeSettings}
                    className="btn btn-sm btn-secondary"
                  >
                    เชื่อมเครื่องเพื่อน
                  </button>
                ) : null}
              </div>
            </div>
          )
        ) : activeTab === 'overview' ? (
          <OverviewTab
            serverName={activeServer}
            summary={activeSummary}
            liveSamples={liveSamples}
            latestSample={latestSample}
            permissions={permissions}
            onNavigateTab={setActiveTab}
            onToast={pushToast}
          />
        ) : activeTab === 'console' ? (
          <VirtualConsole
            serverName={activeServer}
            lines={consoleBuffers[activeServer] || []}
            chatMessages={chatBuffers[activeServer] || []}
            summary={activeSummary}
            latestSample={latestSample}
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
                ipPort={
                  activeSummary?.publicAddress ||
                  activeSummary?.ipPort ||
                  '127.0.0.1:25565'
                }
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
                serverState={activeSummary?.state}
                canManageServers={permissions.canManageServers}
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
                  setWorkspaceView('server');
                  setActiveTab('overview');
                  window.localStorage.setItem('mc_v2_active_server', newName);
                  void loadSnapshot();
                }}
                onOpenIntegrations={
                  currentUser?.role === 'owner'
                    ? () => handleOpenSystemSubTab('integrations')
                    : undefined
                }
                onConfirm={confirmDialog}
                onToast={pushToast}
              />
            ) : (
              <SettingsTab
                serverName={activeServer}
                summary={activeSummary}
                activeJob={activeJob}
                currentUser={currentUser}
                permissions={permissions}
                requestedSubTab={requestedSettingsSubTab}
                onRequestedSubTabHandled={() => setRequestedSettingsSubTab(null)}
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
        ramTotalGb={latestSample?.ramTotalGb ?? null}
        onClose={() => setWizardOpen(false)}
        onCreated={(newName) => {
          setActiveServer(newName);
          setWorkspaceView('server');
          setActiveTab('overview');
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

      {currentUser?.role === 'owner' && activeIncomingPairRequests.length > 0 ? (
        <div
          className="fixed top-4 right-4 z-[75] max-w-sm w-[calc(100vw-2rem)] space-y-2"
          role="region"
          aria-label="คำขอเชื่อมต่อเครื่องที่รออนุมัติ"
        >
          {activeIncomingPairRequests.map((req) => {
            const secLeft = Math.max(
              0,
              Math.ceil((new Date(req.expiresAt).getTime() - pairNowMs) / 1000),
            );
            const isBusy = globalPairBusyId === req.requestId;
            return (
              <div
                key={req.requestId}
                className="rounded-xl border border-amber-400/60 bg-slate-900/95 backdrop-blur-md shadow-2xl p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                      <Icons.Shield size={14} />
                      <span>คำขอเชื่อมต่อ</span>
                    </div>
                    <div className="text-sm font-bold text-slate-100 truncate">
                      {req.requesterName}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {req.requesterIp} • {secLeft} วิ
                    </div>
                  </div>

                  <div className="px-2.5 py-1 rounded-lg bg-slate-950 border border-amber-400/50 text-center shrink-0">
                    <div className="text-[10px] text-amber-300/80">รหัส</div>
                    <div className="text-2xl font-bold font-mono tracking-[0.18em] text-amber-300 tabular-nums">
                      {req.confirmCode}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-danger"
                    disabled={isBusy}
                    onClick={() => void handleRejectPairRequest(req.requestId)}
                  >
                    <Icons.X size={13} />
                    <span>ปฏิเสธ</span>
                  </TactileButton>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-success"
                    disabled={isBusy}
                    onClick={() => void handleApprovePairRequest(req.requestId)}
                  >
                    <Icons.Check size={13} />
                    <span>อนุญาต</span>
                  </TactileButton>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <ToastHost
        toasts={toasts}
        onDismiss={dismissToast}
        onClearAll={clearAllToasts}
      />
    </>
  );
}
