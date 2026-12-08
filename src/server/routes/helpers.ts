import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { SessionInfo } from '../middleware/auth.ts';

export type AppEnv = {
  Bindings: {
    clientIp?: string;
    peerIp?: string;
  };
  Variables: {
    user: SessionInfo;
    sessionToken: string;
    clientIp: string;
    peerIp: string;
  };
};

export function getClientIp(c: Context<AppEnv>): string {
  const fromVar = c.get('clientIp');
  if (fromVar) return fromVar;
  const xff = c.req.header('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  const realIp = c.req.header('x-real-ip');
  if (realIp) return realIp.trim();
  return '127.0.0.1';
}

export function getErrorStatus(
  err: unknown,
  fallback: ContentfulStatusCode = 400,
): ContentfulStatusCode {
  const status = (err as { status?: number } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status <= 599) {
    return status as ContentfulStatusCode;
  }
  return fallback;
}

export function recordAudit(
  db: DashboardDatabase,
  c: Context<AppEnv>,
  action: string,
  serverName: string | null = null,
  details: Record<string, unknown> = {},
): void {
  try {
    const user = c.get('user');
    db.insertAuditLog({
      user: user?.username ?? 'owner',
      role: user?.role ?? 'owner',
      ip: getClientIp(c),
      action,
      serverName,
      details,
    });
  } catch {
    // Non-fatal audit logging failure
  }
}

export async function readJsonBody<T extends Record<string, unknown>>(
  c: Context,
): Promise<T> {
  try {
    const body = await c.req.json();
    return (body && typeof body === 'object' ? body : {}) as T;
  } catch {
    return {} as T;
  }
}
