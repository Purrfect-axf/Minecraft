import React, { useEffect, useRef } from 'react';
import { Icons } from '../../lib/icons.tsx';
import { normalizeMcShortId } from '../../lib/mc-item-catalog.ts';
import { MinecraftItemIcon } from '../MinecraftItemIcon.tsx';
import {
  type ContextMenuState,
  type InventoryClipboardItem,
  getSlotDisplayLabel,
} from './InventoryTypes.ts';

export type SlotContextAction =
  | 'inspect'
  | 'edit'
  | 'set-count'
  | 'repair'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'move'
  | 'transfer'
  | 'confiscate'
  | 'delete'
  | 'place'
  | 'copy-give';

interface MenuItemDef {
  id: SlotContextAction;
  label: string;
  hint?: string;
  danger?: boolean;
  primary?: boolean;
  dividerBefore?: boolean;
  icon: React.ReactNode;
}

export function InventoryContextMenu({
  state,
  isOfflineReadOnly,
  clipboard,
  onAction,
  onClose,
}: {
  state: ContextMenuState | null;
  isOfflineReadOnly: boolean;
  clipboard: InventoryClipboardItem | null;
  onAction: (action: SlotContextAction, state: ContextMenuState) => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!state) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById('confirm-dialog-title')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onScroll = () => {
      if (state.mode === 'desktop') onClose();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [state, onClose]);

  if (!state) return null;

  const { item, slot, container, mode } = state;
  const slotLabel = getSlotDisplayLabel(container, slot);

  const items: MenuItemDef[] = [];
  if (isOfflineReadOnly) {
    if (item) {
      items.push(
        {
          id: 'inspect',
          label: 'ดูรายละเอียด (Inspect)',
          icon: <Icons.Eye size={14} />,
        },
        {
          id: 'copy-give',
          label: 'คัดลอกคำสั่ง /give',
          icon: <Icons.Copy size={14} />,
        },
      );
    }
  } else if (item) {
    items.push(
      {
        id: 'inspect',
        label: 'ดูรายละเอียด (Inspect)',
        icon: <Icons.Eye size={14} />,
      },
      {
        id: 'edit',
        label: 'ตั้งชื่อ & Enchant...',
        icon: <Icons.Sparkles size={14} />,
      },
      {
        id: 'set-count',
        label: 'เปลี่ยนจำนวน (1–64)...',
        icon: <Icons.Edit size={14} />,
      },
    );
    if (item.damage && item.damage > 0) {
      items.push({
        id: 'repair',
        label: `ซ่อมเต็ม (Repair -${item.damage})`,
        icon: <Icons.Wrench size={14} />,
      });
    }
    items.push({
      id: 'copy',
      label: 'คัดลอกไอเทม',
      dividerBefore: true,
      icon: <Icons.Copy size={14} />,
    });
    if (clipboard) {
      items.push({
        id: 'paste',
        label: 'วางทับด้วยไอเทมที่คัดลอก',
        hint: `${normalizeMcShortId(clipboard.itemId)} x${clipboard.count}`,
        primary: true,
        icon: <Icons.Clipboard size={14} />,
      });
    }
    items.push(
      {
        id: 'duplicate',
        label: 'ทำซ้ำลงช่องว่าง (Duplicate)',
        icon: <Icons.Layers size={14} />,
      },
      {
        id: 'move',
        label: 'ย้ายไปช่อง... (Inventory / Ender Chest)',
        icon: <Icons.ArrowLeftRight size={14} />,
      },
      {
        id: 'transfer',
        label: 'ส่งให้ผู้เล่นอื่น (Transfer)...',
        icon: <Icons.Send size={14} />,
      },
      {
        id: 'confiscate',
        label: 'ยึดเข้าคลังประวัติ (Confiscate)',
        dividerBefore: true,
        icon: <Icons.ShieldAlert size={14} />,
      },
      {
        id: 'delete',
        label: 'ลบไอเทม (Delete)',
        danger: true,
        icon: <Icons.Trash size={14} />,
      },
    );
  } else {
    if (clipboard) {
      items.push({
        id: 'paste',
        label: 'วางไอเทมที่คัดลอก',
        hint: `${normalizeMcShortId(clipboard.itemId)} x${clipboard.count}`,
        primary: true,
        icon: <Icons.Clipboard size={14} />,
      });
    }
    items.push({
      id: 'place',
      label: 'เสกไอเทมใส่ช่องนี้...',
      icon: <Icons.Plus size={14} />,
    });
  }

  const headerNode = item ? (
    <div className="flex items-center gap-2.5 px-3 py-2 border-b border-slate-800">
      <MinecraftItemIcon
        itemId={item.id}
        size={24}
        enchanted={Boolean(item.enchanted)}
      />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-slate-100 truncate">
          {item.customName || normalizeMcShortId(item.id)}{' '}
          <span className="text-amber-300 tabular-nums">x{item.count}</span>
        </div>
        <div className="text-[11px] text-slate-400 truncate">
          {slotLabel} • {normalizeMcShortId(item.id)}
        </div>
      </div>
    </div>
  ) : (
    <div className="px-3 py-2 border-b border-slate-800">
      <div className="text-xs font-semibold text-slate-200">ช่องว่าง</div>
      <div className="text-[11px] text-slate-400">{slotLabel}</div>
    </div>
  );

  const listNode = (
    <div className="p-1.5 space-y-0.5" role="menu" aria-label="เมนูจัดการช่องไอเทม">
      {items.length === 0 ? (
        <div className="px-3 py-2.5 text-xs text-slate-400">
          อ่านอย่างเดียวขณะออฟไลน์
        </div>
      ) : (
        items.map((entry) => (
          <React.Fragment key={entry.id}>
            {entry.dividerBefore ? (
              <div className="my-1 border-t border-slate-800/90" />
            ) : null}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onAction(entry.id, state);
              }}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left text-xs font-medium transition-colors min-h-[38px] lg:min-h-[34px] ${
                entry.danger
                  ? 'text-red-300 hover:bg-red-500/15 hover:text-red-200'
                  : entry.primary
                    ? 'text-sky-200 hover:bg-sky-500/15 hover:text-sky-100'
                    : 'text-slate-200 hover:bg-slate-800/80 hover:text-white'
              }`}
            >
              <span
                className={
                  entry.danger
                    ? 'text-red-400'
                    : entry.primary
                      ? 'text-sky-400'
                      : 'text-slate-400'
                }
              >
                {entry.icon}
              </span>
              <span className="flex-1 truncate">{entry.label}</span>
              {entry.hint ? (
                <span className="text-[10px] text-slate-400 truncate max-w-[96px]">
                  {entry.hint}
                </span>
              ) : null}
            </button>
          </React.Fragment>
        ))
      )}
    </div>
  );

  if (mode === 'mobile-sheet') {
    return (
      <div
        className="inv-bottom-sheet-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div ref={menuRef} className="inv-bottom-sheet pb-4">
          <div className="flex items-center justify-between pr-2">
            <div className="flex-1 min-w-0">{headerNode}</div>
            <button
              type="button"
              className="btn-icon shrink-0"
              onClick={onClose}
              aria-label="ปิดเมนู"
            >
              <Icons.X size={16} />
            </button>
          </div>
          <div className="p-2">{listNode}</div>
        </div>
      </div>
    );
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuWidth = 264;
  const estHeight = Math.min(460, 72 + items.length * 38);
  const clampedLeft = Math.max(8, Math.min(state.x, vw - menuWidth - 8));
  const clampedTop = Math.max(8, Math.min(state.y, vh - estHeight - 8));

  return (
    <div
      ref={menuRef}
      style={{ left: clampedLeft, top: clampedTop, width: menuWidth }}
      className="inv-context-menu rounded-lg border border-slate-700 bg-[#121923] shadow-2xl overflow-hidden"
    >
      {headerNode}
      {listNode}
    </div>
  );
}
