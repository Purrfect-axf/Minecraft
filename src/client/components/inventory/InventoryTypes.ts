import type {
  InventoryContainer,
  InventoryEnchantment,
  InventorySlotItem,
} from '../../../shared/types.ts';
import type { McTextColorId } from '../../lib/mc-item-catalog.ts';

export type InventorySubTab = 'inventory' | 'enderchest' | 'history' | 'snapshots';

export interface InventoryClipboardItem {
  sourcePlayer: string;
  sourceContainer: InventoryContainer;
  sourceSlot: number;
  itemId: string;
  count: number;
  enchanted: boolean;
  customName?: string;
}

export interface SelectedSlotRef {
  container: InventoryContainer;
  slot: number;
}

export interface ContextMenuState {
  mode: 'desktop' | 'mobile-sheet';
  x: number;
  y: number;
  container: InventoryContainer;
  slot: number;
  item: InventorySlotItem | null;
}

export interface ItemEnchantDraft {
  customName: string | null;
  customNameColor: McTextColorId;
  unbreakable: boolean;
  repair: boolean;
  enchantments: InventoryEnchantment[];
}

export function getSlotDisplayLabel(
  container: InventoryContainer,
  slot: number,
): string {
  if (container === 'enderchest') {
    return `Ender Chest #${slot}`;
  }
  switch (slot) {
    case 103:
      return 'หมวก (#103)';
    case 102:
      return 'เสื้อ (#102)';
    case 101:
      return 'กางเกง (#101)';
    case 100:
      return 'รองเท้า (#100)';
    case -106:
      return 'มือซ้าย (#-106)';
    default:
      return slot >= 0 && slot <= 8 ? `Hotbar #${slot}` : `ช่อง #${slot}`;
  }
}
