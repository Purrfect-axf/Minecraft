import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { fsOpWithRetry, safeMoveFile, safeUnzip } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';

export const MAX_READ_BYTES = 2 * 1024 * 1024; // 2MB
export const MAX_ICON_BYTES = 2 * 1024 * 1024; // 2MB
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const BINARY_FILE_EXTENSIONS = new Set([
  '.jar',
  '.zip',
  '.gz',
  '.tgz',
  '.tar',
  '.7z',
  '.rar',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.dat',
  '.dat_old',
  '.mca',
  '.mcr',
  '.nbt',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.ogg',
  '.mp3',
  '.wav',
  '.class',
  '.pdf',
]);

export function isBinaryFileName(fileName: string): boolean {
  const lower = path.basename(fileName || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return false;
  return BINARY_FILE_EXTENSIONS.has(lower.slice(dot));
}

export class FileServiceError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'FileServiceError';
    this.status = status;
  }
}

export interface UploadedFileLike {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export function isValidPngHeader(buffer: Uint8Array): boolean {
  if (buffer.byteLength < PNG_SIGNATURE.byteLength) return false;
  for (let i = 0; i < PNG_SIGNATURE.byteLength; i++) {
    if (buffer[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export class FileService {
  private readonly serverPaths: ServerPaths;
  private maxUploadBytes: number;

  constructor({
    serverPaths,
    maxUploadBytes = 500 * 1024 * 1024,
  }: {
    serverPaths: ServerPaths;
    maxUploadBytes?: number;
  }) {
    this.serverPaths = serverPaths;
    this.maxUploadBytes = maxUploadBytes;
  }

  setMaxUploadBytes(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this.maxUploadBytes = bytes;
    }
  }

  async list(serverName: string, subPath = '') {
    const target = this.serverPaths.resolveServerFile(serverName, subPath);
    if (!fs.existsSync(target)) {
      throw new FileServiceError('ไม่พบโฟลเดอร์ปลายทาง', 404);
    }

    const entries = await fsp.readdir(target, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (entry) => {
        const itemPath = path.join(target, entry.name);
        let size = 0;
        let mtime = new Date();
        try {
          const stats = await fsp.stat(itemPath);
          size = stats.size;
          mtime = stats.mtime;
        } catch {
          // Ignore un-stat-able virtual entries
        }
        return {
          name: entry.name,
          isDir: entry.isDirectory(),
          size: (size / 1024).toFixed(1),
          mtime,
        };
      }),
    );

    items.sort(
      (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
    );
    return { items, currentPath: subPath };
  }

  async read(serverName: string, filePath: string) {
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    if (!fs.existsSync(target)) {
      throw new FileServiceError('ไม่พบไฟล์', 404);
    }

    const stats = await fsp.stat(target);
    if (stats.isDirectory()) {
      throw new FileServiceError('ไม่สามารถอ่านโฟลเดอร์เป็นไฟล์ข้อความได้', 400);
    }

    if (isBinaryFileName(target)) {
      throw new FileServiceError(
        'ไฟล์นี้เป็นไฟล์ Binary ไม่สามารถเปิดแก้ไขเป็นข้อความได้',
        400,
      );
    }

    const probeLen = Math.min(stats.size, 8192);
    if (probeLen > 0) {
      const probeBuf = Buffer.alloc(probeLen);
      const probeHandle = await fsp.open(target, 'r');
      try {
        await probeHandle.read(probeBuf, 0, probeLen, 0);
      } finally {
        await probeHandle.close();
      }
      if (probeBuf.includes(0)) {
        throw new FileServiceError(
          'ไฟล์นี้เป็นไฟล์ Binary ไม่สามารถเปิดแก้ไขเป็นข้อความได้',
          400,
        );
      }
    }

    if (stats.size > MAX_READ_BYTES) {
      const buffer = Buffer.alloc(MAX_READ_BYTES);
      const handle = await fsp.open(target, 'r');
      try {
        await handle.read(buffer, 0, MAX_READ_BYTES, stats.size - MAX_READ_BYTES);
      } finally {
        await handle.close();
      }
      const lines = buffer.toString('utf8').split('\n');
      return {
        content: lines.slice(-500).join('\n'),
        isPartial: true,
        message: 'ไฟล์ใหญ่เกินไป แสดงเฉพาะ 500 บรรทัดล่าสุด (Read-Only)',
      };
    }

    const content = await fsp.readFile(target, 'utf8');
    return { content, isPartial: false };
  }

  async write(serverName: string, filePath: string, content: string): Promise<void> {
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, String(content ?? ''), 'utf8');
  }

  async saveUploadedFile(
    serverName: string,
    subPath: string,
    file: UploadedFileLike | null | undefined,
  ): Promise<{ fileName: string; destPath: string }> {
    if (!file) {
      throw new FileServiceError('ไม่พบไฟล์อัปโหลด', 400);
    }
    if (file.size > this.maxUploadBytes) {
      throw new FileServiceError(
        `ไฟล์ใหญ่เกินกำหนด (สูงสุด ${Math.round(this.maxUploadBytes / (1024 * 1024))} MB)`,
        413,
      );
    }

    const safeFileName = this.serverPaths.assertSafeEntryName(
      path.basename(file.name || ''),
    );
    const targetFolder = this.serverPaths.resolveServerFile(
      serverName,
      subPath || '',
    );
    await fsp.mkdir(targetFolder, { recursive: true });
    const destPath = this.serverPaths.resolveWithin(targetFolder, safeFileName);

    const tempUploadDir = path.join(this.serverPaths.root, '.tmp-uploads');
    await fsp.mkdir(tempUploadDir, { recursive: true });
    const tempFilePath = path.join(
      tempUploadDir,
      `${Date.now()}-${crypto.randomUUID()}.upload`,
    );

    try {
      const data = new Uint8Array(await file.arrayBuffer());
      if (data.byteLength > this.maxUploadBytes) {
        throw new FileServiceError(
          `ไฟล์ใหญ่เกินกำหนด (สูงสุด ${Math.round(this.maxUploadBytes / (1024 * 1024))} MB)`,
          413,
        );
      }
      await fsp.writeFile(tempFilePath, data);
      await fsOpWithRetry(() => safeMoveFile(tempFilePath, destPath));
      return { fileName: safeFileName, destPath };
    } finally {
      if (fs.existsSync(tempFilePath)) {
        await fsp.unlink(tempFilePath).catch(() => {});
      }
    }
  }

  async readServerIcon(serverName: string): Promise<Buffer | null> {
    const iconPath = this.serverPaths.resolveServerFile(serverName, 'server-icon.png');
    if (!fs.existsSync(iconPath)) return null;
    return fsp.readFile(iconPath);
  }

  async saveServerIcon(
    serverName: string,
    input: UploadedFileLike | Uint8Array | Buffer | null | undefined,
  ): Promise<{ fileName: string; bytes: number }> {
    if (!input) {
      throw new FileServiceError('ไม่พบไฟล์ server-icon.png', 400);
    }

    let bytes: Uint8Array;
    if (input instanceof Uint8Array || Buffer.isBuffer(input)) {
      bytes = input;
    } else {
      if (input.size > MAX_ICON_BYTES) {
        throw new FileServiceError('ไฟล์ server-icon.png ต้องมีขนาดไม่เกิน 2 MB', 413);
      }
      bytes = new Uint8Array(await input.arrayBuffer());
    }

    if (bytes.byteLength === 0) {
      throw new FileServiceError('ไฟล์รูปภาพว่างเปล่า', 400);
    }
    if (bytes.byteLength > MAX_ICON_BYTES) {
      throw new FileServiceError('ไฟล์ server-icon.png ต้องมีขนาดไม่เกิน 2 MB', 413);
    }
    if (!isValidPngHeader(bytes)) {
      throw new FileServiceError(
        'รองรับเฉพาะไฟล์ PNG ที่ถูกต้อง (header ไม่ใช่ PNG)',
        400,
      );
    }

    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      throw new FileServiceError('ไม่พบเซิร์ฟเวอร์', 404);
    }

    const destPath = this.serverPaths.resolveServerFile(serverName, 'server-icon.png');
    const tempUploadDir = path.join(this.serverPaths.root, '.tmp-uploads');
    await fsp.mkdir(tempUploadDir, { recursive: true });
    const tempPath = path.join(
      tempUploadDir,
      `${Date.now()}-${crypto.randomUUID()}.png.tmp`,
    );

    try {
      await fsp.writeFile(tempPath, bytes);
      await fsOpWithRetry(() => safeMoveFile(tempPath, destPath));
      return { fileName: 'server-icon.png', bytes: bytes.byteLength };
    } finally {
      if (fs.existsSync(tempPath)) {
        await fsp.unlink(tempPath).catch(() => {});
      }
    }
  }

  async remove(serverName: string, filePath: string): Promise<void> {
    if (!filePath || !String(filePath).trim()) {
      throw new FileServiceError(
        'ไม่อนุญาตให้ลบโฟลเดอร์หลักของเซิร์ฟเวอร์ผ่าน API นี้',
        400,
      );
    }
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    if (fs.existsSync(target)) {
      await fsOpWithRetry(() => fsp.rm(target, { recursive: true, force: true }));
    }
  }

  async createFile(
    serverName: string,
    subPath: string,
    fileName: string,
    content = '',
  ): Promise<{ fileName: string; relativePath: string }> {
    const safeName = this.serverPaths.assertSafeEntryName(fileName);
    if (isBinaryFileName(safeName)) {
      throw new FileServiceError(
        'ไม่สามารถสร้างไฟล์นามสกุล Binary ผ่านตัวแก้ไขข้อความได้',
        400,
      );
    }
    const parentDir = this.serverPaths.resolveServerFile(
      serverName,
      subPath || '',
    );
    await fsp.mkdir(parentDir, { recursive: true });
    const target = this.serverPaths.resolveWithin(parentDir, safeName);
    if (fs.existsSync(target)) {
      throw new FileServiceError(`มีไฟล์หรือโฟลเดอร์ชื่อ "${safeName}" อยู่แล้ว`, 409);
    }
    await fsp.writeFile(target, String(content ?? ''), 'utf8');
    const relativePath = subPath
      ? `${subPath.replace(/\\/g, '/').replace(/\/+$/, '')}/${safeName}`
      : safeName;
    return { fileName: safeName, relativePath };
  }

  async removeMany(
    serverName: string,
    filePaths: string[],
  ): Promise<{ deletedCount: number; deleted: string[] }> {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      throw new FileServiceError('กรุณาเลือกอย่างน้อย 1 รายการเพื่อลบ', 400);
    }
    if (filePaths.length > 200) {
      throw new FileServiceError('ลบพร้อมกันได้สูงสุด 200 รายการต่อครั้ง', 400);
    }
    // Validate all targets before mutating disk
    const resolvedTargets: Array<{ rel: string; full: string }> = [];
    for (const rawRel of filePaths) {
      const rel = String(rawRel || '').trim();
      if (!rel) {
        throw new FileServiceError(
          'ไม่อนุญาตให้ลบโฟลเดอร์หลักของเซิร์ฟเวอร์ผ่าน API นี้',
          400,
        );
      }
      const full = this.serverPaths.resolveServerFile(serverName, rel);
      resolvedTargets.push({ rel, full });
    }
    const deleted: string[] = [];
    for (const item of resolvedTargets) {
      if (fs.existsSync(item.full)) {
        await fsOpWithRetry(() =>
          fsp.rm(item.full, { recursive: true, force: true }),
        );
        deleted.push(item.rel);
      }
    }
    return { deletedCount: deleted.length, deleted };
  }

  async mkdir(serverName: string, subPath: string, folderName: string): Promise<void> {
    const safeName = this.serverPaths.assertSafeEntryName(folderName);
    const parentDir = this.serverPaths.resolveServerFile(
      serverName,
      subPath || '',
    );
    const target = this.serverPaths.resolveWithin(parentDir, safeName);
    await fsp.mkdir(target, { recursive: true });
  }

  async rename(serverName: string, oldPath: string, newName: string): Promise<void> {
    const safeNewName = this.serverPaths.assertSafeEntryName(newName);
    const fullOldPath = this.serverPaths.resolveServerFile(serverName, oldPath);
    if (!fs.existsSync(fullOldPath)) {
      throw new FileServiceError('ไม่พบไฟล์หรือโฟลเดอร์เดิม', 404);
    }
    const fullNewPath = this.serverPaths.resolveWithin(
      path.dirname(fullOldPath),
      safeNewName,
    );
    await fsOpWithRetry(() => fsp.rename(fullOldPath, fullNewPath));
  }

  async duplicate(serverName: string, filePath: string): Promise<void> {
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    if (!fs.existsSync(target)) {
      throw new FileServiceError('ไม่พบไฟล์หรือโฟลเดอร์ต้นทาง', 404);
    }
    const parsed = path.parse(target);
    const copyName = `${parsed.name}_copy${parsed.ext}`;
    const dest = this.serverPaths.resolveWithin(parsed.dir, copyName);
    await fsp.cp(target, dest, { recursive: true });
  }

  async zip(serverName: string, filePath: string): Promise<void> {
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    if (!fs.existsSync(target)) {
      throw new FileServiceError('ไม่พบไฟล์หรือโฟลเดอร์ต้นทาง', 404);
    }
    const zipDest = this.serverPaths.resolveServerFile(
      serverName,
      `${filePath}.zip`,
    );
    const stats = await fsp.stat(target);

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipDest);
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
      archive.pipe(output);

      if (stats.isDirectory()) {
        archive.directory(target, path.basename(target));
      } else {
        archive.file(target, { name: path.basename(target) });
      }
      archive.finalize().catch(fail);
    });
  }

  async unzip(serverName: string, filePath: string) {
    const target = this.serverPaths.resolveServerFile(serverName, filePath);
    if (!/\.zip$/i.test(target)) {
      throw new FileServiceError('เลือกได้เฉพาะไฟล์ .zip', 400);
    }
    if (!fs.existsSync(target)) {
      throw new FileServiceError('ไม่พบไฟล์ .zip', 404);
    }
    const destRel = String(filePath).replace(/\.zip$/i, '');
    const destFolder = this.serverPaths.resolveServerFile(serverName, destRel);
    return safeUnzip(target, destFolder, {
      serverPaths: this.serverPaths,
      overwrite: true,
    });
  }

  resolveDownload(serverName: string, type: string, targetPath: string): string {
    if (!serverName || !targetPath) {
      throw new FileServiceError('ข้อมูลไม่ครบ', 400);
    }
    if (type === 'backup') {
      const safeName = this.serverPaths.assertSafeEntryName(targetPath);
      return this.serverPaths.resolveServerFile(
        serverName,
        path.join('backups', safeName),
      );
    }
    return this.serverPaths.resolveServerFile(serverName, targetPath);
  }
}
