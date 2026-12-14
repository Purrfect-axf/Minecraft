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
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

export function NetworkShareView({
  serverName,
  canManageServers = true,
  onConfirm,
  onToast,
}: {
  serverName: string;
  canManageServers?: boolean;
  onConfirm?: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [status, setStatus] = useState<ServerNetworkStatus | null>(null);
  const [clientModCount, setClientModCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const [publicAddress, setPublicAddress] = useState('');
  const [welcomeNote, setWelcomeNote] = useState('');
  const [savingShare, setSavingShare] = useState(false);
  const [savingPublicJoin, setSavingPublicJoin] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<
    'radmin' | 'lan' | 'custom' | 'primary' | 'invite' | 'joinUrl' | null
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
    key: 'radmin' | 'lan' | 'custom' | 'primary' | 'invite' | 'joinUrl',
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

  const handleUpdatePublicJoin = async (
    patch: {
      publicJoinEnabled?: boolean;
      publicJoinAllowModpack?: boolean;
      regeneratePublicToken?: boolean;
    },
    successMsg: string,
  ) => {
    if (!canManageServers || savingPublicJoin) return;
    setSavingPublicJoin(true);
    try {
      const res = await apiPut<{ shareConfig: ServerNetworkStatus['shareConfig'] }>(
        `/api/servers/${encodeURIComponent(serverName)}/network/share-config`,
        patch,
      );
      setStatus((prev) =>
        prev ? { ...prev, shareConfig: res.shareConfig } : prev,
      );
      onToast('success', successMsg);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingPublicJoin(false);
    }
  };

  const handleRegenerateJoinToken = async () => {
    if (!canManageServers || savingPublicJoin) return;
    if (onConfirm) {
      const ok = await onConfirm({
        title: 'สร้างลิงก์ชวนเพื่อนใหม่',
        description:
          'ลิงก์ชวนเพื่อนอันเก่าจะใช้งานไม่ได้ทันที ต้องส่งลิงก์ใหม่ให้เพื่อนแทน ต้องการดำเนินการต่อหรือไม่?',
        confirmLabel: 'สร้างลิงก์ใหม่',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }
    await handleUpdatePublicJoin(
      { publicJoinEnabled: true, regeneratePublicToken: true },
      'สร้างลิงก์ชวนเพื่อนใหม่แล้ว',
    );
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
            <Icons.Globe size={17} className="text-blue-400" />
            <span>IP ชวนเพื่อน</span>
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
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)]">
            <span className="text-slate-400">สถานะพอร์ต TCP</span>
            <div className="flex items-center gap-2">
              <span className="mono font-bold text-slate-100">
                {status?.serverPort ?? 25565}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border ${
                  status?.portListening
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-slate-800 border-[var(--border-default)] text-slate-400'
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
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)]">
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
          <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)]">
            <div className="min-w-0">
              <div className="text-slate-400">LAN</div>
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
            <div className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-blue-500/35 bg-blue-950/20">
              <div className="min-w-0">
                <div className="text-blue-300">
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
          <div className="text-xs text-slate-400">ตัวอย่างคำชวน</div>
          <pre className="p-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] text-xs text-slate-200 whitespace-pre-wrap font-sans m-0">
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
                  `คัดลอก IP (${primaryAddress}) แล้ว`,
                )
              }
            >
              {copiedKey === 'primary' ? (
                <Icons.Check size={14} />
              ) : (
                <Icons.Copy size={14} />
              )}
              <span>
                {copiedKey === 'primary' ? 'คัดลอกแล้ว' : 'คัดลอก IP'}
              </span>
            </TactileButton>

            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                void copyText(
                  'invite',
                  inviteText,
                  'คัดลอกคำชวนแล้ว',
                )
              }
            >
              {copiedKey === 'invite' ? (
                <Icons.Check size={14} />
              ) : (
                <Icons.Send size={14} />
              )}
              <span>
                {copiedKey === 'invite' ? 'คัดลอกแล้ว' : 'คัดลอกคำชวน'}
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
        <h2 className="text-base font-semibold m-0 flex items-center gap-2">
          <Icons.Edit size={16} className="text-emerald-400" />
          <span>IP กำหนดเอง &amp; ข้อความต้อนรับ</span>
        </h2>

        <form onSubmit={(e) => void handleSaveShare(e)} className="space-y-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              IP กำหนดเอง (เว้นว่างได้)
            </label>
            <input
              type="text"
              disabled={!canManageServers}
              value={publicAddress}
              onChange={(e) => setPublicAddress(e.target.value)}
              placeholder={
                status?.radminAddress ||
                status?.lanAddress ||
                '26.88.12.5:25565'
              }
              className="field-input w-full text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              ข้อความต้อนรับ
            </label>
            <textarea
              rows={3}
              disabled={!canManageServers}
              value={welcomeNote}
              onChange={(e) => setWelcomeNote(e.target.value)}
              placeholder="เช่น เปิดเล่น 19:00-24:00"
              className="field-input w-full text-xs"
            />
          </div>

          {canManageServers ? (
            <div className="flex items-center justify-end gap-2 pt-1">
              <TactileButton
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={savingShare}
              >
                <Icons.Check size={14} />
                <span>{savingShare ? 'กำลังบันทึก...' : 'บันทึก'}</span>
              </TactileButton>
            </div>
          ) : (
            <div className="text-xs text-slate-400 bg-slate-900/50 border border-[var(--border-default)] rounded-lg px-3 py-2">
              เฉพาะ Owner/Admin แก้ไขได้
            </div>
          )}
        </form>
      </section>

      {/* Card 3: Public Join Page (No-Login) */}
      <section className="panel space-y-3.5 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold m-0 flex items-center gap-2">
              <Icons.Users size={17} className="text-blue-400" />
              <span>หน้าชวนเพื่อน (ไม่ต้องล็อกอิน)</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] m-0 mt-0.5">
              แชร์ลิงก์ให้เพื่อนดู IP สถานะเซิร์ฟ และโหลดม็อด (.mrpack) ได้โดยไม่ต้องเข้าสู่ระบบ
            </p>
          </div>

          <label className="content-toggle-wrap">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(status?.shareConfig.publicJoinEnabled)}
              aria-label="เปิดหรือปิดหน้าชวนเพื่อนสาธารณะ"
              disabled={!canManageServers || savingPublicJoin}
              onClick={() =>
                void handleUpdatePublicJoin(
                  { publicJoinEnabled: !status?.shareConfig.publicJoinEnabled },
                  !status?.shareConfig.publicJoinEnabled
                    ? 'เปิดหน้าชวนเพื่อนแล้ว'
                    : 'ปิดหน้าชวนเพื่อนแล้ว',
                )
              }
              className={`content-toggle ${
                status?.shareConfig.publicJoinEnabled ? 'is-on' : ''
              } ${savingPublicJoin ? 'is-pending' : ''}`}
            >
              <span className="content-toggle-thumb" />
            </button>
            <span className="text-xs font-medium text-slate-200">
              {status?.shareConfig.publicJoinEnabled ? 'เปิดใช้งาน' : 'ปิดอยู่'}
            </span>
          </label>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
          <input
            type="checkbox"
            disabled={!canManageServers || savingPublicJoin}
            checked={status?.shareConfig.publicJoinAllowModpack ?? true}
            onChange={(e) =>
              void handleUpdatePublicJoin(
                { publicJoinAllowModpack: e.target.checked },
                e.target.checked
                  ? 'อนุญาตให้เพื่อนโหลด .mrpack แล้ว'
                  : 'ปิดการโหลด .mrpack บนหน้าชวนเพื่อนแล้ว',
              )
            }
            className="rounded border-[var(--border-default)] accent-blue-500"
          />
          <span>อนุญาตโหลด .mrpack</span>
        </label>

        {status?.shareConfig.publicJoinEnabled && status.shareConfig.publicJoinToken ? (
          (() => {
            const extractHost = (addr?: string | null): string => {
              const raw = String(addr || '').trim();
              if (!raw) return '';
              try {
                const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
                return u.hostname;
              } catch {
                return raw.replace(/:\d+$/, '');
              }
            };
            const locHost = window.location.hostname.toLowerCase();
            const isLocalOrigin =
              locHost === '127.0.0.1' ||
              locHost === 'localhost' ||
              locHost === '::1' ||
              locHost === '[::1]';
            const reachableHost = isLocalOrigin
              ? extractHost(status.publicHostEnv) ||
                extractHost(status.radminAddress) ||
                extractHost(status.lanAddress) ||
                window.location.hostname
              : window.location.hostname;
            const hostPart = reachableHost.includes(':') && !reachableHost.startsWith('[')
              ? `[${reachableHost}]`
              : reachableHost;
            const portPart = window.location.port ? `:${window.location.port}` : '';
            const resolvedOrigin = `${window.location.protocol}//${hostPart}${portPart}`;
            const joinUrl = `${resolvedOrigin}/join/${status.shareConfig.publicJoinToken}`;
            const resolvedIsLocal =
              reachableHost === '127.0.0.1' ||
              reachableHost === 'localhost' ||
              reachableHost === '::1';
            return (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={joinUrl}
                    aria-label="ลิงก์หน้าชวนเพื่อน"
                    onClick={(e) => e.currentTarget.select()}
                    className="input mono text-xs flex-1"
                  />
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <TactileButton
                      type="button"
                      className={`btn btn-sm ${
                        copiedKey === 'joinUrl' ? 'btn-success' : 'btn-primary'
                      }`}
                      onClick={() =>
                        void copyText(
                          'joinUrl',
                          joinUrl,
                          'คัดลอกลิงก์ชวนเพื่อนแล้ว',
                        )
                      }
                    >
                      {copiedKey === 'joinUrl' ? (
                        <Icons.Check size={14} />
                      ) : (
                        <Icons.Copy size={14} />
                      )}
                      <span>
                        {copiedKey === 'joinUrl' ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
                      </span>
                    </TactileButton>

                    <a
                      href={joinUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-secondary no-underline"
                    >
                      <Icons.ExternalLink size={14} />
                      <span>เปิดดู</span>
                    </a>

                    {canManageServers ? (
                      <TactileButton
                        type="button"
                        className="btn btn-sm btn-warning"
                        disabled={savingPublicJoin}
                        onClick={() => void handleRegenerateJoinToken()}
                      >
                        <Icons.Refresh size={14} />
                        <span>สร้างลิงก์ใหม่</span>
                      </TactileButton>
                    ) : null}
                  </div>
                </div>
                {resolvedIsLocal ? (
                  <p className="text-[11px] text-amber-300 m-0">
                    คำเตือน: ลิงก์นี้ใช้ 127.0.0.1 เพื่อนเครื่องอื่นจะเปิดไม่ได้ กรุณาเปิด Radmin VPN หรือเชื่อม LAN แล้วรีเฟรช
                  </p>
                ) : isLocalOrigin ? (
                  <p className="text-[11px] text-slate-400 m-0">
                    ระบบใช้ที่อยู่เครือข่าย ({reachableHost}) แทน 127.0.0.1 อัตโนมัติเพื่อให้เพื่อนในวงเดียวกันเปิดได้ทันที
                  </p>
                ) : null}
              </div>
            );
          })()
        ) : (
          <div className="text-xs text-[var(--text-muted)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2.5">
            เปิดสวิตช์ด้านบนเพื่อสร้างลิงก์ชวนเพื่อนสำหรับเซิร์ฟเวอร์นี้
          </div>
        )}
      </section>
    </div>
  );
}
