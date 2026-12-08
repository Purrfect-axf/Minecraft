import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import type {
  AuditLogEntry,
  ContentProviderId,
  ContentType,
  DashboardUser,
  InstalledContentRecord,
  InventorySnapshot,
  InventorySnapshotSlot,
  NetworkShareConfig,
  PlayitPortSlot,
  RemoteNodeSummary,
  ScheduledTask,
  ScheduledTaskAction,
  ScheduledTaskPayload,
  ScheduledTaskScheduleType,
  ScheduledTaskStatus,
  StaffRole,
  TelemetrySample,
  TelemetryServerMetrics,
} from '../../shared/types.ts';

const RETENTION_MS = 24 * 60 * 60 * 1000;

export class DashboardDatabase {
  public readonly dbPath: string;
  private db: Database;

  constructor(dataDirOrPath: string) {
    const resolved = path.resolve(dataDirOrPath);
    if (resolved.endsWith('.sqlite') || resolved.endsWith('.db')) {
      this.dbPath = resolved;
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    } else {
      fs.mkdirSync(resolved, { recursive: true });
      this.dbPath = path.join(resolved, 'dashboard.sqlite');
    }

    this.db = new Database(this.dbPath, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS telemetry_samples (
        ts INTEGER PRIMARY KEY,
        cpu REAL NOT NULL,
        ram_used_gb REAL NOT NULL,
        ram_total_gb REAL NOT NULL,
        ram_percent REAL NOT NULL,
        disk_mount TEXT,
        disk_free_gb REAL,
        disk_total_gb REAL,
        servers_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_telemetry_ts
        ON telemetry_samples (ts);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        time TEXT NOT NULL,
        user TEXT NOT NULL,
        role TEXT NOT NULL,
        ip TEXT NOT NULL,
        action TEXT NOT NULL,
        server_name TEXT,
        details_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_time
        ON audit_logs (time DESC);

      CREATE INDEX IF NOT EXISTS idx_audit_action
        ON audit_logs (action);

      CREATE INDEX IF NOT EXISTS idx_audit_server
        ON audit_logs (server_name);

      CREATE TABLE IF NOT EXISTS installed_content (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_name TEXT NOT NULL,
        folder TEXT NOT NULL,
        file_name TEXT NOT NULL,
        provider TEXT NOT NULL,
        project_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        version_number TEXT NOT NULL,
        title TEXT NOT NULL,
        content_type TEXT NOT NULL,
        installed_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_installed_content_unique
        ON installed_content (server_name, folder, file_name);

      CREATE INDEX IF NOT EXISTS idx_installed_content_server
        ON installed_content (server_name);

      CREATE TABLE IF NOT EXISTS inventory_snapshots (
        id TEXT PRIMARY KEY,
        server_name TEXT NOT NULL,
        player_name TEXT NOT NULL,
        label TEXT NOT NULL,
        include_ender_chest INTEGER NOT NULL DEFAULT 0,
        item_count INTEGER NOT NULL DEFAULT 0,
        slots_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_inv_snapshots_server_time
        ON inventory_snapshots (server_name, created_at DESC);

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        server_name TEXT NOT NULL,
        name TEXT NOT NULL,
        action TEXT NOT NULL,
        schedule_type TEXT NOT NULL,
        interval_minutes INTEGER,
        daily_time TEXT,
        cron_expr TEXT,
        payload_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        last_message TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_server
        ON scheduled_tasks (server_name, created_at DESC);

      CREATE TABLE IF NOT EXISTS dashboard_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_dashboard_users_username
        ON dashboard_users (username);

      CREATE TABLE IF NOT EXISTS server_network_config (
        server_name TEXT PRIMARY KEY,
        public_address TEXT NOT NULL DEFAULT '',
        welcome_note TEXT NOT NULL DEFAULT '',
        auto_start_playit INTEGER NOT NULL DEFAULT 0,
        auto_stop_playit INTEGER NOT NULL DEFAULT 0,
        use_public_pool INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS playit_port_slots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        local_port INTEGER NOT NULL UNIQUE,
        public_address TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS remote_nodes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        token_secret TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const networkCols = this.db
      .prepare('PRAGMA table_info(server_network_config)')
      .all() as Array<{ name: string }>;
    const existingColNames = new Set(networkCols.map((c) => c.name));
    if (!existingColNames.has('auto_start_playit')) {
      this.db.exec(
        'ALTER TABLE server_network_config ADD COLUMN auto_start_playit INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!existingColNames.has('auto_stop_playit')) {
      this.db.exec(
        'ALTER TABLE server_network_config ADD COLUMN auto_stop_playit INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!existingColNames.has('use_public_pool')) {
      this.db.exec(
        'ALTER TABLE server_network_config ADD COLUMN use_public_pool INTEGER NOT NULL DEFAULT 0',
      );
    }
  }

  insertTelemetry(
    sample: TelemetrySample,
    { prune = true, maxAgeMs = RETENTION_MS }: { prune?: boolean; maxAgeMs?: number } = {},
  ): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO telemetry_samples (
        ts, cpu, ram_used_gb, ram_total_gb, ram_percent,
        disk_mount, disk_free_gb, disk_total_gb, servers_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      sample.ts,
      sample.cpu,
      sample.ramUsedGb,
      sample.ramTotalGb,
      sample.ramPercent,
      sample.diskMount,
      sample.diskFreeGb,
      sample.diskTotalGb,
      JSON.stringify(sample.servers || {}),
    );

    if (prune) {
      this.pruneTelemetryOlderThan(maxAgeMs, sample.ts);
    }
  }

  pruneTelemetryOlderThan(maxAgeMs = RETENTION_MS, nowTs = Date.now()): number {
    const cutoff = nowTs - maxAgeMs;
    const res = this.db
      .prepare('DELETE FROM telemetry_samples WHERE ts < ?')
      .run(cutoff);
    return res.changes;
  }

  queryTelemetryHistory(
    rangeMs: number,
    { nowTs = Date.now(), maxPoints = 300 }: { nowTs?: number; maxPoints?: number } = {},
  ): TelemetrySample[] {
    const cutoff = nowTs - rangeMs;
    const rows = this.db
      .prepare(
        `SELECT ts, cpu, ram_used_gb, ram_total_gb, ram_percent, disk_mount, disk_free_gb, disk_total_gb, servers_json
         FROM telemetry_samples
         WHERE ts >= ?
         ORDER BY ts ASC`,
      )
      .all(cutoff) as Array<{
      ts: number;
      cpu: number;
      ram_used_gb: number;
      ram_total_gb: number;
      ram_percent: number;
      disk_mount: string | null;
      disk_free_gb: number | null;
      disk_total_gb: number | null;
      servers_json: string;
    }>;

    const mapped: TelemetrySample[] = rows.map((row) => {
      let servers: Record<string, TelemetryServerMetrics> = {};
      try {
        servers = JSON.parse(row.servers_json) as Record<
          string,
          TelemetryServerMetrics
        >;
      } catch {
        servers = {};
      }
      return {
        ts: row.ts,
        cpu: row.cpu,
        ramUsedGb: row.ram_used_gb,
        ramTotalGb: row.ram_total_gb,
        ramPercent: row.ram_percent,
        diskMount: row.disk_mount,
        diskFreeGb: row.disk_free_gb,
        diskTotalGb: row.disk_total_gb,
        servers,
      };
    });

    if (mapped.length <= maxPoints || maxPoints <= 1) {
      return mapped;
    }

    const sampled: TelemetrySample[] = [];
    const step = (mapped.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
      sampled.push(mapped[Math.round(i * step)]);
    }
    return sampled;
  }

  insertAuditLog(entry: {
    time?: string;
    user?: string;
    role?: string;
    ip?: string;
    action: string;
    serverName?: string | null;
    details?: Record<string, unknown>;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO audit_logs (time, user, role, ip, action, server_name, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.time ?? new Date().toISOString(),
        entry.user ?? 'system',
        entry.role ?? 'system',
        entry.ip ?? 'unknown',
        entry.action,
        entry.serverName ?? null,
        JSON.stringify(entry.details ?? {}),
      );
    return Number(res.lastInsertRowid);
  }

  queryAuditLogs(params: {
    limit?: number;
    serverName?: string;
    action?: string;
    search?: string;
  } = {}): AuditLogEntry[] {
    const conditions: string[] = [];
    const values: Array<string | number> = [];

    if (params.serverName) {
      conditions.push('server_name = ?');
      values.push(params.serverName);
    }
    if (params.action && params.action !== 'all') {
      conditions.push('action LIKE ?');
      values.push(`%${params.action}%`);
    }
    if (params.search && params.search.trim()) {
      const q = `%${params.search.trim()}%`;
      conditions.push(
        '(action LIKE ? OR server_name LIKE ? OR details_json LIKE ? OR ip LIKE ?)',
      );
      values.push(q, q, q, q);
    }

    const limit = Math.max(1, Math.min(1000, params.limit ?? 100));
    const whereClause = conditions.length
      ? `WHERE ${conditions.join(' AND ')}`
      : '';

    const rows = this.db
      .prepare(
        `SELECT id, time, user, role, ip, action, server_name, details_json
         FROM audit_logs
         ${whereClause}
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(...values, limit) as Array<{
      id: number;
      time: string;
      user: string;
      role: string;
      ip: string;
      action: string;
      server_name: string | null;
      details_json: string;
    }>;

    return rows.map((row) => {
      let details: Record<string, unknown> = {};
      try {
        details = JSON.parse(row.details_json) as Record<string, unknown>;
      } catch {
        details = {};
      }
      return {
        id: row.id,
        time: row.time,
        user: row.user,
        role: row.role,
        ip: row.ip,
        action: row.action,
        serverName: row.server_name,
        details,
      };
    });
  }

  upsertInstalledContent(entry: {
    serverName: string;
    folder: string;
    fileName: string;
    provider: ContentProviderId;
    projectId: string;
    versionId: string;
    versionNumber: string;
    title: string;
    contentType: ContentType;
    installedAt?: string;
  }): number {
    const installedAt = entry.installedAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO installed_content (
          server_name, folder, file_name, provider, project_id,
          version_id, version_number, title, content_type, installed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(server_name, folder, file_name) DO UPDATE SET
          provider = excluded.provider,
          project_id = excluded.project_id,
          version_id = excluded.version_id,
          version_number = excluded.version_number,
          title = excluded.title,
          content_type = excluded.content_type,
          installed_at = excluded.installed_at`,
      )
      .run(
        entry.serverName,
        entry.folder,
        entry.fileName,
        entry.provider,
        entry.projectId,
        entry.versionId,
        entry.versionNumber,
        entry.title,
        entry.contentType,
        installedAt,
      );
    return Number(res.lastInsertRowid);
  }

  listInstalledContent(
    serverName: string,
    folder?: string,
  ): InstalledContentRecord[] {
    const rows = folder
      ? (this.db
          .prepare(
            `SELECT id, server_name, folder, file_name, provider, project_id,
                    version_id, version_number, title, content_type, installed_at
             FROM installed_content
             WHERE server_name = ? AND folder = ?
             ORDER BY id DESC`,
          )
          .all(serverName, folder) as Array<{
          id: number;
          server_name: string;
          folder: string;
          file_name: string;
          provider: string;
          project_id: string;
          version_id: string;
          version_number: string;
          title: string;
          content_type: string;
          installed_at: string;
        }>)
      : (this.db
          .prepare(
            `SELECT id, server_name, folder, file_name, provider, project_id,
                    version_id, version_number, title, content_type, installed_at
             FROM installed_content
             WHERE server_name = ?
             ORDER BY id DESC`,
          )
          .all(serverName) as Array<{
          id: number;
          server_name: string;
          folder: string;
          file_name: string;
          provider: string;
          project_id: string;
          version_id: string;
          version_number: string;
          title: string;
          content_type: string;
          installed_at: string;
        }>);

    return rows.map((row) => ({
      id: row.id,
      serverName: row.server_name,
      folder: row.folder,
      fileName: row.file_name,
      provider: row.provider as ContentProviderId,
      projectId: row.project_id,
      versionId: row.version_id,
      versionNumber: row.version_number,
      title: row.title,
      contentType: row.content_type as ContentType,
      installedAt: row.installed_at,
    }));
  }

  renameInstalledContentFile(
    serverName: string,
    folder: string,
    oldFileName: string,
    newFileName: string,
  ): number {
    const res = this.db
      .prepare(
        `UPDATE installed_content
         SET file_name = ?
         WHERE server_name = ? AND folder = ? AND file_name = ?`,
      )
      .run(newFileName, serverName, folder, oldFileName);
    return res.changes;
  }

  renameServerInInstalledContent(
    oldServerName: string,
    newServerName: string,
  ): number {
    const res = this.db
      .prepare(
        `UPDATE installed_content
         SET server_name = ?
         WHERE server_name = ?`,
      )
      .run(newServerName, oldServerName);
    return res.changes;
  }

  deleteInstalledContent(
    serverName: string,
    folder: string,
    fileName: string,
  ): number {
    const res = this.db
      .prepare(
        `DELETE FROM installed_content
         WHERE server_name = ? AND folder = ? AND file_name = ?`,
      )
      .run(serverName, folder, fileName);
    return res.changes;
  }

  deleteAllInstalledContentForServer(serverName: string): number {
    const res = this.db
      .prepare('DELETE FROM installed_content WHERE server_name = ?')
      .run(serverName);
    return res.changes;
  }

  private mapInventorySnapshotRow(row: {
    id: string;
    server_name: string;
    player_name: string;
    label: string;
    include_ender_chest: number;
    item_count: number;
    slots_json: string;
    created_at: string;
  }): InventorySnapshot {
    let slots: InventorySnapshotSlot[] = [];
    try {
      const parsed = JSON.parse(row.slots_json);
      if (Array.isArray(parsed)) slots = parsed as InventorySnapshotSlot[];
    } catch {
      slots = [];
    }
    return {
      id: row.id,
      serverName: row.server_name,
      playerName: row.player_name,
      label: row.label,
      includeEnderChest: row.include_ender_chest === 1,
      itemCount: row.item_count,
      slots,
      createdAt: row.created_at,
    };
  }

  createInventorySnapshot(snapshot: InventorySnapshot): InventorySnapshot {
    this.db
      .prepare(
        `INSERT INTO inventory_snapshots (
          id, server_name, player_name, label,
          include_ender_chest, item_count, slots_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.id,
        snapshot.serverName,
        snapshot.playerName,
        snapshot.label,
        snapshot.includeEnderChest ? 1 : 0,
        snapshot.itemCount,
        JSON.stringify(snapshot.slots),
        snapshot.createdAt,
      );
    return snapshot;
  }

  listInventorySnapshots(
    serverName: string,
    playerName?: string,
  ): InventorySnapshot[] {
    const rows = playerName
      ? (this.db
          .prepare(
            `SELECT id, server_name, player_name, label,
                    include_ender_chest, item_count, slots_json, created_at
             FROM inventory_snapshots
             WHERE server_name = ? AND player_name = ?
             ORDER BY created_at DESC`,
          )
          .all(serverName, playerName) as Array<{
          id: string;
          server_name: string;
          player_name: string;
          label: string;
          include_ender_chest: number;
          item_count: number;
          slots_json: string;
          created_at: string;
        }>)
      : (this.db
          .prepare(
            `SELECT id, server_name, player_name, label,
                    include_ender_chest, item_count, slots_json, created_at
             FROM inventory_snapshots
             WHERE server_name = ?
             ORDER BY created_at DESC`,
          )
          .all(serverName) as Array<{
          id: string;
          server_name: string;
          player_name: string;
          label: string;
          include_ender_chest: number;
          item_count: number;
          slots_json: string;
          created_at: string;
        }>);

    return rows.map((row) => this.mapInventorySnapshotRow(row));
  }

  getInventorySnapshot(
    serverName: string,
    id: string,
  ): InventorySnapshot | null {
    const row = this.db
      .prepare(
        `SELECT id, server_name, player_name, label,
                include_ender_chest, item_count, slots_json, created_at
         FROM inventory_snapshots
         WHERE server_name = ? AND id = ?`,
      )
      .get(serverName, id) as
      | {
          id: string;
          server_name: string;
          player_name: string;
          label: string;
          include_ender_chest: number;
          item_count: number;
          slots_json: string;
          created_at: string;
        }
      | null
      | undefined;

    return row ? this.mapInventorySnapshotRow(row) : null;
  }

  deleteInventorySnapshot(serverName: string, id: string): number {
    const res = this.db
      .prepare('DELETE FROM inventory_snapshots WHERE server_name = ? AND id = ?')
      .run(serverName, id);
    return res.changes;
  }

  renameServerSnapshots(oldServerName: string, newServerName: string): number {
    const res = this.db
      .prepare(
        'UPDATE inventory_snapshots SET server_name = ? WHERE server_name = ?',
      )
      .run(newServerName, oldServerName);
    return res.changes;
  }

  deleteServerSnapshots(serverName: string): number {
    const res = this.db
      .prepare('DELETE FROM inventory_snapshots WHERE server_name = ?')
      .run(serverName);
    return res.changes;
  }

  private mapScheduledTaskRow(row: {
    id: string;
    server_name: string;
    name: string;
    action: string;
    schedule_type: string;
    interval_minutes: number | null;
    daily_time: string | null;
    cron_expr: string | null;
    payload_json: string;
    enabled: number;
    last_run_at: string | null;
    last_status: string | null;
    last_message: string | null;
    next_run_at: string | null;
    created_at: string;
    updated_at: string;
  }): ScheduledTask {
    let payload: ScheduledTaskPayload = {};
    try {
      const parsed = JSON.parse(row.payload_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as ScheduledTaskPayload;
      }
    } catch {
      payload = {};
    }
    return {
      id: row.id,
      serverName: row.server_name,
      name: row.name,
      action: row.action as ScheduledTaskAction,
      scheduleType: row.schedule_type as ScheduledTaskScheduleType,
      intervalMinutes: row.interval_minutes,
      dailyTime: row.daily_time,
      cronExpr: row.cron_expr,
      payload,
      enabled: row.enabled === 1,
      lastRunAt: row.last_run_at,
      lastStatus: (row.last_status as ScheduledTaskStatus | null) ?? null,
      lastMessage: row.last_message,
      nextRunAt: row.next_run_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createScheduledTask(task: ScheduledTask): ScheduledTask {
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks (
          id, server_name, name, action, schedule_type,
          interval_minutes, daily_time, cron_expr, payload_json,
          enabled, last_run_at, last_status, last_message, next_run_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.id,
        task.serverName,
        task.name,
        task.action,
        task.scheduleType,
        task.intervalMinutes,
        task.dailyTime,
        task.cronExpr,
        JSON.stringify(task.payload ?? {}),
        task.enabled ? 1 : 0,
        task.lastRunAt,
        task.lastStatus,
        task.lastMessage,
        task.nextRunAt,
        task.createdAt,
        task.updatedAt,
      );
    return task;
  }

  getScheduledTask(id: string, serverName?: string): ScheduledTask | null {
    const row = (serverName
      ? this.db
          .prepare(
            `SELECT * FROM scheduled_tasks WHERE id = ? AND server_name = ?`,
          )
          .get(id, serverName)
      : this.db.prepare(`SELECT * FROM scheduled_tasks WHERE id = ?`).get(id)) as
      | Parameters<DashboardDatabase['mapScheduledTaskRow']>[0]
      | null
      | undefined;

    return row ? this.mapScheduledTaskRow(row) : null;
  }

  listScheduledTasks(serverName?: string): ScheduledTask[] {
    const rows = (serverName
      ? this.db
          .prepare(
            `SELECT * FROM scheduled_tasks
             WHERE server_name = ?
             ORDER BY created_at DESC`,
          )
          .all(serverName)
      : this.db
          .prepare(`SELECT * FROM scheduled_tasks ORDER BY created_at DESC`)
          .all()) as Array<Parameters<DashboardDatabase['mapScheduledTaskRow']>[0]>;

    return rows.map((row) => this.mapScheduledTaskRow(row));
  }

  listEnabledScheduledTasks(): ScheduledTask[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduled_tasks
         WHERE enabled = 1
         ORDER BY created_at ASC`,
      )
      .all() as Array<Parameters<DashboardDatabase['mapScheduledTaskRow']>[0]>;

    return rows.map((row) => this.mapScheduledTaskRow(row));
  }

  updateScheduledTask(
    serverName: string,
    id: string,
    updates: Partial<{
      name: string;
      action: ScheduledTaskAction;
      scheduleType: ScheduledTaskScheduleType;
      intervalMinutes: number | null;
      dailyTime: string | null;
      cronExpr: string | null;
      payload: ScheduledTaskPayload;
      enabled: boolean;
      lastRunAt: string | null;
      lastStatus: ScheduledTaskStatus | null;
      lastMessage: string | null;
      nextRunAt: string | null;
      updatedAt: string;
    }>,
  ): ScheduledTask | null {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];

    if (updates.name !== undefined) {
      sets.push('name = ?');
      values.push(updates.name);
    }
    if (updates.action !== undefined) {
      sets.push('action = ?');
      values.push(updates.action);
    }
    if (updates.scheduleType !== undefined) {
      sets.push('schedule_type = ?');
      values.push(updates.scheduleType);
    }
    if (updates.intervalMinutes !== undefined) {
      sets.push('interval_minutes = ?');
      values.push(updates.intervalMinutes);
    }
    if (updates.dailyTime !== undefined) {
      sets.push('daily_time = ?');
      values.push(updates.dailyTime);
    }
    if (updates.cronExpr !== undefined) {
      sets.push('cron_expr = ?');
      values.push(updates.cronExpr);
    }
    if (updates.payload !== undefined) {
      sets.push('payload_json = ?');
      values.push(JSON.stringify(updates.payload ?? {}));
    }
    if (updates.enabled !== undefined) {
      sets.push('enabled = ?');
      values.push(updates.enabled ? 1 : 0);
    }
    if (updates.lastRunAt !== undefined) {
      sets.push('last_run_at = ?');
      values.push(updates.lastRunAt);
    }
    if (updates.lastStatus !== undefined) {
      sets.push('last_status = ?');
      values.push(updates.lastStatus);
    }
    if (updates.lastMessage !== undefined) {
      sets.push('last_message = ?');
      values.push(updates.lastMessage);
    }
    if (updates.nextRunAt !== undefined) {
      sets.push('next_run_at = ?');
      values.push(updates.nextRunAt);
    }
    sets.push('updated_at = ?');
    values.push(updates.updatedAt ?? new Date().toISOString());

    const res = this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET ${sets.join(', ')}
         WHERE server_name = ? AND id = ?`,
      )
      .run(...values, serverName, id);

    if (res.changes === 0) return null;
    return this.getScheduledTask(id, serverName);
  }

  deleteScheduledTask(serverName: string, id: string): number {
    const res = this.db
      .prepare('DELETE FROM scheduled_tasks WHERE server_name = ? AND id = ?')
      .run(serverName, id);
    return res.changes;
  }

  renameServerSchedules(oldServerName: string, newServerName: string): number {
    const res = this.db
      .prepare('UPDATE scheduled_tasks SET server_name = ? WHERE server_name = ?')
      .run(newServerName, oldServerName);
    return res.changes;
  }

  deleteServerSchedules(serverName: string): number {
    const res = this.db
      .prepare('DELETE FROM scheduled_tasks WHERE server_name = ?')
      .run(serverName);
    return res.changes;
  }

  private mapDashboardUser(row: {
    id: number;
    username: string;
    role: string;
    enabled: number;
    created_at: string;
    updated_at: string;
    last_login_at: string | null;
  }): DashboardUser {
    return {
      id: row.id,
      username: row.username,
      role: row.role as StaffRole,
      enabled: row.enabled !== 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastLoginAt: row.last_login_at,
    };
  }

  listDashboardUsers(): DashboardUser[] {
    const rows = this.db
      .prepare(
        `SELECT id, username, role, enabled, created_at, updated_at, last_login_at
         FROM dashboard_users
         ORDER BY LOWER(username) ASC`,
      )
      .all() as Array<{
      id: number;
      username: string;
      role: string;
      enabled: number;
      created_at: string;
      updated_at: string;
      last_login_at: string | null;
    }>;
    return rows.map((row) => this.mapDashboardUser(row));
  }

  getDashboardUserById(id: number): DashboardUser | null {
    const row = this.db
      .prepare(
        `SELECT id, username, role, enabled, created_at, updated_at, last_login_at
         FROM dashboard_users
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: number;
          username: string;
          role: string;
          enabled: number;
          created_at: string;
          updated_at: string;
          last_login_at: string | null;
        }
      | undefined;
    return row ? this.mapDashboardUser(row) : null;
  }

  getDashboardUserAuth(username: string): {
    id: number;
    username: string;
    role: StaffRole;
    passwordHash: string;
    enabled: boolean;
  } | null {
    const row = this.db
      .prepare(
        `SELECT id, username, role, password_hash, enabled
         FROM dashboard_users
         WHERE LOWER(username) = LOWER(?)
         LIMIT 1`,
      )
      .get(username.trim()) as
      | {
          id: number;
          username: string;
          role: string;
          password_hash: string;
          enabled: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      role: row.role as StaffRole,
      passwordHash: row.password_hash,
      enabled: row.enabled !== 0,
    };
  }

  createDashboardUser(input: {
    username: string;
    role: StaffRole;
    passwordHash: string;
    enabled?: boolean;
  }): DashboardUser {
    const cleanUsername = input.username.trim();
    const existing = this.getDashboardUserAuth(cleanUsername);
    if (existing) {
      throw new Error(`DUPLICATE_USERNAME:${existing.username}`);
    }
    const now = new Date().toISOString();
    const enabled = input.enabled === false ? 0 : 1;
    const res = this.db
      .prepare(
        `INSERT INTO dashboard_users (
          username, role, password_hash, enabled, created_at, updated_at, last_login_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(cleanUsername, input.role, input.passwordHash, enabled, now, now);

    const created = this.getDashboardUserById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to load created dashboard user');
    }
    return created;
  }

  updateDashboardUser(
    id: number,
    updates: {
      role?: StaffRole;
      enabled?: boolean;
      passwordHash?: string;
    },
  ): DashboardUser | null {
    const sets: string[] = [];
    const values: Array<string | number> = [];

    if (updates.role !== undefined) {
      sets.push('role = ?');
      values.push(updates.role);
    }
    if (updates.enabled !== undefined) {
      sets.push('enabled = ?');
      values.push(updates.enabled ? 1 : 0);
    }
    if (updates.passwordHash !== undefined) {
      sets.push('password_hash = ?');
      values.push(updates.passwordHash);
    }

    sets.push('updated_at = ?');
    values.push(new Date().toISOString());

    const res = this.db
      .prepare(`UPDATE dashboard_users SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values, id);
    if (res.changes === 0) return null;
    return this.getDashboardUserById(id);
  }

  touchDashboardUserLogin(id: number): void {
    this.db
      .prepare('UPDATE dashboard_users SET last_login_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  deleteDashboardUser(id: number): number {
    const res = this.db.prepare('DELETE FROM dashboard_users WHERE id = ?').run(id);
    return res.changes;
  }

  getServerNetworkConfig(serverName: string): NetworkShareConfig {
    const row = this.db
      .prepare(
        `SELECT server_name, public_address, welcome_note,
                auto_start_playit, auto_stop_playit, use_public_pool, updated_at
         FROM server_network_config
         WHERE server_name = ?`,
      )
      .get(serverName) as
      | {
          server_name: string;
          public_address: string;
          welcome_note: string;
          auto_start_playit: number;
          auto_stop_playit: number;
          use_public_pool: number;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return {
        serverName,
        publicAddress: '',
        welcomeNote: '',
        autoStartPlayit: false,
        autoStopPlayit: false,
        usePublicPool: false,
        updatedAt: null,
      };
    }

    return {
      serverName: row.server_name,
      publicAddress: row.public_address || '',
      welcomeNote: row.welcome_note || '',
      autoStartPlayit: Boolean(row.auto_start_playit),
      autoStopPlayit: Boolean(row.auto_stop_playit),
      usePublicPool: Boolean(row.use_public_pool),
      updatedAt: row.updated_at || null,
    };
  }

  getAllServerNetworkConfigs(): Map<string, NetworkShareConfig> {
    const rows = this.db
      .prepare(
        `SELECT server_name, public_address, welcome_note,
                auto_start_playit, auto_stop_playit, use_public_pool, updated_at
         FROM server_network_config`,
      )
      .all() as Array<{
      server_name: string;
      public_address: string;
      welcome_note: string;
      auto_start_playit: number;
      auto_stop_playit: number;
      use_public_pool: number;
      updated_at: string;
    }>;

    const map = new Map<string, NetworkShareConfig>();
    for (const row of rows) {
      map.set(row.server_name, {
        serverName: row.server_name,
        publicAddress: row.public_address || '',
        welcomeNote: row.welcome_note || '',
        autoStartPlayit: Boolean(row.auto_start_playit),
        autoStopPlayit: Boolean(row.auto_stop_playit),
        usePublicPool: Boolean(row.use_public_pool),
        updatedAt: row.updated_at || null,
      });
    }
    return map;
  }

  upsertServerNetworkConfig(
    serverName: string,
    updates: {
      publicAddress?: string;
      welcomeNote?: string;
      autoStartPlayit?: boolean;
      autoStopPlayit?: boolean;
      usePublicPool?: boolean;
    },
  ): NetworkShareConfig {
    const existing = this.getServerNetworkConfig(serverName);
    const publicAddress =
      updates.publicAddress !== undefined
        ? updates.publicAddress
        : existing.publicAddress;
    const welcomeNote =
      updates.welcomeNote !== undefined
        ? updates.welcomeNote
        : existing.welcomeNote;
    const autoStartPlayit =
      updates.autoStartPlayit !== undefined
        ? updates.autoStartPlayit
        : existing.autoStartPlayit;
    const autoStopPlayit =
      updates.autoStopPlayit !== undefined
        ? updates.autoStopPlayit
        : existing.autoStopPlayit;
    const usePublicPool =
      updates.usePublicPool !== undefined
        ? updates.usePublicPool
        : existing.usePublicPool;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO server_network_config (
          server_name, public_address, welcome_note,
          auto_start_playit, auto_stop_playit, use_public_pool, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(server_name) DO UPDATE SET
          public_address = excluded.public_address,
          welcome_note = excluded.welcome_note,
          auto_start_playit = excluded.auto_start_playit,
          auto_stop_playit = excluded.auto_stop_playit,
          use_public_pool = excluded.use_public_pool,
          updated_at = excluded.updated_at`,
      )
      .run(
        serverName,
        publicAddress,
        welcomeNote,
        autoStartPlayit ? 1 : 0,
        autoStopPlayit ? 1 : 0,
        usePublicPool ? 1 : 0,
        now,
      );

    return this.getServerNetworkConfig(serverName);
  }

  private mapPublicSlotRow(row: {
    id: number;
    local_port: number;
    public_address: string;
    label: string;
    enabled: number;
    created_at: string;
    updated_at: string;
  }): PlayitPortSlot {
    return {
      id: Number(row.id),
      localPort: Number(row.local_port),
      publicAddress: row.public_address || '',
      label: row.label || '',
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listPublicSlots(): PlayitPortSlot[] {
    const rows = this.db
      .prepare(
        `SELECT id, local_port, public_address, label, enabled, created_at, updated_at
         FROM playit_port_slots
         ORDER BY local_port ASC`,
      )
      .all() as Array<{
      id: number;
      local_port: number;
      public_address: string;
      label: string;
      enabled: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => this.mapPublicSlotRow(r));
  }

  getPublicSlotById(id: number): PlayitPortSlot | null {
    const row = this.db
      .prepare(
        `SELECT id, local_port, public_address, label, enabled, created_at, updated_at
         FROM playit_port_slots
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: number;
          local_port: number;
          public_address: string;
          label: string;
          enabled: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapPublicSlotRow(row) : null;
  }

  createPublicSlot(input: {
    localPort: number;
    publicAddress: string;
    label?: string;
    enabled?: boolean;
  }): PlayitPortSlot {
    const now = new Date().toISOString();
    try {
      const res = this.db
        .prepare(
          `INSERT INTO playit_port_slots (
            local_port, public_address, label, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.localPort,
          input.publicAddress,
          input.label ?? '',
          input.enabled !== false ? 1 : 0,
          now,
          now,
        );
      return this.getPublicSlotById(Number(res.lastInsertRowid))!;
    } catch (err) {
      if (/UNIQUE constraint failed/i.test((err as Error).message)) {
        const dupErr = new Error('พอร์ตนี้มีอยู่ในรายการช่อง Public แล้ว') as Error & {
          status?: number;
        };
        dupErr.status = 409;
        throw dupErr;
      }
      throw err;
    }
  }

  updatePublicSlot(
    id: number,
    updates: Partial<{
      localPort: number;
      publicAddress: string;
      label: string;
      enabled: boolean;
    }>,
  ): PlayitPortSlot | null {
    const existing = this.getPublicSlotById(id);
    if (!existing) return null;

    const localPort =
      updates.localPort !== undefined ? updates.localPort : existing.localPort;
    const publicAddress =
      updates.publicAddress !== undefined
        ? updates.publicAddress
        : existing.publicAddress;
    const label = updates.label !== undefined ? updates.label : existing.label;
    const enabled =
      updates.enabled !== undefined ? updates.enabled : existing.enabled;
    const now = new Date().toISOString();

    try {
      this.db
        .prepare(
          `UPDATE playit_port_slots
           SET local_port = ?, public_address = ?, label = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(localPort, publicAddress, label, enabled ? 1 : 0, now, id);
    } catch (err) {
      if (/UNIQUE constraint failed/i.test((err as Error).message)) {
        const dupErr = new Error('พอร์ตนี้มีอยู่ในรายการช่อง Public แล้ว') as Error & {
          status?: number;
        };
        dupErr.status = 409;
        throw dupErr;
      }
      throw err;
    }

    return this.getPublicSlotById(id);
  }

  deletePublicSlot(id: number): boolean {
    const res = this.db
      .prepare('DELETE FROM playit_port_slots WHERE id = ?')
      .run(id);
    return res.changes > 0;
  }

  getAppSetting(key: string): { value: string; updatedAt: string } | null {
    const row = this.db
      .prepare('SELECT value, updated_at FROM app_settings WHERE key = ?')
      .get(key) as { value: string; updated_at: string } | undefined;
    if (!row) return null;
    return {
      value: String(row.value),
      updatedAt: String(row.updated_at),
    };
  }

  setAppSetting(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(key, String(value), now);
  }

  deleteAppSetting(key: string): boolean {
    const res = this.db
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(key);
    return res.changes > 0;
  }

  private mapRemoteNodeSummaryRow(row: {
    id: string;
    name: string;
    base_url: string;
    token_secret: string;
    enabled: number;
    created_at: string;
    updated_at: string;
  }): RemoteNodeSummary {
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      enabled: Boolean(row.enabled),
      hasToken: Boolean(row.token_secret && row.token_secret.length > 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRemoteNodes(): RemoteNodeSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, base_url, token_secret, enabled, created_at, updated_at
         FROM remote_nodes
         ORDER BY created_at ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      base_url: string;
      token_secret: string;
      enabled: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => this.mapRemoteNodeSummaryRow(r));
  }

  getRemoteNodeSummaryById(id: string): RemoteNodeSummary | null {
    const row = this.db
      .prepare(
        `SELECT id, name, base_url, token_secret, enabled, created_at, updated_at
         FROM remote_nodes
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          name: string;
          base_url: string;
          token_secret: string;
          enabled: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapRemoteNodeSummaryRow(row) : null;
  }

  getRemoteNodeWithSecret(
    id: string,
  ): (RemoteNodeSummary & { tokenSecret: string }) | null {
    const row = this.db
      .prepare(
        `SELECT id, name, base_url, token_secret, enabled, created_at, updated_at
         FROM remote_nodes
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          name: string;
          base_url: string;
          token_secret: string;
          enabled: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      ...this.mapRemoteNodeSummaryRow(row),
      tokenSecret: row.token_secret || '',
    };
  }

  createRemoteNode(input: {
    name: string;
    baseUrl: string;
    tokenSecret: string;
    enabled?: boolean;
  }): RemoteNodeSummary {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO remote_nodes (
          id, name, base_url, token_secret, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.baseUrl,
        input.tokenSecret,
        input.enabled !== false ? 1 : 0,
        now,
        now,
      );
    return this.getRemoteNodeSummaryById(id)!;
  }

  updateRemoteNode(
    id: number | string,
    updates: Partial<{
      name: string;
      baseUrl: string;
      tokenSecret: string;
      enabled: boolean;
    }>,
  ): RemoteNodeSummary | null {
    const existing = this.getRemoteNodeWithSecret(String(id));
    if (!existing) return null;

    const name = updates.name !== undefined ? updates.name : existing.name;
    const baseUrl =
      updates.baseUrl !== undefined ? updates.baseUrl : existing.baseUrl;
    const tokenSecret =
      updates.tokenSecret !== undefined
        ? updates.tokenSecret
        : existing.tokenSecret;
    const enabled =
      updates.enabled !== undefined ? updates.enabled : existing.enabled;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE remote_nodes
         SET name = ?, base_url = ?, token_secret = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, baseUrl, tokenSecret, enabled ? 1 : 0, now, String(id));

    return this.getRemoteNodeSummaryById(String(id));
  }

  deleteRemoteNode(id: string): boolean {
    const res = this.db
      .prepare('DELETE FROM remote_nodes WHERE id = ?')
      .run(id);
    return res.changes > 0;
  }

  renameServerNetworkConfig(oldServerName: string, newServerName: string): number {
    const res = this.db
      .prepare(
        'UPDATE server_network_config SET server_name = ? WHERE server_name = ?',
      )
      .run(newServerName, oldServerName);
    return res.changes;
  }

  deleteServerNetworkConfig(serverName: string): number {
    const res = this.db
      .prepare('DELETE FROM server_network_config WHERE server_name = ?')
      .run(serverName);
    return res.changes;
  }

  close(): void {
    this.db.close();
  }
}
