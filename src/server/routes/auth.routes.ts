import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  getPermissionsForRole,
  type SecurityManager,
} from '../middleware/auth.ts';
import {
  type AppEnv,
  getClientIp,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createAuthRoutes({
  security,
  db,
}: {
  security: SecurityManager;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.post('/login', async (c) => {
    const body = await readJsonBody<{ username?: unknown; password?: unknown }>(c);
    const ip = getClientIp(c);
    const result = security.attemptLogin(body.password, ip, body.username);

    if (!result.ok) {
      if (result.status === 429) {
        c.header('Retry-After', String(result.retryAfterSeconds));
        return c.json(
          {
            success: false,
            error: result.error,
            retryAfterSeconds: result.retryAfterSeconds,
          },
          429,
        );
      }
      return c.json(
        {
          success: false,
          error: result.error,
        },
        401,
      );
    }

    c.header(
      'Set-Cookie',
      `dashboard_session=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DEFAULT_SESSION_TTL_SECONDS}`,
    );
    db.insertAuditLog({
      user: result.user.username,
      role: result.user.role,
      ip,
      action: 'login',
      serverName: null,
      details: { username: result.user.username, role: result.user.role },
    });

    return c.json({
      success: true,
      user: result.user,
      permissions: result.permissions,
    });
  });

  router.get('/session', (c) => {
    const user = c.get('user');
    return c.json({
      success: true,
      user: {
        username: user.username,
        role: user.role,
      },
      permissions: getPermissionsForRole(user.role),
    });
  });

  router.post('/logout', (c) => {
    const token = c.get('sessionToken');
    security.logout(token);
    c.header(
      'Set-Cookie',
      'dashboard_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    );
    recordAudit(db, c, 'logout');
    return c.json({ success: true });
  });

  return router;
}
