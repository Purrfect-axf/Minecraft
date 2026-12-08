import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');

export interface DashboardConfig {
  password: string;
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
  remoteNodeToken?: string;
  allowedOrigins?: string[];
}

export interface ConfigOverrides {
  loadEnv?: boolean;
  envPath?: string;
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
  remoteNodeToken?: string;
  allowedOrigins?: string[];
}

export function loadEnvFile(envPath = path.join(PROJECT_ROOT, '.env')): Record<string, string> {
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
      value = value.slice(1, -1);
    }
    loaded[key] = value;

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
  return loaded;
}

export function createConfig(overrides: ConfigOverrides = {}): DashboardConfig {
  if (overrides.loadEnv !== false) {
    loadEnvFile(overrides.envPath);
  }

  const password =
    overrides.password !== undefined
      ? String(overrides.password)
      : process.env.DASHBOARD_PASSWORD || '';

  if (!password) {
    throw new Error(
      'DASHBOARD_PASSWORD is required. Set it in .env or environment variables before starting.',
    );
  }

  const host = String(overrides.host ?? process.env.HOST ?? '127.0.0.1').trim();
  const rawPort = overrides.port ?? process.env.PORT ?? 3090;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  const rawMaxUpload = overrides.maxUploadMb ?? process.env.MAX_UPLOAD_MB ?? 500;
  const maxUploadMb = Number(rawMaxUpload);
  if (!Number.isFinite(maxUploadMb) || maxUploadMb <= 0) {
    throw new Error(`Invalid MAX_UPLOAD_MB value: ${rawMaxUpload}`);
  }

  const serversPath = path.resolve(
    String(
      overrides.serversPath ??
        process.env.MC_SERVERS_PATH ??
        'E:\\MinecraftServer\\Server',
    ),
  );

  const dataDir = path.resolve(
    String(
      overrides.dataDir ??
        process.env.MC_DATA_DIR ??
        path.join(PROJECT_ROOT, 'data'),
    ),
  );

  const distDir = path.resolve(
    String(overrides.distDir ?? path.join(PROJECT_ROOT, 'dist', 'client')),
  );

  const publicHost = String(
    overrides.publicHost ?? process.env.PUBLIC_HOST ?? '',
  ).trim();

  const discordWebhookUrl = String(
    overrides.discordWebhookUrl ?? process.env.DISCORD_WEBHOOK_URL ?? '',
  ).trim();

  const curseforgeApiKey = String(
    overrides.curseforgeApiKey ?? process.env.CURSEFORGE_API_KEY ?? '',
  ).trim();

  const remoteNodeToken = String(
    overrides.remoteNodeToken ?? process.env.REMOTE_NODE_TOKEN ?? '',
  ).trim();

  return {
    password,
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
    remoteNodeToken,
    allowedOrigins: Array.isArray(overrides.allowedOrigins)
      ? overrides.allowedOrigins
      : undefined,
  };
}
