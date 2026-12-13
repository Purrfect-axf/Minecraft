import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  NetworkShareConfig,
  ServerNetworkStatus,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { getPreferredLanIp, getRadminIp } from '../lib/fs-utils.ts';
import { readPropertiesFile } from '../lib/properties.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ServerInstaller } from './server-installer.ts';

const TCP_CHECK_TIMEOUT_MS = 800;

export async function defaultCheckTcpPort(
  port: number,
  timeoutMs = TCP_CHECK_TIMEOUT_MS,
): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return false;
  }
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export class NetworkService {
  private readonly serverPaths: ServerPaths;
  private readonly db: DashboardDatabase;
  private readonly serverInstaller: ServerInstaller;
  private readonly publicHostEnv: string;
  private readonly onStatusChanged?: () => void;
  private readonly checkTcpPortFn: (port: number) => Promise<boolean>;
  private readonly getRadminIpFn: () => string | null;
  private readonly getLanIpFn: () => string;

  constructor({
    serverPaths,
    db,
    serverInstaller,
    publicHost = '',
    onStatusChanged,
    checkTcpPortFn = defaultCheckTcpPort,
    getRadminIpFn = () => getRadminIp(),
    getLanIpFn = () => getPreferredLanIp(),
  }: {
    serverPaths: ServerPaths;
    db: DashboardDatabase;
    serverInstaller: ServerInstaller;
    publicHost?: string;
    onStatusChanged?: () => void;
    checkTcpPortFn?: (port: number) => Promise<boolean>;
    getRadminIpFn?: () => string | null;
    getLanIpFn?: () => string;
  }) {
    this.serverPaths = serverPaths;
    this.db = db;
    this.serverInstaller = serverInstaller;
    this.publicHostEnv = String(publicHost || '').trim();
    this.onStatusChanged = onStatusChanged;
    this.checkTcpPortFn = checkTcpPortFn;
    this.getRadminIpFn = getRadminIpFn;
    this.getLanIpFn = getLanIpFn;
  }

  private assertServerExists(serverName: string): string {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }
    return serverDir;
  }

  async getServerNetworkStatus(serverName: string): Promise<ServerNetworkStatus> {
    const serverDir = this.assertServerExists(serverName);
    const [props, meta] = await Promise.all([
      readPropertiesFile(path.join(serverDir, 'server.properties')),
      this.serverInstaller.getServerMeta(serverName),
    ]);

    const rawPort = Number.parseInt(props['server-port'] || '25565', 10);
    const serverPort =
      Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
        ? rawPort
        : 25565;

    const portListening = await this.checkTcpPortFn(serverPort);
    const radminIp = this.getRadminIpFn();
    const radminAddress = radminIp ? `${radminIp}:${serverPort}` : null;
    const lanIp = this.getLanIpFn();
    const lanAddress = `${lanIp}:${serverPort}`;
    const localAddress = `127.0.0.1:${serverPort}`;
    const shareConfig = this.db.getServerNetworkConfig(serverName);

    return {
      serverName,
      serverPort,
      portListening,
      radminIp,
      radminAddress,
      lanIp,
      lanAddress,
      localAddress,
      publicHostEnv: this.publicHostEnv,
      loader: String(meta?.loader || 'vanilla'),
      gameVersion: String(meta?.gameVersion || ''),
      shareConfig,
    };
  }

  async saveShareConfig(
    serverName: string,
    input: {
      publicAddress?: unknown;
      welcomeNote?: unknown;
      publicJoinEnabled?: unknown;
      publicJoinAllowModpack?: unknown;
      regeneratePublicToken?: unknown;
    },
  ): Promise<NetworkShareConfig> {
    this.assertServerExists(serverName);

    const updates: {
      publicAddress?: string;
      welcomeNote?: string;
      publicJoinEnabled?: boolean;
      publicJoinToken?: string;
      publicJoinAllowModpack?: boolean;
    } = {};

    if (input.publicAddress !== undefined) {
      updates.publicAddress = String(input.publicAddress ?? '')
        .replace(/[\r\n\0\x00-\x1f\x7f]/g, '')
        .trim()
        .slice(0, 120);
    }

    if (input.welcomeNote !== undefined) {
      updates.welcomeNote = String(input.welcomeNote ?? '')
        .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 240);
    }

    if (input.publicJoinEnabled !== undefined) {
      updates.publicJoinEnabled = Boolean(input.publicJoinEnabled);
    }

    if (input.publicJoinAllowModpack !== undefined) {
      updates.publicJoinAllowModpack = Boolean(input.publicJoinAllowModpack);
    }

    if (input.regeneratePublicToken === true) {
      updates.publicJoinToken = crypto.randomBytes(16).toString('base64url');
    }

    const saved = this.db.upsertServerNetworkConfig(serverName, updates);
    this.onStatusChanged?.();
    return saved;
  }
}
