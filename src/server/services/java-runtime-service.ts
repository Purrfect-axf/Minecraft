import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import util from 'node:util';
import type {
  JavaRuntimeInfo,
  JobProgress,
  ServerJavaStatus,
} from '../../shared/types.ts';
import { fsOpWithRetry, safeUnzip } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ServerInstaller } from './server-installer.ts';
import type { WsHub } from './ws-hub.ts';

const execFileAsync = util.promisify(execFile);

const CACHE_TTL_MS = 30_000;
const CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CATALOG_FALLBACK_TTL_MS = 60_000;
const FALLBACK_INSTALLABLE_MAJORS = [8, 11, 16, 17, 21, 25] as const;
const FALLBACK_LTS_MAJORS = [8, 11, 17, 21, 25] as const;
const ADOPTIUM_RELEASES_URL =
  'https://api.adoptium.net/v3/info/available_releases';

export interface JavaReleaseCatalog {
  installableMajors: number[];
  ltsMajors: number[];
  latestMajor: number;
  latestLtsMajor: number;
  source: 'adoptium' | 'fallback';
}
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'api.adoptium.net',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const SHELL_METACHAR_RE = /[;&|`$<>!\r\n\0]/;
const MODDED_LOADERS = new Set([
  'forge',
  'fabric',
  'quilt',
  'modpack',
  'neoforge',
]);

export interface JavaRequirement {
  minMajor: number;
  recommendedMajor: number;
  maxMajor?: number;
}

export class JavaRuntimeError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'JavaRuntimeError';
    this.status = status;
  }
}

export function getRequiredJavaForMc(gameVersion?: string): JavaRequirement {
  const raw = String(gameVersion || '').trim();
  if (!raw) {
    return { minMajor: 17, recommendedMajor: 21 };
  }

  const match = raw.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) {
    return { minMajor: 17, recommendedMajor: 21 };
  }

  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = match[3] ? Number.parseInt(match[3], 10) : 0;

  if (major >= 26) {
    return { minMajor: 25, recommendedMajor: 25 };
  }

  if (major > 1) {
    return { minMajor: 21, recommendedMajor: 21 };
  }

  if (minor >= 21 || (minor === 20 && patch >= 5)) {
    return { minMajor: 21, recommendedMajor: 21 };
  }

  if (minor >= 18) {
    return { minMajor: 17, recommendedMajor: 17 };
  }

  if (minor === 17) {
    return { minMajor: 16, recommendedMajor: 17 };
  }

  return { minMajor: 8, recommendedMajor: 8, maxMajor: 17 };
}

export function parseJavaMajorVersion(versionOutput: string): number | null {
  const text = String(versionOutput || '');
  if (!text) return null;

  const quoted = text.match(/version\s+"(\d+)(?:\.(\d+))?/i);
  if (quoted) {
    const first = Number.parseInt(quoted[1], 10);
    if (first === 1 && quoted[2]) {
      const legacy = Number.parseInt(quoted[2], 10);
      return Number.isInteger(legacy) && legacy > 0 ? legacy : null;
    }
    return Number.isInteger(first) && first > 0 ? first : null;
  }

  const plain = text.match(/\b(?:openjdk|java)\s+(\d+)(?:\.(\d+))?/i);
  if (plain) {
    const first = Number.parseInt(plain[1], 10);
    if (first === 1 && plain[2]) {
      const legacy = Number.parseInt(plain[2], 10);
      return Number.isInteger(legacy) && legacy > 0 ? legacy : null;
    }
    return Number.isInteger(first) && first > 0 ? first : null;
  }

  return null;
}

function extractVersionText(output: string): string {
  const quoted = output.match(/version\s+"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1].trim();
  const firstLine = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return firstLine || 'unknown';
}

function assertAllowedDownloadUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new JavaRuntimeError('ลิงก์ดาวน์โหลด Java ไม่ถูกต้อง', 502);
  }
  if (parsed.protocol !== 'https:') {
    throw new JavaRuntimeError(
      'ไม่อนุญาตให้ดาวน์โหลด Java จากลิงก์ที่ไม่ใช่ HTTPS',
      400,
    );
  }
  if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new JavaRuntimeError(
      `โดเมนดาวน์โหลด Java ไม่อยู่ในรายการที่อนุญาต (${parsed.hostname})`,
      400,
    );
  }
  return parsed;
}

async function moveDirAtomic(srcDir: string, destDir: string): Promise<void> {
  try {
    await fsOpWithRetry(() => fsp.rename(srcDir, destDir));
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'EXDEV') {
      await fsp.cp(srcDir, destDir, { recursive: true });
      await fsp.rm(srcDir, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

export type ProbeJavaFn = (javaPath: string) => Promise<string>;

async function defaultProbeJava(javaPath: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(javaPath, ['-version'], {
    timeout: 4000,
    windowsHide: true,
  });
  return `${stderr || ''}\n${stdout || ''}`.trim();
}

export class JavaRuntimeService {
  public readonly runtimesDir: string;
  private readonly serverPaths: ServerPaths;
  private readonly serverInstaller: ServerInstaller;
  private readonly wsHub?: WsHub;
  private readonly fetchFn: typeof fetch;
  private readonly probeJavaFn: ProbeJavaFn;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly systemSearchRoots?: string[];
  private readonly includePathJava: boolean;

  private cachedRuntimes: JavaRuntimeInfo[] | null = null;
  private cacheExpiresAt = 0;
  private cachedCatalog: JavaReleaseCatalog | null = null;
  private catalogExpiresAt = 0;
  private readonly installingMajors = new Set<number>();

  constructor({
    dataDir,
    serverPaths,
    serverInstaller,
    wsHub,
    fetchFn = fetch,
    probeJavaFn = defaultProbeJava,
    platform = process.platform,
    arch = process.arch,
    systemSearchRoots,
    includePathJava = true,
  }: {
    dataDir: string;
    serverPaths: ServerPaths;
    serverInstaller: ServerInstaller;
    wsHub?: WsHub;
    fetchFn?: typeof fetch;
    probeJavaFn?: ProbeJavaFn;
    platform?: NodeJS.Platform;
    arch?: string;
    systemSearchRoots?: string[];
    includePathJava?: boolean;
  }) {
    this.runtimesDir = path.resolve(dataDir, 'runtimes');
    this.serverPaths = serverPaths;
    this.serverInstaller = serverInstaller;
    this.wsHub = wsHub;
    this.fetchFn = fetchFn;
    this.probeJavaFn = probeJavaFn;
    this.platform = platform;
    this.arch = arch;
    this.systemSearchRoots = systemSearchRoots;
    this.includePathJava = includePathJava;
  }

  private get javaExeName(): string {
    return this.platform === 'win32' ? 'java.exe' : 'java';
  }

  private normalizePathKey(target: string): string {
    const resolved = path.resolve(target);
    return this.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private buildRuntimeLabel(
    major: number,
    versionText: string,
    source: JavaRuntimeInfo['source'],
  ): string {
    const sourceLabel =
      source === 'managed'
        ? 'ติดตั้งผ่าน Panel'
        : source === 'system'
          ? 'System PATH'
          : 'ตรวจพบในเครื่อง';
    return `Java ${major} (${versionText}) — ${sourceLabel}`;
  }

  private makeRuntimeInfo(
    javaPath: string,
    output: string,
    source: JavaRuntimeInfo['source'],
  ): JavaRuntimeInfo | null {
    const major = parseJavaMajorVersion(output);
    if (major === null) return null;
    const versionText = extractVersionText(output);
    const resolved = path.resolve(javaPath);
    const idHash = crypto
      .createHash('sha1')
      .update(this.normalizePathKey(resolved))
      .digest('hex')
      .slice(0, 10);
    return {
      id: `${source}-${major}-${idHash}`,
      path: resolved,
      major,
      versionText,
      source,
      label: this.buildRuntimeLabel(major, versionText, source),
    };
  }

  private async findJavaExeInHome(homeDir: string): Promise<string | null> {
    const direct = path.join(homeDir, 'bin', this.javaExeName);
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return direct;
    }
    const macContents = path.join(
      homeDir,
      'Contents',
      'Home',
      'bin',
      this.javaExeName,
    );
    if (fs.existsSync(macContents) && fs.statSync(macContents).isFile()) {
      return macContents;
    }
    try {
      const entries = await fsp.readdir(homeDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const subDirect = path.join(homeDir, entry.name, 'bin', this.javaExeName);
        if (fs.existsSync(subDirect) && fs.statSync(subDirect).isFile()) {
          return subDirect;
        }
        const subMac = path.join(
          homeDir,
          entry.name,
          'Contents',
          'Home',
          'bin',
          this.javaExeName,
        );
        if (fs.existsSync(subMac) && fs.statSync(subMac).isFile()) {
          return subMac;
        }
      }
    } catch {
      // Ignore unreadable directory
    }
    return null;
  }

  private async scanWindowsVendorDirs(): Promise<string[]> {
    const roots =
      this.systemSearchRoots !== undefined
        ? this.systemSearchRoots
        : this.platform === 'win32'
          ? [
              path.join(
                process.env.ProgramFiles || 'C:\\Program Files',
                'Eclipse Adoptium',
              ),
              path.join(
                process.env.ProgramFiles || 'C:\\Program Files',
                'Java',
              ),
              path.join(
                process.env.ProgramFiles || 'C:\\Program Files',
                'Microsoft',
              ),
              path.join(
                process.env.ProgramFiles || 'C:\\Program Files',
                'Zulu',
              ),
              path.join(
                process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
                'Java',
              ),
            ]
          : [];

    const found: string[] = [];
    for (const rootDir of roots) {
      if (!fs.existsSync(rootDir)) continue;
      try {
        const directBin = path.join(rootDir, 'bin', this.javaExeName);
        if (fs.existsSync(directBin) && fs.statSync(directBin).isFile()) {
          found.push(directBin);
        }

        const level1 = await fsp.readdir(rootDir, { withFileTypes: true });
        for (const d1 of level1) {
          if (!d1.isDirectory()) continue;
          const p1 = path.join(rootDir, d1.name);
          const exe1 = path.join(p1, 'bin', this.javaExeName);
          if (fs.existsSync(exe1) && fs.statSync(exe1).isFile()) {
            found.push(exe1);
            continue;
          }
          try {
            const level2 = await fsp.readdir(p1, { withFileTypes: true });
            for (const d2 of level2) {
              if (!d2.isDirectory()) continue;
              const exe2 = path.join(p1, d2.name, 'bin', this.javaExeName);
              if (fs.existsSync(exe2) && fs.statSync(exe2).isFile()) {
                found.push(exe2);
              }
            }
          } catch {
            // Ignore unreadable subdir
          }
        }
      } catch {
        // Ignore unreadable root
      }
    }
    return found;
  }

  async getAvailableCatalog(forceRefresh = false): Promise<JavaReleaseCatalog> {
    const now = Date.now();
    if (!forceRefresh && this.cachedCatalog && now < this.catalogExpiresAt) {
      return this.cachedCatalog;
    }

    const fallback: JavaReleaseCatalog = {
      installableMajors: [...FALLBACK_INSTALLABLE_MAJORS],
      ltsMajors: [...FALLBACK_LTS_MAJORS],
      latestMajor: 25,
      latestLtsMajor: 25,
      source: 'fallback',
    };

    try {
      const res = await this.fetchFn(ADOPTIUM_RELEASES_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        this.cachedCatalog = fallback;
        this.catalogExpiresAt = now + CATALOG_FALLBACK_TTL_MS;
        return fallback;
      }

      const data = (await res.json()) as {
        available_releases?: unknown;
        available_lts_releases?: unknown;
        most_recent_feature_release?: unknown;
        most_recent_lts?: unknown;
      };

      const sanitizeMajors = (input: unknown): number[] => {
        if (!Array.isArray(input)) return [];
        const unique = new Set<number>();
        for (const item of input) {
          const n = Number(item);
          if (Number.isInteger(n) && n >= 8 && n <= 99) {
            unique.add(n);
          }
        }
        return [...unique].sort((a, b) => a - b);
      };

      const releases = sanitizeMajors(data?.available_releases);
      if (releases.length === 0) {
        this.cachedCatalog = fallback;
        this.catalogExpiresAt = now + CATALOG_FALLBACK_TTL_MS;
        return fallback;
      }

      const releaseSet = new Set(releases);
      const ltsReleases = sanitizeMajors(data?.available_lts_releases).filter(
        (m) => releaseSet.has(m),
      );
      const rawLatest = Number(data?.most_recent_feature_release);
      const latestMajor =
        Number.isInteger(rawLatest) && releaseSet.has(rawLatest)
          ? rawLatest
          : releases[releases.length - 1];
      const rawLatestLts = Number(data?.most_recent_lts);
      const latestLtsMajor =
        Number.isInteger(rawLatestLts) && releaseSet.has(rawLatestLts)
          ? rawLatestLts
          : ltsReleases.length > 0
            ? ltsReleases[ltsReleases.length - 1]
            : latestMajor;

      const catalog: JavaReleaseCatalog = {
        installableMajors: releases,
        ltsMajors: ltsReleases.length > 0 ? ltsReleases : [latestLtsMajor],
        latestMajor,
        latestLtsMajor,
        source: 'adoptium',
      };
      this.cachedCatalog = catalog;
      this.catalogExpiresAt = now + CATALOG_CACHE_TTL_MS;
      return catalog;
    } catch {
      this.cachedCatalog = fallback;
      this.catalogExpiresAt = now + CATALOG_FALLBACK_TTL_MS;
      return fallback;
    }
  }

  async listRuntimes(forceRefresh = false): Promise<JavaRuntimeInfo[]> {
    const now = Date.now();
    if (forceRefresh) {
      this.catalogExpiresAt = 0;
    }
    if (!forceRefresh && this.cachedRuntimes && now < this.cacheExpiresAt) {
      return this.cachedRuntimes;
    }

    const candidates: Array<{ path: string; source: JavaRuntimeInfo['source'] }> =
      [];

    // 1. Managed runtimes under <dataDir>/runtimes/java-*
    if (fs.existsSync(this.runtimesDir)) {
      try {
        const entries = await fsp.readdir(this.runtimesDir, {
          withFileTypes: true,
        });
        for (const entry of entries) {
          if (!entry.isDirectory() || !entry.name.startsWith('java-')) continue;
          const exe = await this.findJavaExeInHome(
            path.join(this.runtimesDir, entry.name),
          );
          if (exe) {
            candidates.push({ path: exe, source: 'managed' });
          }
        }
      } catch {
        // Ignore unreadable runtimes dir
      }
    }

    // 2. System PATH
    if (this.includePathJava) {
      const pathDirs = String(process.env.PATH || '')
        .split(path.delimiter)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const dir of pathDirs) {
        const exe = path.join(dir, this.javaExeName);
        if (fs.existsSync(exe) && fs.statSync(exe).isFile()) {
          candidates.push({ path: exe, source: 'system' });
        }
      }
    }

    // 3. JAVA_HOME
    if (this.includePathJava && process.env.JAVA_HOME) {
      const exe = path.join(
        process.env.JAVA_HOME,
        'bin',
        this.javaExeName,
      );
      if (fs.existsSync(exe) && fs.statSync(exe).isFile()) {
        candidates.push({ path: exe, source: 'detected' });
      }
    }

    // 4. Standard Windows Java directories (or configured search roots)
    const vendorPaths = await this.scanWindowsVendorDirs();
    for (const exe of vendorPaths) {
      candidates.push({ path: exe, source: 'detected' });
    }

    const seen = new Set<string>();
    const results: JavaRuntimeInfo[] = [];

    for (const candidate of candidates) {
      const key = this.normalizePathKey(candidate.path);
      if (seen.has(key)) continue;
      seen.add(key);

      try {
        const output = await this.probeJavaFn(candidate.path);
        const info = this.makeRuntimeInfo(
          candidate.path,
          output,
          candidate.source,
        );
        if (info) {
          results.push(info);
        }
      } catch {
        // Skip broken or non-probing executables
      }
    }

    const sourceOrder: Record<JavaRuntimeInfo['source'], number> = {
      managed: 0,
      system: 1,
      detected: 2,
    };
    results.sort(
      (a, b) =>
        sourceOrder[a.source] - sourceOrder[b.source] || b.major - a.major,
    );

    this.cachedRuntimes = results;
    this.cacheExpiresAt = Date.now() + CACHE_TTL_MS;
    return results;
  }

  async validateJavaExecutable(javaPath: string): Promise<JavaRuntimeInfo> {
    const raw = String(javaPath || '').trim();
    if (!raw) {
      throw new JavaRuntimeError('กรุณาระบุพาธของไฟล์ Java', 400);
    }
    if (SHELL_METACHAR_RE.test(raw)) {
      throw new JavaRuntimeError('พาธของ Java มีอักขระต้องห้าม', 400);
    }

    const resolved = path.resolve(raw);
    let exePath: string;

    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      const directExe = path.join(resolved, this.javaExeName);
      if (fs.existsSync(directExe) && fs.statSync(directExe).isFile()) {
        exePath = directExe;
      } else {
        const homeExe = await this.findJavaExeInHome(resolved);
        if (!homeExe) {
          throw new JavaRuntimeError(
            'ไม่พบไฟล์ java.exe (หรือ bin/java.exe) ในโฟลเดอร์ที่เลือก',
            400,
          );
        }
        exePath = homeExe;
      }
    } else {
      const base = path.basename(raw).toLowerCase();
      if (base !== 'java' && base !== 'java.exe') {
        throw new JavaRuntimeError(
          'ไฟล์ต้องชื่อ java หรือ java.exe เท่านั้น',
          400,
        );
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new JavaRuntimeError(`ไม่พบไฟล์ Java ที่ระบุ: ${resolved}`, 400);
      }
      exePath = resolved;
    }

    let output: string;
    try {
      output = await this.probeJavaFn(exePath);
    } catch {
      throw new JavaRuntimeError(
        'ไม่สามารถรันไฟล์ Java ที่ระบุได้ (-version ล้มเหลว)',
        400,
      );
    }

    const info = this.makeRuntimeInfo(exePath, output, 'detected');
    if (!info) {
      throw new JavaRuntimeError(
        'ไม่สามารถอ่านเวอร์ชันจากไฟล์ Java ที่ระบุได้',
        400,
      );
    }
    return info;
  }

  private assertServerExists(serverName: string): string {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new JavaRuntimeError('ไม่พบโฟลเดอร์เซิร์ฟเวอร์', 404);
    }
    return serverDir;
  }

  async getServerJavaStatus(
    serverName: string,
    forceRefresh = false,
  ): Promise<ServerJavaStatus> {
    this.assertServerExists(serverName);
    const meta = await this.serverInstaller.getServerMeta(serverName);
    const gameVersion = String(meta?.gameVersion || '');
    const loader = String(meta?.loader || 'vanilla');
    const configuredJavaPath =
      typeof meta?.javaPath === 'string' ? meta.javaPath.trim() : '';

    const req = getRequiredJavaForMc(gameVersion);
    const [runtimes, catalog] = await Promise.all([
      this.listRuntimes(forceRefresh),
      this.getAvailableCatalog(forceRefresh),
    ]);
    const isModdedLegacy =
      req.maxMajor !== undefined &&
      MODDED_LOADERS.has(loader.toLowerCase());

    const checkCompatibility = (
      major: number,
    ): { compatible: boolean; warning: string | null } => {
      if (major < req.minMajor) {
        return {
          compatible: false,
          warning: `เซิร์ฟนี้ต้องใช้ Java ${req.minMajor}+ (กำลังใช้ Java ${major})`,
        };
      }
      if (isModdedLegacy && major >= 17) {
        return {
          compatible: false,
          warning: `MC ${gameVersion} (${loader}) แนะนำ Java 8 เพื่อไม่ให้แครชบน Java ${major}`,
        };
      }
      if (req.maxMajor !== undefined && major > req.maxMajor) {
        return {
          compatible: false,
          warning: `MC ${gameVersion} ไม่รองรับ Java ${major} (แนะนำ Java ${req.recommendedMajor})`,
        };
      }
      return { compatible: true, warning: null };
    };

    let resolvedRuntime: JavaRuntimeInfo | null = null;
    let compatible = false;
    let warning: string | null = null;

    if (configuredJavaPath && configuredJavaPath.toLowerCase() !== 'auto') {
      const cfgKey = this.normalizePathKey(configuredJavaPath);
      const matched =
        runtimes.find((r) => this.normalizePathKey(r.path) === cfgKey) ?? null;
      if (matched) {
        resolvedRuntime = matched;
        const cmp = checkCompatibility(matched.major);
        compatible = cmp.compatible;
        warning = cmp.warning;
      } else {
        try {
          const validated = await this.validateJavaExecutable(configuredJavaPath);
          resolvedRuntime = validated;
          const cmp = checkCompatibility(validated.major);
          compatible = cmp.compatible;
          warning = cmp.warning;
        } catch {
          resolvedRuntime = null;
          compatible = false;
          warning = 'ไม่พบไฟล์ Java ที่ตั้งค่าไว้ กรุณาเลือกใหม่หรือตั้งเป็นอัตโนมัติ';
        }
      }
    } else {
      const recommendedMatch = runtimes.find(
        (r) =>
          r.major === req.recommendedMajor && checkCompatibility(r.major).compatible,
      );
      const compatibleMatch = runtimes.find(
        (r) => checkCompatibility(r.major).compatible,
      );
      const fallbackSystem =
        runtimes.find((r) => r.source === 'system') ?? runtimes[0] ?? null;

      resolvedRuntime = recommendedMatch ?? compatibleMatch ?? fallbackSystem;
      if (resolvedRuntime) {
        const cmp = checkCompatibility(resolvedRuntime.major);
        compatible = cmp.compatible;
        warning = cmp.warning;
      } else {
        compatible = false;
        warning = `เซิร์ฟนี้ต้องใช้ Java ${req.recommendedMajor} แต่ยังไม่พบในเครื่อง`;
      }
    }

    return {
      serverName,
      gameVersion,
      loader,
      requiredMinMajor: req.minMajor,
      recommendedMajor: req.recommendedMajor,
      ...(req.maxMajor !== undefined ? { maxMajor: req.maxMajor } : {}),
      configuredJavaPath,
      resolvedRuntime,
      compatible,
      warning,
      runtimes,
      installableMajors: [...catalog.installableMajors],
      ltsMajors: [...catalog.ltsMajors],
      latestMajor: catalog.latestMajor,
      latestLtsMajor: catalog.latestLtsMajor,
      catalogSource: catalog.source,
    };
  }

  async resolveJavaForServer(serverName: string): Promise<string | null> {
    const status = await this.getServerJavaStatus(serverName);
    return status.resolvedRuntime?.path ?? null;
  }

  async deleteManagedJava(
    major: number,
    options: { isServerRunning?: (serverName: string) => boolean } = {},
  ): Promise<{ deletedMajor: number; deletedPath: string }> {
    if (!Number.isInteger(major) || major < 1 || major > 99) {
      throw new JavaRuntimeError(`เวอร์ชัน Java ไม่ถูกต้อง (${major})`, 400);
    }
    if (this.installingMajors.has(major)) {
      throw new JavaRuntimeError(
        `กำลังติดตั้ง Java ${major} อยู่ ไม่สามารถลบในขณะนี้ได้`,
        409,
      );
    }

    const targetDir = path.resolve(this.runtimesDir, `java-${major}`);
    const rel = path.relative(this.runtimesDir, targetDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new JavaRuntimeError('เส้นทาง Java Runtime ไม่ถูกต้อง', 400);
    }
    if (!fs.existsSync(targetDir)) {
      throw new JavaRuntimeError(
        `ไม่พบ Java ${major} ที่ติดตั้งผ่านโปรแกรม`,
        404,
      );
    }

    if (options.isServerRunning && fs.existsSync(this.serverPaths.root)) {
      const targetKey = this.normalizePathKey(targetDir);
      const targetPrefix = targetKey.endsWith(path.sep)
        ? targetKey
        : `${targetKey}${path.sep}`;
      const entries = await fsp.readdir(this.serverPaths.root, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (!options.isServerRunning(entry.name)) continue;
        try {
          const resolvedPath = await this.resolveJavaForServer(entry.name);
          if (resolvedPath) {
            const key = this.normalizePathKey(resolvedPath);
            if (key === targetKey || key.startsWith(targetPrefix)) {
              throw new JavaRuntimeError(
                `ไม่สามารถลบ Java ${major} ได้ เนื่องจากเซิร์ฟเวอร์ "${entry.name}" กำลังใช้งานอยู่`,
                409,
              );
            }
          }
        } catch (err) {
          if (err instanceof JavaRuntimeError) throw err;
        }
      }
    }

    await fsOpWithRetry(() => fsp.rm(targetDir, { recursive: true, force: true }));
    this.cachedRuntimes = null;
    this.cacheExpiresAt = 0;
    return { deletedMajor: major, deletedPath: targetDir };
  }

  async setServerJavaPath(
    serverName: string,
    javaPath: string,
  ): Promise<ServerJavaStatus> {
    const serverDir = this.assertServerExists(serverName);
    const cleaned = String(javaPath || '').trim();
    const existingMeta =
      (await this.serverInstaller.getServerMeta(serverName)) || {};

    const nextMeta: Record<string, unknown> = { ...existingMeta };
    if (!cleaned || cleaned.toLowerCase() === 'auto') {
      delete nextMeta.javaPath;
    } else {
      const validated = await this.validateJavaExecutable(cleaned);
      nextMeta.javaPath = validated.path;
    }

    const metaPath = path.join(serverDir, '.panel-meta.json');
    await fsp.writeFile(
      metaPath,
      JSON.stringify(nextMeta, null, 2),
      'utf8',
    );

    return this.getServerJavaStatus(serverName);
  }

  private emitInstallJob(job: JobProgress): void {
    this.wsHub?.broadcastAll({ type: 'job:progress', job });
  }

  async installManagedJava(major: number): Promise<JavaRuntimeInfo> {
    if (!Number.isInteger(major) || major < 8 || major > 99) {
      throw new JavaRuntimeError('เวอร์ชัน Java ที่ระบุไม่ถูกต้อง', 400);
    }
    const catalog = await this.getAvailableCatalog();
    if (!catalog.installableMajors.includes(major)) {
      throw new JavaRuntimeError(
        `ไม่รองรับการติดตั้ง Java ${major} (รองรับ: ${catalog.installableMajors.join(', ')})`,
        400,
      );
    }
    if (this.installingMajors.has(major)) {
      throw new JavaRuntimeError(`กำลังติดตั้ง Java ${major} อยู่แล้ว`, 409);
    }

    this.installingMajors.add(major);
    const now = Date.now();
    const job: JobProgress = {
      id: `java-${major}-${now}`,
      kind: 'java_install',
      serverName: 'system',
      status: 'pending',
      step: `เตรียมติดตั้ง Java ${major}`,
      progress: 5,
      message: `กำลังค้นหาแพ็กเกจ Java ${major} จาก Adoptium...`,
      error: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    this.emitInstallJob(job);

    const updateProgress = (patch: Partial<JobProgress>) => {
      Object.assign(job, patch, { updatedAt: Date.now() });
      this.emitInstallJob({ ...job });
    };

    const tempRoot = path.join(
      this.runtimesDir,
      `.tmp-java-${major}-${crypto.randomUUID()}`,
    );

    try {
      const adoptiumOs =
        this.platform === 'win32'
          ? 'windows'
          : this.platform === 'darwin'
            ? 'mac'
            : 'linux';
      const adoptiumArch =
        this.arch === 'arm64'
          ? 'aarch64'
          : this.arch === 'ia32'
            ? 'x32'
            : 'x64';

      const queryAssets = async (imageType: 'jre' | 'jdk') => {
        const apiUrl = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${adoptiumArch}&image_type=${imageType}&os=${adoptiumOs}&vendor=eclipse`;
        const res = await this.fetchFn(apiUrl, {
          headers: { Accept: 'application/json' },
        });
        if (res.status === 404) return [];
        if (!res.ok) {
          throw new JavaRuntimeError(
            `โหลดข้อมูล Adoptium API ไม่สำเร็จ (HTTP ${res.status})`,
            502,
          );
        }
        const data = (await res.json()) as Array<{
          binary?: {
            package?: {
              link?: string;
              checksum?: string;
              name?: string;
            };
          };
        }>;
        return Array.isArray(data) ? data : [];
      };

      let assets = await queryAssets('jre');
      if (assets.length === 0) {
        assets = await queryAssets('jdk');
      }

      const pkg = assets[0]?.binary?.package;
      if (!pkg?.link || !pkg.checksum) {
        throw new JavaRuntimeError(
          `ไม่พบไฟล์ติดตั้ง Java ${major} สำหรับระบบนี้`,
          404,
        );
      }

      const downloadUrl = assertAllowedDownloadUrl(pkg.link);
      const expectedChecksum = String(pkg.checksum).trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expectedChecksum)) {
        throw new JavaRuntimeError('ข้อมูล SHA-256 ของ Java ไม่ถูกต้อง', 502);
      }

      updateProgress({
        status: 'downloading',
        step: `กำลังดาวน์โหลด Java ${major}`,
        progress: 25,
        message: pkg.name || `Java ${major}`,
      });

      const downloadRes = await this.fetchFn(downloadUrl.toString());
      if (downloadRes.url) {
        assertAllowedDownloadUrl(downloadRes.url);
      }
      if (!downloadRes.ok) {
        throw new JavaRuntimeError(
          `ดาวน์โหลด Java ${major} ไม่สำเร็จ (HTTP ${downloadRes.status})`,
          502,
        );
      }

      const archiveBuf = Buffer.from(await downloadRes.arrayBuffer());
      const actualSha256 = crypto
        .createHash('sha256')
        .update(archiveBuf)
        .digest('hex')
        .toLowerCase();

      if (actualSha256 !== expectedChecksum) {
        throw new JavaRuntimeError(
          'การตรวจสอบ SHA-256 ของไฟล์ Java ไม่ผ่าน ระบบยกเลิกการติดตั้งแล้ว',
          400,
        );
      }

      updateProgress({
        status: 'installing',
        step: `กำลังแตกไฟล์ Java ${major}`,
        progress: 65,
        message: 'กำลังติดตั้งไฟล์ลงระบบ...',
      });

      await fsp.mkdir(tempRoot, { recursive: true });
      const extractDir = path.join(tempRoot, 'extracted');
      await fsp.mkdir(extractDir, { recursive: true });

      const pkgNameLower = String(
        pkg.name || downloadUrl.pathname || '',
      ).toLowerCase();
      const isZip = pkgNameLower.endsWith('.zip') || this.platform === 'win32';

      if (isZip) {
        const zipPath = path.join(tempRoot, `java-${major}.zip`);
        await fsp.writeFile(zipPath, archiveBuf);
        await safeUnzip(zipPath, extractDir, {
          serverPaths: this.serverPaths,
          maxFiles: 25000,
          maxTotalBytes: 1024 * 1024 * 1024,
          overwrite: true,
        });
      } else {
        const tgzPath = path.join(tempRoot, `java-${major}.tar.gz`);
        await fsp.writeFile(tgzPath, archiveBuf);
        await execFileAsync('tar', ['-xzf', tgzPath, '-C', extractDir], {
          timeout: 120_000,
          windowsHide: true,
        });
      }

      const foundExe = await this.findJavaExeInHome(extractDir);
      if (!foundExe) {
        throw new JavaRuntimeError(
          `ไม่พบไฟล์ ${this.javaExeName} หลังแตกแพ็กเกจ Java ${major}`,
          500,
        );
      }

      const binDir = path.dirname(foundExe);
      const foundHome = path.dirname(binDir);
      const validated = await this.validateJavaExecutable(foundExe);

      const finalDir = path.join(this.runtimesDir, `java-${major}`);
      await fsp.mkdir(this.runtimesDir, { recursive: true });
      if (fs.existsSync(finalDir)) {
        await fsOpWithRetry(() =>
          fsp.rm(finalDir, { recursive: true, force: true }),
        );
      }
      await moveDirAtomic(foundHome, finalDir);

      const finalExe = await this.findJavaExeInHome(finalDir);
      if (!finalExe) {
        throw new JavaRuntimeError(
          'ย้ายไฟล์ Java เสร็จแล้วแต่ไม่พบไฟล์รัน',
          500,
        );
      }

      this.cachedRuntimes = null;
      this.cacheExpiresAt = 0;

      const installedInfo: JavaRuntimeInfo = {
        ...validated,
        id: `managed-${major}`,
        path: path.resolve(finalExe),
        source: 'managed',
        label: this.buildRuntimeLabel(
          validated.major,
          validated.versionText,
          'managed',
        ),
      };

      updateProgress({
        status: 'done',
        step: `ติดตั้ง Java ${major} สำเร็จ`,
        progress: 100,
        message: `พร้อมใช้งาน ${installedInfo.label}`,
        result: { major, path: installedInfo.path },
      });

      return installedInfo;
    } catch (err) {
      updateProgress({
        status: 'error',
        step: `ติดตั้ง Java ${major} ล้มเหลว`,
        error: (err as Error).message,
        message: (err as Error).message,
      });
      throw err;
    } finally {
      this.installingMajors.delete(major);
      if (fs.existsSync(tempRoot)) {
        await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}
