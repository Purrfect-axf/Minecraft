import React from 'react';

const MAX_INLINE_DEPTH = 4;

/**
 * Validates URLs strictly to http: or https: schemes.
 * Any unsafe scheme (javascript:, data:, vbscript:, file:, etc.) returns null.
 */
export function sanitizeSafeUrl(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /[\u0000-\u0020\u007F]/.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function renderInlineNodes(
  text: string,
  keyPrefix: string,
  depth = 0,
): React.ReactNode[] {
  if (!text) return [];
  if (depth >= MAX_INLINE_DEPTH) {
    return [text];
  }

  const nodes: React.ReactNode[] = [];
  // Matches: escaped char, inline code, image ![alt](url), link [label](url),
  // strong **..**/__..__, em *..* / _.._, del ~~..~~, or bare http(s) URL.
  // Supports nested (...) inside URLs such as Wikipedia links or alert(1).
  const tokenRegex =
    /\\([\\`*_{}[\]()#+\-.!~>])|`([^`\n]+)`|!\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\s](?:[^*\n]*?[^*\s])?)\*|(?<![\w])_([^_\s](?:[^_\n]*?[^_\s])?)_(?![\w])|(https?:\/\/[^\s<>]*(?:\([^()\s]*\)[^\s<>]*)*[^\s<>.,!?;:'"])/g;

  let lastIdx = 0;
  let matchIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }

    const key = `${keyPrefix}-i-${matchIdx++}`;

    if (match[1] !== undefined) {
      nodes.push(match[1]);
    } else if (match[2] !== undefined) {
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-slate-700/80 text-blue-300 font-mono text-[0.85em] break-all"
        >
          {match[2]}
        </code>,
      );
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const alt = match[3];
      const safeSrc = sanitizeSafeUrl(match[4]);
      if (safeSrc) {
        nodes.push(
          <img
            key={key}
            src={safeSrc}
            alt={alt || 'รูปภาพประกอบ'}
            loading="lazy"
            className="max-w-full rounded-lg border border-slate-700/70 my-2 inline-block"
          />,
        );
      } else {
        nodes.push(alt ? `[${alt}]` : match[0]);
      }
    } else if (match[5] !== undefined && match[6] !== undefined) {
      const label = match[5];
      const safeHref = sanitizeSafeUrl(match[6]);
      if (safeHref) {
        nodes.push(
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:text-blue-300 underline underline-offset-2 break-words"
          >
            {renderInlineNodes(label, key, depth + 1)}
          </a>,
        );
      } else {
        nodes.push(renderInlineNodes(label, key, depth + 1));
      }
    } else if (match[7] !== undefined || match[8] !== undefined) {
      const content = match[7] ?? match[8] ?? '';
      nodes.push(
        <strong key={key} className="font-semibold text-slate-100">
          {renderInlineNodes(content, key, depth + 1)}
        </strong>,
      );
    } else if (match[9] !== undefined) {
      nodes.push(
        <del key={key} className="text-slate-500">
          {renderInlineNodes(match[9], key, depth + 1)}
        </del>,
      );
    } else if (match[10] !== undefined || match[11] !== undefined) {
      const content = match[10] ?? match[11] ?? '';
      nodes.push(
        <em key={key} className="italic text-slate-200">
          {renderInlineNodes(content, key, depth + 1)}
        </em>,
      );
    } else if (match[12] !== undefined) {
      const safeHref = sanitizeSafeUrl(match[12]);
      if (safeHref) {
        nodes.push(
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:text-blue-300 underline underline-offset-2 break-all"
          >
            {match[12]}
          </a>,
        );
      } else {
        nodes.push(match[12]);
      }
    }

    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }

  return nodes;
}

type TableAlign = 'left' | 'center' | 'right';

function splitTableRow(rawLine: string): string[] {
  let s = rawLine.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (ch === '\\' && idx + 1 < s.length && s[idx + 1] === '|') {
      cur += '|';
      idx++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(rawLine: string): TableAlign[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) {
      aligns.push('center');
    } else if (cell.endsWith(':')) {
      aligns.push('right');
    } else {
      aligns.push('left');
    }
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index].trim();
  if (!header.includes('|')) return false;
  const sep = parseTableSeparator(lines[index + 1]);
  if (!sep) return false;
  return splitTableRow(header).length > 0;
}

/**
 * Pure React JSX Markdown renderer without any raw HTML injection.
 * Raw HTML tags in input are automatically escaped as plain React text nodes.
 */
export function SafeMarkdown({
  content,
  className = '',
}: {
  content: string;
  className?: string;
}) {
  const normalized = String(content || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    return (
      <p className="text-xs text-slate-400 m-0">ไม่มีคำอธิบายเพิ่มเติม</p>
    );
  }

  const lines = normalized.split('\n');
  const blocks: React.ReactElement[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const k = `b-${blockKey++}`;
      blocks.push(
        <pre
          key={k}
          className="rounded-lg bg-[#070a0e] border border-[var(--border-default)] p-3 overflow-x-auto text-xs font-mono text-slate-200 leading-relaxed"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Heading (#, ##, ###..###### capped to h1..h3 per UI spec)
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length);
      const headingText = headingMatch[2];
      const k = `b-${blockKey++}`;
      if (level === 1) {
        blocks.push(
          <h1 key={k} className="text-base font-bold text-slate-100 mt-3 mb-1.5">
            {renderInlineNodes(headingText, k)}
          </h1>,
        );
      } else if (level === 2) {
        blocks.push(
          <h2 key={k} className="text-sm font-bold text-slate-100 mt-3 mb-1">
            {renderInlineNodes(headingText, k)}
          </h2>,
        );
      } else {
        blocks.push(
          <h3 key={k} className="text-xs font-semibold uppercase tracking-wide text-slate-200 mt-2.5 mb-1">
            {renderInlineNodes(headingText, k)}
          </h3>,
        );
      }
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`b-${blockKey++}`} className="border-[var(--border-default)] my-2.5" />);
      i++;
      continue;
    }

    // GFM Table (| col | col | + | --- | --- |)
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const aligns = parseTableSeparator(lines[i + 1])!;
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        if (
          /^(`{3,}|~{3,})/.test(rowLine) ||
          /^(#{1,6})\s+/.test(rowLine) ||
          /^>\s?/.test(rowLine)
        ) {
          break;
        }
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }

      const k = `b-${blockKey++}`;
      const colCount = Math.max(headers.length, aligns.length);
      const alignClass = (colIdx: number) => {
        const a = aligns[colIdx] ?? 'left';
        return a === 'center'
          ? 'text-center'
          : a === 'right'
            ? 'text-right'
            : 'text-left';
      };

      blocks.push(
        <div
          key={k}
          className="overflow-x-auto my-2 rounded-lg border border-[var(--border-default)]"
        >
          <table className="w-full text-xs border-collapse">
            <thead className="bg-[var(--bg-input)] text-slate-200">
              <tr>
                {Array.from({ length: colCount }, (_, ci) => (
                  <th
                    key={`${k}-h-${ci}`}
                    className={`px-3 py-2 font-semibold border-b border-[var(--border-default)] ${alignClass(ci)}`}
                  >
                    {renderInlineNodes(headers[ci] ?? '', `${k}-h-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 bg-[#0a0e14]">
              {bodyRows.map((row, ri) => (
                <tr key={`${k}-r-${ri}`} className="hover:bg-slate-800/30">
                  {Array.from({ length: colCount }, (_, ci) => (
                    <td
                      key={`${k}-r-${ri}-c-${ci}`}
                      className={`px-3 py-2 text-slate-300 ${alignClass(ci)}`}
                    >
                      {renderInlineNodes(row[ci] ?? '', `${k}-r-${ri}-c-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <blockquote
          key={k}
          className="border-l-2 border-blue-500/70 bg-blue-500/5 pl-3 py-1.5 my-1.5 text-slate-300 text-xs sm:text-sm space-y-1"
        >
          {quoteLines.map((ql, qi) => (
            <p key={`${k}-${qi}`} className="m-0 leading-relaxed">
              {renderInlineNodes(ql, `${k}-${qi}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <ul key={k} className="list-disc pl-5 my-1.5 space-y-1 text-xs sm:text-sm text-slate-300">
          {items.map((item, idx) => (
            <li key={`${k}-${idx}`} className="leading-relaxed">
              {renderInlineNodes(item, `${k}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <ol key={k} className="list-decimal pl-5 my-1.5 space-y-1 text-xs sm:text-sm text-slate-300">
          {items.map((item, idx) => (
            <li key={`${k}-${idx}`} className="leading-relaxed">
              {renderInlineNodes(item, `${k}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (collect consecutive text lines until blank line or block starter)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^(`{3,}|~{3,})/.test(cur) ||
        /^(#{1,6})\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      const k = `b-${blockKey++}`;
      blocks.push(
        <p key={k} className="text-xs sm:text-sm text-slate-300 leading-relaxed m-0">
          {paraLines.map((pl, pi) => (
            <React.Fragment key={`${k}-${pi}`}>
              {pi > 0 ? <br /> : null}
              {renderInlineNodes(pl, `${k}-${pi}`)}
            </React.Fragment>
          ))}
        </p>,
      );
    }
  }

  return <div className={`space-y-2.5 break-words ${className}`}>{blocks}</div>;
}
