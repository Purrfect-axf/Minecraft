import type {
  ContentDependencyInfo,
  ContentFacetsResponse,
  ContentProjectDetail,
  ContentSearchHit,
  ContentSortOption,
  ContentType,
  ContentVersionFile,
  ContentVersionItem,
  IntegrationTestResult,
} from '../../../shared/types.ts';
import {
  BoundedTtlCache,
  MODRINTH_USER_AGENT,
  getBuiltinContentFacets,
  matchesLicenseFilter,
  normalizeContentType,
  normalizeStringList,
  verifyFileHashes,
} from './modrinth-provider.ts';
import {
  type ContentProvider,
  ContentProviderError,
  type ContentSearchParams,
  type ContentSearchResult,
  type ContentVersionQuery,
} from './types.ts';

const CURSEFORGE_API_BASE = 'https://api.curseforge.com/v1';
const CURSEFORGE_GAME_ID_MINECRAFT = 432;

export const CURSEFORGE_CLASS_IDS: Record<ContentType, number> = {
  mod: 6,
  plugin: 5,
  modpack: 4471,
  datapack: 6945,
  resourcepack: 12,
};

const CLASS_ID_TO_TYPE = new Map<number, ContentType>([
  [6, 'mod'],
  [5, 'plugin'],
  [4471, 'modpack'],
  [6945, 'datapack'],
  [12, 'resourcepack'],
]);

export const CURSEFORGE_LOADER_IDS: Record<string, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};

const LOADER_ID_TO_NAME = new Map<number, string>([
  [1, 'forge'],
  [4, 'fabric'],
  [5, 'quilt'],
  [6, 'neoforge'],
]);

const SORT_FIELD_MAP: Record<ContentSortOption, number> = {
  relevance: 1,
  downloads: 6,
  follows: 2,
  newest: 11,
  updated: 3,
};

const EXACT_ALLOWED_CDN_HOSTS = new Set([
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
]);

export function assertAllowedCurseForgeDownloadUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ContentProviderError('URL ดาวน์โหลด CurseForge ไม่ถูกต้อง', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new ContentProviderError(
      'ไม่อนุญาต URL ที่ไม่ใช่ https:// สำหรับดาวน์โหลดไฟล์ CurseForge',
      400,
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  const allowed =
    EXACT_ALLOWED_CDN_HOSTS.has(hostname) || hostname.endsWith('.forgecdn.net');
  if (!allowed) {
    throw new ContentProviderError(
      `โดเมนดาวน์โหลด CurseForge ไม่อยู่ในรายการที่อนุญาต: ${hostname}`,
      400,
    );
  }
  return parsed;
}

function assertNumericProjectId(projectId: string): string {
  const clean = String(projectId || '').trim();
  if (!/^\d+$/.test(clean)) {
    throw new ContentProviderError('รหัสโปรเจกต์ CurseForge ไม่ถูกต้อง', 400);
  }
  return clean;
}

function buildCurseForgeWebsiteUrl(
  slug: string | undefined,
  contentType: ContentType,
  id: number,
): string {
  const safeSlug = String(slug || id).replace(/[^a-zA-Z0-9_-]/g, '-');
  switch (contentType) {
    case 'modpack':
      return `https://www.curseforge.com/minecraft/modpacks/${safeSlug}`;
    case 'datapack':
      return `https://www.curseforge.com/minecraft/data-packs/${safeSlug}`;
    case 'resourcepack':
      return `https://www.curseforge.com/minecraft/texture-packs/${safeSlug}`;
    case 'plugin':
      return `https://www.curseforge.com/minecraft/bukkit-plugins/${safeSlug}`;
    case 'mod':
    default:
      return `https://www.curseforge.com/minecraft/mc-mods/${safeSlug}`;
  }
}

function sanitizeCfHtmlToPlainText(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface CfFileHash {
  value?: string;
  algo?: number; // 1 = Sha1, 2 = Md5
}

interface CfFileDependency {
  modId?: number;
  relationType?: number; // 1=EmbeddedLibrary, 2=OptionalDependency, 3=RequiredDependency, 4=Tool, 5=Incompatible, 6=Include
}

interface CfFile {
  id?: number;
  modId?: number;
  displayName?: string;
  fileName?: string;
  releaseType?: number; // 1=Release, 2=Beta, 3=Alpha
  fileDate?: string;
  fileLength?: number;
  downloadCount?: number;
  downloadUrl?: string | null;
  gameVersions?: string[];
  hashes?: CfFileHash[];
  dependencies?: CfFileDependency[];
}

interface CfMod {
  id?: number;
  gameId?: number;
  classId?: number;
  name?: string;
  slug?: string;
  summary?: string;
  links?: {
    websiteUrl?: string;
    wikiUrl?: string;
    issuesUrl?: string;
    sourceUrl?: string;
  };
  downloadCount?: number;
  thumbsUpCount?: number;
  allowModDistribution?: boolean;
  categories?: Array<{ name?: string; slug?: string }>;
  authors?: Array<{ name?: string }>;
  logo?: { thumbnailUrl?: string; url?: string };
  screenshots?: Array<{ title?: string; description?: string; url?: string }>;
  latestFiles?: CfFile[];
  latestFilesIndexes?: Array<{
    gameVersion?: string;
    modLoader?: number;
  }>;
  dateCreated?: string;
  dateModified?: string;
}

function mapReleaseType(releaseType?: number): string {
  if (releaseType === 2) return 'beta';
  if (releaseType === 3) return 'alpha';
  return 'release';
}

function extractHashes(hashes?: CfFileHash[]): { sha1?: string; md5?: string } {
  const out: { sha1?: string; md5?: string } = {};
  for (const h of hashes || []) {
    if (!h?.value) continue;
    if (h.algo === 1) out.sha1 = String(h.value);
    if (h.algo === 2) out.md5 = String(h.value);
  }
  return out;
}

function extractLoadersFromVersions(versions?: string[]): string[] {
  const set = new Set<string>();
  for (const v of versions || []) {
    const low = String(v).toLowerCase();
    if (low === 'forge' || low === 'fabric' || low === 'quilt' || low === 'neoforge') {
      set.add(low);
    }
  }
  return [...set];
}

function extractGameVersionsOnly(versions?: string[]): string[] {
  return (versions || []).filter((v) => /^\d+\.\d+/.test(String(v)));
}

export class CurseForgeProvider implements ContentProvider {
  public readonly id = 'curseforge' as const;
  public readonly name = 'CurseForge';

  private apiKey: string;
  private readonly cache: BoundedTtlCache<unknown>;
  private readonly facetsCache: BoundedTtlCache<ContentFacetsResponse>;
  private readonly fetchImpl?: typeof fetch;
  private readonly nowFn: () => number;
  private readonly apiBase: string;

  constructor({
    apiKey = '',
    cacheTtlMs = 90_000,
    facetsCacheTtlMs = 3_600_000,
    maxCacheEntries = 200,
    fetchFn,
    nowFn = () => Date.now(),
    apiBase = CURSEFORGE_API_BASE,
  }: {
    apiKey?: string;
    cacheTtlMs?: number;
    facetsCacheTtlMs?: number;
    maxCacheEntries?: number;
    fetchFn?: typeof fetch;
    nowFn?: () => number;
    apiBase?: string;
  } = {}) {
    this.apiKey = String(apiKey || '').trim();
    this.nowFn = nowFn;
    this.cache = new BoundedTtlCache(cacheTtlMs, maxCacheEntries, nowFn);
    this.facetsCache = new BoundedTtlCache(facetsCacheTtlMs, 32, nowFn);
    this.fetchImpl = fetchFn;
    this.apiBase = apiBase.replace(/\/+$/, '');
  }

  setApiKey(key: string): void {
    this.apiKey = String(key || '').trim();
    this.clearCache();
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  async testApiKey(overrideKey?: string): Promise<IntegrationTestResult> {
    const key = String(
      overrideKey !== undefined ? overrideKey : this.apiKey,
    ).trim();
    if (!key) {
      return {
        ok: false,
        provider: 'curseforge',
        message: 'ยังไม่ได้ระบุ CurseForge API Key',
        detail: null,
        httpStatus: null,
      };
    }

    const fn = this.fetchImpl ?? globalThis.fetch;
    try {
      const res = await fn(
        `${this.apiBase}/games/${CURSEFORGE_GAME_ID_MINECRAFT}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': MODRINTH_USER_AGENT,
            'x-api-key': key,
          },
          signal: AbortSignal.timeout(8000),
        },
      );

      if (res.ok) {
        let gameName = '';
        try {
          const json = (await res.json()) as { data?: { name?: string } };
          gameName = String(json?.data?.name || '').trim();
        } catch {
          // Ignore optional body parse error
        }
        return {
          ok: true,
          provider: 'curseforge',
          message: 'เชื่อมต่อ CurseForge API สำเร็จ',
          detail: gameName ? `พร้อมใช้งานสำหรับ ${gameName}` : null,
          httpStatus: res.status,
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          provider: 'curseforge',
          message:
            'CurseForge ปฏิเสธ API Key (403) — กรุณาใช้ Core API Key (60 ตัวอักษร ขึ้นต้นด้วย $2a$10$) จาก console.curseforge.com/#/api-keys',
          detail: null,
          httpStatus: res.status,
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          provider: 'curseforge',
          message:
            'CurseForge จำกัดคำขอชั่วคราว (429) กรุณารอสักครู่แล้วลองใหม่',
          detail: null,
          httpStatus: 429,
        };
      }

      return {
        ok: false,
        provider: 'curseforge',
        message: `ไม่สามารถเชื่อมต่อ CurseForge API ได้ (HTTP ${res.status})`,
        detail: null,
        httpStatus: res.status,
      };
    } catch {
      return {
        ok: false,
        provider: 'curseforge',
        message:
          'ไม่สามารถเชื่อมต่อ CurseForge API ได้ กรุณาตรวจสอบอินเทอร์เน็ต',
        detail: null,
        httpStatus: null,
      };
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.facetsCache.clear();
  }

  async getFacets(type: ContentType = 'mod'): Promise<ContentFacetsResponse> {
    const normalizedType = normalizeContentType(type);
    const cached = this.facetsCache.get(normalizedType);
    if (cached) return cached;
    const facets = getBuiltinContentFacets(normalizedType);
    this.facetsCache.set(normalizedType, facets);
    return facets;
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ContentProviderError(
        'ยังไม่ได้ตั้งค่า CURSEFORGE_API_KEY ในไฟล์ .env',
        503,
      );
    }
  }

  private async requestFetch(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const fn = this.fetchImpl ?? globalThis.fetch;
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    headers.set('User-Agent', MODRINTH_USER_AGENT);
    if (!url.includes('forgecdn.net') && this.isConfigured()) {
      headers.set('x-api-key', this.apiKey);
    }
    return fn(url, { ...init, headers });
  }

  private async fetchApiJson<T>(
    url: string,
    cacheKey: string,
    init: RequestInit = {},
  ): Promise<T> {
    this.assertConfigured();
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached as T;

    let res: Response;
    try {
      res = await this.requestFetch(url, init);
    } catch {
      throw new ContentProviderError(
        'ไม่สามารถเชื่อมต่อ CurseForge API ได้ กรุณาตรวจสอบ CURSEFORGE_API_KEY หรืออินเทอร์เน็ต',
        502,
      );
    }

    if (res.status === 404) {
      throw new ContentProviderError('ไม่พบโปรเจกต์บน CurseForge', 404);
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new ContentProviderError(
          'CurseForge ปฏิเสธ API Key (403) — กรุณาใช้ Core API Key (60 ตัวอักษร ขึ้นต้นด้วย $2a$10$) จาก console.curseforge.com/#/api-keys',
          res.status,
        );
      }
      if (res.status === 429) {
        throw new ContentProviderError(
          'CurseForge จำกัดคำขอชั่วคราว (Rate Limit 429) กรุณารอสักครู่แล้วลองใหม่',
          429,
        );
      }
      const status = res.status >= 500 ? 502 : res.status;
      throw new ContentProviderError(
        `ไม่สามารถเชื่อมต่อ CurseForge API ได้ (HTTP ${res.status}) กรุณาลองใหม่ภายหลัง`,
        status,
      );
    }

    const json = (await res.json()) as { data?: T };
    const data = (json?.data ?? json) as T;
    this.cache.set(cacheKey, data);
    return data;
  }

  private async getModsBatch(
    projectIds: number[],
  ): Promise<Map<number, CfMod>> {
    const out = new Map<number, CfMod>();
    const missing: number[] = [];
    for (const id of projectIds) {
      if (!Number.isInteger(id) || id <= 0) continue;
      const cached = this.cache.get(`cf:mod:${id}`);
      if (cached) {
        out.set(id, cached as CfMod);
      } else {
        missing.push(id);
      }
    }

    if (missing.length > 0) {
      try {
        const res = await this.requestFetch(`${this.apiBase}/mods`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modIds: missing.slice(0, 50) }),
        });
        if (res.ok) {
          const json = (await res.json()) as { data?: CfMod[] };
          for (const item of json?.data || []) {
            if (item?.id) {
              this.cache.set(`cf:mod:${item.id}`, item);
              out.set(item.id, item);
            }
          }
        }
      } catch {
        // Non-fatal dependency metadata failure
      }
    }
    return out;
  }

  async search(params: ContentSearchParams): Promise<ContentSearchResult> {
    this.assertConfigured();
    const limit = Math.min(50, Math.max(1, Number(params.limit) || 20));
    const page = Math.max(1, Number(params.page) || 1);
    const type: ContentType = params.type || 'mod';
    const classId = CURSEFORGE_CLASS_IDS[type] ?? CURSEFORGE_CLASS_IDS.mod;

    const loaderList = normalizeStringList(params.loader, params.loaders).map((l) =>
      l.toLowerCase(),
    );
    const versionList = normalizeStringList(
      params.gameVersion,
      params.gameVersions,
    );
    const categoryList = normalizeStringList(
      params.category,
      params.categories,
    ).map((c) => c.toLowerCase());
    const excludeList = normalizeStringList(
      undefined,
      params.excludeCategories,
    ).map((c) => c.toLowerCase());
    const minDownloads = Math.max(0, Number(params.minDownloads || 0) || 0);
    const updatedWithinDays = Math.max(
      0,
      Number(params.updatedWithinDays || 0) || 0,
    );
    const authorFilter = String(params.author || '').trim().toLowerCase();
    const licenseFilter = String(params.license || '').trim();
    const openSourceOnly = params.openSourceOnly === true;
    const categoryMode = params.categoryMode === 'or' ? 'or' : 'and';

    const hasPostFilters =
      loaderList.length > 1 ||
      versionList.length > 1 ||
      categoryList.length > 0 ||
      excludeList.length > 0 ||
      minDownloads > 0 ||
      updatedWithinDays > 0 ||
      Boolean(authorFilter) ||
      Boolean(licenseFilter) ||
      openSourceOnly;

    const upstreamLimit = hasPostFilters ? Math.max(limit, 50) : limit;
    const upstreamIndex = hasPostFilters ? 0 : (page - 1) * limit;

    const qs = new URLSearchParams({
      gameId: String(CURSEFORGE_GAME_ID_MINECRAFT),
      classId: String(classId),
      sortField: String(SORT_FIELD_MAP[params.sort || 'downloads'] ?? 6),
      sortOrder: 'desc',
      index: String(upstreamIndex),
      pageSize: String(upstreamLimit),
    });

    const queryText = String(params.query || '').trim();
    if (queryText) {
      qs.set('searchFilter', queryText);
    }
    if (versionList.length === 1) {
      qs.set('gameVersion', versionList[0]);
    }
    if (
      loaderList.length === 1 &&
      (type === 'mod' || type === 'modpack') &&
      CURSEFORGE_LOADER_IDS[loaderList[0]]
    ) {
      qs.set('modLoaderType', String(CURSEFORGE_LOADER_IDS[loaderList[0]]));
    }

    const url = `${this.apiBase}/mods/search?${qs.toString()}`;
    const cacheKey = `cf:search:${qs.toString()}`;

    const cached = this.cache.get(cacheKey);
    let raw: {
      data?: CfMod[];
      pagination?: { totalCount?: number };
    };
    if (cached !== undefined) {
      raw = cached as typeof raw;
    } else {
      let res: Response;
      try {
        res = await this.requestFetch(url);
      } catch {
        throw new ContentProviderError(
          'ไม่สามารถเชื่อมต่อ CurseForge API ได้ กรุณาตรวจสอบ CURSEFORGE_API_KEY หรืออินเทอร์เน็ต',
          502,
        );
      }
      if (!res.ok) {
        throw new ContentProviderError(
          'ไม่สามารถเชื่อมต่อ CurseForge API ได้ กรุณาตรวจสอบ CURSEFORGE_API_KEY หรืออินเทอร์เน็ต',
          res.status >= 500 ? 502 : res.status,
        );
      }
      raw = (await res.json()) as typeof raw;
      this.cache.set(cacheKey, raw);
    }

    const cutoffMs =
      updatedWithinDays > 0
        ? this.nowFn() - updatedWithinDays * 86_400_000
        : 0;

    const mapped = (raw.data || []).map((mod) => {
      const modId = Number(mod.id || 0);
      const mappedType = CLASS_ID_TO_TYPE.get(Number(mod.classId)) ?? type;
      const websiteUrl =
        mod.links?.websiteUrl ||
        buildCurseForgeWebsiteUrl(mod.slug, mappedType, modId);
      const hasDownloadableLatest =
        !Array.isArray(mod.latestFiles) ||
        mod.latestFiles.length === 0 ||
        mod.latestFiles.some((f) => Boolean(f.downloadUrl));
      const downloadRestricted =
        mod.allowModDistribution === false || !hasDownloadableLatest;

      const loadersSet = new Set<string>();
      const gameVersionsSet = new Set<string>();
      for (const idx of mod.latestFilesIndexes || []) {
        if (idx.gameVersion) gameVersionsSet.add(idx.gameVersion);
        if (idx.modLoader && LOADER_ID_TO_NAME.has(idx.modLoader)) {
          loadersSet.add(LOADER_ID_TO_NAME.get(idx.modLoader)!);
        }
      }
      for (const f of mod.latestFiles || []) {
        for (const ld of extractLoadersFromVersions(f.gameVersions)) {
          loadersSet.add(ld);
        }
        for (const gv of extractGameVersionsOnly(f.gameVersions)) {
          gameVersionsSet.add(gv);
        }
      }

      const categoryNames = [
        ...new Set(
          (mod.categories || [])
            .map((c) => String(c.name || '').trim())
            .filter(Boolean),
        ),
      ];
      const normalizedCatTokens = new Set<string>();
      for (const c of mod.categories || []) {
        if (c.name) normalizedCatTokens.add(String(c.name).trim().toLowerCase());
        if (c.slug) normalizedCatTokens.add(String(c.slug).trim().toLowerCase());
      }

      const hit: ContentSearchHit = {
        id: String(modId),
        slug: String(mod.slug || modId),
        provider: 'curseforge',
        title: String(mod.name || mod.slug || modId),
        description: String(mod.summary || ''),
        author: String(mod.authors?.[0]?.name || 'CurseForge Creator'),
        iconUrl: mod.logo?.thumbnailUrl || mod.logo?.url || null,
        downloads: Number(mod.downloadCount || 0),
        follows: Number(mod.thumbsUpCount || 0),
        categories: categoryNames,
        displayCategories: categoryNames,
        loaders: [...loadersSet],
        gameVersions: [...gameVersionsSet],
        latestVersion:
          mod.latestFiles?.[0]?.displayName ||
          mod.latestFiles?.[0]?.fileName ||
          null,
        featuredGallery:
          mod.screenshots?.find((s) => Boolean(s.url))?.url || null,
        license: null,
        dateCreated: mod.dateCreated || null,
        projectType: mappedType,
        clientSide: 'optional',
        serverSide: 'optional',
        dateModified: String(mod.dateModified || ''),
        downloadRestricted,
        manualDownloadUrl: websiteUrl,
      };

      return { hit, mod, normalizedCatTokens };
    });

    if (!hasPostFilters) {
      const hits = mapped.map((m) => m.hit);
      return {
        hits,
        totalHits: Number(raw.pagination?.totalCount ?? hits.length),
        page,
        limit,
      };
    }

    const filteredHits = mapped
      .filter(({ hit, mod, normalizedCatTokens }) => {
        if (loaderList.length > 1) {
          const hLoaders = (hit.loaders || []).map((l) => l.toLowerCase());
          if (!loaderList.some((l) => hLoaders.includes(l))) return false;
        }
        if (versionList.length > 1) {
          const hVers = hit.gameVersions || [];
          if (!versionList.some((v) => hVers.includes(v))) return false;
        }
        if (categoryList.length > 0) {
          const matchesCat = (cat: string) =>
            normalizedCatTokens.has(cat) ||
            [...normalizedCatTokens].some(
              (tok) =>
                tok.replace(/[\s_-]+/g, '') === cat.replace(/[\s_-]+/g, ''),
            );
          if (categoryMode === 'or') {
            if (!categoryList.some(matchesCat)) return false;
          } else if (!categoryList.every(matchesCat)) {
            return false;
          }
        }
        if (excludeList.length > 0) {
          const hasExcluded = excludeList.some(
            (exc) =>
              normalizedCatTokens.has(exc) ||
              [...normalizedCatTokens].some(
                (tok) =>
                  tok.replace(/[\s_-]+/g, '') === exc.replace(/[\s_-]+/g, ''),
              ),
          );
          if (hasExcluded) return false;
        }
        if (minDownloads > 0 && hit.downloads < minDownloads) return false;
        if (cutoffMs > 0) {
          const modTs = Date.parse(hit.dateModified || hit.dateCreated || '');
          if (!Number.isNaN(modTs) && modTs < cutoffMs) return false;
        }
        if (authorFilter) {
          const authorMatch =
            hit.author.toLowerCase().includes(authorFilter) ||
            Boolean(
              mod.authors?.some((a) =>
                String(a.name || '').toLowerCase().includes(authorFilter),
              ),
            );
          if (!authorMatch) return false;
        }
        if (openSourceOnly && !mod.links?.sourceUrl) return false;
        if (
          licenseFilter &&
          !matchesLicenseFilter(hit.license, licenseFilter)
        ) {
          return false;
        }
        return true;
      })
      .map((m) => m.hit);

    const startIdx = (page - 1) * limit;
    return {
      hits: filteredHits.slice(startIdx, startIdx + limit),
      totalHits: filteredHits.length,
      page,
      limit,
    };
  }

  async getProject(projectId: string): Promise<ContentProjectDetail> {
    const cleanId = assertNumericProjectId(projectId);
    const mod = await this.fetchApiJson<CfMod>(
      `${this.apiBase}/mods/${cleanId}`,
      `cf:mod:${cleanId}`,
    );

    let descriptionBody = '';
    try {
      const htmlDesc = await this.fetchApiJson<string>(
        `${this.apiBase}/mods/${cleanId}/description`,
        `cf:desc:${cleanId}`,
      );
      descriptionBody = sanitizeCfHtmlToPlainText(String(htmlDesc || ''));
    } catch {
      descriptionBody = String(mod.summary || '');
    }

    const mappedType = CLASS_ID_TO_TYPE.get(Number(mod.classId)) ?? 'mod';
    const websiteUrl =
      mod.links?.websiteUrl ||
      buildCurseForgeWebsiteUrl(mod.slug, mappedType, Number(cleanId));

    const loadersSet = new Set<string>();
    const versionsSet = new Set<string>();
    for (const idx of mod.latestFilesIndexes || []) {
      if (idx.gameVersion) versionsSet.add(idx.gameVersion);
      if (idx.modLoader && LOADER_ID_TO_NAME.has(idx.modLoader)) {
        loadersSet.add(LOADER_ID_TO_NAME.get(idx.modLoader)!);
      }
    }

    const authorNames = (mod.authors || [])
      .map((a) => String(a.name || '').trim())
      .filter(Boolean);

    return {
      id: cleanId,
      slug: String(mod.slug || cleanId),
      provider: 'curseforge',
      title: String(mod.name || mod.slug || cleanId),
      description: String(mod.summary || ''),
      body: descriptionBody || String(mod.summary || ''),
      author: authorNames[0] || null,
      authors: authorNames.length > 0 ? authorNames : undefined,
      iconUrl: mod.logo?.url || mod.logo?.thumbnailUrl || null,
      websiteUrl,
      downloads: Number(mod.downloadCount || 0),
      followers: Number(mod.thumbsUpCount || 0),
      categories: (mod.categories || [])
        .map((c) => String(c.name || '').trim())
        .filter(Boolean),
      loaders: [...loadersSet],
      gameVersions: [...versionsSet],
      projectType: mappedType,
      clientSide: 'optional',
      serverSide: 'optional',
      sourceUrl: mod.links?.sourceUrl || null,
      wikiUrl: mod.links?.wikiUrl || null,
      issuesUrl: mod.links?.issuesUrl || null,
      discordUrl: null,
      license: null,
      gallery: (mod.screenshots || [])
        .filter((s) => Boolean(s.url))
        .map((s, idx) => ({
          url: String(s.url),
          featured: idx === 0,
          title: s.title || null,
          description: s.description || null,
          ordering: idx,
        })),
      published: String(mod.dateCreated || ''),
      updated: String(mod.dateModified || ''),
      manualDownloadUrl: websiteUrl,
    };
  }

  async getVersions(
    projectId: string,
    query: ContentVersionQuery = {},
  ): Promise<ContentVersionItem[]> {
    const cleanId = assertNumericProjectId(projectId);
    const modMeta = await this.fetchApiJson<CfMod>(
      `${this.apiBase}/mods/${cleanId}`,
      `cf:mod:${cleanId}`,
    ).catch(() => null);

    const mappedType = CLASS_ID_TO_TYPE.get(Number(modMeta?.classId)) ?? 'mod';
    const websiteUrl =
      modMeta?.links?.websiteUrl ||
      buildCurseForgeWebsiteUrl(modMeta?.slug, mappedType, Number(cleanId));

    const qs = new URLSearchParams({ pageSize: '50' });
    if (query.gameVersion) qs.set('gameVersion', query.gameVersion);
    const loaderKey = String(query.loader || '').trim().toLowerCase();
    if (CURSEFORGE_LOADER_IDS[loaderKey]) {
      qs.set('modLoaderType', String(CURSEFORGE_LOADER_IDS[loaderKey]));
    }

    const url = `${this.apiBase}/mods/${cleanId}/files?${qs.toString()}`;
    const rawFiles = await this.fetchApiJson<CfFile[]>(
      url,
      `cf:files:${cleanId}:${qs.toString()}`,
    );

    const filesList = Array.isArray(rawFiles) ? rawFiles : [];
    const depIds = new Set<number>();
    for (const f of filesList) {
      for (const d of f.dependencies || []) {
        if (d.modId) depIds.add(d.modId);
      }
    }
    const depMap = await this.getModsBatch([...depIds]);

    return filesList.map((f) => {
      const fileId = String(f.id || '');
      const fileName = String(f.fileName || `${cleanId}-${fileId}.jar`);
      const downloadUrl =
        typeof f.downloadUrl === 'string' && f.downloadUrl.trim().length > 0
          ? f.downloadUrl.trim()
          : null;
      const downloadRestricted = downloadUrl === null;

      const files: ContentVersionFile[] = [
        {
          url: downloadUrl ?? '',
          filename: fileName,
          size: Number(f.fileLength || 0),
          primary: true,
          hashes: extractHashes(f.hashes),
        },
      ];

      const dependencies: ContentDependencyInfo[] = (f.dependencies || [])
        .filter((d) => Boolean(d.modId))
        .map((d) => {
          const depId = Number(d.modId);
          const depMod = depMap.get(depId);
          const rel = d.relationType;
          const dependencyType =
            rel === 3
              ? 'required'
              : rel === 5
                ? 'incompatible'
                : rel === 1
                  ? 'embedded'
                  : 'optional';
          return {
            projectId: String(depId),
            versionId: null,
            dependencyType,
            title: depMod?.name || String(depId),
            slug: depMod?.slug || null,
            iconUrl: depMod?.logo?.thumbnailUrl || depMod?.logo?.url || null,
            projectType:
              CLASS_ID_TO_TYPE.get(Number(depMod?.classId)) ?? 'mod',
            clientSide: 'optional',
            serverSide: 'optional',
          };
        });

      const manualFileUrl = `${websiteUrl.replace(/\/+$/, '')}/files/${fileId}`;

      return {
        id: fileId,
        projectId: cleanId,
        name: String(f.displayName || fileName),
        versionNumber: String(f.displayName || fileName),
        versionType: mapReleaseType(f.releaseType),
        loaders: extractLoadersFromVersions(f.gameVersions),
        gameVersions: extractGameVersionsOnly(f.gameVersions),
        featured: f.releaseType === 1,
        downloads: Number(f.downloadCount || 0),
        datePublished: String(f.fileDate || ''),
        changelog: '',
        files,
        dependencies,
        downloadRestricted,
        manualDownloadUrl: downloadRestricted ? manualFileUrl : websiteUrl,
      };
    });
  }

  async checkLatestVersion(
    projectId: string,
    query: ContentVersionQuery = {},
  ): Promise<ContentVersionItem | null> {
    const versions = await this.getVersions(projectId, query);
    if (!versions.length) return null;
    const stable = versions.find(
      (v) => v.versionType === 'release' && !v.downloadRestricted,
    );
    const anyDownloadable = versions.find((v) => !v.downloadRestricted);
    return stable || anyDownloadable || versions[0];
  }

  async downloadFile(
    url: string,
    expectedHashes?: { sha1?: string; sha512?: string; md5?: string },
  ): Promise<Buffer> {
    assertAllowedCurseForgeDownloadUrl(url);
    const res = await this.requestFetch(url);
    if (res.url) {
      assertAllowedCurseForgeDownloadUrl(res.url);
    }
    if (!res.ok) {
      throw new ContentProviderError(
        `ดาวน์โหลดไฟล์จาก CurseForge ล้มเหลว (${res.status})`,
        res.status >= 500 ? 502 : res.status,
      );
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    verifyFileHashes(buffer, expectedHashes);
    return buffer;
  }
}
