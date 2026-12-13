import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import {
  hashPassword,
  isStaffRole,
  requireRole,
  type SecurityManager,
} from '../middleware/auth.ts';
import type { StaffRole } from '../../shared/types.ts';
import type { WsHub } from '../services/ws-hub.ts';
import { type AppEnv, readJsonBody, recordAudit } from './helpers.ts';

const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{2,32}$/;
const MIN_PASSWORD_LENGTH = 8;

function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number.parseInt(raw, 10);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function createUsersRoutes({
  db,
  security,
  wsHub,
}: {
  db: DashboardDatabase;
  security: SecurityManager;
  wsHub?: WsHub;
}) {
  const router = new Hono<AppEnv>();

  router.use('/users', requireRole('owner', 'admin'));
  router.use('/users/*', requireRole('owner', 'admin'));

  router.get('/users', (c) => {
    const users = db.listDashboardUsers();
    return c.json({ success: true, users });
  });

  router.post('/users', async (c) => {
    const body = await readJsonBody<{
      username?: unknown;
      role?: unknown;
      password?: unknown;
      enabled?: unknown;
    }>(c);

    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    if (!USERNAME_PATTERN.test(rawUsername)) {
      return c.json(
        {
          success: false,
          error:
            'ชื่อผู้ใช้ต้องยาว 2–32 ตัวอักษร และใช้ได้เฉพาะ a-z, A-Z, 0-9, _, ., -',
        },
        400,
      );
    }

    const ownerNameLower = security.getOwnerUsername().toLowerCase();
    if (
      rawUsername.toLowerCase() === 'owner' ||
      rawUsername.toLowerCase() === ownerNameLower
    ) {
      return c.json(
        {
          success: false,
          error: `ไม่สามารถสร้างหรือแก้ไขบัญชีชื่อ "${rawUsername}" ได้`,
        },
        400,
      );
    }

    if (!isStaffRole(body.role)) {
      return c.json(
        {
          success: false,
          error: 'ระดับสิทธิ์ต้องเป็น admin, moderator หรือ viewer เท่านั้น',
        },
        400,
      );
    }

    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        {
          success: false,
          error: `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`,
        },
        400,
      );
    }

    const enabled = body.enabled === undefined ? true : Boolean(body.enabled);

    try {
      const created = db.createDashboardUser({
        username: rawUsername,
        role: body.role,
        passwordHash: hashPassword(password),
        enabled,
      });

      recordAudit(db, c, 'users.create', null, {
        id: created.id,
        username: created.username,
        role: created.role,
        enabled: created.enabled,
      });

      return c.json({ success: true, user: created }, 201);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('DUPLICATE_USERNAME:')) {
        return c.json(
          { success: false, error: `มีชื่อผู้ใช้ "${rawUsername}" อยู่ในระบบแล้ว` },
          409,
        );
      }
      throw err;
    }
  });

  router.put('/users/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: 'รหัสผู้ใช้ไม่ถูกต้อง' }, 400);
    }

    const existing = db.getDashboardUserById(id);
    if (!existing) {
      return c.json({ success: false, error: 'ไม่พบบัญชีผู้ใช้นี้' }, 404);
    }
    if (
      existing.username.toLowerCase() === 'owner' ||
      existing.username.toLowerCase() === security.getOwnerUsername().toLowerCase()
    ) {
      return c.json(
        { success: false, error: 'ไม่สามารถแก้ไขบัญชี Owner ผ่าน API ได้' },
        400,
      );
    }

    const body = await readJsonBody<{
      role?: unknown;
      enabled?: unknown;
      password?: unknown;
    }>(c);

    const updates: {
      role?: StaffRole;
      enabled?: boolean;
      passwordHash?: string;
    } = {};
    const changedFields: string[] = [];

    if (body.role !== undefined) {
      if (!isStaffRole(body.role)) {
        return c.json(
          {
            success: false,
            error: 'ระดับสิทธิ์ต้องเป็น admin, moderator หรือ viewer เท่านั้น',
          },
          400,
        );
      }
      updates.role = body.role;
      changedFields.push('role');
    }

    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        return c.json(
          { success: false, error: 'ค่าสถานะ enabled ต้องเป็น boolean' },
          400,
        );
      }
      updates.enabled = body.enabled;
      changedFields.push('enabled');
    }

    if (body.password !== undefined) {
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < MIN_PASSWORD_LENGTH) {
        return c.json(
          {
            success: false,
            error: `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`,
          },
          400,
        );
      }
      updates.passwordHash = hashPassword(password);
      changedFields.push('password');
    }

    if (changedFields.length === 0) {
      return c.json(
        { success: false, error: 'กรุณาระบุข้อมูลที่ต้องการแก้ไข' },
        400,
      );
    }

    const actor = c.get('user');
    if (actor && existing.username.toLowerCase() === actor.username.toLowerCase()) {
      if (updates.enabled === false) {
        return c.json(
          {
            success: false,
            error: 'ไม่สามารถปิดการใช้งานบัญชีของตัวเองที่กำลังเข้าสู่ระบบอยู่ได้',
          },
          400,
        );
      }
      if (updates.role !== undefined && updates.role !== existing.role) {
        return c.json(
          {
            success: false,
            error: 'ไม่สามารถเปลี่ยนระดับสิทธิ์ของตัวเองที่กำลังเข้าสู่ระบบอยู่ได้',
          },
          400,
        );
      }
    }

    const updated = db.updateDashboardUser(id, updates);
    if (!updated) {
      return c.json({ success: false, error: 'ไม่พบบัญชีผู้ใช้นี้' }, 404);
    }

    const revokedSessions = security.revokeSessionsForUser(updated.username);
    wsHub?.disconnectUser(updated.username);
    recordAudit(db, c, 'users.update', null, {
      id: updated.id,
      username: updated.username,
      changedFields,
      revokedSessions,
    });

    return c.json({
      success: true,
      user: updated,
      revokedSessions,
    });
  });

  router.delete('/users/:id', (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: 'รหัสผู้ใช้ไม่ถูกต้อง' }, 400);
    }

    const existing = db.getDashboardUserById(id);
    if (!existing) {
      return c.json({ success: false, error: 'ไม่พบบัญชีผู้ใช้นี้' }, 404);
    }
    if (
      existing.username.toLowerCase() === 'owner' ||
      existing.username.toLowerCase() === security.getOwnerUsername().toLowerCase()
    ) {
      return c.json(
        { success: false, error: 'ไม่สามารถลบบัญชี Owner ได้' },
        400,
      );
    }

    const actor = c.get('user');
    if (actor && existing.username.toLowerCase() === actor.username.toLowerCase()) {
      return c.json(
        {
          success: false,
          error: 'ไม่สามารถลบบัญชีของตัวเองที่กำลังเข้าสู่ระบบอยู่ได้',
        },
        400,
      );
    }

    db.deleteDashboardUser(id);
    const revokedSessions = security.revokeSessionsForUser(existing.username);
    wsHub?.disconnectUser(existing.username);

    recordAudit(db, c, 'users.delete', null, {
      id,
      username: existing.username,
      revokedSessions,
    });

    return c.json({
      success: true,
      revokedSessions,
    });
  });

  return router;
}
