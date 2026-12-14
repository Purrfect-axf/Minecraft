import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import {
  buildMergedItemSpec,
  buildNewItemSpec,
  detectMcVersionBucket,
  extractItemTraits,
  readPlayerDatInventory,
  slotToMcSlotName,
} from '../src/server/lib/mc-inventory.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { PlayerService } from '../src/server/services/player-service.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import { RconService } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

class NbtWriter {
  private readonly chunks: Buffer[] = [];
  u8(v: number) {
    const b = Buffer.alloc(1);
    b.writeUInt8(v);
    this.chunks.push(b);
  }
  i8(v: number) {
    const b = Buffer.alloc(1);
    b.writeInt8(v);
    this.chunks.push(b);
  }
  i32(v: number) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    this.chunks.push(b);
  }
  f32(v: number) {
    const b = Buffer.alloc(4);
    b.writeFloatBE(v);
    this.chunks.push(b);
  }
  f64(v: number) {
    const b = Buffer.alloc(8);
    b.writeDoubleBE(v);
    this.chunks.push(b);
  }
  str(s: string) {
    const raw = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(raw.length);
    this.chunks.push(len, raw);
  }
  namedTagHeader(type: number, name: string) {
    this.u8(type);
    this.str(name);
  }
  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function buildDatWithEnderChestAndVitals(): Buffer {
  const w = new NbtWriter();
  w.namedTagHeader(10, '');

  w.namedTagHeader(5, 'Health');
  w.f32(18.5);
  w.namedTagHeader(3, 'foodLevel');
  w.i32(17);
  w.namedTagHeader(3, 'XpLevel');
  w.i32(42);
  w.namedTagHeader(8, 'Dimension');
  w.str('minecraft:the_nether');

  // Pos: TAG_List of Double (3)
  w.namedTagHeader(9, 'Pos');
  w.u8(6);
  w.i32(3);
  w.f64(120.5);
  w.f64(65.0);
  w.f64(-88.25);

  // Inventory: 1 item
  w.namedTagHeader(9, 'Inventory');
  w.u8(10);
  w.i32(1);
  w.namedTagHeader(1, 'Slot');
  w.i8(0);
  w.namedTagHeader(8, 'id');
  w.str('minecraft:emerald');
  w.namedTagHeader(3, 'count');
  w.i32(16);
  w.u8(0);

  // EnderItems: 1 item with unbreakable + enchantments
  w.namedTagHeader(9, 'EnderItems');
  w.u8(10);
  w.i32(1);
  w.namedTagHeader(1, 'Slot');
  w.i8(4);
  w.namedTagHeader(8, 'id');
  w.str('minecraft:elytra');
  w.namedTagHeader(3, 'count');
  w.i32(1);
  w.namedTagHeader(10, 'components');
  w.namedTagHeader(10, 'minecraft:enchantments');
  w.namedTagHeader(3, 'minecraft:mending');
  w.i32(1);
  w.u8(0);
  w.namedTagHeader(10, 'minecraft:unbreakable');
  w.u8(0);
  w.u8(0);
  w.u8(0);

  w.u8(0);
  return zlib.gzipSync(w.build());
}

describe('Inventory Pro System Phase A2 (Backend Engine + Routes + Snapshots)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  async function makeTempDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-invpro-'));
    cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
    return dir;
  }

  test('mc-inventory supports enderchest slots, version buckets, lore/unbreakable traits, version-aware merge/repair, and injection rejection', () => {
    expect(slotToMcSlotName(0, 'enderchest')).toBe('enderchest.0');
    expect(slotToMcSlotName(26, 'enderchest')).toBe('enderchest.26');
    expect(slotToMcSlotName(27, 'enderchest')).toBeNull();
    expect(slotToMcSlotName(-1, 'enderchest')).toBeNull();

    expect(detectMcVersionBucket('26.2')).toBe('modern_1_21_5');
    expect(detectMcVersionBucket('1.21.5')).toBe('modern_1_21_5');
    expect(detectMcVersionBucket('1.21.1')).toBe('mid_1_20_5');
    expect(detectMcVersionBucket('1.20.6')).toBe('mid_1_20_5');
    expect(detectMcVersionBucket('1.20.4')).toBe('legacy_1_20_4');
    expect(detectMcVersionBucket('1.19.4')).toBe('legacy_1_20_4');

    const traits = extractItemTraits({
      components: {
        'minecraft:enchantments': { 'minecraft:mending': 1 },
        'minecraft:lore': ['{"text":"Line 1"}', 'Line 2'],
        'minecraft:unbreakable': {},
      },
    });
    expect(traits.lore).toEqual(['Line 1', 'Line 2']);
    expect(traits.unbreakable).toBe(true);
    expect(traits.traitsSummary).toContain('Mending');
    expect(traits.traitsSummary).toContain('Unbreakable');

    // Modern repair keeps lore & custom_name while stripping damage
    const repaired = buildMergedItemSpec({
      itemId: 'minecraft:diamond_pickaxe',
      rawComponentsCompound:
        '{"minecraft:enchantments":{"minecraft:efficiency":5},"minecraft:lore":["Mine Fast"],"minecraft:damage":87}',
      edits: { repair: true },
      bucket: 'modern_1_21_5',
    });
    expect(repaired).toBe(
      'minecraft:diamond_pickaxe[minecraft:enchantments={"minecraft:efficiency":5},minecraft:lore=["Mine Fast"]]',
    );

    // Mid 1.20.5-1.21.4 edit format
    const midEdit = buildNewItemSpec({
      itemId: 'diamond_sword',
      enchantments: [{ id: 'sharpness', level: 5 }],
      customName: 'Boss "Bane"',
      customNameColor: 'gold',
      unbreakable: true,
      bucket: 'mid_1_20_5',
    });
    expect(midEdit).toContain('minecraft:enchantments={levels:{"minecraft:sharpness":5}}');
    expect(midEdit).toContain('minecraft:unbreakable={}');
    expect(midEdit).toContain('Boss');

    // Legacy <= 1.20.4 NBT repair + edit
    const legacyRepaired = buildMergedItemSpec({
      itemId: 'minecraft:diamond_sword',
      rawLegacyTagCompound:
        '{Enchantments:[{id:"minecraft:sharpness",lvl:5s}],Damage:15,CustomTag:1b}',
      edits: { repair: true, unbreakable: true },
      bucket: 'legacy_1_20_4',
    });
    expect(legacyRepaired).toContain('CustomTag:1b');
    expect(legacyRepaired).toContain('Damage:0');
    expect(legacyRepaired).toContain('Unbreakable:1b');

    // Strict command injection rejection
    expect(() =>
      buildNewItemSpec({ itemId: 'diamond; op Steve' }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        enchantments: [{ id: 'sharpness\nop Steve', level: 5 }],
      }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        enchantments: [{ id: 'sharpness', level: 256 }],
      }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        enchantments: [{ id: 'sharpness', level: 0 }],
      }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        customName: 'Bad\n/op Steve',
      }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        customName: 'A'.repeat(81),
      }),
    ).toThrow();
    expect(() =>
      buildNewItemSpec({
        itemId: 'minecraft:diamond_sword',
        customName: 'Hero',
        customNameColor: 'rainbow;op',
      }),
    ).toThrow();
  });

  test('reads EnderItems & Vitals from both RCON (including truncated fallback) and offline .dat NBT', async () => {
    const tempRoot = await makeTempDir();
    const serverName = 'EnderVitals';
    const srvDir = path.join(tempRoot, serverName);
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    await fsp.mkdir(path.join(srvDir, 'world', 'players', 'data'), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'enable-rcon=true\nrcon.port=25575\nrcon.password=pw\nlevel-name=world\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'usercache.json'),
      JSON.stringify([{ uuid, name: 'Steve' }]),
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, 'world', 'players', 'data', `${uuid}.dat`),
      buildDatWithEnderChestAndVitals(),
    );

    let onlineMode = true;
    const fakeRcon: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            if (!onlineMode) return 'No entity was found';
            if (cmd === 'data get entity Steve Inventory') {
              return 'Steve has the following entity data: [{Slot: 0b, id: "minecraft:diamond_sword", count: 1}]';
            }
            if (cmd === 'data get entity Steve EnderItems') {
              return 'Steve has the following entity data: [{Slot: 2b, id: "minecraft:shulker_box"...';
            }
            if (cmd === 'data get entity Steve EnderItems[0]') {
              return 'Steve has the following entity data: {Slot: 2b, id: "minecraft:shulker_box", components: ...';
            }
            if (cmd === 'data get entity Steve EnderItems[0].Slot') {
              return 'Steve has the following entity data: 2b';
            }
            if (cmd === 'data get entity Steve EnderItems[0].id') {
              return 'Steve has the following entity data: "minecraft:shulker_box"';
            }
            if (cmd === 'data get entity Steve EnderItems[0].count') {
              return 'Steve has the following entity data: 1';
            }
            if (cmd === 'data get entity Steve Health') return 'Steve has the following entity data: 16.5f';
            if (cmd === 'data get entity Steve foodLevel') return 'Steve has the following entity data: 19';
            if (cmd === 'data get entity Steve XpLevel') return 'Steve has the following entity data: 33';
            if (cmd === 'data get entity Steve Dimension') return 'Steve has the following entity data: "minecraft:overworld"';
            if (cmd === 'data get entity Steve Pos') return 'Steve has the following entity data: [10.4d, 72.0d, -55.8d]';
            return 'Found no elements matching path';
          },
          async end() {},
        };
      },
    };

    const serverPaths = new ServerPaths(tempRoot);
    const rconService = new RconService({ serverPaths, rconClass: fakeRcon, idleTimeoutMs: 5000 });
    const playerService = new PlayerService({ serverPaths, rconService });

    const online = await playerService.readOnlineInventory(serverName, 'Steve');
    expect(online.source).toBe('rcon');
    expect(online.enderItems).toEqual([
      {
        slot: 2,
        container: 'enderchest',
        id: 'minecraft:shulker_box',
        count: 1,
      },
    ]);
    expect(online.vitals).toEqual({
      health: 16.5,
      maxHealth: 20,
      foodLevel: 19,
      xpLevel: 33,
      dimension: 'minecraft:overworld',
      pos: { x: 10.4, y: 72, z: -55.8 },
    });

    onlineMode = false;
    const offline = await playerService.readOnlineInventory(serverName, 'Steve');
    expect(offline.source).toBe('playerdata');
    expect(offline.enderItems[0]).toMatchObject({
      slot: 4,
      container: 'enderchest',
      id: 'minecraft:elytra',
      enchanted: true,
      unbreakable: true,
    });
    expect(offline.vitals).toEqual({
      health: 18.5,
      maxHealth: 20,
      foodLevel: 17,
      xpLevel: 42,
      dimension: 'minecraft:the_nether',
      pos: { x: 120.5, y: 65, z: -88.2 },
    });

    // Also test readPlayerDatInventory directly
    const directDat = await readPlayerDatInventory(srvDir, uuid, 'world');
    expect(directDat.enderItems).toHaveLength(1);
    expect(directDat.vitals.xpLevel).toBe(42);

    await rconService.closeAll();
  });

  test('PlayerService slot-action, bulk-action, auto-fallback edit, atomic transfer, and backend-only paste work cleanly', async () => {
    const tempRoot = await makeTempDir();
    const serverName = 'ProActions';
    const srvDir = path.join(tempRoot, serverName);
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'enable-rcon=true\nrcon.port=25575\nrcon.password=pw\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'paper', gameVersion: '1.21.4' }),
      'utf8',
    );

    const cmds: string[] = [];
    let targetOnline = false;
    let simulateComponentFallback = true;

    const fakeRcon: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            cmds.push(cmd);

            if (cmd.startsWith('give Alex ')) {
              return targetOnline ? 'Gave item to Alex' : 'No player was found';
            }

            if (cmd === 'data get entity Steve Inventory') {
              return (
                'Steve has the following entity data: [' +
                '{Slot: 0b, id: "minecraft:diamond_pickaxe", count: 1, components: {"minecraft:enchantments":{"levels":{"minecraft:efficiency":4}},"minecraft:lore":["OldLore"],"minecraft:damage":50}},' +
                '{Slot: 9b, id: "minecraft:golden_apple", count: 8}' +
                ']'
              );
            }
            if (cmd === 'data get entity Steve EnderItems') {
              return 'Steve has the following entity data: [{Slot: 3b, id: "minecraft:ender_pearl", count: 16}]';
            }

            // Simulate primary 1.21.4 edit syntax needing fallback when unquoted/modern format rejected
            if (
              simulateComponentFallback &&
              cmd.includes('minecraft:enchantments={levels:') &&
              cmd.includes('hero_blade')
            ) {
              simulateComponentFallback = false;
              return 'Expected closing brace';
            }

            if (
              cmd.startsWith('item replace entity ') ||
              cmd.startsWith('give Steve ') ||
              cmd.startsWith('clear ') ||
              cmd.startsWith('effect give ') ||
              cmd.startsWith('xp set ')
            ) {
              return 'Success';
            }

            return 'Found no elements matching path';
          },
          async end() {},
        };
      },
    };

    const serverPaths = new ServerPaths(tempRoot);
    const db = new DashboardDatabase(path.join(tempRoot, 'db.sqlite'));
    const rconService = new RconService({ serverPaths, rconClass: fakeRcon, idleTimeoutMs: 5000 });
    const playerService = new PlayerService({ serverPaths, rconService, db });

    // inspectSlot returns full InventorySlotInspection + /give
    const insp = await playerService.inspectSlot(serverName, 'Steve', 'inventory', 0);
    expect(insp.id).toBe('minecraft:diamond_pickaxe');
    expect(insp.damage).toBe(50);
    expect(insp.lore).toEqual(['OldLore']);
    expect(insp.giveCommand).toContain('/give Steve minecraft:diamond_pickaxe[');

    // 1. Transfer atomic check: target offline -> throws AND does NOT clear Steve hotbar.0
    await expect(
      playerService.performSlotAction(serverName, {
        action: 'transfer',
        playerName: 'Steve',
        container: 'inventory',
        slot: 0,
        expectedItemId: 'minecraft:diamond_pickaxe',
        targetPlayer: 'Alex',
      }),
    ).rejects.toThrow('ออฟไลน์');
    expect(
      cmds.some((c) => c.startsWith('item replace entity Steve hotbar.0')),
    ).toBe(false);

    // Transfer succeeds once Alex is online -> give Alex first, then replace Steve hotbar.0 with air
    targetOnline = true;
    await playerService.performSlotAction(serverName, {
      action: 'transfer',
      playerName: 'Steve',
      container: 'inventory',
      slot: 0,
      expectedItemId: 'minecraft:diamond_pickaxe',
      targetPlayer: 'Alex',
    });
    const alexGiveIdx = cmds.findIndex((c) => c.startsWith('give Alex minecraft:diamond_pickaxe'));
    const steveRemoveIdx = cmds.findIndex(
      (c) => c === 'item replace entity Steve hotbar.0 with minecraft:air',
    );
    expect(alexGiveIdx).toBeGreaterThan(-1);
    expect(steveRemoveIdx).toBeGreaterThan(alexGiveIdx);

    // 2. Repair preserves enchantments & lore while stripping damage
    await playerService.performSlotAction(serverName, {
      action: 'repair',
      playerName: 'Steve',
      container: 'inventory',
      slot: 0,
      expectedItemId: 'minecraft:diamond_pickaxe',
    });
    const repairCmd = cmds.find((c) => c.includes('minecraft:lore=["OldLore"]') && !c.includes('damage'));
    expect(repairCmd).toBeTruthy();

    // 3. Set-count & Duplicate & Delete
    await playerService.performSlotAction(serverName, {
      action: 'set-count',
      playerName: 'Steve',
      container: 'inventory',
      slot: 9,
      expectedItemId: 'minecraft:golden_apple',
      count: 32,
    });
    expect(cmds).toContain(
      'item replace entity Steve inventory.0 with minecraft:golden_apple 32',
    );

    await playerService.performSlotAction(serverName, {
      action: 'duplicate',
      playerName: 'Steve',
      container: 'inventory',
      slot: 0,
      expectedItemId: 'minecraft:diamond_pickaxe',
      count: 2,
    });
    expect(
      cmds.some((c) => c.startsWith('give Steve minecraft:diamond_pickaxe[') && c.endsWith(' 2')),
    ).toBe(true);

    await playerService.performSlotAction(serverName, {
      action: 'delete',
      playerName: 'Steve',
      container: 'enderchest',
      slot: 3,
      expectedItemId: 'minecraft:ender_pearl',
    });
    expect(cmds).toContain(
      'item replace entity Steve enderchest.3 with minecraft:air',
    );

    // 4. Cross-container swap move (inventory slot 9 <-> enderchest slot 3)
    await playerService.performSlotAction(serverName, {
      action: 'move',
      playerName: 'Steve',
      fromContainer: 'inventory',
      fromSlot: 9,
      toContainer: 'enderchest',
      toSlot: 3,
    });
    expect(cmds).toContain(
      'item replace entity Steve enderchest.3 with minecraft:golden_apple 8',
    );
    expect(cmds).toContain(
      'item replace entity Steve inventory.0 with minecraft:ender_pearl 16',
    );

    // 5. Edit with auto-fallback 1 retry + preserving OldLore
    await playerService.performSlotAction(serverName, {
      action: 'edit',
      playerName: 'Steve',
      container: 'inventory',
      slot: 0,
      expectedItemId: 'minecraft:diamond_pickaxe',
      enchantments: [{ id: 'minecraft:unbreaking', level: 3 }],
      customName: 'hero_blade',
      customNameColor: 'aqua',
      unbreakable: true,
      repair: true,
    });
    const editRetries = cmds.filter((c) => c.includes('hero_blade'));
    expect(editRetries.length).toBe(2); // primary failed -> 1 auto fallback retry succeeded
    expect(editRetries[1]).toContain('minecraft:lore=["OldLore"]');
    expect(editRetries[1]).not.toContain('minecraft:damage');

    // 6. Place in slot & Place via /give
    await playerService.performSlotAction(serverName, {
      action: 'place',
      playerName: 'Steve',
      container: 'enderchest',
      slot: 10,
      itemId: 'minecraft:totem_of_undying',
      count: 1,
      unbreakable: true,
    });
    expect(
      cmds.some((c) =>
        c.startsWith('item replace entity Steve enderchest.10 with minecraft:totem_of_undying['),
      ),
    ).toBe(true);

    await playerService.performSlotAction(serverName, {
      action: 'place',
      playerName: 'Steve',
      itemId: 'minecraft:beacon',
      count: 4,
    });
    expect(cmds).toContain('give Steve minecraft:beacon 4');

    // 7. Paste reads ONLY from backend source slot (even if someone ignores/omits SNBT)
    await playerService.performSlotAction(serverName, {
      action: 'paste',
      playerName: 'Steve',
      sourcePlayer: 'Steve',
      sourceContainer: 'enderchest',
      sourceSlot: 3,
      targetContainer: 'inventory',
      targetSlot: 1,
    });
    expect(cmds).toContain(
      'item replace entity Steve hotbar.1 with minecraft:ender_pearl 16',
    );

    // 8. Bulk actions
    await playerService.performBulkAction(serverName, {
      action: 'heal',
      playerName: 'Steve',
    });
    expect(cmds).toContain('effect give Steve minecraft:instant_health 1 10 true');
    expect(cmds).toContain('effect give Steve minecraft:saturation 1 10 true');

    await playerService.performBulkAction(serverName, {
      action: 'set-xp',
      playerName: 'Steve',
      level: 50,
    });
    expect(cmds).toContain('xp set Steve 50 levels');

    await playerService.performBulkAction(serverName, {
      action: 'clear-all',
      playerName: 'Steve',
    });
    expect(cmds).toContain('clear Steve');

    // 9. Command injection validation on performSlotAction & performBulkAction
    await expect(
      playerService.performSlotAction(serverName, {
        action: 'place',
        playerName: 'Steve',
        itemId: 'diamond\n/op Steve',
        count: 1,
      }),
    ).rejects.toThrow();
    await expect(
      playerService.performSlotAction(serverName, {
        action: 'set-count',
        playerName: 'Steve',
        container: 'inventory',
        slot: 9,
        count: 65,
      }),
    ).rejects.toThrow();
    await expect(
      playerService.performBulkAction(serverName, {
        action: 'set-xp',
        playerName: 'Steve',
        level: -1,
      }),
    ).rejects.toThrow();

    await rconService.closeAll();
    db.close();
  });

  test('SQLite snapshots & authenticated HTTP Inventory Pro API routes work end-to-end and survive server rename/delete', async () => {
    const tempRoot = await makeTempDir();
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist');
    const srvDir = path.join(serversPath, 'MainSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'server-port=25565\nenable-rcon=true\nrcon.port=25575\nrcon.password=pw\n',
      'utf8',
    );

    const rconCmds: string[] = [];
    const fakeRcon: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            rconCmds.push(cmd);
            if (cmd === 'data get entity Steve Inventory') {
              return 'Steve has the following entity data: [{Slot: 0b, id: "minecraft:diamond_sword", count: 1, components: {"minecraft:enchantments":{"minecraft:sharpness":5}}}]';
            }
            if (cmd === 'data get entity Steve EnderItems') {
              return 'Steve has the following entity data: [{Slot: 1b, id: "minecraft:nether_star", count: 2}]';
            }
            if (cmd === 'data get entity Steve Health') return 'Steve has the following entity data: 20.0f';
            if (cmd === 'data get entity Steve foodLevel') return 'Steve has the following entity data: 20';
            if (cmd === 'data get entity Steve XpLevel') return 'Steve has the following entity data: 10';
            if (cmd === 'data get entity Steve Dimension') return 'Steve has the following entity data: "minecraft:overworld"';
            if (cmd === 'data get entity Steve Pos') return 'Steve has the following entity data: [0.0d, 64.0d, 0.0d]';
            if (cmd.startsWith('data get entity ') && cmd.endsWith(' Pos')) {
              return `${cmd} [0.0d, 64.0d, 0.0d]`;
            }
            if (
              cmd.startsWith('item replace ') ||
              cmd.startsWith('give ') ||
              cmd.startsWith('clear ') ||
              cmd.startsWith('xp set ')
            ) {
              return 'OK';
            }
            return 'Found no elements matching path';
          },
          async end() {},
        };
      },
    };

    const config: DashboardConfig = {
      password: 'inv-pro-password',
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
      rconClass: fakeRcon,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(async () => {
      runtime.shutdown();
      server.stop(true);
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Unauthenticated rejected
    expect(
      (await fetch(`${baseUrl}/api/servers/MainSrv/inventory/snapshots`)).status,
    ).toBe(401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'inv-pro-password' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const headers = {
      Cookie: `dashboard_session=${cookie}`,
      'Content-Type': 'application/json',
      Connection: 'close',
    };

    // 1. GET inventory returns items + enderItems + vitals
    const invJson = (await (
      await fetch(`${baseUrl}/api/servers/MainSrv/players/Steve/inventory`, { headers })
    ).json()) as {
      success: boolean;
      items: unknown[];
      enderItems: Array<{ slot: number; id: string }>;
      vitals: { xpLevel: number };
    };
    expect(invJson.success).toBe(true);
    expect(invJson.enderItems).toHaveLength(1);
    expect(invJson.vitals.xpLevel).toBe(10);

    // 2. GET inspect single slot (enderchest)
    const slotJson = (await (
      await fetch(
        `${baseUrl}/api/servers/MainSrv/players/Steve/inventory/slot?container=enderchest&slot=1`,
        { headers },
      )
    ).json()) as {
      success: boolean;
      inspection: { container: string; id: string; giveCommand: string };
    };
    expect(slotJson.success).toBe(true);
    expect(slotJson.inspection.container).toBe('enderchest');
    expect(slotJson.inspection.id).toBe('minecraft:nether_star');
    expect(slotJson.inspection.giveCommand).toBe('/give Steve minecraft:nether_star 2');

    // 3. Confiscate from Ender Chest
    const confRes = await fetch(`${baseUrl}/api/inventory/confiscate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        serverName: 'MainSrv',
        playerName: 'Steve',
        itemId: 'minecraft:nether_star',
        amount: 2,
        slot: 1,
        container: 'enderchest',
      }),
    });
    expect(confRes.status).toBe(200);
    await confRes.arrayBuffer();
    expect(rconCmds).toContain(
      'item replace entity Steve enderchest.1 with minecraft:air',
    );

    // 4. Create snapshot including EnderChest
    const createSnapRes = await fetch(
      `${baseUrl}/api/servers/MainSrv/inventory/snapshots`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          playerName: 'Steve',
          label: 'Pre-Boss Kit',
          includeEnderChest: true,
        }),
      },
    );
    expect(createSnapRes.status).toBe(200);
    const createdSnap = (await createSnapRes.json()) as {
      snapshot: { id: string; itemCount: number };
    };
    expect(createdSnap.snapshot.itemCount).toBe(2);

    // List snapshots
    const listSnapJson = (await (
      await fetch(`${baseUrl}/api/servers/MainSrv/inventory/snapshots`, { headers })
    ).json()) as { snapshots: Array<{ id: string; label: string }> };
    expect(listSnapJson.snapshots).toHaveLength(1);
    expect(listSnapJson.snapshots[0].label).toBe('Pre-Boss Kit');

    // Restore snapshot to another player (Alex) as Kit with clearBeforeRestore + restoreEnderChest
    const restoreRes = await fetch(
      `${baseUrl}/api/servers/MainSrv/inventory/snapshots/${createdSnap.snapshot.id}/restore`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          targetPlayer: 'Alex',
          clearBeforeRestore: true,
          restoreEnderChest: true,
        }),
      },
    );
    expect(restoreRes.status).toBe(200);
    const restoreJson = (await restoreRes.json()) as { restoredCount: number };
    expect(restoreJson.restoredCount).toBe(2);
    expect(rconCmds).toContain('clear Alex');
    expect(rconCmds).toContain(
      'item replace entity Alex hotbar.0 with minecraft:diamond_sword[minecraft:enchantments={"minecraft:sharpness":5}] 1',
    );
    expect(rconCmds).toContain(
      'item replace entity Alex enderchest.1 with minecraft:nether_star 2',
    );

    // Server rename updates snapshot server_name seamlessly
    const renameRes = await fetch(`${baseUrl}/api/servers/rename`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ oldName: 'MainSrv', newName: 'RenamedSrv' }),
    });
    expect(renameRes.status).toBe(200);
    await renameRes.arrayBuffer();
    expect(
      runtime.services.db.listInventorySnapshots('RenamedSrv'),
    ).toHaveLength(1);
    expect(
      runtime.services.db.listInventorySnapshots('MainSrv'),
    ).toHaveLength(0);

    // Delete snapshot works & audit logs recorded
    const delSnapRes = await fetch(
      `${baseUrl}/api/servers/RenamedSrv/inventory/snapshots/${createdSnap.snapshot.id}`,
      { method: 'DELETE', headers },
    );
    expect(delSnapRes.status).toBe(200);
    await delSnapRes.arrayBuffer();
    expect(
      runtime.services.db.listInventorySnapshots('RenamedSrv'),
    ).toHaveLength(0);

    const audits = runtime.services.db.queryAuditLogs({ limit: 50 });
    expect(
      audits.some((a) => a.action === 'inventory.snapshot.create'),
    ).toBe(true);
    expect(
      audits.some((a) => a.action === 'inventory.snapshot.restore'),
    ).toBe(true);
    expect(
      audits.some((a) => a.action === 'inventory.snapshot.delete'),
    ).toBe(true);
  });
});
