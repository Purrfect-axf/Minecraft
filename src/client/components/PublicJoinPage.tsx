import React, { useCallback, useEffect, useState } from 'react';
import { parseMotdLines } from '../../shared/mc-format.ts';
import type { PublicJoinInfo } from '../../shared/types.ts';
import { Icons } from '../lib/icons.tsx';
import { StatusBadge, TactileButton } from './UiPrimitives.tsx';

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '-';
  }
}

export function PublicJoinPage({ token }: { token: string }) {
  const [data, setData] = useState<PublicJoinInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  const [copiedKey, setCopiedKey] = useState<
    'connect' | 'radmin' | 'lan' | null
  >(null);

  const loadInfo = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(
          `/api/public/join/${encodeURIComponent(token)}`,
          { cache: 'no-store' },
        );
        if (res.status === 404) {
          setNotFound(true);
          setData(null);
          setErrorMsg('');
          return;
        }
        const json = (await res.json().catch(() => ({}))) as PublicJoinInfo & {
          success?: boolean;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error || 'โหลดข้อมูลไม่สำเร็จ');
        }
        setNotFound(false);
        setErrorMsg('');
        setData(json);
        setLastUpdated(Date.now());
      } catch (err) {
        if (!data) {
          setErrorMsg((err as Error).message || 'เชื่อมต่อไม่สำเร็จ');
        }
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    setIconFailed(false);
    void loadInfo(false);
    const timer = setInterval(() => {
      void loadInfo(true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [loadInfo]);

  const handleCopy = async (
    key: 'connect' | 'radmin' | 'lan',
    value: string,
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  if (loading && !data && !notFound) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-4">
        <div className="panel w-full max-w-xl p-8 text-center space-y-3">
          <div className="spinner mx-auto" aria-hidden="true" />
          <p className="text-sm text-[var(--text-secondary)] m-0">
            กำลังโหลดข้อมูลเซิร์ฟเวอร์...
          </p>
        </div>
      </div>
    );
  }

  if (notFound || (!data && errorMsg)) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-4">
        <div className="panel w-full max-w-md p-8 text-center space-y-4">
          <div
            className="w-12 h-12 mx-auto rounded-2xl border flex items-center justify-center"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-muted)',
            }}
          >
            <Icons.Globe size={22} />
          </div>
          <h1 className="text-lg font-bold m-0 text-[var(--text-primary)]">
            {notFound ? 'ไม่พบหน้าชวนเพื่อนนี้' : 'โหลดข้อมูลไม่สำเร็จ'}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] m-0">
            {notFound
              ? 'ลิงก์ไม่ถูกต้อง หมดอายุ หรือเจ้าของเซิร์ฟเวอร์ปิดการแชร์แล้ว'
              : errorMsg}
          </p>
          {!notFound ? (
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void loadInfo(false)}
            >
              <Icons.Refresh size={14} />
              <span>ลองใหม่</span>
            </TactileButton>
          ) : null}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const iconUrl = `/api/public/join/${encodeURIComponent(token)}/icon`;
  const modpackUrl = `/api/public/join/${encodeURIComponent(token)}/modpack`;
  const showRadminChip = Boolean(
    data.radminAddress && data.radminAddress !== data.connectAddress,
  );
  const showLanChip = Boolean(
    data.lanAddress && data.lanAddress !== data.connectAddress,
  );

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] py-8 px-4 flex flex-col items-center justify-center">
      <main className="w-full max-w-2xl space-y-4">
        {/* Header Card */}
        <section className="panel space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              {data.hasIcon && !iconFailed ? (
                <img
                  src={iconUrl}
                  alt={data.serverName}
                  width={56}
                  height={56}
                  onError={() => setIconFailed(true)}
                  className="w-14 h-14 rounded-xl border border-[var(--border-default)] object-cover shrink-0 bg-[var(--bg-elevated)]"
                />
              ) : (
                <div
                  className="w-14 h-14 rounded-xl border flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-soft-border)',
                    color: 'var(--accent-light)',
                  }}
                >
                  <Icons.Server size={24} />
                </div>
              )}

              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-bold m-0 text-[var(--text-primary)] truncate">
                    {data.serverName}
                  </h1>
                  <StatusBadge state={data.state} compact />
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <span className="px-2 py-0.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] font-medium">
                    {[data.loader, data.gameVersion].filter(Boolean).join(' ')}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Icons.Users size={13} className="text-[var(--accent-light)]" />
                    <span>
                      ผู้เล่น {data.playersOnline} / {data.playersMax}
                    </span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="tabular-nums">
                อัปเดต {lastUpdated ? formatClock(lastUpdated) : '-'}
              </span>
              <button
                type="button"
                aria-label="รีเฟรชข้อมูล"
                onClick={() => void loadInfo(false)}
                className="btn btn-xs btn-secondary"
              >
                <Icons.Refresh size={12} />
              </button>
            </div>
          </div>

          {data.motd && data.motd !== data.serverName ? (
            <div className="text-xs text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-2.5 space-y-0.5">
              {parseMotdLines(data.motdFormatted || data.motd).map((spans, lineIdx) => (
                <div key={lineIdx} className="leading-relaxed break-words">
                  {spans.map((span, spanIdx) => (
                    <span
                      key={spanIdx}
                      style={{
                        color: span.color,
                        fontWeight: span.bold ? 700 : undefined,
                        fontStyle: span.italic ? 'italic' : undefined,
                        textDecoration: [
                          span.underline ? 'underline' : '',
                          span.strikethrough ? 'line-through' : '',
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined,
                      }}
                    >
                      {span.text}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ) : null}

          {data.welcomeNote ? (
            <div
              className="rounded-lg border px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-soft-border)',
              }}
            >
              {data.welcomeNote}
            </div>
          ) : null}
        </section>

        {/* Connect Address Card */}
        <section className="panel space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            IP เข้าเล่นเซิร์ฟเวอร์
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-input)] p-3.5">
            <div className="mono text-lg sm:text-xl font-bold text-[var(--text-primary)] select-all break-all">
              {data.connectAddress}
            </div>
            <TactileButton
              type="button"
              className={`btn shrink-0 ${
                copiedKey === 'connect' ? 'btn-success' : 'btn-primary'
              }`}
              onClick={() => void handleCopy('connect', data.connectAddress)}
            >
              {copiedKey === 'connect' ? (
                <Icons.Check size={16} />
              ) : (
                <Icons.Copy size={16} />
              )}
              <span>{copiedKey === 'connect' ? 'คัดลอกแล้ว' : 'คัดลอก IP'}</span>
            </TactileButton>
          </div>

          {showRadminChip || showLanChip ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {showRadminChip ? (
                <button
                  type="button"
                  onClick={() => void handleCopy('radmin', data.radminAddress!)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer transition-colors"
                >
                  <span>Radmin:</span>
                  <span className="mono text-[var(--text-primary)]">
                    {data.radminAddress}
                  </span>
                  {copiedKey === 'radmin' ? (
                    <Icons.Check size={12} className="text-emerald-400" />
                  ) : (
                    <Icons.Copy size={12} />
                  )}
                </button>
              ) : null}

              {showLanChip ? (
                <button
                  type="button"
                  onClick={() => void handleCopy('lan', data.lanAddress)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer transition-colors"
                >
                  <span>LAN:</span>
                  <span className="mono text-[var(--text-primary)]">
                    {data.lanAddress}
                  </span>
                  {copiedKey === 'lan' ? (
                    <Icons.Check size={12} className="text-emerald-400" />
                  ) : (
                    <Icons.Copy size={12} />
                  )}
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3.5 py-3 text-xs text-[var(--text-secondary)] space-y-1.5">
            <div className="font-semibold text-[var(--text-primary)]">
              วิธีเข้าเล่น
            </div>
            <ol className="m-0 pl-4 space-y-1">
              <li>เข้าวง Wi-Fi หรือห้อง Radmin VPN เดียวกับเจ้าของเซิร์ฟ</li>
              <li>
                เปิดเกม Minecraft{' '}
                {data.loader && data.loader !== 'vanilla'
                  ? `(${data.loader} ${data.gameVersion})`
                  : data.gameVersion}
                {data.modpackAvailable ? ' พร้อมชุดม็อดด้านล่าง' : ''}
              </li>
              <li>ไปที่ Multiplayer → Add Server / Direct Connection แล้ววาง IP</li>
            </ol>
          </div>
        </section>

        {/* Modpack Card */}
        {data.modpackAvailable || data.clientModCount > 0 ? (
          <section className="panel space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold m-0 flex items-center gap-2">
                  <Icons.PackageBox size={17} className="text-[var(--accent-light)]" />
                  <span>ชุดม็อดสำหรับผู้เล่น ({data.clientModCount})</span>
                </h2>
              </div>

              {data.modpackAvailable ? (
                <a
                  href={modpackUrl}
                  download
                  className="btn btn-primary btn-sm no-underline"
                >
                  <Icons.Download size={15} />
                  <span>โหลดชุดม็อดล่าสุด (.mrpack)</span>
                </a>
              ) : null}
            </div>

            {data.mods.length > 0 ? (
              <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs">
                <summary className="cursor-pointer select-none font-medium text-[var(--text-primary)]">
                  ดูรายชื่อม็อดในแพ็ก ({data.mods.length} ตัว)
                </summary>
                <div className="mt-2.5 max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                  {data.mods.map((m, idx) => (
                    <div
                      key={`${m.title}-${idx}`}
                      className="py-1.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-[var(--text-primary)] truncate">
                        {m.title}
                      </span>
                      <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                        {m.versionNumber ? (
                          <span className="mono">{m.versionNumber}</span>
                        ) : null}
                        <span className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                          {m.provider}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </section>
        ) : null}
      </main>
    </div>
  );
}
