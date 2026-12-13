import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  HostFsBreadcrumb,
  HostFsEntry,
  HostFsListResponse,
  HostFsQuickPath,
} from '../../shared/types.ts';
import type { ServerPaths } from '../lib/server-paths.ts';

const MAX_DIR_ENTRIES = 500;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const WINDOWS_ILLEGAL_NAME_RE = /[<>:"/\\|?*]/;
const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
const WINDOWS_HIDDEN_SYSTEM_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  'config.msi',
  'msocache',
  'perflogs',
]);

export class HostFsError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'HostFsError';
    this.status = status;
  }
}

export interface HostFsServiceOptions {
  appRoot: string;
  serverPaths: ServerPaths;
  javaRuntimesDir?: string;
  platform?: NodeJS.Platform;
  extraJavaQuickRoots?: string[];
}

export class HostFsService {
  private readonly appRoot: string;
  private readonly serverPaths: ServerPaths;
  private readonly javaRuntimesDir?: string;
  private readonly platform: NodeJS.Platform;
  private readonly extraJavaQuickRoots: string[];

  constructor({
    appRoot,
    serverPaths,
    javaRuntimesDir,
    platform = process.platform,
    extraJavaQuickRoots = [],
  }: HostFsServiceOptions) {
    this.appRoot = path.resolve(appRoot);
    this.serverPaths = serverPaths;
    this.javaRuntimesDir = javaRuntimesDir
      ? path.resolve(javaRuntimesDir)
      : undefined;
    this.platform = platform;
    this.extraJavaQuickRoots = extraJavaQuickRoots;
  }

  private get javaExeName(): string {
    return this.platform === 'win32' ? 'java.exe' : 'java';
  }

  private normalizePathKey(target: string): string {
    const resolved = path.resolve(target);
    return this.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private async isExistingDirectory(target: string): Promise<boolean> {
    try {
      const stat = await fsp.stat(target);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  private async isExistingFile(target: string): Promise<boolean> {
    try {
      const stat = await fsp.stat(target);
      return stat.isFile();
    } catch {
      return false;
    }
  }

  private async dirHasJava(dirPath: string): Promise<boolean> {
    const exeName = this.javaExeName;
    if (await this.isExistingFile(path.join(dirPath, exeName))) {
      return true;
    }
    if (await this.isExistingFile(path.join(dirPath, 'bin', exeName))) {
      return true;
    }
    if (
      await this.isExistingFile(
        path.join(dirPath, 'Contents', 'Home', 'bin', 'java'),
      )
    ) {
      return true;
    }
    return false;
  }

  private async buildQuickPaths(
    mode: 'folder' | 'java',
  ): Promise<HostFsQuickPath[]> {
    const candidates: Array<{
      label: string;
      path: string;
      kind: HostFsQuickPath['kind'];
    }> = [];

    const homeDir = os.homedir();
    const desktopDir = path.join(homeDir, 'Desktop');
    const documentsDir = path.join(homeDir, 'Documents');

    if (mode === 'java') {
      if (this.javaRuntimesDir) {
        candidates.push({
          label: 'Java ที่ติดตั้งผ่าน Panel',
          path: this.javaRuntimesDir,
          kind: 'java',
        });
      }
      if (process.env.JAVA_HOME && !/[\r\n\0]/.test(process.env.JAVA_HOME)) {
        candidates.push({
          label: 'JAVA_HOME',
          path: process.env.JAVA_HOME,
          kind: 'java',
        });
      }
      if (this.platform === 'win32') {
        const pf = process.env.ProgramFiles || 'C:\\Program Files';
        const pf86 =
          process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        candidates.push(
          {
            label: 'Eclipse Adoptium',
            path: path.join(pf, 'Eclipse Adoptium'),
            kind: 'java',
          },
          { label: 'Program Files\\Java', path: path.join(pf, 'Java'), kind: 'java' },
          { label: 'BellSoft', path: path.join(pf, 'BellSoft'), kind: 'java' },
          {
            label: 'Microsoft JDK',
            path: path.join(pf, 'Microsoft'),
            kind: 'java',
          },
          { label: 'Zulu', path: path.join(pf, 'Zulu'), kind: 'java' },
          {
            label: 'Java (x86)',
            path: path.join(pf86, 'Java'),
            kind: 'java',
          },
        );
      } else {
        candidates.push(
          { label: '/usr/lib/jvm', path: '/usr/lib/jvm', kind: 'java' },
          {
            label: '/Library/Java/JavaVirtualMachines',
            path: '/Library/Java/JavaVirtualMachines',
            kind: 'java',
          },
        );
      }
      for (const extra of this.extraJavaQuickRoots) {
        if (!extra || /[\r\n\0]/.test(extra)) continue;
        candidates.push({
          label: path.basename(extra) || extra,
          path: extra,
          kind: 'java',
        });
      }
      candidates.push(
        { label: 'Desktop', path: desktopDir, kind: 'desktop' },
        { label: 'Documents', path: documentsDir, kind: 'documents' },
        { label: 'Home', path: homeDir, kind: 'home' },
      );
    } else {
      candidates.push(
        { label: 'โฟลเดอร์เซิร์ฟเวอร์', path: this.serverPaths.root, kind: 'servers' },
        { label: 'โฟลเดอร์แอป', path: this.appRoot, kind: 'app' },
        { label: 'Desktop', path: desktopDir, kind: 'desktop' },
        { label: 'Documents', path: documentsDir, kind: 'documents' },
        { label: 'Home', path: homeDir, kind: 'home' },
      );
    }

    const seen = new Set<string>();
    const result: HostFsQuickPath[] = [];
    for (const item of candidates) {
      let resolved: string;
      try {
        resolved = path.resolve(item.path);
      } catch {
        continue;
      }
      const key = this.normalizePathKey(resolved);
      if (seen.has(key)) continue;
      if (!(await this.isExistingDirectory(resolved))) continue;
      seen.add(key);
      result.push({
        label: item.label,
        path: resolved,
        kind: item.kind,
      });
    }
    return result;
  }

  private async listWindowsDrives(): Promise<HostFsEntry[]> {
    const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
    const checks = await Promise.all(
      letters.map(async (letter) => {
        const drivePath = `${letter}:\\`;
        const exists = await this.isExistingDirectory(drivePath);
        return exists
          ? ({ name: drivePath, path: drivePath, isDrive: true } as HostFsEntry)
          : null;
      }),
    );
    return checks.filter((entry): entry is HostFsEntry => entry !== null);
  }

  private buildBreadcrumbs(resolvedDir: string): HostFsBreadcrumb[] {
    const crumbs: HostFsBreadcrumb[] = [];
    let cur = resolvedDir;
    const guard = 64;
    for (let i = 0; i < guard; i++) {
      const parsed = path.parse(cur);
      if (cur === parsed.root) {
        crumbs.push({ label: parsed.root, path: parsed.root });
        break;
      }
      crumbs.push({
        label: parsed.base || cur,
        path: cur,
      });
      const parent = path.dirname(cur);
      if (!parent || parent === cur) {
        break;
      }
      cur = parent;
    }
    return crumbs.reverse();
  }

  private shouldHideEntry(name: string, showHidden: boolean): boolean {
    if (showHidden) return false;
    if (name.startsWith('.')) return true;
    if (
      this.platform === 'win32' &&
      WINDOWS_HIDDEN_SYSTEM_DIRS.has(name.toLowerCase())
    ) {
      return true;
    }
    return false;
  }

  /**
   * Lists subdirectories (or drive roots on Windows) for the Web Directory Browser.
   */
  async listDirectories(
    rawPath = '',
    opts: { mode?: 'folder' | 'java'; showHidden?: boolean } = {},
  ): Promise<HostFsListResponse> {
    if (typeof rawPath !== 'string' || /[\r\n\0]/.test(rawPath)) {
      throw new HostFsError('เส้นทางโฟลเดอร์ไม่ถูกต้อง', 400);
    }

    const mode: 'folder' | 'java' = opts.mode === 'java' ? 'java' : 'folder';
    const showHidden = Boolean(opts.showHidden);
    const trimmed = rawPath.trim();
    const quickPaths = await this.buildQuickPaths(mode);

    if (!trimmed && this.platform === 'win32') {
      const drives = await this.listWindowsDrives();
      return {
        success: true,
        platform: this.platform,
        currentPath: '',
        parentPath: null,
        isRoot: true,
        hasJava: false,
        breadcrumbs: [],
        quickPaths,
        entries: drives,
        truncated: false,
      };
    }

    const targetInput = trimmed || '/';
    const resolved = path.resolve(targetInput);

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(resolved);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HostFsError('ไม่มีสิทธิ์เข้าถึงโฟลเดอร์นี้', 403);
      }
      throw new HostFsError('ไม่พบโฟลเดอร์ที่ระบุ', 404);
    }

    if (!stat.isDirectory()) {
      throw new HostFsError('เส้นทางที่ระบุไม่ใช่โฟลเดอร์', 400);
    }

    let dirents: fs.Dirent[];
    try {
      dirents = await fsp.readdir(resolved, { withFileTypes: true });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HostFsError('ไม่มีสิทธิ์เข้าถึงโฟลเดอร์นี้', 403);
      }
      throw new HostFsError('ไม่สามารถอ่านรายการโฟลเดอร์ได้', 400);
    }

    const dirCandidates: Array<{ name: string; fullPath: string }> = [];
    for (const d of dirents) {
      if (this.shouldHideEntry(d.name, showHidden)) continue;
      const fullPath = path.join(resolved, d.name);
      if (d.isDirectory()) {
        dirCandidates.push({ name: d.name, fullPath });
      } else if (d.isSymbolicLink()) {
        if (await this.isExistingDirectory(fullPath)) {
          dirCandidates.push({ name: d.name, fullPath });
        }
      }
    }

    dirCandidates.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );

    const truncated = dirCandidates.length > MAX_DIR_ENTRIES;
    const sliced = truncated
      ? dirCandidates.slice(0, MAX_DIR_ENTRIES)
      : dirCandidates;

    const entries: HostFsEntry[] =
      mode === 'java'
        ? await Promise.all(
            sliced.map(async (item) => ({
              name: item.name,
              path: item.fullPath,
              hasJava: await this.dirHasJava(item.fullPath),
            })),
          )
        : sliced.map((item) => ({
            name: item.name,
            path: item.fullPath,
          }));

    const dirname = path.dirname(resolved);
    const isFsRoot = dirname === resolved;
    const parentPath = isFsRoot
      ? this.platform === 'win32'
        ? ''
        : null
      : dirname;
    const isRoot = this.platform !== 'win32' && isFsRoot;
    const hasJava = mode === 'java' ? await this.dirHasJava(resolved) : false;

    return {
      success: true,
      platform: this.platform,
      currentPath: resolved,
      parentPath,
      isRoot,
      hasJava,
      breadcrumbs: this.buildBreadcrumbs(resolved),
      quickPaths,
      entries,
      truncated,
    };
  }

  /**
   * Creates a single new folder inside an existing parent directory.
   */
  async createDirectory(
    parentPath: string,
    folderName: string,
  ): Promise<{ path: string; name: string }> {
    if (
      typeof parentPath !== 'string' ||
      !parentPath.trim() ||
      /[\r\n\0]/.test(parentPath)
    ) {
      throw new HostFsError('กรุณาระบุโฟลเดอร์หลักที่ถูกต้อง', 400);
    }
    if (typeof folderName !== 'string' || CONTROL_CHAR_RE.test(folderName)) {
      throw new HostFsError('ชื่อโฟลเดอร์มีอักขระที่ไม่อนุญาต', 400);
    }

    const cleanName = folderName.trim();
    if (!cleanName) {
      throw new HostFsError('กรุณาระบุชื่อโฟลเดอร์', 400);
    }
    if (cleanName.length > 100) {
      throw new HostFsError('ชื่อโฟลเดอร์ต้องยาวไม่เกิน 100 ตัวอักษร', 400);
    }
    if (
      cleanName === '.' ||
      cleanName === '..' ||
      cleanName.includes('..') ||
      WINDOWS_ILLEGAL_NAME_RE.test(cleanName)
    ) {
      throw new HostFsError(
        'ชื่อโฟลเดอร์ห้ามมี / \\ .. หรืออักขระ < > : " | ? *',
        400,
      );
    }
    if (cleanName.endsWith('.') || /\s$/.test(cleanName)) {
      throw new HostFsError('ชื่อโฟลเดอร์ห้ามลงท้ายด้วยจุดหรือเว้นวรรค', 400);
    }
    if (WINDOWS_RESERVED_NAME_RE.test(cleanName)) {
      throw new HostFsError('ชื่อโฟลเดอร์ตรงกับชื่อสงวนของระบบ (CON, PRN, NUL ฯลฯ)', 400);
    }

    const resolvedParent = path.resolve(parentPath.trim());
    let parentStat: fs.Stats;
    try {
      parentStat = await fsp.stat(resolvedParent);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HostFsError('ไม่มีสิทธิ์เข้าถึงโฟลเดอร์หลัก', 403);
      }
      throw new HostFsError('ไม่พบโฟลเดอร์หลักที่ระบุ', 404);
    }
    if (!parentStat.isDirectory()) {
      throw new HostFsError('เส้นทางโฟลเดอร์หลักไม่ใช่โฟลเดอร์', 400);
    }

    const target = path.join(resolvedParent, cleanName);
    if (path.dirname(target) !== resolvedParent) {
      throw new HostFsError('ชื่อโฟลเดอร์ไม่ถูกต้อง', 400);
    }

    try {
      await fsp.mkdir(target, { recursive: false });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EEXIST') {
        throw new HostFsError('มีโฟลเดอร์ชื่อนี้อยู่แล้ว', 409);
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HostFsError('ไม่มีสิทธิ์สร้างโฟลเดอร์ในตำแหน่งนี้', 403);
      }
      throw new HostFsError(
        `ไม่สามารถสร้างโฟลเดอร์ได้: ${(err as Error).message}`,
        400,
      );
    }

    return { path: target, name: cleanName };
  }
}
