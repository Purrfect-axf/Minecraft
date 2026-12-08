import React, { useEffect, useMemo, useState } from 'react';
import type { JvmPreset, ServerSummary } from '../../shared/types.ts';
import { apiGet, apiPost } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from './ConfirmDialog.tsx';
import { GpuProgressBar, TactileButton } from './UiPrimitives.tsx';

interface JvmConfigResponse {
  preset: JvmPreset;
  ramGb: number;
  targetFile: 'user_jvm_args.txt' | 'run.bat';
  flags: string[];
  hostTotalRamGb: number;
  safeMaxRamGb: number;
  exceedsSafeThreshold: boolean;
}

function previewFlagsClient(preset: JvmPreset, ramGb: number): string[] {
  const safe = Math.max(1, Math.round(ramGb));
  const mem = [`-Xms${safe}G`, `-Xmx${safe}G`];
  if (preset === 'standard') return [...mem, '-Dfile.encoding=UTF-8'];
  if (preset === 'modded') {
    return [
      ...mem,
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:+AlwaysPreTouch',
      '-XX:G1HeapRegionSize=16M',
      '-XX:G1ReservePercent=15',
      '-XX:InitiatingHeapOccupancyPercent=20',
      '-Dfile.encoding=UTF-8',
    ];
  }
  const highMem = safe >= 12;
  return [
    ...mem,
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    '-XX:+AlwaysPreTouch',
    `-XX:G1NewSizePercent=${highMem ? 40 : 30}`,
    `-XX:G1MaxNewSizePercent=${highMem ? 50 : 40}`,
    `-XX:G1HeapRegionSize=${highMem ? '16M' : '8M'}`,
    `-XX:G1ReservePercent=${highMem ? 15 : 20}`,
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${highMem ? 20 : 15}`,
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
    '-Daikars.new.flags=true',
    '-Dfile.encoding=UTF-8',
  ];
}

export function JvmFlagsCard({
  serverName,
  summary,
  onConfirm,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [preset, setPreset] = useState<JvmPreset>('aikar');
  const [ramGb, setRamGb] = useState(4);
  const [targetFile, setTargetFile] = useState<'user_jvm_args.txt' | 'run.bat'>('run.bat');
  const [hostTotalRamGb, setHostTotalRamGb] = useState(16);
  const [safeMaxRamGb, setSafeMaxRamGb] = useState(12);
  const [showFlags, setShowFlags] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiGet<JvmConfigResponse>(`/api/servers/${encodeURIComponent(serverName)}/jvm`)
      .then((res) => {
        setPreset(res.preset);
        setRamGb(res.ramGb);
        setTargetFile(res.targetFile);
        setHostTotalRamGb(res.hostTotalRamGb);
        setSafeMaxRamGb(res.safeMaxRamGb);
      })
      .catch(() => {});
  }, [serverName]);

  const maxSlider = Math.max(1, Math.floor(hostTotalRamGb));
  const ramPercent = Math.min(100, Math.round((ramGb / (hostTotalRamGb || 1)) * 100));
  const exceedsSafe = ramGb > safeMaxRamGb;
  const generatedFlags = useMemo(
    () => previewFlagsClient(preset, ramGb),
    [preset, ramGb],
  );

  const handleSave = async () => {
    if (saving) return;
    if (exceedsSafe) {
      const ok = await onConfirm({
        title: 'ยืนยันการตั้งค่า RAM สูงกว่า 80%',
        description: `คุณเลือกใช้ RAM ${ramGb} GB (${ramPercent}% ของเครื่อง) อาจทำให้ระบบปฏิบัติการหน่วงหรือค้าง ต้องการบันทึกต่อหรือไม่?`,
        confirmLabel: 'ยืนยันบันทึก RAM นี้',
        variant: 'warning',
      });
      if (!ok.confirmed) return;
    }

    setSaving(true);
    try {
      const res = await apiPost<{ backupFile: string | null }>(
        `/api/servers/${encodeURIComponent(serverName)}/jvm`,
        { preset, ramGb },
      );
      onToast(
        'success',
        res.backupFile
          ? `บันทึก RAM & JVM Flags แล้ว (สำรอง ${res.backupFile})`
          : 'บันทึก RAM & JVM Flags เรียบร้อยแล้ว',
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="section-jvm" className="panel space-y-4">
      <div>
        <h2 className="text-base font-semibold m-0">
          2. ปรับแต่ง RAM และ JVM Flags (Aikar&apos;s Flags)
        </h2>
        <p className="text-xs text-slate-400 m-0 mt-0.5">
          ไฟล์เป้าหมายที่จะแก้ไข:{' '}
          <strong className="mono text-slate-200">{targetFile}</strong>
        </p>
      </div>

      {summary && summary.state !== 'offline' ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-200 flex items-center gap-2">
          <Icons.AlertTriangle size={15} />
          <span>เซิร์ฟเวอร์กำลังทำงานอยู่: การเปลี่ยนค่าจะมีผลหลัง Restart เซิร์ฟเวอร์</span>
        </div>
      ) : null}

      {/* RAM Slider + Meter */}
      <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0d1218] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            หน่วยความจำ (-Xms / -Xmx):{' '}
            <strong className="text-sm text-slate-100 tabular-nums">{ramGb} GB</strong>
          </span>
          <span
            className="tabular-nums font-medium"
            style={{ color: exceedsSafe ? 'var(--status-crashed)' : 'var(--chart-ram)' }}
          >
            {ramPercent}% ของ RAM เครื่อง {hostTotalRamGb} GB —{' '}
            {exceedsSafe ? 'เกิน 80% อาจทำให้เครื่องค้าง' : 'ปลอดภัย'}
          </span>
        </div>

        <input
          type="range"
          min={1}
          max={maxSlider}
          step={1}
          value={Math.min(maxSlider, ramGb)}
          onChange={(e) => setRamGb(Number(e.target.value))}
          aria-label="เลือกขนาด RAM (GB)"
          className="w-full accent-blue-500 cursor-pointer"
        />

        <GpuProgressBar
          percent={ramPercent}
          color={exceedsSafe ? 'var(--status-crashed)' : 'var(--chart-ram)'}
          label="สัดส่วน RAM ที่กำหนดให้เซิร์ฟเวอร์"
        />
      </div>

      {/* 3 Preset Cards */}
      <div className="space-y-2">
        <div className="text-xs font-medium text-slate-300">
          เลือก Preset การจูน JVM
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {(
            [
              {
                id: 'standard',
                title: 'Standard',
                badge: null,
                desc: 'ค่าพื้นฐานเบาเครื่อง เหมาะกับ Vanilla',
              },
              {
                id: 'aikar',
                title: "Aikar's Flags",
                badge: 'แนะนำ',
                desc: 'จูน G1GC ลดอาการกระตุก (Paper / Fabric)',
              },
              {
                id: 'modded',
                title: 'Modded',
                badge: null,
                desc: 'เหมาะกับม็อดใหญ่และ Forge / NeoForge',
              },
            ] as const
          ).map((card) => {
            const active = preset === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => setPreset(card.id)}
                className={`interactive-row text-left rounded-lg border p-3 cursor-pointer ${
                  active
                    ? 'border-blue-500 bg-blue-500/15'
                    : 'border-slate-800 bg-[#0d1218]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">
                    {card.title}
                  </span>
                  {card.badge ? (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                      {card.badge}
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-slate-400 m-0 mt-1">{card.desc}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Collapsible Flags Preview */}
      <div>
        <button
          type="button"
          onClick={() => setShowFlags((v) => !v)}
          className="text-xs text-blue-300 hover:text-blue-200 inline-flex items-center gap-1 cursor-pointer bg-transparent border-0 p-0"
        >
          {showFlags ? <Icons.ChevronUp size={14} /> : <Icons.ChevronDown size={14} />}
          <span>
            {showFlags ? 'ซ่อน' : 'ดู'} JVM Flags ที่จะเขียนจริง ({generatedFlags.length} flags)
          </span>
        </button>

        {showFlags ? (
          <pre
            className="mono text-xs mt-2 p-3 rounded-lg border border-slate-800 overflow-x-auto text-slate-300 m-0"
            style={{ backgroundColor: 'var(--bg-terminal)' }}
          >
            {generatedFlags.join('\n')}
          </pre>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
        <span className="text-xs text-slate-400">
          ระบบจะสำรองไฟล์เดิมเป็น <span className="mono">{targetFile}.bak</span> อัตโนมัติก่อนบันทึกทุกครั้ง
        </span>
        <TactileButton
          type="button"
          className="btn btn-primary"
          pending={saving}
          pendingText="กำลังสร้าง .bak และอัปเดต JVM..."
          onClick={handleSave}
        >
          <Icons.Check size={16} />
          <span>บันทึก RAM &amp; JVM Flags</span>
        </TactileButton>
      </div>
    </section>
  );
}
