import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  LogOut,
  Minus,
  Plus,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Smartphone,
  Unlock,
  X,
} from 'lucide-react';
import type { GlobalTimerConfig, TeamEntry } from '../../types/game';
import {
  adminAdjustTeamTimer,
  adminClearAllDeviceLocks,
  adminClearTeamDeviceLock,
  adminListDeviceLocks,
  adminSetGlobalTimer,
  adminSetTabSwitchLimits,
  adminSetTeamBlocked,
  adminUnblockAllTeams,
  computeGlobalTimerRemainingMs,
  fetchTeamBlockStatus,
  readLocalGlobalTimerConfig,
  readLocalTabSwitchLimits,
  readLocalTeamTimerOffset,
  resolveTabSwitchLimitForLevel,
  subscribeAllTeamTimerOffsetUpdates,
  subscribeGlobalTimerUpdates,
  type AdminTeamProgressRow,
  type TabSwitchLimitsConfig,
  type TeamDeviceLockRow,
} from '../../services/gameBackend';

export type ControlFilter =
  | 'ALL'
  | 'NEEDS_ACTION'
  | 'BLOCKED'
  | 'DEVICE_FLAG'
  | 'DEVICE_LOCKED'
  | 'RUNNING'
  | 'ADJUSTED';

interface AdminTeamControlsPanelProps {
  adminKey: string;
  teams?: TeamEntry[];
  teamProgressRows?: AdminTeamProgressRow[];
  tabSwitchesByTid?: Record<string, number>;
  initialSearchTid?: string;
  initialFilter?: ControlFilter;
  onClearInitialFocus?: () => void;
  onCatalogUpdated: () => Promise<void>;
  onRefreshProgress?: () => Promise<void>;
  onDeviceLocksSynced?: (rows: TeamDeviceLockRow[]) => void;
  onTeamTabSwitchesReset?: (tid: string) => void;
  onAllTeamsUnblocked?: (unblockedTids: string[]) => void;
  onTeamTimerUpdated?: (upd: {
    tid: string;
    team?: string;
    timerStartedAt: number | null;
    timerOffsetSeconds: number;
    timerSession?: number;
  }) => void;
  onGlobalTimerReset?: (nextCfg: GlobalTimerConfig) => void;
}

const PAGE_SIZE = 50;
const PRESET_MINUTES = [10, 15, 30, 45, 60, 90] as const;

function formatTimerClock(totalSeconds: number, enabled: boolean): string {
  if (!enabled) return '00:00:00';
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatOffsetLabel(offsetSeconds: number): string {
  const sec = Math.trunc(Number(offsetSeconds || 0));
  if (!sec) return '0m';
  const mins = sec / 60;
  const sign = sec > 0 ? '+' : '';
  return Number.isInteger(mins) ? `${sign}${mins}m` : `${sign}${mins.toFixed(1)}m`;
}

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

export const AdminTeamControlsPanel: React.FC<AdminTeamControlsPanelProps> = ({
  adminKey,
  teams = [],
  teamProgressRows = [],
  tabSwitchesByTid = {},
  initialSearchTid = '',
  initialFilter,
  onClearInitialFocus,
  onCatalogUpdated,
  onRefreshProgress,
  onDeviceLocksSynced,
  onTeamTabSwitchesReset,
  onAllTeamsUnblocked,
  onTeamTimerUpdated,
  onGlobalTimerReset,
}) => {
  const [banner, setBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  // Global timer state
  const [timerConfig, setTimerConfig] = useState<GlobalTimerConfig>(() =>
    readLocalGlobalTimerConfig()
  );
  const [minutesInput, setMinutesInput] = useState<string>(() => {
    const initial = readLocalGlobalTimerConfig();
    const mins = Math.round(initial.durationSeconds / 60);
    return String(mins > 0 ? mins : 30);
  });
  const [adjustMinutesInput, setAdjustMinutesInput] = useState<string>('5');
  const [timerBusy, setTimerBusy] = useState(false);

  // Tab-switch limit rules
  const [tabLimitsDraft, setTabLimitsDraft] = useState<TabSwitchLimitsConfig>(() =>
    readLocalTabSwitchLimits()
  );
  const [savedTabLimits, setSavedTabLimits] = useState<TabSwitchLimitsConfig>(() =>
    readLocalTabSwitchLimits()
  );
  const [tabLimitBusy, setTabLimitBusy] = useState(false);

  // Device locks & bulk unblock live snapshot
  const [lockRows, setLockRows] = useState<TeamDeviceLockRow[]>([]);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [refreshingLocks, setRefreshingLocks] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAllLocks, setClearingAllLocks] = useState(false);
  const [confirmUnblockAll, setConfirmUnblockAll] = useState(false);
  const [unblockingAllTeams, setUnblockingAllTeams] = useState(false);

  // Per-team table controls
  const [teamSearch, setTeamSearch] = useState<string>(() => initialSearchTid || '');
  const [teamFilter, setTeamFilter] = useState<ControlFilter>(() => initialFilter || 'ALL');
  const [teamPage, setTeamPage] = useState(1);
  const [rowCustomMinutes, setRowCustomMinutes] = useState<Record<string, string>>({});
  const [timeBusyTid, setTimeBusyTid] = useState<string | null>(null);
  const [blockBusyTid, setBlockBusyTid] = useState<string | null>(null);
  const [lockBusyTid, setLockBusyTid] = useState<string | null>(null);
  const [localTeamOverrides, setLocalTeamOverrides] = useState<
    Record<string, { timerStartedAt?: number | null; timerOffsetSeconds: number; timerSession?: number }>
  >({});
  const [clockTickMs, setClockTickMs] = useState<number>(() => Date.now());
  const serverClockOffsetRef = useRef<number>(0);

  useEffect(() => {
    if (initialSearchTid && initialSearchTid.trim()) {
      setTeamSearch(initialSearchTid.trim().toUpperCase());
      setTeamFilter('ALL');
      setTeamPage(1);
    }
  }, [initialSearchTid]);

  useEffect(() => {
    if (initialFilter) {
      setTeamFilter(initialFilter);
      setTeamPage(1);
    }
  }, [initialFilter]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setClockTickMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, []);

  const syncTimerFromConfig = useCallback((cfg: GlobalTimerConfig) => {
    setTimerConfig(cfg);
    if (cfg.enabled && cfg.durationSeconds > 0) {
      const mins = Math.max(1, Math.round(cfg.durationSeconds / 60));
      setMinutesInput(String(mins));
    }
  }, []);

  const loadAllControlState = useCallback(
    async (silent = false) => {
      if (silent) setRefreshingLocks(true);
      else setLoadingStatus(true);
      try {
        const [metaRes, locksRes] = await Promise.all([
          fetchTeamBlockStatus(''),
          adminListDeviceLocks(adminKey),
        ]);
        if (metaRes.serverNowMs && metaRes.serverNowMs > 0) {
          serverClockOffsetRef.current = metaRes.serverNowMs - Date.now();
        }
        syncTimerFromConfig(metaRes.globalTimer);
        setSavedTabLimits(metaRes.tabSwitchLimits);
        setTabLimitsDraft(metaRes.tabSwitchLimits);
        setLockRows(locksRes);
        onDeviceLocksSynced?.(locksRes);
      } catch (err) {
        if (!silent) {
          setBanner({
            type: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'Unable to load timer, block, and device lock status.',
          });
        }
      } finally {
        setLoadingStatus(false);
        setRefreshingLocks(false);
      }
    },
    [adminKey, onDeviceLocksSynced, syncTimerFromConfig]
  );

  useEffect(() => {
    void loadAllControlState(false);

    const unsubGlobal = subscribeGlobalTimerUpdates(
      (next) => {
        syncTimerFromConfig(next);
      },
      { enableRealtime: true }
    );

    const unsubTeamOffsets = subscribeAllTeamTimerOffsetUpdates(({ tid, offsetSeconds }) => {
      const cleanTid = String(tid || '').trim().toUpperCase();
      if (!cleanTid) return;
      setLocalTeamOverrides((prev) => {
        const existing = prev[cleanTid];
        return {
          ...prev,
          [cleanTid]: {
            ...(existing?.timerStartedAt !== undefined
              ? { timerStartedAt: existing.timerStartedAt }
              : {}),
            ...(existing?.timerSession !== undefined
              ? { timerSession: existing.timerSession }
              : {}),
            timerOffsetSeconds: offsetSeconds,
          },
        };
      });
    });

    const pollId = window.setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void adminListDeviceLocks(adminKey)
          .then((fetched) => {
            setLockRows(fetched);
            onDeviceLocksSynced?.(fetched);
          })
          .catch(() => {});
      }
    }, 15_000);

    return () => {
      unsubGlobal();
      unsubTeamOffsets();
      window.clearInterval(pollId);
    };
  }, [adminKey, loadAllControlState, onDeviceLocksSynced, syncTimerFromConfig]);

  useEffect(() => {
    setTeamPage(1);
  }, [teamSearch, teamFilter]);

  useEffect(() => {
    if (teamProgressRows.length === 0) {
      setLocalTeamOverrides({});
      setConfirmClearAll(false);
      setConfirmUnblockAll(false);
    }
  }, [teamProgressRows.length]);

  const clampLimitVal = (raw: number | string) => {
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(99, n);
  };

  // --- Global Timer Mutations ---
  const applyTimerMutation = async (
    params: { mode: 'set' | 'adjust' | 'reset' | 'disable'; minutes?: number },
    successLabel: string
  ) => {
    setBanner(null);
    setTimerBusy(true);
    const wasEnabled = timerConfig.enabled;
    const prevSession = Math.max(0, Math.floor(Number(timerConfig.session ?? 0) || 0));
    try {
      const res = await adminSetGlobalTimer(params, adminKey);
      syncTimerFromConfig(res.globalTimer);
      const nextSession = Math.max(0, Math.floor(Number(res.globalTimer.session ?? 0) || 0));
      const sessionResetTriggered =
        params.mode === 'reset' ||
        (params.mode === 'set' && !wasEnabled) ||
        (nextSession >= 2 && nextSession > prevSession);
      if (sessionResetTriggered) {
        setLocalTeamOverrides({});
        onGlobalTimerReset?.(res.globalTimer);
      } else if (params.mode === 'adjust' && (params.minutes || 0) > 0) {
        setLocalTeamOverrides({});
      }
      if (!res.syncedToServer && res.warning) {
        setBanner({ type: 'warning', message: res.warning });
        return;
      }
      if (
        params.mode === 'reset' ||
        params.mode === 'set' ||
        params.mode === 'disable' ||
        (params.mode === 'adjust' && (params.minutes || 0) > 0)
      ) {
        void onCatalogUpdated().catch(() => {});
        void onRefreshProgress?.().catch(() => {});
      }
      const revivedNote =
        params.mode === 'adjust' && (params.minutes || 0) > 0 && res.revivedTeams && res.revivedTeams > 0
          ? ` (${res.revivedTeams} expired team${res.revivedTeams === 1 ? '' : 's'} unblocked with ${params.minutes}m)`
          : '';
      setBanner({ type: 'success', message: `${successLabel}${revivedNote}` });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not update global timer.',
      });
    } finally {
      setTimerBusy(false);
    }
  };

  const handleSetTimerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Math.max(0, Math.min(1440, Math.floor(Number(minutesInput) || 0)));
    if (mins <= 0) {
      await applyTimerMutation(
        { mode: 'disable', minutes: 0 },
        'Global countdown timer turned off (0 min).'
      );
      return;
    }
    const label = timerConfig.enabled
      ? `Global timer updated mid-game to ${mins} minute${mins === 1 ? '' : 's'} (${formatTimerClock(mins * 60, true)}). Running teams keep their elapsed time.`
      : `Global timer set to ${mins} minute${mins === 1 ? '' : 's'} (${formatTimerClock(mins * 60, true)}).`;
    await applyTimerMutation({ mode: 'set', minutes: mins }, label);
  };

  const handleResetAllTimers = async () => {
    const trimmed = minutesInput.trim();
    const parsedMins =
      trimmed === '' ? 0 : Math.max(0, Math.min(1440, Math.floor(Number(trimmed) || 0)));
    const fallbackMins =
      timerConfig.durationSeconds > 0
        ? Math.max(1, Math.round(timerConfig.durationSeconds / 60))
        : 0;
    const effectiveMins = trimmed === '' ? fallbackMins : parsedMins;
    if (effectiveMins <= 0) {
      setBanner({
        type: 'error',
        message: 'Enter a duration in minutes before resetting the timer.',
      });
      return;
    }
    await applyTimerMutation(
      { mode: 'reset', minutes: effectiveMins },
      `All team timers reset to ${effectiveMins} minute${effectiveMins === 1 ? '' : 's'} (${formatTimerClock(effectiveMins * 60, true)}). All expired teams are unblocked and ready to start again.`
    );
  };

  const handleDisableTimer = async () => {
    await applyTimerMutation({ mode: 'disable', minutes: 0 }, 'Global timer turned off.');
  };

  const handleCustomGlobalAdjust = async (direction: 1 | -1) => {
    const raw = Math.max(0, Math.min(1440, Math.floor(Number(adjustMinutesInput) || 0)));
    if (!Number.isFinite(raw) || raw <= 0) {
      setBanner({ type: 'error', message: 'Enter at least 1 minute to adjust the runtime timer.' });
      return;
    }
    const delta = direction * raw;
    const sign = delta > 0 ? `+${delta}` : `${delta}`;
    await applyTimerMutation(
      { mode: 'adjust', minutes: delta },
      `Global timer adjusted by ${sign} minute${Math.abs(delta) === 1 ? '' : 's'}.`
    );
  };

  // --- Tab-Switch Limit Mutations ---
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
        setBanner({ type: 'warning', message: res.warning });
        return;
      }
      const s = res.tabSwitchLimits;
      setBanner({
        type: 'success',
        message:
          s.mode === 'level'
            ? `Level-wise limits saved (L1: ${s.l1 || 'Off'}, L2: ${s.l2 || 'Off'}, L3: ${s.l3 || 'Off'}).`
            : s.overall > 0
              ? `Auto-block set to ${s.overall} tab switch${s.overall === 1 ? '' : 'es'}.`
              : 'Auto-block turned off (tab switches deduct points without blocking).',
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

  // --- Clear All Device Locks ---
  const handleClearAllLocks = async () => {
    setBanner(null);
    setClearingAllLocks(true);
    try {
      const res = await adminClearAllDeviceLocks(adminKey);
      const nextRows = lockRows.map((item) => ({
        ...item,
        deviceLocked: false,
        lockedDeviceTag: '',
        deviceLockedAt: null,
        multiDeviceAttempts: 0,
        lastMultiDeviceAt: null,
      }));
      setLockRows(nextRows);
      onDeviceLocksSynced?.(nextRows);
      setConfirmClearAll(false);
      void onCatalogUpdated().catch(() => {});
      setBanner({
        type: 'success',
        message: `Cleared ${res.clearedCount} team device lock${res.clearedCount === 1 ? '' : 's'} and signed out previous sessions.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not clear all device locks.',
      });
    } finally {
      setClearingAllLocks(false);
    }
  };

  // --- Bulk Unblock All Teams ---
  const handleUnblockAllTeams = async () => {
    setBanner(null);
    setUnblockingAllTeams(true);
    try {
      const res = await adminUnblockAllTeams(adminKey);
      setConfirmUnblockAll(false);
      onAllTeamsUnblocked?.(res.unblockedTids);
      setLockRows((prev) => prev.map((item) => ({ ...item, isBlocked: false })));
      void onCatalogUpdated().catch(() => {});
      void onRefreshProgress?.().catch(() => {});
      setBanner({
        type: 'success',
        message:
          res.unblockedCount > 0
            ? `Unblocked ${res.unblockedCount} team${res.unblockedCount === 1 ? '' : 's'} and reset their tab switches to 0.`
            : 'No blocked teams to unblock.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not unblock all teams.',
      });
    } finally {
      setUnblockingAllTeams(false);
    }
  };

  // --- Per-Team Timer, Block & Device Lock Mutations ---
  const handleTeamTimerAdjust = async (
    tid: string,
    teamLabel: string,
    mode: 'adjust' | 'reset' | 'restart',
    minutes = 0
  ) => {
    const cleanTid = String(tid || '').trim().toUpperCase();
    if (!cleanTid) return;
    setBanner(null);
    setTimeBusyTid(cleanTid);
    try {
      const res = await adminAdjustTeamTimer(
        {
          tid: cleanTid,
          mode,
          minutes: mode === 'reset' || mode === 'restart' ? 0 : minutes,
        },
        adminKey
      );
      if (res.serverNowMs && res.serverNowMs > 0) {
        serverClockOffsetRef.current = res.serverNowMs - Date.now();
      }
      setLocalTeamOverrides((prev) => ({
        ...prev,
        [cleanTid]: {
          timerStartedAt: res.timerStartedAt,
          timerOffsetSeconds: res.timerOffsetSeconds,
          ...(res.timerSession !== undefined ? { timerSession: res.timerSession } : {}),
        },
      }));
      onTeamTimerUpdated?.({
        tid: cleanTid,
        team: res.team || teamLabel,
        timerStartedAt: res.timerStartedAt,
        timerOffsetSeconds: res.timerOffsetSeconds,
        ...(res.timerSession !== undefined ? { timerSession: res.timerSession } : {}),
      });
      const sign = minutes > 0 ? `+${minutes}` : `${minutes}`;
      setBanner({
        type: 'success',
        message:
          mode === 'restart'
            ? `Reset ${teamLabel} (${cleanTid}) countdown back to full duration (Ready).`
            : mode === 'reset'
              ? `Reset ${teamLabel} (${cleanTid}) time offset back to 0m.`
              : `Updated ${teamLabel} (${cleanTid}) timer by ${sign} min (offset: ${formatOffsetLabel(res.timerOffsetSeconds)}).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Could not adjust timer for ${cleanTid}.`,
      });
    } finally {
      setTimeBusyTid(null);
    }
  };

  const handleTeamCustomAdjust = async (tid: string, teamLabel: string, direction: 1 | -1) => {
    const cleanTid = String(tid || '').trim().toUpperCase();
    const rawStr = rowCustomMinutes[cleanTid] ?? '5';
    const mins = Math.max(0, Math.min(1440, Math.floor(Number(rawStr) || 0)));
    if (!Number.isFinite(mins) || mins <= 0) {
      setBanner({ type: 'error', message: `Enter at least 1 minute for ${cleanTid}.` });
      return;
    }
    await handleTeamTimerAdjust(cleanTid, teamLabel, 'adjust', direction * mins);
  };

  const handleToggleTeamBlocked = async (row: {
    tid: string;
    team: string;
    isBlocked: boolean;
    tabSwitches: number;
  }) => {
    const nextBlocked = !row.isBlocked;
    setBanner(null);
    setBlockBusyTid(row.tid);
    try {
      const reason = nextBlocked
        ? row.tabSwitches > 0
          ? `Blocked by admin (${row.tabSwitches} tab switch${row.tabSwitches === 1 ? '' : 'es'}).`
          : 'Blocked by admin.'
        : '';
      await adminSetTeamBlocked({
        tid: row.tid,
        blocked: nextBlocked,
        reason,
        resetTabSwitches: !nextBlocked,
        adminKey,
      });
      if (!nextBlocked) {
        onTeamTabSwitchesReset?.(row.tid);
      }
      await onCatalogUpdated();
      setBanner({
        type: 'success',
        message: nextBlocked
          ? `${row.team} (${row.tid}) blocked & signed out. Their timer continues running.`
          : `${row.team} (${row.tid}) unblocked & tab switches reset to 0. Adjust minutes on their row if needed.`,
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

  const handleClearTeamLock = async (row: { tid: string; team: string }) => {
    setBanner(null);
    setLockBusyTid(row.tid);
    try {
      const res = await adminClearTeamDeviceLock(row.tid, adminKey);
      const nextRows = lockRows.map((item) =>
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
      setLockRows(nextRows);
      onDeviceLocksSynced?.(nextRows);
      void onCatalogUpdated().catch(() => {});
      setBanner({
        type: 'success',
        message: `Cleared device lock for ${res.team} (${res.tid}) and logged out the previous device. Adjust minutes on their row if needed.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not clear device lock.',
      });
    } finally {
      setLockBusyTid(null);
    }
  };

  // --- Merge Teams + Progress + Device Locks by TID ---
  const progressByTid = useMemo(() => {
    const map = new Map<string, AdminTeamProgressRow>();
    for (const row of teamProgressRows) {
      const key = String(row.tid || '').trim().toUpperCase();
      if (!key) continue;
      const existing = map.get(key);
      if (!existing || row.epoch >= existing.epoch) {
        map.set(key, row);
      }
    }
    return map;
  }, [teamProgressRows]);

  const lockByTid = useMemo(() => {
    const map = new Map<string, TeamDeviceLockRow>();
    for (const r of lockRows) {
      const key = String(r.tid || '').trim().toUpperCase();
      if (key) map.set(key, r);
    }
    return map;
  }, [lockRows]);

  const syncedNowMs = clockTickMs + serverClockOffsetRef.current;

  const unifiedRows = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      tid: string;
      team: string;
      email: string;
      mission: string;
      isBlocked: boolean;
      blockedReason: string;
      tabSwitches: number;
      deviceLocked: boolean;
      lockedDeviceTag: string;
      deviceLockedAt: string | null;
      multiDeviceAttempts: number;
      lastMultiDeviceAt: string | null;
      timerStartedAt: number | null;
      timerOffsetSeconds: number;
      remainingMs: number | null;
      isRunning: boolean;
      isExpired: boolean;
      needsAction: boolean;
    }> = [];

    const buildRow = (
      cleanTid: string,
      baseTeamName: string,
      baseEmail: string,
      catalogTeam?: TeamEntry
    ) => {
      if (!cleanTid || seen.has(cleanTid)) return;
      seen.add(cleanTid);

      const prog = progressByTid.get(cleanTid);
      const lock = lockByTid.get(cleanTid);
      const override = localTeamOverrides[cleanTid];
      const activeGlobalSession = Math.max(0, Math.floor(Number(timerConfig.session ?? 0) || 0));
      const rowTimerSession = Math.max(
        0,
        Math.floor(Number(override?.timerSession ?? prog?.timerSession ?? 0) || 0)
      );
      const isRowSessionStale = Boolean(
        prog && activeGlobalSession >= 2 && rowTimerSession < activeGlobalSession
      );

      const timerStartedAt =
        override && override.timerStartedAt !== undefined
          ? override.timerStartedAt
          : isRowSessionStale
            ? null
            : prog?.timerStartedAt ?? null;
      const fallbackLocalOffset =
        prog && !isRowSessionStale ? readLocalTeamTimerOffset(cleanTid, prog.epoch || 1) : 0;
      const timerOffsetSeconds =
        override !== undefined
          ? override.timerOffsetSeconds
          : isRowSessionStale
            ? 0
            : prog
              ? prog.timerOffsetSeconds
              : fallbackLocalOffset;

      const remainingMs = computeGlobalTimerRemainingMs(
        timerConfig,
        timerStartedAt,
        syncedNowMs,
        timerOffsetSeconds
      );
      const isRunning = Boolean(
        timerConfig.enabled &&
          timerStartedAt !== null &&
          timerStartedAt > 0 &&
          remainingMs !== null &&
          remainingMs > 0
      );
      const isExpired = Boolean(
        timerConfig.enabled &&
          timerStartedAt !== null &&
          timerStartedAt > 0 &&
          remainingMs !== null &&
          remainingMs <= 0
      );

      const isBlocked = Boolean(lock ? lock.isBlocked : catalogTeam?.isBlocked);
      const deviceLocked = Boolean(lock ? lock.deviceLocked : catalogTeam?.deviceLocked);
      const lockedDeviceTag = String(
        lock ? lock.lockedDeviceTag : catalogTeam?.lockedDeviceTag || ''
      )
        .trim()
        .toUpperCase();
      const deviceLockedAt = lock ? lock.deviceLockedAt : catalogTeam?.deviceLockedAt || null;
      const multiDeviceAttempts = Math.max(
        0,
        Number(lock ? lock.multiDeviceAttempts : catalogTeam?.multiDeviceAttempts || 0)
      );
      const lastMultiDeviceAt = lock
        ? lock.lastMultiDeviceAt
        : catalogTeam?.lastMultiDeviceAt || null;
      const tabSwitches = tabSwitchesByTid[cleanTid] ?? 0;

      list.push({
        tid: cleanTid,
        team: baseTeamName || cleanTid,
        email: baseEmail,
        mission: String(prog?.mission || '').trim(),
        isBlocked,
        blockedReason: String(catalogTeam?.blockedReason || ''),
        tabSwitches,
        deviceLocked,
        lockedDeviceTag,
        deviceLockedAt,
        multiDeviceAttempts,
        lastMultiDeviceAt,
        timerStartedAt,
        timerOffsetSeconds,
        remainingMs,
        isRunning,
        isExpired,
        needsAction: isBlocked || multiDeviceAttempts > 0,
      });
    };

    for (const t of teams) {
      const cleanTid = String(t.tid || '').trim().toUpperCase();
      buildRow(
        cleanTid,
        String(t.team || cleanTid).trim(),
        String(t.email || t.emails?.[0] || '').trim(),
        t
      );
    }

    for (const lock of lockRows) {
      const cleanTid = String(lock.tid || '').trim().toUpperCase();
      buildRow(cleanTid, lock.team, lock.email);
    }

    for (const [cleanTid, prog] of progressByTid.entries()) {
      buildRow(
        cleanTid,
        String(prog.teamName || cleanTid).trim(),
        String(prog.email || '').trim()
      );
    }

    return list;
  }, [
    teams,
    lockRows,
    progressByTid,
    lockByTid,
    localTeamOverrides,
    timerConfig,
    syncedNowMs,
    tabSwitchesByTid,
  ]);

  const { counts, filteredRows } = useMemo(() => {
    let needsAction = 0;
    let blocked = 0;
    let deviceFlagged = 0;
    let deviceLocked = 0;
    let totalAttempts = 0;
    let running = 0;
    let adjusted = 0;

    const q = teamSearch.trim().toLowerCase();

    for (const r of unifiedRows) {
      if (r.needsAction) needsAction += 1;
      if (r.isBlocked) blocked += 1;
      if (r.multiDeviceAttempts > 0) {
        deviceFlagged += 1;
        totalAttempts += r.multiDeviceAttempts;
      }
      if (r.deviceLocked) deviceLocked += 1;
      if (r.isRunning) running += 1;
      if (r.timerOffsetSeconds !== 0) adjusted += 1;
    }

    const filtered = unifiedRows
      .filter((r) => {
        if (teamFilter === 'NEEDS_ACTION' && !r.needsAction) return false;
        if (teamFilter === 'BLOCKED' && !r.isBlocked) return false;
        if (teamFilter === 'DEVICE_FLAG' && r.multiDeviceAttempts <= 0) return false;
        if (teamFilter === 'DEVICE_LOCKED' && !r.deviceLocked) {
          return false;
        }
        if (teamFilter === 'RUNNING' && !r.isRunning) return false;
        if (teamFilter === 'ADJUSTED' && r.timerOffsetSeconds === 0) return false;

        if (!q) return true;
        return (
          r.tid.toLowerCase().includes(q) ||
          r.team.toLowerCase().includes(q) ||
          r.email.toLowerCase().includes(q) ||
          r.lockedDeviceTag.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aScore =
          (a.isBlocked ? 16 : 0) +
          (a.multiDeviceAttempts > 0 ? 8 : 0) +
          (a.isRunning ? 4 : 0) +
          (a.timerOffsetSeconds !== 0 ? 2 : 0) +
          (a.tabSwitches > 0 ? 1 : 0);
        const bScore =
          (b.isBlocked ? 16 : 0) +
          (b.multiDeviceAttempts > 0 ? 8 : 0) +
          (b.isRunning ? 4 : 0) +
          (b.timerOffsetSeconds !== 0 ? 2 : 0) +
          (b.tabSwitches > 0 ? 1 : 0);
        if (aScore !== bScore) return bScore - aScore;
        return a.tid.localeCompare(b.tid, undefined, { numeric: true });
      });

    return {
      counts: {
        all: unifiedRows.length,
        needsAction,
        blocked,
        deviceFlagged,
        deviceLocked,
        totalAttempts,
        running,
        adjusted,
      },
      filteredRows: filtered,
    };
  }, [unifiedRows, teamFilter, teamSearch]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, teamPage), totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pagedRows = useMemo(
    () => filteredRows.slice(startIdx, startIdx + PAGE_SIZE),
    [filteredRows, startIdx]
  );

  const isExpiredDuration = timerConfig.enabled && timerConfig.durationSeconds <= 0;
  const totalMinutes = Math.round((timerConfig.durationSeconds / 60) * 10) / 10;
  const displayLimit = savedTabLimits.mode === 'overall' ? savedTabLimits.overall : 0;

  return (
    <div className="space-y-5">
      {banner && (
        <div
          role={banner.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : banner.type === 'warning'
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 ${
                  banner.type === 'warning' ? 'text-amber-400' : 'text-rose-400'
                }`}
              />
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

      {/* Unified Overview Strip */}
      <section
        aria-label="Timer and security summary"
        className="rounded-xl border border-slate-800/80 bg-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-px overflow-hidden"
      >
        <div className="bg-[#0E1420] p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-400">Countdown Timer</div>
            <div
              className={`mt-1 font-mono text-lg sm:text-xl font-bold tracking-wider tabular-nums ${
                !timerConfig.enabled
                  ? 'text-slate-400'
                  : isExpiredDuration
                    ? 'text-rose-400'
                    : 'text-emerald-400'
              }`}
            >
              {formatTimerClock(timerConfig.durationSeconds, timerConfig.enabled)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
              {timerConfig.enabled
                ? isExpiredDuration
                  ? 'Expired'
                  : `${totalMinutes} min · ${counts.running} active`
                : 'Timer Off'}
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
            <Clock className="w-4 h-4" />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setTeamFilter((prev) => (prev === 'BLOCKED' ? 'ALL' : 'BLOCKED'))}
          className="bg-[#0E1420] hover:bg-slate-800/40 transition-colors p-4 flex items-center justify-between gap-3 text-left cursor-pointer"
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-400">Blocked Teams</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                counts.blocked > 0 ? 'text-rose-400' : 'text-white'
              }`}
            >
              {counts.blocked}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {counts.blocked > 0 ? 'Click to filter' : 'All active'}
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400 shrink-0">
            <Ban className="w-4 h-4" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setTeamFilter((prev) => (prev === 'DEVICE_FLAG' ? 'ALL' : 'DEVICE_FLAG'))}
          className="bg-[#0E1420] hover:bg-slate-800/40 transition-colors p-4 flex items-center justify-between gap-3 text-left cursor-pointer"
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-400">Multi-Device Flags</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                counts.deviceFlagged > 0 ? 'text-amber-300' : 'text-white'
              }`}
            >
              {counts.deviceFlagged}
              {counts.totalAttempts > 0 && (
                <span className="text-xs font-normal text-slate-500 ml-1.5">
                  ({counts.totalAttempts} blocked)
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {counts.deviceFlagged > 0 ? 'Click to filter' : 'No conflicts'}
            </div>
          </div>
          <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
            <Smartphone className="w-4 h-4" />
          </div>
        </button>

        <div className="bg-[#0E1420] p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-400">Device Locks</div>
            <div className="mt-1 text-xl font-semibold text-white font-mono tabular-nums">
              {counts.deviceLocked}
              <span className="text-xs font-normal text-slate-500 ml-1.5">/ {counts.all}</span>
            </div>
            <button
              type="button"
              disabled={loadingStatus || refreshingLocks}
              onClick={() => void loadAllControlState(true)}
              className="mt-0.5 text-[11px] text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3 h-3 ${loadingStatus || refreshingLocks ? 'animate-spin' : ''}`}
              />
              <span>Refresh status</span>
            </button>
          </div>
          <div className="w-9 h-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
            <Lock className="w-4 h-4" />
          </div>
        </div>
      </section>

      {/* Event-Wide Rules: Countdown Settings + Auto-Block & Device Lock Rules */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Card 1: Global Timer Controls */}
        <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Countdown Timer (All Teams)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Set Timer updates duration mid-game without resetting running teams; Reset Time restarts everyone back to full time.
              </p>
            </div>
            <span className="font-mono text-xs font-semibold px-2.5 py-1 rounded-md border border-slate-800 bg-[#090D16] text-emerald-300 tabular-nums shrink-0">
              {formatTimerClock(timerConfig.durationSeconds, timerConfig.enabled)}
            </span>
          </div>

          <form onSubmit={(e) => void handleSetTimerSubmit(e)} className="space-y-3">
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="w-32">
                <label
                  htmlFor="adminTimerMinutesInput"
                  className="block text-[11px] font-medium text-slate-300 mb-1"
                >
                  Duration (min)
                </label>
                <input
                  id="adminTimerMinutesInput"
                  type="number"
                  min={0}
                  max={1440}
                  step={1}
                  value={minutesInput}
                  onChange={(e) => setMinutesInput(e.target.value)}
                  disabled={timerBusy}
                  className="w-full h-9 rounded-lg border border-slate-700 bg-[#090D16] px-3 text-xs font-mono font-semibold text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={timerBusy}
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>{timerBusy ? 'Saving...' : 'Set Timer'}</span>
              </button>

              <button
                type="button"
                disabled={
                  timerBusy ||
                  (!timerConfig.enabled &&
                    timerConfig.durationSeconds <= 0 &&
                    Math.floor(Number(minutesInput) || 0) <= 0)
                }
                onClick={() => void handleResetAllTimers()}
                title="Reset every team timer back to the Duration (min) above and unblock expired users"
                className="h-9 px-3.5 rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-45 text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5 text-amber-300" />
                <span>Reset Time</span>
              </button>

              <button
                type="button"
                disabled={timerBusy || !timerConfig.enabled}
                onClick={() => void handleDisableTimer()}
                className="h-9 px-3 rounded-lg border border-slate-700 bg-[#090D16] hover:bg-slate-800 disabled:opacity-45 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <PowerOff className="w-3.5 h-3.5 text-rose-400" />
                <span>Turn Off</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500 mr-1">Presets:</span>
              {PRESET_MINUTES.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={timerBusy}
                  onClick={() => {
                    setMinutesInput(String(preset));
                    void applyTimerMutation(
                      { mode: 'set', minutes: preset },
                      timerConfig.enabled
                        ? `Global timer updated mid-game to ${preset} minutes (running teams keep elapsed time).`
                        : `Global timer set to ${preset} minutes.`
                    );
                  }}
                  className="h-7 px-2.5 rounded-md border border-slate-700/80 bg-[#090D16] hover:border-emerald-500/60 hover:text-emerald-300 text-xs font-mono font-medium text-slate-300 cursor-pointer disabled:opacity-50 whitespace-nowrap tabular-nums"
                >
                  {preset}m
                </button>
              ))}
            </div>
          </form>

          <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-end gap-2.5">
            <div className="w-32">
              <label
                htmlFor="adminTimerAdjustInput"
                className="block text-[11px] font-medium text-slate-300 mb-1"
              >
                Live Adjust (min)
              </label>
              <input
                id="adminTimerAdjustInput"
                type="number"
                min={1}
                max={1440}
                step={1}
                value={adjustMinutesInput}
                onChange={(e) => setAdjustMinutesInput(e.target.value)}
                disabled={timerBusy}
                className="w-full h-9 rounded-lg border border-slate-700 bg-[#090D16] px-3 text-xs font-mono font-semibold text-white tabular-nums focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={timerBusy}
              onClick={() => void handleCustomGlobalAdjust(1)}
              aria-label="Add minutes to all teams"
              title="Add minutes to all teams"
              className="h-9 w-9 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
            >
              <Plus className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={timerBusy || !timerConfig.enabled}
              onClick={() => void handleCustomGlobalAdjust(-1)}
              aria-label="Subtract minutes from all teams"
              title="Subtract minutes from all teams"
              className="h-9 w-9 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
            >
              <Minus className="w-4 h-4" />
            </button>
          </div>
        </section>

        {/* Card 2: Tab-Switch Auto-Block & Bulk Device Locks */}
        <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] p-5 flex flex-col justify-between gap-4">
          <form onSubmit={handleSaveTabLimits} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>Tab-Switch Auto-Block Limit</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Set <span className="font-mono text-amber-300">0</span> to deduct points only without blocking teams.
                </p>
              </div>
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
                  Level 1 / 2 / 3
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-[#090D16] border border-slate-800/80 px-3.5 py-3">
              {tabLimitsDraft.mode === 'overall' ? (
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
              ) : (
                <div className="flex flex-wrap items-end gap-2.5">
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
                          className="w-9 h-8 bg-transparent text-center text-xs font-mono font-bold text-white focus:outline-none"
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
                </div>
              )}

              <button
                type="submit"
                disabled={tabLimitBusy}
                className="h-8 px-4 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                {tabLimitBusy ? 'Saving...' : 'Save Limits'}
              </button>
            </div>
          </form>

          {/* Bulk Blocked Teams & Device Lock Action Bars */}
          <div className="pt-3 border-t border-slate-800/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>Blocked Teams</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {counts.blocked} blocked team{counts.blocked === 1 ? '' : 's'}
                </p>
              </div>

              {confirmUnblockAll ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={unblockingAllTeams}
                    onClick={() => void handleUnblockAllTeams()}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>{unblockingAllTeams ? 'Unblocking...' : 'Confirm Unblock All'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={unblockingAllTeams}
                    onClick={() => setConfirmUnblockAll(false)}
                    className="h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={counts.blocked === 0}
                  onClick={() => setConfirmUnblockAll(true)}
                  className="h-8 px-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-medium text-emerald-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Unblock All Teams</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Single-Device Share Lock</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {counts.deviceLocked} locked · {counts.deviceFlagged} multi-device flagged
                </p>
              </div>

              {confirmClearAll ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={clearingAllLocks}
                    onClick={() => void handleClearAllLocks()}
                    className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{clearingAllLocks ? 'Clearing...' : 'Confirm Logout All'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={clearingAllLocks}
                    onClick={() => setConfirmClearAll(false)}
                    className="h-8 px-2.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={counts.deviceLocked === 0 && counts.deviceFlagged === 0}
                  onClick={() => setConfirmClearAll(true)}
                  className="h-8 px-3 rounded-lg border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Clear All Locks</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Unified Per-Team Table (Timer + Block/Unblock + Device Lock on every row) */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Team Controls by TID ({filteredRows.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Adjust custom minutes, block/unblock teams, and clear multi-device locks in one row.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={teamSearch}
                onChange={(e) => setTeamSearch(e.target.value)}
                placeholder="Search TID, team, email, or device..."
                className="w-full h-9 bg-[#090D16] border border-slate-800 rounded-lg pl-9 pr-8 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
              {teamSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setTeamSearch('');
                    onClearInitialFocus?.();
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                  aria-label="Clear team search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-[#090D16] border border-slate-800 text-[11px] font-medium">
              {(
                [
                  { id: 'ALL', label: `All (${counts.all})` },
                  {
                    id: 'NEEDS_ACTION',
                    label: `Needs Action (${counts.needsAction})`,
                    highlight: counts.needsAction > 0,
                  },
                  { id: 'BLOCKED', label: `Blocked (${counts.blocked})` },
                  { id: 'DEVICE_FLAG', label: `Multi-Device (${counts.deviceFlagged})` },
                  { id: 'DEVICE_LOCKED', label: `Locked (${counts.deviceLocked})` },
                  { id: 'RUNNING', label: `Running (${counts.running})` },
                  { id: 'ADJUSTED', label: `Time Edited (${counts.adjusted})` },
                ] as Array<{ id: ControlFilter; label: string; highlight?: boolean }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTeamFilter(item.id)}
                  className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    teamFilter === item.id
                      ? item.id === 'BLOCKED' || item.id === 'NEEDS_ACTION'
                        ? 'bg-rose-600 text-white'
                        : item.id === 'DEVICE_FLAG'
                          ? 'bg-amber-600 text-white'
                          : 'bg-indigo-600 text-white'
                      : item.highlight
                        ? 'text-amber-300 hover:text-white'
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
          {filteredRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              {unifiedRows.length === 0
                ? 'No teams registered yet.'
                : 'No teams match your current search or filter.'}
            </div>
          ) : (
            <table className="w-full text-left border-collapse min-w-[940px]">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                  <th className="py-2.5 px-4">Team (TID)</th>
                  <th className="py-2.5 px-3">Countdown Left</th>
                  <th className="py-2.5 px-3">Adjust Time (min)</th>
                  <th className="py-2.5 px-3">Block &amp; Tabs</th>
                  <th className="py-2.5 px-4 text-right">Device Lock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {pagedRows.map((row) => {
                  const isTimeBusy = timeBusyTid === row.tid;
                  const isBlockBusy = blockBusyTid === row.tid;
                  const isLockBusy = lockBusyTid === row.tid;
                  const rowMinInput = rowCustomMinutes[row.tid] ?? '5';
                  const hasLockAction = row.deviceLocked || row.multiDeviceAttempts > 0;
                  const rowTabLimit = resolveTabSwitchLimitForLevel(
                    savedTabLimits,
                    undefined,
                    row.mission
                  );
                  const effectiveLimit = rowTabLimit > 0 ? rowTabLimit : displayLimit;
                  const overTabLimit =
                    effectiveLimit > 0 && row.tabSwitches >= effectiveLimit;

                  return (
                    <tr
                      key={row.tid}
                      className={`transition-colors ${
                        row.isBlocked
                          ? 'bg-rose-950/15 hover:bg-rose-950/25'
                          : row.multiDeviceAttempts > 0
                            ? 'bg-amber-950/10 hover:bg-amber-950/20'
                            : 'hover:bg-slate-800/30'
                      }`}
                    >
                      {/* Team Info */}
                      <td className="py-2.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-semibold">
                            {row.tid}
                          </span>
                          <span className="font-semibold text-white">{row.team}</span>
                        </div>
                        {row.email && (
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[220px]">
                            {row.email}
                          </div>
                        )}
                      </td>

                      {/* Countdown & Offset */}
                      <td className="py-2.5 px-3 font-mono tabular-nums">
                        <div className="flex flex-wrap items-center gap-2">
                          {!timerConfig.enabled ? (
                            <span className="text-slate-500">Global Off</span>
                          ) : row.timerStartedAt === null ? (
                            <span className="text-slate-400">
                              Ready (
                              {formatTimerClock(
                                Math.ceil((row.remainingMs ?? 0) / 1000),
                                true
                              )}
                              )
                            </span>
                          ) : row.isExpired ? (
                            <span className="text-rose-400 font-semibold">00:00:00</span>
                          ) : (
                            <span className="text-emerald-300 font-semibold">
                              {formatTimerClock(
                                Math.ceil((row.remainingMs ?? 0) / 1000),
                                true
                              )}
                            </span>
                          )}

                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                              row.timerOffsetSeconds > 0
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                : row.timerOffsetSeconds < 0
                                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                  : 'bg-slate-800/60 text-slate-400 border-slate-700/60'
                            }`}
                          >
                            {formatOffsetLabel(row.timerOffsetSeconds)}
                          </span>
                        </div>
                      </td>

                      {/* Custom Team Timer Controls */}
                      <td className="py-2.5 px-3">
                        <div className="inline-flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={1440}
                            step={1}
                            value={rowMinInput}
                            onChange={(e) =>
                              setRowCustomMinutes((prev) => ({
                                ...prev,
                                [row.tid]: e.target.value,
                              }))
                            }
                            disabled={isTimeBusy}
                            aria-label={`Custom minutes for ${row.tid}`}
                            className="w-12 h-7 rounded border border-slate-700 bg-[#090D16] px-1.5 text-center text-[11px] font-mono font-semibold text-white tabular-nums focus:border-indigo-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={isTimeBusy}
                            onClick={() => void handleTeamCustomAdjust(row.tid, row.team, 1)}
                            aria-label={`Add custom minutes for ${row.tid}`}
                            title={`Add custom minutes for ${row.tid}`}
                            className="h-7 w-7 rounded border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isTimeBusy}
                            onClick={() => void handleTeamCustomAdjust(row.tid, row.team, -1)}
                            aria-label={`Subtract custom minutes for ${row.tid}`}
                            title={`Subtract custom minutes for ${row.tid}`}
                            className="h-7 w-7 rounded border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isTimeBusy || row.timerOffsetSeconds === 0}
                            onClick={() => void handleTeamTimerAdjust(row.tid, row.team, 'reset', 0)}
                            title="Reset +/- time offset back to 0m"
                            className="h-7 px-2 rounded border border-slate-700 bg-[#090D16] hover:bg-slate-800 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap"
                          >
                            <span>0m</span>
                          </button>
                          <button
                            type="button"
                            disabled={
                              isTimeBusy ||
                              !timerConfig.enabled ||
                              (row.timerStartedAt === null && row.timerOffsetSeconds === 0)
                            }
                            onClick={() => void handleTeamTimerAdjust(row.tid, row.team, 'restart', 0)}
                            title={`Reset ${row.tid} countdown back to full global time`}
                            className="h-7 px-2 rounded border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reset</span>
                          </button>
                        </div>
                      </td>

                      {/* Block / Unblock & Tab Switches */}
                      <td className="py-2.5 px-3">
                        <div className="inline-flex items-center gap-2">
                          <span
                            title="Tab switches recorded"
                            className={`inline-flex items-center justify-center min-w-[2.1rem] px-1.5 py-0.5 rounded font-mono font-bold text-[11px] border tabular-nums ${
                              overTabLimit
                                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                                : row.tabSwitches > 0
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  : 'bg-slate-800/60 text-slate-400 border-slate-700/60'
                            }`}
                          >
                            {effectiveLimit > 0
                              ? `${row.tabSwitches}/${effectiveLimit}`
                              : `${row.tabSwitches}t`}
                          </span>

                          {row.isBlocked ? (
                            <button
                              type="button"
                              disabled={isBlockBusy}
                              onClick={() => void handleToggleTeamBlocked(row)}
                              className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Unlock className="w-3 h-3" />
                              <span>{isBlockBusy ? '...' : 'Unblock'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBlockBusy}
                              onClick={() => void handleToggleTeamBlocked(row)}
                              className="h-7 px-2.5 rounded-md bg-rose-600/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/35 disabled:opacity-50 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                            >
                              <Ban className="w-3 h-3" />
                              <span>{isBlockBusy ? '...' : 'Block'}</span>
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Device Lock Status & Clear */}
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          {row.multiDeviceAttempts > 0 ? (
                            <span
                              title={
                                row.lastMultiDeviceAt
                                  ? `Last blocked attempt: ${formatLockTime(row.lastMultiDeviceAt)}`
                                  : undefined
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap"
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>{row.multiDeviceAttempts} blocked</span>
                            </span>
                          ) : row.deviceLocked ? (
                            <span
                              title={
                                row.deviceLockedAt
                                  ? `Locked since ${formatLockTime(row.deviceLockedAt)}`
                                  : undefined
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[11px] bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 whitespace-nowrap"
                            >
                              <Lock className="w-3 h-3 shrink-0" />
                              <span>DEV-{row.lockedDeviceTag || 'LOCKED'}</span>
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-500 whitespace-nowrap">
                              Open
                            </span>
                          )}

                          <button
                            type="button"
                            disabled={!hasLockAction || isLockBusy}
                            onClick={() => void handleClearTeamLock(row)}
                            title="Clear device share lock and force logout of previous device"
                            className={`h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                              hasLockAction
                                ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 cursor-pointer'
                                : 'bg-slate-900 text-slate-600 border border-slate-800/70 cursor-not-allowed'
                            }`}
                          >
                            <LogOut className="w-3 h-3" />
                            <span>{isLockBusy ? '...' : 'Clear Lock & Logout'}</span>
                          </button>
                        </div>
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
              Showing {startIdx + 1}–{Math.min(startIdx + PAGE_SIZE, filteredRows.length)} of{' '}
              {filteredRows.length}
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setTeamPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-md border border-slate-800 bg-[#090D16] hover:bg-slate-800 disabled:opacity-40 text-slate-200 cursor-pointer"
                aria-label="Previous team controls page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-mono tabular-nums text-slate-300">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setTeamPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-md border border-slate-800 bg-[#090D16] hover:bg-slate-800 disabled:opacity-40 text-slate-200 cursor-pointer"
                aria-label="Next team controls page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
