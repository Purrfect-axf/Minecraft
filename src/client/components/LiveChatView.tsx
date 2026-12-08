import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessageEntry } from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { PixelAvatar, TactileButton } from './UiPrimitives.tsx';

function formatTimeHm(isoTime: string): string {
  try {
    const dt = new Date(isoTime);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

export function LiveChatView({
  serverName,
  messages,
  isOnline,
  canSendChat,
  onHistoryLoaded,
  onSentMessage,
  onToast,
}: {
  serverName: string | null;
  messages: ChatMessageEntry[];
  isOnline: boolean;
  canSendChat: boolean;
  onHistoryLoaded: (serverName: string, loaded: ChatMessageEntry[]) => void;
  onSentMessage: (serverName: string, entry: ChatMessageEntry) => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [sending, setSending] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!serverName) return;
    let active = true;
    setLoading(true);
    apiGet<{ messages: ChatMessageEntry[] }>(
      `/api/servers/${encodeURIComponent(serverName)}/chat?limit=200`,
    )
      .then((res) => {
        if (active && Array.isArray(res.messages)) {
          onHistoryLoaded(serverName, res.messages);
        }
      })
      .catch(() => {
        // Non-fatal history failure
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [serverName, onHistoryLoaded]);

  useEffect(() => {
    const el = feedRef.current;
    if (!el || !autoScroll) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, autoScroll, serverName]);

  const handleScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - (el.scrollTop + el.clientHeight) < 40;
    setAutoScroll(nearBottom);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!serverName || !text || sending || !canSendChat || !isOnline) return;
    setSending(true);
    try {
      const res = await apiPost<{ entry: ChatMessageEntry }>(
        `/api/servers/${encodeURIComponent(serverName)}/chat`,
        { message: text },
      );
      if (res.entry) {
        onSentMessage(serverName, res.entry);
      }
      setChatInput('');
      setAutoScroll(true);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const inputDisabled = !serverName || !isOnline || !canSendChat || sending;

  return (
    <div className="space-y-3">
      {/* Status Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <Icons.MessageSquare size={14} className="text-blue-400" />
          <span>บันทึกแชตและเหตุการณ์ในเกมล่าสุด ({messages.length}/300 ข้อความ)</span>
        </div>
        {!isOnline ? (
          <span className="px-2 py-0.5 rounded-full border border-slate-700 bg-slate-800/80 text-slate-300">
            เซิร์ฟเวอร์ออฟไลน์ (อ่านย้อนหลังได้)
          </span>
        ) : !canSendChat ? (
          <span className="px-2 py-0.5 rounded-full border border-slate-700 bg-slate-800/80 text-slate-300">
            Viewer: ดูแชตได้อย่างเดียว
          </span>
        ) : (
          <span className="px-2 py-0.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
            พร้อมส่งข้อความเข้าเกม
          </span>
        )}
      </div>

      {/* Chat Feed */}
      <div className="relative">
        <div
          ref={feedRef}
          onScroll={handleScroll}
          className="rounded-lg border overflow-y-auto p-3 space-y-2"
          style={{
            height: 'clamp(300px, 52vh, 480px)',
            backgroundColor: 'var(--bg-terminal)',
            borderColor: 'var(--border-subtle)',
          }}
          role="log"
          aria-live="polite"
          aria-label="แชตสดในเกม"
        >
          {loading && messages.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              กำลังโหลดประวัติแชตจาก latest.log...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <Icons.MessageSquare size={26} className="mx-auto text-slate-500" />
              <p className="text-sm font-medium text-slate-300 m-0">
                ยังไม่มีข้อความแชตหรือเหตุการณ์ผู้เล่น
              </p>
              <p className="text-xs text-slate-500 m-0">
                ข้อความแชต การเข้า-ออกเกม และ Advancement จะแสดงที่นี่แบบเรียลไทม์
              </p>
            </div>
          ) : (
            messages.map((item) => {
              const timeStr = formatTimeHm(item.time);

              if (item.kind === 'player') {
                const senderName = item.sender || 'Player';
                return (
                  <div
                    key={item.id}
                    className="flex items-start gap-2.5 px-2.5 py-2 rounded-md bg-slate-900/45 border border-slate-800/60"
                  >
                    <PixelAvatar name={senderName} size={28} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-100">
                          {senderName}
                        </span>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {timeStr}
                        </span>
                      </div>
                      <p className="text-sm text-slate-200 break-words m-0 mt-0.5">
                        {item.message}
                      </p>
                    </div>
                  </div>
                );
              }

              if (item.kind === 'server' || item.kind === 'system') {
                const senderTag = item.sender || 'Server';
                const isWeb = senderTag.startsWith('Web:');
                return (
                  <div
                    key={item.id}
                    className="flex items-start gap-2.5 px-3 py-2 rounded-md border-l-2 bg-blue-500/10 border-blue-400"
                  >
                    <span
                      className={`mt-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded border whitespace-nowrap ${
                        isWeb
                          ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
                          : 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                      }`}
                    >
                      [{senderTag}]
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-slate-100 break-words m-0">
                        {item.message}
                      </p>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {timeStr}
                      </span>
                    </div>
                  </div>
                );
              }

              const eventStyle =
                item.kind === 'join'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : item.kind === 'advancement'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                    : item.kind === 'death'
                      ? 'bg-red-500/10 border-red-500/30 text-red-300'
                      : 'bg-slate-800/70 border-slate-700 text-slate-300';

              return (
                <div key={item.id} className="flex justify-center py-0.5">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs ${eventStyle}`}
                  >
                    {item.kind === 'advancement' ? <Icons.Trophy size={12} /> : null}
                    <span>{item.message}</span>
                    {timeStr ? (
                      <span className="opacity-70 tabular-nums">· {timeStr}</span>
                    ) : null}
                  </span>
                </div>
              );
            })
          )}
        </div>

        {!autoScroll && messages.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              setAutoScroll(true);
              if (feedRef.current) {
                feedRef.current.scrollTop = feedRef.current.scrollHeight;
              }
            }}
            className="btn btn-primary btn-xs absolute bottom-3 right-4 shadow-lg"
          >
            <Icons.ArrowDown size={13} />
            <span>ลงล่างสุด</span>
          </button>
        ) : null}
      </div>

      {/* Send Chat Bar */}
      <form onSubmit={handleSend} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <input
            type="text"
            className="input pr-14"
            maxLength={240}
            value={chatInput}
            disabled={inputDisabled}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder={
              !canSendChat
                ? 'บัญชีระดับ Viewer ไม่สามารถส่งข้อความแชตได้'
                : !isOnline
                  ? 'ต้องเปิดเซิร์ฟเวอร์ก่อนจึงจะส่งแชตได้...'
                  : 'ส่งข้อความถึงผู้เล่นในเกม (แสดงเป็น [Web:ชื่อผู้ใช้])...'
            }
            aria-label="ข้อความแชตเข้าเกม"
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-500 tabular-nums pointer-events-none">
            {chatInput.length}/240
          </span>
        </div>

        <TactileButton
          type="submit"
          className="btn btn-primary w-full sm:w-auto"
          pending={sending}
          pendingText="กำลังส่ง..."
          disabled={inputDisabled || !chatInput.trim()}
        >
          <Icons.Send size={14} />
          <span>ส่งแชต</span>
        </TactileButton>
      </form>
    </div>
  );
}
