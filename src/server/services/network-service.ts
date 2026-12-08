import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import util from 'node:util';
import type {
  NetworkShareConfig,
  PlayitPortSlot,
  PlayitStatus,
  ServerNetworkStatus,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { getPreferredLanIp } from '../lib/fs-utils.ts';
import { readPropertiesFile, setServerProperty } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ProcessStateEvent } from './process-manager.ts';
import type { ServerInstaller } from './server-installer.ts';

export interface SpawnedPlayitProcess {
  pid?: number;
  killed: boolean;
  exitCode: number | null;
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  unref?: () => void;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on: (event: string, listener: (...args: any[]) => void) => unknown;
}

const execFileAsync = util.promisify(execFile);

const MAX_PLAYIT_LOGS = 60;
const EXTERNAL_PROCESS_CACHE_MS = 5000;
const TCP_CHECK_TIMEOUT_MS = 800;

const PLAYIT_CLAIM_URL_RE = /(https:\/\/playit\.gg\/claim\/[A-Za-z0-9_-]+)/i;
const PLAYIT_DOMAIN_RE =
  /\b([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:gl\.)?(?:at\.)?(?:joinmc\.link|playit\.gg)(?::\d+)?)\b/i;

function stripAnsi(raw: string): string {
  return raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
}

export async function defaultCheckTcpPort(
  port: number,
  timeoutMs = TCP_CHECK_TIMEOUT_MS,
): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return false;
  }
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function defaultFindPlayitExecutable(): Promise<string | null> {
  const candidates: string[] = [
    'C:\\Program Files\\playit_gg\\bin\\playit.exe',
    'C:\\Program Files (x86)\\playit_gg\\bin\\playit.exe',
  ];

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'Programs', 'playit_gg', 'playit.exe'),
      path.join(localAppData, 'Programs', 'playit_gg', 'bin', 'playit.exe'),
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const envPath = process.env.PATH || '';
  const separator = process.platform === 'win32' ? ';' : ':';
  const binName = process.platform === 'win32' ? 'playit.exe' : 'playit';
  for (const dir of envPath.split(separator)) {
    const cleanDir = dir.trim();
    if (!cleanDir) continue;
    const probe = path.join(cleanDir, binName);
    if (fs.existsSync(probe)) {
      return probe;
    }
  }

  return null;
}

async function defaultCheckExternalPlayitProcess(): Promise<number | null> {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-Process -Name playit -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id',
      ],
      { timeout: 2500, windowsHide: true },
    );
    const pid = Number.parseInt(String(stdout || '').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export class NetworkService {
  private readonly serverPaths: ServerPaths;
  private readonly db: DashboardDatabase;
  private readonly serverInstaller: ServerInstaller;
  private readonly publicHostEnv: string;
  private readonly notificationBus?: NotificationBus;
  private readonly onStatusChanged?: () => void;
  private readonly autoStopGraceMs: number;
  private readonly findExecutableFn: () => Promise<string | null>;
  private readonly checkExternalProcessFn: () => Promise<number | null>;
  private readonly checkTcpPortFn: (port: number) => Promise<boolean>;
  private readonly spawnPlayitFn?: (exePath: string) => SpawnedPlayitProcess;

  private managedChild: SpawnedPlayitProcess | null = null;
  private detectedDomain: string | null = null;
  private claimUrl: string | null = null;
  private readonly recentLogs: string[] = [];
  private externalScanCache: { expiresAt: number; pid: number | null } | null =
    null;
  private pendingAutoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private startInFlight: Promise<{
    alreadyRunning?: boolean;
    playit: PlayitStatus;
  }> | null = null;

  constructor({
    serverPaths,
    db,
    serverInstaller,
    publicHost = '',
    notificationBus,
    onStatusChanged,
    autoStopGraceMs = 5000,
    findExecutableFn = defaultFindPlayitExecutable,
    checkExternalProcessFn = defaultCheckExternalPlayitProcess,
    checkTcpPortFn = defaultCheckTcpPort,
    spawnPlayitFn,
  }: {
    serverPaths: ServerPaths;
    db: DashboardDatabase;
    serverInstaller: ServerInstaller;
    publicHost?: string;
    notificationBus?: NotificationBus;
    onStatusChanged?: () => void;
    autoStopGraceMs?: number;
    findExecutableFn?: () => Promise<string | null>;
    checkExternalProcessFn?: () => Promise<number | null>;
    checkTcpPortFn?: (port: number) => Promise<boolean>;
    spawnPlayitFn?: (exePath: string) => SpawnedPlayitProcess;
  }) {
    this.serverPaths = serverPaths;
    this.db = db;
    this.serverInstaller = serverInstaller;
    this.publicHostEnv = String(publicHost || '').trim();
    this.notificationBus = notificationBus;
    this.onStatusChanged = onStatusChanged;
    this.autoStopGraceMs = Math.max(0, Number(autoStopGraceMs ?? 5000));
    this.findExecutableFn = findExecutableFn;
    this.checkExternalProcessFn = checkExternalProcessFn;
    this.checkTcpPortFn = checkTcpPortFn;
    this.spawnPlayitFn = spawnPlayitFn;
  }

  private clearPendingAutoStop(): void {
    if (this.pendingAutoStopTimer !== null) {
      clearTimeout(this.pendingAutoStopTimer);
      this.pendingAutoStopTimer = null;
    }
  }

  private isManagedAlive(): boolean {
    return Boolean(
      this.managedChild &&
        !this.managedChild.killed &&
        this.managedChild.exitCode === null,
    );
  }

  getCachedPlayitSummary(): { running: boolean; domain: string | null } {
    const running =
      this.isManagedAlive() || (this.externalScanCache?.pid ?? null) !== null;
    return {
      running,
      domain: running ? this.detectedDomain : null,
    };
  }

  private assertServerExists(serverName: string): string {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }
    return serverDir;
  }

  private handlePlayitLine(rawLine: string): void {
    const clean = stripAnsi(rawLine);
    if (!clean) return;

    this.recentLogs.push(clean);
    if (this.recentLogs.length > MAX_PLAYIT_LOGS) {
      this.recentLogs.splice(0, this.recentLogs.length - MAX_PLAYIT_LOGS);
    }

    const claimMatch = clean.match(PLAYIT_CLAIM_URL_RE);
    if (claimMatch?.[1]) {
      this.claimUrl = claimMatch[1];
    }

    const domainMatch = clean.match(PLAYIT_DOMAIN_RE);
    if (domainMatch?.[1] && !domainMatch[1].startsWith('playit.gg')) {
      if (this.detectedDomain !== domainMatch[1]) {
        this.detectedDomain = domainMatch[1];
        this.onStatusChanged?.();
      }
    }
  }

  private async getExternalPidCached(): Promise<number | null> {
    const now = Date.now();
    if (this.externalScanCache && this.externalScanCache.expiresAt > now) {
      return this.externalScanCache.pid;
    }
    const pid = await this.checkExternalProcessFn();
    this.externalScanCache = {
      expiresAt: now + EXTERNAL_PROCESS_CACHE_MS,
      pid,
    };
    return pid;
  }

  async getPlayitStatus(): Promise<PlayitStatus> {
    const executablePath = await this.findExecutableFn();
    const managedAlive = this.isManagedAlive();
    const pid = managedAlive
      ? (this.managedChild?.pid ?? null)
      : await this.getExternalPidCached();

    return {
      installed: Boolean(executablePath),
      executablePath,
      running: managedAlive || pid !== null,
      managedByDashboard: managedAlive,
      pid,
      domain: this.detectedDomain,
      claimUrl: this.claimUrl,
      recentLogs: [...this.recentLogs],
    };
  }

  async getServerNetworkStatus(
    serverName: string,
    activeServerNames: string[] = [],
  ): Promise<ServerNetworkStatus> {
    const serverDir = this.assertServerExists(serverName);
    const [props, meta, playit, publicSlots] = await Promise.all([
      readPropertiesFile(path.join(serverDir, 'server.properties')),
      this.serverInstaller.getServerMeta(serverName),
      this.getPlayitStatus(),
      this.listPublicSlotsWithUsage(activeServerNames),
    ]);

    const rawPort = Number.parseInt(props['server-port'] || '25565', 10);
    const serverPort =
      Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
        ? rawPort
        : 25565;

    const portReachable = await this.checkTcpPortFn(serverPort);
    const lanIp = getPreferredLanIp();
    const lanAddress = `${lanIp}:${serverPort}`;
    const shareConfig = this.db.getServerNetworkConfig(serverName);

    return {
      serverName,
      serverPort,
      portReachable,
      lanIp,
      lanAddress,
      publicHostEnv: this.publicHostEnv,
      loader: String(meta?.loader || 'vanilla'),
      gameVersion: String(meta?.gameVersion || ''),
      playit,
      shareConfig,
      publicSlots,
    };
  }

  private async readServerPortSafe(serverName: string): Promise<number> {
    try {
      this.serverPaths.assertServerName(serverName);
      const props = await readPropertiesFile(
        path.join(this.serverPaths.resolveServer(serverName), 'server.properties'),
      );
      const parsed = Number.parseInt(props['server-port'] || '25565', 10);
      return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
        ? parsed
        : 25565;
    } catch {
      return 25565;
    }
  }

  private makeHttpError(message: string, status = 400): Error {
    const err = new Error(message) as Error & { status?: number };
    err.status = status;
    return err;
  }

  private validateSlotPort(raw: unknown): number {
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
      throw this.makeHttpError(
        'Local Port ต้องเป็นจำนวนเต็มระหว่าง 1024 ถึง 65535',
        400,
      );
    }
    return num;
  }

  private sanitizeSlotPublicAddress(raw: unknown): string {
    const clean = String(raw ?? '')
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, '')
      .trim()
      .slice(0, 120);
    if (!clean) {
      throw this.makeHttpError(
        'กรุณาระบุ Public Address / Playit Domain ของช่อง',
        400,
      );
    }
    return clean;
  }

  private sanitizeSlotLabel(raw: unknown): string {
    return String(raw ?? '')
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 60);
  }

  async listPublicSlotsWithUsage(
    activeServerNames: string[] = [],
  ): Promise<PlayitPortSlot[]> {
    const slots = this.db.listPublicSlots();
    if (slots.length === 0 || activeServerNames.length === 0) {
      return slots.map((s) => ({ ...s, inUseBy: null }));
    }

    const entries = await Promise.all(
      activeServerNames.map(async (srv) => ({
        srv,
        port: await this.readServerPortSafe(srv),
      })),
    );
    const portToServer = new Map<number, string>();
    for (const entry of entries) {
      if (!portToServer.has(entry.port)) {
        portToServer.set(entry.port, entry.srv);
      }
    }

    return slots.map((slot) => ({
      ...slot,
      inUseBy: portToServer.get(slot.localPort) ?? null,
    }));
  }

  createPublicSlot(input: {
    localPort?: unknown;
    publicAddress?: unknown;
    label?: unknown;
    enabled?: unknown;
  }): PlayitPortSlot {
    const localPort = this.validateSlotPort(input.localPort);
    const publicAddress = this.sanitizeSlotPublicAddress(input.publicAddress);
    const label = this.sanitizeSlotLabel(input.label);
    const enabled = input.enabled !== false;

    if (this.db.listPublicSlots().some((s) => s.localPort === localPort)) {
      throw this.makeHttpError('พอร์ตนี้มีอยู่ในรายการช่อง Public แล้ว', 409);
    }

    const created = this.db.createPublicSlot({
      localPort,
      publicAddress,
      label,
      enabled,
    });
    this.onStatusChanged?.();
    return created;
  }

  updatePublicSlot(
    id: number,
    input: {
      localPort?: unknown;
      publicAddress?: unknown;
      label?: unknown;
      enabled?: unknown;
    },
  ): PlayitPortSlot {
    const existing = this.db.getPublicSlotById(id);
    if (!existing) {
      throw this.makeHttpError('ไม่พบช่อง Public ที่ระบุ', 404);
    }

    const updates: Partial<{
      localPort: number;
      publicAddress: string;
      label: string;
      enabled: boolean;
    }> = {};

    if (input.localPort !== undefined) {
      const nextPort = this.validateSlotPort(input.localPort);
      if (
        this.db
          .listPublicSlots()
          .some((s) => s.id !== id && s.localPort === nextPort)
      ) {
        throw this.makeHttpError('พอร์ตนี้มีอยู่ในรายการช่อง Public แล้ว', 409);
      }
      updates.localPort = nextPort;
    }

    if (input.publicAddress !== undefined) {
      updates.publicAddress = this.sanitizeSlotPublicAddress(input.publicAddress);
    }

    if (input.label !== undefined) {
      updates.label = this.sanitizeSlotLabel(input.label);
    }

    if (typeof input.enabled === 'boolean') {
      updates.enabled = input.enabled;
    }

    const updated = this.db.updatePublicSlot(id, updates);
    if (!updated) {
      throw this.makeHttpError('ไม่พบช่อง Public ที่ระบุ', 404);
    }
    this.onStatusChanged?.();
    return updated;
  }

  deletePublicSlot(id: number): boolean {
    const deleted = this.db.deletePublicSlot(id);
    if (!deleted) {
      throw this.makeHttpError('ไม่พบช่อง Public ที่ระบุ', 404);
    }
    this.onStatusChanged?.();
    return true;
  }

  async prepareServerForStart(
    serverName: string,
    activeServerNames: string[] = [],
  ): Promise<{
    changedPort: boolean;
    assignedPort?: number;
    publicAddress?: string;
  }> {
    const cfg = this.db.getServerNetworkConfig(serverName);
    if (!cfg.usePublicPool) {
      return { changedPort: false };
    }

    const enabledSlots = this.db.listPublicSlots().filter((s) => s.enabled);
    if (enabledSlots.length === 0) {
      return { changedPort: false };
    }

    const serverDir = this.serverPaths.resolveServer(serverName);
    const currentPort = await this.readServerPortSafe(serverName);

    const otherActive = activeServerNames.filter((n) => n !== serverName);
    const busyPorts = new Set<number>(
      await Promise.all(otherActive.map((n) => this.readServerPortSafe(n))),
    );

    const matchingCurrent = enabledSlots.find((s) => s.localPort === currentPort);
    if (matchingCurrent && !busyPorts.has(currentPort)) {
      return {
        changedPort: false,
        assignedPort: currentPort,
        publicAddress: matchingCurrent.publicAddress,
      };
    }

    const freeSlot = enabledSlots.find((s) => !busyPorts.has(s.localPort));
    if (freeSlot) {
      await setServerProperty(serverDir, 'server-port', String(freeSlot.localPort));
      this.notificationBus?.push(
        'info',
        'จองช่อง Public อัตโนมัติ',
        `ปรับ server-port ของ "${serverName}" เป็นพอร์ต ${freeSlot.localPort} (${freeSlot.publicAddress}) ก่อนเปิดใช้งาน`,
      );
      this.onStatusChanged?.();
      return {
        changedPort: true,
        assignedPort: freeSlot.localPort,
        publicAddress: freeSlot.publicAddress,
      };
    }

    this.notificationBus?.push(
      'warning',
      'ช่อง Playit Public เต็มทุกช่อง',
      `ไม่มีช่อง Public ว่างสำหรับ "${serverName}" — เปิดด้วยพอร์ตเดิม (${currentPort}) แบบ LAN`,
    );
    return { changedPort: false };
  }

  async startPlayit(): Promise<{
    alreadyRunning?: boolean;
    playit: PlayitStatus;
  }> {
    this.clearPendingAutoStop();
    if (this.startInFlight) {
      await this.startInFlight.catch(() => {});
      return { alreadyRunning: true, playit: await this.getPlayitStatus() };
    }
    const task = this.doStartPlayit();
    this.startInFlight = task;
    try {
      return await task;
    } finally {
      if (this.startInFlight === task) {
        this.startInFlight = null;
      }
    }
  }

  private async doStartPlayit(): Promise<{
    alreadyRunning?: boolean;
    playit: PlayitStatus;
  }> {
    const current = await this.getPlayitStatus();
    if (current.running) {
      return { alreadyRunning: true, playit: current };
    }

    const exePath = current.executablePath;
    if (!exePath || (!this.spawnPlayitFn && !fs.existsSync(exePath))) {
      const err = new Error(
        'ไม่พบโปรแกรม playit.exe บนเครื่องนี้ กรุณาดาวน์โหลดและติดตั้งจาก https://playit.gg/download',
      ) as Error & { status?: number };
      err.status = 404;
      throw err;
    }

    this.recentLogs.length = 0;
    this.claimUrl = null;
    this.detectedDomain = null;
    this.externalScanCache = null;

    const child: SpawnedPlayitProcess = this.spawnPlayitFn
      ? this.spawnPlayitFn(exePath)
      : spawn(exePath, [], {
          windowsHide: true,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    child.unref?.();

    const attachReader = (stream: NodeJS.ReadableStream | null) => {
      if (!stream) return;
      let remainder = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        remainder += chunk;
        const lines = remainder.split(/\r?\n/);
        remainder = lines.pop() ?? '';
        for (const line of lines) {
          this.handlePlayitLine(line);
        }
      });
    };

    attachReader(child.stdout);
    attachReader(child.stderr);

    child.on('error', (err) => {
      this.handlePlayitLine(`Playit process error: ${err.message}`);
      if (this.managedChild === child) {
        this.managedChild = null;
        this.onStatusChanged?.();
      }
    });

    child.on('exit', () => {
      if (this.managedChild === child) {
        this.managedChild = null;
      }
      this.detectedDomain = null;
      this.claimUrl = null;
      this.externalScanCache = null;
      this.onStatusChanged?.();
    });

    this.managedChild = child;
    const playit = await this.getPlayitStatus();
    this.onStatusChanged?.();
    return { playit };
  }

  async stopPlayit(): Promise<{ stopped: boolean; playit: PlayitStatus }> {
    this.clearPendingAutoStop();
    let killed = false;
    this.externalScanCache = null;

    if (this.isManagedAlive() && this.managedChild) {
      const child = this.managedChild;
      const pid = child.pid;
      if (this.spawnPlayitFn) {
        child.kill('SIGTERM');
      } else if (pid && process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 4000,
        }).catch(() => {
          child.kill();
        });
      } else {
        child.kill('SIGTERM');
      }
      this.managedChild = null;
      killed = true;
    } else {
      const extPid = await this.checkExternalProcessFn();
      if (extPid) {
        if (process.platform === 'win32') {
          await execFileAsync('taskkill', ['/PID', String(extPid), '/T', '/F'], {
            windowsHide: true,
            timeout: 4000,
          }).catch(() => {});
        } else {
          try {
            process.kill(extPid, 'SIGTERM');
          } catch {
            // Ignore already stopped
          }
        }
        killed = true;
      }
    }

    this.detectedDomain = null;
    this.claimUrl = null;
    this.externalScanCache = null;
    const playit = await this.getPlayitStatus();
    this.onStatusChanged?.();
    return { stopped: killed, playit };
  }

  async handleServerLifecycleChange(
    serverName: string,
    event: ProcessStateEvent | undefined,
    hasAnyActiveServer: () => boolean,
  ): Promise<void> {
    if (!event) return;
    const config = this.db.getServerNetworkConfig(serverName);

    if (event === 'starting' || event === 'online') {
      this.clearPendingAutoStop();
      if (config.autoStartPlayit || config.usePublicPool) {
        try {
          const res = await this.startPlayit();
          if (!res.alreadyRunning) {
            this.notificationBus?.push(
              'info',
              'เปิด Playit.gg อัตโนมัติ',
              `เปิด Playit.gg Tunnel สำหรับ "${serverName}" แล้ว`,
            );
            this.onStatusChanged?.();
          }
        } catch (err) {
          this.notificationBus?.push(
            'warning',
            'เปิด Playit.gg อัตโนมัติไม่สำเร็จ',
            (err as Error).message,
          );
        }
      }
      return;
    }

    if (event === 'stopped' || event === 'crashed') {
      if (config.autoStopPlayit && this.isManagedAlive()) {
        this.clearPendingAutoStop();
        this.pendingAutoStopTimer = setTimeout(() => {
          this.pendingAutoStopTimer = null;
          if (!hasAnyActiveServer() && this.isManagedAlive()) {
            void this.stopPlayit()
              .then((res) => {
                if (res.stopped) {
                  this.notificationBus?.push(
                    'info',
                    'ปิด Playit.gg อัตโนมัติ',
                    'ปิด Playit.gg Tunnel แล้ว เนื่องจากไม่มีเซิร์ฟเวอร์ใดทำงานอยู่',
                  );
                  this.onStatusChanged?.();
                }
              })
              .catch(() => {});
          }
        }, this.autoStopGraceMs);
        if (typeof this.pendingAutoStopTimer.unref === 'function') {
          this.pendingAutoStopTimer.unref();
        }
      }
    }
  }

  async saveShareConfig(
    serverName: string,
    input: {
      publicAddress?: unknown;
      welcomeNote?: unknown;
      autoStartPlayit?: unknown;
      autoStopPlayit?: unknown;
      usePublicPool?: unknown;
    },
  ): Promise<NetworkShareConfig> {
    this.assertServerExists(serverName);

    const updates: {
      publicAddress?: string;
      welcomeNote?: string;
      autoStartPlayit?: boolean;
      autoStopPlayit?: boolean;
      usePublicPool?: boolean;
    } = {};

    if (input.publicAddress !== undefined) {
      updates.publicAddress = String(input.publicAddress ?? '')
        .replace(/[\r\n\0\x00-\x1f\x7f]/g, '')
        .trim()
        .slice(0, 120);
    }

    if (input.welcomeNote !== undefined) {
      updates.welcomeNote = String(input.welcomeNote ?? '')
        .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 240);
    }

    if (typeof input.autoStartPlayit === 'boolean') {
      updates.autoStartPlayit = input.autoStartPlayit;
    }

    if (typeof input.autoStopPlayit === 'boolean') {
      updates.autoStopPlayit = input.autoStopPlayit;
    }

    if (typeof input.usePublicPool === 'boolean') {
      updates.usePublicPool = input.usePublicPool;
    }

    const saved = this.db.upsertServerNetworkConfig(serverName, updates);
    this.onStatusChanged?.();
    return saved;
  }

  shutdown(): void {
    this.clearPendingAutoStop();
    if (this.managedChild && this.managedChild.exitCode === null) {
      const pid = this.managedChild.pid;
      try {
        if (this.spawnPlayitFn) {
          this.managedChild.kill('SIGTERM');
        } else if (pid && process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } else {
          this.managedChild.kill('SIGTERM');
        }
      } catch {
        // Ignore shutdown kill error
      }
      this.managedChild = null;
    }
  }
}
