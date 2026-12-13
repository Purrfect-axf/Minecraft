import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { hashPassword } from '../src/server/middleware/auth.ts';
import {
  classifyInterfaceVia,
  computeDirectedBroadcast,
  DISCOVERY_MAGIC,
  DiscoveryService,
  getDiscoveryInterfaces,
} from '../src/server/services/discovery-service.ts';
import { NodeProxyService } from '../src/server/services/node-proxy-service.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';
import type {
  DiscoveredPeer,
  IncomingPairRequest,
  OutgoingPairSession,
  PairedControllerSummary,
  RemoteNodeSummary,
  WsServerMessage,
} from '../src/shared/types.ts';

interface NodeFixture {
  server: Server<WsClientData>;
  baseUrl: string;
  wsUrl: string;
  port: number;
  tempRoot: string;
  serversPath: string;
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
    return { currentLoad: 12.5 };
  },
  async fsSize() {
    return [
      { mount: 'C:', available: 100 * 1024 ** 3, size: 500 * 1024 ** 3 },
    ];
  },
};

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

async function waitFor<T>(
  fn: () => T | Promise<T>,
  predicate: (val: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  while (Date.now() < deadline) {
    last = await fn();
    if (predicate(last)) return last;
    await Bun.sleep(25);
  }
  last = await fn();
  if (predicate(last)) return last;
  throw new Error('Timed out waiting for condition');
}

describe('Auto-Discovery (LAN/Radmin UDP) & One-Click Pairing', () => {
  const fixtures: NodeFixture[] = [];
  const cleanupDirs: string[] = [];

  async function startNode(opts: {
    nodeName: string;
    seedServer?: string;
    password?: string;
    setupRequired?: boolean;
    pairPollIntervalMs?: number;
  }): Promise<NodeFixture> {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-pair-'));
    cleanupDirs.push(tempRoot);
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

    if (opts.seedServer) {
      const srvDir = path.join(serversPath, opts.seedServer);
      await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
      await fsp.writeFile(
        path.join(srvDir, 'logs', 'latest.log'),
        `[00:00:01] [Server thread/INFO]: Booted ${opts.seedServer}\n`,
        'utf8',
      );
      await fsp.writeFile(
        path.join(srvDir, 'server.properties'),
        `server-port=25565\nmax-players=20\nmotd=Hello ${opts.seedServer}\n`,
        'utf8',
      );
      await fsp.writeFile(
        path.join(srvDir, 'run.bat'),
        '@echo off\r\njava -Xmx2G -jar paper.jar nogui\r\n',
        'utf8',
      );
    }

    const config: DashboardConfig = {
      password: opts.setupRequired ? '' : (opts.password ?? 'owner-pass-123'),
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: 0,
      publicHost: '',
      maxUploadMb: 500,
      maxUploadBytes: 500 * 1024 * 1024,
      discordWebhookUrl: '',
      appRoot: tempRoot,
      envPath: path.join(tempRoot, '.env'),
      setupRequired: Boolean(opts.setupRequired),
      compiledBinary: false,
      nodeName: opts.nodeName,
      discoveryEnabled: false,
      discoveryPort: 3091,
    };

    const runtime = createDashboardRuntime(config, {
      systemInfo: FAKE_SYSINFO,
      rconClass: FAKE_RCON,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 10,
      schedulerTickIntervalMs: 0,
      pairPollIntervalMs: opts.pairPollIntervalMs ?? 50,
    });

    const server = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    if (server.port) {
      runtime.setListeningPort(server.port);
    }

    const fixture: NodeFixture = {
      server,
      baseUrl: `http://127.0.0.1:${server.port}`,
      wsUrl: `ws://127.0.0.1:${server.port}/ws`,
      port: server.port ?? 0,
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
    const cookie = res.headers.get('set-cookie') || '';
    const m = /dashboard_session=([^;]+)/.exec(cookie);
    if (!m) throw new Error('Missing dashboard_session cookie');
    return `dashboard_session=${m[1]}`;
  }

  function connectWs(wsUrl: string, cookie: string) {
    const messages: WsServerMessage[] = [];
    const ws = new WebSocket(wsUrl, {
      headers: { Cookie: cookie },
    } as unknown as string[]);
    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('WS open timeout')),
        3000,
      );
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WS open failed'));
      });
    });
    ws.addEventListener('message', (ev) => {
      try {
        messages.push(JSON.parse(String(ev.data)) as WsServerMessage);
      } catch {
        // ignore
      }
    });
    return { ws, opened, messages };
  }

  afterEach(async () => {
    for (const f of fixtures) {
      stopFixture(f);
    }
    fixtures.length = 0;
    for (const dir of cleanupDirs) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    cleanupDirs.length = 0;
  });

  test('Discovery helpers compute directed broadcast and classify LAN vs Radmin interfaces', () => {
    expect(computeDirectedBroadcast('192.168.1.50', '255.255.255.0')).toBe(
      '192.168.1.255',
    );
    expect(computeDirectedBroadcast('26.63.233.16', '255.0.0.0')).toBe(
      '26.255.255.255',
    );
    expect(computeDirectedBroadcast('10.20.30.40', '255.255.0.0')).toBe(
      '10.20.255.255',
    );
    expect(classifyInterfaceVia('Radmin VPN', '26.63.233.16')).toBe('radmin');
    expect(classifyInterfaceVia('Ethernet', '26.1.2.3')).toBe('radmin');
    expect(classifyInterfaceVia('Wi-Fi', '192.168.1.15')).toBe('lan');

    const ifaces = getDiscoveryInterfaces({
      Loopback: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
      'Radmin VPN': [
        {
          address: '26.63.233.16',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:01',
          internal: false,
          cidr: '26.63.233.16/8',
        },
      ],
      Ethernet: [
        {
          address: '192.168.1.50',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:02',
          internal: false,
          cidr: '192.168.1.50/24',
        },
      ],
    });

    expect(ifaces).toHaveLength(2);
    expect(ifaces.find((i) => i.via === 'radmin')?.broadcastIp).toBe(
      '26.255.255.255',
    );
    expect(ifaces.find((i) => i.via === 'lan')?.broadcastIp).toBe(
      '192.168.1.255',
    );
  });

  test('DiscoveryService filters invalid/self beacons, trusts only socket IP, prefers LAN then falls back to Radmin on TTL', () => {
    let now = 1_000_000;
    const broadcasts: WsServerMessage[] = [];
    const fakeWsHub = {
      broadcastToRole(_role: string, payload: WsServerMessage) {
        broadcasts.push(payload);
      },
    } as unknown as import('../src/server/services/ws-hub.ts').WsHub;

    const svc = new DiscoveryService({
      enabled: false,
      peerTtlMs: 18_000,
      getMachineId: () => 'self-machine-0001',
      getNodeName: () => 'OwnerPC',
      getHttpPort: () => 3090,
      isPairingOpen: () => true,
      wsHub: fakeWsHub,
      nowFn: () => now,
      getInterfacesFn: () => ({
        'Radmin VPN': [
          {
            address: '26.10.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:01',
            internal: false,
            cidr: '26.10.0.1/8',
          },
        ],
        Ethernet: [
          {
            address: '192.168.1.10',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:02',
            internal: false,
            cidr: '192.168.1.10/24',
          },
        ],
      }),
    });

    // Reject bad magic, self machineId, invalid port
    expect(
      svc.handleIncomingBeacon(
        { magic: 'BAD', machineId: 'peer-1', nodeName: 'P1', httpPort: 3090 },
        '192.168.1.20',
      ),
    ).toBe(false);
    expect(
      svc.handleIncomingBeacon(
        {
          magic: DISCOVERY_MAGIC,
          machineId: 'self-machine-0001',
          nodeName: 'Self',
          httpPort: 3090,
        },
        '192.168.1.20',
      ),
    ).toBe(false);
    expect(
      svc.handleIncomingBeacon(
        {
          magic: DISCOVERY_MAGIC,
          machineId: 'peer-1',
          nodeName: 'P1',
          httpPort: 99999,
        },
        '192.168.1.20',
      ),
    ).toBe(false);

    // Payload tries to spoof ip/baseUrl, must use rinfo remoteIp instead
    expect(
      svc.handleIncomingBeacon(
        {
          magic: DISCOVERY_MAGIC,
          machineId: 'peer-machine-1',
          nodeName: 'FriendA',
          httpPort: 3090,
          pairingOpen: true,
          ip: '8.8.8.8',
          baseUrl: 'http://evil.example.com:9999',
        },
        '26.10.0.55',
      ),
    ).toBe(true);

    let peers = svc.getPeers();
    expect(peers).toHaveLength(1);
    expect(peers[0].baseUrl).toBe('http://26.10.0.55:3090');
    expect(peers[0].via).toBe('radmin');
    expect(broadcasts).toHaveLength(1);

    // Also seen over LAN -> switches primary to LAN
    now += 2_000;
    expect(
      svc.handleIncomingBeacon(
        {
          magic: DISCOVERY_MAGIC,
          machineId: 'peer-machine-1',
          nodeName: 'FriendA',
          httpPort: 3090,
          pairingOpen: true,
        },
        '192.168.1.55',
      ),
    ).toBe(true);
    peers = svc.getPeers();
    expect(peers[0].baseUrl).toBe('http://192.168.1.55:3090');
    expect(peers[0].via).toBe('lan');
    expect(broadcasts).toHaveLength(2);

    // Repeated identical LAN beacon -> no redundant WS broadcast
    now += 2_000;
    svc.handleIncomingBeacon(
      {
        magic: DISCOVERY_MAGIC,
        machineId: 'peer-machine-1',
        nodeName: 'FriendA',
        httpPort: 3090,
        pairingOpen: true,
      },
      '192.168.1.55',
    );
    expect(broadcasts).toHaveLength(2);

    // Refresh Radmin before LAN expires, then let LAN TTL expire -> falls back to Radmin
    now += 8_000;
    svc.handleIncomingBeacon(
      {
        magic: DISCOVERY_MAGIC,
        machineId: 'peer-machine-1',
        nodeName: 'FriendA',
        httpPort: 3090,
        pairingOpen: true,
      },
      '26.10.0.55',
    );
    now += 11_000; // LAN last seen at +4s -> 19s > 18s TTL; Radmin last seen at +12s -> 11s < 18s
    peers = svc.pruneAndMaybeBroadcast();
    expect(peers).toHaveLength(1);
    expect(peers[0].baseUrl).toBe('http://26.10.0.55:3090');
    expect(peers[0].via).toBe('radmin');

    // Expire Radmin too -> peer removed
    now += 20_000;
    peers = svc.pruneAndMaybeBroadcast();
    expect(peers).toHaveLength(0);
    svc.shutdown();
  });

  test('Anti-spoof auto-update IP updates baseUrl only when probe with node token returns HTTP 200', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-ipupd-'));
    cleanupDirs.push(tempDir);
    const db = new DashboardDatabase(path.join(tempDir, 'dashboard.sqlite'));
    let now = 1_000_000;
    let probeStatus = 401;
    const seenAuthHeaders: string[] = [];
    const wsEvents: WsServerMessage[] = [];

    const service = new NodeProxyService({
      db,
      nowFn: () => now,
      wsHub: {
        broadcastToRole(_role: string, msg: WsServerMessage) {
          wsEvents.push(msg);
        },
      } as unknown as import('../src/server/services/ws-hub.ts').WsHub,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seenAuthHeaders.push(headers.get('X-Node-Token') || '');
        return new Response(JSON.stringify({ statuses: [] }), {
          status: probeStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as unknown as typeof fetch,
    });

    const created = service.createRemoteNode({
      name: 'FriendNode',
      baseUrl: 'http://192.168.1.50:3090',
      tokenSecret: 'secret-token-0123456789abcdef',
    });
    db.setAppSetting(
      'remote_node_machine_map',
      JSON.stringify({ 'peer-machine-xyz': created.id }),
    );

    // 401 spoof attempt -> must NOT update baseUrl
    const spoofRes = await service.tryUpdatePairedNodeBaseUrl(
      'peer-machine-xyz',
      'http://192.168.1.99:3090',
    );
    expect(spoofRes).toBe(false);
    expect(service.listNodes()[0].baseUrl).toBe('http://192.168.1.50:3090');

    // Within 30s throttle -> skipped even if probe would return 200
    probeStatus = 200;
    now += 10_000;
    expect(
      await service.tryUpdatePairedNodeBaseUrl(
        'peer-machine-xyz',
        'http://192.168.1.88:3090',
      ),
    ).toBe(false);
    expect(seenAuthHeaders).toHaveLength(1);

    // Past 30s throttle and probe returns 200 -> updates baseUrl and broadcasts WS
    now += 25_000;
    const okRes = await service.tryUpdatePairedNodeBaseUrl(
      'peer-machine-xyz',
      'http://192.168.1.88:3090',
    );
    expect(okRes).toBe(true);
    expect(seenAuthHeaders).toHaveLength(2);
    expect(seenAuthHeaders[1]).toBe('secret-token-0123456789abcdef');
    expect(service.listNodes()[0].baseUrl).toBe('http://192.168.1.88:3090');
    expect(
      wsEvents.some(
        (e) =>
          e.type === 'nodes:updated' &&
          e.action === 'updated' &&
          e.node.baseUrl === 'http://192.168.1.88:3090',
      ),
    ).toBe(true);

    service.shutdown();
    db.close();
  });

  test('E2E One-Click Pairing (Option A): confirm code, single-use token, reverse proxy, revoke, reject, toggle, and RBAC', async () => {
    const owner = await startNode({ nodeName: 'OwnerPC', seedServer: 'Main' });
    const peer = await startNode({
      nodeName: 'FriendPC',
      seedServer: 'FriendLobby',
    });

    const ownerCookie = await loginCookie(owner.baseUrl, 'owner-pass-123');
    const peerCookie = await loginCookie(peer.baseUrl, 'owner-pass-123');

    const ownerWs = connectWs(owner.wsUrl, ownerCookie);
    const peerWs = connectWs(peer.wsUrl, peerCookie);
    await Promise.all([ownerWs.opened, peerWs.opened]);

    // Simulate UDP discovery seeing Peer on Owner
    const peerMachineId = peer.runtime.services.nodeProxyService.getOrCreateMachineId();
    owner.runtime.services.discoveryService.handleIncomingBeacon(
      {
        magic: DISCOVERY_MAGIC,
        machineId: peerMachineId,
        nodeName: 'FriendPC',
        httpPort: peer.port,
        pairingOpen: true,
      },
      '127.0.0.1',
    );

    const discRes = await fetch(`${owner.baseUrl}/api/nodes/discovered`, {
      headers: { Cookie: ownerCookie },
    });
    expect(discRes.status).toBe(200);
    const discData = (await discRes.json()) as { peers: DiscoveredPeer[] };
    expect(discData.peers).toHaveLength(1);
    expect(discData.peers[0].baseUrl).toBe(peer.baseUrl);
    expect(discData.peers[0].alreadyPaired).toBe(false);

    // Owner initiates pairing
    const initRes = await fetch(`${owner.baseUrl}/api/nodes/pair/initiate`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseUrl: peer.baseUrl,
        name: 'FriendPC',
        machineId: peerMachineId,
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { session: OutgoingPairSession };
    expect(initJson.session.status).toBe('pending');
    expect(initJson.session.confirmCode).toMatch(/^\d{4}$/);

    // Peer receives WS pair:request with matching 4-digit confirmCode
    await waitFor(
      () => peerWs.messages,
      (msgs) =>
        msgs.some(
          (m) =>
            m.type === 'pair:request' &&
            m.request.requestId === initJson.session.requestId,
        ),
    );
    const incomingRes = await fetch(`${peer.baseUrl}/api/nodes/pair/incoming`, {
      headers: { Cookie: peerCookie },
    });
    expect(incomingRes.status).toBe(200);
    const incomingJson = (await incomingRes.json()) as {
      pairingOpen: boolean;
      requests: IncomingPairRequest[];
      controllers: PairedControllerSummary[];
    };
    expect(incomingJson.pairingOpen).toBe(true);
    expect(incomingJson.requests).toHaveLength(1);
    expect(incomingJson.requests[0].confirmCode).toBe(
      initJson.session.confirmCode,
    );
    // Security: public IncomingPairRequest must never expose pollSecret
    expect(
      (incomingJson.requests[0] as unknown as Record<string, unknown>)
        .pollSecret,
    ).toBeUndefined();

    // Wrong pollSecret -> 401
    const badPollRes = await fetch(
      `${peer.baseUrl}/api/pair/status/${initJson.session.requestId}`,
      { headers: { 'X-Pair-Secret': 'wrong-secret' } },
    );
    expect(badPollRes.status).toBe(401);

    // Peer approves request
    const approveRes = await fetch(
      `${peer.baseUrl}/api/nodes/pair/incoming/${initJson.session.requestId}/approve`,
      {
        method: 'POST',
        headers: { Cookie: peerCookie },
      },
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      request: IncomingPairRequest;
      controller: PairedControllerSummary;
    };
    expect(approveJson.request.status).toBe('approved');

    // Wait for Owner background poller to complete pairing & emit WS events
    await waitFor(
      () => ownerWs.messages,
      (msgs) =>
        msgs.some(
          (m) =>
            m.type === 'pair:outgoing' &&
            m.session.sessionId === initJson.session.sessionId &&
            m.session.status === 'approved',
        ) && msgs.some((m) => m.type === 'nodes:updated'),
    );

    const nodesRes = await fetch(`${owner.baseUrl}/api/nodes`, {
      headers: { Cookie: ownerCookie },
    });
    const nodesJson = (await nodesRes.json()) as { nodes: RemoteNodeSummary[] };
    expect(nodesJson.nodes).toHaveLength(1);
    const pairedNodeId = nodesJson.nodes[0].id;

    // Owner proxies to Peer using the newly issued controller token
    const proxyRes = await fetch(
      `${owner.baseUrl}/api/servers?_node=${encodeURIComponent(pairedNodeId)}`,
      { headers: { Cookie: ownerCookie } },
    );
    expect(proxyRes.status).toBe(200);
    const proxyJson = (await proxyRes.json()) as { servers: string[] };
    expect(proxyJson.servers).toContain('FriendLobby');

    // Verify OutgoingPairSession never exposes pollSecret and PairedControllerSummary never exposes tokenHash
    const internalSession =
      owner.runtime.services.nodeProxyService.listOutgoingPairSessions();
    const matchedSession = internalSession.find((s) => s.nodeId === pairedNodeId);
    expect(matchedSession?.status).toBe('approved');
    expect(
      (matchedSession as unknown as Record<string, unknown>)?.pollSecret,
    ).toBeUndefined();
    expect(
      (approveJson.controller as unknown as Record<string, unknown>)?.tokenHash,
    ).toBeUndefined();

    // Peer revokes controller -> Owner proxy gets 401 from Peer immediately
    const revokeRes = await fetch(
      `${peer.baseUrl}/api/nodes/pair/controllers/${approveJson.controller.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: peerCookie },
      },
    );
    expect(revokeRes.status).toBe(200);

    const revokedProxyRes = await fetch(
      `${owner.baseUrl}/api/servers?_node=${encodeURIComponent(pairedNodeId)}`,
      { headers: { Cookie: ownerCookie } },
    );
    expect(revokedProxyRes.status).toBe(401);

    // Reject flow
    const rejectInit = await fetch(`${owner.baseUrl}/api/nodes/pair/initiate`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseUrl: peer.baseUrl,
        name: 'FriendPC',
        machineId: peerMachineId,
      }),
    });
    expect(rejectInit.status).toBe(200);
    const rejectSession = ((await rejectInit.json()) as {
      session: OutgoingPairSession;
    }).session;

    const rejectRes = await fetch(
      `${peer.baseUrl}/api/nodes/pair/incoming/${rejectSession.requestId}/reject`,
      { method: 'POST', headers: { Cookie: peerCookie } },
    );
    expect(rejectRes.status).toBe(200);
    await waitFor(
      () => ownerWs.messages,
      (msgs) =>
        msgs.some(
          (m) =>
            m.type === 'pair:outgoing' &&
            m.session.sessionId === rejectSession.sessionId &&
            m.session.status === 'rejected',
        ),
    );

    // Toggle pairingOpen = false -> POST /api/pair/request returns 403
    const toggleRes = await fetch(`${peer.baseUrl}/api/nodes/pair/toggle`, {
      method: 'PUT',
      headers: {
        Cookie: peerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ open: false }),
    });
    expect(toggleRes.status).toBe(200);
    const closedReqRes = await fetch(`${peer.baseUrl}/api/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requesterMachineId: 'other-owner-1',
        requesterName: 'OtherOwner',
      }),
    });
    expect(closedReqRes.status).toBe(403);

    // Re-open pairing & test RBAC: Staff admin cannot access discovery/pair management
    peer.runtime.services.db.createDashboardUser({
      username: 'staffadmin',
      passwordHash: hashPassword('staff-pass-123'),
      role: 'admin',
    });
    const staffCookie = await loginCookie(
      peer.baseUrl,
      'staff-pass-123',
      'staffadmin',
    );
    const staffDisc = await fetch(`${peer.baseUrl}/api/nodes/discovered`, {
      headers: { Cookie: staffCookie },
    });
    expect(staffDisc.status).toBe(403);
    const staffPair = await fetch(`${peer.baseUrl}/api/nodes/pair/incoming`, {
      headers: { Cookie: staffCookie },
    });
    expect(staffPair.status).toBe(403);

    // Setup guard blocks /api/pair/request with 503 while setupRequired === true
    const unconfigured = await startNode({
      nodeName: 'Unconfigured',
      setupRequired: true,
    });
    const setupGuardRes = await fetch(`${unconfigured.baseUrl}/api/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requesterMachineId: 'owner-abc',
        requesterName: 'Owner',
      }),
    });
    expect(setupGuardRes.status).toBe(503);

    ownerWs.ws.close();
    peerWs.ws.close();
  });

  test('Pair security: single-use consumed status, expiry (120s), pollSecret brute-force 429, and request rate limit 429', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-psec-'));
    cleanupDirs.push(tempDir);
    const db = new DashboardDatabase(path.join(tempDir, 'dashboard.sqlite'));
    let now = 5_000_000;
    const svc = new NodeProxyService({ db, nowFn: () => now });

    const req1 = svc.createIncomingPairRequest(
      { requesterMachineId: 'ctrl-machine-1', requesterName: 'Ctrl1' },
      '10.1.1.5',
      'PeerA',
    );
    svc.approveIncomingPairRequest(req1.requestId);

    const firstPoll = svc.pollIncomingPairStatus(
      req1.requestId,
      req1.pollSecret,
      '10.1.1.5',
    );
    expect(firstPoll.status).toBe('approved');
    if (firstPoll.status === 'approved') {
      expect(firstPoll.nodeToken.length).toBeGreaterThanOrEqual(32);
    }

    // Second poll must return consumed and never return token again
    const secondPoll = svc.pollIncomingPairStatus(
      req1.requestId,
      req1.pollSecret,
      '10.1.1.5',
    );
    expect(secondPoll).toEqual({ status: 'consumed' });
    expect(
      (secondPoll as unknown as Record<string, unknown>).nodeToken,
    ).toBeUndefined();

    // Expiry check (> 120s)
    const req2 = svc.createIncomingPairRequest(
      { requesterMachineId: 'ctrl-machine-2', requesterName: 'Ctrl2' },
      '10.1.1.6',
      'PeerA',
    );
    expect(svc.listIncomingPairRequests()).toHaveLength(1);
    now += 121_000;
    expect(svc.listIncomingPairRequests()).toHaveLength(0);
    expect(
      svc.pollIncomingPairStatus(req2.requestId, req2.pollSecret, '10.1.1.6'),
    ).toEqual({ status: 'expired' });

    // PollSecret brute-force rate limit (10 bad guesses -> 429 on 11th)
    const req3 = svc.createIncomingPairRequest(
      { requesterMachineId: 'ctrl-machine-3', requesterName: 'Ctrl3' },
      '10.1.1.7',
      'PeerA',
    );
    for (let i = 0; i < 10; i++) {
      expect(() =>
        svc.pollIncomingPairStatus(req3.requestId, 'bad-secret', '10.9.9.9'),
      ).toThrow();
    }
    try {
      svc.pollIncomingPairStatus(req3.requestId, req3.pollSecret, '10.9.9.9');
      throw new Error('Expected 429');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(429);
    }

    // Incoming pair request rate limit per IP (max 10 in 5 min -> 11th throws 429)
    const spamIp = '10.8.8.8';
    for (let i = 0; i < 10; i++) {
      const r = svc.createIncomingPairRequest(
        { requesterMachineId: `spam-ctrl-${i}`, requesterName: `Spam${i}` },
        spamIp,
        'PeerA',
      );
      if (i < 5) {
        svc.rejectIncomingPairRequest(r.requestId);
      }
      // Note: if pending hits 5 it rejects with 429 too, so reject after creating
      if (i >= 5) {
        svc.rejectIncomingPairRequest(r.requestId);
      }
    }
    try {
      svc.createIncomingPairRequest(
        { requesterMachineId: 'spam-ctrl-11', requesterName: 'Spam11' },
        spamIp,
        'PeerA',
      );
      throw new Error('Expected 429');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(429);
    }

    svc.shutdown();
    db.close();
  });
});
