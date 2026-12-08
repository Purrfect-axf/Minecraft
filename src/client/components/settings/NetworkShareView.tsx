import React, { useEffect, useState } from 'react';
import type {
  ClientModlistResponse,
  ServerNetworkStatus,
} from '../../../shared/types.ts';
import {
  apiGet,
  apiPut,
  buildApiUrl,
  getTargetNodeHeaders,
  mapErrorMessage,
} from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

export function NetworkShareView({
  serverName,
  canManageServers = true,
  onToast,
}: {
  serverName: string;
  canManageServers?: boolean;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [status, setStatus] = useState<ServerNetworkStatus | null>(null);
  const [clientModCount, setClientModCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const [publicAddress, setPublicAddress] = useState('');
  const [welcomeNote, setWelcomeNote] = useState('');
  const [savingShare, setSavingShare] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<
    'radmin' | 'lan' | 'custom' | 'primary' | 'invite' | null
  >(null);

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
    key: 'radmin' | 'lan' | 'custom' | 'primary' | 'invite',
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
      onToast('success', 'บันทึกข้อมูลชวนเพื่อนเรียบร้อย');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingShare(false);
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

  const savedCustomAddress =
    publicAddress.trim() || status?.shareConfig.publicAddress || '';
  const envPublicAddress = status?.publicHostEnv
    ? `${status.publicHostEnv}:${status.serverPort}`
    : '';
  const primaryAddress =
    savedCustomAddress ||
    envPublicAddress ||
    status?.radminAddress ||
    status?.lanAddress ||
    '127.0.0.1:25565';

  const inviteText = [
    `ชวนเล่นเซิร์ฟเวอร์ Minecraft: ${serverName}`,
    `เวอร์ชัน: ${status?.loader || 'server'} ${status?.gameVersion || ''}`.trim(),
    `IP เข้าเล่น: ${primaryAddress}`,
    status?.radminAddress && primaryAddress !== status.radminAddress
      ? `Radmin VPN: ${status.radminAddress}`
      : null,
    status?.lanAddress && primaryAddress !== status.lanAddress
      ? `LAN เดียวกัน: ${status.lanAddress}`
      : null,
    clientModCount && clientModCount > 0
      ? `ม็อดฝั่งผู้เล่น: ${clientModCount} ตัว (รับไฟล์ .mrpack จากแอดมินได้เลย)`
      : null,
    welcomeNote.trim() ? `หมายเหตุ: ${welcomeNote.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Card 1: Connection Addresses (Radmin VPN / LAN / Custom) & Invite */}
      <section className="panel space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Globe size={17} className="text-sky-400" />
            <span>1. ที่อยู่เชื่อมต่อสำหรับผู้เล่น (Radmin VPN / LAN)</span>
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
          {/* TCP Port Status */}
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-800 bg-[#0d1218]">
            <span className="text-slate-400">สถานะพอร์ต TCP</span>
            <div className="flex items-center gap-2">
              <span className="mono font-bold text-slate-100">
                {status?.serverPort ?? 25565}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border ${
                  status?.portListening
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    status?.portListening ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                <span>
                  {status?.portListening ? 'เปิดรับเชื่อมต่อ' : 'ยังไม่เปิดรับ'}
                </span>
              </span>
            </div>
          </div>

          {/* Radmin VPN IP */}
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-800 bg-[#0d1218]">
            <div className="min-w-0">
              <div className="text-slate-400 flex items-center gap-1.5">
                <span>Radmin VPN IP</span>
                {status?.radminAddress ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                    เชื่อมต่ออยู่
                  </span>
                ) : null}
              </div>
              <div className="mono font-semibold text-slate-100 mt-0.5 truncate">
                {status?.radminAddress || 'ยังไม่พบวง Radmin VPN (26.x.x.x)'}
              </div>
            </div>
            {status?.radminAddress ? (
              <TactileButton
                type="button"
                className={`btn btn-xs btn-secondary btn-copy-ip ${
                  copiedKey === 'radmin' ? 'is-copied' : ''
                }`}
                onClick={() =>
                  void copyText(
                    'radmin',
                    status.radminAddress!,
                    'คัดลอก Radmin VPN IP แล้ว',
                  )
                }
              >
                {copiedKey === 'radmin' ? (
                  <Icons.Check size={13} />
                ) : (
                  <Icons.Copy size={13} />
                )}
                <span>{copiedKey === 'radmin' ? 'ก๊อปแล้ว' : 'คัดลอก'}</span>
              </TactileButton>
            ) : null}
          </div>

          {/* LAN IP */}
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-800 bg-[#0d1218]">
            <div className="min-w-0">
              <div className="text-slate-400">LAN IP (Wi-Fi / สายแลนเดียวกัน)</div>
              <div className="mono font-semibold text-slate-100 mt-0.5 truncate">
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
              {copiedKey === 'lan' ? (
                <Icons.Check size={13} />
              ) : (
                <Icons.Copy size={13} />
              )}
              <span>{copiedKey === 'lan' ? 'ก๊อปแล้ว' : 'คัดลอก'}</span>
            </TactileButton>
          </div>

          {/* Custom Public Address (only shown when configured) */}
          {savedCustomAddress || envPublicAddress ? (
            <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-sky-500/35 bg-sky-950/20">
              <div className="min-w-0">
                <div className="text-sky-300">
                  {savedCustomAddress
                    ? 'IP กำหนดเอง (Public Address)'
                    : 'PUBLIC_HOST (.env)'}
                </div>
                <div className="mono font-semibold text-slate-100 mt-0.5 truncate">
                  {savedCustomAddress || envPublicAddress}
                </div>
              </div>
              <TactileButton
                type="button"
                className={`btn btn-xs btn-secondary btn-copy-ip ${
                  copiedKey === 'custom' ? 'is-copied' : ''
                }`}
                onClick={() =>
                  void copyText(
                    'custom',
                    savedCustomAddress || envPublicAddress,
                    'คัดลอก IP กำหนดเองแล้ว',
                  )
                }
              >
                {copiedKey === 'custom' ? (
                  <Icons.Check size={13} />
                ) : (
                  <Icons.Copy size={13} />
                )}
                <span>{copiedKey === 'custom' ? 'ก๊อปแล้ว' : 'คัดลอก'}</span>
              </TactileButton>
            </div>
          ) : null}
        </div>

        {/* Invite Preview + Copy Actions */}
        <div className="space-y-2 pt-1">
          <div className="text-xs text-slate-400">ตัวอย่างข้อความชวนเพื่อนเข้าเล่น</div>
          <pre className="p-3 rounded-lg border border-slate-800 bg-[#0d1218] text-xs text-slate-200 whitespace-pre-wrap font-sans m-0">
            {inviteText}
          </pre>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() =>
                void copyText(
                  'primary',
                  primaryAddress,
                  `คัดลอก IP หลัก (${primaryAddress}) แล้ว`,
                )
              }
            >
              {copiedKey === 'primary' ? (
                <Icons.Check size={14} />
              ) : (
                <Icons.Copy size={14} />
              )}
              <span>
                {copiedKey === 'primary' ? 'คัดลอก IP แล้ว' : 'คัดลอก IP หลัก'}
              </span>
            </TactileButton>

            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                void copyText(
                  'invite',
                  inviteText,
                  'คัดลอกข้อความชวนเพื่อนเรียบร้อย',
                )
              }
            >
              {copiedKey === 'invite' ? (
                <Icons.Check size={14} />
              ) : (
                <Icons.Send size={14} />
              )}
              <span>
                {copiedKey === 'invite'
                  ? 'คัดลอกคำชวนแล้ว'
                  : 'คัดลอกข้อความชวนเพื่อน'}
              </span>
            </TactileButton>

            {clientModCount && clientModCount > 0 ? (
              <TactileButton
                type="button"
                className="btn btn-sm btn-secondary"
                pending={exportBusy}
                onClick={() => void handleQuickDownloadPack()}
              >
                <Icons.Download size={14} />
                <span>โหลด .mrpack ({clientModCount})</span>
              </TactileButton>
            ) : null}
          </div>
        </div>
      </section>

      {/* Card 2: Custom Public Address & Welcome Note Settings */}
      <section className="panel space-y-3.5">
        <div>
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Edit size={16} className="text-emerald-400" />
            <span>2. ตั้งค่า IP กำหนดเอง &amp; ข้อความต้อนรับ</span>
          </h2>
          <p className="text-xs text-slate-400 m-0 mt-1">
            หากต้องการส่งโดเมน/IP เฉพาะให้ผู้เล่นแทนค่าอัตโนมัติ (Radmin VPN / LAN)
            สามารถกรอกทับได้ที่นี่ (เว้นว่างเพื่อใช้ IP อัตโนมัติ)
          </p>
        </div>

        <form onSubmit={(e) => void handleSaveShare(e)} className="space-y-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              IP กำหนดเอง (Public Address)
            </label>
            <input
              type="text"
              disabled={!canManageServers}
              value={publicAddress}
              onChange={(e) => setPublicAddress(e.target.value)}
              placeholder={
                status?.radminAddress ||
                status?.lanAddress ||
                'เช่น 26.88.12.5:25565 หรือ play.example.com'
              }
              className="field-input w-full text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              ข้อความต้อนรับ / คำแนะนำผู้เล่น (Welcome Note)
            </label>
            <textarea
              rows={3}
              disabled={!canManageServers}
              value={welcomeNote}
              onChange={(e) => setWelcomeNote(e.target.value)}
              placeholder="เช่น เปิดเล่นทุกวัน 19:00-24:00 น. เข้าวง Radmin ชื่อ MyMC ก่อนเข้าเกม"
              className="field-input w-full text-xs"
            />
          </div>

          {canManageServers ? (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-400">
                ใช้สำหรับสร้างการ์ดชวนเพื่อนและส่งขึ้น Discord Webhook
              </span>
              <TactileButton
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={savingShare}
              >
                <Icons.Check size={14} />
                <span>{savingShare ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่า'}</span>
              </TactileButton>
            </div>
          ) : (
            <div className="text-xs text-slate-400 bg-slate-900/50 border border-slate-800 rounded-lg px-3 py-2">
              เฉพาะ Owner หรือ Admin เท่านั้นที่แก้ไขการตั้งค่าส่วนนี้ได้
            </div>
          )}
        </form>
      </section>
    </div>
  );
}
