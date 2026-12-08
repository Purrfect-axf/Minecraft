import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import type {
  InventoryContainer,
  InventoryEnchantment,
  InventorySlotItem,
  PlayerVitals,
} from '../../shared/types.ts';

export type {
  InventoryContainer,
  InventoryEnchantment,
  InventorySlotItem,
  PlayerVitals,
};

export const EQUIPMENT_SLOT_MAP = {
  head: 103,
  chest: 102,
  legs: 101,
  feet: 100,
  offhand: -106,
} as const;

export function stripMcAndAnsi(raw: string): string {
  return String(raw ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/§[0-9a-fklmnor]/gi, '');
}

export function isTruncatedSnbt(raw: string): boolean {
  const cleaned = stripMcAndAnsi(raw).trim();
  return cleaned.endsWith('...');
}

export function extractEntityDataBody(raw: string): string {
  const cleaned = stripMcAndAnsi(raw).trim();
  const dataMarker = cleaned.match(/has the following entity data:\s*/i);
  if (dataMarker && dataMarker.index !== undefined) {
    return cleaned.slice(dataMarker.index + dataMarker[0].length).trim();
  }
  const firstStruct = cleaned.search(/[\[{]/);
  if (firstStruct >= 0) {
    return cleaned.slice(firstStruct).trim();
  }
  return cleaned;
}

class SnbtParser {
  private pos = 0;

  constructor(private readonly src: string) {}

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  private peek(): string {
    this.skipWs();
    return this.src[this.pos] ?? '';
  }

  parseValue(): unknown {
    this.skipWs();
    if (this.pos >= this.src.length) return undefined;
    const ch = this.src[this.pos];

    if (ch === '{') return this.parseCompound();
    if (ch === '[') return this.parseList();
    if (ch === '"' || ch === "'") return this.parseQuotedString();
    return this.parsePrimitiveOrBare();
  }

  parseCompound(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (this.src[this.pos] !== '{') return out;
    this.pos++; // '{'

    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.pos >= this.src.length) break;
      if (this.src[this.pos] === '}') {
        this.pos++;
        break;
      }

      const key = this.parseKey();
      this.skipWs();
      if (this.src[this.pos] === ':') {
        this.pos++;
      } else {
        break;
      }

      const val = this.parseValue();
      if (key) {
        out[key] = val;
      }

      this.skipWs();
      if (this.src[this.pos] === ',') {
        this.pos++;
      } else if (this.src[this.pos] === '}') {
        this.pos++;
        break;
      } else {
        break;
      }
    }

    return out;
  }

  private parseKey(): string {
    this.skipWs();
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") {
      return this.parseQuotedString();
    }
    const start = this.pos;
    while (
      this.pos < this.src.length &&
      !/[\s:,\]{}]/.test(this.src[this.pos])
    ) {
      this.pos++;
    }
    return this.src.slice(start, this.pos);
  }

  private parseList(): unknown[] {
    const out: unknown[] = [];
    if (this.src[this.pos] !== '[') return out;
    this.pos++; // '['
    this.skipWs();

    // Handle typed array prefix [B; ...], [I; ...], [L; ...]
    if (
      this.pos + 1 < this.src.length &&
      /[BIL]/i.test(this.src[this.pos]) &&
      this.src[this.pos + 1] === ';'
    ) {
      this.pos += 2;
    }

    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.pos >= this.src.length) break;
      if (this.src[this.pos] === ']') {
        this.pos++;
        break;
      }

      const val = this.parseValue();
      if (val !== undefined) {
        out.push(val);
      }

      this.skipWs();
      if (this.src[this.pos] === ',') {
        this.pos++;
      } else if (this.src[this.pos] === ']') {
        this.pos++;
        break;
      } else {
        break;
      }
    }

    return out;
  }

  private parseQuotedString(): string {
    const quote = this.src[this.pos];
    this.pos++;
    let out = '';
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === '\\' && this.pos + 1 < this.src.length) {
        const next = this.src[this.pos + 1];
        if (next === 'n') out += '\n';
        else if (next === 't') out += '\t';
        else if (next === 'r') out += '\r';
        else out += next;
        this.pos += 2;
        continue;
      }
      if (ch === quote) {
        this.pos++;
        break;
      }
      out += ch;
      this.pos++;
    }
    return out;
  }

  private parsePrimitiveOrBare(): unknown {
    const start = this.pos;
    while (
      this.pos < this.src.length &&
      !/[,\]{}\s]/.test(this.src[this.pos])
    ) {
      this.pos++;
    }
    const token = this.src.slice(start, this.pos);
    if (!token) return undefined;
    if (token === 'true') return true;
    if (token === 'false') return false;

    const numMatch = token.match(/^(-?\d+(?:\.\d+)?)[bBsSlLfFdD]?$/);
    if (numMatch) {
      const parsed = Number(numMatch[1]);
      if (Number.isFinite(parsed)) return parsed;
    }
    return token;
  }

  isNextObjectOrList(): boolean {
    const ch = this.peek();
    return ch === '{' || ch === '[';
  }
}

export function slotToMcSlotName(
  slot: number,
  container: InventoryContainer = 'inventory',
): string | null {
  if (!Number.isInteger(slot)) return null;
  if (container === 'enderchest') {
    if (slot >= 0 && slot <= 26) return `enderchest.${slot}`;
    return null;
  }
  if (slot >= 0 && slot <= 8) return `hotbar.${slot}`;
  if (slot >= 9 && slot <= 35) return `inventory.${slot - 9}`;
  if (slot === 100) return 'armor.feet';
  if (slot === 101) return 'armor.legs';
  if (slot === 102) return 'armor.chest';
  if (slot === 103) return 'armor.head';
  if (slot === -106) return 'weapon.offhand';
  return null;
}

export type McVersionBucket = 'modern_1_21_5' | 'mid_1_20_5' | 'legacy_1_20_4';

const MC_RESOURCE_ID_RE = /^[a-z0-9_]+(:[a-z0-9_./-]+)?$/;

export const ALLOWED_TEXT_COLORS = new Set([
  'black',
  'dark_blue',
  'dark_green',
  'dark_aqua',
  'dark_red',
  'dark_purple',
  'gold',
  'gray',
  'dark_gray',
  'blue',
  'green',
  'aqua',
  'red',
  'light_purple',
  'yellow',
  'white',
]);

export function assertValidMcResourceId(raw: unknown, label = 'รหัสไอเทม'): string {
  if (typeof raw !== 'string') {
    throw new Error(`${label}ไม่ถูกต้อง`);
  }
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0\s]/.test(trimmed) || !MC_RESOURCE_ID_RE.test(trimmed)) {
    throw new Error(`${label}ไม่ถูกต้อง (ใช้ได้เฉพาะ a-z, 0-9, _, :, ., /, -)`);
  }
  return trimmed.includes(':') ? trimmed : `minecraft:${trimmed}`;
}

export function assertValidEnchantLevel(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 255) {
    throw new Error('ระดับ Enchantment ต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 255');
  }
  return n;
}

export function assertValidItemCount(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 64) {
    throw new Error('จำนวนไอเทมต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 64');
  }
  return n;
}

export function validateCustomName(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new Error('ชื่อไอเทมไม่ถูกต้อง');
  }
  if (/[\r\n\0]/.test(raw)) {
    throw new Error('ชื่อไอเทมต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ null byte');
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 80) {
    throw new Error('ชื่อไอเทมต้องมีความยาวไม่เกิน 80 ตัวอักษร');
  }
  return trimmed;
}

export function validateCustomNameColor(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const color = String(raw).trim().toLowerCase();
  if (!ALLOWED_TEXT_COLORS.has(color)) {
    throw new Error(`ไม่รองรับสีชื่อไอเทม: ${color}`);
  }
  return color;
}

export function detectMcVersionBucket(
  gameVersion?: string | null,
): McVersionBucket {
  const raw = String(gameVersion || '').trim();
  const match = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return 'modern_1_21_5';
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = match[3] ? Number.parseInt(match[3], 10) : 0;

  // Paper / Minecraft 26.x+ versioning uses modern data components (>= 1.21.5 syntax)
  if (major >= 26) return 'modern_1_21_5';
  if (major === 1) {
    if (minor > 21 || (minor === 21 && patch >= 5)) return 'modern_1_21_5';
    if (minor === 21 || (minor === 20 && patch >= 5)) return 'mid_1_20_5';
    return 'legacy_1_20_4';
  }
  return 'modern_1_21_5';
}

export function getFallbackVersionBuckets(
  primary: McVersionBucket,
): McVersionBucket[] {
  if (primary === 'modern_1_21_5') {
    return ['modern_1_21_5', 'mid_1_20_5', 'legacy_1_20_4'];
  }
  if (primary === 'mid_1_20_5') {
    return ['mid_1_20_5', 'modern_1_21_5', 'legacy_1_20_4'];
  }
  return ['legacy_1_20_4', 'mid_1_20_5', 'modern_1_21_5'];
}

function escapeSnbtDoubleQuoted(text: string): string {
  const clean = text.replace(/[\r\n\0]/g, '');
  let out = '"';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '\\' || ch === '"') {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '"';
  return out;
}

function wrapSingleQuotedJson(jsonStr: string): string {
  const clean = jsonStr.replace(/[\r\n\0]/g, '');
  let out = "'";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '\\' || ch === "'") {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "'";
  return out;
}

export interface ItemEditSpec {
  enchantments?: InventoryEnchantment[];
  customName?: string | null;
  customNameColor?: string | null;
  unbreakable?: boolean;
  repair?: boolean;
  damage?: number;
}

function splitTopLevelDelimited(
  inner: string,
  separatorChar: ':' | '=',
): Array<{ key: string; rawValue: string }> {
  const entries: Array<{ key: string; rawValue: string }> = [];
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;

    const keyStart = i;
    let keyQuote: string | null = null;
    while (i < inner.length) {
      const ch = inner[i];
      if (keyQuote) {
        if (ch === '\\' && i + 1 < inner.length) {
          i += 2;
          continue;
        }
        if (ch === keyQuote) keyQuote = null;
        i++;
      } else if (ch === '"' || ch === "'") {
        keyQuote = ch;
        i++;
      } else if (ch === separatorChar) {
        break;
      } else {
        i++;
      }
    }

    if (i >= inner.length || inner[i] !== separatorChar) break;
    const key = unquoteSnbtKey(inner.slice(keyStart, i));
    i++; // skip separator

    while (i < inner.length && /\s/.test(inner[i])) i++;
    const valStart = i;

    let quote: string | null = null;
    let braceDepth = 0;
    let bracketDepth = 0;
    while (i < inner.length) {
      const ch = inner[i];
      if (quote) {
        if (ch === '\\' && i + 1 < inner.length) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        if (bracketDepth > 0) bracketDepth--;
      } else if (ch === ',' && braceDepth === 0 && bracketDepth === 0) {
        break;
      }
      i++;
    }

    const rawValue = inner.slice(valStart, i).trim();
    if (key && rawValue) {
      entries.push({ key, rawValue });
    }
    if (inner[i] === ',') i++;
  }

  return entries;
}

export function buildMergedItemSpec({
  itemId,
  rawComponentsCompound,
  rawGiveComponents,
  rawLegacyTagCompound,
  edits,
  bucket = 'modern_1_21_5',
}: {
  itemId: string;
  rawComponentsCompound?: string | null;
  rawGiveComponents?: string | null;
  rawLegacyTagCompound?: string | null;
  edits: ItemEditSpec;
  bucket?: McVersionBucket;
}): string {
  const safeId = assertValidMcResourceId(itemId, 'รหัสไอเทม');

  let normalizedEnchants: InventoryEnchantment[] | undefined;
  if (edits.enchantments !== undefined) {
    const dedup = new Map<string, number>();
    for (const entry of edits.enchantments) {
      const eid = assertValidMcResourceId(entry.id, 'รหัส Enchantment');
      const lvl = assertValidEnchantLevel(entry.level);
      dedup.set(eid, lvl);
    }
    normalizedEnchants = [...dedup.entries()].map(([id, level]) => ({ id, level }));
  }

  let validatedName: string | undefined;
  const hasNameEdit = edits.customName !== undefined;
  if (hasNameEdit && edits.customName !== null) {
    validatedName = validateCustomName(edits.customName);
  }
  const validatedColor = validateCustomNameColor(edits.customNameColor);

  if (bucket === 'legacy_1_20_4') {
    const tagMap = new Map<string, string>();
    if (rawLegacyTagCompound) {
      const cleanTag = sanitizeLegacySnbtTag(rawLegacyTagCompound);
      if (cleanTag) {
        for (const { key, rawValue } of splitTopLevelSnbtCompound(cleanTag)) {
          tagMap.set(key, rawValue);
        }
      }
    }

    if (edits.repair) {
      tagMap.set('Damage', '0');
    } else if (
      typeof edits.damage === 'number' &&
      Number.isInteger(edits.damage) &&
      edits.damage > 0
    ) {
      tagMap.set('Damage', String(edits.damage));
    }

    if (normalizedEnchants !== undefined) {
      if (normalizedEnchants.length === 0) {
        tagMap.delete('Enchantments');
      } else {
        const listStr = normalizedEnchants
          .map((e) => `{id:${JSON.stringify(e.id)},lvl:${e.level}s}`)
          .join(',');
        tagMap.set('Enchantments', `[${listStr}]`);
      }
    }

    if (edits.unbreakable !== undefined) {
      if (edits.unbreakable) tagMap.set('Unbreakable', '1b');
      else tagMap.delete('Unbreakable');
    }

    if (hasNameEdit) {
      const displayMap = new Map<string, string>();
      const existingDisplay = tagMap.get('display');
      if (existingDisplay && existingDisplay.startsWith('{') && existingDisplay.endsWith('}')) {
        for (const { key, rawValue } of splitTopLevelSnbtCompound(existingDisplay)) {
          displayMap.set(key, rawValue);
        }
      }
      if (validatedName) {
        const jsonPayload = JSON.stringify({
          text: validatedName,
          ...(validatedColor ? { color: validatedColor } : {}),
          italic: false,
        });
        displayMap.set('Name', wrapSingleQuotedJson(jsonPayload));
      } else {
        displayMap.delete('Name');
      }
      if (displayMap.size > 0) {
        const displayInner = [...displayMap.entries()]
          .map(([k, v]) => `${k}:${v}`)
          .join(',');
        tagMap.set('display', `{${displayInner}}`);
      } else {
        tagMap.delete('display');
      }
    }

    if (tagMap.size === 0) return safeId;
    const tagInner = [...tagMap.entries()]
      .map(([k, v]) => `${/^[a-z0-9_.:-]+$/i.test(k) ? k : JSON.stringify(k)}:${v}`)
      .join(',');
    const spec = `${safeId}{${tagInner}}`;
    if (/[\r\n\0]/.test(spec)) {
      throw new Error('ข้อมูล NBT ของไอเทมไม่ปลอดภัย');
    }
    return spec;
  }

  // Modern Data Components (1.20.5 - 1.21.4 and >= 1.21.5 / 26.x)
  const compMap = new Map<string, string>();
  if (rawGiveComponents) {
    const trimmed = rawGiveComponents.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']') && !/[\r\n\0]/.test(trimmed)) {
      for (const { key, rawValue } of splitTopLevelDelimited(
        trimmed.slice(1, -1),
        '=',
      )) {
        const normKey = key.includes(':') ? key : `minecraft:${key}`;
        compMap.set(normKey, rawValue);
      }
    }
  } else if (rawComponentsCompound) {
    const body = extractEntityDataBody(rawComponentsCompound);
    if (body && !/[\r\n\0]/.test(body) && !isTruncatedSnbt(body)) {
      for (const { key, rawValue } of splitTopLevelSnbtCompound(body)) {
        const normKey = key.includes(':') ? key : `minecraft:${key}`;
        compMap.set(normKey, rawValue);
      }
    }
  }

  if (edits.repair) {
    compMap.delete('minecraft:damage');
    compMap.delete('damage');
  } else if (
    typeof edits.damage === 'number' &&
    Number.isInteger(edits.damage) &&
    edits.damage > 0
  ) {
    compMap.set('minecraft:damage', String(edits.damage));
  }

  if (normalizedEnchants !== undefined) {
    if (normalizedEnchants.length === 0) {
      compMap.delete('minecraft:enchantments');
      compMap.delete('enchantments');
    } else {
      const innerPairs = normalizedEnchants
        .map((e) => `${JSON.stringify(e.id)}:${e.level}`)
        .join(',');
      if (bucket === 'mid_1_20_5') {
        compMap.set('minecraft:enchantments', `{levels:{${innerPairs}}}`);
      } else {
        compMap.set('minecraft:enchantments', `{${innerPairs}}`);
      }
    }
  }

  if (hasNameEdit) {
    if (validatedName) {
      if (bucket === 'mid_1_20_5') {
        const jsonPayload = JSON.stringify({
          text: validatedName,
          ...(validatedColor ? { color: validatedColor } : {}),
          italic: false,
        });
        compMap.set('minecraft:custom_name', wrapSingleQuotedJson(jsonPayload));
      } else if (validatedColor) {
        compMap.set(
          'minecraft:custom_name',
          `{text:${escapeSnbtDoubleQuoted(validatedName)},color:${escapeSnbtDoubleQuoted(validatedColor)},italic:false}`,
        );
      } else {
        compMap.set(
          'minecraft:custom_name',
          escapeSnbtDoubleQuoted(validatedName),
        );
      }
    } else {
      compMap.delete('minecraft:custom_name');
      compMap.delete('custom_name');
    }
  }

  if (edits.unbreakable !== undefined) {
    if (edits.unbreakable) {
      compMap.set('minecraft:unbreakable', '{}');
    } else {
      compMap.delete('minecraft:unbreakable');
      compMap.delete('unbreakable');
    }
  }

  if (compMap.size === 0) return safeId;
  const compStr = [...compMap.entries()]
    .map(([k, v]) => `${/^[a-z0-9_.:-]+$/i.test(k) ? k : JSON.stringify(k)}=${v}`)
    .join(',');
  const spec = `${safeId}[${compStr}]`;
  if (/[\r\n\0]/.test(spec)) {
    throw new Error('ข้อมูลคอมโพเนนต์ของไอเทมไม่ปลอดภัย');
  }
  return spec;
}

export function buildNewItemSpec({
  itemId,
  enchantments,
  customName,
  customNameColor,
  unbreakable,
  damage,
  bucket = 'modern_1_21_5',
}: {
  itemId: string;
  enchantments?: InventoryEnchantment[];
  customName?: string | null;
  customNameColor?: string | null;
  unbreakable?: boolean;
  damage?: number;
  bucket?: McVersionBucket;
}): string {
  return buildMergedItemSpec({
    itemId,
    edits: {
      enchantments: enchantments && enchantments.length > 0 ? enchantments : undefined,
      customName,
      customNameColor,
      unbreakable: unbreakable === true ? true : undefined,
      damage,
    },
    bucket,
  });
}

const SINGLE_LEVEL_ENCHANTS = new Set([
  'mending',
  'silk_touch',
  'infinity',
  'flame',
  'channeling',
  'multishot',
  'aqua_affinity',
  'binding_curse',
  'vanishing_curse',
]);

function unquoteSnbtKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') ||
      (trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'"))
  ) {
    let out = '';
    for (let i = 1; i < trimmed.length - 1; i++) {
      const ch = trimmed[i];
      if (ch === '\\' && i + 1 < trimmed.length - 1) {
        out += trimmed[i + 1];
        i++;
      } else {
        out += ch;
      }
    }
    return out;
  }
  return trimmed;
}

/**
 * Splits a top-level SNBT compound `{key:val, ...}` while preserving each `rawValue`
 * character-for-character (suffixes like `1b`, `5s`, `0.5f`, nested compounds/arrays).
 */
export function splitTopLevelSnbtCompound(
  rawCompound: string,
): Array<{ key: string; rawValue: string }> {
  const src = String(rawCompound || '').trim();
  if (!src.startsWith('{') || !src.endsWith('}')) return [];

  const inner = src.slice(1, -1);
  const entries: Array<{ key: string; rawValue: string }> = [];
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;

    // Parse key until ':' at depth 0
    const keyStart = i;
    let keyQuote: string | null = null;
    while (i < inner.length) {
      const ch = inner[i];
      if (keyQuote) {
        if (ch === '\\' && i + 1 < inner.length) {
          i += 2;
          continue;
        }
        if (ch === keyQuote) keyQuote = null;
        i++;
      } else if (ch === '"' || ch === "'") {
        keyQuote = ch;
        i++;
      } else if (ch === ':') {
        break;
      } else {
        i++;
      }
    }

    if (i >= inner.length || inner[i] !== ':') break;
    const key = unquoteSnbtKey(inner.slice(keyStart, i));
    i++; // skip ':'

    while (i < inner.length && /\s/.test(inner[i])) i++;
    const valStart = i;

    let quote: string | null = null;
    let braceDepth = 0;
    let bracketDepth = 0;
    while (i < inner.length) {
      const ch = inner[i];
      if (quote) {
        if (ch === '\\' && i + 1 < inner.length) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        if (bracketDepth > 0) bracketDepth--;
      } else if (ch === ',' && braceDepth === 0 && bracketDepth === 0) {
        break;
      }
      i++;
    }

    const rawValue = inner.slice(valStart, i).trim();
    if (key && rawValue) {
      entries.push({ key, rawValue });
    }
    if (inner[i] === ',') i++;
  }

  return entries;
}

/**
 * Splits a top-level SNBT list `[elem1, elem2, ...]` into exact raw SNBT element strings.
 */
export function splitTopLevelSnbtList(rawList: string): string[] {
  const src = extractEntityDataBody(rawList);
  if (!src.startsWith('[') || !src.endsWith(']')) return [];

  let i = 1;
  while (i < src.length - 1 && /\s/.test(src[i])) i++;
  if (
    i + 1 < src.length - 1 &&
    /[BIL]/i.test(src[i]) &&
    src[i + 1] === ';'
  ) {
    i += 2;
  }

  const out: string[] = [];
  const end = src.length - 1;

  while (i < end) {
    while (i < end && /[\s,]/.test(src[i])) i++;
    if (i >= end) break;

    const elemStart = i;
    let quote: string | null = null;
    let braceDepth = 0;
    let bracketDepth = 0;

    while (i < end) {
      const ch = src[i];
      if (quote) {
        if (ch === '\\' && i + 1 < end) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        if (bracketDepth > 0) bracketDepth--;
      } else if (ch === ',' && braceDepth === 0 && bracketDepth === 0) {
        break;
      }
      i++;
    }

    const elem = src.slice(elemStart, i).trim();
    if (elem) out.push(elem);
    if (src[i] === ',') i++;
  }

  return out;
}

/**
 * Converts raw SNBT `{...}` components compound (MC 1.20.5+/26.2) into `/give` bracket format:
 * e.g. `[minecraft:enchantments={"minecraft:efficiency":5},minecraft:damage=42]`.
 * Returns null if invalid, truncated, empty, or containing CR/LF control characters.
 */
export function buildGiveComponentsFromSnbt(
  rawComponentsCompound: string,
): string | null {
  const body = extractEntityDataBody(rawComponentsCompound);
  if (!body || /[\r\n]/.test(body) || isTruncatedSnbt(body)) {
    return null;
  }
  const entries = splitTopLevelSnbtCompound(body);
  if (entries.length === 0) return null;

  const parts: string[] = [];
  for (const { key, rawValue } of entries) {
    if (/[\r\n]/.test(key) || /[\r\n]/.test(rawValue)) {
      return null;
    }
    const formattedKey = /^[a-z0-9_.:-]+$/i.test(key)
      ? key
      : JSON.stringify(key);
    parts.push(`${formattedKey}=${rawValue}`);
  }
  return `[${parts.join(',')}]`;
}

/**
 * Validates and cleans a legacy MC <=1.20.4 NBT `tag` compound `{...}` for `/give`.
 */
export function sanitizeLegacySnbtTag(rawTagCompound: string): string | null {
  const body = extractEntityDataBody(rawTagCompound);
  if (!body || /[\r\n]/.test(body) || isTruncatedSnbt(body)) {
    return null;
  }
  if (!body.startsWith('{') || !body.endsWith('}')) return null;
  if (splitTopLevelSnbtCompound(body).length === 0) return null;
  return body;
}

function toRomanNumeral(num: number): string {
  const n = Math.trunc(num);
  if (n <= 0 || n > 3999) return String(num);
  const table: Array<[number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = n;
  let res = '';
  for (const [val, sym] of table) {
    while (rem >= val) {
      res += sym;
      rem -= val;
    }
  }
  return res;
}

export function formatEnchantmentDisplay(id: string, level: number): string {
  const cleanId = String(id || '').trim().toLowerCase().replace(/^minecraft:/, '');
  const titleName = cleanId
    .split('_')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
  if (level === 1 && SINGLE_LEVEL_ENCHANTS.has(cleanId)) {
    return titleName;
  }
  return `${titleName} ${toRomanNumeral(level)}`;
}

function extractTextFromComponentValue(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const fromJson = extractTextFromComponentValue(parsed);
        if (fromJson) return fromJson;
      } catch {
        // Fallback to raw trimmed string
      }
    }
    return trimmed;
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((part) => extractTextFromComponentValue(part) || '')
      .join('')
      .trim();
    return joined || undefined;
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    let text = typeof rec.text === 'string' ? rec.text : '';
    if (Array.isArray(rec.extra)) {
      for (const e of rec.extra) {
        text += extractTextFromComponentValue(e) || '';
      }
    }
    const clean = text.trim();
    return clean || undefined;
  }
  return undefined;
}

export interface ExtractedItemTraits {
  enchanted: boolean;
  enchantments: InventoryEnchantment[];
  damage?: number;
  customName?: string;
  lore: string[];
  unbreakable: boolean;
  hasCustomData: boolean;
  traitsSummary: string | null;
}

export function extractItemTraits(
  input: Record<string, unknown> | null | undefined,
): ExtractedItemTraits {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      enchanted: false,
      enchantments: [],
      lore: [],
      unbreakable: false,
      hasCustomData: false,
      traitsSummary: null,
    };
  }

  const hasExplicitBuckets =
    'components' in input ||
    'tag' in input ||
    'Slot' in input ||
    'slot' in input ||
    'id' in input;

  const components = hasExplicitBuckets
    ? input.components && typeof input.components === 'object' && !Array.isArray(input.components)
      ? (input.components as Record<string, unknown>)
      : null
    : input;
  const tag = hasExplicitBuckets
    ? input.tag && typeof input.tag === 'object' && !Array.isArray(input.tag)
      ? (input.tag as Record<string, unknown>)
      : null
    : input;

  const enchantMap = new Map<string, number>();
  const addEnchant = (rawId: unknown, rawLevel: unknown) => {
    if (typeof rawId !== 'string' || !rawId.trim()) return;
    const lvl = Number(rawLevel);
    if (!Number.isFinite(lvl) || lvl <= 0) return;
    const normalizedId = rawId.trim().includes(':')
      ? rawId.trim().toLowerCase()
      : `minecraft:${rawId.trim().toLowerCase()}`;
    const existing = enchantMap.get(normalizedId) ?? 0;
    if (Math.trunc(lvl) > existing) {
      enchantMap.set(normalizedId, Math.trunc(lvl));
    }
  };

  const inspectModernEnchantField = (val: unknown) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return;
    const obj = val as Record<string, unknown>;
    // MC 1.20.5-1.21.4 nested { levels: { ... }, show_in_tooltip: ... }
    if (obj.levels && typeof obj.levels === 'object' && !Array.isArray(obj.levels)) {
      for (const [k, v] of Object.entries(obj.levels as Record<string, unknown>)) {
        addEnchant(k, v);
      }
      return;
    }
    // MC 1.21.5+ / 26.2 flat { "minecraft:efficiency": 5 }
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'number') {
        addEnchant(k, v);
      }
    }
  };

  if (components) {
    inspectModernEnchantField(components['minecraft:enchantments']);
    inspectModernEnchantField(components.enchantments);
    inspectModernEnchantField(components['minecraft:stored_enchantments']);
    inspectModernEnchantField(components.stored_enchantments);
  }

  const inspectLegacyEnchantList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      addEnchant(rec.id, rec.lvl);
    }
  };

  if (tag) {
    inspectLegacyEnchantList(tag.Enchantments);
    inspectLegacyEnchantList(tag.StoredEnchantments);
  }

  const enchantments: InventoryEnchantment[] = [...enchantMap.entries()].map(
    ([id, level]) => ({ id, level }),
  );

  const rawDamage =
    components?.['minecraft:damage'] ??
    components?.damage ??
    tag?.Damage;
  const damage =
    typeof rawDamage === 'number' && Number.isFinite(rawDamage) && rawDamage > 0
      ? Math.trunc(rawDamage)
      : undefined;

  const displayTag =
    tag?.display && typeof tag.display === 'object'
      ? (tag.display as Record<string, unknown>)
      : null;
  const rawName =
    components?.['minecraft:custom_name'] ??
    components?.custom_name ??
    components?.['minecraft:item_name'] ??
    components?.item_name ??
    displayTag?.Name;
  const customName = extractTextFromComponentValue(rawName);

  const glintOverride =
    components?.['minecraft:enchantment_glint_override'] === true ||
    components?.enchantment_glint_override === true;
  const enchanted = enchantments.length > 0 || glintOverride;

  const rawLore =
    components?.['minecraft:lore'] ??
    components?.lore ??
    displayTag?.Lore;
  const lore: string[] = Array.isArray(rawLore)
    ? rawLore
        .map((entry) => extractTextFromComponentValue(entry))
        .filter((s): s is string => Boolean(s))
    : [];

  const rawUnbreakable =
    components?.['minecraft:unbreakable'] ??
    components?.unbreakable ??
    tag?.Unbreakable;
  const unbreakable = Boolean(
    rawUnbreakable !== undefined &&
      rawUnbreakable !== null &&
      rawUnbreakable !== false &&
      rawUnbreakable !== 0,
  );

  const compKeys = components ? Object.keys(components).length : 0;
  const tagKeys = tag ? Object.keys(tag).length : 0;
  const hasCustomData = Boolean(
    hasExplicitBuckets ? compKeys > 0 || tagKeys > 0 : compKeys > 0,
  );

  const summaryParts: string[] = [];
  if (customName) {
    summaryParts.push(`"${customName}"`);
  }
  if (enchantments.length > 0) {
    summaryParts.push(
      enchantments.map((e) => formatEnchantmentDisplay(e.id, e.level)).join(', '),
    );
  }
  if (unbreakable) {
    summaryParts.push('Unbreakable');
  }
  if (damage && enchantments.length === 0) {
    summaryParts.push(`Damage ${damage}`);
  }

  return {
    enchanted,
    enchantments,
    damage,
    customName,
    lore,
    unbreakable,
    hasCustomData,
    traitsSummary: summaryParts.length > 0 ? summaryParts.join(' • ') : null,
  };
}

export function parseSnbtValue(raw: string): unknown {
  const body = extractEntityDataBody(raw);
  if (!body) return undefined;
  return new SnbtParser(body).parseValue();
}

export function normalizeItemFromObject(
  obj: unknown,
  overrideSlot?: number,
  container?: InventoryContainer,
): InventorySlotItem | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;

  const rawId = rec.id;
  if (typeof rawId !== 'string' || !rawId.trim()) return null;

  const rawSlot =
    overrideSlot !== undefined
      ? overrideSlot
      : rec.slot !== undefined
        ? rec.slot
        : rec.Slot;
  const slot = Number(rawSlot);
  if (!Number.isInteger(slot)) return null;

  const rawCount =
    rec.count !== undefined ? rec.count : rec.Count !== undefined ? rec.Count : 1;
  const count = Number(rawCount);
  if (!Number.isFinite(count) || count <= 0) return null;

  const components =
    rec.components && typeof rec.components === 'object'
      ? (rec.components as Record<string, unknown>)
      : null;
  const tag =
    rec.tag && typeof rec.tag === 'object'
      ? (rec.tag as Record<string, unknown>)
      : null;

  const traits = extractItemTraits({ components, tag });

  const item: InventorySlotItem = {
    slot,
    id: rawId.trim(),
    count: Math.trunc(count),
  };
  if (container) item.container = container;
  if (traits.enchanted) item.enchanted = true;
  if (traits.enchantments.length > 0) item.enchantments = traits.enchantments;
  if (traits.damage !== undefined) item.damage = traits.damage;
  if (traits.customName) item.customName = traits.customName;
  if (traits.lore.length > 0) item.lore = traits.lore;
  if (traits.unbreakable) item.unbreakable = true;
  if (traits.hasCustomData) item.hasCustomData = true;
  return item;
}

export function parseSnbtItem(
  raw: string,
  overrideSlot?: number,
  container?: InventoryContainer,
): InventorySlotItem | null {
  const parsed = parseSnbtValue(raw);
  return normalizeItemFromObject(parsed, overrideSlot, container);
}

export function parseSnbtItemList(
  raw: string,
  container?: InventoryContainer,
): InventorySlotItem[] {
  const parsed = parseSnbtValue(raw);
  if (!Array.isArray(parsed)) return [];
  const items: InventorySlotItem[] = [];
  for (const entry of parsed) {
    const item = normalizeItemFromObject(entry, undefined, container);
    if (item) items.push(item);
  }
  return items;
}

export function parseSnbtEquipment(raw: string): InventorySlotItem[] {
  const parsed = parseSnbtValue(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [];
  }
  const eq = parsed as Record<string, unknown>;
  const items: InventorySlotItem[] = [];
  for (const [key, slotNum] of Object.entries(EQUIPMENT_SLOT_MAP)) {
    if (eq[key]) {
      const item = normalizeItemFromObject(eq[key], slotNum);
      if (item) items.push(item);
    }
  }
  return items;
}

/**
 * Pure-TypeScript Java Binary NBT reader (uses built-in node:zlib.gunzipSync).
 */
export function parseBinaryNbt(buffer: Buffer): Record<string, unknown> {
  const data =
    buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
      ? zlib.gunzipSync(buffer)
      : buffer;

  let offset = 0;

  const readUInt8 = () => {
    const val = data.readUInt8(offset);
    offset += 1;
    return val;
  };
  const readInt8 = () => {
    const val = data.readInt8(offset);
    offset += 1;
    return val;
  };
  const readInt16BE = () => {
    const val = data.readInt16BE(offset);
    offset += 2;
    return val;
  };
  const readUInt16BE = () => {
    const val = data.readUInt16BE(offset);
    offset += 2;
    return val;
  };
  const readInt32BE = () => {
    const val = data.readInt32BE(offset);
    offset += 4;
    return val;
  };
  const readInt64BE = () => {
    const val = data.readBigInt64BE(offset);
    offset += 8;
    return Number(val);
  };
  const readFloatBE = () => {
    const val = data.readFloatBE(offset);
    offset += 4;
    return val;
  };
  const readDoubleBE = () => {
    const val = data.readDoubleBE(offset);
    offset += 8;
    return val;
  };
  const readString = () => {
    const len = readUInt16BE();
    const str = data.toString('utf8', offset, offset + len);
    offset += len;
    return str;
  };

  const readPayload = (tagType: number): unknown => {
    switch (tagType) {
      case 0:
        return null;
      case 1:
        return readInt8();
      case 2:
        return readInt16BE();
      case 3:
        return readInt32BE();
      case 4:
        return readInt64BE();
      case 5:
        return readFloatBE();
      case 6:
        return readDoubleBE();
      case 7: {
        const len = readInt32BE();
        const bytes = data.subarray(offset, offset + len);
        offset += len;
        return Array.from(bytes);
      }
      case 8:
        return readString();
      case 9: {
        const elemType = readUInt8();
        const count = readInt32BE();
        const list: unknown[] = [];
        for (let i = 0; i < count; i++) {
          list.push(readPayload(elemType));
        }
        return list;
      }
      case 10: {
        const compound: Record<string, unknown> = {};
        while (offset < data.length) {
          const nextType = readUInt8();
          if (nextType === 0) break;
          const key = readString();
          compound[key] = readPayload(nextType);
        }
        return compound;
      }
      case 11: {
        const len = readInt32BE();
        const arr: number[] = [];
        for (let i = 0; i < len; i++) arr.push(readInt32BE());
        return arr;
      }
      case 12: {
        const len = readInt32BE();
        const arr: number[] = [];
        for (let i = 0; i < len; i++) arr.push(readInt64BE());
        return arr;
      }
      default:
        throw new Error(`Unsupported NBT tag type: ${tagType}`);
    }
  };

  if (data.length === 0) return {};
  const rootType = readUInt8();
  if (rootType !== 10) return {};
  readString(); // root compound name
  return readPayload(10) as Record<string, unknown>;
}

export function extractItemsFromPlayerCompound(
  nbt: Record<string, unknown>,
): InventorySlotItem[] {
  const bySlot = new Map<number, InventorySlotItem>();

  if (Array.isArray(nbt.Inventory)) {
    for (const rawEntry of nbt.Inventory) {
      const item = normalizeItemFromObject(rawEntry);
      if (item) bySlot.set(item.slot, item);
    }
  }

  // MC 1.21.5+ / 26.2 stores armor and offhand inside `equipment`
  if (nbt.equipment && typeof nbt.equipment === 'object' && !Array.isArray(nbt.equipment)) {
    const eq = nbt.equipment as Record<string, unknown>;
    for (const [key, slotNum] of Object.entries(EQUIPMENT_SLOT_MAP)) {
      if (eq[key]) {
        const item = normalizeItemFromObject(eq[key], slotNum);
        if (item) bySlot.set(item.slot, item);
      }
    }
  }

  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

export function extractEnderItemsFromPlayerCompound(
  nbt: Record<string, unknown>,
): InventorySlotItem[] {
  if (!Array.isArray(nbt.EnderItems)) return [];
  const bySlot = new Map<number, InventorySlotItem>();
  for (const rawEntry of nbt.EnderItems) {
    const item = normalizeItemFromObject(rawEntry, undefined, 'enderchest');
    if (item && item.slot >= 0 && item.slot <= 26) {
      bySlot.set(item.slot, item);
    }
  }
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

export function extractVitalsFromPlayerCompound(
  nbt: Record<string, unknown>,
): PlayerVitals {
  const health =
    typeof nbt.Health === 'number' && Number.isFinite(nbt.Health)
      ? Math.round(nbt.Health * 10) / 10
      : null;

  let maxHealth = 20;
  const attrs = nbt.attributes ?? nbt.Attributes;
  if (Array.isArray(attrs)) {
    for (const a of attrs) {
      if (!a || typeof a !== 'object') continue;
      const rec = a as Record<string, unknown>;
      const id = String(rec.id ?? rec.Name ?? '').toLowerCase();
      if (id.includes('max_health') && typeof rec.base === 'number') {
        maxHealth = Math.round(rec.base * 10) / 10;
        break;
      }
      if (id.includes('max_health') && typeof rec.Base === 'number') {
        maxHealth = Math.round(rec.Base * 10) / 10;
        break;
      }
    }
  }

  const foodLevel =
    typeof nbt.foodLevel === 'number' && Number.isFinite(nbt.foodLevel)
      ? Math.trunc(nbt.foodLevel)
      : null;
  const xpLevel =
    typeof nbt.XpLevel === 'number' && Number.isFinite(nbt.XpLevel)
      ? Math.trunc(nbt.XpLevel)
      : null;
  const dimension =
    typeof nbt.Dimension === 'string' && nbt.Dimension.trim()
      ? nbt.Dimension.trim()
      : typeof nbt.Dimension === 'number'
        ? String(nbt.Dimension)
        : null;

  let pos: { x: number; y: number; z: number } | null = null;
  if (Array.isArray(nbt.Pos) && nbt.Pos.length >= 3) {
    const x = Number(nbt.Pos[0]);
    const y = Number(nbt.Pos[1]);
    const z = Number(nbt.Pos[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      pos = {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        z: Math.round(z * 10) / 10,
      };
    }
  }

  return { health, maxHealth, foodLevel, xpLevel, dimension, pos };
}

export async function readPlayerDatInventory(
  serverDir: string,
  uuid: string,
  levelName = 'world',
): Promise<{
  found: boolean;
  items: InventorySlotItem[];
  enderItems: InventorySlotItem[];
  vitals: PlayerVitals;
  filePath?: string;
}> {
  const emptyVitals: PlayerVitals = {
    health: null,
    maxHealth: 20,
    foodLevel: null,
    xpLevel: null,
    dimension: null,
    pos: null,
  };
  const cleanUuid = String(uuid || '').trim();
  if (!cleanUuid || cleanUuid.includes('/') || cleanUuid.includes('\\') || cleanUuid.includes('..')) {
    return { found: false, items: [], enderItems: [], vitals: emptyVitals };
  }

  const worldDir = path.join(serverDir, levelName || 'world');
  const candidates = [
    path.join(worldDir, 'players', 'data', `${cleanUuid}.dat`), // MC 26.2+
    path.join(worldDir, 'playerdata', `${cleanUuid}.dat`), // MC <= 1.21
  ];

  for (const datPath of candidates) {
    if (!fs.existsSync(datPath)) continue;
    const raw = await fsp.readFile(datPath);
    const nbt = parseBinaryNbt(raw);
    return {
      found: true,
      items: extractItemsFromPlayerCompound(nbt),
      enderItems: extractEnderItemsFromPlayerCompound(nbt),
      vitals: extractVitalsFromPlayerCompound(nbt),
      filePath: datPath,
    };
  }

  return { found: false, items: [], enderItems: [], vitals: emptyVitals };
}
