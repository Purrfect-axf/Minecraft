import React, { useEffect, useMemo, useState } from 'react';
import type {
  PlayerStatsEntry,
  PlayerStatsResponse,
  PlayerStatsSortBy,
} from '../../shared/types.ts';
import { apiGet } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { MinecraftItemIcon } from './MinecraftItemIcon.tsx';
import { PixelAvatar, TactileButton } from './UiPrimitives.tsx';

function formatPlayTime(minutes: number): string {
  if (minutes < 60) return `${minutes} นาที`;
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hrs} ชม. ${mins} น.` : `${hrs} ชม.`;
}

function formatMcId(rawId: string): string {
  const short = rawId.includes(':') ? rawId.slice(rawId.indexOf(':') + 1) : rawId;
  return short.replace(/_/g, ' ');
}

function rankBadgeClass(index: number): string {
  if (index === 0) return 'text-amber-300 bg-amber-500/15 border-amber-500/40';
  if (index === 1) return 'text-slate-200 bg-slate-500/20 border-slate-400/40';
  if (index === 2) return 'text-orange-300 bg-orange-500/15 border-orange-500/40';
  return 'text-slate-400 bg-slate-800/70 border-slate-700';
}

export function PlayerStatsView({
  serverName,
  onToast,
}: {
  serverName: string;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [sortBy, setSortBy] = useState<PlayerStatsSortBy>('playTime');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PlayerStatsResponse | null>(null);
  const [expandedUuid, setExpandedUuid] = useState<string | null>(null);

  const loadStats = async (refresh = false, targetSort = sortBy) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ sort: targetSort });
      if (refresh) qs.set('refresh', '1');
      const res = await apiGet<PlayerStatsResponse & { success: boolean }>(
        `/api/servers/${encodeURIComponent(serverName)}/players/stats?${qs.toString()}`,
      );
      setData(res);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStats(false, sortBy);
  }, [serverName, sortBy]);

  const players = data?.players || [];

  const totals = useMemo(() => {
    let totalMinutes = 0;
    let totalKills = 0;
    let totalBlocks = 0;
    for (const p of players) {
      totalMinutes += p.playTimeMinutes;
      totalKills += p.mobKills + p.playerKills;
      totalBlocks += p.blocksMined;
    }
    return { totalMinutes, totalKills, totalBlocks };
  }, [players]);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Icons.Trophy size={18} className="text-amber-400" />
          <div>
            <h3 className="text-sm font-semibold m-0">
              สถิติผู้เล่น &amp; Leaderboard
            </h3>
            <p className="text-xs text-slate-400 m-0">
              อ่านจากไฟล์สถิติของโลก {data?.worldName || 'world'} (ทำงานได้แม้ปิดเซิร์ฟเวอร์)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="เรียงลำดับสถิติผู้เล่น"
            className="input !w-auto !min-h-[36px] text-xs"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as PlayerStatsSortBy)}
          >
            <option value="playTime">เรียงตามเวลาเล่นสะสม</option>
            <option value="kills">เรียงตามจำนวนกำจัด (Mob + Player)</option>
            <option value="blocksMined">เรียงตามจำนวนขุดบล็อก</option>
            <option value="distance">เรียงตามระยะทางเดินทาง</option>
            <option value="deaths">เรียงตามจำนวนตาย</option>
          </select>

          <TactileButton
            type="button"
            className="btn btn-sm btn-secondary"
            pending={loading}
            onClick={() => void loadStats(true, sortBy)}
          >
            <Icons.Refresh size={14} />
            <span>รีเฟรช</span>
          </TactileButton>
        </div>
      </div>

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="panel py-3 px-4">
          <div className="text-xs text-slate-400">ผู้เล่นที่มีสถิติ</div>
          <div className="text-xl font-bold tabular-nums text-slate-100 mt-1">
            {players.length.toLocaleString()} คน
          </div>
        </div>
        <div className="panel py-3 px-4">
          <div className="text-xs text-slate-400">เวลาเล่นรวมทุกคน</div>
          <div className="text-xl font-bold tabular-nums text-blue-300 mt-1">
            {formatPlayTime(totals.totalMinutes)}
          </div>
        </div>
        <div className="panel py-3 px-4">
          <div className="text-xs text-slate-400">กำจัด Mob / Player รวม</div>
          <div className="text-xl font-bold tabular-nums text-emerald-300 mt-1">
            {totals.totalKills.toLocaleString()}
          </div>
        </div>
        <div className="panel py-3 px-4">
          <div className="text-xs text-slate-400">ขุดบล็อกรวม</div>
          <div className="text-xl font-bold tabular-nums text-amber-300 mt-1">
            {totals.totalBlocks.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Leaderboard */}
      {loading && players.length === 0 ? (
        <div className="panel py-12 text-center text-sm text-slate-400">
          กำลังอ่านสถิติผู้เล่นจากเซิร์ฟเวอร์...
        </div>
      ) : players.length === 0 ? (
        <div className="panel py-12 text-center space-y-2">
          <Icons.Trophy size={26} className="mx-auto text-slate-500" />
          <h4 className="text-base font-semibold m-0">ยังไม่มีข้อมูลสถิติผู้เล่นในโลกนี้</h4>
          <p className="text-xs text-slate-400 m-0">
            สถิติจะถูกสร้างอัตโนมัติในโฟลเดอร์ stats หลังผู้เล่นเข้าเกมและระบบบันทึกโลก
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block panel p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#0d1218] text-slate-400">
                  <tr>
                    <th className="p-3 border-b border-slate-800 w-16">อันดับ</th>
                    <th className="p-3 border-b border-slate-800">ผู้เล่น</th>
                    <th className="p-3 border-b border-slate-800">เวลาเล่น</th>
                    <th className="p-3 border-b border-slate-800">Kills (Mob / PvP)</th>
                    <th className="p-3 border-b border-slate-800">ตาย</th>
                    <th className="p-3 border-b border-slate-800">ขุดบล็อก (ยอดนิยม)</th>
                    <th className="p-3 border-b border-slate-800">ระยะทาง</th>
                    <th className="p-3 border-b border-slate-800 text-right">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {players.map((p: PlayerStatsEntry, idx: number) => {
                    const isExpanded = expandedUuid === p.uuid;
                    const topBlock = p.topMined[0];
                    return (
                      <React.Fragment key={p.uuid}>
                        <tr className="hover:bg-slate-800/35">
                          <td className="p-3">
                            <span
                              className={`inline-flex items-center justify-center w-7 h-7 rounded-md border font-bold tabular-nums ${rankBadgeClass(idx)}`}
                            >
                              #{idx + 1}
                            </span>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2.5">
                              <PixelAvatar name={p.name} size={32} />
                              <div>
                                <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                                  <span>{p.name}</span>
                                  {p.online ? (
                                    <span
                                      className="w-2 h-2 rounded-full bg-emerald-400"
                                      title="ออนไลน์"
                                    />
                                  ) : null}
                                </div>
                                <div className="text-[11px] text-slate-500 mono">
                                  คราฟต์ {p.itemsCrafted.toLocaleString()} ชิ้น
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="p-3 tabular-nums font-medium text-blue-300">
                            {formatPlayTime(p.playTimeMinutes)}
                          </td>
                          <td className="p-3 tabular-nums text-slate-200">
                            {(p.mobKills + p.playerKills).toLocaleString()}
                            <span className="text-slate-400 ml-1">
                              ({p.mobKills} / {p.playerKills})
                            </span>
                          </td>
                          <td className="p-3 tabular-nums text-red-300">
                            {p.deaths.toLocaleString()}
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              {topBlock ? (
                                <MinecraftItemIcon itemId={topBlock.id} size={22} />
                              ) : null}
                              <div className="tabular-nums">
                                <div className="font-medium text-slate-200">
                                  {p.blocksMined.toLocaleString()}
                                </div>
                                {topBlock ? (
                                  <div className="text-[11px] text-slate-400">
                                    {formatMcId(topBlock.id)} ({topBlock.count.toLocaleString()})
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="p-3 tabular-nums text-slate-300">
                            {p.distanceKm.toFixed(2)} km
                          </td>
                          <td className="p-3 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedUuid((cur) =>
                                  cur === p.uuid ? null : p.uuid,
                                )
                              }
                              className="btn btn-xs btn-secondary"
                            >
                              {isExpanded ? 'ซ่อน Top 5' : 'ดู Top 5'}
                            </button>
                          </td>
                        </tr>
                        {isExpanded ? (
                          <tr className="bg-[#0b0f14]">
                            <td colSpan={8} className="p-4">
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                  <div className="text-xs font-semibold text-amber-300">
                                    Top 5 บล็อกที่ขุดมากที่สุด
                                  </div>
                                  {p.topMined.length === 0 ? (
                                    <p className="text-xs text-slate-500 m-0">ไม่มีข้อมูลการขุด</p>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {p.topMined.map((item) => (
                                        <div
                                          key={item.id}
                                          className="flex items-center justify-between px-2.5 py-1.5 rounded bg-slate-900/70 border border-slate-800"
                                        >
                                          <div className="flex items-center gap-2">
                                            <MinecraftItemIcon itemId={item.id} size={22} />
                                            <span className="text-slate-200">
                                              {formatMcId(item.id)}
                                            </span>
                                          </div>
                                          <span className="tabular-nums font-semibold text-amber-300">
                                            {item.count.toLocaleString()}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <div className="space-y-2">
                                  <div className="text-xs font-semibold text-emerald-300">
                                    Top 5 มอนสเตอร์ / เอนทิตีที่กำจัดมากที่สุด
                                  </div>
                                  {p.topKilled.length === 0 ? (
                                    <p className="text-xs text-slate-500 m-0">ไม่มีข้อมูลการกำจัด</p>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {p.topKilled.map((mob) => (
                                        <div
                                          key={mob.id}
                                          className="flex items-center justify-between px-2.5 py-1.5 rounded bg-slate-900/70 border border-slate-800"
                                        >
                                          <span className="text-slate-200">
                                            {formatMcId(mob.id)}
                                          </span>
                                          <span className="tabular-nums font-semibold text-emerald-300">
                                            {mob.count.toLocaleString()}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {players.map((p, idx) => {
              const isExpanded = expandedUuid === p.uuid;
              return (
                <article key={p.uuid} className="panel space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-md border text-xs font-bold tabular-nums shrink-0 ${rankBadgeClass(idx)}`}
                      >
                        #{idx + 1}
                      </span>
                      <PixelAvatar name={p.name} size={34} />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-100 truncate">
                          {p.name}
                        </div>
                        <div className="text-xs text-blue-300 tabular-nums">
                          {formatPlayTime(p.playTimeMinutes)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-xs btn-secondary shrink-0"
                      onClick={() =>
                        setExpandedUuid((cur) => (cur === p.uuid ? null : p.uuid))
                      }
                    >
                      {isExpanded ? 'ซ่อน' : 'Top 5'}
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center text-xs bg-slate-900/60 rounded-lg p-2 border border-slate-800">
                    <div>
                      <div className="text-slate-400">Kills</div>
                      <div className="font-semibold tabular-nums text-emerald-300">
                        {p.mobKills + p.playerKills}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">ขุดบล็อก</div>
                      <div className="font-semibold tabular-nums text-amber-300">
                        {p.blocksMined.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">ระยะทาง</div>
                      <div className="font-semibold tabular-nums text-slate-200">
                        {p.distanceKm.toFixed(1)} km
                      </div>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="space-y-2 pt-2 border-t border-slate-800 text-xs">
                      <div className="font-semibold text-amber-300">
                        Top 5 บล็อกที่ขุด
                      </div>
                      {p.topMined.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between text-slate-300"
                        >
                          <span className="flex items-center gap-1.5">
                            <MinecraftItemIcon itemId={item.id} size={18} />
                            {formatMcId(item.id)}
                          </span>
                          <span className="tabular-nums font-semibold">
                            {item.count.toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
