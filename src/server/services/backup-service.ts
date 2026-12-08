import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import type { JobProgress } from '../../shared/types.ts';
import { fsOpWithRetry } from '../lib/fs-utils.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { RconService } from './rcon-service.ts';
import type { WsHub } from './ws-hub.ts';

export const WORLD_DIRECTORIES = ['world', 'world_nether', 'world_the_end'];

export class BackupConflictError extends Error {
  public readonly status = 409;

  constructor(message: string) {
    super(message);
    this.name = 'BackupConflictError';
  }
}

export class BackupService {
  private readonly serverPaths: ServerPaths;
  private readonly rconService: RconService;
  private readonly wsHub?: WsHub;
  private readonly activeBackups = new Set<string>();

  constructor({
    serverPaths,
    rconService,
    wsHub,
  }: {
    serverPaths: ServerPaths;
    rconService: RconService;
    wsHub?: WsHub;
  }) {
    this.serverPaths = serverPaths;
    this.rconService = rconService;
    this.wsHub = wsHub;
  }

  isBackupInProgress(serverName: string): boolean {
    return this.activeBackups.has(serverName);
  }

  private emitJob(job: JobProgress): void {
    this.wsHub?.broadcastAll({ type: 'job:progress', job });
  }

  async resolveWorldDirectories(
    serverName: string,
  ): Promise<{ levelName: string; directories: string[] }> {
    this.serverPaths.assertServerName(serverName);
    const propPath = this.serverPaths.resolveServerFile(
      serverName,
      'server.properties',
    );
    const props = await readPropertiesFile(propPath);
    const rawLevelName = (props['level-name'] || '').trim() || 'world';
    const levelName = this.serverPaths.assertSafeEntryName(rawLevelName);
    const candidates = [
      levelName,
      this.serverPaths.assertSafeEntryName(`${levelName}_nether`),
      this.serverPaths.assertSafeEntryName(`${levelName}_the_end`),
    ];
    return { levelName, directories: candidates };
  }

  async createBackup(serverName: string) {
    this.serverPaths.assertServerName(serverName);
    if (this.activeBackups.has(serverName)) {
      throw new BackupConflictError(
        'เซิร์ฟเวอร์นี้กำลังทำการ Backup อยู่ กรุณารอให้เสร็จก่อน',
      );
    }
    this.activeBackups.add(serverName);

    let rconSaveDisabled = false;
    let backupFile = '';
    let job: JobProgress | null = null;

    try {
      const { levelName, directories } =
        await this.resolveWorldDirectories(serverName);
      const existingWorlds: Array<{ name: string; fullPath: string }> = [];
      for (const dirName of directories) {
        const candidate = this.serverPaths.resolveServerFile(serverName, dirName);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          existingWorlds.push({ name: dirName, fullPath: candidate });
        }
      }

      if (existingWorlds.length === 0) {
        throw new Error(`ไม่พบโฟลเดอร์โลก "${levelName}"`);
      }

      const backupDir = this.serverPaths.resolveServerFile(serverName, 'backups');
      await fsp.mkdir(backupDir, { recursive: true });

      const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .split('T');
      const fileName = `world_${timestamp[0]}_${timestamp[1]}.zip`;
      backupFile = this.serverPaths.resolveWithin(backupDir, fileName);

      const jobId = crypto.randomUUID();
      job = {
        id: jobId,
        kind: 'backup',
        serverName,
        status: 'running',
        step: 'กำลังบันทึกโลก (save-off / save-all)',
        progress: 15,
        message: 'กำลังเตรียมสำรองข้อมูลโลก...',
        error: null,
        result: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      this.emitJob(job);
      try {
        await this.rconService.sendCommand(serverName, 'save-off', {
          timeoutMs: 3000,
        });
        rconSaveDisabled = true;
        await this.rconService.sendCommand(serverName, 'save-all', {
          timeoutMs: 5000,
        });
        await new Promise((r) => setTimeout(r, 1500));
      } catch {
        // Server offline or RCON disabled; proceed with cold backup
      }

      job.step = `กำลังบีบอัด (${existingWorlds.map((w) => w.name).join(', ')})`;
      job.progress = 50;
      job.updatedAt = Date.now();
      this.emitJob(job);

      await new Promise<void>((resolve, reject) => {
        const output = fs.createWriteStream(backupFile);
        const archive = new ZipArchive({ zlib: { level: 6 } });

        let settled = false;
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        output.on('close', () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        output.on('error', fail);
        archive.on('error', fail);
        archive.on('warning', (err: Error & { code?: string }) => {
          if (err && err.code !== 'ENOENT') {
            fail(err);
          }
        });

        archive.pipe(output);
        for (const world of existingWorlds) {
          archive.directory(world.fullPath, world.name, (entryData) =>
            path.basename(entryData.name || '') === 'session.lock'
              ? false
              : entryData,
          );
        }
        archive.finalize().catch(fail);
      });

      const stat = await fsp.stat(backupFile);
      if (!stat || stat.size === 0) {
        throw new Error('ไฟล์ Backup มีขนาด 0 KB');
      }

      const sizeMB = (stat.size / (1024 * 1024)).toFixed(2);
      const result = {
        fileName,
        sizeMB,
        includedWorlds: existingWorlds.map((w) => w.name),
        message: `Backup สำเร็จ (ขนาด ${sizeMB} MB)`,
      };

      job.status = 'done';
      job.step = 'เสร็จสมบูรณ์';
      job.progress = 100;
      job.message = result.message;
      job.result = result;
      job.updatedAt = Date.now();
      this.emitJob(job);

      return result;
    } catch (err) {
      if (backupFile) {
        await fsp.unlink(backupFile).catch(() => {});
      }
      if (job) {
        job.status = 'error';
        job.step = 'ล้มเหลว';
        job.error = (err as Error).message;
        job.message = (err as Error).message;
        job.updatedAt = Date.now();
        this.emitJob(job);
      }
      throw err;
    } finally {
      if (rconSaveDisabled) {
        try {
          await this.rconService.sendCommand(serverName, 'save-on', {
            timeoutMs: 3000,
          });
        } catch {
          // Best-effort save-on restore
        }
      }
      this.activeBackups.delete(serverName);
    }
  }

  async listBackups(serverName: string) {
    const backupDir = this.serverPaths.resolveServerFile(serverName, 'backups');
    if (!fs.existsSync(backupDir)) return [];

    const files = (await fsp.readdir(backupDir)).filter((f) =>
      f.endsWith('.zip'),
    );
    const backups = await Promise.all(
      files.map(async (f) => {
        const stat = await fsp.stat(
          this.serverPaths.resolveWithin(backupDir, f),
        );
        return {
          name: f,
          size: (stat.size / (1024 * 1024)).toFixed(2),
          date: stat.mtime,
        };
      }),
    );

    backups.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
    return backups;
  }

  async deleteBackup(serverName: string, fileName: string): Promise<void> {
    const safeName = this.serverPaths.assertSafeEntryName(fileName);
    const backupFile = this.serverPaths.resolveServerFile(
      serverName,
      path.join('backups', safeName),
    );
    if (!fs.existsSync(backupFile)) {
      throw new Error('ไม่พบไฟล์');
    }
    await fsOpWithRetry(() => fsp.unlink(backupFile));
  }

  async pruneOldBackups(
    serverName: string,
    keepCount: number,
  ): Promise<{ deleted: string[]; kept: number }> {
    this.serverPaths.assertServerName(serverName);
    if (!Number.isInteger(keepCount) || keepCount < 1) {
      throw new Error('จำนวน Backup ที่ต้องการเก็บไว้ต้องเป็นจำนวนเต็มตั้งแต่ 1 ขึ้นไป');
    }

    const backupDir = this.serverPaths.resolveServerFile(serverName, 'backups');
    if (!fs.existsSync(backupDir)) {
      return { deleted: [], kept: 0 };
    }

    const entries = await fsp.readdir(backupDir);
    const autoBackups: Array<{ name: string; fullPath: string; mtimeMs: number }> =
      [];

    for (const entry of entries) {
      if (!/^world_.*\.zip$/i.test(entry)) continue;
      const safeName = this.serverPaths.assertSafeEntryName(entry);
      const fullPath = this.serverPaths.resolveWithin(backupDir, safeName);
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat && stat.isFile()) {
        autoBackups.push({ name: safeName, fullPath, mtimeMs: stat.mtimeMs });
      }
    }

    // Keep newest first; filename timestamp breaks same-millisecond ties deterministically
    autoBackups.sort((a, b) => {
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return b.name.localeCompare(a.name);
    });

    const toDelete = autoBackups.slice(keepCount);
    const deleted: string[] = [];
    for (const item of toDelete) {
      await fsOpWithRetry(() => fsp.unlink(item.fullPath));
      deleted.push(item.name);
    }

    return {
      deleted,
      kept: autoBackups.length - deleted.length,
    };
  }
}
