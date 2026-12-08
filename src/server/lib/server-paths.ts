import fs from 'node:fs';
import path from 'node:path';

export class PathValidationError extends Error {
  public readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'PathValidationError';
  }
}

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export class ServerPaths {
  public root: string;

  constructor(root: string) {
    if (!root || typeof root !== 'string') {
      throw new Error('Root servers path is required');
    }
    this.root = path.resolve(root);
  }

  setRootPath(newRoot: string): string {
    if (!newRoot || typeof newRoot !== 'string' || !newRoot.trim()) {
      throw new PathValidationError('โฟลเดอร์เก็บเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    const resolved = path.resolve(newRoot.trim());
    fs.mkdirSync(resolved, { recursive: true });
    this.root = resolved;
    return resolved;
  }

  assertServerName(name: unknown): string {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new PathValidationError('ชื่อเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return name;
  }

  assertSafeEntryName(name: unknown): string {
    if (
      typeof name !== 'string' ||
      !name ||
      name === '.' ||
      name === '..' ||
      name.includes('\0') ||
      name.includes('/') ||
      name.includes('\\')
    ) {
      throw new PathValidationError('ชื่อไฟล์หรือโฟลเดอร์ไม่ถูกต้อง');
    }
    return name;
  }

  resolveServer(name: unknown): string {
    return this.resolveWithin(this.root, this.assertServerName(name));
  }

  resolveServerFile(name: unknown, relativePath: unknown = ''): string {
    return this.resolveWithin(this.resolveServer(name), relativePath);
  }

  resolveWithin(base: string, relativePath: unknown = ''): string {
    if (typeof relativePath !== 'string') {
      throw new PathValidationError('พาธไม่ถูกต้อง');
    }
    if (relativePath.includes('\0')) {
      throw new PathValidationError('พาธไม่ถูกต้อง');
    }

    const cleaned = relativePath.trim();
    if (
      path.isAbsolute(cleaned) ||
      /^[a-zA-Z]:/.test(cleaned) ||
      cleaned.startsWith('/') ||
      cleaned.startsWith('\\')
    ) {
      throw new PathValidationError('ไม่อนุญาต absolute path');
    }

    const normalizedRel = cleaned.replace(/\\/g, '/');
    const resolvedBase = path.resolve(base);
    const resolved = path.resolve(resolvedBase, normalizedRel);

    const cmpBase = normalizeForComparison(resolvedBase);
    const cmpTarget = normalizeForComparison(resolved);

    if (cmpTarget !== cmpBase && !cmpTarget.startsWith(cmpBase + path.sep)) {
      throw new PathValidationError('พาธอยู่นอกโฟลเดอร์ที่อนุญาต');
    }

    return resolved;
  }
}
