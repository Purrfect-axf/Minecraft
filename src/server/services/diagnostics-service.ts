import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CrashDiagnosis,
  CrashPatternCategory,
  CrashReportSummary,
  CrashSuspectMatch,
  EntityCleanupTarget,
  EntityCountsReport,
  PerformanceRecommendation,
  PerformanceReport,
  PropertyCategory,
  PropertyControlType,
  ServerPropertyFieldMeta,
} from '../../shared/types.ts';
import { fsOpWithRetry } from '../lib/fs-utils.ts';
import { readJvmConfig } from '../lib/jvm-flags.ts';
import { stripMcAndAnsi } from '../lib/mc-inventory.ts';
import { readPropertiesFile, updatePropertiesFile } from '../lib/properties.ts';
import { PathValidationError, type ServerPaths } from '../lib/server-paths.ts';
import type { ProcessManager } from './process-manager.ts';
import type { RconService } from './rcon-service.ts';
import type { TelemetryService } from './telemetry-service.ts';

interface PropertyCatalogDef {
  key: string;
  labelTh: string;
  descriptionTh: string;
  category: Exclude<PropertyCategory, 'custom'>;
  type: PropertyControlType;
  defaultValue: string;
  options?: string[];
  min?: number;
  max?: number;
  masked?: boolean;
  locked?: boolean;
  risky?: boolean;
}

export const SENSITIVE_PROPERTY_KEYS = new Set([
  'rcon.password',
  'rcon.port',
  'enable-rcon',
]);

export const RISKY_PROPERTY_KEYS = new Set([
  'online-mode',
  'server-port',
  'level-name',
]);

export const SAFE_HOSTILE_ENTITY_TYPES = [
  'minecraft:zombie',
  'minecraft:skeleton',
  'minecraft:creeper',
  'minecraft:spider',
  'minecraft:drowned',
  'minecraft:husk',
  'minecraft:stray',
  'minecraft:phantom',
  'minecraft:slime',
  'minecraft:witch',
] as const;

export const SERVER_PROPERTIES_CATALOG: ReadonlyArray<PropertyCatalogDef> = [
  // 1. Gameplay (12)
  { key: 'gamemode', labelTh: 'โหมดเกมเริ่มต้น', descriptionTh: 'โหมดเกมสำหรับผู้เล่นใหม่ (survival, creative, adventure, spectator)', category: 'gameplay', type: 'enum', defaultValue: 'survival', options: ['survival', 'creative', 'adventure', 'spectator'] },
  { key: 'difficulty', labelTh: 'ความยากของเกม', descriptionTh: 'ระดับความยาก (peaceful, easy, normal, hard)', category: 'gameplay', type: 'enum', defaultValue: 'normal', options: ['peaceful', 'easy', 'normal', 'hard'] },
  { key: 'hardcore', labelTh: 'โหมด Hardcore', descriptionTh: 'ผู้เล่นตายแล้วติด Spectator ถาวร', category: 'gameplay', type: 'boolean', defaultValue: 'false' },
  { key: 'pvp', labelTh: 'ต่อสู้ระหว่างผู้เล่น (PvP)', descriptionTh: 'อนุญาตให้ผู้เล่นโจมตีกันได้', category: 'gameplay', type: 'boolean', defaultValue: 'true' },
  { key: 'allow-flight', labelTh: 'อนุญาตให้บิน (Allow Flight)', descriptionTh: 'กันเตะผู้เล่นเมื่อใช้ม็อดบิน/Elytra ค้างกลางอากาศ', category: 'gameplay', type: 'boolean', defaultValue: 'false' },
  { key: 'force-gamemode', labelTh: 'บังคับโหมดเกมเมื่อล็อกอิน', descriptionTh: 'รีเซ็ตโหมดผู้เล่นเป็นค่าเริ่มต้นทุกครั้งที่เข้าเซิร์ฟเวอร์', category: 'gameplay', type: 'boolean', defaultValue: 'false' },
  { key: 'spawn-protection', labelTh: 'ระยะป้องกันจุดเกิด', descriptionTh: 'รัศมีบล็อกรอบ Spawn ที่ผู้เล่นทั่วไปแก้ไม่ได้ (0–1024)', category: 'gameplay', type: 'number', defaultValue: '16', min: 0, max: 1024 },
  { key: 'spawn-animals', labelTh: 'เกิดสัตว์ทั่วไป', descriptionTh: 'เปิดให้สัตว์เป็นมิตรเกิดตามธรรมชาติ', category: 'gameplay', type: 'boolean', defaultValue: 'true' },
  { key: 'spawn-monsters', labelTh: 'เกิดมอนสเตอร์', descriptionTh: 'เปิดให้มอนสเตอร์ดุร้ายเกิดตามธรรมชาติ', category: 'gameplay', type: 'boolean', defaultValue: 'true' },
  { key: 'spawn-npcs', labelTh: 'เกิด Villager (NPC)', descriptionTh: 'เปิดให้ชาวบ้านเกิดในหมู่บ้าน', category: 'gameplay', type: 'boolean', defaultValue: 'true' },
  { key: 'allow-nether', labelTh: 'เปิดใช้มิตินรก (Nether)', descriptionTh: 'อนุญาตให้เข้าประตู Nether', category: 'gameplay', type: 'boolean', defaultValue: 'true' },
  { key: 'enable-command-block', labelTh: 'เปิดใช้ Command Block', descriptionTh: 'อนุญาตให้ Command Block ทำงานในโลก', category: 'gameplay', type: 'boolean', defaultValue: 'false' },

  // 2. World & Performance (10)
  { key: 'view-distance', labelTh: 'ระยะมองเห็น (View Distance)', descriptionTh: 'จำนวน Chunk รอบตัวผู้เล่นที่ส่งให้ลูกข่าย (แนะนำ 6–10)', category: 'world_perf', type: 'number', defaultValue: '10', min: 2, max: 32 },
  { key: 'simulation-distance', labelTh: 'ระยะประมวลผล (Simulation)', descriptionTh: 'รัศมี Chunk ที่อัปเดตม็อบ/เรดสโตน/พืช (แนะนำ 4–8)', category: 'world_perf', type: 'number', defaultValue: '10', min: 2, max: 32 },
  { key: 'max-tick-time', labelTh: 'Watchdog Timeout (ms)', descriptionTh: 'เวลาสูงสุดต่อ 1 tick ก่อนปิดเซิร์ฟเวอร์อัตโนมัติ (-1 เพื่อปิด)', category: 'world_perf', type: 'number', defaultValue: '60000', min: -1, max: 600000 },
  { key: 'entity-broadcast-range-percentage', labelTh: 'ระยะส่งข้อมูล Entity (%)', descriptionTh: 'เปอร์เซ็นต์ระยะที่ผู้เล่นเห็น Entity รอบตัว (10–1000)', category: 'world_perf', type: 'number', defaultValue: '100', min: 10, max: 1000 },
  { key: 'network-compression-threshold', labelTh: 'เกณฑ์บีบอัดแพ็กเก็ต (Bytes)', descriptionTh: 'ค่าแนะนำ 256 (หรือ -1 เพื่อปิดการบีบอัด)', category: 'world_perf', type: 'number', defaultValue: '256', min: -1, max: 65536 },
  { key: 'sync-chunk-writes', labelTh: 'เขียน Chunk แบบ Synchronous', descriptionTh: 'ปิด (false) เพื่อลดค้างบนดิสก์ SSD ทั่วไป', category: 'world_perf', type: 'boolean', defaultValue: 'true' },
  { key: 'level-name', labelTh: 'ชื่อโฟลเดอร์โลกหลัก', descriptionTh: 'ชื่อโฟลเดอร์โลกที่โหลดตอนเปิดเซิร์ฟเวอร์ (a-z, 0-9, _, -)', category: 'world_perf', type: 'string', defaultValue: 'world', risky: true },
  { key: 'level-seed', labelTh: 'World Seed', descriptionTh: 'ค่า Seed สำหรับสร้างโลกใหม่ (เว้นว่างเพื่อสุ่ม)', category: 'world_perf', type: 'string', defaultValue: '' },
  { key: 'level-type', labelTh: 'ประเภทโลก (Level Type)', descriptionTh: 'เช่น minecraft:normal, flat, large_biomes, amplified', category: 'world_perf', type: 'string', defaultValue: 'minecraft:normal' },
  { key: 'max-world-size', labelTh: 'ขนาดขอบโลกสูงสุด', descriptionTh: 'รัศมีสูงสุดของ World Border (1–29999984)', category: 'world_perf', type: 'number', defaultValue: '29999984', min: 1, max: 29999984 },

  // 3. Players & Network (15)
  { key: 'max-players', labelTh: 'จำนวนผู้เล่นสูงสุด', descriptionTh: 'จำนวนผู้เล่นออนไลน์พร้อมกันสูงสุด (1–100000)', category: 'players_network', type: 'number', defaultValue: '20', min: 1, max: 100000 },
  { key: 'server-port', labelTh: 'พอร์ตเซิร์ฟเวอร์', descriptionTh: 'พอร์ต TCP/UDP หลัก (1024–65535)', category: 'players_network', type: 'number', defaultValue: '25565', min: 1024, max: 65535, risky: true },
  { key: 'online-mode', labelTh: 'ตรวจสอบไอดีแท้ (Online Mode)', descriptionTh: 'เตือน: ปิดแล้ว UUID/สกินเปลี่ยน และเสี่ยงถูกปลอมชื่อเข้า', category: 'players_network', type: 'boolean', defaultValue: 'true', risky: true },
  { key: 'white-list', labelTh: 'เปิดใช้ Whitelist', descriptionTh: 'อนุญาตเฉพาะผู้เล่นที่มีรายชื่อใน Whitelist', category: 'players_network', type: 'boolean', defaultValue: 'false' },
  { key: 'enforce-whitelist', labelTh: 'เตะผู้เล่นที่ไม่อยู่ใน Whitelist ทันที', descriptionTh: 'มีผลทันทีเมื่อสั่ง reload whitelist', category: 'players_network', type: 'boolean', defaultValue: 'false' },
  { key: 'enforce-secure-profile', labelTh: 'บังคับคีย์ลงนามแชต (Secure Profile)', descriptionTh: 'บังคับใช้ Public Key ของ Mojang สำหรับข้อความแชต', category: 'players_network', type: 'boolean', defaultValue: 'true' },
  { key: 'prevent-proxy-connections', labelTh: 'บล็อก VPN / Proxy จาก Mojang', descriptionTh: 'ปฏิเสธผู้เล่นที่ IP ต่างจาก session auth', category: 'players_network', type: 'boolean', defaultValue: 'false' },
  { key: 'player-idle-timeout', labelTh: 'เตะผู้เล่น AFK (นาที)', descriptionTh: 'จำนวนนาทีที่ยืนนิ่งก่อนถูกเตะ (0 = ปิด)', category: 'players_network', type: 'number', defaultValue: '0', min: 0, max: 10080 },
  { key: 'rate-limit', labelTh: 'จำกัดแพ็กเก็ตต่อวินาที (Rate Limit)', descriptionTh: '0 = ไม่จำกัด; ใช้ป้องกันยิง packet เกินขนาด', category: 'players_network', type: 'number', defaultValue: '0', min: 0, max: 10000 },
  { key: 'enable-status', labelTh: 'แสดงสถานะในหน้ารวมเซิร์ฟเวอร์', descriptionTh: 'ปิดเพื่อให้เซิร์ฟเวอร์ดูเหมือนออฟไลน์เมื่อ Ping', category: 'players_network', type: 'boolean', defaultValue: 'true' },
  { key: 'hide-online-players', labelTh: 'ซ่อนรายชื่อผู้เล่นออนไลน์เวลา Ping', descriptionTh: 'ไม่ส่งรายชื่อผู้เล่นตอบกลับเมื่อสแกนเซิร์ฟเวอร์', category: 'players_network', type: 'boolean', defaultValue: 'false' },
  { key: 'accepts-transfers', labelTh: 'รับการโอนผู้เล่นข้ามเซิร์ฟเวอร์', descriptionTh: 'รองรับคำสั่ง /transfer ของ MC 1.20.5+', category: 'players_network', type: 'boolean', defaultValue: 'false' },
  { key: 'enable-rcon', labelTh: 'เปิด RCON (ควบคุมจาก Panel)', descriptionTh: 'ปิดการแก้ไขเพื่อป้องกัน Panel ขาดการเชื่อมต่อ RCON', category: 'players_network', type: 'boolean', defaultValue: 'true', locked: true },
  { key: 'rcon.port', labelTh: 'พอร์ต RCON', descriptionTh: 'จัดการโดยระบบอัตโนมัติ (ล็อกเพื่อความปลอดภัย)', category: 'players_network', type: 'number', defaultValue: '25575', locked: true },
  { key: 'rcon.password', labelTh: 'รหัสผ่าน RCON', descriptionTh: 'ซ่อนค่าและปิดการแก้ไขผ่านหน้านี้เพื่อป้องกันข้อมูลรั่วไหล', category: 'players_network', type: 'string', defaultValue: '', masked: true, locked: true },

  // 4. Resource Pack & Other (7)
  { key: 'resource-pack', labelTh: 'URL ของ Resource Pack', descriptionTh: 'ลิงก์ดาวน์โหลดโดยตรง (http/https)', category: 'resource_other', type: 'string', defaultValue: '' },
  { key: 'resource-pack-sha1', labelTh: 'SHA-1 ของ Resource Pack', descriptionTh: 'Hash 40 ตัวอักษรเพื่อยืนยันความถูกต้องของไฟล์', category: 'resource_other', type: 'string', defaultValue: '' },
  { key: 'require-resource-pack', labelTh: 'บังคับโหลด Resource Pack', descriptionTh: 'เตะผู้เล่นที่ปฏิเสธการโหลด Resource Pack', category: 'resource_other', type: 'boolean', defaultValue: 'false' },
  { key: 'resource-pack-prompt', labelTh: 'ข้อความแจ้งเตือนก่อนโหลด Pack', descriptionTh: 'ข้อความที่แสดงบนหน้าจอถามผู้ใช้ก่อนโหลด', category: 'resource_other', type: 'string', defaultValue: '' },
  { key: 'motd', labelTh: 'ข้อความ MOTD', descriptionTh: 'ข้อความอธิบายเซิร์ฟเวอร์ในหน้า Server List', category: 'resource_other', type: 'string', defaultValue: 'A Minecraft Server' },
  { key: 'query.port', labelTh: 'พอร์ต GameSpy Query', descriptionTh: 'พอร์ต UDP สำหรับโปรโตคอล Query (1024–65535)', category: 'resource_other', type: 'number', defaultValue: '25565', min: 1024, max: 65535 },
  { key: 'enable-query', labelTh: 'เปิดโปรโตคอล Query', descriptionTh: 'อนุญาตให้เครื่องมือภายนอกดึงข้อมูลเซิร์ฟเวอร์แบบ Query', category: 'resource_other', type: 'boolean', defaultValue: 'false' },
];

const CATALOG_BY_KEY = new Map<string, PropertyCatalogDef>(
  SERVER_PROPERTIES_CATALOG.map((d) => [d.key, d]),
);

const STOP_WORDS = new Set([
  'minecraft',
  'java',
  'server',
  'fabric',
  'forge',
  'neoforge',
  'paper',
  'spigot',
  'bukkit',
  'purpur',
  'world',
  'entity',
  'player',
  'chunk',
  'event',
  'exception',
  'error',
  'unknown',
  'class',
  'loader',
  'client',
]);

export class DiagnosticsConflictError extends Error {
  public readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = 'DiagnosticsConflictError';
  }
}

export class DiagnosticsNotFoundError extends Error {
  public readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = 'DiagnosticsNotFoundError';
  }
}

async function readHeadTailCapped(
  filePath: string,
  maxBytes: number,
  tailOnly = false,
): Promise<{ text: string; sizeBytes: number; truncated: boolean }> {
  const stat = await fsp.stat(filePath);
  const sizeBytes = stat.size;
  if (sizeBytes === 0) {
    return { text: '', sizeBytes: 0, truncated: false };
  }

  if (sizeBytes <= maxBytes) {
    const text = await fsp.readFile(filePath, 'utf8');
    return { text, sizeBytes, truncated: false };
  }

  const fh = await fsp.open(filePath, 'r');
  try {
    if (tailOnly) {
      const start = Math.max(0, sizeBytes - maxBytes);
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await fh.read(buf, 0, maxBytes, start);
      return {
        text: buf.subarray(0, bytesRead).toString('utf8'),
        sizeBytes,
        truncated: true,
      };
    }

    const headSize = Math.floor(maxBytes * 0.75);
    const tailSize = maxBytes - headSize;
    const headBuf = Buffer.alloc(headSize);
    const tailBuf = Buffer.alloc(tailSize);
    const { bytesRead: headRead } = await fh.read(headBuf, 0, headSize, 0);
    const { bytesRead: tailRead } = await fh.read(
      tailBuf,
      0,
      tailSize,
      Math.max(headSize, sizeBytes - tailSize),
    );
    return {
      text:
        headBuf.subarray(0, headRead).toString('utf8') +
        '\n...[truncated]...\n' +
        tailBuf.subarray(0, tailRead).toString('utf8'),
      sizeBytes,
      truncated: true,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Finds an indented scalar value in simple YAML configs without losing comment safety.
 */
export function readYamlScalar(
  yamlContent: string,
  keyPaths: ReadonlyArray<ReadonlyArray<string>>,
): string | null {
  if (!yamlContent) return null;
  const lines = yamlContent.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const targetPath of keyPaths) {
    const stack: Array<{ indent: number; key: string }> = [];
    for (const rawLine of lines) {
      const strippedComment = rawLine.replace(/#.*$/, '');
      if (!strippedComment.trim()) continue;

      const indentMatch = strippedComment.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;
      const kvMatch = strippedComment.trim().match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (!kvMatch) continue;

      const key = kvMatch[1];
      const valRaw = kvMatch[2].trim();

      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }

      const fullPath = [...stack.map((s) => s.key), key];
      const matchesTarget =
        fullPath.length >= targetPath.length &&
        targetPath.every(
          (seg, i) => fullPath[fullPath.length - targetPath.length + i] === seg,
        );

      if (matchesTarget && valRaw && !valRaw.startsWith('{') && !valRaw.startsWith('[')) {
        return valRaw.replace(/^['"]|['"]$/g, '').trim();
      }

      if (!valRaw) {
        stack.push({ indent, key });
      }
    }
  }
  return null;
}

/**
 * Updates a scalar value at a YAML key path line-safely, preserving all comments and formatting.
 */
export function updateYamlScalarPreservingComments(
  yamlContent: string,
  keyPaths: ReadonlyArray<ReadonlyArray<string>>,
  nextValue: string,
): { updated: string; changed: boolean } {
  const eol = yamlContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = yamlContent.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const targetPath of keyPaths) {
    const stack: Array<{ indent: number; key: string }> = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const rawLine = lines[idx];
      const commentIdx = rawLine.indexOf('#');
      const codePart = commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
      const commentPart = commentIdx >= 0 ? rawLine.slice(commentIdx) : '';

      if (!codePart.trim()) continue;
      const indentMatch = codePart.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;
      const kvMatch = codePart.match(/^(\s*[A-Za-z0-9_.-]+\s*:\s*)(\S*?)(\s*)$/);
      if (!kvMatch) continue;

      const key = codePart.trim().split(':')[0].trim();
      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }

      const fullPath = [...stack.map((s) => s.key), key];
      const matchesTarget =
        fullPath.length >= targetPath.length &&
        targetPath.every(
          (seg, i) => fullPath[fullPath.length - targetPath.length + i] === seg,
        );

      const valToken = kvMatch[2];
      if (matchesTarget && valToken) {
        lines[idx] = `${kvMatch[1]}${nextValue}${kvMatch[3]}${commentPart}`;
        return { updated: lines.join(eol), changed: true };
      }

      if (!valToken) {
        stack.push({ indent, key });
      }
    }
  }

  return { updated: yamlContent, changed: false };
}

export class DiagnosticsService {
  private readonly serverPaths: ServerPaths;
  private readonly processManager: ProcessManager;
  private readonly rconService: RconService;
  private readonly telemetryService: TelemetryService;

  constructor({
    serverPaths,
    processManager,
    rconService,
    telemetryService,
  }: {
    serverPaths: ServerPaths;
    processManager: ProcessManager;
    rconService: RconService;
    telemetryService: TelemetryService;
  }) {
    this.serverPaths = serverPaths;
    this.processManager = processManager;
    this.rconService = rconService;
    this.telemetryService = telemetryService;
  }

  private assertServerExists(serverName: string): string {
    const dir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(dir)) {
      throw new DiagnosticsNotFoundError('ไม่พบเซิร์ฟเวอร์');
    }
    return dir;
  }

  async getFullProperties(serverName: string): Promise<{
    serverName: string;
    online: boolean;
    fields: ServerPropertyFieldMeta[];
  }> {
    const serverDir = this.assertServerExists(serverName);
    const props = await readPropertiesFile(
      path.join(serverDir, 'server.properties'),
    );
    const status = await this.processManager.getStatus(serverName);

    const fields: ServerPropertyFieldMeta[] = [];
    for (const def of SERVER_PROPERTIES_CATALOG) {
      const hasValue = Object.prototype.hasOwnProperty.call(props, def.key);
      let value = hasValue ? props[def.key] : def.defaultValue;
      if (def.masked) {
        value = value ? '••••••••' : '';
      }
      fields.push({
        key: def.key,
        labelTh: def.labelTh,
        descriptionTh: def.descriptionTh,
        category: def.category,
        type: def.type,
        value,
        defaultValue: def.defaultValue,
        options: def.options,
        min: def.min,
        max: def.max,
        masked: def.masked,
        locked: def.locked,
        risky: def.risky,
        custom: false,
      });
    }

    for (const [key, value] of Object.entries(props)) {
      if (CATALOG_BY_KEY.has(key)) continue;
      const inferredBoolean = value === 'true' || value === 'false';
      fields.push({
        key,
        labelTh: key,
        descriptionTh: 'คีย์เพิ่มเติมจากไฟล์ server.properties',
        category: 'custom',
        type: inferredBoolean ? 'boolean' : 'string',
        value,
        custom: true,
      });
    }

    return {
      serverName,
      online: status.isRunning,
      fields,
    };
  }

  async updateFullProperties(
    serverName: string,
    rawUpdates: Record<string, unknown>,
  ): Promise<{
    updatedKeys: string[];
    safeAuditValues: Record<string, string>;
    backupFile: string | null;
  }> {
    const serverDir = this.assertServerExists(serverName);
    if (
      !rawUpdates ||
      typeof rawUpdates !== 'object' ||
      Array.isArray(rawUpdates) ||
      Object.keys(rawUpdates).length === 0
    ) {
      throw new Error('กรุณาระบุค่าที่ต้องการแก้ไขใน server.properties');
    }

    const validatedUpdates: Record<string, string> = {};
    for (const [rawKey, rawVal] of Object.entries(rawUpdates)) {
      const key = String(rawKey || '').trim();
      if (!/^[a-zA-Z0-9._-]{1,80}$/.test(key)) {
        throw new Error(`ชื่อคีย์ "${key}" ไม่ถูกต้อง`);
      }
      if (SENSITIVE_PROPERTY_KEYS.has(key)) {
        throw new Error(
          'ไม่อนุญาตให้แก้ไข rcon.password, rcon.port หรือ enable-rcon ผ่านหน้านี้',
        );
      }
      if (
        rawVal === undefined ||
        rawVal === null ||
        typeof rawVal === 'object'
      ) {
        throw new Error(`ค่าของ "${key}" ไม่ถูกต้อง`);
      }

      const strRaw = String(rawVal);
      if (/[\r\n\0]/.test(strRaw)) {
        throw new Error(`ค่าของ "${key}" ต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ null byte`);
      }
      const trimmed = strRaw.trim();
      const def = CATALOG_BY_KEY.get(key);

      if (def) {
        if (def.type === 'boolean') {
          const lower = trimmed.toLowerCase();
          if (lower !== 'true' && lower !== 'false') {
            throw new Error(`ค่า "${key}" ต้องเป็น true หรือ false`);
          }
          validatedUpdates[key] = lower;
          continue;
        }

        if (def.type === 'enum' && def.options) {
          const lower = trimmed.toLowerCase();
          if (!def.options.includes(lower)) {
            throw new Error(
              `ค่า "${key}" ต้องเป็นหนึ่งใน (${def.options.join(', ')})`,
            );
          }
          validatedUpdates[key] = lower;
          continue;
        }

        if (def.type === 'number') {
          if (!/^-?\d+$/.test(trimmed)) {
            throw new Error(`ค่า "${key}" ไม่ถูกต้อง กรุณากรอกตัวเลขจำนวนเต็ม`);
          }
          const num = Number.parseInt(trimmed, 10);
          const min = def.min ?? -2147483648;
          const max = def.max ?? 2147483647;
          if (!Number.isInteger(num) || num < min || num > max) {
            throw new Error(
              `ค่า "${key}" ไม่ถูกต้อง กรุณากรอกให้อยู่ในช่วง ${min}–${max}`,
            );
          }
          validatedUpdates[key] = String(num);
          continue;
        }
      }

      if (key === 'level-name') {
        if (!/^[a-zA-Z0-9_-]{1,40}$/.test(trimmed)) {
          throw new Error(
            'ค่า "level-name" ต้องใช้ภาษาอังกฤษ ตัวเลข - หรือ _ (1–40 ตัวอักษร)',
          );
        }
      }

      if (key === 'resource-pack' && trimmed.length > 0) {
        let parsedUrl: URL | null = null;
        try {
          parsedUrl = new URL(trimmed);
        } catch {
          parsedUrl = null;
        }
        if (
          !parsedUrl ||
          (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:')
        ) {
          throw new Error('ค่า "resource-pack" ต้องเป็น URL ที่ขึ้นต้นด้วย http:// หรือ https://');
        }
      }

      if (trimmed.length > 512) {
        throw new Error(`ค่าของ "${key}" ยาวเกิน 512 ตัวอักษร`);
      }

      validatedUpdates[key] = trimmed;
    }

    const propPath = path.join(serverDir, 'server.properties');
    let backupFile: string | null = null;
    if (fs.existsSync(propPath)) {
      const bakPath = path.join(serverDir, 'server.properties.bak');
      await fsOpWithRetry(() => fsp.copyFile(propPath, bakPath));
      backupFile = 'server.properties.bak';
    }

    await updatePropertiesFile(propPath, validatedUpdates);
    return {
      updatedKeys: Object.keys(validatedUpdates),
      safeAuditValues: validatedUpdates,
      backupFile,
    };
  }

  private async listJarEntries(
    serverDir: string,
    folder: 'mods' | 'plugins',
  ): Promise<Array<{ folder: 'mods' | 'plugins'; fileName: string; enabled: boolean }>> {
    const dir = path.join(serverDir, folder);
    if (!fs.existsSync(dir)) return [];
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    const out: Array<{ folder: 'mods' | 'plugins'; fileName: string; enabled: boolean }> = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const lower = e.name.toLowerCase();
      if (lower.endsWith('.jar') || lower.endsWith('.jar.disabled')) {
        out.push({
          folder,
          fileName: e.name,
          enabled: !lower.endsWith('.jar.disabled'),
        });
      }
    }
    return out;
  }

  private matchSuspectJars(
    tokens: string[],
    jars: Array<{ folder: 'mods' | 'plugins'; fileName: string; enabled: boolean }>,
  ): CrashSuspectMatch[] {
    const out: CrashSuspectMatch[] = [];
    const seenKeys = new Set<string>();

    for (const rawToken of tokens) {
      const token = rawToken.trim();
      if (!token) continue;
      const cleanToken = token.toLowerCase().replace(/\.jar(\.disabled)?$/, '');
      if (cleanToken.length < 3 || STOP_WORDS.has(cleanToken)) continue;

      const matched = jars.find((j) => {
        const jLower = j.fileName.toLowerCase();
        return jLower === token.toLowerCase() || jLower.includes(cleanToken);
      });

      const key = matched
        ? `${matched.folder}:${matched.fileName}`
        : `name:${cleanToken}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      if (matched) {
        out.push({
          name: token,
          folder: matched.folder,
          fileName: matched.fileName,
          enabled: matched.enabled,
        });
      } else {
        out.push({ name: token });
      }
    }

    return out;
  }

  private detectPatternsInText(
    sourceFile: string,
    sourceKind: 'crash_report' | 'latest_log',
    modifiedAt: string,
    sizeBytes: number,
    text: string,
    jars: Array<{ folder: 'mods' | 'plugins'; fileName: string; enabled: boolean }>,
  ): CrashDiagnosis[] {
    const findings: CrashDiagnosis[] = [];
    const addOnce = (
      category: CrashPatternCategory,
      severity: 'critical' | 'high' | 'medium',
      titleTh: string,
      summaryTh: string,
      suggestionTh: string,
      evidenceLine?: string,
      suspectTokens: string[] = [],
      coordinates: { x: number; y: number; z: number } | null = null,
    ) => {
      if (findings.some((f) => f.category === category)) return;
      findings.push({
        id: `${sourceFile}:${category}`,
        sourceFile,
        sourceKind,
        modifiedAt,
        sizeBytes,
        category,
        severity,
        titleTh,
        summaryTh,
        suggestionTh,
        evidenceLine: evidenceLine?.slice(0, 220),
        coordinates,
        suspects: this.matchSuspectJars(suspectTokens, jars),
      });
    };

    // 1. Out of Memory
    const oomMatch = text.match(
      /java\.lang\.OutOfMemoryError(?::\s*([^\r\n]+))?/i,
    );
    if (oomMatch) {
      addOnce(
        'oom',
        'critical',
        'หน่วยความจำไม่เพียงพอ (Out of Memory)',
        `พบข้อผิดพลาด OutOfMemoryError (${(oomMatch[1] || 'Java heap space').trim()})`,
        'แนะนำให้เพิ่ม RAM ในแท็บย่อย "ตั้งค่าหลัก & JVM" หรือเปลี่ยนเป็น Aikar\'s / Modded Flags',
        oomMatch[0],
      );
    }

    // 2. Wrong Java Version
    const javaMatch = text.match(
      /(?:UnsupportedClassVersionError[^\r\n]*|class file version (\d+(?:\.\d+)?)|compiled by a more recent version of the Java Runtime[^\r\n]*)/i,
    );
    if (javaMatch) {
      const verNum = javaMatch[1] ? Number.parseInt(javaMatch[1], 10) : null;
      const neededJava =
        verNum && verNum >= 52 ? `Java ${verNum - 44}+` : 'Java เวอร์ชันใหม่กว่าเดิม (เช่น Java 21+)';
      addOnce(
        'java_version',
        'critical',
        'เวอร์ชัน Java ไม่รองรับ (Unsupported Class Version)',
        `ไบนารีของเซิร์ฟเวอร์หรือม็อดต้องใช้ ${neededJava} แต่เครื่องใช้ Java เวอร์ชันเก่ากว่า`,
        `ติดตั้งหรือชี้ PATH ไปยัง ${neededJava} แล้วเปิดเซิร์ฟเวอร์ใหม่อีกครั้ง`,
        javaMatch[0],
      );
    }

    // 3. Client-Only Mod on Dedicated Server
    const clientMatch = text.match(
      /(?:NoClassDefFoundError:\s*(?:net\/minecraft\/client\/[^\s\r\n]+|com\/mojang\/blaze3d\/[^\s\r\n]+|net\.minecraft\.client[^\s\r\n]*)|[^\r\n]*Invalid dist(?:ribution)?[^\r\n]*(?:DEDICATED_SERVER|client)[^\r\n]*|[^\r\n]*EnvType\.CLIENT[^\r\n]*|[^\r\n]*Cannot load module [^\r\n]* environment type SERVER[^\r\n]*)/i,
    );
    if (clientMatch) {
      const tokens: string[] = [];
      for (const m of text.matchAll(/Mod ID:\s*'([a-zA-Z0-9._-]+)'/g)) {
        tokens.push(m[1]);
      }
      for (const m of text.matchAll(/([A-Za-z0-9._-]+\.jar)/g)) {
        if (!tokens.includes(m[1])) tokens.push(m[1]);
      }
      addOnce(
        'client_mod',
        'critical',
        'พบม็อดฝั่ง Client บน Server (Client-Only Mod)',
        'มีม็อดที่เรียกใช้คลาสกราฟิก/Client ซึ่งทำงานบนเซิร์ฟเวอร์ไม่ได้',
        'ปิดใช้งานม็อดฝั่ง Client ที่พบในรายการด้านล่าง (.jar.disabled) แล้วรีสตาร์ทเซิร์ฟเวอร์',
        clientMatch[0],
        tokens,
      );
    }

    // 4. Missing Dependency / Mod Conflict
    const depMatch = text.match(
      /(?:ModResolutionException[^\r\n]*|MissingOrUnsupportedMandatoryDependencies[^\r\n]*|Incompatible mods? found!?[^\r\n]*|Mod '([a-z0-9_-]+)' requires [^\r\n]*|Requires mod '([a-z0-9_-]+)'[^\r\n]*)/i,
    );
    if (depMatch) {
      const tokens: string[] = [];
      if (depMatch[1]) tokens.push(depMatch[1]);
      if (depMatch[2]) tokens.push(depMatch[2]);
      for (const m of text.matchAll(/Mod ['"]([a-z0-9_-]+)['"]/gi)) {
        tokens.push(m[1]);
      }
      for (const m of text.matchAll(/([A-Za-z0-9._-]+\.jar)/g)) {
        tokens.push(m[1]);
      }
      addOnce(
        'missing_dep',
        'critical',
        'ม็อดขาด Dependency หรือเวอร์ชันขัดแย้งกัน',
        'พบปัญหาความเข้ากันได้ของม็อดหรือขาดม็อดเสริมที่จำเป็นต้องใช้ร่วมกัน',
        'ตรวจสอบรายการ Dependency ที่ขาดหรือปิดม็อดที่ขัดแย้งกันในหน้าเนื้อหา & ม็อด',
        depMatch[0],
        tokens,
      );
    }

    // 5. Ticking Entity / Watchdog Hang
    const tickMatch = text.match(
      /(?:ServerHangWatchdog[^\r\n]*|A single server tick took [^\r\n]+|Ticking entity[^\r\n]*|Ticking block entity[^\r\n]*)/i,
    );
    if (tickMatch) {
      const coordMatch = text.match(
        /(?:Block location|Exact location|Location):\s*(?:World:\s*\(|)?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i,
      );
      const coordinates = coordMatch
        ? {
            x: Math.round(Number(coordMatch[1])),
            y: Math.round(Number(coordMatch[2])),
            z: Math.round(Number(coordMatch[3])),
          }
        : null;
      const entityMatch = text.match(/(?:Entity Type|Name):\s*([^\r\n(]+)/i);
      const entityText = entityMatch ? entityMatch[1].trim() : '';
      addOnce(
        'ticking_entity',
        'high',
        'เกิด Ticking Entity / Watchdog Crash',
        entityText
          ? `Entity หรือบล็อก "${entityText}" ใช้เวลาประมวลผลเกินกำหนด`
          : 'เซิร์ฟเวอร์ค้างใน 1 tick เกินค่า Watchdog Timeout',
        coordinates
          ? `ตรวจสอบบริเวณพิกัด X=${coordinates.x}, Y=${coordinates.y}, Z=${coordinates.z} หรือเพิ่ม max-tick-time / เคลียร์ Entity`
          : 'แนะนำเพิ่ม max-tick-time หรือใช้เครื่องมือ Live Lag Inspector เคลียร์ Entity ที่ค้าง',
        tickMatch[0],
        [],
        coordinates,
      );
    }

    // 6. Plugin Error
    const pluginMatch = text.match(
      /(?:Could not pass event [^\r\n]+ to ([A-Za-z0-9_.-]+)|Error occurred while enabling ([A-Za-z0-9_.-]+)|Plugin ([A-Za-z0-9_.-]+) v[^\r\n]+ generated an exception)/i,
    );
    if (pluginMatch) {
      const pluginName = (
        pluginMatch[1] ||
        pluginMatch[2] ||
        pluginMatch[3] ||
        ''
      ).trim();
      addOnce(
        'plugin_error',
        'high',
        `ปลั๊กอินเกิดข้อผิดพลาด${pluginName ? ` (${pluginName})` : ''}`,
        `พบ Exception จากปลั๊กอิน "${pluginName || 'ไม่ทราบชื่อ'}"`,
        'อัปเดตปลั๊กอินให้ตรงเวอร์ชันเซิร์ฟเวอร์ หรือปิดใช้งานปลั๊กอินชั่วคราว',
        pluginMatch[0],
        pluginName ? [pluginName] : [],
      );
    }

    // 7. World Lock / Corrupt Chunk
    const lockMatch = text.match(
      /(?:Failed to check session lock[^\r\n]*|session\.lock[^\r\n]*already locked[^\r\n]*|Corrupt(?:ed)? chunk[^\r\n]*|OversizedChunkException[^\r\n]*|Errors while loading chunk[^\r\n]*)/i,
    );
    if (lockMatch) {
      addOnce(
        'world_lock',
        'critical',
        'ไฟล์โลกถูกล็อกหรือ Chunk เสียหาย',
        'พบปัญหา session.lock ค้าง หรือมีข้อมูล Chunk ในโลกเสียหาย',
        'ตรวจให้แน่ใจว่าไม่มีเซิร์ฟเวอร์ซ้ำซ้อนเปิดอยู่ (Force Kill ถ้าค้าง) หรือกู้โลกจาก Backup ล่าสุด',
        lockMatch[0],
      );
    }

    return findings;
  }

  async analyzeCrashes(serverName: string): Promise<{
    serverName: string;
    diagnoses: CrashDiagnosis[];
    reports: CrashReportSummary[];
    hasLatestLog: boolean;
  }> {
    const serverDir = this.assertServerExists(serverName);
    const jars = [
      ...(await this.listJarEntries(serverDir, 'mods')),
      ...(await this.listJarEntries(serverDir, 'plugins')),
    ];

    const diagnoses: CrashDiagnosis[] = [];
    const reports: CrashReportSummary[] = [];

    const crashDir = path.join(serverDir, 'crash-reports');
    if (fs.existsSync(crashDir)) {
      const entries = await fsp.readdir(crashDir, { withFileTypes: true }).catch(() => []);
      const filesWithStat: Array<{ name: string; fullPath: string; mtimeMs: number; sizeBytes: number }> = [];
      for (const e of entries) {
        if (!e.isFile() || !e.name.toLowerCase().endsWith('.txt')) continue;
        const fullPath = this.serverPaths.resolveWithin(crashDir, e.name);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (stat) {
          filesWithStat.push({
            name: e.name,
            fullPath,
            mtimeMs: stat.mtimeMs,
            sizeBytes: stat.size,
          });
        }
      }

      filesWithStat.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const topFiles = filesWithStat.slice(0, 20);

      for (const f of topFiles) {
        const modIso = new Date(f.mtimeMs).toISOString();
        reports.push({
          fileName: f.name,
          modifiedAt: modIso,
          sizeBytes: f.sizeBytes,
        });
        const { text } = await readHeadTailCapped(f.fullPath, 128 * 1024, false);
        diagnoses.push(
          ...this.detectPatternsInText(
            f.name,
            'crash_report',
            modIso,
            f.sizeBytes,
            text,
            jars,
          ),
        );
      }
    }

    const latestLogPath = path.join(serverDir, 'logs', 'latest.log');
    const hasLatestLog = fs.existsSync(latestLogPath);
    if (hasLatestLog) {
      const stat = await fsp.stat(latestLogPath).catch(() => null);
      if (stat && stat.isFile()) {
        const modIso = stat.mtime.toISOString();
        const { text } = await readHeadTailCapped(
          latestLogPath,
          256 * 1024,
          true,
        );
        diagnoses.push(
          ...this.detectPatternsInText(
            'latest.log',
            'latest_log',
            modIso,
            stat.size,
            text,
            jars,
          ),
        );
      }
    }

    return {
      serverName,
      diagnoses,
      reports,
      hasLatestLog,
    };
  }

  async readCrashReportFile(
    serverName: string,
    rawFileName: string,
  ): Promise<{
    fileName: string;
    content: string;
    truncated: boolean;
    sizeBytes: number;
  }> {
    this.assertServerExists(serverName);
    const safeName = this.serverPaths.assertSafeEntryName(rawFileName);

    let fullPath: string;
    if (safeName === 'latest.log') {
      fullPath = this.serverPaths.resolveServerFile(
        serverName,
        path.join('logs', 'latest.log'),
      );
    } else {
      if (!safeName.toLowerCase().endsWith('.txt')) {
        throw new PathValidationError('ชื่อไฟล์ Crash Report ไม่ถูกต้อง');
      }
      fullPath = this.serverPaths.resolveServerFile(
        serverName,
        path.join('crash-reports', safeName),
      );
    }

    if (!fs.existsSync(fullPath)) {
      throw new DiagnosticsNotFoundError('ไม่พบไฟล์ Crash Report ที่ระบุ');
    }

    const { text, sizeBytes, truncated } = await readHeadTailCapped(
      fullPath,
      512 * 1024,
      safeName === 'latest.log',
    );
    return {
      fileName: safeName,
      content: text,
      truncated,
      sizeBytes,
    };
  }

  async getPerformanceReport(serverName: string): Promise<PerformanceReport> {
    const serverDir = this.assertServerExists(serverName);
    const cpuCores = os.cpus().length || 1;
    const jvm = await readJvmConfig(serverDir);
    const props = await readPropertiesFile(
      path.join(serverDir, 'server.properties'),
    );
    const status = await this.processManager.getStatus(serverName);
    const summary = this.telemetryService
      .getCachedSummaries()
      .find((s) => s.name === serverName);
    const latestTps = summary?.tps ?? null;

    let loader = '';
    try {
      const metaRaw = await fsp.readFile(
        path.join(serverDir, '.panel-meta.json'),
        'utf8',
      );
      const parsed = JSON.parse(metaRaw.replace(/^\uFEFF/, '')) as {
        loader?: string;
      };
      loader = String(parsed.loader || '').toLowerCase();
    } catch {
      loader = '';
    }
    const isModded =
      loader === 'forge' ||
      loader === 'neoforge' ||
      loader === 'fabric' ||
      loader === 'modpack';

    let score = 100;
    const recommendations: PerformanceRecommendation[] = [];

    const viewDist = Number.parseInt(props['view-distance'] || '10', 10);
    if (Number.isInteger(viewDist) && viewDist > 10) {
      score -= 15;
      recommendations.push({
        id: 'prop:view-distance',
        severity: 'high',
        file: 'server.properties',
        key: 'view-distance',
        currentValue: String(viewDist),
        recommendedValue: '8',
        reasonTh: `view-distance สูง (${viewDist}) ทำให้โหลด Chunk ต่อผู้เล่นมากเกินไป แนะนำลดเหลือ 8`,
        autoFixable: true,
      });
    }

    const simDist = Number.parseInt(props['simulation-distance'] || '10', 10);
    if (Number.isInteger(simDist) && simDist > 8) {
      score -= 15;
      recommendations.push({
        id: 'prop:simulation-distance',
        severity: 'high',
        file: 'server.properties',
        key: 'simulation-distance',
        currentValue: String(simDist),
        recommendedValue: '6',
        reasonTh: `simulation-distance สูง (${simDist}) เพิ่มภาระ Tick ของม็อบและเรดสโตน แนะนำลดเหลือ 6`,
        autoFixable: true,
      });
    }

    if (props['sync-chunk-writes'] === 'true') {
      score -= 10;
      recommendations.push({
        id: 'prop:sync-chunk-writes',
        severity: 'medium',
        file: 'server.properties',
        key: 'sync-chunk-writes',
        currentValue: 'true',
        recommendedValue: 'false',
        reasonTh: 'การเปิด sync-chunk-writes=true อาจทำให้ Server Tick สะดุดขณะเซฟ Chunk',
        autoFixable: true,
      });
    }

    const netThresholdRaw = props['network-compression-threshold'];
    if (netThresholdRaw !== undefined) {
      const thresh = Number.parseInt(netThresholdRaw, 10);
      if (Number.isInteger(thresh) && (thresh < 0 || thresh > 512)) {
        score -= 5;
        recommendations.push({
          id: 'prop:network-compression-threshold',
          severity: 'low',
          file: 'server.properties',
          key: 'network-compression-threshold',
          currentValue: netThresholdRaw,
          recommendedValue: '256',
          reasonTh: 'ค่าบีบอัดแพ็กเก็ตมาตรฐานที่ประหยัดทั้ง CPU และ Bandwidth คือ 256',
          autoFixable: true,
        });
      }
    }

    const maxTickRaw = props['max-tick-time'];
    if (isModded && maxTickRaw === '60000') {
      score -= 5;
      recommendations.push({
        id: 'prop:max-tick-time',
        severity: 'low',
        file: 'server.properties',
        key: 'max-tick-time',
        currentValue: '60000',
        recommendedValue: '120000',
        reasonTh: 'เซิร์ฟเวอร์ม็อดอาจมีจังหวะโหลด Chunk นานกว่า 60 วิ แนะนำเพิ่ม Watchdog เป็น 120000 ms',
        autoFixable: true,
      });
    }

    if (jvm.preset === 'standard') {
      score -= 12;
      recommendations.push({
        id: 'jvm:flags',
        severity: 'medium',
        file: jvm.targetFile,
        key: 'JVM Flags',
        currentValue: 'standard',
        recommendedValue: "Aikar's Flags",
        reasonTh: "ยังไม่ได้ใช้ Aikar's Flags เพื่อลดอาการค้างจาก Garbage Collection (ปรับได้ในแท็บตั้งค่าหลัก & JVM)",
        autoFixable: false,
      });
    }

    if (jvm.ramGb < 2) {
      score -= 15;
      recommendations.push({
        id: 'jvm:ram-low',
        severity: 'high',
        file: jvm.targetFile,
        key: 'RAM (-Xmx)',
        currentValue: `${jvm.ramGb} GB`,
        recommendedValue: '4 GB+',
        reasonTh: 'RAM ที่จัดสรรน้อยกว่า 2 GB เสี่ยง OutOfMemoryError เมื่อมีผู้เล่นหลายคน',
        autoFixable: false,
      });
    } else if (jvm.exceedsSafeThreshold) {
      score -= 15;
      recommendations.push({
        id: 'jvm:ram-high',
        severity: 'high',
        file: jvm.targetFile,
        key: 'RAM (-Xmx)',
        currentValue: `${jvm.ramGb} GB / ${jvm.hostTotalRamGb} GB`,
        recommendedValue: `<= ${jvm.safeMaxRamGb} GB`,
        reasonTh: `จัดสรร RAM เกิน 80% ของเครื่องจริง (${jvm.hostTotalRamGb} GB) อาจทำให้ OS สลับหน่วยความจำจนแลค`,
        autoFixable: false,
      });
    }

    // Optional spigot.yml check
    const spigotPath = path.join(serverDir, 'spigot.yml');
    if (fs.existsSync(spigotPath)) {
      const spigotText = await fsp.readFile(spigotPath, 'utf8').catch(() => '');
      const animalsRange = readYamlScalar(spigotText, [
        ['world-settings', 'default', 'entity-activation-range', 'animals'],
        ['entity-activation-range', 'animals'],
      ]);
      const animalsNum = animalsRange ? Number.parseInt(animalsRange, 10) : NaN;
      if (Number.isInteger(animalsNum) && animalsNum > 24) {
        score -= 8;
        recommendations.push({
          id: 'spigot:activation-animals',
          severity: 'medium',
          file: 'spigot.yml',
          key: 'entity-activation-range.animals',
          currentValue: String(animalsNum),
          recommendedValue: '16',
          reasonTh: `ระยะ AI สัตว์ใน spigot.yml (${animalsNum}) กว้างเกินความจำเป็น แนะนำลดเป็น 16`,
          autoFixable: true,
        });
      }

      const mergeItem = readYamlScalar(spigotText, [
        ['world-settings', 'default', 'merge-radius', 'item'],
        ['merge-radius', 'item'],
      ]);
      const mergeNum = mergeItem ? Number(mergeItem) : NaN;
      if (Number.isFinite(mergeNum) && mergeNum > 0 && mergeNum < 3.5) {
        score -= 5;
        recommendations.push({
          id: 'spigot:merge-item',
          severity: 'low',
          file: 'spigot.yml',
          key: 'merge-radius.item',
          currentValue: String(mergeNum),
          recommendedValue: '3.5',
          reasonTh: 'เพิ่มระยะรวมไอเทมตกพื้น (merge-radius.item) เป็น 3.5 เพื่อลดจำนวน Item Entity',
          autoFixable: true,
        });
      }
    }

    // Optional config/paper-world-defaults.yml check
    const paperPath = path.join(serverDir, 'config', 'paper-world-defaults.yml');
    if (fs.existsSync(paperPath)) {
      const paperText = await fsp.readFile(paperPath, 'utf8').catch(() => '');
      const autosaveChunks = readYamlScalar(paperText, [
        ['chunks', 'max-auto-save-chunks-per-tick'],
        ['max-auto-save-chunks-per-tick'],
      ]);
      const chunksNum = autosaveChunks ? Number.parseInt(autosaveChunks, 10) : NaN;
      if (Number.isInteger(chunksNum) && chunksNum > 12) {
        score -= 8;
        recommendations.push({
          id: 'paper:max-autosave',
          severity: 'medium',
          file: 'config/paper-world-defaults.yml',
          key: 'chunks.max-auto-save-chunks-per-tick',
          currentValue: String(chunksNum),
          recommendedValue: '6',
          reasonTh: `Paper เซฟมากถึง ${chunksNum} Chunks/tick แนะนำลดเหลือ 6 เพื่อลดกระตุกระหว่าง Autosave`,
          autoFixable: true,
        });
      }
    }

    if (latestTps !== null) {
      if (latestTps < 15) score -= 20;
      else if (latestTps < 18) score -= 10;
    }

    return {
      serverName,
      healthScore: Math.max(0, Math.min(100, score)),
      cpuCores,
      hostTotalRamGb: jvm.hostTotalRamGb,
      allocatedRamGb: jvm.ramGb,
      jvmPreset: jvm.preset,
      latestTps,
      online: status.isRunning,
      recommendations,
    };
  }

  async applyTuning(
    serverName: string,
    recommendationIds: string[],
  ): Promise<{
    appliedIds: string[];
    modifiedFiles: string[];
    backupFiles: string[];
  }> {
    const serverDir = this.assertServerExists(serverName);
    const report = await this.getPerformanceReport(serverName);
    const idSet = new Set(
      (recommendationIds || []).map((id) => String(id || '').trim()),
    );

    const selected = report.recommendations.filter(
      (r) => r.autoFixable && idSet.has(r.id),
    );
    if (selected.length === 0) {
      throw new Error('ไม่มีคำแนะนำแบบปรับจูนอัตโนมัติที่เลือกไว้');
    }

    const propUpdates: Record<string, string> = {};
    const appliedIds: string[] = [];
    const modifiedFiles = new Set<string>();
    const backupFiles = new Set<string>();

    for (const rec of selected) {
      if (rec.file === 'server.properties') {
        propUpdates[rec.key] = rec.recommendedValue;
        appliedIds.push(rec.id);
      }
    }

    if (Object.keys(propUpdates).length > 0) {
      const propPath = path.join(serverDir, 'server.properties');
      if (fs.existsSync(propPath)) {
        const bakPath = path.join(serverDir, 'server.properties.bak');
        await fsOpWithRetry(() => fsp.copyFile(propPath, bakPath));
        backupFiles.add('server.properties.bak');
      }
      await updatePropertiesFile(propPath, propUpdates);
      modifiedFiles.add('server.properties');
    }

    const spigotRecs = selected.filter((r) => r.file === 'spigot.yml');
    if (spigotRecs.length > 0) {
      const spigotPath = path.join(serverDir, 'spigot.yml');
      if (fs.existsSync(spigotPath)) {
        let content = await fsp.readFile(spigotPath, 'utf8');
        let anyChanged = false;
        for (const rec of spigotRecs) {
          const paths =
            rec.id === 'spigot:activation-animals'
              ? [
                  ['world-settings', 'default', 'entity-activation-range', 'animals'],
                  ['entity-activation-range', 'animals'],
                ]
              : [
                  ['world-settings', 'default', 'merge-radius', 'item'],
                  ['merge-radius', 'item'],
                ];
          const res = updateYamlScalarPreservingComments(
            content,
            paths,
            rec.recommendedValue,
          );
          if (res.changed) {
            content = res.updated;
            anyChanged = true;
            appliedIds.push(rec.id);
          }
        }
        if (anyChanged) {
          const bakPath = path.join(serverDir, 'spigot.yml.bak');
          await fsOpWithRetry(() => fsp.copyFile(spigotPath, bakPath));
          await fsp.writeFile(spigotPath, content, 'utf8');
          backupFiles.add('spigot.yml.bak');
          modifiedFiles.add('spigot.yml');
        }
      }
    }

    const paperRecs = selected.filter(
      (r) => r.file === 'config/paper-world-defaults.yml',
    );
    if (paperRecs.length > 0) {
      const paperPath = path.join(serverDir, 'config', 'paper-world-defaults.yml');
      if (fs.existsSync(paperPath)) {
        let content = await fsp.readFile(paperPath, 'utf8');
        let anyChanged = false;
        for (const rec of paperRecs) {
          const res = updateYamlScalarPreservingComments(
            content,
            [
              ['chunks', 'max-auto-save-chunks-per-tick'],
              ['max-auto-save-chunks-per-tick'],
            ],
            rec.recommendedValue,
          );
          if (res.changed) {
            content = res.updated;
            anyChanged = true;
            appliedIds.push(rec.id);
          }
        }
        if (anyChanged) {
          const bakPath = path.join(
            serverDir,
            'config',
            'paper-world-defaults.yml.bak',
          );
          await fsOpWithRetry(() => fsp.copyFile(paperPath, bakPath));
          await fsp.writeFile(paperPath, content, 'utf8');
          backupFiles.add('config/paper-world-defaults.yml.bak');
          modifiedFiles.add('config/paper-world-defaults.yml');
        }
      }
    }

    return {
      appliedIds,
      modifiedFiles: [...modifiedFiles],
      backupFiles: [...backupFiles],
    };
  }

  private parseExecuteCount(rawResponse: string): number {
    const clean = stripMcAndAnsi(rawResponse).trim();
    const match = clean.match(/Test passed,\s*count:\s*(\d+)/i);
    if (match) return Number.parseInt(match[1], 10) || 0;
    if (/Test passed/i.test(clean)) return 1;
    return 0;
  }

  async scanEntities(serverName: string): Promise<EntityCountsReport> {
    this.assertServerExists(serverName);
    const status = await this.processManager.getStatus(serverName);
    const scannedAt = new Date().toISOString();

    if (!status.isRunning) {
      return {
        online: false,
        items: null,
        xp_orbs: null,
        arrows: null,
        unnamed_hostiles: null,
        totalEntities: null,
        scannedAt,
      };
    }

    const totalEntities = this.parseExecuteCount(
      await this.rconService.sendCommand(serverName, 'execute if entity @e'),
    );
    const items = this.parseExecuteCount(
      await this.rconService.sendCommand(
        serverName,
        'execute if entity @e[type=minecraft:item]',
      ),
    );
    const xp_orbs = this.parseExecuteCount(
      await this.rconService.sendCommand(
        serverName,
        'execute if entity @e[type=minecraft:experience_orb]',
      ),
    );
    const arrows = this.parseExecuteCount(
      await this.rconService.sendCommand(
        serverName,
        'execute if entity @e[type=minecraft:arrow]',
      ),
    );

    let unnamed_hostiles = 0;
    for (const mobType of SAFE_HOSTILE_ENTITY_TYPES) {
      const resp = await this.rconService.sendCommand(
        serverName,
        `execute as @e[type=${mobType}] unless data entity @s CustomName if entity @s`,
      );
      unnamed_hostiles += this.parseExecuteCount(resp);
    }

    return {
      online: true,
      items,
      xp_orbs,
      arrows,
      unnamed_hostiles,
      totalEntities,
      scannedAt,
    };
  }

  async cleanupEntities(
    serverName: string,
    rawTarget: string,
  ): Promise<{
    target: EntityCleanupTarget;
    killedCount: number;
    message: string;
  }> {
    this.assertServerExists(serverName);
    const target = String(rawTarget || '').trim() as EntityCleanupTarget;
    if (
      target !== 'items' &&
      target !== 'xp_orbs' &&
      target !== 'arrows' &&
      target !== 'unnamed_hostiles'
    ) {
      throw new Error(
        'ประเภท Entity ที่ต้องการเคลียร์ไม่ถูกต้อง (รองรับ items, xp_orbs, arrows, unnamed_hostiles)',
      );
    }

    const status = await this.processManager.getStatus(serverName);
    if (!status.isRunning) {
      throw new DiagnosticsConflictError(
        'เซิร์ฟเวอร์ปิดอยู่ กรุณาเปิดเซิร์ฟเวอร์ก่อนเคลียร์ Entity',
      );
    }

    const parseKilled = (resp: string): number => {
      const clean = stripMcAndAnsi(resp).trim();
      if (!clean) return 0;
      const numMatch = clean.match(/Killed\s+(\d+)\s+entit/i);
      if (numMatch) return Number.parseInt(numMatch[1], 10) || 0;
      const singleMatches = clean.match(/Killed\s+/gi);
      return singleMatches ? singleMatches.length : 0;
    };

    let killedCount = 0;
    if (target === 'items') {
      killedCount = parseKilled(
        await this.rconService.sendCommand(
          serverName,
          'kill @e[type=minecraft:item]',
        ),
      );
    } else if (target === 'xp_orbs') {
      killedCount = parseKilled(
        await this.rconService.sendCommand(
          serverName,
          'kill @e[type=minecraft:experience_orb]',
        ),
      );
    } else if (target === 'arrows') {
      killedCount = parseKilled(
        await this.rconService.sendCommand(
          serverName,
          'kill @e[type=minecraft:arrow]',
        ),
      );
    } else {
      // Strictly kill ONLY allowlisted unnamed hostile mobs (never Villagers/Pets/Bosses/named mobs)
      for (const mobType of SAFE_HOSTILE_ENTITY_TYPES) {
        const resp = await this.rconService.sendCommand(
          serverName,
          `execute as @e[type=${mobType}] unless data entity @s CustomName run kill @s`,
        );
        killedCount += parseKilled(resp);
      }
    }

    const labelMap: Record<EntityCleanupTarget, string> = {
      items: 'ไอเทมตกพื้น',
      xp_orbs: 'ลูกแก้ว XP',
      arrows: 'ลูกธนู',
      unnamed_hostiles: 'มอนสเตอร์ไร้ชื่อ',
    };

    return {
      target,
      killedCount,
      message: `เคลียร์${labelMap[target]}เรียบร้อยแล้ว (${killedCount} รายการ)`,
    };
  }
}
