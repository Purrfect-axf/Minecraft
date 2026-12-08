import React, { useEffect, useRef, useState } from 'react';
import {
  MC_COLOR_PALETTE,
  parseFormattedText,
} from '../../shared/mc-format.ts';
import type { ServerSummary } from '../../shared/types.ts';
import { apiDelete, apiGet, apiPost, buildApiUrl } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { processIconTo64Png } from '../lib/motd-canvas.ts';
import { RenderFormatSpans, TactileButton } from './UiPrimitives.tsx';

const THAI_COLOR_LABELS: Record<string, string> = {
  '0': 'สีดำ (§0)',
  '1': 'สีน้ำเงินเข้ม (§1)',
  '2': 'สีเขียวเข้ม (§2)',
  '3': 'สีฟ้าอมเขียว (§3)',
  '4': 'สีแดงเข้ม (§4)',
  '5': 'สีม่วงเข้ม (§5)',
  '6': 'สีทอง (§6)',
  '7': 'สีเทาอ่อน (§7)',
  '8': 'สีเทาเข้ม (§8)',
  '9': 'สีน้ำเงิน (§9)',
  a: 'สีเขียวอ่อน (§a)',
  b: 'สีฟ้าสว่าง (§b)',
  c: 'สีแดงอ่อน (§c)',
  d: 'สีชมพูม่วง (§d)',
  e: 'สีเหลือง (§e)',
  f: 'สีขาว (§f)',
};

function PingBarsSvg() {
  return (
    <svg width="16" height="12" viewBox="0 0 16 12" aria-label="สัญญาณ Ping">
      <rect x="0" y="9" width="2.2" height="3" fill="#22c55e" />
      <rect x="3.2" y="7" width="2.2" height="5" fill="#22c55e" />
      <rect x="6.4" y="5" width="2.2" height="7" fill="#22c55e" />
      <rect x="9.6" y="3" width="2.2" height="9" fill="#22c55e" />
      <rect x="12.8" y="0" width="2.2" height="12" fill="#22c55e" />
    </svg>
  );
}

export function MotdAndIconCard({
  serverName,
  summary,
  onToast,
}: {
  serverName: string;
  summary: ServerSummary | null;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [activeLine, setActiveLine] = useState<1 | 2>(1);
  const line1Ref = useRef<HTMLInputElement | null>(null);
  const line2Ref = useRef<HTMLInputElement | null>(null);

  const [iconNonce, setIconNonce] = useState(0);
  const [iconExists, setIconExists] = useState(false);
  const [pendingIconBlob, setPendingIconBlob] = useState<Blob | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [pendingDeleteIcon, setPendingDeleteIcon] = useState(false);

  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPendingIconBlob(null);
    setPendingPreviewUrl(null);
    setPendingDeleteIcon(false);
    setIconExists(false);
    setIconNonce((n) => n + 1);

    apiGet<{ motd: string; hasIcon?: boolean }>(
      `/api/servers/${encodeURIComponent(serverName)}/motd`,
    )
      .then((res) => {
        const parts = String(res.motd || '').split(/\r?\n/);
        setLine1(parts[0] || '');
        setLine2(parts[1] || '');
        setIconExists(Boolean(res.hasIcon));
      })
      .catch(() => {
        setLine1('');
        setLine2('');
        setIconExists(false);
      });
  }, [serverName]);

  const insertFormatCode = (code: string) => {
    const token = `§${code}`;
    const targetInput = activeLine === 2 ? line2Ref.current : line1Ref.current;
    const current = activeLine === 2 ? line2 : line1;
    const setValue = activeLine === 2 ? setLine2 : setLine1;

    if (!targetInput) {
      setValue(current + token);
      return;
    }

    const start = targetInput.selectionStart ?? current.length;
    const end = targetInput.selectionEnd ?? current.length;
    const updated = current.slice(0, start) + token + current.slice(end);
    setValue(updated);

    requestAnimationFrame(() => {
      targetInput.focus();
      const nextPos = start + token.length;
      targetInput.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleSelectIcon = async (file: File) => {
    try {
      const processed = await processIconTo64Png(file);
      setPendingIconBlob(processed.blob);
      setPendingPreviewUrl(processed.previewDataUrl);
      setPendingDeleteIcon(false);
    } catch (err) {
      onToast(
        'error',
        (err as Error).message ||
          'ไฟล์รูปไม่ถูกต้อง กรุณาเลือกไฟล์ PNG, JPG หรือ WebP',
      );
    }
  };

  const handleSaveAll = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const combinedMotd = line2 ? `${line1}\n${line2}` : line1;
      await apiPost(`/api/servers/${encodeURIComponent(serverName)}/motd`, {
        motd: combinedMotd,
      });

      if (pendingIconBlob) {
        const formData = new FormData();
        formData.append('file', pendingIconBlob, 'server-icon.png');
        await apiPost(`/api/servers/${encodeURIComponent(serverName)}/icon`, formData);
        setPendingIconBlob(null);
        setPendingPreviewUrl(null);
        setIconExists(true);
        setIconNonce((n) => n + 1);
      } else if (pendingDeleteIcon) {
        await apiDelete(`/api/servers/${encodeURIComponent(serverName)}/icon`);
        setPendingDeleteIcon(false);
        setIconExists(false);
      }

      onToast('success', 'บันทึก MOTD และไอคอนเซิร์ฟเวอร์เรียบร้อย');
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const line1Spans = parseFormattedText(line1 || serverName, { allowAmpersand: true });
  const line2Spans = parseFormattedText(line2 || '', { allowAmpersand: true });

  const shownIconSrc = pendingDeleteIcon
    ? null
    : pendingPreviewUrl
      ? pendingPreviewUrl
      : iconExists
        ? buildApiUrl(
            `/api/servers/${encodeURIComponent(serverName)}/icon?v=${iconNonce}`,
          )
        : null;

  return (
    <section id="section-motd" className="panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold m-0">
            1. หน้าตาในรายการเซิร์ฟเวอร์ (MOTD &amp; Server Icon)
          </h2>
          <p className="text-xs text-slate-400 m-0 mt-0.5">
            พรีวิวแบบหน้า Multiplayer ในเกม Minecraft พร้อมเข้ารหัส \u00A7 ลง server.properties อัตโนมัติ
          </p>
        </div>
        {pendingPreviewUrl ? (
          <span className="text-xs px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35">
            รูปใหม่ (ยังไม่บันทึก)
          </span>
        ) : pendingDeleteIcon ? (
          <span className="text-xs px-2.5 py-1 rounded-full bg-red-500/15 text-red-300 border border-red-500/35">
            รอลบไอคอน (ยังไม่บันทึก)
          </span>
        ) : null}
      </div>

      {/* Minecraft Multiplayer Card Preview */}
      <div
        className="rounded-lg p-3 flex items-start gap-3.5"
        style={{ backgroundColor: '#111317', border: '1px solid #2b2f36' }}
      >
        <div className="w-16 h-16 shrink-0 rounded border border-slate-700/80 bg-[#1a1f29] overflow-hidden flex items-center justify-center">
          {shownIconSrc ? (
            <img
              src={shownIconSrc}
              alt="Server Icon 64x64"
              width={64}
              height={64}
              onError={() => {
                if (!pendingPreviewUrl) setIconExists(false);
              }}
              className="w-16 h-16 pixel-art object-cover"
            />
          ) : (
            <Icons.Server size={28} className="text-slate-500" />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm text-white truncate">
              {serverName}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-slate-400 tabular-nums">
                {summary?.playersOnline ?? 0}/{summary?.playersMax ?? 20}
              </span>
              <PingBarsSvg />
            </div>
          </div>

          <div className="mt-1 mono text-xs sm:text-sm leading-snug min-h-[2.6em] break-words">
            <div className="min-h-[1.3em]">
              <RenderFormatSpans spans={line1Spans} defaultColor="#aaaaaa" />
            </div>
            <div className="min-h-[1.3em]">
              {line2Spans.length > 0 ? (
                <RenderFormatSpans spans={line2Spans} defaultColor="#aaaaaa" />
              ) : (
                <span className="text-slate-600 text-xs">(บรรทัดที่ 2 ว่าง)</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Icon Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleSelectIcon(file);
          }}
        />
        <TactileButton
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={() => fileInputRef.current?.click()}
        >
          <Icons.Upload size={14} />
          <span>อัปโหลดรูปไอคอน (ครอป 64x64 อัตโนมัติ)</span>
        </TactileButton>

        {(iconExists || pendingPreviewUrl) && !pendingDeleteIcon ? (
          <TactileButton
            type="button"
            className="btn btn-sm btn-danger-outline"
            onClick={() => {
              setPendingIconBlob(null);
              setPendingPreviewUrl(null);
              setPendingDeleteIcon(true);
            }}
          >
            <Icons.Trash size={14} />
            <span>ลบไอคอน</span>
          </TactileButton>
        ) : null}
      </div>

      {/* Color & Format Palette */}
      <div className="space-y-2">
        <div className="text-xs text-slate-400">
          แถบสีและรูปแบบ (คลิกเพื่อแทรกรหัส ณ ตำแหน่งเคอร์เซอร์ในบรรทัดที่ {activeLine})
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {Object.entries(MC_COLOR_PALETTE).map(([code, info]) => (
            <button
              key={code}
              type="button"
              onClick={() => insertFormatCode(code)}
              title={THAI_COLOR_LABELS[code] || `§${code}`}
              aria-label={THAI_COLOR_LABELS[code] || `สี ${code}`}
              className="palette-btn text-[11px] font-bold mono"
              style={{
                backgroundColor: info.hex,
                color: code === '0' || code === '1' || code === '4' || code === '5' || code === '8' ? '#f8fafc' : '#0b0f14',
              }}
            >
              {code}
            </button>
          ))}

          <span className="mx-1 text-slate-600">|</span>

          {(
            [
              ['l', 'หนา (§l)', 'B'],
              ['o', 'เอียง (§o)', 'I'],
              ['n', 'ขีดเส้นใต้ (§n)', 'U'],
              ['r', 'รีเซ็ต (§r)', 'R'],
            ] as const
          ).map(([code, title, shortLabel]) => (
            <TactileButton
              key={code}
              type="button"
              className="btn btn-xs btn-secondary mono"
              title={title}
              aria-label={title}
              onClick={() => insertFormatCode(code)}
            >
              {shortLabel} §{code}
            </TactileButton>
          ))}
        </div>
      </div>

      {/* 2 MOTD Line Inputs */}
      <div className="grid grid-cols-1 gap-2.5">
        <div>
          <label className="block text-xs text-slate-400 mb-1">บรรทัดที่ 1</label>
          <input
            ref={line1Ref}
            type="text"
            className="input mono"
            value={line1}
            maxLength={250}
            onFocus={() => setActiveLine(1)}
            onChange={(e) => setLine1(e.target.value)}
            placeholder="เช่น §a§lยินดีต้อนรับสู่ §fเซิร์ฟเวอร์เอาชีวิตรอด"
          />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">บรรทัดที่ 2</label>
          <input
            ref={line2Ref}
            type="text"
            className="input mono"
            value={line2}
            maxLength={250}
            onFocus={() => setActiveLine(2)}
            onChange={(e) => setLine2(e.target.value)}
            placeholder="เช่น §7เปิดเล่น 24 ชม. • §eไม่แลค!"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <TactileButton
          type="button"
          className="btn btn-primary"
          pending={saving}
          pendingText="กำลังบันทึก MOTD..."
          onClick={handleSaveAll}
        >
          <Icons.Check size={16} />
          <span>บันทึก MOTD และไอคอน</span>
        </TactileButton>
      </div>
    </section>
  );
}
