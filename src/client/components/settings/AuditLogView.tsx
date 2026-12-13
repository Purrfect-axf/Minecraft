import React, { useEffect, useState } from 'react';
import type { AuditLogEntry } from '../../../shared/types.ts';
import { apiGet } from '../../lib/api.ts';
import { Icons } from '../../lib/icons.tsx';
import { TactileButton } from '../UiPrimitives.tsx';

const AUDIT_FILTERS = [
  ['all', 'ทั้งหมด'],
  ['server.', 'POWER/CONFIG'],
  ['file.', 'FILE'],
  ['backup.', 'BACKUP'],
  ['player.', 'PLAYER'],
  ['mod.', 'MODS'],
  ['system.', 'SYSTEM'],
  ['nodes.', 'NODES'],
  ['login', 'AUTH'],
] as const;

export function AuditLogView({ activeNodeId }: { activeNodeId?: string }) {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(false);

  const loadAudit = async (searchVal = search, filterVal = filter) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (filterVal !== 'all') params.set('action', filterVal);
      if (searchVal.trim()) params.set('search', searchVal.trim());
      const res = await apiGet<{ entries: AuditLogEntry[] }>(
        `/api/audit?${params.toString()}`,
      );
      setEntries(res.entries || []);
    } catch {
      // Ignore transient error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAudit(search, filter);
  }, [filter, activeNodeId]);

  return (
    <section className="panel space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold m-0">
          ประวัติระบบ
        </h2>
        <TactileButton
          type="button"
          className="btn btn-sm btn-secondary"
          pending={loading}
          onClick={() => void loadAudit(search, filter)}
        >
          <Icons.Refresh size={14} />
          <span>รีเฟรช</span>
        </TactileButton>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {AUDIT_FILTERS.map(([val, label]) => (
            <TactileButton
              key={val}
              type="button"
              className={`btn btn-xs ${filter === val ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setFilter(val)}
            >
              {label}
            </TactileButton>
          ))}
        </div>

        <form
          className="flex items-center gap-1.5 flex-1 min-w-[200px]"
          onSubmit={(e) => {
            e.preventDefault();
            void loadAudit(search, filter);
          }}
        >
          <input
            type="search"
            className="input !min-h-[34px] text-xs"
            placeholder="ค้นหาการกระทำ, IP, รายละเอียด..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <TactileButton type="submit" className="btn btn-xs btn-primary">
            ค้นหา
          </TactileButton>
        </form>
      </div>

      {entries.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-400">
          ไม่พบประวัติ
        </div>
      ) : (
        <div className="table-wrap max-h-[460px] overflow-y-auto">
          <table className="data-table">
            <thead className="sticky top-0 z-10">
              <tr>
                <th>เวลา</th>
                <th>การกระทำ</th>
                <th>เซิร์ฟเวอร์</th>
                <th>IP</th>
                <th>รายละเอียด</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="whitespace-nowrap tabular-nums text-[var(--text-secondary)]">
                    {new Date(entry.time).toLocaleString('th-TH')}
                  </td>
                  <td className="mono font-medium text-[var(--accent-light)]">
                    {entry.action}
                  </td>
                  <td>
                    {entry.serverName || '-'}
                  </td>
                  <td className="mono text-[var(--text-secondary)]">{entry.ip}</td>
                  <td className="mono text-[var(--text-secondary)] max-w-xs truncate">
                    {Object.keys(entry.details || {}).length
                      ? JSON.stringify(entry.details)
                      : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
