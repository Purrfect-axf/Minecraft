import React, { useEffect, useMemo, useState } from 'react';
import type { ContentDependencyInfo, ContentVersionItem } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import { ContentIcon, formatBytes } from './content-utils.tsx';

export interface DependencyConfirmState {
  projectId: string;
  projectTitle: string;
  projectIconUrl?: string | null;
  version: ContentVersionItem;
  requiredDeps: ContentDependencyInfo[];
}

export function DependencyInstallModal({
  request,
  installedProjectIds,
  installing,
  onCancel,
  onConfirmInstall,
}: {
  request: DependencyConfirmState | null;
  installedProjectIds: Set<string>;
  installing: boolean;
  onCancel: () => void;
  onConfirmInstall: (selectedDepProjectIds: string[]) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!request) return;
    // Required dependencies start checked by default (can be toggled off individually)
    setSelectedIds(new Set(request.requiredDeps.map((d) => d.projectId)));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, installing, onCancel]);

  const toInstallCount = useMemo(() => {
    if (!request) return 0;
    return request.requiredDeps.filter(
      (d) => selectedIds.has(d.projectId) && !installedProjectIds.has(d.projectId),
    ).length;
  }, [request, selectedIds, installedProjectIds]);

  if (!request) return null;

  const primaryFile =
    request.version.files.find((f) => f.primary) || request.version.files[0];

  const toggleDep = (projectId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dep-install-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !installing) onCancel();
      }}
    >
      <div className="modal-box max-w-lg p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <ContentIcon
              iconUrl={request.projectIconUrl}
              alt={request.projectTitle}
              size={40}
            />
            <div className="min-w-0">
              <h2
                id="dep-install-title"
                className="text-base font-semibold text-slate-100 m-0 truncate"
              >
                ยืนยันติดตั้ง {request.projectTitle}
              </h2>
              <p className="text-xs text-slate-400 m-0 mt-0.5 truncate">
                เวอร์ชัน {request.version.versionNumber}
                {primaryFile
                  ? ` • ${primaryFile.filename} (${formatBytes(primaryFile.size)})`
                  : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            className="btn-icon"
            disabled={installing}
            onClick={onCancel}
            aria-label="ปิดหน้าต่าง"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-300">
            Required Dependencies (ติ๊กติดตั้งอัตโนมัติเป็นค่าเริ่มต้น — ติ๊กออกได้ทีละตัว)
          </div>

          <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
            {request.requiredDeps.map((dep) => {
              const checked = selectedIds.has(dep.projectId);
              const alreadyInstalled = installedProjectIds.has(dep.projectId);
              return (
                <label
                  key={dep.projectId}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0d1218] p-2.5 cursor-pointer hover:border-slate-700 min-h-[44px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={installing}
                      onChange={() => toggleDep(dep.projectId)}
                      className="w-4 h-4 accent-blue-500 shrink-0"
                    />
                    <ContentIcon
                      iconUrl={dep.iconUrl}
                      alt={dep.title || dep.projectId}
                      size={40}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-100 truncate">
                        {dep.title || dep.projectId}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        จำเป็นต้องใช้ร่วมกัน (Required)
                      </div>
                    </div>
                  </div>

                  {alreadyInstalled ? (
                    <span
                      className="text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0"
                      style={{
                        color: 'var(--status-online)',
                        backgroundColor: 'var(--status-online-bg)',
                        borderColor: 'var(--status-online-border)',
                      }}
                    >
                      ติดตั้งอยู่แล้ว ✓
                    </span>
                  ) : (
                    <span className="text-[11px] text-sky-300 shrink-0">
                      จะดาวน์โหลดเพิ่ม
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
          <TactileButton
            type="button"
            className="btn btn-secondary"
            disabled={installing}
            onClick={onCancel}
          >
            ยกเลิก
          </TactileButton>
          <TactileButton
            type="button"
            className="btn btn-primary"
            pending={installing}
            pendingText="กำลังติดตั้ง..."
            onClick={() => onConfirmInstall([...selectedIds])}
          >
            <Icons.Zap size={15} />
            <span>
              {toInstallCount > 0
                ? `ยืนยันติดตั้ง (+${toInstallCount} Dependencies)`
                : selectedIds.size > 0
                  ? 'ยืนยันติดตั้ง'
                  : 'ติดตั้งเฉพาะไฟล์หลัก'}
            </span>
          </TactileButton>
        </div>
      </div>
    </div>
  );
}
