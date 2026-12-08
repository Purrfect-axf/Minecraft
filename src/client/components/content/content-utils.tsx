import React, { useEffect, useState } from 'react';
import type {
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentSortOption,
  ContentType,
} from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';

export interface ContentTypeConfig {
  id: ContentType;
  label: string;
  targetHint: string;
  cardActionLabel: string;
}

export const CONTENT_TYPES: ContentTypeConfig[] = [
  {
    id: 'mod',
    label: 'Mods',
    targetHint: 'mods/',
    cardActionLabel: 'ติดตั้งด่วน',
  },
  {
    id: 'plugin',
    label: 'Plugins',
    targetHint: 'plugins/',
    cardActionLabel: 'ติดตั้งด่วน',
  },
  {
    id: 'modpack',
    label: 'Modpacks',
    targetHint: 'สร้างเซิร์ฟเวอร์ใหม่ (.mrpack)',
    cardActionLabel: 'สร้างเซิร์ฟเวอร์',
  },
  {
    id: 'datapack',
    label: 'Datapacks',
    targetHint: '<level-name>/datapacks/',
    cardActionLabel: 'ติดตั้งด่วน',
  },
  {
    id: 'resourcepack',
    label: 'Resource Packs',
    targetHint: 'server.properties',
    cardActionLabel: 'ใช้กับเซิร์ฟเวอร์',
  },
];

export const CONTENT_LOADERS: Array<{ id: string; label: string }> = [
  { id: '', label: 'ทั้งหมด' },
  { id: 'fabric', label: 'Fabric' },
  { id: 'forge', label: 'Forge' },
  { id: 'neoforge', label: 'NeoForge' },
  { id: 'quilt', label: 'Quilt' },
  { id: 'paper', label: 'Paper' },
  { id: 'purpur', label: 'Purpur' },
  { id: 'spigot', label: 'Spigot' },
];

export const COMMON_MC_VERSIONS = [
  '1.21.5',
  '1.21.4',
  '1.21.3',
  '1.21.1',
  '1.21',
  '1.20.6',
  '1.20.4',
  '1.20.1',
  '1.19.4',
  '1.19.2',
  '1.18.2',
  '1.16.5',
  '1.12.2',
];

export const CONTENT_SORT_OPTIONS: Array<{
  id: ContentSortOption;
  label: string;
}> = [
  { id: 'relevance', label: 'ยอดนิยม / เกี่ยวข้อง' },
  { id: 'downloads', label: 'ดาวน์โหลดสูงสุด' },
  { id: 'follows', label: 'ผู้ติดตามสูงสุด' },
  { id: 'updated', label: 'อัปเดตล่าสุด' },
  { id: 'newest', label: 'มาใหม่' },
];

export const CONTENT_PAGE_LIMITS = [12, 18, 24, 36, 50] as const;

export const ENVIRONMENT_FILTER_OPTIONS: Array<{
  id: ContentEnvironmentFilter;
  label: string;
  shortLabel: string;
  hint?: string;
}> = [
  { id: 'all', label: 'ทั้งหมด', shortLabel: 'ทุกฝั่ง' },
  {
    id: 'server',
    label: 'รองรับเซิร์ฟเวอร์ (แนะนำ)',
    shortLabel: 'รองรับเซิร์ฟเวอร์',
    hint: 'ซ่อนม็อดฝั่ง Client-only',
  },
  { id: 'server_only', label: 'Server-only', shortLabel: 'Server-only' },
  {
    id: 'both_required',
    label: 'ต้องลงทั้ง 2 ฝั่ง',
    shortLabel: 'ต้องลงทั้ง 2 ฝั่ง',
  },
  {
    id: 'client_only',
    label: 'Client-only',
    shortLabel: 'Client-only',
    hint: 'ใช้ฝั่งผู้เล่นเท่านั้น',
  },
];

export const UPDATED_WITHIN_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'ทุกช่วงเวลา' },
  { value: 7, label: '7 วันที่ผ่านมา' },
  { value: 30, label: '30 วันที่ผ่านมา' },
  { value: 90, label: '90 วันที่ผ่านมา' },
  { value: 365, label: '1 ปีที่ผ่านมา' },
];

export const MIN_DOWNLOAD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'ทั้งหมด' },
  { value: 1_000, label: '1K+' },
  { value: 10_000, label: '10K+' },
  { value: 100_000, label: '100K+' },
  { value: 1_000_000, label: '1M+' },
];

export const LICENSE_FILTER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'ทั้งหมด' },
  { value: 'MIT', label: 'MIT' },
  { value: 'GPL', label: 'GPL / LGPL / AGPL' },
  { value: 'Apache-2.0', label: 'Apache-2.0' },
  { value: 'MPL-2.0', label: 'MPL-2.0' },
  { value: 'ARR', label: 'All Rights Reserved' },
];

const FACET_HEADER_LABELS: Record<string, string> = {
  categories: 'หมวดหมู่ทั่วไป',
  resolutions: 'ความละเอียด (Resolutions)',
  features: 'ฟีเจอร์ (Features)',
  performance: 'ประสิทธิภาพ',
  other: 'อื่นๆ',
};

const CATEGORY_LABELS: Record<string, string> = {
  optimization: 'Optimization (เพิ่ม FPS)',
  utility: 'Utility (อรรถประโยชน์)',
  technology: 'Technology (เทคโนโลยี)',
  magic: 'Magic (เวทมนตร์)',
  adventure: 'Adventure (ผจญภัย)',
  worldgen: 'World Generation',
  storage: 'Storage (จัดเก็บของ)',
  library: 'Library / API',
  decoration: 'Decoration (ตกแต่ง)',
  management: 'Server Management',
  economy: 'Economy (เศรษฐกิจ)',
  minigame: 'Minigame',
  chat: 'Chat & Social',
  transportation: 'Transportation',
  quests: 'Quests (เควส)',
  lightweight: 'Lightweight (เบาเครื่อง)',
  multiplayer: 'Multiplayer',
  combat: 'Combat (ต่อสู้)',
  equipment: 'Equipment (อุปกรณ์)',
  food: 'Food (อาหาร)',
  mobs: 'Mobs (สัตว์/มอนสเตอร์)',
  social: 'Social',
  cursed: 'Cursed',
  'game-mechanics': 'Game Mechanics',
  'vanilla-like': 'Vanilla-like',
  realistic: 'Realistic',
  simplistic: 'Simplistic',
  themed: 'Themed',
  tweaks: 'Tweaks',
  gui: 'GUI / UI',
  audio: 'Audio (เสียง)',
  'core-shaders': 'Core Shaders',
};

export function formatFacetHeaderLabel(header: string): string {
  const key = String(header || 'categories').trim().toLowerCase();
  if (FACET_HEADER_LABELS[key]) return FACET_HEADER_LABELS[key];
  return key.charAt(0).toUpperCase() + key.slice(1).replace(/[-_]/g, ' ');
}

export function formatCategoryLabel(slug: string): string {
  const key = String(slug || '').trim().toLowerCase();
  if (CATEGORY_LABELS[key]) return CATEGORY_LABELS[key];
  if (/^\d+x[+-]?$/.test(key)) return key;
  return key
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function getDefaultFacetsForType(
  type: ContentType,
): ContentFacetsResponse {
  const rawCats = (CATEGORIES_BY_TYPE[type] || CATEGORIES_BY_TYPE.mod)
    .map((c) => c.id)
    .filter(Boolean);
  const categoriesByHeader: Record<string, string[]> =
    type === 'resourcepack'
      ? {
          categories: rawCats,
          resolutions: ['8x-', '16x', '32x', '48x', '64x', '128x', '256x', '512x+'],
          features: ['audio', 'blocks', 'combat', 'core-shaders', 'entities', 'environment', 'equipment', 'fonts', 'gui', 'items', 'locale', 'models'],
        }
      : { categories: rawCats };

  const loaders =
    type === 'plugin'
      ? ['paper', 'purpur', 'spigot', 'bukkit', 'folia', 'velocity']
      : type === 'mod' || type === 'modpack'
        ? ['fabric', 'forge', 'neoforge', 'quilt']
        : type === 'datapack'
          ? ['datapack']
          : [];

  return {
    categoriesByHeader,
    loaders,
    gameVersions: COMMON_MC_VERSIONS.map((v, i) => ({
      version: v,
      type: 'release',
      major: i === 0 || i === 4,
    })),
  };
}

export const CATEGORIES_BY_TYPE: Record<
  ContentType,
  Array<{ id: string; label: string }>
> = {
  mod: [
    { id: '', label: 'ทุกหมวดหมู่' },
    { id: 'optimization', label: 'Optimization (เพิ่ม FPS)' },
    { id: 'utility', label: 'Utility (อรรถประโยชน์)' },
    { id: 'technology', label: 'Technology (เทคโนโลยี)' },
    { id: 'magic', label: 'Magic (เวทมนตร์)' },
    { id: 'adventure', label: 'Adventure (ผจญภัย)' },
    { id: 'worldgen', label: 'World Generation' },
    { id: 'storage', label: 'Storage (จัดเก็บของ)' },
    { id: 'library', label: 'Library / API' },
    { id: 'decoration', label: 'Decoration (ตกแต่ง)' },
    { id: 'management', label: 'Server Management' },
  ],
  plugin: [
    { id: '', label: 'ทุกหมวดหมู่' },
    { id: 'management', label: 'Server Management' },
    { id: 'utility', label: 'Utility (อรรถประโยชน์)' },
    { id: 'economy', label: 'Economy (เศรษฐกิจ)' },
    { id: 'optimization', label: 'Optimization' },
    { id: 'minigame', label: 'Minigame' },
    { id: 'worldgen', label: 'World Generation' },
    { id: 'chat', label: 'Chat & Social' },
  ],
  modpack: [
    { id: '', label: 'ทุกหมวดหมู่' },
    { id: 'optimization', label: 'Optimization' },
    { id: 'adventure', label: 'Adventure (ผจญภัย)' },
    { id: 'technology', label: 'Technology (เทคโนโลยี)' },
    { id: 'magic', label: 'Magic (เวทมนตร์)' },
    { id: 'quests', label: 'Quests (เควส)' },
    { id: 'lightweight', label: 'Lightweight (เบาเครื่อง)' },
    { id: 'multiplayer', label: 'Multiplayer' },
  ],
  datapack: [
    { id: '', label: 'ทุกหมวดหมู่' },
    { id: 'worldgen', label: 'World Generation' },
    { id: 'adventure', label: 'Adventure (ผจญภัย)' },
    { id: 'game-mechanics', label: 'Game Mechanics' },
    { id: 'utility', label: 'Utility' },
    { id: 'optimization', label: 'Optimization' },
  ],
  resourcepack: [
    { id: '', label: 'ทุกหมวดหมู่' },
    { id: 'vanilla-like', label: 'Vanilla-like' },
    { id: 'realistic', label: 'Realistic' },
    { id: 'simplistic', label: 'Simplistic' },
    { id: 'gui', label: 'GUI / UI' },
    { id: 'utility', label: 'Utility' },
    { id: 'audio', label: 'Audio' },
  ],
};

export function getSmartDefaultContentType(loader?: string | null): ContentType {
  const lower = String(loader || '').trim().toLowerCase();
  if (
    lower === 'paper' ||
    lower === 'spigot' ||
    lower === 'purpur' ||
    lower === 'bukkit'
  ) {
    return 'plugin';
  }
  if (lower === 'vanilla') {
    return 'datapack';
  }
  return 'mod';
}

export function getTypeMismatchNotice(
  selectedType: ContentType,
  serverLoader?: string | null,
): string | null {
  const lower = String(serverLoader || '').trim().toLowerCase();
  if (!lower) return null;

  const isPluginServer =
    lower === 'paper' ||
    lower === 'spigot' ||
    lower === 'purpur' ||
    lower === 'bukkit';
  const isModServer =
    lower === 'fabric' ||
    lower === 'forge' ||
    lower === 'neoforge' ||
    lower === 'quilt';

  if (selectedType === 'mod' && (isPluginServer || lower === 'vanilla')) {
    return `เซิร์ฟเวอร์ปัจจุบันใช้ ${serverLoader} ซึ่งไม่โหลด Mods ในโฟลเดอร์ mods/ (แนะนำใช้แท็บ ${
      isPluginServer ? 'Plugins' : 'Datapacks'
    })`;
  }
  if (selectedType === 'plugin' && (isModServer || lower === 'vanilla')) {
    return `เซิร์ฟเวอร์ปัจจุบันใช้ ${serverLoader} ซึ่งไม่รองรับ Plugins (แนะนำใช้แท็บ ${
      isModServer ? 'Mods' : 'Datapacks'
    })`;
  }
  return null;
}

export function formatCompactNumber(value: number): string {
  const num = Number(value || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toLocaleString();
}

export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes || 0));
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('th-TH', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
  });
}

export function formatRelativeOrDate(iso?: string | null): string {
  if (!iso) return '-';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '-';
  const diffMs = Math.max(0, Date.now() - ts);
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 60) {
    return diffMins <= 1 ? 'เมื่อสักครู่' : `${diffMins} นาทีที่แล้ว`;
  }
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return `${diffHours} ชม. ที่แล้ว`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 30) {
    return `${diffDays} วันที่แล้ว`;
  }
  return formatShortDate(iso);
}

const LOADER_BADGE_MAP: Record<string, string> = {
  fabric: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
  forge: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
  neoforge: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  quilt: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
  paper: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  purpur: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
  spigot: 'bg-lime-500/15 text-lime-300 border-lime-500/35',
  bukkit: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  folia: 'bg-teal-500/15 text-teal-300 border-teal-500/35',
  velocity: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
};

export function getLoaderBadgeClass(loader: string): string {
  return (
    LOADER_BADGE_MAP[String(loader || '').trim().toLowerCase()] ||
    'bg-slate-800/80 text-slate-300 border-slate-700'
  );
}

export function formatLoaderLabel(loader: string): string {
  const low = String(loader || '').trim().toLowerCase();
  if (low === 'neoforge') return 'NeoForge';
  if (!low) return '-';
  return low.charAt(0).toUpperCase() + low.slice(1);
}

function compareMcVersionsAsc(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export function formatGameVersionRange(versions?: string[]): string {
  if (!Array.isArray(versions) || versions.length === 0) return '';
  const releaseVersions = versions
    .filter((v) => /^\d+\.\d+(?:\.\d+)?$/.test(String(v).trim()))
    .sort(compareMcVersionsAsc);
  const pool =
    releaseVersions.length > 0
      ? releaseVersions
      : [...new Set(versions)].sort(compareMcVersionsAsc);
  if (pool.length === 0) return '';
  if (pool.length === 1) return `MC ${pool[0]}`;
  return `MC ${pool[0]} – ${pool[pool.length - 1]}`;
}

export function getEnvironmentBadge(
  clientSide?: string | null,
  serverSide?: string | null,
): { label: string; className: string; isClientWarning: boolean } {
  const c = String(clientSide || 'unknown').toLowerCase();
  const s = String(serverSide || 'unknown').toLowerCase();

  if (s === 'unsupported') {
    return {
      label: 'Client-only ⚠',
      className: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      isClientWarning: true,
    };
  }
  if (c === 'unsupported') {
    return {
      label: 'Server-only',
      className: 'bg-teal-500/15 text-teal-300 border-teal-500/35',
      isClientWarning: false,
    };
  }
  if (c === 'required' || c === 'optional') {
    return {
      label: 'Server + Client',
      className: 'bg-blue-500/15 text-blue-300 border-blue-500/35',
      isClientWarning: false,
    };
  }
  return {
    label: 'Universal',
    className: 'bg-slate-800 text-slate-300 border-slate-700',
    isClientWarning: false,
  };
}

export function formatSideLabel(value?: string | null): string {
  const v = String(value || '').toLowerCase();
  if (v === 'required') return 'จำเป็น';
  if (v === 'optional') return 'เสริม (Optional)';
  if (v === 'unsupported') return 'ไม่รองรับ (Unsupported)';
  return 'ไม่ระบุ';
}

export function ContentIcon({
  iconUrl,
  alt,
  size = 48,
}: {
  iconUrl?: string | null;
  alt: string;
  size?: 40 | 48 | 56;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [iconUrl]);

  const sizeClass =
    size === 56 ? 'w-14 h-14' : size === 40 ? 'w-10 h-10' : 'w-12 h-12';

  if (!iconUrl || failed) {
    return (
      <div
        className={`${sizeClass} rounded-lg border flex items-center justify-center shrink-0 text-slate-400`}
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-input)',
        }}
        aria-hidden="true"
      >
        <Icons.PackageBox size={Math.round(size * 0.45)} />
      </div>
    );
  }

  return (
    <img
      src={iconUrl}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${sizeClass} rounded-lg border object-cover shrink-0`}
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--bg-input)',
      }}
    />
  );
}
