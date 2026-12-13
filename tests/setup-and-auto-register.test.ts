import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import {
  createConfig,
  type DashboardConfig,
  isCompiledBinary,
  loadEnvFile,
  resolveAppRoot,
  saveEnvValues,
} from '../src/server/config.ts';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  hashPassword,
  SecurityManager,
} from '../src/server/middleware/auth.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';
import { parsePairingCode } from '../src/shared/pairing.ts';
import type {
  AutoRegisterStatus,
  OwnerInviteInfo,
  RemoteNodeSummary,
  SetupCompleteResponse,
  SetupStatus,
  WsServerMessage,
} from '../src/shared/types.ts';

interface ServerFixture {
  server: Server<WsClientData>;
  baseUrl: string;
  wsUrl: string;
  port: number;
  tempRoot: string;
  dataDir: string;
  serversPath: string;
  distDir: string;
  config: DashboardConfig;
  runtime: ReturnType<typeof createDashboardRuntime>;
  stopped: boolean;
}

const FAKE_RCON: RconConstructorLike = {
  async connect() {
    return {
      async send(cmd: string) {
        return `Executed: ${cmd}`;
      },
      async end() {},
    };
  },
};

const FAKE_SYSINFO = {
  async currentLoad() {
    return { currentLoad: 15.0 };
  },
  async fsSize() {
    return [
      { mount: 'C:', available: 120 * 1024 ** 3, size: 500 * 1024 ** 3 },
    ];
  },
};

function stopFixture(fixture: ServerFixture): void {
  if (fixture.stopped) return;
  fixture.stopped = true;
  try {
    fixture.server.stop(true);
  } catch {
    // ignore
  }
  try {
    fixture.runtime.shutdown();
  } catch {
    // ignore
  }
}

async function seedServerFolder(
  serversPath: string,
  serverName: string,
  motd: string,
): Promise<void> {
  const srvDir = path.join(serversPath, serverName);
  await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
  await fsp.writeFile(
    path.join(srvDir, 'logs', 'latest.log'),
    `[00:00:01] [Server thread/INFO]: Booted ${serverName}\n`,
    'utf8',
  );
  await fsp.writeFile(
    path.join(srvDir, 'server.properties'),
    `server-port=25565\nmax-players=20\nmotd=${motd}\n`,
    'utf8',
  );
  await fsp.writeFile(
    path.join(srvDir, 'run.bat'),
    '@echo off\r\njava -Xmx2G -jar paper.jar nogui\r\n',
    'utf8',
  );
}

async function loginForCookie(
  baseUrl: string,
  password: string,
  username?: string,
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(username ? { username, password } : { password }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/dashboard_session=([^;]+)/);
  expect(match?.[1]).toBeTruthy();
  return `dashboard_session=${match![1]}`;
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/dashboard_session=([^;]+)/);
  return match?.[1] ? `dashboard_session=${match[1]}` : '';
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('First-Run Setup Wizard & Zero-Config Auto-Register', () => {
  const fixtures: ServerFixture[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (fixtures.length) {
      const f = fixtures.pop()!;
      stopFixture(f);
    }
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch {
        // ignore Windows handle delay
      }
    }
  });

  async function createTempEnv(): Promise<{
    tempRoot: string;
    serversPath: string;
    dataDir: string;
    distDir: string;
    envPath: string;
  }> {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-setup-'));
    tempDirs.push(tempRoot);
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist-client');
    const envPath = path.join(tempRoot, '.env');
    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8',
    );
    return { tempRoot, serversPath, dataDir, distDir, envPath };
  }

  async function startDashboardServer(opts: {
    tempRoot?: string;
    allowSetupMode?: boolean;
    password?: string;
    port?: number;
    nodeName?: string;
    autoRegisterRetryMs?: number;
    testRemoteIp?: string;
  }): Promise<ServerFixture> {
    const tempRoot =
      opts.tempRoot ??
      (await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-srv-')));
    if (!opts.tempRoot) tempDirs.push(tempRoot);

    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist-client');
    const envPath = path.join(tempRoot, '.env');

    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8',
    );

    const config = createConfig({
      loadEnv: true,
      isolatedEnv: true,
      allowSetupMode: opts.allowSetupMode ?? false,
      appRoot: tempRoot,
      envPath,
      password: opts.password,
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: opts.port ?? 0,
      nodeName: opts.nodeName ?? 'test-node',
    });

    const runtime = createDashboardRuntime(config, {
      rconClass: FAKE_RCON,
      systemInfo: FAKE_SYSINFO,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 20,
      autoRegisterRetryMs: opts.autoRegisterRetryMs ?? 15_000,
      testRemoteIp: opts.testRemoteIp,
    });

    const server = Bun.serve<WsClientData>({
      hostname: config.host,
      port: config.port,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });

    const port = server.port ?? 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const fixture: ServerFixture = {
      server,
      baseUrl,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      port,
      tempRoot,
      dataDir,
      serversPath,
      distDir,
      config,
      runtime,
      stopped: false,
    };
    fixtures.push(fixture);
    return fixture;
  }

  test('config helpers: setup mode defaults, compiled binary flag, and saveEnvValues preservation', async () => {
    const dirs = await createTempEnv();

    expect(isCompiledBinary()).toBe(false);
    expect(fs.existsSync(resolveAppRoot())).toBe(true);

    // Simulated compiled binary flag switches appRoot to dirname(process.execPath)
    const g = globalThis as { __COMPILED_BINARY__?: boolean };
    g.__COMPILED_BINARY__ = true;
    try {
      expect(isCompiledBinary()).toBe(true);
      expect(resolveAppRoot()).toBe(path.dirname(process.execPath));
    } finally {
      delete g.__COMPILED_BINARY__;
    }

    // Without allowSetupMode -> throws when password is empty
    expect(() =>
      createConfig({
        loadEnv: true,
        isolatedEnv: true,
        allowSetupMode: false,
        appRoot: dirs.tempRoot,
        envPath: dirs.envPath,
      }),
    ).toThrow(/DASHBOARD_PASSWORD is required/);

    // With allowSetupMode -> setupRequired=true, host=0.0.0.0, serversPath=<appRoot>/servers
    const setupCfg = createConfig({
      loadEnv: true,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot: dirs.tempRoot,
      envPath: dirs.envPath,
    });
    expect(setupCfg.setupRequired).toBe(true);
    expect(setupCfg.password).toBe('');
    expect(setupCfg.host).toBe('0.0.0.0');
    expect(setupCfg.serversPath).toBe(path.join(dirs.tempRoot, 'servers'));

    // SecurityManager rejects owner login when password is empty, then accepts after setPassword
    const sec = new SecurityManager('', { cleanupIntervalMs: 0 });
    expect(sec.attemptLogin('', '127.0.0.1').ok).toBe(false);
    expect(sec.attemptLogin('anything', '127.0.0.1').ok).toBe(false);
    sec.setPassword('new-secret-99');
    expect(sec.attemptLogin('new-secret-99', '127.0.0.1').ok).toBe(true);
    sec.destroy();

    // saveEnvValues preserves comments & unrelated keys and handles spaces/quotes/$ safely
    await fsp.writeFile(
      dirs.envPath,
      '# Initial config\nCURSEFORGE_API_KEY="$2a$10$abc"\nCUSTOM_KEEP=hello\n',
      'utf8',
    );
    saveEnvValues(dirs.envPath, {
      HOST: '0.0.0.0',
      DASHBOARD_PASSWORD: 'pass with "quotes" & $dollar',
      MC_SERVERS_PATH: path.join(dirs.tempRoot, 'My Servers'),
      NODE_NAME: 'Friend PC',
    });

    const rawEnv = await fsp.readFile(dirs.envPath, 'utf8');
    expect(rawEnv).toContain('# Initial config');
    expect(rawEnv).toContain('CUSTOM_KEEP=hello');
    expect(rawEnv).toContain('CURSEFORGE_API_KEY="$2a$10$abc"');

    const reloaded = createConfig({
      loadEnv: true,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot: dirs.tempRoot,
      envPath: dirs.envPath,
    });
    expect(reloaded.setupRequired).toBe(false);
    expect(reloaded.host).toBe('0.0.0.0');
    expect(reloaded.password).toBe('pass with "quotes" & $dollar');
    expect(reloaded.serversPath).toBe(path.join(dirs.tempRoot, 'My Servers'));
    expect(reloaded.nodeName).toBe('Friend PC');
    expect(reloaded.curseforgeApiKey).toBe('$2a$10$abc');
  });

  test('Setup Mode blocks /api/* with 503, blocks non-loopback (even with spoofed XFF) with 403, completes on localhost -> writes .env, sets session cookie, and rejects repeat with 409', async () => {
    const dirs = await createTempEnv();
    const customServersDir = path.join(dirs.tempRoot, 'custom-mc-servers');

    const cfg = createConfig({
      loadEnv: true,
      isolatedEnv: true,
      allowSetupMode: true,
      appRoot: dirs.tempRoot,
      envPath: dirs.envPath,
      serversPath: dirs.serversPath,
      dataDir: dirs.dataDir,
      distDir: dirs.distDir,
      host: '127.0.0.1',
      port: 0,
    });

    // Direct runtime.app test to verify non-loopback + spoofed X-Forwarded-For rejection
    const appOnlyRuntime = createDashboardRuntime(cfg, {
      rconClass: FAKE_RCON,
      systemInfo: FAKE_SYSINFO,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 0,
    });

    try {
      // Other /api/* blocked with 503 while setupRequired=true
      const sysBlocked = await appOnlyRuntime.app.fetch(
        new Request('http://127.0.0.1:3090/api/system'),
      );
      expect(sysBlocked.status).toBe(503);
      const sysJson = (await sysBlocked.json()) as {
        setupRequired?: boolean;
        error?: string;
      };
      expect(sysJson.setupRequired).toBe(true);

      const loginBlocked = await appOnlyRuntime.app.fetch(
        new Request('http://127.0.0.1:3090/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'test' }),
        }),
      );
      expect(loginBlocked.status).toBe(503);

      const healthOk = await appOnlyRuntime.app.fetch(
        new Request('http://127.0.0.1:3090/api/health'),
      );
      expect(healthOk.status).toBe(200);

      // Spoofed X-Forwarded-For: 127.0.0.1 without real loopback peerIp -> 403
      const spoofedRes = await appOnlyRuntime.app.fetch(
        new Request('http://127.0.0.1:3090/api/setup/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '127.0.0.1',
          },
          body: JSON.stringify({ password: 'secret-password-1' }),
        }),
        { peerIp: '192.168.1.50', clientIp: '192.168.1.50' },
      );
      expect(spoofedRes.status).toBe(403);

      // Empty peerIp (no Bun.serve socket) + spoofed XFF -> still fail-closed 403
      const noSocketRes = await appOnlyRuntime.app.fetch(
        new Request('http://127.0.0.1:3090/api/setup/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '127.0.0.1',
          },
          body: JSON.stringify({ password: 'secret-password-1' }),
        }),
      );
      expect(noSocketRes.status).toBe(403);
    } finally {
      appOnlyRuntime.shutdown();
    }

    // Real Bun.serve localhost setup flow
    const srvFixture = await startDashboardServer({
      tempRoot: dirs.tempRoot,
      allowSetupMode: true,
      nodeName: 'SetupHost',
    });

    const statusRes = await fetch(`${srvFixture.baseUrl}/api/setup/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as SetupStatus & {
      success: boolean;
    };
    expect(statusJson.setupRequired).toBe(true);
    expect(statusJson.detectedInvite).toBeNull();

    // Too short password -> 400
    const shortPassRes = await fetch(
      `${srvFixture.baseUrl}/api/setup/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: '123' }),
      },
    );
    expect(shortPassRes.status).toBe(400);

    // Valid completion from localhost (even if X-Forwarded-For tries to lie)
    const completeRes = await fetch(
      `${srvFixture.baseUrl}/api/setup/complete`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '8.8.8.8',
        },
        body: JSON.stringify({
          password: 'owner-first-pass-77',
          nodeName: 'MyNewNode',
          serversPath: customServersDir,
          enableRemoteOwner: true,
        }),
      },
    );
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as {
      success: boolean;
    } & SetupCompleteResponse;
    expect(completeJson.success).toBe(true);
    expect(completeJson.user).toEqual({ username: 'owner', role: 'owner' });
    expect(completeJson.nodeName).toBe('MyNewNode');
    expect(completeJson.serversPath).toBe(path.resolve(customServersDir));
    expect(completeJson.pairingCode).toBeTruthy();

    const parsedPairing = parsePairingCode(completeJson.pairingCode!);
    expect(parsedPairing.name).toBe('MyNewNode');
    expect(parsedPairing.baseUrl).toBe(srvFixture.baseUrl);
    expect(parsedPairing.token.length).toBeGreaterThanOrEqual(16);

    // Cookie issued immediately grants access to authenticated routes
    const cookie = extractSessionCookie(completeRes);
    expect(cookie).toBeTruthy();

    const sessionRes = await fetch(`${srvFixture.baseUrl}/api/auth/session`, {
      headers: { Cookie: cookie },
    });
    expect(sessionRes.status).toBe(200);

    const sysAfterRes = await fetch(`${srvFixture.baseUrl}/api/system`, {
      headers: { Cookie: cookie },
    });
    expect(sysAfterRes.status).toBe(200);

    // .env file was written accurately
    const reloaded = createConfig({
      loadEnv: true,
      isolatedEnv: true,
      appRoot: dirs.tempRoot,
      envPath: dirs.envPath,
    });
    expect(reloaded.password).toBe('owner-first-pass-77');
    expect(reloaded.host).toBe('0.0.0.0');
    expect(reloaded.serversPath).toBe(path.resolve(customServersDir));
    expect(reloaded.nodeName).toBe('MyNewNode');

    // Repeating /api/setup/complete -> 409 Conflict
    const repeatRes = await fetch(`${srvFixture.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'another-password-123' }),
    });
    expect(repeatRes.status).toBe(409);
  });

  test('End-to-End Owner + Friend with owner-invite.json: status hides token, setup auto-registers, Owner receives WS nodes:updated (not staff) and proxies immediately', async () => {
    const owner = await startDashboardServer({
      password: 'owner-main-pass',
      nodeName: 'OwnerPC',
    });
    const ownerCookie = await loginForCookie(owner.baseUrl, 'owner-main-pass');

    // Create a staff admin user to verify nodes:updated WS event is owner-only
    const createStaffRes = await fetch(`${owner.baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({
        username: 'helper-admin',
        password: 'staff-pass-123',
        role: 'admin',
      }),
    });
    expect(createStaffRes.status).toBe(201);
    const staffCookie = await loginForCookie(
      owner.baseUrl,
      'staff-pass-123',
      'helper-admin',
    );

    // Owner generates owner-invite.json
    const inviteRes = await fetch(`${owner.baseUrl}/api/nodes/invite`, {
      headers: { Cookie: ownerCookie },
    });
    expect(inviteRes.status).toBe(200);
    const inviteJson = (await inviteRes.json()) as {
      success: boolean;
      invite: OwnerInviteInfo;
    };
    expect(inviteJson.invite.enabled).toBe(true);
    expect(inviteJson.invite.ownerUrl).toBe(owner.baseUrl);
    expect(inviteJson.invite.inviteCode.startsWith('MCINVITE:v1:')).toBe(true);

    // Connect Owner WS and Staff WS before Friend registers
    const ownerWsMessages: WsServerMessage[] = [];
    const staffWsMessages: WsServerMessage[] = [];

    const ownerWs = new WebSocket(owner.wsUrl, {
      headers: { Cookie: ownerCookie },
    } as unknown as string[]);
    const staffWs = new WebSocket(owner.wsUrl, {
      headers: { Cookie: staffCookie },
    } as unknown as string[]);

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        ownerWs.addEventListener('open', () => resolve());
        ownerWs.addEventListener('error', () => reject(new Error('Owner WS error')));
      }),
      new Promise<void>((resolve, reject) => {
        staffWs.addEventListener('open', () => resolve());
        staffWs.addEventListener('error', () => reject(new Error('Staff WS error')));
      }),
    ]);

    ownerWs.addEventListener('message', (ev) => {
      ownerWsMessages.push(JSON.parse(String(ev.data)) as WsServerMessage);
    });
    staffWs.addEventListener('message', (ev) => {
      staffWsMessages.push(JSON.parse(String(ev.data)) as WsServerMessage);
    });

    try {
      // Prepare Friend directory with owner-invite.json and a Minecraft server
      const friendDirs = await createTempEnv();
      await fsp.writeFile(
        path.join(friendDirs.tempRoot, 'owner-invite.json'),
        JSON.stringify(inviteJson.invite.inviteFile, null, 2),
        'utf8',
      );
      await seedServerFolder(
        friendDirs.serversPath,
        'friend-smp',
        'Friend Auto-Registered SMP',
      );

      const friend = await startDashboardServer({
        tempRoot: friendDirs.tempRoot,
        allowSetupMode: true,
        nodeName: 'FriendPC',
      });

      // GET /api/setup/status detects invite WITHOUT leaking inviteToken
      const setupStatusRes = await fetch(`${friend.baseUrl}/api/setup/status`);
      expect(setupStatusRes.status).toBe(200);
      const setupStatusRaw = await setupStatusRes.text();
      expect(setupStatusRaw).not.toContain(inviteJson.invite.inviteFile.inviteToken);
      const setupStatus = JSON.parse(setupStatusRaw) as SetupStatus;
      expect(setupStatus.setupRequired).toBe(true);
      expect(setupStatus.detectedInvite).toEqual({
        ownerUrl: owner.baseUrl,
        ownerName: 'OwnerPC',
        source: 'file',
      });

      // Friend completes setup -> triggers auto-register to Owner immediately
      const completeRes = await fetch(`${friend.baseUrl}/api/setup/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'friend-secret-pass',
          nodeName: 'Friend-Alpha',
          serversPath: friendDirs.serversPath,
          enableRemoteOwner: true,
        }),
      });
      expect(completeRes.status).toBe(200);
      const completeData = (await completeRes.json()) as {
        success: boolean;
      } & SetupCompleteResponse;
      expect(completeData.autoRegister.attempted).toBe(true);
      expect(completeData.autoRegister.registered).toBe(true);
      expect(completeData.autoRegister.pending).toBe(false);

      // Friend DB must NOT retain plaintext inviteToken or nodeToken after success
      const rawPending = friend.runtime.services.db.getAppSetting(
        'pending_owner_register',
      );
      expect(rawPending).not.toBeNull();
      const parsedPending = JSON.parse(rawPending!.value) as Record<
        string,
        unknown
      >;
      expect(parsedPending.state).toBe('registered');
      expect(parsedPending.inviteToken).toBeUndefined();
      expect(parsedPending.nodeToken).toBeUndefined();

      // Owner receives nodes:updated event via WebSocket, Staff does NOT
      await waitForCondition(() =>
        ownerWsMessages.some((m) => m.type === 'nodes:updated'),
      );
      const nodeEvent = ownerWsMessages.find(
        (m): m is Extract<WsServerMessage, { type: 'nodes:updated' }> =>
          m.type === 'nodes:updated',
      )!;
      expect(nodeEvent.action).toBe('registered');
      expect(nodeEvent.node.name).toBe('Friend-Alpha');
      expect(nodeEvent.node.baseUrl).toBe(friend.baseUrl);
      expect(
        staffWsMessages.some((m) => m.type === 'nodes:updated'),
      ).toBe(false);

      // Owner sees Friend immediately in /api/nodes?probe=1
      const ownerNodesRes = await fetch(`${owner.baseUrl}/api/nodes?probe=1`, {
        headers: { Cookie: ownerCookie },
      });
      expect(ownerNodesRes.status).toBe(200);
      const ownerNodesJson = (await ownerNodesRes.json()) as {
        nodes: RemoteNodeSummary[];
      };
      expect(ownerNodesJson.nodes.length).toBe(1);
      expect(ownerNodesJson.nodes[0].name).toBe('Friend-Alpha');
      expect(ownerNodesJson.nodes[0].online).toBe(true);
      expect(ownerNodesJson.nodes[0].serverCount).toBe(1);

      // Owner proxies straight to Friend's server immediately
      const friendNodeId = ownerNodesJson.nodes[0].id;
      const proxiedRes = await fetch(
        `${owner.baseUrl}/api/servers/status-all`,
        {
          headers: {
            Cookie: ownerCookie,
            'X-Target-Node': friendNodeId,
          },
        },
      );
      expect(proxiedRes.status).toBe(200);
      const proxiedJson = (await proxiedRes.json()) as {
        statuses: Array<{ name: string }>;
      };
      expect(proxiedJson.statuses.map((s) => s.name)).toContain('friend-smp');

      // Idempotent upsert: re-registering with updated name updates the existing node instead of duplicating
      const upsertRes = await friend.runtime.services.nodeProxyService.registerWithOwner(
        {
          ownerUrl: owner.baseUrl,
          ownerName: 'OwnerPC',
          inviteToken: inviteJson.invite.inviteFile.inviteToken,
          nodeName: 'Friend-Alpha-Renamed',
          selfBaseUrl: friend.baseUrl,
          nodeToken: parsePairingCode(completeData.pairingCode!).token,
        },
      );
      expect(upsertRes.registered).toBe(true);

      const afterUpsertNodes = await fetch(`${owner.baseUrl}/api/nodes`, {
        headers: { Cookie: ownerCookie },
      });
      const afterUpsertJson = (await afterUpsertNodes.json()) as {
        nodes: RemoteNodeSummary[];
      };
      expect(afterUpsertJson.nodes.length).toBe(1);
      expect(afterUpsertJson.nodes[0].id).toBe(friendNodeId);
      expect(afterUpsertJson.nodes[0].name).toBe('Friend-Alpha-Renamed');
    } finally {
      ownerWs.close();
      staffWs.close();
    }
  });

  test('Offline Owner retry flow: Friend queues pending auto-register and succeeds once Owner starts, purging plaintext secrets', async () => {
    // 1. Start Owner briefly to allocate port & invite secret, then shut Owner down before Friend setup
    const ownerDirs = await createTempEnv();
    const initialOwner = await startDashboardServer({
      tempRoot: ownerDirs.tempRoot,
      password: 'owner-offline-pass',
      nodeName: 'OwnerOfflineTest',
    });
    const reservedPort = initialOwner.port;
    const ownerCookie = await loginForCookie(
      initialOwner.baseUrl,
      'owner-offline-pass',
    );
    const inviteRes = await fetch(`${initialOwner.baseUrl}/api/nodes/invite`, {
      headers: { Cookie: ownerCookie },
    });
    const inviteJson = (await inviteRes.json()) as { invite: OwnerInviteInfo };

    // Stop Owner so Owner is offline when Friend installs
    stopFixture(initialOwner);

    // 2. Friend sets up with owner-invite.json while Owner is offline
    const friendDirs = await createTempEnv();
    await fsp.writeFile(
      path.join(friendDirs.tempRoot, 'owner-invite.json'),
      JSON.stringify(inviteJson.invite.inviteFile, null, 2),
      'utf8',
    );
    const friend = await startDashboardServer({
      tempRoot: friendDirs.tempRoot,
      allowSetupMode: true,
      nodeName: 'FriendRetryNode',
      autoRegisterRetryMs: 120,
    });

    const completeRes = await fetch(`${friend.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: 'friend-retry-pass',
        nodeName: 'FriendRetryNode',
        serversPath: friendDirs.serversPath,
      }),
    });
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as {
      success: boolean;
    } & SetupCompleteResponse;
    expect(completeJson.autoRegister.attempted).toBe(true);
    expect(completeJson.autoRegister.registered).toBe(false);
    expect(completeJson.autoRegister.pending).toBe(true);

    const friendCookie = extractSessionCookie(completeRes);
    const pendingStatusRes = await fetch(
      `${friend.baseUrl}/api/nodes/auto-register/status`,
      { headers: { Cookie: friendCookie } },
    );
    expect(pendingStatusRes.status).toBe(200);
    const pendingStatusJson = (await pendingStatusRes.json()) as {
      status: AutoRegisterStatus;
    };
    expect(pendingStatusJson.status.state).toBe('pending');
    expect((pendingStatusJson.status as unknown as Record<string, unknown>).nodeToken).toBeUndefined();
    expect((pendingStatusJson.status as unknown as Record<string, unknown>).inviteToken).toBeUndefined();

    // 3. Bring Owner back online on the same port & dataDir
    const restartedOwner = await startDashboardServer({
      tempRoot: ownerDirs.tempRoot,
      password: 'owner-offline-pass',
      port: reservedPort,
      nodeName: 'OwnerOfflineTest',
    });

    // Wait for Friend's background retry interval to complete registration
    await waitForCondition(
      () =>
        friend.runtime.services.nodeProxyService.getAutoRegisterStatus()
          .state === 'registered',
      5000,
      40,
    );

    const restartedCookie = await loginForCookie(
      restartedOwner.baseUrl,
      'owner-offline-pass',
    );
    const nodesRes = await fetch(`${restartedOwner.baseUrl}/api/nodes`, {
      headers: { Cookie: restartedCookie },
    });
    const nodesJson = (await nodesRes.json()) as {
      nodes: RemoteNodeSummary[];
    };
    expect(nodesJson.nodes.length).toBe(1);
    expect(nodesJson.nodes[0].name).toBe('FriendRetryNode');

    // Verify secrets were purged immediately on retry completion
    const pendingRow = friend.runtime.services.db.getAppSetting(
      'pending_owner_register',
    );
    const parsedRow = JSON.parse(pendingRow!.value) as Record<string, unknown>;
    expect(parsedRow.state).toBe('registered');
    expect(parsedRow.inviteToken).toBeUndefined();
    expect(parsedRow.nodeToken).toBeUndefined();
  });

  test('Security guards: bad inviteToken (401), disabled invite (403), rotated invite invalidates old, staff cannot manage invites (403), and rate limit (429)', async () => {
    const owner = await startDashboardServer({
      password: 'owner-sec-pass',
      nodeName: 'SecOwner',
    });
    const ownerCookie = await loginForCookie(owner.baseUrl, 'owner-sec-pass');

    // Staff cannot access /api/nodes/invite* or /api/nodes/auto-register/status
    await fetch(`${owner.baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({
        username: 'staff-admin',
        password: 'staff-pass-999',
        role: 'admin',
      }),
    });
    const staffCookie = await loginForCookie(
      owner.baseUrl,
      'staff-pass-999',
      'staff-admin',
    );

    for (const check of [
      { method: 'GET', path: '/api/nodes/invite' },
      { method: 'POST', path: '/api/nodes/invite/rotate' },
      { method: 'PUT', path: '/api/nodes/invite/toggle' },
      { method: 'GET', path: '/api/nodes/auto-register/status' },
    ]) {
      const r = await fetch(`${owner.baseUrl}${check.path}`, {
        method: check.method,
        headers: {
          Cookie: staffCookie,
          'Content-Type': 'application/json',
        },
        body: check.method === 'GET' ? undefined : JSON.stringify({ enabled: false }),
      });
      expect(r.status).toBe(403);
    }

    // Fetch valid invite
    const inviteRes = await fetch(`${owner.baseUrl}/api/nodes/invite`, {
      headers: { Cookie: ownerCookie },
    });
    const inviteData = (await inviteRes.json()) as { invite: OwnerInviteInfo };
    const validToken = inviteData.invite.inviteFile.inviteToken;

    // 1. Wrong inviteToken -> 401
    const badTokenRes = await fetch(`${owner.baseUrl}/api/nodes/auto-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'BadFriend',
        baseUrl: 'http://26.1.2.3:3090',
        nodeToken: 'abcdef1234567890abcdef',
        inviteToken: 'wrong-invite-token-value-12345',
      }),
    });
    expect(badTokenRes.status).toBe(401);

    // 2. Toggle invite disabled -> 403
    const disableRes = await fetch(`${owner.baseUrl}/api/nodes/invite/toggle`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableRes.status).toBe(200);

    const disabledAttempt = await fetch(
      `${owner.baseUrl}/api/nodes/auto-register`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'BlockedFriend',
          baseUrl: 'http://26.1.2.3:3090',
          nodeToken: 'abcdef1234567890abcdef',
          inviteToken: validToken,
        }),
      },
    );
    expect(disabledAttempt.status).toBe(403);

    // Re-enable invite
    const enableRes = await fetch(`${owner.baseUrl}/api/nodes/invite/toggle`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enableRes.status).toBe(200);

    // 3. Rotate invite -> old token returns 401, new token succeeds (200)
    const rotateRes = await fetch(`${owner.baseUrl}/api/nodes/invite/rotate`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
    });
    expect(rotateRes.status).toBe(200);
    const rotatedData = (await rotateRes.json()) as { invite: OwnerInviteInfo };
    const newToken = rotatedData.invite.inviteFile.inviteToken;
    expect(newToken).not.toBe(validToken);

    const oldTokenAttempt = await fetch(
      `${owner.baseUrl}/api/nodes/auto-register`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'OldTokenFriend',
          baseUrl: 'http://26.1.2.3:3090',
          nodeToken: 'abcdef1234567890abcdef',
          inviteToken: validToken,
        }),
      },
    );
    expect(oldTokenAttempt.status).toBe(401);

    const newTokenAttempt = await fetch(
      `${owner.baseUrl}/api/nodes/auto-register`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'NewTokenFriend',
          baseUrl: 'http://26.1.2.3:3090',
          nodeToken: 'abcdef1234567890abcdef',
          inviteToken: newToken,
        }),
      },
    );
    expect(newTokenAttempt.status).toBe(200);

    // 4. Rate limit on /api/nodes/auto-register (> 10 attempts per 5 minutes from same IP -> 429)
    // Already made 4 calls from 127.0.0.1 above; send 6 more to reach 10, then 11th must 429
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${owner.baseUrl}/api/nodes/auto-register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'RateCheck',
          baseUrl: 'http://26.1.2.3:3090',
          nodeToken: 'abcdef1234567890abcdef',
          inviteToken: 'invalid-token-for-rate-limit',
        }),
      });
      expect(r.status).toBe(401);
    }

    const rateLimitedRes = await fetch(
      `${owner.baseUrl}/api/nodes/auto-register`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'RateCheck',
          baseUrl: 'http://26.1.2.3:3090',
          nodeToken: 'abcdef1234567890abcdef',
          inviteToken: newToken,
        }),
      },
    );
    expect(rateLimitedRes.status).toBe(429);
  });

  test('Setup Wizard persists custom ownerUsername, allows login by new username/owner/blank, and prevents duplicate staff username', async () => {
    const dirs = await createTempEnv();
    const srv = await startDashboardServer({
      tempRoot: dirs.tempRoot,
      allowSetupMode: true,
      nodeName: 'DefaultNode',
    });

    const statusRes = await fetch(`${srv.baseUrl}/api/setup/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as SetupStatus;
    expect(statusJson.defaultOwnerUsername).toBe('owner');

    // Invalid ownerUsername -> 400
    const badOwnerRes = await fetch(`${srv.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: 'earth-pass-123',
        ownerUsername: 'a',
        nodeName: 'EarthPC',
      }),
    });
    expect(badOwnerRes.status).toBe(400);

    // Valid setup with custom ownerUsername + nodeName + password
    const completeRes = await fetch(`${srv.baseUrl}/api/setup/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: 'earth-pass-123',
        ownerUsername: 'earth',
        nodeName: 'EarthPC',
        serversPath: dirs.serversPath,
        enableRemoteOwner: true,
      }),
    });
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as {
      success: boolean;
    } & SetupCompleteResponse;
    expect(completeJson.user).toEqual({ username: 'earth', role: 'owner' });
    expect(completeJson.nodeName).toBe('EarthPC');

    const setCookie = completeRes.headers.get('set-cookie') || '';
    expect(setCookie).toContain(`Max-Age=${DEFAULT_SESSION_TTL_SECONDS}`);

    // Saved to .env
    const envLoaded = loadEnvFile(dirs.envPath, { mutateProcessEnv: false });
    expect(envLoaded.OWNER_USERNAME).toBe('earth');
    expect(envLoaded.NODE_NAME).toBe('EarthPC');
    expect(envLoaded.DASHBOARD_PASSWORD).toBe('earth-pass-123');

    // Login works with 'earth', 'owner', and blank username
    for (const loginUser of ['earth', 'Earth', 'owner', undefined]) {
      const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          loginUser
            ? { username: loginUser, password: 'earth-pass-123' }
            : { password: 'earth-pass-123' },
        ),
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as {
        user: { username: string; role: string };
      };
      expect(loginJson.user).toEqual({ username: 'earth', role: 'owner' });
      expect(loginRes.headers.get('set-cookie') || '').toContain(
        `Max-Age=${DEFAULT_SESSION_TTL_SECONDS}`,
      );
    }

    // Cannot create staff user with same username as ownerUsername (case-insensitive)
    const ownerCookie = extractSessionCookie(completeRes);
    const dupStaffRes = await fetch(`${srv.baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({
        username: 'Earth',
        role: 'admin',
        password: 'staff-pass-1234',
      }),
    });
    expect(dupStaffRes.status).toBe(400);
  });

  test('Persistent SQLite sessions survive runtime restart, store only token_hash, and revoke on logout, staff disable, or owner password change', async () => {
    const dirs = await createTempEnv();

    // First boot
    const srv1 = await startDashboardServer({
      tempRoot: dirs.tempRoot,
      password: 'owner-persist-pass',
      nodeName: 'PersistHost',
    });

    // Owner session 1 & 2
    const ownerCookie1 = await loginForCookie(
      srv1.baseUrl,
      'owner-persist-pass',
    );
    const ownerCookie2 = await loginForCookie(
      srv1.baseUrl,
      'owner-persist-pass',
    );
    const rawToken1 = ownerCookie1.replace(/^dashboard_session=/, '');

    // Staff user & session
    const staffUser = srv1.runtime.services.db.createDashboardUser({
      username: 'modhelper',
      role: 'moderator',
      passwordHash: hashPassword('mod-secret-123'),
      enabled: true,
    });
    const staffCookie = await loginForCookie(
      srv1.baseUrl,
      'mod-secret-123',
      'modhelper',
    );

    // Check SQLite directly: stores SHA-256 hash, NEVER raw token
    const expectedHash = crypto
      .createHash('sha256')
      .update(rawToken1)
      .digest('hex');
    const rawDb = new Database(path.join(dirs.dataDir, 'dashboard.sqlite'), {
      readonly: true,
    });
    try {
      const rows = rawDb
        .prepare('SELECT token_hash, username, role FROM dashboard_sessions')
        .all() as Array<{ token_hash: string; username: string; role: string }>;
      expect(rows.length).toBe(3);
      expect(rows.some((r) => r.token_hash === expectedHash)).toBe(true);
      expect(rows.some((r) => r.token_hash === rawToken1)).toBe(false);
    } finally {
      rawDb.close();
    }

    // Stop server 1 (wiping all in-memory sessions)
    stopFixture(srv1);

    // Second boot on same tempRoot / dataDir
    const srv2 = await startDashboardServer({
      tempRoot: dirs.tempRoot,
      password: 'owner-persist-pass',
      nodeName: 'PersistHost',
    });

    // Both owner sessions and staff session still valid after restart
    for (const cookie of [ownerCookie1, ownerCookie2, staffCookie]) {
      const sessionRes = await fetch(`${srv2.baseUrl}/api/auth/session`, {
        headers: { Cookie: cookie },
      });
      expect(sessionRes.status).toBe(200);
    }

    // Logout ownerCookie2 -> immediately rejected and removed from DB
    const logoutRes = await fetch(`${srv2.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: ownerCookie2 },
    });
    expect(logoutRes.status).toBe(200);
    expect(
      (
        await fetch(`${srv2.baseUrl}/api/auth/session`, {
          headers: { Cookie: ownerCookie2 },
        })
      ).status,
    ).toBe(401);

    // Create another owner session before password change, then change password with ownerCookie1
    const ownerCookie3 = await loginForCookie(
      srv2.baseUrl,
      'owner-persist-pass',
    );
    const pwChangeRes = await fetch(`${srv2.baseUrl}/api/system/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie1,
      },
      body: JSON.stringify({
        currentPassword: 'owner-persist-pass',
        newPassword: 'owner-new-pass-456',
      }),
    });
    expect(pwChangeRes.status).toBe(200);

    // ownerCookie1 remains valid, ownerCookie3 is revoked
    expect(
      (
        await fetch(`${srv2.baseUrl}/api/auth/session`, {
          headers: { Cookie: ownerCookie1 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${srv2.baseUrl}/api/auth/session`, {
          headers: { Cookie: ownerCookie3 },
        })
      ).status,
    ).toBe(401);

    // Disable staff directly in DB, then restart runtime -> persisted staff session must be rejected
    srv2.runtime.services.db.updateDashboardUser(staffUser.id, {
      enabled: false,
    });
    stopFixture(srv2);

    const srv3 = await startDashboardServer({
      tempRoot: dirs.tempRoot,
      password: 'owner-new-pass-456',
      nodeName: 'PersistHost',
    });

    expect(
      (
        await fetch(`${srv3.baseUrl}/api/auth/session`, {
          headers: { Cookie: staffCookie },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${srv3.baseUrl}/api/auth/session`, {
          headers: { Cookie: ownerCookie1 },
        })
      ).status,
    ).toBe(200);
  });

  test('Start-Dashboard-v2.bat uses pure ASCII, CRLF line endings, no BOM, no EnableDelayedExpansion, and no set /p', () => {
    const batPath = path.resolve(import.meta.dir, '../Start-Dashboard-v2.bat');
    const buf = fs.readFileSync(batPath);
    const hasBom =
      buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    let nonAscii = 0;
    let loneLf = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] > 0x7f) nonAscii += 1;
      if (buf[i] === 0x0a && (i === 0 || buf[i - 1] !== 0x0d)) loneLf += 1;
    }
    const text = buf.toString('ascii');
    expect(hasBom).toBe(false);
    expect(nonAscii).toBe(0);
    expect(loneLf).toBe(0);
    expect(text).not.toMatch(/EnableDelayedExpansion/i);
    expect(text).not.toMatch(/\bset\s+\/p\b/i);
    expect(text).toContain('if not defined HOST set "HOST=0.0.0.0"');
  });
});
