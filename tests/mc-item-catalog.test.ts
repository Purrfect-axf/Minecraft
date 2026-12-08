import { describe, expect, test } from 'bun:test';
import {
  ITEM_CATEGORIES,
  MC_ENCHANTMENT_CATALOG,
  MC_ITEM_CATALOG,
  MC_RESOURCE_ID_RE,
  MC_TEXT_COLORS,
  formatDimensionLabel,
  formatEnchantListDisplay,
  getItemMaxDurability,
  isValidMcResourceId,
  searchCatalogItems,
  searchEnchantments,
} from '../src/client/lib/mc-item-catalog.ts';

describe('mc-item-catalog', () => {
  test('contains curated ~150+ unique valid items across all categories', () => {
    expect(MC_ITEM_CATALOG.length).toBeGreaterThanOrEqual(150);

    const seenIds = new Set<string>();
    const byCategory = new Map<string, number>();

    for (const item of MC_ITEM_CATALOG) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      expect(MC_RESOURCE_ID_RE.test(item.id)).toBe(true);
      expect(item.id).toBe(item.id.toLowerCase());
      expect(item.nameEn.trim().length).toBeGreaterThan(0);
      expect(item.nameTh.trim().length).toBeGreaterThan(0);
      expect(item.keywords.length).toBeGreaterThan(0);
      byCategory.set(item.category, (byCategory.get(item.category) ?? 0) + 1);
    }

    for (const cat of ITEM_CATEGORIES) {
      if (cat.id === 'all') continue;
      expect(byCategory.get(cat.id) ?? 0).toBeGreaterThan(0);
    }
  });

  test('contains ~40+ standard enchantments with valid IDs and positive max levels', () => {
    expect(MC_ENCHANTMENT_CATALOG.length).toBeGreaterThanOrEqual(40);
    const seen = new Set<string>();
    for (const ench of MC_ENCHANTMENT_CATALOG) {
      expect(seen.has(ench.id)).toBe(false);
      seen.add(ench.id);
      expect(MC_RESOURCE_ID_RE.test(ench.id)).toBe(true);
      expect(ench.maxLevel).toBeGreaterThanOrEqual(1);
      expect(ench.maxLevel).toBeLessThanOrEqual(10);
      expect(ench.nameEn.trim().length).toBeGreaterThan(0);
      expect(ench.nameTh.trim().length).toBeGreaterThan(0);
    }
  });

  test('defines all 16 standard Minecraft text colors', () => {
    expect(MC_TEXT_COLORS).toHaveLength(16);
    const ids = new Set(MC_TEXT_COLORS.map((c) => c.id));
    expect(ids.size).toBe(16);
    expect(ids.has('gold')).toBe(true);
    expect(ids.has('light_purple')).toBe(true);
    expect(ids.has('aqua')).toBe(true);
  });

  test('supports Thai and English item & enchantment search filtering', () => {
    const pickaxesEn = searchCatalogItems('pickaxe');
    expect(pickaxesEn.some((i) => i.id === 'diamond_pickaxe')).toBe(true);

    const swordsTh = searchCatalogItems('ดาบ');
    expect(swordsTh.some((i) => i.id === 'netherite_sword')).toBe(true);

    const armorFiltered = searchCatalogItems('เพชร', 'armor_shield');
    expect(armorFiltered.every((i) => i.category === 'armor_shield')).toBe(true);
    expect(armorFiltered.some((i) => i.id === 'diamond_chestplate')).toBe(true);
    expect(armorFiltered.some((i) => i.id === 'diamond_sword')).toBe(false);

    const sharpEn = searchEnchantments('sharpness');
    expect(sharpEn.some((e) => e.id === 'sharpness' && e.maxLevel === 5)).toBe(true);

    const fastDigTh = searchEnchantments('ขุดเร็ว');
    expect(fastDigTh.some((e) => e.id === 'efficiency')).toBe(true);
  });

  test('validates custom MC resource IDs and formats enchants, durability, and dimensions', () => {
    expect(isValidMcResourceId('minecraft:diamond_sword')).toBe(true);
    expect(isValidMcResourceId('create:wrench')).toBe(true);
    expect(isValidMcResourceId('diamond; say hi')).toBe(false);
    expect(isValidMcResourceId('')).toBe(false);

    expect(getItemMaxDurability('minecraft:diamond_pickaxe')).toBe(1561);
    expect(getItemMaxDurability('netherite_sword')).toBe(2031);
    expect(getItemMaxDurability('stone')).toBeUndefined();

    expect(
      formatEnchantListDisplay([
        { id: 'minecraft:sharpness', level: 5 },
        { id: 'minecraft:mending', level: 1 },
      ]),
    ).toBe('Sharpness V, Mending');

    expect(formatDimensionLabel('minecraft:overworld')).toBe('Overworld');
    expect(formatDimensionLabel('minecraft:the_nether')).toBe('Nether');
    expect(formatDimensionLabel('minecraft:the_end')).toBe('The End');
  });
});
