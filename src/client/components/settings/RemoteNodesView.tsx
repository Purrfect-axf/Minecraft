import React, { useEffect, useState } from 'react';
import { parsePairingCode } from '../../../shared/pairing.ts';
import type {
  AutoRegisterStatus,
  DiscoveredPeer,
  IncomingPairRequest,
  LocalNodeTokenStatus,
  OutgoingPairSession,
  OwnerInviteInfo,
  PairedControllerSummary,
  RemoteNodeSummary,
} from '../../../shared/types.ts';
import {
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
} from '../../lib/api.ts';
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

function getSecondsLeft(expiresAt: string, nowMs: number): number {
  const exp = new Date(expiresAt).getTime();
  if (Number.isNaN(exp)) return 0;
  return Math.max(0, Math.ceil((exp - nowMs) / 1000));
}

function normalizeManualBaseUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  return `http://${clean}`;
}

export function RemoteNodesView({
  activeNodeId,
  externalNodes,
  discoveredPeers = [],
  incomingPairRequests = [],
  outgoingPairSessions = [],
  pairingOpen = true,
  pairedControllers = [],
  onSelectNode,
  onNodesUpdated,
  onRefreshDiscoveryAndPair,
  onInitiatePairing,
  onCancelOutgoingPair,
  onTogglePairingOpen,
  onApprovePairRequest,
  onRejectPairRequest,
  onRevokeController,
  onConfirm,
  onToast,
}: {
  activeNodeId: string;
  externalNodes?: RemoteNodeSummary[];
  discoveredPeers?: DiscoveredPeer[];
  incomingPairRequests?: IncomingPairRequest[];
  outgoingPairSessions?: OutgoingPairSession[];
  pairingOpen?: boolean;
  pairedControllers?: PairedControllerSummary[];
  onSelectNode: (nodeId: string) => void;
  onNodesUpdated?: (nodes: RemoteNodeSummary[]) => void;
  onRefreshDiscoveryAndPair?: () => Promise<void>;
  onInitiatePairing?: (payload: {
    baseUrl: string;
    name?: string;
    machineId?: string;
  }) => Promise<void>;
  onCancelOutgoingPair?: (sessionId: string) => Promise<void>;
  onTogglePairingOpen?: (open: boolean) => Promise<void>;
  onApprovePairRequest?: (requestId: string) => Promise<void>;
  onRejectPairRequest?: (requestId: string) => Promise<void>;
  onRevokeController?: (controllerId: string) => Promise<void>;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [discoveryRefreshing, setDiscoveryRefreshing] = useState(false);
  const [pairingTargetKey, setPairingTargetKey] = useState<string | null>(null);
  const [manualPairAddress, setManualPairAddress] = useState('');
  const [manualPairPending, setManualPairPending] = useState(false);
  const [togglingPairingOpen, setTogglingPairingOpen] = useState(false);
  const [busyIncomingId, setBusyIncomingId] = useState<string | null>(null);
  const [busyControllerId, setBusyControllerId] = useState<string | null>(null);

  const [inviteInfo, setInviteInfo] = useState<OwnerInviteInfo | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [showInviteCode, setShowInviteCode] = useState(false);

  const [autoRegStatus, setAutoRegStatus] = useState<AutoRegisterStatus | null>(null);

  const [tokenStatus, setTokenStatus] = useState<LocalNodeTokenStatus | null>(null);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [revealedPairingCode, setRevealedPairingCode] = useState<string | null>(null);
  const [showRevealedToken, setShowRevealedToken] = useState(true);

  const [nodes, setNodes] = useState<RemoteNodeSummary[]>(externalNodes || []);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);

  const [pairingInput, setPairingInput] = useState('');
  const [pairingNotice, setPairingNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [addName, setAddName] = useState('');
  const [addUrl, setAddUrl] = useState('');
  const [addToken, setAddToken] = useState('');
  const [showAddToken, setShowAddToken] = useState(false);
  const [creating, setCreating] = useState(false);
  const [addError, setAddError] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editToken, setEditToken] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const hasLiveCountdown =
    incomingPairRequests.some((r) => r.status === 'pending') ||
    outgoingPairSessions.some((s) => s.status === 'pending');

  useEffect(() => {
    if (!hasLiveCountdown) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasLiveCountdown]);

  const loadInviteInfo = async () => {
    setInviteLoading(true);
    try {
      const res = await apiGet<{ invite: OwnerInviteInfo }>('/api/nodes/invite');
      setInviteInfo(res.invite);
    } catch {
      // Ignore if unavailable
    } finally {
      setInviteLoading(false);
    }
  };

  const loadAutoRegStatus = async () => {
    try {
      const res = await apiGet<{ status: AutoRegisterStatus }>(
        '/api/nodes/auto-register/status',
      );
      setAutoRegStatus(res.status);
    } catch {
      // Ignore
    }
  };

  const loadTokenStatus = async () => {
    setTokenLoading(true);
    try {
      const res = await apiGet<{ status: LocalNodeTokenStatus }>(
        '/api/nodes/local-token/status',
      );
      setTokenStatus(res.status);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTokenLoading(false);
    }
  };

  const loadNodes = async (probe = true) => {
    setNodesLoading(true);
    try {
      const res = await apiGet<{ nodes: RemoteNodeSummary[] }>(
        `/api/nodes${probe ? '?probe=1' : ''}`,
      );
      const list = res.nodes || [];
      setNodes(list);
      onNodesUpdated?.(list);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setNodesLoading(false);
    }
  };

  useEffect(() => {
    void onRefreshDiscoveryAndPair?.();
    void loadInviteInfo();
    void loadAutoRegStatus();
    void loadTokenStatus();
    void loadNodes(true);
  }, []);

  useEffect(() => {
    if (!externalNodes) return;
    setNodes((prev) => {
      if (externalNodes.length === 0 && prev.length === 0) return prev;
      return externalNodes.map((ext) => {
        const cur = prev.find((p) => p.id === ext.id);
        return cur ? { ...cur, ...ext } : ext;
      });
    });
  }, [externalNodes]);

  const handleRefreshDiscovery = async () => {
    if (!onRefreshDiscoveryAndPair) return;
    setDiscoveryRefreshing(true);
    try {
      await onRefreshDiscoveryAndPair();
    } finally {
      setDiscoveryRefreshing(false);
    }
  };

  const handleRequestPeerPair = async (peer: DiscoveredPeer) => {
    if (!onInitiatePairing) return;
    setPairingTargetKey(peer.machineId);
    try {
      await onInitiatePairing({
        baseUrl: peer.baseUrl,
        name: peer.name,
        machineId: peer.machineId,
      });
    } finally {
      setPairingTargetKey(null);
    }
  };

  const handleManualPairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onInitiatePairing) return;
    const baseUrl = normalizeManualBaseUrl(manualPairAddress);
    if (!baseUrl) {
      onToast('error', 'กรุณากรอก IP:Port หรือ URL ของเครื่องลูก');
      return;
    }
    setManualPairPending(true);
    try {
      await onInitiatePairing({ baseUrl });
      setManualPairAddress('');
    } finally {
      setManualPairPending(false);
    }
  };

  const handleTogglePairing = async () => {
    if (!onTogglePairingOpen) return;
    setTogglingPairingOpen(true);
    try {
      await onTogglePairingOpen(!pairingOpen);
    } finally {
      setTogglingPairingOpen(false);
    }
  };

  const handleIncomingAction = async (
    requestId: string,
    action: 'approve' | 'reject',
  ) => {
    setBusyIncomingId(requestId);
    try {
      if (action === 'approve') {
        await onApprovePairRequest?.(requestId);
      } else {
        await onRejectPairRequest?.(requestId);
      }
    } finally {
      setBusyIncomingId(null);
    }
  };

  const handleRevoke = async (controller: PairedControllerSummary) => {
    if (!onRevokeController) return;
    const res = await onConfirm({
      title: `ยกเลิกสิทธิ์เครื่อง "${controller.ownerName}"?`,
      description: `เครื่อง "${controller.ownerName}" จะไม่สามารถควบคุมเครื่องนี้ได้อีกจนกว่าจะขอเชื่อมต่อใหม่`,
      confirmLabel: 'ยกเลิกสิทธิ์',
      variant: 'danger',
    });
    if (!res.confirmed) return;

    setBusyControllerId(controller.id);
    try {
      await onRevokeController(controller.id);
    } finally {
      setBusyControllerId(null);
    }
  };

  const handleRotateLocalToken = async () => {
    if (tokenStatus?.enabled) {
      const res = await onConfirm({
        title: 'สร้าง Local Node Token ใหม่?',
        description:
          'Token เดิมที่เคยแจกให้เครื่องหลักอื่นไว้จะใช้งานไม่ได้ทันทีหลังสร้างใหม่',
        confirmLabel: 'สร้าง Token ใหม่',
        variant: 'warning',
      });
      if (!res.confirmed) return;
    }

    setTokenBusy(true);
    try {
      const res = await apiPost<{
        token: string;
        pairingCode?: string;
        status: LocalNodeTokenStatus;
      }>('/api/nodes/local-token/rotate', {});
      setRevealedToken(res.token);
      setRevealedPairingCode(res.pairingCode || null);
      setShowRevealedToken(true);
      setTokenStatus(res.status);
      onToast('success', 'สร้าง Local Node Token ใหม่แล้ว กรุณาคัดลอกเก็บไว้ทันที');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTokenBusy(false);
    }
  };

  const handleRevokeLocalToken = async () => {
    const res = await onConfirm({
      title: 'เพิกถอน Local Node Token?',
      description:
        'เครื่องหลักอื่นจะไม่สามารถเชื่อมต่อเข้ามาควบคุมเครื่องนี้ได้อีกจนกว่าจะสร้าง Token ใหม่',
      confirmLabel: 'เพิกถอน Token',
      variant: 'danger',
    });
    if (!res.confirmed) return;

    setTokenBusy(true);
    try {
      const result = await apiDelete<{ status: LocalNodeTokenStatus }>(
        '/api/nodes/local-token',
      );
      setRevealedToken(null);
      setRevealedPairingCode(null);
      setTokenStatus(result.status);
      onToast(
        'info',
        result.status.fromEnv
          ? 'ล้าง Token ใน Dashboard แล้ว (ยังมี REMOTE_NODE_TOKEN ใน .env ทำงานอยู่)'
          : 'เพิกถอน Local Node Token แล้ว',
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTokenBusy(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast('success', `คัดลอก${label}ลง Clipboard แล้ว`);
    } catch {
      onToast('error', 'ไม่สามารถคัดลอกลง Clipboard ได้');
    }
  };

  const handleDownloadInviteFile = () => {
    if (!inviteInfo) return;
    const blob = new Blob([JSON.stringify(inviteInfo.inviteFile, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'owner-invite.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onToast('success', 'ดาวน์โหลดไฟล์ owner-invite.json แล้ว ส่งไฟล์นี้ให้เพื่อนวางข้างโปรแกรมได้เลย');
  };

  const handleToggleInvite = async () => {
    if (!inviteInfo) return;
    setInviteBusy(true);
    try {
      const res = await apiPut<{ invite: OwnerInviteInfo }>(
        '/api/nodes/invite/toggle',
        { enabled: !inviteInfo.enabled },
      );
      setInviteInfo(res.invite);
      onToast(
        'info',
        res.invite.enabled
          ? 'เปิดรับการเชื่อมต่อเครื่องใหม่อัตโนมัติแล้ว'
          : 'ปิดรับการเชื่อมต่อเครื่องใหม่อัตโนมัติชั่วคราวแล้ว',
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRotateInvite = async () => {
    const confirmRes = await onConfirm({
      title: 'รีเซ็ตรหัสเชิญ (owner-invite.json) ใหม่?',
      description:
        'ไฟล์ owner-invite.json หรือโค้ดเชิญเก่าที่ส่งให้เพื่อนไปแล้วจะใช้ลงทะเบียนใหม่ไม่ได้อีก (เครื่องที่เชื่อมสำเร็จแล้วจะยังใช้งานต่อได้ตามปกติ)',
      confirmLabel: 'รีเซ็ตรหัสเชิญ',
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setInviteBusy(true);
    try {
      const res = await apiPost<{ invite: OwnerInviteInfo }>(
        '/api/nodes/invite/rotate',
        {},
      );
      setInviteInfo(res.invite);
      onToast('success', 'สร้างรหัสเชิญใหม่แล้ว กรุณาดาวน์โหลดไฟล์ owner-invite.json ใหม่อีกครั้ง');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const handlePairingInputChange = (raw: string) => {
    setPairingInput(raw);
    const clean = raw.trim();
    if (!clean) {
      setPairingNotice(null);
      return;
    }
    try {
      const parsed = parsePairingCode(clean);
      setAddName(parsed.name);
      setAddUrl(parsed.baseUrl);
      setAddToken(parsed.token);
      setPairingNotice({
        kind: 'ok',
        text: `ถอดรหัสสำเร็จ: "${parsed.name}" (${parsed.baseUrl}) — กด "เพิ่มเครื่องลูก" ด้านล่างได้เลย`,
      });
    } catch (err) {
      setPairingNotice({
        kind: 'err',
        text: (err as Error).message,
      });
    }
  };

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setCreating(true);
    try {
      const res = await apiPost<{ node: RemoteNodeSummary }>('/api/nodes', {
        name: addName.trim(),
        baseUrl: addUrl.trim(),
        tokenSecret: addToken.trim(),
      });
      setAddName('');
      setAddUrl('');
      setAddToken('');
      setPairingInput('');
      setPairingNotice(null);
      setShowAddToken(false);
      onToast('success', `เพิ่มเครื่องลูก "${res.node.name}" แล้ว กำลังทดสอบเชื่อมต่อ...`);
      await loadNodes(true);
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleProbeNode = async (node: RemoteNodeSummary) => {
    setProbingId(node.id);
    try {
      const res = await apiPost<{ node: RemoteNodeSummary }>(
        `/api/nodes/${encodeURIComponent(node.id)}/test`,
        {},
      );
      setNodes((prev) => {
        const next = prev.map((n) => (n.id === node.id ? res.node : n));
        onNodesUpdated?.(next);
        return next;
      });
      if (res.node.online) {
        onToast(
          'success',
          `เชื่อมต่อ "${res.node.name}" สำเร็จ (${res.node.latencyMs ?? 0}ms, ${res.node.serverCount ?? 0} เซิร์ฟเวอร์)`,
        );
      } else {
        onToast(
          'warning',
          `ไม่พบการตอบสนองจาก "${res.node.name}": ${res.node.error || 'เชื่อมต่อไม่ได้'}`,
        );
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setProbingId(null);
    }
  };

  const handleToggleEnabled = async (node: RemoteNodeSummary) => {
    setBusyNodeId(node.id);
    try {
      const res = await apiPut<{ node: RemoteNodeSummary }>(
        `/api/nodes/${encodeURIComponent(node.id)}`,
        { enabled: !node.enabled },
      );
      if (!res.node.enabled && activeNodeId === node.id) {
        onSelectNode('local');
      }
      onToast(
        'info',
        res.node.enabled
          ? `เปิดใช้งานเครื่องลูก "${res.node.name}" แล้ว`
          : `ปิดใช้งานเครื่องลูก "${res.node.name}" ชั่วคราว`,
      );
      await loadNodes(true);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyNodeId(null);
    }
  };

  const startEdit = (node: RemoteNodeSummary) => {
    setEditingId(node.id);
    setEditName(node.name);
    setEditUrl(node.baseUrl);
    setEditToken('');
  };

  const handleSaveEdit = async (nodeId: string) => {
    setSavingEdit(true);
    try {
      const payload: Record<string, unknown> = {
        name: editName.trim(),
        baseUrl: editUrl.trim(),
      };
      if (editToken.trim()) {
        payload.tokenSecret = editToken.trim();
      }
      await apiPut(`/api/nodes/${encodeURIComponent(nodeId)}`, payload);
      setEditingId(null);
      setEditToken('');
      onToast('success', 'บันทึกข้อมูลเครื่องลูกแล้ว');
      await loadNodes(true);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteNode = async (node: RemoteNodeSummary) => {
    const res = await onConfirm({
      title: `ลบเครื่องลูก "${node.name}"?`,
      description: `คุณต้องการลบเครื่องลูก "${node.name}" (${node.baseUrl}) ออกจากรายการหรือไม่? (เซิร์ฟเวอร์ในเครื่องลูกจะไม่ถูกลบ)`,
      confirmLabel: 'ลบเครื่องลูก',
      variant: 'danger',
    });
    if (!res.confirmed) return;

    setBusyNodeId(node.id);
    try {
      await apiDelete(`/api/nodes/${encodeURIComponent(node.id)}`);
      if (activeNodeId === node.id) {
        onSelectNode('local');
      }
      onToast('success', `ลบเครื่องลูก "${node.name}" ออกจากรายการแล้ว`);
      await loadNodes(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyNodeId(null);
    }
  };

  const activeIncoming = incomingPairRequests.filter(
    (req) => req.status === 'pending' && getSecondsLeft(req.expiresAt, nowMs) > 0,
  );

  return (
    <div className="space-y-4">
      {activeNodeId !== 'local' ? (
        <div className="panel border-amber-500/40 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2 text-xs sm:text-sm text-amber-200">
            <Icons.Globe size={16} className="text-amber-300 shrink-0" />
            <span>
              หน้านี้ตั้งค่าเครื่องลูกของ <strong>เครื่องนี้</strong>
            </span>
          </div>
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            onClick={() => onSelectNode('local')}
          >
            <Icons.ArrowLeftRight size={13} />
            <span>กลับเครื่องนี้</span>
          </TactileButton>
        </div>
      ) : null}

      {/* Card 1: Auto-Discovery & One-Click Pairing */}
      <section className="panel space-y-4 border-blue-500/35">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Sparkles size={17} className="text-blue-400" />
            <span>เครื่องในวง LAN / Radmin</span>
          </h2>

          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={discoveryRefreshing}
            onClick={() => void handleRefreshDiscovery()}
          >
            <Icons.Refresh
              size={13}
              className={discoveryRefreshing ? 'animate-spin' : ''}
            />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        {discoveredPeers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700/80 p-5 text-center text-xs text-slate-400">
            ยังไม่พบเครื่องอื่นในวง LAN / Radmin
          </div>
        ) : (
          <div className="space-y-2">
            {discoveredPeers.map((peer) => {
              const isRequesting = pairingTargetKey === peer.machineId;
              const pendingSession = outgoingPairSessions.find(
                (s) =>
                  s.status === 'pending' &&
                  (s.peerMachineId === peer.machineId || s.baseUrl === peer.baseUrl),
              );

              return (
                <div
                  key={peer.machineId}
                  className="rounded-xl border border-slate-700/70 bg-slate-900/45 p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-slate-100">
                        {peer.name}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                          peer.via === 'radmin'
                            ? 'bg-violet-500/15 text-violet-300 border-violet-500/35'
                            : 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                        }`}
                      >
                        {peer.via === 'radmin' ? 'Radmin VPN' : 'LAN'}
                      </span>
                      {peer.alreadyPaired ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                          เชื่อมแล้ว
                        </span>
                      ) : !peer.pairingOpen ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-400 border border-[var(--border-default)]">
                          ปิดรับการเชื่อมต่อ
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs font-mono text-slate-400 tabular-nums">
                      {peer.ip}:{peer.port}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {peer.alreadyPaired && peer.pairedNodeId ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={activeNodeId === peer.pairedNodeId}
                        onClick={() => onSelectNode(peer.pairedNodeId!)}
                      >
                        <Icons.ArrowLeftRight size={13} />
                        <span>
                          {activeNodeId === peer.pairedNodeId
                            ? 'กำลังควบคุมอยู่'
                            : 'สลับไปเครื่องนี้'}
                        </span>
                      </TactileButton>
                    ) : pendingSession ? (
                      <span className="text-xs text-amber-300 font-medium">
                        รออนุมัติ (รหัส {pendingSession.confirmCode})
                      </span>
                    ) : peer.pairingOpen ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={isRequesting}
                        onClick={() => void handleRequestPeerPair(peer)}
                      >
                        <Icons.Zap size={13} />
                        <span>{isRequesting ? 'กำลังส่งคำขอ...' : 'ขอเชื่อมต่อ'}</span>
                      </TactileButton>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Outgoing Pair Sessions (waiting for peer approval) */}
        {outgoingPairSessions.length > 0 ? (
          <div className="space-y-2 pt-1">
            <div className="text-xs font-semibold text-slate-300">
              สถานะคำขอเชื่อมต่อที่ส่งออกไป
            </div>
            {outgoingPairSessions.map((session) => {
              const secLeft = getSecondsLeft(session.expiresAt, nowMs);
              return (
                <div
                  key={session.sessionId}
                  className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                    session.status === 'pending'
                      ? 'border-amber-500/45 bg-amber-950/20'
                      : session.status === 'approved'
                        ? 'border-emerald-500/45 bg-emerald-950/20'
                        : 'border-rose-500/40 bg-rose-950/15'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-slate-100">
                        {session.peerName}
                      </span>
                      <span className="font-mono text-xs text-slate-400">
                        {session.baseUrl}
                      </span>
                    </div>
                    {session.status === 'pending' ? (
                      <div className="text-xs text-amber-200">
                        ให้ &quot;{session.peerName}&quot; กด <strong>อนุญาต</strong> ({secLeft} วิ)
                      </div>
                    ) : session.status === 'approved' ? (
                      <div className="text-xs text-emerald-300">
                        เชื่อมต่อสำเร็จ
                      </div>
                    ) : (
                      <div className="text-xs text-rose-300">
                        {session.status === 'rejected'
                          ? 'อีกฝั่งปฏิเสธ'
                          : session.status === 'expired'
                            ? 'หมดเวลา'
                            : session.error || 'เชื่อมต่อไม่สำเร็จ'}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {session.status === 'pending' ? (
                      <div className="px-3 py-1.5 rounded-lg bg-slate-950/80 border border-amber-400/50 text-center">
                        <div className="text-[10px] uppercase tracking-wider text-amber-300/80">
                          รหัส
                        </div>
                        <div className="text-2xl font-bold font-mono tracking-[0.22em] text-amber-300 tabular-nums">
                          {session.confirmCode}
                        </div>
                      </div>
                    ) : null}

                    {onCancelOutgoingPair ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() => void onCancelOutgoingPair(session.sessionId)}
                      >
                        <Icons.X size={13} />
                        <span>{session.status === 'pending' ? 'ยกเลิก' : 'ปิด'}</span>
                      </TactileButton>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Fallback Manual IP:Port One-Click Pair */}
        <form
          onSubmit={(e) => void handleManualPairSubmit(e)}
          className="rounded-xl border border-slate-700/70 bg-slate-950/40 p-3 flex flex-wrap items-center gap-2"
        >
          <span className="text-xs text-slate-300 font-medium shrink-0">
            เชื่อมด้วย IP:Port:
          </span>
          <input
            type="text"
            value={manualPairAddress}
            onChange={(e) => setManualPairAddress(e.target.value)}
            placeholder="26.88.12.5:3090"
            className="field-input flex-1 min-w-[200px] text-xs font-mono"
          />
          <TactileButton
            type="submit"
            className="btn btn-xs btn-primary shrink-0"
            disabled={manualPairPending}
          >
            <Icons.Zap size={13} />
            <span>{manualPairPending ? 'กำลังส่ง...' : 'ขอเชื่อมต่อ'}</span>
          </TactileButton>
        </form>
      </section>

      {/* Card 2: Paired Remote Nodes List */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Globe size={17} className="text-blue-400" />
            <span>เครื่องลูกที่เชื่อมแล้ว</span>
          </h2>

          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={nodesLoading}
            onClick={() => void loadNodes(true)}
          >
            <Icons.Refresh
              size={13}
              className={nodesLoading ? 'animate-spin' : ''}
            />
            <span>{nodesLoading ? 'กำลังตรวจ...' : 'ตรวจสถานะ'}</span>
          </TactileButton>
        </div>

        {/* Local Node Quick Entry */}
        <div
          className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3 ${
            activeNodeId === 'local'
              ? 'border-emerald-500/45 bg-emerald-950/20'
              : 'border-slate-700/70 bg-slate-900/40'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Icons.Server size={16} className="text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm text-slate-100">
                  เครื่องนี้
                </span>
                {activeNodeId === 'local' ? (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                    ใช้งานอยู่
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={activeNodeId === 'local'}
            onClick={() => onSelectNode('local')}
          >
            <Icons.Check size={13} />
            <span>{activeNodeId === 'local' ? 'เลือกอยู่' : 'สลับมา'}</span>
          </TactileButton>
        </div>

        {/* Remote Nodes List */}
        {nodes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700/80 p-6 text-center text-xs text-slate-400">
            ยังไม่มีเครื่องลูก
          </div>
        ) : (
          <div className="space-y-2.5">
            {nodes.map((node) => {
              const isSelected = activeNodeId === node.id;
              const isEditing = editingId === node.id;
              const isBusy = busyNodeId === node.id || probingId === node.id;

              return (
                <div
                  key={node.id}
                  className={`rounded-xl border p-3.5 space-y-3 ${
                    isSelected
                      ? 'border-amber-500/50 bg-amber-950/15'
                      : 'border-slate-700/70 bg-slate-900/40'
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          placeholder="ชื่อเครื่องลูก"
                          className="field-input text-xs"
                        />
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          placeholder="http://26.x.x.x:3090 (IP ของ Radmin VPN / LAN)"
                          className="field-input text-xs font-mono"
                        />
                        <input
                          type="password"
                          value={editToken}
                          onChange={(e) => setEditToken(e.target.value)}
                          placeholder="Token ใหม่ (เว้นว่างถ้าใช้เดิม)"
                          className="field-input text-xs font-mono"
                        />
                      </div>
                      <div className="flex items-center gap-2 justify-end">
                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          onClick={() => {
                            setEditingId(null);
                            setEditToken('');
                          }}
                        >
                          ยกเลิก
                        </TactileButton>
                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={savingEdit}
                          onClick={() => void handleSaveEdit(node.id)}
                        >
                          {savingEdit ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
                        </TactileButton>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm text-slate-100">
                            {node.name}
                          </span>

                          {!node.enabled ? (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-400 border border-[var(--border-default)]">
                              ปิดใช้งานชั่วคราว
                            </span>
                          ) : node.online === true ? (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 tabular-nums">
                              ออนไลน์ • {node.serverCount ?? 0} เซิร์ฟเวอร์ (รัน{' '}
                              {node.runningCount ?? 0})
                              {node.latencyMs !== null && node.latencyMs !== undefined
                                ? ` • ${node.latencyMs}ms`
                                : ''}
                            </span>
                          ) : node.online === false ? (
                            <span
                              title={node.error || undefined}
                              className="px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-300 border border-rose-500/35"
                            >
                              ออฟไลน์{node.error ? ` • ${node.error}` : ''}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-300 border border-[var(--border-default)]">
                              รอตรวจสอบ
                            </span>
                          )}

                          {isSelected ? (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40">
                              กำลังควบคุมเครื่องนี้อยู่
                            </span>
                          ) : null}
                        </div>

                        <div className="text-xs font-mono text-slate-400 break-all">
                          {node.baseUrl}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={isBusy || !node.enabled}
                          onClick={() => void handleProbeNode(node)}
                        >
                          <Icons.Zap size={13} />
                          <span>
                            {probingId === node.id ? 'กำลังทดสอบ...' : 'ทดสอบ'}
                          </span>
                        </TactileButton>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={isBusy || !node.enabled || isSelected}
                          onClick={() => onSelectNode(node.id)}
                        >
                          <Icons.ArrowLeftRight size={13} />
                          <span>{isSelected ? 'กำลังควบคุม' : 'สลับไปเครื่องนี้'}</span>
                        </TactileButton>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={isBusy}
                          onClick={() => void handleToggleEnabled(node)}
                        >
                          <span>{node.enabled ? 'พักการเชื่อม' : 'เปิดใช้'}</span>
                        </TactileButton>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={isBusy}
                          onClick={() => startEdit(node)}
                        >
                          <Icons.Edit size={13} />
                          <span>แก้ไข</span>
                        </TactileButton>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={isBusy}
                          onClick={() => void handleDeleteNode(node)}
                        >
                          <Icons.Trash size={13} />
                          <span>ลบ</span>
                        </TactileButton>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Card 3: Incoming Control Permissions (Peer side) */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Shield size={17} className="text-emerald-400" />
            <span>สิทธิ์ควบคุมเครื่องนี้</span>
          </h2>

          <TactileButton
            type="button"
            className={`btn btn-xs ${pairingOpen ? 'btn-success' : 'btn-secondary'}`}
            disabled={togglingPairingOpen}
            onClick={() => void handleTogglePairing()}
          >
            {pairingOpen ? <Icons.Unlock size={13} /> : <Icons.Lock size={13} />}
            <span>
              {pairingOpen ? 'เปิดรับคำขอ' : 'ปิดรับคำขอ'}
            </span>
          </TactileButton>
        </div>

        {/* Pending Incoming Requests */}
        {activeIncoming.length > 0 ? (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-amber-300">
              คำขอเชื่อมต่อที่รออนุมัติ ({activeIncoming.length})
            </div>
            {activeIncoming.map((req) => {
              const secLeft = getSecondsLeft(req.expiresAt, nowMs);
              const isBusy = busyIncomingId === req.requestId;
              return (
                <div
                  key={req.requestId}
                  className="rounded-xl border border-amber-500/50 bg-amber-950/20 p-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-slate-100">
                        {req.requesterName}
                      </span>
                      <span className="font-mono text-xs text-slate-400">
                        ({req.requesterIp})
                      </span>
                      <span className="text-xs text-amber-300 tabular-nums">
                        {secLeft} วิ
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="px-3 py-1 rounded-lg bg-slate-950/80 border border-amber-400/50 text-center">
                      <div className="text-[10px] text-amber-300/80">รหัส</div>
                      <div className="text-xl font-bold font-mono tracking-[0.2em] text-amber-300 tabular-nums">
                        {req.confirmCode}
                      </div>
                    </div>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-success"
                      disabled={isBusy}
                      onClick={() => void handleIncomingAction(req.requestId, 'approve')}
                    >
                      <Icons.Check size={13} />
                      <span>อนุญาต</span>
                    </TactileButton>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-danger"
                      disabled={isBusy}
                      onClick={() => void handleIncomingAction(req.requestId, 'reject')}
                    >
                      <Icons.X size={13} />
                      <span>ปฏิเสธ</span>
                    </TactileButton>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Paired Controllers List */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-300">
            เครื่องหลักที่เชื่อมอยู่ ({pairedControllers.length})
          </div>
          {pairedControllers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700/80 p-4 text-center text-xs text-slate-400">
              ยังไม่มีเครื่องหลักเชื่อมเข้ามา
            </div>
          ) : (
            <div className="space-y-2">
              {pairedControllers.map((ctrl) => (
                <div
                  key={ctrl.id}
                  className="rounded-xl border border-slate-700/70 bg-slate-900/40 p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-sm text-slate-100">
                      {ctrl.ownerName}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono truncate">
                      Machine ID: {ctrl.ownerMachineId} • เชื่อมเมื่อ{' '}
                      {formatThaiDateTime(ctrl.createdAt)}
                    </div>
                  </div>

                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-danger"
                    disabled={busyControllerId === ctrl.id}
                    onClick={() => void handleRevoke(ctrl)}
                  >
                    <Icons.Trash size={13} />
                    <span>
                      {busyControllerId === ctrl.id ? 'กำลังยกเลิก...' : 'ยกเลิกสิทธิ์'}
                    </span>
                  </TactileButton>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Card 4: Collapsible Advanced Legacy Options */}
      <details className="panel group">
        <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-sm font-semibold text-slate-200 select-none">
          <span className="flex items-center gap-2">
            <Icons.Key size={16} className="text-slate-400" />
            <span>ขั้นสูง (owner-invite.json / Token)</span>
          </span>
          <span className="text-xs text-slate-400 group-open:hidden">กาง</span>
          <span className="text-xs text-slate-400 hidden group-open:inline">พับ</span>
        </summary>

        <div className="space-y-4 pt-4 mt-4 border-t border-[var(--border-default)]">
          {/* Zero-Config Friend Invite */}
          <div className="rounded-xl border border-blue-500/30 bg-slate-950/35 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold m-0 flex items-center gap-2">
                <Icons.Sparkles size={15} className="text-blue-400" />
                <span>owner-invite.json</span>
              </h3>

              <div className="flex items-center gap-2">
                {inviteLoading && !inviteInfo ? (
                  <span className="text-xs text-slate-400">กำลังโหลด...</span>
                ) : inviteInfo?.enabled ? (
                  <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                    เปิดรับเครื่องใหม่อัตโนมัติ
                  </span>
                ) : (
                  <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-slate-800 text-slate-400 border-[var(--border-default)]">
                    ปิดรับชั่วคราว
                  </span>
                )}
              </div>
            </div>

            {inviteInfo ? (
              <div className="space-y-3">
                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    ที่อยู่เครื่องหลักนี้:{' '}
                    <code className="font-mono text-slate-200">{inviteInfo.ownerUrl}</code>
                  </span>
                  <span>
                    อัปเดตล่าสุด:{' '}
                    <span className="text-slate-300">
                      {formatThaiDateTime(inviteInfo.updatedAt)}
                    </span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={inviteBusy}
                    onClick={handleDownloadInviteFile}
                  >
                    <Icons.Download size={14} />
                    <span>ดาวน์โหลดไฟล์ owner-invite.json</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={inviteBusy}
                    onClick={() => void handleCopyText(inviteInfo.inviteCode, 'โค้ดเชิญ 1 บรรทัด')}
                  >
                    <Icons.Copy size={14} />
                    <span>คัดลอกโค้ดเชิญ 1 บรรทัด</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={inviteBusy}
                    onClick={() => setShowInviteCode((v) => !v)}
                  >
                    {showInviteCode ? <Icons.EyeOff size={14} /> : <Icons.Eye size={14} />}
                    <span>{showInviteCode ? 'ซ่อนโค้ด' : 'ดูโค้ด'}</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={inviteBusy}
                    onClick={() => void handleToggleInvite()}
                  >
                    <span>{inviteInfo.enabled ? 'พักการรับเชิญ' : 'เปิดรับเชิญ'}</span>
                  </TactileButton>

                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-warning"
                    disabled={inviteBusy}
                    onClick={() => void handleRotateInvite()}
                  >
                    <Icons.RotateCw size={14} />
                    <span>รีเซ็ตรหัสเชิญ</span>
                  </TactileButton>
                </div>

                {showInviteCode ? (
                  <input
                    type="text"
                    readOnly
                    value={inviteInfo.inviteCode}
                    aria-label="Owner Invite Code"
                    className="field-input w-full font-mono text-xs"
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Local Node Token */}
          <div className="rounded-xl border border-slate-700/70 bg-slate-950/35 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold m-0 flex items-center gap-2">
                <Icons.Key size={15} className="text-emerald-400" />
                <span>Local Node Token</span>
              </h3>

              <div className="flex items-center gap-2">
                {tokenLoading ? (
                  <span className="text-xs text-slate-400">กำลังโหลด...</span>
                ) : tokenStatus?.enabled ? (
                  <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                    {tokenStatus.fromEnv
                      ? 'เปิดใช้งานอยู่ (.env REMOTE_NODE_TOKEN)'
                      : 'เปิดใช้งานอยู่'}
                  </span>
                ) : (
                  <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-slate-800 text-slate-400 border-[var(--border-default)]">
                    ปิดอยู่ / ยังไม่ตั้ง Token
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs text-slate-400 space-y-1">
                <div>
                  อัปเดตล่าสุด:{' '}
                  <span className="text-slate-300">
                    {formatThaiDateTime(tokenStatus?.updatedAt ?? null)}
                  </span>
                </div>
                {autoRegStatus && autoRegStatus.state !== 'idle' ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {autoRegStatus.state === 'registered' ? (
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                        เชื่อมอัตโนมัติกับเครื่องหลัก &quot;
                        {autoRegStatus.ownerName || autoRegStatus.ownerUrl}
                        &quot; แล้ว ({formatThaiDateTime(autoRegStatus.registeredAt)})
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-200 border border-amber-500/35">
                        กำลังรอเชื่อมเครื่องหลัก &quot;
                        {autoRegStatus.ownerName || autoRegStatus.ownerUrl}
                        &quot; (ลองแล้ว {autoRegStatus.attempts} ครั้ง)
                        {autoRegStatus.lastError ? ` • ${autoRegStatus.lastError}` : ''}
                      </span>
                    )}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={tokenBusy}
                  onClick={() => void handleRotateLocalToken()}
                >
                  <Icons.RotateCw size={14} />
                  <span>
                    {tokenBusy
                      ? 'กำลังสร้าง...'
                      : tokenStatus?.configured
                        ? 'รีเซ็ต / สร้าง Token ใหม่'
                        : 'สร้าง Node Token'}
                  </span>
                </TactileButton>

                {tokenStatus?.configured ? (
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={tokenBusy}
                    onClick={() => void handleRevokeLocalToken()}
                  >
                    <Icons.Trash size={14} />
                    <span>เพิกถอน Token</span>
                  </TactileButton>
                ) : null}
              </div>
            </div>

            {revealedToken ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3.5 space-y-2.5">
                <div className="flex items-start gap-2 text-xs text-amber-200">
                  <Icons.AlertTriangle
                    size={15}
                    className="text-amber-300 shrink-0 mt-0.5"
                  />
                  <span>
                    <strong>คัดลอก Token ด้านล่างเก็บไว้ทันที</strong> — ระบบจะแสดงให้เห็นเพียงครั้งนี้ครั้งเดียวเท่านั้นเพื่อความปลอดภัย
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type={showRevealedToken ? 'text' : 'password'}
                    readOnly
                    value={revealedToken}
                    aria-label="Local Node Token"
                    className="field-input flex-1 min-w-[220px] font-mono text-xs"
                  />
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => setShowRevealedToken((v) => !v)}
                  >
                    {showRevealedToken ? <Icons.EyeOff size={14} /> : <Icons.Eye size={14} />}
                    <span>{showRevealedToken ? 'ซ่อน' : 'แสดง'}</span>
                  </TactileButton>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => void handleCopyText(revealedToken, ' Node Token ')}
                  >
                    <Icons.Copy size={14} />
                    <span>คัดลอก Token</span>
                  </TactileButton>
                  {revealedPairingCode ? (
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() =>
                        void handleCopyText(revealedPairingCode, 'โค้ดเชื่อมต่อ 1 คลิก')
                      }
                    >
                      <Icons.Sparkles size={14} />
                      <span>คัดลอกโค้ดเชื่อมต่อ 1 คลิก (MCNODE)</span>
                    </TactileButton>
                  ) : null}
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => {
                      setRevealedToken(null);
                      setRevealedPairingCode(null);
                    }}
                  >
                    <span>ซ่อนกล่องนี้</span>
                  </TactileButton>
                </div>
              </div>
            ) : null}
          </div>

          {/* Add New Node Manual Form */}
          <form
            onSubmit={(e) => void handleCreateNode(e)}
            className="rounded-xl border border-slate-700/70 bg-slate-950/35 p-4 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Icons.Plus size={14} className="text-emerald-400" />
              <span>เพิ่มเครื่องลูกด้วยตนเอง (MCNODE / Token)</span>
            </div>

            <div className="rounded-lg border border-blue-500/30 bg-blue-950/15 p-2.5 space-y-1.5">
              <label className="block text-[11px] font-medium text-blue-200">
                วางโค้ดเชื่อมต่อจากเพื่อน (MCNODE:v1:...) เพื่อเติมข้อมูลอัตโนมัติ
              </label>
              <input
                type="text"
                value={pairingInput}
                onChange={(e) => handlePairingInputChange(e.target.value)}
                placeholder="วางโค้ด MCNODE:v1:... ที่เพื่อนส่งมา (หรือกรอกเองด้านล่าง)"
                className="field-input w-full text-xs font-mono"
              />
              {pairingNotice ? (
                <div
                  className={`text-[11px] ${
                    pairingNotice.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {pairingNotice.text}
                </div>
              ) : null}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  ชื่อเครื่องลูก
                </label>
                <input
                  type="text"
                  required
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="เช่น เครื่องเพื่อน A / VPS สิงคโปร์"
                  className="field-input w-full text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  URL เครื่องลูก (IP ของ Radmin VPN / LAN)
                </label>
                <input
                  type="url"
                  required
                  value={addUrl}
                  onChange={(e) => setAddUrl(e.target.value)}
                  placeholder="http://26.x.x.x:3090 (IP ของ Radmin VPN)"
                  className="field-input w-full text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Local Node Token ของเครื่องลูก (อย่างน้อย 16 ตัว)
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type={showAddToken ? 'text' : 'password'}
                    required
                    value={addToken}
                    onChange={(e) => setAddToken(e.target.value)}
                    placeholder="วาง Token จากเครื่องลูก"
                    className="field-input w-full text-xs font-mono"
                  />
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary shrink-0"
                    aria-label="แสดงหรือซ่อน Token"
                    onClick={() => setShowAddToken((v) => !v)}
                  >
                    {showAddToken ? (
                      <Icons.EyeOff size={14} />
                    ) : (
                      <Icons.Eye size={14} />
                    )}
                  </TactileButton>
                </div>
              </div>
            </div>

            {addError ? (
              <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                {addError}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">
                ต้องใช้ http:// หรือ https:// และไม่มี query/path ต่อท้าย (เช่น
                http://26.88.12.5:3090 บน Radmin VPN หรือ http://192.168.1.x:3090)
              </span>
              <TactileButton
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={creating}
              >
                <Icons.Plus size={14} />
                <span>{creating ? 'กำลังเพิ่ม...' : 'เพิ่มเครื่องลูก'}</span>
              </TactileButton>
            </div>
          </form>
        </div>
      </details>
    </div>
  );
}
