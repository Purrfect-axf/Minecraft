import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DashboardUpdateApplyResult,
  DashboardUpdateStatus,
} from '../../shared/types.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ProcessManager } from './process-manager.ts';

const FETCH_TIMEOUT_MS = 15_000;
const GIT_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 120_000;

export interface RunCommandOptions {
  cwd: string;
  timeoutMs?: number;
}

export interface RunCommandResult {
  stdout: string;
  stderr: string;
}

export type RunCommandFn = (
  cmd: string,
  args: string[],
  opts: RunCommandOptions,
) => Promise<RunCommandResult>;

function makeError(message: string, status = 400): Error {
  const err = new Error(message) as Error & { status?: number };
  err.status = status;
  return err;
}

/**
 * Strip embedded userinfo credentials (e.g. `https://user:token@github.com/...`)
 * before exposing repository URLs or error text to API callers.
 */
export function sanitizeRemoteUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return trimmed
      .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/g, '$1')
      .replace(/\/+$/, '');
  }
}

export function redactCredentials(text: string): string {
  return String(text || '').replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/g,
    '$1',
  );
}

export function defaultRunCommand(
  cmd: string,
  args: string[],
  opts: RunCommandOptions,
): Promise<RunCommandResult> {
  const executable = cmd === 'bun' ? process.execPath || 'bun' : cmd;
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = redactCredentials(
            String(stderr || stdout || err.message || 'Command failed').trim(),
          );
          reject(new Error(detail));
          return;
        }
        resolve({
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      },
    );
  });
}

function parseCommitMeta(raw: string): {
  commit: string | null;
  message: string | null;
  date: string | null;
} {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    return { commit: null, message: null, date: null };
  }
  const [commit, message, date] = cleaned.split('\x1f');
  return {
    commit: commit?.trim() || null,
    message: message?.trim() || null,
    date: date?.trim() || null,
  };
}

function parseDirtyTrackedFiles(porcelainOut: string): string[] {
  return String(porcelainOut || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim().length > 0 && !line.startsWith('?? '));
}

export class UpdateService {
  private readonly rootDir: string;
  private readonly processManager: Pick<ProcessManager, 'getActiveServerNames'>;
  private readonly notificationBus?: NotificationBus;
  private readonly runCmd: RunCommandFn;
  private readonly onRequestRestart?: () => void;
  private updating = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  constructor({
    rootDir,
    processManager,
    notificationBus,
    runCmdFn = defaultRunCommand,
    onRequestRestart,
  }: {
    rootDir: string;
    processManager: Pick<ProcessManager, 'getActiveServerNames'>;
    notificationBus?: NotificationBus;
    runCmdFn?: RunCommandFn;
    onRequestRestart?: () => void;
  }) {
    this.rootDir = rootDir;
    this.processManager = processManager;
    this.notificationBus = notificationBus;
    this.runCmd = runCmdFn;
    this.onRequestRestart = onRequestRestart;
  }

  shutdown(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private runGit(args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<RunCommandResult> {
    return this.runCmd('git', args, { cwd: this.rootDir, timeoutMs });
  }

  private readAppVersion(): string {
    try {
      const pkgPath = path.join(this.rootDir, 'package.json');
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        version?: unknown;
      };
      return typeof parsed.version === 'string' && parsed.version.trim()
        ? parsed.version.trim()
        : '0.0.0';
    } catch {
      return '0.0.0';
    }
  }

  private async readLocalRepoSnapshot(): Promise<{
    isGitRepo: boolean;
    gitAvailable: boolean;
    branch: string | null;
    currentCommit: string | null;
    currentCommitDate: string | null;
    currentCommitMessage: string | null;
    remoteUrl: string | null;
    dirtyFiles: string[];
    error: string | null;
  }> {
    const isGitRepo = fs.existsSync(path.join(this.rootDir, '.git'));
    let gitAvailable = false;
    try {
      await this.runGit(['--version'], 5000);
      gitAvailable = true;
    } catch {
      gitAvailable = false;
    }

    if (!gitAvailable) {
      return {
        isGitRepo,
        gitAvailable: false,
        branch: null,
        currentCommit: null,
        currentCommitDate: null,
        currentCommitMessage: null,
        remoteUrl: null,
        dirtyFiles: [],
        error: 'ไม่พบคำสั่ง git ในเครื่อง กรุณาติดตั้ง Git for Windows ก่อนใช้งาน',
      };
    }

    if (!isGitRepo) {
      return {
        isGitRepo: false,
        gitAvailable: true,
        branch: null,
        currentCommit: null,
        currentCommitDate: null,
        currentCommitMessage: null,
        remoteUrl: null,
        dirtyFiles: [],
        error: 'โฟลเดอร์นี้ไม่ได้ติดตั้งผ่าน git clone จึงยังไม่รองรับ Auto-Update',
      };
    }

    let branch: string | null = null;
    try {
      const branchRes = await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
      const clean = branchRes.stdout.trim();
      branch = clean || null;
    } catch {
      branch = null;
    }

    let currentMeta = {
      commit: null as string | null,
      message: null as string | null,
      date: null as string | null,
    };
    try {
      const logRes = await this.runGit(['log', '-1', '--format=%h%x1f%s%x1f%cI']);
      currentMeta = parseCommitMeta(logRes.stdout);
    } catch {
      // Fresh repo without commits
    }

    let remoteUrl: string | null = null;
    try {
      const remoteRes = await this.runGit(['config', '--get', 'remote.origin.url']);
      const sanitized = sanitizeRemoteUrl(remoteRes.stdout);
      remoteUrl = sanitized || null;
    } catch {
      remoteUrl = null;
    }

    let dirtyFiles: string[] = [];
    try {
      const statusRes = await this.runGit(['status', '--porcelain']);
      dirtyFiles = parseDirtyTrackedFiles(statusRes.stdout);
    } catch {
      dirtyFiles = [];
    }

    return {
      isGitRepo: true,
      gitAvailable: true,
      branch,
      currentCommit: currentMeta.commit,
      currentCommitDate: currentMeta.date,
      currentCommitMessage: currentMeta.message,
      remoteUrl,
      dirtyFiles,
      error: null,
    };
  }

  async getStatus(options?: { fetchRemote?: boolean }): Promise<DashboardUpdateStatus> {
    const appVersion = this.readAppVersion();
    const activeServers = this.processManager.getActiveServerNames();
    const local = await this.readLocalRepoSnapshot();

    let remoteCommit: string | null = null;
    let remoteCommitDate: string | null = null;
    let remoteCommitMessage: string | null = null;
    let behindCount = 0;
    let error = local.error;

    if (
      options?.fetchRemote &&
      local.isGitRepo &&
      local.gitAvailable &&
      local.remoteUrl &&
      local.branch &&
      local.branch !== 'HEAD'
    ) {
      try {
        await this.runGit(['fetch', '--quiet', 'origin', local.branch], FETCH_TIMEOUT_MS);
        const countRes = await this.runGit([
          'rev-list',
          '--count',
          `HEAD..origin/${local.branch}`,
        ]);
        behindCount = Number.parseInt(countRes.stdout.trim(), 10) || 0;

        if (behindCount > 0 || local.currentCommit) {
          const remoteLog = await this.runGit([
            'log',
            '-1',
            '--format=%h%x1f%s%x1f%cI',
            `origin/${local.branch}`,
          ]);
          const parsed = parseCommitMeta(remoteLog.stdout);
          remoteCommit = parsed.commit;
          remoteCommitMessage = parsed.message;
          remoteCommitDate = parsed.date;
        }
      } catch (err) {
        error = `เช็กอัปเดตจาก GitHub ไม่สำเร็จ: ${redactCredentials(
          err instanceof Error ? err.message : String(err),
        )}`;
      }
    }

    return {
      appVersion,
      isGitRepo: local.isGitRepo,
      gitAvailable: local.gitAvailable,
      branch: local.branch,
      currentCommit: local.currentCommit,
      currentCommitDate: local.currentCommitDate,
      currentCommitMessage: local.currentCommitMessage,
      remoteUrl: local.remoteUrl,
      remoteCommit,
      remoteCommitDate,
      remoteCommitMessage,
      behindCount,
      updateAvailable: behindCount > 0,
      dirty: local.dirtyFiles.length > 0,
      dirtyFiles: local.dirtyFiles,
      activeServers,
      updating: this.updating,
      error,
    };
  }

  async applyUpdate(options?: {
    allowWhileRunning?: boolean;
    restart?: boolean;
  }): Promise<DashboardUpdateApplyResult> {
    if (this.updating) {
      throw makeError('กำลังอัปเดตแดชบอร์ดอยู่ กรุณารอสักครู่', 409);
    }

    this.updating = true;
    try {
      const local = await this.readLocalRepoSnapshot();
      if (!local.gitAvailable) {
        throw makeError('ไม่พบคำสั่ง git ในเครื่อง กรุณาติดตั้ง Git ก่อน', 400);
      }
      if (!local.isGitRepo) {
        throw makeError(
          'โฟลเดอร์นี้ไม่ได้ติดตั้งผ่าน git clone จึงไม่สามารถอัปเดตอัตโนมัติได้',
          400,
        );
      }
      if (!local.branch || local.branch === 'HEAD') {
        throw makeError(
          'ไม่สามารถอัปเดตขณะอยู่ในสถานะ detached HEAD ได้ กรุณาเลือก branch ก่อน',
          400,
        );
      }
      if (!local.remoteUrl) {
        throw makeError('ไม่พบค่า remote origin สำหรับดึงโค้ดอัปเดต', 400);
      }
      if (local.dirtyFiles.length > 0) {
        throw makeError(
          'พบไฟล์โค้ดที่แก้ไขค้างไว้ในเครื่องนี้ กรุณาจัดการก่อนอัปเดตเพื่อป้องกันข้อมูลหาย',
          409,
        );
      }

      const activeServers = this.processManager.getActiveServerNames();
      if (activeServers.length > 0 && !options?.allowWhileRunning) {
        throw makeError(
          `มีเซิร์ฟเวอร์กำลังรันอยู่ (${activeServers.join(', ')}) กรุณาปิดเซิร์ฟเวอร์ก่อน หรือกดยืนยันอัปเดตขณะรัน`,
          409,
        );
      }

      const steps: string[] = [];
      const previousFull = (await this.runGit(['rev-parse', 'HEAD'])).stdout.trim();
      const previousShort = previousFull.slice(0, 7) || local.currentCommit;
      steps.push(`บันทึกจุดย้อนกลับ ${previousShort || previousFull}`);

      await this.runGit(
        ['fetch', '--quiet', 'origin', local.branch],
        FETCH_TIMEOUT_MS,
      );
      steps.push(`ดึงข้อมูลล่าสุดจาก origin/${local.branch}`);

      const countRes = await this.runGit([
        'rev-list',
        '--count',
        `HEAD..origin/${local.branch}`,
      ]);
      const behindCount = Number.parseInt(countRes.stdout.trim(), 10) || 0;
      if (behindCount <= 0) {
        return {
          updated: false,
          previousCommit: previousShort,
          currentCommit: previousShort,
          installedDeps: false,
          restarting: false,
          steps,
          message: 'แดชบอร์ดเป็นเวอร์ชันล่าสุดอยู่แล้ว',
        };
      }

      await this.runGit(['pull', '--ff-only', 'origin', local.branch], GIT_TIMEOUT_MS);
      steps.push(`ดึงโค้ดใหม่ ${behindCount} commit (--ff-only)`);

      let installedDeps = false;
      try {
        const diffRes = await this.runGit([
          'diff',
          '--name-only',
          previousFull,
          'HEAD',
        ]);
        const changedFiles = diffRes.stdout
          .split(/\r?\n/)
          .map((f) => f.trim())
          .filter(Boolean);
        const depsChanged = changedFiles.some(
          (f) => f === 'package.json' || f === 'bun.lock' || f === 'bun.lockb',
        );

        if (depsChanged) {
          await this.runCmd('bun', ['install', '--frozen-lockfile'], {
            cwd: this.rootDir,
            timeoutMs: BUILD_TIMEOUT_MS,
          });
          installedDeps = true;
          steps.push('ติดตั้ง dependency ใหม่แล้ว (--frozen-lockfile)');
        }

        await this.runCmd('bun', ['run', 'build'], {
          cwd: this.rootDir,
          timeoutMs: BUILD_TIMEOUT_MS,
        });
        steps.push('Build หน้าเว็บเวอร์ชันใหม่สำเร็จ');
      } catch (err) {
        let rolledBack = false;
        try {
          await this.runGit(['reset', '--hard', previousFull], 15_000);
          rolledBack = true;
        } catch {
          rolledBack = false;
        }
        const detail = redactCredentials(
          err instanceof Error ? err.message : String(err),
        );
        throw makeError(
          rolledBack
            ? `ติดตั้ง/Build หลังอัปเดตไม่สำเร็จ ระบบย้อนกลับไป ${previousShort} อัตโนมัติแล้ว: ${detail}`
            : `ติดตั้ง/Build หลังอัปเดตไม่สำเร็จ และไม่สามารถย้อนกลับอัตโนมัติได้: ${detail}`,
          500,
        );
      }

      let currentShort = previousShort;
      try {
        const headRes = await this.runGit(['rev-parse', '--short', 'HEAD']);
        currentShort = headRes.stdout.trim() || previousShort;
      } catch {
        // fallback cleanly
      }

      const restarting =
        options?.restart !== false && typeof this.onRequestRestart === 'function';
      if (restarting) {
        steps.push('กำลังรีสตาร์ตแดชบอร์ด...');
        this.notificationBus?.push(
          'info',
          'อัปเดตแดชบอร์ดสำเร็จ',
          `อัปเดตเป็น ${currentShort} เรียบร้อย กำลังรีสตาร์ตระบบ...`,
        );
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this.onRequestRestart?.();
        }, 800);
      }

      return {
        updated: true,
        previousCommit: previousShort,
        currentCommit: currentShort,
        installedDeps,
        restarting,
        steps,
        message: restarting
          ? `อัปเดตเป็น ${currentShort} สำเร็จ กำลังรีสตาร์ตแดชบอร์ด...`
          : `อัปเดตเป็น ${currentShort} สำเร็จ`,
      };
    } finally {
      this.updating = false;
    }
  }
}
