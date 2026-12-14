import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DashboardUpdateApplyResult,
  DashboardUpdateStatus,
} from '../../shared/types.ts';
import { isCompiledBinary } from '../config.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ProcessManager } from './process-manager.ts';

const FETCH_TIMEOUT_MS = 15_000;
const GIT_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;

const DEFAULT_RELEASE_REPO = 'Purrfect-axf/Minecraft';
const EXPECTED_EXE_ASSET_NAME = 'mc-dashboard-win-x64.exe';
const EXPECTED_SHA_ASSET_NAME = 'mc-dashboard-win-x64.exe.sha256';
const MAX_RELEASE_NOTES_LEN = 1500;

export type UpdateMode = 'git' | 'release';
export type LaunchInstallerFn = (installerPath: string) => void;

function defaultLaunchInstaller(installerPath: string): void {
  const child = spawn(installerPath, [], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

function isSetupExeAssetName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.endsWith('-setup.exe') || lower.endsWith('x64-setup.exe');
}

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

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface GitHubReleaseAssetPayload {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  html_url?: unknown;
  body?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  assets?: unknown;
}

interface ReleaseMetadata {
  latestVersion: string;
  releaseUrl: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  assetName: string | null;
  assetSizeBytes: number | null;
  exeDownloadUrl: string | null;
  checksumDownloadUrl: string | null;
  isInstallerAsset: boolean;
}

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

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  if (!cleaned) return null;
  const [withoutBuild] = cleaned.split('+', 1);
  const dashIdx = withoutBuild.indexOf('-');
  const corePart = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const prePart = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';

  const segments = corePart.split('.');
  if (segments.length === 0 || segments.length > 3) return null;
  if (!segments.every((seg) => /^\d+$/.test(seg))) return null;

  return {
    major: Number.parseInt(segments[0] ?? '0', 10),
    minor: Number.parseInt(segments[1] ?? '0', 10),
    patch: Number.parseInt(segments[2] ?? '0', 10),
    prerelease: prePart ? prePart.split('.').filter(Boolean) : [],
  };
}

/**
 * Compares `target` against `current`.
 * Returns `1` when `target` is newer than `current` (upgrade available),
 * `0` when equal (or unparseable), and `-1` when `target` is older than `current`.
 */
export function compareSemver(current: string, target: string): number {
  const cur = parseSemver(current);
  const tgt = parseSemver(target);
  if (!cur || !tgt) return 0;

  for (const field of ['major', 'minor', 'patch'] as const) {
    if (tgt[field] > cur[field]) return 1;
    if (tgt[field] < cur[field]) return -1;
  }

  if (cur.prerelease.length === 0 && tgt.prerelease.length === 0) {
    return 0;
  }
  if (cur.prerelease.length > 0 && tgt.prerelease.length === 0) {
    return 1;
  }
  if (cur.prerelease.length === 0 && tgt.prerelease.length > 0) {
    return -1;
  }

  const maxLen = Math.max(cur.prerelease.length, tgt.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const c = cur.prerelease[i];
    const t = tgt.prerelease[i];
    if (t === undefined) return -1;
    if (c === undefined) return 1;
    if (c === t) continue;

    const cNum = /^\d+$/.test(c);
    const tNum = /^\d+$/.test(t);
    if (cNum && tNum) {
      const diff = Number.parseInt(t, 10) - Number.parseInt(c, 10);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (cNum !== tNum) {
      // SemVer 2.0.0: numeric identifiers always have lower precedence than non-numeric
      return tNum ? -1 : 1;
    } else {
      return t > c ? 1 : -1;
    }
  }
  return 0;
}

function validateReleaseRepo(repo: string): string {
  const clean = String(repo || '').trim();
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(clean)) {
    throw makeError(
      `ชื่อ GitHub repository สำหรับอัปเดตไม่ถูกต้อง: ${clean || '(ว่าง)'}`,
      400,
    );
  }
  return clean;
}

function assertHttpsUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw makeError(`URL ${label} ไม่ถูกต้อง`, 400);
  }
  if (parsed.protocol !== 'https:') {
    throw makeError(`URL ${label} ไม่ปลอดภัย (ต้องใช้ HTTPS เท่านั้น)`, 400);
  }
  return parsed.toString();
}

function truncateReleaseNotes(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_RELEASE_NOTES_LEN) return trimmed;
  return `${trimmed.slice(0, MAX_RELEASE_NOTES_LEN - 3)}...`;
}

function parseSha256ForAsset(rawText: string, assetName: string): string | null {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const lowerAsset = assetName.toLowerCase();
  const matchingLine = lines.find((line) =>
    line.toLowerCase().includes(lowerAsset),
  );
  const candidateLine = matchingLine ?? (lines.length === 1 ? lines[0] : '');
  const match = candidateLine.match(/\b([a-fA-F0-9]{64})\b/);
  return match ? match[1].toLowerCase() : null;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
    if (response.url && !response.url.startsWith('https://')) {
      throw makeError('ตรวจพบการเปลี่ยนเส้นทางที่ไม่ใช่ HTTPS (ถูกบล็อก)', 400);
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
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
  private readonly mode: UpdateMode;
  private readonly desktopMode: boolean;
  private readonly appVersionOverride?: string;
  private readonly releaseRepo: string;
  private readonly execPath: string;
  private readonly fetchFn: typeof fetch;
  private readonly processManager: Pick<ProcessManager, 'getActiveServerNames'>;
  private readonly notificationBus?: NotificationBus;
  private readonly runCmd: RunCommandFn;
  private readonly launchInstaller: LaunchInstallerFn;
  private readonly onRequestRestart?: () => void;
  private updating = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedRelease: ReleaseMetadata | null = null;

  constructor({
    rootDir,
    mode = isCompiledBinary() ? 'release' : 'git',
    desktopMode = false,
    appVersion,
    releaseRepo = process.env.UPDATE_GITHUB_REPO || DEFAULT_RELEASE_REPO,
    execPath = process.execPath,
    fetchFn = globalThis.fetch,
    processManager,
    notificationBus,
    runCmdFn = defaultRunCommand,
    launchInstallerFn = defaultLaunchInstaller,
    onRequestRestart,
  }: {
    rootDir: string;
    mode?: UpdateMode;
    desktopMode?: boolean;
    appVersion?: string;
    releaseRepo?: string;
    execPath?: string;
    fetchFn?: typeof fetch;
    processManager: Pick<ProcessManager, 'getActiveServerNames'>;
    notificationBus?: NotificationBus;
    runCmdFn?: RunCommandFn;
    launchInstallerFn?: LaunchInstallerFn;
    onRequestRestart?: () => void;
  }) {
    this.rootDir = rootDir;
    this.mode = mode;
    this.desktopMode = Boolean(desktopMode);
    this.appVersionOverride =
      typeof appVersion === 'string' && appVersion.trim()
        ? appVersion.trim()
        : undefined;
    this.releaseRepo = String(releaseRepo || DEFAULT_RELEASE_REPO).trim();
    this.execPath = execPath;
    this.fetchFn = fetchFn;
    this.processManager = processManager;
    this.notificationBus = notificationBus;
    this.runCmd = runCmdFn;
    this.launchInstaller = launchInstallerFn;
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
    if (this.appVersionOverride) {
      return this.appVersionOverride;
    }
    const globalVersion = (globalThis as { __APP_VERSION__?: unknown })
      .__APP_VERSION__;
    if (typeof globalVersion === 'string' && globalVersion.trim()) {
      return globalVersion.trim();
    }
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

  private async fetchLatestReleaseMetadata(): Promise<ReleaseMetadata> {
    const repo = validateReleaseRepo(this.releaseRepo);
    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const res = await fetchWithTimeout(
      this.fetchFn,
      apiUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'mc-dashboard-v2',
        },
      },
      FETCH_TIMEOUT_MS,
    );

    if (!res.ok) {
      if (res.status === 404) {
        throw makeError('ยังไม่พบ Release เวอร์ชันล่าสุดบน GitHub (404)', 404);
      }
      if (res.status === 403 || res.status === 429) {
        throw makeError(
          'GitHub API จำกัดคำขอชั่วคราว กรุณารอสักครู่แล้วลองใหม่',
          res.status === 429 ? 429 : 502,
        );
      }
      throw makeError(`GitHub Releases ตอบกลับสถานะ HTTP ${res.status}`, 502);
    }

    const payload = (await res.json()) as GitHubReleasePayload;
    const latestVersion =
      typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
    if (!latestVersion) {
      throw makeError(
        'ข้อมูล Release บน GitHub ไม่มีหมายเลขเวอร์ชัน (tag_name)',
        502,
      );
    }

    const rawHtmlUrl =
      typeof payload.html_url === 'string' ? payload.html_url.trim() : '';
    const releaseUrl = rawHtmlUrl.startsWith('https://') ? rawHtmlUrl : null;
    const releaseNotes = truncateReleaseNotes(payload.body);
    const publishedAt =
      typeof payload.published_at === 'string'
        ? payload.published_at
        : typeof payload.created_at === 'string'
          ? payload.created_at
          : null;

    const rawAssets = Array.isArray(payload.assets)
      ? (payload.assets as GitHubReleaseAssetPayload[])
      : [];

    const installerAsset = this.desktopMode
      ? rawAssets.find(
          (a) => typeof a.name === 'string' && isSetupExeAssetName(a.name),
        )
      : undefined;

    const portableExeAsset = rawAssets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.trim().toLowerCase() === EXPECTED_EXE_ASSET_NAME,
    );

    const isInstallerAsset = Boolean(installerAsset);
    const exeAsset = installerAsset ?? portableExeAsset;

    const exeNameLower =
      typeof exeAsset?.name === 'string'
        ? exeAsset.name.trim().toLowerCase()
        : '';

    const checksumAsset =
      (exeNameLower
        ? rawAssets.find(
            (a) =>
              typeof a.name === 'string' &&
              a.name.trim().toLowerCase() === `${exeNameLower}.sha256`,
          )
        : undefined) ??
      (isInstallerAsset
        ? rawAssets.find(
            (a) =>
              typeof a.name === 'string' &&
              a.name.trim().toLowerCase().endsWith('.sha256') &&
              isSetupExeAssetName(a.name.trim().slice(0, -'.sha256'.length)),
          )
        : rawAssets.find(
            (a) =>
              typeof a.name === 'string' &&
              a.name.trim().toLowerCase() === EXPECTED_SHA_ASSET_NAME,
          )) ??
      rawAssets.find(
        (a) =>
          typeof a.name === 'string' &&
          a.name.trim().toLowerCase() === 'checksums.txt',
      );

    const exeDownloadUrl =
      typeof exeAsset?.browser_download_url === 'string'
        ? exeAsset.browser_download_url.trim()
        : null;
    const checksumDownloadUrl =
      typeof checksumAsset?.browser_download_url === 'string'
        ? checksumAsset.browser_download_url.trim()
        : null;

    const meta: ReleaseMetadata = {
      latestVersion,
      releaseUrl,
      releaseNotes,
      publishedAt,
      assetName:
        typeof exeAsset?.name === 'string' ? exeAsset.name.trim() : null,
      assetSizeBytes:
        typeof exeAsset?.size === 'number' && Number.isFinite(exeAsset.size)
          ? exeAsset.size
          : null,
      exeDownloadUrl,
      checksumDownloadUrl,
      isInstallerAsset,
    };
    this.cachedRelease = meta;
    return meta;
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

  private async getReleaseStatus(options?: {
    fetchRemote?: boolean;
  }): Promise<DashboardUpdateStatus> {
    const appVersion = this.readAppVersion();
    const activeServers = this.processManager.getActiveServerNames();
    let error: string | null = null;

    if (options?.fetchRemote) {
      try {
        await this.fetchLatestReleaseMetadata();
      } catch (err) {
        error = `เช็กอัปเดตจาก GitHub Releases ไม่สำเร็จ: ${redactCredentials(
          err instanceof Error ? err.message : String(err),
        )}`;
      }
    }

    const cached = this.cachedRelease;
    const updateAvailable = cached
      ? compareSemver(appVersion, cached.latestVersion) > 0
      : false;

    return {
      mode: 'release',
      desktopMode: this.desktopMode,
      appVersion,
      releaseRepo: this.releaseRepo || null,
      latestVersion: cached?.latestVersion ?? null,
      releaseUrl: cached?.releaseUrl ?? null,
      releaseNotes: cached?.releaseNotes ?? null,
      assetName: cached?.assetName ?? null,
      assetSizeBytes: cached?.assetSizeBytes ?? null,
      isGitRepo: false,
      gitAvailable: false,
      branch: null,
      currentCommit: null,
      currentCommitDate: null,
      currentCommitMessage: null,
      remoteUrl: this.releaseRepo
        ? `https://github.com/${this.releaseRepo}`
        : null,
      remoteCommit: null,
      remoteCommitDate: cached?.publishedAt ?? null,
      remoteCommitMessage: null,
      behindCount: updateAvailable ? 1 : 0,
      updateAvailable,
      dirty: false,
      dirtyFiles: [],
      activeServers,
      updating: this.updating,
      error,
    };
  }

  async getStatus(options?: {
    fetchRemote?: boolean;
  }): Promise<DashboardUpdateStatus> {
    if (this.mode === 'release') {
      return this.getReleaseStatus(options);
    }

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
      mode: 'git',
      desktopMode: this.desktopMode,
      appVersion,
      releaseRepo: null,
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

  private async downloadAndVerifyReleaseExe(
    exeUrl: string,
    expectedShaHex: string,
    destPath: string,
  ): Promise<void> {
    const res = await fetchWithTimeout(
      this.fetchFn,
      exeUrl,
      {
        method: 'GET',
        headers: { 'User-Agent': 'mc-dashboard-v2' },
      },
      DOWNLOAD_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw makeError(`ดาวน์โหลดไฟล์อัปเดตไม่สำเร็จ (HTTP ${res.status})`, 502);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }

    const hash = crypto.createHash('sha256');
    let totalBytes = 0;
    const fd = fs.openSync(destPath, 'w');
    try {
      if (res.body) {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const buf = Buffer.from(value);
            hash.update(buf);
            fs.writeSync(fd, buf);
            totalBytes += buf.byteLength;
          }
        }
      } else {
        const arr = await res.arrayBuffer();
        const buf = Buffer.from(arr);
        if (buf.byteLength > 0) {
          hash.update(buf);
          fs.writeSync(fd, buf);
          totalBytes += buf.byteLength;
        }
      }
    } finally {
      fs.closeSync(fd);
    }

    if (totalBytes <= 0) {
      throw makeError('ไฟล์อัปเดตที่ดาวน์โหลดมามีขนาดเป็น 0 ไบต์', 500);
    }

    const actualDigest = hash.digest();
    const expectedDigest = Buffer.from(expectedShaHex, 'hex');
    if (
      actualDigest.length !== 32 ||
      expectedDigest.length !== 32 ||
      !crypto.timingSafeEqual(actualDigest, expectedDigest)
    ) {
      throw makeError(
        'การตรวจสอบ SHA-256 ไม่ตรงกับไฟล์ต้นฉบับ ระบบยกเลิกการอัปเดตเพื่อความปลอดภัยแล้ว',
        500,
      );
    }
  }

  private async applyReleaseUpdate(options?: {
    allowWhileRunning?: boolean;
    restart?: boolean;
  }): Promise<DashboardUpdateApplyResult> {
    const activeServers = this.processManager.getActiveServerNames();
    if (activeServers.length > 0 && !options?.allowWhileRunning) {
      throw makeError(
        `มีเซิร์ฟเวอร์กำลังรันอยู่ (${activeServers.join(', ')}) กรุณาปิดเซิร์ฟเวอร์ก่อน หรือกดยืนยันอัปเดตขณะรัน`,
        409,
      );
    }

    const steps: string[] = [];
    const appVersion = this.readAppVersion();
    const release = await this.fetchLatestReleaseMetadata();
    steps.push(`ตรวจสอบ Release ล่าสุด (${release.latestVersion})`);

    if (compareSemver(appVersion, release.latestVersion) <= 0) {
      return {
        updated: false,
        previousCommit: appVersion,
        currentCommit: appVersion,
        installedDeps: false,
        restarting: false,
        steps,
        message: 'แดชบอร์ดเป็นเวอร์ชันล่าสุดอยู่แล้ว',
      };
    }

    if (this.desktopMode) {
      if (
        !release.isInstallerAsset ||
        !release.exeDownloadUrl ||
        !release.checksumDownloadUrl
      ) {
        throw makeError(
          `Release ${release.latestVersion} ยังไม่มีไฟล์ตัวติดตั้ง Windows (-setup.exe) หรือไฟล์ .sha256 กรุณาดาวน์โหลดตัวติดตั้งด้วยตนเองจากหน้า GitHub Releases`,
          400,
        );
      }
    } else if (!release.exeDownloadUrl || !release.checksumDownloadUrl) {
      throw makeError(
        `Release ${release.latestVersion} ไม่มีไฟล์ ${EXPECTED_EXE_ASSET_NAME} หรือไฟล์ .sha256 สำหรับตรวจสอบความปลอดภัย`,
        400,
      );
    }

    const exeUrl = assertHttpsUrl(
      release.exeDownloadUrl,
      this.desktopMode ? 'ดาวน์โหลดตัวติดตั้ง' : 'ดาวน์โหลด .exe',
    );
    const checksumUrl = assertHttpsUrl(
      release.checksumDownloadUrl,
      'ไฟล์ SHA-256',
    );

    const shaRes = await fetchWithTimeout(
      this.fetchFn,
      checksumUrl,
      {
        method: 'GET',
        headers: { 'User-Agent': 'mc-dashboard-v2' },
      },
      FETCH_TIMEOUT_MS,
    );
    if (!shaRes.ok) {
      throw makeError(
        `ดาวน์โหลดไฟล์ตรวจสอบ SHA-256 ไม่สำเร็จ (HTTP ${shaRes.status})`,
        502,
      );
    }
    const shaText = await shaRes.text();
    const expectedShaHex = parseSha256ForAsset(
      shaText,
      release.assetName || EXPECTED_EXE_ASSET_NAME,
    );
    if (!expectedShaHex) {
      throw makeError(
        'ไม่พบรหัส SHA-256 ที่ถูกต้องในไฟล์ตรวจสอบของ Release',
        502,
      );
    }
    steps.push('อ่านค่า SHA-256 ต้นฉบับสำเร็จ');

    if (this.desktopMode) {
      const safeName = path
        .basename(release.assetName || 'mc-server-cockpit-setup.exe')
        .replace(/[^A-Za-z0-9._-]/g, '_');
      const installerPath = path.join(
        os.tmpdir(),
        `mc-cockpit-update-${Date.now()}-${safeName}`,
      );
      try {
        await this.downloadAndVerifyReleaseExe(
          exeUrl,
          expectedShaHex,
          installerPath,
        );
        steps.push(
          `ดาวน์โหลดและตรวจสอบ SHA-256 ไฟล์ ${release.assetName || safeName} ผ่าน`,
        );
        this.launchInstaller(installerPath);
        steps.push('เปิดหน้าต่างตัวติดตั้งเวอร์ชันใหม่แล้ว');
      } catch (err) {
        try {
          if (fs.existsSync(installerPath)) {
            fs.unlinkSync(installerPath);
          }
        } catch {
          // Ignore cleanup failure
        }
        throw err;
      }

      this.notificationBus?.push(
        'info',
        'ดาวน์โหลดตัวอัปเดตสำเร็จ',
        `เปิดหน้าต่างตัวติดตั้ง ${release.latestVersion} แล้ว กรุณาทำตามขั้นตอนบนหน้าจอ`,
      );

      return {
        updated: true,
        previousCommit: appVersion,
        currentCommit: release.latestVersion,
        installedDeps: false,
        restarting: false,
        steps,
        message:
          'ดาวน์โหลดและเปิดหน้าต่างตัวติดตั้งเวอร์ชันใหม่แล้ว กรุณากดทำตามขั้นตอนบนหน้าจอ',
      };
    }

    const newPath = `${this.execPath}.new`;
    const oldPath = `${this.execPath}.old`;

    try {
      await this.downloadAndVerifyReleaseExe(exeUrl, expectedShaHex, newPath);
      steps.push(`ดาวน์โหลดและตรวจสอบ SHA-256 ไฟล์ ${EXPECTED_EXE_ASSET_NAME} ผ่าน`);

      if (fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
      if (fs.existsSync(this.execPath)) {
        fs.renameSync(this.execPath, oldPath);
      }

      try {
        fs.renameSync(newPath, this.execPath);
      } catch (swapErr) {
        try {
          if (fs.existsSync(oldPath) && !fs.existsSync(this.execPath)) {
            fs.renameSync(oldPath, this.execPath);
          }
        } catch {
          // Best-effort rollback
        }
        throw makeError(
          `สลับไฟล์โปรแกรมเวอร์ชันใหม่ไม่สำเร็จ: ${redactCredentials(
            swapErr instanceof Error ? swapErr.message : String(swapErr),
          )}`,
          500,
        );
      }
      steps.push('สลับไฟล์โปรแกรมเวอร์ชันใหม่สำเร็จ');
    } catch (err) {
      try {
        if (fs.existsSync(newPath)) {
          fs.unlinkSync(newPath);
        }
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }

    const restarting =
      options?.restart !== false && typeof this.onRequestRestart === 'function';
    if (restarting) {
      steps.push('กำลังรีสตาร์ตแดชบอร์ด...');
      this.notificationBus?.push(
        'info',
        'อัปเดตแดชบอร์ดสำเร็จ',
        `อัปเดตเป็น ${release.latestVersion} เรียบร้อย กำลังรีสตาร์ตระบบ...`,
      );
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        this.onRequestRestart?.();
      }, 800);
    }

    return {
      updated: true,
      previousCommit: appVersion,
      currentCommit: release.latestVersion,
      installedDeps: false,
      restarting,
      steps,
      message: restarting
        ? `อัปเดตเป็น ${release.latestVersion} สำเร็จ กำลังรีสตาร์ตแดชบอร์ด...`
        : `อัปเดตเป็น ${release.latestVersion} สำเร็จ`,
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
      if (this.mode === 'release') {
        return await this.applyReleaseUpdate(options);
      }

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
