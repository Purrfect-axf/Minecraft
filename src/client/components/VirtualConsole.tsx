import React, { useEffect, useMemo, useRef, useState } from 'react';
import { parseFormattedLine, stripFormatting } from '../../shared/mc-format.ts';
import type {
  ChatMessageEntry,
  ServerSummary,
  TelemetrySample,
} from '../../shared/types.ts';
import { apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { LiveChatView } from './LiveChatView.tsx';
import { RenderFormatSpans, TactileButton } from './UiPrimitives.tsx';

type LogLevelFilter = 'all' | 'info' | 'warn' | 'error';
type ConsolePaneMode = 'console' | 'chat';

const ROW_HEIGHT = 22;
const OVERSCAN = 15;

const SUGGESTED_COMMANDS = [
  { cmd: 'say ', desc: 'ส่งประกาศถึงผู้เล่นทุกคน' },
  { cmd: 'list', desc: 'ดูรายชื่อผู้เล่นออนไลน์' },
  { cmd: 'tps', desc: 'ตรวจค่า TPS (Paper/Spigot)' },
  { cmd: 'kick ', desc: 'เตะผู้เล่นออกจากเซิร์ฟเวอร์' },
  { cmd: 'ban ', desc: 'แบนผู้เล่นถาวร' },
  { cmd: 'pardon ', desc: 'ปลดแบนผู้เล่น' },
  { cmd: 'whitelist add ', desc: 'เพิ่มชื่อเข้า Whitelist' },
  { cmd: 'op ', desc: 'มอบสิทธิ์ผู้ดูแล (OP)' },
  { cmd: 'gamemode survival ', desc: 'เปลี่ยนเป็นโหมดเอาชีวิตรอด' },
  { cmd: 'gamemode creative ', desc: 'เปลี่ยนเป็นโหมดสร้างสรรค์' },
  { cmd: 'tp ', desc: 'วาปผู้เล่น' },
  { cmd: 'time set day', desc: 'ตั้งเวลาเป็นกลางวัน' },
  { cmd: 'weather clear', desc: 'ปรับอากาศให้แจ่มใส' },
  { cmd: 'save-all', desc: 'บันทึกโลกทันที' },
  { cmd: 'stop', desc: 'ปิดเซิร์ฟเวอร์อย่างปลอดภัย' },
];

function classifyLevel(line: string): 'error' | 'warn' | 'info' {
  if (/\/ERROR\b|\/FATAL\b|\[ERROR\]|\[FATAL\]|\bException\b/i.test(line)) {
    return 'error';
  }
  if (/\/WARN\b|\[WARN\]|\bWARN:/i.test(line)) {
    return 'warn';
  }
  return 'info';
}

function isRconLine(line: string): boolean {
  return line.includes('RCON Client') || line.includes('RCON Listener');
}

export function VirtualConsole({
  serverName,
  lines,
  chatMessages = [],
  summary,
  latestSample = null,
  canSendCommand = true,
  canSendChat = true,
  onClear,
  onStartServer,
  onChatHistoryLoaded,
  onChatMessageSent,
  onToast,
}: {
  serverName: string | null;
  lines: string[];
  chatMessages?: ChatMessageEntry[];
  summary: ServerSummary | null;
  latestSample?: TelemetrySample | null;
  canSendCommand?: boolean;
  canSendChat?: boolean;
  onClear: () => void;
  onStartServer: () => void;
  onChatHistoryLoaded?: (serverName: string, msgs: ChatMessageEntry[]) => void;
  onChatMessageSent?: (serverName: string, entry: ChatMessageEntry) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [paneMode, setPaneMode] = useState<ConsolePaneMode>('console');
  const [hasUnreadChat, setHasUnreadChat] = useState(false);
  const paneTabsBarRef = useRef<HTMLDivElement | null>(null);
  const paneTabBtnRefs = useRef<Record<ConsolePaneMode, HTMLButtonElement | null>>({
    console: null,
    chat: null,
  });
  const lastChatCountRef = useRef(0);

  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>('all');
  const [hideRcon, setHideRcon] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchPos, setActiveMatchPos] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);

  const [cmdInput, setCmdInput] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [sendingCmd, setSendingCmd] = useState(false);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  const [copiedLog, setCopiedLog] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(380);
  const prevLinesLenRef = useRef(0);

  const filteredLines = useMemo(() => {
    const out: string[] = [];
    for (const line of lines) {
      if (hideRcon && isRconLine(line)) continue;
      if (levelFilter !== 'all' && classifyLevel(line) !== levelFilter) continue;
      out.push(line);
    }
    return out;
  }, [lines, hideRcon, levelFilter]);

  const matchIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as number[];
    const matches: number[] = [];
    for (let i = 0; i < filteredLines.length; i++) {
      if (stripFormatting(filteredLines[i]).toLowerCase().includes(q)) {
        matches.push(i);
      }
    }
    return matches;
  }, [filteredLines, searchQuery]);

  useEffect(() => {
    setActiveMatchPos(0);
  }, [searchQuery]);

  useEffect(() => {
    setUnreadCount(0);
    setAutoScroll(true);
    setActiveMatchPos(0);
    setHasUnreadChat(false);
    lastChatCountRef.current = chatMessages.length;
  }, [serverName]);

  useEffect(() => {
    if (paneMode === 'chat') {
      setHasUnreadChat(false);
      lastChatCountRef.current = chatMessages.length;
      return;
    }
    if (chatMessages.length > lastChatCountRef.current) {
      setHasUnreadChat(true);
    }
    lastChatCountRef.current = chatMessages.length;
  }, [chatMessages.length, paneMode]);

  useEffect(() => {
    const updateIndicator = () => {
      const bar = paneTabsBarRef.current;
      const btn = paneTabBtnRefs.current[paneMode];
      if (!bar || !btn || bar.clientWidth === 0) return;
      const x = btn.offsetLeft;
      const scale = btn.offsetWidth / bar.clientWidth;
      bar.style.setProperty('--tab-x', `${x}px`);
      bar.style.setProperty('--tab-scale', String(scale));
    };
    updateIndicator();
    const raf = requestAnimationFrame(updateIndicator);
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [paneMode, serverName]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setViewportHeight(entry.contentRect.height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const prev = prevLinesLenRef.current;
    const delta = lines.length - prev;
    prevLinesLenRef.current = lines.length;

    if (autoScroll && viewportRef.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
      setUnreadCount(0);
    } else if (delta > 0 && !autoScroll) {
      setUnreadCount((c) => c + delta);
    }
  }, [lines.length, autoScroll, filteredLines.length]);

  const jumpToBottom = () => {
    setAutoScroll(true);
    setUnreadCount(0);
    if (viewportRef.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    }
  };

  const jumpToMatch = (dir: 1 | -1) => {
    if (matchIndices.length === 0 || !viewportRef.current) return;
    const nextPos =
      (activeMatchPos + dir + matchIndices.length) % matchIndices.length;
    setActiveMatchPos(nextPos);
    const lineIdx = matchIndices[nextPos];
    setAutoScroll(false);
    viewportRef.current.scrollTop = Math.max(
      0,
      lineIdx * ROW_HEIGHT - viewportHeight / 2,
    );
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    if (nearBottom && !autoScroll) {
      setAutoScroll(true);
      setUnreadCount(0);
    } else if (!nearBottom && autoScroll) {
      setAutoScroll(false);
    }
  };

  const suggestions = useMemo(() => {
    const q = cmdInput.trim().toLowerCase();
    if (!q) return SUGGESTED_COMMANDS.slice(0, 6);
    return SUGGESTED_COMMANDS.filter((s) =>
      s.cmd.toLowerCase().includes(q),
    ).slice(0, 6);
  }, [cmdInput]);

  const sendCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverName || !cmdInput.trim() || sendingCmd) return;
    const command = cmdInput.trim();
    setSendingCmd(true);
    try {
      await apiPost('/api/command', { serverName, command });
      setCmdHistory((prev) => [command, ...prev.filter((c) => c !== command)].slice(0, 40));
      setHistoryIndex(-1);
      setCmdInput('');
      setShowAutocomplete(false);
      jumpToBottom();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSendingCmd(false);
    }
  };

  const handleCopyLogs = async () => {
    const text = filteredLines.map((l) => stripFormatting(l)).join('\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLog(true);
      onToast('success', `คัดลอก Log ${filteredLines.length} บรรทัดแล้ว`);
      setTimeout(() => setCopiedLog(false), 1800);
    } catch {
      onToast('error', 'คัดลอก Log ไม่สำเร็จ');
    }
  };

  // Virtual window computation
  const totalCount = filteredLines.length;
  const startIndex = wrapLines
    ? Math.max(0, totalCount - 400)
    : Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = wrapLines
    ? totalCount
    : Math.min(
        totalCount,
        Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
      );

  const visibleLines = filteredLines.slice(startIndex, endIndex);
  const topSpacerHeight = wrapLines ? 0 : startIndex * ROW_HEIGHT;
  const bottomSpacerHeight = wrapLines
    ? 0
    : Math.max(0, (totalCount - endIndex) * ROW_HEIGHT);

  const queryLower = searchQuery.trim().toLowerCase();
  const activeMatchLine =
    matchIndices.length > 0 ? matchIndices[activeMatchPos] : -1;

  const cpuVal = latestSample?.cpu ?? 0;
  const ramPctVal = latestSample?.ramPercent ?? 0;
  const srvMetrics = serverName ? latestSample?.servers?.[serverName] : null;
  const tpsVal = srvMetrics?.tps ?? summary?.tps ?? null;
  const playersNow = srvMetrics?.playersOnline ?? summary?.playersOnline ?? 0;
  const playersCap = srvMetrics?.playersMax ?? summary?.playersMax ?? 20;

  return (
    <div className="panel space-y-3">
      {/* Single-line Metric Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] px-3 py-2 text-xs tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-secondary)]">
          <span>
            CPU <strong className="text-[var(--text-primary)]">{cpuVal.toFixed(0)}%</strong>
          </span>
          <span>•</span>
          <span>
            RAM{' '}
            <strong
              style={{
                color:
                  ramPctVal > 85
                    ? 'var(--status-crashed)'
                    : 'var(--text-primary)',
              }}
            >
              {ramPctVal.toFixed(0)}%
            </strong>
          </span>
          {tpsVal !== null ? (
            <>
              <span>•</span>
              <span>
                TPS{' '}
                <strong
                  style={{
                    color:
                      tpsVal < 15
                        ? 'var(--status-crashed)'
                        : tpsVal < 18
                          ? 'var(--status-starting)'
                          : 'var(--status-online)',
                  }}
                >
                  {tpsVal.toFixed(1)}
                </strong>
              </span>
            </>
          ) : null}
          <span>•</span>
          <span>
            ผู้เล่น{' '}
            <strong className="text-[var(--text-primary)]">
              {playersNow}/{playersCap}
            </strong>
          </span>
          <span>•</span>
          <span>
            Uptime{' '}
            <strong className="text-[var(--text-primary)]">
              {summary?.state === 'online' && summary.uptime
                ? summary.uptime
                : 'ปิดอยู่'}
            </strong>
          </span>
        </div>
        <span className="text-[11px] text-[var(--text-muted)] mono">
          Port {summary?.port || '-'}
        </span>
      </div>

      {/* Console / Live Chat Sub-Tab Switcher */}
      <div className="border-b border-[var(--border-default)] -mx-4 px-4">
        <div
          ref={paneTabsBarRef}
          className="tabs-bar"
          role="tablist"
          aria-label="มุมมอง Console และแชตสด"
        >
          <button
            ref={(el) => {
              paneTabBtnRefs.current.console = el;
            }}
            type="button"
            role="tab"
            aria-selected={paneMode === 'console'}
            onClick={() => setPaneMode('console')}
            className={`nav-tab px-3 text-xs sm:text-sm ${
              paneMode === 'console' ? 'is-active' : ''
            }`}
          >
            <Icons.Terminal size={14} />
            <span>Console</span>
          </button>

          <button
            ref={(el) => {
              paneTabBtnRefs.current.chat = el;
            }}
            type="button"
            role="tab"
            aria-selected={paneMode === 'chat'}
            onClick={() => {
              setPaneMode('chat');
              setHasUnreadChat(false);
            }}
            className={`nav-tab px-3 text-xs sm:text-sm ${
              paneMode === 'chat' ? 'is-active' : ''
            }`}
          >
            <Icons.MessageSquare size={14} />
            <span>แชตในเกม</span>
            {hasUnreadChat ? (
              <span
                className="w-2 h-2 rounded-full bg-blue-500"
                title="มีข้อความแชตใหม่"
              />
            ) : null}
          </button>
          <div className="tabs-indicator" aria-hidden="true" />
        </div>
      </div>

      {paneMode === 'chat' ? (
        <LiveChatView
          serverName={serverName}
          messages={chatMessages}
          isOnline={summary?.state === 'online'}
          canSendChat={canSendChat}
          onHistoryLoaded={onChatHistoryLoaded ?? (() => {})}
          onSentMessage={onChatMessageSent ?? (() => {})}
          onToast={onToast}
        />
      ) : (
        <>
          {/* Filter & Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', 'ทั้งหมด'],
              ['info', 'INFO'],
              ['warn', 'WARN'],
              ['error', 'ERROR'],
            ] as Array<[LogLevelFilter, string]>
          ).map(([lvl, label]) => (
            <TactileButton
              key={lvl}
              type="button"
              onClick={() => setLevelFilter(lvl)}
              className={`btn btn-xs ${
                levelFilter === lvl ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              {label}
            </TactileButton>
          ))}

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs cursor-pointer select-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <input
              type="checkbox"
              checked={hideRcon}
              onChange={(e) => setHideRcon(e.target.checked)}
            />
            <span>ซ่อน RCON</span>
          </label>

          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            className={`btn btn-xs ${wrapLines ? 'btn-primary' : 'btn-secondary'}`}
          >
            ตัดคำ
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 flex-1 sm:flex-initial justify-end">
          <div className="relative flex items-center min-w-[170px] flex-1 sm:w-56 sm:flex-initial">
            <span className="absolute left-2.5 text-slate-500 pointer-events-none">
              <Icons.Search size={14} />
            </span>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหาใน Console..."
              aria-label="ค้นหาข้อความใน Console Log"
              className="input pl-8 py-1 !min-h-[34px] text-xs"
            />
          </div>

          {queryLower ? (
            <div className="inline-flex items-center gap-1 text-xs text-slate-300 tabular-nums">
              <span>
                {matchIndices.length > 0
                  ? `${activeMatchPos + 1}/${matchIndices.length}`
                  : '0/0'}
              </span>
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                disabled={matchIndices.length === 0}
                onClick={() => jumpToMatch(-1)}
                aria-label="ผลลัพธ์ก่อนหน้า"
              >
                <Icons.ChevronUp size={13} />
              </button>
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                disabled={matchIndices.length === 0}
                onClick={() => jumpToMatch(1)}
                aria-label="ผลลัพธ์ถัดไป"
              >
                <Icons.ChevronDown size={13} />
              </button>
            </div>
          ) : null}

          <TactileButton
            type="button"
            className={`btn btn-xs ${autoScroll ? 'btn-secondary' : 'btn-warning'}`}
            onClick={() => (autoScroll ? setAutoScroll(false) : jumpToBottom())}
          >
            <Icons.Pause size={13} />
            <span>{autoScroll ? 'หยุดเลื่อน' : 'เลื่อนตาม'}</span>
          </TactileButton>

          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={filteredLines.length === 0}
            onClick={() => void handleCopyLogs()}
          >
            {copiedLog ? <Icons.Check size={13} className="text-emerald-400" /> : <Icons.Copy size={13} />}
            <span>{copiedLog ? 'คัดลอกแล้ว' : 'คัดลอก Log'}</span>
          </TactileButton>

          <TactileButton
            type="button"
            className="btn btn-xs btn-secondary"
            onClick={() => {
              onClear();
              setUnreadCount(0);
            }}
          >
            ล้างจอ
          </TactileButton>
        </div>
      </div>

      {/* Log Viewport */}
      <div className="relative">
        {totalCount === 0 ? (
          <div
            className="log-viewport flex flex-col items-center justify-center text-center p-6"
            style={{ height: 'clamp(380px, 62vh, 620px)' }}
          >
            {searchQuery.trim() ? (
              <>
                <p className="text-sm font-medium text-slate-300 mb-2">
                  ไม่พบบรรทัดที่ตรงกับคำค้น "{searchQuery}"
                </p>
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => {
                    setSearchQuery('');
                    setLevelFilter('all');
                  }}
                >
                  ล้างตัวกรอง
                </TactileButton>
              </>
            ) : (
              <>
                <span className="text-slate-500 mb-2">
                  <Icons.Terminal size={28} />
                </span>
                <p className="text-sm font-medium text-slate-300 mb-1">
                  ยังไม่มีข้อความ Console
                </p>
                {summary && summary.state === 'offline' ? (
                  <TactileButton
                    type="button"
                    className="btn btn-sm btn-success"
                    onClick={onStartServer}
                  >
                    <Icons.Play size={14} />
                    <span>เปิดเซิร์ฟ</span>
                  </TactileButton>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <div
            ref={viewportRef}
            onScroll={handleScroll}
            className="log-viewport"
            style={{ height: 'clamp(380px, 62vh, 620px)' }}
            role="log"
            aria-live="off"
          >
            {topSpacerHeight > 0 ? (
              <div style={{ height: topSpacerHeight }} aria-hidden="true" />
            ) : null}

            {visibleLines.map((line, i) => {
              const absIdx = startIndex + i;
              const lvl = classifyLevel(line);
              const defaultColor =
                lvl === 'error'
                  ? '#f87171'
                  : lvl === 'warn'
                    ? '#fde047'
                    : '#e2e8f0';
              const spans = parseFormattedLine(line, { allowAmpersand: true });
              const isMatch =
                queryLower.length > 0 &&
                stripFormatting(line).toLowerCase().includes(queryLower);
              const isCurrentMatch = absIdx === activeMatchLine;

              return (
                <div
                  key={absIdx}
                  className={`log-line ${
                    wrapLines ? 'log-line--wrap' : 'log-line--nowrap'
                  }`}
                  style={
                    isCurrentMatch
                      ? { backgroundColor: 'rgba(245, 158, 11, 0.25)' }
                      : isMatch
                        ? { backgroundColor: 'rgba(245, 158, 11, 0.12)' }
                        : undefined
                  }
                >
                  <RenderFormatSpans spans={spans} defaultColor={defaultColor} />
                </div>
              );
            })}

            {bottomSpacerHeight > 0 ? (
              <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />
            ) : null}
          </div>
        )}

        {!autoScroll && unreadCount > 0 ? (
          <button
            type="button"
            onClick={jumpToBottom}
            className="btn btn-primary btn-sm absolute bottom-3 right-4 shadow-lg"
          >
            <Icons.ArrowDown size={14} />
            <span>มีข้อความใหม่ ({unreadCount})</span>
          </button>
        ) : null}
      </div>

      {/* Command Bar */}
      <form onSubmit={sendCommand} className="relative">
        {showAutocomplete && suggestions.length > 0 ? (
          <div
            className="absolute bottom-full left-0 right-0 mb-1.5 rounded-lg border p-1.5 z-30 shadow-xl max-h-48 overflow-y-auto"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
            }}
          >
            {suggestions.map((item) => (
              <button
                key={item.cmd}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setCmdInput(item.cmd);
                  setShowAutocomplete(false);
                }}
                className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded text-left text-xs hover:bg-slate-700/50 cursor-pointer"
              >
                <span className="mono font-semibold text-blue-300">{item.cmd}</span>
                <span className="text-slate-400 truncate">{item.desc}</span>
              </button>
            ))}
          </div>
        ) : null}

          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <div className="relative flex-1 flex items-center min-w-0">
              <span className="absolute left-3 mono text-slate-400 select-none">&gt;</span>
              <input
                type="text"
                className="input mono pl-7"
                value={cmdInput}
                disabled={!serverName || sendingCmd || !canSendCommand}
                placeholder={
                  !canSendCommand
                    ? 'สิทธิ์ Viewer ส่งคำสั่งไม่ได้'
                    : 'พิมพ์คำสั่ง (↑/↓ ดูประวัติ)...'
                }
                aria-label="ช่องส่งคำสั่งเซิร์ฟเวอร์"
                onFocus={() => setShowAutocomplete(true)}
                onBlur={() => setTimeout(() => setShowAutocomplete(false), 150)}
                onChange={(e) => {
                  setCmdInput(e.target.value);
                  setHistoryIndex(-1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
                    e.preventDefault();
                    const nextIdx = Math.min(cmdHistory.length - 1, historyIndex + 1);
                    setHistoryIndex(nextIdx);
                    setCmdInput(cmdHistory[nextIdx] || '');
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (historyIndex <= 0) {
                      setHistoryIndex(-1);
                      setCmdInput('');
                    } else {
                      const nextIdx = historyIndex - 1;
                      setHistoryIndex(nextIdx);
                      setCmdInput(cmdHistory[nextIdx] || '');
                    }
                  }
                }}
              />
            </div>

            <TactileButton
              type="submit"
              className="btn btn-primary shrink-0"
              pending={sendingCmd}
              pendingText="กำลังส่ง..."
              disabled={!serverName || !cmdInput.trim() || !canSendCommand}
            >
              ส่งคำสั่ง
            </TactileButton>
          </div>
        </form>
        </>
      )}

      {/* Metadata Footer */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[var(--text-secondary)] pt-1 border-t border-[var(--border-subtle)]">
        <span>
          Uptime:{' '}
          <strong className="text-slate-200 tabular-nums">
            {summary?.state === 'online' || summary?.state === 'starting'
              ? summary.uptime || '0 ชั่วโมง 0 นาที'
              : 'ปิดอยู่'}
          </strong>
        </span>
        <span>
          Port:{' '}
          <strong className="text-slate-200 mono">{summary?.port || '-'}</strong>
        </span>
        <span>
          Auto-Restart:{' '}
          <strong
            className="tabular-nums"
            style={{
              color:
                (summary?.autoRestartCount ?? 0) >= 3
                  ? 'var(--status-crashed)'
                  : 'var(--text-primary)',
            }}
          >
            {summary?.autoRestartCount ?? 0}/3
          </strong>
        </span>
      </div>
    </div>
  );
}
