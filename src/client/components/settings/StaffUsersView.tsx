import React, { useEffect, useState } from 'react';
import type { DashboardUser, StaffRole } from '../../../shared/types.ts';
import { apiDelete, apiGet, apiPost, apiPut } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import type {
  ConfirmDialogRequest,
  ConfirmDialogResult,
} from '../ConfirmDialog.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

const ROLE_META: Array<{
  role: 'owner' | StaffRole;
  badgeClass: string;
  label: string;
  summary: string;
}> = [
  {
    role: 'owner',
    badgeClass: 'role-badge-owner',
    label: 'Owner',
    summary: 'เข้าถึงทุกฟังก์ชันเต็มระบบ + ล็อกอินผ่าน .env PASSWORD',
  },
  {
    role: 'admin',
    badgeClass: 'role-badge-admin',
    label: 'Admin',
    summary: 'จัดการเซิร์ฟเวอร์ ม็อด ไฟล์ Backup และเพิ่ม/ลดบัญชี Staff ได้ครบ',
  },
  {
    role: 'moderator',
    badgeClass: 'role-badge-moderator',
    label: 'Moderator',
    summary: 'เปิด/ปิด/รีสตาร์ท ส่งคำสั่ง/แชต จัดการผู้เล่น คลัง และควบคุมโลก',
  },
  {
    role: 'viewer',
    badgeClass: 'role-badge-viewer',
    label: 'Viewer',
    summary: 'ดูสถานะ กราฟ Log แชต สถิติ และไฟล์แบบอ่านอย่างเดียว (ห้ามแก้ไข)',
  },
];

function roleBadgeInfo(role: StaffRole) {
  return ROLE_META.find((r) => r.role === role) || ROLE_META[3];
}

export function StaffUsersView({
  currentUsername,
  onConfirm,
  onToast,
}: {
  currentUsername: string;
  onConfirm: (req: ConfirmDialogRequest) => Promise<ConfirmDialogResult>;
  onToast: (kind: 'success' | 'error' | 'warning' | 'info', msg: string) => void;
}) {
  const [users, setUsers] = useState<DashboardUser[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newRole, setNewRole] = useState<StaffRole>('moderator');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  const [pendingUserId, setPendingUserId] = useState<number | null>(null);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ users: DashboardUser[] }>('/api/users');
      setUsers(res.users || []);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadUsers();
  }, []);

  useEffect(() => {
    if (!createOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) {
        setCreateOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createOpen, creating]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError('');
    setCreating(true);
    try {
      const res = await apiPost<{ user: DashboardUser }>('/api/users', {
        username: newUsername.trim(),
        role: newRole,
        password: newPassword,
      });
      if (res.user) {
        setUsers((prev) =>
          [...prev, res.user].sort((a, b) =>
            a.username.toLowerCase().localeCompare(b.username.toLowerCase()),
          ),
        );
      }
      setNewUsername('');
      setNewRole('moderator');
      setNewPassword('');
      setCreateOpen(false);
      onToast('success', `สร้างบัญชี "${res.user.username}" เรียบร้อย`);
    } catch (err) {
      setCreateError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleToggleEnabled = async (user: DashboardUser) => {
    const nextEnabled = !user.enabled;
    const confirmRes = await onConfirm({
      title: nextEnabled
        ? `เปิดใช้งานบัญชี "${user.username}"`
        : `ปิดใช้งานบัญชี "${user.username}" ชั่วคราว`,
      description: nextEnabled
        ? `อนุญาตให้ "${user.username}" กลับมาเข้าสู่ระบบได้อีกครั้ง`
        : `บัญชีนี้จะไม่สามารถเข้าสู่ระบบได้ และ Session ที่ออนไลน์อยู่ของ "${user.username}" จะถูกตัดทันที`,
      confirmLabel: nextEnabled ? 'เปิดใช้งาน' : 'ปิดใช้งานทันที',
      variant: nextEnabled ? 'primary' : 'warning',
    });
    if (!confirmRes.confirmed) return;

    setPendingUserId(user.id);
    try {
      const res = await apiPut<{ user: DashboardUser; revokedSessions?: number }>(
        `/api/users/${user.id}`,
        { enabled: nextEnabled },
      );
      if (res.user) {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? res.user : u)));
      }
      onToast(
        'success',
        nextEnabled
          ? `เปิดใช้งาน "${user.username}" แล้ว`
          : `ปิดใช้งาน "${user.username}" และตัด Session ทันทีแล้ว`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleChangeRole = async (user: DashboardUser, nextRole: StaffRole) => {
    if (nextRole === user.role) return;
    const confirmRes = await onConfirm({
      title: `เปลี่ยนสิทธิ์ "${user.username}" เป็น ${nextRole.toUpperCase()}`,
      description:
        'การเปลี่ยนระดับสิทธิ์จะตัด Session ปัจจุบันของผู้ใช้นี้ทันที เพื่อให้ล็อกอินรับสิทธิ์ใหม่',
      confirmLabel: 'ยืนยันเปลี่ยนสิทธิ์',
      variant: 'warning',
    });
    if (!confirmRes.confirmed) return;

    setPendingUserId(user.id);
    try {
      const res = await apiPut<{ user: DashboardUser }>(`/api/users/${user.id}`, {
        role: nextRole,
      });
      if (res.user) {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? res.user : u)));
      }
      onToast(
        'success',
        `เปลี่ยนสิทธิ์ "${user.username}" เป็น ${nextRole} และตัด Session เก่าแล้ว`,
      );
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleResetPassword = async (user: DashboardUser) => {
    const confirmRes = await onConfirm({
      title: `รีเซ็ตรหัสผ่านของ "${user.username}"`,
      description:
        'กำหนดรหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร) ระบบจะตัด Session เก่าทั้งหมดของบัญชีนี้ทันที',
      confirmLabel: 'บันทึกรหัสผ่านใหม่',
      variant: 'warning',
      inputPrompt: {
        label: 'รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)',
        placeholder: 'กรอกรหัสผ่านใหม่...',
        required: true,
      },
    });
    if (!confirmRes.confirmed || !confirmRes.value) return;

    setPendingUserId(user.id);
    try {
      const res = await apiPut<{ user: DashboardUser }>(`/api/users/${user.id}`, {
        password: confirmRes.value,
      });
      if (res.user) {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? res.user : u)));
      }
      onToast('success', `รีเซ็ตรหัสผ่าน "${user.username}" และตัด Session แล้ว`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleDeleteUser = async (user: DashboardUser) => {
    const confirmRes = await onConfirm({
      title: `ลบบัญชี "${user.username}" ถาวร`,
      description:
        'บัญชีนี้จะถูกลบออกจากระบบและตัด Session ที่ใช้งานอยู่ทั้งหมดทันที',
      confirmLabel: 'ยืนยันลบบัญชี',
      variant: 'danger',
    });
    if (!confirmRes.confirmed) return;

    setPendingUserId(user.id);
    try {
      await apiDelete(`/api/users/${user.id}`);
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      onToast('success', `ลบบัญชี "${user.username}" และตัด Session เรียบร้อย`);
    } catch (err) {
      onToast('error', (err as Error).message);
    } finally {
      setPendingUserId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* 4-Role Comparison Card */}
      <section className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold m-0">
              สิทธิ์ทีมงาน &amp; Multi-User RBAC
            </h2>
            <p className="text-xs text-slate-400 m-0">
              เมื่อปิดใช้งาน เปลี่ยนสิทธิ์ รีเซ็ตรหัส หรือลบบัญชี ระบบจะตัด Session ที่ใช้งานอยู่ทันที
            </p>
          </div>
          <div className="flex items-center gap-2">
            <TactileButton
              type="button"
              className="btn btn-sm btn-secondary"
              pending={loading}
              onClick={() => void loadUsers()}
            >
              <Icons.Refresh size={14} />
              <span>รีเฟรช</span>
            </TactileButton>
            <TactileButton
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setCreateError('');
                setCreateOpen(true);
              }}
            >
              <Icons.UserPlus size={14} />
              <span>เพิ่ม Staff</span>
            </TactileButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {ROLE_META.map((item) => (
            <div
              key={item.role}
              className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 space-y-1.5"
            >
              <span className={`role-badge ${item.badgeClass}`}>{item.label}</span>
              <p className="text-xs text-slate-300 m-0 leading-relaxed">
                {item.summary}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Staff Accounts List */}
      <section className="panel space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold m-0">
            บัญชี Staff ในระบบ ({users.length})
          </h3>
          <span className="text-xs text-slate-400">
            Owner หลักจัดการผ่าน <code className="mono">.env</code> (ไม่สามารถแก้ไขจากหน้าเว็บ)
          </span>
        </div>

        {loading && users.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            กำลังโหลดรายชื่อ Staff...
          </div>
        ) : users.length === 0 ? (
          <div className="py-10 text-center space-y-2 border border-dashed border-slate-800 rounded-lg">
            <Icons.Users size={24} className="mx-auto text-slate-500" />
            <p className="text-sm font-medium text-slate-300 m-0">
              ยังไม่มีบัญชีทีมงาน (Staff)
            </p>
            <p className="text-xs text-slate-500 m-0">
              กดปุ่ม &quot;เพิ่ม Staff&quot; เพื่อสร้างบัญชีให้ Admin, Moderator หรือ Viewer
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {users.map((u) => {
              const info = roleBadgeInfo(u.role);
              const isSelf =
                u.username.toLowerCase() === currentUsername.toLowerCase();
              const isBusy = pendingUserId === u.id;
              return (
                <article
                  key={u.id}
                  className="rounded-lg border border-slate-800 bg-[#0d1218] p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-[180px] space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-100">
                        {u.username}
                      </span>
                      <span className={`role-badge ${info.badgeClass}`}>
                        {info.label}
                      </span>
                      {isSelf ? (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                          บัญชีของคุณ
                        </span>
                      ) : null}
                      {!u.enabled ? (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/35">
                          ปิดใช้งาน
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      เข้าสู่ระบบล่าสุด:{' '}
                      {u.lastLoginAt
                        ? new Date(u.lastLoginAt).toLocaleString('th-TH')
                        : 'ยังไม่เคยเข้าสู่ระบบ'}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={u.enabled}
                      aria-label={`สลับสถานะใช้งานของ ${u.username}`}
                      disabled={isBusy || isSelf}
                      onClick={() => void handleToggleEnabled(u)}
                      className={`content-toggle ${u.enabled ? 'is-on' : ''} ${
                        isBusy ? 'is-pending' : ''
                      }`}
                      title={
                        isSelf
                          ? 'ไม่สามารถปิดใช้งานบัญชีตัวเองที่กำลังใช้งานอยู่ได้'
                          : u.enabled
                            ? 'คลิกเพื่อปิดการใช้งานชั่วคราว'
                            : 'คลิกเพื่อเปิดการใช้งาน'
                      }
                    >
                      <span className="content-toggle-thumb" />
                    </button>

                    <select
                      aria-label={`เปลี่ยนสิทธิ์ของ ${u.username}`}
                      className="input !w-auto !min-h-[34px] text-xs"
                      value={u.role}
                      disabled={isBusy || isSelf}
                      onChange={(e) =>
                        void handleChangeRole(u, e.target.value as StaffRole)
                      }
                    >
                      <option value="admin">Admin</option>
                      <option value="moderator">Moderator</option>
                      <option value="viewer">Viewer</option>
                    </select>

                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-secondary"
                      disabled={isBusy}
                      onClick={() => void handleResetPassword(u)}
                    >
                      <Icons.Key size={13} />
                      <span>รีเซ็ตรหัส</span>
                    </TactileButton>

                    <TactileButton
                      type="button"
                      className="btn btn-xs btn-danger-outline"
                      disabled={isBusy || isSelf}
                      onClick={() => void handleDeleteUser(u)}
                    >
                      <Icons.Trash size={13} />
                      <span>ลบ</span>
                    </TactileButton>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Create Staff Modal */}
      {createOpen ? (
        <div
          className="modal-backdrop z-[85]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-staff-title"
          onClick={() => {
            if (!creating) setCreateOpen(false);
          }}
        >
          <div
            className="modal-box max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 id="create-staff-title" className="text-base font-semibold m-0">
                สร้างบัญชี Staff ใหม่
              </h3>
              <button
                type="button"
                className="btn-icon"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                aria-label="ปิดหน้าต่าง"
              >
                <Icons.X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-3.5 text-xs">
              <div>
                <label
                  htmlFor="new-staff-username"
                  className="block text-slate-300 font-medium mb-1"
                >
                  ชื่อผู้ใช้ (2–32 ตัวอักษร)
                </label>
                <input
                  id="new-staff-username"
                  type="text"
                  className="input"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="เช่น mod_alex หรือ admin01"
                  autoFocus
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="new-staff-role"
                  className="block text-slate-300 font-medium mb-1"
                >
                  ระดับสิทธิ์ (Role)
                </label>
                <select
                  id="new-staff-role"
                  className="input"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as StaffRole)}
                >
                  <option value="admin">Admin — คุมเซิร์ฟเวอร์ + Staff + ไฟล์</option>
                  <option value="moderator">Moderator — คุมเกม/ผู้เล่น/แชตประจำวัน</option>
                  <option value="viewer">Viewer — ดูข้อมูลอย่างเดียว</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="new-staff-password"
                  className="block text-slate-300 font-medium mb-1"
                >
                  รหัสผ่านเริ่มต้น (อย่างน้อย 8 ตัวอักษร)
                </label>
                <div className="relative flex items-center">
                  <input
                    id="new-staff-password"
                    type={showNewPassword ? 'text' : 'password'}
                    className="input pr-11"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="อย่างน้อย 8 ตัวอักษร"
                    minLength={8}
                    required
                  />
                  <button
                    type="button"
                    className="absolute right-1.5 p-1.5 text-slate-400 hover:text-slate-200 cursor-pointer"
                    onClick={() => setShowNewPassword((v) => !v)}
                    aria-label={showNewPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  >
                    {showNewPassword ? <Icons.EyeOff size={15} /> : <Icons.Eye size={15} />}
                  </button>
                </div>
              </div>

              {createError ? (
                <div
                  role="alert"
                  className="rounded-lg px-3 py-2 border border-red-500/40 bg-red-950/30 text-red-300"
                >
                  {createError}
                </div>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <TactileButton
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                >
                  ยกเลิก
                </TactileButton>
                <TactileButton
                  type="submit"
                  className="btn btn-primary btn-sm"
                  pending={creating}
                  pendingText="กำลังสร้าง..."
                  disabled={!newUsername.trim() || newPassword.length < 6}
                >
                  สร้างบัญชี
                </TactileButton>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
