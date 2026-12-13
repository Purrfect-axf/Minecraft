import React, { useEffect, useState } from 'react';
import { buildApiUrl } from '../lib/api.ts';

type ItemCategory =
  | 'weapon_tool'
  | 'armor'
  | 'ranged'
  | 'potion'
  | 'food'
  | 'book'
  | 'block';

function classifyMinecraftItem(shortId: string): ItemCategory {
  const id = shortId.toLowerCase();
  if (
    /(_sword|_axe|_pickaxe|_shovel|_hoe|_mace|shears|flint_and_steel|fishing_rod)$/.test(
      id,
    )
  ) {
    return 'weapon_tool';
  }
  if (/(_helmet|_chestplate|_leggings|_boots|elytra|shield|totem_of_undying)$/.test(id)) {
    return 'armor';
  }
  if (/^(bow|crossbow|trident|spectral_arrow|tipped_arrow|arrow)$/.test(id)) {
    return 'ranged';
  }
  if (/(potion|glass_bottle|experience_bottle|honey_bottle|dragon_breath)/.test(id)) {
    return 'potion';
  }
  if (
    /(apple|bread|beef|steak|porkchop|chicken|mutton|rabbit|cod|salmon|carrot|potato|beetroot|cookie|cake|pie|stew|soup|berries|melon_slice|chorus_fruit)/.test(
      id,
    )
  ) {
    return 'food';
  }
  if (/(book|written_book|writable_book|enchanted_book)/.test(id)) {
    return 'book';
  }
  return 'block';
}

function CategoryFallbackSvg({
  category,
  size,
}: {
  category: ItemCategory;
  size: number;
}) {
  const common = {
    width: Math.max(14, Math.round(size * 0.78)),
    height: Math.max(14, Math.round(size * 0.78)),
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };

  switch (category) {
    case 'weapon_tool':
      return (
        <svg {...common} className="text-blue-300">
          <path d="M14.5 17.5 3 6V3h3l11.5 11.5" />
          <path d="M13 19l6-6" />
          <path d="M16 16l4 4" />
          <path d="M19 21l2-2" />
        </svg>
      );
    case 'armor':
      return (
        <svg {...common} className="text-indigo-300">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
      );
    case 'ranged':
      return (
        <svg {...common} className="text-amber-300">
          <path d="M5 19L19 5" />
          <path d="M12 5h7v7" />
          <path d="M4 15c2 2.5 4.5 4 7 5" />
          <path d="M9 4c-2.5 2-4 4.5-5 7" />
        </svg>
      );
    case 'potion':
      return (
        <svg {...common} className="text-fuchsia-300">
          <path d="M10 2v4l-5 9a4 4 0 0 0 3.5 6h7a4 4 0 0 0 3.5-6l-5-9V2" />
          <path d="M8.5 2h7" />
          <path d="M7 15h10" />
        </svg>
      );
    case 'food':
      return (
        <svg {...common} className="text-emerald-300">
          <path d="M12 6c2.5-2 6-1 6 3 0 5-3.5 11-6 11s-6-6-6-11c0-4 3.5-5 6-3z" />
          <path d="M12 2c0 2 1 3 2 4" />
        </svg>
      );
    case 'book':
      return (
        <svg {...common} className="text-purple-300">
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
        </svg>
      );
    default:
      return (
        <svg {...common} className="text-slate-300">
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
          <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
          <line x1="12" y1="22.08" x2="12" y2="12" />
        </svg>
      );
  }
}

export function MinecraftItemIcon({
  itemId,
  size = 28,
  enchanted = false,
  className = '',
}: {
  itemId: string;
  size?: number;
  enchanted?: boolean;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [itemId]);

  const trimmed = String(itemId || '').trim().toLowerCase();
  const isModdedNamespace =
    trimmed.includes(':') && !trimmed.startsWith('minecraft:');
  const shortId = trimmed.startsWith('minecraft:')
    ? trimmed.slice('minecraft:'.length)
    : trimmed.includes(':')
      ? trimmed.slice(trimmed.indexOf(':') + 1)
      : trimmed;

  const canFetchIcon =
    !isModdedNamespace && /^[a-z0-9_]+$/.test(shortId) && !imgFailed;
  const category = classifyMinecraftItem(shortId);

  return (
    <span
      className={`mc-item-icon-wrap shrink-0 ${
        enchanted ? 'mc-enchant-glint' : ''
      } ${className}`}
      style={{ width: size, height: size }}
    >
      {canFetchIcon ? (
        <img
          src={buildApiUrl(`/api/items/icon/${encodeURIComponent(shortId)}`)}
          alt={shortId}
          width={size}
          height={size}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="pixel-art w-full h-full object-contain select-none relative z-[1]"
        />
      ) : (
        <span className="relative z-[1] flex items-center justify-center">
          <CategoryFallbackSvg category={category} size={size} />
        </span>
      )}
    </span>
  );
}
