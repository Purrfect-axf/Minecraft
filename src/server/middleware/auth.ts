import crypto from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import type {
  AuthUser,
  DashboardPermissions,
  DashboardRole,
  StaffRole,
} from '../../shared/types.ts';
import { parseCookies } from './cookies.ts';

export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_SESSION_TTL_MS = DEFAULT_SESSION_TTL_SECONDS * 1000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const SCRYPT_KEY_LEN = 64;
const SCRYPT_PREFIX = 'scrypt';

export const VALID_ROLES: readonly DashboardRole[] = [
  'owner',
  'admin',
  'moderator',
  'viewer',
];

export const VALID_STAFF_ROLES: readonly StaffRole[] = [
  'admin',
  'moderator',
  'viewer',
];

export function isStaffRole(value: unknown): value is StaffRole {
  return (
    value === 'admin' || value === 'moderator' || value === 'viewer'
  );
}

export function getPermissionsForRole(
  role: DashboardRole,
): DashboardPermissions {
  if (role === 'owner' || role === 'admin') {
    return {
      canControlLifecycle: true,
      canForceKill: true,
      canSendCommand: true,
      canSendChat: true,
      canModeratePlayers: true,
      canManageServers: true,
      canManageFiles: true,
      canManageMods: true,
      canDeleteBackups: true,
      canManageUsers: true,
    };
  }
  if (role === 'moderator') {
    return {
      canControlLifecycle: true,
      canForceKill: false,
      canSendCommand: true,
      canSendChat: true,
      canModeratePlayers: true,
      canManageServers: false,
      canManageFiles: false,
      canManageMods: false,
      canDeleteBackups: false,
      canManageUsers: false,
    };
  }
  return {
    canControlLifecycle: false,
    canForceKill: false,
    canSendCommand: false,
    canSendChat: false,
    canModeratePlayers: false,
    canManageServers: false,
    canManageFiles: false,
    canManageMods: false,
    canDeleteBackups: false,
    canManageUsers: false,
  };
}

export function getForbiddenMessage(role: string): string {
  return `บัญชีระดับ "${role}" ไม่มีสิทธิ์ดำเนินการนี้`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(String(password), salt, SCRYPT_KEY_LEN)
    .toString('hex');
  return `${SCRYPT_PREFIX}:${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  if (typeof stored !== 'string' || !stored.length || !password.length) {
    return false;
  }
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== SCRYPT_PREFIX) {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== SCRYPT_KEY_LEN * 2) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN);
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export interface SessionInfo {
  username: string;
  role: DashboardRole;
  createdAt: number;
  expiresAt: number;
}

export interface StaffAuthLookupRecord {
  id: number;
  username: string;
  role: StaffRole;
  passwordHash: string;
  enabled: boolean;
}

export interface SessionStore {
  save: (tokenHash: string, session: SessionInfo) => void;
  get: (
    tokenHash: string,
  ) => {
    username: string;
    role: string;
    createdAt: number;
    expiresAt: number;
  } | null;
  delete: (tokenHash: string) => boolean;
  deleteByUsername: (username: string) => number;
  deleteByRole: (role: DashboardRole, exceptTokenHash?: string) => number;
  pruneExpired: (nowMs: number) => number;
}

export interface SecurityOptions {
  sessionTtlMs?: number;
  maxAttempts?: number;
  windowMs?: number;
  cleanupIntervalMs?: number;
  nowFn?: () => number;
  ownerUsername?: string;
  sessionStore?: SessionStore;
  lookupUser?: (username: string) => StaffAuthLookupRecord | null;
  onStaffLogin?: (userId: number) => void;
  validateNodeToken?: (token: string) => boolean;
}

export type LoginAttemptResult =
  | {
      ok: true;
      token: string;
      user: AuthUser;
      permissions: DashboardPermissions;
    }
  | { ok: false; status: 401; error: string }
  | { ok: false; status: 429; retryAfterSeconds: number; error: string };

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function sha256Hex(value: string): string {
  return sha256(value).toString('hex');
}

export class SecurityManager {
  public readonly sessions = new Map<string, SessionInfo>();
  private password: string;
  private ownerUsername: string;
  private readonly sessionTtlMs: number;
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly nowFn: () => number;
  private sessionStore?: SessionStore;
  private lookupUser?: (username: string) => StaffAuthLookupRecord | null;
  private onStaffLogin?: (userId: number) => void;
  private validateNodeToken?: (token: string) => boolean;
  private readonly loginFailures = new Map<
    string,
    { failures: number[]; blockedUntil: number }
  >();
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(password: string, options: SecurityOptions = {}) {
    this.password = String(password || '');
    const cleanOwner =
      typeof options.ownerUsername === 'string'
        ? options.ownerUsername.replace(/[\r\n\0\x00-\x1f\x7f]/g, '').trim()
        : '';
    this.ownerUsername = cleanOwner || 'owner';
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.sessionStore = options.sessionStore;
    this.lookupUser = options.lookupUser;
    this.onStaffLogin = options.onStaffLogin;
    this.validateNodeToken = options.validateNodeToken;

    const cleanupIntervalMs =
      options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    if (cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(
        () => this.cleanupExpiredSessions(),
        cleanupIntervalMs,
      );
      if (typeof this.cleanupTimer.unref === 'function') {
        this.cleanupTimer.unref();
      }
    }
  }

  setUserLookup(
    lookupUser?: (username: string) => StaffAuthLookupRecord | null,
    onStaffLogin?: (userId: number) => void,
  ): void {
    this.lookupUser = lookupUser;
    this.onStaffLogin = onStaffLogin;
  }

  setNodeTokenValidator(fn?: (token: string) => boolean): void {
    this.validateNodeToken = fn;
  }

  setPassword(newPassword: string): void {
    this.password = String(newPassword || '');
  }

  setOwnerUsername(name: string): void {
    const clean = String(name || '')
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, '')
      .trim();
    this.ownerUsername = clean || 'owner';
  }

  getOwnerUsername(): string {
    return this.ownerUsername;
  }

  createOwnerSession(): {
    token: string;
    user: AuthUser;
    permissions: DashboardPermissions;
  } {
    const user: AuthUser = { username: this.ownerUsername, role: 'owner' };
    const token = this.createSession(user.username, user.role);
    return {
      token,
      user,
      permissions: getPermissionsForRole('owner'),
    };
  }

  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  cleanupExpiredSessions(): void {
    const now = this.nowFn();
    for (const [token, session] of this.sessions.entries()) {
      if (session.expiresAt <= now) {
        this.sessions.delete(token);
      }
    }
    this.sessionStore?.pruneExpired(now);
    for (const [ip, record] of this.loginFailures.entries()) {
      const recent = record.failures.filter((ts) => now - ts < this.windowMs);
      if (recent.length === 0 && record.blockedUntil <= now) {
        this.loginFailures.delete(ip);
      } else {
        record.failures = recent;
      }
    }
  }

  createSession(
    username = this.ownerUsername,
    role: DashboardRole = 'owner',
  ): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = this.nowFn();
    const session: SessionInfo = {
      username,
      role,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    this.sessions.set(token, session);
    this.sessionStore?.save(sha256Hex(token), session);
    return token;
  }

  revokeSessionsForUser(username: string): number {
    const target = username.trim().toLowerCase();
    if (!target) return 0;
    let revoked = 0;
    for (const [token, session] of this.sessions.entries()) {
      if (session.username.trim().toLowerCase() === target) {
        this.sessions.delete(token);
        revoked += 1;
      }
    }
    const storeRevoked = this.sessionStore?.deleteByUsername(username) ?? 0;
    return Math.max(revoked, storeRevoked);
  }

  revokeSessionsByRole(role: DashboardRole, exceptToken?: string): number {
    let revoked = 0;
    for (const [token, session] of this.sessions.entries()) {
      if (session.role === role && (!exceptToken || token !== exceptToken)) {
        this.sessions.delete(token);
        revoked += 1;
      }
    }
    const exceptHash = exceptToken ? sha256Hex(exceptToken) : undefined;
    const storeRevoked = this.sessionStore?.deleteByRole(role, exceptHash) ?? 0;
    return Math.max(revoked, storeRevoked);
  }

  verifyPassword(candidate: unknown): boolean {
    const provided = String(candidate ?? '');
    if (!provided.length || !this.password.length) return false;
    return crypto.timingSafeEqual(sha256(provided), sha256(this.password));
  }

  attemptLogin(
    password: unknown,
    ip = 'unknown',
    username?: unknown,
  ): LoginAttemptResult {
    const now = this.nowFn();
    const key = String(ip || 'unknown');
    const record = this.loginFailures.get(key) || {
      failures: [],
      blockedUntil: 0,
    };

    record.failures = record.failures.filter((ts) => now - ts < this.windowMs);

    if (record.blockedUntil > now) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((record.blockedUntil - now) / 1000),
      );
      return {
        ok: false,
        status: 429,
        retryAfterSeconds,
        error: `ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ ${retryAfterSeconds} วินาที`,
      };
    }

    if (record.failures.length >= this.maxAttempts) {
      record.blockedUntil = now + this.windowMs;
      this.loginFailures.set(key, record);
      const retryAfterSeconds = Math.max(1, Math.ceil(this.windowMs / 1000));
      return {
        ok: false,
        status: 429,
        retryAfterSeconds,
        error: `ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ ${retryAfterSeconds} วินาที`,
      };
    }

    const rawUsername = typeof username === 'string' ? username.trim() : '';
    const lowerUsername = rawUsername.toLowerCase();
    const isOwnerAttempt =
      !rawUsername ||
      lowerUsername === 'owner' ||
      lowerUsername === this.ownerUsername.toLowerCase();

    if (isOwnerAttempt) {
      if (!this.verifyPassword(password)) {
        record.failures.push(now);
        if (record.failures.length > this.maxAttempts) {
          record.blockedUntil = now + this.windowMs;
        }
        this.loginFailures.set(key, record);
        return {
          ok: false,
          status: 401,
          error: rawUsername
            ? 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
            : 'รหัสผ่านไม่ถูกต้อง',
        };
      }

      this.loginFailures.delete(key);
      const user: AuthUser = { username: this.ownerUsername, role: 'owner' };
      const token = this.createSession(user.username, user.role);
      return {
        ok: true,
        token,
        user,
        permissions: getPermissionsForRole('owner'),
      };
    }

    const staff = this.lookupUser?.(rawUsername) ?? null;
    const passwordStr = typeof password === 'string' ? password : String(password ?? '');
    if (
      !staff ||
      !staff.enabled ||
      !verifyPasswordHash(passwordStr, staff.passwordHash)
    ) {
      record.failures.push(now);
      if (record.failures.length > this.maxAttempts) {
        record.blockedUntil = now + this.windowMs;
      }
      this.loginFailures.set(key, record);
      return {
        ok: false,
        status: 401,
        error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง',
      };
    }

    this.loginFailures.delete(key);
    try {
      this.onStaffLogin?.(staff.id);
    } catch {
      // Non-fatal last login timestamp update failure
    }
    const user: AuthUser = { username: staff.username, role: staff.role };
    const token = this.createSession(user.username, user.role);
    return {
      ok: true,
      token,
      user,
      permissions: getPermissionsForRole(staff.role),
    };
  }

  login(
    password: unknown,
    ip = 'unknown',
    username?: unknown,
  ): string | null {
    const res = this.attemptLogin(password, ip, username);
    return res.ok ? res.token : null;
  }

  logout(token?: string | null): boolean {
    if (!token) return false;
    const deletedMem = this.sessions.delete(token);
    const deletedStore = this.sessionStore?.delete(sha256Hex(token)) ?? false;
    return deletedMem || deletedStore;
  }

  extractTokenFromRequest(req: Request): string | null {
    const authHeader = req.headers.get('authorization');
    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      return authHeader.replace(/^Bearer\s+/i, '').trim();
    }
    const cookies = parseCookies(req.headers.get('cookie'));
    return cookies.dashboard_session || null;
  }

  validateRequest(req: Request): { token: string; session: SessionInfo } | null {
    const nodeToken = req.headers.get('x-node-token')?.trim() || '';
    if (nodeToken) {
      if (nodeToken.length >= 16 && this.validateNodeToken?.(nodeToken)) {
        const now = this.nowFn();
        return {
          token: 'remote-node',
          session: {
            username: 'remote-owner',
            role: 'owner',
            createdAt: now,
            expiresAt: now + 60_000,
          },
        };
      }
      return null;
    }

    const token = this.extractTokenFromRequest(req);
    if (!token) return null;
    const now = this.nowFn();
    let session = this.sessions.get(token);

    if (!session && this.sessionStore) {
      const tokenHash = sha256Hex(token);
      const stored = this.sessionStore.get(tokenHash);
      if (stored) {
        if (stored.expiresAt <= now) {
          this.sessionStore.delete(tokenHash);
          return null;
        }
        if (!VALID_ROLES.includes(stored.role as DashboardRole)) {
          this.sessionStore.delete(tokenHash);
          return null;
        }
        const role = stored.role as DashboardRole;
        if (role !== 'owner') {
          const staff = this.lookupUser?.(stored.username) ?? null;
          if (!staff || !staff.enabled || staff.role !== role) {
            this.sessionStore.delete(tokenHash);
            return null;
          }
        }
        session = {
          username: stored.username,
          role,
          createdAt: stored.createdAt,
          expiresAt: stored.expiresAt,
        };
        this.sessions.set(token, session);
      }
    }

    if (!session || session.expiresAt <= now) {
      if (session) {
        this.sessions.delete(token);
        this.sessionStore?.delete(sha256Hex(token));
      }
      return null;
    }
    return { token, session };
  }

  honoMiddleware(): MiddlewareHandler {
    return async (c, next) => {
      const path = new URL(c.req.url).pathname;
      if (isPublicApiPath(path)) {
        return next();
      }

      const valid = this.validateRequest(c.req.raw);
      if (!valid) {
        return c.json(
          { success: false, error: 'กรุณาเข้าสู่ระบบ' },
          401,
        );
      }

      c.set('user', valid.session);
      c.set('sessionToken', valid.token);
      return next();
    };
  }
}

function isPublicApiPath(pathname: string): boolean {
  return (
    pathname === '/api/auth/login' ||
    pathname === '/api/health' ||
    pathname === '/api/setup/status' ||
    pathname === '/api/setup/complete' ||
    pathname === '/api/setup/fs/list' ||
    pathname === '/api/setup/fs/mkdir' ||
    pathname === '/api/nodes/auto-register' ||
    pathname === '/api/pair/request' ||
    pathname.startsWith('/api/pair/status/') ||
    pathname.startsWith('/api/public/')
  );
}

export function requireRole(...allowed: DashboardRole[]): MiddlewareHandler {
  return async (c, next) => {
    const user = c.get('user') as SessionInfo | undefined;
    if (!user) {
      return c.json({ success: false, error: 'กรุณาเข้าสู่ระบบ' }, 401);
    }
    if (!allowed.includes(user.role)) {
      return c.json(
        {
          success: false,
          error: getForbiddenMessage(user.role),
          requiredRoles: allowed,
        },
        403,
      );
    }
    return next();
  };
}

const READ_ONLY_POST_PATHS = new Set<string>([
  '/api/status',
  '/api/logs',
  '/api/servers/connection-info',
  '/api/servers/quick-settings/get',
  '/api/files/list',
  '/api/files/read',
  '/api/backups/list',
  '/api/inventory/history',
]);

const READ_ONLY_POST_PATTERNS: RegExp[] = [
  /^\/api\/servers\/[^/]+\/content\/export-client-pack$/,
];

const MODERATOR_POST_PATHS = new Set<string>([
  '/api/control',
  '/api/command',
  '/api/backup',
  '/api/players/action',
  '/api/inventory/confiscate',
  '/api/inventory/slot-action',
  '/api/inventory/bulk-action',
  '/api/inventory/undo',
]);

const MODERATOR_SERVER_POST_PATTERNS: RegExp[] = [
  /^\/api\/servers\/[^/]+\/chat$/,
  /^\/api\/servers\/[^/]+\/players\/action$/,
  /^\/api\/servers\/[^/]+\/inventory\/snapshots$/,
  /^\/api\/servers\/[^/]+\/inventory\/snapshots\/[^/]+\/restore$/,
  /^\/api\/servers\/[^/]+\/world\/(time|weather|gamerule|border|broadcast)$/,
];

const MODERATOR_SERVER_DELETE_PATTERNS: RegExp[] = [
  /^\/api\/servers\/[^/]+\/inventory\/snapshots\/[^/]+$/,
];

export function isRouteAllowedForRole(
  role: DashboardRole,
  method: string,
  pathname: string,
): boolean {
  if (pathname === '/api/nodes' || pathname.startsWith('/api/nodes/')) {
    return role === 'owner';
  }

  if (
    pathname === '/api/system/settings' ||
    pathname === '/api/system/password' ||
    pathname === '/api/system/fs' ||
    pathname.startsWith('/api/system/fs/')
  ) {
    return role === 'owner';
  }

  if (pathname === '/api/update/apply') {
    return role === 'owner';
  }

  if (pathname === '/api/update' || pathname.startsWith('/api/update/')) {
    return role === 'owner' || role === 'admin';
  }

  if (role === 'owner' || role === 'admin') {
    return true;
  }

  const upper = method.toUpperCase();
  if (
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/auth/session'
  ) {
    return true;
  }

  if (pathname === '/api/users' || pathname.startsWith('/api/users/')) {
    return false;
  }

  if (upper === 'GET' || upper === 'HEAD') {
    return true;
  }

  if (
    upper === 'POST' &&
    (READ_ONLY_POST_PATHS.has(pathname) ||
      READ_ONLY_POST_PATTERNS.some((re) => re.test(pathname)))
  ) {
    return true;
  }

  if (role === 'viewer') {
    return false;
  }

  // moderator
  if (upper === 'POST') {
    if (MODERATOR_POST_PATHS.has(pathname)) return true;
    return MODERATOR_SERVER_POST_PATTERNS.some((re) => re.test(pathname));
  }

  if (upper === 'DELETE') {
    return MODERATOR_SERVER_DELETE_PATTERNS.some((re) => re.test(pathname));
  }

  return false;
}

export function rbacMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (isPublicApiPath(pathname)) {
      return next();
    }

    const user = c.get('user') as SessionInfo | undefined;
    if (!user) {
      return c.json({ success: false, error: 'กรุณาเข้าสู่ระบบ' }, 401);
    }

    if (!isRouteAllowedForRole(user.role, c.req.method, pathname)) {
      return c.json(
        {
          success: false,
          error: getForbiddenMessage(user.role),
        },
        403,
      );
    }

    return next();
  };
}
