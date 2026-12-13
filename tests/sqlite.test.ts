import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';

describe('DashboardDatabase (bun:sqlite WAL)', () => {
  const cleanupPaths: string[] = [];
  const dbs: DashboardDatabase[] = [];

  async function createDb(): Promise<DashboardDatabase> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-db-'));
    cleanupPaths.push(dir);
    const db = new DashboardDatabase(path.join(dir, 'test.sqlite'));
    dbs.push(db);
    return db;
  }

  afterEach(async () => {
    while (dbs.length) dbs.pop()?.close();
    while (cleanupPaths.length) {
      await fsp.rm(cleanupPaths.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('inserts, queries, downsamples, and prunes telemetry samples', async () => {
    const db = await createDb();
    const now = 2_000_000_000;

    // Older than 2h -> should be pruned cleanly
    db.insertTelemetry(
      {
        ts: now - 3 * 60 * 60 * 1000,
        cpu: 10,
        ramUsedGb: 4,
        ramTotalGb: 16,
        ramPercent: 25,
        diskMount: 'C:',
        diskFreeGb: 100,
        diskTotalGb: 500,
        servers: {},
      },
      { prune: false },
    );

    for (let i = 0; i < 10; i++) {
      db.insertTelemetry(
        {
          ts: now - (10 - i) * 5000,
          cpu: 20 + i,
          ramUsedGb: 8,
          ramTotalGb: 16,
          ramPercent: 50,
          diskMount: 'C:',
          diskFreeGb: 100,
          diskTotalGb: 500,
          servers: {
            Lobby: {
              online: true,
              state: 'online',
              tps: 20,
              tpsSupported: true,
              playersOnline: 2,
              playersMax: 20,
              uptime: '0 ชั่วโมง 5 นาที',
            },
          },
        },
        { prune: false },
      );
    }

    const pruned = db.pruneTelemetryOlderThan(60 * 60 * 1000, now);
    expect(pruned).toBe(1);

    const history = db.queryTelemetryHistory(2 * 60 * 1000, {
      nowTs: now,
      maxPoints: 5,
    });
    expect(history).toHaveLength(5);
    expect(history[0].cpu).toBe(20);
    expect(history[4].cpu).toBe(29);
    expect(history[4].servers.Lobby.tps).toBe(20);
  });

  test('inserts and filters audit logs with serverName, action, and search', async () => {
    const db = await createDb();
    db.insertAuditLog({
      action: 'login',
      ip: '127.0.0.1',
      details: {},
    });
    db.insertAuditLog({
      action: 'server.start',
      serverName: 'Survival',
      ip: '127.0.0.1',
      details: { mode: 'manual' },
    });
    db.insertAuditLog({
      action: 'player.kick',
      serverName: 'Lobby',
      ip: '192.168.1.50',
      details: { playerName: 'Steve', reason: 'AFK' },
    });

    const all = db.queryAuditLogs({ limit: 10 });
    expect(all).toHaveLength(3);
    expect(all[0].action).toBe('player.kick');

    const filteredServer = db.queryAuditLogs({ serverName: 'Survival' });
    expect(filteredServer).toHaveLength(1);
    expect(filteredServer[0].action).toBe('server.start');

    const filteredSearch = db.queryAuditLogs({ search: 'Steve' });
    expect(filteredSearch).toHaveLength(1);
    expect(filteredSearch[0].details).toEqual({ playerName: 'Steve', reason: 'AFK' });
  });

  test('saves, queries, revokes, and prunes dashboard_sessions by hash, username, role, and expiry', async () => {
    const db = await createDb();
    const now = 5_000_000;

    db.saveSession('hash-owner-1', {
      username: 'earth',
      role: 'owner',
      createdAt: now,
      expiresAt: now + 30 * 24 * 60 * 60 * 1000,
    });
    db.saveSession('hash-owner-2', {
      username: 'earth',
      role: 'owner',
      createdAt: now,
      expiresAt: now + 30 * 24 * 60 * 60 * 1000,
    });
    db.saveSession('hash-staff-1', {
      username: 'Alice',
      role: 'moderator',
      createdAt: now,
      expiresAt: now + 60_000,
    });
    db.saveSession('hash-expired-1', {
      username: 'Bob',
      role: 'viewer',
      createdAt: now - 10_000,
      expiresAt: now - 1,
    });

    expect(db.getSessionByHash('hash-owner-1')?.username).toBe('earth');
    expect(db.getSessionByHash('missing-hash')).toBeNull();

    // Prune expired
    expect(db.pruneExpiredSessions(now)).toBe(1);
    expect(db.getSessionByHash('hash-expired-1')).toBeNull();

    // Case-insensitive delete by username
    expect(db.deleteSessionsByUsername('ALICE')).toBe(1);
    expect(db.getSessionByHash('hash-staff-1')).toBeNull();

    // Delete by role keeping exceptTokenHash
    expect(db.deleteSessionsByRole('owner', 'hash-owner-1')).toBe(1);
    expect(db.getSessionByHash('hash-owner-1')).not.toBeNull();
    expect(db.getSessionByHash('hash-owner-2')).toBeNull();

    // Delete by hash
    expect(db.deleteSessionByHash('hash-owner-1')).toBe(true);
    expect(db.deleteSessionByHash('hash-owner-1')).toBe(false);
  });
});
