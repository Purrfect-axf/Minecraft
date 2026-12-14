import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { JvmPreset } from '../../shared/types.ts';

export interface JvmConfigState {
  preset: JvmPreset;
  ramGb: number;
  targetFile: 'user_jvm_args.txt' | 'run.bat' | 'start.bat';
  flags: string[];
  hostTotalRamGb: number;
  safeMaxRamGb: number;
  exceedsSafeThreshold: boolean;
}

export function getHostRamBounds(totalBytes = os.totalmem()): {
  hostTotalRamGb: number;
  safeMaxRamGb: number;
} {
  const hostTotalRamGb = Math.max(
    1,
    Math.floor((totalBytes / 1024 ** 3) * 10) / 10,
  );
  const safeMaxRamGb = Math.max(1, Math.floor(hostTotalRamGb * 0.8));
  return { hostTotalRamGb, safeMaxRamGb };
}

export function buildJvmFlags({
  preset,
  ramGb,
}: {
  preset: JvmPreset;
  ramGb: number;
}): string[] {
  const safeRam = Math.max(1, Math.round(ramGb));
  const memFlags = [`-Xms${safeRam}G`, `-Xmx${safeRam}G`];

  if (preset === 'standard') {
    return [...memFlags, '-Dfile.encoding=UTF-8'];
  }

  if (preset === 'modded') {
    return [
      ...memFlags,
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:+AlwaysPreTouch',
      '-XX:G1HeapRegionSize=16M',
      '-XX:G1ReservePercent=15',
      '-XX:InitiatingHeapOccupancyPercent=20',
      '-Dfile.encoding=UTF-8',
    ];
  }

  // Aikar's Flags (standard <12GB vs large >=12GB memory profile)
  const highMem = safeRam >= 12;
  return [
    ...memFlags,
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    '-XX:+AlwaysPreTouch',
    `-XX:G1NewSizePercent=${highMem ? 40 : 30}`,
    `-XX:G1MaxNewSizePercent=${highMem ? 50 : 40}`,
    `-XX:G1HeapRegionSize=${highMem ? '16M' : '8M'}`,
    `-XX:G1ReservePercent=${highMem ? 15 : 20}`,
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${highMem ? 20 : 15}`,
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
    '-Daikars.new.flags=true',
    '-Dfile.encoding=UTF-8',
  ];
}

function detectPresetFromFlags(rawText: string): JvmPreset {
  if (
    rawText.includes('using.aikars.flags') ||
    rawText.includes('G1MixedGCCountTarget=4')
  ) {
    return 'aikar';
  }
  if (rawText.includes('UseG1GC') && rawText.includes('G1HeapRegionSize')) {
    return 'modded';
  }
  return 'standard';
}

function parseRamGbFromText(rawText: string): number {
  const match = rawText.match(/-Xmx(\d+)\s*([GMgm])/);
  if (!match) return 4;
  const num = Number.parseInt(match[1], 10);
  if (Number.isNaN(num) || num <= 0) return 4;
  if (match[2].toUpperCase() === 'M') {
    return Math.max(1, Math.round(num / 1024));
  }
  return num;
}

export async function readJvmConfig(
  targetFolder: string,
  totalRamBytes = os.totalmem(),
): Promise<JvmConfigState> {
  const { hostTotalRamGb, safeMaxRamGb } = getHostRamBounds(totalRamBytes);
  const jvmArgsPath = path.join(targetFolder, 'user_jvm_args.txt');
  const runBatPath = path.join(targetFolder, 'run.bat');
  const startBatPath = path.join(targetFolder, 'start.bat');

  const usesJvmArgsFile = fs.existsSync(jvmArgsPath);
  const batFile: 'run.bat' | 'start.bat' =
    !fs.existsSync(runBatPath) && fs.existsSync(startBatPath)
      ? 'start.bat'
      : 'run.bat';
  const batPath = path.join(targetFolder, batFile);
  const targetFile: 'user_jvm_args.txt' | 'run.bat' | 'start.bat' = usesJvmArgsFile
    ? 'user_jvm_args.txt'
    : batFile;

  let rawText = '';
  if (usesJvmArgsFile) {
    rawText = await fsp.readFile(jvmArgsPath, 'utf8');
  } else if (fs.existsSync(batPath)) {
    rawText = await fsp.readFile(batPath, 'utf8');
  }

  const ramGb = parseRamGbFromText(rawText);
  const preset = detectPresetFromFlags(rawText);
  const flags = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('-'));

  return {
    preset,
    ramGb,
    targetFile,
    flags: flags.length ? flags : buildJvmFlags({ preset, ramGb }),
    hostTotalRamGb,
    safeMaxRamGb,
    exceedsSafeThreshold: ramGb > safeMaxRamGb,
  };
}

export async function applyJvmConfig(
  targetFolder: string,
  {
    preset,
    ramGb,
    totalRamBytes = os.totalmem(),
  }: { preset: JvmPreset; ramGb: number; totalRamBytes?: number },
): Promise<JvmConfigState & { backupFile: string | null }> {
  const { hostTotalRamGb, safeMaxRamGb } = getHostRamBounds(totalRamBytes);
  if (!Number.isFinite(ramGb) || ramGb < 1 || ramGb > hostTotalRamGb) {
    throw new Error(
      `ค่า RAM ต้องอยู่ระหว่าง 1 ถึง ${Math.floor(hostTotalRamGb)} GB`,
    );
  }
  if (!['standard', 'aikar', 'modded'].includes(preset)) {
    throw new Error('JVM preset ไม่ถูกต้อง');
  }

  const safeRam = Math.round(ramGb);
  const flags = buildJvmFlags({ preset, ramGb: safeRam });
  const jvmArgsPath = path.join(targetFolder, 'user_jvm_args.txt');
  const runBatPath = path.join(targetFolder, 'run.bat');
  const startBatPath = path.join(targetFolder, 'start.bat');
  const batFile: 'run.bat' | 'start.bat' =
    !fs.existsSync(runBatPath) && fs.existsSync(startBatPath)
      ? 'start.bat'
      : 'run.bat';
  const batPath = path.join(targetFolder, batFile);

  let batUsesJvmArgs = false;
  let existingJar = 'server.jar';
  if (fs.existsSync(batPath)) {
    const batRaw = await fsp.readFile(batPath, 'utf8');
    if (batRaw.includes('@user_jvm_args.txt')) {
      batUsesJvmArgs = true;
    }
    const jarMatch = batRaw.match(/-jar\s+("[^"]+"|\S+)/i);
    if (jarMatch && jarMatch[1]) {
      existingJar = jarMatch[1];
    }
  }

  const targetFile: 'user_jvm_args.txt' | 'run.bat' | 'start.bat' =
    fs.existsSync(jvmArgsPath) || batUsesJvmArgs
      ? 'user_jvm_args.txt'
      : batFile;
  const targetPath = path.join(targetFolder, targetFile);
  const backupPath = `${targetPath}.bak`;

  let backupFile: string | null = null;
  if (fs.existsSync(targetPath)) {
    await fsp.copyFile(targetPath, backupPath);
    backupFile = path.basename(backupPath);
  }

  if (targetFile === 'user_jvm_args.txt') {
    const content =
      `# Generated by Voxelyth (${preset})\n` +
      flags.join('\n') +
      '\n';
    await fsp.writeFile(targetPath, content, 'utf8');
  } else {
    const content = `@echo off\r\njava ${flags.join(' ')} -jar ${existingJar} nogui\r\npause\r\n`;
    await fsp.writeFile(targetPath, content, 'utf8');
  }

  return {
    preset,
    ramGb: safeRam,
    targetFile,
    flags,
    hostTotalRamGb,
    safeMaxRamGb,
    exceedsSafeThreshold: safeRam > safeMaxRamGb,
    backupFile,
  };
}
