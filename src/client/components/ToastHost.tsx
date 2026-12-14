import React from 'react';
import { Icons } from '../lib/icons.tsx';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

export function ToastHost({
  toasts,
  onDismiss,
  onClearAll,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  onClearAll?: () => void;
}) {
  if (toasts.length === 0) return null;

  const accentMap: Record<ToastKind, { border: string; labelColor: string }> = {
    success: { border: 'var(--status-online-border)', labelColor: 'var(--status-online)' },
    error: { border: 'var(--status-crashed-border)', labelColor: 'var(--status-crashed)' },
    warning: { border: 'var(--status-starting-border)', labelColor: 'var(--status-starting)' },
    info: { border: 'var(--status-backup-border)', labelColor: 'var(--status-backup)' },
  };

  return (
    <div
      className="fixed bottom-4 right-4 z-[80] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {toasts.length >= 2 && onClearAll ? (
        <div className="flex justify-end pointer-events-auto">
          <button
            type="button"
            onClick={onClearAll}
            className="text-[11px] px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] text-slate-300 hover:text-white cursor-pointer"
          >
            ปิดทั้งหมด ({toasts.length})
          </button>
        </div>
      ) : null}
      {toasts.map((t) => {
        const style = accentMap[t.kind] || accentMap.info;
        return (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className="toast-item pointer-events-auto flex items-start gap-3 rounded-lg px-3.5 py-3 border text-sm"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: style.border,
              color: 'var(--text-primary)',
            }}
          >
            <span
              className="w-2 h-2 rounded-full mt-1.5 shrink-0"
              style={{ backgroundColor: style.labelColor }}
            />
            <span className="flex-1 min-w-0 break-words leading-snug">
              {t.message}
            </span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="text-slate-400 hover:text-slate-100 p-0.5 rounded cursor-pointer"
              aria-label="ปิดการแจ้งเตือน"
            >
              <Icons.X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
