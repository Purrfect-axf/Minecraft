import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { GameruleEntry, WorldControlState } from '../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { MC_TEXT_COLORS, type McTextColorId } from '../../lib/mc-colors.ts';
import type { ConfirmDialogRequest, ConfirmDialogResult } from '../ConfirmDialog.tsx';
import type { ToastKind } from '../ToastHost.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

const TIME_PRESETS = [
  { id: 'day', label: 'กลางวัน (06:00)', icon: Icons.Sun },
  { id: 'noon', label: 'เที่ยงวัน (12:00)', icon: Icons.Sun },
  { id: 'sunset', label: 'พลบค่ำ (18:00)', icon: Icons.Compass },
  { id: 'night', label: 'กลางคืน (19:00)', icon: Icons.Moon },
  { id: 'midnight', label: 'เที่ยงคืน (00:00)', icon: Icons.Moon },
] as const;

const WEATHER_OPTIONS = [
  { id: 'clear', label: 'แดดออก (Clear)', icon: Icons.Sun },
  { id: 'rain', label: 'ฝนตก (Rain)', icon: Icons.CloudRain },
  { id: 'thunder', label: 'พายุฟ้าคะนอง (Thunder)', icon: Icons.Zap },
] as const;

const BORDER_PRESETS = [
  { label: '500', value: 500 },
  { label: '1,000', value: 1000 },
  { label: '2,500', value: 2500 },
  { label: '5,000', value: 5000 },
  { label: 'ค่าเริ่มต้น (59M)', value: 59999968 },
] as const;

export function WorldControlView({
  serverName,
  isOnlineHint,
  onConfirm,
  onToast,
}: {
  serverName: string;
  isOnlineHint: boolean;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: ToastKind, msg: string) => void;
}) {
  const [state, setState] = useState<WorldControlState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [weatherDuration, setWeatherDuration] = useState<string>('');
  const [borderInput, setBorderInput] = useState<string>('2500');
  const [borderTransition, setBorderTransition] = useState<string>('0');
  const [borderDirty, setBorderDirty] = useState(false);

  const [broadcastMode, setBroadcastMode] = useState<'title' | 'actionbar' | 'say'>('title');
  const [broadcastColor, setBroadcastColor] = useState<McTextColorId>('gold');
  const [broadcastMsg, setBroadcastMsg] = useState('');
  const [broadcastSubtitle, setBroadcastSubtitle] = useState('');

  const [ruleSearch, setRuleSearch] = useState('');
  const [ruleFilter, setRuleFilter] = useState<'all' | 'boolean' | 'number'>('all');
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await apiGet<{ state: WorldControlState }>(
        `/api/servers/${encodeURIComponent(serverName)}/world/state`,
      );
      setState(res.state);
      if (res.state.worldBorderSize !== null && !borderDirty) {
        setBorderInput(String(Math.round(res.state.worldBorderSize)));
      }
      const nextDrafts: Record<string, string> = {};
      for (const r of res.state.gamerules) {
        if (r.type === 'number' && r.value !== null) {
          nextDrafts[r.name] = String(r.value);
        }
      }
      setNumericDrafts((prev) => ({ ...nextDrafts, ...prev }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [serverName, borderDirty]);

  useEffect(() => {
    setBorderDirty(false);
    setNumericDrafts({});
    void loadState();
  }, [serverName, isOnlineHint]);

  const filteredRules = useMemo(() => {
    const list = state?.gamerules ?? [];
    const q = ruleSearch.trim().toLowerCase();
    return list.filter((rule) => {
      if (ruleFilter !== 'all' && rule.type !== ruleFilter) return false;
      if (!q) return true;
      return (
        rule.name.toLowerCase().includes(q) ||
        rule.labelTh.toLowerCase().includes(q) ||
        rule.descriptionTh.toLowerCase().includes(q)
      );
    });
  }, [state?.gamerules, ruleSearch, ruleFilter]);

  const controlsEnabled = Boolean(state?.online);
  const selectedColorOption =
    MC_TEXT_COLORS.find((c) => c.id === broadcastColor) ?? MC_TEXT_COLORS[0];

  const handleSetTime = async (preset: string, label: string) => {
    setBusyKey(`time:${preset}`);
    try {
      await apiPost(`/api/servers/${encodeURIComponent(serverName)}/world/time`, {
        preset,
      });
      onToast('success', `เปลี่ยนเวลาเป็น "${label}" แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetWeather = async (weather: string, label: string) => {
    setBusyKey(`weather:${weather}`);
    try {
      const dur = weatherDuration ? Number.parseInt(weatherDuration, 10) : undefined;
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/world/weather`,
        {
          weather,
          ...(dur ? { durationSeconds: dur } : {}),
        },
      );
      onToast('success', `เปลี่ยนสภาพอากาศเป็น "${label}" แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetBorder = async (e: React.FormEvent) => {
    e.preventDefault();
    const size = Number(borderInput.trim());
    if (!Number.isFinite(size) || size < 10 || size > 59999968) {
      onToast('error', 'ขนาด World Border ต้องอยู่ระหว่าง 10 ถึง 59,999,968 บล็อก');
      return;
    }

    if (size < 100) {
      const ok = await onConfirm({
        title: 'ยืนยันตั้งค่าขอบเขตโลกขนาดแคบ',
        description: `ขอบเขตโลกแคบกว่า 100 บล็อก (ตั้งค่าเป็น ${size} บล็อก) อาจบีบหรือสร้างความเสียหายแก่ผู้เล่นที่อยู่นอกเขตได้ ต้องการตั้งค่าหรือไม่?`,
        confirmLabel: 'ตั้งค่า World Border',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }

    setBusyKey('border');
    try {
      const transitionSeconds = Number.parseInt(borderTransition, 10) || 0;
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/world/border`,
        {
          size,
          ...(transitionSeconds > 0 ? { transitionSeconds } : {}),
        },
      );
      setBorderDirty(false);
      onToast('success', `ตั้งค่า World Border เป็น ${size.toLocaleString()} บล็อกแล้ว`);
      await loadState();
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    const message = broadcastMsg.replace(/[\r\n\0]+/g, ' ').trim();
    if (!message) {
      onToast('error', 'กรุณากรอกข้อความประกาศ');
      return;
    }
    const subtitle = broadcastSubtitle.replace(/[\r\n\0]+/g, ' ').trim();

    setBusyKey('broadcast');
    try {
      await apiPost(
        `/api/servers/${encodeURIComponent(serverName)}/world/broadcast`,
        {
          mode: broadcastMode,
          message,
          ...(broadcastMode === 'title' && subtitle ? { subtitle } : {}),
          color: broadcastColor,
        },
      );
      onToast('success', 'ส่งประกาศถึงผู้เล่นทุกคนแล้ว');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleBooleanRule = async (rule: GameruleEntry) => {
    if (!controlsEnabled || !rule.supported || busyKey) return;
    const nextVal = !(rule.value === true);
    setBusyKey(`rule:${rule.name}`);
    try {
      const res = await apiPost<{ resolvedRule?: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/world/gamerule`,
        { rule: rule.name, value: nextVal },
      );
      setState((prev) =>
        prev
          ? {
              ...prev,
              gamerules: prev.gamerules.map((g) =>
                g.name === rule.name
                  ? {
                      ...g,
                      value: nextVal,
                      resolvedName: res.resolvedRule || g.resolvedName,
                    }
                  : g,
              ),
            }
          : prev,
      );
      onToast(
        'success',
        `${rule.labelTh} (${rule.name}) → ${nextVal ? 'เปิด' : 'ปิด'}`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveNumericRule = async (rule: GameruleEntry) => {
    if (!controlsEnabled || !rule.supported || busyKey) return;
    const raw = (numericDrafts[rule.name] ?? String(rule.value ?? '')).trim();
    const parsed = Number.parseInt(raw, 10);
    const min = rule.min ?? 0;
    const max = rule.max ?? 1000;
    if (!/^-?\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      onToast('error', `${rule.name} ต้องเป็นจำนวนเต็มระหว่าง ${min}–${max}`);
      return;
    }

    setBusyKey(`rule:${rule.name}`);
    try {
      const res = await apiPost<{ resolvedRule?: string }>(
        `/api/servers/${encodeURIComponent(serverName)}/world/gamerule`,
        { rule: rule.name, value: parsed },
      );
      setState((prev) =>
        prev
          ? {
              ...prev,
              gamerules: prev.gamerules.map((g) =>
                g.name === rule.name
                  ? {
                      ...g,
                      value: parsed,
                      resolvedName: res.resolvedRule || g.resolvedName,
                    }
                  : g,
              ),
            }
          : prev,
      );
      onToast('success', `ตั้งค่า ${rule.name} = ${parsed} แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !state) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-14 rounded-lg bg-[var(--bg-elevated)]" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="h-44 rounded-lg bg-[var(--bg-elevated)]" />
          <div className="h-44 rounded-lg bg-[var(--bg-elevated)]" />
          <div className="h-52 rounded-lg bg-[var(--bg-elevated)]" />
          <div className="h-52 rounded-lg bg-[var(--bg-elevated)]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Status Header + Offline Guard Banner */}
      {!controlsEnabled ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-start gap-2">
          <Icons.AlertTriangle size={16} className="shrink-0 text-amber-400 mt-0.5" />
          <span>
            เซิร์ฟเวอร์ปิดอยู่ — ปุ่มควบคุมโลก ประกาศ และ Gamerules จะเปิดใช้งานเมื่อเซิร์ฟเวอร์ออนไลน์
          </span>
        </div>
      ) : null}

      {errorMsg ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            โลกที่ใช้งานอยู่:{' '}
            <strong className="text-slate-100">{state?.activeWorld || 'world'}</strong>
          </span>
          <span>•</span>
          <span className={controlsEnabled ? 'text-emerald-300' : 'text-slate-400'}>
            สถานะ RCON: {controlsEnabled ? 'พร้อมสั่งงาน' : 'ออฟไลน์'}
          </span>
        </div>
        <TactileButton
          type="button"
          className="btn btn-xs btn-secondary"
          pending={loading}
          onClick={loadState}
        >
          <Icons.Refresh size={13} />
          <span>รีเฟรช</span>
        </TactileButton>
      </div>

      {/* Top Grid: Time + Weather + World Border + Broadcast */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Time Presets */}
        <section
          className={`panel space-y-3 ${!controlsEnabled ? 'opacity-60' : ''}`}
        >
          <div className="flex items-center gap-2">
            <Icons.Clock size={16} className="text-amber-300" />
            <h3 className="text-sm font-semibold m-0">เวลาในเกม (Time Presets)</h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {TIME_PRESETS.map((preset, idx) => {
              const IconComp = preset.icon;
              return (
                <TactileButton
                  key={preset.id}
                  type="button"
                  disabled={!controlsEnabled || busyKey !== null}
                  pending={busyKey === `time:${preset.id}`}
                  onClick={() => handleSetTime(preset.id, preset.label)}
                  className={`btn btn-sm btn-secondary justify-start ${
                    idx === TIME_PRESETS.length - 1 ? 'col-span-2 sm:col-span-1' : ''
                  }`}
                >
                  <IconComp size={14} />
                  <span>{preset.label}</span>
                </TactileButton>
              );
            })}
          </div>
        </section>

        {/* Weather */}
        <section
          className={`panel space-y-3 ${!controlsEnabled ? 'opacity-60' : ''}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icons.CloudRain size={16} className="text-sky-300" />
              <h3 className="text-sm font-semibold m-0">สภาพอากาศ (Weather)</h3>
            </div>
            <select
              aria-label="ระยะเวลาสภาพอากาศ"
              disabled={!controlsEnabled}
              className="input !min-h-[34px] w-auto text-xs"
              value={weatherDuration}
              onChange={(e) => setWeatherDuration(e.target.value)}
            >
              <option value="">ระยะเวลา: ค่าเริ่มต้นเกม</option>
              <option value="60">1 นาที (60 วิ)</option>
              <option value="300">5 นาที (300 วิ)</option>
              <option value="900">15 นาที (900 วิ)</option>
              <option value="1800">30 นาที (1,800 วิ)</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {WEATHER_OPTIONS.map((opt) => {
              const IconComp = opt.icon;
              return (
                <TactileButton
                  key={opt.id}
                  type="button"
                  disabled={!controlsEnabled || busyKey !== null}
                  pending={busyKey === `weather:${opt.id}`}
                  onClick={() => handleSetWeather(opt.id, opt.label)}
                  className="btn btn-sm btn-secondary justify-start"
                >
                  <IconComp size={14} />
                  <span>{opt.label}</span>
                </TactileButton>
              );
            })}
          </div>
        </section>

        {/* World Border */}
        <section
          className={`panel space-y-3 ${!controlsEnabled ? 'opacity-60' : ''}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold m-0">ขอบเขตโลก (World Border)</h3>
            <span className="text-xs text-slate-400 tabular-nums">
              ขนาดปัจจุบัน:{' '}
              <strong className="text-slate-100">
                {state?.worldBorderSize !== null && state?.worldBorderSize !== undefined
                  ? `${Math.round(state.worldBorderSize).toLocaleString()} บล็อก`
                  : '-'}
              </strong>
            </span>
          </div>

          <form onSubmit={handleSetBorder} className="space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {BORDER_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  disabled={!controlsEnabled}
                  onClick={() => {
                    setBorderDirty(true);
                    setBorderInput(String(p.value));
                  }}
                  className="px-2 py-1 rounded text-xs border border-slate-700 bg-[#0d1218] text-slate-300 hover:border-slate-500 disabled:opacity-50"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <input
                  type="number"
                  min={10}
                  max={59999968}
                  disabled={!controlsEnabled}
                  aria-label="ขนาด World Border ใหม่"
                  className="input tabular-nums"
                  value={borderInput}
                  onChange={(e) => {
                    setBorderDirty(true);
                    setBorderInput(e.target.value);
                  }}
                  placeholder="10–59999968"
                />
              </div>
              <select
                aria-label="เวลาเปลี่ยนผ่าน World Border"
                disabled={!controlsEnabled}
                className="input"
                value={borderTransition}
                onChange={(e) => setBorderTransition(e.target.value)}
              >
                <option value="0">0 วิ (ทันที)</option>
                <option value="10">ค่อยๆ เปลี่ยนใน 10 วิ</option>
                <option value="30">ค่อยๆ เปลี่ยนใน 30 วิ</option>
                <option value="60">ค่อยๆ เปลี่ยนใน 60 วิ</option>
              </select>
            </div>

            <TactileButton
              type="submit"
              className="btn btn-sm btn-primary w-full sm:w-auto"
              disabled={!controlsEnabled || busyKey !== null}
              pending={busyKey === 'border'}
            >
              <span>ตั้งค่าขอบเขตโลก</span>
            </TactileButton>
          </form>
        </section>

        {/* Broadcast Center */}
        <section
          className={`panel space-y-3 ${!controlsEnabled ? 'opacity-60' : ''}`}
        >
          <div className="flex items-center gap-2">
            <Icons.Megaphone size={16} className="text-emerald-300" />
            <h3 className="text-sm font-semibold m-0">ประกาศในเกม (Broadcast)</h3>
          </div>

          <form onSubmit={handleSendBroadcast} className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'title', label: 'Title กลางจอ' },
                  { id: 'actionbar', label: 'Actionbar' },
                  { id: 'say', label: 'Say (แชต)' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={!controlsEnabled}
                  onClick={() => setBroadcastMode(m.id)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                    broadcastMode === m.id
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-700 bg-[#0d1218] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {broadcastMode !== 'say' ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {MC_TEXT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={!controlsEnabled}
                    title={`${c.labelTh} (${c.id})`}
                    onClick={() => setBroadcastColor(c.id)}
                    className={`w-5 h-5 rounded-full border transition-transform ${
                      broadcastColor === c.id
                        ? 'border-white ring-2 ring-emerald-400 scale-110'
                        : 'border-slate-600'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>ข้อความหลัก</span>
                <span className="tabular-nums">{broadcastMsg.length}/200</span>
              </div>
              <input
                type="text"
                maxLength={200}
                disabled={!controlsEnabled}
                className="input"
                value={broadcastMsg}
                onChange={(e) => setBroadcastMsg(e.target.value)}
                placeholder="เช่น เซิร์ฟเวอร์จะรีบูตในอีก 5 นาที หรือ กิจกรรมบอสเริ่มแล้ว!"
              />
            </div>

            {broadcastMode === 'title' ? (
              <input
                type="text"
                maxLength={200}
                disabled={!controlsEnabled}
                className="input"
                value={broadcastSubtitle}
                onChange={(e) => setBroadcastSubtitle(e.target.value)}
                placeholder="ข้อความรอง (Subtitle — ไม่บังคับ)"
              />
            ) : null}

            {/* Safe JSX Live Preview (no raw HTML injection) */}
            <div className="rounded-md border border-slate-800 bg-[#070a0e] px-3 py-2 text-center space-y-0.5">
              <div className="text-[10px] text-slate-500 uppercase tracking-wide">
                พรีวิว ({broadcastMode})
              </div>
              <div
                className="text-sm font-semibold break-words"
                style={{
                  color:
                    broadcastMode === 'say' ? '#e2e8f0' : selectedColorOption.hex,
                }}
              >
                {broadcastMsg.trim() || 'ตัวอย่างข้อความประกาศ'}
              </div>
              {broadcastMode === 'title' && broadcastSubtitle.trim() ? (
                <div
                  className="text-xs break-words opacity-90"
                  style={{ color: selectedColorOption.hex }}
                >
                  {broadcastSubtitle.trim()}
                </div>
              ) : null}
            </div>

            <TactileButton
              type="submit"
              className="btn btn-sm btn-success w-full sm:w-auto"
              disabled={!controlsEnabled || !broadcastMsg.trim() || busyKey !== null}
              pending={busyKey === 'broadcast'}
            >
              <Icons.Megaphone size={14} />
              <span>ส่งประกาศถึงผู้เล่น</span>
            </TactileButton>
          </form>
        </section>
      </div>

      {/* Gamerules (18 Allowlisted Rules) */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold m-0">
              Gamerules ยอดนิยม ({state?.gamerules.length ?? 0} รายการ)
            </h3>
            <p className="text-xs text-slate-400 m-0">
              รองรับทั้งชื่อมาตรฐานและ fallback แบบ snake_case สำหรับ Minecraft เวอร์ชันใหม่
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500">
                <Icons.Search size={14} />
              </span>
              <input
                type="text"
                className="input !min-h-[36px] pl-8 text-xs"
                value={ruleSearch}
                onChange={(e) => setRuleSearch(e.target.value)}
                placeholder="ค้นหา gamerule..."
              />
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: 'ทั้งหมด' },
                  { id: 'boolean', label: 'เปิด/ปิด' },
                  { id: 'number', label: 'ตัวเลข' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRuleFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-md text-xs border transition-colors ${
                    ruleFilter === f.id
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-700 bg-[#0d1218] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredRules.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-6 text-center space-y-2">
            <div className="text-xs text-slate-400">
              ไม่พบ Gamerule ที่ตรงกับ &quot;{ruleSearch.trim()}&quot;
            </div>
            <TactileButton
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => {
                setRuleSearch('');
                setRuleFilter('all');
              }}
            >
              ล้างคำค้น
            </TactileButton>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {filteredRules.map((rule) => {
              const isPending = busyKey === `rule:${rule.name}`;
              const disabled = !controlsEnabled || !rule.supported || isPending;

              return (
                <div
                  key={rule.name}
                  className={`rounded-lg border border-slate-800 bg-[#0d1218] p-3 flex items-center justify-between gap-3 ${
                    !rule.supported ? 'opacity-65' : ''
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-100">
                        {rule.labelTh}
                      </span>
                      <code className="text-[11px] text-sky-300 bg-slate-900 px-1.5 py-0.5 rounded">
                        {rule.resolvedName || rule.name}
                      </code>
                      {!rule.supported ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-400">
                          ไม่รองรับในเวอร์ชันนี้
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11px] text-slate-400 m-0">
                      {rule.descriptionTh}
                    </p>
                  </div>

                  {rule.type === 'boolean' ? (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.value === true}
                      aria-label={rule.labelTh}
                      disabled={disabled}
                      onClick={() => handleToggleBooleanRule(rule)}
                      className={`content-toggle shrink-0 ${
                        rule.value === true ? 'is-on' : ''
                      } ${isPending ? 'is-pending' : ''}`}
                    >
                      <span className="content-toggle-thumb" />
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        min={rule.min ?? 0}
                        max={rule.max ?? 1000}
                        disabled={disabled}
                        aria-label={rule.labelTh}
                        className="input !min-h-[36px] w-20 text-center text-xs tabular-nums"
                        value={
                          numericDrafts[rule.name] ??
                          (rule.value !== null ? String(rule.value) : '')
                        }
                        onChange={(e) =>
                          setNumericDrafts((prev) => ({
                            ...prev,
                            [rule.name]: e.target.value,
                          }))
                        }
                      />
                      <TactileButton
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={disabled}
                        pending={isPending}
                        onClick={() => handleSaveNumericRule(rule)}
                      >
                        บันทึก
                      </TactileButton>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
