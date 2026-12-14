import React, { useEffect, useRef, useState } from 'react';
import type {
  AuthUser,
  DashboardPermissions,
  JobProgress,
  ServerSummary,
} from '../../shared/types.ts';
import { apiPost, apiPut } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { JvmFlagsCard } from './JvmFlagsCard.tsx';
import { MotdAndIconCard } from './MotdAndIconCard.tsx';
import { TactileButton } from './UiPrimitives.tsx';
import { DiagnosticsAndTuningView } from './settings/DiagnosticsAndTuningView.tsx';
import { FullPropertiesView } from './settings/FullPropertiesView.tsx';
import { JavaRuntimeCard } from './settings/JavaRuntimeCard.tsx';
import { NetworkShareView } from './settings/NetworkShareView.tsx';

export type SettingsSubTab =
  | 'general'
  | 'properties'
  | 'diagnostics'
  | 'network';

export function SettingsTab({
  serverName,
  summary,
  activeJob = null,
  currentUser,
  permissions,
  requestedSubTab = null,
  onRequestedSubTabHandled,
  onServerRenamed,
  onServerDeleted,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  summary: ServerSummary | null;
  activeJob?: JobProgress | null;
  currentUser?: AuthUser | null;
  permissions?: DashboardPermissions;
  requestedSubTab?: SettingsSubTab | null;
  onRequestedSubTabHandled?: () => void;
  onServerRenamed: (oldName: string, newName: string) => void;
  onServerDeleted: (name: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const canManageServers = permissions ? permissions.canManageServers : true;

  const [subTab, setSubTab] = useState<SettingsSubTab>(() =>
    requestedSubTab || 'general',
  );
  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<SettingsSubTab, HTMLButtonElement | null>>({
    general: null,
    properties: null,
    diagnostics: null,
    network: null,
  });

  useEffect(() => {
    if (!requestedSubTab) return;
    setSubTab(requestedSubTab);
    onRequestedSubTabHandled?.();
  }, [requestedSubTab, onRequestedSubTabHandled]);

  const [quickSettings, setQuickSettings] = useState({
    gamemode: 'survival',
    difficulty: 'normal',
    'max-players': '20',
    'spawn-protection': '16',
    pvp: 'true',
    'online-mode': 'false',
    'allow-flight': 'false',
    'white-list': 'false',
  });
  const [savingQuick, setSavingQuick] = useState(false);
  const [autoStart, setAutoStart] = useState(Boolean(summary?.autoStart));
  const [savingAutoStart, setSavingAutoStart] = useState(false);

  useEffect(() => {
    setAutoStart(Boolean(summary?.autoStart));
  }, [serverName, summary?.autoStart]);

  useEffect(() => {
    if (!serverName) return;
    apiPost<{ settings: Record<string, string> }>(
      '/api/servers/quick-settings/get',
      { serverName },
    )
      .then((res) => {
        if (res.settings) {
          setQuickSettings((prev) => {
            const next = { ...prev };
            for (const [key, val] of Object.entries(res.settings)) {
              if (val !== undefined && val !== null && String(val).trim() !== '') {
                next[key as keyof typeof next] = String(val);
              }
            }
            return next;
          });
        }
      })
      .catch(() => {});
  }, [serverName]);

  useEffect(() => {
    const updateIndicator = () => {
      const bar = subTabsBarRef.current;
      const btn = subTabBtnRefs.current[subTab];
      if (!bar || !btn || bar.clientWidth === 0) return;
      const x = btn.offsetLeft;
      const scale = btn.offsetWidth / bar.clientWidth;
      bar.style.setProperty('--tab-x', `${x}px`);
      bar.style.setProperty('--tab-scale', String(scale));
    };

    updateIndicator();
    const raf = requestAnimationFrame(updateIndicator);
    const activeBtn = subTabBtnRefs.current[subTab];
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      activeBtn.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        inline: 'nearest',
        block: 'nearest',
      });
    }
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [subTab, serverName]);

  if (!serverName) return null;

  const handleSaveQuickSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingQuick(true);
    try {
      await apiPost('/api/servers/quick-settings/set', {
        serverName,
        settings: quickSettings,
      });
      onToast('success', 'บันทึกการตั้งค่า server.properties เรียบร้อย');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSavingQuick(false);
    }
  };

  const handleRenameServer = async () => {
    const res = await onConfirm({
      title: `เปลี่ยนชื่อเซิร์ฟเวอร์ "${serverName}"`,
      description: 'ระบบจะปิดเซิร์ฟเวอร์อัตโนมัติ (ถ้าเปิดอยู่) ก่อนเปลี่ยนชื่อโฟลเดอร์ ห้ามมีเว้นวรรค',
      confirmLabel: 'เปลี่ยนชื่อ',
      variant: 'warning',
      inputPrompt: {
        label: 'ชื่อเซิร์ฟเวอร์ใหม่ (ห้ามเว้นวรรค)',
        defaultValue: serverName,
        required: true,
      },
    });
    if (!res.confirmed || !res.value || res.value === serverName) return;
    try {
      const result = await apiPost<{ message: string }>('/api/servers/rename', {
        oldName: serverName,
        newName: res.value,
      });
      onToast('success', result.message);
      onServerRenamed(serverName, res.value);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleDeleteServer = async () => {
    const res = await onConfirm({
      title: `ลบเซิร์ฟเวอร์ "${serverName}" ถาวร`,
      description:
        'โลก แผนที่ ไฟล์ม็อด และ Backup ทั้งหมดของเซิร์ฟเวอร์นี้จะถูกลบถาวรและกู้คืนไม่ได้!',
      confirmLabel: 'ยืนยันการลบถาวร',
      variant: 'danger',
      requireExactMatch: {
        expected: serverName,
        label: `พิมพ์ "${serverName}" ให้ตรงทุกตัวอักษรเพื่อยืนยัน`,
        placeholder: serverName,
      },
    });
    if (!res.confirmed) return;
    try {
      const result = await apiPost<{ message: string }>('/api/servers/delete', {
        serverName,
      });
      onToast('success', result.message);
      onServerDeleted(serverName);
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const subTabs = [
    {
      id: 'general' as const,
      desktopLabel: 'ทั่วไป & เกมเพลย์',
      mobileLabel: 'ทั่วไป',
    },
    {
      id: 'network' as const,
      desktopLabel: 'เครือข่าย & ชวนเพื่อน',
      mobileLabel: 'เครือข่าย',
    },
    {
      id: 'properties' as const,
      desktopLabel: 'Properties',
      mobileLabel: 'Properties',
    },
    {
      id: 'diagnostics' as const,
      desktopLabel: 'ประสิทธิภาพ / Crash',
      mobileLabel: 'Crash',
    },
  ] as const;

  const quickSettingsSection = (
    <section id="section-quick" className="panel space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold m-0">เกมเพลย์</h2>
        <span className="text-[11px] text-[var(--text-muted)]">server.properties</span>
      </div>

      <form onSubmit={handleSaveQuickSettings} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <div>
            <label htmlFor="qs-gamemode" className="block text-slate-300 mb-1">
              โหมดเกม
            </label>
            <select
              id="qs-gamemode"
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings.gamemode}
              onChange={(e) =>
                setQuickSettings((p) => ({ ...p, gamemode: e.target.value }))
              }
            >
              <option value="survival">Survival</option>
              <option value="creative">Creative</option>
              <option value="adventure">Adventure</option>
              <option value="spectator">Spectator</option>
            </select>
          </div>

          <div>
            <label htmlFor="qs-difficulty" className="block text-slate-300 mb-1">
              ความยาก
            </label>
            <select
              id="qs-difficulty"
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings.difficulty}
              onChange={(e) =>
                setQuickSettings((p) => ({ ...p, difficulty: e.target.value }))
              }
            >
              <option value="peaceful">Peaceful</option>
              <option value="easy">Easy</option>
              <option value="normal">Normal</option>
              <option value="hard">Hard</option>
            </select>
          </div>

          <div>
            <label htmlFor="qs-max-players" className="block text-slate-300 mb-1">
              ผู้เล่นสูงสุด
            </label>
            <input
              id="qs-max-players"
              type="number"
              min={1}
              disabled={!canManageServers || savingQuick}
              className="input tabular-nums"
              value={quickSettings['max-players']}
              onChange={(e) =>
                setQuickSettings((p) => ({ ...p, 'max-players': e.target.value }))
              }
            />
          </div>

          <div>
            <label htmlFor="qs-spawn-protection" className="block text-slate-300 mb-1">
              กันทุบจุดเกิด (บล็อก)
            </label>
            <input
              id="qs-spawn-protection"
              type="number"
              min={0}
              disabled={!canManageServers || savingQuick}
              className="input tabular-nums"
              value={quickSettings['spawn-protection']}
              onChange={(e) =>
                setQuickSettings((p) => ({
                  ...p,
                  'spawn-protection': e.target.value,
                }))
              }
            />
          </div>

          <div>
            <label htmlFor="qs-pvp" className="block text-slate-300 mb-1">
              PvP
            </label>
            <select
              id="qs-pvp"
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings.pvp}
              onChange={(e) =>
                setQuickSettings((p) => ({ ...p, pvp: e.target.value }))
              }
            >
              <option value="true">เปิด</option>
              <option value="false">ปิด</option>
            </select>
          </div>

          <div>
            <label htmlFor="qs-online-mode" className="block text-slate-300 mb-1">
              ไอดีเถื่อน
            </label>
            <select
              id="qs-online-mode"
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings['online-mode']}
              onChange={(e) =>
                setQuickSettings((p) => ({
                  ...p,
                  'online-mode': e.target.value,
                }))
              }
            >
              <option value="false">อนุญาต</option>
              <option value="true">เฉพาะไอดีแท้</option>
            </select>
            <span className="text-[11px] text-amber-300/85 mt-1 block">
              * มีผลหลังรีสตาร์ต
            </span>
          </div>

          <div>
            <label htmlFor="qs-allow-flight" className="block text-slate-300 mb-1">
              อนุญาตการบิน
            </label>
            <select
              id="qs-allow-flight"
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings['allow-flight']}
              onChange={(e) =>
                setQuickSettings((p) => ({
                  ...p,
                  'allow-flight': e.target.value,
                }))
              }
            >
              <option value="true">เปิด</option>
              <option value="false">ปิด</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-300 mb-1">Whitelist</label>
            <select
              className="input"
              disabled={!canManageServers || savingQuick}
              value={quickSettings['white-list']}
              onChange={(e) =>
                setQuickSettings((p) => ({ ...p, 'white-list': e.target.value }))
              }
            >
              <option value="false">ปิด</option>
              <option value="true">เปิด</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          {!canManageServers ? (
            <span className="text-xs text-amber-300">
              เฉพาะ Owner/Admin แก้ไขได้
            </span>
          ) : (
            <span />
          )}
          <TactileButton
            type="submit"
            className="btn btn-primary"
            pending={savingQuick}
            pendingText="กำลังบันทึก..."
            disabled={!canManageServers}
          >
            <Icons.Check size={16} />
            <span>บันทึก</span>
          </TactileButton>
        </div>
      </form>
    </section>
  );

  const dangerSection = canManageServers ? (
    <section
      id="section-danger"
      className="panel border-red-500/35 bg-red-950/10 space-y-3"
    >
      <h2 className="text-base font-semibold text-red-300 m-0">
        เปลี่ยนชื่อหรือลบเซิร์ฟ
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        <TactileButton
          type="button"
          className="btn btn-warning"
          onClick={handleRenameServer}
        >
          <Icons.Edit size={15} />
          <span>เปลี่ยนชื่อ</span>
        </TactileButton>
        <TactileButton
          type="button"
          className="btn btn-danger"
          onClick={handleDeleteServer}
        >
          <Icons.Trash size={15} />
          <span>ลบเซิร์ฟ</span>
        </TactileButton>
      </div>
    </section>
  ) : null;

  return (
    <div className="space-y-4">
      {/* Settings Sub-Tab Navigation with GPU Indicator */}
      <section className="panel pb-0 pt-2 px-3 sm:px-4">
        <div
          ref={subTabsBarRef}
          className="tabs-bar"
          role="tablist"
          aria-label="แท็บย่อยตั้งค่าเซิร์ฟเวอร์"
        >
          {subTabs.map((tab) => {
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  subTabBtnRefs.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(tab.id)}
                className={`nav-tab flex-1 sm:flex-initial justify-center px-2.5 sm:px-3.5 text-xs sm:text-sm ${
                  active ? 'is-active' : ''
                }`}
              >
                <span className="sm:hidden">{tab.mobileLabel}</span>
                <span className="hidden sm:inline">{tab.desktopLabel}</span>
              </button>
            );
          })}
          <div className="tabs-indicator" aria-hidden="true" />
        </div>
      </section>

      {subTab === 'network' ? (
        <NetworkShareView
          serverName={serverName}
          canManageServers={canManageServers}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'properties' ? (
        <FullPropertiesView
          serverName={serverName}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'diagnostics' ? (
        <DiagnosticsAndTuningView
          serverName={serverName}
          isOnlineHint={
            summary?.state === 'online' || summary?.state === 'starting'
          }
          onConfirm={onConfirm}
          onToast={onToast}
          onJumpToGeneral={() => setSubTab('general')}
        />
      ) : (
        <>
          {/* 1. ทั่วไป (MOTD & ไอคอน + จัดการเซิร์ฟ) */}
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] px-1">
              ทั่วไป
            </div>
            <MotdAndIconCard
              serverName={serverName}
              summary={summary}
              onToast={onToast}
            />
            <section className="panel flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold m-0">
                  เปิดเซิร์ฟนี้อัตโนมัติเมื่อเปิดโปรแกรม
                </h3>
                <p className="text-xs text-[var(--text-secondary)] m-0 mt-0.5">
                  เมื่อเปิด Voxelyth ระบบจะสั่งเปิดเซิร์ฟเวอร์ "{serverName}" ให้อัตโนมัติ
                </p>
              </div>
              <label className="content-toggle-wrap">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoStart}
                  aria-label="เปิดเซิร์ฟนี้อัตโนมัติเมื่อเปิดโปรแกรม"
                  disabled={!canManageServers || savingAutoStart}
                  onClick={async () => {
                    const nextVal = !autoStart;
                    setSavingAutoStart(true);
                    try {
                      await apiPut(
                        `/api/servers/${encodeURIComponent(serverName)}/auto-start`,
                        { autoStart: nextVal },
                      );
                      setAutoStart(nextVal);
                      onToast(
                        'success',
                        nextVal
                          ? `เปิด Auto-Start สำหรับ "${serverName}" แล้ว`
                          : `ปิด Auto-Start สำหรับ "${serverName}" แล้ว`,
                      );
                    } catch (err) {
                      onToast('error', (err as Error).message);
                    } finally {
                      setSavingAutoStart(false);
                    }
                  }}
                  className={`content-toggle ${autoStart ? 'is-on' : ''} ${
                    savingAutoStart ? 'is-pending' : ''
                  }`}
                >
                  <span className="content-toggle-thumb" />
                </button>
                <span className="text-xs font-medium text-slate-200">
                  {autoStart ? 'เปิดใช้งาน' : 'ปิดอยู่'}
                </span>
              </label>
            </section>
          </div>

          {/* 2. เกมเพลย์ & เครือข่าย */}
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] px-1">
              เกมเพลย์ &amp; เครือข่าย
            </div>
            {quickSettingsSection}
          </div>

          {/* 3. ประสิทธิภาพ / RAM & JVM */}
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] px-1">
              ประสิทธิภาพ / RAM &amp; JVM
            </div>
            <JavaRuntimeCard
              serverName={serverName}
              summary={summary}
              activeJob={activeJob}
              canManageServers={canManageServers}
              isOwner={currentUser?.role === 'owner'}
              onConfirm={onConfirm}
              onToast={onToast}
            />
            <details className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-3">
              <summary className="text-sm font-semibold text-[var(--text-primary)] cursor-pointer select-none">
                RAM &amp; JVM
              </summary>
              <div className="pt-2">
                <JvmFlagsCard
                  serverName={serverName}
                  summary={summary}
                  onConfirm={onConfirm}
                  onToast={onToast}
                />
              </div>
            </details>
          </div>

          {/* 4. เปลี่ยนชื่อหรือลบเซิร์ฟ */}
          {dangerSection}
        </>
      )}
    </div>
  );
}
