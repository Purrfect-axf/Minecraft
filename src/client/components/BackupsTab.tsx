import React, { useEffect, useState } from 'react';
import type { JobProgress } from '../../shared/types.ts';
import { apiPost, buildApiUrl } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from './UiPrimitives.tsx';

interface BackupEntry {
  name: string;
  size: string;
  date: string;
}

export function BackupsTab({
  serverName,
  activeJob,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  activeJob: JobProgress | null;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);

  const loadBackups = async () => {
    if (!serverName) return;
    setLoading(true);
    try {
      const res = await apiPost<{ backups: BackupEntry[] }>('/api/backups/list', {
        serverName,
      });
      setBackups(res.backups || []);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBackups();
  }, [serverName]);

  useEffect(() => {
    if (
      activeJob &&
      activeJob.kind === 'backup' &&
      activeJob.serverName === serverName &&
      activeJob.status === 'done'
    ) {
      void loadBackups();
    }
  }, [activeJob?.status, activeJob?.updatedAt, serverName]);

  if (!serverName) return null;

  const backupRunning =
    starting ||
    Boolean(
      activeJob &&
        activeJob.kind === 'backup' &&
        activeJob.serverName === serverName &&
        activeJob.status === 'running',
    );

  const handleStartBackup = async () => {
    if (backupRunning) return;
    setStarting(true);
    try {
      await apiPost('/api/backup', { serverName, async: true });
      onToast('info', 'เริ่ม Backup แบบสตรีมในพื้นหลังแล้ว');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const handleDelete = async (entry: BackupEntry) => {
    const res = await onConfirm({
      title: 'ลบไฟล์ Backup',
      description: `ยืนยันการลบ "${entry.name}" (${entry.size} MB) ออกจากระบบใช่หรือไม่?`,
      confirmLabel: 'ลบถาวร',
      variant: 'danger',
    });
    if (!res.confirmed) return;
    try {
      await apiPost('/api/backups/delete', {
        serverName,
        fileName: entry.name,
      });
      onToast('success', `ลบ "${entry.name}" แล้ว`);
      await loadBackups();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <TactileButton
              type="button"
              className="btn btn-primary"
              pending={backupRunning}
              pendingText="กำลัง Backup..."
              disabled={backupRunning}
              onClick={handleStartBackup}
            >
              <Icons.Archive size={16} />
              <span>สร้าง Backup</span>
            </TactileButton>
            <span className="text-xs text-slate-400">
              สำรอง 3 โลกอัตโนมัติ
            </span>
          </div>

          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            pending={loading}
            onClick={loadBackups}
          >
            <Icons.Refresh size={14} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>

        {backupRunning ? (
          <div className="rounded-lg border border-[var(--accent-soft-border)] bg-[var(--bg-input)] p-3 space-y-2">
            <div className="flex items-center justify-between text-xs text-[var(--accent-light)]">
              <span>
                {activeJob?.step || 'กำลังบีบอัดโลก...'}
              </span>
              <span className="tabular-nums">{activeJob?.progress ?? 20}%</span>
            </div>
            <GpuProgressBar
              indeterminate
              label="กำลัง Backup"
            />
          </div>
        ) : null}
      </div>

      {backups.length === 0 ? (
        <div className="panel py-12 text-center text-sm text-[var(--text-secondary)]">
          ยังไม่มี Backup
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>ชื่อไฟล์</th>
                <th>ขนาด</th>
                <th>วันที่</th>
                <th className="text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.name}>
                  <td className="mono font-medium max-w-[260px] truncate">
                    {b.name}
                  </td>
                  <td className="tabular-nums whitespace-nowrap text-[var(--text-secondary)]">
                    {b.size} MB
                  </td>
                  <td className="tabular-nums whitespace-nowrap text-[var(--text-secondary)]">
                    {new Date(b.date).toLocaleString('th-TH')}
                  </td>
                  <td className="text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <a
                        href={buildApiUrl(
                          `/api/download?serverName=${encodeURIComponent(
                            serverName,
                          )}&type=backup&path=${encodeURIComponent(b.name)}`,
                        )}
                        className="btn btn-xs btn-secondary"
                      >
                        <Icons.Download size={13} />
                        <span>ดาวน์โหลด</span>
                      </a>
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-danger-outline"
                        onClick={() => handleDelete(b)}
                      >
                        <Icons.Trash size={13} />
                        <span>ลบ</span>
                      </TactileButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
