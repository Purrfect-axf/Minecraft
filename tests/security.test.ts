import { afterEach, describe, expect, test } from 'bun:test';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  SecurityManager,
} from '../src/server/middleware/auth.ts';
import { isOriginAllowed } from '../src/server/middleware/origin.ts';

describe('SecurityManager & Origin guard', () => {
  const managers: SecurityManager[] = [];

  afterEach(() => {
    while (managers.length) {
      managers.pop()?.destroy();
    }
  });

  test('verifies password, manages sessions, and revokes on logout', () => {
    let now = 1_000_000;
    const sec = new SecurityManager('secret-pass-123', {
      sessionTtlMs: 60_000,
      cleanupIntervalMs: 0,
      nowFn: () => now,
    });
    managers.push(sec);

    const fail = sec.attemptLogin('wrong', '10.0.0.5');
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.status).toBe(401);

    const ok = sec.attemptLogin('secret-pass-123', '10.0.0.5');
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;

    const reqCookie = new Request('http://127.0.0.1:3090/api/auth/session', {
      headers: { Cookie: `dashboard_session=${ok.token}` },
    });
    expect(sec.validateRequest(reqCookie)?.session.username).toBe('owner');

    const reqBearer = new Request('http://127.0.0.1:3090/api/auth/session', {
      headers: { Authorization: `Bearer ${ok.token}` },
    });
    expect(sec.validateRequest(reqBearer)?.token).toBe(ok.token);

    expect(sec.logout(ok.token)).toBe(true);
    expect(sec.validateRequest(reqCookie)).toBeNull();

    // Token TTL expiry
    const ok2 = sec.attemptLogin('secret-pass-123', '10.0.0.5');
    expect(ok2.ok).toBe(true);
    if (ok2.ok) {
      now += 61_000;
      const expiredReq = new Request('http://127.0.0.1:3090/api/auth/session', {
        headers: { Cookie: `dashboard_session=${ok2.token}` },
      });
      expect(sec.validateRequest(expiredReq)).toBeNull();
    }
  });

  test('enforces brute-force rate limiting (5 failures -> 429 + retryAfterSeconds)', () => {
    let now = 10_000;
    const sec = new SecurityManager('topsecret', {
      maxAttempts: 5,
      windowMs: 5 * 60 * 1000,
      cleanupIntervalMs: 0,
      nowFn: () => now,
    });
    managers.push(sec);

    for (let i = 0; i < 5; i++) {
      const r = sec.attemptLogin('bad', '192.168.1.99');
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.status).toBe(401);
    }

    const blocked = sec.attemptLogin('topsecret', '192.168.1.99');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.status).toBe(429);
      if (blocked.status === 429) {
        expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
      }
    }

    // Window expires
    now += 5 * 60 * 1000 + 1;
    const unblocked = sec.attemptLogin('topsecret', '192.168.1.99');
    expect(unblocked.ok).toBe(true);
  });

  test('isOriginAllowed blocks cross-site origins and wrong ports', () => {
    expect(
      isOriginAllowed(undefined, '127.0.0.1:3090', { host: '127.0.0.1', port: 3090 }),
    ).toBe(true);
    expect(
      isOriginAllowed('http://localhost:3090', 'localhost:3090', {
        host: '127.0.0.1',
        port: 3090,
      }),
    ).toBe(true);
    expect(
      isOriginAllowed('http://127.0.0.1:5173', '127.0.0.1:3090', {
        host: '127.0.0.1',
        port: 3090,
      }),
    ).toBe(false);
    expect(
      isOriginAllowed('https://evil.example', '127.0.0.1:3090', {
        host: '127.0.0.1',
        port: 3090,
      }),
    ).toBe(false);
    expect(
      isOriginAllowed('http://127.0.0.1:45678', '127.0.0.1:45678', {
        host: '127.0.0.1',
        port: 0,
      }),
    ).toBe(true);
  });

  test('supports custom ownerUsername, 30-day default TTL, and role-based revocation', () => {
    expect(DEFAULT_SESSION_TTL_SECONDS).toBe(30 * 24 * 60 * 60);

    const sec = new SecurityManager('owner-pass', {
      ownerUsername: 'earth',
      cleanupIntervalMs: 0,
    });
    managers.push(sec);

    const byCustom = sec.attemptLogin('owner-pass', '127.0.0.1', 'Earth');
    expect(byCustom.ok).toBe(true);
    if (!byCustom.ok) return;
    expect(byCustom.user).toEqual({ username: 'earth', role: 'owner' });

    const byOwnerAlias = sec.attemptLogin('owner-pass', '127.0.0.1', 'owner');
    expect(byOwnerAlias.ok).toBe(true);
    if (!byOwnerAlias.ok) return;
    expect(byOwnerAlias.user).toEqual({ username: 'earth', role: 'owner' });

    const byBlank = sec.attemptLogin('owner-pass', '127.0.0.1');
    expect(byBlank.ok).toBe(true);
    if (!byBlank.ok) return;

    // Revoke other owner sessions except byCustom.token
    const revoked = sec.revokeSessionsByRole('owner', byCustom.token);
    expect(revoked).toBe(2);

    expect(
      sec.validateRequest(
        new Request('http://127.0.0.1:3090/api/auth/session', {
          headers: { Cookie: `dashboard_session=${byCustom.token}` },
        }),
      ),
    ).not.toBeNull();
    expect(
      sec.validateRequest(
        new Request('http://127.0.0.1:3090/api/auth/session', {
          headers: { Cookie: `dashboard_session=${byOwnerAlias.token}` },
        }),
      ),
    ).toBeNull();
  });
});
