import React, { useEffect, useState } from 'react';
import type {
  ClientModlistResponse,
  PlayitPortSlot,
  ServerNetworkStatus,
} from '../../../shared/types.ts';
import {
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
  buildApiUrl,
  getTargetNodeHeaders,
  mapErrorMessage,
} from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

export function NetworkPlayitView({
  serverName,
  canManageServers = true,
  onConfirm,
  onToast,
}: {
  serverName: string;
  canManageServers?: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [status, setStatus] = useState<ServerNetworkStatus | null>(null);
  const [clientModCount, setClientModCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const [publicAddress, setPublicAddress] = useState('');
  const [welcomeNote, setWelcomeNote] = useState('');
  const [savingShare, setSavingShare] = useState(false);
  const [savingAutomation, setSavingAutomation] = useState(false);
  const [slotBusy, setSlotBusy] = useState(false);
  const [newSlotPort, setNewSlotPort] = useState('25565');
  const [newSlotAddress, setNewSlotAddress] = useState('');
  const [newSlotLabel, setNewSlotLabel] = useState('');
  const [playitBusy, setPlayitBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'lan' | 'domain' | 'invite' | null>(
    null,
  );

  const loadNetworkStatus = async (syncInputs = false) => {
    setLoading(true);
    try {
      const [netRes, modRes] = await Promise.all([
        apiGet<ServerNetworkStatus & { success: boolean }>(
          `/api/servers/${encodeURIComponent(serverName)}/network/status`,
        ),
        apiGet<ClientModlistResponse & { success: boolean }>(
          `/api/servers/${encodeURIComponent(serverName)}/content/client-modlist`,
        ).catch(() => null),
      ]);
      setStatus(netRes);
      if (modRes) {
        setClientModCount(modRes.items.length);
      }
      if (syncInputs) {
        setPublicAddress(netRes.shareConfig.publicAddress || '');
        setWelcomeNote(netRes.shareConfig.welcomeNote || '');
      }
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadNetworkStatus(true);
  }, [serverName]);

  const copyText = async (
    key: 'lan' | 'domain' | 'invite',
    text: string,
    toastMsg: string,
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
      onToast('success', toastMsg);
    } catch {
      onToast('error', 'ไม่สามารถคัดลอกลง Clipboard ได้');
    }
  };

  const handleStartPlayit = async () => {
    if (!canManageServers || playitBusy) return;
    setPlayitBusy(true);
    try {
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/network/playit/start`,
        {},
      );
      onToast('success', 'สั่งเปิด Playit.gg tunnel แล้ว');
      await loadNetworkStatus(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPlayitBusy(false);
    }
  };

  const handleStopPlayit = async () => {
    if (!canManageServers || playitBusy) return;
    const confirmRes = await onConfirm({
      title: 'ยืนยันปิด Playit.gg Tunnel',
      description:
        'ผู้เล่นที่เชื่อมต่อจากนอกบ้านผ่าน Playit Domain จะหลุดการเชื่อมต่อทันที ต้องการปิดหรือไม่?',
      confirmLabel: 'ปิด Playit.gg',
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setPlayitBusy(true);
    try {
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/network/playit/stop`,
        {},
      );
      onToast('success', 'ปิด Playit.gg เรียบร้อยแล้ว');
      await loadNetworkStatus(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPlayitBusy(false);
    }
  };

  const handleSaveShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageServers || savingShare) return;
    setSavingShare(true);
    try {
      const res = await apiPut<{ shareConfig: ServerNetworkStatus['shareConfig'] }>(
        `/api/servers/${encodeURIComponent(serverName)}/network/share-config`,
        {
          publicAddress: publicAddress.trim(),
          welcomeNote: welcomeNote.trim(),
        },
      );
      setStatus((prev) =>
        prev ? { ...prev, shareConfig: res.shareConfig } : prev,
      );
      onToast('success', 'บันทึกข้อมูลการ์ดเชิญเพื่อนเรียบร้อย');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingShare(false);
    }
  };

  const handleTogglePlayitAutomation = async (
    field: 'autoStartPlayit' | 'autoStopPlayit' | 'usePublicPool',
    enabled: boolean,
  ) => {
    if (!canManageServers || savingAutomation) return;
    setSavingAutomation(true);
    try {
      const res = await apiPut<{ shareConfig: ServerNetworkStatus['shareConfig'] }>(
        `/api/servers/${encodeURIComponent(serverName)}/network/share-config`,
        { [field]: enabled },
      );
      setStatus((prev) =>
        prev ? { ...prev, shareConfig: res.shareConfig } : prev,
      );
      onToast(
        'success',
        field === 'autoStartPlayit'
          ? enabled
            ? 'เปิดใช้งาน Auto-Start Playit.gg เมื่อ Start เซิร์ฟเวอร์นี้แล้ว'
            : 'ปิดการเปิด Playit.gg อัตโนมัติแล้ว'
          : field === 'autoStopPlayit'
            ? enabled
              ? 'เปิดใช้งาน Auto-Stop Playit.gg เมื่อทุกเซิร์ฟเวอร์ปิดแล้ว'
              : 'ปิดการปิด Playit.gg อัตโนมัติแล้ว'
            : enabled
              ? 'เปิดใช้งาน Auto-Slot Public Pool ก่อนเปิดเซิร์ฟเวอร์นี้แล้ว'
              : 'ปิดการใช้งาน Auto-Slot Public Pool แล้ว',
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingAutomation(false);
    }
  };

  const handleCreateSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageServers || slotBusy) return;
    const portNum = Number.parseInt(newSlotPort.trim(), 10);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      onToast('error', 'Local Port ต้องอยู่ระหว่าง 1024–65535');
      return;
    }
    if (!newSlotAddress.trim()) {
      onToast('error', 'กรุณากรอก Playit Domain / Public Address');
      return;
    }
    setSlotBusy(true);
    try {
      await apiPost('/api/network/public-slots', {
        localPort: portNum,
        publicAddress: newSlotAddress.trim(),
        label: newSlotLabel.trim(),
        enabled: true,
      });
      setNewSlotAddress('');
      setNewSlotLabel('');
      onToast('success', `เพิ่มช่อง Public พอร์ต ${portNum} แล้ว`);
      await loadNetworkStatus(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSlotBusy(false);
    }
  };

  const handleToggleSlotEnabled = async (slot: PlayitPortSlot) => {
    if (!canManageServers || slotBusy) return;
    setSlotBusy(true);
    try {
      await apiPut(`/api/network/public-slots/${slot.id}`, {
        enabled: !slot.enabled,
      });
      await loadNetworkStatus(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSlotBusy(false);
    }
  };

  const handleDeleteSlot = async (slot: PlayitPortSlot) => {
    if (!canManageServers || slotBusy) return;
    const confirmRes = await onConfirm({
      title: 'ลบช่อง Public Port Pool',
      description: `ต้องการลบช่องพอร์ต ${slot.localPort} (${slot.publicAddress}) ออกจาก Pool ใช่หรือไม่?`,
      confirmLabel: 'ลบช่อง',
      variant: 'danger',
    });
    if (!confirmRes.confirmed) return;

    setSlotBusy(true);
    try {
      await apiDelete(`/api/network/public-slots/${slot.id}`);
      onToast('success', `ลบช่องพอร์ต ${slot.localPort} แล้ว`);
      await loadNetworkStatus(false);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSlotBusy(false);
    }
  };

  const handleQuickDownloadPack = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const res = await fetch(
        buildApiUrl(
          `/api/servers/${encodeURIComponent(serverName)}/content/export-client-pack`,
        ),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...getTargetNodeHeaders(),
          },
          body: JSON.stringify({}),
        },
      );
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(mapErrorMessage(res.status, j.error));
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const match = cd.match(/filename="([^"]+)"/i);
      const fileName = match?.[1] || `${serverName}-Client-Pack.mrpack`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onToast('success', `ดาวน์โหลด "${fileName}" เรียบร้อย`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setExportBusy(false);
    }
  };

  const effectivePublicAddress =
    publicAddress.trim() ||
    status?.shareConfig.publicAddress ||
    status?.playit.domain ||
    status?.publicHostEnv ||
    status?.lanAddress ||
    '127.0.0.1:25565';

  const inviteText = [
    `🎮 ชวนมาเล่นเซิร์ฟเวอร์ Minecraft: ${serverName}`,
    `🔧 เวอร์ชัน: ${status?.loader || 'server'} ${status?.gameVersion || ''}`.trim(),
    `🌐 IP เข้าเล่น: ${effectivePublicAddress}`,
    status?.lanAddress && effectivePublicAddress !== status.lanAddress
      ? `🏠 วง LAN เดียวกัน: ${status.lanAddress}`
      : null,
    clientModCount && clientModCount > 0
      ? `📦 ม็อดฝั่ง Client: ${clientModCount} ตัว (ขอลิงก์ไฟล์ .mrpack จากแอดมินได้เลย)`
      : null,
    welcomeNote.trim() ? `💬 หมายเหตุ: ${welcomeNote.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Local Port & LAN Status */}
        <section className="panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold m-0">
              1. สถานะพอร์ต &amp; ที่อยู่เครื่อง (LAN)
            </h2>
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              pending={loading}
              onClick={() => void loadNetworkStatus(false)}
            >
              <Icons.Refresh size={13} />
              <span>เช็กพอร์ต</span>
            </TactileButton>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-800 bg-[#0d1218]">
              <span className="text-slate-400">Server Port</span>
              <div className="flex items-center gap-2">
                <span className="mono font-bold text-slate-100">
                  {status?.serverPort ?? 25565}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border ${
                    status?.portReachable
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-slate-800 border-slate-700 text-slate-400'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      status?.portReachable ? 'bg-emerald-400' : 'bg-slate-500'
                    }`}
                  />
                  <span>
                    {status?.portReachable ? 'เปิดรับเชื่อมต่อ' : 'ยังไม่เปิดรับ'}
                  </span>
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-800 bg-[#0d1218]">
              <div>
                <div className="text-slate-400">ที่อยู่ LAN (ในวง Wi-Fi เดียวกัน)</div>
                <div className="mono font-semibold text-slate-100 mt-0.5">
                  {status?.lanAddress || '127.0.0.1:25565'}
                </div>
              </div>
              <TactileButton
                type="button"
                className={`btn btn-xs btn-secondary btn-copy-ip ${
                  copiedKey === 'lan' ? 'is-copied' : ''
                }`}
                onClick={() =>
                  void copyText(
                    'lan',
                    status?.lanAddress || '127.0.0.1:25565',
                    'คัดลอก LAN IP แล้ว',
                  )
                }
              >
                {copiedKey === 'lan' ? <Icons.Check size={13} /> : <Icons.Copy size={13} />}
                <span>{copiedKey === 'lan' ? 'ก๊อปแล้ว' : 'คัดลอก'}</span>
              </TactileButton>
            </div>
          </div>
        </section>

        {/* 2. Playit.gg Tunnel Helper */}
        <section className="panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold m-0">
              2. Playit.gg Tunnel (เปิดเล่นข้ามเน็ต)
            </h2>
            {status?.playit.installed ? (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-xs ${
                  status.playit.running
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    status.playit.running ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                <span>{status.playit.running ? 'รันอยู่' : 'ปิดอยู่'}</span>
              </span>
            ) : null}
          </div>

          {!status?.playit.installed ? (
            <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 p-3.5 space-y-2 text-xs">
              <div className="font-semibold text-sky-200">
                ไม่พบโปรแกรม playit.exe บนเครื่องนี้
              </div>
              <p className="text-slate-300 m-0 leading-relaxed">
                Playit.gg ช่วยเปิด Tunnel ให้เพื่อนเข้าเล่นจากนอกบ้านได้โดยไม่ต้องตั้ง Port Forward เราเตอร์
              </p>
              <a
                href="https://playit.gg/download"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-primary inline-flex"
              >
                <Icons.ExternalLink size={14} />
                <span>ดาวน์โหลด Playit.gg</span>
              </a>
            </div>
          ) : (
            <div className="space-y-2.5 text-xs">
              <div className="px-3 py-2 rounded-lg border border-slate-800 bg-[#0d1218] text-slate-400 truncate">
                โปรแกรม: <span className="mono text-slate-300">{status.playit.executablePath}</span>
              </div>

              {status.playit.claimUrl ? (
                <div className="rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-blue-200 font-medium">
                    กรุณากด Claim URL เพื่อผูกเครื่องนี้กับบัญชี Playit.gg
                  </span>
                  <a
                    href={status.playit.claimUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-xs btn-primary inline-flex"
                  >
                    <Icons.ExternalLink size={13} />
                    <span>เปิดหน้า Claim</span>
                  </a>
                </div>
              ) : null}

              {status.playit.domain ? (
                <div className="flex items-center justify-between px-3 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10">
                  <div>
                    <div className="text-emerald-300">Tunnel Domain ที่ตรวจพบ</div>
                    <div className="mono font-bold text-slate-100">
                      {status.playit.domain}
                    </div>
                  </div>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() =>
                      void copyText(
                        'domain',
                        status.playit.domain || '',
                        'คัดลอก Playit Domain แล้ว',
                      )
                    }
                  >
                    <Icons.Copy size={13} />
                    <span>คัดลอก</span>
                  </TactileButton>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-success min-h-[44px] sm:min-h-[36px]"
                  pending={playitBusy}
                  disabled={!canManageServers || status.playit.running}
                  onClick={() => void handleStartPlayit()}
                >
                  <Icons.Play size={14} />
                  <span>เปิด Playit</span>
                </TactileButton>
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-danger-outline min-h-[44px] sm:min-h-[36px]"
                  pending={playitBusy}
                  disabled={!canManageServers || !status.playit.running}
                  onClick={() => void handleStopPlayit()}
                >
                  <Icons.Square size={14} />
                  <span>ปิด Playit</span>
                </TactileButton>
              </div>
            </div>
          )}

          <div className="pt-2.5 border-t border-slate-800/80 space-y-2 text-xs">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(status?.shareConfig.autoStartPlayit)}
                disabled={!canManageServers || savingAutomation}
                onChange={(e) =>
                  void handleTogglePlayitAutomation(
                    'autoStartPlayit',
                    e.target.checked,
                  )
                }
                className="mt-0.5 w-4 h-4 accent-blue-500 shrink-0"
              />
              <span className="text-slate-200 leading-snug">
                เปิด Playit.gg อัตโนมัติเมื่อกด Start เซิร์ฟเวอร์นี้
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(status?.shareConfig.autoStopPlayit)}
                disabled={!canManageServers || savingAutomation}
                onChange={(e) =>
                  void handleTogglePlayitAutomation(
                    'autoStopPlayit',
                    e.target.checked,
                  )
                }
                className="mt-0.5 w-4 h-4 accent-blue-500 shrink-0"
              />
              <div>
                <div className="text-slate-200 leading-snug">
                  ปิด Playit.gg อัตโนมัติเมื่อไม่มีเซิร์ฟเวอร์ใดรันอยู่แล้ว
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  หน่วงเวลา 5 วินาทีกันหลุดตอน Restart และปิดเฉพาะตัวที่แดชบอร์ดเป็นผู้เปิดเท่านั้น
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1 border-t border-slate-800/60">
              <input
                type="checkbox"
                checked={Boolean(status?.shareConfig.usePublicPool)}
                disabled={!canManageServers || savingAutomation}
                onChange={(e) =>
                  void handleTogglePlayitAutomation(
                    'usePublicPool',
                    e.target.checked,
                  )
                }
                className="mt-0.5 w-4 h-4 accent-blue-500 shrink-0"
              />
              <div>
                <div className="text-slate-200 leading-snug">
                  ใช้ช่อง Public อัตโนมัติเมื่อกด Start (Auto-Slot + Auto-Start Playit)
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  ช่วยสลับพอร์ตใน server.properties เข้าช่อง Playit ที่ว่างและเปิด Playit ให้อัตโนมัติ
                </div>
              </div>
            </label>
          </div>
        </section>
      </div>

      {/* Public Port Pool (Multi-Slot Management) */}
      <section className="panel space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold m-0">
              Public Port Pool (ช่อง Playit.gg สำหรับเปิดหลายเซิร์ฟเวอร์พร้อมกัน)
            </h2>
            <p className="text-xs text-slate-400 m-0 mt-0.5">
              เซิร์ฟเวอร์ใดที่ใช้พอร์ตตรงกับช่องที่เปิดใช้งานในนี้จะขึ้นป้าย{' '}
              <span className="text-emerald-300 font-medium">Public</span> บนแถบ IP ด้านบนอัตโนมัติ
            </p>
          </div>
        </div>

        {(status?.publicSlots || []).length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-[#0d1218] px-4 py-4 text-xs text-slate-400 text-center">
            ยังไม่มีช่องใน Public Port Pool — เพิ่มพอร์ตและ Playit Domain ด้านล่างเพื่อให้หลายเซิร์ฟเวอร์หมุนเวียนใช้งาน
          </div>
        ) : (
          <div className="space-y-2">
            {(status?.publicSlots || []).map((slot) => (
              <div
                key={slot.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0d1218] px-3 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <span className="mono font-bold text-slate-100 px-2 py-0.5 rounded bg-slate-800 border border-slate-700">
                    :{slot.localPort}
                  </span>
                  <span className="mono font-medium text-emerald-300 truncate">
                    {slot.publicAddress}
                  </span>
                  {slot.label ? (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800/90 border border-slate-700 text-slate-300">
                      {slot.label}
                    </span>
                  ) : null}
                  {!slot.enabled ? (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-500">
                      ปิดใช้งานชั่วคราว
                    </span>
                  ) : slot.inUseBy ? (
                    <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/35 text-blue-300 font-medium">
                      ใช้งานโดย {slot.inUseBy}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-medium">
                      ว่าง
                    </span>
                  )}
                </div>

                {canManageServers ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={slotBusy}
                      onClick={() => void handleToggleSlotEnabled(slot)}
                      className={`btn btn-xs ${
                        slot.enabled ? 'btn-secondary' : 'btn-primary'
                      }`}
                    >
                      {slot.enabled ? 'ปิดช่อง' : 'เปิดช่อง'}
                    </button>
                    <button
                      type="button"
                      disabled={slotBusy}
                      onClick={() => void handleDeleteSlot(slot)}
                      aria-label={`ลบช่องพอร์ต ${slot.localPort}`}
                      className="btn btn-xs btn-danger-outline"
                    >
                      <Icons.Trash size={12} />
                      <span>ลบ</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {canManageServers ? (
          <form
            onSubmit={handleCreateSlot}
            className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2 border-t border-slate-800/80 text-xs"
          >
            <div className="md:col-span-2">
              <label
                htmlFor="pool-local-port"
                className="block text-slate-400 mb-1"
              >
                Local Port
              </label>
              <input
                id="pool-local-port"
                type="number"
                min={1024}
                max={65535}
                required
                className="input mono"
                value={newSlotPort}
                disabled={slotBusy}
                onChange={(e) => setNewSlotPort(e.target.value)}
                placeholder="25565"
              />
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="pool-public-address"
                className="block text-slate-400 mb-1"
              >
                Playit Domain
              </label>
              <input
                id="pool-public-address"
                type="text"
                required
                maxLength={120}
                className="input mono"
                value={newSlotAddress}
                disabled={slotBusy}
                onChange={(e) => setNewSlotAddress(e.target.value)}
                placeholder="เช่น slot1.gl.joinmc.link"
              />
            </div>

            <div className="md:col-span-3">
              <label htmlFor="pool-label" className="block text-slate-400 mb-1">
                ชื่อช่อง (ไม่บังคับ)
              </label>
              <input
                id="pool-label"
                type="text"
                maxLength={60}
                className="input"
                value={newSlotLabel}
                disabled={slotBusy}
                onChange={(e) => setNewSlotLabel(e.target.value)}
                placeholder="เช่น ช่อง 1"
              />
            </div>

            <div className="md:col-span-2 flex items-end">
              <TactileButton
                type="submit"
                className="btn btn-primary w-full min-h-[40px]"
                pending={slotBusy}
                pendingText="กำลังเพิ่ม..."
              >
                <Icons.Plus size={14} />
                <span>เพิ่มช่อง</span>
              </TactileButton>
            </div>
          </form>
        ) : null}
      </section>

      {/* 3. Share Card & Invite Generator */}
      <section className="panel space-y-4">
        <div>
          <h2 className="text-base font-semibold m-0">
            3. การ์ดเชิญเพื่อนเข้าเซิร์ฟเวอร์ (Share Card &amp; Invite Generator)
          </h2>
          <p className="text-xs text-slate-400 m-0 mt-0.5">
            บันทึก Playit Domain / DDNS และข้อความต้อนรับ เพื่อสร้างข้อความชวนเพื่อนลง Discord หรือ LINE ใน 1 คลิก — ที่อยู่สาธารณะที่บันทึกไว้จะถูกนำไปแสดงบนแถบ IP ด้านบนของแดชบอร์ดทันที
          </p>
        </div>

        <form onSubmit={handleSaveShare} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          <div className="md:col-span-5">
            <label
              htmlFor="share-public-address"
              className="block text-slate-300 font-medium mb-1"
            >
              ที่อยู่สาธารณะ (Playit / DDNS / IP)
            </label>
            <input
              id="share-public-address"
              type="text"
              className="input mono"
              value={publicAddress}
              disabled={!canManageServers || savingShare}
              onChange={(e) => setPublicAddress(e.target.value)}
              placeholder={status?.playit.domain || 'เช่น play.joinmc.link หรือ myserver.ddns.net'}
            />
          </div>

          <div className="md:col-span-5">
            <label
              htmlFor="share-welcome-note"
              className="block text-slate-300 font-medium mb-1"
            >
              ข้อความต้อนรับ (เวลาเปิด / กติกา)
            </label>
            <input
              id="share-welcome-note"
              type="text"
              className="input"
              maxLength={240}
              value={welcomeNote}
              disabled={!canManageServers || savingShare}
              onChange={(e) => setWelcomeNote(e.target.value)}
              placeholder="เช่น เปิดทุกวัน 18:00–24:00 น. ห้ามใช้โปร!"
            />
          </div>

          <div className="md:col-span-2 flex items-end">
            <TactileButton
              type="submit"
              className="btn btn-primary w-full min-h-[44px] sm:min-h-[38px]"
              pending={savingShare}
              pendingText="บันทึก..."
              disabled={!canManageServers}
            >
              <Icons.Check size={14} />
              <span>บันทึก</span>
            </TactileButton>
          </div>
        </form>

        {/* Preview Card */}
        <div className="rounded-xl border border-blue-500/35 bg-[#0d1218] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="text-base font-bold text-slate-100">{serverName}</span>
              <span className="text-xs px-2 py-0.5 rounded-md border border-slate-700 bg-slate-800 text-slate-200">
                {status?.loader || 'server'} {status?.gameVersion || ''}
              </span>
            </div>
            {clientModCount !== null ? (
              <span className="text-xs text-sky-300">
                ม็อดฝั่ง Client: <strong>{clientModCount} ตัว</strong>
              </span>
            ) : null}
          </div>

          <div className="text-xs text-slate-300 space-y-1">
            <div>
              IP เข้าเล่น:{' '}
              <strong className="mono text-blue-300">{effectivePublicAddress}</strong>
              {status?.lanAddress && effectivePublicAddress !== status.lanAddress ? (
                <span className="text-slate-400 ml-2">
                  (LAN: <span className="mono">{status.lanAddress}</span>)
                </span>
              ) : null}
            </div>
            {welcomeNote.trim() ? (
              <div className="text-slate-300">{welcomeNote.trim()}</div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <TactileButton
              type="button"
              className={`btn btn-primary btn-sm min-h-[44px] sm:min-h-[36px] btn-copy-ip ${
                copiedKey === 'invite' ? 'is-copied' : ''
              }`}
              onClick={() =>
                void copyText(
                  'invite',
                  inviteText,
                  'คัดลอกข้อความชวนเพื่อนแล้ว!',
                )
              }
            >
              {copiedKey === 'invite' ? <Icons.Check size={14} /> : <Icons.Copy size={14} />}
              <span>
                {copiedKey === 'invite'
                  ? 'คัดลอกข้อความแล้ว!'
                  : 'คัดลอกข้อความชวนเพื่อน (Discord / LINE)'}
              </span>
            </TactileButton>

            {clientModCount !== null && clientModCount > 0 ? (
              <TactileButton
                type="button"
                className="btn btn-secondary btn-sm min-h-[44px] sm:min-h-[36px]"
                pending={exportBusy}
                pendingText="กำลังโหลด .mrpack..."
                onClick={() => void handleQuickDownloadPack()}
              >
                <Icons.Download size={14} />
                <span>โหลด .mrpack ให้เพื่อน</span>
              </TactileButton>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
