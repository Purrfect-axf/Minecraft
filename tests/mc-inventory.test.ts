import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildGiveComponentsFromSnbt,
  extractItemTraits,
  isTruncatedSnbt,
  parseBinaryNbt,
  parseSnbtEquipment,
  parseSnbtItem,
  parseSnbtItemList,
  readPlayerDatInventory,
  slotToMcSlotName,
  splitTopLevelSnbtCompound,
} from '../src/server/lib/mc-inventory.ts';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { PlayerService } from '../src/server/services/player-service.ts';
import {
  type RconConstructorLike,
  RconService,
} from '../src/server/services/rcon-service.ts';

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
  i16(v: number) {
    const b = Buffer.alloc(2);
    b.writeInt16BE(v);
    this.chunks.push(b);
  }
  i32(v: number) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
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

function buildTestPlayerDatBuffer(): Buffer {
  const w = new NbtWriter();
  // Root TAG_Compound ""
  w.namedTagHeader(10, '');

  // Inventory: TAG_List of TAG_Compound (count 2)
  w.namedTagHeader(9, 'Inventory');
  w.u8(10); // list element type: Compound
  w.i32(2);

  // Item 0: slot 0, diamond_sword, count 1, components: { minecraft:enchantments: { levels: { "minecraft:sharpness": 5 } }, minecraft:damage: 35 }
  w.namedTagHeader(1, 'Slot');
  w.i8(0);
  w.namedTagHeader(8, 'id');
  w.str('minecraft:diamond_sword');
  w.namedTagHeader(3, 'count');
  w.i32(1);
  w.namedTagHeader(10, 'components');
  w.namedTagHeader(10, 'minecraft:enchantments');
  w.namedTagHeader(3, 'minecraft:sharpness');
  w.i32(5);
  w.u8(0); // end enchantments
  w.namedTagHeader(3, 'minecraft:damage');
  w.i32(35);
  w.u8(0); // end components
  w.u8(0); // end item 0

  // Item 1: slot 9, torch x32
  w.namedTagHeader(1, 'Slot');
  w.i8(9);
  w.namedTagHeader(8, 'id');
  w.str('minecraft:torch');
  w.namedTagHeader(3, 'count');
  w.i32(32);
  w.u8(0); // end item 1

  // MC 1.21.5+ / 26.2 `equipment` compound
  w.namedTagHeader(10, 'equipment');
  w.namedTagHeader(10, 'head');
  w.namedTagHeader(8, 'id');
  w.str('minecraft:netherite_helmet');
  w.namedTagHeader(3, 'count');
  w.i32(1);
  w.namedTagHeader(10, 'components');
  w.namedTagHeader(10, 'minecraft:enchantments');
  w.namedTagHeader(3, 'minecraft:protection');
  w.i32(4);
  w.u8(0);
  w.u8(0); // end components
  w.u8(0); // end head

  w.namedTagHeader(10, 'offhand');
  w.namedTagHeader(8, 'id');
  w.str('minecraft:shield');
  w.namedTagHeader(3, 'count');
  w.i32(1);
  w.u8(0); // end offhand

  w.u8(0); // end equipment
  w.u8(0); // end root

  return zlib.gzipSync(w.build());
}

describe('mc-inventory SNBT & gzipped Binary NBT', () => {
  const tempDirs: string[] = [];

  async function makeServerDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-inv-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length) {
      await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('parses nested SNBT components/tag and equipment accurately', () => {
    expect(isTruncatedSnbt('Steve has the following entity data: [{Slot: 0b}]...')).toBe(true);
    expect(isTruncatedSnbt('Steve has the following entity data: [{Slot: 0b, id: "minecraft:torch"}]')).toBe(false);

    const complexList =
      '§aSteve§r has the following entity data: [' +
      '{Slot: 0b, id: "minecraft:diamond_sword", count: 1, components: {"minecraft:enchantments": {"minecraft:sharpness": 5}, "minecraft:custom_name": "{\\"text\\":\\"Excalibur\\"}" , "minecraft:damage": 35}}, ' +
      '{Slot: 1b, id: "minecraft:iron_chestplate", Count: 1b, tag: {Enchantments: [{id: "minecraft:protection", lvl: 4s}], Damage: 12}}' +
      ']';

    const parsed = parseSnbtItemList(complexList);
    expect(parsed).toEqual([
      {
        slot: 0,
        id: 'minecraft:diamond_sword',
        count: 1,
        enchanted: true,
        enchantments: [{ id: 'minecraft:sharpness', level: 5 }],
        damage: 35,
        customName: 'Excalibur',
        hasCustomData: true,
      },
      {
        slot: 1,
        id: 'minecraft:iron_chestplate',
        count: 1,
        enchanted: true,
        enchantments: [{ id: 'minecraft:protection', level: 4 }],
        damage: 12,
        hasCustomData: true,
      },
    ]);

    const eqRaw =
      'Steve has the following entity data: {' +
      'head: {id: "minecraft:diamond_helmet", count: 1, components: {"minecraft:enchantments": {"minecraft:protection": 4}}}, ' +
      'chest: {id: "minecraft:elytra", count: 1, components: {"minecraft:damage": 120}}, ' +
      'legs: {id: "minecraft:diamond_leggings", count: 1}, ' +
      'feet: {id: "minecraft:diamond_boots", count: 1}, ' +
      'offhand: {id: "minecraft:totem_of_undying", count: 1}' +
      '}';

    expect(parseSnbtEquipment(eqRaw)).toEqual([
      {
        slot: 103,
        id: 'minecraft:diamond_helmet',
        count: 1,
        enchanted: true,
        enchantments: [{ id: 'minecraft:protection', level: 4 }],
        hasCustomData: true,
      },
      { slot: 102, id: 'minecraft:elytra', count: 1, damage: 120, hasCustomData: true },
      { slot: 101, id: 'minecraft:diamond_leggings', count: 1 },
      { slot: 100, id: 'minecraft:diamond_boots', count: 1 },
      { slot: -106, id: 'minecraft:totem_of_undying', count: 1 },
    ]);

    expect(
      parseSnbtItem('Steve has the following entity data: {id: "minecraft:apple", count: 5}', 4),
    ).toEqual({ slot: 4, id: 'minecraft:apple', count: 5 });
  });

  test('reads gzipped binary NBT .dat files from both MC 26.2 players/data and <=1.21 playerdata paths', async () => {
    const serverDir = await makeServerDir();
    const uuid = '8667ba71-b85a-4004-af54-457a9734eed7';
    const gzBytes = buildTestPlayerDatBuffer();

    const parsedRaw = parseBinaryNbt(gzBytes);
    expect(Array.isArray(parsedRaw.Inventory)).toBe(true);

    // 1. MC 26.2+ path: world/players/data/<uuid>.dat
    const dat26Path = path.join(serverDir, 'world', 'players', 'data', `${uuid}.dat`);
    await fsp.mkdir(path.dirname(dat26Path), { recursive: true });
    await fsp.writeFile(dat26Path, gzBytes);

    const res26 = await readPlayerDatInventory(serverDir, uuid, 'world');
    expect(res26.found).toBe(true);
    expect(res26.items).toEqual([
      { slot: -106, id: 'minecraft:shield', count: 1 },
      {
        slot: 0,
        id: 'minecraft:diamond_sword',
        count: 1,
        enchanted: true,
        enchantments: [{ id: 'minecraft:sharpness', level: 5 }],
        damage: 35,
        hasCustomData: true,
      },
      { slot: 9, id: 'minecraft:torch', count: 32 },
      {
        slot: 103,
        id: 'minecraft:netherite_helmet',
        count: 1,
        enchanted: true,
        enchantments: [{ id: 'minecraft:protection', level: 4 }],
        hasCustomData: true,
      },
    ]);

    // 2. MC <= 1.21 path: custom_world/playerdata/<uuid>.dat
    const legacyDir = path.join(serverDir, 'custom_world', 'playerdata');
    await fsp.mkdir(legacyDir, { recursive: true });
    await fsp.writeFile(path.join(legacyDir, `${uuid}.dat`), gzBytes);

    const resLegacy = await readPlayerDatInventory(serverDir, uuid, 'custom_world');
    expect(resLegacy.found).toBe(true);
    expect(resLegacy.items).toHaveLength(4);
  });

  test('PlayerService handles Paper 26.2 truncated SNBT via per-slot/equipment fallback on single pooled RCON + offline .dat fallback', async () => {
    const tempRoot = await makeServerDir();
    const serverName = 'Paper262';
    const serverDir = path.join(tempRoot, serverName);
    const uuid = '11111111-2222-3333-4444-555555555555';

    await fsp.mkdir(path.join(serverDir, 'world', 'players', 'data'), { recursive: true });
    await fsp.writeFile(
      path.join(serverDir, 'server.properties'),
      '\uFEFFenable-rcon=true\nrcon.port=25575\nrcon.password=pw\nlevel-name=world\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(serverDir, 'usercache.json'),
      '\uFEFF' + JSON.stringify([{ uuid, name: 'Steve' }]),
      'utf8',
    );
    await fsp.writeFile(
      path.join(serverDir, 'world', 'players', 'data', `${uuid}.dat`),
      buildTestPlayerDatBuffer(),
    );

    let connectCount = 0;
    let mode: 'online-truncated' | 'offline' = 'online-truncated';

    const fakeRcon: RconConstructorLike = {
      async connect() {
        connectCount++;
        return {
          async send(cmd: string) {
            if (mode === 'offline') {
              return 'No entity was found';
            }
            if (cmd === 'data get entity Steve Inventory') {
              return 'Steve has the following entity data: [{Slot: 0b, id: "minecraft:torch", count: 16}, {Slot: 1b, id: "minecraft:netherite_sword"...';
            }
            if (cmd === 'data get entity Steve Inventory[0]') {
              return 'Steve has the following entity data: {Slot: 0b, id: "minecraft:torch", count: 16}';
            }
            if (cmd === 'data get entity Steve Inventory[1]') {
              // Individually truncated because components are huge!
              return 'Steve has the following entity data: {Slot: 1b, count: 1, id: "minecraft:netherite_sword", components: {"minecraft:enchantments"...';
            }
            if (cmd === 'data get entity Steve Inventory[1].Slot') {
              return 'Steve has the following entity data: 1b';
            }
            if (cmd === 'data get entity Steve Inventory[1].id') {
              return 'Steve has the following entity data: "minecraft:netherite_sword"';
            }
            if (cmd === 'data get entity Steve Inventory[1].count') {
              return 'Steve has the following entity data: 1';
            }
            if (cmd === 'data get entity Steve Inventory[2]') {
              return 'Found no elements matching Inventory[2]';
            }
            if (cmd === 'data get entity Steve equipment') {
              return 'Steve has the following entity data: {head: {id: "minecraft:diamond_helmet", count: 1, components: ...';
            }
            if (cmd === 'data get entity Steve equipment.head') {
              return 'Steve has the following entity data: {id: "minecraft:diamond_helmet", count: 1}';
            }
            if (cmd === 'data get entity Steve equipment.offhand') {
              return 'Steve has the following entity data: {id: "minecraft:shield", count: 1, components: {"minecraft:banner_patterns": ...';
            }
            if (cmd === 'data get entity Steve equipment.offhand.id') {
              return 'Steve has the following entity data: "minecraft:shield"';
            }
            if (cmd === 'data get entity Steve equipment.offhand.count') {
              return 'Steve has the following entity data: 1';
            }
            return 'Found no elements matching path';
          },
          async end() {},
        };
      },
    };

    const serverPaths = new ServerPaths(tempRoot);
    const rconService = new RconService({ serverPaths, rconClass: fakeRcon, idleTimeoutMs: 5000 });
    const playerService = new PlayerService({ serverPaths, rconService });

    const onlineRes = await playerService.readOnlineInventory(serverName, 'Steve');
    expect(onlineRes.source).toBe('rcon');
    expect(onlineRes.supported).toBe(true);
    expect(onlineRes.items).toEqual([
      { slot: -106, id: 'minecraft:shield', count: 1 },
      { slot: 0, id: 'minecraft:torch', count: 16 },
      { slot: 1, id: 'minecraft:netherite_sword', count: 1, enchanted: true },
      { slot: 103, id: 'minecraft:diamond_helmet', count: 1 },
    ]);

    // Verify all RCON commands reused the single pooled connection!
    expect(connectCount).toBe(1);

    // Offline player reads binary NBT `.dat` fallback automatically
    mode = 'offline';
    const offlineRes = await playerService.readOnlineInventory(serverName, 'Steve');
    expect(offlineRes.source).toBe('playerdata');
    expect(offlineRes.items).toHaveLength(4);

    await rconService.closeAll();
  });

  test('converts SNBT components (1.21.5+/26.2 & 1.20.5-1.21.4), traits, and slot names cleanly', () => {
    expect(slotToMcSlotName(0)).toBe('hotbar.0');
    expect(slotToMcSlotName(8)).toBe('hotbar.8');
    expect(slotToMcSlotName(9)).toBe('inventory.0');
    expect(slotToMcSlotName(35)).toBe('inventory.26');
    expect(slotToMcSlotName(100)).toBe('armor.feet');
    expect(slotToMcSlotName(101)).toBe('armor.legs');
    expect(slotToMcSlotName(102)).toBe('armor.chest');
    expect(slotToMcSlotName(103)).toBe('armor.head');
    expect(slotToMcSlotName(-106)).toBe('weapon.offhand');
    expect(slotToMcSlotName(999)).toBeNull();

    const rawModern =
      '{"minecraft:enchantments":{"minecraft:efficiency":5,"minecraft:unbreaking":3,"minecraft:mending":1},"minecraft:damage":42,"minecraft:unbreakable":{},"minecraft:repair_cost":3}';
    const parts = splitTopLevelSnbtCompound(rawModern);
    expect(parts.map((p) => p.key)).toEqual([
      'minecraft:enchantments',
      'minecraft:damage',
      'minecraft:unbreakable',
      'minecraft:repair_cost',
    ]);
    expect(buildGiveComponentsFromSnbt(rawModern)).toBe(
      '[minecraft:enchantments={"minecraft:efficiency":5,"minecraft:unbreaking":3,"minecraft:mending":1},minecraft:damage=42,minecraft:unbreakable={},minecraft:repair_cost=3]',
    );

    const modernTraits = extractItemTraits({
      components: {
        'minecraft:enchantments': {
          'minecraft:efficiency': 5,
          'minecraft:unbreaking': 3,
          'minecraft:mending': 1,
        },
        'minecraft:damage': 42,
      },
    });
    expect(modernTraits.enchanted).toBe(true);
    expect(modernTraits.traitsSummary).toBe('Efficiency V, Unbreaking III, Mending');

    // MC 1.20.5 - 1.21.4 nested levels format
    const midTraits = extractItemTraits({
      components: {
        'minecraft:enchantments': {
          levels: { 'minecraft:sharpness': 4, 'minecraft:looting': 3 },
          show_in_tooltip: true,
        },
      },
    });
    expect(midTraits.enchantments).toEqual([
      { id: 'minecraft:sharpness', level: 4 },
      { id: 'minecraft:looting', level: 3 },
    ]);
    expect(midTraits.traitsSummary).toBe('Sharpness IV, Looting III');

    // Rejects CRLF injection in raw SNBT
    expect(buildGiveComponentsFromSnbt('{"minecraft:damage":1\n}')).toBeNull();
  });

  test('PlayerService confiscateItem preserves Data Components, uses exact slot replace, supports truncated fallback & legacy NBT, and keeps status on offline undo', async () => {
    const tempRoot = await makeServerDir();
    const serverName = 'PreserveSrv';
    const serverDir = path.join(tempRoot, serverName);
    await fsp.mkdir(serverDir, { recursive: true });
    await fsp.writeFile(
      path.join(serverDir, 'server.properties'),
      'enable-rcon=true\nrcon.port=25575\nrcon.password=pw\n',
      'utf8',
    );

    const executedCmds: string[] = [];
    let undoShouldFailOffline = false;
    let fakeMode: 'modern' | 'truncated' | 'legacy' = 'modern';

    const fakeRcon: RconConstructorLike = {
      async connect() {
        return {
          async send(cmd: string) {
            executedCmds.push(cmd);

            if (cmd.startsWith('give ')) {
              if (undoShouldFailOffline) {
                return 'No player was found';
              }
              return `Gave item via ${cmd}`;
            }

            if (cmd.startsWith('item replace entity ')) {
              return 'Replaced a slot on Steve';
            }

            if (fakeMode === 'modern') {
              if (cmd === 'data get entity Steve Inventory') {
                return (
                  'Steve has the following entity data: [' +
                  '{Slot: 0b, id: "minecraft:netherite_pickaxe", count: 1, components: {"minecraft:enchantments":{"minecraft:efficiency":5,"minecraft:unbreaking":3,"minecraft:mending":1},"minecraft:damage":42}},' +
                  '{Slot: 9b, id: "minecraft:diamond", count: 10, components: {"minecraft:custom_name":"\\"Gem\\""}}' +
                  ']'
                );
              }
            }

            if (fakeMode === 'truncated') {
              if (cmd === 'data get entity Steve Inventory') {
                return 'Steve has the following entity data: [{Slot: 2b, id: "minecraft:trident"...';
              }
              if (cmd === 'data get entity Steve Inventory[0]') {
                return 'Steve has the following entity data: {Slot: 2b, id: "minecraft:trident", components: ...';
              }
              if (cmd === 'data get entity Steve Inventory[0].Slot') {
                return 'Steve has the following entity data: 2b';
              }
              if (cmd === 'data get entity Steve Inventory[0].id') {
                return 'Steve has the following entity data: "minecraft:trident"';
              }
              if (cmd === 'data get entity Steve Inventory[0].count') {
                return 'Steve has the following entity data: 1';
              }
              if (cmd === 'data get entity Steve Inventory[0].components') {
                return 'Steve has the following entity data: {"minecraft:enchantments": ...';
              }
              if (cmd === 'data get entity Steve Inventory[0].components."minecraft:enchantments"') {
                return 'Steve has the following entity data: {"minecraft:loyalty":3,"minecraft:impaling":5}';
              }
              if (cmd === 'data get entity Steve Inventory[0].components."minecraft:damage"') {
                return 'Steve has the following entity data: 17';
              }
            }

            if (fakeMode === 'legacy') {
              if (cmd === 'data get entity Steve Inventory') {
                return 'Steve has the following entity data: [{Slot: 5b, id: "minecraft:diamond_sword", Count: 1b, tag: {Enchantments:[{id:"minecraft:sharpness",lvl:5s}],Damage:12}}]';
              }
            }

            return 'Found no elements matching path';
          },
          async end() {},
        };
      },
    };

    const serverPaths = new ServerPaths(tempRoot);
    const rconService = new RconService({ serverPaths, rconClass: fakeRcon, idleTimeoutMs: 5000 });
    const playerService = new PlayerService({ serverPaths, rconService });

    // 1. Modern 1.21.5+ / 26.2 full-slot confiscate & undo
    const modernConf = await playerService.confiscateItem(serverName, {
      playerName: 'Steve',
      itemId: 'minecraft:netherite_pickaxe',
      amount: 1,
      slot: 0,
    });
    expect(executedCmds).toContain(
      'item replace entity Steve hotbar.0 with minecraft:air',
    );
    expect(modernConf.entry.enchanted).toBe(true);
    expect(modernConf.entry.damage).toBe(42);
    expect(modernConf.entry.traitsSummary).toBe('Efficiency V, Unbreaking III, Mending');
    expect(modernConf.entry.giveComponents).toBe(
      '[minecraft:enchantments={"minecraft:efficiency":5,"minecraft:unbreaking":3,"minecraft:mending":1},minecraft:damage=42]',
    );

    // Offline player on undo MUST reject and MUST NOT flip status to 'restored'
    undoShouldFailOffline = true;
    await expect(
      playerService.undoInventoryAction(serverName, modernConf.entry.id),
    ).rejects.toThrow('ออฟไลน์');
    const histAfterFail = await playerService.getInventoryHistory(serverName, 'Steve');
    expect(histAfterFail[0].status).toBe('confiscated');

    // Online restore executes exact /give with components
    undoShouldFailOffline = false;
    const undoRes = await playerService.undoInventoryAction(
      serverName,
      modernConf.entry.id,
    );
    expect(undoRes.entry.status).toBe('restored');
    expect(executedCmds).toContain(
      'give Steve minecraft:netherite_pickaxe[minecraft:enchantments={"minecraft:efficiency":5,"minecraft:unbreaking":3,"minecraft:mending":1},minecraft:damage=42] 1',
    );

    // 2. Partial stack confiscate keeps remaining count + components on that exact slot
    const partialConf = await playerService.confiscateItem(serverName, {
      playerName: 'Steve',
      itemId: 'minecraft:diamond',
      amount: 4,
      slot: 9,
    });
    expect(partialConf.entry.amount).toBe(4);
    expect(executedCmds).toContain(
      'item replace entity Steve inventory.0 with minecraft:diamond[minecraft:custom_name="\\"Gem\\""] 6',
    );

    // 3. Truncated components fallback collects per-component keys cleanly
    fakeMode = 'truncated';
    const truncConf = await playerService.confiscateItem(serverName, {
      playerName: 'Steve',
      itemId: 'minecraft:trident',
      amount: 1,
      slot: 2,
    });
    expect(truncConf.entry.giveComponents).toBe(
      '[minecraft:enchantments={"minecraft:loyalty":3,"minecraft:impaling":5},minecraft:damage=17]',
    );
    expect(truncConf.entry.traitsSummary).toBe('Loyalty III, Impaling V');

    // 4. Legacy <=1.20.4 NBT tag preservation
    fakeMode = 'legacy';
    const legacyConf = await playerService.confiscateItem(serverName, {
      playerName: 'Steve',
      itemId: 'minecraft:diamond_sword',
      amount: 1,
      slot: 5,
    });
    expect(legacyConf.entry.giveLegacyNbt).toBe(
      '{Enchantments:[{id:"minecraft:sharpness",lvl:5s}],Damage:12}',
    );
    await playerService.undoInventoryAction(serverName, legacyConf.entry.id);
    expect(executedCmds).toContain(
      'give Steve minecraft:diamond_sword{Enchantments:[{id:"minecraft:sharpness",lvl:5s}],Damage:12} 1',
    );

    await rconService.closeAll();
  });
});
