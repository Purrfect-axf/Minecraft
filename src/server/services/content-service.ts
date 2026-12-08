import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ZipArchive } from 'archiver';
import type {
  ClientModlistItem,
  ClientModlistResponse,
  ContentProviderId,
  ContentSortOption,
  ContentType,
  ContentUpdateInfo,
  ContentVersionItem,
  InstalledContentItem,
  JobProgress,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { fsOpWithRetry, safeMoveFile, safeUnzip } from '../lib/fs-utils.ts';
import { readPropertiesFile, updatePropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import {
  CurseForgeProvider,
  assertAllowedCurseForgeDownloadUrl,
} from './content-providers/curseforge-provider.ts';
import {
  type ContentProvider,
  ContentProviderError,
  type ContentSearchParams,
  type ContentVersionQuery,
} from './content-providers/types.ts';
import {
  ModrinthProvider,
  assertAllowedModrinthDownloadUrl,
  getBuiltinContentFacets,
  normalizeContentType,
} from './content-providers/modrinth-provider.ts';
import type { ModService } from './mod-service.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ServerInstaller } from './server-installer.ts';
import type { WsHub } from './ws-hub.ts';

export class ContentConflictError extends Error {
  public readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = 'ContentConflictError';
  }
}

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = 4,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let nextIdx = 0;

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, tasks.length)) },
    async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= tasks.length) break;
        results[idx] = await tasks[idx]();
      }
    },
  );

  await Promise.all(workers);
  return results;
}

interface ModrinthPackIndex {
  name?: string;
  versionId?: string;
  dependencies?: Record<string, string>;
  files?: Array<{
    path?: string;
    hashes?: { sha1?: string; sha512?: string };
    env?: { client?: string; server?: string };
    downloads?: string[];
    fileSize?: number;
  }>;
}

const MAX_CLIENT_PACK_OVERRIDES_BYTES = 300 * 1024 * 1024;

export class ContentService {
  private readonly serverPaths: ServerPaths;
  private readonly db: DashboardDatabase;
  private readonly modrinth: ModrinthProvider;
  private readonly curseforge: CurseForgeProvider;
  private readonly providers = new Map<ContentProviderId, ContentProvider>();
  private readonly modService: ModService;
  private readonly serverInstaller: ServerInstaller;
  private readonly wsHub?: WsHub;
  private readonly notificationBus?: NotificationBus;
  private readonly jobs = new Map<string, JobProgress>();

  constructor({
    serverPaths,
    db,
    modrinthProvider,
    curseforgeProvider,
    modService,
    serverInstaller,
    wsHub,
    notificationBus,
  }: {
    serverPaths: ServerPaths;
    db: DashboardDatabase;
    modrinthProvider?: ModrinthProvider;
    curseforgeProvider?: CurseForgeProvider;
    modService: ModService;
    serverInstaller: ServerInstaller;
    wsHub?: WsHub;
    notificationBus?: NotificationBus;
  }) {
    this.serverPaths = serverPaths;
    this.db = db;
    this.modrinth = modrinthProvider ?? new ModrinthProvider();
    this.curseforge = curseforgeProvider ?? new CurseForgeProvider();
    this.providers.set('modrinth', this.modrinth);
    this.providers.set('curseforge', this.curseforge);
    this.modService = modService;
    this.serverInstaller = serverInstaller;
    this.wsHub = wsHub;
    this.notificationBus = notificationBus;
  }

  getProviders() {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      name: p.name,
      enabled: true,
      configured: p.isConfigured(),
    }));
  }

  getProvider(providerId = 'modrinth'): ContentProvider {
    const provider = this.providers.get(providerId as ContentProviderId);
    if (!provider) {
      throw new ContentProviderError(
        `ไม่รู้จัก Content Provider: ${providerId}`,
        400,
      );
    }
    return provider;
  }

  getJob(jobId: string): JobProgress | null {
    return this.jobs.get(jobId) || null;
  }

  private emitJob(job: JobProgress): void {
    this.wsHub?.broadcastAll({ type: 'job:progress', job });
  }

  private createJob(
    kind: JobProgress['kind'],
    serverName: string,
    step: string,
    message: string,
  ): JobProgress {
    const now = Date.now();
    const job: JobProgress = {
      id: crypto.randomUUID(),
      kind,
      serverName,
      status: 'pending',
      step,
      progress: 0,
      message,
      error: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);
    this.emitJob(job);
    return job;
  }

  private updateJob(jobId: string, patch: Partial<JobProgress>): JobProgress | null {
    const current = this.jobs.get(jobId);
    if (!current) return null;
    const updated: JobProgress = {
      ...current,
      ...patch,
      updatedAt: Date.now(),
    };
    this.jobs.set(jobId, updated);
    this.emitJob(updated);
    return updated;
  }

  async getFacets(providerId: string, type: ContentType) {
    const provider = this.getProvider(providerId || 'modrinth');
    if (typeof provider.getFacets === 'function') {
      return provider.getFacets(type);
    }
    return getBuiltinContentFacets(type);
  }

  async search(
    providerId: string,
    params: ContentSearchParams,
  ) {
    const provider = this.getProvider(providerId || 'modrinth');
    return provider.search(params);
  }

  async getProject(providerId: string, projectId: string) {
    const provider = this.getProvider(providerId || 'modrinth');
    return provider.getProject(projectId);
  }

  async getVersions(
    providerId: string,
    projectId: string,
    query: ContentVersionQuery,
  ) {
    const provider = this.getProvider(providerId || 'modrinth');
    return provider.getVersions(projectId, query);
  }

  private async getServerContext(serverName: string): Promise<{
    serverDir: string;
    levelName: string;
    loader: string | undefined;
    gameVersion: string | undefined;
  }> {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new ContentProviderError('ไม่พบเซิร์ฟเวอร์', 404);
    }

    const [props, meta] = await Promise.all([
      readPropertiesFile(path.join(serverDir, 'server.properties')),
      this.serverInstaller.getServerMeta(serverName),
    ]);

    const levelName = (props['level-name'] || 'world').trim() || 'world';
    const loader =
      typeof meta?.loader === 'string' && meta.loader ? meta.loader : undefined;
    const gameVersion =
      typeof meta?.gameVersion === 'string' && meta.gameVersion
        ? meta.gameVersion
        : undefined;

    return { serverDir, levelName, loader, gameVersion };
  }

  private resolveTargetFolder(
    serverName: string,
    contentType: ContentType,
    levelName: string,
  ): { folderKey: 'mods' | 'plugins' | 'datapacks'; fullPath: string } {
    if (contentType === 'plugin') {
      return {
        folderKey: 'plugins',
        fullPath: this.serverPaths.resolveServerFile(serverName, 'plugins'),
      };
    }
    if (contentType === 'datapack') {
      return {
        folderKey: 'datapacks',
        fullPath: this.serverPaths.resolveServerFile(
          serverName,
          path.join(levelName, 'datapacks'),
        ),
      };
    }
    return {
      folderKey: 'mods',
      fullPath: this.serverPaths.resolveServerFile(serverName, 'mods'),
    };
  }

  private async resolveVersion(
    projectId: string,
    {
      provider = 'modrinth',
      versionId,
      loader,
      gameVersion,
    }: {
      provider?: ContentProviderId;
      versionId?: string;
      loader?: string;
      gameVersion?: string;
    },
  ): Promise<ContentVersionItem> {
    const contentProvider = this.getProvider(provider);
    if (versionId && contentProvider.id === 'modrinth') {
      return this.modrinth.getVersionById(versionId);
    }

    let list = await contentProvider.getVersions(projectId, {
      loader,
      gameVersion,
    });
    if (versionId) {
      const exact = list.find((v) => v.id === versionId);
      if (exact) return exact;
      const all = await contentProvider.getVersions(projectId, {});
      const matchedAll = all.find((v) => v.id === versionId);
      if (matchedAll) return matchedAll;
    }

    if (!list.length && gameVersion) {
      list = await contentProvider.getVersions(projectId, { loader });
    }
    if (!list.length && loader) {
      list = await contentProvider.getVersions(projectId, { gameVersion });
    }
    if (!list.length) {
      list = await contentProvider.getVersions(projectId, {});
    }
    if (!list.length) {
      throw new ContentProviderError(
        `ไม่พบไฟล์เวอร์ชันที่รองรับบน ${contentProvider.name}`,
        404,
      );
    }

    const downloadable = list.filter((v) => !v.downloadRestricted);
    const pool = downloadable.length > 0 ? downloadable : list;
    return pool.find((v) => v.versionType === 'release') || pool[0];
  }

  async installResourcePack({
    serverName,
    provider = 'modrinth',
    projectId,
    versionId,
    requireResourcePack,
    jobId,
  }: {
    serverName: string;
    provider?: ContentProviderId;
    projectId: string;
    versionId?: string;
    requireResourcePack?: boolean;
    jobId?: string;
  }) {
    const contentProvider = this.getProvider(provider);
    const { serverDir, gameVersion } = await this.getServerContext(serverName);
    const activeJobId =
      jobId ??
      this.createJob(
        'content_install',
        serverName,
        'กำลังดึงข้อมูล Resource Pack',
        `กำลังโหลดข้อมูล ${projectId}...`,
      ).id;

    try {
      const project = await contentProvider.getProject(projectId);
      const version = await this.resolveVersion(projectId, {
        provider: contentProvider.id,
        versionId,
        gameVersion,
      });
      if (version.downloadRestricted) {
        throw new ContentProviderError(
          `ผู้สร้างปิดการดาวน์โหลดผ่าน API กรุณาโหลดเองจาก ${version.manualDownloadUrl || 'CurseForge'}`,
          400,
        );
      }
      const primaryFile =
        version.files.find((f) => f.primary) || version.files[0];
      if (!primaryFile || !primaryFile.url) {
        throw new ContentProviderError('ไม่พบไฟล์ Resource Pack ในเวอร์ชันนี้', 404);
      }

      const parsedUrl =
        contentProvider.id === 'curseforge'
          ? assertAllowedCurseForgeDownloadUrl(primaryFile.url)
          : assertAllowedModrinthDownloadUrl(primaryFile.url);
      const safeFileName = this.serverPaths.assertSafeEntryName(
        path.basename(primaryFile.filename),
      );

      this.updateJob(activeJobId, {
        status: 'configuring',
        step: 'กำลังอัปเดต server.properties',
        progress: 70,
        message: `ตั้งค่า resource-pack: ${project.title}`,
      });

      const updates: Record<string, string> = {
        'resource-pack': parsedUrl.toString(),
      };
      if (primaryFile.hashes?.sha1) {
        const sha1 = String(primaryFile.hashes.sha1).trim();
        if (!/^[a-f0-9]{40}$/i.test(sha1)) {
          throw new ContentProviderError('ค่า SHA-1 ของ Resource Pack ไม่ถูกต้อง', 502);
        }
        updates['resource-pack-sha1'] = sha1.toLowerCase();
      }
      if (typeof requireResourcePack === 'boolean') {
        updates['require-resource-pack'] = requireResourcePack ? 'true' : 'false';
      }

      await updatePropertiesFile(
        path.join(serverDir, 'server.properties'),
        updates,
      );

      this.db.upsertInstalledContent({
        serverName,
        folder: 'resourcepacks',
        fileName: safeFileName,
        provider: contentProvider.id,
        projectId: project.id,
        versionId: version.id,
        versionNumber: version.versionNumber,
        title: project.title,
        contentType: 'resourcepack',
      });

      const result = {
        jobId: activeJobId,
        contentType: 'resourcepack' as const,
        projectId: project.id,
        title: project.title,
        fileName: safeFileName,
        versionId: version.id,
        versionNumber: version.versionNumber,
        resourcePackUrl: primaryFile.url,
        resourcePackSha1: primaryFile.hashes?.sha1 || null,
        installedFiles: [] as Array<{ folder: string; fileName: string; title: string }>,
        skippedDependencies: [] as string[],
      };

      this.updateJob(activeJobId, {
        status: 'done',
        step: 'ตั้งค่า Resource Pack สำเร็จ',
        progress: 100,
        message: `ตั้งค่า Resource Pack "${project.title}" ใน server.properties แล้ว`,
        result,
      });

      this.notificationBus?.push(
        'content_install',
        'ตั้งค่า Resource Pack สำเร็จ',
        `ตั้งค่า **${project.title}** บน **${serverName}** แล้ว`,
      );

      return result;
    } catch (err) {
      this.updateJob(activeJobId, {
        status: 'error',
        step: 'ล้มเหลว',
        error: (err as Error).message,
        message: (err as Error).message,
      });
      throw err;
    }
  }

  async installContent({
    serverName,
    provider = 'modrinth',
    projectId,
    versionId,
    loader: loaderOverride,
    gameVersion: gameVersionOverride,
    installDependencies = true,
    dependencyProjectIds,
    requireResourcePack,
    replaceOldFileName,
  }: {
    serverName: string;
    provider?: ContentProviderId;
    projectId: string;
    versionId?: string;
    loader?: string;
    gameVersion?: string;
    installDependencies?: boolean;
    dependencyProjectIds?: string[];
    requireResourcePack?: boolean;
    replaceOldFileName?: string;
  }) {
    const contentProvider = this.getProvider(provider);
    const ctx = await this.getServerContext(serverName);
    const loader = loaderOverride ?? ctx.loader;
    const gameVersion = gameVersionOverride ?? ctx.gameVersion;

    const project = await contentProvider.getProject(projectId);
    if (project.projectType === 'modpack') {
      throw new ContentProviderError(
        'Modpack ต้องติดตั้งแบบสร้างเซิร์ฟเวอร์ใหม่ผ่าน /api/content/install-modpack',
        400,
      );
    }

    const job = this.createJob(
      'content_install',
      serverName,
      `กำลังเตรียมติดตั้ง ${project.title}`,
      `กำลังโหลดข้อมูลเวอร์ชันของ ${project.title}...`,
    );

    if (project.projectType === 'resourcepack') {
      return this.installResourcePack({
        serverName,
        provider: contentProvider.id,
        projectId,
        versionId,
        requireResourcePack,
        jobId: job.id,
      });
    }

    try {
      const rootVersion = await this.resolveVersion(projectId, {
        provider: contentProvider.id,
        versionId,
        loader: project.projectType === 'datapack' ? undefined : loader,
        gameVersion,
      });
      if (rootVersion.downloadRestricted) {
        throw new ContentProviderError(
          `ผู้สร้างปิดการดาวน์โหลดผ่าน API กรุณาโหลดเองจาก ${rootVersion.manualDownloadUrl || project.manualDownloadUrl || 'CurseForge'}`,
          400,
        );
      }

      const dbExisting = this.db.listInstalledContent(serverName);
      const installedProjectIds = new Set(dbExisting.map((r) => r.projectId));

      const visited = new Set<string>([project.id]);
      const allowedRootDeps = Array.isArray(dependencyProjectIds)
        ? new Set(dependencyProjectIds)
        : null;

      interface PendingInstallItem {
        projectId: string;
        title: string;
        contentType: ContentType;
        version: ContentVersionItem;
        isDependency: boolean;
      }

      const plan: PendingInstallItem[] = [];
      const skippedDependencies: string[] = [];

      const collectDependencies = async (
        parentVersion: ContentVersionItem,
        isRootLevel: boolean,
        depth: number,
      ) => {
        if (!installDependencies || depth > 4 || plan.length >= 25) return;

        for (const dep of parentVersion.dependencies) {
          if (dep.dependencyType !== 'required') continue;
          const depId = dep.projectId;
          if (!depId) continue;

          if (isRootLevel && allowedRootDeps && !allowedRootDeps.has(depId)) {
            skippedDependencies.push(depId);
            continue;
          }
          if (visited.has(depId)) {
            continue; // Circular or duplicate dependency guard
          }
          visited.add(depId);

          if (installedProjectIds.has(depId)) {
            skippedDependencies.push(depId);
            continue;
          }

          const depProject = await contentProvider.getProject(depId);
          if (
            depProject.projectType === 'modpack' ||
            depProject.projectType === 'resourcepack'
          ) {
            continue;
          }

          const depVersion = await this.resolveVersion(depId, {
            provider: contentProvider.id,
            versionId: dep.versionId ?? undefined,
            loader: depProject.projectType === 'datapack' ? undefined : loader,
            gameVersion,
          });
          if (depVersion.downloadRestricted) {
            continue;
          }

          plan.push({
            projectId: depProject.id,
            title: depProject.title,
            contentType: depProject.projectType,
            version: depVersion,
            isDependency: true,
          });

          await collectDependencies(depVersion, false, depth + 1);
        }
      };

      await collectDependencies(rootVersion, true, 1);

      plan.push({
        projectId: project.id,
        title: project.title,
        contentType: project.projectType,
        version: rootVersion,
        isDependency: false,
      });

      const installedFiles: Array<{
        folder: string;
        fileName: string;
        title: string;
        projectId: string;
        versionId: string;
        isDependency: boolean;
      }> = [];

      const tempDir = path.join(this.serverPaths.root, '.tmp-uploads');
      await fsp.mkdir(tempDir, { recursive: true });

      for (let i = 0; i < plan.length; i++) {
        const item = plan[i];
        const primaryFile =
          item.version.files.find((f) => f.primary) || item.version.files[0];
        if (!primaryFile) {
          throw new ContentProviderError(
            `ไม่พบไฟล์ดาวน์โหลดสำหรับ ${item.title}`,
            404,
          );
        }

        const safeFileName = this.serverPaths.assertSafeEntryName(
          path.basename(primaryFile.filename),
        );
        const { folderKey, fullPath: destDir } = this.resolveTargetFolder(
          serverName,
          item.contentType,
          ctx.levelName,
        );
        await fsp.mkdir(destDir, { recursive: true });

        const destPath = this.serverPaths.resolveWithin(destDir, safeFileName);
        const disabledPath = this.serverPaths.resolveWithin(
          destDir,
          `${safeFileName}.disabled`,
        );

        // Skip duplicate dependency if already present on disk
        if (
          item.isDependency &&
          (fs.existsSync(destPath) || fs.existsSync(disabledPath))
        ) {
          skippedDependencies.push(item.projectId);
          continue;
        }

        const pct = Math.min(92, Math.round(((i + 1) / plan.length) * 85) + 10);
        this.updateJob(job.id, {
          status: 'downloading',
          step: `กำลังดาวน์โหลด (${i + 1}/${plan.length}): ${item.title}`,
          progress: pct,
          message: `กำลังดาวน์โหลด ${safeFileName}...`,
        });

        const buffer = await contentProvider.downloadFile(
          primaryFile.url,
          primaryFile.hashes,
        );

        const tmpFile = path.join(
          tempDir,
          `${Date.now()}-${crypto.randomUUID()}.part`,
        );
        try {
          await fsp.writeFile(tmpFile, buffer);
          await fsOpWithRetry(() => safeMoveFile(tmpFile, destPath));
        } finally {
          if (fs.existsSync(tmpFile)) {
            await fsp.unlink(tmpFile).catch(() => {});
          }
        }

        // Remove superseded old file if upgrading
        if (!item.isDependency && replaceOldFileName && replaceOldFileName !== safeFileName) {
          const safeOld = this.serverPaths.assertSafeEntryName(replaceOldFileName);
          const oldPath = this.serverPaths.resolveWithin(destDir, safeOld);
          if (fs.existsSync(oldPath)) {
            await fsOpWithRetry(() => fsp.unlink(oldPath)).catch(() => {});
          }
          this.db.deleteInstalledContent(serverName, folderKey, safeOld);
        }

        this.db.upsertInstalledContent({
          serverName,
          folder: folderKey,
          fileName: safeFileName,
          provider: contentProvider.id,
          projectId: item.projectId,
          versionId: item.version.id,
          versionNumber: item.version.versionNumber,
          title: item.title,
          contentType: item.contentType,
        });

        installedFiles.push({
          folder: folderKey,
          fileName: safeFileName,
          title: item.title,
          projectId: item.projectId,
          versionId: item.version.id,
          isDependency: item.isDependency,
        });
      }

      const mainEntry = installedFiles.find((f) => !f.isDependency) || installedFiles[0];
      const result = {
        jobId: job.id,
        contentType: project.projectType,
        projectId: project.id,
        title: project.title,
        fileName: mainEntry?.fileName || '',
        folder: mainEntry?.folder || 'mods',
        versionId: rootVersion.id,
        versionNumber: rootVersion.versionNumber,
        installedFiles,
        skippedDependencies,
      };

      this.updateJob(job.id, {
        status: 'done',
        step: 'ติดตั้งสำเร็จ',
        progress: 100,
        message: `ติดตั้ง "${project.title}" สำเร็จ (${installedFiles.length} ไฟล์)`,
        result,
      });

      this.notificationBus?.push(
        'content_install',
        'ติดตั้งเนื้อหาสำเร็จ',
        `ติดตั้ง **${project.title}** ลง **${serverName}** แล้ว (${installedFiles.length} ไฟล์)`,
      );

      return result;
    } catch (err) {
      this.updateJob(job.id, {
        status: 'error',
        step: 'ติดตั้งล้มเหลว',
        error: (err as Error).message,
        message: (err as Error).message,
      });
      throw err;
    }
  }

  startInstallModpackJob(params: {
    newServerName: string;
    projectId: string;
    versionId?: string;
    ram?: number;
    port?: number;
  }): JobProgress {
    const cleanName = String(params.newServerName || '').trim();
    if (!cleanName || /\s/.test(cleanName)) {
      throw new ContentProviderError('ชื่อเซิร์ฟเวอร์ไม่ถูกต้องหรือมีเว้นวรรค', 400);
    }
    this.serverPaths.assertServerName(cleanName);
    const targetDir = this.serverPaths.resolveServer(cleanName);
    if (fs.existsSync(targetDir)) {
      throw new ContentConflictError(
        `มีเซิร์ฟเวอร์ชื่อ "${cleanName}" อยู่แล้ว (Modpack จะสร้างเซิร์ฟเวอร์ใหม่เสมอ)`,
      );
    }

    const job = this.createJob(
      'modpack_install',
      cleanName,
      'เตรียมติดตั้ง Modpack (.mrpack)',
      `กำลังเริ่มสร้างเซิร์ฟเวอร์ใหม่ "${cleanName}"...`,
    );

    queueMicrotask(() => {
      this.installModpackAsNewServer({
        ...params,
        newServerName: cleanName,
        jobId: job.id,
      }).catch(() => {});
    });

    return job;
  }

  async installModpackAsNewServer({
    newServerName,
    projectId,
    versionId,
    ram = 4,
    port,
    jobId,
  }: {
    newServerName: string;
    projectId: string;
    versionId?: string;
    ram?: number;
    port?: number;
    jobId?: string;
  }) {
    const cleanName = String(newServerName || '').trim();
    if (!cleanName || /\s/.test(cleanName)) {
      throw new ContentProviderError('ชื่อเซิร์ฟเวอร์ไม่ถูกต้องหรือมีเว้นวรรค', 400);
    }
    this.serverPaths.assertServerName(cleanName);
    const newServerDir = this.serverPaths.resolveServer(cleanName);
    if (fs.existsSync(newServerDir)) {
      throw new ContentConflictError(
        `มีเซิร์ฟเวอร์ชื่อ "${cleanName}" อยู่แล้ว (Modpack จะสร้างเซิร์ฟเวอร์ใหม่เสมอ)`,
      );
    }

    const activeJobId =
      jobId ??
      this.createJob(
        'modpack_install',
        cleanName,
        'เตรียมติดตั้ง Modpack (.mrpack)',
        `กำลังเริ่มสร้างเซิร์ฟเวอร์ใหม่ "${cleanName}"...`,
      ).id;

    const tempRoot = path.join(
      this.serverPaths.root,
      '.tmp-uploads',
      `mrpack-${Date.now()}-${crypto.randomUUID()}`,
    );
    const mrpackZipPath = path.join(tempRoot, 'pack.mrpack');
    const extractDir = path.join(tempRoot, 'extracted');

    let serverFolderCreated = false;

    try {
      await fsp.mkdir(tempRoot, { recursive: true });
      const project = await this.modrinth.getProject(projectId);
      const version = await this.resolveVersion(projectId, { versionId });
      const mrpackFile =
        version.files.find((f) => f.filename.toLowerCase().endsWith('.mrpack')) ||
        version.files.find((f) => f.primary) ||
        version.files[0];

      if (!mrpackFile) {
        throw new ContentProviderError('ไม่พบไฟล์ .mrpack ในเวอร์ชันนี้', 404);
      }

      this.updateJob(activeJobId, {
        status: 'downloading',
        step: `กำลังดาวน์โหลด ${mrpackFile.filename}`,
        progress: 12,
        message: `กำลังดาวน์โหลดแพ็ก ${project.title}...`,
      });

      const packBuffer = await this.modrinth.downloadFile(
        mrpackFile.url,
        mrpackFile.hashes,
      );
      await fsp.writeFile(mrpackZipPath, packBuffer);

      await safeUnzip(mrpackZipPath, extractDir, {
        serverPaths: this.serverPaths,
        overwrite: true,
      });

      const indexPath = path.join(extractDir, 'modrinth.index.json');
      if (!fs.existsSync(indexPath)) {
        throw new ContentProviderError('ไฟล์ .mrpack ไม่มี modrinth.index.json', 400);
      }

      const rawIndex = await fsp.readFile(indexPath, 'utf8');
      const index = JSON.parse(
        rawIndex.replace(/^\uFEFF/, ''),
      ) as ModrinthPackIndex;

      const deps = index.dependencies || {};
      const mcVersion = deps.minecraft;
      if (!mcVersion) {
        throw new ContentProviderError(
          'modrinth.index.json ไม่ได้ระบุเวอร์ชัน minecraft',
          400,
        );
      }

      let loader = 'vanilla';
      let targetGameVersion = mcVersion;
      let loaderVersion: string | undefined;

      if (deps['fabric-loader']) {
        loader = 'fabric';
        loaderVersion = deps['fabric-loader'];
      } else if (deps.neoforge) {
        loader = 'neoforge';
        targetGameVersion = deps.neoforge;
      } else if (deps.forge) {
        loader = 'forge';
        loaderVersion = deps.forge;
      }

      const assignedPort = port ?? (await this.serverInstaller.getNextPort());

      this.updateJob(activeJobId, {
        status: 'installing',
        step: `กำลังติดตั้งตัวรัน ${loader} ${targetGameVersion}`,
        progress: 28,
        message: `กำลังเตรียมเซิร์ฟเวอร์ ${loader} (${targetGameVersion})...`,
      });

      await this.serverInstaller.executeCreateServer({
        name: cleanName,
        loader,
        gameVersion: targetGameVersion,
        loaderVersion,
        ram: Number(ram) || 4,
        port: assignedPort,
      });
      serverFolderCreated = true;

      // Download files[] (skip env.server === 'unsupported', enforce path safety + SHA hash)
      const allFiles = Array.isArray(index.files) ? index.files : [];
      const downloadable: Array<{
        relPath: string;
        destPath: string;
        url: string;
        hashes?: { sha1?: string; sha512?: string };
      }> = [];
      let skippedClientOnlyCount = 0;

      for (const f of allFiles) {
        const rel = String(f.path || '');
        if (!rel) continue;
        // Validate path ALWAYS first to fail fast on malicious modrinth.index.json
        const destPath = this.serverPaths.resolveWithin(newServerDir, rel);

        if (f.env?.server === 'unsupported') {
          skippedClientOnlyCount++;
          continue;
        }
        const rawUrl = (f.downloads || []).find((u) => {
          try {
            assertAllowedModrinthDownloadUrl(u);
            return true;
          } catch {
            return false;
          }
        });
        if (!rawUrl) {
          throw new ContentProviderError(
            `ไฟล์ใน Modpack ไม่มีลิงก์ดาวน์โหลดที่ปลอดภัย/อนุญาต: ${rel}`,
            400,
          );
        }
        downloadable.push({
          relPath: rel,
          destPath,
          url: rawUrl,
          hashes: f.hashes,
        });
      }

      let downloadedCount = 0;
      await runWithConcurrency(
        downloadable.map((item) => async () => {
          const buf = await this.modrinth.downloadFile(item.url, item.hashes);
          await fsp.mkdir(path.dirname(item.destPath), { recursive: true });
          await fsp.writeFile(item.destPath, buf);
          downloadedCount++;

          const pct = Math.min(
            82,
            30 + Math.round((downloadedCount / Math.max(1, downloadable.length)) * 50),
          );
          this.updateJob(activeJobId, {
            status: 'downloading',
            step: `กำลังดาวน์โหลดไฟล์ Modpack (${downloadedCount}/${downloadable.length})`,
            progress: pct,
            message: item.relPath,
          });
        }),
        4,
      );

      // Copy overrides/ and server-overrides/ safely into newServerDir
      this.updateJob(activeJobId, {
        status: 'configuring',
        step: 'กำลังคัดลอกไฟล์ overrides และตรวจม็อด',
        progress: 86,
        message: 'กำลังคัดลอกไฟล์ตั้งค่าและสแกนม็อด...',
      });

      const copyOverrideTree = async (overrideFolderName: string) => {
        const rootSrc = path.join(extractDir, overrideFolderName);
        if (!fs.existsSync(rootSrc)) return 0;
        let copied = 0;
        const walkCopy = async (curSrc: string, relBase: string) => {
          const entries = await fsp.readdir(curSrc, { withFileTypes: true });
          for (const entry of entries) {
            const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
            const srcPath = path.join(curSrc, entry.name);
            const destPath = this.serverPaths.resolveWithin(newServerDir, rel);
            if (entry.isDirectory()) {
              await fsp.mkdir(destPath, { recursive: true });
              await walkCopy(srcPath, rel);
            } else if (entry.isFile()) {
              await fsp.mkdir(path.dirname(destPath), { recursive: true });
              await fsp.copyFile(srcPath, destPath);
              copied++;
            }
          }
        };
        await walkCopy(rootSrc, '');
        return copied;
      };

      const overridesCount =
        (await copyOverrideTree('overrides')) +
        (await copyOverrideTree('server-overrides'));

      // Scan client-only and duplicate mods
      const clientReport = await this.modService.scanAndDisableClientOnlyMods(
        newServerDir,
      );
      const dupReport = await this.modService.scanForDuplicateMods(newServerDir);

      // Update .panel-meta.json with modpack provenance while preserving mc version & loader
      const existingMeta =
        (await this.serverInstaller.getServerMeta(cleanName)) || {};
      await fsp.writeFile(
        path.join(newServerDir, '.panel-meta.json'),
        JSON.stringify(
          {
            ...existingMeta,
            modpack: {
              provider: 'modrinth',
              projectId: project.id,
              versionId: version.id,
              title: project.title,
            },
          },
          null,
          2,
        ),
        'utf8',
      );

      this.db.upsertInstalledContent({
        serverName: cleanName,
        folder: 'modpacks',
        fileName: this.serverPaths.assertSafeEntryName(
          path.basename(mrpackFile.filename),
        ),
        provider: 'modrinth',
        projectId: project.id,
        versionId: version.id,
        versionNumber: version.versionNumber,
        title: project.title,
        contentType: 'modpack',
      });

      const result = {
        jobId: activeJobId,
        serverName: cleanName,
        port: assignedPort,
        loader,
        gameVersion: mcVersion,
        installedFilesCount: downloadedCount,
        overridesFilesCount: overridesCount,
        skippedClientOnlyCount,
        quarantinedClientMods: clientReport.disabled,
        quarantinedDuplicateMods: dupReport.quarantined.map((q) => q.file),
      };

      this.updateJob(activeJobId, {
        status: 'done',
        step: 'สร้างเซิร์ฟเวอร์จาก Modpack สำเร็จ',
        progress: 100,
        message: `สร้าง "${cleanName}" สำเร็จ (ลง ${downloadedCount} ไฟล์, ข้าม Client-only ${skippedClientOnlyCount} ไฟล์)`,
        result,
      });

      this.notificationBus?.push(
        'modpack_install',
        'สร้างเซิร์ฟเวอร์จาก Modpack สำเร็จ',
        `สร้าง **${cleanName}** (${project.title}) พอร์ต ${assignedPort} เรียบร้อยแล้ว`,
      );

      return result;
    } catch (err) {
      if (serverFolderCreated && fs.existsSync(newServerDir)) {
        await fsp.rm(newServerDir, { recursive: true, force: true }).catch(() => {});
        this.db.deleteAllInstalledContentForServer(cleanName);
      }
      this.updateJob(activeJobId, {
        status: 'error',
        step: 'ติดตั้ง Modpack ล้มเหลว',
        error: (err as Error).message,
        message: (err as Error).message,
      });
      throw err;
    } finally {
      if (fs.existsSync(tempRoot)) {
        await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async listInstalled(serverName: string): Promise<{
    items: InstalledContentItem[];
    resourcePack: { url: string | null; sha1: string | null; requireResourcePack: boolean; title: string | null; projectId: string | null; versionId: string | null; versionNumber: string | null } | null;
  }> {
    const ctx = await this.getServerContext(serverName);
    const dbRows = this.db.listInstalledContent(serverName);
    const dbByKey = new Map(dbRows.map((r) => [`${r.folder}:${r.fileName}`, r]));

    const folders: Array<{ folderKey: 'mods' | 'plugins' | 'datapacks'; dirPath: string; defaultType: ContentType }> = [
      { folderKey: 'mods', dirPath: this.serverPaths.resolveServerFile(serverName, 'mods'), defaultType: 'mod' },
      { folderKey: 'plugins', dirPath: this.serverPaths.resolveServerFile(serverName, 'plugins'), defaultType: 'plugin' },
      { folderKey: 'datapacks', dirPath: this.serverPaths.resolveServerFile(serverName, path.join(ctx.levelName, 'datapacks')), defaultType: 'datapack' },
    ];

    const items: InstalledContentItem[] = [];

    for (const f of folders) {
      if (!fs.existsSync(f.dirPath)) continue;
      const entries = await fsp.readdir(f.dirPath, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const lower = entry.name.toLowerCase();
        const isManaged =
          lower.endsWith('.jar') ||
          lower.endsWith('.jar.disabled') ||
          (f.folderKey === 'datapacks' &&
            (lower.endsWith('.zip') || lower.endsWith('.zip.disabled')));
        if (!isManaged) continue;

        const fullPath = this.serverPaths.resolveWithin(f.dirPath, entry.name);
        const stat = await fsp.stat(fullPath);
        const enabled = !lower.endsWith('.disabled');
        const baseName = enabled
          ? entry.name
          : entry.name.slice(0, -'.disabled'.length);

        const dbMatch =
          dbByKey.get(`${f.folderKey}:${entry.name}`) ||
          dbByKey.get(`${f.folderKey}:${baseName}`);

        const jarMeta =
          f.folderKey === 'mods' && lower.includes('.jar')
            ? this.modService.readModMetadata(fullPath)
            : null;

        items.push({
          id: dbMatch?.id ?? null,
          serverName,
          folder: f.folderKey,
          fileName: entry.name,
          enabled,
          sizeBytes: stat.size,
          mtime: stat.mtime.toISOString(),
          provider: dbMatch?.provider ?? null,
          projectId: dbMatch?.projectId ?? null,
          versionId: dbMatch?.versionId ?? null,
          versionNumber: dbMatch?.versionNumber ?? null,
          title: dbMatch?.title ?? null,
          contentType: dbMatch?.contentType ?? f.defaultType,
          installedAt: dbMatch?.installedAt ?? null,
          detectedModId: jarMeta?.modId ?? null,
          detectedVersion: jarMeta?.version ?? null,
        });
      }
    }

    items.sort(
      (a, b) =>
        a.folder.localeCompare(b.folder) ||
        a.fileName.localeCompare(b.fileName),
    );

    const props = await readPropertiesFile(
      path.join(ctx.serverDir, 'server.properties'),
    );
    const rpRecord = dbRows.find((r) => r.folder === 'resourcepacks');
    const resourcePack =
      props['resource-pack'] || rpRecord
        ? {
            url: props['resource-pack'] || null,
            sha1: props['resource-pack-sha1'] || null,
            requireResourcePack: props['require-resource-pack'] === 'true',
            title: rpRecord?.title ?? null,
            projectId: rpRecord?.projectId ?? null,
            versionId: rpRecord?.versionId ?? null,
            versionNumber: rpRecord?.versionNumber ?? null,
          }
        : null;

    return { items, resourcePack };
  }

  async toggleInstalled(
    serverName: string,
    folder: string,
    fileName: string,
  ): Promise<{
    folder: string;
    oldFileName: string;
    fileName: string;
    enabled: boolean;
  }> {
    if (folder !== 'mods' && folder !== 'plugins' && folder !== 'datapacks') {
      throw new ContentProviderError('โฟลเดอร์เนื้อหาไม่ถูกต้อง', 400);
    }

    const ctx = await this.getServerContext(serverName);
    const safeFileName = this.serverPaths.assertSafeEntryName(fileName);
    const { fullPath: folderDir } = this.resolveTargetFolder(
      serverName,
      folder === 'plugins' ? 'plugin' : folder === 'datapacks' ? 'datapack' : 'mod',
      ctx.levelName,
    );

    const currentPath = this.serverPaths.resolveWithin(folderDir, safeFileName);
    if (!fs.existsSync(currentPath)) {
      throw new ContentProviderError('ไม่พบไฟล์เนื้อหาที่ระบุ', 404);
    }

    const isCurrentlyDisabled = safeFileName.toLowerCase().endsWith('.disabled');
    const nextFileName = isCurrentlyDisabled
      ? safeFileName.slice(0, -'.disabled'.length)
      : `${safeFileName}.disabled`;
    const safeNextName = this.serverPaths.assertSafeEntryName(nextFileName);
    const nextPath = this.serverPaths.resolveWithin(folderDir, safeNextName);

    if (fs.existsSync(nextPath)) {
      throw new ContentConflictError(`มีไฟล์ชื่อ "${safeNextName}" อยู่แล้ว`);
    }

    await fsOpWithRetry(() => fsp.rename(currentPath, nextPath));
    this.db.renameInstalledContentFile(
      serverName,
      folder,
      safeFileName,
      safeNextName,
    );

    return {
      folder,
      oldFileName: safeFileName,
      fileName: safeNextName,
      enabled: isCurrentlyDisabled,
    };
  }

  async deleteInstalled(
    serverName: string,
    folder: string,
    fileName: string,
  ): Promise<void> {
    if (
      folder !== 'mods' &&
      folder !== 'plugins' &&
      folder !== 'datapacks' &&
      folder !== 'resourcepacks'
    ) {
      throw new ContentProviderError('โฟลเดอร์เนื้อหาไม่ถูกต้อง', 400);
    }

    const ctx = await this.getServerContext(serverName);
    const safeName = this.serverPaths.assertSafeEntryName(fileName);

    if (folder === 'resourcepacks') {
      await updatePropertiesFile(path.join(ctx.serverDir, 'server.properties'), {
        'resource-pack': '',
        'resource-pack-sha1': '',
        'require-resource-pack': 'false',
      });
      this.db.deleteInstalledContent(serverName, 'resourcepacks', safeName);
      return;
    }

    const { fullPath: folderDir } = this.resolveTargetFolder(
      serverName,
      folder === 'plugins' ? 'plugin' : folder === 'datapacks' ? 'datapack' : 'mod',
      ctx.levelName,
    );
    const targetPath = this.serverPaths.resolveWithin(folderDir, safeName);
    if (fs.existsSync(targetPath)) {
      await fsOpWithRetry(() => fsp.unlink(targetPath));
    }
    this.db.deleteInstalledContent(serverName, folder, safeName);
  }

  async checkUpdates(serverName: string): Promise<ContentUpdateInfo[]> {
    const ctx = await this.getServerContext(serverName);
    const dbRows = this.db
      .listInstalledContent(serverName)
      .filter(
        (r) =>
          (r.provider === 'modrinth' ||
            (r.provider === 'curseforge' && this.curseforge.isConfigured())) &&
          r.projectId &&
          r.folder !== 'modpacks',
      );

    if (dbRows.length === 0) return [];

    const results = await runWithConcurrency(
      dbRows.map((row) => async (): Promise<ContentUpdateInfo | null> => {
        try {
          const provider = this.getProvider(row.provider);
          const latest = await provider.checkLatestVersion(row.projectId, {
            loader:
              row.contentType === 'mod' || row.contentType === 'plugin'
                ? ctx.loader
                : undefined,
            gameVersion: ctx.gameVersion,
          });
          if (!latest || latest.downloadRestricted) return null;
          return {
            folder: row.folder,
            fileName: row.fileName,
            provider: row.provider,
            projectId: row.projectId,
            currentVersionId: row.versionId,
            currentVersionNumber: row.versionNumber || null,
            latestVersionId: latest.id,
            latestVersionNumber: latest.versionNumber,
            hasUpdate: latest.id !== row.versionId,
          };
        } catch {
          return null;
        }
      }),
      4,
    );

    return results.filter((x): x is ContentUpdateInfo => x !== null);
  }

  async getClientModlist(serverName: string): Promise<ClientModlistResponse> {
    const ctx = await this.getServerContext(serverName);
    const { items: installed } = await this.listInstalled(serverName);
    const enabledMods = installed.filter(
      (item) => item.folder === 'mods' && item.enabled,
    );

    const modItems: ClientModlistItem[] = [];
    const skippedServerOnly: Array<{
      fileName: string;
      title: string;
      clientSide: string;
    }> = [];

      const resolvedRows = await runWithConcurrency(
      enabledMods.map((mod) => async () => {
        const displayTitle =
          mod.title || mod.detectedModId || mod.fileName.replace(/\.jar$/i, '');

        if (mod.provider === 'modrinth' && mod.projectId) {
          try {
            const project = await this.modrinth.getProject(mod.projectId);
            if (project.clientSide === 'unsupported') {
              return {
                skipped: {
                  fileName: mod.fileName,
                  title: project.title || displayTitle,
                  clientSide: project.clientSide,
                },
                item: null,
              };
            }

            const version = mod.versionId
              ? await this.modrinth.getVersionById(mod.versionId)
              : await this.modrinth.checkLatestVersion(mod.projectId, {
                  loader: ctx.loader,
                  gameVersion: ctx.gameVersion,
                });

            const matchedFile =
              version?.files.find((f) => f.filename === mod.fileName) ||
              version?.files.find((f) => f.primary) ||
              version?.files[0];

            if (
              matchedFile?.url &&
              matchedFile.hashes?.sha1 &&
              matchedFile.hashes?.sha512
            ) {
              return {
                skipped: null,
                item: {
                  fileName: mod.fileName,
                  title: project.title || displayTitle,
                  versionNumber:
                    mod.versionNumber || version?.versionNumber || null,
                  source: 'modrinth' as const,
                  projectId: mod.projectId,
                  projectUrl: `https://modrinth.com/mod/${project.slug || project.id}`,
                  downloadUrl: matchedFile.url,
                  fileSize: matchedFile.size || mod.sizeBytes,
                  hashes: {
                    sha1: matchedFile.hashes.sha1,
                    sha512: matchedFile.hashes.sha512,
                  },
                  clientSide: project.clientSide || 'optional',
                },
              };
            }
          } catch {
            // Fall back to custom override when offline / API unavailable
          }
        }

        return {
          skipped: null,
          item: {
            fileName: mod.fileName,
            title: displayTitle,
            versionNumber: mod.versionNumber || mod.detectedVersion || null,
            source: 'custom' as const,
            projectId: mod.projectId,
            projectUrl:
              mod.provider === 'curseforge' && mod.projectId
                ? `https://www.curseforge.com/projects/${mod.projectId}`
                : null,
            downloadUrl: null,
            fileSize: mod.sizeBytes,
            clientSide: 'optional',
          },
        };
      }),
      4,
    );

    let totalOverridesBytes = 0;
    for (const row of resolvedRows) {
      if (row.skipped) {
        skippedServerOnly.push(row.skipped);
      } else if (row.item) {
        modItems.push(row.item);
        if (row.item.source === 'custom') {
          totalOverridesBytes += row.item.fileSize;
        }
      }
    }

    return {
      serverName,
      loader: ctx.loader || 'vanilla',
      gameVersion: ctx.gameVersion || '',
      items: modItems,
      skippedServerOnly,
      totalOverridesBytes,
      maxOverridesBytes: MAX_CLIENT_PACK_OVERRIDES_BYTES,
    };
  }

  private async collectDirectoryFiles(
    dirPath: string,
    archivePrefix: string,
  ): Promise<Array<{ fullPath: string; archivePath: string; size: number }>> {
    const collected: Array<{ fullPath: string; archivePath: string; size: number }> = [];
    if (!fs.existsSync(dirPath)) return collected;

    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const archivePath = `${archivePrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        collected.push(
          ...(await this.collectDirectoryFiles(fullPath, archivePath)),
        );
      } else if (entry.isFile()) {
        const stat = await fsp.stat(fullPath);
        collected.push({ fullPath, archivePath, size: stat.size });
      }
    }
    return collected;
  }

  async exportClientModpack(
    serverName: string,
    options: {
      packName?: string;
      versionNumber?: string;
      includeConfigs?: boolean;
    } = {},
  ): Promise<{
    fileName: string;
    buffer: Buffer;
    summary: ClientModlistResponse;
  }> {
    const modlist = await this.getClientModlist(serverName);
    const meta = await this.serverInstaller.getServerMeta(serverName);
    const loader = String(meta?.loader || modlist.loader || 'vanilla').toLowerCase();
    const gameVersion = String(
      meta?.gameVersion || modlist.gameVersion || '1.21.4',
    );
    let loaderVersion =
      typeof meta?.loaderVersion === 'string' && meta.loaderVersion.trim()
        ? meta.loaderVersion.trim()
        : '';

    if (!loaderVersion && loader !== 'vanilla') {
      try {
        const list = await this.serverInstaller.getLoaderVersions(
          loader,
          gameVersion,
        );
        if (list.length > 0) loaderVersion = list[0];
      } catch {
        // Offline fallback handled below
      }
    }

    const dependencies: Record<string, string> = {
      minecraft: gameVersion,
    };
    if (loader === 'fabric') {
      dependencies['fabric-loader'] = loaderVersion || '0.16.0';
    } else if (loader === 'quilt') {
      dependencies['quilt-loader'] = loaderVersion || '0.26.0';
    } else if (loader === 'forge' && loaderVersion) {
      dependencies.forge = loaderVersion;
    } else if (loader === 'neoforge' && loaderVersion) {
      dependencies.neoforge = loaderVersion;
    }

    const cleanPackName =
      String(options.packName || `${serverName}-Client-Pack`)
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, 80) || `${serverName}-Client-Pack`;
    const cleanVersionNumber =
      String(options.versionNumber || '1.0.0')
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, 32) || '1.0.0';

    const modsDir = this.serverPaths.resolveServerFile(serverName, 'mods');
    const overrideFiles: Array<{ fullPath: string; archivePath: string; size: number }> = [];
    let totalOverrideBytes = 0;

    for (const item of modlist.items) {
      if (item.source === 'custom') {
        const safeName = this.serverPaths.assertSafeEntryName(item.fileName);
        const fullPath = this.serverPaths.resolveWithin(modsDir, safeName);
        if (fs.existsSync(fullPath)) {
          const stat = await fsp.stat(fullPath);
          totalOverrideBytes += stat.size;
          overrideFiles.push({
            fullPath,
            archivePath: `overrides/mods/${safeName}`,
            size: stat.size,
          });
        }
      }
    }

    if (options.includeConfigs) {
      const configDir = this.serverPaths.resolveServerFile(serverName, 'config');
      const configFiles = await this.collectDirectoryFiles(
        configDir,
        'overrides/config',
      );
      for (const cf of configFiles) {
        totalOverrideBytes += cf.size;
        overrideFiles.push(cf);
      }
    }

    if (totalOverrideBytes > MAX_CLIENT_PACK_OVERRIDES_BYTES) {
      throw new ContentProviderError(
        'ขนาดไฟล์ม็อดอัปโหลดเอง/config รวมเกิน 300 MB กรุณาติ๊กปิด "รวม config" หรือลดขนาดไฟล์ก่อนส่งออก',
        400,
      );
    }

    const indexJson = {
      formatVersion: 1,
      game: 'minecraft',
      versionId: cleanVersionNumber,
      name: cleanPackName,
      summary: `Client modpack exported from ${serverName}`,
      files: modlist.items
        .filter(
          (item) =>
            item.source === 'modrinth' &&
            Boolean(item.downloadUrl) &&
            Boolean(item.hashes?.sha1) &&
            Boolean(item.hashes?.sha512),
        )
        .map((item) => ({
          path: `mods/${item.fileName}`,
          hashes: {
            sha1: item.hashes!.sha1!,
            sha512: item.hashes!.sha512!,
          },
          env: {
            client: item.clientSide === 'required' ? 'required' : 'optional',
            server: 'required',
          },
          downloads: [item.downloadUrl!],
          fileSize: item.fileSize,
        })),
      dependencies,
    };

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const archive = new ZipArchive({ zlib: { level: 6 } });
      const pass = new PassThrough();
      const chunks: Buffer[] = [];
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      pass.on('data', (chunk: Buffer) => chunks.push(chunk));
      pass.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });
      pass.on('error', fail);
      archive.on('error', fail);

      archive.pipe(pass);
      archive.append(JSON.stringify(indexJson, null, 2), {
        name: 'modrinth.index.json',
      });
      for (const f of overrideFiles) {
        archive.file(f.fullPath, { name: f.archivePath });
      }
      archive.finalize().catch(fail);
    });

    const safeSlug = cleanPackName
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || serverName;

    return {
      fileName: `${safeSlug}.mrpack`,
      buffer,
      summary: modlist,
    };
  }
}

export type { ContentSortOption };
