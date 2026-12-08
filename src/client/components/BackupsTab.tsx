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
        <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
          รองรับ Backup ครบทั้ง 3 โลกอัตโนมัติ (world, world_nether, world_the_end) โดยไม่ทำให้เว็บค้าง และเปิด save-on คืนอัตโนมัติเสมอ
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <TactileButton
            type="button"
            className="btn btn-primary"
            pending={backupRunning}
            pendingText="กำลังสตรีม Backup..."
            disabled={backupRunning}
            onClick={handleStartBackup}
          >
            <Icons.Archive size={16} />
            <span>สร้าง Backup ทันที</span>
          </TactileButton>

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
          <div className="rounded-lg border border-sky-500/35 bg-[#0d1218] p-3 space-y-2">
            <div className="flex items-center justify-between text-xs text-sky-200">
              <span>
                {activeJob?.step ||
                  'กำลังส่ง save-off / save-all และบีบอัดไฟล์แบบสตรีม...'}
              </span>
              <span className="tabular-nums">{activeJob?.progress ?? 20}%</span>
            </div>
            <GpuProgressBar
              indeterminate
              label="กำลังบีบอัดโลก Minecraft"
            />
          </div>
        ) : null}
      </div>

      <div className="panel p-0 overflow-hidden">
        {backups.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            ยังไม่มีไฟล์ Backup ในเซิร์ฟเวอร์นี้
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {backups.map((b) => (
              <div
                key={b.name}
                className="interactive-row flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="mono text-sm font-medium text-slate-100 truncate">
                    {b.name}
                  </div>
                  <div className="text-xs text-slate-400 tabular-nums mt-0.5">
                    {b.size} MB • {new Date(b.date).toLocaleString('th-TH')}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={buildApiUrl(
                      `/api/download?serverName=${encodeURIComponent(
                        serverName,
                      )}&type=backup&path=${encodeURIComponent(b.name)}`,
                    )}
                    className="btn btn-sm btn-secondary"
                  >
                    <Icons.Download size={14} />
                    <span>ดาวน์โหลด</span>
                  </a>
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-danger-outline"
                    onClick={() => handleDelete(b)}
                  >
                    <Icons.Trash size={14} />
                    <span>ลบ</span>
                  </TactileButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
