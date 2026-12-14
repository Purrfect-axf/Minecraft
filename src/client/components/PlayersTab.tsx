import React, { useEffect, useMemo, useState } from 'react';
import type { PlayerEntry } from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { InventoryModal } from './InventoryModal.tsx';
import { PlayerStatsView } from './PlayerStatsView.tsx';
import { PixelAvatar, TactileButton } from './UiPrimitives.tsx';

type PlayerSubTab = 'online' | 'op' | 'whitelist' | 'recent' | 'banned' | 'stats';

interface BannedEntry {
  name: string;
  uuid: string | null;
  reason: string | null;
  created: string | null;
  expires: string | null;
}

export function PlayersTab({
  serverName,
  ipPort,
  canModeratePlayers = true,
  onConfirm,
  onToast,
}: {
  serverName: string | null;
  ipPort: string;
  canModeratePlayers?: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<PlayerSubTab>('online');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [players, setPlayers] = useState<PlayerEntry[]>([]);
  const [banned, setBanned] = useState<BannedEntry[]>([]);
  const [onlineCount, setOnlineCount] = useState(0);
  const [maxPlayers, setMaxPlayers] = useState(20);
  const [whitelistEnabled, setWhitelistEnabled] = useState(false);

  const [quickPlayerName, setQuickPlayerName] = useState('');
  const [tpTargetFor, setTpTargetFor] = useState<string | null>(null);
  const [tpMode, setTpMode] = useState<'player' | 'coords'>('player');
  const [tpDestPlayer, setTpDestPlayer] = useState('');
  const [tpCoords, setTpCoords] = useState({ x: '0', y: '64', z: '0' });
  const [invPlayer, setInvPlayer] = useState<string | null>(null);

  const loadPlayers = async () => {
    if (!serverName) return;
    setLoading(true);
    try {
      const res = await apiGet<{
        players: PlayerEntry[];
        onlineCount: number;
        maxPlayers: number;
        whitelistEnabled: boolean;
        banned: BannedEntry[];
      }>(`/api/servers/${encodeURIComponent(serverName)}/players`);
      setPlayers(res.players || []);
      setBanned(res.banned || []);
      setOnlineCount(res.onlineCount || 0);
      setMaxPlayers(res.maxPlayers || 20);
      setWhitelistEnabled(Boolean(res.whitelistEnabled));
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPlayers();
  }, [serverName]);

  const counts = useMemo(() => {
    return {
      online: players.filter((p) => p.online).length,
      op: players.filter((p) => p.isOp).length,
      whitelist: players.filter((p) => p.isWhitelisted).length,
      recent: players.length,
    };
  }, [players]);

  const visiblePlayers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return players.filter((p) => {
      if (subTab === 'online' && !p.online) return false;
      if (subTab === 'op' && !p.isOp) return false;
      if (subTab === 'whitelist' && !p.isWhitelisted) return false;
      if (q && !p.name.toLowerCase().includes(q) && !(p.uuid || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [players, subTab, search]);

  const runAction = async (
    action: string,
    payload: Record<string, unknown>,
    successMsg: string,
  ) => {
    if (!serverName) return;
    try {
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/players/action`,
        { action, ...payload },
      );
      onToast('success', successMsg);
      await loadPlayers();
    } catch (err) {
      onToast('error', (err as Error).message);
    }
  };

  const handleKickOrBan = async (kind: 'kick' | 'ban', name: string) => {
    const res = await onConfirm({
      title: kind === 'ban' ? `ยืนยันการแบน ${name}` : `ยืนยันการเตะ ${name}`,
      description:
        kind === 'ban'
          ? `ผู้เล่น "${name}" จะถูกแบนและไม่สามารถเข้าเซิร์ฟเวอร์ได้จนกว่าจะปลดแบน`
          : `ผู้เล่น "${name}" จะถูกเตะออกจากเซิร์ฟเวอร์ทันที`,
      confirmLabel: kind === 'ban' ? 'แบนผู้เล่น' : 'เตะผู้เล่น',
      variant: kind === 'ban' ? 'danger' : 'warning',
      inputPrompt: {
        label: 'เหตุผล (ไม่บังคับ)',
        placeholder: 'ระบุเหตุผล...',
      },
    });
    if (!res.confirmed) return;
    await runAction(
      kind,
      { playerName: name, reason: res.value },
      kind === 'ban' ? `แบน ${name} แล้ว` : `เตะ ${name} ออกจากเซิร์ฟเวอร์แล้ว`,
    );
  };

  const handleDeop = async (name: string) => {
    const res = await onConfirm({
      title: `ถอดสิทธิ์ OP ของ ${name}`,
      description: `ยืนยันการถอดสิทธิ์ผู้ดูแลระบบ (OP) ของผู้เล่น "${name}" ใช่หรือไม่?`,
      confirmLabel: 'ถอด OP',
      variant: 'warning',
    });
    if (!res.confirmed) return;
    await runAction('deop', { playerName: name }, `ถอดสิทธิ์ OP ของ ${name} แล้ว`);
  };

  if (!serverName) return null;

  return (
    <div className="space-y-4">
      {/* Sub-tabs & Filter */}
      <div className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['online', `ออนไลน์ (${counts.online})`],
                ['op', `OP (${counts.op})`],
                ['whitelist', `Whitelist (${counts.whitelist})`],
                ['recent', `ล่าสุด (${counts.recent})`],
                ['banned', `แบน (${banned.length})`],
                ['stats', 'สถิติ'],
              ] as Array<[PlayerSubTab, string]>
            ).map(([id, label]) => (
              <TactileButton
                key={id}
                type="button"
                className={`btn btn-sm ${subTab === id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setSubTab(id)}
              >
                {id === 'stats' ? <Icons.Trophy size={13} /> : null}
                <span>{label}</span>
              </TactileButton>
            ))}
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span>ออนไลน์: {onlineCount}/{maxPlayers}</span>
            <span>•</span>
            <span>
              Whitelist:{' '}
              <strong className={whitelistEnabled ? 'text-emerald-400' : 'text-slate-400'}>
                {whitelistEnabled ? 'เปิด' : 'ปิด'}
              </strong>
            </span>
          </div>
        </div>

        {subTab !== 'stats' ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                <Icons.Search size={15} />
              </span>
              <input
                type="search"
                className="input pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ค้นหาชื่อผู้เล่น หรือ UUID..."
                aria-label="ค้นหาชื่อผู้เล่น"
              />
            </div>

            {canModeratePlayers ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  className="input w-40"
                  value={quickPlayerName}
                  onChange={(e) => setQuickPlayerName(e.target.value)}
                  placeholder="ชื่อผู้เล่นใหม่..."
                />
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={!quickPlayerName.trim()}
                  onClick={async () => {
                    const name = quickPlayerName.trim();
                    await runAction(
                      'whitelist-add',
                      { playerName: name },
                      `เพิ่ม ${name} เข้า Whitelist แล้ว`,
                    );
                    setQuickPlayerName('');
                  }}
                >
                  + Whitelist
                </TactileButton>
                <TactileButton
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={!quickPlayerName.trim()}
                  onClick={async () => {
                    const name = quickPlayerName.trim();
                    await runAction('op', { playerName: name }, `ให้ OP กับ ${name} แล้ว`);
                    setQuickPlayerName('');
                  }}
                >
                  + OP
                </TactileButton>
              </div>
            ) : null}

            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              pending={loading}
              onClick={loadPlayers}
            >
              <Icons.Refresh size={14} />
              <span>รีเฟรช</span>
            </TactileButton>
          </div>
        ) : null}

        {!canModeratePlayers ? (
          <div className="rounded-lg border border-[var(--border-default)] bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
            สิทธิ์ Viewer ดูได้อย่างเดียว
          </div>
        ) : null}
      </div>

      {subTab === 'stats' ? (
        <PlayerStatsView serverName={serverName} onToast={onToast} />
      ) : subTab === 'banned' ? (
        (() => {
          const q = search.trim().toLowerCase();
          const visibleBanned = banned.filter(
            (b) =>
              !q ||
              b.name.toLowerCase().includes(q) ||
              (b.uuid || '').toLowerCase().includes(q) ||
              (b.reason || '').toLowerCase().includes(q),
          );
          if (visibleBanned.length === 0) {
            return (
              <div className="panel py-10 text-center space-y-2">
                <div className="inline-flex p-3 rounded-full bg-slate-800/70 text-slate-400">
                  <Icons.Shield size={24} />
                </div>
                <h3 className="text-base font-semibold m-0">ไม่มีผู้เล่นที่ถูกแบน</h3>
              </div>
            );
          }
          return (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {visibleBanned.map((entry) => (
                <article
                  key={`${entry.name}-${entry.uuid || ''}`}
                  className="panel flex flex-col justify-between gap-3 border-red-500/25"
                >
                  <div className="flex items-start gap-3">
                    <PixelAvatar name={entry.name} size={40} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <strong className="text-sm text-slate-100 truncate">
                          {entry.name}
                        </strong>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/20 text-red-300 border border-red-500/35">
                          BANNED
                        </span>
                      </div>
                      {entry.uuid ? (
                        <div className="text-[11px] mono text-slate-400 truncate">
                          {entry.uuid}
                        </div>
                      ) : null}
                      <div className="text-xs text-slate-300">
                        เหตุผล: {entry.reason || 'ไม่ระบุ'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {entry.created ? `แบนเมื่อ: ${entry.created}` : null}
                        {entry.expires ? ` • หมดอายุ: ${entry.expires}` : null}
                      </div>
                    </div>
                  </div>
                  {canModeratePlayers ? (
                    <div className="flex justify-end pt-1 border-t border-[var(--border-subtle)]">
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-success"
                        onClick={async () => {
                          const ok = await onConfirm({
                            title: `ปลดแบน ${entry.name}`,
                            description: `อนุญาตให้ผู้เล่น "${entry.name}" กลับเข้าเซิร์ฟเวอร์ได้อีกครั้งใช่หรือไม่?`,
                            confirmLabel: 'ปลดแบน',
                            variant: 'primary',
                          });
                          if (!ok.confirmed) return;
                          await runAction(
                            'pardon',
                            { playerName: entry.name },
                            `ปลดแบน ${entry.name} เรียบร้อย`,
                          );
                        }}
                      >
                        <Icons.Check size={13} />
                        <span>ปลดแบน</span>
                      </TactileButton>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          );
        })()
      ) : (
        <>
          {/* Player Cards Grid */}
          {visiblePlayers.length === 0 ? (
        <div className="panel py-10 text-center space-y-3">
          <div className="inline-flex p-3 rounded-full bg-slate-800/70 text-slate-400">
            <Icons.Users size={24} />
          </div>
          {subTab === 'online' ? (
            <>
              <h3 className="text-base font-semibold m-0">ไม่มีผู้เล่นออนไลน์</h3>
              <p className="text-xs text-slate-400 m-0">
                {ipPort}
              </p>
              <TactileButton
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(ipPort);
                    onToast('success', 'คัดลอก IP แล้ว');
                  } catch {
                    // Ignore
                  }
                }}
              >
                <Icons.Copy size={14} />
                <span>คัดลอก IP</span>
              </TactileButton>
            </>
          ) : (
            <h3 className="text-base font-semibold m-0">ไม่มีรายชื่อ</h3>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {visiblePlayers.map((player) => (
            <article
              key={player.name}
              className="panel flex flex-col justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <PixelAvatar name={player.name} size={48} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-sm font-bold text-slate-100 truncate m-0">
                      {player.name}
                    </h3>
                    {player.online ? (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                        ● ออนไลน์
                      </span>
                    ) : null}
                    {player.isOp ? (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35">
                        OP{player.opLevel ? ` Lv.${player.opLevel}` : ''}
                      </span>
                    ) : null}
                    {player.isWhitelisted ? (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/35">
                        Whitelist
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-slate-400 mono truncate mt-1">
                    {player.uuid ? `UUID: ${player.uuid}` : 'UUID: ไม่ระบุ'}
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/80">
                {player.online ? (
                  <>
                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() => setInvPlayer(player.name)}
                    >
                      {canModeratePlayers ? 'คลัง/ยึดของ' : 'ดูคลัง'}
                    </TactileButton>

                    {canModeratePlayers ? (
                      <>
                        <select
                          aria-label={`เปลี่ยน Gamemode ของ ${player.name}`}
                          defaultValue=""
                          onChange={(e) => {
                            const mode = e.target.value;
                            if (!mode) return;
                            e.target.value = '';
                            void runAction(
                              'gamemode',
                              { playerName: player.name, gamemode: mode },
                              `เปลี่ยนโหมด ${player.name} เป็น ${mode}`,
                            );
                          }}
                          className="input !w-auto !min-h-[28px] !py-0 !px-2 text-xs"
                        >
                          <option value="">Gamemode ▾</option>
                          <option value="survival">Survival</option>
                          <option value="creative">Creative</option>
                          <option value="adventure">Adventure</option>
                          <option value="spectator">Spectator</option>
                        </select>

                        <TactileButton
                          type="button"
                          className="btn btn-xs btn-secondary"
                          onClick={() =>
                            setTpTargetFor((cur) =>
                              cur === player.name ? null : player.name,
                            )
                          }
                        >
                          TP
                        </TactileButton>
                      </>
                    ) : null}
                  </>
                ) : (
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => setInvPlayer(player.name)}
                  >
                    ดูคลัง
                  </TactileButton>
                )}

                {canModeratePlayers ? (
                  <>
                    {player.isOp ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-warning"
                        onClick={() => handleDeop(player.name)}
                      >
                        ถอด OP
                      </TactileButton>
                    ) : (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() =>
                          runAction('op', { playerName: player.name }, `ให้ OP ${player.name} แล้ว`)
                        }
                      >
                        ให้ OP
                      </TactileButton>
                    )}

                    {player.isWhitelisted ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() =>
                          runAction(
                            'whitelist-remove',
                            { playerName: player.name },
                            `ลบ ${player.name} ออกจาก Whitelist แล้ว`,
                          )
                        }
                      >
                        ลบ Whitelist
                      </TactileButton>
                    ) : (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() =>
                          runAction(
                            'whitelist-add',
                            { playerName: player.name },
                            `เพิ่ม ${player.name} เข้า Whitelist แล้ว`,
                          )
                        }
                      >
                        + Whitelist
                      </TactileButton>
                    )}

                    {player.online ? (
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-warning"
                        onClick={() => handleKickOrBan('kick', player.name)}
                      >
                        Kick
                      </TactileButton>
                    ) : null}

                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-danger-outline"
                      onClick={() => handleKickOrBan('ban', player.name)}
                    >
                      Ban
                    </TactileButton>
                  </>
                ) : null}
              </div>

              {/* TP Inline Popover */}
              {tpTargetFor === player.name ? (
                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-2.5 space-y-2 text-xs">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTpMode('player')}
                      className={`btn btn-xs ${tpMode === 'player' ? 'btn-primary' : 'btn-secondary'}`}
                    >
                      หาผู้เล่น
                    </button>
                    <button
                      type="button"
                      onClick={() => setTpMode('coords')}
                      className={`btn btn-xs ${tpMode === 'coords' ? 'btn-primary' : 'btn-secondary'}`}
                    >
                      พิกัด XYZ
                    </button>
                  </div>

                  {tpMode === 'player' ? (
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        className="input !min-h-[32px] text-xs"
                        placeholder="ชื่อผู้เล่นปลายทาง"
                        value={tpDestPlayer}
                        onChange={(e) => setTpDestPlayer(e.target.value)}
                      />
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={!tpDestPlayer.trim()}
                        onClick={async () => {
                          await runAction(
                            'tp',
                            { playerName: player.name, targetPlayer: tpDestPlayer.trim() },
                            `วาป ${player.name} ไปหา ${tpDestPlayer.trim()} แล้ว`,
                          );
                          setTpTargetFor(null);
                        }}
                      >
                        วาป
                      </TactileButton>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <input
                          key={axis}
                          type="number"
                          aria-label={axis}
                          className="input !min-h-[32px] text-xs w-16"
                          value={tpCoords[axis]}
                          onChange={(e) =>
                            setTpCoords((prev) => ({ ...prev, [axis]: e.target.value }))
                          }
                        />
                      ))}
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-primary"
                        onClick={async () => {
                          await runAction(
                            'tp',
                            {
                              playerName: player.name,
                              x: Number(tpCoords.x),
                              y: Number(tpCoords.y),
                              z: Number(tpCoords.z),
                            },
                            `วาป ${player.name} ไปยังพิกัดแล้ว`,
                          );
                          setTpTargetFor(null);
                        }}
                      >
                        วาป
                      </TactileButton>
                    </div>
                  )}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}

      {/* Banned Players Quick Unban List */}
      {banned.length > 0 ? (
        <section className="panel space-y-2.5">
          <h3 className="text-sm font-semibold m-0">
            รายชื่อที่ถูกแบน ({banned.length})
          </h3>
          <div className="flex flex-wrap gap-2">
            {banned.map((b) => (
              <div
                key={b.name}
                className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs"
              >
                <span className="font-semibold text-red-200">{b.name}</span>
                {b.reason ? (
                  <span className="text-slate-400">({b.reason})</span>
                ) : null}
                {canModeratePlayers ? (
                  <TactileButton
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() =>
                      runAction('pardon', { playerName: b.name }, `ปลดแบน ${b.name} แล้ว`)
                    }
                  >
                    ปลดแบน
                  </TactileButton>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
        </>
      )}

      <InventoryModal
        open={Boolean(invPlayer)}
        serverName={serverName}
        playerName={invPlayer}
        onlinePlayers={players.filter((p) => p.online).map((p) => p.name)}
        onClose={() => setInvPlayer(null)}
        onConfirm={onConfirm}
        onToast={onToast}
      />
    </div>
  );
}
