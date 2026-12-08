import React, { useEffect, useState } from 'react';
import type { AuthUser, DashboardPermissions } from '../../shared/types.ts';
import { ApiError, apiPost, formatMmSs } from '../lib/api.ts';
import { Icons } from '../lib/icons.tsx';
import { TactileButton } from './UiPrimitives.tsx';

export interface AuthSuccessPayload {
  user?: AuthUser;
  permissions?: DashboardPermissions;
}

export function AuthModal({
  open,
  reason,
  onSuccess,
}: {
  open: boolean;
  reason?: string;
  onSuccess: (payload?: AuthSuccessPayload) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [lockSeconds, setLockSeconds] = useState(0);

  useEffect(() => {
    if (!open) return;
    setError(reason || '');
  }, [open, reason]);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockSeconds((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [lockSeconds]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || pending || lockSeconds > 0) return;

    setPending(true);
    setError('');
    try {
      const payload: { username?: string; password: string } = { password };
      if (username.trim()) {
        payload.username = username.trim();
      }
      const res = await apiPost<{
        user?: AuthUser;
        permissions?: DashboardPermissions;
      }>('/api/auth/login', payload, { skipAuthPrompt: true });
      setPassword('');
      setUsername('');
      setLockSeconds(0);
      onSuccess({ user: res.user, permissions: res.permissions });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const waitSec = err.retryAfterSeconds ?? 300;
        setLockSeconds(waitSec);
        setError('');
      } else {
        setError((err as Error).message || 'รหัสผ่านไม่ถูกต้อง');
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="modal-backdrop z-[90]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="modal-box max-w-md p-6">
        <div className="flex items-center gap-3 mb-2">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center border"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'rgba(59, 130, 246, 0.35)',
              color: 'var(--accent-focus)',
            }}
          >
            <Icons.Server size={20} />
          </div>
          <div>
            <h1 id="auth-modal-title" className="text-lg font-semibold m-0">
              MC Server Cockpit v2
            </h1>
            <p className="text-xs text-slate-400 m-0">
              กรอกรหัสผ่าน Dashboard เพื่อเข้าควบคุมเซิร์ฟเวอร์
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="auth-username-input"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              ชื่อผู้ใช้ (เว้นว่างสำหรับ Owner)
            </label>
            <input
              id="auth-username-input"
              type="text"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="owner หรือชื่อผู้ใช้ทีมงาน"
              autoComplete="username"
              disabled={lockSeconds > 0}
            />
          </div>

          <div>
            <label
              htmlFor="auth-password-input"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              รหัสผ่าน Dashboard
            </label>
            <div className="relative flex items-center">
              <input
                id="auth-password-input"
                type={showPassword ? 'text' : 'password'}
                className="input pr-11"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="กรอกรหัสผ่านจาก .env"
                autoComplete="current-password"
                autoFocus
                disabled={lockSeconds > 0}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-1.5 p-2 text-slate-400 hover:text-slate-200 cursor-pointer"
                aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
              >
                {showPassword ? <Icons.EyeOff size={16} /> : <Icons.Eye size={16} />}
              </button>
            </div>
          </div>

          {lockSeconds > 0 ? (
            <div
              role="alert"
              className="rounded-lg px-3 py-2.5 text-sm border tabular-nums"
              style={{
                backgroundColor: 'var(--status-crashed-bg)',
                borderColor: 'var(--status-crashed-border)',
                color: '#fca5a5',
              }}
            >
              กรอกรหัสผ่านผิดเกิน 5 ครั้ง กรุณารอ {formatMmSs(lockSeconds)} แล้วลองใหม่อีกครั้ง
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-lg px-3 py-2.5 text-sm border"
              style={{
                backgroundColor: 'var(--status-crashed-bg)',
                borderColor: 'var(--status-crashed-border)',
                color: '#fca5a5',
              }}
            >
              {error}
            </div>
          ) : null}

          <TactileButton
            type="submit"
            className="btn btn-primary w-full"
            pending={pending}
            pendingText="กำลังเข้าสู่ระบบ..."
            disabled={!password || lockSeconds > 0}
          >
            เข้าสู่ระบบ
          </TactileButton>
        </form>
      </div>
    </div>
  );
}
