import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import util from 'node:util';
import type { ServerLifecycleState } from '../../shared/types.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { DiscordService } from './discord-service.ts';
import type { JavaRuntimeService } from './java-runtime-service.ts';
import type { ModService } from './mod-service.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { RconService } from './rcon-service.ts';
import type { WsHub } from './ws-hub.ts';

const execFileAsync = util.promisify(execFile);

const MAX_BUFFER_LINES = 500;
const MAX_AUTO_RESTART_ATTEMPTS = 3;
const AUTO_RESTART_WINDOW_MS = 10 * 60 * 1000;
const STABLE_RESET_MS = 5 * 60 * 1000;
const GRACEFUL_STOP_TIMEOUT_MS = 20000;

export function tokenizeCommandLine(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuote: string | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function isRconNoise(line: string): boolean {
  return line.includes('RCON Client') || line.includes('RCON Listener');
}

interface ManagedProcessRecord {
  child: ChildProcess;
  startedAt: number;
  readyAt: number | null;
  stopping: boolean;
  exited: boolean;
}

export type ProcessStateEvent =
  | 'starting'
  | 'online'
  | 'stopping'
  | 'stopped'
  | 'crashed';

export class ProcessManager {
  private readonly serverPaths: ServerPaths;
  private readonly rconService: RconService;
  private readonly wsHub?: WsHub;
  private readonly modService?: ModService;
  private readonly discordService?: DiscordService;
  private readonly notificationBus?: NotificationBus;
  private readonly javaRuntimeService?: JavaRuntimeService;
  private readonly spawnFn: typeof spawn;
  private readonly gracefulStopTimeoutMs: number;

  private readonly processes = new Map<string, ManagedProcessRecord>();
  private readonly externalPids = new Map<string, number[]>();
  private readonly logBuffers = new Map<string, string[]>();
  private readonly readyState = new Map<string, boolean>();
  private readonly stoppingState = new Set<string>();
  private readonly crashedState = new Set<string>();
  private readonly autoRestartHistory = new Map<string, number[]>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  private externalScanTimer: ReturnType<typeof setInterval> | null = null;
  private discordTimer: ReturnType<typeof setInterval> | null = null;
  private onStateChangeCb?: (serverName: string, event?: ProcessStateEvent) => void;
  private onConsoleLineCb?: (serverName: string, line: string) => void;

  constructor({
    serverPaths,
    rconService,
    wsHub,
    modService,
    discordService,
    notificationBus,
    javaRuntimeService,
    spawnFn = spawn,
    gracefulStopTimeoutMs = GRACEFUL_STOP_TIMEOUT_MS,
    externalScanIntervalMs = 10000,
    discordRefreshIntervalMs = 30000,
  }: {
    serverPaths: ServerPaths;
    rconService: RconService;
    wsHub?: WsHub;
    modService?: ModService;
    discordService?: DiscordService;
    notificationBus?: NotificationBus;
    javaRuntimeService?: JavaRuntimeService;
    spawnFn?: typeof spawn;
    gracefulStopTimeoutMs?: number;
    externalScanIntervalMs?: number;
    discordRefreshIntervalMs?: number;
  }) {
    this.serverPaths = serverPaths;
    this.rconService = rconService;
    this.wsHub = wsHub;
    this.modService = modService;
    this.discordService = discordService;
    this.notificationBus = notificationBus;
    this.javaRuntimeService = javaRuntimeService;
    this.spawnFn = spawnFn;
    this.gracefulStopTimeoutMs = gracefulStopTimeoutMs;

    this.wsHub?.setReplayProvider((name, limit) =>
      this.getRecentLogs(name, limit),
    );

    if (externalScanIntervalMs > 0) {
      this.externalScanTimer = setInterval(
        () => this.scanAllExternalProcesses(),
        externalScanIntervalMs,
      );
      if (typeof this.externalScanTimer.unref === 'function') {
        this.externalScanTimer.unref();
      }
    }

    if (discordRefreshIntervalMs > 0) {
      this.discordTimer = setInterval(
        () => this.refreshDiscordPlayerCounts(),
        discordRefreshIntervalMs,
      );
      if (typeof this.discordTimer.unref === 'function') {
        this.discordTimer.unref();
      }
    }
  }

  setOnStateChange(
    cb: (serverName: string, event?: ProcessStateEvent) => void,
  ): void {
    this.onStateChangeCb = cb;
  }

  setOnConsoleLine(
    cb: (serverName: string, line: string) => void,
  ): void {
    this.onConsoleLineCb = cb;
  }

  private emitStateChange(
    serverName: string,
    event?: ProcessStateEvent,
  ): void {
    this.onStateChangeCb?.(serverName, event);
  }

  shutdown(): void {
    if (this.externalScanTimer) {
      clearInterval(this.externalScanTimer);
      this.externalScanTimer = null;
    }
    if (this.discordTimer) {
      clearInterval(this.discordTimer);
      this.discordTimer = null;
    }
    for (const t of this.timers) {
      clearTimeout(t);
    }
    this.timers.clear();

    // Detach stdio listeners without killing running Minecraft processes
    for (const proc of this.processes.values()) {
      proc.child.stdout?.removeAllListeners();
      proc.child.stderr?.removeAllListeners();
      proc.child.removeAllListeners('exit');
      proc.child.unref();
    }
  }

  private async refreshDiscordPlayerCounts(): Promise<void> {
    if (!this.discordService?.webhookUrl) return;
    for (const [serverName, isReady] of this.readyState.entries()) {
      if (!isReady) continue;
      try {
        const count = await this.rconService.getOnlinePlayersCount(serverName);
        await this.discordService.sendStatus(
          serverName,
          'เซิร์ฟเวอร์เปิดพร้อมเล่นแล้ว',
          'เข้ามาลุยกันได้เลยครับ',
          '#2DD4BF',
          count,
          true,
        );
      } catch {
        // Ignore transient RCON error
      }
    }
  }

  /**
   * Batched background OS scan: queries Windows processes ONCE for all servers,
   * avoiding spawning PowerShell on every UI click.
   */
  async scanAllExternalProcesses(): Promise<void> {
    if (process.platform !== 'win32' || !fs.existsSync(this.serverPaths.root)) {
      return;
    }

    try {
      const entries = await fsp.readdir(this.serverPaths.root, {
        withFileTypes: true,
      });
      const folders = entries
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => ({
          name: d.name,
          fullPathLower: path.join(this.serverPaths.root, d.name).toLowerCase(),
        }));

      if (!folders.length) {
        this.externalPids.clear();
        return;
      }

      const psCommand =
        "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe' OR Name='java.exe' OR Name='javaw.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          psCommand,
        ],
        { timeout: 6000, windowsHide: true },
      );

      const trimmed = stdout.trim();
      if (!trimmed) {
        this.externalPids.clear();
        return;
      }

      const rawParsed = JSON.parse(trimmed) as
        | { ProcessId?: number; CommandLine?: string }
        | Array<{ ProcessId?: number; CommandLine?: string }>;
      const list = Array.isArray(rawParsed) ? rawParsed : [rawParsed];

      const nextMap = new Map<string, number[]>();
      for (const proc of list) {
        const cmdLine = String(proc.CommandLine || '').toLowerCase();
        const pid = Number(proc.ProcessId);
        if (!cmdLine || !Number.isInteger(pid)) continue;
        for (const srv of folders) {
          if (cmdLine.includes(srv.fullPathLower)) {
            if (!nextMap.has(srv.name)) nextMap.set(srv.name, []);
            nextMap.get(srv.name)!.push(pid);
          }
        }
      }

      this.externalPids.clear();
      for (const [k, v] of nextMap.entries()) {
        this.externalPids.set(k, v);
      }
    } catch {
      // Keep previous cached scan on transient PowerShell errors
    }
  }

  getExternalPids(serverName: string): number[] {
    return this.externalPids.get(serverName) || [];
  }

  async parseLaunchCommand(targetFolder: string): Promise<{
    command: string;
    args: string[];
    isDirectJava: boolean;
  }> {
    const runBatPath = path.join(targetFolder, 'run.bat');
    const startBatPath = path.join(targetFolder, 'start.bat');
    const batFileName = fs.existsSync(runBatPath)
      ? 'run.bat'
      : fs.existsSync(startBatPath)
        ? 'start.bat'
        : null;
    const batPath = batFileName ? path.join(targetFolder, batFileName) : null;
    const jvmArgsPath = path.join(targetFolder, 'user_jvm_args.txt');

    if (batPath && batFileName) {
      const batContent = await fsp.readFile(batPath, 'utf8');
      const lines = batContent.split(/\r?\n/).map((l) => l.trim());
      for (const line of lines) {
        if (
          !line ||
          line.startsWith('@echo') ||
          line.startsWith('REM') ||
          line.startsWith('::') ||
          line.toLowerCase() === 'pause'
        ) {
          continue;
        }
        const tokens = tokenizeCommandLine(line).filter((t) => t !== '%*');
        if (!tokens.length) continue;

        const exeName = path.basename(tokens[0]).toLowerCase();
        if (exeName === 'java' || exeName === 'java.exe') {
          const args = tokens.slice(1);
          const hasEncoding = args.some((a) =>
            a.startsWith('-Dfile.encoding='),
          );
          if (!hasEncoding) {
            const insertIdx = args.findIndex(
              (a) => a === '-jar' || a.startsWith('@'),
            );
            if (insertIdx >= 0) {
              args.splice(insertIdx, 0, '-Dfile.encoding=UTF-8');
            } else {
              args.unshift('-Dfile.encoding=UTF-8');
            }
          }
          if (!args.includes('nogui') && !args.includes('--nogui')) {
            args.push('nogui');
          }
          return { command: tokens[0], args, isDirectJava: true };
        }
      }

      if (process.platform === 'win32') {
        return {
          command: 'cmd.exe',
          args: ['/d', '/s', '/c', batFileName],
          isDirectJava: false,
        };
      }
      throw new Error(`ไม่สามารถรัน ${batFileName} บนระบบปฏิบัติการนี้ได้`);
    }

    if (fs.existsSync(path.join(targetFolder, 'server.jar'))) {
      const args = ['-Dfile.encoding=UTF-8'];
      if (fs.existsSync(jvmArgsPath)) {
        args.push('@user_jvm_args.txt');
      }
      args.push('-jar', 'server.jar', 'nogui');
      return { command: 'java', args, isDirectJava: true };
    }

    throw new Error('ไม่พบไฟล์ run.bat, start.bat หรือ server.jar');
  }

  private async findServerRootPidsDirect(serverName: string): Promise<number[]> {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (process.platform !== 'win32') return [];
    const escapedFolder = targetFolder.replace(/'/g, "''");
    const psCommand = `Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='java.exe' OR Name='javaw.exe'" | Where-Object { $_.CommandLine -like '*${escapedFolder}*' } | Select-Object -ExpandProperty ProcessId`;
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          psCommand,
        ],
        { timeout: 6000, windowsHide: true },
      );
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))
        .map(Number);
    } catch {
      return [];
    }
  }

  async killServerProcessTree(serverName: string): Promise<number> {
    const managed = this.processes.get(serverName);
    let killed = 0;

    if (managed?.child?.pid) {
      try {
        if (process.platform === 'win32') {
          await execFileAsync(
            'taskkill.exe',
            ['/PID', String(managed.child.pid), '/T', '/F'],
            { timeout: 6000, windowsHide: true },
          );
        } else {
          process.kill(managed.child.pid, 'SIGKILL');
        }
        killed++;
      } catch {
        // Already exited
      }
    }

    const pids = await this.findServerRootPidsDirect(serverName);
    for (const pid of pids) {
      try {
        if (process.platform === 'win32') {
          await execFileAsync(
            'taskkill.exe',
            ['/PID', String(pid), '/T', '/F'],
            { timeout: 6000, windowsHide: true },
          );
        } else {
          process.kill(pid, 'SIGKILL');
        }
        killed++;
      } catch {
        // Already exited
      }
    }
    this.externalPids.delete(serverName);
    return killed;
  }

  private async waitUntilProcessesGone(
    serverName: string,
    maxWaitMs = 15000,
    intervalMs = 400,
  ): Promise<boolean> {
    let waited = 0;
    while (waited < maxWaitMs) {
      const managed = this.processes.get(serverName);
      const pids = await this.findServerRootPidsDirect(serverName);
      if (!managed && pids.length === 0) {
        this.externalPids.delete(serverName);
        return true;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
      waited += intervalMs;
    }
    return false;
  }

  isManagedAlive(serverName: string): boolean {
    const proc = this.processes.get(serverName);
    return !!(proc && proc.child.exitCode === null && !proc.exited);
  }

  isAliveCached(serverName: string): boolean {
    return (
      this.isManagedAlive(serverName) ||
      this.getExternalPids(serverName).length > 0
    );
  }

  getActiveServerNames(): string[] {
    const active = new Set<string>();
    for (const [name] of this.processes) {
      if (this.isManagedAlive(name)) active.add(name);
    }
    for (const [name, pids] of this.externalPids) {
      if (pids.length > 0) active.add(name);
    }
    for (const name of this.stoppingState) {
      active.add(name);
    }
    return [...active];
  }

  hasAnyActiveServer(): boolean {
    return this.getActiveServerNames().length > 0;
  }

  getLifecycleState(serverName: string, rconOnline = false): ServerLifecycleState {
    if (this.stoppingState.has(serverName)) return 'stopping';
    if (this.readyState.get(serverName) || rconOnline) return 'online';
    if (this.isManagedAlive(serverName) || this.getExternalPids(serverName).length > 0) {
      return 'starting';
    }
    if (this.crashedState.has(serverName)) return 'crashed';
    return 'offline';
  }

  getAutoRestartCount(serverName: string): number {
    const now = Date.now();
    return (this.autoRestartHistory.get(serverName) || []).filter(
      (ts) => now - ts < AUTO_RESTART_WINDOW_MS,
    ).length;
  }

  pushBufferLine(serverName: string, line: string): void {
    if (!line || isRconNoise(line)) return;
    if (!this.logBuffers.has(serverName)) {
      this.logBuffers.set(serverName, []);
    }
    const buf = this.logBuffers.get(serverName)!;
    buf.push(line);
    if (buf.length > MAX_BUFFER_LINES) {
      buf.splice(0, buf.length - MAX_BUFFER_LINES);
    }
    this.wsHub?.queueConsoleLine(serverName, line);
    this.onConsoleLineCb?.(serverName, line);
  }

  private handleConsoleLine(
    serverName: string,
    procRecord: ManagedProcessRecord,
    line: string,
  ): void {
    this.pushBufferLine(serverName, line);

    if (
      !this.readyState.get(serverName) &&
      line.includes('Done (') &&
      line.includes('For help, type "help"')
    ) {
      this.readyState.set(serverName, true);
      this.crashedState.delete(serverName);
      procRecord.readyAt = Date.now();
      this.emitStateChange(serverName, 'online');

      const resetTimer = setTimeout(() => {
        this.timers.delete(resetTimer);
        if (this.processes.get(serverName) === procRecord && !procRecord.exited) {
          this.autoRestartHistory.set(serverName, []);
        }
      }, STABLE_RESET_MS);
      if (typeof resetTimer.unref === 'function') resetTimer.unref();
      this.timers.add(resetTimer);

      this.rconService
        .getOnlinePlayersCount(serverName)
        .then((count) =>
          this.discordService?.sendStatus(
            serverName,
            'เซิร์ฟเวอร์เปิดพร้อมเล่นแล้ว',
            'เข้ามาลุยกันได้เลยครับ',
            '#2DD4BF',
            count,
            true,
          ),
        )
        .catch(() => {});
    }
  }

  private async handleUnexpectedCrash(
    serverName: string,
    procRecord: ManagedProcessRecord,
    wasReady: boolean,
    exitCode: number | null,
  ): Promise<void> {
    const now = Date.now();
    if (procRecord.readyAt && now - procRecord.readyAt >= STABLE_RESET_MS) {
      this.autoRestartHistory.set(serverName, []);
    }

    const recentAttempts = (this.autoRestartHistory.get(serverName) || []).filter(
      (ts) => now - ts < AUTO_RESTART_WINDOW_MS,
    );

    const targetFolder = this.serverPaths.resolveServer(serverName);
    let report: { disabled: string[] } = { disabled: [] };
    if (this.modService) {
      try {
        report = await this.modService.scanAndDisableClientOnlyMods(targetFolder);
      } catch {
        report = { disabled: [] };
      }
    }

    if (
      recentAttempts.length < MAX_AUTO_RESTART_ATTEMPTS &&
      (report.disabled.length > 0 || !wasReady)
    ) {
      recentAttempts.push(now);
      this.autoRestartHistory.set(serverName, recentAttempts);

      const attemptNum = recentAttempts.length;
      const title =
        report.disabled.length > 0
          ? 'ตรวจพบม็อด Client ทำให้เซิร์ฟเวอร์พัง — กักกันอัตโนมัติแล้ว'
          : `เซิร์ฟเวอร์ปิดตัวผิดปกติ (Exit ${exitCode}) — กำลังลองเปิดใหม่`;
      const msg =
        report.disabled.length > 0
          ? `กักกันไฟล์ ${report.disabled.length} ไฟล์ออกจาก **${serverName}** ไปที่ quarantined-client-mods/:\n` +
            report.disabled.map((f) => `• ${f}`).join('\n') +
            `\nกำลังลองเปิดเซิร์ฟเวอร์อีกครั้ง (${attemptNum}/${MAX_AUTO_RESTART_ATTEMPTS})`
          : `กำลังลองรีสตาร์ท **${serverName}** (${attemptNum}/${MAX_AUTO_RESTART_ATTEMPTS})`;

      this.notificationBus?.push('quarantine', title, msg);
      this.discordService?.sendStatus(serverName, title, msg, '#FBBF24', '', false);

      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.start(serverName, { manual: false }).catch(() => {});
      }, 2000);
      if (typeof timer.unref === 'function') timer.unref();
      this.timers.add(timer);
      return;
    }

    this.crashedState.add(serverName);
    this.emitStateChange(serverName, 'crashed');
    const title = 'เปิดเซิร์ฟเวอร์ไม่สำเร็จหลังลองซ้ำหลายครั้ง';
    const msg = `**${serverName}** หยุดทำงานเกิน ${MAX_AUTO_RESTART_ATTEMPTS} ครั้งใน 10 นาที กรุณาตรวจสอบ Log ด้วยตนเอง`;
    this.notificationBus?.push('error', title, msg);
    this.discordService?.sendStatus(serverName, title, msg, '#F87171', '', false);
  }

  async start(
    serverName: string,
    opts: { manual?: boolean; notifyDiscord?: boolean } = {},
  ) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์');
    }

    if (opts.manual) {
      this.autoRestartHistory.set(serverName, []);
    }
    this.crashedState.delete(serverName);
    this.stoppingState.delete(serverName);
    this.rconService.resetTpsSupport(serverName);

    if (this.isManagedAlive(serverName)) {
      return { alreadyRunning: true };
    }

    try {
      const killedCount = await this.killServerProcessTree(serverName);
      if (killedCount > 0) {
        await this.waitUntilProcessesGone(serverName, 8000, 400);
      }
    } catch {
      // No zombie process
    }

    const launch = await this.parseLaunchCommand(targetFolder);
    let spawnEnv: NodeJS.ProcessEnv | undefined;
    if (this.javaRuntimeService) {
      try {
        const resolvedJava =
          await this.javaRuntimeService.resolveJavaForServer(serverName);
        if (resolvedJava) {
          const cmdBase = path.basename(launch.command).toLowerCase();
          if (
            launch.isDirectJava &&
            (cmdBase === 'java' || cmdBase === 'java.exe')
          ) {
            launch.command = resolvedJava;
          } else {
            const binDir = path.dirname(resolvedJava);
            const javaHome = path.resolve(binDir, '..');
            const nextEnv: NodeJS.ProcessEnv = {};
            let existingPath = '';
            for (const [k, v] of Object.entries(process.env)) {
              if (k.toUpperCase() === 'PATH') {
                if (!existingPath && v) existingPath = v;
                continue;
              }
              if (k.toUpperCase() === 'JAVA_HOME') continue;
              nextEnv[k] = v;
            }
            nextEnv.PATH = existingPath
              ? `${binDir}${path.delimiter}${existingPath}`
              : binDir;
            nextEnv.JAVA_HOME = javaHome;
            spawnEnv = nextEnv;
          }
        }
      } catch {
        // Keep default launch command on unexpected lookup failure
      }
    }
    this.readyState.set(serverName, false);

    const child = this.spawnFn(launch.command, launch.args, {
      cwd: targetFolder,
      detached: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(spawnEnv ? { env: spawnEnv } : {}),
    });
    child.unref();

    const procRecord: ManagedProcessRecord = {
      child,
      startedAt: Date.now(),
      readyAt: null,
      stopping: false,
      exited: false,
    };
    this.processes.set(serverName, procRecord);
    this.emitStateChange(serverName, 'starting');

    const attachLineReader = (stream: NodeJS.ReadableStream | null) => {
      if (!stream) return;
      let remainder = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        remainder += chunk;
        const lines = remainder.split(/\r?\n/);
        remainder = lines.pop() ?? '';
        for (const line of lines) {
          this.handleConsoleLine(serverName, procRecord, line);
        }
      });
      stream.on('end', () => {
        if (remainder) {
          this.handleConsoleLine(serverName, procRecord, remainder);
          remainder = '';
        }
      });
    };

    attachLineReader(child.stdout);
    attachLineReader(child.stderr);

    child.on('exit', (code) => {
      procRecord.exited = true;
      if (this.processes.get(serverName) === procRecord) {
        this.processes.delete(serverName);
      }
      const wasReady = this.readyState.get(serverName) === true;
      this.readyState.set(serverName, false);
      this.stoppingState.delete(serverName);
      this.externalPids.delete(serverName);
      void this.rconService.invalidateConnection(serverName).catch(() => {});
      this.emitStateChange(serverName, 'stopped');

      if (!procRecord.stopping && code !== 0 && code !== null) {
        this.handleUnexpectedCrash(serverName, procRecord, wasReady, code);
      }
    });

    if (opts.notifyDiscord !== false) {
      this.discordService?.sendStatus(
        serverName,
        'กำลังเปิดเซิร์ฟเวอร์...',
        'รอโหลดโลกและระบบสักครู่นะครับ',
        '#FBBF24',
        'กำลังโหลด...',
        true,
      );
    }

    return { started: true, pid: child.pid };
  }

  async sendCommand(serverName: string, command: string) {
    this.serverPaths.assertServerName(serverName);
    if (typeof command !== 'string' || !command.trim()) {
      throw new Error('กรุณาระบุคำสั่ง');
    }

    const proc = this.processes.get(serverName);
    if (proc && !proc.exited && proc.child.stdin?.writable) {
      proc.child.stdin.write(`${command.trim()}\n`);
      return { via: 'stdin', response: 'ส่งคำสั่งผ่าน stdin แล้ว' };
    }

    const response = await this.rconService.sendCommand(
      serverName,
      command.trim(),
    );
    return { via: 'rcon', response };
  }

  async stop(serverName: string) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบโฟลเดอร์');
    }

    this.readyState.set(serverName, false);
    this.stoppingState.add(serverName);
    this.emitStateChange(serverName, 'stopping');

    const proc = this.processes.get(serverName);
    if (proc) proc.stopping = true;

    let stopSent = false;
    if (proc && !proc.exited && proc.child.stdin?.writable) {
      proc.child.stdin.write('stop\n');
      stopSent = true;
    } else {
      try {
        await this.rconService.sendCommand(serverName, 'stop');
        stopSent = true;
      } catch {
        // RCON unavailable
      }
    }

    const goneGracefully = await this.waitUntilProcessesGone(
      serverName,
      this.gracefulStopTimeoutMs,
      400,
    );

    if (!goneGracefully) {
      await this.killServerProcessTree(serverName);
      await this.waitUntilProcessesGone(serverName, 5000, 300);
    }

    this.readyState.set(serverName, false);
    this.stoppingState.delete(serverName);
    this.externalPids.delete(serverName);
    void this.rconService.invalidateConnection(serverName).catch(() => {});
    this.emitStateChange(serverName, 'stopped');

    this.discordService?.sendStatus(
      serverName,
      'เซิร์ฟเวอร์ปิดแล้ว',
      'พักผ่อนเจอกันใหม่ครับ',
      '#F87171',
      'ออฟไลน์',
      true,
    );

    return { stopped: true, graceful: goneGracefully, stopSent };
  }

  async forceKill(serverName: string) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบโฟลเดอร์');
    }
    const proc = this.processes.get(serverName);
    if (proc) proc.stopping = true;
    this.readyState.set(serverName, false);
    this.stoppingState.add(serverName);
    this.emitStateChange(serverName, 'stopping');
    const killedCount = await this.killServerProcessTree(serverName);
    await this.waitUntilProcessesGone(serverName, 5000, 300);
    this.readyState.set(serverName, false);
    this.stoppingState.delete(serverName);
    this.externalPids.delete(serverName);
    void this.rconService.invalidateConnection(serverName).catch(() => {});
    this.emitStateChange(serverName, 'stopped');
    this.discordService?.sendStatus(
      serverName,
      'บังคับปิดเซิร์ฟเวอร์แล้ว',
      'ดำเนินการ Force Kill เรียบร้อย',
      '#EF4444',
      'ออฟไลน์',
      true,
    );
    return { killed: true, killedCount };
  }

  async restart(serverName: string) {
    await this.stop(serverName);
    this.discordService?.sendStatus(
      serverName,
      'กำลังรีสตาร์ท...',
      'เซิร์ฟเวอร์กำลังรีบูตตัวเอง รอแป๊บนะ',
      '#3B82F6',
      'กำลังโหลด...',
      true,
    );
    return this.start(serverName, { manual: true, notifyDiscord: false });
  }

  async ensureServerFullyStopped(serverName: string): Promise<number> {
    const proc = this.processes.get(serverName);
    if (proc) proc.stopping = true;

    let killedCount = 0;
    try {
      if (proc && !proc.exited && proc.child.stdin?.writable) {
        proc.child.stdin.write('stop\n');
        await this.waitUntilProcessesGone(serverName, 5000, 400);
      } else {
        await this.rconService.sendCommand(serverName, 'stop', {
          timeoutMs: 2500,
        });
        await new Promise((r) => setTimeout(r, 2000));
      }
    } catch {
      // Offline
    }

    const pids = await this.findServerRootPidsDirect(serverName);
    if (this.isManagedAlive(serverName) || pids.length > 0) {
      killedCount = await this.killServerProcessTree(serverName);
      await this.waitUntilProcessesGone(serverName, 10000, 400);
    }

    this.readyState.set(serverName, false);
    this.stoppingState.delete(serverName);
    this.externalPids.delete(serverName);
    void this.rconService.invalidateConnection(serverName).catch(() => {});
    this.emitStateChange(serverName, 'stopped');
    return killedCount;
  }

  getCachedUptime(serverName: string, isRunning: boolean): string {
    if (!isRunning) return '0 ชั่วโมง 0 นาที';
    const proc = this.processes.get(serverName);
    if (proc?.startedAt) {
      const diffMins = Math.max(0, Math.floor((Date.now() - proc.startedAt) / 60000));
      return `${Math.floor(diffMins / 60)} ชั่วโมง ${diffMins % 60} นาที`;
    }
    return '0 ชั่วโมง 0 นาที';
  }

  async getStatus(serverName: string) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    const managedAlive = this.isManagedAlive(serverName);
    const pidAlive = !managedAlive && this.getExternalPids(serverName).length > 0;
    const isRunning =
      managedAlive || pidAlive || this.readyState.get(serverName) === true;

    let uptime = this.getCachedUptime(serverName, isRunning);
    if (isRunning && !this.processes.has(serverName)) {
      const logPath = path.join(targetFolder, 'logs', 'latest.log');
      try {
        const stat = await fsp.stat(logPath);
        const startedAt = stat.birthtimeMs || stat.mtimeMs;
        const diffMins = Math.max(0, Math.floor((Date.now() - startedAt) / 60000));
        uptime = `${Math.floor(diffMins / 60)} ชั่วโมง ${diffMins % 60} นาที`;
      } catch {
        // Keep default
      }
    }

    const state = this.getLifecycleState(serverName, false);
    return {
      isRunning,
      managed: managedAlive,
      state,
      uptime,
      message: isRunning ? 'Online' : 'Offline',
    };
  }

  async getRecentLogs(serverName: string, limit = 500): Promise<string[]> {
    const buf = this.logBuffers.get(serverName);
    if (buf && buf.length > 0) {
      return buf.slice(-limit);
    }

    const logPath = this.serverPaths.resolveServerFile(
      serverName,
      'logs/latest.log',
    );
    try {
      const stat = await fsp.stat(logPath);
      const maxRead = 256 * 1024;
      let text: string;
      if (stat.size > maxRead) {
        const handle = await fsp.open(logPath, 'r');
        try {
          const buffer = Buffer.alloc(maxRead);
          await handle.read(buffer, 0, maxRead, stat.size - maxRead);
          text = buffer.toString('utf8');
        } finally {
          await handle.close();
        }
      } else {
        text = await fsp.readFile(logPath, 'utf8');
      }

      return text
        .split(/\r?\n/)
        .filter((line) => line && !isRconNoise(line))
        .slice(-limit);
    } catch {
      return [];
    }
  }

  renameServerState(oldName: string, newName: string): void {
    if (this.logBuffers.has(oldName)) {
      this.logBuffers.set(newName, this.logBuffers.get(oldName)!);
      this.logBuffers.delete(oldName);
    }
    if (this.readyState.has(oldName)) {
      this.readyState.set(newName, this.readyState.get(oldName)!);
      this.readyState.delete(oldName);
    }
    this.crashedState.delete(oldName);
    this.discordService?.renameServer(oldName, newName);
  }

  deleteServerState(serverName: string): void {
    this.logBuffers.delete(serverName);
    this.readyState.delete(serverName);
    this.crashedState.delete(serverName);
    this.stoppingState.delete(serverName);
    this.autoRestartHistory.delete(serverName);
    this.externalPids.delete(serverName);
    this.discordService?.deleteServer(serverName);
  }
}
