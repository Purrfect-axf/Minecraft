import crypto from 'node:crypto';
import type {
  ContentDependencyInfo,
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentGameVersionTag,
  ContentProjectDetail,
  ContentSearchHit,
  ContentSortOption,
  ContentType,
  ContentVersionFile,
  ContentVersionItem,
  IntegrationTestResult,
} from '../../../shared/types.ts';
import {
  type ContentProvider,
  ContentProviderError,
  type ContentSearchParams,
  type ContentSearchResult,
  type ContentVersionQuery,
} from './types.ts';

const MODRINTH_API_BASE = 'https://api.modrinth.com/v2';
export const MODRINTH_USER_AGENT = 'mc-dashboard-v2/2.0.0 (local-server-panel)';
export const ALLOWED_MODRINTH_CDN_HOSTS = new Set(['cdn.modrinth.com']);

const VALID_SORTS = new Set<ContentSortOption>([
  'relevance',
  'downloads',
  'follows',
  'newest',
  'updated',
]);

const VALID_TYPES = new Set<ContentType>([
  'mod',
  'plugin',
  'modpack',
  'datapack',
  'resourcepack',
]);

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class BoundedTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly nowFn: () => number,
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.nowFn()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.ttlMs <= 0 || this.maxEntries <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: this.nowFn() + this.ttlMs,
    });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export function normalizeContentType(raw: unknown): ContentType {
  const s = String(raw || '').toLowerCase();
  if (VALID_TYPES.has(s as ContentType)) return s as ContentType;
  return 'mod';
}

export function assertAllowedModrinthDownloadUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ContentProviderError('URL ดาวน์โหลดไม่ถูกต้อง', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new ContentProviderError(
      'ไม่อนุญาต URL ที่ไม่ใช่ https:// สำหรับดาวน์โหลดไฟล์เนื้อหา',
      400,
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_MODRINTH_CDN_HOSTS.has(hostname)) {
    throw new ContentProviderError(
      `โดเมนดาวน์โหลดไม่อยู่ในรายการที่อนุญาต: ${hostname}`,
      400,
    );
  }
  return parsed;
}

export function verifyFileHashes(
  buffer: Buffer,
  hashes?: { sha1?: string; sha512?: string; md5?: string },
): void {
  if (!hashes) return;
  if (hashes.sha512) {
    const actual512 = crypto.createHash('sha512').update(buffer).digest('hex');
    if (actual512.toLowerCase() !== String(hashes.sha512).toLowerCase()) {
      throw new ContentProviderError(
        'SHA-512 hash ของไฟล์ที่ดาวน์โหลดไม่ตรงกับข้อมูลจากผู้ให้บริการ',
        400,
      );
    }
  }
  if (hashes.sha1) {
    const actual1 = crypto.createHash('sha1').update(buffer).digest('hex');
    if (actual1.toLowerCase() !== String(hashes.sha1).toLowerCase()) {
      throw new ContentProviderError(
        'SHA-1 hash ของไฟล์ที่ดาวน์โหลดไม่ตรงกับข้อมูลจากผู้ให้บริการ',
        400,
      );
    }
  }
  if (hashes.md5) {
    const actualMd5 = crypto.createHash('md5').update(buffer).digest('hex');
    if (actualMd5.toLowerCase() !== String(hashes.md5).toLowerCase()) {
      throw new ContentProviderError(
        'MD5 hash ของไฟล์ที่ดาวน์โหลดไม่ตรงกับข้อมูลจากผู้ให้บริการ',
        400,
      );
    }
  }
}

interface ModrinthRawSearchHit {
  project_id?: string;
  slug?: string;
  title?: string;
  description?: string;
  author?: string;
  icon_url?: string | null;
  downloads?: number;
  follows?: number;
  categories?: string[];
  display_categories?: string[];
  versions?: string[];
  latest_version?: string | null;
  featured_gallery?: string | null;
  gallery?: string[];
  license?: string | null;
  project_type?: string;
  client_side?: string;
  server_side?: string;
  date_created?: string | null;
  date_modified?: string;
}

interface ModrinthRawMember {
  role?: string;
  ordering?: number;
  user?: {
    username?: string;
    name?: string | null;
  };
}

const MODRINTH_LOADER_NAMES = new Set([
  'fabric',
  'forge',
  'neoforge',
  'quilt',
  'paper',
  'purpur',
  'spigot',
  'bukkit',
  'folia',
  'bungeecord',
  'waterfall',
  'velocity',
  'liteloader',
  'rift',
  'modloader',
  'sponge',
]);

const BUILTIN_CATEGORIES_BY_TYPE: Record<ContentType, Record<string, string[]>> = {
  mod: {
    categories: [
      'optimization',
      'utility',
      'technology',
      'magic',
      'adventure',
      'worldgen',
      'storage',
      'library',
      'decoration',
      'management',
      'equipment',
      'mobs',
      'food',
      'social',
      'cursed',
    ],
  },
  plugin: {
    categories: [
      'management',
      'utility',
      'economy',
      'optimization',
      'minigame',
      'worldgen',
      'chat',
      'transportation',
      'storage',
      'social',
      'adventure',
      'cursed',
    ],
  },
  modpack: {
    categories: [
      'optimization',
      'adventure',
      'technology',
      'magic',
      'quests',
      'lightweight',
      'multiplayer',
      'combat',
      'kitchen-sink',
      'challenging',
    ],
  },
  datapack: {
    categories: [
      'worldgen',
      'adventure',
      'game-mechanics',
      'utility',
      'optimization',
      'decoration',
      'equipment',
      'mobs',
    ],
  },
  resourcepack: {
    categories: [
      'vanilla-like',
      'realistic',
      'simplistic',
      'themed',
      'tweaks',
      'utility',
      'cursed',
    ],
    resolutions: ['8x-', '16x', '32x', '48x', '64x', '128x', '256x', '512x+'],
    features: [
      'audio',
      'blocks',
      'combat',
      'core-shaders',
      'entities',
      'environment',
      'equipment',
      'fonts',
      'gui',
      'items',
      'locale',
      'models',
    ],
  },
};

const BUILTIN_LOADERS_BY_TYPE: Record<ContentType, string[]> = {
  mod: ['fabric', 'forge', 'neoforge', 'quilt'],
  plugin: [
    'paper',
    'purpur',
    'spigot',
    'bukkit',
    'folia',
    'velocity',
    'bungeecord',
    'waterfall',
  ],
  modpack: ['fabric', 'forge', 'neoforge', 'quilt'],
  datapack: ['datapack'],
  resourcepack: [],
};

const BUILTIN_GAME_VERSIONS: ContentGameVersionTag[] = [
  { version: '1.21.5', type: 'release', major: true },
  { version: '1.21.4', type: 'release', major: false },
  { version: '1.21.3', type: 'release', major: false },
  { version: '1.21.1', type: 'release', major: false },
  { version: '1.21', type: 'release', major: true },
  { version: '25w14a', type: 'snapshot', major: false },
  { version: '1.20.6', type: 'release', major: false },
  { version: '1.20.4', type: 'release', major: false },
  { version: '1.20.1', type: 'release', major: false },
  { version: '1.19.4', type: 'release', major: false },
  { version: '1.19.2', type: 'release', major: false },
  { version: '1.18.2', type: 'release', major: false },
  { version: '1.16.5', type: 'release', major: false },
  { version: '1.12.2', type: 'release', major: false },
];

export function getBuiltinContentFacets(
  type: ContentType,
): ContentFacetsResponse {
  const t = normalizeContentType(type);
  const srcCats = BUILTIN_CATEGORIES_BY_TYPE[t] || BUILTIN_CATEGORIES_BY_TYPE.mod;
  const categoriesByHeader: Record<string, string[]> = {};
  for (const [header, items] of Object.entries(srcCats)) {
    categoriesByHeader[header] = [...items];
  }
  return {
    categoriesByHeader,
    loaders: [...(BUILTIN_LOADERS_BY_TYPE[t] || [])],
    gameVersions: BUILTIN_GAME_VERSIONS.map((v) => ({ ...v })),
  };
}

export function normalizeStringList(
  single?: string,
  multi?: string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushRaw = (val?: string) => {
    if (!val) return;
    for (const part of String(val).split(',')) {
      const clean = part.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  };
  pushRaw(single);
  if (Array.isArray(multi)) {
    for (const item of multi) pushRaw(item);
  }
  return out;
}

export function matchesLicenseFilter(
  hitLicense: string | null | undefined,
  filterLicense: string,
): boolean {
  const target = String(filterLicense || '').trim().toLowerCase();
  if (!target) return true;
  const actual = String(hitLicense || '').trim().toLowerCase();
  if (!actual) return false;
  if (target === 'gpl') {
    return /(?:^|[^a-z])(?:a|l)?gpl|gnu/i.test(actual);
  }
  if (target === 'arr') {
    return (
      actual === 'arr' ||
      actual.includes('all rights reserved') ||
      actual.includes('licenseref') ||
      actual.includes('custom') ||
      actual.includes('proprietary')
    );
  }
  if (target === 'mit') {
    return actual.includes('mit');
  }
  if (target === 'apache-2.0') {
    return actual.includes('apache');
  }
  if (target === 'mpl-2.0') {
    return actual.includes('mpl');
  }
  return actual.includes(target);
}

interface ModrinthRawCategoryTag {
  name?: string;
  project_type?: string;
  header?: string;
}

interface ModrinthRawLoaderTag {
  name?: string;
  supported_project_types?: string[];
}

interface ModrinthRawGameVersionTag {
  version?: string;
  version_type?: string;
  major?: boolean;
}

interface ModrinthRawProject {
  id?: string;
  slug?: string;
  title?: string;
  description?: string;
  body?: string;
  team?: string | null;
  icon_url?: string | null;
  downloads?: number;
  followers?: number;
  categories?: string[];
  loaders?: string[];
  game_versions?: string[];
  project_type?: string;
  client_side?: string;
  server_side?: string;
  source_url?: string | null;
  wiki_url?: string | null;
  issues_url?: string | null;
  discord_url?: string | null;
  license?: { id?: string; name?: string } | null;
  gallery?: Array<{
    url?: string;
    featured?: boolean;
    title?: string | null;
    description?: string | null;
    ordering?: number;
  }>;
  published?: string;
  updated?: string;
}

interface ModrinthRawVersion {
  id?: string;
  project_id?: string;
  name?: string;
  version_number?: string;
  version_type?: string;
  loaders?: string[];
  game_versions?: string[];
  featured?: boolean;
  downloads?: number;
  date_published?: string;
  changelog?: string;
  files?: Array<{
    url?: string;
    filename?: string;
    size?: number;
    primary?: boolean;
    hashes?: { sha1?: string; sha512?: string };
  }>;
  dependencies?: Array<{
    project_id?: string | null;
    version_id?: string | null;
    dependency_type?: string;
  }>;
}

export class ModrinthProvider implements ContentProvider {
  public readonly id = 'modrinth' as const;
  public readonly name = 'Modrinth';

  private apiToken: string;
  private readonly cache: BoundedTtlCache<unknown>;
  private readonly facetsCache: BoundedTtlCache<ContentFacetsResponse>;
  private readonly fetchImpl?: typeof fetch;
  private readonly nowFn: () => number;
  private readonly apiBase: string;
  private readonly apiHost: string;

  constructor({
    apiToken = '',
    cacheTtlMs = 90_000,
    facetsCacheTtlMs = 3_600_000,
    maxCacheEntries = 200,
    fetchFn,
    nowFn = () => Date.now(),
    apiBase = MODRINTH_API_BASE,
  }: {
    apiToken?: string;
    cacheTtlMs?: number;
    facetsCacheTtlMs?: number;
    maxCacheEntries?: number;
    fetchFn?: typeof fetch;
    nowFn?: () => number;
    apiBase?: string;
  } = {}) {
    this.apiToken = String(apiToken || '').trim();
    this.nowFn = nowFn;
    this.cache = new BoundedTtlCache(cacheTtlMs, maxCacheEntries, nowFn);
    this.facetsCache = new BoundedTtlCache(facetsCacheTtlMs, 32, nowFn);
    this.fetchImpl = fetchFn;
    this.apiBase = apiBase.replace(/\/+$/, '');
    try {
      this.apiHost = new URL(this.apiBase).hostname.toLowerCase();
    } catch {
      this.apiHost = 'api.modrinth.com';
    }
  }

  setApiToken(token: string): void {
    this.apiToken = String(token || '').trim();
    this.clearCache();
  }

  hasApiToken(): boolean {
    return this.apiToken.length > 0;
  }

  isConfigured(): boolean {
    return true;
  }

  clearCache(): void {
    this.cache.clear();
    this.facetsCache.clear();
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  private async requestFetch(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const fn = this.fetchImpl ?? globalThis.fetch;
    const headers = new Headers(init.headers);
    if (!headers.has('User-Agent')) {
      headers.set('User-Agent', MODRINTH_USER_AGENT);
    }
    let isApiHost = false;
    try {
      isApiHost = new URL(url).hostname.toLowerCase() === this.apiHost;
    } catch {
      isApiHost = false;
    }
    if (isApiHost && this.apiToken && !headers.has('Authorization')) {
      headers.set('Authorization', this.apiToken);
    }
    return fn(url, { ...init, headers });
  }

  async testToken(overrideToken?: string): Promise<IntegrationTestResult> {
    const token = String(
      overrideToken !== undefined ? overrideToken : this.apiToken,
    ).trim();
    if (!token) {
      return {
        ok: false,
        provider: 'modrinth',
        message:
          'ยังไม่ได้ระบุ Modrinth API Token (สามารถใช้งาน Public API โดยไม่ใส่ Token ได้)',
        detail: null,
        httpStatus: null,
      };
    }

    const fn = this.fetchImpl ?? globalThis.fetch;
    try {
      const res = await fn(`${this.apiBase}/user`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': MODRINTH_USER_AGENT,
          Authorization: token,
        },
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        let username = '';
        let name = '';
        try {
          const data = (await res.json()) as {
            username?: string;
            name?: string | null;
          };
          username = String(data?.username || '').trim();
          name = String(data?.name || '').trim();
        } catch {
          // Ignore optional body parse error
        }
        return {
          ok: true,
          provider: 'modrinth',
          message: username
            ? `เชื่อมต่อ Modrinth สำเร็จ (บัญชี: ${username})`
            : 'เชื่อมต่อ Modrinth สำเร็จ',
          detail: name && name !== username ? name : null,
          httpStatus: res.status,
        };
      }

      if (res.status === 401) {
        return {
          ok: false,
          provider: 'modrinth',
          message:
            'Modrinth ปฏิเสธ Token (401) — กรุณาตรวจสอบว่า Token ถูกต้องและยังไม่หมดอายุ',
          detail: null,
          httpStatus: 401,
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          provider: 'modrinth',
          message:
            'Token ไม่มีสิทธิ์ USER_READ (403) — กรุณาเปิดสิทธิ์ Read user data ตอนสร้าง PAT บน Modrinth',
          detail: null,
          httpStatus: 403,
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          provider: 'modrinth',
          message:
            'Modrinth จำกัดคำขอชั่วคราว (429) กรุณารอสักครู่แล้วลองใหม่',
          detail: null,
          httpStatus: 429,
        };
      }

      return {
        ok: false,
        provider: 'modrinth',
        message: `Modrinth API ตอบกลับผิดพลาด (HTTP ${res.status})`,
        detail: null,
        httpStatus: res.status,
      };
    } catch {
      return {
        ok: false,
        provider: 'modrinth',
        message: 'ไม่สามารถเชื่อมต่อ Modrinth API ได้ กรุณาตรวจสอบอินเทอร์เน็ต',
        detail: null,
        httpStatus: null,
      };
    }
  }

  private async fetchJson<T>(url: string, cacheKey?: string): Promise<T> {
    if (cacheKey) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined) return cached as T;
    }

    const res = await this.requestFetch(url);
    if (!res.ok) {
      if (res.status === 404) {
        throw new ContentProviderError('ไม่พบข้อมูลโปรเจกต์บน Modrinth', 404);
      }
      if (res.status === 429) {
        throw new ContentProviderError(
          'ยิงคำขอไปยัง Modrinth เร็วเกินกำหนด กรุณารอสักครู่',
          429,
        );
      }
      throw new ContentProviderError(
        `Modrinth API ตอบกลับผิดพลาด (${res.status})`,
        res.status >= 500 ? 502 : res.status,
      );
    }

    const data = (await res.json()) as T;
    if (cacheKey) {
      this.cache.set(cacheKey, data);
    }
    return data;
  }

  private async tryFetchTagJson<T>(endpoint: string): Promise<T | null> {
    try {
      const res = await this.requestFetch(`${this.apiBase}${endpoint}`);
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  async getFacets(type: ContentType = 'mod'): Promise<ContentFacetsResponse> {
    const normalizedType = normalizeContentType(type);
    const cached = this.facetsCache.get(normalizedType);
    if (cached) return cached;

    const builtin = getBuiltinContentFacets(normalizedType);
    const [rawCats, rawLoaders, rawVersions] = await Promise.all([
      this.tryFetchTagJson<ModrinthRawCategoryTag[]>('/tag/category'),
      this.tryFetchTagJson<ModrinthRawLoaderTag[]>('/tag/loader'),
      this.tryFetchTagJson<ModrinthRawGameVersionTag[]>('/tag/game_version'),
    ]);

    const categoriesByHeader: Record<string, string[]> = {};
    if (Array.isArray(rawCats)) {
      for (const item of rawCats) {
        const pt = String(item?.project_type || '').toLowerCase();
        const name = String(item?.name || '').trim();
        if (!name || pt !== normalizedType) continue;
        if (MODRINTH_LOADER_NAMES.has(name.toLowerCase())) continue;
        const header = String(item?.header || 'categories').trim() || 'categories';
        if (!categoriesByHeader[header]) categoriesByHeader[header] = [];
        if (!categoriesByHeader[header].includes(name)) {
          categoriesByHeader[header].push(name);
        }
      }
    }
    const finalCategoriesByHeader =
      Object.keys(categoriesByHeader).length > 0
        ? categoriesByHeader
        : builtin.categoriesByHeader;

    const loadersSet = new Set<string>();
    if (Array.isArray(rawLoaders) && normalizedType !== 'resourcepack') {
      for (const item of rawLoaders) {
        const name = String(item?.name || '').trim().toLowerCase();
        if (!name || name === 'minecraft') continue;
        const types = Array.isArray(item?.supported_project_types)
          ? item.supported_project_types.map((s) => String(s).toLowerCase())
          : [];
        if (types.includes(normalizedType)) {
          loadersSet.add(name);
        }
      }
    }
    const finalLoaders =
      normalizedType === 'resourcepack'
        ? []
        : loadersSet.size > 0
          ? [...loadersSet]
          : builtin.loaders;

    const gameVersions: ContentGameVersionTag[] = [];
    const seenGv = new Set<string>();
    if (Array.isArray(rawVersions)) {
      for (const item of rawVersions) {
        const version = String(item?.version || '').trim();
        if (!version || seenGv.has(version)) continue;
        seenGv.add(version);
        gameVersions.push({
          version,
          type: String(item?.version_type || 'release').toLowerCase(),
          major: Boolean(item?.major),
        });
      }
    }
    const finalGameVersions =
      gameVersions.length > 0 ? gameVersions : builtin.gameVersions;

    const result: ContentFacetsResponse = {
      categoriesByHeader: finalCategoriesByHeader,
      loaders: finalLoaders,
      gameVersions: finalGameVersions,
    };

    if (
      Array.isArray(rawCats) &&
      Array.isArray(rawLoaders) &&
      Array.isArray(rawVersions)
    ) {
      this.facetsCache.set(normalizedType, result);
    }

    return result;
  }

  async search(params: ContentSearchParams = {}): Promise<ContentSearchResult> {
    const type = params.type ? normalizeContentType(params.type) : 'mod';
    const limit = Math.max(1, Math.min(50, Number(params.limit) || 20));
    const page = Math.max(1, Number(params.page) || 1);
    const sort: ContentSortOption = VALID_SORTS.has(params.sort as ContentSortOption)
      ? (params.sort as ContentSortOption)
      : 'relevance';

    const minDownloads = Math.max(0, Number(params.minDownloads || 0) || 0);
    const authorFilter = String(params.author || '').trim().toLowerCase();
    const licenseFilter = String(params.license || '').trim();
    const hasPostFilters =
      minDownloads > 0 || Boolean(authorFilter) || Boolean(licenseFilter);

    const upstreamLimit = hasPostFilters ? Math.max(limit, 50) : limit;
    const upstreamOffset = hasPostFilters ? 0 : (page - 1) * limit;

    const facets: string[][] = [[`project_type:${type}`]];

    const loaderList = normalizeStringList(params.loader, params.loaders).map((l) =>
      l.toLowerCase(),
    );
    if (loaderList.length > 0) {
      facets.push(loaderList.map((l) => `categories:${l}`));
    }

    const categoryList = normalizeStringList(
      params.category,
      params.categories,
    ).map((c) => c.toLowerCase());
    if (categoryList.length > 0) {
      if (params.categoryMode === 'or') {
        facets.push(categoryList.map((c) => `categories:${c}`));
      } else {
        for (const cat of categoryList) {
          facets.push([`categories:${cat}`]);
        }
      }
    }

    const excludeList = normalizeStringList(
      undefined,
      params.excludeCategories,
    ).map((c) => c.toLowerCase());
    for (const exc of excludeList) {
      facets.push([`categories!=${exc}`]);
    }

    const versionList = normalizeStringList(
      params.gameVersion,
      params.gameVersions,
    );
    if (versionList.length > 0) {
      facets.push(versionList.map((gv) => `versions:${gv}`));
    }

    const env: ContentEnvironmentFilter =
      params.environment ?? (params.hideClientOnly ? 'server' : 'all');
    if (env === 'server') {
      facets.push(['server_side:required', 'server_side:optional']);
    } else if (env === 'server_only') {
      facets.push(['server_side:required', 'server_side:optional']);
      facets.push(['client_side:unsupported', 'client_side:optional']);
    } else if (env === 'client_only') {
      facets.push(['server_side:unsupported']);
    } else if (env === 'both_required') {
      facets.push(['server_side:required']);
      facets.push(['client_side:required']);
    }

    if (params.openSourceOnly === true) {
      facets.push(['open_source:true']);
    }

    const updatedWithinDays = Number(params.updatedWithinDays || 0);
    if (Number.isFinite(updatedWithinDays) && updatedWithinDays > 0) {
      const cutoffSec = Math.floor(
        (this.nowFn() - updatedWithinDays * 86_400_000) / 1000,
      );
      facets.push([`date_modified>=${cutoffSec}`]);
    }

    const qs = new URLSearchParams({
      query: String(params.query ?? ''),
      facets: JSON.stringify(facets),
      index: sort,
      offset: String(upstreamOffset),
      limit: String(upstreamLimit),
    });

    const url = `${this.apiBase}/search?${qs.toString()}`;
    const cacheKey = `search:${qs.toString()}`;
    const raw = await this.fetchJson<{
      hits?: ModrinthRawSearchHit[];
      total_hits?: number;
    }>(url, cacheKey);

    let hits: ContentSearchHit[] = (raw.hits || []).map((h) => {
      const rawCats = Array.isArray(h.categories)
        ? h.categories.map((c) => String(c))
        : [];
      const loaders = [...new Set(
        rawCats
          .map((c) => c.toLowerCase())
          .filter((c) => MODRINTH_LOADER_NAMES.has(c)),
      )];
      const rawDisplay = Array.isArray(h.display_categories)
        ? h.display_categories.map((c) => String(c))
        : rawCats;
      const displayCategories = [
        ...new Set(
          rawDisplay.filter(
            (c) => !MODRINTH_LOADER_NAMES.has(c.toLowerCase()),
          ),
        ),
      ];
      const featuredGallery =
        h.featured_gallery ??
        (Array.isArray(h.gallery) && h.gallery.length > 0
          ? String(h.gallery[0])
          : null);

      return {
        id: String(h.project_id || ''),
        slug: String(h.slug || ''),
        provider: 'modrinth',
        title: String(h.title || ''),
        description: String(h.description || ''),
        author: String(h.author || ''),
        iconUrl: h.icon_url ?? null,
        downloads: Number(h.downloads || 0),
        follows: Number(h.follows || 0),
        categories: rawCats,
        loaders,
        displayCategories,
        gameVersions: Array.isArray(h.versions)
          ? h.versions.map((v) => String(v))
          : [],
        latestVersion: h.latest_version ?? null,
        featuredGallery,
        license: h.license ?? null,
        dateCreated: h.date_created ?? null,
        projectType: normalizeContentType(h.project_type || type),
        clientSide: String(h.client_side || 'unknown'),
        serverSide: String(h.server_side || 'unknown'),
        dateModified: String(h.date_modified || ''),
      };
    });

    if (hasPostFilters) {
      hits = hits.filter((hit) => {
        if (minDownloads > 0 && hit.downloads < minDownloads) return false;
        if (authorFilter && !hit.author.toLowerCase().includes(authorFilter)) {
          return false;
        }
        if (licenseFilter && !matchesLicenseFilter(hit.license, licenseFilter)) {
          return false;
        }
        return true;
      });
      const startIdx = (page - 1) * limit;
      return {
        hits: hits.slice(startIdx, startIdx + limit),
        totalHits: hits.length,
        page,
        limit,
      };
    }

    return {
      hits,
      totalHits: Number(raw.total_hits ?? hits.length),
      page,
      limit,
    };
  }

  private async getProjectMembers(projectId: string): Promise<string[]> {
    const cacheKey = `members:${projectId}`;
    const cached = this.cache.get(cacheKey);
    if (Array.isArray(cached)) return cached as string[];

    try {
      const cleanId = encodeURIComponent(String(projectId || '').trim());
      const res = await this.requestFetch(
        `${this.apiBase}/project/${cleanId}/members`,
      );
      if (!res.ok) return [];
      const rawList = (await res.json()) as ModrinthRawMember[];
      if (!Array.isArray(rawList)) return [];

      const sorted = [...rawList].sort((a, b) => {
        const aOwner = String(a.role || '').toLowerCase() === 'owner' ? 0 : 1;
        const bOwner = String(b.role || '').toLowerCase() === 'owner' ? 0 : 1;
        if (aOwner !== bOwner) return aOwner - bOwner;
        return Number(a.ordering ?? 0) - Number(b.ordering ?? 0);
      });

      const names: string[] = [];
      for (const m of sorted) {
        const uname = String(m.user?.username || m.user?.name || '').trim();
        if (uname && !names.includes(uname)) {
          names.push(uname);
        }
      }
      this.cache.set(cacheKey, names);
      return names;
    } catch {
      return [];
    }
  }

  private mapProjectDetail(
    raw: ModrinthRawProject,
    members: string[] = [],
  ): ContentProjectDetail {
    const projectType = normalizeContentType(raw.project_type);
    const slugOrId = String(raw.slug || raw.id || '');
    const websiteUrl = slugOrId
      ? `https://modrinth.com/${encodeURIComponent(projectType)}/${encodeURIComponent(slugOrId)}`
      : null;

    return {
      id: String(raw.id || ''),
      slug: String(raw.slug || ''),
      provider: 'modrinth',
      title: String(raw.title || ''),
      description: String(raw.description || ''),
      body: String(raw.body || ''),
      author: members[0] ?? null,
      authors: members,
      iconUrl: raw.icon_url ?? null,
      websiteUrl,
      downloads: Number(raw.downloads || 0),
      followers: Number(raw.followers || 0),
      categories: Array.isArray(raw.categories) ? raw.categories : [],
      loaders: Array.isArray(raw.loaders) ? raw.loaders : [],
      gameVersions: Array.isArray(raw.game_versions) ? raw.game_versions : [],
      projectType,
      clientSide: String(raw.client_side || 'unknown'),
      serverSide: String(raw.server_side || 'unknown'),
      sourceUrl: raw.source_url ?? null,
      wikiUrl: raw.wiki_url ?? null,
      issuesUrl: raw.issues_url ?? null,
      discordUrl: raw.discord_url ?? null,
      license: raw.license?.id
        ? { id: raw.license.id, name: String(raw.license.name || raw.license.id) }
        : null,
      gallery: Array.isArray(raw.gallery)
        ? raw.gallery
            .filter((g) => Boolean(g.url))
            .map((g) => ({
              url: String(g.url),
              featured: Boolean(g.featured),
              title: g.title ?? null,
              description: g.description ?? null,
              ordering: Number(g.ordering ?? 0),
            }))
            .sort((a, b) => a.ordering - b.ordering)
        : [],
      published: String(raw.published || ''),
      updated: String(raw.updated || ''),
    };
  }

  async getProject(projectId: string): Promise<ContentProjectDetail> {
    const cleanId = encodeURIComponent(String(projectId || '').trim());
    const url = `${this.apiBase}/project/${cleanId}`;
    const [raw, members] = await Promise.all([
      this.fetchJson<ModrinthRawProject>(url, `project:${projectId}`),
      this.getProjectMembers(projectId),
    ]);
    return this.mapProjectDetail(raw, members);
  }

  async getProjectsBatch(
    projectIds: string[],
  ): Promise<Map<string, ContentProjectDetail>> {
    const result = new Map<string, ContentProjectDetail>();
    const missing: string[] = [];

    for (const id of projectIds) {
      if (!id) continue;
      const cached = this.cache.get(`project:${id}`) as ModrinthRawProject | undefined;
      if (cached) {
        result.set(id, this.mapProjectDetail(cached));
      } else if (!missing.includes(id)) {
        missing.push(id);
      }
    }

    if (missing.length === 0) return result;

    try {
      const qs = new URLSearchParams({ ids: JSON.stringify(missing) });
      const res = await this.requestFetch(`${this.apiBase}/projects?${qs.toString()}`);
      if (res.ok) {
        const list = (await res.json()) as ModrinthRawProject[];
        if (Array.isArray(list)) {
          for (const raw of list) {
            if (!raw.id) continue;
            this.cache.set(`project:${raw.id}`, raw);
            result.set(raw.id, this.mapProjectDetail(raw));
          }
          return result;
        }
      }
    } catch {
      // Fall back to individual project fetches
    }

    await Promise.all(
      missing.map(async (id) => {
        try {
          const detail = await this.getProject(id);
          if (detail.id) {
            result.set(id, detail);
          }
        } catch {
          // Ignore unresolvable dependency project
        }
      }),
    );

    return result;
  }

  async getVersions(
    projectId: string,
    query: ContentVersionQuery = {},
  ): Promise<ContentVersionItem[]> {
    const params = new URLSearchParams();
    if (query.loader && query.loader.trim()) {
      params.set('loaders', JSON.stringify([query.loader.trim().toLowerCase()]));
    }
    if (query.gameVersion && query.gameVersion.trim()) {
      params.set('game_versions', JSON.stringify([query.gameVersion.trim()]));
    }
    if (query.featuredOnly) {
      params.set('featured', 'true');
    }

    const qs = params.toString();
    const url = `${this.apiBase}/project/${encodeURIComponent(
      projectId,
    )}/version${qs ? `?${qs}` : ''}`;
    const cacheKey = `versions:${projectId}:${qs}`;

    const rawList = await this.fetchJson<ModrinthRawVersion[]>(url, cacheKey);
    if (!Array.isArray(rawList)) return [];

    // Resolve unique dependency metadata in batch (with cache)
    const depIds = new Set<string>();
    for (const ver of rawList) {
      for (const dep of ver.dependencies || []) {
        if (dep.project_id) depIds.add(dep.project_id);
      }
    }
    const depProjects = await this.getProjectsBatch([...depIds]);

    return rawList.map((v) => {
      const files: ContentVersionFile[] = (v.files || [])
        .filter((f) => Boolean(f.url && f.filename))
        .map((f) => ({
          url: String(f.url),
          filename: String(f.filename),
          size: Number(f.size || 0),
          primary: Boolean(f.primary),
          hashes: {
            sha1: f.hashes?.sha1,
            sha512: f.hashes?.sha512,
          },
        }));

      const dependencies: ContentDependencyInfo[] = (v.dependencies || [])
        .filter((d) => Boolean(d.project_id))
        .map((d) => {
          const pid = String(d.project_id);
          const meta = depProjects.get(pid);
          const depType =
            d.dependency_type === 'required' ||
            d.dependency_type === 'optional' ||
            d.dependency_type === 'incompatible' ||
            d.dependency_type === 'embedded'
              ? d.dependency_type
              : 'optional';
          return {
            projectId: pid,
            versionId: d.version_id ?? null,
            dependencyType: depType,
            title: meta?.title || pid,
            slug: meta?.slug || null,
            iconUrl: meta?.iconUrl ?? null,
            projectType: meta?.projectType ?? null,
            clientSide: meta?.clientSide ?? null,
            serverSide: meta?.serverSide ?? null,
          };
        });

      return {
        id: String(v.id || ''),
        projectId: String(v.project_id || projectId),
        name: String(v.name || v.version_number || ''),
        versionNumber: String(v.version_number || ''),
        versionType: String(v.version_type || 'release'),
        loaders: Array.isArray(v.loaders) ? v.loaders : [],
        gameVersions: Array.isArray(v.game_versions) ? v.game_versions : [],
        featured: Boolean(v.featured),
        downloads: Number(v.downloads || 0),
        datePublished: String(v.date_published || ''),
        changelog: String(v.changelog || ''),
        files,
        dependencies,
      };
    });
  }

  async getVersionById(versionId: string): Promise<ContentVersionItem> {
    const url = `${this.apiBase}/version/${encodeURIComponent(versionId)}`;
    const raw = await this.fetchJson<ModrinthRawVersion>(
      url,
      `version:${versionId}`,
    );

    const depIds = (raw.dependencies || [])
      .map((d) => d.project_id)
      .filter((x): x is string => Boolean(x));
    const depProjects = await this.getProjectsBatch(depIds);

    return {
      id: String(raw.id || versionId),
      projectId: String(raw.project_id || ''),
      name: String(raw.name || raw.version_number || ''),
      versionNumber: String(raw.version_number || ''),
      versionType: String(raw.version_type || 'release'),
      loaders: Array.isArray(raw.loaders) ? raw.loaders : [],
      gameVersions: Array.isArray(raw.game_versions) ? raw.game_versions : [],
      featured: Boolean(raw.featured),
      downloads: Number(raw.downloads || 0),
      datePublished: String(raw.date_published || ''),
      changelog: String(raw.changelog || ''),
      files: (raw.files || [])
        .filter((f) => Boolean(f.url && f.filename))
        .map((f) => ({
          url: String(f.url),
          filename: String(f.filename),
          size: Number(f.size || 0),
          primary: Boolean(f.primary),
          hashes: {
            sha1: f.hashes?.sha1,
            sha512: f.hashes?.sha512,
          },
        })),
      dependencies: (raw.dependencies || [])
        .filter((d) => Boolean(d.project_id))
        .map((d) => {
          const pid = String(d.project_id);
          const meta = depProjects.get(pid);
          const depType =
            d.dependency_type === 'required' ||
            d.dependency_type === 'optional' ||
            d.dependency_type === 'incompatible' ||
            d.dependency_type === 'embedded'
              ? d.dependency_type
              : 'optional';
          return {
            projectId: pid,
            versionId: d.version_id ?? null,
            dependencyType: depType,
            title: meta?.title || pid,
            slug: meta?.slug || null,
            iconUrl: meta?.iconUrl ?? null,
            projectType: meta?.projectType ?? null,
            clientSide: meta?.clientSide ?? null,
            serverSide: meta?.serverSide ?? null,
          };
        }),
    };
  }

  async checkLatestVersion(
    projectId: string,
    query: ContentVersionQuery = {},
  ): Promise<ContentVersionItem | null> {
    const versions = await this.getVersions(projectId, query);
    if (!versions.length) return null;
    const stable = versions.find((v) => v.versionType === 'release');
    return stable || versions[0];
  }

  async downloadFile(
    url: string,
    expectedHashes?: { sha1?: string; sha512?: string },
  ): Promise<Buffer> {
    assertAllowedModrinthDownloadUrl(url);
    const res = await this.requestFetch(url);
    if (res.url) {
      assertAllowedModrinthDownloadUrl(res.url);
    }
    if (!res.ok) {
      throw new ContentProviderError(
        `ดาวน์โหลดไฟล์ล้มเหลว (${res.status})`,
        res.status >= 500 ? 502 : res.status,
      );
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    verifyFileHashes(buffer, expectedHashes);
    return buffer;
  }
}
