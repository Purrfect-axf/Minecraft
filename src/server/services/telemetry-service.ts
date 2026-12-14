import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import si from 'systeminformation';
import type {
  ServerSummary,
  TelemetrySample,
  TelemetryServerMetrics,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import {
  detectLanIpv4Addresses,
  getPreferredLanIp,
  getRadminIp,
} from '../lib/fs-utils.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ProcessManager } from './process-manager.ts';
import type { RconService } from './rcon-service.ts';
import type { WsHub } from './ws-hub.ts';

export interface SystemInfoProvider {
  currentLoad(): Promise<{ currentLoad: number }>;
  fsSize(): Promise<Array<{ mount: string; available: number; size: number }>>;
}

function createDefaultSystemInfoProvider(
  serverPaths: ServerPaths,
): SystemInfoProvider {
  return {
    currentLoad: () => si.currentLoad(),
    async fsSize() {
      try {
        const statTarget = fs.existsSync(serverPaths.root)
          ? serverPaths.root
          : path.parse(serverPaths.root).root || process.cwd();
        const stat = await fsp.statfs(statTarget);
        const blockSize = Number(stat.bsize) || 4096;
        const total = Number(stat.blocks) * blockSize;
        const available = Number(stat.bavail) * blockSize;
        if (Number.isFinite(total) && total > 0 && Number.isFinite(available)) {
          const rootMount = path.parse(statTarget).root;
          const mount =
            process.platform === 'win32'
              ? rootMount.replace(/[\\/]+$/, '')
              : rootMount || '/';
          return [{ mount, available, size: total }];
        }
      } catch {
        // Fall back to systeminformation if statfs is unavailable
      }
      return si.fsSize();
    },
  };
}

export class TelemetryService {
  private readonly serverPaths: ServerPaths;
  private readonly processManager: ProcessManager;
  private readonly rconService: RconService;
  private readonly db: DashboardDatabase;
  private readonly wsHub?: WsHub;
  private readonly si: SystemInfoProvider;
  private readonly publicHost: string;
  private maxUploadMb: number;
  private discordWebhookConfigured: boolean;
  private readonly isBackupInProgressFn?: (name: string) => boolean;
  private readonly getRadminIpFn: () => string | null;

  private readonly memorySamples: TelemetrySample[] = [];
  private readonly maxMemorySamples = 120; // 4 minutes at 2s intervals

  private lastDiskAt = 0;
  private cachedDisk: {
    mount: string | null;
    freeGb: number | null;
    totalGb: number | null;
  } = { mount: null, freeGb: null, totalGb: null };

  private lastRconAt = 0;
  private cachedServerMetrics = new Map<string, TelemetryServerMetrics>();
  private stoppedEpoch = new Map<string, number>();
  private autoStartOverrides = new Map<string, boolean>();
  private cachedSummaries: ServerSummary[] = [];

  private samplerTimer: ReturnType<typeof setInterval> | null = null;
  private sampling = false;
  private pendingResample = false;
  private pendingForceRcon = false;
  private inFlightPromise: Promise<TelemetrySample> | null = null;

  constructor({
    serverPaths,
    processManager,
    rconService,
    db,
    wsHub,
    systemInfo,
    publicHost = '',
    maxUploadMb = 500,
    discordWebhookConfigured = false,
    isBackupInProgressFn,
    getRadminIpFn = () => getRadminIp(),
    sampleIntervalMs = 2000,
  }: {
    serverPaths: ServerPaths;
    processManager: ProcessManager;
    rconService: RconService;
    db: DashboardDatabase;
    wsHub?: WsHub;
    systemInfo?: SystemInfoProvider;
    publicHost?: string;
    maxUploadMb?: number;
    discordWebhookConfigured?: boolean;
    isBackupInProgressFn?: (name: string) => boolean;
    getRadminIpFn?: () => string | null;
    sampleIntervalMs?: number;
  }) {
    this.serverPaths = serverPaths;
    this.processManager = processManager;
    this.rconService = rconService;
    this.db = db;
    this.wsHub = wsHub;
    this.si = systemInfo ?? createDefaultSystemInfoProvider(serverPaths);
    this.publicHost = publicHost;
    this.maxUploadMb = maxUploadMb;
    this.discordWebhookConfigured = discordWebhookConfigured;
    this.isBackupInProgressFn = isBackupInProgressFn;
    this.getRadminIpFn = getRadminIpFn;

    if (sampleIntervalMs > 0) {
      this.samplerTimer = setInterval(() => {
        this.collectSample().catch(() => {});
      }, sampleIntervalMs);
      if (typeof this.samplerTimer.unref === 'function') {
        this.samplerTimer.unref();
      }
    }
  }

  shutdown(): void {
    if (this.samplerTimer) {
      clearInterval(this.samplerTimer);
      this.samplerTimer = null;
    }
  }

  setDiscordWebhookConfigured(configured: boolean): void {
    this.discordWebhookConfigured = Boolean(configured);
  }

  setMaxUploadMb(mb: number): void {
    if (Number.isFinite(mb) && mb > 0) {
      this.maxUploadMb = mb;
    }
  }

  private findMatchingDisk(
    disks: Array<{ mount: string; available: number; size: number }>,
  ) {
    if (!Array.isArray(disks) || disks.length === 0) return null;
    const parsedRoot = path.parse(this.serverPaths.root).root;

    if (process.platform === 'win32' && parsedRoot) {
      const prefix = parsedRoot.slice(0, 2).toLowerCase();
      const exact = disks.find((d) =>
        String(d.mount || '').toLowerCase().startsWith(prefix),
      );
      if (exact) return exact;
    }

    const normalized = this.serverPaths.root.toLowerCase();
    let best: { mount: string; available: number; size: number } | null = null;
    for (const d of disks) {
      const m = String(d.mount || '').toLowerCase();
      if (m && normalized.startsWith(m) && (!best || m.length > best.mount.length)) {
        best = d;
      }
    }
    return best || disks[0];
  }

  /**
   * Synchronously clears cached online metrics when a server stops or crashes,
   * so telemetry & summaries reflect offline immediately without waiting for the next RCON cycle.
   */
  markServerStopped(serverName: string): void {
    this.stoppedEpoch.set(serverName, (this.stoppedEpoch.get(serverName) ?? 0) + 1);
    const prev = this.cachedServerMetrics.get(serverName);
    const tpsSupported =
      prev?.tpsSupported ?? this.rconService.isTpsSupported(serverName);
    const playersMax = prev?.playersMax ?? 20;
    const stoppedMetrics: TelemetryServerMetrics = {
      online: false,
      state: 'offline',
      tps: null,
      tpsSupported,
      playersOnline: 0,
      playersMax,
      uptime: '0 ชั่วโมง 0 นาที',
    };
    this.cachedServerMetrics.set(serverName, stoppedMetrics);
    this.cachedSummaries = this.cachedSummaries.map((s) =>
      s.name === serverName
        ? {
            ...s,
            state: 'offline',
            playersOnline: 0,
            tps: null,
            uptime: '0 ชั่วโมง 0 นาที',
          }
        : s,
    );
  }

  private applyNetworkState(summaries: ServerSummary[]): ServerSummary[] {
    const networkConfigs = this.db.getAllServerNetworkConfigs();
    const radminIp = this.getRadminIpFn();
    return summaries.map((s) => {
      const netCfg = networkConfigs.get(s.name);
      const savedPublic = netCfg?.publicAddress?.trim() || '';
      const defaultRadmin =
        !this.publicHost && radminIp ? `${radminIp}:${s.port}` : null;
      const resolvedPublic = savedPublic || defaultRadmin;
      return {
        ...s,
        publicAddress: resolvedPublic,
        autoStart: this.autoStartOverrides.has(s.name)
          ? this.autoStartOverrides.get(s.name)!
          : Boolean(s.autoStart),
      };
    });
  }

  refreshCachedNetworkState(): void {
    if (this.cachedSummaries.length > 0) {
      this.cachedSummaries = this.applyNetworkState(this.cachedSummaries);
      this.wsHub?.broadcastAll({
        type: 'servers:status',
        servers: this.cachedSummaries,
      });
    }
    void this.collectSample().catch(() => {});
  }

  setServerAutoStartCached(serverName: string, autoStart: boolean): void {
    this.autoStartOverrides.set(serverName, Boolean(autoStart));
    if (this.cachedSummaries.length > 0) {
      this.cachedSummaries = this.cachedSummaries.map((s) =>
        s.name === serverName ? { ...s, autoStart: Boolean(autoStart) } : s,
      );
      this.wsHub?.broadcastAll({
        type: 'servers:status',
        servers: this.cachedSummaries,
      });
    }
    void this.collectSample().catch(() => {});
  }

  async collectSample(opts?: { forceRcon?: boolean }): Promise<TelemetrySample> {
    if (this.sampling) {
      this.pendingResample = true;
      if (opts?.forceRcon) {
        this.pendingForceRcon = true;
      }
      if (this.memorySamples.length > 0) {
        return this.memorySamples[this.memorySamples.length - 1];
      }
      if (this.inFlightPromise) {
        return this.inFlightPromise;
      }
    }

    this.sampling = true;
    const runPromise = (async (): Promise<TelemetrySample> => {
      try {
        const now = Date.now();
        const totalMem = os.totalmem() / 1024 ** 3;
        const freeMem = os.freemem() / 1024 ** 3;
        const usedMem = totalMem - freeMem;
        const ramPercent = totalMem > 0 ? (usedMem / totalMem) * 100 : 0;

        let cpu = 0;
        try {
          const load = await this.si.currentLoad();
          cpu = Number(Number(load.currentLoad).toFixed(1));
        } catch {
          cpu = 0;
        }

        // Sample disk every 30s (or on first sample)
        if (now - this.lastDiskAt >= 30000 || this.lastDiskAt === 0) {
          try {
            const disks = await this.si.fsSize();
            const disk = this.findMatchingDisk(disks);
            this.cachedDisk = {
              mount: disk ? disk.mount : null,
              freeGb: disk ? Number((disk.available / 1024 ** 3).toFixed(1)) : null,
              totalGb: disk ? Number((disk.size / 1024 ** 3).toFixed(1)) : null,
            };
            this.lastDiskAt = now;
          } catch {
            // Keep cached disk
          }
        }

        const pollRcon =
          Boolean(opts?.forceRcon) ||
          now - this.lastRconAt >= 5000 ||
          this.lastRconAt === 0;
        if (pollRcon) {
          this.lastRconAt = now;
        }

        const serverFolders = await this.listServerFolders();
        const rawSummaries: ServerSummary[] = [];
        const serversObj: Record<string, TelemetryServerMetrics> = {};
        const preferredLanIp = getPreferredLanIp();

        await Promise.all(
          serverFolders.map(async (name) => {
            const startStopEpoch = this.stoppedEpoch.get(name) ?? 0;
            const targetDir = this.serverPaths.resolveServer(name);
            const props = await readPropertiesFile(
              path.join(targetDir, 'server.properties'),
            );
            const propMaxPlayers =
              Number.parseInt(props['max-players'] || '', 10) || 20;

            let meta: { loader?: string; gameVersion?: string; autoStart?: boolean } | null = null;
            try {
              const rawMeta = await fsp.readFile(
                path.join(targetDir, '.panel-meta.json'),
                'utf8',
              );
              meta = JSON.parse(rawMeta.replace(/^\uFEFF/, '')) as {
                loader?: string;
                gameVersion?: string;
                autoStart?: boolean;
              };
            } catch {
              meta = null;
            }

            let detectedLoader = meta?.loader || null;
            if (!detectedLoader) {
              try {
                const dirFiles = await fsp.readdir(targetDir);
                const lowerFiles = dirFiles.map((f) => f.toLowerCase());
                if (lowerFiles.some((f) => f.startsWith('fabric') && f.endsWith('.jar'))) {
                  detectedLoader = 'fabric';
                } else if (lowerFiles.some((f) => f.includes('neoforge') && f.endsWith('.jar'))) {
                  detectedLoader = 'neoforge';
                } else if (lowerFiles.some((f) => f.includes('forge') && f.endsWith('.jar'))) {
                  detectedLoader = 'forge';
                } else if (lowerFiles.some((f) => f.startsWith('purpur') && f.endsWith('.jar'))) {
                  detectedLoader = 'purpur';
                } else if (lowerFiles.some((f) => f.startsWith('paper') && f.endsWith('.jar'))) {
                  detectedLoader = 'paper';
                }
              } catch {
                // Ignore heuristic scan failure
              }
            }

            const prevMetrics = this.cachedServerMetrics.get(name);
            let rconOnline = prevMetrics?.online ?? false;
            let playersOnline = prevMetrics?.playersOnline ?? 0;
            let playersMax = prevMetrics?.playersMax || propMaxPlayers;
            let tps = prevMetrics?.tps ?? null;
            let tpsSupported =
              prevMetrics?.tpsSupported ?? this.rconService.isTpsSupported(name);

            const isAlive = this.processManager.isAliveCached(name);

            // Re-poll RCON even when !isAlive if server was previously online, so external stops are detected
            if (pollRcon && (isAlive || !prevMetrics || rconOnline)) {
              const playersInfo = await this.rconService.getOnlinePlayersInfo(name);
              if (playersInfo) {
                rconOnline = true;
                playersOnline = playersInfo.online;
                playersMax = playersInfo.max || propMaxPlayers;
                if (tpsSupported) {
                  const tpsRes = await this.rconService.getTps(name);
                  tps = tpsRes.tps;
                  tpsSupported = tpsRes.supported;
                }
              } else {
                rconOnline = false;
                playersOnline = 0;
                playersMax = propMaxPlayers;
                tps = null;
              }
            } else if (!isAlive && !rconOnline) {
              playersOnline = 0;
              playersMax = propMaxPlayers;
              tps = null;
            }

            const stoppedDuringAsync =
              (this.stoppedEpoch.get(name) ?? 0) !== startStopEpoch;
            if (stoppedDuringAsync) {
              rconOnline = false;
              playersOnline = 0;
              playersMax = propMaxPlayers;
              tps = null;
            }

            let state = this.processManager.getLifecycleState(name, rconOnline);
            if (this.isBackupInProgressFn?.(name)) {
              state = 'backing-up';
            }

            const online =
              state === 'online' ||
              (rconOnline &&
                state !== 'stopping' &&
                state !== 'offline' &&
                state !== 'crashed');
            const uptime = this.processManager.getCachedUptime(
              name,
              online || state === 'starting',
            );

            const metrics: TelemetryServerMetrics = {
              online,
              state,
              tps,
              tpsSupported,
              playersOnline,
              playersMax,
              uptime,
            };
            this.cachedServerMetrics.set(name, metrics);
            serversObj[name] = metrics;

            const port = props['server-port'] || '25565';
            const ip =
              this.publicHost ||
              (props['server-ip'] && props['server-ip'].trim()) ||
              preferredLanIp;

            rawSummaries.push({
              name,
              state,
              loader: detectedLoader,
              gameVersion: meta?.gameVersion || null,
              port,
              ipPort: `${ip}:${port}`,
              playersOnline,
              playersMax,
              tps,
              uptime,
              autoRestartCount: this.processManager.getAutoRestartCount(name),
              autoStart: Boolean(meta?.autoStart),
            });
          }),
        );

        const nextSummaries = this.applyNetworkState(rawSummaries);
        nextSummaries.sort((a, b) => a.name.localeCompare(b.name));
        this.cachedSummaries = nextSummaries;

        const sample: TelemetrySample = {
          ts: now,
          cpu,
          ramUsedGb: Number(usedMem.toFixed(1)),
          ramTotalGb: Number(totalMem.toFixed(1)),
          ramPercent: Number(ramPercent.toFixed(1)),
          diskMount: this.cachedDisk.mount,
          diskFreeGb: this.cachedDisk.freeGb,
          diskTotalGb: this.cachedDisk.totalGb,
          servers: serversObj,
        };

        this.memorySamples.push(sample);
        if (this.memorySamples.length > this.maxMemorySamples) {
          this.memorySamples.shift();
        }

        try {
          this.db.insertTelemetry(sample);
        } catch {
          // Non-fatal SQLite write error
        }

        this.wsHub?.broadcastAll({ type: 'telemetry:tick', sample });
        this.wsHub?.broadcastAll({
          type: 'servers:status',
          servers: nextSummaries,
        });

        return sample;
      } finally {
        this.sampling = false;
        this.inFlightPromise = null;
        if (this.pendingResample) {
          const nextForce = this.pendingForceRcon;
          this.pendingResample = false;
          this.pendingForceRcon = false;
          void this.collectSample({ forceRcon: nextForce }).catch(() => {});
        }
      }
    })();

    this.inFlightPromise = runPromise;
    return runPromise;
  }

  private async listServerFolders(): Promise<string[]> {
    if (!fs.existsSync(this.serverPaths.root)) return [];
    const entries = await fsp.readdir(this.serverPaths.root, {
      withFileTypes: true,
    });
    return entries
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  }

  /**
   * Instant <1ms read from in-memory telemetry cache.
   * Only falls back to collectSample() if cache is completely empty on cold start.
   */
  async getCurrentSnapshot(): Promise<{
    sample: TelemetrySample;
    servers: ServerSummary[];
    lanIps: string[];
    primaryLanIp: string;
    maxUploadMb: number;
    discordWebhookConfigured: boolean;
  }> {
    let sample = this.memorySamples[this.memorySamples.length - 1];
    if (!sample) {
      sample = await this.collectSample();
    }
    return {
      sample,
      servers: this.cachedSummaries,
      lanIps: detectLanIpv4Addresses(),
      primaryLanIp: getPreferredLanIp(),
      maxUploadMb: this.maxUploadMb,
      discordWebhookConfigured: this.discordWebhookConfigured,
    };
  }

  getCachedSummaries(): ServerSummary[] {
    return this.cachedSummaries;
  }

  getCachedSample(): TelemetrySample | null {
    return this.memorySamples[this.memorySamples.length - 1] || null;
  }

  getHistory(range: '2m' | '15m' | '1h' = '2m'): TelemetrySample[] {
    if (range === '2m') {
      const cutoff = Date.now() - 2 * 60 * 1000;
      const inMem = this.memorySamples.filter((s) => s.ts >= cutoff);
      if (inMem.length > 0) return inMem;
    }
    const rangeMs =
      range === '1h'
        ? 60 * 60 * 1000
        : range === '15m'
          ? 15 * 60 * 1000
          : 2 * 60 * 1000;
    return this.db.queryTelemetryHistory(rangeMs);
  }
}
