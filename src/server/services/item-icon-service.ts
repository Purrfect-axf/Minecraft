import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_ITEM_ID_RE = /^[a-z0-9_]+$/;
const DEFAULT_NEGATIVE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_NEGATIVE_CACHE_ENTRIES = 2000;

export function hasValidPngSignature(buffer: Buffer): boolean {
  return buffer.length >= PNG_MAGIC.length && buffer.subarray(0, 8).equals(PNG_MAGIC);
}

export function normalizeItemIconId(rawId: string): string | null {
  const trimmed = String(rawId || '').trim().toLowerCase();
  if (!trimmed) return null;
  const clean = trimmed.startsWith('minecraft:')
    ? trimmed.slice('minecraft:'.length)
    : trimmed;
  if (!SAFE_ITEM_ID_RE.test(clean)) {
    return null;
  }
  return clean;
}

export class ItemIconService {
  private readonly cacheDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly negativeTtlMs: number;
  private readonly negativeCache = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<Buffer | null>>();

  constructor({
    dataDir,
    fetchFn = fetch,
    negativeTtlMs = DEFAULT_NEGATIVE_TTL_MS,
  }: {
    dataDir: string;
    fetchFn?: typeof fetch;
    negativeTtlMs?: number;
  }) {
    this.cacheDir = path.resolve(dataDir, 'item-icons');
    this.fetchFn = fetchFn;
    this.negativeTtlMs = negativeTtlMs;
  }

  private resolveCachePath(safeId: string): string {
    const resolved = path.resolve(this.cacheDir, `${safeId}.png`);
    const basePrefix = this.cacheDir.endsWith(path.sep)
      ? this.cacheDir
      : `${this.cacheDir}${path.sep}`;
    if (!resolved.startsWith(basePrefix)) {
      throw new Error('Unsafe item icon cache path');
    }
    return resolved;
  }

  private setNegativeCache(safeId: string): void {
    if (this.negativeTtlMs <= 0) return;
    if (this.negativeCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
      const oldestKey = this.negativeCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.negativeCache.delete(oldestKey);
      }
    }
    this.negativeCache.set(safeId, Date.now() + this.negativeTtlMs);
  }

  private isNegativelyCached(safeId: string): boolean {
    const expiresAt = this.negativeCache.get(safeId);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.negativeCache.delete(safeId);
      return false;
    }
    return true;
  }

  private async fetchWithTimeout(url: string): Promise<Buffer | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'image/png,image/*;q=0.8',
        },
      });
      if (!res.ok) return null;
      const arrBuf = await res.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      if (!hasValidPngSignature(buf)) {
        return null;
      }
      return buf;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchAndCache(safeId: string, cachePath: string): Promise<Buffer | null> {
    const candidates = [
      `https://mc.nerothe.com/img/1.21.4/minecraft_${safeId}.png`,
      `https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/item/${safeId}.png`,
      `https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/block/${safeId}.png`,
    ];

    for (const url of candidates) {
      const pngBuffer = await this.fetchWithTimeout(url);
      if (!pngBuffer) continue;

      try {
        await fsp.mkdir(this.cacheDir, { recursive: true });
        const tmpPath = path.join(
          this.cacheDir,
          `.tmp-${safeId}-${crypto.randomUUID()}.png`,
        );
        await fsp.writeFile(tmpPath, pngBuffer);
        await fsp.rename(tmpPath, cachePath).catch(async () => {
          await fsp.writeFile(cachePath, pngBuffer);
          await fsp.unlink(tmpPath).catch(() => {});
        });
      } catch {
        // Return valid buffer even if disk cache write fails temporarily
      }
      this.negativeCache.delete(safeId);
      return pngBuffer;
    }

    this.setNegativeCache(safeId);
    return null;
  }

  async getItemIcon(rawItemId: string): Promise<Buffer | null> {
    const safeId = normalizeItemIconId(rawItemId);
    if (!safeId) return null;

    const cachePath = this.resolveCachePath(safeId);
    if (fs.existsSync(cachePath)) {
      try {
        const cached = await fsp.readFile(cachePath);
        if (hasValidPngSignature(cached)) {
          return cached;
        }
        await fsp.unlink(cachePath).catch(() => {});
      } catch {
        // Fall through to remote fetch
      }
    }

    if (this.isNegativelyCached(safeId)) {
      return null;
    }

    const pending = this.inFlight.get(safeId);
    if (pending) return pending;

    const promise = this.fetchAndCache(safeId, cachePath).finally(() => {
      if (this.inFlight.get(safeId) === promise) {
        this.inFlight.delete(safeId);
      }
    });
    this.inFlight.set(safeId, promise);
    return promise;
  }
}
