import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  ShieldAlert,
  Unlock,
  X,
} from 'lucide-react';
import type { TeamEntry } from '../../types/game';
import {
  adminSetTabSwitchLimits,
  adminSetTeamBlocked,
  fetchTeamBlockStatus,
  readLocalTabSwitchLimits,
  type TabSwitchLimitsConfig,
} from '../../services/gameBackend';

interface AdminPenaltyPanelProps {
  adminKey: string;
  teams: TeamEntry[];
  tabSwitchesByTid?: Record<string, number>;
  onCatalogUpdated: () => Promise<void>;
  onTeamTabSwitchesReset?: (tid: string) => void;
}

type StatusFilter = 'ALL' | 'BLOCKED' | 'FLAGGED' | 'ACTIVE';
const PAGE_SIZE = 50;

export const AdminPenaltyPanel: React.FC<AdminPenaltyPanelProps> = ({
  adminKey,
  teams,
  tabSwitchesByTid = {},
  onCatalogUpdated,
  onTeamTabSwitchesReset,
}) => {
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [page, setPage] = useState(1);

  const [tabLimitsDraft, setTabLimitsDraft] = useState<TabSwitchLimitsConfig>(() =>
    readLocalTabSwitchLimits()
  );
  const [savedTabLimits, setSavedTabLimits] = useState<TabSwitchLimitsConfig>(() =>
    readLocalTabSwitchLimits()
  );
  const [tabLimitBusy, setTabLimitBusy] = useState(false);
  const [blockBusyTid, setBlockBusyTid] = useState<string | null>(null);

  const clampLimitVal = (raw: number | string) => {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(99, n);
  };

  const loadLimits = useCallback(async () => {
    setLoading(true);
    try {
      const metaStatus = await fetchTeamBlockStatus('');
      setSavedTabLimits(metaStatus.tabSwitchLimits);
      setTabLimitsDraft(metaStatus.tabSwitchLimits);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to load tab-switch limits.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLimits();
  }, [loadLimits]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const handleSaveTabLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const clean: TabSwitchLimitsConfig = {
      mode: tabLimitsDraft.mode === 'level' ? 'level' : 'overall',
      overall: clampLimitVal(tabLimitsDraft.overall),
      l1: clampLimitVal(tabLimitsDraft.l1),
      l2: clampLimitVal(tabLimitsDraft.l2),
      l3: clampLimitVal(tabLimitsDraft.l3),
    };
    setTabLimitBusy(true);
    try {
      const res = await adminSetTabSwitchLimits(clean, adminKey);
      setSavedTabLimits(res.tabSwitchLimits);
      setTabLimitsDraft(res.tabSwitchLimits);
      if (!res.syncedToServer && res.warning) {
        setBanner({ type: 'error', message: res.warning });
        return;
      }
      const s = res.tabSwitchLimits;
      setBanner({
        type: 'success',
        message:
          s.mode === 'level'
            ? `Level-wise limits saved (L1: ${s.l1 || 'Off'}, L2: ${s.l2 || 'Off'}, L3: ${s.l3 || 'Off'}).`
            : s.overall > 0
              ? `Overall auto-block enabled at ${s.overall} tab switch${s.overall === 1 ? '' : 'es'}.`
              : 'Auto-block set to 0 — penalty only (no auto-block on any count).',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not save tab-switch limits.',
      });
    } finally {
      setTabLimitBusy(false);
    }
  };

  const handleToggleTeamBlocked = async (team: TeamEntry, nextBlocked: boolean) => {
    setBanner(null);
    setBlockBusyTid(team.tid);
    try {
      const currentTabs = tabSwitchesByTid[team.tid.toUpperCase()] ?? 0;
      const reason = nextBlocked
        ? currentTabs > 0
          ? `Blocked by admin (${currentTabs} tab switch${currentTabs === 1 ? '' : 'es'}).`
          : 'Blocked by admin.'
        : '';
      await adminSetTeamBlocked({
        tid: team.tid,
        blocked: nextBlocked,
        reason,
        resetTabSwitches: !nextBlocked,
        adminKey,
      });
      if (!nextBlocked) {
        onTeamTabSwitchesReset?.(team.tid.toUpperCase());
      }
      await onCatalogUpdated();
      setBanner({
        type: 'success',
        message: nextBlocked
          ? `${team.team} (${team.tid}) has been blocked and signed out.`
          : `${team.team} (${team.tid}) unblocked — tab switches reset to 0.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not update team block status.',
      });
    } finally {
      setBlockBusyTid(null);
    }
  };

  const { blockedCount, flaggedCount, filteredTeams } = useMemo(() => {
    let blocked = 0;
    let flagged = 0;
    const q = search.trim().toLowerCase();
    const list: TeamEntry[] = [];

    for (const t of teams) {
      const isBlocked = Boolean(t.isBlocked);
      const tabs = tabSwitchesByTid[t.tid.toUpperCase()] ?? 0;
      if (isBlocked) blocked++;
      if (tabs > 0) flagged++;

      if (statusFilter === 'BLOCKED' && !isBlocked) continue;
      if (statusFilter === 'ACTIVE' && isBlocked) continue;
      if (statusFilter === 'FLAGGED' && tabs <= 0) continue;

      if (q) {
        const emailText = (t.email || t.emails?.[0] || '').toLowerCase();
        if (
          !t.tid.toLowerCase().includes(q) &&
          !t.team.toLowerCase().includes(q) &&
          !emailText.includes(q)
        ) {
          continue;
        }
      }
      list.push(t);
    }

    // Float blocked teams first, then highest tab-switch count, then TID
    list.sort((a, b) => {
      const ba = a.isBlocked ? 1 : 0;
      const bb = b.isBlocked ? 1 : 0;
      if (ba !== bb) return bb - ba;
      const ta = tabSwitchesByTid[a.tid.toUpperCase()] ?? 0;
      const tb = tabSwitchesByTid[b.tid.toUpperCase()] ?? 0;
      if (ta !== tb) return tb - ta;
      return a.tid.localeCompare(b.tid, undefined, { numeric: true });
    });

    return { blockedCount: blocked, flaggedCount: flagged, filteredTeams: list };
  }, [teams, tabSwitchesByTid, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredTeams.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pagedTeams = useMemo(
    () => filteredTeams.slice(startIdx, startIdx + PAGE_SIZE),
    [filteredTeams, startIdx]
  );

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            )}
            <span className="break-words">{banner.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 p-1 rounded hover:bg-white/10 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Tab-Switch Limits Configuration & Team Table */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
        <div className="flex flex-col gap-3 px-5 py-4 border-b border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400" />
              <h3 className="text-sm font-semibold text-white">
                Tab-Switch Limits &amp; Block / Unblock ({blockedCount} blocked)
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-700/80 bg-[#090D16] p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  onClick={() => setTabLimitsDraft((prev) => ({ ...prev, mode: 'overall' }))}
                  className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                    tabLimitsDraft.mode === 'overall'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Overall
                </button>
                <button
                  type="button"
                  onClick={() => setTabLimitsDraft((prev) => ({ ...prev, mode: 'level' }))}
                  className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                    tabLimitsDraft.mode === 'level'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Level-wise (1 / 2 / 3)
                </button>
              </div>
              <button
                type="button"
                disabled={loading || tabLimitBusy}
                onClick={() => void loadLimits()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                title="Refresh limits"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>

          <form
            onSubmit={handleSaveTabLimits}
            className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-[#090D16] border border-slate-800/80 px-3.5 py-3"
          >
            {tabLimitsDraft.mode === 'overall' ? (
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label
                    htmlFor="adminTabSwitchLimitOverall"
                    className="block text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-1"
                  >
                    Overall Limit
                  </label>
                  <div className="inline-flex items-center rounded-md border border-slate-700 bg-[#0E1420] overflow-hidden">
                    <button
                      type="button"
                      aria-label="Decrease overall limit"
                      onClick={() =>
                        setTabLimitsDraft((prev) => ({
                          ...prev,
                          overall: clampLimitVal(prev.overall - 1),
                        }))
                      }
                      className="w-8 h-8 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <input
                      id="adminTabSwitchLimitOverall"
                      type="text"
                      inputMode="numeric"
                      value={String(tabLimitsDraft.overall)}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                        setTabLimitsDraft((prev) => ({
                          ...prev,
                          overall: digits === '' ? 0 : clampLimitVal(digits),
                        }));
                      }}
                      className="w-12 h-8 bg-transparent text-center text-xs font-mono font-bold text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label="Increase overall limit"
                      onClick={() =>
                        setTabLimitsDraft((prev) => ({
                          ...prev,
                          overall: clampLimitVal(prev.overall + 1),
                        }))
                      }
                      className="w-8 h-8 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-400 max-w-xs">
                  <span className="font-mono text-amber-300">0</span> = penalty only (never blocks on any count). Unblocking auto-resets count to{' '}
                  <span className="font-mono text-emerald-300">0</span>.
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                {(
                  [
                    { key: 'l1', label: 'Level 1' },
                    { key: 'l2', label: 'Level 2' },
                    { key: 'l3', label: 'Level 3' },
                  ] as const
                ).map(({ key, label }) => (
                  <div key={key}>
                    <label
                      htmlFor={`adminTabLimit_${key}`}
                      className="block text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-1"
                    >
                      {label}
                    </label>
                    <div className="inline-flex items-center rounded-md border border-slate-700 bg-[#0E1420] overflow-hidden">
                      <button
                        type="button"
                        aria-label={`Decrease ${label} limit`}
                        onClick={() =>
                          setTabLimitsDraft((prev) => ({
                            ...prev,
                            [key]: clampLimitVal(prev[key] - 1),
                          }))
                        }
                        className="w-7 h-8 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white font-bold cursor-pointer"
                      >
                        −
                      </button>
                      <input
                        id={`adminTabLimit_${key}`}
                        type="text"
                        inputMode="numeric"
                        value={String(tabLimitsDraft[key])}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                          setTabLimitsDraft((prev) => ({
                            ...prev,
                            [key]: digits === '' ? 0 : clampLimitVal(digits),
                          }));
                        }}
                        className="w-10 h-8 bg-transparent text-center text-xs font-mono font-bold text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={`Increase ${label} limit`}
                        onClick={() =>
                          setTabLimitsDraft((prev) => ({
                            ...prev,
                            [key]: clampLimitVal(prev[key] + 1),
                          }))
                        }
                        className="w-7 h-8 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
                <p className="text-[11px] text-slate-400">
                  <span className="font-mono text-amber-300">0</span> = penalty only (no block).
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={tabLimitBusy}
              className="h-8 px-4 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              {tabLimitBusy ? 'Saving...' : 'Save Limits'}
            </button>
          </form>

          {/* Search & Status Filter Bar (fast lookup across 300+ teams) */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search TID, team, or login..."
                className="w-full h-9 bg-[#090D16] border border-slate-800 rounded-lg pl-9 pr-8 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-[#090D16] border border-slate-800 text-[11px] font-medium">
              {(
                [
                  { id: 'ALL', label: `All (${teams.length})` },
                  { id: 'BLOCKED', label: `Blocked (${blockedCount})` },
                  { id: 'FLAGGED', label: `Flagged (${flaggedCount})` },
                  { id: 'ACTIVE', label: `Active (${teams.length - blockedCount})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStatusFilter(item.id)}
                  className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === item.id
                      ? item.id === 'BLOCKED'
                        ? 'bg-rose-600 text-white'
                        : 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredTeams.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              {teams.length === 0 ? 'No teams loaded.' : 'No teams match this filter.'}
            </div>
          ) : (
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                  <th className="py-2.5 px-5">Team</th>
                  <th className="py-2.5 px-4">Login ID</th>
                  <th className="py-2.5 px-4 w-32 text-center">Tab Switches</th>
                  <th className="py-2.5 px-4 w-32">Status</th>
                  <th className="py-2.5 px-5 text-right w-48">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {pagedTeams.map((t) => {
                  const tabs = tabSwitchesByTid[t.tid.toUpperCase()] ?? 0;
                  const isBlocked = Boolean(t.isBlocked);
                  const isBusyRow = blockBusyTid === t.tid;
                  const displayLimit =
                    savedTabLimits.mode === 'overall' ? savedTabLimits.overall : 0;
                  const overLimit = displayLimit > 0 && tabs >= displayLimit;
                  return (
                    <tr
                      key={t.tid}
                      className={`transition-colors ${
                        isBlocked ? 'bg-rose-950/20 hover:bg-rose-950/30' : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <td className="py-2.5 px-5 font-semibold text-white">
                        <span className="font-mono text-slate-400 mr-1.5">{t.tid}</span>
                        <span>{t.team}</span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-300 text-[11px]">
                        {t.email || t.emails?.[0] || '—'}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        <span
                          className={`inline-flex items-center justify-center min-w-[2.2rem] px-2 py-0.5 rounded font-mono font-bold text-[11px] border ${
                            overLimit || tabs >= 3
                              ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                              : tabs > 0
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : 'bg-slate-800/60 text-slate-400 border-slate-700/60'
                          }`}
                        >
                          {displayLimit > 0 ? `${tabs}/${displayLimit}` : tabs}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        {isBlocked ? (
                          <span
                            title={t.blockedReason || 'Blocked'}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400"
                          >
                            <Ban className="w-3 h-3" />
                            <span>Blocked</span>
                          </span>
                        ) : (
                          <span className="text-[11px] font-medium text-emerald-400">Active</span>
                        )}
                      </td>
                      <td className="py-2.5 px-5 text-right">
                        {isBlocked ? (
                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() => void handleToggleTeamBlocked(t, false)}
                            className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Unlock className="w-3 h-3" />
                            <span>{isBusyRow ? '...' : 'Unblock (Reset 0)'}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() => void handleToggleTeamBlocked(t, true)}
                            className="px-3 py-1.5 rounded-md bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/40 disabled:opacity-50 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                          >
                            <Ban className="w-3 h-3" />
                            <span>{isBusyRow ? '...' : 'Block'}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-800/80 flex items-center justify-between gap-3 text-xs text-slate-400">
            <span className="font-mono tabular-nums">
              Showing {startIdx + 1}–{Math.min(startIdx + PAGE_SIZE, filteredTeams.length)} of{' '}
              {filteredTeams.length}
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-md border border-slate-800 bg-[#090D16] hover:bg-slate-800 disabled:opacity-40 text-slate-200 cursor-pointer"
                aria-label="Previous page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-mono tabular-nums text-slate-300">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-md border border-slate-800 bg-[#090D16] hover:bg-slate-800 disabled:opacity-40 text-slate-200 cursor-pointer"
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
