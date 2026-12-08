import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InstalledContentItem,
  JobProgress,
  ServerSummary,
} from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { TactileButton } from './UiPrimitives.tsx';
import { ContentBrowseView } from './content/ContentBrowseView.tsx';
import {
  InstalledContentView,
  type InstalledResourcePackInfo,
} from './content/InstalledContentView.tsx';
import { VersionUpgraderView } from './content/VersionUpgraderView.tsx';

type ContentHubSubTab = 'browse' | 'installed' | 'upgrade' | 'heal';

interface HealReport {
  killedZombieProcesses: number;
  eulaFixed: boolean;
  totalQuarantined: number;
  duplicates: {
    destinationFolder: string;
    quarantined: Array<{ file: string; keptInstead: string; from: string; to: string }>;
  };
  clientOnly: {
    destinationFolder: string;
    movedDetails: Array<{ file: string; from: string; to: string; reason: string }>;
  };
  crashCulprits: {
    destinationFolder: string;
    movedDetails: Array<{ file: string; from: string; to: string; reason: string }>;
  };
}

export function ModsTab({
  serverName,
  summary,
  activeJob = null,
  ramTotalGb = null,
  existingServerNames = [],
  canManageServers = true,
  onServerCreated,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  summary: ServerSummary | null;
  activeJob?: JobProgress | null;
  ramTotalGb?: number | null;
  existingServerNames?: string[];
  canManageServers?: boolean;
  onServerCreated?: (newServerName: string) => void;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<ContentHubSubTab>('browse');

  const [meta, setMeta] = useState<{
    loader?: string;
    gameVersion?: string;
  } | null>(null);
  const [metaLoaded, setMetaLoaded] = useState(false);

  const [installedItems, setInstalledItems] = useState<InstalledContentItem[]>([]);
  const [resourcePack, setResourcePack] =
    useState<InstalledResourcePackInfo | null>(null);
  const [installedLoading, setInstalledLoading] = useState(false);

  const [healing, setHealing] = useState(false);
  const [healReport, setHealReport] = useState<HealReport | null>(null);

  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const loadInstalledContent = useCallback(async () => {
    if (!serverName) return;
    setInstalledLoading(true);
    try {
      const res = await apiGet<{
        items: InstalledContentItem[];
        resourcePack: InstalledResourcePackInfo | null;
      }>(`/api/servers/${encodeURIComponent(serverName)}/content/installed`);
      setInstalledItems(res.items || []);
      setResourcePack(res.resourcePack || null);
    } catch {
      // Keep previous list quietly on transient error
    } finally {
      setInstalledLoading(false);
    }
  }, [serverName]);

  useEffect(() => {
    if (!serverName) return;
    let cancelled = false;
    setHealReport(null);
    setMeta(null);
    setMetaLoaded(false);
    setInstalledItems([]);
    setResourcePack(null);

    apiGet<{ meta: { loader?: string; gameVersion?: string } | null }>(
      `/api/servers/meta?name=${encodeURIComponent(serverName)}`,
    )
      .then((res) => {
        if (!cancelled) setMeta(res.meta);
      })
      .catch(() => {
        if (!cancelled) setMeta(null);
      })
      .finally(() => {
        if (!cancelled) setMetaLoaded(true);
      });

    void loadInstalledContent();

    return () => {
      cancelled = true;
    };
  }, [serverName, loadInstalledContent]);

  // Refresh installed content when a content_install job completes for this server
  useEffect(() => {
    if (
      activeJob &&
      activeJob.kind === 'content_install' &&
      activeJob.serverName === serverName &&
      activeJob.status === 'done'
    ) {
      void loadInstalledContent();
    }
  }, [activeJob?.status, activeJob?.updatedAt, activeJob?.kind, activeJob?.serverName, serverName, loadInstalledContent]);

  // GPU sliding indicator positioning for Content Hub sub-tabs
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
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [subTab, installedItems.length, serverName]);

  const installedProjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of installedItems) {
      if (item.projectId) ids.add(item.projectId);
    }
    if (resourcePack?.projectId) {
      ids.add(resourcePack.projectId);
    }
    return ids;
  }, [installedItems, resourcePack]);

  if (!serverName) return null;

  const handleHeal = async () => {
    if (summary && summary.state !== 'offline') {
      const ok = await onConfirm({
        title: 'ยืนยัน Auto-Heal ขณะเซิร์ฟเวอร์เปิดอยู่',
        description:
          'ระบบจะต้องปิดเซิร์ฟเวอร์ชั่วคราวเพื่อปลดล็อกไฟล์ม็อดและย้ายไฟล์ที่มีปัญหาไปยังโฟลเดอร์ quarantined-* ต้องการดำเนินการต่อหรือไม่?',
        confirmLabel: 'ปิดเซิร์ฟเวอร์และซ่อมแซม',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }

    setHealing(true);
    try {
      const res = await apiPost<{ result: HealReport; message: string }>(
        '/api/servers/heal',
        { serverName },
      );
      setHealReport(res.result);
      onToast('success', res.message);
      void loadInstalledContent();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setHealing(false);
    }
  };

  const displayLoader = meta?.loader || summary?.loader || 'ไม่ทราบ Loader';
  const displayMcVersion = meta?.gameVersion || summary?.gameVersion || '';

  return (
    <div className="space-y-4">
      {/* Content Hub Sub-Tab Navigation + Current Server Badge */}
      <section className="panel pb-0 pt-2 px-4 space-y-2">
        <div
          ref={subTabsBarRef}
          className="tabs-bar"
          role="tablist"
          aria-label="แท็บย่อยเนื้อหาและม็อด"
        >
          {(
            [
              {
                id: 'browse',
                desktopLabel: 'Browse ร้านค้า',
                mobileLabel: 'Browse ร้านค้า',
              },
              {
                id: 'installed',
                desktopLabel: `ติดตั้งแล้ว (${installedItems.length})`,
                mobileLabel: `ติดตั้งแล้ว (${installedItems.length})`,
              },
              {
                id: 'upgrade',
                desktopLabel: 'อัปเกรดเวอร์ชัน',
                mobileLabel: 'อัปเกรด',
              },
              {
                id: 'heal',
                desktopLabel: 'Smart Auto-Heal',
                mobileLabel: 'Auto-Heal',
              },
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
                className={`nav-tab flex-1 sm:flex-initial justify-center px-2.5 sm:px-3.5 text-xs sm:text-sm tabular-nums ${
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

        <div className="pb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <div>
            เซิร์ฟเวอร์ปัจจุบัน:{' '}
            <strong className="text-slate-200">{serverName}</strong> •{' '}
            <strong className="text-slate-200">
              {displayLoader}
              {displayMcVersion ? ` ${displayMcVersion}` : ''}
            </strong>{' '}
            {meta ? (
              <span className="hidden sm:inline text-slate-500">
                (อ้างอิงจาก .panel-meta.json)
              </span>
            ) : metaLoaded ? (
              <span className="text-amber-300">(ไม่มี .panel-meta.json)</span>
            ) : null}
          </div>
          {resourcePack ? (
            <div className="text-[11px] text-sky-300 truncate max-w-xs sm:max-w-md">
              Resource Pack:{' '}
              <span className="text-slate-200">
                {resourcePack.title || 'กำหนดไว้ใน server.properties'}
              </span>
            </div>
          ) : null}
        </div>
      </section>

      {/* Active Sub-Tab View */}
      {subTab === 'browse' ? (
        <ContentBrowseView
          serverName={serverName}
          serverSummary={summary}
          serverMeta={meta}
          metaLoaded={metaLoaded}
          installedProjectIds={installedProjectIds}
          existingServerNames={existingServerNames}
          ramTotalGb={ramTotalGb}
          activeJob={activeJob}
          onInstalled={() => {
            void loadInstalledContent();
          }}
          onServerCreated={(newName) => {
            onServerCreated?.(newName);
          }}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'installed' ? (
        <InstalledContentView
          serverName={serverName}
          serverSummary={summary}
          items={installedItems}
          resourcePack={resourcePack}
          loading={installedLoading}
          onRefresh={loadInstalledContent}
          onGoBrowse={() => setSubTab('browse')}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'upgrade' ? (
        <VersionUpgraderView
          serverName={serverName}
          serverSummary={summary}
          activeJob={activeJob}
          canManageServers={canManageServers}
          onCompleted={() => {
            void loadInstalledContent();
          }}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : (
        /* Smart Auto-Heal Section (Preserved intact) */
        <section className="panel space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold m-0">Smart Auto-Heal</h2>
              <p className="text-xs text-slate-400 m-0 mt-0.5">
                Loader:{' '}
                <strong className="text-slate-200">
                  {meta?.loader || summary?.loader || 'ไม่ทราบ'}
                </strong>{' '}
                • เวอร์ชัน:{' '}
                <strong className="text-slate-200">
                  {meta?.gameVersion || summary?.gameVersion || 'ไม่ระบุ'}
                </strong>
              </p>
            </div>
            <TactileButton
              type="button"
              className="btn btn-warning"
              pending={healing}
              pendingText="กำลังสแกนและกักกัน..."
              onClick={handleHeal}
            >
              <Icons.HeartPulse size={16} />
              <span>สแกนและซ่อมแซม</span>
            </TactileButton>
          </div>

          {healReport ? (
            <div className="rounded-lg border border-slate-700 bg-[#0d1218] p-4 space-y-3">
              <div className="text-sm font-semibold text-emerald-300">
                สแกนเสร็จสิ้น — กักกันทั้งหมด {healReport.totalQuarantined} ไฟล์
                {healReport.eulaFixed ? ' (อัปเดต eula=true แล้ว)' : ''}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="rounded border border-slate-800 p-3 bg-[#151c26]">
                  <div className="font-semibold text-amber-300 mb-1">
                    ม็อด Client-only ({healReport.clientOnly.movedDetails.length})
                  </div>
                  <div className="text-slate-400 mb-2">
                    ปลายทาง: {healReport.clientOnly.destinationFolder}/
                  </div>
                  {healReport.clientOnly.movedDetails.length === 0 ? (
                    <div className="text-slate-500">ไม่พบม็อดฝั่ง Client</div>
                  ) : (
                    <ul className="m-0 pl-4 space-y-1 text-slate-300">
                      {healReport.clientOnly.movedDetails.map((m) => (
                        <li key={m.file} className="mono break-all">
                          {m.file}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded border border-slate-800 p-3 bg-[#151c26]">
                  <div className="font-semibold text-sky-300 mb-1">
                    ม็อดซ้ำ ({healReport.duplicates.quarantined.length})
                  </div>
                  <div className="text-slate-400 mb-2">
                    ปลายทาง: {healReport.duplicates.destinationFolder}/
                  </div>
                  {healReport.duplicates.quarantined.length === 0 ? (
                    <div className="text-slate-500">ไม่พบม็อดซ้ำซ้อน</div>
                  ) : (
                    <ul className="m-0 pl-4 space-y-1 text-slate-300">
                      {healReport.duplicates.quarantined.map((q) => (
                        <li key={q.file} className="mono break-all">
                          {q.file} (เก็บ {q.keptInstead})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded border border-slate-800 p-3 bg-[#151c26]">
                  <div className="font-semibold text-red-300 mb-1">
                    ต้นเหตุจาก Crash Log ({healReport.crashCulprits.movedDetails.length})
                  </div>
                  <div className="text-slate-400 mb-2">
                    ปลายทาง: {healReport.crashCulprits.destinationFolder}/
                  </div>
                  {healReport.crashCulprits.movedDetails.length === 0 ? (
                    <div className="text-slate-500">ไม่พบม็อดต้องสงสัย</div>
                  ) : (
                    <ul className="m-0 pl-4 space-y-1 text-slate-300">
                      {healReport.crashCulprits.movedDetails.map((c) => (
                        <li key={c.file} className="mono break-all">
                          {c.file}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400 m-0">
              กด &quot;สแกนและซ่อมแซม&quot; เพื่อตรวจหาม็อดฝั่ง Client-only, ม็อดซ้ำซ้อน และม็อดต้องสงสัยจาก crash-reports แล้วย้ายไปกักกันอัตโนมัติ
            </p>
          )}
        </section>
      )}
    </div>
  );
}
