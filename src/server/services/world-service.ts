import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  DimensionResetResult,
  GameruleEntry,
  GameruleType,
  WorldControlState,
  WorldFolderInfo,
} from '../../shared/types.ts';
import { fsOpWithRetry, safeMoveFile, safeUnzip } from '../lib/fs-utils.ts';
import { ALLOWED_TEXT_COLORS, stripMcAndAnsi } from '../lib/mc-inventory.ts';
import { readPropertiesFile, setServerProperty } from '../lib/properties.ts';
import { PathValidationError, type ServerPaths } from '../lib/server-paths.ts';
import type { BackupService } from './backup-service.ts';
import type { UploadedFileLike } from './file-service.ts';
import type { ProcessManager } from './process-manager.ts';
import type { RconService } from './rcon-service.ts';

interface GameruleDefinition {
  name: string;
  labelTh: string;
  descriptionTh: string;
  type: GameruleType;
  min?: number;
  max?: number;
}

export const GAMERULE_ALLOWLIST: ReadonlyArray<GameruleDefinition> = [
  { name: 'keepInventory', labelTh: 'เก็บของเมื่อตาย', descriptionTh: 'ไม่ดรอปไอเทมและ XP เมื่อผู้เล่นตาย', type: 'boolean' },
  { name: 'doDaylightCycle', labelTh: 'เวลาหมุนเวียนกลางวัน-กลางคืน', descriptionTh: 'ให้เวลาในโลกเดินไปตามปกติ', type: 'boolean' },
  { name: 'doWeatherCycle', labelTh: 'เปลี่ยนสภาพอากาศอัตโนมัติ', descriptionTh: 'ให้ฝนหรือพายุเปลี่ยนตามเวลา', type: 'boolean' },
  { name: 'mobGriefing', labelTh: 'มอนสเตอร์ทำลายบล็อกได้', descriptionTh: 'เช่น Creeper ระเบิดบล็อกหรือ Enderman หยิบบล็อก', type: 'boolean' },
  { name: 'doFireTick', labelTh: 'ไฟลุกลาม', descriptionTh: 'ให้ไฟลามและเผาไหม้บล็อกติดไฟ', type: 'boolean' },
  { name: 'doMobSpawning', labelTh: 'เกิดมอนสเตอร์ธรรมชาติ', descriptionTh: 'ให้ม็อบเกิดในความมืดหรือพื้นที่ตามธรรมชาติ', type: 'boolean' },
  { name: 'pvp', labelTh: 'ต่อสู้ระหว่างผู้เล่น (PvP)', descriptionTh: 'อนุญาตให้ผู้เล่นโจมตีกันเองได้', type: 'boolean' },
  { name: 'fallDamage', labelTh: 'ดาเมจจากการตกที่สูง', descriptionTh: 'รับความเสียหายเมื่อตกจากที่สูง', type: 'boolean' },
  { name: 'fireDamage', labelTh: 'ดาเมจจากไฟ/ลาวา', descriptionTh: 'รับความเสียหายจากไฟและลาวา', type: 'boolean' },
  { name: 'drowningDamage', labelTh: 'ดาเมจจากการจมน้ำ', descriptionTh: 'รับความเสียหายเมื่อหายใจใต้น้ำหมด', type: 'boolean' },
  { name: 'doImmediateRespawn', labelTh: 'เกิดใหม่ทันที', descriptionTh: 'ข้ามหน้าจอ You Died เมื่อผู้เล่นตาย', type: 'boolean' },
  { name: 'naturalRegeneration', labelTh: 'ฟื้นเลือดอัตโนมัติ', descriptionTh: 'ฟื้น HP เองเมื่อแถบอาหารเพียงพอ', type: 'boolean' },
  { name: 'announceAdvancements', labelTh: 'ประกาศ Advancement ในแชต', descriptionTh: 'แจ้งความสำเร็จของผู้เล่นในแชตสาธารณะ', type: 'boolean' },
  { name: 'showDeathMessages', labelTh: 'แสดงข้อความเมื่อผู้เล่นตาย', descriptionTh: 'แจ้งเหตุการตายของผู้เล่นในแชต', type: 'boolean' },
  { name: 'doInsomnia', labelTh: 'เกิด Phantom เมื่อไม่นอน', descriptionTh: 'ให้ Phantom เกิดเมื่อผู้เล่นไม่นอนเกิน 3 คืน', type: 'boolean' },
  { name: 'playersSleepingPercentage', labelTh: 'เปอร์เซ็นต์ผู้เล่นนอนข้ามคืน', descriptionTh: 'สัดส่วนผู้เล่นที่ต้องนอนเพื่อข้ามกลางคืน (0–100)', type: 'number', min: 0, max: 100 },
  { name: 'randomTickSpeed', labelTh: 'ความเร็ว Random Tick', descriptionTh: 'ความเร็วการโตของพืช (ค่าปกติ 3, 0–1000)', type: 'number', min: 0, max: 1000 },
  { name: 'spawnRadius', labelTh: 'รัศมีจุดเกิดเริ่มต้น', descriptionTh: 'ระยะสุ่มรอบจุด World Spawn (0–1000 บล็อก)', type: 'number', min: 0, max: 1000 },
];

const GAMERULE_BY_NAME = new Map<string, GameruleDefinition>(
  GAMERULE_ALLOWLIST.map((def) => [def.name, def]),
);

const ALLOWED_TIME_PRESETS = new Set([
  'day',
  'noon',
  'sunset',
  'night',
  'midnight',
]);

const ALLOWED_WEATHERS = new Set(['clear', 'rain', 'thunder']);
const ALLOWED_BROADCAST_MODES = new Set(['say', 'title', 'actionbar']);
const WORLD_NAME_RE = /^[a-zA-Z0-9_-]{1,40}$/;

const SYSTEM_DIRECTORIES = new Set([
  'logs',
  'mods',
  'plugins',
  'backups',
  'config',
  'cache',
  'libraries',
  'versions',
  'crash-reports',
  'quarantined-client-mods',
  'world_data',
  'bundler',
]);

const UNKNOWN_GAMERULE_RE =
  /Unknown|Incorrect argument|No game\s?rule|does not exist|could not find|unknown gamerule/i;

export class WorldConflictError extends Error {
  public readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = 'WorldConflictError';
  }
}

export class WorldNotFoundError extends Error {
  public readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = 'WorldNotFoundError';
  }
}

export class WorldPayloadTooLargeError extends Error {
  public readonly status = 413;

  constructor(message: string) {
    super(message);
    this.name = 'WorldPayloadTooLargeError';
  }
}

function toSnakeCaseRule(camel: string): string {
  return camel.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

function sanitizeBroadcastText(raw: unknown, label: string, maxLen = 200): string {
  if (typeof raw !== 'string') {
    throw new Error(`กรุณาระบุ${label}`);
  }
  const clean = raw.replace(/[\r\n\0]+/g, ' ').trim();
  if (!clean) {
    throw new Error(`${label}ห้ามว่างเปล่า`);
  }
  if (clean.length > maxLen) {
    throw new Error(`${label}ต้องยาวไม่เกิน ${maxLen} ตัวอักษร`);
  }
  return clean;
}

async function calcDirectorySize(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await calcDirectorySize(full);
      } else if (entry.isFile()) {
        const stat = await fsp.stat(full).catch(() => null);
        if (stat) total += stat.size;
      }
    }
  } catch {
    // Ignore transient unreadable subdirectories
  }
  return total;
}

async function moveDirectory(srcDir: string, destDir: string): Promise<void> {
  try {
    await safeMoveFile(srcDir, destDir);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EISDIR') {
      await fsp.cp(srcDir, destDir, { recursive: true });
      await fsp.rm(srcDir, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

export class WorldService {
  private readonly serverPaths: ServerPaths;
  private readonly processManager: ProcessManager;
  private readonly rconService: RconService;
  private readonly backupService: BackupService;
  private maxUploadBytes: number;

  constructor({
    serverPaths,
    processManager,
    rconService,
    backupService,
    maxUploadBytes = 500 * 1024 * 1024,
  }: {
    serverPaths: ServerPaths;
    processManager: ProcessManager;
    rconService: RconService;
    backupService: BackupService;
    maxUploadBytes?: number;
  }) {
    this.serverPaths = serverPaths;
    this.processManager = processManager;
    this.rconService = rconService;
    this.backupService = backupService;
    this.maxUploadBytes = maxUploadBytes;
  }

  setMaxUploadBytes(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this.maxUploadBytes = bytes;
    }
  }

  private assertServerExists(serverName: string): string {
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new WorldNotFoundError('ไม่พบเซิร์ฟเวอร์');
    }
    return serverDir;
  }

  private async ensureServerOnline(serverName: string): Promise<void> {
    this.assertServerExists(serverName);
    const status = await this.processManager.getStatus(serverName);
    if (!status.isRunning) {
      throw new WorldConflictError(
        'เซิร์ฟเวอร์ปิดอยู่ กรุณาเปิดเซิร์ฟเวอร์ก่อนสั่งงานควบคุมโลก',
      );
    }
  }

  private async ensureServerOffline(serverName: string): Promise<string> {
    const serverDir = this.assertServerExists(serverName);
    const status = await this.processManager.getStatus(serverName);
    if (
      status.isRunning ||
      status.state === 'starting' ||
      status.state === 'stopping'
    ) {
      throw new WorldConflictError(
        'กรุณาปิดเซิร์ฟเวอร์ให้เรียบร้อยก่อนสลับโลกหรือรีเซ็ตมิติ',
      );
    }
    return serverDir;
  }

  assertValidWorldName(rawName: unknown): string {
    if (typeof rawName !== 'string') {
      throw new PathValidationError('กรุณาระบุชื่อโลก');
    }
    const trimmed = rawName.trim();
    if (!WORLD_NAME_RE.test(trimmed)) {
      throw new PathValidationError(
        'ชื่อโลกไม่ถูกต้อง (ใช้ได้เฉพาะ a-z, A-Z, 0-9, _ และ - ความยาว 1–40 ตัวอักษร)',
      );
    }
    if (SYSTEM_DIRECTORIES.has(trimmed.toLowerCase())) {
      throw new PathValidationError(
        `ไม่อนุญาตให้ใช้ชื่อโฟลเดอร์ระบบ "${trimmed}" เป็นชื่อโลก`,
      );
    }
    return this.serverPaths.assertSafeEntryName(trimmed);
  }

  async getActiveWorldName(serverName: string): Promise<string> {
    const serverDir = this.assertServerExists(serverName);
    const props = await readPropertiesFile(
      path.join(serverDir, 'server.properties'),
    );
    const raw = (props['level-name'] || '').trim() || 'world';
    return this.serverPaths.assertSafeEntryName(raw);
  }

  private async querySingleGamerule(
    serverName: string,
    def: GameruleDefinition,
  ): Promise<GameruleEntry> {
    const candidates = [def.name];
    const snake = toSnakeCaseRule(def.name);
    if (snake !== def.name) candidates.push(snake);

    for (const candidateName of candidates) {
      try {
        const raw = await this.rconService.sendCommand(
          serverName,
          `gamerule ${candidateName}`,
        );
        const clean = stripMcAndAnsi(raw).trim();
        if (UNKNOWN_GAMERULE_RE.test(clean)) {
          continue;
        }

        const valMatch = clean.match(
          /(?:currently set to:|is now set to:|is currently|=)\s*(true|false|-?\d+)\b/i,
        );
        const parsedRaw = valMatch ? valMatch[1].toLowerCase() : null;
        let value: boolean | number | null = null;
        if (def.type === 'boolean') {
          if (parsedRaw === 'true') value = true;
          else if (parsedRaw === 'false') value = false;
        } else if (parsedRaw !== null) {
          const num = Number.parseInt(parsedRaw, 10);
          if (Number.isInteger(num)) value = num;
        }

        return {
          ...def,
          value,
          supported: true,
          resolvedName: candidateName,
        };
      } catch {
        return {
          ...def,
          value: null,
          supported: true,
        };
      }
    }

    return {
      ...def,
      value: null,
      supported: false,
    };
  }

  async getWorldState(serverName: string): Promise<WorldControlState> {
    const activeWorld = await this.getActiveWorldName(serverName);
    const status = await this.processManager.getStatus(serverName);

    if (!status.isRunning) {
      return {
        serverName,
        activeWorld,
        online: false,
        worldBorderSize: null,
        gamerules: GAMERULE_ALLOWLIST.map((def) => ({
          ...def,
          value: null,
          supported: true,
        })),
      };
    }

    let worldBorderSize: number | null = null;
    try {
      const borderRaw = stripMcAndAnsi(
        await this.rconService.sendCommand(serverName, 'worldborder get'),
      ).trim();
      const borderMatch = borderRaw.match(/(\d+(?:\.\d+)?)\s*blocks?/i);
      if (borderMatch) {
        const num = Number(borderMatch[1]);
        if (Number.isFinite(num)) worldBorderSize = num;
      }
    } catch {
      worldBorderSize = null;
    }

    const gamerules: GameruleEntry[] = [];
    for (const def of GAMERULE_ALLOWLIST) {
      gamerules.push(await this.querySingleGamerule(serverName, def));
    }

    return {
      serverName,
      activeWorld,
      online: true,
      worldBorderSize,
      gamerules,
    };
  }

  async setTime(
    serverName: string,
    preset: string,
  ): Promise<{ preset: string; response: string }> {
    const cleanPreset = String(preset || '').trim().toLowerCase();
    if (!ALLOWED_TIME_PRESETS.has(cleanPreset)) {
      throw new Error(
        'ค่าเวลาไม่ถูกต้อง (รองรับ day, noon, sunset, night, midnight)',
      );
    }
    await this.ensureServerOnline(serverName);
    const response = stripMcAndAnsi(
      await this.rconService.sendCommand(serverName, `time set ${cleanPreset}`),
    ).trim();
    return { preset: cleanPreset, response };
  }

  async setWeather(
    serverName: string,
    weather: string,
    durationSeconds?: number,
  ): Promise<{ weather: string; durationSeconds?: number; response: string }> {
    const cleanWeather = String(weather || '').trim().toLowerCase();
    if (!ALLOWED_WEATHERS.has(cleanWeather)) {
      throw new Error('สภาพอากาศไม่ถูกต้อง (รองรับ clear, rain, thunder)');
    }

    let cmd = `weather ${cleanWeather}`;
    let validDuration: number | undefined;
    if (durationSeconds !== undefined && durationSeconds !== null) {
      const secs = Number(durationSeconds);
      if (!Number.isInteger(secs) || secs < 1 || secs > 1_000_000) {
        throw new Error('ระยะเวลาสภาพอากาศต้องเป็นจำนวนเต็ม 1–1,000,000 วินาที');
      }
      validDuration = secs;
      cmd = `weather ${cleanWeather} ${secs}`;
    }

    await this.ensureServerOnline(serverName);
    const response = stripMcAndAnsi(
      await this.rconService.sendCommand(serverName, cmd),
    ).trim();
    return { weather: cleanWeather, durationSeconds: validDuration, response };
  }

  async setGamerule(
    serverName: string,
    rule: string,
    value: boolean | number,
  ): Promise<{ rule: string; resolvedRule: string; value: boolean | number; response: string }> {
    const cleanRule = String(rule || '').trim();
    const def = GAMERULE_BY_NAME.get(cleanRule);
    if (!def) {
      throw new Error(`ไม่อนุญาตหรือไม่มี Gamerule "${cleanRule}" ในระบบ`);
    }

    let formattedVal: string;
    let normalizedVal: boolean | number;
    const rawValue: unknown = value;
    if (def.type === 'boolean') {
      if (typeof rawValue !== 'boolean') {
        throw new Error(`ค่า Gamerule "${def.name}" ต้องเป็น true หรือ false`);
      }
      normalizedVal = rawValue;
      formattedVal = rawValue ? 'true' : 'false';
    } else {
      if (
        typeof rawValue !== 'number' &&
        !(typeof rawValue === 'string' && /^-?\d+$/.test(rawValue.trim()))
      ) {
        throw new Error(`ค่า Gamerule "${def.name}" ต้องเป็นตัวเลขจำนวนเต็ม`);
      }
      const num =
        typeof rawValue === 'number'
          ? rawValue
          : Number.parseInt(rawValue.trim(), 10);
      const min = def.min ?? 0;
      const max = def.max ?? 1000;
      if (!Number.isInteger(num) || num < min || num > max) {
        throw new Error(
          `ค่า Gamerule "${def.name}" ต้องเป็นจำนวนเต็มระหว่าง ${min}–${max}`,
        );
      }
      normalizedVal = num;
      formattedVal = String(num);
    }

    await this.ensureServerOnline(serverName);

    const candidates = [def.name];
    const snake = toSnakeCaseRule(def.name);
    if (snake !== def.name) candidates.push(snake);

    for (let i = 0; i < candidates.length; i++) {
      const candidateName = candidates[i];
      const raw = await this.rconService.sendCommand(
        serverName,
        `gamerule ${candidateName} ${formattedVal}`,
      );
      const clean = stripMcAndAnsi(raw).trim();
      if (UNKNOWN_GAMERULE_RE.test(clean)) {
        if (i < candidates.length - 1) continue;
        throw new Error(
          `เซิร์ฟเวอร์เวอร์ชันนี้ไม่รองรับ Gamerule "${def.name}"`,
        );
      }
      return {
        rule: def.name,
        resolvedRule: candidateName,
        value: normalizedVal,
        response: clean,
      };
    }

    throw new Error(`ไม่สามารถตั้งค่า Gamerule "${def.name}" ได้`);
  }

  async setWorldBorder(
    serverName: string,
    size: number,
    transitionSeconds?: number,
  ): Promise<{ size: number; transitionSeconds?: number; response: string }> {
    const numSize = typeof size === 'number' ? size : Number.NaN;
    if (!Number.isFinite(numSize) || numSize < 10 || numSize > 59_999_968) {
      throw new Error('ขนาด World Border ต้องอยู่ระหว่าง 10–59,999,968 บล็อก');
    }

    let cmd = `worldborder set ${numSize}`;
    let validTransition: number | undefined;
    if (transitionSeconds !== undefined && transitionSeconds !== null) {
      const secs = Number(transitionSeconds);
      if (!Number.isInteger(secs) || secs < 0 || secs > 86400) {
        throw new Error('เวลาเปลี่ยนผ่าน World Border ต้องเป็นจำนวนเต็ม 0–86,400 วินาที');
      }
      validTransition = secs;
      if (secs > 0) {
        cmd = `worldborder set ${numSize} ${secs}`;
      }
    }

    await this.ensureServerOnline(serverName);
    const response = stripMcAndAnsi(
      await this.rconService.sendCommand(serverName, cmd),
    ).trim();
    return { size: numSize, transitionSeconds: validTransition, response };
  }

  async broadcastMessage(
    serverName: string,
    payload: {
      mode?: unknown;
      message?: unknown;
      subtitle?: unknown;
      color?: unknown;
    },
  ): Promise<{ mode: string; message: string; response: string }> {
    const mode = String(payload.mode || '').trim().toLowerCase();
    if (!ALLOWED_BROADCAST_MODES.has(mode)) {
      throw new Error('โหมดประกาศไม่ถูกต้อง (รองรับ say, title, actionbar)');
    }

    const message = sanitizeBroadcastText(payload.message, 'ข้อความประกาศ', 200);
    let subtitle: string | undefined;
    if (payload.subtitle !== undefined && payload.subtitle !== null) {
      const cleanedSub = String(payload.subtitle).replace(/[\r\n\0]+/g, ' ').trim();
      if (cleanedSub) {
        if (cleanedSub.length > 200) {
          throw new Error('ข้อความรอง (Subtitle) ต้องยาวไม่เกิน 200 ตัวอักษร');
        }
        subtitle = cleanedSub;
      }
    }

    let color: string | undefined;
    if (
      payload.color !== undefined &&
      payload.color !== null &&
      String(payload.color).trim() !== ''
    ) {
      const normalized = String(payload.color).trim().toLowerCase();
      if (!ALLOWED_TEXT_COLORS.has(normalized)) {
        throw new Error(`ไม่รองรับสีข้อความ "${normalized}"`);
      }
      color = normalized;
    }

    await this.ensureServerOnline(serverName);

    if (mode === 'say') {
      const response = stripMcAndAnsi(
        await this.rconService.sendCommand(serverName, `say ${message}`),
      ).trim();
      return { mode, message, response };
    }

    if (mode === 'title') {
      if (subtitle) {
        const subJson = JSON.stringify({
          text: subtitle,
          ...(color ? { color } : {}),
        });
        await this.rconService.sendCommand(serverName, `title @a subtitle ${subJson}`);
      }
      const titleJson = JSON.stringify({
        text: message,
        ...(color ? { color } : {}),
      });
      const response = stripMcAndAnsi(
        await this.rconService.sendCommand(serverName, `title @a title ${titleJson}`),
      ).trim();
      return { mode, message, response };
    }

    const actionJson = JSON.stringify({
      text: message,
      ...(color ? { color } : {}),
    });
    const response = stripMcAndAnsi(
      await this.rconService.sendCommand(
        serverName,
        `title @a actionbar ${actionJson}`,
      ),
    ).trim();
    return { mode, message, response };
  }

  async listWorlds(serverName: string): Promise<{
    activeWorld: string;
    serverRunning: boolean;
    worlds: WorldFolderInfo[];
  }> {
    const serverDir = this.assertServerExists(serverName);
    const activeWorld = await this.getActiveWorldName(serverName);
    const status = await this.processManager.getStatus(serverName);
    const entries = await fsp.readdir(serverDir, { withFileTypes: true });

    const worlds: WorldFolderInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      if (SYSTEM_DIRECTORIES.has(entry.name.toLowerCase())) continue;

      const fullPath = path.join(serverDir, entry.name);
      const hasLevelDat = fs.existsSync(path.join(fullPath, 'level.dat'));
      const isActive = entry.name === activeWorld;

      if (!hasLevelDat && !isActive) continue;

      const stat = await fsp.stat(fullPath).catch(() => null);
      const netherPaper = fs.existsSync(path.join(serverDir, `${entry.name}_nether`));
      const netherVanilla = fs.existsSync(path.join(fullPath, 'DIM-1'));
      const endPaper = fs.existsSync(path.join(serverDir, `${entry.name}_the_end`));
      const endVanilla = fs.existsSync(path.join(fullPath, 'DIM1'));

      const sizeBytes = await calcDirectorySize(fullPath);
      worlds.push({
        name: entry.name,
        isActive,
        sizeBytes,
        hasNether: netherPaper || netherVanilla,
        hasEnd: endPaper || endVanilla,
        mtime: stat ? stat.mtime.toISOString() : new Date(0).toISOString(),
      });
    }

    worlds.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return {
      activeWorld,
      serverRunning: status.isRunning,
      worlds,
    };
  }

  async switchWorld(
    serverName: string,
    {
      worldName,
      createIfMissing = false,
    }: { worldName: string; createIfMissing?: boolean },
  ): Promise<{ activeWorld: string; message: string }> {
    const safeWorld = this.assertValidWorldName(worldName);
    const serverDir = await this.ensureServerOffline(serverName);
    const targetWorldDir = this.serverPaths.resolveServerFile(
      serverName,
      safeWorld,
    );

    if (fs.existsSync(targetWorldDir)) {
      if (!fs.statSync(targetWorldDir).isDirectory()) {
        throw new Error(`"${safeWorld}" ไม่ใช่โฟลเดอร์`);
      }
      if (!fs.existsSync(path.join(targetWorldDir, 'level.dat'))) {
        throw new Error(
          `โฟลเดอร์ "${safeWorld}" ไม่ใช่โลก Minecraft (ไม่พบ level.dat)`,
        );
      }
    } else if (!createIfMissing) {
      throw new WorldNotFoundError(`ไม่พบโฟลเดอร์โลก "${safeWorld}"`);
    }

    await setServerProperty(serverDir, 'level-name', safeWorld);
    return {
      activeWorld: safeWorld,
      message: fs.existsSync(targetWorldDir)
        ? `สลับโลกหลักเป็น "${safeWorld}" แล้ว`
        : `ตั้งค่าโลกหลักเป็น "${safeWorld}" แล้ว (ระบบจะสร้างโลกใหม่เมื่อเปิดเซิร์ฟเวอร์)`,
    };
  }

  async uploadWorldZip(
    serverName: string,
    rawWorldName: string,
    uploaded: UploadedFileLike | null,
  ): Promise<{ worldName: string; message: string }> {
    const safeWorldName = this.assertValidWorldName(rawWorldName);
    const serverDir = this.assertServerExists(serverName);

    if (!uploaded) {
      throw new Error('กรุณาเลือกไฟล์โลก (.zip)');
    }
    if (uploaded.size > this.maxUploadBytes) {
      throw new WorldPayloadTooLargeError(
        `ไฟล์โลกมีขนาดใหญ่เกินกำหนด (สูงสุด ${Math.round(this.maxUploadBytes / (1024 * 1024))} MB)`,
      );
    }
    const rawFileName = String(uploaded.name || '').toLowerCase();
    if (rawFileName && !rawFileName.endsWith('.zip')) {
      throw new Error('อนุญาตเฉพาะไฟล์ .zip สำหรับนำเข้าโลก');
    }

    const destWorldDir = this.serverPaths.resolveServerFile(
      serverName,
      safeWorldName,
    );
    if (fs.existsSync(destWorldDir)) {
      throw new WorldConflictError(
        `มีโฟลเดอร์โลกชื่อ "${safeWorldName}" อยู่แล้ว กรุณาใช้ชื่ออื่น`,
      );
    }

    const tempRoot = path.join(
      serverDir,
      `.tmp-world-upload-${Date.now()}-${crypto.randomUUID()}`,
    );
    const tempZipPath = path.join(tempRoot, 'upload.zip');
    const extractDir = path.join(tempRoot, 'extracted');

    try {
      await fsp.mkdir(extractDir, { recursive: true });
      const buffer = Buffer.from(await uploaded.arrayBuffer());
      await fsp.writeFile(tempZipPath, buffer);

      await safeUnzip(tempZipPath, extractDir, {
        serverPaths: this.serverPaths,
      });

      let worldSourceDir: string | null = null;
      if (fs.existsSync(path.join(extractDir, 'level.dat'))) {
        worldSourceDir = extractDir;
      } else {
        const subEntries = await fsp.readdir(extractDir, { withFileTypes: true });
        const matchingDirs: string[] = [];
        for (const sub of subEntries) {
          if (!sub.isDirectory() || sub.name === '__MACOSX') continue;
          const candidate = path.join(extractDir, sub.name);
          if (fs.existsSync(path.join(candidate, 'level.dat'))) {
            matchingDirs.push(candidate);
          }
        }
        if (matchingDirs.length === 1) {
          worldSourceDir = matchingDirs[0];
        }
      }

      if (!worldSourceDir) {
        throw new Error(
          'ไฟล์ ZIP ไม่ใช่โลก Minecraft ที่ถูกต้อง (ไม่พบ level.dat ที่ root หรือซ้อน 1 ชั้น)',
        );
      }

      await moveDirectory(worldSourceDir, destWorldDir);
      return {
        worldName: safeWorldName,
        message: `นำเข้าโลก "${safeWorldName}" สำเร็จ`,
      };
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  async resetDimension(
    serverName: string,
    rawDimension: string,
  ): Promise<DimensionResetResult> {
    const dimension = String(rawDimension || '').trim().toLowerCase();
    if (dimension !== 'nether' && dimension !== 'end') {
      throw new Error('มิติที่ต้องการรีเซ็ตต้องเป็น nether หรือ end เท่านั้น');
    }

    await this.ensureServerOffline(serverName);
    const activeWorld = await this.getActiveWorldName(serverName);

    // Mandatory safety backup BEFORE any deletion; abort if backup fails
    const backup = await this.backupService.createBackup(serverName);

    const candidateRelPaths =
      dimension === 'nether'
        ? [`${activeWorld}_nether`, path.join(activeWorld, 'DIM-1')]
        : [`${activeWorld}_the_end`, path.join(activeWorld, 'DIM1')];

    const deletedPaths: string[] = [];
    for (const relPath of candidateRelPaths) {
      const fullPath = this.serverPaths.resolveServerFile(serverName, relPath);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        await fsOpWithRetry(() =>
          fsp.rm(fullPath, { recursive: true, force: true }),
        );
        deletedPaths.push(relPath.replace(/\\/g, '/'));
      }
    }

    const dimLabel = dimension === 'nether' ? 'Nether' : 'The End';
    const message =
      deletedPaths.length > 0
        ? `สำรองโลก (${backup.fileName}) และรีเซ็ตมิติ ${dimLabel} เรียบร้อยแล้ว`
        : `สำรองโลก (${backup.fileName}) แล้ว (ยังไม่มีโฟลเดอร์มิติ ${dimLabel} เดิมให้ลบ)`;

    return {
      dimension,
      backupFile: backup.fileName,
      deletedPaths,
      message,
    };
  }
}
