import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { isOriginAllowed } from '../src/server/middleware/origin.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

interface NodeFixture {
  server: Server<WsClientData>;
  baseUrl: string;
  wsUrl: string;
  tempRoot: string;
  serversPath: string;
  runtime: ReturnType<typeof createDashboardRuntime>;
  stopped: boolean;
}

function stopFixture(fixture: NodeFixture) {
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

describe('Multi-Node Token Auth, Node Switcher & Transparent Reverse Proxy', () => {
  const fixtures: NodeFixture[] = [];

  async function startNodeFixture(opts: {
    seedServer: string;
    password?: string;
    remoteNodeToken?: string;
    motd?: string;
  }): Promise<NodeFixture> {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-node-'));
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist-client');

    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8',
    );

    const srvDir = path.join(serversPath, opts.seedServer);
    await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'logs', 'latest.log'),
      `[00:00:01] [Server thread/INFO]: Booted ${opts.seedServer}!\n`,
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      [
        'server-port=25565',
        'max-players=20',
        `motd=${opts.motd ?? `MOTD for ${opts.seedServer}`}`,
      ].join('\n') + '\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'run.bat'),
      '@echo off\r\njava -Xmx2G -jar paper.jar nogui\r\n',
      'utf8',
    );

    const fakeRconClass: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            return `Executed: ${cmd}`;
          },
          async end() {},
        };
      },
    };

    const config: DashboardConfig = {
      password: opts.password ?? 'owner-pass-123',
      remoteNodeToken: opts.remoteNodeToken ?? '',
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: 0,
      publicHost: '127.0.0.1',
      maxUploadMb: 10,
      maxUploadBytes: 10 * 1024 * 1024,
      discordWebhookUrl: '',
    };

    const runtime = createDashboardRuntime(config, {
      rconClass: fakeRconClass,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 25,
      systemInfo: {
        async currentLoad() {
          return { currentLoad: 12.5 };
        },
        async fsSize() {
          return [{ mount: 'C:', available: 100 * 1024 ** 3, size: 500 * 1024 ** 3 }];
        },
      },
    });

    const server = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });

    const fixture: NodeFixture = {
      server,
      baseUrl: `http://127.0.0.1:${server.port}`,
      wsUrl: `ws://127.0.0.1:${server.port}/ws`,
      tempRoot,
      serversPath,
      runtime,
      stopped: false,
    };
    fixtures.push(fixture);
    return fixture;
  }

  async function loginCookie(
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
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    expect(cookie).toContain('dashboard_session=');
    return cookie;
  }

  afterEach(async () => {
    for (const f of fixtures.splice(0)) {
      stopFixture(f);
      try {
        await fsp.rm(f.tempRoot, { recursive: true, force: true });
      } catch {
        // Windows SQLite handle release can lag briefly
      }
    }
  });

  test('Local Node Token rotate/auth/revoke and .env token fallback work securely', async () => {
    const friend = await startNodeFixture({ seedServer: 'FriendWorld' });
    const friendCookie = await loginCookie(friend.baseUrl, 'owner-pass-123');

    // Rotate generates a 64-char hex token and enables auth
    const rotateRes = await fetch(`${friend.baseUrl}/api/nodes/local-token/rotate`, {
      method: 'POST',
      headers: { Cookie: friendCookie },
    });
    expect(rotateRes.status).toBe(200);
    const rotateJson = (await rotateRes.json()) as {
      token: string;
      status: { configured: boolean; enabled: boolean; fromEnv: boolean };
    };
    expect(rotateJson.token).toMatch(/^[a-f0-9]{64}$/);
    expect(rotateJson.status.configured).toBe(true);
    expect(rotateJson.status.enabled).toBe(true);

    // Status endpoint never leaks raw token
    const statusRes = await fetch(`${friend.baseUrl}/api/nodes/local-token/status`, {
      headers: { Cookie: friendCookie },
    });
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(rotateJson.token);

    // X-Node-Token grants access without cookie
    const okRes = await fetch(`${friend.baseUrl}/api/system`, {
      headers: { 'X-Node-Token': rotateJson.token },
    });
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { servers: Array<{ name: string }> };
    expect(okData.servers.map((s) => s.name)).toContain('FriendWorld');

    // Wrong token rejected
    const badRes = await fetch(`${friend.baseUrl}/api/system`, {
      headers: { 'X-Node-Token': 'wrong-token-1234567890' },
    });
    expect(badRes.status).toBe(401);

    // Revoke immediately blocks token
    const revokeRes = await fetch(`${friend.baseUrl}/api/nodes/local-token`, {
      method: 'DELETE',
      headers: { Cookie: friendCookie },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevokeRes = await fetch(`${friend.baseUrl}/api/system`, {
      headers: { 'X-Node-Token': rotateJson.token },
    });
    expect(afterRevokeRes.status).toBe(401);

    // Env token fallback works on runtime started with REMOTE_NODE_TOKEN
    const envNode = await startNodeFixture({
      seedServer: 'EnvServer',
      remoteNodeToken: 'env-node-secret-token-123456',
    });
    const envOk = await fetch(`${envNode.baseUrl}/api/system`, {
      headers: { 'X-Node-Token': 'env-node-secret-token-123456' },
    });
    expect(envOk.status).toBe(200);
  });

  test('Owner HTTP+WS reverse proxy controls remote node while masking secrets & isolating Staff', async () => {
    const owner = await startNodeFixture({
      seedServer: 'OwnerMain',
      motd: 'Owner Local MOTD',
    });
    const friend = await startNodeFixture({
      seedServer: 'FriendSurvival',
      password: 'friend-only-password',
      motd: 'Friend Initial MOTD',
    });

    const ownerCookie = await loginCookie(owner.baseUrl, 'owner-pass-123');
    const friendCookie = await loginCookie(friend.baseUrl, 'friend-only-password');

    // Generate token on friend
    const rotateRes = await fetch(`${friend.baseUrl}/api/nodes/local-token/rotate`, {
      method: 'POST',
      headers: { Cookie: friendCookie },
    });
    const { token: friendToken } = (await rotateRes.json()) as { token: string };

    // Register friend on owner
    const createRes = await fetch(`${owner.baseUrl}/api/nodes`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Friend PC',
        baseUrl: friend.baseUrl,
        tokenSecret: friendToken,
      }),
    });
    expect(createRes.status).toBe(200);
    const createJson = (await createRes.json()) as {
      node: { id: string; name: string; baseUrl: string; hasToken: boolean };
    };
    const nodeId = createJson.node.id;
    expect(createJson.node.hasToken).toBe(true);

    // Node listing + probe never leak tokenSecret
    const listRes = await fetch(`${owner.baseUrl}/api/nodes?probe=1`, {
      headers: { Cookie: ownerCookie },
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(friendToken);
    const listData = JSON.parse(listText) as {
      nodes: Array<{ id: string; online: boolean; serverCount: number }>;
    };
    expect(listData.nodes[0]?.online).toBe(true);
    expect(listData.nodes[0]?.serverCount).toBe(1);

    // Default local request returns OwnerMain
    const localSys = await fetch(`${owner.baseUrl}/api/system`, {
      headers: { Cookie: ownerCookie },
    });
    expect(localSys.status).toBe(200);
    const localData = (await localSys.json()) as { servers: Array<{ name: string }> };
    expect(localData.servers.map((s) => s.name)).toEqual(['OwnerMain']);

    // Proxied HTTP via X-Target-Node returns FriendSurvival
    const proxySysHeader = await fetch(`${owner.baseUrl}/api/system`, {
      headers: { Cookie: ownerCookie, 'X-Target-Node': nodeId },
    });
    expect(proxySysHeader.status).toBe(200);
    const proxyHeaderData = (await proxySysHeader.json()) as {
      servers: Array<{ name: string }>;
    };
    expect(proxyHeaderData.servers.map((s) => s.name)).toEqual(['FriendSurvival']);

    // Proxied HTTP via ?_node= query works without custom header (used by <a>/<img>)
    const proxySysQuery = await fetch(
      `${owner.baseUrl}/api/system?_node=${encodeURIComponent(nodeId)}`,
      { headers: { Cookie: ownerCookie } },
    );
    expect(proxySysQuery.status).toBe(200);
    const proxyQueryData = (await proxySysQuery.json()) as {
      servers: Array<{ name: string }>;
    };
    expect(proxyQueryData.servers.map((s) => s.name)).toEqual(['FriendSurvival']);

    // Mutating settings through proxy changes Friend's disk, NOT Owner's disk
    const mutateRes = await fetch(`${owner.baseUrl}/api/servers/quick-settings/set`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'Content-Type': 'application/json',
        'X-Target-Node': nodeId,
      },
      body: JSON.stringify({
        serverName: 'FriendSurvival',
        settings: { 'max-players': '42', difficulty: 'hard' },
      }),
    });
    expect(mutateRes.status).toBe(200);

    const friendProps = await fsp.readFile(
      path.join(friend.serversPath, 'FriendSurvival', 'server.properties'),
      'utf8',
    );
    const ownerProps = await fsp.readFile(
      path.join(owner.serversPath, 'OwnerMain', 'server.properties'),
      'utf8',
    );
    expect(friendProps).toContain('max-players=42');
    expect(friendProps).toContain('difficulty=hard');
    expect(ownerProps).toContain('max-players=20');
    expect(ownerProps).toContain('Owner Local MOTD');

    // Auth & /api/nodes always stay local even if X-Target-Node is set
    const localNodesCheck = await fetch(`${owner.baseUrl}/api/nodes`, {
      headers: { Cookie: ownerCookie, 'X-Target-Node': nodeId },
    });
    expect(localNodesCheck.status).toBe(200);
    const localNodesData = (await localNodesCheck.json()) as {
      nodes: Array<{ id: string }>;
    };
    expect(localNodesData.nodes.some((n) => n.id === nodeId)).toBe(true);

    // Staff (even Admin) cannot access /api/nodes or use X-Target-Node / WS ?node=
    const createStaffRes = await fetch(`${owner.baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'adminhelper',
        password: 'staff-password-123',
        role: 'admin',
      }),
    });
    expect(createStaffRes.status).toBe(201);
    const staffCookie = await loginCookie(
      owner.baseUrl,
      'staff-password-123',
      'adminhelper',
    );

    const staffNodesRes = await fetch(`${owner.baseUrl}/api/nodes`, {
      headers: { Cookie: staffCookie },
    });
    expect(staffNodesRes.status).toBe(403);

    const staffProxyRes = await fetch(`${owner.baseUrl}/api/system`, {
      headers: { Cookie: staffCookie, 'X-Target-Node': nodeId },
    });
    expect(staffProxyRes.status).toBe(403);

    const staffWsUpgradeRes = await fetch(
      `${owner.baseUrl}/ws?node=${encodeURIComponent(nodeId)}`,
      { headers: { Cookie: staffCookie } },
    );
    expect(staffWsUpgradeRes.status).toBe(403);

    // WebSocket /ws?node=<id> proxies ping/pong & console replay from FriendSurvival
    const wsMessages: Array<{ type: string; serverName?: string; lines?: string[] }> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${owner.wsUrl}?node=${encodeURIComponent(nodeId)}`, {
        headers: { Cookie: ownerCookie },
      } as unknown as string[]);

      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        reject(new Error('Timed out waiting for proxied WS messages'));
      }, 5000);

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'ping' }));
        ws.send(JSON.stringify({ type: 'subscribe', serverName: 'FriendSurvival' }));
      };

      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          serverName?: string;
          lines?: string[];
        };
        wsMessages.push(msg);
        const gotPong = wsMessages.some((m) => m.type === 'pong');
        const gotReplay = wsMessages.some(
          (m) =>
            m.type === 'console:replay' &&
            m.serverName === 'FriendSurvival' &&
            (m.lines || []).some((l) => l.includes('Booted FriendSurvival!')),
        );
        if (gotPong && gotReplay) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      };

      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Proxied WebSocket errored'));
      };
    });

    // When remote node stops, HTTP proxy returns 502 cleanly
    stopFixture(friend);

    const deadProxyRes = await fetch(`${owner.baseUrl}/api/system`, {
      headers: { Cookie: ownerCookie, 'X-Target-Node': nodeId },
    });
    expect(deadProxyRes.status).toBe(502);
    const deadJson = (await deadProxyRes.json()) as { error?: string };
    expect(deadJson.error).toBeTruthy();

    const probeAfterStop = await fetch(`${owner.baseUrl}/api/nodes?probe=1`, {
      headers: { Cookie: ownerCookie },
    });
    expect(probeAfterStop.status).toBe(200);
    const afterStopData = (await probeAfterStop.json()) as {
      nodes: Array<{ id: string; online: boolean }>;
    };
    expect(afterStopData.nodes[0]?.online).toBe(false);
  });

  test('Wildcard host allows exact same-origin Tailscale host while rejecting cross-origin', () => {
    expect(
      isOriginAllowed(
        'https://my-machine.tailnet-abc.ts.net',
        'my-machine.tailnet-abc.ts.net',
        { host: '0.0.0.0', port: 3000 },
      ),
    ).toBe(true);
    expect(
      isOriginAllowed(
        'https://evil-site.example',
        'my-machine.tailnet-abc.ts.net',
        { host: '0.0.0.0', port: 3000 },
      ),
    ).toBe(false);
  });
});
