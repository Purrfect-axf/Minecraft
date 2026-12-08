import crypto from 'node:crypto';
import fs from 'node:fs';
import type {
  ScheduledTask,
  ScheduledTaskAction,
  ScheduledTaskPayload,
  ScheduledTaskScheduleType,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { BackupService } from './backup-service.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ProcessManager } from './process-manager.ts';

const ALLOWED_ACTIONS = new Set<ScheduledTaskAction>([
  'backup',
  'restart',
  'command',
]);
const ALLOWED_SCHEDULE_TYPES = new Set<ScheduledTaskScheduleType>([
  'interval',
  'daily',
  'cron',
]);

const RESTART_MILESTONES = [300, 180, 120, 60, 30, 10, 5, 4, 3, 2, 1];

interface ParsedCronField {
  wildcard: boolean;
  values: Set<number>;
}

function parseCronField(
  expr: string,
  min: number,
  max: number,
  label: string,
  allowSevenAsZero = false,
): ParsedCronField {
  const raw = expr.trim();
  if (!raw) {
    throw new Error(`Cron field "${label}" ว่างเปล่า`);
  }
  const wildcard = raw === '*';
  const values = new Set<number>();

  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) {
      throw new Error(`รูปแบบ Cron "${label}" ไม่ถูกต้อง: ${expr}`);
    }

    const slashParts = token.split('/');
    if (slashParts.length > 2) {
      throw new Error(`รูปแบบ Cron "${label}" ไม่ถูกต้อง: ${token}`);
    }
    const rangePart = slashParts[0].trim();
    const step = slashParts[1] !== undefined ? Number(slashParts[1].trim()) : 1;
    if (!Number.isInteger(step) || step < 1 || step > max - min + 1) {
      throw new Error(`ค่า step ใน Cron "${label}" ไม่ถูกต้อง: ${token}`);
    }

    let start = min;
    let end = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const dashParts = rangePart.split('-');
        if (dashParts.length !== 2) {
          throw new Error(`ช่วงค่าใน Cron "${label}" ไม่ถูกต้อง: ${token}`);
        }
        start = Number(dashParts[0].trim());
        end = Number(dashParts[1].trim());
      } else {
        start = Number(rangePart);
        end = rangePart === '*' ? max : start;
      }
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(`ค่าใน Cron "${label}" อยู่นอกช่วง (${min}-${max}): ${token}`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }

  return { wildcard, values };
}

export interface ParsedCronExpression {
  minute: ParsedCronField;
  hour: ParsedCronField;
  dom: ParsedCronField;
  month: ParsedCronField;
  dow: ParsedCronField;
}

export function parseCronExpression(expr: string): ParsedCronExpression {
  const parts = String(expr || '')
    .trim()
    .split(/\s+/);
  if (parts.length !== 5) {
    throw new Error('Cron expression ต้องมีครบ 5 ช่อง (นาที ชั่วโมง วัน เดือน วันในสัปดาห์)');
  }
  return {
    minute: parseCronField(parts[0], 0, 59, 'minute'),
    hour: parseCronField(parts[1], 0, 23, 'hour'),
    dom: parseCronField(parts[2], 1, 31, 'day-of-month'),
    month: parseCronField(parts[3], 1, 12, 'month'),
    dow: parseCronField(parts[4], 0, 7, 'day-of-week', true),
  };
}

export function formatCountdownLabel(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60} นาที`;
  }
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins} นาที ${secs} วินาที`;
  }
  return `${seconds} วินาที`;
}

export class SchedulerNotFoundError extends Error {
  public readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = 'SchedulerNotFoundError';
  }
}

export interface ScheduleInputPayload {
  name?: unknown;
  action?: unknown;
  scheduleType?: unknown;
  intervalMinutes?: unknown;
  dailyTime?: unknown;
  cronExpr?: unknown;
  payload?: unknown;
  enabled?: unknown;
}

export class SchedulerService {
  private readonly db: DashboardDatabase;
  private readonly serverPaths: ServerPaths;
  private readonly backupService: BackupService;
  private readonly processManager: ProcessManager;
  private readonly notificationBus?: NotificationBus;
  private readonly runningTaskIds = new Set<string>();
  private readonly pendingCancelFns = new Set<() => void>();
  private readonly nowFn: () => Date;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private isShuttingDown = false;

  constructor({
    db,
    serverPaths,
    backupService,
    processManager,
    notificationBus,
    tickIntervalMs = 15_000,
    nowFn = () => new Date(),
  }: {
    db: DashboardDatabase;
    serverPaths: ServerPaths;
    backupService: BackupService;
    processManager: ProcessManager;
    notificationBus?: NotificationBus;
    tickIntervalMs?: number;
    nowFn?: () => Date;
  }) {
    this.db = db;
    this.serverPaths = serverPaths;
    this.backupService = backupService;
    this.processManager = processManager;
    this.notificationBus = notificationBus;
    this.nowFn = nowFn;

    if (tickIntervalMs > 0) {
      this.tickTimer = setInterval(() => {
        void this.tick().catch(() => {});
      }, tickIntervalMs);
      if (typeof this.tickTimer.unref === 'function') {
        this.tickTimer.unref();
      }
    }
  }

  isTaskRunning(taskId: string): boolean {
    return this.runningTaskIds.has(taskId);
  }

  shutdown(): void {
    this.isShuttingDown = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const cancel of this.pendingCancelFns) {
      cancel();
    }
    this.pendingCancelFns.clear();
  }

  private waitCancellable(ms: number): Promise<boolean> {
    if (this.isShuttingDown) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(!this.isShuttingDown);

    return new Promise<boolean>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.pendingCancelFns.delete(cancel);
        resolve(!this.isShuttingDown);
      }, ms);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      const cancel = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.pendingCancelFns.delete(cancel);
        resolve(false);
      };

      this.pendingCancelFns.add(cancel);
    });
  }

  computeNextRunAt(
    schedule: {
      scheduleType: ScheduledTaskScheduleType;
      intervalMinutes: number | null;
      dailyTime: string | null;
      cronExpr: string | null;
    },
    fromDate: Date = this.nowFn(),
  ): string {
    if (schedule.scheduleType === 'interval') {
      const mins = Number(schedule.intervalMinutes);
      if (!Number.isInteger(mins) || mins < 5 || mins > 10080) {
        throw new Error('ระยะเวลาแบบ Interval ต้องอยู่ระหว่าง 5–10,080 นาที');
      }
      return new Date(fromDate.getTime() + mins * 60_000).toISOString();
    }

    if (schedule.scheduleType === 'daily') {
      const raw = String(schedule.dailyTime || '').trim();
      const match = raw.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
      if (!match) {
        throw new Error('เวลาแบบรายวันต้องอยู่ในรูปแบบ HH:MM (00:00–23:59)');
      }
      const hour = Number.parseInt(match[1], 10);
      const minute = Number.parseInt(match[2], 10);
      const next = new Date(
        fromDate.getFullYear(),
        fromDate.getMonth(),
        fromDate.getDate(),
        hour,
        minute,
        0,
        0,
      );
      if (next.getTime() <= fromDate.getTime()) {
        next.setDate(next.getDate() + 1);
      }
      return next.toISOString();
    }

    if (schedule.scheduleType === 'cron') {
      const parsed = parseCronExpression(schedule.cronExpr || '');
      const cursor = new Date(
        Math.floor(fromDate.getTime() / 60_000) * 60_000 + 60_000,
      );
      const limitTs = cursor.getTime() + 366 * 24 * 60 * 60_000;

      while (cursor.getTime() <= limitTs) {
        const month = cursor.getMonth() + 1;
        if (!parsed.month.values.has(month)) {
          cursor.setMonth(cursor.getMonth() + 1, 1);
          cursor.setHours(0, 0, 0, 0);
          continue;
        }

        const domMatch = parsed.dom.values.has(cursor.getDate());
        const dowMatch = parsed.dow.values.has(cursor.getDay());
        const dayMatched =
          !parsed.dom.wildcard && !parsed.dow.wildcard
            ? domMatch || dowMatch
            : domMatch && dowMatch;
        if (!dayMatched) {
          cursor.setDate(cursor.getDate() + 1);
          cursor.setHours(0, 0, 0, 0);
          continue;
        }

        if (!parsed.hour.values.has(cursor.getHours())) {
          cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
          continue;
        }

        if (!parsed.minute.values.has(cursor.getMinutes())) {
          cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
          continue;
        }

        return cursor.toISOString();
      }

      throw new Error('ไม่สามารถคำนวณเวลารอบถัดไปจาก Cron expression นี้ได้');
    }

    throw new Error(`ไม่รู้จักรูปแบบการตั้งเวลา: ${String(schedule.scheduleType)}`);
  }

  private assertServerExists(serverName: string): void {
    const dir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(dir)) {
      throw new SchedulerNotFoundError('ไม่พบเซิร์ฟเวอร์');
    }
  }

  private validateTaskFields(
    input: ScheduleInputPayload,
    existing?: ScheduledTask,
  ): {
    name: string;
    action: ScheduledTaskAction;
    scheduleType: ScheduledTaskScheduleType;
    intervalMinutes: number | null;
    dailyTime: string | null;
    cronExpr: string | null;
    payload: ScheduledTaskPayload;
    enabled: boolean;
  } {
    const rawName = input.name !== undefined ? input.name : existing?.name;
    if (typeof rawName !== 'string' || !rawName.trim()) {
      throw new Error('กรุณาระบุชื่องานตั้งเวลา');
    }
    if (/[\r\n\0]/.test(rawName)) {
      throw new Error('ชื่องานต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ null byte');
    }
    const name = rawName.trim();
    if (name.length > 80) {
      throw new Error('ชื่องานต้องยาวไม่เกิน 80 ตัวอักษร');
    }

    const action = (
      input.action !== undefined ? input.action : existing?.action
    ) as ScheduledTaskAction;
    if (!ALLOWED_ACTIONS.has(action)) {
      throw new Error('ประเภทคำสั่งงานไม่ถูกต้อง (รองรับ backup, restart, command)');
    }

    const scheduleType = (
      input.scheduleType !== undefined
        ? input.scheduleType
        : existing?.scheduleType
    ) as ScheduledTaskScheduleType;
    if (!ALLOWED_SCHEDULE_TYPES.has(scheduleType)) {
      throw new Error('รูปแบบเวลาไม่ถูกต้อง (รองรับ interval, daily, cron)');
    }

    let intervalMinutes: number | null = null;
    let dailyTime: string | null = null;
    let cronExpr: string | null = null;

    if (scheduleType === 'interval') {
      const rawInt =
        input.intervalMinutes !== undefined
          ? input.intervalMinutes
          : existing?.intervalMinutes;
      const num = Number(rawInt);
      if (!Number.isInteger(num) || num < 5 || num > 10080) {
        throw new Error('ระยะเวลาแบบ Interval ต้องเป็นจำนวนเต็ม 5–10,080 นาที');
      }
      intervalMinutes = num;
    } else if (scheduleType === 'daily') {
      const rawTime =
        input.dailyTime !== undefined ? input.dailyTime : existing?.dailyTime;
      const trimmed = typeof rawTime === 'string' ? rawTime.trim() : '';
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed)) {
        throw new Error('เวลาแบบรายวันต้องอยู่ในรูปแบบ HH:MM (00:00–23:59)');
      }
      dailyTime = trimmed;
    } else if (scheduleType === 'cron') {
      const rawCron =
        input.cronExpr !== undefined ? input.cronExpr : existing?.cronExpr;
      const trimmed = typeof rawCron === 'string' ? rawCron.trim() : '';
      parseCronExpression(trimmed);
      cronExpr = trimmed;
    }

    const rawPayloadObj = (
      input.payload !== undefined
        ? input.payload && typeof input.payload === 'object'
          ? input.payload
          : {}
        : existing?.payload ?? {}
    ) as Record<string, unknown>;

    const payload: ScheduledTaskPayload = {};

    if (action === 'backup') {
      if (
        rawPayloadObj.keepBackups !== undefined &&
        rawPayloadObj.keepBackups !== null &&
        rawPayloadObj.keepBackups !== ''
      ) {
        const keep = Number(rawPayloadObj.keepBackups);
        if (!Number.isInteger(keep) || keep < 1 || keep > 1000) {
          throw new Error('จำนวน Backup ที่เก็บไว้ต้องอยู่ระหว่าง 1–1000');
        }
        payload.keepBackups = keep;
      }
    } else if (action === 'restart') {
      const rawSec = rawPayloadObj.countdownSeconds;
      if (rawSec !== undefined && rawSec !== null && rawSec !== '') {
        const secs = Number(rawSec);
        if (!Number.isInteger(secs) || secs < 0 || secs > 300) {
          throw new Error('เวลานับถอยหลังก่อนรีสตาร์ทต้องอยู่ระหว่าง 0–300 วินาที');
        }
        payload.countdownSeconds = secs;
      } else {
        payload.countdownSeconds = 0;
      }

      if (typeof rawPayloadObj.warningMessage === 'string') {
        const cleanMsg = rawPayloadObj.warningMessage.replace(/[\r\n\0]+/g, ' ').trim();
        if (cleanMsg.length > 160) {
          throw new Error('ข้อความแจ้งเตือนต้องยาวไม่เกิน 160 ตัวอักษร');
        }
        if (cleanMsg) {
          payload.warningMessage = cleanMsg;
        }
      }
    } else if (action === 'command') {
      const rawCmd = rawPayloadObj.command;
      if (typeof rawCmd !== 'string') {
        throw new Error('กรุณาระบุคำสั่งเซิร์ฟเวอร์');
      }
      if (/[\r\n\0]/.test(rawCmd)) {
        throw new Error('คำสั่งต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ null byte');
      }
      const trimmedCmd = rawCmd.trim();
      if (!trimmedCmd) {
        throw new Error('คำสั่งเซิร์ฟเวอร์ห้ามว่างเปล่า');
      }
      if (trimmedCmd.length > 500) {
        throw new Error('คำสั่งเซิร์ฟเวอร์ต้องยาวไม่เกิน 500 ตัวอักษร');
      }
      payload.command = trimmedCmd;
    }

    const enabled =
      input.enabled !== undefined
        ? Boolean(input.enabled)
        : existing
          ? existing.enabled
          : true;

    return {
      name,
      action,
      scheduleType,
      intervalMinutes,
      dailyTime,
      cronExpr,
      payload,
      enabled,
    };
  }

  listTasks(serverName: string): ScheduledTask[] {
    this.assertServerExists(serverName);
    return this.db.listScheduledTasks(serverName);
  }

  createTask(serverName: string, input: ScheduleInputPayload): ScheduledTask {
    this.assertServerExists(serverName);
    const validated = this.validateTaskFields(input);
    const now = this.nowFn();
    const nowIso = now.toISOString();
    const nextRunAt = validated.enabled
      ? this.computeNextRunAt(validated, now)
      : null;

    const task: ScheduledTask = {
      id: crypto.randomUUID(),
      serverName,
      name: validated.name,
      action: validated.action,
      scheduleType: validated.scheduleType,
      intervalMinutes: validated.intervalMinutes,
      dailyTime: validated.dailyTime,
      cronExpr: validated.cronExpr,
      payload: validated.payload,
      enabled: validated.enabled,
      lastRunAt: null,
      lastStatus: null,
      lastMessage: null,
      nextRunAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return this.db.createScheduledTask(task);
  }

  updateTask(
    serverName: string,
    id: string,
    input: ScheduleInputPayload,
  ): ScheduledTask {
    this.assertServerExists(serverName);
    const existing = this.db.getScheduledTask(id, serverName);
    if (!existing) {
      throw new SchedulerNotFoundError('ไม่พบงานตั้งเวลานี้');
    }

    const validated = this.validateTaskFields(input, existing);
    const now = this.nowFn();
    const nextRunAt = validated.enabled
      ? this.computeNextRunAt(validated, now)
      : null;

    const updated = this.db.updateScheduledTask(serverName, id, {
      ...validated,
      nextRunAt,
      updatedAt: now.toISOString(),
    });
    if (!updated) {
      throw new SchedulerNotFoundError('ไม่พบงานตั้งเวลานี้');
    }
    return updated;
  }

  deleteTask(serverName: string, id: string): void {
    this.assertServerExists(serverName);
    const deleted = this.db.deleteScheduledTask(serverName, id);
    if (deleted === 0) {
      throw new SchedulerNotFoundError('ไม่พบงานตั้งเวลานี้');
    }
  }

  async tick(): Promise<void> {
    if (this.isShuttingDown) return;
    const nowMs = this.nowFn().getTime();
    const enabledTasks = this.db.listEnabledScheduledTasks();

    const dueTasks = enabledTasks.filter((t) => {
      if (!t.nextRunAt || this.runningTaskIds.has(t.id)) return false;
      const dueMs = Date.parse(t.nextRunAt);
      return Number.isFinite(dueMs) && dueMs <= nowMs;
    });

    await Promise.allSettled(
      dueTasks.map((task) =>
        this.executeTask(task.id, { trigger: 'schedule' }).catch(() => {}),
      ),
    );
  }

  private async announceRestartCountdown(
    serverName: string,
    secondsRemaining: number,
    customWarning?: string,
  ): Promise<void> {
    const baseText =
      customWarning?.trim() ||
      `เซิร์ฟเวอร์จะรีสตาร์ทในอีก ${formatCountdownLabel(secondsRemaining)}`;
    const fullText = customWarning?.trim()
      ? `${customWarning.trim()} (${formatCountdownLabel(secondsRemaining)})`
      : baseText;

    const titlePayload = JSON.stringify({
      text: fullText,
      color: 'gold',
    });

    try {
      await this.processManager.sendCommand(
        serverName,
        `title @a title ${titlePayload}`,
      );
      await this.processManager.sendCommand(serverName, `say [Auto] ${fullText}`);
    } catch {
      // Best-effort countdown announcement
    }
  }

  async executeTask(
    taskId: string,
    {
      trigger = 'manual',
      serverName,
    }: { trigger?: 'manual' | 'schedule'; serverName?: string } = {},
  ): Promise<ScheduledTask> {
    const task = this.db.getScheduledTask(taskId, serverName);
    if (!task) {
      throw new SchedulerNotFoundError('ไม่พบงานตั้งเวลานี้');
    }

    if (this.runningTaskIds.has(task.id)) {
      throw new Error('งานนี้กำลังทำงานอยู่แล้ว');
    }

    this.runningTaskIds.add(task.id);
    const runStart = this.nowFn();
    const runAtIso = runStart.toISOString();
    const nextRunAt =
      task.enabled && trigger === 'schedule'
        ? this.computeNextRunAt(task, runStart)
        : task.nextRunAt;

    if (trigger === 'schedule' && task.enabled) {
      this.db.updateScheduledTask(task.serverName, task.id, {
        nextRunAt,
        updatedAt: runAtIso,
      });
    }

    try {
      if (task.action === 'backup') {
        const result = await this.backupService.createBackup(task.serverName);
        let msg = `Backup สำเร็จ (${result.fileName})`;
        if (task.payload.keepBackups && task.payload.keepBackups >= 1) {
          const pruned = await this.backupService.pruneOldBackups(
            task.serverName,
            task.payload.keepBackups,
          );
          if (pruned.deleted.length > 0) {
            msg += ` และลบไฟล์เก่า ${pruned.deleted.length} ไฟล์`;
          }
        }

        const updated = this.db.updateScheduledTask(task.serverName, task.id, {
          lastRunAt: runAtIso,
          lastStatus: 'success',
          lastMessage: msg,
          nextRunAt,
          updatedAt: this.nowFn().toISOString(),
        });
        this.recordSchedulerAudit(task, 'scheduler.run', 'success', msg, {
          trigger,
          fileName: result.fileName,
        });
        this.notificationBus?.push(
          'success',
          `งานตั้งเวลา: ${task.name}`,
          `${task.serverName}: ${msg}`,
        );
        return updated ?? task;
      }

      if (task.action === 'restart') {
        const status = await this.processManager.getStatus(task.serverName);
        if (!status.isRunning) {
          const msg = 'เซิร์ฟเวอร์ปิดอยู่ ข้ามการรีสตาร์ท';
          const updated = this.db.updateScheduledTask(task.serverName, task.id, {
            lastRunAt: runAtIso,
            lastStatus: 'skipped',
            lastMessage: msg,
            nextRunAt,
            updatedAt: this.nowFn().toISOString(),
          });
          this.recordSchedulerAudit(task, 'scheduler.skip', 'skipped', msg, {
            trigger,
          });
          return updated ?? task;
        }

        const countdown = Math.min(
          300,
          Math.max(0, Math.trunc(task.payload.countdownSeconds ?? 0)),
        );
        if (countdown > 0) {
          const checkpoints = [
            countdown,
            ...RESTART_MILESTONES.filter((m) => m < countdown),
          ];
          for (let i = 0; i < checkpoints.length; i++) {
            if (this.isShuttingDown) break;
            const currentSec = checkpoints[i];
            await this.announceRestartCountdown(
              task.serverName,
              currentSec,
              task.payload.warningMessage,
            );
            const nextSec = checkpoints[i + 1] ?? 0;
            const waitSec = currentSec - nextSec;
            const completed = await this.waitCancellable(waitSec * 1000);
            if (!completed) {
              const cancelMsg = 'ยกเลิกการรีสตาร์ทเนื่องจากระบบกำลังปิดตัว';
              const updated = this.db.updateScheduledTask(
                task.serverName,
                task.id,
                {
                  lastRunAt: runAtIso,
                  lastStatus: 'skipped',
                  lastMessage: cancelMsg,
                  nextRunAt,
                  updatedAt: this.nowFn().toISOString(),
                },
              );
              return updated ?? task;
            }
          }
        }

        if (this.isShuttingDown) {
          const cancelMsg = 'ยกเลิกการรีสตาร์ทเนื่องจากระบบกำลังปิดตัว';
          const updated = this.db.updateScheduledTask(task.serverName, task.id, {
            lastRunAt: runAtIso,
            lastStatus: 'skipped',
            lastMessage: cancelMsg,
            nextRunAt,
            updatedAt: this.nowFn().toISOString(),
          });
          return updated ?? task;
        }

        await this.processManager.restart(task.serverName);
        const msg = 'รีสตาร์ทเซิร์ฟเวอร์สำเร็จ';
        const updated = this.db.updateScheduledTask(task.serverName, task.id, {
          lastRunAt: runAtIso,
          lastStatus: 'success',
          lastMessage: msg,
          nextRunAt,
          updatedAt: this.nowFn().toISOString(),
        });
        this.recordSchedulerAudit(task, 'scheduler.run', 'success', msg, {
          trigger,
          countdownSeconds: countdown,
        });
        this.notificationBus?.push(
          'info',
          `งานตั้งเวลา: ${task.name}`,
          `${task.serverName}: ${msg}`,
        );
        return updated ?? task;
      }

      // action === 'command'
      const rawCmd = task.payload.command ?? '';
      if (typeof rawCmd !== 'string' || /[\r\n\0]/.test(rawCmd)) {
        throw new Error('คำสั่งต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ null byte');
      }
      const command = rawCmd.trim();
      if (!command || command.length > 500) {
        throw new Error('คำสั่งเซิร์ฟเวอร์ไม่ถูกต้อง');
      }

      const status = await this.processManager.getStatus(task.serverName);
      if (!status.isRunning) {
        const msg = 'เซิร์ฟเวอร์ปิดอยู่ ข้ามการส่งคำสั่ง';
        const updated = this.db.updateScheduledTask(task.serverName, task.id, {
          lastRunAt: runAtIso,
          lastStatus: 'skipped',
          lastMessage: msg,
          nextRunAt,
          updatedAt: this.nowFn().toISOString(),
        });
        this.recordSchedulerAudit(task, 'scheduler.skip', 'skipped', msg, {
          trigger,
        });
        return updated ?? task;
      }

      await this.processManager.sendCommand(task.serverName, command);
      const msg = `ส่งคำสั่ง "/${command.replace(/^\//, '')}" สำเร็จ`;
      const updated = this.db.updateScheduledTask(task.serverName, task.id, {
        lastRunAt: runAtIso,
        lastStatus: 'success',
        lastMessage: msg,
        nextRunAt,
        updatedAt: this.nowFn().toISOString(),
      });
      this.recordSchedulerAudit(task, 'scheduler.run', 'success', msg, {
        trigger,
        command,
      });
      this.notificationBus?.push(
        'success',
        `งานตั้งเวลา: ${task.name}`,
        `${task.serverName}: ${msg}`,
      );
      return updated ?? task;
    } catch (err) {
      const errorMsg = (err as Error).message || 'ทำงานไม่สำเร็จ';
      this.db.updateScheduledTask(task.serverName, task.id, {
        lastRunAt: runAtIso,
        lastStatus: 'error',
        lastMessage: errorMsg,
        nextRunAt,
        updatedAt: this.nowFn().toISOString(),
      });
      this.recordSchedulerAudit(task, 'scheduler.error', 'error', errorMsg, {
        trigger,
      });
      this.notificationBus?.push(
        'error',
        `งานตั้งเวลาล้มเหลว: ${task.name}`,
        `${task.serverName}: ${errorMsg}`,
      );
      throw err;
    } finally {
      this.runningTaskIds.delete(task.id);
    }
  }

  private recordSchedulerAudit(
    task: ScheduledTask,
    action: string,
    status: string,
    message: string,
    extra: Record<string, unknown>,
  ): void {
    try {
      this.db.insertAuditLog({
        user: 'scheduler',
        role: 'system',
        ip: '127.0.0.1',
        action,
        serverName: task.serverName,
        details: {
          taskId: task.id,
          taskName: task.name,
          taskAction: task.action,
          status,
          message,
          ...extra,
        },
      });
    } catch {
      // Non-fatal audit logging
    }
  }
}
