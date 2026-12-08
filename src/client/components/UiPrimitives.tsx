import React, { useEffect, useState } from 'react';
import type { FormatSpan, ServerLifecycleState } from '../../shared/types.ts';
import { useTactilePress } from '../hooks/useTactilePress.ts';

export function StatusBadge({
  state,
  compact = false,
}: {
  state: ServerLifecycleState;
  compact?: boolean;
}) {
  const map: Record<
    ServerLifecycleState,
    { label: string; color: string; bg: string; border: string }
  > = {
    online: {
      label: 'ออนไลน์',
      color: 'var(--status-online)',
      bg: 'var(--status-online-bg)',
      border: 'var(--status-online-border)',
    },
    starting: {
      label: 'กำลังเปิด...',
      color: 'var(--status-starting)',
      bg: 'var(--status-starting-bg)',
      border: 'var(--status-starting-border)',
    },
    stopping: {
      label: 'กำลังปิด...',
      color: 'var(--status-stopping)',
      bg: 'var(--status-stopping-bg)',
      border: 'var(--status-stopping-border)',
    },
    crashed: {
      label: 'ล่ม (Crashed)',
      color: 'var(--status-crashed)',
      bg: 'var(--status-crashed-bg)',
      border: 'var(--status-crashed-border)',
    },
    'backing-up': {
      label: 'กำลัง Backup',
      color: 'var(--status-backup)',
      bg: 'var(--status-backup-bg)',
      border: 'var(--status-backup-border)',
    },
    offline: {
      label: 'ปิดอยู่',
      color: 'var(--status-offline)',
      bg: 'var(--status-offline-bg)',
      border: 'var(--status-offline-border)',
    },
  };

  const info = map[state] || map.offline;
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap"
      style={{
        color: info.color,
        backgroundColor: info.bg,
        border: `1px solid ${info.border}`,
        padding: compact ? '2px 8px' : '3px 10px',
        fontSize: compact ? '0.75rem' : '0.8125rem',
      }}
    >
      <span
        className="w-2 h-2 rounded-full shrink-0"
        style={{ backgroundColor: info.color }}
      />
      <span>{info.label}</span>
    </span>
  );
}

export function StatusDot({ state }: { state: ServerLifecycleState }) {
  const colorMap: Record<ServerLifecycleState, string> = {
    online: 'var(--status-online)',
    starting: 'var(--status-starting)',
    stopping: 'var(--status-stopping)',
    crashed: 'var(--status-crashed)',
    'backing-up': 'var(--status-backup)',
    offline: 'var(--status-offline)',
  };
  return (
    <span
      className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
      style={{ backgroundColor: colorMap[state] || colorMap.offline }}
      aria-hidden="true"
    />
  );
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const AVATAR_SKIN_TONES = ['#f3cfb3', '#e0ac84', '#c68652', '#8d5524', '#ffd8be'];
const AVATAR_ACCENTS = ['#3b82f6', '#22c55e', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4'];

export function PixelAvatar({
  name,
  size = 48,
}: {
  name: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [name]);

  const seed = hashString(name.toLowerCase());
  const bg = AVATAR_SKIN_TONES[seed % AVATAR_SKIN_TONES.length];
  const hair = AVATAR_ACCENTS[(seed >>> 4) % AVATAR_ACCENTS.length];
  const eyes = '#0f172a';

  if (failed || !name) {
    // Symmetric 8x8 deterministic pixel face fallback (no broken image)
    const cells: React.ReactElement[] = [];
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 4; x++) {
        const bit = (seed >>> ((y * 4 + x) % 24)) & 1;
        const isHair = y <= 1 || (y === 2 && (x === 0 || bit === 1));
        const isEye = y === 4 && x === 1;
        const isMouth = y === 6 && x >= 2;
        const fill = isHair ? hair : isEye ? eyes : isMouth ? '#7c2d12' : bg;
        if (fill !== bg) {
          cells.push(<rect key={`${x}-${y}-l`} x={x} y={y} width="1" height="1" fill={fill} />);
          cells.push(<rect key={`${x}-${y}-r`} x={7 - x} y={y} width="1" height="1" fill={fill} />);
        }
      }
    }
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 8 8"
        className="pixel-art shrink-0 rounded-md border"
        style={{ borderColor: 'var(--border-default)', backgroundColor: bg }}
        aria-label={`อวตาร ${name}`}
      >
        {cells}
      </svg>
    );
  }

  return (
    <img
      src={`https://mc-heads.net/avatar/${encodeURIComponent(name)}/${size}`}
      alt={name}
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      className="pixel-art shrink-0 rounded-md border object-cover"
      style={{
        width: size,
        height: size,
        borderColor: 'var(--border-default)',
        backgroundColor: 'var(--bg-elevated)',
      }}
    />
  );
}

export function GpuProgressBar({
  percent,
  indeterminate = false,
  color,
  label,
}: {
  percent?: number;
  indeterminate?: boolean;
  color?: string;
  label?: string;
}) {
  const ratio = Math.max(0, Math.min(1, (percent ?? 0) / 100));
  return (
    <div
      className="progress-track"
      role="progressbar"
      aria-label={label || 'ความคืบหน้า'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(ratio * 100)}
    >
      {indeterminate ? (
        <div
          className="progress-fill--indeterminate"
          style={color ? { backgroundColor: color } : undefined}
        />
      ) : (
        <div
          className="progress-fill"
          style={
            {
              '--progress': String(ratio),
              ...(color ? { backgroundColor: color } : {}),
            } as React.CSSProperties
          }
        />
      )}
    </div>
  );
}

export function TactileButton({
  className = 'btn btn-secondary',
  pending = false,
  pendingText,
  disabled,
  children,
  onPointerDown,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  pending?: boolean;
  pendingText?: string;
}) {
  const handlePress = useTactilePress();
  return (
    <button
      {...rest}
      disabled={Boolean(disabled || pending)}
      aria-busy={pending ? 'true' : undefined}
      className={`${className} ${pending ? 'is-pending' : ''}`}
      onPointerDown={(e) => {
        handlePress(e);
        onPointerDown?.(e);
      }}
    >
      {pending ? (
        <>
          <span className="spinner" aria-hidden="true" />
          <span>{pendingText || children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

export function RenderFormatSpans({
  spans,
  defaultColor,
}: {
  spans: FormatSpan[];
  defaultColor?: string;
}) {
  if (!spans.length) return null;
  return (
    <>
      {spans.map((span, idx) => {
        const decorations: string[] = [];
        if (span.underline) decorations.push('underline');
        if (span.strikethrough) decorations.push('line-through');
        return (
          <span
            key={idx}
            style={{
              color: span.color || defaultColor,
              fontWeight: span.bold ? 700 : undefined,
              fontStyle: span.italic ? 'italic' : undefined,
              textDecoration: decorations.length ? decorations.join(' ') : undefined,
              opacity: span.obfuscated ? 0.78 : undefined,
            }}
          >
            {span.text}
          </span>
        );
      })}
    </>
  );
}
