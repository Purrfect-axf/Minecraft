import React, { useEffect, useState } from 'react';
import { parsePairingCode } from '../../../shared/pairing.ts';
import type {
  AutoRegisterStatus,
  DashboardUpdateApplyResult,
  DashboardUpdateStatus,
  LocalNodeTokenStatus,
  OwnerInviteInfo,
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

function formatMegabytes(bytes: number | null | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RemoteNodesView({
  activeNodeId,
  externalNodes,
  onSelectNode,
  onNodesUpdated,
  onConfirm,
  onToast,
}: {
  activeNodeId: string;
  externalNodes?: RemoteNodeSummary[];
  onSelectNode: (nodeId: string) => void;
  onNodesUpdated?: (nodes: RemoteNodeSummary[]) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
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

  const [updateStatus, setUpdateStatus] = useState<DashboardUpdateStatus | null>(null);
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateApplying, setUpdateApplying] = useState(false);
  const [updateResult, setUpdateResult] = useState<DashboardUpdateApplyResult | null>(
    null,
  );
  const [updateActionError, setUpdateActionError] = useState('');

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
    if (!updateStatus) return;
    const activeTargetNode =
      activeNodeId === 'local'
        ? 'เครื่องนี้ (Local)'
        : nodes.find((n) => n.id === activeNodeId)?.name || activeNodeId;
    const hasRunning = updateStatus.activeServers.length > 0;
    const isReleaseMode = updateStatus.mode === 'release';
    const confirmRes = await onConfirm({
      title: `อัปเดตและรีสตาร์ตแดชบอร์ดบน "${activeTargetNode}"?`,
      description: isReleaseMode
        ? hasRunning
          ? `คำเตือน: พบเซิร์ฟเวอร์กำลังรันอยู่ (${updateStatus.activeServers.join(', ')}) — ตัวเซิร์ฟเวอร์ Minecraft จะไม่ถูกปิด แต่ตัวโปรแกรม Dashboard จะดาวน์โหลด ${updateStatus.latestVersion || 'เวอร์ชันใหม่'}, ตรวจ SHA-256 และรีสตาร์ตตัวเองชั่วคราว ~5-10 วินาที ยืนยันอัปเดตขณะรันหรือไม่?`
          : `ระบบจะดาวน์โหลดไฟล์ .exe เวอร์ชัน ${updateStatus.latestVersion || 'ใหม่'}, ตรวจความถูกต้องด้วย SHA-256 แล้วสลับไฟล์และรีสตาร์ตโปรแกรมให้อัตโนมัติ`
        : hasRunning
          ? `คำเตือน: พบเซิร์ฟเวอร์กำลังรันอยู่ (${updateStatus.activeServers.join(', ')}) — ตัวเซิร์ฟเวอร์ Minecraft จะไม่ถูกปิด แต่หน้าเว็บ Dashboard จะรีสตาร์ตและตัดการเชื่อมต่อชั่วคราว ~5-10 วินาที ยืนยันอัปเดตขณะรันหรือไม่?`
          : `ระบบจะดึงโค้ดใหม่ ${updateStatus.behindCount} commit (${updateStatus.remoteCommit || ''}), Build หน้าเว็บใหม่ และรีสตาร์ต Dashboard อัตโนมัติ (ใช้เวลาประมาณ 5-15 วินาที)`,
      confirmLabel: hasRunning ? 'ยืนยันอัปเดตขณะรัน' : 'อัปเดตและรีสตาร์ต',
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

  return (
    <div className="space-y-4">
      {activeNodeId !== 'local' ? (
        <div className="panel border-amber-500/40 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2 text-xs sm:text-sm text-amber-200">
            <Icons.Globe size={16} className="text-amber-300 shrink-0" />
            <span>
              หน้านี้กำลังตั้งค่ารายชื่อเครื่องลูกที่บันทึกไว้ใน{' '}
              <strong>เครื่องหลักนี้ (Local)</strong> เสมอ
            </span>
          </div>
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            onClick={() => onSelectNode('local')}
          >
            <Icons.ArrowLeftRight size={13} />
            <span>สลับกลับเครื่องนี้ (Local)</span>
          </TactileButton>
        </div>
      ) : null}

      {/* Box 0: Zero-Config Friend Invite */}
      <section className="panel space-y-4 border-sky-500/35">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold m-0 flex items-center gap-2">
              <Icons.Sparkles size={17} className="text-sky-400" />
              <span>0. ชวนเพื่อนเชื่อมต่ออัตโนมัติ (Zero-Config)</span>
            </h2>
            <p className="text-xs text-slate-400 m-0">
              ดาวน์โหลดไฟล์ <code className="font-mono text-slate-200">owner-invite.json</code> ส่งให้เพื่อนวางคู่กับโปรแกรม — พอเพื่อนเปิดใช้งานครั้งแรก เครื่องเพื่อนจะโผล่ในรายชื่อด้านล่างทันที
            </p>
          </div>

          <div className="flex items-center gap-2">
            {inviteLoading && !inviteInfo ? (
              <span className="text-xs text-slate-400">กำลังโหลด...</span>
            ) : inviteInfo?.enabled ? (
              <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                เปิดรับเครื่องใหม่อัตโนมัติ
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-slate-800 text-slate-400 border-slate-700">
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
      </section>

      {/* Box 1: Local Node Token */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold m-0 flex items-center gap-2">
              <Icons.Key size={17} className="text-emerald-400" />
              <span>1. เปิดรับการควบคุมจากเครื่องหลักอื่น (Local Node Token)</span>
            </h2>
            <p className="text-xs text-slate-400 m-0">
              ใช้สำหรับเครื่องนี้หากต้องการเป็น <strong>เครื่องลูก</strong> ให้{' '}
              Dashboard เครื่องหลักของ Owner อีกเครื่องเข้ามาจัดการผ่าน Radmin VPN / LAN / Tailscale
            </p>
          </div>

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
              <span className="px-2.5 py-1 rounded-full text-xs font-medium border bg-slate-800 text-slate-400 border-slate-700">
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
            <div>
              คำแนะนำ: Token นี้มีสิทธิ์ระดับ Owner โปรดส่งให้เครื่องหลักผ่านช่องทางปลอดภัยเท่านั้น
            </div>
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
                {showRevealedToken ? (
                  <Icons.EyeOff size={14} />
                ) : (
                  <Icons.Eye size={14} />
                )}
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
      </section>

      {/* Box 2: Remote Nodes Management */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold m-0 flex items-center gap-2">
              <Icons.Globe size={17} className="text-sky-400" />
              <span>2. รายชื่อเครื่องลูกที่เชื่อมต่อได้ (Remote Nodes)</span>
            </h2>
            <p className="text-xs text-slate-400 m-0 mt-0.5">
              Owner สามารถสลับไปควบคุมเซิร์ฟเวอร์บนเครื่องเพื่อนหรือ VPS เครื่องอื่นได้จากหน้านี้หรือ Sidebar
            </p>
          </div>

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
            <span>{nodesLoading ? 'กำลังตรวจ...' : 'ตรวจสถานะทุกเครื่อง'}</span>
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
                  เครื่องนี้ (Local)
                </span>
                {activeNodeId === 'local' ? (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                    กำลังใช้งานอยู่
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-slate-400">
                เซิร์ฟเวอร์และฐานข้อมูลบนเครื่องที่เปิด Dashboard นี้อยู่โดยตรง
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
            <span>{activeNodeId === 'local' ? 'เลือกอยู่แล้ว' : 'สลับมาเครื่องนี้'}</span>
          </TactileButton>
        </div>

        {/* Remote Nodes List */}
        {nodes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700/80 p-6 text-center text-xs text-slate-400">
            ยังไม่มีเครื่องลูกในรายการ — เพิ่มเครื่องลูกใหม่จากฟอร์มด้านล่างเพื่อเริ่มควบคุมข้ามเครื่อง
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
                          placeholder="http://26.x.x.x:3090 (IP ของ Radmin VPN)"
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
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-400 border border-slate-700">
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
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-300 border border-slate-700">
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

        {/* Add New Node Form */}
        <form
          onSubmit={(e) => void handleCreateNode(e)}
          className="rounded-xl border border-slate-700/70 bg-slate-950/35 p-3.5 space-y-3"
        >
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Icons.Plus size={14} className="text-emerald-400" />
            <span>เพิ่มเครื่องลูกใหม่</span>
          </div>

          <div className="rounded-lg border border-sky-500/30 bg-sky-950/15 p-2.5 space-y-1.5">
            <label className="block text-[11px] font-medium text-sky-200">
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
      </section>

      {/* Box 3: GitHub Auto-Update (works on Local and proxied Remote Node) */}
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold m-0 flex items-center gap-2">
              <Icons.ArrowUpCircle size={17} className="text-violet-400" />
              <span>3. อัปเดตแดชบอร์ดอัตโนมัติ (GitHub Auto-Update)</span>
            </h2>
            <p className="text-xs text-slate-400 m-0">
              เครื่องที่กำลังตรวจสอบ:{' '}
              <strong className="text-slate-200">
                {activeNodeId === 'local'
                  ? 'เครื่องนี้ (Local)'
                  : nodes.find((n) => n.id === activeNodeId)?.name || activeNodeId}
              </strong>{' '}
              — กดสลับเครื่องด้านบนหรือ Sidebar เพื่ออัปเดตเครื่องเพื่อนจากระยะไกลได้ทันที
            </p>
          </div>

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
              {updateChecking
                ? updateStatus?.mode === 'release'
                  ? 'กำลังเช็ก GitHub Releases...'
                  : 'กำลังเช็ก GitHub...'
                : updateStatus?.mode === 'release'
                  ? 'เช็กอัปเดตจาก GitHub Releases'
                  : 'เช็กอัปเดตจาก GitHub'}
            </span>
          </TactileButton>
        </div>

        {updateLoading && !updateStatus ? (
          <div className="text-xs text-slate-400 py-2">
            กำลังอ่านสถานะเวอร์ชัน / การอัปเดต...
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
                    โหมด Standalone (.exe)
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
                      className="font-mono text-sky-300 hover:underline inline-flex items-center gap-1 truncate max-w-full"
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
                            className="text-sky-300 hover:underline inline-flex items-center gap-1"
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
                      disabled={updateApplying || updateStatus.updating}
                      onClick={() => void handleApplyUpdate()}
                    >
                      <Icons.Download size={15} />
                      <span>
                        {updateApplying || updateStatus.updating
                          ? 'กำลังดาวน์โหลดและอัปเดต .exe...'
                          : 'ดาวน์โหลดและอัปเดต .exe อัตโนมัติ'}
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
                    disabled={updateApplying || updateStatus.dirty || updateStatus.updating}
                    onClick={() => void handleApplyUpdate()}
                  >
                    <Icons.ArrowUpCircle size={15} />
                    <span>
                      {updateApplying || updateStatus.updating
                        ? 'กำลังอัปเดตและ Build...'
                        : 'อัปเดตและรีสตาร์ตแดชบอร์ด'}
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
    </div>
  );
}
