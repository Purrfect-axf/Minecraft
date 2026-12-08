import React, { useEffect, useState } from 'react';
import type { ClientModlistResponse } from '../../../shared/types.ts';
import {
  apiGet,
  buildApiUrl,
  getTargetNodeHeaders,
  mapErrorMessage,
} from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { TactileButton } from '../UiPrimitives.tsx';
import { formatBytes } from './content-utils.tsx';

export function ClientExportModal({
  open,
  serverName,
  onClose,
  onToast,
}: {
  open: boolean;
  serverName: string;
  onClose: () => void;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [modlist, setModlist] = useState<ClientModlistResponse | null>(null);
  const [packName, setPackName] = useState(`${serverName}-Client-Pack`);
  const [versionNumber, setVersionNumber] = useState('1.0.0');
  const [includeConfigs, setIncludeConfigs] = useState(false);
  const [showList, setShowList] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPackName(`${serverName}-Client-Pack`);
    setVersionNumber('1.0.0');
    setIncludeConfigs(false);
    setErrorMsg('');
    setLoading(true);

    apiGet<ClientModlistResponse & { success: boolean }>(
      `/api/servers/${encodeURIComponent(serverName)}/content/client-modlist`,
    )
      .then((res) => {
        if (!cancelled) setModlist(res);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, serverName]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !downloading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, downloading, onClose]);

  if (!open) return null;

  const modrinthCount =
    modlist?.items.filter((m) => m.source === 'modrinth').length ?? 0;
  const customCount =
    modlist?.items.filter((m) => m.source === 'custom').length ?? 0;
  const skippedCount = modlist?.skippedServerOnly.length ?? 0;

  const handleCopyList = async () => {
    if (!modlist) return;
    const lines = [
      `รายชื่อม็อดฝั่ง Client สำหรับ ${serverName} (${modlist.loader} ${modlist.gameVersion})`,
      `ทั้งหมด ${modlist.items.length} ตัว:`,
      ...modlist.items.map((m, idx) =>
        m.projectUrl
          ? `${idx + 1}. ${m.title}${m.versionNumber ? ` (${m.versionNumber})` : ''} — ${m.projectUrl}`
          : `${idx + 1}. ${m.title} [ไฟล์จากแพ็ก]`,
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onToast('success', 'คัดลอกรายชื่อม็อดทั้งหมดลง Clipboard แล้ว');
    } catch {
      onToast('error', 'ไม่สามารถเข้าถึง Clipboard ได้');
    }
  };

  const handleDownloadMrpack = async () => {
    if (downloading) return;
    setDownloading(true);
    setErrorMsg('');
    try {
      const response = await fetch(
        buildApiUrl(
          `/api/servers/${encodeURIComponent(serverName)}/content/export-client-pack`,
        ),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...getTargetNodeHeaders(),
          },
          body: JSON.stringify({
            packName: packName.trim() || `${serverName}-Client-Pack`,
            versionNumber: versionNumber.trim() || '1.0.0',
            includeConfigs,
          }),
        },
      );

      if (!response.ok) {
        let serverError = '';
        try {
          const errJson = (await response.json()) as { error?: string };
          serverError = errJson.error || '';
        } catch {
          serverError = await response.text().catch(() => '');
        }
        throw new Error(mapErrorMessage(response.status, serverError));
      }

      const blob = await response.blob();
      const cd = response.headers.get('content-disposition') || '';
      const fnMatch = cd.match(/filename="([^"]+)"/i);
      const fileName = fnMatch?.[1] || `${serverName}-Client-Pack.mrpack`;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      onToast('success', `ส่งออกและดาวน์โหลด "${fileName}" เรียบร้อย`);
      onClose();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="modal-backdrop z-[85]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="client-export-title"
      onClick={() => {
        if (!downloading) onClose();
      }}
    >
      <div
        className="modal-box max-w-xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 id="client-export-title" className="text-base font-semibold m-0">
              ส่งออก Client Modpack (.mrpack) สำหรับแจกเพื่อน
            </h3>
            <p className="text-xs text-slate-400 m-0 mt-0.5">
              นำไปเปิดใน Modrinth App หรือ Prism Launcher เพื่อเข้าเล่นเซิร์ฟเวอร์นี้ได้ทันที
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            disabled={downloading}
            onClick={onClose}
            aria-label="ปิดหน้าต่าง"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label
              htmlFor="export-pack-name"
              className="block text-slate-300 font-medium mb-1"
            >
              ชื่อแพ็ก (Pack Name)
            </label>
            <input
              id="export-pack-name"
              type="text"
              className="input"
              value={packName}
              onChange={(e) => setPackName(e.target.value)}
              disabled={downloading}
            />
          </div>
          <div>
            <label
              htmlFor="export-pack-version"
              className="block text-slate-300 font-medium mb-1"
            >
              เวอร์ชันแพ็ก
            </label>
            <input
              id="export-pack-version"
              type="text"
              className="input"
              value={versionNumber}
              onChange={(e) => setVersionNumber(e.target.value)}
              disabled={downloading}
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={includeConfigs}
            disabled={downloading}
            onChange={(e) => setIncludeConfigs(e.target.checked)}
            className="w-4 h-4 accent-blue-500"
          />
          <span>
            รวมโฟลเดอร์ config/ ที่จำเป็น (ขนาดรวมม็อดอัปโหลดเอง/config ไม่เกิน 300 MB)
          </span>
        </label>

        {loading ? (
          <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-4 text-xs text-slate-400 text-center">
            กำลังวิเคราะห์ม็อดฝั่ง Client และตรวจสอบข้อมูล Modrinth...
          </div>
        ) : modlist ? (
          <div className="rounded-lg border border-slate-800 bg-[#0d1218] p-3.5 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                สรุปม็อดฝั่ง Client ({modlist.items.length} ตัว พร้อมแจกเพื่อน)
              </span>
              <button
                type="button"
                onClick={() => setShowList((v) => !v)}
                className="text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                {showList ? 'ซ่อนรายชื่อ' : 'ดูรายชื่อม็อด'}
              </button>
            </div>
            <ul className="m-0 pl-4 space-y-1 text-slate-300">
              <li>
                โหลดจาก Modrinth อัตโนมัติ:{' '}
                <strong className="text-emerald-300">{modrinthCount} ตัว</strong>
              </li>
              <li>
                แพ็กรวมใน overrides/mods (ไฟล์อัปโหลดเอง):{' '}
                <strong className="text-sky-300">
                  {customCount} ตัว ({formatBytes(modlist.totalOverridesBytes)})
                </strong>
              </li>
              <li>
                ข้ามอัตโนมัติ (ม็อดทำงานเฉพาะฝั่ง Server):{' '}
                <strong className="text-slate-400">{skippedCount} ตัว</strong>
              </li>
            </ul>

            {showList ? (
              <div className="max-h-48 overflow-y-auto border-t border-slate-800 pt-2 space-y-1">
                {modlist.items.length === 0 ? (
                  <div className="text-slate-500">ไม่มีม็อดในโฟลเดอร์ mods/ ที่เปิดใช้งาน</div>
                ) : (
                  modlist.items.map((item) => (
                    <div
                      key={item.fileName}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900/60"
                    >
                      <span className="truncate text-slate-200">{item.title}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                          item.source === 'modrinth'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                        }`}
                      >
                        {item.source === 'modrinth' ? 'Modrinth' : 'Overrides'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300"
          >
            {errorMsg}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <TactileButton
            type="button"
            className="btn btn-secondary btn-sm w-full sm:w-auto"
            disabled={loading || !modlist || modlist.items.length === 0}
            onClick={() => void handleCopyList()}
          >
            <Icons.Copy size={14} />
            <span>คัดลอกรายชื่อม็อดทั้งหมด</span>
          </TactileButton>

          <TactileButton
            type="button"
            className="btn btn-primary btn-sm w-full sm:w-auto"
            pending={downloading}
            pendingText="กำลังสร้าง .mrpack..."
            disabled={loading}
            onClick={() => void handleDownloadMrpack()}
          >
            <Icons.Download size={14} />
            <span>สร้างและดาวน์โหลด .mrpack</span>
          </TactileButton>
        </div>
      </div>
    </div>
  );
}
