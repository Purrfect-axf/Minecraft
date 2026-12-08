import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  applyJvmConfig,
  buildJvmFlags,
  readJvmConfig,
} from '../src/server/lib/jvm-flags.ts';

describe('jvm-flags builder and safe writer', () => {
  const tempDirs: string[] = [];

  async function makeServerDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-jvm-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length) {
      await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('builds Aikar flags for standard (<12GB) and large (>=12GB) heap', () => {
    const small = buildJvmFlags({ preset: 'aikar', ramGb: 8 });
    expect(small).toContain('-Xmx8G');
    expect(small).toContain('-XX:G1HeapRegionSize=8M');
    expect(small).toContain('-Dusing.aikars.flags=https://mcflags.emc.gs');

    const large = buildJvmFlags({ preset: 'aikar', ramGb: 16 });
    expect(large).toContain('-Xmx16G');
    expect(large).toContain('-XX:G1HeapRegionSize=16M');
    expect(large).toContain('-XX:G1NewSizePercent=40');
  });

  test('applyJvmConfig creates .bak backup before overwriting run.bat and user_jvm_args.txt', async () => {
    const dir = await makeServerDir();
    const batPath = path.join(dir, 'run.bat');
    const originalBat = '@echo off\r\njava -Xmx4G -jar paper-1.21.jar nogui\r\npause\r\n';
    await fsp.writeFile(batPath, originalBat, 'utf8');

    const total32Gb = 32 * 1024 ** 3;
    const applied = await applyJvmConfig(dir, {
      preset: 'aikar',
      ramGb: 10,
      totalRamBytes: total32Gb,
    });

    expect(applied.targetFile).toBe('run.bat');
    expect(applied.backupFile).toBe('run.bat.bak');
    expect(applied.exceedsSafeThreshold).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'run.bat.bak'), 'utf8')).toBe(originalBat);

    const updatedBat = fs.readFileSync(batPath, 'utf8');
    expect(updatedBat).toContain('-jar paper-1.21.jar nogui');
    expect(updatedBat).toContain('-Dusing.aikars.flags=https://mcflags.emc.gs');

    const state = await readJvmConfig(dir, total32Gb);
    expect(state.preset).toBe('aikar');
    expect(state.ramGb).toBe(10);

    // Rejects RAM exceeding host RAM
    await expect(
      applyJvmConfig(dir, {
        preset: 'standard',
        ramGb: 64,
        totalRamBytes: total32Gb,
      }),
    ).rejects.toThrow();
  });
});
