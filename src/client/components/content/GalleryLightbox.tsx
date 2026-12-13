import React, { useEffect } from 'react';
import type { ContentProjectGalleryItem } from '../../../shared/types.ts';
import { Icons } from '../../lib/icons.tsx';
import { sanitizeSafeUrl } from '../../lib/safe-markdown.tsx';

export function GalleryLightbox({
  items,
  index,
  onChangeIndex,
  onClose,
}: {
  items: ContentProjectGalleryItem[];
  index: number | null;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (index === null || items.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onChangeIndex((index - 1 + items.length) % items.length);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onChangeIndex((index + 1) % items.length);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [index, items.length, onChangeIndex, onClose]);

  if (index === null || items.length === 0) return null;

  const current = items[index];
  if (!current) return null;
  const safeSrc = sanitizeSafeUrl(current.url);

  const goPrev = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChangeIndex((index - 1 + items.length) % items.length);
  };

  const goNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChangeIndex((index + 1) % items.length);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(7, 10, 14, 0.92)' }}
      role="dialog"
      aria-modal="true"
      aria-label="ดูรูปภาพแกลเลอรีขนาดใหญ่"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div
        className="w-full max-w-5xl flex items-center justify-between gap-3 mb-3 text-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <span className="text-xs font-mono text-slate-400 tabular-nums mr-2">
            {index + 1} / {items.length}
          </span>
          {current.title ? (
            <span className="text-sm font-medium text-slate-100 truncate">
              {current.title}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="btn-icon min-w-[44px] min-h-[44px]"
          onClick={onClose}
          aria-label="ปิดรูปภาพขนาดใหญ่"
        >
          <Icons.X size={18} />
        </button>
      </div>

      {/* Main Viewer */}
      <div
        className="relative flex items-center justify-center max-w-[92vw] max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {items.length > 1 ? (
          <button
            type="button"
            onClick={goPrev}
            aria-label="รูปก่อนหน้า"
            className="btn-icon w-11 h-11 min-w-[44px] min-h-[44px] mr-2 sm:mr-4 shrink-0"
          >
            <Icons.ChevronLeft size={20} />
          </button>
        ) : null}

        {safeSrc ? (
          <img
            src={safeSrc}
            alt={current.title || `ภาพประกอบที่ ${index + 1}`}
            className="max-h-[76vh] max-w-[78vw] sm:max-w-[82vw] object-contain rounded-lg border border-[var(--border-default)] bg-[var(--bg-terminal)]"
          />
        ) : (
          <div className="px-6 py-12 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] text-xs text-slate-400">
            ไม่สามารถแสดงรูปภาพจาก URL ที่ไม่อนุญาต
          </div>
        )}

        {items.length > 1 ? (
          <button
            type="button"
            onClick={goNext}
            aria-label="รูปถัดไป"
            className="btn-icon w-11 h-11 min-w-[44px] min-h-[44px] ml-2 sm:ml-4 shrink-0"
          >
            <Icons.ChevronRight size={20} />
          </button>
        ) : null}
      </div>

      {current.description ? (
        <p
          className="mt-3 max-w-2xl text-center text-xs text-slate-300 m-0"
          onClick={(e) => e.stopPropagation()}
        >
          {current.description}
        </p>
      ) : null}
    </div>
  );
}
