import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  PlayerStatTopItem,
  PlayerStatsEntry,
  PlayerStatsResponse,
  PlayerStatsSortBy,
} from '../../shared/types.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { RconService } from './rcon-service.ts';

const DEFAULT_CACHE_TTL_MS = 15_000;
const TICKS_PER_MINUTE = 1200;
const CM_PER_KM = 100_000;
const MAX_TOP_ITEMS = 5;

const MOVEMENT_CUSTOM_KEYS = [
  'minecraft:walk_one_cm',
  'minecraft:sprint_one_cm',
  'minecraft:crouch_one_cm',
  'minecraft:swim_one_cm',
  'minecraft:walk_on_water_one_cm',
  'minecraft:walk_under_water_one_cm',
  'minecraft:climb_one_cm',
  'minecraft:fly_one_cm',
  'minecraft:aviate_one_cm',
  'minecraft:boat_one_cm',
  'minecraft:horse_one_cm',
  'minecraft:pig_one_cm',
  'minecraft:minecart_one_cm',
  'minecraft:strider_one_cm',
  'minecraft:happy_ghast_one_cm',
] as const;

interface RawStatsFile {
  stats?: Record<string, Record<string, number>>;
  [legacyKey: string]: unknown;
}

interface CacheBucket {
  expiresAt: number;
  response: PlayerStatsResponse;
}

function normalizeUuidKey(uuid: string): string {
  return uuid.replace(/-/g, '').trim().toLowerCase();
}

function toNumber(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function sumCategory(bucket: Record<string, number> | undefined): number {
  if (!bucket || typeof bucket !== 'object') return 0;
  let total = 0;
  for (const val of Object.values(bucket)) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      total += val;
    }
  }
  return total;
}

function getTopEntries(
  bucket: Record<string, number> | undefined,
  limit = MAX_TOP_ITEMS,
): PlayerStatTopItem[] {
  if (!bucket || typeof bucket !== 'object') return [];
  return Object.entries(bucket)
    .filter(([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, count]) => ({ id, count }));
}

async function readJsonArray<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export class PlayerStatsService {
  private readonly serverPaths: ServerPaths;
  private readonly rconService?: RconService;
  private readonly cacheTtlMs: number;
  private readonly cache = new Map<string, CacheBucket>();

  constructor({
    serverPaths,
    rconService,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  }: {
    serverPaths: ServerPaths;
    rconService?: RconService;
    cacheTtlMs?: number;
  }) {
    this.serverPaths = serverPaths;
    this.rconService = rconService;
    this.cacheTtlMs = cacheTtlMs;
  }

  invalidate(serverName?: string): void {
    if (!serverName) {
      this.cache.clear();
      return;
    }
    this.cache.delete(serverName);
  }

  renameServer(oldName: string, newName: string): void {
    this.cache.delete(oldName);
    this.cache.delete(newName);
  }

  private async resolveWorldName(serverName: string): Promise<string> {
    try {
      const propPath = this.serverPaths.resolveServerFile(
        serverName,
        'server.properties',
      );
      const props = await readPropertiesFile(propPath);
      const raw = (props['level-name'] || 'world').trim();
      const base = path.basename(raw);
      return base && base !== '.' && base !== '..' ? base : 'world';
    } catch {
      return 'world';
    }
  }

  private async buildNameLookup(serverName: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const [usercache, ops, whitelist, banned] = await Promise.all([
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'usercache.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'ops.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'whitelist.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'banned-players.json'),
      ),
    ]);

    for (const list of [banned, usercache, whitelist, ops]) {
      for (const item of list) {
        if (item?.uuid && item?.name) {
          map.set(normalizeUuidKey(item.uuid), item.name);
        }
      }
    }
    return map;
  }

  private async getOnlinePlayerNamesLower(serverName: string): Promise<Set<string>> {
    if (!this.rconService) return new Set();
    try {
      const info = await this.rconService.getOnlinePlayersInfo(serverName);
      if (!info?.players?.length) return new Set();
      return new Set(info.players.map((p) => p.toLowerCase()));
    } catch {
      return new Set();
    }
  }

  private sortPlayers(
    players: PlayerStatsEntry[],
    sortBy: PlayerStatsSortBy,
  ): PlayerStatsEntry[] {
    const copy = [...players];
    copy.sort((a, b) => {
      let diff = 0;
      switch (sortBy) {
        case 'kills':
          diff = b.mobKills + b.playerKills - (a.mobKills + a.playerKills);
          if (diff === 0) diff = b.playerKills - a.playerKills;
          break;
        case 'deaths':
          diff = b.deaths - a.deaths;
          break;
        case 'blocksMined':
          diff = b.blocksMined - a.blocksMined;
          break;
        case 'distance':
          diff = b.distanceKm - a.distanceKm;
          break;
        case 'playTime':
        default:
          diff = b.playTimeTicks - a.playTimeTicks;
          break;
      }
      if (diff !== 0) return diff;
      if (b.playTimeTicks !== a.playTimeTicks) {
        return b.playTimeTicks - a.playTimeTicks;
      }
      return a.name.localeCompare(b.name);
    });
    return copy;
  }

  async getStats(
    serverName: string,
    sortBy: PlayerStatsSortBy = 'playTime',
  ): Promise<PlayerStatsResponse> {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }

    const now = Date.now();
    const cached = this.cache.get(serverName);
    if (cached && cached.expiresAt > now) {
      return {
        ...cached.response,
        players: this.sortPlayers(cached.response.players, sortBy),
      };
    }

    const worldName = await this.resolveWorldName(serverName);
    const statsDir = this.serverPaths.resolveServerFile(
      serverName,
      path.join(worldName, 'stats'),
    );
    const playerDataDir = this.serverPaths.resolveServerFile(
      serverName,
      path.join(worldName, 'playerdata'),
    );

    const [nameMap, onlineSet] = await Promise.all([
      this.buildNameLookup(serverName),
      this.getOnlinePlayerNamesLower(serverName),
    ]);

    let statFiles: string[] = [];
    try {
      const entries = await fsp.readdir(statsDir, { withFileTypes: true });
      statFiles = entries
        .filter((e) => e.isFile() && e.name.endsWith('.json'))
        .map((e) => e.name);
    } catch {
      statFiles = [];
    }

    const parsedPlayers = await Promise.all(
      statFiles.map(async (fileName): Promise<PlayerStatsEntry | null> => {
        const uuid = fileName.slice(0, -5);
        const filePath = path.join(statsDir, fileName);
        try {
          const [rawContent, statInfo, datStat] = await Promise.all([
            fsp.readFile(filePath, 'utf8'),
            fsp.stat(filePath).catch(() => null),
            fsp.stat(path.join(playerDataDir, `${uuid}.dat`)).catch(() => null),
          ]);
          const parsed = JSON.parse(rawContent.replace(/^\uFEFF/, '')) as RawStatsFile;
          const statsRoot =
            parsed && typeof parsed.stats === 'object' && parsed.stats
              ? parsed.stats
              : null;

          const custom = statsRoot?.['minecraft:custom'] ?? {};
          const mined = statsRoot?.['minecraft:mined'];
          const crafted = statsRoot?.['minecraft:crafted'];
          const killed = statsRoot?.['minecraft:killed'];

          const playTimeTicks =
            toNumber(custom['minecraft:play_time']) ||
            toNumber(custom['minecraft:play_one_minute']) ||
            toNumber(custom['minecraft:total_world_time']) ||
            toNumber(parsed['stat.playOneMinute']);

          const deaths =
            toNumber(custom['minecraft:deaths']) || toNumber(parsed['stat.deaths']);
          const mobKills =
            toNumber(custom['minecraft:mob_kills']) ||
            toNumber(parsed['stat.mobKills']);
          const playerKills =
            toNumber(custom['minecraft:player_kills']) ||
            toNumber(parsed['stat.playerKills']);

          let distanceCm = 0;
          for (const key of MOVEMENT_CUSTOM_KEYS) {
            distanceCm += toNumber(custom[key]);
          }
          if (distanceCm === 0) {
            distanceCm =
              toNumber(parsed['stat.walkOneCm']) +
              toNumber(parsed['stat.sprintOneCm']) +
              toNumber(parsed['stat.flyOneCm']) +
              toNumber(parsed['stat.swimOneCm']);
          }

          const resolvedName =
            nameMap.get(normalizeUuidKey(uuid)) || `Player-${uuid.slice(0, 8)}`;
          const online = onlineSet.has(resolvedName.toLowerCase());
          const lastSeenMs =
            datStat?.mtimeMs ?? statInfo?.mtimeMs ?? null;

          return {
            uuid,
            name: resolvedName,
            online,
            playTimeTicks: Math.max(0, Math.trunc(playTimeTicks)),
            playTimeMinutes: Math.max(
              0,
              Math.floor(playTimeTicks / TICKS_PER_MINUTE),
            ),
            deaths: Math.max(0, Math.trunc(deaths)),
            mobKills: Math.max(0, Math.trunc(mobKills)),
            playerKills: Math.max(0, Math.trunc(playerKills)),
            blocksMined: sumCategory(mined),
            itemsCrafted: sumCategory(crafted),
            distanceKm: Math.round((distanceCm / CM_PER_KM) * 100) / 100,
            lastSeenMs: lastSeenMs ? Math.trunc(lastSeenMs) : null,
            topMined: getTopEntries(mined),
            topKilled: getTopEntries(killed),
          };
        } catch {
          return null;
        }
      }),
    );

    const players = parsedPlayers.filter(
      (entry): entry is PlayerStatsEntry => entry !== null,
    );

    const response: PlayerStatsResponse = {
      serverName,
      worldName,
      generatedAt: new Date().toISOString(),
      players,
    };

    if (this.cacheTtlMs > 0) {
      this.cache.set(serverName, {
        expiresAt: now + this.cacheTtlMs,
        response,
      });
    }

    return {
      ...response,
      players: this.sortPlayers(players, sortBy),
    };
  }
}
