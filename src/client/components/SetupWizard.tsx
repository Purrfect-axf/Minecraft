import React, { useState } from 'react';
import type {
  AuthUser,
  DashboardPermissions,
  SetupCompleteResponse,
  SetupStatus,
} from '../../shared/types.ts';
import { apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { FolderPickerModal } from './FolderPickerModal.tsx';
import { TactileButton } from './UiPrimitives.tsx';

export interface SetupCompletedPayload {
  user: AuthUser;
  permissions: DashboardPermissions;
}

export function SetupWizard({
  status,
  onCompleted,
  onToast,
}: {
  status: SetupStatus;
  onCompleted: (payload: SetupCompletedPayload) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [nodeName, setNodeName] = useState(status.defaultNodeName || 'mc-node');
  const [ownerUsername, setOwnerUsername] = useState(
    status.defaultOwnerUsername || 'owner',
  );
  const [serversPath, setServersPath] = useState(
    status.defaultServersPath || '.\\servers',
  );
  const [enableRemoteOwner, setEnableRemoteOwner] = useState(true);
  const [inviteCode, setInviteCode] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SetupCompleteResponse | null>(null);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const detectedInvite = status.detectedInvite;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const cleanOwner = ownerUsername.trim();
    if (cleanOwner && !/^[a-zA-Z0-9._-]{2,32}$/.test(cleanOwner)) {
      setError(
        'ชื่อผู้ดูแลต้องยาว 2–32 ตัวอักษร และใช้ได้เฉพาะ a-z, A-Z, 0-9, ., _, -',
      );
      return;
    }
    if (!nodeName.trim()) {
      setError('กรุณาระบุชื่อเครื่อง');
      return;
    }
    if (password.length < 6) {
      setError('รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (password !== confirmPassword) {
      setError('รหัสผ่านทั้งสองช่องไม่ตรงกัน');
      return;
    }
    if (!serversPath.trim()) {
      setError('กรุณาระบุโฟลเดอร์เก็บเซิร์ฟเวอร์');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiPost<
        { success: boolean } & SetupCompleteResponse
      >(
        '/api/setup/complete',
        {
          password,
          ownerUsername: cleanOwner || 'owner',
          nodeName: nodeName.trim(),
          serversPath: serversPath.trim(),
          enableRemoteOwner,
          inviteCode: inviteCode.trim() || undefined,
        },
        { skipAuthPrompt: true },
      );
      setResult(res);
      setPassword('');
      setConfirmPassword('');
      onToast('success', 'ตั้งค่าเริ่มต้นสำเร็จแล้ว');
    } catch (err) {
      setError((err as Error).message || 'ไม่สามารถบันทึกการตั้งค่าเริ่มต้นได้');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPairingCode = async () => {
    if (!result?.pairingCode) return;
    try {
      await navigator.clipboard.writeText(result.pairingCode);
      onToast('success', 'คัดลอกโค้ดเชื่อมต่อ (Pairing Code) แล้ว');
    } catch {
      onToast('error', 'ไม่สามารถคัดลอกลง Clipboard ได้');
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
      <div
        className="modal-box w-full max-w-xl p-6 space-y-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-wizard-title"
      >
        <div className="flex items-center gap-3">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center border shrink-0"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'rgba(59, 130, 246, 0.35)',
              color: 'var(--accent-focus)',
            }}
          >
            <Icons.Sparkles size={21} />
          </div>
          <div>
            <h1 id="setup-wizard-title" className="text-lg font-semibold m-0">
              ตั้งค่าเริ่มต้น
            </h1>
            <p className="text-xs text-slate-400 m-0">
              {result
                ? 'พร้อมใช้งานแล้ว'
                : `IP: ${status.detectedHostIp}:${status.port}`}
            </p>
          </div>
        </div>

        {!result ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {detectedInvite ? (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3.5 space-y-1">
                <div className="text-xs sm:text-sm font-medium text-emerald-200 flex items-center gap-2">
                  <Icons.Check size={16} className="text-emerald-400 shrink-0" />
                  <span>
                    ตรวจพบไฟล์เชิญจาก{' '}
                    <strong>{detectedInvite.ownerName}</strong> —
                    ตั้งค่าเสร็จแล้วเครื่องจะเชื่อมต่อให้อัตโนมัติ
                  </span>
                </div>
                <div className="text-[11px] font-mono text-emerald-300/80 pl-6 break-all">
                  เครื่องหลัก: {detectedInvite.ownerUrl}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="setup-nodename-input"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  ชื่อเครื่อง
                </label>
                <input
                  id="setup-nodename-input"
                  type="text"
                  className="input"
                  value={nodeName}
                  onChange={(e) => setNodeName(e.target.value)}
                  placeholder="เช่น PC-บ้าน"
                  maxLength={60}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="setup-owner-username-input"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  ชื่อผู้ดูแล
                </label>
                <input
                  id="setup-owner-username-input"
                  type="text"
                  className="input"
                  value={ownerUsername}
                  onChange={(e) => setOwnerUsername(e.target.value)}
                  placeholder="owner หรือชื่อตัวเอง"
                  maxLength={32}
                  autoComplete="username"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="setup-password-input"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  รหัสผ่าน (6+ ตัว)
                </label>
                <div className="relative flex items-center">
                  <input
                    id="setup-password-input"
                    type={showPassword ? 'text' : 'password'}
                    className="input pr-10"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="ตั้งรหัสผ่านผู้ดูแล"
                    autoComplete="new-password"
                    autoFocus
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-1.5 p-1.5 text-slate-400 hover:text-slate-200 cursor-pointer"
                    aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  >
                    {showPassword ? (
                      <Icons.EyeOff size={15} />
                    ) : (
                      <Icons.Eye size={15} />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="setup-confirm-password-input"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  ยืนยันรหัสผ่าน
                </label>
                <input
                  id="setup-confirm-password-input"
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="กรอกรหัสผ่านอีกครั้ง"
                  autoComplete="new-password"
                  required
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="setup-serverspath-input"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                โฟลเดอร์เซิร์ฟเวอร์
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="setup-serverspath-input"
                  type="text"
                  className="input font-mono text-xs flex-1 min-w-0"
                  value={serversPath}
                  onChange={(e) => setServersPath(e.target.value)}
                  placeholder=".\servers"
                  required
                />
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm shrink-0"
                  onClick={() => setFolderPickerOpen(true)}
                >
                  <Icons.Folder size={14} />
                  <span>เลือกโฟลเดอร์</span>
                </TactileButton>
              </div>
            </div>

            <label className="flex items-center gap-2.5 rounded-xl border border-slate-700/70 bg-slate-900/40 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={enableRemoteOwner}
                onChange={(e) => setEnableRemoteOwner(e.target.checked)}
                className="rounded border-slate-600"
              />
              <span className="text-xs font-medium text-slate-200">
                รับการเชื่อมจากเครื่องหลัก (LAN / Radmin)
              </span>
            </label>

            {enableRemoteOwner ? (
              <details className="rounded-xl border border-slate-700/60 bg-slate-900/30 px-3.5 py-2.5">
                <summary className="text-xs text-slate-300 cursor-pointer select-none font-medium">
                  มีโค้ดเชิญ MCINVITE?
                </summary>
                <div className="mt-2.5 space-y-1.5">
                  <input
                    id="setup-invite-code-input"
                    type="text"
                    className="input font-mono text-xs"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder={
                      detectedInvite
                        ? 'MCINVITE:v1:... (หรือใช้ owner-invite.json)'
                        : 'วางโค้ด MCINVITE:v1:...'
                    }
                  />
                </div>
              </details>
            ) : null}

            {error ? (
              <div
                role="alert"
                className="rounded-lg px-3 py-2.5 text-sm border"
                style={{
                  backgroundColor: 'var(--status-crashed-bg)',
                  borderColor: 'var(--status-crashed-border)',
                  color: '#fca5a5',
                }}
              >
                {error}
              </div>
            ) : null}

            <TactileButton
              type="submit"
              className="btn btn-primary w-full"
              pending={submitting}
              pendingText="กำลังบันทึกและเชื่อมต่อ..."
            >
              <Icons.Play size={14} />
              <span>เริ่มต้นใช้งาน</span>
            </TactileButton>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-700/70 bg-slate-900/40 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">ชื่อผู้ดูแล:</span>
                <span className="font-medium text-slate-100">
                  {result.user.username}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">ชื่อเครื่อง:</span>
                <span className="font-medium text-slate-100">{result.nodeName}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">โฟลเดอร์เซิร์ฟเวอร์:</span>
                <span className="font-mono text-slate-200 truncate max-w-[320px]">
                  {result.serversPath}
                </span>
              </div>
            </div>

            {result.autoRegister.attempted ? (
              result.autoRegister.registered ? (
                <div className="rounded-xl border border-emerald-500/45 bg-emerald-950/25 p-4 space-y-1">
                  <div className="text-sm font-semibold text-emerald-200 flex items-center gap-2">
                    <Icons.Check size={16} className="text-emerald-400 shrink-0" />
                    <span>
                      เชื่อมต่อกับเครื่องหลัก &quot;
                      {result.autoRegister.ownerName || 'Owner'}&quot; สำเร็จทันที!
                    </span>
                  </div>
                  <p className="text-xs text-emerald-200/80 m-0 pl-6">
                    เครื่องของคุณปรากฏบนหน้า Owner แล้ว ไม่ต้องคัดลอก Token หรือกรอก IP ซ้ำ
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-500/45 bg-amber-950/25 p-4 space-y-1.5">
                  <div className="text-sm font-semibold text-amber-200 flex items-center gap-2">
                    <Icons.Clock size={16} className="text-amber-300 shrink-0" />
                    <span>
                      รอเครื่องหลัก &quot;
                      {result.autoRegister.ownerName || result.autoRegister.ownerUrl}
                      &quot; ออนไลน์
                    </span>
                  </div>
                  <p className="text-xs text-amber-100/85 m-0 pl-6">
                    ระบบจะลองเชื่อมต่อให้อัตโนมัติในพื้นหลังทุก 15 วินาทีทันทีที่ Owner เปิดแดชบอร์ด
                    {result.autoRegister.error
                      ? ` (${result.autoRegister.error})`
                      : ''}
                  </p>
                </div>
              )
            ) : result.pairingCode ? (
              <div className="rounded-xl border border-blue-500/40 bg-blue-950/20 p-4 space-y-2.5">
                <div className="text-xs sm:text-sm font-medium text-blue-200">
                  Pairing Code สำหรับเครื่องหลัก
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={result.pairingCode}
                    aria-label="Pairing Code"
                    className="field-input flex-1 min-w-[200px] font-mono text-xs"
                  />
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => void handleCopyPairingCode()}
                  >
                    <Icons.Copy size={14} />
                    <span>คัดลอกโค้ด</span>
                  </TactileButton>
                </div>
              </div>
            ) : null}

            <TactileButton
              type="button"
              className="btn btn-primary w-full"
              onClick={() =>
                onCompleted({
                  user: result.user,
                  permissions: result.permissions,
                })
              }
            >
              <Icons.Check size={15} />
              <span>เข้าสู่แดชบอร์ด</span>
            </TactileButton>
          </div>
        )}
      </div>

      <FolderPickerModal
        open={folderPickerOpen}
        scope="setup"
        mode="folder"
        title="เลือกโฟลเดอร์เก็บเซิร์ฟเวอร์"
        description="เลือกโฟลเดอร์ที่จะใช้เก็บเซิร์ฟเวอร์ Minecraft บนเครื่องนี้"
        initialPath={serversPath}
        onSelect={(picked) => setServersPath(picked)}
        onClose={() => setFolderPickerOpen(false)}
      />
    </div>
  );
}
