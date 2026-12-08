import type { InventoryEnchantment } from '../../shared/types.ts';
import {
  MC_TEXT_COLORS,
  type McTextColorId,
  type McTextColorOption,
} from './mc-colors.ts';

export { MC_TEXT_COLORS, type McTextColorId, type McTextColorOption };

export type ItemCatalogCategory =
  | 'weapon_tool'
  | 'armor_shield'
  | 'ranged_trident'
  | 'potion_bottle'
  | 'food'
  | 'block_ore'
  | 'redstone_utility'
  | 'book_special';

export interface CatalogItem {
  id: string;
  nameEn: string;
  nameTh: string;
  category: ItemCatalogCategory;
  keywords: string[];
  maxDurability?: number;
  maxStack?: number;
}

export interface CatalogEnchantment {
  id: string;
  nameEn: string;
  nameTh: string;
  maxLevel: number;
  singleLevel?: boolean;
  category:
    | 'general'
    | 'weapon'
    | 'tool'
    | 'armor'
    | 'ranged'
    | 'trident'
    | 'mace';
  keywords: string[];
}

export const MC_RESOURCE_ID_RE = /^[a-z0-9_]+(:[a-z0-9_./-]+)?$/;

export const ITEM_CATEGORIES: ReadonlyArray<{
  id: 'all' | ItemCatalogCategory;
  label: string;
}> = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'weapon_tool', label: 'อาวุธ / เครื่องมือ' },
  { id: 'armor_shield', label: 'เกราะ / โล่' },
  { id: 'ranged_trident', label: 'ธนู / ตรีศูล' },
  { id: 'potion_bottle', label: 'ยา / ขวด' },
  { id: 'food', label: 'อาหาร' },
  { id: 'block_ore', label: 'แร่ / บล็อก' },
  { id: 'redstone_utility', label: 'เรดสโตน / กล่อง' },
  { id: 'book_special', label: 'สมุด / พิเศษ' },
];

export const MC_ITEM_CATALOG: ReadonlyArray<CatalogItem> = [
  // === Weapon / Tool (26) ===
  { id: 'netherite_sword', nameEn: 'Netherite Sword', nameTh: 'ดาบเนเธอไรต์', category: 'weapon_tool', maxDurability: 2031, maxStack: 1, keywords: ['sword', 'ดาบ', 'netherite', 'เนเธอไรต์', 'อาวุธ'] },
  { id: 'diamond_sword', nameEn: 'Diamond Sword', nameTh: 'ดาบเพชร', category: 'weapon_tool', maxDurability: 1561, maxStack: 1, keywords: ['sword', 'ดาบ', 'diamond', 'เพชร', 'อาวุธ'] },
  { id: 'iron_sword', nameEn: 'Iron Sword', nameTh: 'ดาบเหล็ก', category: 'weapon_tool', maxDurability: 250, maxStack: 1, keywords: ['sword', 'ดาบ', 'iron', 'เหล็ก'] },
  { id: 'golden_sword', nameEn: 'Golden Sword', nameTh: 'ดาบทอง', category: 'weapon_tool', maxDurability: 32, maxStack: 1, keywords: ['sword', 'ดาบ', 'gold', 'golden', 'ทอง'] },
  { id: 'stone_sword', nameEn: 'Stone Sword', nameTh: 'ดาบหิน', category: 'weapon_tool', maxDurability: 131, maxStack: 1, keywords: ['sword', 'ดาบ', 'stone', 'หิน'] },
  { id: 'wooden_sword', nameEn: 'Wooden Sword', nameTh: 'ดาบไม้', category: 'weapon_tool', maxDurability: 59, maxStack: 1, keywords: ['sword', 'ดาบ', 'wood', 'wooden', 'ไม้'] },
  { id: 'netherite_pickaxe', nameEn: 'Netherite Pickaxe', nameTh: 'อีเต้อเนเธอไรต์', category: 'weapon_tool', maxDurability: 2031, maxStack: 1, keywords: ['pickaxe', 'ที่ขุด', 'อีเต้อ', 'netherite', 'เนเธอไรต์'] },
  { id: 'diamond_pickaxe', nameEn: 'Diamond Pickaxe', nameTh: 'อีเต้อเพชร', category: 'weapon_tool', maxDurability: 1561, maxStack: 1, keywords: ['pickaxe', 'ที่ขุด', 'อีเต้อ', 'diamond', 'เพชร'] },
  { id: 'iron_pickaxe', nameEn: 'Iron Pickaxe', nameTh: 'อีเต้อเหล็ก', category: 'weapon_tool', maxDurability: 250, maxStack: 1, keywords: ['pickaxe', 'ที่ขุด', 'อีเต้อ', 'iron', 'เหล็ก'] },
  { id: 'golden_pickaxe', nameEn: 'Golden Pickaxe', nameTh: 'อีเต้อทอง', category: 'weapon_tool', maxDurability: 32, maxStack: 1, keywords: ['pickaxe', 'ที่ขุด', 'gold', 'ทอง'] },
  { id: 'stone_pickaxe', nameEn: 'Stone Pickaxe', nameTh: 'อีเต้อหิน', category: 'weapon_tool', maxDurability: 131, maxStack: 1, keywords: ['pickaxe', 'ที่ขุด', 'stone', 'หิน'] },
  { id: 'netherite_axe', nameEn: 'Netherite Axe', nameTh: 'ขวานเนเธอไรต์', category: 'weapon_tool', maxDurability: 2031, maxStack: 1, keywords: ['axe', 'ขวาน', 'netherite', 'เนเธอไรต์'] },
  { id: 'diamond_axe', nameEn: 'Diamond Axe', nameTh: 'ขวานเพชร', category: 'weapon_tool', maxDurability: 1561, maxStack: 1, keywords: ['axe', 'ขวาน', 'diamond', 'เพชร'] },
  { id: 'iron_axe', nameEn: 'Iron Axe', nameTh: 'ขวานเหล็ก', category: 'weapon_tool', maxDurability: 250, maxStack: 1, keywords: ['axe', 'ขวาน', 'iron', 'เหล็ก'] },
  { id: 'golden_axe', nameEn: 'Golden Axe', nameTh: 'ขวานทอง', category: 'weapon_tool', maxDurability: 32, maxStack: 1, keywords: ['axe', 'ขวาน', 'gold', 'ทอง'] },
  { id: 'netherite_shovel', nameEn: 'Netherite Shovel', nameTh: 'พลั่วเนเธอไรต์', category: 'weapon_tool', maxDurability: 2031, maxStack: 1, keywords: ['shovel', 'พลั่ว', 'netherite', 'เนเธอไรต์'] },
  { id: 'diamond_shovel', nameEn: 'Diamond Shovel', nameTh: 'พลั่วเพชร', category: 'weapon_tool', maxDurability: 1561, maxStack: 1, keywords: ['shovel', 'พลั่ว', 'diamond', 'เพชร'] },
  { id: 'iron_shovel', nameEn: 'Iron Shovel', nameTh: 'พลั่วเหล็ก', category: 'weapon_tool', maxDurability: 250, maxStack: 1, keywords: ['shovel', 'พลั่ว', 'iron', 'เหล็ก'] },
  { id: 'netherite_hoe', nameEn: 'Netherite Hoe', nameTh: 'จอบเนเธอไรต์', category: 'weapon_tool', maxDurability: 2031, maxStack: 1, keywords: ['hoe', 'จอบ', 'netherite', 'เนเธอไรต์'] },
  { id: 'diamond_hoe', nameEn: 'Diamond Hoe', nameTh: 'จอบเพชร', category: 'weapon_tool', maxDurability: 1561, maxStack: 1, keywords: ['hoe', 'จอบ', 'diamond', 'เพชร'] },
  { id: 'mace', nameEn: 'Mace', nameTh: 'กระบองเมซ', category: 'weapon_tool', maxDurability: 500, maxStack: 1, keywords: ['mace', 'กระบอง', 'อาวุธ', '1.21'] },
  { id: 'shears', nameEn: 'Shears', nameTh: 'กรรไกรตัดขนแกะ', category: 'weapon_tool', maxDurability: 238, maxStack: 1, keywords: ['shears', 'กรรไกร'] },
  { id: 'flint_and_steel', nameEn: 'Flint and Steel', nameTh: 'เหล็กไฟ', category: 'weapon_tool', maxDurability: 64, maxStack: 1, keywords: ['flint', 'ไฟแช็ค', 'เหล็กไฟ', 'fire'] },
  { id: 'fishing_rod', nameEn: 'Fishing Rod', nameTh: 'เบ็ดตกปลา', category: 'weapon_tool', maxDurability: 64, maxStack: 1, keywords: ['fishing', 'rod', 'เบ็ดตกปลา', 'ตกปลา'] },
  { id: 'spyglass', nameEn: 'Spyglass', nameTh: 'กล้องส่องทางไกล', category: 'weapon_tool', maxStack: 1, keywords: ['spyglass', 'กล้องส่องทางไกล'] },
  { id: 'brush', nameEn: 'Brush', nameTh: 'แปรงปัดฝุ่น', category: 'weapon_tool', maxDurability: 64, maxStack: 1, keywords: ['brush', 'แปรง'] },

  // === Armor / Shield (24) ===
  { id: 'netherite_helmet', nameEn: 'Netherite Helmet', nameTh: 'หมวกเนเธอไรต์', category: 'armor_shield', maxDurability: 407, maxStack: 1, keywords: ['helmet', 'หมวก', 'netherite', 'เกราะ'] },
  { id: 'netherite_chestplate', nameEn: 'Netherite Chestplate', nameTh: 'เสื้อเกราะเนเธอไรต์', category: 'armor_shield', maxDurability: 592, maxStack: 1, keywords: ['chestplate', 'เสื้อเกราะ', 'netherite', 'เกราะ'] },
  { id: 'netherite_leggings', nameEn: 'Netherite Leggings', nameTh: 'กางเกงเนเธอไรต์', category: 'armor_shield', maxDurability: 555, maxStack: 1, keywords: ['leggings', 'กางเกง', 'netherite', 'เกราะ'] },
  { id: 'netherite_boots', nameEn: 'Netherite Boots', nameTh: 'รองเท้าเนเธอไรต์', category: 'armor_shield', maxDurability: 481, maxStack: 1, keywords: ['boots', 'รองเท้า', 'netherite', 'เกราะ'] },
  { id: 'diamond_helmet', nameEn: 'Diamond Helmet', nameTh: 'หมวกเพชร', category: 'armor_shield', maxDurability: 363, maxStack: 1, keywords: ['helmet', 'หมวก', 'diamond', 'เพชร', 'เกราะ'] },
  { id: 'diamond_chestplate', nameEn: 'Diamond Chestplate', nameTh: 'เสื้อเกราะเพชร', category: 'armor_shield', maxDurability: 528, maxStack: 1, keywords: ['chestplate', 'เสื้อเกราะ', 'diamond', 'เพชร', 'เกราะ'] },
  { id: 'diamond_leggings', nameEn: 'Diamond Leggings', nameTh: 'กางเกงเพชร', category: 'armor_shield', maxDurability: 495, maxStack: 1, keywords: ['leggings', 'กางเกง', 'diamond', 'เพชร', 'เกราะ'] },
  { id: 'diamond_boots', nameEn: 'Diamond Boots', nameTh: 'รองเท้าเพชร', category: 'armor_shield', maxDurability: 429, maxStack: 1, keywords: ['boots', 'รองเท้า', 'diamond', 'เพชร', 'เกราะ'] },
  { id: 'iron_helmet', nameEn: 'Iron Helmet', nameTh: 'หมวกเหล็ก', category: 'armor_shield', maxDurability: 165, maxStack: 1, keywords: ['helmet', 'หมวก', 'iron', 'เหล็ก', 'เกราะ'] },
  { id: 'iron_chestplate', nameEn: 'Iron Chestplate', nameTh: 'เสื้อเกราะเหล็ก', category: 'armor_shield', maxDurability: 240, maxStack: 1, keywords: ['chestplate', 'เสื้อเกราะ', 'iron', 'เหล็ก', 'เกราะ'] },
  { id: 'iron_leggings', nameEn: 'Iron Leggings', nameTh: 'กางเกงเหล็ก', category: 'armor_shield', maxDurability: 225, maxStack: 1, keywords: ['leggings', 'กางเกง', 'iron', 'เหล็ก', 'เกราะ'] },
  { id: 'iron_boots', nameEn: 'Iron Boots', nameTh: 'รองเท้าเหล็ก', category: 'armor_shield', maxDurability: 195, maxStack: 1, keywords: ['boots', 'รองเท้า', 'iron', 'เหล็ก', 'เกราะ'] },
  { id: 'golden_helmet', nameEn: 'Golden Helmet', nameTh: 'หมวกทอง', category: 'armor_shield', maxDurability: 77, maxStack: 1, keywords: ['helmet', 'หมวก', 'gold', 'ทอง', 'เกราะ'] },
  { id: 'golden_chestplate', nameEn: 'Golden Chestplate', nameTh: 'เสื้อเกราะทอง', category: 'armor_shield', maxDurability: 112, maxStack: 1, keywords: ['chestplate', 'เสื้อเกราะ', 'gold', 'ทอง', 'เกราะ'] },
  { id: 'golden_leggings', nameEn: 'Golden Leggings', nameTh: 'กางเกงทอง', category: 'armor_shield', maxDurability: 105, maxStack: 1, keywords: ['leggings', 'กางเกง', 'gold', 'ทอง', 'เกราะ'] },
  { id: 'golden_boots', nameEn: 'Golden Boots', nameTh: 'รองเท้าทอง', category: 'armor_shield', maxDurability: 91, maxStack: 1, keywords: ['boots', 'รองเท้า', 'gold', 'ทอง', 'เกราะ'] },
  { id: 'leather_helmet', nameEn: 'Leather Cap', nameTh: 'หมวกหนัง', category: 'armor_shield', maxDurability: 55, maxStack: 1, keywords: ['helmet', 'cap', 'หมวก', 'leather', 'หนัง'] },
  { id: 'leather_chestplate', nameEn: 'Leather Tunic', nameTh: 'เสื้อหนัง', category: 'armor_shield', maxDurability: 80, maxStack: 1, keywords: ['chestplate', 'tunic', 'เสื้อ', 'leather', 'หนัง'] },
  { id: 'leather_leggings', nameEn: 'Leather Pants', nameTh: 'กางเกงหนัง', category: 'armor_shield', maxDurability: 75, maxStack: 1, keywords: ['leggings', 'pants', 'กางเกง', 'leather', 'หนัง'] },
  { id: 'leather_boots', nameEn: 'Leather Boots', nameTh: 'รองเท้าหนัง', category: 'armor_shield', maxDurability: 65, maxStack: 1, keywords: ['boots', 'รองเท้า', 'leather', 'หนัง'] },
  { id: 'turtle_helmet', nameEn: 'Turtle Shell', nameTh: 'หมวกกระดองเต่า', category: 'armor_shield', maxDurability: 275, maxStack: 1, keywords: ['turtle', 'helmet', 'เต่า', 'หมวก'] },
  { id: 'elytra', nameEn: 'Elytra', nameTh: 'ปีก Elytra', category: 'armor_shield', maxDurability: 432, maxStack: 1, keywords: ['elytra', 'ปีก', 'บิน'] },
  { id: 'shield', nameEn: 'Shield', nameTh: 'โล่', category: 'armor_shield', maxDurability: 336, maxStack: 1, keywords: ['shield', 'โล่', 'ป้องกัน'] },
  { id: 'totem_of_undying', nameEn: 'Totem of Undying', nameTh: 'โทเทมกันตาย', category: 'armor_shield', maxStack: 1, keywords: ['totem', 'undying', 'โทเทม', 'ชุบชีวิต'] },

  // === Ranged / Trident (10) ===
  { id: 'bow', nameEn: 'Bow', nameTh: 'ธนู', category: 'ranged_trident', maxDurability: 384, maxStack: 1, keywords: ['bow', 'ธนู'] },
  { id: 'crossbow', nameEn: 'Crossbow', nameTh: 'หน้าไม้', category: 'ranged_trident', maxDurability: 465, maxStack: 1, keywords: ['crossbow', 'หน้าไม้'] },
  { id: 'trident', nameEn: 'Trident', nameTh: 'ตรีศูล', category: 'ranged_trident', maxDurability: 250, maxStack: 1, keywords: ['trident', 'ตรีศูล', 'สามง่าม'] },
  { id: 'arrow', nameEn: 'Arrow', nameTh: 'ลูกธนู', category: 'ranged_trident', keywords: ['arrow', 'ลูกธนู'] },
  { id: 'spectral_arrow', nameEn: 'Spectral Arrow', nameTh: 'ลูกธนูเรืองแสง', category: 'ranged_trident', keywords: ['arrow', 'spectral', 'ลูกธนูเรืองแสง'] },
  { id: 'tipped_arrow', nameEn: 'Tipped Arrow', nameTh: 'ลูกธนูอาบยา', category: 'ranged_trident', keywords: ['arrow', 'tipped', 'ลูกธนูยา'] },
  { id: 'wind_charge', nameEn: 'Wind Charge', nameTh: 'ลูกบอลลม', category: 'ranged_trident', keywords: ['wind', 'charge', 'ลม', '1.21'] },
  { id: 'firework_rocket', nameEn: 'Firework Rocket', nameTh: 'พลุไฟ', category: 'ranged_trident', keywords: ['firework', 'rocket', 'พลุ', 'elytra'] },
  { id: 'snowball', nameEn: 'Snowball', nameTh: 'ลูกบอลหิมะ', category: 'ranged_trident', maxStack: 16, keywords: ['snowball', 'หิมะ'] },
  { id: 'ender_pearl', nameEn: 'Ender Pearl', nameTh: 'ไข่มุกเอนเดอร์', category: 'ranged_trident', maxStack: 16, keywords: ['ender', 'pearl', 'เอนเดอร์เพิร์ล', 'วาป'] },

  // === Potion / Bottle (12) ===
  { id: 'potion', nameEn: 'Potion', nameTh: 'ขวดยา', category: 'potion_bottle', maxStack: 1, keywords: ['potion', 'ยา'] },
  { id: 'splash_potion', nameEn: 'Splash Potion', nameTh: 'ยาปา', category: 'potion_bottle', maxStack: 1, keywords: ['potion', 'splash', 'ยาปา'] },
  { id: 'lingering_potion', nameEn: 'Lingering Potion', nameTh: 'ยาหมอก', category: 'potion_bottle', maxStack: 1, keywords: ['potion', 'lingering', 'ยาหมอก'] },
  { id: 'experience_bottle', nameEn: "Bottle o' Enchanting", nameTh: 'ขวด XP', category: 'potion_bottle', keywords: ['xp', 'exp', 'experience', 'bottle', 'ขวดxp'] },
  { id: 'glass_bottle', nameEn: 'Glass Bottle', nameTh: 'ขวดแก้ว', category: 'potion_bottle', keywords: ['bottle', 'ขวดแก้ว'] },
  { id: 'honey_bottle', nameEn: 'Honey Bottle', nameTh: 'ขวดน้ำผึ้ง', category: 'potion_bottle', maxStack: 16, keywords: ['honey', 'น้ำผึ้ง'] },
  { id: 'dragon_breath', nameEn: "Dragon's Breath", nameTh: 'ลมหายใจมังกร', category: 'potion_bottle', keywords: ['dragon', 'breath', 'มังกร'] },
  { id: 'milk_bucket', nameEn: 'Milk Bucket', nameTh: 'ถังนม', category: 'potion_bottle', maxStack: 1, keywords: ['milk', 'bucket', 'นม'] },
  { id: 'water_bucket', nameEn: 'Water Bucket', nameTh: 'ถังน้ำ', category: 'potion_bottle', maxStack: 1, keywords: ['water', 'bucket', 'น้ำ'] },
  { id: 'lava_bucket', nameEn: 'Lava Bucket', nameTh: 'ถังลาวา', category: 'potion_bottle', maxStack: 1, keywords: ['lava', 'bucket', 'ลาวา'] },
  { id: 'powder_snow_bucket', nameEn: 'Powder Snow Bucket', nameTh: 'ถังหิมะผง', category: 'potion_bottle', maxStack: 1, keywords: ['snow', 'bucket', 'หิมะ'] },
  { id: 'bucket', nameEn: 'Bucket', nameTh: 'ถังเปล่า', category: 'potion_bottle', maxStack: 16, keywords: ['bucket', 'ถัง'] },

  // === Food (19) ===
  { id: 'enchanted_golden_apple', nameEn: 'Enchanted Golden Apple', nameTh: 'แอปเปิลทองม่วง', category: 'food', keywords: ['apple', 'golden', 'notch', 'แอปเปิลทอง', 'god apple', 'อาหาร'] },
  { id: 'golden_apple', nameEn: 'Golden Apple', nameTh: 'แอปเปิลทอง', category: 'food', keywords: ['apple', 'golden', 'แอปเปิลทอง', 'อาหาร'] },
  { id: 'golden_carrot', nameEn: 'Golden Carrot', nameTh: 'แครอททอง', category: 'food', keywords: ['carrot', 'golden', 'แครอททอง', 'อาหาร'] },
  { id: 'cooked_beef', nameEn: 'Steak', nameTh: 'สเต็กเนื้อ', category: 'food', keywords: ['steak', 'beef', 'เนื้อย่าง', 'สเต็ก', 'อาหาร'] },
  { id: 'cooked_porkchop', nameEn: 'Cooked Porkchop', nameTh: 'หมูย่าง', category: 'food', keywords: ['pork', 'porkchop', 'หมูย่าง', 'อาหาร'] },
  { id: 'cooked_mutton', nameEn: 'Cooked Mutton', nameTh: 'แกะย่าง', category: 'food', keywords: ['mutton', 'แกะย่าง', 'อาหาร'] },
  { id: 'cooked_chicken', nameEn: 'Cooked Chicken', nameTh: 'ไก่ย่าง', category: 'food', keywords: ['chicken', 'ไก่ย่าง', 'อาหาร'] },
  { id: 'cooked_salmon', nameEn: 'Cooked Salmon', nameTh: 'แซลมอนย่าง', category: 'food', keywords: ['salmon', 'fish', 'ปลา', 'แซลมอน'] },
  { id: 'cooked_cod', nameEn: 'Cooked Cod', nameTh: 'ปลาย่าง', category: 'food', keywords: ['cod', 'fish', 'ปลาย่าง'] },
  { id: 'bread', nameEn: 'Bread', nameTh: 'ขนมปัง', category: 'food', keywords: ['bread', 'ขนมปัง', 'อาหาร'] },
  { id: 'baked_potato', nameEn: 'Baked Potato', nameTh: 'มันฝรั่งอบ', category: 'food', keywords: ['potato', 'มันฝรั่ง', 'อาหาร'] },
  { id: 'apple', nameEn: 'Apple', nameTh: 'แอปเปิล', category: 'food', keywords: ['apple', 'แอปเปิล'] },
  { id: 'melon_slice', nameEn: 'Melon Slice', nameTh: 'แตงโม', category: 'food', keywords: ['melon', 'แตงโม'] },
  { id: 'sweet_berries', nameEn: 'Sweet Berries', nameTh: 'สวีทเบอร์รี', category: 'food', keywords: ['berries', 'sweet', 'เบอร์รี'] },
  { id: 'glow_berries', nameEn: 'Glow Berries', nameTh: 'โกลว์เบอร์รี', category: 'food', keywords: ['berries', 'glow', 'เบอร์รีเรืองแสง'] },
  { id: 'pumpkin_pie', nameEn: 'Pumpkin Pie', nameTh: 'พายฟักทอง', category: 'food', keywords: ['pie', 'pumpkin', 'พาย'] },
  { id: 'cake', nameEn: 'Cake', nameTh: 'เค้ก', category: 'food', maxStack: 1, keywords: ['cake', 'เค้ก'] },
  { id: 'cookie', nameEn: 'Cookie', nameTh: 'คุกกี้', category: 'food', keywords: ['cookie', 'คุกกี้'] },
  { id: 'chorus_fruit', nameEn: 'Chorus Fruit', nameTh: 'ผลคอรัส', category: 'food', keywords: ['chorus', 'fruit', 'คอรัส'] },

  // === Block / Ore / Building (37) ===
  { id: 'diamond', nameEn: 'Diamond', nameTh: 'เพชร', category: 'block_ore', keywords: ['diamond', 'เพชร', 'แร่'] },
  { id: 'netherite_ingot', nameEn: 'Netherite Ingot', nameTh: 'แท่งเนเธอไรต์', category: 'block_ore', keywords: ['netherite', 'ingot', 'เนเธอไรต์', 'แร่'] },
  { id: 'netherite_scrap', nameEn: 'Netherite Scrap', nameTh: 'เศษเนเธอไรต์', category: 'block_ore', keywords: ['netherite', 'scrap', 'เนเธอไรต์'] },
  { id: 'emerald', nameEn: 'Emerald', nameTh: 'มรกต', category: 'block_ore', keywords: ['emerald', 'มรกต', 'แร่'] },
  { id: 'gold_ingot', nameEn: 'Gold Ingot', nameTh: 'แท่งทองคำ', category: 'block_ore', keywords: ['gold', 'ingot', 'ทอง', 'แร่'] },
  { id: 'iron_ingot', nameEn: 'Iron Ingot', nameTh: 'แท่งเหล็ก', category: 'block_ore', keywords: ['iron', 'ingot', 'เหล็ก', 'แร่'] },
  { id: 'copper_ingot', nameEn: 'Copper Ingot', nameTh: 'แท่งทองแดง', category: 'block_ore', keywords: ['copper', 'ทองแดง', 'แร่'] },
  { id: 'coal', nameEn: 'Coal', nameTh: 'ถ่านหิน', category: 'block_ore', keywords: ['coal', 'ถ่าน'] },
  { id: 'charcoal', nameEn: 'Charcoal', nameTh: 'ถ่านไม้', category: 'block_ore', keywords: ['charcoal', 'ถ่านไม้'] },
  { id: 'lapis_lazuli', nameEn: 'Lapis Lazuli', nameTh: 'ลาพิส', category: 'block_ore', keywords: ['lapis', 'ลาพิส', 'enchant'] },
  { id: 'amethyst_shard', nameEn: 'Amethyst Shard', nameTh: 'ผลึกอเมทิสต์', category: 'block_ore', keywords: ['amethyst', 'อเมทิสต์'] },
  { id: 'quartz', nameEn: 'Nether Quartz', nameTh: 'ควอตซ์', category: 'block_ore', keywords: ['quartz', 'ควอตซ์'] },
  { id: 'raw_iron', nameEn: 'Raw Iron', nameTh: 'เหล็กดิบ', category: 'block_ore', keywords: ['raw', 'iron', 'เหล็กดิบ'] },
  { id: 'raw_gold', nameEn: 'Raw Gold', nameTh: 'ทองดิบ', category: 'block_ore', keywords: ['raw', 'gold', 'ทองดิบ'] },
  { id: 'raw_copper', nameEn: 'Raw Copper', nameTh: 'ทองแดงดิบ', category: 'block_ore', keywords: ['raw', 'copper', 'ทองแดงดิบ'] },
  { id: 'diamond_block', nameEn: 'Block of Diamond', nameTh: 'บล็อกเพชร', category: 'block_ore', keywords: ['diamond', 'block', 'บล็อกเพชร'] },
  { id: 'netherite_block', nameEn: 'Block of Netherite', nameTh: 'บล็อกเนเธอไรต์', category: 'block_ore', keywords: ['netherite', 'block', 'บล็อกเนเธอไรต์'] },
  { id: 'emerald_block', nameEn: 'Block of Emerald', nameTh: 'บล็อกมรกต', category: 'block_ore', keywords: ['emerald', 'block', 'บล็อกมรกต'] },
  { id: 'gold_block', nameEn: 'Block of Gold', nameTh: 'บล็อกทอง', category: 'block_ore', keywords: ['gold', 'block', 'บล็อกทอง'] },
  { id: 'iron_block', nameEn: 'Block of Iron', nameTh: 'บล็อกเหล็ก', category: 'block_ore', keywords: ['iron', 'block', 'บล็อกเหล็ก'] },
  { id: 'lapis_block', nameEn: 'Block of Lapis Lazuli', nameTh: 'บล็อกลาพิส', category: 'block_ore', keywords: ['lapis', 'block', 'บล็อกลาพิส'] },
  { id: 'ancient_debris', nameEn: 'Ancient Debris', nameTh: 'แร่ซากโบราณ', category: 'block_ore', keywords: ['ancient', 'debris', 'netherite', 'แร่โบราณ'] },
  { id: 'obsidian', nameEn: 'Obsidian', nameTh: 'ออบซิเดียน', category: 'block_ore', keywords: ['obsidian', 'ออบซิเดียน', 'ประตูเนเธอร์'] },
  { id: 'crying_obsidian', nameEn: 'Crying Obsidian', nameTh: 'ออบซิเดียนร้องไห้', category: 'block_ore', keywords: ['crying', 'obsidian', 'ออบซิเดียน'] },
  { id: 'bedrock', nameEn: 'Bedrock', nameTh: 'เบดร็อก', category: 'block_ore', keywords: ['bedrock', 'เบดร็อก', 'แอดมิน'] },
  { id: 'end_stone', nameEn: 'End Stone', nameTh: 'หินเอนด์', category: 'block_ore', keywords: ['end', 'stone', 'เอนด์'] },
  { id: 'netherrack', nameEn: 'Netherrack', nameTh: 'หินเนเธอร์', category: 'block_ore', keywords: ['netherrack', 'nether', 'เนเธอร์'] },
  { id: 'glowstone', nameEn: 'Glowstone', nameTh: 'หินเรืองแสง', category: 'block_ore', keywords: ['glowstone', 'เรืองแสง'] },
  { id: 'sea_lantern', nameEn: 'Sea Lantern', nameTh: 'โคมไฟทะเล', category: 'block_ore', keywords: ['sea', 'lantern', 'ไฟ'] },
  { id: 'stone', nameEn: 'Stone', nameTh: 'หินเรียบ', category: 'block_ore', keywords: ['stone', 'หิน'] },
  { id: 'cobblestone', nameEn: 'Cobblestone', nameTh: 'หินหยาบ', category: 'block_ore', keywords: ['cobblestone', 'cobble', 'หินหยาบ'] },
  { id: 'stone_bricks', nameEn: 'Stone Bricks', nameTh: 'อิฐหิน', category: 'block_ore', keywords: ['stone', 'brick', 'อิฐหิน'] },
  { id: 'deepslate', nameEn: 'Deepslate', nameTh: 'หินดีปสเลต', category: 'block_ore', keywords: ['deepslate', 'หินลึก'] },
  { id: 'oak_log', nameEn: 'Oak Log', nameTh: 'ท่อนไม้โอ๊ก', category: 'block_ore', keywords: ['wood', 'log', 'oak', 'ท่อนไม้'] },
  { id: 'oak_planks', nameEn: 'Oak Planks', nameTh: 'ไม้แปรรูปโอ๊ก', category: 'block_ore', keywords: ['wood', 'planks', 'oak', 'แผ่นไม้'] },
  { id: 'glass', nameEn: 'Glass', nameTh: 'กระจก', category: 'block_ore', keywords: ['glass', 'กระจก'] },
  { id: 'torch', nameEn: 'Torch', nameTh: 'คบเพลิง', category: 'block_ore', keywords: ['torch', 'คบเพลิง', 'ไฟ'] },

  // === Redstone / Utility (25) ===
  { id: 'redstone', nameEn: 'Redstone Dust', nameTh: 'ผงเรดสโตน', category: 'redstone_utility', keywords: ['redstone', 'เรดสโตน'] },
  { id: 'redstone_block', nameEn: 'Block of Redstone', nameTh: 'บล็อกเรดสโตน', category: 'redstone_utility', keywords: ['redstone', 'block', 'เรดสโตน'] },
  { id: 'redstone_torch', nameEn: 'Redstone Torch', nameTh: 'คบเพลิงเรดสโตน', category: 'redstone_utility', keywords: ['redstone', 'torch', 'เรดสโตน'] },
  { id: 'repeater', nameEn: 'Redstone Repeater', nameTh: 'ตัวทวนสัญญาณ', category: 'redstone_utility', keywords: ['repeater', 'redstone', 'ทวนสัญญาณ'] },
  { id: 'comparator', nameEn: 'Redstone Comparator', nameTh: 'ตัวเปรียบเทียบสัญญาณ', category: 'redstone_utility', keywords: ['comparator', 'redstone'] },
  { id: 'piston', nameEn: 'Piston', nameTh: 'ลูกสูบ', category: 'redstone_utility', keywords: ['piston', 'ลูกสูบ'] },
  { id: 'sticky_piston', nameEn: 'Sticky Piston', nameTh: 'ลูกสูบเหนียว', category: 'redstone_utility', keywords: ['sticky', 'piston', 'ลูกสูบเหนียว'] },
  { id: 'observer', nameEn: 'Observer', nameTh: 'ตัวตรวจจับบล็อก', category: 'redstone_utility', keywords: ['observer', 'redstone'] },
  { id: 'hopper', nameEn: 'Hopper', nameTh: 'กรวยดูดของ', category: 'redstone_utility', keywords: ['hopper', 'กรวย'] },
  { id: 'dropper', nameEn: 'Dropper', nameTh: 'กล่องทิ้งของ', category: 'redstone_utility', keywords: ['dropper'] },
  { id: 'dispenser', nameEn: 'Dispenser', nameTh: 'กล่องยิงของ', category: 'redstone_utility', keywords: ['dispenser'] },
  { id: 'lever', nameEn: 'Lever', nameTh: 'คันโยก', category: 'redstone_utility', keywords: ['lever', 'คันโยก'] },
  { id: 'stone_button', nameEn: 'Stone Button', nameTh: 'ปุ่มกดหิน', category: 'redstone_utility', keywords: ['button', 'ปุ่ม'] },
  { id: 'tnt', nameEn: 'TNT', nameTh: 'ระเบิด TNT', category: 'redstone_utility', keywords: ['tnt', 'ระเบิด'] },
  { id: 'chest', nameEn: 'Chest', nameTh: 'กล่องเก็บของ', category: 'redstone_utility', keywords: ['chest', 'กล่อง'] },
  { id: 'ender_chest', nameEn: 'Ender Chest', nameTh: 'กล่องเอนเดอร์', category: 'redstone_utility', keywords: ['ender', 'chest', 'กล่องเอนเดอร์'] },
  { id: 'shulker_box', nameEn: 'Shulker Box', nameTh: 'กล่องชัลเกอร์', category: 'redstone_utility', maxStack: 1, keywords: ['shulker', 'box', 'ชัลเกอร์'] },
  { id: 'crafting_table', nameEn: 'Crafting Table', nameTh: 'โต๊ะคราฟต์', category: 'redstone_utility', keywords: ['crafting', 'table', 'โต๊ะคราฟ'] },
  { id: 'furnace', nameEn: 'Furnace', nameTh: 'เตาเผา', category: 'redstone_utility', keywords: ['furnace', 'เตาเผา'] },
  { id: 'blast_furnace', nameEn: 'Blast Furnace', nameTh: 'เตาหลอมแร่', category: 'redstone_utility', keywords: ['blast', 'furnace', 'เตาหลอม'] },
  { id: 'anvil', nameEn: 'Anvil', nameTh: 'ทั่งซ่อมของ', category: 'redstone_utility', keywords: ['anvil', 'ทั่ง'] },
  { id: 'enchanting_table', nameEn: 'Enchanting Table', nameTh: 'โต๊ะ Enchant', category: 'redstone_utility', keywords: ['enchant', 'enchanting', 'table', 'โต๊ะเอนชานท์'] },
  { id: 'beacon', nameEn: 'Beacon', nameTh: 'บีคอน', category: 'redstone_utility', keywords: ['beacon', 'บีคอน', 'แสง'] },
  { id: 'rail', nameEn: 'Rail', nameTh: 'รางรถไฟ', category: 'redstone_utility', keywords: ['rail', 'ราง'] },
  { id: 'powered_rail', nameEn: 'Powered Rail', nameTh: 'รางความเร็ว', category: 'redstone_utility', keywords: ['powered', 'rail', 'รางเร่ง'] },

  // === Book / Special (20) ===
  { id: 'enchanted_book', nameEn: 'Enchanted Book', nameTh: 'สมุด Enchant', category: 'book_special', maxStack: 1, keywords: ['enchanted', 'book', 'สมุดเอนชานท์', 'สมุด'] },
  { id: 'book', nameEn: 'Book', nameTh: 'สมุด', category: 'book_special', keywords: ['book', 'สมุด'] },
  { id: 'writable_book', nameEn: 'Book and Quill', nameTh: 'สมุดปากกาขนนก', category: 'book_special', maxStack: 1, keywords: ['writable', 'book', 'quill', 'สมุดเขียน'] },
  { id: 'written_book', nameEn: 'Written Book', nameTh: 'หนังสือที่เขียนแล้ว', category: 'book_special', maxStack: 16, keywords: ['written', 'book', 'หนังสือ'] },
  { id: 'nether_star', nameEn: 'Nether Star', nameTh: 'ดาวเนเธอร์', category: 'book_special', keywords: ['nether', 'star', 'ดาว', 'บีคอน'] },
  { id: 'eye_of_ender', nameEn: 'Eye of Ender', nameTh: 'ดวงตาเอนเดอร์', category: 'book_special', keywords: ['eye', 'ender', 'ตาเอนเดอร์'] },
  { id: 'blaze_rod', nameEn: 'Blaze Rod', nameTh: 'แท่งเบลซ', category: 'book_special', keywords: ['blaze', 'rod', 'เบลซ'] },
  { id: 'blaze_powder', nameEn: 'Blaze Powder', nameTh: 'ผงเบลซ', category: 'book_special', keywords: ['blaze', 'powder', 'เบลซ'] },
  { id: 'ghast_tear', nameEn: 'Ghast Tear', nameTh: 'น้ำตาแกสต์', category: 'book_special', keywords: ['ghast', 'tear', 'น้ำตา'] },
  { id: 'breeze_rod', nameEn: 'Breeze Rod', nameTh: 'แท่งบรีซ', category: 'book_special', keywords: ['breeze', 'rod', '1.21'] },
  { id: 'heavy_core', nameEn: 'Heavy Core', nameTh: 'แกนเหล็กหนัก', category: 'book_special', keywords: ['heavy', 'core', 'mace', '1.21'] },
  { id: 'saddle', nameEn: 'Saddle', nameTh: 'อานม้า', category: 'book_special', maxStack: 1, keywords: ['saddle', 'อาน'] },
  { id: 'lead', nameEn: 'Lead', nameTh: 'เชือกจูง', category: 'book_special', keywords: ['lead', 'เชือกจูง'] },
  { id: 'name_tag', nameEn: 'Name Tag', nameTh: 'ป้ายชื่อ', category: 'book_special', keywords: ['name', 'tag', 'ป้ายชื่อ'] },
  { id: 'compass', nameEn: 'Compass', nameTh: 'เข็มทิศ', category: 'book_special', keywords: ['compass', 'เข็มทิศ'] },
  { id: 'recovery_compass', nameEn: 'Recovery Compass', nameTh: 'เข็มทิศจุดตาย', category: 'book_special', keywords: ['recovery', 'compass', 'เข็มทิศ'] },
  { id: 'clock', nameEn: 'Clock', nameTh: 'นาฬิกา', category: 'book_special', keywords: ['clock', 'นาฬิกา'] },
  { id: 'map', nameEn: 'Empty Map', nameTh: 'แผนที่เปล่า', category: 'book_special', keywords: ['map', 'แผนที่'] },
  { id: 'music_disc_cat', nameEn: 'Music Disc (Cat)', nameTh: 'แผ่นเสียง', category: 'book_special', maxStack: 1, keywords: ['music', 'disc', 'แผ่นเสียง'] },
  { id: 'trial_key', nameEn: 'Trial Key', nameTh: 'กุญแจห้องทดสอบ', category: 'book_special', keywords: ['trial', 'key', 'กุญแจ', '1.21'] },
];

export const MC_ENCHANTMENT_CATALOG: ReadonlyArray<CatalogEnchantment> = [
  // General
  { id: 'unbreaking', nameEn: 'Unbreaking', nameTh: 'ทนทาน', maxLevel: 3, category: 'general', keywords: ['unbreaking', 'ทนทาน', 'durability'] },
  { id: 'mending', nameEn: 'Mending', nameTh: 'ซ่อมอัตโนมัติ (XP)', maxLevel: 1, singleLevel: true, category: 'general', keywords: ['mending', 'ซ่อม', 'xp'] },
  { id: 'vanishing_curse', nameEn: 'Curse of Vanishing', nameTh: 'คำสาปสูญสลาย', maxLevel: 1, singleLevel: true, category: 'general', keywords: ['vanishing', 'curse', 'คำสาป'] },
  { id: 'binding_curse', nameEn: 'Curse of Binding', nameTh: 'คำสาปติดตัว', maxLevel: 1, singleLevel: true, category: 'general', keywords: ['binding', 'curse', 'คำสาป'] },

  // Weapon
  { id: 'sharpness', nameEn: 'Sharpness', nameTh: 'ตีแรง (ทั่วไป)', maxLevel: 5, category: 'weapon', keywords: ['sharpness', 'คม', 'ตีแรง', 'ดาเมจ'] },
  { id: 'smite', nameEn: 'Smite', nameTh: 'ตีแรงใส่มอนผีดิบ', maxLevel: 5, category: 'weapon', keywords: ['smite', 'undead', 'ผีดิบ'] },
  { id: 'bane_of_arthropods', nameEn: 'Bane of Arthropods', nameTh: 'ตีแรงใส่แมลง', maxLevel: 5, category: 'weapon', keywords: ['bane', 'arthropods', 'แมงมุม', 'แมลง'] },
  { id: 'knockback', nameEn: 'Knockback', nameTh: 'กระเด็น', maxLevel: 2, category: 'weapon', keywords: ['knockback', 'กระเด็น'] },
  { id: 'fire_aspect', nameEn: 'Fire Aspect', nameTh: 'ติดไฟ', maxLevel: 2, category: 'weapon', keywords: ['fire', 'aspect', 'ไฟ', 'เผา'] },
  { id: 'looting', nameEn: 'Looting', nameTh: 'ดรอปของเยอะ', maxLevel: 3, category: 'weapon', keywords: ['looting', 'ดรอป', 'มอน'] },
  { id: 'sweeping_edge', nameEn: 'Sweeping Edge', nameTh: 'ฟันกวาดวงกว้าง', maxLevel: 3, category: 'weapon', keywords: ['sweeping', 'edge', 'ฟันกวาด'] },

  // Mace (1.21)
  { id: 'density', nameEn: 'Density', nameTh: 'ทุบแรงจากที่สูง', maxLevel: 5, category: 'mace', keywords: ['density', 'mace', 'ทุบ'] },
  { id: 'breach', nameEn: 'Breach', nameTh: 'เจาะเกราะ (Mace)', maxLevel: 4, category: 'mace', keywords: ['breach', 'เจาะเกราะ', 'mace'] },
  { id: 'wind_burst', nameEn: 'Wind Burst', nameTh: 'แรงลมดีดตัว', maxLevel: 3, category: 'mace', keywords: ['wind', 'burst', 'ลม', 'mace'] },

  // Tool
  { id: 'efficiency', nameEn: 'Efficiency', nameTh: 'ขุดเร็ว', maxLevel: 5, category: 'tool', keywords: ['efficiency', 'ขุดเร็ว', 'เร็ว'] },
  { id: 'silk_touch', nameEn: 'Silk Touch', nameTh: 'ขุดทั้งบล็อกเดิม', maxLevel: 1, singleLevel: true, category: 'tool', keywords: ['silk', 'touch', 'ขุดบล็อก'] },
  { id: 'fortune', nameEn: 'Fortune', nameTh: 'โชคดี (ขุดแร่คูณ)', maxLevel: 3, category: 'tool', keywords: ['fortune', 'คูณแร่', 'โชคดี'] },
  { id: 'luck_of_the_sea', nameEn: 'Luck of the Sea', nameTh: 'โชคดีแห่งท้องทะเล', maxLevel: 3, category: 'tool', keywords: ['luck', 'sea', 'ตกปลา'] },
  { id: 'lure', nameEn: 'Lure', nameTh: 'ปลาติดเบ็ดเร็ว', maxLevel: 3, category: 'tool', keywords: ['lure', 'ตกปลา', 'เบ็ด'] },

  // Armor
  { id: 'protection', nameEn: 'Protection', nameTh: 'ป้องกันทั่วไป', maxLevel: 4, category: 'armor', keywords: ['protection', 'prot', 'ป้องกัน', 'เกราะ'] },
  { id: 'fire_protection', nameEn: 'Fire Protection', nameTh: 'กันไฟ', maxLevel: 4, category: 'armor', keywords: ['fire', 'protection', 'กันไฟ'] },
  { id: 'feather_falling', nameEn: 'Feather Falling', nameTh: 'กันตกจากที่สูง', maxLevel: 4, category: 'armor', keywords: ['feather', 'falling', 'กันตก'] },
  { id: 'blast_protection', nameEn: 'Blast Protection', nameTh: 'กันระเบิด', maxLevel: 4, category: 'armor', keywords: ['blast', 'protection', 'กันระเบิด'] },
  { id: 'projectile_protection', nameEn: 'Projectile Protection', nameTh: 'กันลูกธนู', maxLevel: 4, category: 'armor', keywords: ['projectile', 'protection', 'กันธนู'] },
  { id: 'respiration', nameEn: 'Respiration', nameTh: 'หายใจใต้น้ำ', maxLevel: 3, category: 'armor', keywords: ['respiration', 'หายใจใต้น้ำ', 'ดำน้ำ'] },
  { id: 'aqua_affinity', nameEn: 'Aqua Affinity', nameTh: 'ขุดใต้น้ำเร็ว', maxLevel: 1, singleLevel: true, category: 'armor', keywords: ['aqua', 'affinity', 'ขุดใต้น้ำ'] },
  { id: 'thorns', nameEn: 'Thorns', nameTh: 'สะท้อนดาเมจ', maxLevel: 3, category: 'armor', keywords: ['thorns', 'หนาม', 'สะท้อน'] },
  { id: 'depth_strider', nameEn: 'Depth Strider', nameTh: 'ว่ายน้ำเร็ว', maxLevel: 3, category: 'armor', keywords: ['depth', 'strider', 'ว่ายน้ำเร็ว'] },
  { id: 'frost_walker', nameEn: 'Frost Walker', nameTh: 'เดินบนน้ำแข็ง', maxLevel: 2, category: 'armor', keywords: ['frost', 'walker', 'น้ำแข็ง'] },
  { id: 'soul_speed', nameEn: 'Soul Speed', nameTh: 'วิ่งบนทรายวิญญาณเร็ว', maxLevel: 3, category: 'armor', keywords: ['soul', 'speed', 'วิญญาณ'] },
  { id: 'swift_sneak', nameEn: 'Swift Sneak', nameTh: 'ย่องเร็ว', maxLevel: 3, category: 'armor', keywords: ['swift', 'sneak', 'ย่องเร็ว'] },

  // Ranged
  { id: 'power', nameEn: 'Power', nameTh: 'ยิงธนูแรง', maxLevel: 5, category: 'ranged', keywords: ['power', 'ธนูแรง'] },
  { id: 'punch', nameEn: 'Punch', nameTh: 'ธนูกระเด็น', maxLevel: 2, category: 'ranged', keywords: ['punch', 'ธนูกระเด็น'] },
  { id: 'flame', nameEn: 'Flame', nameTh: 'ลูกธนูติดไฟ', maxLevel: 1, singleLevel: true, category: 'ranged', keywords: ['flame', 'ธนูไฟ'] },
  { id: 'infinity', nameEn: 'Infinity', nameTh: 'ลูกธนูไม่จำกัด', maxLevel: 1, singleLevel: true, category: 'ranged', keywords: ['infinity', 'ธนูไม่หมด'] },
  { id: 'multishot', nameEn: 'Multishot', nameTh: 'ยิง 3 ดอก (หน้าไม้)', maxLevel: 1, singleLevel: true, category: 'ranged', keywords: ['multishot', 'หน้าไม้'] },
  { id: 'quick_charge', nameEn: 'Quick Charge', nameTh: 'ขึ้นสายเร็ว', maxLevel: 3, category: 'ranged', keywords: ['quick', 'charge', 'หน้าไม้เร็ว'] },
  { id: 'piercing', nameEn: 'Piercing', nameTh: 'ยิงทะลุ (หน้าไม้)', maxLevel: 4, category: 'ranged', keywords: ['piercing', 'ยิงทะลุ'] },

  // Trident
  { id: 'loyalty', nameEn: 'Loyalty', nameTh: 'ตรีศูลบินกลับ', maxLevel: 3, category: 'trident', keywords: ['loyalty', 'ตรีศูลกลับ'] },
  { id: 'impaling', nameEn: 'Impaling', nameTh: 'แทงสัตว์น้ำแรง', maxLevel: 5, category: 'trident', keywords: ['impaling', 'ตรีศูล'] },
  { id: 'riptide', nameEn: 'Riptide', nameTh: 'พุ่งตัวในน้ำ/ฝน', maxLevel: 3, category: 'trident', keywords: ['riptide', 'พุ่งตัว', 'ตรีศูล'] },
  { id: 'channeling', nameEn: 'Channeling', nameTh: 'เรียกสายฟ้า', maxLevel: 1, singleLevel: true, category: 'trident', keywords: ['channeling', 'สายฟ้า'] },
];

const ITEM_BY_ID = new Map<string, CatalogItem>(
  MC_ITEM_CATALOG.map((item) => [item.id, item]),
);

const ENCHANT_BY_ID = new Map<string, CatalogEnchantment>(
  MC_ENCHANTMENT_CATALOG.map((e) => [e.id, e]),
);

const SINGLE_LEVEL_ENCHANTS = new Set(
  MC_ENCHANTMENT_CATALOG.filter((e) => e.singleLevel).map((e) => e.id),
);

const EXTRA_MAX_DURABILITY: Record<string, number> = {
  wooden_pickaxe: 59,
  wooden_axe: 59,
  wooden_shovel: 59,
  wooden_hoe: 59,
  stone_axe: 131,
  stone_shovel: 131,
  stone_hoe: 131,
  iron_hoe: 250,
  golden_shovel: 32,
  golden_hoe: 32,
  chainmail_helmet: 165,
  chainmail_chestplate: 240,
  chainmail_leggings: 225,
  chainmail_boots: 195,
  carrot_on_a_stick: 25,
  warped_fungus_on_a_stick: 100,
};

export function normalizeMcShortId(id: string): string {
  const clean = String(id || '').trim().toLowerCase();
  return clean.startsWith('minecraft:') ? clean.slice('minecraft:'.length) : clean;
}

export function isValidMcResourceId(value: string): boolean {
  const trimmed = String(value || '').trim().toLowerCase();
  return trimmed.length > 0 && trimmed.length <= 128 && MC_RESOURCE_ID_RE.test(trimmed);
}

export function getItemCatalogEntry(itemId: string): CatalogItem | undefined {
  return ITEM_BY_ID.get(normalizeMcShortId(itemId));
}

export function getItemMaxDurability(itemId: string): number | undefined {
  const short = normalizeMcShortId(itemId);
  return ITEM_BY_ID.get(short)?.maxDurability ?? EXTRA_MAX_DURABILITY[short];
}

export function getEnchantCatalogEntry(enchantId: string): CatalogEnchantment | undefined {
  return ENCHANT_BY_ID.get(normalizeMcShortId(enchantId));
}

export function searchCatalogItems(
  query: string,
  category: 'all' | ItemCatalogCategory = 'all',
): CatalogItem[] {
  const needle = String(query || '').trim().toLowerCase();
  return MC_ITEM_CATALOG.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!needle) return true;
    return (
      item.id.includes(needle) ||
      item.nameEn.toLowerCase().includes(needle) ||
      item.nameTh.toLowerCase().includes(needle) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(needle))
    );
  });
}

export function searchEnchantments(query: string): CatalogEnchantment[] {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [...MC_ENCHANTMENT_CATALOG];
  return MC_ENCHANTMENT_CATALOG.filter(
    (ench) =>
      ench.id.includes(needle) ||
      ench.nameEn.toLowerCase().includes(needle) ||
      ench.nameTh.toLowerCase().includes(needle) ||
      ench.keywords.some((kw) => kw.toLowerCase().includes(needle)),
  );
}

export function formatRomanNumeral(level: number): string {
  const table: Array<[number, string]> = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = Math.trunc(level);
  if (rem <= 0 || rem > 50) return String(level);
  let out = '';
  for (const [v, s] of table) {
    while (rem >= v) {
      out += s;
      rem -= v;
    }
  }
  return out;
}

export function formatEnchantDisplay(enchant: InventoryEnchantment): string {
  const clean = normalizeMcShortId(enchant.id);
  const catalog = ENCHANT_BY_ID.get(clean);
  const title =
    catalog?.nameEn ??
    clean
      .split('_')
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ');
  if (enchant.level === 1 && SINGLE_LEVEL_ENCHANTS.has(clean)) {
    return title;
  }
  return `${title} ${formatRomanNumeral(enchant.level)}`;
}

export function formatEnchantListDisplay(enchants?: InventoryEnchantment[]): string {
  if (!enchants || enchants.length === 0) return '';
  return enchants.map(formatEnchantDisplay).join(', ');
}

export function formatDimensionLabel(dimension: string | null | undefined): string {
  if (!dimension) return 'ไม่ทราบมิติ';
  const short = normalizeMcShortId(dimension);
  if (short === 'overworld') return 'Overworld';
  if (short === 'the_nether' || short === 'nether') return 'Nether';
  if (short === 'the_end' || short === 'end') return 'The End';
  return short;
}
