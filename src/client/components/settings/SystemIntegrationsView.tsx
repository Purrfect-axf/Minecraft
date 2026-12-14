import React, { useEffect, useState } from 'react';
import type {
  IntegrationTestResult,
  SystemIntegrationProvider,
  SystemSettingsInfo,
} from '../../../shared/types.ts';
import { apiGet, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

export function SystemIntegrationsView({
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

  const [curseforgeInput, setCurseforgeInput] = useState('');
  const [showCurseforgeKey, setShowCurseforgeKey] = useState(false);

  const [modrinthInput, setModrinthInput] = useState('');
  const [showModrinthToken, setShowModrinthToken] = useState(false);

  const [webhookInput, setWebhookInput] = useState('');
  const [sendDiscordTestMsg, setSendDiscordTestMsg] = useState(false);

  const [savingProvider, setSavingProvider] =
    useState<SystemIntegrationProvider | null>(null);
  const [clearingProvider, setClearingProvider] =
    useState<SystemIntegrationProvider | null>(null);
  const [testingProvider, setTestingProvider] =
    useState<SystemIntegrationProvider | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<SystemIntegrationProvider, IntegrationTestResult>>
  >({});

  const loadSettings = async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ settings: SystemSettingsInfo }>(
        '/api/system/settings',
      );
      setSettings(res.settings);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const handleSave = async (provider: SystemIntegrationProvider) => {
    const rawValue =
      provider === 'curseforge'
        ? curseforgeInput.trim()
        : provider === 'modrinth'
          ? modrinthInput.trim()
          : webhookInput.trim();

    if (!rawValue) {
      onToast('warning', 'กรุณากรอกค่าใหม่ก่อนกดบันทึก');
      return;
    }

    const payload: Record<string, string> =
      provider === 'curseforge'
        ? { curseforgeApiKey: rawValue }
        : provider === 'modrinth'
          ? { modrinthApiToken: rawValue }
          : { discordWebhookUrl: rawValue };

    const label =
      provider === 'curseforge'
        ? 'CurseForge API Key'
        : provider === 'modrinth'
          ? 'Modrinth API Token'
          : 'Discord Webhook URL';

    setSavingProvider(provider);
    try {
      const res = await apiPut<{ settings: SystemSettingsInfo }>(
        '/api/system/settings',
        payload,
      );
      setSettings(res.settings);
      if (provider === 'curseforge') setCurseforgeInput('');
      else if (provider === 'modrinth') setModrinthInput('');
      else setWebhookInput('');
      onToast('success', `บันทึก ${label} ลงไฟล์ .env เรียบร้อยแล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingProvider(null);
    }
  };

  const handleClear = async (provider: SystemIntegrationProvider) => {
    const label =
      provider === 'curseforge'
        ? 'CurseForge API Key'
        : provider === 'modrinth'
          ? 'Modrinth API Token'
          : 'Discord Webhook URL';

    const ok = await onConfirm({
      title: `ล้างค่า ${label}?`,
      description: `ต้องการลบ ${label} ที่บันทึกไว้ออกจากเครื่องนี้ใช่หรือไม่?`,
      confirmLabel: 'ล้างค่า',
      variant: 'warning',
    });
    if (!ok.confirmed) return;

    const payload: Record<string, string> =
      provider === 'curseforge'
        ? { curseforgeApiKey: '' }
        : provider === 'modrinth'
          ? { modrinthApiToken: '' }
          : { discordWebhookUrl: '' };

    setClearingProvider(provider);
    try {
      const res = await apiPut<{ settings: SystemSettingsInfo }>(
        '/api/system/settings',
        payload,
      );
      setSettings(res.settings);
      if (provider === 'curseforge') setCurseforgeInput('');
      else if (provider === 'modrinth') setModrinthInput('');
      else setWebhookInput('');
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
      onToast('info', `ล้างค่า ${label} แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setClearingProvider(null);
    }
  };

  const handleTest = async (provider: SystemIntegrationProvider) => {
    const draftValue =
      provider === 'curseforge'
        ? curseforgeInput.trim()
        : provider === 'modrinth'
          ? modrinthInput.trim()
          : webhookInput.trim();

    setTestingProvider(provider);
    try {
      const body: Record<string, unknown> = { provider };
      if (draftValue) {
        body.value = draftValue;
      }
      if (provider === 'discord' && sendDiscordTestMsg) {
        body.sendTestMessage = true;
      }

      const res = await apiPost<{ result: IntegrationTestResult }>(
        '/api/system/integrations/test',
        body,
      );
      setTestResults((prev) => ({ ...prev, [provider]: res.result }));
      onToast(res.result.ok ? 'success' : 'error', res.result.message);
    } catch (err) {
      const msg = (err as Error).message;
      setTestResults((prev) => ({
        ...prev,
        [provider]: {
          ok: false,
          provider,
          message: msg,
          detail: null,
          httpStatus: null,
        },
      }));
      onToast('error', msg);
    } finally {
      setTestingProvider(null);
    }
  };

  const renderTestBanner = (provider: SystemIntegrationProvider) => {
    const res = testResults[provider];
    if (!res) return null;
    return (
      <div
        className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
          res.ok
            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
            : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
        }`}
      >
        {res.ok ? (
          <Icons.Check size={14} className="text-emerald-300 shrink-0 mt-0.5" />
        ) : (
          <Icons.AlertTriangle
            size={14}
            className="text-rose-300 shrink-0 mt-0.5"
          />
        )}
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium break-words">{res.message}</div>
          {res.detail ? (
            <div className="text-[11px] opacity-85 break-words">{res.detail}</div>
          ) : null}
        </div>
      </div>
    );
  };

  const isBusy = (provider: SystemIntegrationProvider) =>
    savingProvider === provider ||
    clearingProvider === provider ||
    testingProvider === provider;

  return (
    <div className="space-y-4">
      {activeNodeId !== 'local' ? (
        <div className="panel border-amber-500/40 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2 text-xs sm:text-sm text-amber-200">
            <Icons.Globe size={16} className="text-amber-300 shrink-0" />
            <span>
              หน้านี้ตั้งค่า API ให้ <strong>เครื่องนี้</strong>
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

      <section className="panel space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold m-0 flex items-center gap-2">
            <Icons.Key size={17} className="text-emerald-400" />
            <span>API & การเชื่อมต่อภายนอก</span>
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
        <p className="text-xs text-[var(--text-secondary)] m-0">
          จัดการ API Key และ Webhook ของเครื่องนี้ (บันทึกลงไฟล์ <code>.env</code>{' '}
          และมีผลทันที สามารถกดทดสอบคีย์ก่อนบันทึกได้)
        </p>
      </section>

      {/* CurseForge API Key */}
      <section className="panel space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold m-0 text-[var(--text-primary)]">
                CurseForge API Key
              </h3>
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
            <p className="text-[var(--text-secondary)] m-0">
              ใช้ค้นหาและดาวน์โหลด Mod / Modpack จาก CurseForge (ต้องเป็น Core API
              Key ขึ้นต้นด้วย <code>$2a$10$</code>)
            </p>
          </div>
          <a
            href="https://console.curseforge.com/#/api-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-xs btn-secondary shrink-0 inline-flex items-center gap-1"
          >
            <span>ขอ API Key</span>
            <Icons.ExternalLink size={12} />
          </a>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <input
            type={showCurseforgeKey ? 'text' : 'password'}
            value={curseforgeInput}
            onChange={(e) => setCurseforgeInput(e.target.value)}
            placeholder={
              settings?.curseforgeApiKeyConfigured
                ? 'วาง Core API Key ใหม่เพื่อเปลี่ยนค่าเดิม'
                : 'วาง CurseForge Core API Key ($2a$10$...)'
            }
            className="field-input flex-1 min-w-0 font-mono text-xs"
            autoComplete="off"
          />
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary shrink-0"
            aria-label="แสดงหรือซ่อน CurseForge API Key"
            onClick={() => setShowCurseforgeKey((v) => !v)}
          >
            {showCurseforgeKey ? (
              <Icons.EyeOff size={14} />
            ) : (
              <Icons.Eye size={14} />
            )}
          </TactileButton>
        </div>

        {renderTestBanner('curseforge')}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              pending={testingProvider === 'curseforge'}
              pendingText="กำลังทดสอบ..."
              disabled={
                loading ||
                isBusy('curseforge') ||
                (!curseforgeInput.trim() && !settings?.curseforgeApiKeyConfigured)
              }
              onClick={() => void handleTest('curseforge')}
            >
              <Icons.Zap size={13} />
              <span>
                {curseforgeInput.trim() ? 'ทดสอบคีย์ที่พิมพ์' : 'ทดสอบคีย์ที่บันทึกไว้'}
              </span>
            </TactileButton>
            {settings?.curseforgeApiKeyConfigured ? (
              <TactileButton
                type="button"
                className="btn btn-xs btn-danger"
                pending={clearingProvider === 'curseforge'}
                pendingText="กำลังล้าง..."
                disabled={loading || isBusy('curseforge')}
                onClick={() => void handleClear('curseforge')}
              >
                <Icons.Trash size={13} />
                <span>ล้างค่า</span>
              </TactileButton>
            ) : null}
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-primary"
            pending={savingProvider === 'curseforge'}
            pendingText="กำลังบันทึก..."
            disabled={loading || isBusy('curseforge') || !curseforgeInput.trim()}
            onClick={() => void handleSave('curseforge')}
          >
            <Icons.Check size={14} />
            <span>บันทึก</span>
          </TactileButton>
        </div>
      </section>

      {/* Modrinth API Token */}
      <section className="panel space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold m-0 text-[var(--text-primary)]">
                Modrinth API Token
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                  settings?.modrinthApiTokenConfigured
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-slate-800 text-slate-300 border-[var(--border-default)]'
                }`}
              >
                {settings?.modrinthApiTokenConfigured
                  ? 'ตั้งแล้ว'
                  : 'ใช้แบบสาธารณะ (ไม่บังคับ)'}
              </span>
            </div>
            <p className="text-[var(--text-secondary)] m-0">
              เว้นว่างได้ — ระบบใช้ Public API ของ Modrinth ได้อยู่แล้ว การใส่
              Personal Access Token (<code>mrp_...</code>)
              ใช้ระบุตัวตนกับ API (แนะนำเปิดสิทธิ์ <code>USER_READ</code>{' '}
              เพื่อให้กดทดสอบบัญชีได้)
            </p>
          </div>
          <a
            href="https://modrinth.com/settings/pats"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-xs btn-secondary shrink-0 inline-flex items-center gap-1"
          >
            <span>สร้าง Token</span>
            <Icons.ExternalLink size={12} />
          </a>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <input
            type={showModrinthToken ? 'text' : 'password'}
            value={modrinthInput}
            onChange={(e) => setModrinthInput(e.target.value)}
            placeholder={
              settings?.modrinthApiTokenConfigured
                ? 'วาง Modrinth Token ใหม่เพื่อเปลี่ยนค่าเดิม'
                : 'วาง Modrinth Personal Access Token (mrp_...)'
            }
            className="field-input flex-1 min-w-0 font-mono text-xs"
            autoComplete="off"
          />
          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary shrink-0"
            aria-label="แสดงหรือซ่อน Modrinth API Token"
            onClick={() => setShowModrinthToken((v) => !v)}
          >
            {showModrinthToken ? (
              <Icons.EyeOff size={14} />
            ) : (
              <Icons.Eye size={14} />
            )}
          </TactileButton>
        </div>

        {renderTestBanner('modrinth')}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              pending={testingProvider === 'modrinth'}
              pendingText="กำลังทดสอบ..."
              disabled={
                loading ||
                isBusy('modrinth') ||
                (!modrinthInput.trim() && !settings?.modrinthApiTokenConfigured)
              }
              onClick={() => void handleTest('modrinth')}
            >
              <Icons.Zap size={13} />
              <span>
                {modrinthInput.trim()
                  ? 'ทดสอบ Token ที่พิมพ์'
                  : 'ทดสอบ Token ที่บันทึกไว้'}
              </span>
            </TactileButton>
            {settings?.modrinthApiTokenConfigured ? (
              <TactileButton
                type="button"
                className="btn btn-xs btn-danger"
                pending={clearingProvider === 'modrinth'}
                pendingText="กำลังล้าง..."
                disabled={loading || isBusy('modrinth')}
                onClick={() => void handleClear('modrinth')}
              >
                <Icons.Trash size={13} />
                <span>ล้างค่า</span>
              </TactileButton>
            ) : null}
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-primary"
            pending={savingProvider === 'modrinth'}
            pendingText="กำลังบันทึก..."
            disabled={loading || isBusy('modrinth') || !modrinthInput.trim()}
            onClick={() => void handleSave('modrinth')}
          >
            <Icons.Check size={14} />
            <span>บันทึก</span>
          </TactileButton>
        </div>
      </section>

      {/* Discord Webhook */}
      <section className="panel space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold m-0 text-[var(--text-primary)]">
                Discord Webhook
              </h3>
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
            <p className="text-[var(--text-secondary)] m-0">
              ส่งแจ้งเตือนสถานะเซิร์ฟเวอร์เข้าห้อง Discord อัตโนมัติ (สร้างได้ใน
              Discord: Server Settings → Integrations → Webhooks)
            </p>
            {settings?.discordWebhookPreview ? (
              <div className="font-mono text-[11px] text-slate-400 truncate pt-0.5">
                ค่าปัจจุบัน: {settings.discordWebhookPreview}
              </div>
            ) : null}
          </div>
        </div>

        <input
          type="url"
          value={webhookInput}
          onChange={(e) => setWebhookInput(e.target.value)}
          placeholder="https://discord.com/api/webhooks/..."
          className="field-input w-full font-mono text-xs"
          autoComplete="off"
        />

        <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={sendDiscordTestMsg}
            onChange={(e) => setSendDiscordTestMsg(e.target.checked)}
            className="rounded border-slate-600"
          />
          <span>ส่งข้อความทดสอบเข้าห้อง Discord ด้วย (หากไม่ติ๊กจะตรวจเฉพาะสถานะ Webhook โดยไม่ส่งแชท)</span>
        </label>

        {renderTestBanner('discord')}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              pending={testingProvider === 'discord'}
              pendingText="กำลังทดสอบ..."
              disabled={
                loading ||
                isBusy('discord') ||
                (!webhookInput.trim() && !settings?.discordWebhookConfigured)
              }
              onClick={() => void handleTest('discord')}
            >
              <Icons.Zap size={13} />
              <span>
                {sendDiscordTestMsg
                  ? 'ส่งข้อความทดสอบ'
                  : webhookInput.trim()
                    ? 'ทดสอบ URL ที่พิมพ์'
                    : 'ทดสอบ Webhook ที่บันทึกไว้'}
              </span>
            </TactileButton>
            {settings?.discordWebhookConfigured ? (
              <TactileButton
                type="button"
                className="btn btn-xs btn-danger"
                pending={clearingProvider === 'discord'}
                pendingText="กำลังล้าง..."
                disabled={loading || isBusy('discord')}
                onClick={() => void handleClear('discord')}
              >
                <Icons.Trash size={13} />
                <span>ล้างค่า</span>
              </TactileButton>
            ) : null}
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-primary"
            pending={savingProvider === 'discord'}
            pendingText="กำลังบันทึก..."
            disabled={loading || isBusy('discord') || !webhookInput.trim()}
            onClick={() => void handleSave('discord')}
          >
            <Icons.Check size={14} />
            <span>บันทึก</span>
          </TactileButton>
        </div>
      </section>
    </div>
  );
}
