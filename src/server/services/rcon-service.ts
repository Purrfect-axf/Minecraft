import { Rcon } from 'rcon-client';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';

export interface RconClientLike {
  send(command: string): Promise<string>;
  end(): Promise<void>;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  socket?: { destroy?: () => void } | null;
}

export interface RconConstructorLike {
  connect(options: {
    host: string;
    port: number;
    password: string;
    timeout?: number;
  }): Promise<RconClientLike>;
}

interface PooledRconEntry {
  client: RconClientLike | null;
  configKey: string;
  queue: Promise<void>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export class RconService {
  private readonly serverPaths: ServerPaths;
  private readonly timeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly RconClass: RconConstructorLike;
  private readonly tpsUnsupportedServers = new Set<string>();
  private readonly pool = new Map<string, PooledRconEntry>();

  constructor({
    serverPaths,
    timeoutMs = 4000,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    rconClass = Rcon as unknown as RconConstructorLike,
  }: {
    serverPaths: ServerPaths;
    timeoutMs?: number;
    idleTimeoutMs?: number;
    rconClass?: RconConstructorLike;
  }) {
    this.serverPaths = serverPaths;
    this.timeoutMs = timeoutMs;
    this.idleTimeoutMs = idleTimeoutMs;
    this.RconClass = rconClass;
  }

  resetTpsSupport(serverName: string): void {
    this.tpsUnsupportedServers.delete(serverName);
  }

  isTpsSupported(serverName: string): boolean {
    return !this.tpsUnsupportedServers.has(serverName);
  }

  async getRconOptions(serverName: string): Promise<{
    host: string;
    port: number;
    password: string;
  }> {
    const propPath = this.serverPaths.resolveServerFile(
      serverName,
      'server.properties',
    );
    const props = await readPropertiesFile(propPath);
    if (!Object.keys(props).length) {
      throw new Error('ไม่พบไฟล์ server.properties');
    }
    if (props['enable-rcon'] !== 'true') {
      throw new Error('RCON ปิดอยู่');
    }

    const port = Number.parseInt(props['rcon.port'] || '', 10) || 25575;
    const password = props['rcon.password'] || '';
    const rawIp = (props['server-ip'] || '').trim();
    const host = !rawIp || rawIp === '0.0.0.0' ? '127.0.0.1' : rawIp;

    return { host, port, password };
  }

  private getPoolEntry(serverName: string): PooledRconEntry {
    let entry = this.pool.get(serverName);
    if (!entry) {
      entry = {
        client: null,
        configKey: '',
        queue: Promise.resolve(),
        idleTimer: null,
      };
      this.pool.set(serverName, entry);
    }
    return entry;
  }

  private clearIdleTimer(entry: PooledRconEntry): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleClose(serverName: string, entry: PooledRconEntry): void {
    this.clearIdleTimer(entry);
    if (this.idleTimeoutMs <= 0) return;

    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      const client = entry.client;
      if (client) {
        entry.client = null;
        entry.configKey = '';
        void client.end().catch(() => {});
      }
      if (!entry.client && this.pool.get(serverName) === entry) {
        // Keep queue intact or delete only when idle cleanly
      }
    }, this.idleTimeoutMs);

    if (typeof entry.idleTimer.unref === 'function') {
      entry.idleTimer.unref();
    }
  }

  private attachClientLifecycle(
    entry: PooledRconEntry,
    client: RconClientLike,
  ): void {
    if (typeof client.on !== 'function') return;
    const dropIfCurrent = () => {
      if (entry.client === client) {
        this.clearIdleTimer(entry);
        entry.client = null;
        entry.configKey = '';
      }
    };
    // Always attach 'error' & 'end' listeners so idle/mid-handshake ECONNRESET never crashes the process
    client.on('error', () => {
      dropIfCurrent();
    });
    client.on('end', () => {
      dropIfCurrent();
    });
  }

  private async closeEntryClient(entry: PooledRconEntry): Promise<void> {
    this.clearIdleTimer(entry);
    const existing = entry.client;
    entry.client = null;
    entry.configKey = '';
    if (existing) {
      try {
        await existing.end();
      } catch {
        try {
          existing.socket?.destroy?.();
        } catch {
          // ignore
        }
      }
    }
  }

  async invalidateConnection(serverName: string): Promise<void> {
    const entry = this.pool.get(serverName);
    if (!entry) return;
    await this.closeEntryClient(entry);
  }

  async closeAll(): Promise<void> {
    const entries = [...this.pool.values()];
    this.pool.clear();
    await Promise.all(entries.map((entry) => this.closeEntryClient(entry)));
  }

  private async connectWithTimeout(
    entry: PooledRconEntry,
    options: { host: string; port: number; password: string },
    timeoutMs = this.timeoutMs,
  ): Promise<RconClientLike> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;

    const useNativeRcon =
      this.RconClass === (Rcon as unknown as RconConstructorLike);

    let pendingConnect: Promise<RconClientLike>;
    let preCreatedClient: RconClientLike | null = null;

    if (useNativeRcon) {
      const instance = new Rcon({ ...options, timeout: timeoutMs });
      preCreatedClient = instance as unknown as RconClientLike;
      // Attach listeners BEFORE connect() so ECONNRESET during auth handshake cannot emit unhandled 'error'
      this.attachClientLifecycle(entry, preCreatedClient);
      pendingConnect = instance
        .connect()
        .then(() => preCreatedClient!)
        .catch((err) => {
          try {
            preCreatedClient?.socket?.destroy?.();
          } catch {
            // ignore
          }
          throw err;
        });
    } else {
      pendingConnect = this.RconClass.connect({
        ...options,
        timeout: timeoutMs,
      }).then((client) => {
        this.attachClientLifecycle(entry, client);
        return client;
      });
    }

    // Prevent unhandled rejection if timeout fires first
    const safePending = pendingConnect.then(
      (client) => {
        if (timedOut) {
          void client.end().catch(() => {
            try {
              client.socket?.destroy?.();
            } catch {
              // ignore
            }
          });
        }
        return client;
      },
      (err) => {
        if (timedOut) {
          return undefined as unknown as RconClientLike;
        }
        throw err;
      },
    );

    try {
      return await Promise.race([
        safePending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            try {
              preCreatedClient?.socket?.destroy?.();
            } catch {
              // ignore
            }
            reject(new Error('RCON connection timeout'));
          }, timeoutMs);
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async sendWithTimeout(
    client: RconClientLike,
    command: string,
    timeoutMs: number,
  ): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        client.send(command),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('RCON command timeout')),
            timeoutMs,
          );
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private enqueue<T>(serverName: string, task: () => Promise<T>): Promise<T> {
    const entry = this.getPoolEntry(serverName);
    const run = entry.queue.then(task, task);
    entry.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async sendCommand(
    serverName: string,
    command: string,
    { timeoutMs }: { timeoutMs?: number } = {},
  ): Promise<string> {
    const effectiveTimeout = timeoutMs ?? this.timeoutMs;
    return this.enqueue(serverName, async () => {
      const entry = this.getPoolEntry(serverName);
      this.clearIdleTimer(entry);

      const options = await this.getRconOptions(serverName);
      const nextKey = `${options.host}:${options.port}:${options.password}`;

      let usedExisting = Boolean(entry.client && entry.configKey === nextKey);
      if (entry.client && entry.configKey !== nextKey) {
        await this.closeEntryClient(entry);
        usedExisting = false;
      }

      if (!entry.client) {
        entry.client = await this.connectWithTimeout(entry, options, effectiveTimeout);
        entry.configKey = nextKey;
      }

      try {
        const res = await this.sendWithTimeout(
          entry.client,
          command,
          effectiveTimeout,
        );
        this.scheduleIdleClose(serverName, entry);
        return res;
      } catch (err) {
        await this.closeEntryClient(entry);
        if (!usedExisting) {
          throw err;
        }
        // Reconnect once if a pooled idle/stale socket closed unexpectedly
        entry.client = await this.connectWithTimeout(entry, options, effectiveTimeout);
        entry.configKey = nextKey;
        try {
          const retryRes = await this.sendWithTimeout(
            entry.client,
            command,
            effectiveTimeout,
          );
          this.scheduleIdleClose(serverName, entry);
          return retryRes;
        } catch (retryErr) {
          await this.closeEntryClient(entry);
          throw retryErr;
        }
      }
    });
  }

  async ping(serverName: string, timeoutMs = 1200): Promise<boolean> {
    try {
      await this.enqueue(serverName, async () => {
        const entry = this.getPoolEntry(serverName);
        this.clearIdleTimer(entry);
        const options = await this.getRconOptions(serverName);
        const nextKey = `${options.host}:${options.port}:${options.password}`;

        if (entry.client && entry.configKey !== nextKey) {
          await this.closeEntryClient(entry);
        }
        if (!entry.client) {
          entry.client = await this.connectWithTimeout(entry, options, timeoutMs);
          entry.configKey = nextKey;
        }
        this.scheduleIdleClose(serverName, entry);
      });
      return true;
    } catch {
      return false;
    }
  }

  async getOnlinePlayersInfo(serverName: string): Promise<{
    online: number;
    max: number;
    players: string[];
    raw: string;
  } | null> {
    try {
      const raw = await this.sendCommand(serverName, 'list', {
        timeoutMs: 2000,
      });
      const match = String(raw).match(
        /There are (\d+) of (?:a max of )?(\d+)/i,
      );
      const online = match ? Number.parseInt(match[1], 10) : 0;
      const max = match ? Number.parseInt(match[2], 10) : 0;
      const colonIdx = raw.indexOf(':');
      const players =
        colonIdx >= 0
          ? raw
              .slice(colonIdx + 1)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      return { online, max, players, raw };
    } catch {
      return null;
    }
  }

  async getOnlinePlayersCount(serverName: string): Promise<string> {
    const info = await this.getOnlinePlayersInfo(serverName);
    if (!info) return '-';
    return `${info.online}/${info.max} คน`;
  }

  async getTps(serverName: string): Promise<{ tps: number | null; supported: boolean }> {
    if (this.tpsUnsupportedServers.has(serverName)) {
      return { tps: null, supported: false };
    }
    try {
      const raw = await this.sendCommand(serverName, 'tps', {
        timeoutMs: 2000,
      });
      if (/Unknown or incomplete command|Unknown command/i.test(raw)) {
        this.tpsUnsupportedServers.add(serverName);
        return { tps: null, supported: false };
      }
      // Paper/Purpur format: "TPS from last 1m, 5m, 15m: *20.0, 20.0, 20.0"
      const cleaned = raw.replace(/\x1b\[[0-9;]*m/g, '').replace(/§[0-9a-fklmnor]/gi, '');
      const match = cleaned.match(/:\s*\*?(\d+(?:\.\d+)?)/);
      if (match) {
        const val = Math.min(20, Math.max(0, Number.parseFloat(match[1])));
        return { tps: Number.isFinite(val) ? val : null, supported: true };
      }
      const fallbackNum = cleaned.match(/(\d+(?:\.\d+)?)/);
      if (fallbackNum) {
        const val = Math.min(20, Math.max(0, Number.parseFloat(fallbackNum[1])));
        return { tps: Number.isFinite(val) ? val : null, supported: true };
      }
      return { tps: null, supported: true };
    } catch {
      return { tps: null, supported: !this.tpsUnsupportedServers.has(serverName) };
    }
  }
}
