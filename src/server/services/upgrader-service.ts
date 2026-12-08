import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  JobProgress,
  UpgradeCompatibilityPlan,
  UpgradeModCompatibilityItem,
  UpgradeRollbackInfo,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { fsOpWithRetry } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { BackupService } from './backup-service.ts';
import type { ModrinthProvider } from './content-providers/modrinth-provider.ts';
import type { ContentService } from './content-service.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { ProcessManager } from './process-manager.ts';
import { neoforgeToMcVersion, type ServerInstaller } from './server-installer.ts';
import type { WsHub } from './ws-hub.ts';

const ROLLBACK_DIR_NAME = '.upgrade-rollback';
const ROLLBACK_META_FILE = 'rollback-meta.json';
const CORE_FILES_TO_BACKUP = [
  'server.jar',
  '.panel-meta.json',
  'run.bat',
  'user_jvm_args.txt',
] as const;

export class UpgraderConflictError extends Error {
  public readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = 'UpgraderConflictError';
  }
}

interface RollbackMetaPayload {
  fromVersion: string;
  toVersion: string;
  loader: string;
  loaderVersion: string | null;
  createdAt: string;
  backedUpFiles: string[];
  disabledMods: Array<{ folder: string; fileName: string; originalFileName: string }>;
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

export class UpgraderService {
  private readonly serverPaths: ServerPaths;
  private readonly db: DashboardDatabase;
  private readonly processManager: ProcessManager;
  private readonly backupService: BackupService;
  private readonly serverInstaller: ServerInstaller;
  private readonly contentService: ContentService;
  private readonly modrinthProvider: ModrinthProvider;
  private readonly wsHub?: WsHub;
  private readonly notificationBus?: NotificationBus;
  private readonly activeUpgrades = new Set<string>();

  constructor({
    serverPaths,
    db,
    processManager,
    backupService,
    serverInstaller,
    contentService,
    modrinthProvider,
    wsHub,
    notificationBus,
  }: {
    serverPaths: ServerPaths;
    db: DashboardDatabase;
    processManager: ProcessManager;
    backupService: BackupService;
    serverInstaller: ServerInstaller;
    contentService: ContentService;
    modrinthProvider: ModrinthProvider;
    wsHub?: WsHub;
    notificationBus?: NotificationBus;
  }) {
    this.serverPaths = serverPaths;
    this.db = db;
    this.processManager = processManager;
    this.backupService = backupService;
    this.serverInstaller = serverInstaller;
    this.contentService = contentService;
    this.modrinthProvider = modrinthProvider;
    this.wsHub = wsHub;
    this.notificationBus = notificationBus;
  }

  private emitJob(job: JobProgress): void {
    this.wsHub?.broadcastAll({ type: 'job:progress', job });
  }

  private async ensureServerExistAndCheckRunning(serverName: string): Promise<{
    serverDir: string;
    isRunning: boolean;
  }> {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }

    const status = await this.processManager.getStatus(serverName);
    const isRunning =
      status.isRunning ||
      status.state === 'online' ||
      status.state === 'starting' ||
      status.state === 'stopping';
    return { serverDir, isRunning };
  }

  async getRollbackInfo(serverName: string): Promise<UpgradeRollbackInfo> {
    const rollbackDir = this.serverPaths.resolveServerFile(
      serverName,
      ROLLBACK_DIR_NAME,
    );
    const metaPath = path.join(rollbackDir, ROLLBACK_META_FILE);
    if (!fs.existsSync(metaPath)) {
      return {
        available: false,
        fromVersion: null,
        toVersion: null,
        loader: null,
        createdAt: null,
      };
    }

    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as RollbackMetaPayload;
      return {
        available: true,
        fromVersion: parsed.fromVersion || null,
        toVersion: parsed.toVersion || null,
        loader: parsed.loader || null,
        createdAt: parsed.createdAt || null,
        disabledMods: (parsed.disabledMods || []).map((m) => m.originalFileName),
      };
    } catch {
      return {
        available: false,
        fromVersion: null,
        toVersion: null,
        loader: null,
        createdAt: null,
      };
    }
  }

  async getUpgradePlan(
    serverName: string,
    targetVersion?: string,
  ): Promise<UpgradeCompatibilityPlan> {
    const { isRunning } = await this.ensureServerExistAndCheckRunning(serverName);
    const meta = await this.serverInstaller.getServerMeta(serverName);
    const loader = String(meta?.loader || 'vanilla').toLowerCase();
    const currentVersion = String(meta?.gameVersion || '');

    let availableVersions: string[] = [];
    try {
      availableVersions = await this.serverInstaller.getVersions(loader);
    } catch {
      availableVersions = [];
    }

    const rollback = await this.getRollbackInfo(serverName);
    const cleanTarget =
      typeof targetVersion === 'string' && targetVersion.trim()
        ? targetVersion.trim()
        : null;

    if (!cleanTarget) {
      return {
        serverName,
        loader,
        currentVersion,
        targetVersion: null,
        availableVersions,
        isRunning,
        compatible: [],
        incompatible: [],
        unmanaged: [],
        rollback,
      };
    }

    const { items } = await this.contentService.listInstalled(serverName);
    const targetLoaderForMod =
      loader === 'vanilla' || loader === 'modpack' ? undefined : loader;

    const evaluated = await runWithConcurrency(
      items.map((item) => async (): Promise<UpgradeModCompatibilityItem> => {
        const displayTitle =
          item.title || item.detectedModId || item.fileName;

        if (item.provider !== 'modrinth' || !item.projectId) {
          return {
            fileName: item.fileName,
            folder: item.folder,
            title: displayTitle,
            provider: item.provider,
            projectId: item.projectId,
            currentVersionNumber:
              item.versionNumber || item.detectedVersion || null,
            targetVersionId: null,
            targetVersionNumber: null,
            status: 'unmanaged',
            enabled: item.enabled,
            reason:
              item.provider === 'curseforge'
                ? 'ติดตั้งจาก CurseForge (โปรดตรวจสอบอัปเดตด้วยตนเอง)'
                : 'ไฟล์ที่อัปโหลดเอง (ต้องตรวจสอบความเข้ากันได้เอง)',
          };
        }

        try {
          const latest = await this.modrinthProvider.checkLatestVersion(
            item.projectId,
            {
              loader:
                item.folder === 'datapacks' ? undefined : targetLoaderForMod,
              gameVersion: cleanTarget,
            },
          );
          if (latest) {
            return {
              fileName: item.fileName,
              folder: item.folder,
              title: displayTitle,
              provider: 'modrinth',
              projectId: item.projectId,
              currentVersionNumber: item.versionNumber,
              targetVersionId: latest.id,
              targetVersionNumber: latest.versionNumber,
              status: 'compatible',
              enabled: item.enabled,
            };
          }
          return {
            fileName: item.fileName,
            folder: item.folder,
            title: displayTitle,
            provider: 'modrinth',
            projectId: item.projectId,
            currentVersionNumber: item.versionNumber,
            targetVersionId: null,
            targetVersionNumber: null,
            status: 'incompatible',
            enabled: item.enabled,
            reason: `ยังไม่มีเวอร์ชันสำหรับ ${loader} ${cleanTarget} บน Modrinth`,
          };
        } catch {
          return {
            fileName: item.fileName,
            folder: item.folder,
            title: displayTitle,
            provider: 'modrinth',
            projectId: item.projectId,
            currentVersionNumber: item.versionNumber,
            targetVersionId: null,
            targetVersionNumber: null,
            status: 'incompatible',
            enabled: item.enabled,
            reason: 'ไม่สามารถติดต่อ Modrinth เพื่อตรวจเวอร์ชันได้',
          };
        }
      }),
      4,
    );

    return {
      serverName,
      loader,
      currentVersion,
      targetVersion: cleanTarget,
      availableVersions,
      isRunning,
      compatible: evaluated.filter((x) => x.status === 'compatible'),
      incompatible: evaluated.filter((x) => x.status === 'incompatible'),
      unmanaged: evaluated.filter((x) => x.status === 'unmanaged'),
      rollback,
    };
  }

  async executeUpgrade(
    serverName: string,
    options: {
      targetVersion: string;
      loaderVersion?: string;
      upgradeMods?: boolean;
      disableIncompatibleMods?: boolean;
    },
  ) {
    const cleanTarget = String(options.targetVersion || '').trim();
    if (!cleanTarget) {
      throw new Error('กรุณาระบุเวอร์ชันเป้าหมาย');
    }

    if (this.activeUpgrades.has(serverName)) {
      throw new UpgraderConflictError(
        'เซิร์ฟเวอร์นี้กำลังดำเนินการอัปเกรดเวอร์ชันอยู่',
      );
    }

    const { serverDir, isRunning } =
      await this.ensureServerExistAndCheckRunning(serverName);
    if (isRunning) {
      throw new UpgraderConflictError(
        'กรุณาปิดเซิร์ฟเวอร์ให้สนิทก่อนสั่งอัปเกรดหรือ Rollback เวอร์ชัน',
      );
    }

    this.activeUpgrades.add(serverName);

    const job: JobProgress = {
      id: crypto.randomUUID(),
      kind: 'upgrade',
      serverName,
      status: 'running',
      step: 'เตรียมการอัปเกรดเวอร์ชัน',
      progress: 5,
      message: `กำลังเตรียมอัปเกรด ${serverName} เป็น ${cleanTarget}...`,
      error: null,
      result: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.emitJob(job);

    const patchJob = (patch: Partial<JobProgress>) => {
      Object.assign(job, patch, { updatedAt: Date.now() });
      this.emitJob(job);
    };

    try {
      const meta = await this.serverInstaller.getServerMeta(serverName);
      const loader = String(meta?.loader || 'vanilla').toLowerCase();
      if (loader === 'modpack') {
        throw new Error(
          'เซิร์ฟเวอร์แบบ Modpack ควรอัปเดตผ่านผู้สร้างแพ็กเพื่อป้องกัน Mod ตีกัน',
        );
      }

      // 1. Pre-scan mods compatibility before altering any files
      patchJob({
        status: 'running',
        step: 'กำลังสแกนความเข้ากันได้ของม็อด',
        progress: 12,
        message: `กำลังตรวจสอบม็อดสำหรับ ${cleanTarget}...`,
      });
      const plan = await this.getUpgradePlan(serverName, cleanTarget);

      // 2. Mandatory Full Backup BEFORE touching core files or mods
      patchJob({
        status: 'running',
        step: 'กำลังสร้าง Full Backup อัตโนมัติ',
        progress: 22,
        message: 'กำลังสำรองข้อมูลโลกก่อนอัปเกรด...',
      });
      let backupResult: { fileName: string; sizeMB: string };
      try {
        backupResult = await this.backupService.createBackup(serverName);
      } catch (backupErr) {
        throw new Error(
          `อัปเกรดถูกยกเลิกเนื่องจากขั้นตอน Full Backup ล้มเหลว: ${(backupErr as Error).message}`,
        );
      }

      // 3. Snapshot core files into .upgrade-rollback/
      patchJob({
        status: 'running',
        step: 'กำลังสำรองแกนเซิร์ฟเวอร์เดิม (.upgrade-rollback)',
        progress: 38,
        message: 'กำลังเก็บสำเนาแกนเดิมเพื่อรองรับการ Rollback...',
      });

      const rollbackDir = path.join(serverDir, ROLLBACK_DIR_NAME);
      await fsp.rm(rollbackDir, { recursive: true, force: true });
      await fsp.mkdir(rollbackDir, { recursive: true });

      const backedUpFiles: string[] = [];
      for (const fileName of CORE_FILES_TO_BACKUP) {
        const src = path.join(serverDir, fileName);
        if (fs.existsSync(src)) {
          await fsp.copyFile(src, path.join(rollbackDir, fileName));
          backedUpFiles.push(fileName);
        }
      }

      const rollbackMeta: RollbackMetaPayload = {
        fromVersion: String(meta?.gameVersion || ''),
        toVersion: cleanTarget,
        loader,
        loaderVersion:
          typeof meta?.loaderVersion === 'string' ? meta.loaderVersion : null,
        createdAt: new Date().toISOString(),
        backedUpFiles,
        disabledMods: [],
      };
      await fsp.writeFile(
        path.join(rollbackDir, ROLLBACK_META_FILE),
        JSON.stringify(rollbackMeta, null, 2),
        'utf8',
      );

      // 4. Download & install new server core
      patchJob({
        status: 'downloading',
        step: `กำลังดาวน์โหลดแกน ${loader} ${cleanTarget}`,
        progress: 52,
        message: `กำลังติดตั้งแกนเซิร์ฟเวอร์ ${loader} เวอร์ชัน ${cleanTarget}...`,
      });

      const coreRes = await this.serverInstaller.installCoreOnly(
        serverDir,
        loader,
        cleanTarget,
        options.loaderVersion,
        job.id,
      );

      const resolvedGameVer =
        loader === 'neoforge'
          ? neoforgeToMcVersion(cleanTarget) || cleanTarget
          : cleanTarget;

      const updatedMeta = {
        ...(meta || {}),
        loader,
        gameVersion: resolvedGameVer,
        loaderVersion: coreRes.resolvedLoaderVersion ?? meta?.loaderVersion ?? null,
        upgradedAt: Date.now(),
      };
      await fsp.writeFile(
        path.join(serverDir, '.panel-meta.json'),
        JSON.stringify(updatedMeta, null, 2),
        'utf8',
      );

      // 5. Upgrade compatible mods (if enabled)
      let upgradedModsCount = 0;
      const warnings: string[] = [];
      if (options.upgradeMods !== false && plan.compatible.length > 0) {
        patchJob({
          status: 'installing',
          step: `กำลังอัปเดตม็อดที่รองรับ (${plan.compatible.length} ตัว)`,
          progress: 72,
          message: 'กำลังดาวน์โหลดม็อดเวอร์ชันที่ตรงกับเป้าหมาย...',
        });

        for (let i = 0; i < plan.compatible.length; i++) {
          const modItem = plan.compatible[i];
          if (!modItem.projectId || !modItem.targetVersionId) continue;
          try {
            await this.contentService.installContent({
              serverName,
              provider: 'modrinth',
              projectId: modItem.projectId,
              versionId: modItem.targetVersionId,
              loader: modItem.folder === 'datapacks' ? undefined : loader,
              gameVersion: resolvedGameVer,
              installDependencies: false,
              replaceOldFileName: modItem.enabled ? modItem.fileName : undefined,
            });
            upgradedModsCount += 1;
          } catch (modErr) {
            warnings.push(`${modItem.title}: ${(modErr as Error).message}`);
          }
        }
      }

      // 6. Disable incompatible mods (if enabled)
      let disabledModsCount = 0;
      if (
        options.disableIncompatibleMods !== false &&
        plan.incompatible.length > 0
      ) {
        patchJob({
          status: 'configuring',
          step: 'กำลังปิดใช้งานม็อดที่ยังไม่รองรับชั่วคราว',
          progress: 90,
          message: 'กำลังเปลี่ยนนามสกุลไฟล์ที่ยังไม่รองรับเป็น .disabled...',
        });

        for (const inc of plan.incompatible) {
          if (!inc.enabled) continue;
          try {
            const toggled = await this.contentService.toggleInstalled(
              serverName,
              inc.folder,
              inc.fileName,
            );
            rollbackMeta.disabledMods.push({
              folder: inc.folder,
              fileName: toggled.fileName,
              originalFileName: inc.fileName,
            });
            disabledModsCount += 1;
          } catch (incErr) {
            warnings.push(`ปิดใช้งาน ${inc.fileName} ไม่สำเร็จ: ${(incErr as Error).message}`);
          }
        }

        await fsp.writeFile(
          path.join(rollbackDir, ROLLBACK_META_FILE),
          JSON.stringify(rollbackMeta, null, 2),
          'utf8',
        );
      }

      const result = {
        jobId: job.id,
        fromVersion: String(meta?.gameVersion || ''),
        targetVersion: resolvedGameVer,
        loader,
        backupFile: backupResult.fileName,
        upgradedModsCount,
        disabledModsCount,
        warnings,
      };

      patchJob({
        status: 'done',
        step: 'อัปเกรดเวอร์ชันสำเร็จ',
        progress: 100,
        message: `อัปเกรด ${serverName} เป็น ${resolvedGameVer} สำเร็จ (Backup: ${backupResult.fileName})`,
        result,
      });

      this.notificationBus?.push(
        'content_install',
        'อัปเกรดเซิร์ฟเวอร์สำเร็จ',
        `อัปเกรด **${serverName}** เป็น **${resolvedGameVer}** พร้อม Backup **${backupResult.fileName}**`,
      );

      return result;
    } catch (err) {
      patchJob({
        status: 'error',
        step: 'อัปเกรดไม่สำเร็จ',
        error: (err as Error).message,
        message: (err as Error).message,
      });
      throw err;
    } finally {
      this.activeUpgrades.delete(serverName);
    }
  }

  async rollbackUpgrade(serverName: string) {
    if (this.activeUpgrades.has(serverName)) {
      throw new UpgraderConflictError(
        'เซิร์ฟเวอร์นี้กำลังดำเนินการอัปเกรดอยู่',
      );
    }

    const { serverDir, isRunning } =
      await this.ensureServerExistAndCheckRunning(serverName);
    if (isRunning) {
      throw new UpgraderConflictError(
        'กรุณาปิดเซิร์ฟเวอร์ให้สนิทก่อนสั่งอัปเกรดหรือ Rollback เวอร์ชัน',
      );
    }

    const rollbackDir = path.join(serverDir, ROLLBACK_DIR_NAME);
    const metaPath = path.join(rollbackDir, ROLLBACK_META_FILE);
    if (!fs.existsSync(metaPath)) {
      const err = new Error(
        'ไม่พบข้อมูลสำรอง .upgrade-rollback สำหรับย้อนกลับ',
      ) as Error & { status?: number };
      err.status = 404;
      throw err;
    }

    const raw = await fsp.readFile(metaPath, 'utf8');
    const rollbackMeta = JSON.parse(
      raw.replace(/^\uFEFF/, ''),
    ) as RollbackMetaPayload;

    const restoredFiles: string[] = [];
    for (const fileName of rollbackMeta.backedUpFiles || CORE_FILES_TO_BACKUP) {
      const safeName = this.serverPaths.assertSafeEntryName(fileName);
      const src = path.join(rollbackDir, safeName);
      const dest = path.join(serverDir, safeName);
      if (fs.existsSync(src)) {
        await fsOpWithRetry(() => fsp.copyFile(src, dest));
        restoredFiles.push(safeName);
      }
    }

    let reEnabledMods = 0;
    for (const mod of rollbackMeta.disabledMods || []) {
      try {
        await this.contentService.toggleInstalled(
          serverName,
          mod.folder,
          mod.fileName,
        );
        reEnabledMods += 1;
      } catch {
        // Ignore if file already manually restored or deleted
      }
    }

    await fsp.rm(rollbackDir, { recursive: true, force: true }).catch(() => {});

    return {
      restoredFromVersion: rollbackMeta.fromVersion,
      rolledBackFromVersion: rollbackMeta.toVersion,
      restoredFiles,
      reEnabledMods,
      message: `ย้อนกลับ ${serverName} เป็นเวอร์ชัน ${rollbackMeta.fromVersion || 'เดิม'} เรียบร้อยแล้ว`,
    };
  }
}
