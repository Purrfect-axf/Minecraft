import React, { useEffect, useRef, useState } from 'react';
import { Icons } from '../lib/icons.tsx';
import { TactileButton } from './UiPrimitives.tsx';

export interface ConfirmDialogRequest {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
  inputPrompt?: {
    label: string;
    placeholder?: string;
    defaultValue?: string;
    required?: boolean;
  };
  requireExactMatch?: {
    expected: string;
    label?: string;
    placeholder?: string;
  };
}

export interface ConfirmDialogResult {
  confirmed: boolean;
  value: string;
}

export function ConfirmDialog({
  request,
  onResolve,
}: {
  request: ConfirmDialogRequest | null;
  onResolve: (result: ConfirmDialogResult) => void;
}) {
  const [inputValue, setInputValue] = useState('');
  const [matchValue, setMatchValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!request) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setInputValue(request.inputPrompt?.defaultValue ?? '');
    setMatchValue('');

    const timer = setTimeout(() => {
      if (request.inputPrompt || request.requireExactMatch) {
        inputRef.current?.focus();
      } else {
        confirmBtnRef.current?.focus();
      }
    }, 10);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onResolve({ confirmed: false, value: '' });
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [request, onResolve]);

  if (!request) return null;

  const isMatchInvalid = Boolean(
    request.requireExactMatch &&
      matchValue.trim() !== request.requireExactMatch.expected,
  );
  const isPromptInvalid = Boolean(
    request.inputPrompt?.required && !inputValue.trim(),
  );

  const confirmClass =
    request.variant === 'danger'
      ? 'btn btn-danger'
      : request.variant === 'warning'
        ? 'btn btn-warning'
        : 'btn btn-primary';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isMatchInvalid || isPromptInvalid) return;
    onResolve({ confirmed: true, value: inputValue.trim() });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onResolve({ confirmed: false, value: '' });
        }
      }}
    >
      <div className="modal-box max-w-md p-5">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            {request.variant === 'danger' ? (
              <span className="text-red-400">
                <Icons.AlertTriangle size={20} />
              </span>
            ) : request.variant === 'warning' ? (
              <span className="text-amber-400">
                <Icons.AlertTriangle size={20} />
              </span>
            ) : null}
            <h2
              id="confirm-dialog-title"
              className="text-base font-semibold text-slate-100 m-0"
            >
              {request.title}
            </h2>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={() => onResolve({ confirmed: false, value: '' })}
            aria-label="ปิดหน้าต่างยืนยัน"
          >
            <Icons.X size={16} />
          </button>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          {request.description}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          {request.inputPrompt ? (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {request.inputPrompt.label}
              </label>
              <input
                ref={inputRef}
                type="text"
                className="input"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder={request.inputPrompt.placeholder || ''}
              />
            </div>
          ) : null}

          {request.requireExactMatch ? (
            <div>
              <label className="block text-xs font-medium text-red-300 mb-1.5">
                {request.requireExactMatch.label ||
                  `พิมพ์ "${request.requireExactMatch.expected}" เพื่อยืนยัน`}
              </label>
              <input
                ref={inputRef}
                type="text"
                className="input mono"
                value={matchValue}
                onChange={(e) => setMatchValue(e.target.value)}
                placeholder={
                  request.requireExactMatch.placeholder ||
                  request.requireExactMatch.expected
                }
              />
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2">
            <TactileButton
              type="button"
              className="btn btn-secondary"
              onClick={() => onResolve({ confirmed: false, value: '' })}
            >
              {request.cancelLabel || 'ยกเลิก'}
            </TactileButton>
            <button
              ref={confirmBtnRef}
              type="submit"
              disabled={isMatchInvalid || isPromptInvalid}
              className={confirmClass}
            >
              {request.confirmLabel || 'ยืนยัน'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
