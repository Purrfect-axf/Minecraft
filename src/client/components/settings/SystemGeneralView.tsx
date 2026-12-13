import React, { useEffect, useState } from 'react';
import type { SystemSettingsInfo } from '../../../shared/types.ts';
import { apiGet, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { FolderPickerModal } from '../FolderPickerModal.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

export function SystemGeneralView({
  activeNodeId,
  onSelectNode,
  onConfirm,
  onToast,
}: {
  activeNodeId: string;
  onSelectNode: (nodeId: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [settings, setSettings] = useState<SystemSettingsInfo | null>(null);
  const [loading, setLoading] = useState(false);

  const [nodeName, setNodeName] = useState('');
  const [serversPath, setServersPath] = useState('');
  const [maxUploadMb, setMaxUploadMb] = useState('500');
  const [webhookInput, setWebhookInput] = useState('');
  const [curseforgeInput, setCurseforgeInput] = useState('');
  const [showCurseforgeKey, setShowCurseforgeKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearingKey, setClearingKey] = useState<'webhook' | 'curseforge' | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const applyLoadedSettings = (info: SystemSettingsInfo) => {
    setSettings(info);
    setNodeName(info.nodeName || '');
    setServersPath(info.serversPath || '');
    setMaxUploadMb(String(info.maxUploadMb ?? 500));
  };

  const loadSettings = async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ settings: SystemSettingsInfo }>('/api/system/settings');
      applyLoadedSettings(res.settings);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;

    const cleanName = nodeName.trim();
    if (!cleanName || cleanName.length > 60) {
      onToast('error', 'ชื่อเครื่องต้องมีความยาว 1–60 ตัวอักษร');
      return;
    }
    const cleanPath = serversPath.trim();
    if (!cleanPath) {
      onToast('error', 'กรุณาระบุโฟลเดอร์เก็บเซิร์ฟเวอร์');
      return;
    }
    const uploadNum = Number(maxUploadMb);
    if (!Number.isFinite(uploadNum) || uploadNum < 10 || uploadNum > 4096) {
      onToast('error', 'ขนาดไฟล์อัปโหลดสูงสุดต้องอยู่ระหว่าง 10 ถึง 4096 MB');
      return;
    }

    const payload: Record<string, unknown> = {
      nodeName: cleanName,
      serversPath: cleanPath,
      maxUploadMb: Math.round(uploadNum),
    };
    if (webhookInput.trim()) {
      payload.discordWebhookUrl = webhookInput.trim();
    }
    if (curseforgeInput.trim()) {
      payload.curseforgeApiKey = curseforgeInput.trim();
    }

    setSaving(true);
    try {
      const res = await apiPut<{ settings: SystemSettingsInfo }>(
        '/api/system/settings',
        payload,
      );
      applyLoadedSettings(res.settings);
      setWebhookInput('');
      setCurseforgeInput('');
      onToast('success', 'บันทึกการตั้งค่าระบบลงไฟล์ .env เรียบร้อยแล้ว');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleClearSecret = async (target: 'webhook' | 'curseforge') => {
    const label =
      target === 'webhook' ? 'Discord Webhook URL' : 'CurseForge API Key';
    const ok = await onConfirm({
      title: `ล้างค่า ${label}?`,
      description: `ต้องการลบ ${label} ที่บันทึกไว้ออกจากเครื่องนี้ใช่หรือไม่?`,
      confirmLabel: 'ล้างค่า',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    setClearingKey(target);
    try {
      const payload =
        target === 'webhook'
          ? { discordWebhookUrl: '' }
          : { curseforgeApiKey: '' };
      const res = await apiPut<{ settings: SystemSettingsInfo }>(
        '/api/system/settings',
        payload,
      );
      applyLoadedSettings(res.settings);
      if (target === 'webhook') setWebhookInput('');
      else setCurseforgeInput('');
      onToast('info', `ล้างค่า ${label} แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setClearingKey(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');
    if (!currentPassword) {
      setPasswordError('กรุณากรอกรหัสผ่านปัจจุบัน');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('รหัสผ่านใหม่และช่องยืนยันไม่ตรงกัน');
      return;
    }

    setChangingPassword(true);
    try {
      await apiPost('/api/system/password', {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onToast('success', 'เปลี่ยนรหัสผ่าน Owner เรียบร้อยแล้ว (บันทึกลง .env แล้ว)');
    } catch (err) {
      const msg = (err as Error).message;
      setPasswordError(msg);
      onToast('error', msg);
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="space-y-4">
      {activeNodeId !== 'local' ? (
        <div className="panel border-amber-500/40 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2 text-xs sm:text-sm text-amber-200">
            <Icons.Globe size={16} className="text-amber-300 shrink-0" />
            <span>
              หน้านี้ตั้งค่าให้ <strong>เครื่องนี้</strong>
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

      {/* Machine Info Card */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Server size={17} className="text-blue-400" />
            <span>ข้อมูลเครื่องนี้</span>
          </h2>
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={loading}
            onClick={() => void loadSettings()}
          >
            <Icons.Refresh size={13} className={loading ? 'animate-spin' : ''} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        {loading && !settings ? (
          <div className="text-xs text-slate-400 py-2">กำลังโหลด...</div>
        ) : settings ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">Machine ID</div>
              <div className="font-mono text-slate-100 break-all">
                {settings.machineId}
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">Radmin VPN IP</div>
              <div className="font-mono text-slate-100">
                {settings.radminIp ? (
                  <span className="text-emerald-300">{settings.radminIp}</span>
                ) : (
                  <span className="text-slate-400">ไม่พบ</span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">LAN IP</div>
              <div className="font-mono text-slate-100 tabular-nums">
                {settings.lanIp}:{settings.port}
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">UDP Discovery</div>
              <div className="font-medium text-slate-100 tabular-nums">
                {settings.discoveryEnabled ? (
                  <span className="text-emerald-300">
                    เปิด (UDP {settings.discoveryPort})
                  </span>
                ) : (
                  <span className="text-slate-400">
                    ปิด (UDP {settings.discoveryPort})
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">โหมด</div>
              <div className="font-medium text-slate-100">
                {settings.compiledBinary ? 'Standalone (.exe)' : 'Bun Source'}
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-2.5 space-y-0.5">
              <div className="text-slate-400">Host</div>
              <div className="font-mono text-slate-200">{settings.host}</div>
            </div>
          </div>
        ) : null}
      </section>

      {/* General Settings Form */}
      <section className="panel space-y-4">
        <h2 className="text-base font-semibold m-0 flex items-center gap-2">
          <Icons.SlidersHorizontal size={17} className="text-emerald-400" />
          <span>ตั้งค่าเครื่องนี้</span>
        </h2>

        <form onSubmit={(e) => void handleSaveGeneral(e)} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-slate-300 font-medium mb-1">
                ชื่อเครื่อง
              </label>
              <input
                type="text"
                required
                maxLength={60}
                value={nodeName}
                onChange={(e) => setNodeName(e.target.value)}
                placeholder="เช่น PC-บ้าน"
                className="field-input w-full"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-medium mb-1">
                อัปโหลดสูงสุด (MB)
              </label>
              <input
                type="number"
                required
                min={10}
                max={4096}
                value={maxUploadMb}
                onChange={(e) => setMaxUploadMb(e.target.value)}
                className="field-input w-full tabular-nums"
              />
            </div>
          </div>

          <div className="text-xs">
            <label className="block text-slate-300 font-medium mb-1">
              โฟลเดอร์เซิร์ฟเวอร์
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                required
                value={serversPath}
                onChange={(e) => setServersPath(e.target.value)}
                placeholder="C:\MinecraftServers"
                className="field-input flex-1 min-w-0 font-mono"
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
            <span className="text-[11px] text-amber-300/90 mt-1 block">
              * ปิดเซิร์ฟทั้งหมดก่อนย้ายโฟลเดอร์
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-700/70 bg-slate-900/35 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-200">
                  Discord Webhook <span className="text-[11px] font-normal text-slate-400">(เว้นว่างได้)</span>
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                    settings?.discordWebhookConfigured
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-slate-800 text-slate-400 border-[var(--border-default)]'
                  }`}
                >
                  {settings?.discordWebhookConfigured ? 'ตั้งแล้ว' : 'ยังไม่ตั้ง'}
                </span>
              </div>
              {settings?.discordWebhookPreview ? (
                <div className="font-mono text-[11px] text-slate-400 truncate">
                  {settings.discordWebhookPreview}
                </div>
              ) : null}
              <div className="flex items-center gap-1.5">
                <input
                  type="url"
                  value={webhookInput}
                  onChange={(e) => setWebhookInput(e.target.value)}
                  placeholder="วาง URL ใหม่"
                  className="field-input w-full font-mono text-xs"
                />
                {settings?.discordWebhookConfigured ? (
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-danger shrink-0"
                    disabled={clearingKey === 'webhook' || saving}
                    onClick={() => void handleClearSecret('webhook')}
                  >
                    ล้าง
                  </TactileButton>
                ) : null}
              </div>
            </div>

            <div className="rounded-xl border border-slate-700/70 bg-slate-900/35 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-200">
                  CurseForge Key <span className="text-[11px] font-normal text-slate-400">(เว้นว่างได้)</span>
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                    settings?.curseforgeApiKeyConfigured
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-slate-800 text-slate-400 border-[var(--border-default)]'
                  }`}
                >
                  {settings?.curseforgeApiKeyConfigured ? 'ตั้งแล้ว' : 'ยังไม่ตั้ง'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type={showCurseforgeKey ? 'text' : 'password'}
                  value={curseforgeInput}
                  onChange={(e) => setCurseforgeInput(e.target.value)}
                  placeholder="วาง API Key ใหม่"
                  className="field-input w-full font-mono text-xs"
                />
                <TactileButton
                  type="button"
                  className="btn btn-xs btn-secondary shrink-0"
                  aria-label="แสดงหรือซ่อน API Key"
                  onClick={() => setShowCurseforgeKey((v) => !v)}
                >
                  {showCurseforgeKey ? <Icons.EyeOff size={14} /> : <Icons.Eye size={14} />}
                </TactileButton>
                {settings?.curseforgeApiKeyConfigured ? (
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-danger shrink-0"
                    disabled={clearingKey === 'curseforge' || saving}
                    onClick={() => void handleClearSecret('curseforge')}
                  >
                    ล้าง
                  </TactileButton>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <TactileButton
              type="submit"
              className="btn btn-primary"
              pending={saving}
              pendingText="กำลังบันทึก..."
              disabled={loading || clearingKey !== null}
            >
              <Icons.Check size={16} />
              <span>บันทึก</span>
            </TactileButton>
          </div>
        </form>
      </section>

      {/* Owner Password Change Card */}
      <section className="panel space-y-4">
        <h2 className="text-base font-semibold m-0 flex items-center gap-2">
          <Icons.Lock size={17} className="text-amber-400" />
          <span>เปลี่ยนรหัสผ่าน Owner</span>
        </h2>

        <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-slate-300 font-medium mb-1">
                รหัสผ่านเดิม
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="รหัสผ่านเดิม"
                className="field-input w-full"
                autoComplete="current-password"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-medium mb-1">
                รหัสผ่านใหม่ (6+ ตัว)
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="รหัสผ่านใหม่"
                className="field-input w-full"
                autoComplete="new-password"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-medium mb-1">
                ยืนยันรหัสผ่าน
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="พิมพ์อีกครั้ง"
                className="field-input w-full"
                autoComplete="new-password"
              />
            </div>
          </div>

          {passwordError ? (
            <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {passwordError}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => setShowPasswords((v) => !v)}
            >
              {showPasswords ? <Icons.EyeOff size={14} /> : <Icons.Eye size={14} />}
              <span>{showPasswords ? 'ซ่อน' : 'แสดง'}</span>
            </TactileButton>

            <TactileButton
              type="submit"
              className="btn btn-warning"
              pending={changingPassword}
              pendingText="กำลังเปลี่ยน..."
            >
              <Icons.Key size={15} />
              <span>เปลี่ยนรหัสผ่าน</span>
            </TactileButton>
          </div>
        </form>
      </section>

      <FolderPickerModal
        open={folderPickerOpen}
        scope="local"
        mode="folder"
        title="เลือกโฟลเดอร์เก็บเซิร์ฟเวอร์"
        description="เลือกโฟลเดอร์เก็บเซิร์ฟเวอร์ Minecraft ของเครื่องนี้"
        initialPath={serversPath}
        onSelect={(picked) => setServersPath(picked)}
        onClose={() => setFolderPickerOpen(false)}
      />
    </div>
  );
}
