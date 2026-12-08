import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import type { ChatMessageEntry, DashboardPermissions } from '../src/shared/types.ts';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import {
  hashPassword,
  verifyPasswordHash,
} from '../src/server/middleware/auth.ts';
import {
  ChatService,
  parseMinecraftChatLine,
} from '../src/server/services/chat-service.ts';
import { PlayerStatsService } from '../src/server/services/player-stats-service.ts';
import type { ProcessManager } from '../src/server/services/process-manager.ts';
import type { RconService } from '../src/server/services/rcon-service.ts';
import type { WsClientData, WsHub } from '../src/server/services/ws-hub.ts';

describe('Wave 3 (#4 Player Stats & Live Chat, #6 Multi-User Staff Roles & RBAC)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function makeTempWorkspace() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-wave3-'));
    const serversDir = path.join(root, 'servers');
    const dataDir = path.join(root, 'data');
    await fsp.mkdir(serversDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    cleanups.push(() =>
      fsp.rm(root, { recursive: true, force: true }).catch(() => {}),
    );
    return { root, serversDir, dataDir };
  }

  test('PlayerStatsService parses 1.17+ and legacy stats offline, maps UUIDs, and sorts leaderboard', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'StatsSrv');
    const statsDir = path.join(srvDir, 'survival_world', 'stats');
    await fsp.mkdir(statsDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'level-name=survival_world\n',
    );

    const uuidAlex = '11111111-1111-4111-8111-111111111111';
    const uuidSteve = '22222222-2222-4222-8222-222222222222';
    await fsp.writeFile(
      path.join(srvDir, 'usercache.json'),
      JSON.stringify([
        { uuid: uuidAlex, name: 'Alex' },
        { uuid: uuidSteve, name: 'Steve' },
      ]),
    );

    // Modern 1.21+ stats (play_time + multiple movement keys + 6 mined items)
    await fsp.writeFile(
      path.join(statsDir, `${uuidAlex}.json`),
      JSON.stringify({
        stats: {
          'minecraft:custom': {
            'minecraft:play_time': 72000, // 60 mins
            'minecraft:deaths': 2,
            'minecraft:mob_kills': 15,
            'minecraft:player_kills': 3,
            'minecraft:walk_one_cm': 150_000, // 1.5 km
            'minecraft:fly_one_cm': 100_000, // 1.0 km
          },
          'minecraft:mined': {
            'minecraft:stone': 300,
            'minecraft:deepslate': 120,
            'minecraft:diamond_ore': 14,
            'minecraft:iron_ore': 40,
            'minecraft:oak_log': 25,
            'minecraft:dirt': 5,
          },
          'minecraft:crafted': {
            'minecraft:torch': 64,
            'minecraft:diamond_pickaxe': 2,
          },
          'minecraft:killed': {
            'minecraft:zombie': 10,
            'minecraft:skeleton': 5,
          },
        },
      }),
    );

    // Legacy 1.13–1.16 play_one_minute
    await fsp.writeFile(
      path.join(statsDir, `${uuidSteve}.json`),
      JSON.stringify({
        stats: {
          'minecraft:custom': {
            'minecraft:play_one_minute': 144000, // 120 mins
            'minecraft:deaths': 8,
            'minecraft:mob_kills': 50,
            'minecraft:sprint_one_cm': 500_000, // 5.0 km
          },
          'minecraft:mined': {
            'minecraft:netherrack': 900,
          },
        },
      }),
    );

    const serverPaths = new ServerPaths(serversDir);
    const service = new PlayerStatsService({
      serverPaths,
      rconService: {
        async getOnlinePlayersInfo() {
          throw new Error('Offline');
        },
      } as unknown as RconService,
    });

    const byTime = await service.getStats('StatsSrv', 'playTime');
    expect(byTime.worldName).toBe('survival_world');
    expect(byTime.players.length).toBe(2);
    expect(byTime.players[0].name).toBe('Steve');
    expect(byTime.players[0].playTimeMinutes).toBe(120);
    expect(byTime.players[0].distanceKm).toBe(5);
    expect(byTime.players[1].name).toBe('Alex');
    expect(byTime.players[1].playTimeMinutes).toBe(60);
    expect(byTime.players[1].distanceKm).toBe(2.5);
    expect(byTime.players[1].blocksMined).toBe(504);
    expect(byTime.players[1].itemsCrafted).toBe(66);
    expect(byTime.players[1].topMined.length).toBe(5);
    expect(byTime.players[1].topMined[0]).toEqual({
      id: 'minecraft:stone',
      count: 300,
    });

    const byKills = await service.getStats('StatsSrv', 'kills');
    expect(byKills.players[0].name).toBe('Steve');
    const byDeaths = await service.getStats('StatsSrv', 'deaths');
    expect(byDeaths.players[0].name).toBe('Steve');
    const byMined = await service.getStats('StatsSrv', 'blocksMined');
    expect(byMined.players[0].name).toBe('Steve');
  });

  test('ChatService parses Minecraft console lines, seeds latest.log history, caps 300 entries, and sends sanitized tellraw/say', async () => {
    const { serversDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'ChatSrv');
    await fsp.mkdir(path.join(srvDir, 'logs'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'logs', 'latest.log'),
      [
        '[12:00:01] [Server thread/INFO]: Starting minecraft server version 1.21.4',
        '[12:00:10] [Server thread/INFO]: Alex[/127.0.0.1:50001] joined the game',
        '[12:00:15] [Server thread/INFO]: [Not Secure] <Alex> hello world',
        '[12:00:20] [Server thread/INFO]: [Server] Maintenance in 5 minutes',
        '[12:00:25] [Server thread/INFO]: Alex has made the advancement [Diamonds!]',
        '[12:00:30] [Server thread/INFO]: Alex was slain by Zombie',
        '[12:00:35] [Server thread/INFO]: Alex left the game',
        '[12:00:40] [RCON Listener #1/INFO]: RCON Client /127.0.0.1 started',
      ].join('\n'),
    );

    expect(parseMinecraftChatLine('[12:00:15] [Server thread/INFO]: <Steve> hi')).toMatchObject({
      kind: 'player',
      sender: 'Steve',
      message: 'hi',
    });
    expect(parseMinecraftChatLine('[12:00:15] [Server thread/INFO]: Unknown chunk packet')).toBeNull();

    const sentCmds: string[] = [];
    const broadcasts: Array<{ serverName: string; entry: ChatMessageEntry }> = [];
    let simulateUnknownTellraw = false;

    const chatService = new ChatService({
      serverPaths: new ServerPaths(serversDir),
      processManager: {
        async getStatus() {
          return { isRunning: true, state: 'online' };
        },
        async sendCommand(_srv: string, cmd: string) {
          sentCmds.push(cmd);
          if (simulateUnknownTellraw && cmd.startsWith('tellraw ')) {
            return { via: 'rcon', response: 'Unknown or incomplete command' };
          }
          return { via: 'rcon', response: '' };
        },
      } as unknown as ProcessManager,
      wsHub: {
        broadcastToServer(serverName: string, payload: unknown) {
          const typed = payload as { type: string; serverName: string; entry: ChatMessageEntry };
          if (typed.type === 'chat:message') {
            broadcasts.push({ serverName, entry: typed.entry });
          }
        },
      } as unknown as WsHub,
    });

    const hist = await chatService.getMessages('ChatSrv');
    expect(hist.map((m) => m.kind)).toEqual([
      'join',
      'player',
      'server',
      'advancement',
      'death',
      'leave',
    ]);

    // Sanitization: strip \r\n\0 and cap at 240 chars
    const longMsg = `${'A'.repeat(260)}\r\n/stop`;
    const sendRes = await chatService.sendChat('ChatSrv', 'mod_alex', longMsg);
    expect(sendRes.method).toBe('tellraw');
    expect(sendRes.entry.sender).toBe('Web:mod_alex');
    expect(sendRes.entry.message.length).toBe(240);
    expect(/[\r\n\0]/.test(sendRes.entry.message)).toBe(false);
    expect(sentCmds[0].startsWith('tellraw @a ')).toBe(true);
    expect(broadcasts.length).toBe(1);

    // Say fallback when server rejects tellraw
    simulateUnknownTellraw = true;
    const fallbackRes = await chatService.sendChat('ChatSrv', 'owner', 'สวัสดีทุกคน');
    expect(fallbackRes.method).toBe('say');
    expect(sentCmds.some((c) => c === 'say [Web:owner] สวัสดีทุกคน')).toBe(true);

    // Ring buffer cap at 300
    for (let i = 0; i < 320; i++) {
      chatService.ingestConsoleLine(
        'ChatSrv',
        `[12:01:00] [Server thread/INFO]: <Bot> msg-${i}`,
      );
    }
    const afterCap = await chatService.getMessages('ChatSrv', 300);
    expect(afterCap.length).toBe(300);
    expect(afterCap[afterCap.length - 1].message).toBe('msg-319');
  });

  test('scrypt password hashing verifies correctly and uses random salt', () => {
    const hashA = hashPassword('MyStrongPass#1');
    const hashB = hashPassword('MyStrongPass#1');
    expect(hashA.startsWith('scrypt:')).toBe(true);
    expect(hashA).not.toBe(hashB);
    expect(verifyPasswordHash('MyStrongPass#1', hashA)).toBe(true);
    expect(verifyPasswordHash('wrong-pass', hashA)).toBe(false);
  });

  test('HTTP RBAC matrix, backward-compatible Owner login, Staff CRUD, 403 enforcement, and immediate session revocation', async () => {
    const { root, serversDir, dataDir } = await makeTempWorkspace();
    const srvDir = path.join(serversDir, 'RoleTestSrv');
    await fsp.mkdir(path.join(srvDir, 'world', 'stats'), { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'level-name=world\ngamemode=survival\nenable-rcon=true\nrcon.port=25575\nrcon.password=pw\n',
    );
    await fsp.writeFile(
      path.join(srvDir, 'world', 'stats', '33333333-3333-4333-8333-333333333333.json'),
      JSON.stringify({
        stats: {
          'minecraft:custom': { 'minecraft:play_time': 2400 },
          'minecraft:mined': { 'minecraft:oak_log': 12 },
        },
      }),
    );

    const config: DashboardConfig = {
      port: 0,
      host: '127.0.0.1',
      password: 'owner-env-secret',
      serversPath: serversDir,
      dataDir,
      distDir: path.join(root, 'empty-dist'),
      discordWebhookUrl: '',
      publicHost: 'localhost',
      allowedOrigins: [],
      maxUploadMb: 50,
      maxUploadBytes: 50 * 1024 * 1024,
    };

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      runtime.shutdown();
      server.stop(true);
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    async function login(body: { username?: string; password: string }) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
      const json = (await res.json()) as {
        success: boolean;
        user?: { username: string; role: string };
        permissions?: DashboardPermissions;
        error?: string;
      };
      return { status: res.status, cookie, json };
    }

    // 1. Backward-compatible Owner login without username
    const ownerLogin = await login({ password: 'owner-env-secret' });
    expect(ownerLogin.status).toBe(200);
    expect(ownerLogin.json.user).toEqual({ username: 'owner', role: 'owner' });
    expect(ownerLogin.json.permissions?.canManageUsers).toBe(true);
    const ownerHeaders = {
      'Content-Type': 'application/json',
      Cookie: ownerLogin.cookie,
    };

    // 2. Owner creates admin, moderator, and viewer accounts (rejects 'owner' username/role)
    const badOwnerCreate = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'owner',
        role: 'admin',
        password: 'password123',
      }),
    });
    expect(badOwnerCreate.status).toBe(400);

    const modCreateRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'mod01',
        role: 'moderator',
        password: 'modpass123',
      }),
    });
    expect(modCreateRes.status).toBe(201);
    const modCreateJson = (await modCreateRes.json()) as {
      user: { id: number; username: string; role: string };
    };
    const modId = modCreateJson.user.id;
    expect(JSON.stringify(modCreateJson)).not.toContain('passwordHash');
    expect(JSON.stringify(modCreateJson)).not.toContain('scrypt:');

    const viewCreateRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'viewer01',
        role: 'viewer',
        password: 'viewpass123',
      }),
    });
    expect(viewCreateRes.status).toBe(201);

    // 3. Moderator & Viewer login
    const modLogin = await login({ username: 'mod01', password: 'modpass123' });
    expect(modLogin.status).toBe(200);
    expect(modLogin.json.user).toEqual({ username: 'mod01', role: 'moderator' });
    expect(modLogin.json.permissions?.canForceKill).toBe(false);
    expect(modLogin.json.permissions?.canModeratePlayers).toBe(true);
    const modHeaders = {
      'Content-Type': 'application/json',
      Cookie: modLogin.cookie,
    };

    const viewLogin = await login({ username: 'viewer01', password: 'viewpass123' });
    expect(viewLogin.status).toBe(200);
    expect(viewLogin.json.user).toEqual({ username: 'viewer01', role: 'viewer' });
    expect(viewLogin.json.permissions?.canSendChat).toBe(false);
    const viewHeaders = {
      'Content-Type': 'application/json',
      Cookie: viewLogin.cookie,
    };

    // 4. Viewer can read GET endpoints + stats + chat + read-only POST, but gets 403 on mutations
    const viewerStatsRes = await fetch(
      `${baseUrl}/api/servers/RoleTestSrv/players/stats?sort=blocksMined`,
      { headers: viewHeaders },
    );
    expect(viewerStatsRes.status).toBe(200);
    const viewerStatsJson = (await viewerStatsRes.json()) as {
      players: Array<{ blocksMined: number }>;
    };
    expect(viewerStatsJson.players[0].blocksMined).toBe(12);

    const viewerStatusRes = await fetch(`${baseUrl}/api/status`, {
      method: 'POST',
      headers: viewHeaders,
      body: JSON.stringify({ serverName: 'RoleTestSrv' }),
    });
    expect(viewerStatusRes.status).toBe(200);

    for (const [url, body] of [
      [`${baseUrl}/api/control`, { serverName: 'RoleTestSrv', action: 'start' }],
      [`${baseUrl}/api/command`, { serverName: 'RoleTestSrv', command: 'say hi' }],
      [`${baseUrl}/api/servers/RoleTestSrv/chat`, { message: 'hi' }],
      [`${baseUrl}/api/servers/RoleTestSrv/players/action`, { action: 'op', playerName: 'Alex' }],
      [`${baseUrl}/api/files/write`, { serverName: 'RoleTestSrv', filePath: 'a.txt', content: 'x' }],
    ] as const) {
      const r = await fetch(url, {
        method: 'POST',
        headers: viewHeaders,
        body: JSON.stringify(body),
      });
      expect(r.status).toBe(403);
    }

    const viewerUsersRes = await fetch(`${baseUrl}/api/users`, { headers: viewHeaders });
    expect(viewerUsersRes.status).toBe(403);

    // 5. Moderator gets 403 on force-kill, staff management, files write, server delete/rename, properties, backup delete
    for (const [method, url, body] of [
      ['GET', `${baseUrl}/api/users`, undefined],
      ['POST', `${baseUrl}/api/control`, { serverName: 'RoleTestSrv', action: 'force-kill' }],
      ['POST', `${baseUrl}/api/servers/delete`, { serverName: 'RoleTestSrv' }],
      ['POST', `${baseUrl}/api/servers/rename`, { oldName: 'RoleTestSrv', newName: 'HackSrv' }],
      ['POST', `${baseUrl}/api/files/write`, { serverName: 'RoleTestSrv', filePath: 'a.txt', content: 'x' }],
      ['POST', `${baseUrl}/api/backups/delete`, { serverName: 'RoleTestSrv', fileName: 'b.zip' }],
      ['POST', `${baseUrl}/api/servers/RoleTestSrv/properties`, { updates: { pvp: 'false' } }],
    ] as const) {
      const r = await fetch(url, {
        method,
        headers: modHeaders,
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(r.status).toBe(403);
    }

    // Moderator IS allowed chat endpoint (passes RBAC, returns 400 offline instead of 403)
    const modChatOffline = await fetch(
      `${baseUrl}/api/servers/RoleTestSrv/chat`,
      {
        method: 'POST',
        headers: modHeaders,
        body: JSON.stringify({ message: 'Hello team' }),
      },
    );
    expect(modChatOffline.status).toBe(400);

    // 6. Immediate Session Revocation on disable
    const modSessionBefore = await fetch(`${baseUrl}/api/auth/session`, {
      headers: modHeaders,
    });
    expect(modSessionBefore.status).toBe(200);

    const disableRes = await fetch(`${baseUrl}/api/users/${modId}`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableRes.status).toBe(200);
    const disableJson = (await disableRes.json()) as { revokedSessions: number };
    expect(disableJson.revokedSessions).toBe(1);

    const modSessionAfter = await fetch(`${baseUrl}/api/auth/session`, {
      headers: modHeaders,
    });
    expect(modSessionAfter.status).toBe(401);

    // Disabled user cannot log back in
    const modReLogin = await login({ username: 'mod01', password: 'modpass123' });
    expect(modReLogin.status).toBe(401);
  });
});
