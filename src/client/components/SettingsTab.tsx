import React, { useEffect, useRef, useState } from 'react';
import type {
  AuditLogEntry,
  AuthUser,
  DashboardPermissions,
  RemoteNodeSummary,
  ServerSummary,
} from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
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
import { NetworkShareView } from './settings/NetworkShareView.tsx';
import { RemoteNodesView } from './settings/RemoteNodesView.tsx';
import { StaffUsersView } from './settings/StaffUsersView.tsx';

export type SettingsSubTab =
  | 'general'
  | 'properties'
  | 'diagnostics'
  | 'staff'
  | 'network'
  | 'nodes';

export function SettingsTab({
  serverName,
  summary,
  discordWebhookConfigured,
  currentUser,
  permissions,
  activeNodeId = 'local',
  requestedSubTab = null,
  onRequestedSubTabHandled,
  remoteNodes,
  onSelectNode,
  onNodesUpdated,
  onServerRenamed,
  onServerDeleted,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  summary: ServerSummary | null;
  discordWebhookConfigured: boolean;
  currentUser?: AuthUser | null;
  permissions?: DashboardPermissions;
  activeNodeId?: string;
  requestedSubTab?: SettingsSubTab | null;
  onRequestedSubTabHandled?: () => void;
  remoteNodes?: RemoteNodeSummary[];
  onSelectNode?: (nodeId: string) => void;
  onNodesUpdated?: (nodes: RemoteNodeSummary[]) => void;
  onServerRenamed: (oldName: string, newName: string) => void;
  onServerDeleted: (name: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const canManageUsers = permissions ? permissions.canManageUsers : true;
  const canManageServers = permissions ? permissions.canManageServers : true;
  const canManageNodes = currentUser?.role === 'owner';

  const [subTab, setSubTab] = useState<SettingsSubTab>(() => {
    if (requestedSubTab === 'nodes' && canManageNodes) return 'nodes';
    if (requestedSubTab === 'staff' && canManageUsers) return 'staff';
    if (requestedSubTab && requestedSubTab !== 'nodes' && requestedSubTab !== 'staff') {
      return requestedSubTab;
    }
    return !serverName && canManageNodes ? 'nodes' : 'general';
  });
  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<SettingsSubTab, HTMLButtonElement | null>>({
    general: null,
    properties: null,
    diagnostics: null,
    staff: null,
    network: null,
    nodes: null,
  });

  useEffect(() => {
    if (!canManageUsers && subTab === 'staff') {
      setSubTab('general');
    }
    if (!canManageNodes && subTab === 'nodes') {
      setSubTab('general');
    }
  }, [canManageUsers, canManageNodes, subTab]);

  useEffect(() => {
    if (!requestedSubTab) return;
    if (requestedSubTab === 'nodes' && !canManageNodes) {
      onRequestedSubTabHandled?.();
      return;
    }
    if (requestedSubTab === 'staff' && !canManageUsers) {
      onRequestedSubTabHandled?.();
      return;
    }
    setSubTab(requestedSubTab);
    onRequestedSubTabHandled?.();
  }, [requestedSubTab, canManageNodes, canManageUsers, onRequestedSubTabHandled]);

  const [quickSettings, setQuickSettings] = useState({
    gamemode: 'survival',
    difficulty: 'normal',
    'max-players': '20',
    'spawn-protection': '16',
    pvp: 'true',
    'allow-flight': 'false',
    'white-list': 'false',
  });
  const [savingQuick, setSavingQuick] = useState(false);

  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditFilter, setAuditFilter] = useState('all');
  const [auditLoading, setAuditLoading] = useState(false);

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

  const loadAudit = async (searchVal = auditSearch, filterVal = auditFilter) => {
    setAuditLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (filterVal !== 'all') params.set('action', filterVal);
      if (searchVal.trim()) params.set('search', searchVal.trim());
      const res = await apiGet<{ entries: AuditLogEntry[] }>(
        `/api/audit?${params.toString()}`,
      );
      setAuditEntries(res.entries || []);
    } catch {
      // Ignore transient error
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    void loadAudit('', auditFilter);
  }, [serverName, auditFilter]);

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
  }, [subTab, serverName, canManageUsers, canManageNodes]);

  if (!serverName && !canManageNodes && !canManageUsers) return null;

  const jumpTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSaveQuickSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverName) return;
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
    if (!serverName) return;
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
    if (!serverName) return;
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
          {(
            [
              {
                id: 'general' as const,
                desktopLabel: 'ตั้งค่าหลัก & JVM',
                mobileLabel: 'หลัก & JVM',
              },
              {
                id: 'properties' as const,
                desktopLabel: 'server.properties ทั้งหมด',
                mobileLabel: 'Properties',
              },
              {
                id: 'diagnostics' as const,
                desktopLabel: 'วิเคราะห์ Crash & ลดแลค',
                mobileLabel: 'Crash & ลดแลค',
              },
              ...(canManageUsers
                ? [
                    {
                      id: 'staff' as const,
                      desktopLabel: 'สิทธิ์ผู้ใช้งาน (Staff)',
                      mobileLabel: 'Staff',
                    },
                  ]
                : []),
              {
                id: 'network' as const,
                desktopLabel: 'เครือข่าย (Radmin / LAN)',
                mobileLabel: 'เครือข่าย',
              },
              ...(canManageNodes
                ? [
                    {
                      id: 'nodes' as const,
                      desktopLabel: 'เครื่องลูก & รีโมต',
                      mobileLabel: 'เครื่องลูก',
                    },
                  ]
                : []),
            ] as const
          ).map((tab) => {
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

      {subTab === 'nodes' && canManageNodes ? (
        <RemoteNodesView
          activeNodeId={activeNodeId}
          externalNodes={remoteNodes}
          onSelectNode={onSelectNode || (() => {})}
          onNodesUpdated={onNodesUpdated}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'staff' && canManageUsers ? (
        <StaffUsersView
          currentUsername={currentUser?.username || 'owner'}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : !serverName ? (
        <section className="panel p-6 text-center text-xs sm:text-sm text-slate-400">
          ยังไม่มีเซิร์ฟเวอร์ในเครื่องนี้ — สามารถสร้างเซิร์ฟเวอร์ใหม่หรือสลับเครื่องลูกได้
        </section>
      ) : subTab === 'network' ? (
        <NetworkShareView
          serverName={serverName}
          canManageServers={canManageServers}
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
          {/* Quick Section Jump Bar */}
      <div className="panel py-2.5 px-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['section-motd', 'MOTD & ไอคอน'],
              ['section-jvm', 'JVM & RAM'],
              ['section-quick', 'ตั้งค่าเกม'],
              ['section-audit', 'Audit Log'],
              ...(canManageServers
                ? ([['section-danger', 'Danger Zone']] as const)
                : []),
            ] as const
          ).map(([id, label]) => (
            <TactileButton
              key={id}
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => jumpTo(id)}
            >
              {label}
            </TactileButton>
          ))}
        </div>

        <div className="text-xs flex items-center gap-2">
          <span className="text-slate-400">Discord Webhook:</span>
          <span
            className={`px-2 py-0.5 rounded-full border font-medium ${
              discordWebhookConfigured
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
          >
            {discordWebhookConfigured ? 'เชื่อมต่อแล้ว' : 'ไม่ได้ตั้งค่าผ่าน .env'}
          </span>
        </div>
      </div>

      {/* 1. Live MOTD + 64x64 Icon */}
      <MotdAndIconCard
        serverName={serverName}
        summary={summary}
        onToast={onToast}
      />

      {/* 2. Aikar's JVM Flags & RAM */}
      <JvmFlagsCard
        serverName={serverName}
        summary={summary}
        onConfirm={onConfirm}
        onToast={onToast}
      />

      {/* 3. Quick Settings */}
      <section id="section-quick" className="panel space-y-4">
        <h2 className="text-base font-semibold m-0">
          3. ตั้งค่าเกมด่วน (server.properties)
        </h2>

        <form onSubmit={handleSaveQuickSettings} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">โหมดเกม (Gamemode)</label>
              <select
                className="input"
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
              <label className="block text-slate-400 mb-1">ความยาก (Difficulty)</label>
              <select
                className="input"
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
              <label className="block text-slate-400 mb-1">ผู้เล่นสูงสุด (Max Players)</label>
              <input
                type="number"
                min={1}
                className="input tabular-nums"
                value={quickSettings['max-players']}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, 'max-players': e.target.value }))
                }
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Spawn Protection (บล็อก)</label>
              <input
                type="number"
                min={0}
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
              <label className="block text-slate-400 mb-1">PvP</label>
              <select
                className="input"
                value={quickSettings.pvp}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, pvp: e.target.value }))
                }
              >
                <option value="true">เปิด (true)</option>
                <option value="false">ปิด (false)</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Allow Flight</label>
              <select
                className="input"
                value={quickSettings['allow-flight']}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, 'allow-flight': e.target.value }))
                }
              >
                <option value="true">เปิด (true)</option>
                <option value="false">ปิด (false)</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Whitelist</label>
              <select
                className="input"
                value={quickSettings['white-list']}
                onChange={(e) =>
                  setQuickSettings((p) => ({ ...p, 'white-list': e.target.value }))
                }
              >
                <option value="false">ปิด (false)</option>
                <option value="true">เปิด (true)</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            {!canManageServers ? (
              <span className="text-xs text-amber-300">
                สิทธิ์ระดับ {currentUser?.role || 'staff'} ดูการตั้งค่าได้อย่างเดียว (เฉพาะ Owner/Admin แก้ไขได้)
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
              <span>บันทึกการตั้งค่า</span>
            </TactileButton>
          </div>
        </form>
      </section>

      {/* 4. Searchable SQLite Audit Log */}
      <section id="section-audit" className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold m-0">
            4. ประวัติการใช้งานระบบ (SQLite Audit Log)
          </h2>
          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            pending={auditLoading}
            onClick={() => loadAudit(auditSearch, auditFilter)}
          >
            <Icons.Refresh size={14} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', 'ทั้งหมด'],
                ['server.', 'POWER/CONFIG'],
                ['file.', 'FILE'],
                ['backup.', 'BACKUP'],
                ['player.', 'PLAYER'],
                ['mod.', 'MODS'],
                ['login', 'AUTH'],
              ] as const
            ).map(([val, label]) => (
              <TactileButton
                key={val}
                type="button"
                className={`btn btn-xs ${auditFilter === val ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setAuditFilter(val)}
              >
                {label}
              </TactileButton>
            ))}
          </div>

          <form
            className="flex items-center gap-1.5 flex-1 min-w-[200px]"
            onSubmit={(e) => {
              e.preventDefault();
              void loadAudit(auditSearch, auditFilter);
            }}
          >
            <input
              type="search"
              className="input !min-h-[34px] text-xs"
              placeholder="ค้นหาการกระทำ, IP, รายละเอียด..."
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
            />
            <TactileButton type="submit" className="btn btn-xs btn-primary">
              ค้นหา
            </TactileButton>
          </form>
        </div>

        {auditEntries.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400">
            ไม่พบบันทึก Audit Log ที่ตรงเงื่อนไข
          </div>
        ) : (
          <div className="overflow-x-auto max-h-72 overflow-y-auto border border-slate-800 rounded-lg">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#0d1218] text-slate-400 sticky top-0">
                <tr>
                  <th className="p-2.5 border-b border-slate-800">เวลา</th>
                  <th className="p-2.5 border-b border-slate-800">การกระทำ</th>
                  <th className="p-2.5 border-b border-slate-800">เซิร์ฟเวอร์</th>
                  <th className="p-2.5 border-b border-slate-800">IP</th>
                  <th className="p-2.5 border-b border-slate-800">รายละเอียด</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {auditEntries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-800/30">
                    <td className="p-2.5 whitespace-nowrap tabular-nums text-slate-400">
                      {new Date(entry.time).toLocaleString('th-TH')}
                    </td>
                    <td className="p-2.5 mono font-medium text-blue-300">
                      {entry.action}
                    </td>
                    <td className="p-2.5 text-slate-200">
                      {entry.serverName || '-'}
                    </td>
                    <td className="p-2.5 mono text-slate-400">{entry.ip}</td>
                    <td className="p-2.5 mono text-slate-400 max-w-xs truncate">
                      {Object.keys(entry.details || {}).length
                        ? JSON.stringify(entry.details)
                        : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 5. Danger Zone (Owner / Admin Only) */}
      {canManageServers ? (
        <section
          id="section-danger"
          className="panel border-red-500/35 bg-red-950/10 space-y-3"
        >
          <h2 className="text-base font-semibold text-red-300 m-0">
            5. Danger Zone (เปลี่ยนชื่อ / ลบเซิร์ฟเวอร์)
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <TactileButton
              type="button"
              className="btn btn-warning"
              onClick={handleRenameServer}
            >
              <Icons.Edit size={15} />
              <span>เปลี่ยนชื่อเซิร์ฟเวอร์</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-danger"
              onClick={handleDeleteServer}
            >
              <Icons.Trash size={15} />
              <span>ลบเซิร์ฟเวอร์นี้</span>
            </TactileButton>
          </div>
        </section>
      ) : null}
        </>
      )}
    </div>
  );
}
