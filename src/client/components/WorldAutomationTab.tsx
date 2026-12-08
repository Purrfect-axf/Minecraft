import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  JobProgress,
  ScheduledTask,
  ServerSummary,
} from '../../shared/types.ts';
import { apiGet } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type { ConfirmDialogRequest, ConfirmDialogResult } from './ConfirmDialog.tsx';
import type { ToastKind } from './ToastHost.tsx';
import { SchedulerView } from './world/SchedulerView.tsx';
import { WorldControlView } from './world/WorldControlView.tsx';
import { WorldSwitcherView } from './world/WorldSwitcherView.tsx';

type WorldSubTab = 'control' | 'worlds' | 'schedules';

export function WorldAutomationTab({
  serverName,
  summary,
  activeJob: _activeJob,
  onConfirm,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  activeJob?: JobProgress | null;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<WorldSubTab>('control');
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);

  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<WorldSubTab, HTMLButtonElement | null>>({
    control: null,
    worlds: null,
    schedules: null,
  });

  const loadSchedules = useCallback(async () => {
    if (!serverName) return;
    setTasksLoading(true);
    try {
      const res = await apiGet<{ tasks: ScheduledTask[] }>(
        `/api/servers/${encodeURIComponent(serverName)}/schedules`,
      );
      setTasks(res.tasks || []);
    } catch {
      // Errors reported on explicit actions/retries
    } finally {
      setTasksLoading(false);
    }
  }, [serverName]);

  useEffect(() => {
    void loadSchedules();
  }, [loadSchedules]);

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
  }, [subTab, tasks.length, serverName]);

  const isOnlineHint =
    summary?.state === 'online' || summary?.state === 'starting';

  return (
    <div className="space-y-4">
      <section className="panel pb-0 pt-2 px-3 sm:px-4">
        <div
          ref={subTabsBarRef}
          className="tabs-bar"
          role="tablist"
          aria-label="แท็บย่อยโลกและระบบอัตโนมัติ"
        >
          {(
            [
              {
                id: 'control',
                desktopLabel: 'ควบคุมโลก & Gamerules',
                mobileLabel: 'ควบคุมโลก',
                icon: Icons.Globe,
              },
              {
                id: 'worlds',
                desktopLabel: 'จัดการหลายโลก & มิติ',
                mobileLabel: 'หลายโลก/มิติ',
                icon: Icons.Layers,
              },
              {
                id: 'schedules',
                desktopLabel: `ตั้งเวลาอัตโนมัติ (${tasks.length})`,
                mobileLabel: `ตั้งเวลา (${tasks.length})`,
                icon: Icons.Clock,
              },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.id;
            const IconComp = tab.icon;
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
                <IconComp size={14} />
                <span className="sm:hidden">{tab.mobileLabel}</span>
                <span className="hidden sm:inline">{tab.desktopLabel}</span>
              </button>
            );
          })}
          <div className="tabs-indicator" aria-hidden="true" />
        </div>
      </section>

      {subTab === 'control' ? (
        <WorldControlView
          serverName={serverName}
          isOnlineHint={isOnlineHint}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'worlds' ? (
        <WorldSwitcherView
          serverName={serverName}
          isOnlineHint={isOnlineHint}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : (
        <SchedulerView
          serverName={serverName}
          tasks={tasks}
          loading={tasksLoading}
          onReload={loadSchedules}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      )}
    </div>
  );
}
