import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthUser,
  DashboardPermissions,
  DiscoveredPeer,
  IncomingPairRequest,
  OutgoingPairSession,
  PairedControllerSummary,
  RemoteNodeSummary,
} from '../../shared/types.ts';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { AuditLogView } from './settings/AuditLogView.tsx';
import { DashboardUpdateView } from './settings/DashboardUpdateView.tsx';
import { RemoteNodesView } from './settings/RemoteNodesView.tsx';
import { StaffUsersView } from './settings/StaffUsersView.tsx';
import { SystemGeneralView } from './settings/SystemGeneralView.tsx';
import { SystemIntegrationsView } from './settings/SystemIntegrationsView.tsx';

export type SystemSettingsSubTab =
  | 'nodes'
  | 'general'
  | 'integrations'
  | 'staff'
  | 'update'
  | 'audit';

export function SystemSettingsView({
  currentUser,
  permissions,
  activeNodeId,
  remoteNodes,
  discoveredPeers,
  incomingPairRequests,
  outgoingPairSessions,
  pairingOpen,
  pairedControllers,
  requestedSubTab = null,
  onRequestedSubTabHandled,
  onSubTabChange,
  onSelectNode,
  onNodesUpdated,
  onRefreshDiscoveryAndPair,
  onInitiatePairing,
  onCancelOutgoingPair,
  onTogglePairingOpen,
  onApprovePairRequest,
  onRejectPairRequest,
  onRevokeController,
  onConfirm,
  onToast,
}: {
  currentUser: AuthUser | null;
  permissions: DashboardPermissions;
  activeNodeId: string;
  remoteNodes: RemoteNodeSummary[];
  discoveredPeers: DiscoveredPeer[];
  incomingPairRequests: IncomingPairRequest[];
  outgoingPairSessions: OutgoingPairSession[];
  pairingOpen: boolean;
  pairedControllers: PairedControllerSummary[];
  requestedSubTab?: SystemSettingsSubTab | null;
  onRequestedSubTabHandled?: () => void;
  onSubTabChange?: (subTab: SystemSettingsSubTab) => void;
  onSelectNode: (nodeId: string) => void;
  onNodesUpdated: (nodes: RemoteNodeSummary[]) => void;
  onRefreshDiscoveryAndPair: () => Promise<void>;
  onInitiatePairing: (payload: {
    baseUrl: string;
    name?: string;
    machineId?: string;
  }) => Promise<void>;
  onCancelOutgoingPair: (sessionId: string) => Promise<void>;
  onTogglePairingOpen: (open: boolean) => Promise<void>;
  onApprovePairRequest: (requestId: string) => Promise<void>;
  onRejectPairRequest: (requestId: string) => Promise<void>;
  onRevokeController: (controllerId: string) => Promise<void>;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const isOwner = currentUser?.role === 'owner';
  const canViewUpdate = isOwner || currentUser?.role === 'admin';
  const canManageUsers = permissions.canManageUsers;

  const availableTabs = useMemo(() => {
    const list: Array<{
      id: SystemSettingsSubTab;
      desktopLabel: string;
      mobileLabel: string;
      badge?: number;
    }> = [];
    if (isOwner) {
      list.push({
        id: 'nodes',
        desktopLabel: 'เครื่องเพื่อน',
        mobileLabel: 'เครื่องเพื่อน',
        badge: incomingPairRequests.length,
      });
      list.push({
        id: 'general',
        desktopLabel: 'เครื่องนี้',
        mobileLabel: 'เครื่องนี้',
      });
      list.push({
        id: 'integrations',
        desktopLabel: 'API & การเชื่อมต่อ',
        mobileLabel: 'API',
      });
    }
    if (canManageUsers) {
      list.push({
        id: 'staff',
        desktopLabel: 'ผู้ช่วย',
        mobileLabel: 'ผู้ช่วย',
      });
    }
    if (canViewUpdate) {
      list.push({
        id: 'update',
        desktopLabel: 'อัปเดต',
        mobileLabel: 'อัปเดต',
      });
    }
    list.push({
      id: 'audit',
      desktopLabel: 'ประวัติ',
      mobileLabel: 'ประวัติ',
    });
    return list;
  }, [isOwner, canManageUsers, canViewUpdate, incomingPairRequests.length]);

  const [subTab, setSubTab] = useState<SystemSettingsSubTab>(() => {
    if (requestedSubTab && availableTabs.some((t) => t.id === requestedSubTab)) {
      return requestedSubTab;
    }
    return availableTabs[0]?.id || 'audit';
  });

  const subTabsBarRef = useRef<HTMLDivElement | null>(null);
  const subTabBtnRefs = useRef<Record<SystemSettingsSubTab, HTMLButtonElement | null>>({
    nodes: null,
    general: null,
    integrations: null,
    staff: null,
    update: null,
    audit: null,
  });

  useEffect(() => {
    if (!availableTabs.some((t) => t.id === subTab)) {
      setSubTab(availableTabs[0]?.id || 'audit');
    }
  }, [availableTabs, subTab]);

  useEffect(() => {
    if (!requestedSubTab) return;
    if (availableTabs.some((t) => t.id === requestedSubTab)) {
      setSubTab(requestedSubTab);
    }
    onRequestedSubTabHandled?.();
  }, [requestedSubTab, availableTabs, onRequestedSubTabHandled]);

  useEffect(() => {
    onSubTabChange?.(subTab);
  }, [subTab, onSubTabChange]);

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
  }, [subTab, availableTabs.length]);

  return (
    <div className="space-y-4">
      <section className="panel pb-0 pt-2 px-3 sm:px-4">
        <div
          ref={subTabsBarRef}
          className="tabs-bar"
          role="tablist"
          aria-label="แท็บย่อยตั้งค่าระบบ"
        >
          {availableTabs.map((tab) => {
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
                {tab.badge && tab.badge > 0 ? (
                  <span className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-bold bg-amber-500 text-slate-950">
                    {tab.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
          <div className="tabs-indicator" aria-hidden="true" />
        </div>
      </section>

      {subTab === 'nodes' && isOwner ? (
        <RemoteNodesView
          activeNodeId={activeNodeId}
          externalNodes={remoteNodes}
          discoveredPeers={discoveredPeers}
          incomingPairRequests={incomingPairRequests}
          outgoingPairSessions={outgoingPairSessions}
          pairingOpen={pairingOpen}
          pairedControllers={pairedControllers}
          onSelectNode={onSelectNode}
          onNodesUpdated={onNodesUpdated}
          onRefreshDiscoveryAndPair={onRefreshDiscoveryAndPair}
          onInitiatePairing={onInitiatePairing}
          onCancelOutgoingPair={onCancelOutgoingPair}
          onTogglePairingOpen={onTogglePairingOpen}
          onApprovePairRequest={onApprovePairRequest}
          onRejectPairRequest={onRejectPairRequest}
          onRevokeController={onRevokeController}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'general' && isOwner ? (
        <SystemGeneralView
          activeNodeId={activeNodeId}
          onSelectNode={onSelectNode}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'integrations' && isOwner ? (
        <SystemIntegrationsView
          activeNodeId={activeNodeId}
          onSelectNode={onSelectNode}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'staff' && canManageUsers ? (
        <StaffUsersView
          currentUsername={currentUser?.username || 'owner'}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : subTab === 'update' && canViewUpdate ? (
        <DashboardUpdateView
          activeNodeId={activeNodeId}
          remoteNodes={remoteNodes}
          canApplyUpdate={isOwner}
          onConfirm={onConfirm}
          onToast={onToast}
        />
      ) : (
        <AuditLogView activeNodeId={activeNodeId} />
      )}
    </div>
  );
}
