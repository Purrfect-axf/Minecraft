import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { JobProgress } from '../../shared/types.ts';
import { getPreferredLanIp, safeMoveFile, safeUnzip } from '../lib/fs-utils.ts';
import { readPropertiesFile, writeServerProperties } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { DiscordService } from './discord-service.ts';
import type { ModService } from './mod-service.ts';
import type { WsHub } from './ws-hub.ts';

function randomPort(min = 30000, max = 40000): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomPassword(length = 16): string {
  return crypto.randomBytes(length).toString('hex').slice(0, length);
}

export function neoforgeToMcVersion(neoforgeVersion: string): string | null {
  if (!neoforgeVersion) return null;
  const parts = String(neoforgeVersion).split('.');
  if (parts.length < 2 || Number.isNaN(Number.parseInt(parts[0], 10))) {
    return null;
  }
  return parts[1] === '0' ? `1.${parts[0]}` : `1.${parts[0]}.${parts[1]}`;
}

export function assertSafeHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL ไม่ถูกต้อง');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('รองรับเฉพาะ URL แบบ http:// หรือ https:// เท่านั้น');
  }
  return parsed;
}

async function downloadToFile(url: string, destPath: string): Promise<void> {
  assertSafeHttpUrl(url);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`ดาวน์โหลดล้มเหลว (${res.status}): ${url}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(destPath, buffer);
}

function runServerInstaller(jarPath: string, targetFolder: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'java',
      ['-jar', jarPath, '--installServer'],
      {
        cwd: targetFolder,
        timeout: 5 * 60 * 1000,
        maxBuffer: 1024 * 1024 * 50,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          return reject(
            new Error(`ติดตั้ง Installer ล้มเหลว: ${error.message}`),
          );
        }
        resolve(stdout);
      },
    );
  });
}

export interface CreateServerPayload {
  name: string;
  loader: 'vanilla' | 'paper' | 'fabric' | 'forge' | 'neoforge' | 'modpack' | string;
  gameVersion?: string;
  ram?: number | string;
  port?: number | string;
  modpackUrl?: string;
  modpackLocalZipPath?: string;
  loaderVersion?: string;
  onlineMode?: boolean;
}

export class ServerInstaller {
  private readonly serverPaths: ServerPaths;
  private readonly modService?: ModService;
  private readonly discordService?: DiscordService;
  private readonly wsHub?: WsHub;
  private readonly publicHost: string;
  private readonly jobs = new Map<string, JobProgress>();

  constructor({
    serverPaths,
    modService,
    discordService,
    wsHub,
    publicHost = '',
  }: {
    serverPaths: ServerPaths;
    modService?: ModService;
    discordService?: DiscordService;
    wsHub?: WsHub;
    publicHost?: string;
  }) {
    this.serverPaths = serverPaths;
    this.modService = modService;
    this.discordService = discordService;
    this.wsHub = wsHub;
    this.publicHost = publicHost;
  }

  getJob(jobId: string): JobProgress | null {
    return this.jobs.get(jobId) || null;
  }

  private emitJob(job: JobProgress): void {
    this.wsHub?.broadcastAll({ type: 'job:progress', job });
  }

  updateJob(jobId: string, patch: Partial<JobProgress>): JobProgress | null {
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

  async getVanillaServerJarUrl(gameVersion: string): Promise<string> {
    const manifestRes = await fetch(
      'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    );
    if (!manifestRes.ok) throw new Error('โหลดรายการเวอร์ชัน Mojang ไม่สำเร็จ');
    const manifest = (await manifestRes.json()) as {
      versions: Array<{ id: string; url: string }>;
    };
    const versionEntry = manifest.versions.find((v) => v.id === gameVersion);
    if (!versionEntry) {
      throw new Error(`ไม่พบเวอร์ชัน Vanilla: ${gameVersion}`);
    }
    const versionData = (await (await fetch(versionEntry.url)).json()) as {
      downloads?: { server?: { url?: string } };
    };
    const serverDownload = versionData.downloads?.server;
    if (!serverDownload?.url) {
      throw new Error('เวอร์ชันนี้ไม่มี server.jar ให้ดาวน์โหลด');
    }
    return serverDownload.url;
  }

  private static readonly PAPER_FILL_API = 'https://fill.papermc.io/v3/projects/paper';
  private static readonly PAPER_USER_AGENT =
    'mc-dashboard-v2/2.0 (https://github.com/openbot/mc-dashboard-v2)';

  async getPaperServerJarUrl(
    gameVersion: string,
    buildNumber?: string,
  ): Promise<{ url: string; resolvedVersion: string }> {
    const buildsRes = await fetch(
      `${ServerInstaller.PAPER_FILL_API}/versions/${encodeURIComponent(
        gameVersion,
      )}/builds`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': ServerInstaller.PAPER_USER_AGENT,
        },
      },
    );
    if (!buildsRes.ok) throw new Error(`ไม่พบเวอร์ชัน Paper: ${gameVersion}`);
    const buildsData = (await buildsRes.json()) as Array<{
      id: number;
      channel?: string;
      downloads?: Record<
        string,
        {
          name?: string;
          url?: string;
        }
      >;
    }>;
    if (!Array.isArray(buildsData) || !buildsData.length) {
      throw new Error(`ไม่พบ build สำหรับ Paper ${gameVersion}`);
    }
    let chosenBuild;
    if (buildNumber) {
      chosenBuild = buildsData.find(
        (b) => String(b.id) === String(buildNumber),
      );
      if (!chosenBuild) throw new Error(`ไม่พบ Paper build: ${buildNumber}`);
    } else {
      const stableBuilds = buildsData.filter((b) => {
        const ch = String(b.channel || '').toUpperCase();
        return ch === 'STABLE' || ch === 'RECOMMENDED' || ch === 'DEFAULT';
      });
      // Fill v3 returns builds ordered newest-first
      chosenBuild = (stableBuilds.length ? stableBuilds : buildsData)[0];
    }
    if (!chosenBuild) {
      throw new Error(`ไม่พบ build สำหรับ Paper ${gameVersion}`);
    }
    const dl =
      chosenBuild.downloads?.['server:default'] ||
      Object.values(chosenBuild.downloads || {}).find((d) => Boolean(d?.url));
    if (!dl?.url) {
      throw new Error(`ไม่พบไฟล์ดาวน์โหลดสำหรับ Paper ${gameVersion} build #${chosenBuild.id}`);
    }
    return {
      url: dl.url,
      resolvedVersion: String(chosenBuild.id),
    };
  }

  async getFabricServerJarUrl(
    gameVersion: string,
    loaderVersion?: string,
  ): Promise<{ url: string; resolvedVersion: string }> {
    const loaderList = (await (
      await fetch(
        `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(
          gameVersion,
        )}`,
      )
    ).json()) as Array<{ loader: { version: string; stable?: boolean } }>;
    if (!Array.isArray(loaderList) || !loaderList.length) {
      throw new Error(`Fabric ไม่รองรับเวอร์ชัน: ${gameVersion}`);
    }
    let chosenLoader;
    if (loaderVersion) {
      chosenLoader = loaderList.find((l) => l.loader.version === loaderVersion);
      if (!chosenLoader) {
        throw new Error(`ไม่พบ Fabric Loader เวอร์ชัน: ${loaderVersion}`);
      }
    } else {
      chosenLoader = loaderList.find((l) => l.loader.stable) || loaderList[0];
    }
    const installerList = (await (
      await fetch('https://meta.fabricmc.net/v2/versions/installer')
    ).json()) as Array<{ version: string; stable?: boolean }>;
    const stableInstaller =
      installerList.find((i) => i.stable) || installerList[0];
    return {
      url: `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(
        gameVersion,
      )}/${chosenLoader.loader.version}/${stableInstaller.version}/server/jar`,
      resolvedVersion: chosenLoader.loader.version,
    };
  }

  async getForgeRecommendedVersion(gameVersion: string): Promise<string> {
    const promoData = (await (
      await fetch(
        'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
      )
    ).json()) as { promos: Record<string, string> };
    const forgeVersion =
      promoData.promos[`${gameVersion}-recommended`] ||
      promoData.promos[`${gameVersion}-latest`];
    if (!forgeVersion) {
      throw new Error(`ไม่พบ Forge สำหรับเวอร์ชัน: ${gameVersion}`);
    }
    return forgeVersion;
  }

  async installForge(
    gameVersion: string,
    targetFolder: string,
    forgeVersion?: string,
  ): Promise<string> {
    const resolvedForgeVersion =
      forgeVersion || (await this.getForgeRecommendedVersion(gameVersion));
    const fullVersion = `${gameVersion}-${resolvedForgeVersion}`;
    const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${fullVersion}/forge-${fullVersion}-installer.jar`;
    const installerPath = path.join(targetFolder, 'forge-installer.jar');
    await downloadToFile(url, installerPath);
    await runServerInstaller(installerPath, targetFolder);
    return resolvedForgeVersion;
  }

  async installNeoForge(
    neoforgeVersion: string,
    targetFolder: string,
  ): Promise<void> {
    const url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoforgeVersion}/neoforge-${neoforgeVersion}-installer.jar`;
    const installerPath = path.join(targetFolder, 'neoforge-installer.jar');
    await downloadToFile(url, installerPath);
    await runServerInstaller(installerPath, targetFolder);
  }

  async installModpackFromZip(zipPath: string, targetFolder: string): Promise<void> {
    await safeUnzip(zipPath, targetFolder, {
      serverPaths: this.serverPaths,
      overwrite: true,
    });
    await fsp.unlink(zipPath).catch(() => {});

    const entries = await fsp.readdir(targetFolder, { withFileTypes: true });
    if (entries.length === 1 && entries[0].isDirectory()) {
      const innerFolder = path.join(targetFolder, entries[0].name);
      for (const entry of await fsp.readdir(innerFolder)) {
        await safeMoveFile(
          path.join(innerFolder, entry),
          path.join(targetFolder, entry),
        );
      }
      await fsp.rmdir(innerFolder);
    }
  }

  async installModpack(sourceUrl: string, targetFolder: string): Promise<void> {
    assertSafeHttpUrl(sourceUrl);
    const zipPath = path.join(targetFolder, '_modpack.zip');
    await downloadToFile(sourceUrl, zipPath);
    await this.installModpackFromZip(zipPath, targetFolder);
  }

  startCreateJob(payload: CreateServerPayload): JobProgress {
    const { name, loader, modpackUrl, modpackLocalZipPath } = payload || {};
    if (!name || !String(name).trim()) {
      throw new Error('กรุณากรอกชื่อเซิร์ฟเวอร์');
    }
    this.serverPaths.assertServerName(String(name));
    if (loader === 'modpack') {
      if (modpackUrl) {
        assertSafeHttpUrl(modpackUrl);
      } else if (!modpackLocalZipPath) {
        throw new Error('กรุณาระบุ URL หรืออัปโหลดไฟล์ .zip ของ Modpack');
      }
    }
    const targetFolder = this.serverPaths.resolveServer(String(name));
    if (fs.existsSync(targetFolder)) {
      throw new Error('มีเซิร์ฟเวอร์ชื่อนี้อยู่แล้ว');
    }

    const jobId = crypto.randomUUID();
    const job: JobProgress = {
      id: jobId,
      kind: 'create',
      serverName: String(name),
      status: 'pending',
      step: 'เตรียมการติดตั้ง',
      progress: 0,
      message: 'กำลังเริ่มสร้างเซิร์ฟเวอร์...',
      error: null,
      result: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.jobs.set(jobId, job);
    this.emitJob(job);

    queueMicrotask(() => {
      this.executeCreateServer(payload, jobId).catch(() => {});
    });

    return job;
  }

  async installCoreOnly(
    targetFolder: string,
    loader: string,
    gameVersion: string,
    loaderVersion?: string,
    jobId: string | null = null,
  ): Promise<{ jarFileName: string | null; resolvedLoaderVersion: string | null }> {
    let jarFileName: string | null = 'server.jar';
    let resolvedLoaderVersion: string | null = null;

    switch (loader) {
      case 'vanilla':
        await downloadToFile(
          await this.getVanillaServerJarUrl(gameVersion),
          path.join(targetFolder, 'server.jar'),
        );
        break;
      case 'paper': {
        const paperInfo = await this.getPaperServerJarUrl(
          gameVersion,
          loaderVersion,
        );
        await downloadToFile(
          paperInfo.url,
          path.join(targetFolder, 'server.jar'),
        );
        resolvedLoaderVersion = paperInfo.resolvedVersion;
        break;
      }
      case 'fabric': {
        const fabricInfo = await this.getFabricServerJarUrl(
          gameVersion,
          loaderVersion,
        );
        await downloadToFile(
          fabricInfo.url,
          path.join(targetFolder, 'server.jar'),
        );
        resolvedLoaderVersion = fabricInfo.resolvedVersion;
        break;
      }
      case 'forge':
        if (jobId) {
          this.updateJob(jobId, {
            status: 'installing',
            step: 'กำลังรัน Forge Installer',
            progress: 55,
          });
        }
        resolvedLoaderVersion = await this.installForge(
          gameVersion,
          targetFolder,
          loaderVersion,
        );
        jarFileName = null;
        break;
      case 'neoforge':
        if (jobId) {
          this.updateJob(jobId, {
            status: 'installing',
            step: 'กำลังรัน NeoForge Installer',
            progress: 55,
          });
        }
        await this.installNeoForge(gameVersion, targetFolder);
        jarFileName = null;
        resolvedLoaderVersion = gameVersion;
        break;
      default:
        throw new Error(`ไม่รองรับการติดตั้งแกนสำหรับ Loader: ${loader}`);
    }

    return { jarFileName, resolvedLoaderVersion };
  }

  async executeCreateServer(payload: CreateServerPayload, jobId: string | null = null) {
    const {
      name,
      loader,
      gameVersion = '',
      ram,
      port,
      modpackUrl,
      modpackLocalZipPath,
      loaderVersion,
      onlineMode = false,
    } = payload || {};

    this.serverPaths.assertServerName(String(name));
    const targetFolder = this.serverPaths.resolveServer(String(name));
    if (fs.existsSync(targetFolder)) {
      throw new Error('มีเซิร์ฟเวอร์ชื่อนี้อยู่แล้ว');
    }

    const ramGB = Number.parseInt(String(ram ?? ''), 10) || 4;
    const serverPort = Number.parseInt(String(port ?? ''), 10) || 25565;

    try {
      await fsp.mkdir(targetFolder, { recursive: true });
      if (jobId) {
        this.updateJob(jobId, {
          status: 'downloading',
          step: `กำลังดาวน์โหลด ${loader}`,
          progress: 25,
          message: `กำลังดาวน์โหลดไฟล์สำหรับ ${loader}...`,
        });
      }

      let jarFileName: string | null = 'server.jar';
      let resolvedLoaderVersion: string | null = null;

      if (loader === 'modpack') {
        if (modpackLocalZipPath) {
          await this.installModpackFromZip(modpackLocalZipPath, targetFolder);
        } else if (modpackUrl) {
          await this.installModpack(modpackUrl, targetFolder);
        } else {
          throw new Error('กรุณาระบุ URL/Zip Source ของ Modpack');
        }
        if (!fs.existsSync(path.join(targetFolder, 'server.jar'))) {
          jarFileName = null;
        }
      } else {
        const coreResult = await this.installCoreOnly(
          targetFolder,
          loader,
          gameVersion,
          loaderVersion,
          jobId,
        );
        jarFileName = coreResult.jarFileName;
        resolvedLoaderVersion = coreResult.resolvedLoaderVersion;
      }

      if (jobId) {
        this.updateJob(jobId, {
          status: 'configuring',
          step: 'กำลังตั้งค่าไฟล์เซิร์ฟเวอร์',
          progress: 80,
        });
      }

      let modpackReport = null;
      if (loader === 'modpack' && this.modService) {
        modpackReport =
          await this.modService.scanAndDisableClientOnlyMods(targetFolder);
      }

      const rconPort = randomPort(30000, 39999);
      const rconPassword = randomPassword(16);

      await fsp.writeFile(
        path.join(targetFolder, 'eula.txt'),
        'eula=true\n',
        'utf8',
      );
      await writeServerProperties(targetFolder, {
        port: serverPort,
        rconPort,
        rconPassword,
        motd: String(name),
        serverIp: this.publicHost || '',
        onlineMode: Boolean(onlineMode),
      });

      if (jarFileName) {
        const batContent = `@echo off\r\njava -Xmx${ramGB}G -Xms${ramGB}G -jar ${jarFileName} nogui\r\npause\r\n`;
        await fsp.writeFile(
          path.join(targetFolder, 'run.bat'),
          batContent,
          'utf8',
        );
      } else if (fs.existsSync(path.join(targetFolder, 'user_jvm_args.txt'))) {
        const jvmContent = `# ปรับโดยระบบสร้างเซิร์ฟเวอร์อัตโนมัติ\n-Xmx${ramGB}G\n-Xms${ramGB}G\n`;
        await fsp.writeFile(
          path.join(targetFolder, 'user_jvm_args.txt'),
          jvmContent,
          'utf8',
        );
      } else {
        const batContent = `@echo off\r\njava -Xmx${ramGB}G -Xms${ramGB}G -jar server.jar nogui\r\npause\r\n`;
        await fsp.writeFile(
          path.join(targetFolder, 'run.bat'),
          batContent,
          'utf8',
        );
      }

      const meta = {
        loader,
        gameVersion:
          loader === 'neoforge'
            ? neoforgeToMcVersion(gameVersion)
            : loader === 'modpack'
              ? null
              : gameVersion,
        loaderVersion: resolvedLoaderVersion,
        createdAt: Date.now(),
      };
      await fsp.writeFile(
        path.join(targetFolder, '.panel-meta.json'),
        JSON.stringify(meta, null, 2),
        'utf8',
      );

      this.discordService?.sendStatus(
        String(name),
        'สร้างเซิร์ฟเวอร์ใหม่สำเร็จ',
        `**${name}** (${loader}) พอร์ต ${serverPort}`,
        '#22D3EE',
        '',
        false,
      );

      const result = {
        message: `สร้างเซิร์ฟเวอร์ "${name}" สำเร็จ`,
        rconPort,
        rconPassword,
        modpackReport,
      };

      if (jobId) {
        this.updateJob(jobId, {
          status: 'done',
          step: 'เสร็จสมบูรณ์',
          progress: 100,
          message: result.message,
          result,
        });
      }

      return result;
    } catch (error) {
      await fsp
        .rm(targetFolder, { recursive: true, force: true })
        .catch(() => {});
      if (jobId) {
        this.updateJob(jobId, {
          status: 'error',
          step: 'ล้มเหลว',
          error: (error as Error).message,
          message: (error as Error).message,
        });
      }
      throw error;
    } finally {
      if (modpackLocalZipPath && fs.existsSync(modpackLocalZipPath)) {
        await fsp.unlink(modpackLocalZipPath).catch(() => {});
      }
    }
  }

  async getVersions(loader: string): Promise<string[]> {
    if (loader === 'paper') {
      const paperRes = await fetch(ServerInstaller.PAPER_FILL_API, {
        headers: {
          Accept: 'application/json',
          'User-Agent': ServerInstaller.PAPER_USER_AGENT,
        },
      });
      if (!paperRes.ok) {
        throw new Error(`โหลดรายการเวอร์ชัน Paper ไม่สำเร็จ (HTTP ${paperRes.status})`);
      }
      const paperData = (await paperRes.json()) as {
        versions?: Record<string, string[]> | string[];
      };
      const rawList = Array.isArray(paperData.versions)
        ? [...paperData.versions].reverse()
        : Object.values(paperData.versions || {}).flat();
      // Keep stable release versions (e.g. 26.3, 26.2, 1.21.11, 1.20.4), excluding -rc/-pre/-snapshot
      const releases = rawList.filter((v) => /^\d+\.\d+(?:\.\d+)?$/.test(String(v)));
      return [...new Set(releases.length ? releases : rawList)];
    }
    if (loader === 'vanilla' || loader === 'fabric') {
      const manifest = (await (
        await fetch(
          'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
        )
      ).json()) as { versions: Array<{ id: string; type: string }> };
      return manifest.versions
        .filter((v) => v.type === 'release')
        .map((v) => v.id);
    }
    if (loader === 'forge') {
      const promoData = (await (
        await fetch(
          'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
        )
      ).json()) as { promos: Record<string, string> };
      return [
        ...new Set(
          Object.keys(promoData.promos)
            .filter(
              (k) => k.endsWith('-recommended') || k.endsWith('-latest'),
            )
            .map((k) => k.replace('-recommended', '').replace('-latest', '')),
        ),
      ].reverse();
    }
    if (loader === 'neoforge') {
      const xml = await (
        await fetch(
          'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
        )
      ).text();
      return [...xml.matchAll(/<version>(.*?)<\/version>/g)]
        .map((m) => m[1])
        .reverse();
    }
    return [];
  }

  async getLoaderVersions(loader: string, gameVersion: string): Promise<string[]> {
    if (!gameVersion) return [];
    if (loader === 'forge') {
      const xml = await (
        await fetch(
          'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml',
        )
      ).text();
      const all = [...xml.matchAll(/<version>(.*?)<\/version>/g)].map(
        (m) => m[1],
      );
      const prefix = `${gameVersion}-`;
      return all
        .filter((v) => v.startsWith(prefix))
        .map((v) => v.slice(prefix.length))
        .reverse();
    }
    if (loader === 'fabric') {
      const loaderList = (await (
        await fetch(
          `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(
            gameVersion,
          )}`,
        )
      ).json()) as Array<{ loader: { version: string } }>;
      return (loaderList || []).map((l) => l.loader.version);
    }
    if (loader === 'paper') {
      const buildsRes = await fetch(
        `${ServerInstaller.PAPER_FILL_API}/versions/${encodeURIComponent(
          gameVersion,
        )}/builds`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': ServerInstaller.PAPER_USER_AGENT,
          },
        },
      );
      if (!buildsRes.ok) return [];
      const buildsData = (await buildsRes.json()) as Array<{ id: number }>;
      if (!Array.isArray(buildsData)) return [];
      return buildsData.map((b) => String(b.id));
    }
    return [];
  }

  async getServerMeta(name: string): Promise<Record<string, unknown> | null> {
    const metaPath = this.serverPaths.resolveServerFile(name, '.panel-meta.json');
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      return JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async getNextPort(): Promise<number> {
    const usedPorts = new Set<number>();
    if (fs.existsSync(this.serverPaths.root)) {
      const entries = await fsp.readdir(this.serverPaths.root, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const propPath = path.join(
          this.serverPaths.root,
          entry.name,
          'server.properties',
        );
        const lines = await readPropertiesFile(propPath);
        const p = Number.parseInt(lines['server-port'] || '', 10);
        if (!Number.isNaN(p)) usedPorts.add(p);
      }
    }
    let port = 25565;
    while (usedPorts.has(port)) port++;
    return port;
  }

  async getServerIpPort(serverName: string): Promise<string> {
    try {
      const propPath = this.serverPaths.resolveServerFile(
        serverName,
        'server.properties',
      );
      const props = await readPropertiesFile(propPath);
      if (!Object.keys(props).length) return 'ไม่ทราบ';
      const ip =
        this.publicHost ||
        (props['server-ip'] && props['server-ip'].trim()) ||
        getPreferredLanIp();
      const port = props['server-port'] || '25565';
      return `${ip}:${port}`;
    } catch {
      return 'ไม่ทราบ';
    }
  }

  async getConnectionInfo(serverName: string): Promise<{ ip: string; port: string }> {
    const propPath = this.serverPaths.resolveServerFile(
      serverName,
      'server.properties',
    );
    if (!fs.existsSync(propPath)) {
      throw new Error('ไม่พบไฟล์ server.properties');
    }
    const props = await readPropertiesFile(propPath);
    const ip =
      this.publicHost ||
      (props['server-ip'] && props['server-ip'].trim()) ||
      getPreferredLanIp();
    const port = props['server-port'] || '25565';
    return { ip, port };
  }
}
