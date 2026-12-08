import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { fsOpWithRetry, safeMoveFile } from '../lib/fs-utils.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { NotificationBus } from './notification-bus.ts';

export function compareVersionsLoose(a: string, b: string): number {
  const pa = String(a)
    .split(/[.\-+]/)
    .map((s) => Number.parseInt(s, 10));
  const pb = String(b)
    .split(/[.\-+]/)
    .map((s) => Number.parseInt(s, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number.isNaN(pa[i]) ? 0 : pa[i];
    const nb = Number.isNaN(pb[i]) ? 0 : pb[i];
    if (na !== nb) return na - nb;
  }
  return 0;
}

export class ModService {
  private readonly serverPaths: ServerPaths;
  private readonly notificationBus?: NotificationBus;

  constructor({
    serverPaths,
    notificationBus,
  }: {
    serverPaths: ServerPaths;
    notificationBus?: NotificationBus;
  }) {
    this.serverPaths = serverPaths;
    this.notificationBus = notificationBus;
  }

  readModMetadata(
    modPath: string,
  ): { modId: string; version: string; loader: string } | null {
    try {
      const zip = new AdmZip(modPath);
      const fabricEntry = zip.getEntry('fabric.mod.json');
      if (fabricEntry) {
        const json = JSON.parse(zip.readAsText(fabricEntry)) as {
          id?: string;
          version?: string;
        };
        if (json.id) {
          return {
            modId: json.id,
            version: String(json.version || '0'),
            loader: 'fabric',
          };
        }
      }

      const forgeEntry =
        zip.getEntry('META-INF/mods.toml') ||
        zip.getEntry('META-INF/neoforge.mods.toml');
      if (forgeEntry) {
        const toml = zip.readAsText(forgeEntry);
        const idMatch = toml.match(/modId\s*=\s*"([^"]+)"/i);
        const verMatch = toml.match(/version\s*=\s*"([^"]+)"/i);
        if (idMatch) {
          return {
            modId: idMatch[1],
            version: verMatch ? verMatch[1] : '0',
            loader: 'forge',
          };
        }
      }
    } catch {
      // Malformed jar ignored
    }
    return null;
  }

  async scanAndDisableClientOnlyMods(targetFolder: string) {
    const modsFolder = path.join(targetFolder, 'mods');
    const disabledFolder = path.join(targetFolder, 'quarantined-client-mods');
    const report: {
      checked: number;
      disabled: string[];
      movedDetails: Array<{ file: string; from: string; to: string; reason: string }>;
      destinationFolder: string;
    } = {
      checked: 0,
      disabled: [],
      movedDetails: [],
      destinationFolder: 'quarantined-client-mods',
    };

    if (!fs.existsSync(modsFolder)) return report;
    const modFiles = (await fsp.readdir(modsFolder)).filter((f) =>
      f.toLowerCase().endsWith('.jar'),
    );

    for (const modFile of modFiles) {
      report.checked++;
      const modPath = path.join(modsFolder, modFile);
      let isClientOnly = false;
      let reason = '';

      try {
        const zip = new AdmZip(modPath);
        const fabricEntry = zip.getEntry('fabric.mod.json');
        if (fabricEntry) {
          const json = JSON.parse(zip.readAsText(fabricEntry)) as {
            environment?: string;
          };
          if (json.environment === 'client') {
            isClientOnly = true;
            reason = 'fabric.mod.json environment=client';
          }
        }
        const forgeEntry =
          zip.getEntry('META-INF/mods.toml') ||
          zip.getEntry('META-INF/neoforge.mods.toml');
        if (!isClientOnly && forgeEntry) {
          const toml = zip.readAsText(forgeEntry);
          if (/side\s*=\s*"CLIENT"/i.test(toml)) {
            isClientOnly = true;
            reason = 'mods.toml side="CLIENT"';
          }
        }
      } catch {
        // Ignore broken jars
      }

      if (isClientOnly) {
        await fsp.mkdir(disabledFolder, { recursive: true });
        await fsOpWithRetry(() =>
          safeMoveFile(modPath, path.join(disabledFolder, modFile)),
        );
        report.disabled.push(modFile);
        report.movedDetails.push({
          file: modFile,
          from: `mods/${modFile}`,
          to: `quarantined-client-mods/${modFile}`,
          reason,
        });
      }
    }

    return report;
  }

  async scanForDuplicateMods(targetFolder: string) {
    const modsFolder = path.join(targetFolder, 'mods');
    const quarantineFolder = path.join(
      targetFolder,
      'quarantined-duplicate-mods',
    );
    const report: {
      checked: number;
      quarantined: Array<{
        modId: string;
        file: string;
        version: string;
        keptInstead: string;
        from: string;
        to: string;
      }>;
      destinationFolder: string;
    } = {
      checked: 0,
      quarantined: [],
      destinationFolder: 'quarantined-duplicate-mods',
    };

    if (!fs.existsSync(modsFolder)) return report;
    const modFiles = (await fsp.readdir(modsFolder)).filter((f) =>
      f.toLowerCase().endsWith('.jar'),
    );
    const groups = new Map<
      string,
      Array<{ file: string; version: string; mtimeMs: number }>
    >();

    for (const modFile of modFiles) {
      report.checked++;
      const modPath = path.join(modsFolder, modFile);
      const meta = this.readModMetadata(modPath);
      if (!meta) continue;
      const stat = await fsp.stat(modPath);
      if (!groups.has(meta.modId)) groups.set(meta.modId, []);
      groups.get(meta.modId)!.push({
        file: modFile,
        version: meta.version,
        mtimeMs: stat.mtimeMs,
      });
    }

    for (const [modId, versions] of groups.entries()) {
      if (versions.length < 2) continue;
      versions.sort((a, b) => {
        const cmp = compareVersionsLoose(b.version, a.version);
        return cmp !== 0 ? cmp : b.mtimeMs - a.mtimeMs;
      });
      const keep = versions[0];
      const older = versions.slice(1);
      if (!older.length) continue;

      await fsp.mkdir(quarantineFolder, { recursive: true });
      for (const dupe of older) {
        try {
          await fsOpWithRetry(() =>
            safeMoveFile(
              path.join(modsFolder, dupe.file),
              path.join(quarantineFolder, dupe.file),
            ),
          );
          report.quarantined.push({
            modId,
            file: dupe.file,
            version: dupe.version,
            keptInstead: `${keep.file} (v${keep.version})`,
            from: `mods/${dupe.file}`,
            to: `quarantined-duplicate-mods/${dupe.file}`,
          });
        } catch {
          // Locked file skipped
        }
      }
    }

    return report;
  }

  async parseCrashLogsForMods(targetFolder: string) {
    const modsFolder = path.join(targetFolder, 'mods');
    const quarantineFolder = path.join(targetFolder, 'quarantined-crash-mods');
    const report: {
      scannedFiles: number;
      quarantined: string[];
      movedDetails: Array<{ file: string; from: string; to: string; reason: string }>;
      destinationFolder: string;
    } = {
      scannedFiles: 0,
      quarantined: [],
      movedDetails: [],
      destinationFolder: 'quarantined-crash-mods',
    };

    if (!fs.existsSync(modsFolder)) return report;
    const modFiles = (await fsp.readdir(modsFolder)).filter((f) =>
      f.toLowerCase().endsWith('.jar'),
    );
    if (!modFiles.length) return report;

    let combinedText = '';
    const logPath = path.join(targetFolder, 'logs', 'latest.log');
    if (fs.existsSync(logPath)) {
      try {
        combinedText += await fsp.readFile(logPath, 'utf8');
        report.scannedFiles++;
      } catch {
        // Ignore
      }
    }

    const crashDir = path.join(targetFolder, 'crash-reports');
    if (fs.existsSync(crashDir)) {
      try {
        const crashNames = (await fsp.readdir(crashDir)).filter((f) =>
          f.toLowerCase().endsWith('.txt'),
        );
        const withMtime = await Promise.all(
          crashNames.map(async (f) => ({
            f,
            mtime: (await fsp.stat(path.join(crashDir, f))).mtimeMs,
          })),
        );
        withMtime.sort((a, b) => b.mtime - a.mtime);
        for (const { f } of withMtime.slice(0, 5)) {
          try {
            combinedText +=
              '\n' + (await fsp.readFile(path.join(crashDir, f), 'utf8'));
            report.scannedFiles++;
          } catch {
            // Ignore
          }
        }
      } catch {
        // Ignore
      }
    }

    if (!combinedText) return report;
    const hasCrashSignal =
      /(Exception in thread|Mod resolution failed|A fatal error has been detected|Caused by:|--- MINECRAFT CRASH REPORT ---)/i.test(
        combinedText,
      );
    if (!hasCrashSignal) return report;

    for (const modFile of modFiles) {
      const baseName = modFile.replace(/\.jar$/i, '');
      const modIdGuess = baseName.split(/[-_]\d/)[0];
      const escapedFile = modFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedId = modIdGuess.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(
        `(${escapedFile}|\\b${escapedId}\\b)[^\\n]{0,120}(Exception|Error|Caused by)|((Exception|Error|Caused by)[^\\n]{0,120}(${escapedFile}|\\b${escapedId}\\b))`,
        'i',
      );

      if (pattern.test(combinedText)) {
        try {
          await fsp.mkdir(quarantineFolder, { recursive: true });
          await fsOpWithRetry(() =>
            safeMoveFile(
              path.join(modsFolder, modFile),
              path.join(quarantineFolder, modFile),
            ),
          );
          report.quarantined.push(modFile);
          report.movedDetails.push({
            file: modFile,
            from: `mods/${modFile}`,
            to: `quarantined-crash-mods/${modFile}`,
            reason: 'Matched error/stacktrace in server log or crash report',
          });
        } catch {
          // Skip locked
        }
      }
    }

    return report;
  }

  async runAutoHeal(
    serverName: string,
    { ensureStoppedFn }: { ensureStoppedFn?: (name: string) => Promise<number> } = {},
  ) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์');
    }

    let killedZombieProcesses = 0;
    if (ensureStoppedFn) {
      killedZombieProcesses = (await ensureStoppedFn(serverName)) || 0;
    }

    const duplicates = await this.scanForDuplicateMods(targetFolder);
    const clientOnly = await this.scanAndDisableClientOnlyMods(targetFolder);
    const crashCulprits = await this.parseCrashLogsForMods(targetFolder);

    let eulaFixed = false;
    try {
      const eulaPath = path.join(targetFolder, 'eula.txt');
      let eulaText = '';
      if (fs.existsSync(eulaPath)) {
        eulaText = await fsp.readFile(eulaPath, 'utf8');
      }
      if (!/eula\s*=\s*true/i.test(eulaText)) {
        await fsp.writeFile(eulaPath, 'eula=true\n', 'utf8');
        eulaFixed = true;
      }
    } catch {
      // Ignore
    }

    const movedFiles = [
      ...duplicates.quarantined.map((q) => ({
        category: 'duplicate',
        file: q.file,
        from: q.from,
        to: q.to,
        detail: `ซ้ำกับ ${q.keptInstead}`,
      })),
      ...clientOnly.movedDetails.map((m) => ({
        category: 'client-only',
        file: m.file,
        from: m.from,
        to: m.to,
        detail: m.reason,
      })),
      ...crashCulprits.movedDetails.map((m) => ({
        category: 'crash',
        file: m.file,
        from: m.from,
        to: m.to,
        detail: m.reason,
      })),
    ];

    const totalQuarantined = movedFiles.length;
    this.notificationBus?.push(
      'heal',
      'Auto-Heal เสร็จสิ้น',
      `**${serverName}**: กักกันทั้งหมด ${totalQuarantined} ไฟล์ (ม็อดซ้ำ ${duplicates.quarantined.length}, Client-only ${clientOnly.disabled.length}, ต้นเหตุ crash ${crashCulprits.quarantined.length})`,
    );

    return {
      killedZombieProcesses,
      eulaFixed,
      duplicates,
      clientOnly,
      crashCulprits,
      movedFiles,
      totalQuarantined,
    };
  }

  async searchModrinth({
    query = '',
    loader = 'fabric',
    gameVersion = '',
  }: { query?: string; loader?: string; gameVersion?: string } = {}) {
    const projectType =
      loader === 'paper' || loader === 'spigot' || loader === 'bukkit'
        ? 'plugin'
        : 'mod';
    const facets = [[`project_type:${projectType}`]];
    if (gameVersion) facets.push([`versions:${gameVersion}`]);

    const url = `https://api.modrinth.com/v2/search?query=${encodeURIComponent(
      query,
    )}&limit=24&facets=${encodeURIComponent(JSON.stringify(facets))}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Modrinth search failed (${res.status})`);
    const data = (await res.json()) as {
      hits?: Array<Record<string, unknown>>;
    };
    return (data.hits || []).map((h) => ({
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      downloads: h.downloads,
      iconUrl: h.icon_url,
      author: h.author,
      categories: h.categories,
    }));
  }

  async installModrinth({
    serverName,
    projectId,
    loader = 'fabric',
    gameVersion,
  }: {
    serverName: string;
    projectId: string;
    loader?: string;
    gameVersion?: string;
  }) {
    const targetFolder = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(targetFolder)) {
      throw new Error('ไม่พบเซิร์ฟเวอร์');
    }

    const projectRes = await fetch(
      `https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}`,
    );
    if (!projectRes.ok) {
      throw new Error(`ไม่พบโปรเจกต์บน Modrinth (${projectRes.status})`);
    }
    const project = (await projectRes.json()) as {
      project_type?: string;
      title?: string;
    };
    const destSubfolder = project.project_type === 'plugin' ? 'plugins' : 'mods';

    const fetchVersions = async (withGameVersion: boolean) => {
      const params = new URLSearchParams();
      params.set('loaders', JSON.stringify([loader]));
      if (withGameVersion && gameVersion) {
        params.set('game_versions', JSON.stringify([gameVersion]));
      }
      const listRes = await fetch(
        `https://api.modrinth.com/v2/project/${encodeURIComponent(
          projectId,
        )}/version?${params.toString()}`,
      );
      if (!listRes.ok) return [];
      const list = await listRes.json();
      return Array.isArray(list) ? list : [];
    };

    let versions = await fetchVersions(true);
    if (!versions.length) versions = await fetchVersions(false);
    if (!versions.length) {
      throw new Error('ไม่พบไฟล์ที่รองรับ Loader/เวอร์ชันเกมนี้');
    }

    const bestVersion = versions[0] as {
      files?: Array<{ primary?: boolean; filename: string; url: string }>;
    };
    const primaryFile =
      bestVersion.files?.find((f) => f.primary) || bestVersion.files?.[0];
    if (!primaryFile) {
      throw new Error('ไม่พบไฟล์ดาวน์โหลดในเวอร์ชันนี้');
    }

    const safeFileName = this.serverPaths.assertSafeEntryName(
      path.basename(primaryFile.filename),
    );
    const destFolder = this.serverPaths.resolveServerFile(
      serverName,
      destSubfolder,
    );
    await fsp.mkdir(destFolder, { recursive: true });
    const destPath = this.serverPaths.resolveWithin(destFolder, safeFileName);

    const downloadRes = await fetch(primaryFile.url);
    if (!downloadRes.ok) {
      throw new Error(`ดาวน์โหลดไฟล์ล้มเหลว (${downloadRes.status})`);
    }
    const buffer = Buffer.from(await downloadRes.arrayBuffer());
    await fsp.writeFile(destPath, buffer);

    this.notificationBus?.push(
      'mod_install',
      'ติดตั้งม็อด/ปลั๊กอินสำเร็จ',
      `ติดตั้ง **${project.title}** (${safeFileName}) ลง ${destSubfolder}/ ของ **${serverName}** แล้ว`,
    );

    return {
      title: project.title || safeFileName,
      fileName: safeFileName,
      folder: destSubfolder,
    };
  }
}
