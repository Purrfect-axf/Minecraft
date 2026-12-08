import type { FormatSpan } from './types.ts';

export const MC_COLOR_PALETTE: Record<string, { hex: string; name: string }> = {
  '0': { hex: '#000000', name: 'Black' },
  '1': { hex: '#0000aa', name: 'Dark Blue' },
  '2': { hex: '#00aa00', name: 'Dark Green' },
  '3': { hex: '#00aaaa', name: 'Dark Aqua' },
  '4': { hex: '#aa0000', name: 'Dark Red' },
  '5': { hex: '#aa00aa', name: 'Dark Purple' },
  '6': { hex: '#ffaa00', name: 'Gold' },
  '7': { hex: '#aaaaaa', name: 'Gray' },
  '8': { hex: '#555555', name: 'Dark Gray' },
  '9': { hex: '#5555ff', name: 'Blue' },
  a: { hex: '#55ff55', name: 'Green' },
  b: { hex: '#55ffff', name: 'Aqua' },
  c: { hex: '#ff5555', name: 'Red' },
  d: { hex: '#ff55ff', name: 'Light Purple' },
  e: { hex: '#ffff55', name: 'Yellow' },
  f: { hex: '#ffffff', name: 'White' },
};

/** Contrast-tuned 16-color palette for dark #070a0e terminal viewport */
export const MC_TERMINAL_PALETTE: Record<string, { hex: string; name: string }> = {
  '0': { hex: '#64748b', name: 'Dark Gray-Black' },
  '1': { hex: '#3b82f6', name: 'Deep Blue' },
  '2': { hex: '#22c55e', name: 'Dark Green' },
  '3': { hex: '#06b6d4', name: 'Dark Aqua' },
  '4': { hex: '#ef4444', name: 'Dark Red' },
  '5': { hex: '#c084fc', name: 'Dark Purple' },
  '6': { hex: '#f59e0b', name: 'Gold' },
  '7': { hex: '#cbd5e1', name: 'Light Gray' },
  '8': { hex: '#94a3b8', name: 'Gray' },
  '9': { hex: '#60a5fa', name: 'Blue' },
  a: { hex: '#4ade80', name: 'Green' },
  b: { hex: '#22d3ee', name: 'Aqua' },
  c: { hex: '#f87171', name: 'Red' },
  d: { hex: '#e879f9', name: 'Light Purple' },
  e: { hex: '#fde047', name: 'Yellow' },
  f: { hex: '#f8fafc', name: 'White' },
};

const ANSI_16_COLORS: Record<number, string> = {
  30: '#334155',
  31: '#f87171',
  32: '#4ade80',
  33: '#facc15',
  34: '#60a5fa',
  35: '#e879f9',
  36: '#22d3ee',
  37: '#e2e8f0',
  90: '#94a3b8',
  91: '#fca5a5',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#f0abfc',
  96: '#67e8f9',
  97: '#ffffff',
};

const ANSI_16_TERMINAL_COLORS: Record<number, string> = {
  30: '#64748b',
  31: '#ef4444',
  32: '#22c55e',
  33: '#f59e0b',
  34: '#3b82f6',
  35: '#c084fc',
  36: '#06b6d4',
  37: '#cbd5e1',
  90: '#94a3b8',
  91: '#f87171',
  92: '#4ade80',
  93: '#fde047',
  94: '#60a5fa',
  95: '#e879f9',
  96: '#22d3ee',
  97: '#f8fafc',
};

interface SpanStyle {
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  obfuscated?: boolean;
}

function pushSpan(spans: FormatSpan[], text: string, style: SpanStyle): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (
    last &&
    last.color === style.color &&
    Boolean(last.bold) === Boolean(style.bold) &&
    Boolean(last.italic) === Boolean(style.italic) &&
    Boolean(last.underline) === Boolean(style.underline) &&
    Boolean(last.strikethrough) === Boolean(style.strikethrough) &&
    Boolean(last.obfuscated) === Boolean(style.obfuscated)
  ) {
    last.text += text;
    return;
  }
  const span: FormatSpan = { text };
  if (style.color) span.color = style.color;
  if (style.bold) span.bold = true;
  if (style.italic) span.italic = true;
  if (style.underline) span.underline = true;
  if (style.strikethrough) span.strikethrough = true;
  if (style.obfuscated) span.obfuscated = true;
  spans.push(span);
}

function applyMcCode(
  style: SpanStyle,
  rawCode: string,
  mcPalette: Record<string, { hex: string; name: string }>,
): SpanStyle {
  const code = rawCode.toLowerCase();
  if (code === 'r') {
    return {};
  }
  const palette = mcPalette[code];
  if (palette) {
    // Minecraft color codes reset active formatting flags
    return { color: palette.hex };
  }
  const next = { ...style };
  if (code === 'l') next.bold = true;
  else if (code === 'o') next.italic = true;
  else if (code === 'n') next.underline = true;
  else if (code === 'm') next.strikethrough = true;
  else if (code === 'k') next.obfuscated = true;
  return next;
}

function applyAnsiSgr(
  style: SpanStyle,
  paramsRaw: string,
  ansiPalette: Record<number, string>,
): SpanStyle {
  const parts = paramsRaw
    ? paramsRaw.split(';').map((s) => Number.parseInt(s, 10))
    : [0];
  let next: SpanStyle = { ...style };

  for (let i = 0; i < parts.length; i++) {
    const code = Number.isNaN(parts[i]) ? 0 : parts[i];
    if (code === 0) {
      next = {};
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 9) {
      next.strikethrough = true;
    } else if (code === 22) {
      delete next.bold;
    } else if (code === 23) {
      delete next.italic;
    } else if (code === 24) {
      delete next.underline;
    } else if (code === 29) {
      delete next.strikethrough;
    } else if (code === 39) {
      delete next.color;
    } else if (ansiPalette[code]) {
      next.color = ansiPalette[code];
    } else if (code === 38 && parts[i + 1] === 2 && i + 4 < parts.length) {
      const r = Math.max(0, Math.min(255, parts[i + 2] || 0));
      const g = Math.max(0, Math.min(255, parts[i + 3] || 0));
      const b = Math.max(0, Math.min(255, parts[i + 4] || 0));
      next.color = `rgb(${r}, ${g}, ${b})`;
      i += 4;
    } else if (code === 38 && parts[i + 1] === 5 && i + 2 < parts.length) {
      const idx = parts[i + 2] || 0;
      if (idx < 16) {
        const mapped = idx < 8 ? 30 + idx : 90 + (idx - 8);
        next.color = ansiPalette[mapped];
      }
      i += 2;
    }
  }
  return next;
}

/**
 * Pure parser converting ANSI escape sequences (\x1b[...m) and Minecraft
 * color/format codes (§0-f, &0-f, l, o, n, m, k, r) into safe FormatSpan[].
 * Never emits HTML strings — safe against XSS when rendered via React/textContent.
 */
export function parseFormattedText(
  input: string,
  options: { allowAmpersand?: boolean; terminalContrast?: boolean } = {},
): FormatSpan[] {
  const text = String(input ?? '');
  if (!text) return [];

  const allowAmp = options.allowAmpersand !== false;
  const mcPalette = options.terminalContrast ? MC_TERMINAL_PALETTE : MC_COLOR_PALETTE;
  const ansiPalette = options.terminalContrast
    ? ANSI_16_TERMINAL_COLORS
    : ANSI_16_COLORS;
  const spans: FormatSpan[] = [];
  let style: SpanStyle = {};
  let buffer = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // ANSI CSI escape sequence: ESC [ ... <final byte>
    if (ch === '\x1b' && text[i + 1] === '[') {
      let j = i + 2;
      while (j < text.length && !/[@-~]/.test(text[j])) {
        j++;
      }
      if (j < text.length) {
        pushSpan(spans, buffer, style);
        buffer = '';
        const finalByte = text[j];
        const params = text.slice(i + 2, j);
        if (finalByte === 'm') {
          style = applyAnsiSgr(style, params, ansiPalette);
        }
        i = j + 1;
        continue;
      }
    }

    // Minecraft formatting code: §<code> or &<code>
    const isMcPrefix = ch === '§' || (allowAmp && ch === '&');
    if (isMcPrefix && i + 1 < text.length) {
      const code = text[i + 1];
      if (/^[0-9a-fklmnor]$/i.test(code)) {
        pushSpan(spans, buffer, style);
        buffer = '';
        style = applyMcCode(style, code, mcPalette);
        i += 2;
        continue;
      }
    }

    buffer += ch;
    i++;
  }

  pushSpan(spans, buffer, style);
  return spans;
}

/** Contrast-tuned parser for VirtualConsole dark terminal (#070a0e) */
export function parseFormattedLine(
  input: string,
  options: { allowAmpersand?: boolean } = {},
): FormatSpan[] {
  return parseFormattedText(input, { ...options, terminalContrast: true });
}

export function stripFormatting(
  input: string,
  options: { allowAmpersand?: boolean } = {},
): string {
  return parseFormattedText(input, options)
    .map((s) => s.text)
    .join('');
}

export function decodeJavaPropertiesMotd(raw: string): string {
  return String(raw ?? '')
    .replace(/\\u00a7/gi, '§')
    .replace(/\\n/g, '\n');
}

export function encodeJavaPropertiesMotd(motd: string): string {
  const normalized = String(motd ?? '').replace(/\r\n/g, '\n');
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (
      (ch === '&' || ch === '§') &&
      i + 1 < normalized.length &&
      /^[0-9a-fklmnor]$/i.test(normalized[i + 1])
    ) {
      out += `\\u00A7${normalized[i + 1].toLowerCase()}`;
      i++;
      continue;
    }
    if (ch === '§') {
      out += '\\u00A7';
      continue;
    }
    out += ch;
  }
  return out;
}

export function parseMotdLines(motd: string): [FormatSpan[], FormatSpan[]] {
  const decoded = decodeJavaPropertiesMotd(motd);
  const [line1 = '', line2 = ''] = decoded.split(/\r?\n/);
  return [
    parseFormattedText(line1, { allowAmpersand: true }),
    parseFormattedText(line2, { allowAmpersand: true }),
  ];
}
