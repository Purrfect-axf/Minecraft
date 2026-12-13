import React, { useEffect, useRef, useState } from 'react';
import type {
  ScheduledTask,
  ScheduledTaskAction,
  ScheduledTaskScheduleType,
} from '../../../shared/types.ts';
import { apiDelete, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type { ConfirmDialogRequest, ConfirmDialogResult } from '../ConfirmDialog.tsx';
import type { ToastKind } from '../ToastHost.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

interface TaskFormPreset {
  name: string;
  action: ScheduledTaskAction;
  scheduleType: ScheduledTaskScheduleType;
  intervalMinutes?: number;
  dailyTime?: string;
  cronExpr?: string;
  keepBackups?: number;
  countdownSeconds?: number;
  warningMessage?: string;
  command?: string;
}

const PRESETS: ReadonlyArray<{ label: string; preset: TaskFormPreset }> = [
  {
    label: 'Backup ทุก 6 ชม. (เก็บ 5)',
    preset: {
      name: 'Backup ทุก 6 ชั่วโมง',
      action: 'backup',
      scheduleType: 'interval',
      intervalMinutes: 360,
      keepBackups: 5,
    },
  },
  {
    label: 'Restart 04:00 (เตือน 5 น.)',
    preset: {
      name: 'รีสตาร์ทประจำวัน 04:00',
      action: 'restart',
      scheduleType: 'daily',
      dailyTime: '04:00',
      countdownSeconds: 300,
      warningMessage: 'เซิร์ฟเวอร์กำลังจะรีสตาร์ทประจำวัน',
    },
  },
  {
    label: 'save-all ทุก 30 นาที',
    preset: {
      name: 'บันทึกโลก save-all อัตโนมัติ',
      action: 'command',
      scheduleType: 'interval',
      intervalMinutes: 30,
      command: 'save-all',
    },
  },
];

const INTERVAL_CHIPS = [
  { label: '30 น.', minutes: 30 },
  { label: '1 ชม.', minutes: 60 },
  { label: '6 ชม.', minutes: 360 },
  { label: '12 ชม.', minutes: 720 },
] as const;

function describeSchedule(task: ScheduledTask): string {
  if (task.scheduleType === 'interval' && task.intervalMinutes) {
    if (task.intervalMinutes >= 60 && task.intervalMinutes % 60 === 0) {
      return `ทุก ${task.intervalMinutes / 60} ชั่วโมง`;
    }
    return `ทุก ${task.intervalMinutes} นาที`;
  }
  if (task.scheduleType === 'daily' && task.dailyTime) {
    return `ทุกวันเวลา ${task.dailyTime} น.`;
  }
  if (task.scheduleType === 'cron' && task.cronExpr) {
    return `Cron: ${task.cronExpr}`;
  }
  return '-';
}

function describeAction(task: ScheduledTask): string {
  if (task.action === 'backup') {
    const keep = task.payload.keepBackups;
    return keep
      ? `Auto-Backup • เก็บล่าสุด ${keep} ไฟล์`
      : 'Auto-Backup';
  }
  if (task.action === 'restart') {
    const secs = task.payload.countdownSeconds ?? 0;
    return secs > 0
      ? `Auto-Restart • เตือนล่วงหน้า ${secs} วิ`
      : 'Auto-Restart (ทันที)';
  }
  return `คำสั่ง RCON: /${(task.payload.command || '').replace(/^\//, '')}`;
}

function ScheduleFormModal({
  open,
  serverName,
  editingTask,
  preset,
  submitting,
  onSubmittingChange,
  onCancel,
  onSaved,
  onToast,
}: {
  open: boolean;
  serverName: string;
  editingTask: ScheduledTask | null;
  preset: TaskFormPreset | null;
  submitting: boolean;
  onSubmittingChange: (busy: boolean) => void;
  onCancel: () => void;
  onSaved: () => Promise<void>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [name, setName] = useState('');
  const [action, setAction] = useState<ScheduledTaskAction>('backup');
  const [scheduleType, setScheduleType] =
    useState<ScheduledTaskScheduleType>('interval');
  const [intervalMinutes, setIntervalMinutes] = useState('360');
  const [dailyTime, setDailyTime] = useState('04:00');
  const [cronExpr, setCronExpr] = useState('0 4 * * *');
  const [keepBackups, setKeepBackups] = useState('5');
  const [countdownSeconds, setCountdownSeconds] = useState('300');
  const [warningMessage, setWarningMessage] = useState('');
  const [command, setCommand] = useState('save-all');

  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;

  // Effect 1: Reset form fields ONLY when modal opens for a task or preset (isolated from keydown/telemetry)
  useEffect(() => {
    if (!open) return;
    if (editingTask) {
      setName(editingTask.name);
      setAction(editingTask.action);
      setScheduleType(editingTask.scheduleType);
      setIntervalMinutes(String(editingTask.intervalMinutes ?? 60));
      setDailyTime(editingTask.dailyTime || '04:00');
      setCronExpr(editingTask.cronExpr || '0 4 * * *');
      setKeepBackups(
        editingTask.payload.keepBackups !== undefined
          ? String(editingTask.payload.keepBackups)
          : '',
      );
      setCountdownSeconds(String(editingTask.payload.countdownSeconds ?? 0));
      setWarningMessage(editingTask.payload.warningMessage || '');
      setCommand(editingTask.payload.command || 'save-all');
    } else if (preset) {
      setName(preset.name);
      setAction(preset.action);
      setScheduleType(preset.scheduleType);
      setIntervalMinutes(String(preset.intervalMinutes ?? 60));
      setDailyTime(preset.dailyTime || '04:00');
      setCronExpr(preset.cronExpr || '0 4 * * *');
      setKeepBackups(
        preset.keepBackups !== undefined ? String(preset.keepBackups) : '',
      );
      setCountdownSeconds(String(preset.countdownSeconds ?? 300));
      setWarningMessage(preset.warningMessage || '');
      setCommand(preset.command || 'save-all');
    } else {
      setName('');
      setAction('backup');
      setScheduleType('interval');
      setIntervalMinutes('360');
      setDailyTime('04:00');
      setCronExpr('0 4 * * *');
      setKeepBackups('5');
      setCountdownSeconds('300');
      setWarningMessage('');
      setCommand('save-all');
    }
  }, [open, editingTask, preset]);

  // Effect 2: Keyboard Escape listener strictly decoupled from form inputs
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        if (!submittingRef.current) onCancelRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      onToast('error', 'กรุณาระบุชื่องาน (ไม่เกิน 80 ตัวอักษร)');
      return;
    }

    const body: Record<string, unknown> = {
      name: cleanName,
      action,
      scheduleType,
      enabled: editingTask ? editingTask.enabled : true,
    };

    if (scheduleType === 'interval') {
      const mins = Number.parseInt(intervalMinutes.trim(), 10);
      if (!Number.isInteger(mins) || mins < 5 || mins > 10080) {
        onToast('error', 'ระยะเวลาต้องอยู่ระหว่าง 5 ถึง 10,080 นาที');
        return;
      }
      body.intervalMinutes = mins;
    } else if (scheduleType === 'daily') {
      const trimmedTime = dailyTime.trim();
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmedTime)) {
        onToast('error', 'กรุณาเลือกเวลาให้ถูกต้อง (เช่น 04:00)');
        return;
      }
      body.dailyTime = trimmedTime;
    } else if (scheduleType === 'cron') {
      const trimmedCron = cronExpr.trim();
      if (trimmedCron.split(/\s+/).length !== 5) {
        onToast('error', 'รูปแบบ Cron ไม่ถูกต้อง กรุณาระบุให้ครบ 5 ช่อง เช่น 0 4 * * *');
        return;
      }
      body.cronExpr = trimmedCron;
    }

    if (action === 'backup') {
      const trimmedKeep = keepBackups.trim();
      if (trimmedKeep) {
        const keep = Number.parseInt(trimmedKeep, 10);
        if (!Number.isInteger(keep) || keep < 1 || keep > 1000) {
          onToast('error', 'จำนวนไฟล์ที่เก็บไว้ต้องอยู่ระหว่าง 1–1000');
          return;
        }
        body.payload = { keepBackups: keep };
      } else {
        body.payload = {};
      }
    } else if (action === 'restart') {
      const secs = Number.parseInt(countdownSeconds.trim() || '0', 10);
      if (!Number.isInteger(secs) || secs < 0 || secs > 300) {
        onToast('error', 'เวลานับถอยหลังต้องอยู่ระหว่าง 0–300 วินาที');
        return;
      }
      body.payload = {
        countdownSeconds: secs,
        ...(warningMessage.trim()
          ? { warningMessage: warningMessage.trim() }
          : {}),
      };
    } else if (action === 'command') {
      if (/[\r\n\0]/.test(command)) {
        onToast('error', 'คำสั่งต้องไม่มีอักขระขึ้นบรรทัดใหม่');
        return;
      }
      const trimmedCmd = command.trim();
      if (!trimmedCmd || trimmedCmd.length > 500) {
        onToast('error', 'กรุณาระบุคำสั่งเซิร์ฟเวอร์ (ไม่เกิน 500 ตัวอักษร)');
        return;
      }
      body.payload = { command: trimmedCmd };
    }

    onSubmittingChange(true);
    try {
      if (editingTask) {
        await apiPut(
          `/api/servers/${encodeURIComponent(serverName)}/schedules/${encodeURIComponent(editingTask.id)}`,
          body,
        );
        onToast('success', `อัปเดตงาน "${cleanName}" แล้ว`);
      } else {
        await apiPost(
          `/api/servers/${encodeURIComponent(serverName)}/schedules`,
          body,
        );
        onToast('success', `สร้างงาน "${cleanName}" แล้ว`);
      }
      await onSaved();
      onCancel();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      onSubmittingChange(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sched-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="modal-box max-w-lg p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-default)]">
          <h2 id="sched-modal-title" className="text-base font-semibold m-0">
            {editingTask ? 'แก้ไขงานตั้งเวลา' : 'สร้างงานตั้งเวลาใหม่'}
          </h2>
          <button
            type="button"
            className="btn-icon"
            disabled={submitting}
            onClick={onCancel}
            aria-label="ปิดหน้าต่างงานตั้งเวลา"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto pr-1 pt-3 space-y-4">
          <div>
            <label
              htmlFor="sched-task-name"
              className="block text-xs font-semibold text-slate-200 mb-1.5"
            >
              ชื่องาน *
            </label>
            <input
              id="sched-task-name"
              type="text"
              maxLength={80}
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="เช่น สำรองโลกทุก 6 ชั่วโมง"
            />
          </div>

          {/* 3 Action Types */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              ประเภทงาน *
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'backup', label: 'Auto-Backup' },
                  { id: 'restart', label: 'Auto-Restart' },
                  { id: 'command', label: 'คำสั่ง RCON ซ้ำ' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAction(opt.id)}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                    action === opt.id
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                      : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {action === 'backup' ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-1.5">
                <label
                  htmlFor="sched-keep-backups"
                  className="block text-xs font-medium text-slate-200"
                >
                  เก็บไฟล์ล่าสุดไว้ไม่เกิน (ไฟล์ — เว้นว่างหากไม่ลบอัตโนมัติ)
                </label>
                <input
                  id="sched-keep-backups"
                  type="number"
                  min={1}
                  max={1000}
                  className="input"
                  value={keepBackups}
                  onChange={(e) => setKeepBackups(e.target.value)}
                  placeholder="เช่น 5"
                />
                <p className="text-[11px] text-slate-400 m-0">
                  ลบเฉพาะไฟล์ world_*.zip ที่เก่าที่สุดเกินจำนวน (ไม่ลบไฟล์ Backup ที่ตั้งชื่อเอง)
                </p>
              </div>
            ) : action === 'restart' ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2.5">
                <div>
                  <label
                    htmlFor="sched-countdown"
                    className="block text-xs font-medium text-slate-200 mb-1"
                  >
                    เวลานับถอยหลังเตือนผู้เล่นในเกม (0–300 วินาที)
                  </label>
                  <input
                    id="sched-countdown"
                    type="number"
                    min={0}
                    max={300}
                    className="input"
                    value={countdownSeconds}
                    onChange={(e) => setCountdownSeconds(e.target.value)}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sched-warn-msg"
                    className="block text-xs font-medium text-slate-200 mb-1"
                  >
                    ข้อความเตือนในเกม (ไม่บังคับ)
                  </label>
                  <input
                    id="sched-warn-msg"
                    type="text"
                    maxLength={160}
                    className="input"
                    value={warningMessage}
                    onChange={(e) => setWarningMessage(e.target.value)}
                    placeholder="เช่น เซิร์ฟเวอร์จะรีสตาร์ทประจำวัน"
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-1.5">
                <label
                  htmlFor="sched-rcon-cmd"
                  className="block text-xs font-medium text-slate-200"
                >
                  คำสั่งที่ต้องการส่ง (ไม่ต้องใส่ / นำหน้า, สูงสุด 500 ตัวอักษร)
                </label>
                <input
                  id="sched-rcon-cmd"
                  type="text"
                  maxLength={500}
                  className="input mono"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="เช่น save-all หรือ say กิจกรรมเริ่มใน 10 นาที"
                />
              </div>
            )}
          </div>

          {/* 3 Schedule Modes */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              รูปแบบเวลา *
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'interval', label: 'ทุก N นาที' },
                  { id: 'daily', label: 'รายวัน' },
                  { id: 'cron', label: 'Cron 5 ช่อง' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScheduleType(opt.id)}
                  className={`px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors ${
                    scheduleType === opt.id
                      ? 'border-blue-400 bg-blue-500/20 text-blue-100'
                      : 'border-[var(--border-default)] bg-[var(--bg-input)] text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {scheduleType === 'interval' ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {INTERVAL_CHIPS.map((c) => (
                    <button
                      key={c.minutes}
                      type="button"
                      onClick={() => setIntervalMinutes(String(c.minutes))}
                      className={`px-2 py-1 rounded text-xs border ${
                        intervalMinutes === String(c.minutes)
                          ? 'border-blue-400 bg-blue-500/20 text-blue-200'
                          : 'border-[var(--border-default)] bg-slate-900 text-slate-300'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={5}
                  max={10080}
                  aria-label="ระยะเวลาเป็นนาที"
                  className="input tabular-nums"
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(e.target.value)}
                />
              </div>
            ) : scheduleType === 'daily' ? (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-1.5">
                <label
                  htmlFor="sched-daily-time"
                  className="block text-xs font-medium text-slate-200"
                >
                  เวลาที่ทำงานทุกวัน (เวลาท้องถิ่นเครื่อง)
                </label>
                <input
                  id="sched-daily-time"
                  type="time"
                  className="input tabular-nums"
                  value={dailyTime}
                  onChange={(e) => setDailyTime(e.target.value)}
                />
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 space-y-1.5">
                <label
                  htmlFor="sched-cron-expr"
                  className="block text-xs font-medium text-slate-200"
                >
                  Cron Expression (5 ช่อง: นาที ชั่วโมง วัน เดือน วันในสัปดาห์)
                </label>
                <input
                  id="sched-cron-expr"
                  type="text"
                  className="input mono"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="0 4 * * *"
                />
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-default)]">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={submitting}
              onClick={onCancel}
            >
              ยกเลิก
            </TactileButton>
            <TactileButton
              type="submit"
              className="btn btn-sm btn-primary"
              pending={submitting}
            >
              <Icons.Check size={14} />
              <span>{editingTask ? 'บันทึกการแก้ไข' : 'สร้างงานตั้งเวลา'}</span>
            </TactileButton>
          </div>
        </form>
      </div>
    </div>
  );
}

export function SchedulerView({
  serverName,
  tasks,
  loading,
  onReload,
  onConfirm,
  onToast,
}: {
  serverName: string;
  tasks: ScheduledTask[];
  loading: boolean;
  onReload: () => Promise<void>;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<ScheduledTask | null>(null);
  const [formPreset, setFormPreset] = useState<TaskFormPreset | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [togglingTaskId, setTogglingTaskId] = useState<string | null>(null);

  const openCreateBlank = () => {
    setEditingTask(null);
    setFormPreset(null);
    setFormOpen(true);
  };

  const openPresetModal = (preset: TaskFormPreset) => {
    setEditingTask(null);
    setFormPreset(preset);
    setFormOpen(true);
  };

  const openEditModal = (task: ScheduledTask) => {
    setFormPreset(null);
    setEditingTask(task);
    setFormOpen(true);
  };

  const handleToggleEnabled = async (task: ScheduledTask) => {
    if (togglingTaskId) return;
    const nextEnabled = !task.enabled;
    setTogglingTaskId(task.id);
    try {
      await apiPut(
        `/api/servers/${encodeURIComponent(serverName)}/schedules/${encodeURIComponent(task.id)}`,
        { enabled: nextEnabled },
      );
      onToast(
        'success',
        `${nextEnabled ? 'เปิด' : 'ปิด'}ใช้งาน "${task.name}" แล้ว`,
      );
      await onReload();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setTogglingTaskId(null);
    }
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (runningTaskId) return;
    if (task.action === 'restart' || task.action === 'command') {
      const ok = await onConfirm({
        title: `ยืนยันรันงาน "${task.name}" ทันที`,
        description:
          task.action === 'restart'
            ? `ต้องการสั่งรันงานรีสตาร์ทเซิร์ฟเวอร์ "${task.name}" ทันทีตอนนี้ใช่หรือไม่?`
            : `ต้องการส่งคำสั่ง "${task.payload.command}" ไปยังเซิร์ฟเวอร์ทันทีใช่หรือไม่?`,
        confirmLabel: 'รันทันที',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }

    setRunningTaskId(task.id);
    try {
      const res = await apiPost<{ task: ScheduledTask }>(
        `/api/servers/${encodeURIComponent(serverName)}/schedules/${encodeURIComponent(task.id)}/run`,
      );
      if (res.task.lastStatus === 'skipped') {
        onToast('warning', res.task.lastMessage || 'ข้ามการทำงาน');
      } else {
        onToast('success', res.task.lastMessage || `รัน "${task.name}" สำเร็จ`);
      }
      await onReload();
    } catch (err) {
      onToast('error', (err as Error).message);
      await onReload();
    } finally {
      setRunningTaskId(null);
    }
  };

  const handleDeleteTask = async (task: ScheduledTask) => {
    const ok = await onConfirm({
      title: 'ลบงานตั้งเวลา',
      description: `ต้องการลบงาน "${task.name}" ออกจากตารางตั้งเวลาของ ${serverName} ใช่หรือไม่?`,
      confirmLabel: 'ลบงานตั้งเวลา',
      variant: 'danger',
    });
    if (!ok.confirmed) return;

    try {
      await apiDelete(
        `/api/servers/${encodeURIComponent(serverName)}/schedules/${encodeURIComponent(task.id)}`,
      );
      onToast('success', `ลบงาน "${task.name}" แล้ว`);
      await onReload();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + 1-Click Presets */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold m-0">
            ตั้งเวลาอัตโนมัติ ({tasks.length})
          </h3>
          <div className="flex items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              pending={loading}
              onClick={onReload}
            >
              <Icons.Refresh size={14} />
              <span>รีเฟรช</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={openCreateBlank}
            >
              <Icons.Plus size={14} />
              <span>สร้างงาน</span>
            </TactileButton>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/80">
          <span className="text-xs text-slate-400">Preset 1 คลิก:</span>
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => openPresetModal(p.preset)}
              className="px-2.5 py-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] text-xs text-slate-200 hover:border-emerald-400/70 transition-colors"
            >
              + {p.label}
            </button>
          ))}
        </div>
      </section>

      {/* Task List */}
      {loading && tasks.length === 0 ? (
        <div className="space-y-2 animate-pulse">
          <div className="h-24 rounded-lg bg-[var(--bg-elevated)]" />
          <div className="h-24 rounded-lg bg-[var(--bg-elevated)]" />
        </div>
      ) : tasks.length === 0 ? (
        <div className="panel py-10 text-center space-y-3">
          <div className="text-sm font-medium text-slate-200">
            ยังไม่มีงานตั้งเวลาอัตโนมัติ
          </div>
          <div className="text-xs text-slate-400">
            เลือก Preset ด้านล่างเพื่อสร้างงานอัตโนมัติได้ทันที
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {PRESETS.map((p) => (
              <TactileButton
                key={p.label}
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => openPresetModal(p.preset)}
              >
                <Icons.Plus size={14} />
                <span>{p.label}</span>
              </TactileButton>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {tasks.map((task) => {
            const isToggling = togglingTaskId === task.id;
            const isRunning = runningTaskId === task.id;
            const statusBadge =
              task.lastStatus === 'success' ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                  สำเร็จ
                </span>
              ) : task.lastStatus === 'skipped' ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200">
                  ข้าม
                </span>
              ) : task.lastStatus === 'error' ? (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-500/15 border border-red-500/35 text-red-200">
                  ล้มเหลว
                </span>
              ) : null;

            return (
              <div
                key={task.id}
                className={`panel flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  !task.enabled ? 'opacity-75' : ''
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={`เปิด/ปิด ${task.name}`}
                    disabled={isToggling}
                    onClick={() => handleToggleEnabled(task)}
                    className={`content-toggle mt-0.5 shrink-0 ${
                      task.enabled ? 'is-on' : ''
                    } ${isToggling ? 'is-pending' : ''}`}
                  >
                    <span className="content-toggle-thumb" />
                  </button>

                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100 truncate">
                        {task.name}
                      </span>
                      {statusBadge}
                    </div>
                    <div className="text-xs text-slate-300 break-words">
                      {describeAction(task)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                      <span>{describeSchedule(task)}</span>
                      <span>•</span>
                      <span>
                        รันถัดไป:{' '}
                        {task.enabled && task.nextRunAt
                          ? new Date(task.nextRunAt).toLocaleString('th-TH')
                          : 'ปิดชั่วคราว'}
                      </span>
                      {task.lastRunAt ? (
                        <>
                          <span>•</span>
                          <span>
                            ล่าสุด: {new Date(task.lastRunAt).toLocaleString('th-TH')}
                          </span>
                        </>
                      ) : null}
                    </div>
                    {task.lastMessage ? (
                      <div className="text-[11px] text-slate-400 break-words">
                        ผลล่าสุด: {task.lastMessage}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-primary"
                    pending={isRunning}
                    pendingText="กำลังรัน..."
                    disabled={Boolean(runningTaskId)}
                    onClick={() => handleRunNow(task)}
                  >
                    <Icons.Play size={12} />
                    <span>รันทันที</span>
                  </TactileButton>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => openEditModal(task)}
                  >
                    <Icons.Edit size={12} />
                    <span>แก้ไข</span>
                  </TactileButton>
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-danger"
                    onClick={() => handleDeleteTask(task)}
                    aria-label={`ลบ ${task.name}`}
                  >
                    <Icons.Trash size={12} />
                  </TactileButton>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ScheduleFormModal
        open={formOpen}
        serverName={serverName}
        editingTask={editingTask}
        preset={formPreset}
        submitting={submitting}
        onSubmittingChange={setSubmitting}
        onCancel={() => setFormOpen(false)}
        onSaved={onReload}
        onToast={onToast}
      />
    </div>
  );
}
