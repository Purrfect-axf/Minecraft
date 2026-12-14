import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type {
  InventoryContainer,
  InventoryEnchantment,
  InventoryHistoryEntry,
  InventorySlotInspection,
  InventorySlotItem,
  InventorySnapshot,
  InventorySnapshotSlot,
  PlayerEntry,
  PlayerVitals,
} from '../../shared/types.ts';
import {
  EQUIPMENT_SLOT_MAP,
  type McVersionBucket,
  assertValidEnchantLevel,
  assertValidItemCount,
  assertValidMcResourceId,
  buildGiveComponentsFromSnbt,
  buildMergedItemSpec,
  buildNewItemSpec,
  detectMcVersionBucket,
  extractEntityDataBody,
  extractItemTraits,
  isTruncatedSnbt,
  parseSnbtEquipment,
  parseSnbtItem,
  parseSnbtItemList,
  parseSnbtValue,
  readPlayerDatInventory,
  sanitizeLegacySnbtTag,
  slotToMcSlotName,
  splitTopLevelSnbtCompound,
  splitTopLevelSnbtList,
  stripMcAndAnsi,
  validateCustomName,
  validateCustomNameColor,
} from '../lib/mc-inventory.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { RconService } from './rcon-service.ts';

export const ALLOWED_GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'] as const;

const IMPORTANT_DATA_COMPONENTS = [
  'minecraft:enchantments',
  'minecraft:stored_enchantments',
  'minecraft:damage',
  'minecraft:custom_name',
  'minecraft:item_name',
  'minecraft:lore',
  'minecraft:repair_cost',
  'minecraft:unbreakable',
  'minecraft:attribute_modifiers',
  'minecraft:potion_contents',
  'minecraft:trim',
  'minecraft:dyed_color',
  'minecraft:custom_data',
  'minecraft:fireworks',
  'minecraft:written_book_content',
  'minecraft:writable_book_content',
  'minecraft:profile',
  'minecraft:enchantment_glint_override',
  'minecraft:max_damage',
  'minecraft:container',
  'minecraft:ominous_bottle_amplifier',
] as const;

const RCON_MISSING_ELEMENT_RE =
  /Found no elements|No such element|does not exist|out of bounds|No entity was found|Unknown/i;

const RCON_CMD_ERROR_RE =
  /No player was found|No entity was found|Unknown item|Expected\b|Malformed|Can't parse|Unknown or incomplete command/i;

const RCON_COMPONENT_PARSE_ERROR_RE =
  /\bExpected\b|Malformed|Can't parse|Unknown item|Component/i;

const EMPTY_VITALS: PlayerVitals = {
  health: null,
  maxHealth: 20,
  foodLevel: null,
  xpLevel: null,
  dimension: null,
  pos: null,
};

function normalizeContainer(raw: unknown): InventoryContainer {
  return raw === 'enderchest' ? 'enderchest' : 'inventory';
}

function sanitizeLabelText(raw: unknown, fallback: string): string {
  const s = String(raw ?? '');
  if (/[\r\n\0]/.test(s)) {
    throw new Error('ข้อความชื่อป้ายต้องไม่มีอักขระขึ้นบรรทัดใหม่');
  }
  const clean = s.trim();
  if (!clean) return fallback;
  return clean.slice(0, 80);
}

export function assertSafeToken(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label}ไม่ถูกต้อง`);
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.startsWith('@') ||
    /[\r\n\0\s[\]{}]/.test(trimmed)
  ) {
    throw new Error(`${label}ไม่ถูกต้อง`);
  }
  return trimmed;
}

function sanitizeInlineReason(reason: unknown): string {
  return String(reason ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 120);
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

function parseScalarNumberResponse(raw: string): number | null {
  const body = extractEntityDataBody(stripMcAndAnsi(raw));
  if (/Found no elements|No such element|No entity was found|Unknown/i.test(raw)) {
    return null;
  }
  const val = parseSnbtValue(body);
  if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
  const match = body.match(/(-?\d+)[bBsSlL]?/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function parseScalarFloatResponse(raw: string): number | null {
  const body = extractEntityDataBody(stripMcAndAnsi(raw));
  if (/Found no elements|No such element|No entity was found|Unknown/i.test(raw)) {
    return null;
  }
  const val = parseSnbtValue(body);
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.round(val * 10) / 10;
  }
  const match = body.match(/(-?\d+(?:\.\d+)?)[fFdD]?/);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : null;
}

function parseScalarIdResponse(raw: string): string | null {
  if (/Found no elements|No such element|No entity was found|Unknown/i.test(raw)) {
    return null;
  }
  const body = extractEntityDataBody(stripMcAndAnsi(raw));
  const val = parseSnbtValue(body);
  if (typeof val === 'string' && val.trim()) return val.trim();
  const strMatch = body.match(/["']([^"']+)["']/);
  return strMatch ? strMatch[1].trim() : null;
}

export interface LiveSlotDetails {
  itemPath: string;
  container: InventoryContainer;
  slot: number;
  itemId: string;
  actualCount: number;
  rawComponentsCompound: string | null;
  rawLegacyTagCompound: string | null;
  giveComponents: string | null;
  giveLegacyNbt: string | null;
  enchanted: boolean;
  enchantments: InventoryEnchantment[];
  damage?: number;
  customName?: string;
  lore: string[];
  unbreakable: boolean;
  traitsSummary: string | null;
}

export class PlayerService {
  private readonly serverPaths: ServerPaths;
  private readonly rconService: RconService;
  private readonly notificationBus?: NotificationBus;
  private readonly db?: DashboardDatabase;

  constructor({
    serverPaths,
    rconService,
    notificationBus,
    db,
  }: {
    serverPaths: ServerPaths;
    rconService: RconService;
    notificationBus?: NotificationBus;
    db?: DashboardDatabase;
  }) {
    this.serverPaths = serverPaths;
    this.rconService = rconService;
    this.notificationBus = notificationBus;
    this.db = db;
  }

  async getOverview(serverName: string): Promise<{
    players: PlayerEntry[];
    onlineCount: number;
    maxPlayers: number;
    whitelistEnabled: boolean;
    banned: Array<{
      name: string;
      uuid: string | null;
      reason: string | null;
      created: string | null;
      expires: string | null;
    }>;
  }> {
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    const [ops, whitelist, usercache, banned, props, rconInfo] = await Promise.all([
      readJsonArray<{ uuid?: string; name?: string; level?: number }>(
        this.serverPaths.resolveServerFile(serverName, 'ops.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'whitelist.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string; expiresOn?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'usercache.json'),
      ),
      readJsonArray<{
        uuid?: string;
        name?: string;
        reason?: string;
        created?: string;
        expires?: string;
      }>(this.serverPaths.resolveServerFile(serverName, 'banned-players.json')),
      readPropertiesFile(
        this.serverPaths.resolveServerFile(serverName, 'server.properties'),
      ),
      this.rconService.getOnlinePlayersInfo(serverName).catch(() => null),
    ]);

    const onlineNames = new Set((rconInfo?.players || []).map((p) => p.toLowerCase()));
    const byKey = new Map<string, PlayerEntry>();

    const upsert = (
      rawName: string | undefined,
      patch: Partial<PlayerEntry>,
    ) => {
      if (!rawName) return;
      const key = rawName.toLowerCase();
      const existing = byKey.get(key) || {
        name: rawName,
        uuid: null,
        online: onlineNames.has(key),
        isOp: false,
        opLevel: null,
        isWhitelisted: false,
        lastSeen: null,
        expiresOn: null,
      };
      byKey.set(key, {
        ...existing,
        ...patch,
        name: patch.name || existing.name,
        uuid: patch.uuid ?? existing.uuid,
        online: existing.online || Boolean(patch.online),
      });
    };

    for (const item of usercache) {
      upsert(item.name, {
        uuid: item.uuid || null,
        expiresOn: item.expiresOn || null,
      });
    }
    for (const item of ops) {
      upsert(item.name, {
        uuid: item.uuid || null,
        isOp: true,
        opLevel: typeof item.level === 'number' ? item.level : 4,
      });
    }
    for (const item of whitelist) {
      upsert(item.name, {
        uuid: item.uuid || null,
        isWhitelisted: true,
      });
    }
    for (const onlineName of rconInfo?.players || []) {
      upsert(onlineName, { online: true });
    }

    const players = [...byKey.values()].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.isOp !== b.isOp) return a.isOp ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const maxPlayers =
      rconInfo?.max ||
      Number.parseInt(props['max-players'] || '20', 10) ||
      20;

    return {
      players,
      onlineCount: rconInfo?.online ?? (rconInfo?.players.length || 0),
      maxPlayers,
      whitelistEnabled: props['white-list'] === 'true',
      banned: banned
        .filter((b) => Boolean(b.name))
        .map((b) => ({
          name: String(b.name),
          uuid: b.uuid || null,
          reason: b.reason || null,
          created: b.created || null,
          expires: b.expires || null,
        })),
    };
  }

  async performAction(
    serverName: string,
    action: string,
    payload: {
      playerName: string;
      reason?: string;
      gamemode?: string;
      targetPlayer?: string;
      x?: number;
      y?: number;
      z?: number;
    },
  ): Promise<{ command: string; response: string }> {
    const safePlayer = assertSafeToken(payload.playerName, 'ชื่อผู้เล่น');
    let command = '';

    switch (action) {
      case 'op':
        command = `op ${safePlayer}`;
        break;
      case 'deop':
        command = `deop ${safePlayer}`;
        break;
      case 'whitelist-add':
        command = `whitelist add ${safePlayer}`;
        break;
      case 'whitelist-remove':
        command = `whitelist remove ${safePlayer}`;
        break;
      case 'kick': {
        const reason = sanitizeInlineReason(payload.reason);
        command = reason ? `kick ${safePlayer} ${reason}` : `kick ${safePlayer}`;
        break;
      }
      case 'ban': {
        const reason = sanitizeInlineReason(payload.reason);
        command = reason ? `ban ${safePlayer} ${reason}` : `ban ${safePlayer}`;
        break;
      }
      case 'pardon':
        command = `pardon ${safePlayer}`;
        break;
      case 'gamemode': {
        const mode = String(payload.gamemode || '').trim().toLowerCase();
        if (!ALLOWED_GAMEMODES.includes(mode as (typeof ALLOWED_GAMEMODES)[number])) {
          throw new Error(
            `โหมดเกมไม่ถูกต้อง ต้องเป็น: ${ALLOWED_GAMEMODES.join(', ')}`,
          );
        }
        command = `gamemode ${mode} ${safePlayer}`;
        break;
      }
      case 'tp': {
        if (payload.targetPlayer) {
          const safeDest = assertSafeToken(payload.targetPlayer, 'ชื่อผู้เล่นปลายทาง');
          command = `tp ${safePlayer} ${safeDest}`;
        } else {
          const x = Number(payload.x);
          const y = Number(payload.y);
          const z = Number(payload.z);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            throw new Error('พิกัด x, y, z ไม่ถูกต้อง');
          }
          command = `tp ${safePlayer} ${x} ${y} ${z}`;
        }
        break;
      }
      default:
        throw new Error(`ไม่รู้จัก player action: ${action}`);
    }

    try {
      const response = await this.rconService.sendCommand(serverName, command);
      return { command, response };
    } catch (rconErr) {
      if (action === 'pardon') {
        const bannedPath = this.serverPaths.resolveServerFile(
          serverName,
          'banned-players.json',
        );
        const list = await readJsonArray<Record<string, unknown>>(bannedPath);
        const targetLower = safePlayer.toLowerCase();
        const nextList = list.filter(
          (entry) => String(entry.name || '').toLowerCase() !== targetLower,
        );
        if (nextList.length === list.length) {
          throw new Error(`ไม่พบ "${safePlayer}" ในรายชื่อแบน`);
        }
        await fsp.writeFile(
          bannedPath,
          `${JSON.stringify(nextList, null, 2)}\n`,
          'utf8',
        );
        return {
          command,
          response: `ปลดแบน ${safePlayer} ใน banned-players.json เรียบร้อย (มีผลทันทีเมื่อเปิดเซิร์ฟ)`,
        };
      }
      throw rconErr;
    }
  }

  private async readHistory(serverName: string): Promise<InventoryHistoryEntry[]> {
    const filePath = this.serverPaths.resolveServerFile(
      serverName,
      'inventory-history.json',
    );
    return readJsonArray<InventoryHistoryEntry>(filePath);
  }

  private async writeHistory(
    serverName: string,
    list: InventoryHistoryEntry[],
  ): Promise<void> {
    const filePath = this.serverPaths.resolveServerFile(
      serverName,
      'inventory-history.json',
    );
    await fsp.writeFile(filePath, JSON.stringify(list, null, 2), 'utf8');
  }

  private async lookupPlayerUuid(
    serverName: string,
    playerName: string,
  ): Promise<string | null> {
    const targetLower = playerName.toLowerCase();
    const [usercache, ops, whitelist] = await Promise.all([
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'usercache.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'ops.json'),
      ),
      readJsonArray<{ uuid?: string; name?: string }>(
        this.serverPaths.resolveServerFile(serverName, 'whitelist.json'),
      ),
    ]);

    for (const list of [ops, whitelist, usercache]) {
      const hit = list.find(
        (entry) => entry.name && entry.name.toLowerCase() === targetLower && entry.uuid,
      );
      if (hit?.uuid) return hit.uuid;
    }
    return null;
  }

  private async getServerVersionBucket(
    serverName: string,
  ): Promise<McVersionBucket> {
    try {
      const metaPath = this.serverPaths.resolveServerFile(
        serverName,
        '.panel-meta.json',
      );
      const raw = await fsp.readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as {
        gameVersion?: string;
      };
      return detectMcVersionBucket(parsed.gameVersion);
    } catch {
      return 'modern_1_21_5';
    }
  }

  private async executeCommandWithVersionFallback(
    serverName: string,
    buildCmd: (bucket: McVersionBucket) => string,
  ): Promise<string> {
    const primary = await this.getServerVersionBucket(serverName);
    const primaryCmd = buildCmd(primary);
    const primaryRes = await this.rconService.sendCommand(serverName, primaryCmd);

    if (/No player was found|No entity was found/i.test(primaryRes)) {
      return primaryRes;
    }

    if (RCON_COMPONENT_PARSE_ERROR_RE.test(primaryRes)) {
      let fallback: McVersionBucket;
      if (primary === 'modern_1_21_5') {
        // Bracket failure (`[`) or unknown item with `[` points to <= 1.20.4 legacy NBT
        fallback =
          /\[|Expected whitespace/i.test(primaryRes)
            ? 'legacy_1_20_4'
            : 'mid_1_20_5';
      } else if (primary === 'mid_1_20_5') {
        fallback =
          /\[|Expected whitespace/i.test(primaryRes)
            ? 'legacy_1_20_4'
            : 'modern_1_21_5';
      } else {
        fallback = 'mid_1_20_5';
      }
      const fallbackCmd = buildCmd(fallback);
      if (fallbackCmd !== primaryCmd) {
        return this.rconService.sendCommand(serverName, fallbackCmd);
      }
    }

    return primaryRes;
  }

  private async enrichTruncatedSlotTraits(
    serverName: string,
    safePlayer: string,
    pathPrefix: string,
    hintRaw: string,
    item: InventorySlotItem,
  ): Promise<void> {
    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });

    if (/enchantments|stored_enchantments/i.test(hintRaw)) {
      item.enchanted = true;
      for (const compKey of [
        'minecraft:enchantments',
        'minecraft:stored_enchantments',
      ]) {
        if (!new RegExp(compKey.replace('minecraft:', ''), 'i').test(hintRaw)) {
          continue;
        }
        try {
          const enchRaw = await rconCmd(
            `data get entity ${safePlayer} ${pathPrefix}.components."${compKey}"`,
          );
          if (
            enchRaw &&
            !RCON_MISSING_ELEMENT_RE.test(enchRaw) &&
            !isTruncatedSnbt(enchRaw)
          ) {
            const parsedEnch = parseSnbtValue(enchRaw);
            if (parsedEnch && typeof parsedEnch === 'object') {
              const traits = extractItemTraits({
                components: { [compKey]: parsedEnch },
              });
              if (traits.enchantments.length > 0) {
                item.enchantments = [
                  ...(item.enchantments || []),
                  ...traits.enchantments,
                ];
                item.hasCustomData = true;
              }
            }
          }
        } catch {
          // Ignore component fetch error
        }
      }
    }

    if (/damage/i.test(hintRaw)) {
      try {
        const dmgRaw = await rconCmd(
          `data get entity ${safePlayer} ${pathPrefix}.components."minecraft:damage"`,
        );
        const dmg = parseScalarNumberResponse(dmgRaw);
        if (dmg !== null && dmg > 0) {
          item.damage = dmg;
          item.hasCustomData = true;
        }
      } catch {
        // Ignore
      }
    }
  }

  private async readRconListContainer(
    serverName: string,
    safePlayer: string,
    listField: 'Inventory' | 'EnderItems',
    maxSlots: number,
    container?: InventoryContainer,
  ): Promise<{ raw: string; items: InventorySlotItem[]; missingEntity: boolean; unsupported: boolean }> {
    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });

    const listRaw = await rconCmd(`data get entity ${safePlayer} ${listField}`);
    if (/No entity was found|No player was found/i.test(listRaw)) {
      return { raw: listRaw, items: [], missingEntity: true, unsupported: false };
    }
    if (/Unknown or incomplete command|Unknown command/i.test(listRaw)) {
      return { raw: listRaw, items: [], missingEntity: false, unsupported: true };
    }
    if (RCON_MISSING_ELEMENT_RE.test(listRaw)) {
      return { raw: listRaw, items: [], missingEntity: false, unsupported: false };
    }

    const items: InventorySlotItem[] = [];
    if (!isTruncatedSnbt(listRaw)) {
      for (const item of parseSnbtItemList(listRaw, container)) {
        items.push(item);
      }
      return { raw: listRaw, items, missingEntity: false, unsupported: false };
    }

    for (let i = 0; i < maxSlots; i++) {
      const slotRaw = await rconCmd(
        `data get entity ${safePlayer} ${listField}[${i}]`,
      );
      if (RCON_MISSING_ELEMENT_RE.test(slotRaw)) {
        break;
      }
      if (!isTruncatedSnbt(slotRaw)) {
        const item = parseSnbtItem(slotRaw, undefined, container);
        if (item) items.push(item);
        continue;
      }

      const [slotNumRaw, idRaw, countRaw] = await Promise.all([
        rconCmd(`data get entity ${safePlayer} ${listField}[${i}].Slot`),
        rconCmd(`data get entity ${safePlayer} ${listField}[${i}].id`),
        rconCmd(`data get entity ${safePlayer} ${listField}[${i}].count`),
      ]);
      const slotNum = parseScalarNumberResponse(slotNumRaw);
      const itemId = parseScalarIdResponse(idRaw);
      let count = parseScalarNumberResponse(countRaw);
      if (count === null) {
        const legacyCountRaw = await rconCmd(
          `data get entity ${safePlayer} ${listField}[${i}].Count`,
        );
        count = parseScalarNumberResponse(legacyCountRaw) ?? 1;
      }
      if (slotNum !== null && itemId && count > 0) {
        const item: InventorySlotItem = { slot: slotNum, id: itemId, count };
        if (container) item.container = container;
        await this.enrichTruncatedSlotTraits(
          serverName,
          safePlayer,
          `${listField}[${i}]`,
          slotRaw,
          item,
        );
        items.push(item);
      }
    }

    return { raw: listRaw, items, missingEntity: false, unsupported: false };
  }

  private async readOnlineVitals(
    serverName: string,
    safePlayer: string,
  ): Promise<PlayerVitals> {
    const rconCmd = (cmd: string) =>
      this.rconService
        .sendCommand(serverName, cmd, { timeoutMs: 2500 })
        .catch(() => '');

    const [healthRaw, foodRaw, xpRaw, dimRaw, posRaw] = await Promise.all([
      rconCmd(`data get entity ${safePlayer} Health`),
      rconCmd(`data get entity ${safePlayer} foodLevel`),
      rconCmd(`data get entity ${safePlayer} XpLevel`),
      rconCmd(`data get entity ${safePlayer} Dimension`),
      rconCmd(`data get entity ${safePlayer} Pos`),
    ]);

    const health = parseScalarFloatResponse(healthRaw);
    const foodLevel = parseScalarNumberResponse(foodRaw);
    const xpLevel = parseScalarNumberResponse(xpRaw);
    const dimension = parseScalarIdResponse(dimRaw);

    let pos: { x: number; y: number; z: number } | null = null;
    if (posRaw && !RCON_MISSING_ELEMENT_RE.test(posRaw)) {
      const parsedPos = parseSnbtValue(posRaw);
      if (Array.isArray(parsedPos) && parsedPos.length >= 3) {
        const x = Number(parsedPos[0]);
        const y = Number(parsedPos[1]);
        const z = Number(parsedPos[2]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          pos = {
            x: Math.round(x * 10) / 10,
            y: Math.round(y * 10) / 10,
            z: Math.round(z * 10) / 10,
          };
        }
      }
    }

    return {
      health,
      maxHealth: 20,
      foodLevel,
      xpLevel,
      dimension,
      pos,
    };
  }

  async readOnlineInventory(
    serverName: string,
    playerName: string,
  ): Promise<{
    playerName: string;
    source: 'rcon' | 'playerdata' | 'none';
    supported: boolean;
    items: InventorySlotItem[];
    enderItems: InventorySlotItem[];
    vitals: PlayerVitals;
    raw: string;
  }> {
    const safePlayer = assertSafeToken(playerName, 'ชื่อผู้เล่น');
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    const props = await readPropertiesFile(
      this.serverPaths.resolveServerFile(serverName, 'server.properties'),
    );
    const levelName = (props['level-name'] || 'world').trim() || 'world';

    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });

    const tryOfflineDatFallback = async (rawNote = '') => {
      const uuid = await this.lookupPlayerUuid(serverName, safePlayer);
      if (uuid) {
        const dat = await readPlayerDatInventory(serverDir, uuid, levelName);
        if (dat.found) {
          return {
            playerName: safePlayer,
            source: 'playerdata' as const,
            supported: true,
            items: dat.items,
            enderItems: dat.enderItems,
            vitals: dat.vitals,
            raw: rawNote,
          };
        }
      }
      return {
        playerName: safePlayer,
        source: 'none' as const,
        supported: true,
        items: [] as InventorySlotItem[],
        enderItems: [] as InventorySlotItem[],
        vitals: { ...EMPTY_VITALS },
        raw: rawNote,
      };
    };

    let invList: {
      raw: string;
      items: InventorySlotItem[];
      missingEntity: boolean;
      unsupported: boolean;
    };
    try {
      invList = await this.readRconListContainer(
        serverName,
        safePlayer,
        'Inventory',
        41,
      );
    } catch (err) {
      return tryOfflineDatFallback((err as Error).message);
    }

    if (invList.missingEntity) {
      return tryOfflineDatFallback(invList.raw);
    }

    if (invList.unsupported) {
      return {
        playerName: safePlayer,
        source: 'none',
        supported: false,
        items: [],
        enderItems: [],
        vitals: { ...EMPTY_VITALS },
        raw: invList.raw,
      };
    }

    const bySlot = new Map<number, InventorySlotItem>();
    for (const item of invList.items) {
      bySlot.set(item.slot, item);
    }

    // 2. Fetch equipment (head/chest/legs/feet/offhand for MC 1.21.5+ / Paper 26.2)
    try {
      const eqRaw = await rconCmd(`data get entity ${safePlayer} equipment`);
      if (eqRaw && !RCON_MISSING_ELEMENT_RE.test(eqRaw)) {
        if (!isTruncatedSnbt(eqRaw)) {
          for (const item of parseSnbtEquipment(eqRaw)) {
            bySlot.set(item.slot, item);
          }
        } else {
          for (const [eqKey, slotNum] of Object.entries(EQUIPMENT_SLOT_MAP)) {
            const pieceRaw = await rconCmd(
              `data get entity ${safePlayer} equipment.${eqKey}`,
            );
            if (!pieceRaw || RCON_MISSING_ELEMENT_RE.test(pieceRaw)) {
              continue;
            }
            if (!isTruncatedSnbt(pieceRaw)) {
              const item = parseSnbtItem(pieceRaw, slotNum);
              if (item) bySlot.set(item.slot, item);
              continue;
            }
            const [idRaw, countRaw] = await Promise.all([
              rconCmd(`data get entity ${safePlayer} equipment.${eqKey}.id`),
              rconCmd(`data get entity ${safePlayer} equipment.${eqKey}.count`),
            ]);
            const itemId = parseScalarIdResponse(idRaw);
            const count = parseScalarNumberResponse(countRaw) ?? 1;
            if (itemId && count > 0) {
              const item: InventorySlotItem = {
                slot: slotNum,
                id: itemId,
                count,
              };
              await this.enrichTruncatedSlotTraits(
                serverName,
                safePlayer,
                `equipment.${eqKey}`,
                pieceRaw,
                item,
              );
              bySlot.set(slotNum, item);
            }
          }
        }
      }
    } catch {
      // Older MC versions may not support `equipment`
    }

    // 3. Fetch Ender Chest (`EnderItems`) + Player Vitals
    let enderItems: InventorySlotItem[] = [];
    try {
      const enderList = await this.readRconListContainer(
        serverName,
        safePlayer,
        'EnderItems',
        27,
        'enderchest',
      );
      enderItems = enderList.items.sort((a, b) => a.slot - b.slot);
    } catch {
      enderItems = [];
    }

    const vitals = await this.readOnlineVitals(serverName, safePlayer);

    return {
      playerName: safePlayer,
      source: 'rcon',
      supported: true,
      items: [...bySlot.values()].sort((a, b) => a.slot - b.slot),
      enderItems,
      vitals,
      raw: invList.raw,
    };
  }

  private async extractLiveSlotDetailsFromElement(
    serverName: string,
    safePlayer: string,
    container: InventoryContainer,
    targetSlot: number,
    itemPath: string,
    rawSlotItem: string,
  ): Promise<LiveSlotDetails | null> {
    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });

    let foundId = '';
    let actualCount = 0;
    let parsedObj: Record<string, unknown> | null = null;

    if (!isTruncatedSnbt(rawSlotItem)) {
      const val = parseSnbtValue(rawSlotItem);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        parsedObj = val as Record<string, unknown>;
        foundId = String(parsedObj.id || '').trim();
        actualCount = Math.trunc(
          Number(
            parsedObj.count !== undefined
              ? parsedObj.count
              : parsedObj.Count !== undefined
                ? parsedObj.Count
                : 1,
          ),
        );
      }
    } else {
      const [idRaw, countRaw] = await Promise.all([
        rconCmd(`data get entity ${safePlayer} ${itemPath}.id`),
        rconCmd(`data get entity ${safePlayer} ${itemPath}.count`),
      ]);
      foundId = parseScalarIdResponse(idRaw) || '';
      let c = parseScalarNumberResponse(countRaw);
      if (c === null) {
        const legacyCountRaw = await rconCmd(
          `data get entity ${safePlayer} ${itemPath}.Count`,
        );
        c = parseScalarNumberResponse(legacyCountRaw) ?? 1;
      }
      actualCount = Math.max(1, c);
    }

    if (!foundId || actualCount <= 0) return null;

    let rawComponentsCompound: string | null = null;
    let rawLegacyTagCompound: string | null = null;
    let giveComponents: string | null = null;
    let giveLegacyNbt: string | null = null;
    let traits = extractItemTraits(null);

    if (!isTruncatedSnbt(rawSlotItem) && parsedObj) {
      const rawTop = splitTopLevelSnbtCompound(extractEntityDataBody(rawSlotItem));
      const compField = rawTop.find((f) => f.key === 'components');
      const tagField = rawTop.find((f) => f.key === 'tag');
      if (compField) {
        rawComponentsCompound = compField.rawValue;
        giveComponents = buildGiveComponentsFromSnbt(compField.rawValue);
        traits = extractItemTraits({
          components: (parsedObj.components as Record<string, unknown>) || null,
        });
      } else if (tagField) {
        rawLegacyTagCompound = sanitizeLegacySnbtTag(tagField.rawValue);
        giveLegacyNbt = rawLegacyTagCompound;
        traits = extractItemTraits({
          tag: (parsedObj.tag as Record<string, unknown>) || null,
        });
      }
    } else {
      let handledComponents = false;
      try {
        const compRaw = await rconCmd(
          `data get entity ${safePlayer} ${itemPath}.components`,
        );
        if (compRaw && !RCON_MISSING_ELEMENT_RE.test(compRaw)) {
          handledComponents = true;
          if (!isTruncatedSnbt(compRaw)) {
            rawComponentsCompound = extractEntityDataBody(compRaw);
            giveComponents = buildGiveComponentsFromSnbt(compRaw);
            const parsedComp = parseSnbtValue(compRaw);
            if (parsedComp && typeof parsedComp === 'object') {
              traits = extractItemTraits({
                components: parsedComp as Record<string, unknown>,
              });
            }
          } else {
            const compPairs: string[] = [];
            const compObj: Record<string, unknown> = {};
            for (const compKey of IMPORTANT_DATA_COMPONENTS) {
              try {
                const singleRaw = await rconCmd(
                  `data get entity ${safePlayer} ${itemPath}.components."${compKey}"`,
                );
                if (
                  !singleRaw ||
                  RCON_MISSING_ELEMENT_RE.test(singleRaw) ||
                  isTruncatedSnbt(singleRaw)
                ) {
                  continue;
                }
                const body = extractEntityDataBody(singleRaw);
                if (!body || /[\r\n]/.test(body)) continue;
                compPairs.push(`"${compKey}":${body}`);
                compObj[compKey] = parseSnbtValue(body);
              } catch {
                // Continue remaining components
              }
            }
            if (compPairs.length > 0) {
              rawComponentsCompound = `{${compPairs.join(',')}}`;
              giveComponents = buildGiveComponentsFromSnbt(rawComponentsCompound);
              traits = extractItemTraits({ components: compObj });
            }
          }
        }
      } catch {
        // Fallback to legacy tag
      }

      if (!handledComponents) {
        try {
          const tagRaw = await rconCmd(
            `data get entity ${safePlayer} ${itemPath}.tag`,
          );
          if (tagRaw && !RCON_MISSING_ELEMENT_RE.test(tagRaw) && !isTruncatedSnbt(tagRaw)) {
            rawLegacyTagCompound = sanitizeLegacySnbtTag(tagRaw);
            giveLegacyNbt = rawLegacyTagCompound;
            const parsedTag = parseSnbtValue(tagRaw);
            if (parsedTag && typeof parsedTag === 'object') {
              traits = extractItemTraits({
                tag: parsedTag as Record<string, unknown>,
              });
            }
          }
        } catch {
          // Plain item without tag
        }
      }
    }

    return {
      itemPath,
      container,
      slot: targetSlot,
      itemId: foundId,
      actualCount,
      rawComponentsCompound,
      rawLegacyTagCompound,
      giveComponents,
      giveLegacyNbt,
      enchanted: traits.enchanted,
      enchantments: traits.enchantments,
      damage: traits.damage,
      customName: traits.customName,
      lore: traits.lore,
      unbreakable: traits.unbreakable,
      traitsSummary: traits.traitsSummary,
    };
  }

  private async readSlotDetails(
    serverName: string,
    safePlayer: string,
    container: InventoryContainer,
    targetSlot: number,
  ): Promise<LiveSlotDetails | null> {
    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });

    let itemPath = '';
    let rawSlotItem = '';

    if (container === 'inventory') {
      const eqEntry = Object.entries(EQUIPMENT_SLOT_MAP).find(
        ([, num]) => num === targetSlot,
      );
      if (eqEntry) {
        try {
          const eqRes = await rconCmd(
            `data get entity ${safePlayer} equipment.${eqEntry[0]}`,
          );
          if (eqRes && !RCON_MISSING_ELEMENT_RE.test(eqRes)) {
            itemPath = `equipment.${eqEntry[0]}`;
            rawSlotItem = eqRes;
          }
        } catch {
          // Ignore if equipment path unsupported
        }
      }
    }

    const listField = container === 'enderchest' ? 'EnderItems' : 'Inventory';
    const maxLen = container === 'enderchest' ? 27 : 41;

    if (!itemPath) {
      const listRaw = await rconCmd(`data get entity ${safePlayer} ${listField}`);
      if (/No entity was found|No player was found/i.test(listRaw)) {
        throw new Error(
          `ไม่พบผู้เล่น "${safePlayer}" ออนไลน์อยู่บนเซิร์ฟเวอร์`,
        );
      }

      if (!RCON_MISSING_ELEMENT_RE.test(listRaw)) {
        if (!isTruncatedSnbt(listRaw)) {
          const rawElems = splitTopLevelSnbtList(listRaw);
          for (let idx = 0; idx < rawElems.length; idx++) {
            const parsed = parseSnbtValue(rawElems[idx]);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              const rec = parsed as Record<string, unknown>;
              const s = Number(rec.slot !== undefined ? rec.slot : rec.Slot);
              if (s === targetSlot) {
                itemPath = `${listField}[${idx}]`;
                rawSlotItem = rawElems[idx];
                break;
              }
            }
          }
        } else {
          for (let idx = 0; idx < maxLen; idx++) {
            const elemRaw = await rconCmd(
              `data get entity ${safePlayer} ${listField}[${idx}]`,
            );
            if (RCON_MISSING_ELEMENT_RE.test(elemRaw)) {
              break;
            }
            let s: number | null = null;
            if (!isTruncatedSnbt(elemRaw)) {
              const parsed = parseSnbtValue(elemRaw);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const rec = parsed as Record<string, unknown>;
                const num = Number(rec.slot !== undefined ? rec.slot : rec.Slot);
                if (Number.isInteger(num)) s = num;
              }
            } else {
              const slotRaw = await rconCmd(
                `data get entity ${safePlayer} ${listField}[${idx}].Slot`,
              );
              s = parseScalarNumberResponse(slotRaw);
            }

            if (s === targetSlot) {
              itemPath = `${listField}[${idx}]`;
              rawSlotItem = elemRaw;
              break;
            }
          }
        }
      }
    }

    if (!itemPath || !rawSlotItem) {
      return null;
    }

    return this.extractLiveSlotDetailsFromElement(
      serverName,
      safePlayer,
      container,
      targetSlot,
      itemPath,
      rawSlotItem,
    );
  }

  private buildItemSpecFromDetails(details: LiveSlotDetails): string {
    const safeItem = assertSafeToken(details.itemId, 'รหัสไอเทม');
    const suffix = details.giveComponents
      ? details.giveComponents
      : details.giveLegacyNbt
        ? details.giveLegacyNbt
        : '';
    const spec = `${safeItem}${suffix}`;
    if (/[\r\n\0]/.test(spec)) {
      throw new Error('ข้อมูลคอมโพเนนต์ของไอเทมไม่ปลอดภัย');
    }
    return spec;
  }

  async inspectSlot(
    serverName: string,
    playerName: string,
    containerInput: InventoryContainer,
    slot: number,
  ): Promise<InventorySlotInspection> {
    const safePlayer = assertSafeToken(playerName, 'ชื่อผู้เล่น');
    const container = normalizeContainer(containerInput);
    const slotNum = Number(slot);
    if (!slotToMcSlotName(slotNum, container)) {
      throw new Error(`หมายเลขช่อง ${slot} ไม่ถูกต้องสำหรับ ${container}`);
    }
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    let details: LiveSlotDetails | null = null;
    try {
      details = await this.readSlotDetails(
        serverName,
        safePlayer,
        container,
        slotNum,
      );
    } catch {
      details = null;
    }

    if (!details) {
      // Try offline .dat fallback for read-only inspection
      const uuid = await this.lookupPlayerUuid(serverName, safePlayer);
      if (uuid) {
        const props = await readPropertiesFile(
          this.serverPaths.resolveServerFile(serverName, 'server.properties'),
        );
        const levelName = (props['level-name'] || 'world').trim() || 'world';
        const dat = await readPlayerDatInventory(serverDir, uuid, levelName);
        if (dat.found) {
          const list = container === 'enderchest' ? dat.enderItems : dat.items;
          const hit = list.find((it) => it.slot === slotNum);
          if (hit) {
            const bucket = await this.getServerVersionBucket(serverName);
            const syntheticSpec = buildNewItemSpec({
              itemId: hit.id,
              enchantments: hit.enchantments,
              customName: hit.customName,
              unbreakable: hit.unbreakable,
              damage: hit.damage,
              bucket,
            });
            const hasBracket = syntheticSpec.includes('[');
            const hasBrace = !hasBracket && syntheticSpec.includes('{');
            const giveComponents = hasBracket
              ? syntheticSpec.slice(syntheticSpec.indexOf('['))
              : null;
            const giveLegacyNbt = hasBrace
              ? syntheticSpec.slice(syntheticSpec.indexOf('{'))
              : null;
            const traits = extractItemTraits({
              components: {
                ...(hit.enchantments ? { 'minecraft:enchantments': Object.fromEntries(hit.enchantments.map((e) => [e.id, e.level])) } : {}),
                ...(hit.customName ? { 'minecraft:custom_name': hit.customName } : {}),
                ...(hit.unbreakable ? { 'minecraft:unbreakable': {} } : {}),
                ...(hit.damage ? { 'minecraft:damage': hit.damage } : {}),
              },
            });
            return {
              container,
              slot: slotNum,
              id: hit.id,
              count: hit.count,
              enchanted: Boolean(hit.enchanted),
              enchantments: hit.enchantments || [],
              damage: hit.damage,
              customName: hit.customName,
              lore: hit.lore || [],
              unbreakable: Boolean(hit.unbreakable),
              giveComponents,
              giveLegacyNbt,
              traitsSummary: traits.traitsSummary,
              giveCommand: `/give ${safePlayer} ${syntheticSpec} ${hit.count}`,
            };
          }
        }
      }
      throw new Error('ไม่พบไอเทมในช่องที่ระบุ');
    }

    const spec = this.buildItemSpecFromDetails(details);
    return {
      container,
      slot: slotNum,
      id: details.itemId,
      count: details.actualCount,
      enchanted: details.enchanted,
      enchantments: details.enchantments,
      damage: details.damage,
      customName: details.customName,
      lore: details.lore,
      unbreakable: details.unbreakable,
      giveComponents: details.giveComponents,
      giveLegacyNbt: details.giveLegacyNbt,
      traitsSummary: details.traitsSummary,
      giveCommand: `/give ${safePlayer} ${spec} ${details.actualCount}`,
    };
  }

  async confiscateItem(
    serverName: string,
    {
      playerName,
      itemId,
      amount,
      slot,
      container = 'inventory',
    }: {
      playerName: string;
      itemId: string;
      amount: number | string;
      slot?: number;
      container?: InventoryContainer;
    },
  ) {
    const parsedAmount = Number.parseInt(String(amount), 10);
    if (Number.isNaN(parsedAmount) || parsedAmount <= 0) {
      throw new Error('จำนวนไม่ถูกต้อง');
    }

    const safePlayer = assertSafeToken(playerName, 'ชื่อผู้เล่น');
    const safeItem = assertSafeToken(itemId, 'รหัสไอเทม');
    const targetContainer = normalizeContainer(container);
    const normalizedSlot =
      slot !== undefined && slot !== null && Number.isInteger(Number(slot))
        ? Number(slot)
        : undefined;

    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    // Never trust components/SNBT from client; always inspect live RCON SNBT on the server
    const slotDetails =
      normalizedSlot !== undefined
        ? await this.readSlotDetails(
            serverName,
            safePlayer,
            targetContainer,
            normalizedSlot,
          )
        : null;

    if (
      normalizedSlot !== undefined &&
      slotDetails &&
      slotDetails.itemId.toLowerCase() !== safeItem.toLowerCase()
    ) {
      throw new Error(
        `ไอเทมในช่อง ${normalizedSlot} เปลี่ยนไปแล้ว กรุณารีเฟรชคลังก่อนยึด`,
      );
    }

    const actualConfiscated = slotDetails
      ? Math.min(parsedAmount, slotDetails.actualCount)
      : parsedAmount;

    const itemSpec = slotDetails
      ? this.buildItemSpecFromDetails(slotDetails)
      : safeItem;

    const mcSlot =
      normalizedSlot !== undefined
        ? slotToMcSlotName(normalizedSlot, targetContainer)
        : null;
    let response = '';

    if (slotDetails && mcSlot) {
      const replaceCmd =
        actualConfiscated >= slotDetails.actualCount
          ? `item replace entity ${safePlayer} ${mcSlot} with minecraft:air`
          : `item replace entity ${safePlayer} ${mcSlot} with ${itemSpec} ${
              slotDetails.actualCount - actualConfiscated
            }`;

      response = await this.rconService.sendCommand(serverName, replaceCmd);
      if (
        /Unknown or incomplete command|Unknown command|Incorrect argument/i.test(
          response,
        )
      ) {
        response = await this.rconService.sendCommand(
          serverName,
          `clear ${safePlayer} ${safeItem} ${actualConfiscated}`,
        );
      }
    } else {
      response = await this.rconService.sendCommand(
        serverName,
        `clear ${safePlayer} ${safeItem} ${actualConfiscated}`,
      );
    }

    if (
      RCON_CMD_ERROR_RE.test(response) ||
      /No items were found/i.test(response)
    ) {
      throw new Error(
        `ไม่สามารถยึดไอเทมได้: ${stripMcAndAnsi(response).trim() || 'ผู้เล่นออฟไลน์หรือไม่พบไอเทม'}`,
      );
    }

    const entry: InventoryHistoryEntry = {
      id: crypto.randomUUID(),
      time: new Date().toISOString(),
      playerName: safePlayer,
      itemId: safeItem,
      amount: actualConfiscated,
      status: 'confiscated',
    };
    if (normalizedSlot !== undefined) entry.slot = normalizedSlot;
    if (targetContainer !== 'inventory') entry.container = targetContainer;
    if (slotDetails) {
      if (slotDetails.enchanted) entry.enchanted = true;
      if (slotDetails.enchantments.length > 0) {
        entry.enchantments = slotDetails.enchantments;
      }
      if (slotDetails.damage !== undefined) entry.damage = slotDetails.damage;
      if (slotDetails.customName) entry.customName = slotDetails.customName;
      if (slotDetails.giveComponents) {
        entry.giveComponents = slotDetails.giveComponents;
      }
      if (slotDetails.giveLegacyNbt) {
        entry.giveLegacyNbt = slotDetails.giveLegacyNbt;
      }
      if (slotDetails.traitsSummary) {
        entry.traitsSummary = slotDetails.traitsSummary;
      }
    }

    const history = await this.readHistory(serverName);
    history.unshift(entry);
    await this.writeHistory(serverName, history);

    this.notificationBus?.push(
      'inventory_confiscate',
      'ยึดไอเทมผู้เล่น',
      `ยึด **${safeItem.replace('minecraft:', '')}** x${actualConfiscated} จาก **${safePlayer}** บน **${serverName}**`,
    );

    return {
      message: `ยึด ${safeItem.replace('minecraft:', '')} x${actualConfiscated} เรียบร้อย`,
      response,
      entry,
    };
  }

  async performSlotAction(
    serverName: string,
    payload: {
      action: string;
      playerName: string;
      container?: InventoryContainer;
      slot?: number;
      expectedItemId?: string;
      count?: number;
      targetPlayer?: string;
      amount?: number;
      fromContainer?: InventoryContainer;
      fromSlot?: number;
      toContainer?: InventoryContainer;
      toSlot?: number;
      enchantments?: InventoryEnchantment[];
      customName?: string | null;
      customNameColor?: string | null;
      unbreakable?: boolean;
      repair?: boolean;
      itemId?: string;
      sourcePlayer?: string;
      sourceContainer?: InventoryContainer;
      sourceSlot?: number;
      targetContainer?: InventoryContainer;
      targetSlot?: number;
    },
  ): Promise<{ message: string; response: string }> {
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    const safePlayer = assertSafeToken(payload.playerName, 'ชื่อผู้เล่น');
    const action = String(payload.action || '').trim();

    const requireMatchingSlot = async (
      container: InventoryContainer,
      slotNum: number,
      expectedItemId?: string,
    ): Promise<{ details: LiveSlotDetails; mcSlot: string }> => {
      const mcSlot = slotToMcSlotName(slotNum, container);
      if (!mcSlot) {
        throw new Error(`หมายเลขช่อง ${slotNum} ไม่ถูกต้องสำหรับ ${container}`);
      }
      const details = await this.readSlotDetails(
        serverName,
        safePlayer,
        container,
        slotNum,
      );
      if (!details) {
        throw new Error(`ไม่พบไอเทมในช่อง ${slotNum}`);
      }
      if (expectedItemId) {
        const normExpected = assertValidMcResourceId(expectedItemId, 'รหัสไอเทม');
        const normActual = assertValidMcResourceId(details.itemId, 'รหัสไอเทม');
        if (normExpected !== normActual) {
          throw new Error(
            `ไอเทมในช่อง ${slotNum} เปลี่ยนไปแล้ว กรุณารีเฟรชคลังก่อนดำเนินการ`,
          );
        }
      }
      return { details, mcSlot };
    };

    switch (action) {
      case 'delete': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const { details, mcSlot } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );
        const res = await this.rconService.sendCommand(
          serverName,
          `item replace entity ${safePlayer} ${mcSlot} with minecraft:air`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`ลบไอเทมไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `ลบ ${details.itemId.replace('minecraft:', '')} ในช่อง ${slotNum} แล้ว`,
          response: res,
        };
      }

      case 'repair': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const { details, mcSlot } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );
        const res = await this.executeCommandWithVersionFallback(
          serverName,
          (bucket) => {
            const spec = buildMergedItemSpec({
              itemId: details.itemId,
              rawComponentsCompound: details.rawComponentsCompound,
              rawGiveComponents: details.giveComponents,
              rawLegacyTagCompound: details.rawLegacyTagCompound,
              edits: { repair: true },
              bucket,
            });
            return `item replace entity ${safePlayer} ${mcSlot} with ${spec} ${details.actualCount}`;
          },
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`ซ่อมไอเทมไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `ซ่อม ${details.itemId.replace('minecraft:', '')} เต็ม durability แล้ว`,
          response: res,
        };
      }

      case 'set-count': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const validCount = assertValidItemCount(payload.count);
        const { details, mcSlot } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );
        const spec = this.buildItemSpecFromDetails(details);
        const res = await this.rconService.sendCommand(
          serverName,
          `item replace entity ${safePlayer} ${mcSlot} with ${spec} ${validCount}`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`ปรับจำนวนไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `ปรับจำนวน ${details.itemId.replace('minecraft:', '')} เป็น x${validCount} แล้ว`,
          response: res,
        };
      }

      case 'duplicate': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const { details } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );
        const giveCount =
          payload.count !== undefined
            ? assertValidItemCount(payload.count)
            : details.actualCount;
        const spec = this.buildItemSpecFromDetails(details);
        const res = await this.rconService.sendCommand(
          serverName,
          `give ${safePlayer} ${spec} ${giveCount}`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`เสกซ้ำไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `เสกสำเนา ${details.itemId.replace('minecraft:', '')} x${giveCount} ให้ ${safePlayer} แล้ว`,
          response: res,
        };
      }

      case 'transfer': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const safeTarget = assertSafeToken(payload.targetPlayer, 'ชื่อผู้เล่นปลายทาง');
        const { details, mcSlot } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );
        const transferCount =
          payload.amount !== undefined
            ? Math.min(assertValidItemCount(payload.amount), details.actualCount)
            : details.actualCount;
        const spec = this.buildItemSpecFromDetails(details);

        // Atomic ordering: GIVE target FIRST and verify success before touching sender's slot
        const giveRes = await this.rconService.sendCommand(
          serverName,
          `give ${safeTarget} ${spec} ${transferCount}`,
        );
        if (RCON_CMD_ERROR_RE.test(giveRes)) {
          if (/No player was found|No entity was found/i.test(giveRes)) {
            throw new Error(
              `โอนไอเทมไม่สำเร็จ: ผู้เล่นปลายทาง "${safeTarget}" ออฟไลน์ (ไม่ได้ลบของจาก ${safePlayer})`,
            );
          }
          throw new Error(
            `โอนไอเทมไม่สำเร็จ: ${stripMcAndAnsi(giveRes).trim()}`,
          );
        }

        const removeCmd =
          transferCount >= details.actualCount
            ? `item replace entity ${safePlayer} ${mcSlot} with minecraft:air`
            : `item replace entity ${safePlayer} ${mcSlot} with ${spec} ${
                details.actualCount - transferCount
              }`;
        const removeRes = await this.rconService.sendCommand(serverName, removeCmd);
        if (RCON_CMD_ERROR_RE.test(removeRes)) {
          throw new Error(
            `ให้ของ ${safeTarget} แล้ว แต่ลดของจาก ${safePlayer} ไม่สำเร็จ: ${stripMcAndAnsi(removeRes).trim()}`,
          );
        }

        return {
          message: `โอน ${details.itemId.replace('minecraft:', '')} x${transferCount} จาก ${safePlayer} ไปยัง ${safeTarget} แล้ว`,
          response: removeRes,
        };
      }

      case 'move': {
        const fromContainer = normalizeContainer(payload.fromContainer);
        const toContainer = normalizeContainer(payload.toContainer);
        const fromSlot = Number(payload.fromSlot);
        const toSlot = Number(payload.toSlot);

        const fromMcSlot = slotToMcSlotName(fromSlot, fromContainer);
        const toMcSlot = slotToMcSlotName(toSlot, toContainer);
        if (!fromMcSlot || !toMcSlot) {
          throw new Error('ตำแหน่งช่องต้นทางหรือปลายทางไม่ถูกต้อง');
        }
        if (fromContainer === toContainer && fromSlot === toSlot) {
          return { message: 'อยู่ที่ช่องเดิมแล้ว', response: 'no-op' };
        }

        const fromDetails = await this.readSlotDetails(
          serverName,
          safePlayer,
          fromContainer,
          fromSlot,
        );
        if (!fromDetails) {
          throw new Error(`ไม่พบไอเทมในช่องต้นทาง (${fromSlot})`);
        }
        const toDetails = await this.readSlotDetails(
          serverName,
          safePlayer,
          toContainer,
          toSlot,
        );

        const fromSpec = this.buildItemSpecFromDetails(fromDetails);
        const placeTargetRes = await this.rconService.sendCommand(
          serverName,
          `item replace entity ${safePlayer} ${toMcSlot} with ${fromSpec} ${fromDetails.actualCount}`,
        );
        if (RCON_CMD_ERROR_RE.test(placeTargetRes)) {
          throw new Error(
            `ย้ายไอเทมไปยังช่อง ${toSlot} ไม่สำเร็จ: ${stripMcAndAnsi(placeTargetRes).trim()}`,
          );
        }

        if (toDetails) {
          const toSpec = this.buildItemSpecFromDetails(toDetails);
          const swapRes = await this.rconService.sendCommand(
            serverName,
            `item replace entity ${safePlayer} ${fromMcSlot} with ${toSpec} ${toDetails.actualCount}`,
          );
          if (RCON_CMD_ERROR_RE.test(swapRes)) {
            // Rollback target slot cleanly
            await this.rconService
              .sendCommand(
                serverName,
                `item replace entity ${safePlayer} ${toMcSlot} with ${toSpec} ${toDetails.actualCount}`,
              )
              .catch(() => {});
            throw new Error(
              `สลับไอเทมไม่สำเร็จ: ${stripMcAndAnsi(swapRes).trim()}`,
            );
          }
          return {
            message: `สลับไอเทมระหว่าง ${fromContainer}:${fromSlot} กับ ${toContainer}:${toSlot} แล้ว`,
            response: swapRes,
          };
        }

        const clearFromRes = await this.rconService.sendCommand(
          serverName,
          `item replace entity ${safePlayer} ${fromMcSlot} with minecraft:air`,
        );
        if (RCON_CMD_ERROR_RE.test(clearFromRes)) {
          throw new Error(
            `วางช่องใหม่สำเร็จแต่ล้างช่องเดิมไม่สำเร็จ: ${stripMcAndAnsi(clearFromRes).trim()}`,
          );
        }
        return {
          message: `ย้าย ${fromDetails.itemId.replace('minecraft:', '')} ไปยัง ${toContainer}:${toSlot} แล้ว`,
          response: clearFromRes,
        };
      }

      case 'edit': {
        const container = normalizeContainer(payload.container);
        const slotNum = Number(payload.slot);
        const { details, mcSlot } = await requireMatchingSlot(
          container,
          slotNum,
          payload.expectedItemId,
        );

        const res = await this.executeCommandWithVersionFallback(
          serverName,
          (bucket) => {
            const spec = buildMergedItemSpec({
              itemId: details.itemId,
              rawComponentsCompound: details.rawComponentsCompound,
              rawGiveComponents: details.giveComponents,
              rawLegacyTagCompound: details.rawLegacyTagCompound,
              edits: {
                enchantments: payload.enchantments,
                customName: payload.customName,
                customNameColor: payload.customNameColor,
                unbreakable: payload.unbreakable,
                repair: payload.repair,
              },
              bucket,
            });
            return `item replace entity ${safePlayer} ${mcSlot} with ${spec} ${details.actualCount}`;
          },
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(
            `แก้ไขไอเทมไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`,
          );
        }
        return {
          message: `อัปเดตคุณสมบัติของ ${details.itemId.replace('minecraft:', '')} แล้ว`,
          response: res,
        };
      }

      case 'place': {
        const validItemId = assertValidMcResourceId(payload.itemId, 'รหัสไอเทม');
        const validCount = assertValidItemCount(payload.count);
        const container = normalizeContainer(payload.container);
        const hasSlot =
          payload.slot !== undefined &&
          payload.slot !== null &&
          Number.isInteger(Number(payload.slot));
        const mcSlot = hasSlot
          ? slotToMcSlotName(Number(payload.slot), container)
          : null;
        if (hasSlot && !mcSlot) {
          throw new Error(`หมายเลขช่อง ${payload.slot} ไม่ถูกต้อง`);
        }

        const res = await this.executeCommandWithVersionFallback(
          serverName,
          (bucket) => {
            const spec = buildNewItemSpec({
              itemId: validItemId,
              enchantments: payload.enchantments,
              customName: payload.customName,
              customNameColor: payload.customNameColor,
              unbreakable: payload.unbreakable,
              bucket,
            });
            return mcSlot
              ? `item replace entity ${safePlayer} ${mcSlot} with ${spec} ${validCount}`
              : `give ${safePlayer} ${spec} ${validCount}`;
          },
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(
            `เสกไอเทมไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`,
          );
        }
        return {
          message: mcSlot
            ? `เสก ${validItemId.replace('minecraft:', '')} x${validCount} ลงช่อง ${payload.slot} แล้ว`
            : `เสก ${validItemId.replace('minecraft:', '')} x${validCount} ให้ ${safePlayer} แล้ว`,
          response: res,
        };
      }

      case 'paste': {
        const safeSourcePlayer = assertSafeToken(
          payload.sourcePlayer,
          'ชื่อผู้เล่นต้นทาง',
        );
        const sourceContainer = normalizeContainer(payload.sourceContainer);
        const targetContainer = normalizeContainer(payload.targetContainer);
        const sourceSlot = Number(payload.sourceSlot);
        const targetSlot = Number(payload.targetSlot);

        if (!slotToMcSlotName(sourceSlot, sourceContainer)) {
          throw new Error('ตำแหน่งช่องต้นทางไม่ถูกต้อง');
        }
        const targetMcSlot = slotToMcSlotName(targetSlot, targetContainer);
        if (!targetMcSlot) {
          throw new Error('ตำแหน่งช่องปลายทางไม่ถูกต้อง');
        }

        // Read live SNBT strictly from source slot on backend; never accept raw SNBT from client
        const sourceDetails = await this.readSlotDetails(
          serverName,
          safeSourcePlayer,
          sourceContainer,
          sourceSlot,
        );
        if (!sourceDetails) {
          throw new Error('ไม่พบไอเทมในช่องต้นทางสำหรับคัดลอก');
        }
        const spec = this.buildItemSpecFromDetails(sourceDetails);
        const res = await this.rconService.sendCommand(
          serverName,
          `item replace entity ${safePlayer} ${targetMcSlot} with ${spec} ${sourceDetails.actualCount}`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`วางไอเทมไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `วาง ${sourceDetails.itemId.replace('minecraft:', '')} ลงช่อง ${targetSlot} แล้ว`,
          response: res,
        };
      }

      default:
        throw new Error(`ไม่รู้จัก slot action: ${action}`);
    }
  }

  async performBulkAction(
    serverName: string,
    payload: {
      action: string;
      playerName: string;
      level?: number;
    },
  ): Promise<{ message: string; response: string }> {
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }
    const safePlayer = assertSafeToken(payload.playerName, 'ชื่อผู้เล่น');
    const action = String(payload.action || '').trim();

    switch (action) {
      case 'clear-all': {
        const res = await this.rconService.sendCommand(
          serverName,
          `clear ${safePlayer}`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`ล้างคลังไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return { message: `ล้างคลังของ ${safePlayer} ทั้งหมดแล้ว`, response: res };
      }

      case 'heal': {
        const res1 = await this.rconService.sendCommand(
          serverName,
          `effect give ${safePlayer} minecraft:instant_health 1 10 true`,
        );
        if (RCON_CMD_ERROR_RE.test(res1)) {
          throw new Error(`รักษาไม่สำเร็จ: ${stripMcAndAnsi(res1).trim()}`);
        }
        const res2 = await this.rconService.sendCommand(
          serverName,
          `effect give ${safePlayer} minecraft:saturation 1 10 true`,
        );
        if (RCON_CMD_ERROR_RE.test(res2)) {
          throw new Error(`เติมอาหารไม่สำเร็จ: ${stripMcAndAnsi(res2).trim()}`);
        }
        return {
          message: `เติมเลือดและอาหารของ ${safePlayer} เต็มแล้ว`,
          response: `${res1}; ${res2}`,
        };
      }

      case 'set-xp': {
        const lvl = Number(payload.level);
        if (!Number.isInteger(lvl) || lvl < 0 || lvl > 2147483) {
          throw new Error('ระดับ XP ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
        }
        const res = await this.rconService.sendCommand(
          serverName,
          `xp set ${safePlayer} ${lvl} levels`,
        );
        if (RCON_CMD_ERROR_RE.test(res)) {
          throw new Error(`ตั้งค่า XP ไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`);
        }
        return {
          message: `ตั้งเลเวล XP ของ ${safePlayer} เป็น ${lvl} แล้ว`,
          response: res,
        };
      }

      default:
        throw new Error(`ไม่รู้จัก bulk action: ${action}`);
    }
  }

  private assertDb(): DashboardDatabase {
    if (!this.db) {
      throw new Error('ไม่ได้เชื่อมต่อฐานข้อมูล SQLite');
    }
    return this.db;
  }

  private async captureSnapshotSlotsRcon(
    serverName: string,
    safePlayer: string,
    container: InventoryContainer,
  ): Promise<{ slots: InventorySnapshotSlot[]; missingEntity: boolean }> {
    const rconCmd = (cmd: string) =>
      this.rconService.sendCommand(serverName, cmd, { timeoutMs: 2500 });
    const listField = container === 'enderchest' ? 'EnderItems' : 'Inventory';
    const maxLen = container === 'enderchest' ? 27 : 41;
    const bySlot = new Map<number, InventorySnapshotSlot>();

    const toSnapshotSlot = (details: LiveSlotDetails): InventorySnapshotSlot => ({
      container,
      slot: details.slot,
      id: details.itemId,
      count: details.actualCount,
      enchanted: details.enchanted || undefined,
      enchantments:
        details.enchantments.length > 0 ? details.enchantments : undefined,
      damage: details.damage,
      customName: details.customName,
      unbreakable: details.unbreakable || undefined,
      giveComponents: details.giveComponents,
      giveLegacyNbt: details.giveLegacyNbt,
      traitsSummary: details.traitsSummary,
    });

    const listRaw = await rconCmd(`data get entity ${safePlayer} ${listField}`);
    if (/No entity was found|No player was found/i.test(listRaw)) {
      return { slots: [], missingEntity: true };
    }

    if (!RCON_MISSING_ELEMENT_RE.test(listRaw)) {
      if (!isTruncatedSnbt(listRaw)) {
        const elems = splitTopLevelSnbtList(listRaw);
        for (let idx = 0; idx < elems.length; idx++) {
          const parsed = parseSnbtValue(elems[idx]);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            continue;
          }
          const rec = parsed as Record<string, unknown>;
          const s = Number(rec.slot !== undefined ? rec.slot : rec.Slot);
          if (!slotToMcSlotName(s, container)) continue;
          const details = await this.extractLiveSlotDetailsFromElement(
            serverName,
            safePlayer,
            container,
            s,
            `${listField}[${idx}]`,
            elems[idx],
          );
          if (details) bySlot.set(s, toSnapshotSlot(details));
        }
      } else {
        for (let idx = 0; idx < maxLen; idx++) {
          const elemRaw = await rconCmd(
            `data get entity ${safePlayer} ${listField}[${idx}]`,
          );
          if (RCON_MISSING_ELEMENT_RE.test(elemRaw)) break;
          let s: number | null = null;
          if (!isTruncatedSnbt(elemRaw)) {
            const parsed = parseSnbtValue(elemRaw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              const rec = parsed as Record<string, unknown>;
              const num = Number(rec.slot !== undefined ? rec.slot : rec.Slot);
              if (Number.isInteger(num)) s = num;
            }
          } else {
            s = parseScalarNumberResponse(
              await rconCmd(`data get entity ${safePlayer} ${listField}[${idx}].Slot`),
            );
          }
          if (s === null || !slotToMcSlotName(s, container)) continue;
          const details = await this.extractLiveSlotDetailsFromElement(
            serverName,
            safePlayer,
            container,
            s,
            `${listField}[${idx}]`,
            elemRaw,
          );
          if (details) bySlot.set(s, toSnapshotSlot(details));
        }
      }
    }

    if (container === 'inventory') {
      try {
        const eqRaw = await rconCmd(`data get entity ${safePlayer} equipment`);
        if (eqRaw && !RCON_MISSING_ELEMENT_RE.test(eqRaw)) {
          if (!isTruncatedSnbt(eqRaw)) {
            const top = splitTopLevelSnbtCompound(extractEntityDataBody(eqRaw));
            for (const { key, rawValue } of top) {
              const slotNum =
                EQUIPMENT_SLOT_MAP[key as keyof typeof EQUIPMENT_SLOT_MAP];
              if (slotNum === undefined) continue;
              const details = await this.extractLiveSlotDetailsFromElement(
                serverName,
                safePlayer,
                'inventory',
                slotNum,
                `equipment.${key}`,
                rawValue,
              );
              if (details) bySlot.set(slotNum, toSnapshotSlot(details));
            }
          } else {
            for (const [eqKey, slotNum] of Object.entries(EQUIPMENT_SLOT_MAP)) {
              const pieceRaw = await rconCmd(
                `data get entity ${safePlayer} equipment.${eqKey}`,
              );
              if (!pieceRaw || RCON_MISSING_ELEMENT_RE.test(pieceRaw)) continue;
              const details = await this.extractLiveSlotDetailsFromElement(
                serverName,
                safePlayer,
                'inventory',
                slotNum,
                `equipment.${eqKey}`,
                pieceRaw,
              );
              if (details) bySlot.set(slotNum, toSnapshotSlot(details));
            }
          }
        }
      } catch {
        // Ignore if `equipment` unsupported
      }
    }

    return {
      slots: [...bySlot.values()].sort((a, b) => a.slot - b.slot),
      missingEntity: false,
    };
  }

  async createInventorySnapshot(
    serverName: string,
    {
      playerName,
      label,
      includeEnderChest = true,
    }: {
      playerName: string;
      label?: string;
      includeEnderChest?: boolean;
    },
  ): Promise<InventorySnapshot> {
    const db = this.assertDb();
    const safePlayer = assertSafeToken(playerName, 'ชื่อผู้เล่น');
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    const cleanLabel = sanitizeLabelText(
      label,
      `${safePlayer} (${new Date().toLocaleDateString('th-TH')})`,
    );

    const slots: InventorySnapshotSlot[] = [];
    let readFromOfflineDat = false;

    try {
      const mainRes = await this.captureSnapshotSlotsRcon(
        serverName,
        safePlayer,
        'inventory',
      );
      if (mainRes.missingEntity) {
        readFromOfflineDat = true;
      } else {
        slots.push(...mainRes.slots);
        if (includeEnderChest) {
          const enderRes = await this.captureSnapshotSlotsRcon(
            serverName,
            safePlayer,
            'enderchest',
          );
          slots.push(...enderRes.slots);
        }
      }
    } catch {
      readFromOfflineDat = true;
    }

    if (readFromOfflineDat) {
      const uuid = await this.lookupPlayerUuid(serverName, safePlayer);
      if (!uuid) {
        throw new Error(
          `ไม่พบข้อมูลผู้เล่น "${safePlayer}" ออนไลน์หรือในไฟล์บันทึก`,
        );
      }
      const props = await readPropertiesFile(
        this.serverPaths.resolveServerFile(serverName, 'server.properties'),
      );
      const levelName = (props['level-name'] || 'world').trim() || 'world';
      const dat = await readPlayerDatInventory(serverDir, uuid, levelName);
      if (!dat.found) {
        throw new Error(`ไม่พบไฟล์บันทึกคลังของ "${safePlayer}"`);
      }

      const bucket = await this.getServerVersionBucket(serverName);
      const convertDatItem = (
        it: InventorySlotItem,
        container: InventoryContainer,
      ): InventorySnapshotSlot => {
        const spec = buildNewItemSpec({
          itemId: it.id,
          enchantments: it.enchantments,
          customName: it.customName,
          unbreakable: it.unbreakable,
          damage: it.damage,
          bucket,
        });
        const giveComponents = spec.includes('[')
          ? spec.slice(spec.indexOf('['))
          : null;
        const giveLegacyNbt = !giveComponents && spec.includes('{')
          ? spec.slice(spec.indexOf('{'))
          : null;
        const traits = extractItemTraits({
          components: {
            ...(it.enchantments ? { 'minecraft:enchantments': Object.fromEntries(it.enchantments.map((e) => [e.id, e.level])) } : {}),
            ...(it.customName ? { 'minecraft:custom_name': it.customName } : {}),
            ...(it.unbreakable ? { 'minecraft:unbreakable': {} } : {}),
            ...(it.damage ? { 'minecraft:damage': it.damage } : {}),
          },
        });
        return {
          container,
          slot: it.slot,
          id: it.id,
          count: it.count,
          enchanted: it.enchanted,
          enchantments: it.enchantments,
          damage: it.damage,
          customName: it.customName,
          unbreakable: it.unbreakable,
          giveComponents,
          giveLegacyNbt,
          traitsSummary: traits.traitsSummary,
        };
      };

      for (const it of dat.items) {
        slots.push(convertDatItem(it, 'inventory'));
      }
      if (includeEnderChest) {
        for (const it of dat.enderItems) {
          slots.push(convertDatItem(it, 'enderchest'));
        }
      }
    }

    const snapshot: InventorySnapshot = {
      id: crypto.randomUUID(),
      serverName,
      playerName: safePlayer,
      label: cleanLabel,
      includeEnderChest: Boolean(includeEnderChest),
      itemCount: slots.length,
      slots,
      createdAt: new Date().toISOString(),
    };

    db.createInventorySnapshot(snapshot);
    return snapshot;
  }

  listInventorySnapshots(
    serverName: string,
    playerName?: string,
  ): InventorySnapshot[] {
    const db = this.assertDb();
    return db.listInventorySnapshots(serverName, playerName);
  }

  async restoreInventorySnapshot(
    serverName: string,
    snapshotId: string,
    {
      targetPlayer,
      clearBeforeRestore = false,
      restoreEnderChest = false,
    }: {
      targetPlayer: string;
      clearBeforeRestore?: boolean;
      restoreEnderChest?: boolean;
    },
  ): Promise<{ restoredCount: number; snapshot: InventorySnapshot }> {
    const db = this.assertDb();
    const snapshot = db.getInventorySnapshot(serverName, snapshotId);
    if (!snapshot) {
      throw new Error('ไม่พบ Snapshot ที่ระบุ');
    }

    const safeTarget = assertSafeToken(targetPlayer, 'ชื่อผู้เล่นปลายทาง');

    // Verify target player is online before wiping or restoring
    const pingRes = await this.rconService.sendCommand(
      serverName,
      `data get entity ${safeTarget} Pos`,
    );
    if (/No entity was found|No player was found/i.test(pingRes)) {
      throw new Error(
        `ไม่สามารถกู้คืน Snapshot ได้: ผู้เล่น "${safeTarget}" ออฟไลน์อยู่`,
      );
    }

    if (clearBeforeRestore) {
      const clearRes = await this.rconService.sendCommand(
        serverName,
        `clear ${safeTarget}`,
      );
      if (RCON_CMD_ERROR_RE.test(clearRes)) {
        throw new Error(
          `ล้างคลังเดิมก่อนกู้คืนไม่สำเร็จ: ${stripMcAndAnsi(clearRes).trim()}`,
        );
      }

      if (restoreEnderChest) {
        const currentEnder = await this.readRconListContainer(
          serverName,
          safeTarget,
          'EnderItems',
          27,
          'enderchest',
        );
        for (const item of currentEnder.items) {
          const ecSlot = slotToMcSlotName(item.slot, 'enderchest');
          if (ecSlot) {
            await this.rconService.sendCommand(
              serverName,
              `item replace entity ${safeTarget} ${ecSlot} with minecraft:air`,
            );
          }
        }
      }
    }

    const slotsToRestore = snapshot.slots.filter(
      (s) => s.container === 'inventory' || (restoreEnderChest && s.container === 'enderchest'),
    );

    let restoredCount = 0;
    for (const s of slotsToRestore) {
      const mcSlot = slotToMcSlotName(s.slot, s.container);
      if (!mcSlot) continue;
      const safeId = assertValidMcResourceId(s.id, 'รหัสไอเทม');
      const safeCount = assertValidItemCount(s.count);

      let suffix = '';
      if (
        typeof s.giveComponents === 'string' &&
        s.giveComponents.trim().startsWith('[') &&
        s.giveComponents.trim().endsWith(']') &&
        !/[\r\n\0]/.test(s.giveComponents)
      ) {
        suffix = s.giveComponents.trim();
      } else if (
        typeof s.giveLegacyNbt === 'string' &&
        s.giveLegacyNbt.trim().startsWith('{') &&
        s.giveLegacyNbt.trim().endsWith('}') &&
        !/[\r\n\0]/.test(s.giveLegacyNbt)
      ) {
        suffix = s.giveLegacyNbt.trim();
      }

      const itemSpec = `${safeId}${suffix}`;
      const res = await this.rconService.sendCommand(
        serverName,
        `item replace entity ${safeTarget} ${mcSlot} with ${itemSpec} ${safeCount}`,
      );
      if (RCON_CMD_ERROR_RE.test(res)) {
        throw new Error(
          `กู้คืนช่อง ${mcSlot} ไม่สำเร็จ: ${stripMcAndAnsi(res).trim()}`,
        );
      }
      restoredCount++;
    }

    this.notificationBus?.push(
      'inventory_snapshot_restore',
      'กู้คืน Snapshot คลังสำเร็จ',
      `กู้คืน Snapshot **${snapshot.label}** (${restoredCount} ช่อง) ให้ **${safeTarget}** บน **${serverName}**`,
    );

    return { restoredCount, snapshot };
  }

  deleteInventorySnapshot(serverName: string, snapshotId: string): void {
    const db = this.assertDb();
    const deleted = db.deleteInventorySnapshot(serverName, snapshotId);
    if (deleted === 0) {
      throw new Error('ไม่พบ Snapshot ที่ต้องการลบ');
    }
  }

  async getInventoryHistory(serverName: string, playerName?: string) {
    let history = await this.readHistory(serverName);
    if (playerName) {
      history = history.filter((h) => h.playerName === playerName);
    }
    return history;
  }

  async undoInventoryAction(serverName: string, historyId: string) {
    const history = await this.readHistory(serverName);
    const entry = history.find((h) => h.id === historyId);
    if (!entry) {
      throw new Error('ไม่พบรายการประวัตินี้');
    }
    if (entry.status === 'restored') {
      throw new Error('รายการนี้ถูกคืนของไปแล้ว');
    }

    const safePlayer = assertSafeToken(entry.playerName, 'ชื่อผู้เล่น');
    const safeItem = assertSafeToken(entry.itemId, 'รหัสไอเทม');

    let suffix = '';
    if (
      typeof entry.giveComponents === 'string' &&
      entry.giveComponents.trim().startsWith('[') &&
      entry.giveComponents.trim().endsWith(']') &&
      !/[\r\n]/.test(entry.giveComponents)
    ) {
      suffix = entry.giveComponents.trim();
    } else if (
      typeof entry.giveLegacyNbt === 'string' &&
      entry.giveLegacyNbt.trim().startsWith('{') &&
      entry.giveLegacyNbt.trim().endsWith('}') &&
      !/[\r\n]/.test(entry.giveLegacyNbt)
    ) {
      suffix = entry.giveLegacyNbt.trim();
    }

    const itemSpec = `${safeItem}${suffix}`;
    const response = await this.rconService.sendCommand(
      serverName,
      `give ${safePlayer} ${itemSpec} ${entry.amount}`,
    );

    if (RCON_CMD_ERROR_RE.test(response)) {
      if (/No player was found|No entity was found/i.test(response)) {
        throw new Error(
          `ไม่สามารถคืนของได้: ผู้เล่น "${entry.playerName}" ออฟไลน์หรือไม่อยู่ในเซิร์ฟเวอร์`,
        );
      }
      throw new Error(
        `ไม่สามารถคืนไอเทมได้: ${stripMcAndAnsi(response).trim()}`,
      );
    }

    entry.status = 'restored';
    entry.restoredTime = new Date().toISOString();
    await this.writeHistory(serverName, history);

    this.notificationBus?.push(
      'inventory_undo',
      'คืนไอเทมให้ผู้เล่น',
      `คืน **${entry.itemId.replace('minecraft:', '')}** x${entry.amount} ให้ **${entry.playerName}** บน **${serverName}**`,
    );

    return {
      message: 'คืนไอเทมเรียบร้อย',
      response,
      entry,
    };
  }
}
