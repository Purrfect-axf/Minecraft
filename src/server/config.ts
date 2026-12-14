import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');

export function isCompiledBinary(): boolean {
  if (
    (globalThis as { __COMPILED_BINARY__?: boolean }).__COMPILED_BINARY__ ===
    true
  ) {
    return true;
  }
  const normalized = __dirname.replace(/\\/g, '/');
  return normalized.includes('/$bunfs') || normalized.includes('/~BUN');
}

export function resolveAppRoot(): string {
  const envAppRoot = process.env.MC_APP_ROOT?.trim();
  if (envAppRoot) {
    return path.resolve(envAppRoot);
  }
  return isCompiledBinary() ? path.dirname(process.execPath) : PROJECT_ROOT;
}

export interface DashboardConfig {
  password: string;
  ownerUsername?: string;
  serversPath: string;
  dataDir: string;
  distDir: string;
  host: string;
  port: number;
  publicHost: string;
  maxUploadMb: number;
  maxUploadBytes: number;
  discordWebhookUrl: string;
  curseforgeApiKey?: string;
  modrinthApiToken?: string;
  remoteNodeToken?: string;
  allowedOrigins?: string[];
  appRoot?: string;
  envPath?: string;
  setupRequired?: boolean;
  compiledBinary?: boolean;
  desktopMode?: boolean;
  nodeName?: string;
  discoveryEnabled?: boolean;
  discoveryPort?: number;
}

export interface ResolvedDashboardConfig extends DashboardConfig {
  appRoot: string;
  envPath: string;
  setupRequired: boolean;
  compiledBinary: boolean;
  desktopMode: boolean;
  ownerUsername: string;
  nodeName: string;
  discoveryEnabled: boolean;
  discoveryPort: number;
}

export interface ConfigOverrides {
  loadEnv?: boolean;
  isolatedEnv?: boolean;
  allowSetupMode?: boolean;
  appRoot?: string;
  envPath?: string;
  compiledBinary?: boolean;
  desktopMode?: boolean;
  ownerUsername?: string;
  nodeName?: string;
  discoveryEnabled?: boolean;
  discoveryPort?: number;
  password?: string;
  serversPath?: string;
  dataDir?: string;
  distDir?: string;
  host?: string;
  port?: number;
  publicHost?: string;
  maxUploadMb?: number;
  discordWebhookUrl?: string;
  curseforgeApiKey?: string;
  modrinthApiToken?: string;
  remoteNodeToken?: string;
  allowedOrigins?: string[];
}

export function loadEnvFile(
  envPath = path.join(resolveAppRoot(), '.env'),
  { mutateProcessEnv = true }: { mutateProcessEnv?: boolean } = {},
): Record<string, string> {
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return loaded;
  const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\(["\\])/g, '$1');
      }
    }
    loaded[key] = value;

    if (mutateProcessEnv) {
      const existing = process.env[key];
      // Bun's built-in .env loader expands `$VAR` (e.g. `$2a$10$...` bcrypt CurseForge API keys),
      // corrupting literal `$` values before our code runs. Restore the literal value when detected.
      const bunMangledDollar =
        existing !== undefined &&
        existing !== value &&
        value.includes('$') &&
        (existing === value.replace(/\$[A-Za-z0-9_]+/g, '') ||
          (key === 'CURSEFORGE_API_KEY' &&
            value.startsWith('$2') &&
            !existing.startsWith('$2')));

      if (existing === undefined || bunMangledDollar) {
        process.env[key] = value;
      }
    }
  }
  return loaded;
}

function formatEnvValue(raw: string): string {
  const clean = String(raw ?? '').replace(/[\r\n\0]/g, '');
  if (clean === '') return '""';
  if (/[\s#"'=$\\]/.test(clean)) {
    const escaped = clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return clean;
}

export function saveEnvValues(
  envPath: string,
  updates: Record<string, string>,
): void {
  const resolvedEnvPath = path.resolve(envPath);
  fs.mkdirSync(path.dirname(resolvedEnvPath), { recursive: true });

  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(updates)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      throw new Error(`Invalid .env key name: ${k}`);
    }
    entries.push([k, formatEnvValue(v)]);
  }
  const updateMap = new Map(entries);
  const seen = new Set<string>();

  const lines: string[] = fs.existsSync(resolvedEnvPath)
    ? fs
        .readFileSync(resolvedEnvPath, 'utf8')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
    : [];

  // Trim trailing empty line added by split when file ends with newline
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) return line;
    const key = trimmed.slice(0, eqIndex).trim();
    if (!updateMap.has(key)) return line;
    seen.add(key);
    return `${key}=${updateMap.get(key)!}`;
  });

  for (const [key, formatted] of entries) {
    if (!seen.has(key)) {
      nextLines.push(`${key}=${formatted}`);
    }
  }

  const content = `${nextLines.join('\n')}\n`;
  const tmpPath = `${resolvedEnvPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, resolvedEnvPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export function createConfig(
  overrides: ConfigOverrides = {},
): ResolvedDashboardConfig {
  const compiledBinary =
    overrides.compiledBinary ?? isCompiledBinary();
  const isolatedEnv = Boolean(overrides.isolatedEnv);
  const envAppRoot = !isolatedEnv ? process.env.MC_APP_ROOT?.trim() : undefined;
  const appRoot = path.resolve(
    overrides.appRoot ??
      (envAppRoot ||
        (compiledBinary ? path.dirname(process.execPath) : PROJECT_ROOT)),
  );
  if (!overrides.appRoot && envAppRoot) {
    fs.mkdirSync(appRoot, { recursive: true });
  }
  const envPath = path.resolve(
    overrides.envPath ?? path.join(appRoot, '.env'),
  );

  const loaded =
    overrides.loadEnv !== false
      ? loadEnvFile(envPath, { mutateProcessEnv: !isolatedEnv })
      : {};

  const readEnv = (key: string): string | undefined => {
    if (isolatedEnv) {
      return loaded[key];
    }
    return process.env[key] ?? loaded[key];
  };

  const password =
    overrides.password !== undefined
      ? String(overrides.password)
      : readEnv('DASHBOARD_PASSWORD') || '';

  const setupRequired = !password;
  if (setupRequired && overrides.allowSetupMode !== true) {
    throw new Error(
      'DASHBOARD_PASSWORD is required. Set it in .env or environment variables before starting.',
    );
  }

  const desktopMode =
    overrides.desktopMode ??
    (readEnv('MC_DESKTOP_MODE') === '1' ||
      (!isolatedEnv && process.argv.includes('--desktop-mode')));

  const defaultHost = compiledBinary || setupRequired ? '0.0.0.0' : '127.0.0.1';
  const envHost = readEnv('HOST');
  const host = String(
    overrides.host ?? (envHost !== undefined && envHost !== '' ? envHost : defaultHost),
  ).trim();

  const rawPort = overrides.port ?? readEnv('PORT') ?? 3090;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  const rawMaxUpload =
    overrides.maxUploadMb ?? readEnv('MAX_UPLOAD_MB') ?? 500;
  const maxUploadMb = Number(rawMaxUpload);
  if (!Number.isFinite(maxUploadMb) || maxUploadMb <= 0) {
    throw new Error(`Invalid MAX_UPLOAD_MB value: ${rawMaxUpload}`);
  }

  const defaultServersPath =
    compiledBinary || setupRequired || desktopMode
      ? path.join(appRoot, 'servers')
      : 'E:\\MinecraftServer\\Server';

  const serversPath = path.resolve(
    String(
      overrides.serversPath ??
        readEnv('MC_SERVERS_PATH') ??
        defaultServersPath,
    ),
  );

  const dataDir = path.resolve(
    String(
      overrides.dataDir ??
        readEnv('MC_DATA_DIR') ??
        path.join(appRoot, 'data'),
    ),
  );

  const defaultDistCandidates = compiledBinary
    ? [
        path.join(appRoot, 'dist', 'client'),
        path.join(PROJECT_ROOT, 'dist', 'client'),
      ]
    : [path.join(PROJECT_ROOT, 'dist', 'client')];
  const resolvedDefaultDist =
    defaultDistCandidates.find((p) => fs.existsSync(p)) ??
    defaultDistCandidates[0];

  const distDir = path.resolve(
    String(overrides.distDir ?? resolvedDefaultDist),
  );

  const publicHost = String(
    overrides.publicHost ?? readEnv('PUBLIC_HOST') ?? '',
  ).trim();

  const discordWebhookUrl = String(
    overrides.discordWebhookUrl ?? readEnv('DISCORD_WEBHOOK_URL') ?? '',
  ).trim();

  const curseforgeApiKey = String(
    overrides.curseforgeApiKey ?? readEnv('CURSEFORGE_API_KEY') ?? '',
  ).trim();

  const modrinthApiToken = String(
    overrides.modrinthApiToken ?? readEnv('MODRINTH_API_TOKEN') ?? '',
  ).trim();

  const remoteNodeToken = String(
    overrides.remoteNodeToken ?? readEnv('REMOTE_NODE_TOKEN') ?? '',
  ).trim();

  const ownerUsername =
    String(
      overrides.ownerUsername ?? readEnv('OWNER_USERNAME') ?? 'owner',
    )
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, '')
      .trim() || 'owner';

  const nodeName =
    String(
      overrides.nodeName ?? readEnv('NODE_NAME') ?? os.hostname(),
    ).trim() || 'mc-node';

  const rawDiscoveryPort =
    overrides.discoveryPort ?? readEnv('DISCOVERY_PORT') ?? 3091;
  const discoveryPort = Number(rawDiscoveryPort);
  if (
    !Number.isInteger(discoveryPort) ||
    discoveryPort < 1 ||
    discoveryPort > 65535
  ) {
    throw new Error(`Invalid DISCOVERY_PORT value: ${rawDiscoveryPort}`);
  }

  const discoveryEnabled =
    overrides.discoveryEnabled !== undefined
      ? Boolean(overrides.discoveryEnabled)
      : isolatedEnv
        ? false
        : readEnv('DISCOVERY_ENABLED') !== '0';

  return {
    password,
    ownerUsername,
    serversPath,
    dataDir,
    distDir,
    host,
    port,
    publicHost,
    maxUploadMb,
    maxUploadBytes: Math.floor(maxUploadMb * 1024 * 1024),
    discordWebhookUrl,
    curseforgeApiKey,
    modrinthApiToken,
    remoteNodeToken,
    allowedOrigins: Array.isArray(overrides.allowedOrigins)
      ? overrides.allowedOrigins
      : undefined,
    appRoot,
    envPath,
    setupRequired,
    compiledBinary,
    desktopMode,
    nodeName,
    discoveryEnabled,
    discoveryPort,
  };
}
