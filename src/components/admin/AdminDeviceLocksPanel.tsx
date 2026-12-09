import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Smartphone,
  Unlock,
  X,
} from 'lucide-react';
import type { TeamEntry } from '../../types/game';
import {
  adminClearAllDeviceLocks,
  adminClearTeamDeviceLock,
  adminListDeviceLocks,
  type TeamDeviceLockRow,
} from '../../services/gameBackend';

interface AdminDeviceLocksPanelProps {
  adminKey: string;
  teams: TeamEntry[];
  onDeviceLocksSynced?: (rows: TeamDeviceLockRow[]) => void;
  onCatalogUpdated: () => Promise<void>;
}

type LockFilter = 'ALL' | 'FLAGGED' | 'LOCKED' | 'UNLOCKED';
const PAGE_SIZE = 50;

function formatLockTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminDeviceLocksPanel: React.FC<AdminDeviceLocksPanelProps> = ({
  adminKey,
  teams,
  onDeviceLocksSynced,
  onCatalogUpdated,
}) => {
  const [rows, setRows] = useState<TeamDeviceLockRow[]>(() =>
    teams.map((t) => ({
      tid: String(t.tid || '').trim().toUpperCase(),
      team: String(t.team || '').trim(),
      email: String(t.email || t.emails?.[0] || '').trim().toLowerCase(),
      emails: Array.isArray(t.emails) ? t.emails : t.email ? [t.email] : [],
      isBlocked: Boolean(t.isBlocked),
      deviceLocked: Boolean(t.deviceLocked),
      lockedDeviceTag: String(t.lockedDeviceTag || '').trim().toUpperCase(),
      deviceLockedAt: t.deviceLockedAt || null,
      multiDeviceAttempts: Math.max(0, Number(t.multiDeviceAttempts || 0)),
      lastMultiDeviceAt: t.lastMultiDeviceAt || null,
    }))
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyTid, setBusyTid] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<LockFilter>('ALL');
  const [page, setPage] = useState(1);

  const loadLocks = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const fetched = await adminListDeviceLocks(adminKey);
        setRows(fetched);
        onDeviceLocksSynced?.(fetched);
      } catch (err) {
        setBanner({
          type: 'error',
          message: err instanceof Error ? err.message : 'Unable to load device lock status.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [adminKey, onDeviceLocksSynced]
  );

  useEffect(() => {
    void loadLocks(false);
    const id = window.setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void loadLocks(true);
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [loadLocks]);

  useEffect(() => {
    setPage(1);
  }, [search, filter]);

  const counts = useMemo(() => {
    let locked = 0;
    let flagged = 0;
    let totalAttempts = 0;
    let unlocked = 0;
    for (const r of rows) {
      if (r.deviceLocked) locked += 1;
      else unlocked += 1;
      if (r.multiDeviceAttempts > 0) {
        flagged += 1;
        totalAttempts += r.multiDeviceAttempts;
      }
    }
    return { total: rows.length, locked, flagged, totalAttempts, unlocked };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => {
        if (filter === 'FLAGGED' && r.multiDeviceAttempts <= 0) return false;
        if (filter === 'LOCKED' && !r.deviceLocked) return false;
        if (filter === 'UNLOCKED' && (r.deviceLocked || r.multiDeviceAttempts > 0)) return false;
        if (!q) return true;
        return (
          r.team.toLowerCase().includes(q) ||
          r.tid.toLowerCase().includes(q) ||
          r.email.toLowerCase().includes(q) ||
          r.lockedDeviceTag.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aFlag = a.multiDeviceAttempts > 0 ? 1 : 0;
        const bFlag = b.multiDeviceAttempts > 0 ? 1 : 0;
        if (aFlag !== bFlag) return bFlag - aFlag;
        const aLock = a.deviceLocked ? 1 : 0;
        const bLock = b.deviceLocked ? 1 : 0;
        if (aLock !== bLock) return bLock - aLock;
        return a.tid.localeCompare(b.tid, undefined, { numeric: true });
      });
  }, [rows, filter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRows, safePage]
  );

  const handleClearTeamLock = async (row: TeamDeviceLockRow) => {
    setBanner(null);
    setBusyTid(row.tid);
    try {
      const res = await adminClearTeamDeviceLock(row.tid, adminKey);
      const nextRows = rows.map((item) =>
        item.tid === row.tid
          ? {
              ...item,
              deviceLocked: false,
              lockedDeviceTag: '',
              deviceLockedAt: null,
              multiDeviceAttempts: 0,
              lastMultiDeviceAt: null,
            }
          : item
      );
      setRows(nextRows);
      onDeviceLocksSynced?.(nextRows);
      void onCatalogUpdated().catch(() => {});
      setBanner({
        type: 'success',
        message: `Cleared device lock for ${res.team} (${res.tid}) and logged out the previous device session.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not clear device lock.',
      });
    } finally {
      setBusyTid(null);
    }
  };

  const handleClearAllLocks = async () => {
    setBanner(null);
    setClearingAll(true);
    try {
      const res = await adminClearAllDeviceLocks(adminKey);
      const nextRows = rows.map((item) => ({
        ...item,
        deviceLocked: false,
        lockedDeviceTag: '',
        deviceLockedAt: null,
        multiDeviceAttempts: 0,
        lastMultiDeviceAt: null,
      }));
      setRows(nextRows);
      onDeviceLocksSynced?.(nextRows);
      setConfirmClearAll(false);
      void onCatalogUpdated().catch(() => {});
      setBanner({
        type: 'success',
        message: `Cleared ${res.clearedCount} team device lock${res.clearedCount === 1 ? '' : 's'} and logged out all previous sessions.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not clear all device locks.',
      });
    } finally {
      setClearingAll(false);
    }
  };

  return (
    <div className="space-y-4">
      {banner && (
        <div
          role={banner.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
            banner.type === 'error'
              ? 'border-rose-500/35 bg-rose-950/30 text-rose-200'
              : 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0 break-words">
            {banner.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            )}
            <span>{banner.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Overview Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] px-4 py-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-slate-400">Active Device Locks</div>
            <div className="mt-1 text-xl font-semibold text-white font-mono tabular-nums">
              {counts.locked}
              <span className="text-xs font-normal text-slate-500 ml-1.5">/ {counts.total}</span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
            <Lock className="w-4 h-4" />
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] px-4 py-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-slate-400">Multi-Device Blocked</div>
            <div className="mt-1 text-xl font-semibold text-amber-300 font-mono tabular-nums">
              {counts.flagged}
              <span className="text-xs font-normal text-slate-500 ml-1.5">
                ({counts.totalAttempts} {counts.totalAttempts === 1 ? 'attempt' : 'attempts'})
              </span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
            <Smartphone className="w-4 h-4" />
          </div>
        </div>

        <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] px-4 py-3.5 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-slate-400">Unlocked Teams</div>
            <div className="mt-1 text-xl font-semibold text-emerald-300 font-mono tabular-nums">
              {counts.unlocked}
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <Unlock className="w-4 h-4" />
          </div>
        </div>
      </div>

      {/* Main Resolution Table Card */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
        {/* Toolbar */}
        <div className="px-4 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search team, TID, email, tag..."
                className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-800 bg-[#090D16] text-xs text-slate-200 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="inline-flex rounded-lg border border-slate-800 bg-[#090D16] p-0.5">
              {(
                [
                  { id: 'ALL', label: `All (${counts.total})` },
                  { id: 'FLAGGED', label: `Flagged (${counts.flagged})` },
                  { id: 'LOCKED', label: `Locked (${counts.locked})` },
                  { id: 'UNLOCKED', label: `Open (${counts.unlocked})` },
                ] as { id: LockFilter; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    filter === tab.id
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadLocks(true)}
              disabled={refreshing}
              className="h-8 px-2.5 rounded-lg border border-slate-800 bg-[#090D16] hover:bg-slate-800 text-xs text-slate-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            {confirmClearAll ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => void handleClearAllLocks()}
                  className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{clearingAll ? 'Clearing...' : 'Confirm Logout All'}</span>
                </button>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={counts.locked === 0 && counts.flagged === 0}
                onClick={() => setConfirmClearAll(true)}
                className="h-8 px-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Clear All Locks</span>
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 bg-[#0B101B] text-[11px] font-medium text-slate-400">
                <th className="py-2.5 px-4">Team</th>
                <th className="py-2.5 px-3">Share Lock Status</th>
                <th className="py-2.5 px-3">Bound Device</th>
                <th className="py-2.5 px-3">Blocked Attempts</th>
                <th className="py-2.5 px-4 text-right">Resolution</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-[13px]">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                    Loading device share locks...
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                    No teams match the selected filter.
                  </td>
                </tr>
              ) : (
                pageRows.map((row) => {
                  const hasAction = row.deviceLocked || row.multiDeviceAttempts > 0;
                  const isBusy = busyTid === row.tid;
                  return (
                    <tr
                      key={row.tid}
                      className="hover:bg-slate-800/25 transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                            {row.tid}
                          </span>
                          <span className="font-medium text-white truncate">{row.team}</span>
                        </div>
                        {row.email && (
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            {row.email}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        {row.multiDeviceAttempts > 0 ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap">
                            <AlertTriangle className="w-3 h-3" />
                            Multi-Device Flagged
                          </span>
                        ) : row.deviceLocked ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 whitespace-nowrap">
                            <Lock className="w-3 h-3" />
                            Locked (1 Device)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-800/80 text-slate-400 border border-slate-700/60 whitespace-nowrap">
                            <Unlock className="w-3 h-3" />
                            Unlocked
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        {row.deviceLocked ? (
                          <div>
                            <span className="font-mono text-xs text-slate-200">
                              DEV-{row.lockedDeviceTag || 'ACTIVE'}
                            </span>
                            <div className="text-[11px] text-slate-500">
                              {formatLockTime(row.deviceLockedAt)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">—</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        {row.multiDeviceAttempts > 0 ? (
                          <div>
                            <span className="font-mono tabular-nums text-xs font-semibold text-amber-300">
                              {row.multiDeviceAttempts} blocked
                            </span>
                            <div className="text-[11px] text-slate-500">
                              Last: {formatLockTime(row.lastMultiDeviceAt)}
                            </div>
                          </div>
                        ) : (
                          <span className="font-mono tabular-nums text-xs text-slate-500">0</span>
                        )}
                      </td>

                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          disabled={!hasAction || isBusy}
                          onClick={() => void handleClearTeamLock(row)}
                          className={`h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                            hasAction
                              ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 cursor-pointer'
                              : 'bg-slate-900 text-slate-600 border border-slate-800/70 cursor-not-allowed'
                          }`}
                          title="Clear device share lock and force logout of previous device"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>{isBusy ? 'Clearing...' : 'Clear Lock & Logout'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
            <span className="font-mono tabular-nums">
              Page {safePage} of {totalPages} ({filteredRows.length} teams)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 w-7 rounded-md border border-slate-800 bg-[#090D16] flex items-center justify-center text-slate-300 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                aria-label="Previous page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 w-7 rounded-md border border-slate-800 bg-[#090D16] flex items-center justify-center text-slate-300 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                aria-label="Next page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
