import React, { useEffect, useMemo, useState } from 'react';
import type {
  ServerSummary,
  TelemetrySample,
  TelemetryServerMetrics,
} from '../../shared/types.ts';
import { apiGet } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { TactileButton } from './UiPrimitives.tsx';

export type TelemetryRange = '2m' | '15m' | '1h';

function downsampleSamples<T>(items: T[], maxPoints = 120): T[] {
  if (items.length <= maxPoints || maxPoints <= 1) return items;
  const out: T[] = [];
  const step = (items.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

interface MiniChartProps {
  title: string;
  headerRight: React.ReactNode;
  points: Array<{ ts: number; value: number; secondary?: number }>;
  maxY: number;
  unit: string;
  strokeColor: string;
  secondaryColor?: string;
  secondaryMaxY?: number;
  thresholds?: Array<{ value: number; color: string; label?: string }>;
  height?: number;
}

function SvgLineChart({
  title,
  headerRight,
  points,
  maxY,
  unit,
  strokeColor,
  secondaryColor,
  secondaryMaxY = 20,
  thresholds = [],
  height = 88,
}: MiniChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 320;
  const padY = 6;
  const usableH = height - padY * 2;

  const { linePath, areaPath, secPath } = useMemo(() => {
    if (points.length === 0) {
      return { linePath: '', areaPath: '', secPath: '' };
    }
    const safeMax = maxY > 0 ? maxY : 1;
    const safeSecMax = secondaryMaxY > 0 ? secondaryMaxY : 1;

    const coords = points.map((p, i) => {
      const x =
        points.length === 1 ? width : (i / (points.length - 1)) * width;
      const ratio = Math.max(0, Math.min(1, p.value / safeMax));
      const y = padY + (1 - ratio) * usableH;
      return { x, y };
    });

    const d = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(' ');
    const area = `${d} L${coords[coords.length - 1].x.toFixed(1)},${height} L${coords[0].x.toFixed(1)},${height} Z`;

    let sec = '';
    if (secondaryColor && points.some((p) => p.secondary !== undefined)) {
      const sCoords = points.map((p, i) => {
        const x =
          points.length === 1 ? width : (i / (points.length - 1)) * width;
        const ratio = Math.max(0, Math.min(1, (p.secondary ?? 0) / safeSecMax));
        const y = padY + (1 - ratio) * usableH;
        return { x, y };
      });
      sec = sCoords
        .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
        .join(' ');
    }

    return { linePath: d, areaPath: area, secPath: sec };
  }, [points, maxY, secondaryColor, secondaryMaxY, height, usableH]);

  const inspected =
    hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const inspectedX =
    hoverIdx !== null && points.length > 1
      ? (hoverIdx / (points.length - 1)) * width
      : width;

  return (
    <div
      className="rounded-xl border p-3 relative"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: 'var(--border-default)',
      }}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-medium text-[var(--text-secondary)]">
          {title}
        </span>
        <span className="text-xs font-semibold tabular-nums">{headerRight}</span>
      </div>

      <div
        className="relative select-none"
        onPointerLeave={() => setHoverIdx(null)}
        onPointerMove={(e) => {
          if (points.length === 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const idx = Math.round(ratio * (points.length - 1));
          setHoverIdx(idx);
        }}
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="w-full block overflow-visible"
          style={{ height }}
          role="img"
          aria-label={title}
        >
          {thresholds.map((t, i) => {
            const y =
              padY + (1 - Math.max(0, Math.min(1, t.value / (maxY || 1)))) * usableH;
            return (
              <line
                key={i}
                x1={0}
                x2={width}
                y1={y}
                y2={y}
                stroke={t.color}
                strokeOpacity={0.35}
                strokeWidth={1}
                strokeDasharray="4 4"
              />
            );
          })}

          {secPath ? (
            <path
              d={secPath}
              fill="none"
              stroke={secondaryColor}
              strokeOpacity={0.45}
              strokeWidth={1.4}
            />
          ) : null}

          {areaPath ? (
            <path d={areaPath} fill={strokeColor} fillOpacity={0.14} />
          ) : null}

          {linePath ? (
            <path
              d={linePath}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
          ) : null}

          {inspected ? (
            <line
              x1={inspectedX}
              x2={inspectedX}
              y1={0}
              y2={height}
              stroke="rgba(241,245,249,0.35)"
              strokeWidth={1}
            />
          ) : null}
        </svg>

        {inspected ? (
          <div
            className="absolute top-1 right-1 px-2 py-0.5 rounded text-[11px] mono border pointer-events-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {formatClock(inspected.ts)} • {inspected.value.toFixed(1)}
            {unit}
          </div>
        ) : points.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-[var(--text-muted)]">
            รอข้อมูล...
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function TelemetryCharts({
  liveSamples,
  latestSample,
  activeServer,
  activeSummary,
  alwaysExpanded = false,
}: {
  liveSamples: TelemetrySample[];
  latestSample: TelemetrySample | null;
  activeServer: string | null;
  activeSummary: ServerSummary | null;
  alwaysExpanded?: boolean;
}) {
  const [range, setRange] = useState<TelemetryRange>('2m');
  const [historySamples, setHistorySamples] = useState<TelemetrySample[]>([]);
  const [mobileExpanded, setMobileExpanded] = useState(alwaysExpanded);

  useEffect(() => {
    if (range === '2m') return;
    let active = true;
    const load = () => {
      apiGet<{ samples: TelemetrySample[] }>(
        `/api/telemetry/history?range=${range}`,
      )
        .then((res) => {
          if (active) setHistorySamples(res.samples || []);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [range]);

  const rawSamples = range === '2m' ? liveSamples : historySamples;
  const samples = useMemo(() => downsampleSamples(rawSamples, 120), [rawSamples]);

  const latestCpu = latestSample?.cpu ?? 0;
  const latestRamPct = latestSample?.ramPercent ?? 0;
  const latestRamUsed = latestSample?.ramUsedGb ?? 0;
  const latestRamTotal = latestSample?.ramTotalGb ?? 0;

  const currentMetrics: TelemetryServerMetrics | null =
    activeServer && latestSample?.servers?.[activeServer]
      ? latestSample.servers[activeServer]
      : null;

  const hasAnyTps = useMemo(() => {
    if (currentMetrics?.tpsSupported && currentMetrics.tps !== null) return true;
    if (!activeServer) return false;
    return samples.some(
      (s) =>
        s.servers?.[activeServer]?.tps !== null &&
        s.servers?.[activeServer]?.tps !== undefined,
    );
  }, [activeServer, currentMetrics, samples]);

  const cpuPoints = useMemo(
    () => samples.map((s) => ({ ts: s.ts, value: s.cpu })),
    [samples],
  );
  const ramPoints = useMemo(
    () => samples.map((s) => ({ ts: s.ts, value: s.ramPercent })),
    [samples],
  );
  const serverPoints = useMemo(() => {
    if (!activeServer) return [];
    return samples.map((s) => {
      const srv = s.servers?.[activeServer];
      if (hasAnyTps) {
        return {
          ts: s.ts,
          value: srv?.tps ?? 0,
          secondary: srv?.playersOnline ?? 0,
        };
      }
      return {
        ts: s.ts,
        value: srv?.playersOnline ?? 0,
      };
    });
  }, [samples, activeServer, hasAnyTps]);

  const playersOnline =
    currentMetrics?.playersOnline ?? activeSummary?.playersOnline ?? 0;
  const playersMax =
    currentMetrics?.playersMax ?? activeSummary?.playersMax ?? 20;
  const latestTps = currentMetrics?.tps ?? activeSummary?.tps ?? null;

  const tpsHeader = !activeServer ? (
    <span className="text-[var(--text-secondary)]">ไม่ได้เลือกเซิร์ฟ</span>
  ) : hasAnyTps && latestTps !== null ? (
    <span>
      <span
        style={{
          color:
            latestTps < 15
              ? 'var(--status-crashed)'
              : latestTps < 18
                ? 'var(--status-starting)'
                : 'var(--chart-tps)',
        }}
      >
        TPS {latestTps.toFixed(1)}
      </span>{' '}
      <span className="text-[var(--text-secondary)]">
        • {playersOnline}/{playersMax}
      </span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-[var(--text-primary)]">
        {playersOnline}/{playersMax} คน
      </span>
      <span
        className="text-[10px] px-1.5 py-0.5 rounded border"
        style={{
          color: 'var(--text-secondary)',
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-default)',
        }}
      >
        Vanilla
      </span>
    </span>
  );

  const chartsGrid = (chartHeight: number) => (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
      <SvgLineChart
        title="CPU"
        headerRight={
          <span
            style={{
              color:
                latestCpu > 85
                  ? 'var(--status-crashed)'
                  : latestCpu > 75
                    ? 'var(--status-starting)'
                    : 'var(--text-primary)',
            }}
          >
            {latestCpu.toFixed(1)}%
          </span>
        }
        points={cpuPoints}
        maxY={100}
        unit="%"
        strokeColor="var(--chart-cpu)"
        thresholds={[{ value: 85, color: '#f59e0b' }]}
        height={chartHeight}
      />

      <SvgLineChart
        title="RAM"
        headerRight={
          <span
            style={{
              color:
                latestRamPct > 85
                  ? 'var(--status-crashed)'
                  : latestRamPct > 75
                    ? 'var(--status-starting)'
                    : 'var(--text-primary)',
            }}
          >
            {latestRamUsed.toFixed(1)}/{latestRamTotal.toFixed(0)} GB ({latestRamPct.toFixed(0)}%)
          </span>
        }
        points={ramPoints}
        maxY={100}
        unit="%"
        strokeColor="var(--chart-ram)"
        thresholds={[{ value: 85, color: '#ef4444' }]}
        height={chartHeight}
      />

      <SvgLineChart
        title={hasAnyTps ? 'TPS / ผู้เล่น' : 'ผู้เล่น'}
        headerRight={tpsHeader}
        points={serverPoints}
        maxY={hasAnyTps ? 20 : Math.max(5, playersMax)}
        unit={hasAnyTps ? ' TPS' : ' คน'}
        strokeColor={hasAnyTps ? 'var(--chart-tps)' : 'var(--chart-players)'}
        secondaryColor={hasAnyTps ? 'var(--chart-players)' : undefined}
        secondaryMaxY={Math.max(1, playersMax)}
        thresholds={
          hasAnyTps
            ? [
                { value: 18, color: '#f59e0b' },
                { value: 15, color: '#ef4444' },
              ]
            : []
        }
        height={chartHeight}
      />
    </div>
  );

  const rangeControls = (
    <div className="flex items-center gap-1" role="group" aria-label="ช่วงเวลากราฟ">
      {(
        [
          ['2m', '2m'],
          ['15m', '15m'],
          ['1h', '1h'],
        ] as Array<[TelemetryRange, string]>
      ).map(([val, label]) => (
        <TactileButton
          key={val}
          type="button"
          onClick={() => setRange(val)}
          className={`btn btn-xs ${
            range === val ? 'btn-primary' : 'btn-secondary'
          }`}
        >
          {label}
        </TactileButton>
      ))}
    </div>
  );

  if (alwaysExpanded) {
    return (
      <section className="panel space-y-3 h-full">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold m-0 flex items-center gap-2 text-[var(--text-primary)]">
            <Icons.Activity size={16} className="text-[var(--accent-light)]" />
            <span>กราฟประสิทธิภาพ</span>
          </h2>
          {rangeControls}
        </div>
        {chartsGrid(96)}
      </section>
    );
  }

  return (
    <section className="space-y-2.5">
      <div className="lg:hidden">
        <button
          type="button"
          onClick={() => setMobileExpanded((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs font-medium cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <span className="tabular-nums truncate">
            CPU <strong className="text-[var(--text-primary)]">{latestCpu.toFixed(0)}%</strong> •{' '}
            RAM{' '}
            <strong
              style={{
                color: latestRamPct > 85 ? 'var(--status-crashed)' : 'var(--text-primary)',
              }}
            >
              {latestRamPct.toFixed(0)}%
            </strong>{' '}
            •{' '}
            {latestTps !== null ? (
              <>
                TPS <strong className="text-emerald-400">{latestTps.toFixed(1)}</strong>
              </>
            ) : (
              <>
                ผู้เล่น <strong className="text-[var(--text-primary)]">{playersOnline}/{playersMax}</strong>
              </>
            )}
          </span>
          <span className="inline-flex items-center gap-1 text-[var(--text-secondary)] shrink-0">
            กราฟ {mobileExpanded ? <Icons.ChevronUp size={14} /> : <Icons.ChevronDown size={14} />}
          </span>
        </button>

        {mobileExpanded ? (
          <div className="mt-2.5 space-y-2.5">
            <div className="flex justify-end">{rangeControls}</div>
            {chartsGrid(90)}
          </div>
        ) : null}
      </div>

      <div className="hidden lg:block space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Telemetry สด
          </span>
          {rangeControls}
        </div>
        {chartsGrid(84)}
      </div>
    </section>
  );
}
