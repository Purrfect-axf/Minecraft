import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { PathValidationError, type ServerPaths } from './server-paths.ts';

export function isLockError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fsOpWithRetry<T>(
  fn: () => Promise<T> | T,
  {
    retries = 6,
    delayMs = 300,
    sleepFn = defaultSleep,
  }: {
    retries?: number;
    delayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isLockError(err) || i === retries - 1) {
        throw err;
      }
      await sleepFn(delayMs);
    }
  }
  throw new Error('Retry loop exhausted');
}

export async function safeMoveFile(
  srcPath: string,
  destPath: string,
  {
    renameFn = fsp.rename,
    copyFn = fsp.copyFile,
    unlinkFn = fsp.unlink,
  }: {
    renameFn?: (src: string, dest: string) => Promise<void>;
    copyFn?: (src: string, dest: string) => Promise<void>;
    unlinkFn?: (src: string) => Promise<void>;
  } = {},
): Promise<void> {
  try {
    await renameFn(srcPath, destPath);
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'EXDEV') {
      await copyFn(srcPath, destPath);
      await unlinkFn(srcPath);
      return;
    }
    throw err;
  }
}

export async function safeUnzip(
  zipPath: string,
  destFolder: string,
  {
    serverPaths,
    maxFiles = 10000,
    maxTotalBytes = 1024 * 1024 * 1024,
    overwrite = true,
  }: {
    serverPaths: ServerPaths;
    maxFiles?: number;
    maxTotalBytes?: number;
    overwrite?: boolean;
  },
): Promise<{ extractedFiles: number; totalBytes: number }> {
  if (!serverPaths) {
    throw new Error('serverPaths is required for safeUnzip');
  }

  const resolvedDest = path.resolve(destFolder);
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();

  if (entries.length > maxFiles) {
    throw new PathValidationError(
      `ไฟล์ ZIP มีรายการเกินกำหนด (สูงสุด ${maxFiles} รายการ)`,
    );
  }

  let declaredTotalBytes = 0;
  const validatedEntries: Array<{
    entry: AdmZip.IZipEntry;
    targetPath: string;
  }> = [];

  for (const entry of entries) {
    const rawName = String(entry.entryName || '');
    const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) continue;

    if (
      rawName.startsWith('/') ||
      rawName.startsWith('\\') ||
      /^[a-zA-Z]:/.test(rawName) ||
      normalized.split('/').includes('..')
    ) {
      throw new PathValidationError(
        `พบ path อันตรายในไฟล์ ZIP (Zip Slip): ${rawName}`,
      );
    }

    const cleanRel = normalized.replace(/\/+$/, '');
    const targetPath = serverPaths.resolveWithin(resolvedDest, cleanRel);

    if (!entry.isDirectory) {
      const entrySize = Number(entry.header?.size || 0);
      if (entrySize < 0) {
        throw new PathValidationError(`ขนาดไฟล์ใน ZIP ไม่ถูกต้อง: ${rawName}`);
      }
      declaredTotalBytes += entrySize;
      if (declaredTotalBytes > maxTotalBytes) {
        throw new PathValidationError(
          'ขนาดไฟล์รวมหลังแตก ZIP เกินขีดจำกัดที่อนุญาต',
        );
      }
    }

    validatedEntries.push({ entry, targetPath });
  }

  await fsp.mkdir(resolvedDest, { recursive: true });

  let actualTotalBytes = 0;
  for (const { entry, targetPath } of validatedEntries) {
    if (entry.isDirectory) {
      await fsp.mkdir(targetPath, { recursive: true });
      continue;
    }

    const buffer = entry.getData();
    actualTotalBytes += buffer.length;
    if (actualTotalBytes > maxTotalBytes) {
      throw new PathValidationError(
        'ขนาดข้อมูลจริงหลังแตก ZIP เกินขีดจำกัดที่อนุญาต',
      );
    }

    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    if (!overwrite) {
      try {
        await fsp.access(targetPath);
        continue;
      } catch {
        // File does not exist yet
      }
    }
    await fsp.writeFile(targetPath, buffer);
  }

  return {
    extractedFiles: validatedEntries.filter((x) => !x.entry.isDirectory).length,
    totalBytes: actualTotalBytes,
  };
}

export function detectLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const addresses: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.push(entry.address);
      }
    }
  }
  return [...new Set(addresses)];
}

function isPrivateLanIp(ip: string): boolean {
  return (
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

export function getRadminIp(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string | null {
  let fallbackBy26: string | null = null;
  for (const [adapterName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const isRadminAdapter = /radmin/i.test(adapterName);
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address) {
        continue;
      }
      if (isRadminAdapter) {
        return entry.address;
      }
      if (!fallbackBy26 && entry.address.startsWith('26.')) {
        fallbackBy26 = entry.address;
      }
    }
  }
  return fallbackBy26;
}

export function getPreferredLanIp(): string {
  const ips = detectLanIpv4Addresses();
  return ips.find(isPrivateLanIp) || ips[0] || '127.0.0.1';
}
