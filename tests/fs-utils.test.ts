import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  fsOpWithRetry,
  isLockError,
  safeMoveFile,
  safeUnzip,
} from '../src/server/lib/fs-utils.ts';
import { PathValidationError, ServerPaths } from '../src/server/lib/server-paths.ts';

describe('fs-utils & safeUnzip', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-fs-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('fsOpWithRetry retries transient Windows lock errors', async () => {
    expect(isLockError({ code: 'EBUSY' })).toBe(true);
    expect(isLockError({ code: 'ENOENT' })).toBe(false);

    let attempts = 0;
    const val = await fsOpWithRetry(
      () => {
        attempts++;
        if (attempts < 3) {
          const err = new Error('locked') as Error & { code: string };
          err.code = 'EBUSY';
          throw err;
        }
        return 'ok';
      },
      { retries: 4, delayMs: 1, sleepFn: async () => {} },
    );
    expect(val).toBe('ok');
    expect(attempts).toBe(3);

    let nonLockAttempts = 0;
    await expect(
      fsOpWithRetry(
        () => {
          nonLockAttempts++;
          const err = new Error('missing') as Error & { code: string };
          err.code = 'ENOENT';
          throw err;
        },
        { retries: 4, delayMs: 1, sleepFn: async () => {} },
      ),
    ).rejects.toThrow('missing');
    expect(nonLockAttempts).toBe(1);
  });

  test('safeMoveFile falls back to copy+unlink across volumes (EXDEV)', async () => {
    let copied = false;
    let unlinked = false;
    await safeMoveFile('a', 'b', {
      renameFn: async () => {
        const err = new Error('cross-device') as Error & { code: string };
        err.code = 'EXDEV';
        throw err;
      },
      copyFn: async () => {
        copied = true;
      },
      unlinkFn: async () => {
        unlinked = true;
      },
    });
    expect(copied).toBe(true);
    expect(unlinked).toBe(true);
  });

  test('safeUnzip extracts valid archive and blocks Zip Slip + limits', async () => {
    const dir = await makeTempDir();
    const sp = new ServerPaths(dir);

    const goodZipPath = path.join(dir, 'good.zip');
    const goodZip = new AdmZip();
    goodZip.addFile('config/settings.yml', Buffer.from('difficulty: hard\n'));
    goodZip.writeZip(goodZipPath);

    const dest = path.join(dir, 'out');
    const report = await safeUnzip(goodZipPath, dest, { serverPaths: sp });
    expect(report.extractedFiles).toBe(1);
    expect(fs.readFileSync(path.join(dest, 'config', 'settings.yml'), 'utf8')).toBe(
      'difficulty: hard\n',
    );

    // Zip Slip using mutated entryName because AdmZip.addFile sanitizes internally
    const evilZipPath = path.join(dir, 'evil.zip');
    const evilZip = new AdmZip();
    evilZip.addFile('evil.txt', Buffer.from('pwned'));
    evilZip.getEntries()[0].entryName = '../../evil.txt';
    evilZip.writeZip(evilZipPath);

    await expect(
      safeUnzip(evilZipPath, path.join(dir, 'out-evil'), { serverPaths: sp }),
    ).rejects.toThrow(PathValidationError);

    // Byte cap enforcement
    await expect(
      safeUnzip(goodZipPath, path.join(dir, 'out-cap'), {
        serverPaths: sp,
        maxTotalBytes: 5,
      }),
    ).rejects.toThrow(PathValidationError);
  });
});
