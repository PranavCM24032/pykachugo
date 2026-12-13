import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  Compass,
  Database,
  Download,
  ExternalLink,
  Film,
  Layers,
  LogOut,
  Pause,
  Play,
  Puzzle as PuzzleIcon,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  adminResetAllData,
  clearActiveAdminSession,
  clearPersistedAdminSession,
  fetchAdminLogs,
  fetchTeamBlockStatus,
  getActiveAdminSessionToken,
  getPersistedAdminSession,
  isBrowserOnline,
  isValidEmail,
  loadAdminCatalog,
  readLocalGlobalTimerConfig,
  readLocalMapConfig,
  restoreAdminSession,
  subscribeAdminRealtime,
  subscribeGlobalTimerUpdates,
  subscribeMapConfigUpdates,
  verifyAdminCredentials,
  type AdminTeamProgressRow,
  type NormalizedAdminLogRow,
  type TeamDeviceLockRow,
} from '../../services/gameBackend';
import { formatPoints } from '../../utils/formatPoints';
import { MAX_ATTACK_ID } from '../../utils/elementResolver';
import { resolveEffectiveRevealMode } from '../../utils/revealMode';
import { CustomSelect } from '../ui/CustomSelect';
import type { CreatorMode } from './AdminCreatorPanel';
import type { ControlFilter } from './AdminTeamControlsPanel';
import { useDialogFocus } from '../../hooks/useDialogFocus';

const AdminCreatorPanel = lazy(() =>
  import('./AdminCreatorPanel').then((m) => ({ default: m.AdminCreatorPanel }))
);
const AdminAttackLabPanel = lazy(() =>
  import('./AdminAttackLabPanel').then((m) => ({ default: m.AdminAttackLabPanel }))
);
const AdminAccountsPanel = lazy(() =>
  import('./AdminAccountsPanel').then((m) => ({ default: m.AdminAccountsPanel }))
);
const AdminTeamControlsPanel = lazy(() =>
  import('./AdminTeamControlsPanel').then((m) => ({ default: m.AdminTeamControlsPanel }))
);
const AdminMapPanel = lazy(() =>
  import('./AdminMapPanel').then((m) => ({ default: m.AdminMapPanel }))
);

const AdminPanelFallback: React.FC = () => (
  <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] px-5 py-12 text-center text-xs text-slate-400">
    Loading module...
  </div>
);
import {
  type GameConfig,
  type GlobalTimerConfig,
  type MapConfig,
  type MemeEntry,
  type Puzzle,
  type RevealMode,
  type TeamEntry,
} from '../../types/game';

type AdminTab =
  | 'REG'
  | 'LB'
  | 'LOGS'
  | 'CREATE'
  | 'TIMER'
  | 'MAP'
  | 'ADMINS'
  | 'ATTACKS';
type CelebrationFilter = 'ALL' | 'ANY' | 'END' | 'MINI' | 'MAP';
interface SecurityFilter {
  hint: boolean;
  malpractice: boolean;
  exit: boolean;
  repeat: boolean;
}

interface LevelRecord {
  lastActive: string;
  tid: string;
  teamName: string;
  mission: string;
  puzzleId: number;
  status: string;
  wrongAttempts: number;
  tabSwitches: number;
  hintUsed: boolean;
  timestamp: string;
  pointsEarned: number;
  pointsLost: number;
  points?: number;
  hasPointData: boolean;
  totalScore: number;
  solveSeconds: number;
  unlockedPuzzles: string;
  isSynthetic?: boolean;
}

interface TeamMapRecord {
  name: string;
  teamName: string;
  email: string;
  tid: string;
  tids: string[];
  aliases: string[];
  registered: boolean;
  regTime: string;
  language: string;
  sessionId: string;
  mission: string;
  missions: string[];
  totalSolveSeconds: number;
  authoritativeScore?: number;
  hasAuthoritativeScore?: boolean;
  authoritativeTabSwitches?: number;
  levels: {
    L1: LevelRecord[];
    L2: LevelRecord[];
    L3: LevelRecord[];
  };
}

const MISSION_PREFIX_RE =
  /^L([1-3])[\s_-]*(GRASS|FIRE|WATER|GROUND|ROCK|GHOST|FAIRY|PIKACHU)[\s_-]+(.+)$/i;
const MISSION_SUFFIX_RE =
  /^(.+?)[\s_-]+L([1-3])[\s_-]*(GRASS|FIRE|WATER|GROUND|ROCK|GHOST|FAIRY|PIKACHU)$/i;

/**
 * Normalize team identity so mission-scoped names like `L1_fire_team2` and `L1water_team2`
 * resolve to the same canonical team (`TEAM2`) while leaving ordinary names (e.g. `FIRE DRAGONS`) intact.
 */
function parseCanonicalTeamIdentity(rawName: string): {
  canonicalKey: string;
  displayName: string;
  extractedMission: string | null;
} {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) {
    return { canonicalKey: '', displayName: '', extractedMission: null };
  }

  let base = trimmed;
  let extractedMission: string | null = null;

  const prefixMatch = base.match(MISSION_PREFIX_RE);
  if (prefixMatch && prefixMatch[3].trim()) {
    extractedMission = `L${prefixMatch[1]}_${prefixMatch[2].toUpperCase()}`;
    base = prefixMatch[3].trim();
  } else {
    const suffixMatch = base.match(MISSION_SUFFIX_RE);
    if (suffixMatch && suffixMatch[1].trim()) {
      extractedMission = `L${suffixMatch[2]}_${suffixMatch[3].toUpperCase()}`;
      base = suffixMatch[1].trim();
    }
  }

  const canonicalKey = base.toUpperCase().replace(/[\s_-]+/g, ' ').trim();
  const displayName = extractedMission ? base.toUpperCase() : trimmed;
  return { canonicalKey, displayName, extractedMission };
}

function addTeamMission(rec: TeamMapRecord, rawMission: string | null | undefined): void {
  const m = String(rawMission || '').trim().toUpperCase();
  if (!m || m === 'UNASSIGNED' || m === 'UNKNOWN') return;
  if (!rec.missions.includes(m)) {
    rec.missions.push(m);
  }
  rec.mission = rec.missions.join(' · ');
}

function addTeamTid(rec: TeamMapRecord, rawTid: string | null | undefined): void {
  const tid = String(rawTid || '').trim().toUpperCase();
  if (!tid) return;
  if (!rec.tids.includes(tid)) {
    rec.tids.push(tid);
  }
  rec.tid = rec.tids.join(', ');
}

function addTeamAlias(rec: TeamMapRecord, rawName: string | null | undefined): void {
  const alias = String(rawName || '').trim().toUpperCase();
  if (!alias) return;
  if (!rec.aliases.includes(alias)) {
    rec.aliases.push(alias);
  }
}

function addTeamEmail(rec: TeamMapRecord, rawEmail: string | null | undefined): void {
  const clean = String(rawEmail || '').trim();
  if (!clean) return;
  const existing = rec.email
    ? rec.email.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
    : [];
  const nextParts = clean.split(',').map((e) => e.trim()).filter(Boolean);
  const merged = rec.email ? rec.email.split(',').map((e) => e.trim()).filter(Boolean) : [];
  nextParts.forEach((part) => {
    const lower = part.toLowerCase();
    if (!existing.includes(lower)) {
      existing.push(lower);
      merged.push(part);
    }
  });
  rec.email = merged.join(', ');
}

function missionMatchesFilter(mission: string, typeFilter: string): boolean {
  if (!typeFilter || typeFilter === 'ALL') return true;
  const m = String(mission || '').trim().toUpperCase();
  if (!m || m === 'UNASSIGNED' || m === 'UNKNOWN') return false;
  if (m === typeFilter) return true;
  return m.split(/[\s_·,]+/).includes(typeFilter);
}

function teamMatchesTypeFilter(missions: string[], fallbackMission: string, typeFilter: string): boolean {
  if (!typeFilter || typeFilter === 'ALL') return true;
  if (missions.length > 0) {
    return missions.some((m) => missionMatchesFilter(m, typeFilter));
  }
  return missionMatchesFilter(fallbackMission, typeFilter);
}

function matchesLevel(missionStr: string, targetLvl: string): boolean {
  if (!missionStr) return false;
  const m = missionStr.toUpperCase();
  const lvl = targetLvl.toUpperCase();
  const num = lvl.replace('L', '');
  return m.includes(lvl) || m.includes(`LEVEL_${num}`) || m.includes(`LEVEL ${num}`);
}

function teamMatchesLevel(missions: string[], fallbackMission: string, targetLvl: string): boolean {
  if (missions.length > 0) {
    return missions.some((m) => matchesLevel(m, targetLvl));
  }
  return matchesLevel(fallbackMission, targetLvl);
}

export function normalizeLanguageFilterValue(rawLang: string | null | undefined): string {
  return String(rawLang || 'PYTHON')
    .trim()
    .toUpperCase()
    .replace(/\+\+/g, 'PP')
    .replace(/\+/g, '');
}

function formatTime(ts: string): string {
  if (!ts) return '-';
  const d = new Date(ts);
  return !Number.isNaN(d.getTime())
    ? d.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : ts;
}

function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const TAB_META: Record<
  AdminTab,
  {
    label: string;
    shortLabel: string;
    section: 'LIVE' | 'DATA';
    description: string;
  }
> = {
  REG: {
    label: 'Registrations',
    shortLabel: 'Registrations',
    section: 'LIVE',
    description: 'Teams that have signed in with their chosen language and mission.',
  },
  LB: {
    label: 'Leaderboard',
    shortLabel: 'Leaderboard',
    section: 'LIVE',
    description: 'Live rankings sorted by score, solve speed, and solved puzzles.',
  },
  LOGS: {
    label: 'Puzzle Logs',
    shortLabel: 'Puzzle Logs',
    section: 'LIVE',
    description: 'Detailed solve history, hints, tab switches, and point changes.',
  },
  CREATE: {
    label: 'Catalog Studio',
    shortLabel: 'Catalog',
    section: 'DATA',
    description: 'Manage teams, puzzles, memes, spreadsheets, and QR codes.',
  },
  TIMER: {
    label: 'Timer & Locks',
    shortLabel: 'Timer & Locks',
    section: 'DATA',
    description: 'Manage countdown timer, per-team minutes, tab-switch limits, blocks, and device locks in one view.',
  },
  MAP: {
    label: 'Map',
    shortLabel: 'Map',
    section: 'DATA',
    description: 'Configure global map partitions, preview grid slices, and assign puzzle map reveals.',
  },
  ADMINS: {
    label: 'Admins',
    shortLabel: 'Admins',
    section: 'DATA',
    description: 'Create organizer accounts and manage admin passwords.',
  },
  ATTACKS: {
    label: 'Attack Lab',
    shortLabel: 'Attack Lab',
    section: 'DATA',
    description: `Preview all ${MAX_ATTACK_ID} Pokémon animations shown on wrong answers.`,
  },
};

export const AdminDashboard: React.FC = () => {
  const [adminSession, setAdminSession] = useState<{ email: string; password: string }>({
    email: '',
    password: '',
  });
  const [adminSessionCredential, setAdminSessionCredential] = useState('');
  const adminKey = adminSessionCredential || adminSession.password;
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string>('');

  const [teams, setTeams] = useState<TeamEntry[]>([]);
  const [memes, setMemes] = useState<MemeEntry[]>([]);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [config, setConfig] = useState<GameConfig | null>(null);
  const [liveLogs, setLiveLogs] = useState<NormalizedAdminLogRow[]>([]);
  const [teamProgressRows, setTeamProgressRows] = useState<AdminTeamProgressRow[]>([]);
  const [globalTimerCfg, setGlobalTimerCfg] = useState<GlobalTimerConfig>(() =>
    readLocalGlobalTimerConfig()
  );
  const [mapConfigState, setMapConfigState] = useState<MapConfig>(() => readLocalMapConfig());

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdatedText, setLastUpdatedText] = useState('Syncing...');
  const [systemStatusText, setSystemStatusText] = useState('Connected');
  const [systemStateKind, setSystemStateKind] = useState<'ok' | 'paused' | 'error'>('ok');
  const [syncErrorNotice, setSyncErrorNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('REG');
  const [timerFocusTid, setTimerFocusTid] = useState<string>('');
  const [controlInitialFilter, setControlInitialFilter] = useState<ControlFilter | undefined>(undefined);
  const [creatorMode, setCreatorMode] = useState<CreatorMode>('TEAM');
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [languageFilter, setLanguageFilter] = useState('ALL');
  const [celebrationFilter, setCelebrationFilter] = useState<CelebrationFilter>('ALL');
  const [securityFilter, setSecurityFilter] = useState<SecurityFilter>({
    hint: false,
    malpractice: false,
    exit: false,
    repeat: false,
  });

  const [confirmMode, setConfirmMode] = useState<
    'none' | 'new_start' | 'reset_1' | 'reset_2'
  >('none');
  const [clearCustomCatalog, setClearCustomCatalog] = useState(false);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState('');
  const [resetting, setResetting] = useState(false);
  const [tablePage, setTablePage] = useState(1);
  const ROWS_PER_PAGE = 100;

  const nextSinceRowRef = useRef<number>(2);
  const lastPollEpochRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const resetGenRef = useRef<number>(0);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelButtonRef = useRef<HTMLButtonElement | null>(null);

  useDialogFocus(
    confirmMode !== 'none',
    confirmDialogRef,
    () => {
      if (resetting) return;
      setClearCustomCatalog(false);
      setResetPasswordInput('');
      setResetPasswordError('');
      setConfirmMode('none');
    },
    confirmCancelButtonRef
  );

  const reloadCatalog = useCallback(
    async (keyOverride?: string) => {
      const key = keyOverride ?? adminKey;
      const data = await loadAdminCatalog(key);
      setTeams(data.teams);
      setMemes(data.memes);
      setPuzzles(data.puzzles);
      setConfig(data.config);
      setSyncErrorNotice(null);
    },
    [adminKey]
  );

  const refreshTeamProgressSnapshot = useCallback(
    async (keyOverride?: string) => {
      const key = keyOverride ?? adminKey;
      if (!key) return;
      const res = await fetchAdminLogs(key, 2);
      nextSinceRowRef.current = Math.max(2, res.nextSinceRow);
      lastPollEpochRef.current = res.epoch;
      setTeamProgressRows(res.teamProgress);
      if (res.fullSnapshot && res.logs.length > 0) {
        setLiveLogs(res.logs.slice(-10_000));
      }
    },
    [adminKey]
  );

  // Restore the opaque server token across reloads; never persist the password.
  useEffect(() => {
    let cancelled = false;
    const savedSession = getPersistedAdminSession();
    if (!savedSession) {
      setAuthChecking(false);
      return () => {
        cancelled = true;
        clearActiveAdminSession();
      };
    }

    void restoreAdminSession(savedSession.email, savedSession.token)
      .then((restored) => {
        if (cancelled) return;
        if (!restored) {
          clearPersistedAdminSession();
          return;
        }
        setAdminSession({ email: savedSession.email, password: '' });
        setAdminSessionCredential(savedSession.token);
        nextSinceRowRef.current = 2;
        lastPollEpochRef.current = 0;
        setIsAdmin(true);
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });

    return () => {
      cancelled = true;
      clearActiveAdminSession();
    };
  }, []);

  // Load catalog and global timer when authenticated
  useEffect(() => {
    if (!isAdmin || !adminKey) return;
    reloadCatalog(adminKey).catch((err) => {
      const msg = err instanceof Error ? err.message : 'Unable to load catalog.';
      console.warn('Admin failed loading catalog:', err);
      setSyncErrorNotice(msg);
      setSystemStateKind('error');
      setSystemStatusText(/unauthorized/i.test(msg) ? 'Auth mismatch' : 'Catalog error');
    });
    void fetchTeamBlockStatus('')
      .then((res) => {
        setGlobalTimerCfg(res.globalTimer);
        setMapConfigState(res.mapConfig);
      })
      .catch(() => {});
    const unsubTimer = subscribeGlobalTimerUpdates(
      (cfg) => {
        setGlobalTimerCfg(cfg);
      },
      { enableRealtime: true }
    );
    const unsubMap = subscribeMapConfigUpdates(
      (cfg) => {
        setMapConfigState(cfg);
      },
      { enableRealtime: true }
    );
    return () => {
      unsubTimer();
      unsubMap();
    };
  }, [isAdmin, adminKey, reloadCatalog]);

  // Differential delta log polling + Supabase Realtime push with 15s fallback
  useEffect(() => {
    if (!isAdmin || !adminKey) return;
    let cancelled = false;

    const pollOnce = async (forceWhileHidden = false) => {
      if (pollInFlightRef.current) return;
      if (!forceWhileHidden && typeof document !== 'undefined' && document.hidden) return;
      pollInFlightRef.current = true;
      const pollResetGen = resetGenRef.current;
      try {
        const res = await fetchAdminLogs(adminKey, nextSinceRowRef.current);
        if (cancelled || pollResetGen !== resetGenRef.current) return;

        const epochChanged =
          lastPollEpochRef.current !== 0 && res.epoch !== lastPollEpochRef.current;
        lastPollEpochRef.current = res.epoch;

        const getLogOrderMs = (log: NormalizedAdminLogRow): number => {
          const parsed = Date.parse(log.timestamp || log.lastActive || log.registeredAt || '');
          return Number.isFinite(parsed) ? parsed : 0;
        };

        const trimLiveLogs = (logs: NormalizedAdminLogRow[], limit = 10_000): NormalizedAdminLogRow[] => {
          const sorted = [...logs].sort((a, b) => {
            const diff = getLogOrderMs(a) - getLogOrderMs(b);
            return diff !== 0 ? diff : a.id.localeCompare(b.id);
          });
          if (sorted.length <= limit) return sorted;
          return sorted.slice(-limit);
        };

        if (res.fullSnapshot) {
          nextSinceRowRef.current = Math.max(2, res.nextSinceRow);
          setLiveLogs(trimLiveLogs(res.logs));
          setTeamProgressRows(res.teamProgress);
        } else if (epochChanged) {
          nextSinceRowRef.current = 2;
          const fresh = await fetchAdminLogs(adminKey, 2);
          if (cancelled || pollResetGen !== resetGenRef.current) return;
          nextSinceRowRef.current = Math.max(2, fresh.nextSinceRow);
          setLiveLogs(trimLiveLogs(fresh.logs));
          setTeamProgressRows(fresh.teamProgress);
        } else {
          nextSinceRowRef.current = Math.max(3, res.nextSinceRow);
          if (res.teamProgress.length > 0) {
            setTeamProgressRows((prev) => {
              const next = [...prev];
              const idxByTid = new Map<string, number>();
              next.forEach((item, i) => idxByTid.set(item.tid, i));
              res.teamProgress.forEach((incoming) => {
                const existingIdx = idxByTid.get(incoming.tid);
                if (existingIdx !== undefined) {
                  next[existingIdx] = incoming;
                } else {
                  idxByTid.set(incoming.tid, next.length);
                  next.push(incoming);
                }
              });
              return next;
            });
          }
          if (res.logs.length > 0) {
            setLiveLogs((prev) => {
              if (prev.length === 0) {
                return trimLiveLogs(res.logs);
              }
              const next = [...prev];
              const idxById = new Map<string, number>();
              next.forEach((item, i) => idxById.set(item.id, i));
              let changed = false;
              res.logs.forEach((incoming) => {
                const existingIdx = idxById.get(incoming.id);
                if (existingIdx !== undefined) {
                  next[existingIdx] = incoming;
                  changed = true;
                } else {
                  idxById.set(incoming.id, next.length);
                  next.push(incoming);
                  changed = true;
                }
              });
              if (!changed) return prev;
              return trimLiveLogs(next);
            });
          }
        }

        consecutivePollErrors = 0;
        setLastUpdatedText(
          `Updated ${new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}`
        );
        setSystemStatusText('Connected');
        setSystemStateKind('ok');
        setSyncErrorNotice(null);
      } catch (err) {
        if (cancelled) return;
        consecutivePollErrors = Math.min(4, consecutivePollErrors + 1);
        console.warn('Admin polling error:', err);
        const msg = err instanceof Error ? err.message : 'Telemetry sync failed';
        const offline = !isBrowserOnline();
        const isAuthError = /unauthorized/i.test(msg);
        const isSchemaErr = /schema|42883|42p01|42703|42501|does not exist|not installed/i.test(msg);
        const isRateErr = /rate limit|too many|429/i.test(msg);
        setSyncErrorNotice(msg);
        setLastUpdatedText(
          offline
            ? 'Offline'
            : isAuthError
              ? 'Credential mismatch'
              : isSchemaErr
                ? 'Schema update needed'
                : isRateErr
                  ? 'Rate limited'
                  : 'Retrying...'
        );
        setSystemStatusText(
          offline
            ? 'Offline'
            : isAuthError
              ? 'Auth mismatch'
              : isSchemaErr
                ? 'Schema error'
                : isRateErr
                  ? 'Rate limited'
                  : 'Server busy'
        );
        setSystemStateKind('error');
      } finally {
        pollInFlightRef.current = false;
      }
    };

    let consecutivePollErrors = 0;
    let pollTimerId: number | null = null;
    const scheduleNextPoll = () => {
      if (cancelled || !autoRefresh) return;
      if (pollTimerId !== null) window.clearTimeout(pollTimerId);
      const baseMs = 20_000 * Math.pow(2, consecutivePollErrors);
      const cappedMs = Math.min(90_000, baseMs);
      const jitterMs = Math.floor(Math.random() * 4000);
      pollTimerId = window.setTimeout(() => {
        pollTimerId = null;
        if (cancelled) return;
        if (document.hidden) {
          scheduleNextPoll();
          return;
        }
        void pollOnce().finally(scheduleNextPoll);
      }, cappedMs + jitterMs);
    };

    void pollOnce(true).finally(scheduleNextPoll);
    if (!autoRefresh) return () => { cancelled = true; };

    const unsubscribeRealtime = subscribeAdminRealtime(() => {
      if (!document.hidden) {
        void pollOnce();
      }
    });

    const handleVisibility = () => {
      if (!document.hidden) {
        consecutivePollErrors = 0;
        void pollOnce().finally(scheduleNextPoll);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      unsubscribeRealtime();
      document.removeEventListener('visibilitychange', handleVisibility);
      if (pollTimerId !== null) {
        window.clearTimeout(pollTimerId);
        pollTimerId = null;
      }
    };
  }, [isAdmin, adminKey, autoRefresh]);

  const { puzzleLinkById, puzzleLevelById, puzzlePointsById, puzzleRevealModeById } = useMemo(() => {
    const linkMap: Record<number, string> = {};
    const levelMap: Record<number, 'L1' | 'L2' | 'L3'> = {};
    const ptsMap: Record<number, number> = {};
    const revealMap: Record<number, RevealMode> = {};
    puzzles.forEach((p) => {
      const pid = Number(p.id);
      if (pid > 0) {
        if (p.linkid) linkMap[pid] = p.linkid;
        const numLvl = Number(p.level || 1);
        levelMap[pid] = numLvl === 2 ? 'L2' : numLvl === 3 ? 'L3' : 'L1';
        ptsMap[pid] = Number(p.points || 0);
        revealMap[pid] = resolveEffectiveRevealMode(p);
      }
    });
    return {
      puzzleLinkById: linkMap,
      puzzleLevelById: levelMap,
      puzzlePointsById: ptsMap,
      puzzleRevealModeById: revealMap,
    };
  }, [puzzles]);

  const blockedTeamsCount = useMemo(
    () => teams.reduce((acc, t) => acc + (t.isBlocked ? 1 : 0), 0),
    [teams]
  );

  const deviceLockBadgeCount = useMemo(
    () =>
      teams.reduce(
        (acc, t) => acc + ((t.multiDeviceAttempts || 0) > 0 ? 1 : 0),
        0
      ),
    [teams]
  );

  const handleDeviceLocksSynced = useCallback((rows: TeamDeviceLockRow[]) => {
    const byTid = new Map(rows.map((r) => [r.tid, r]));
    setTeams((prev) =>
      prev.map((team) => {
        const match = byTid.get(String(team.tid || '').trim().toUpperCase());
        if (!match) return team;
        return {
          ...team,
          deviceLocked: match.deviceLocked,
          lockedDeviceTag: match.lockedDeviceTag || undefined,
          deviceLockedAt: match.deviceLockedAt,
          multiDeviceAttempts: match.multiDeviceAttempts,
          lastMultiDeviceAt: match.lastMultiDeviceAt,
        };
      })
    );
  }, []);

  const tabSwitchesByTid = useMemo(() => {
    const map: Record<string, number> = {};
    teamProgressRows.forEach((row) => {
      const key = String(row.tid || '').trim().toUpperCase();
      if (!key) return;
      map[key] = Math.max(map[key] || 0, Math.floor(Number(row.tabSwitches || 0)));
    });
    return map;
  }, [teamProgressRows]);

  const handleTeamTimerUpdated = useCallback(
    (upd: {
      tid: string;
      team?: string;
      timerStartedAt: number | null;
      timerOffsetSeconds: number;
      timerSession?: number;
    }) => {
      const cleanTid = String(upd.tid || '').trim().toUpperCase();
      if (!cleanTid) return;
      setTeamProgressRows((prev) => {
        const idx = prev.findIndex(
          (row) => String(row.tid || '').trim().toUpperCase() === cleanTid
        );
        if (idx >= 0) {
          return prev.map((row, i) =>
            i === idx
              ? {
                  ...row,
                  timerStartedAt: upd.timerStartedAt,
                  timerOffsetSeconds: upd.timerOffsetSeconds,
                  ...(upd.timerSession !== undefined ? { timerSession: upd.timerSession } : {}),
                }
              : row
          );
        }
        return [
          ...prev,
          {
            tid: cleanTid,
            teamName: upd.team || cleanTid,
            email: '',
            mission: '',
            language: 'PYTHON',
            sessionId: '',
            score: 0,
            solved: [],
            unlocked: [],
            hintsUsed: [],
            currentPuzzle: 0,
            tabSwitches: 0,
            totalSolveSeconds: 0,
            timerStartedAt: upd.timerStartedAt,
            timerOffsetSeconds: upd.timerOffsetSeconds,
            ...(upd.timerSession !== undefined ? { timerSession: upd.timerSession } : {}),
            epoch: Math.max(1, lastPollEpochRef.current || 1),
            registeredAt: '',
            updatedAt: new Date().toISOString(),
          },
        ];
      });
    },
    []
  );

  const handleGlobalTimerReset = useCallback((nextCfg: { session?: number }) => {
    const nextSession = Math.max(0, Math.floor(Number(nextCfg?.session ?? 0) || 0));
    setTeamProgressRows((prev) =>
      prev.map((row) => ({
        ...row,
        timerStartedAt: null,
        timerOffsetSeconds: 0,
        ...(nextSession > 0 ? { timerSession: nextSession } : {}),
      }))
    );
  }, []);

  const typeSelectOptions = useMemo(() => {
    const base = [{ value: 'ALL', label: 'All Types' }];
    if (config?.missionTypes) {
      return [...base, ...config.missionTypes];
    }
    return base;
  }, [config]);

  const levelSelectOptions = useMemo(() => {
    const base = [{ value: 'ALL', label: 'All Levels' }];
    if (config?.missionGroups) {
      const items = config.missionGroups.map((g) => ({
        value: g.level,
        label: g.label.replace(/:.*/, '').trim(),
      }));
      return [...base, ...items];
    }
    return base;
  }, [config]);

  // Build unified team map strictly keyed by unique normalized TID
  // Legacy rows missing a TID fall back to `NAME::${canonicalKey}` and never merge with any TID-identified user
  const { teamMap, registeredCount } = useMemo(() => {
    const map: Record<string, TeamMapRecord> = {};
    const byTidMap = new Map<string, TeamMapRecord>();

    teams.forEach((t) => {
      const normTid = String(t.tid || '').trim().toUpperCase();
      const { canonicalKey, displayName, extractedMission } = parseCanonicalTeamIdentity(t.team || '');
      if (!normTid && !canonicalKey) return;
      const recordKey = normTid || `NAME::${canonicalKey}`;
      const emailSummary =
        t.emails && t.emails.length > 0 ? t.emails.join(', ') : t.email || '';
      let rec = normTid ? byTidMap.get(normTid) : map[recordKey];
      if (!rec) {
        const labelName = displayName || canonicalKey || normTid;
        rec = {
          name: canonicalKey || normTid,
          teamName: labelName,
          email: '',
          tid: normTid,
          tids: [],
          aliases: [],
          registered: false,
          regTime: '',
          language: '',
          sessionId: '',
          mission: 'UNASSIGNED',
          missions: [],
          totalSolveSeconds: 0,
          hasAuthoritativeScore: false,
          levels: { L1: [], L2: [], L3: [] },
        };
        map[recordKey] = rec;
      } else if (!extractedMission && t.team) {
        rec.teamName = t.team;
        if (canonicalKey) rec.name = canonicalKey;
      } else if (canonicalKey && rec.name === normTid) {
        rec.name = canonicalKey;
        rec.teamName = displayName || canonicalKey;
      }
      addTeamTid(rec, normTid);
      addTeamEmail(rec, emailSummary);
      addTeamAlias(rec, t.team);
      addTeamMission(rec, extractedMission);
      if (normTid) byTidMap.set(normTid, rec);
    });

    // O(1) per-team puzzle tracking sets so merging 300 teams x 40 puzzles is linear
    const seenPuzzleIdsByTeam = new Map<TeamMapRecord, Set<number>>();
    const solvedPuzzleIdsByTeam = new Map<TeamMapRecord, Set<number>>();

    liveLogs.forEach((log) => {
      const normTid = String(log.tid || '').trim().toUpperCase();
      const rawName = String(log.teamName || '').trim().toUpperCase();
      const hasValidName = Boolean(rawName && rawName !== 'UNKNOWN' && rawName !== 'NO TEAM');
      if (!normTid && !hasValidName) return;
      const { canonicalKey, displayName, extractedMission } = parseCanonicalTeamIdentity(
        hasValidName ? log.teamName || '' : ''
      );
      if (!normTid && !canonicalKey) return;

      const recordKey = normTid || `NAME::${canonicalKey}`;
      let t = (normTid ? byTidMap.get(normTid) : map[recordKey]) || null;
      if (!t) {
        const labelName = displayName || canonicalKey || normTid;
        t = {
          name: canonicalKey || normTid,
          teamName: labelName,
          email: '',
          tid: normTid,
          tids: [],
          aliases: [],
          registered: false,
          regTime: '',
          language: '',
          sessionId: log.sessionId || '',
          mission: 'UNKNOWN',
          missions: [],
          totalSolveSeconds: 0,
          hasAuthoritativeScore: false,
          levels: { L1: [], L2: [], L3: [] },
        };
        map[recordKey] = t;
      } else if (canonicalKey && normTid && t.name === normTid) {
        t.name = canonicalKey;
        t.teamName = displayName || canonicalKey;
      }

      if (normTid) {
        addTeamTid(t, normTid);
        byTidMap.set(normTid, t);
      }
      if (hasValidName) addTeamAlias(t, log.teamName);
      addTeamEmail(t, log.email);
      addTeamMission(t, extractedMission);
      addTeamMission(t, log.mission);
      if (log.sessionId && !t.sessionId) t.sessionId = log.sessionId;

      if (log.action === 'REGISTRATION') {
        t.registered = true;
        t.regTime = log.registeredAt || log.lastActive || log.timestamp || t.regTime || '';
        t.language = log.language || t.language || 'PYTHON';
      } else if (log.action === 'SUMMARY' && log.level) {
        const lvl = log.level.toUpperCase() as 'L1' | 'L2' | 'L3';
        if (lvl === 'L1' || lvl === 'L2' || lvl === 'L3') {
          const pid = Number(log.puzzleId || 0);
          const status = log.status || 'ACTIVE';
          const effectiveRowMission = log.mission || extractedMission || t.mission;
          t.levels[lvl].push({
            lastActive: log.lastActive || log.timestamp || '',
            tid: log.tid || t.tid || '',
            teamName: (hasValidName ? log.teamName : '') || t.teamName,
            mission: effectiveRowMission,
            puzzleId: pid,
            status,
            wrongAttempts: Number(log.wrongAttempts || 0),
            tabSwitches: Number(log.tabSwitches || 0),
            hintUsed: Boolean(log.hintUsed),
            timestamp: log.timestamp || '',
            pointsEarned: Number(log.pointsEarned || 0),
            pointsLost: Number(log.pointsLost || 0),
            points: Number(log.points || 0),
            hasPointData: true,
            totalScore: Number(log.totalScore || 0),
            solveSeconds: Math.max(0, Number(log.solveSeconds || 0)),
            unlockedPuzzles: log.unlockedPuzzles || '',
          });
          if (pid > 0) {
            let seen = seenPuzzleIdsByTeam.get(t);
            if (!seen) {
              seen = new Set<number>();
              seenPuzzleIdsByTeam.set(t, seen);
            }
            seen.add(pid);
            if (status === 'SOLVED' || status === 'REPEAT_SOLVE' || status === 'EXIT') {
              let solvedSet = solvedPuzzleIdsByTeam.get(t);
              if (!solvedSet) {
                solvedSet = new Set<number>();
                solvedPuzzleIdsByTeam.set(t, solvedSet);
              }
              solvedSet.add(pid);
            }
          }
        }
      }
    });

    // Merge authoritative team_progress snapshot strictly by TID (so active & solved teams appear immediately)
    teamProgressRows.forEach((prog) => {
      const normTid = String(prog.tid || '').trim().toUpperCase();
      const rawName = String(prog.teamName || '').trim().toUpperCase();
      const hasValidName = Boolean(rawName && rawName !== 'UNKNOWN' && rawName !== 'NO TEAM');
      const { canonicalKey, displayName, extractedMission } = parseCanonicalTeamIdentity(
        hasValidName ? prog.teamName || '' : ''
      );
      if (!normTid && !canonicalKey) return;

      const recordKey = normTid || `NAME::${canonicalKey}`;
      let t = (normTid ? byTidMap.get(normTid) : map[recordKey]) || null;
      if (!t) {
        const labelName = displayName || canonicalKey || normTid;
        t = {
          name: canonicalKey || normTid,
          teamName: labelName,
          email: '',
          tid: normTid,
          tids: [],
          aliases: [],
          registered: true,
          regTime: prog.registeredAt || prog.updatedAt || '',
          language: prog.language || 'PYTHON',
          sessionId: prog.sessionId || '',
          mission: 'UNASSIGNED',
          missions: [],
          totalSolveSeconds: 0,
          hasAuthoritativeScore: false,
          levels: { L1: [], L2: [], L3: [] },
        };
        map[recordKey] = t;
      } else if (canonicalKey && normTid && t.name === normTid) {
        t.name = canonicalKey;
        t.teamName = displayName || canonicalKey;
      }

      t.registered = true;
      if (normTid) {
        addTeamTid(t, normTid);
        byTidMap.set(normTid, t);
      }
      if (hasValidName) addTeamAlias(t, prog.teamName);
      addTeamEmail(t, prog.email);
      addTeamMission(t, extractedMission);
      addTeamMission(t, prog.mission);

      const nextSec = Math.max(0, Number(prog.totalSolveSeconds || 0));
      t.totalSolveSeconds = Math.max(t.totalSolveSeconds, nextSec);
      const authScore = Number(prog.score);
      t.authoritativeScore = Number.isFinite(authScore) ? Math.round(authScore * 100) / 100 : 0;
      t.hasAuthoritativeScore = true;
      t.authoritativeTabSwitches = Math.max(
        t.authoritativeTabSwitches ?? 0,
        Math.max(0, Math.floor(Number(prog.tabSwitches || 0)))
      );

      if (!t.regTime) t.regTime = prog.registeredAt || prog.updatedAt || '';
      if (prog.language) t.language = prog.language;
      if (prog.sessionId && !t.sessionId) t.sessionId = prog.sessionId;

      const fallbackLvl: 'L1' | 'L2' | 'L3' = matchesLevel(prog.mission || t.mission, 'L3')
        ? 'L3'
        : matchesLevel(prog.mission || t.mission, 'L2')
          ? 'L2'
          : 'L1';
      const unlockedStr = prog.unlocked.join(',');
      const solvedSetProg = new Set<number>(prog.solved.map(Number));
      const hintsUsedSetProg = new Set<number>(prog.hintsUsed.map(Number));
      const teamSolvedSet = solvedPuzzleIdsByTeam.get(t);
      const teamSeenSet = seenPuzzleIdsByTeam.get(t);

      prog.solved.forEach((pidRaw) => {
        const pid = Number(pidRaw);
        if (!pid) return;
        const lvl = puzzleLevelById[pid] || fallbackLvl;
        if (!teamSolvedSet || !teamSolvedSet.has(pid)) {
          const pts = puzzlePointsById[pid] || 0;
          t!.levels[lvl].push({
            lastActive: prog.updatedAt || prog.registeredAt || '',
            tid: prog.tid || t!.tid || '',
            teamName: prog.teamName || t!.teamName,
            mission: prog.mission || t!.mission,
            puzzleId: pid,
            status: 'SOLVED',
            wrongAttempts: 0,
            tabSwitches: prog.tabSwitches,
            hintUsed: hintsUsedSetProg.has(pid),
            timestamp: prog.updatedAt || prog.registeredAt || '',
            pointsEarned: pts,
            pointsLost: 0,
            points: pts,
            hasPointData: pts > 0,
            totalScore: prog.score,
            solveSeconds: 0,
            unlockedPuzzles: unlockedStr,
            isSynthetic: true,
          });
        }
      });

      if (prog.currentPuzzle > 0 && !solvedSetProg.has(prog.currentPuzzle)) {
        const pid = prog.currentPuzzle;
        const lvl = puzzleLevelById[pid] || fallbackLvl;
        if (!teamSeenSet || !teamSeenSet.has(pid)) {
          t.levels[lvl].push({
            lastActive: prog.updatedAt || prog.registeredAt || '',
            tid: prog.tid || t.tid || '',
            teamName: prog.teamName || t.teamName,
            mission: prog.mission || t.mission,
            puzzleId: pid,
            status: 'ACTIVE',
            wrongAttempts: 0,
            tabSwitches: prog.tabSwitches,
            hintUsed: hintsUsedSetProg.has(pid),
            timestamp: prog.updatedAt || prog.registeredAt || '',
            pointsEarned: 0,
            pointsLost: 0,
            points: 0,
            hasPointData: false,
            totalScore: prog.score,
            solveSeconds: 0,
            unlockedPuzzles: unlockedStr,
            isSynthetic: true,
          });
        }
      }
    });

    let solvedCount = 0;
    let regTotal = 0;
    let tabTeams = 0;
    Object.values(map).forEach((t) => {
      if (t.registered) regTotal++;
      let hasTabSwitch = false;
      (['L1', 'L2', 'L3'] as const).forEach((l) => {
        t.levels[l].forEach((r) => {
          if (r.status === 'SOLVED') solvedCount++;
          if ((r.tabSwitches || 0) > 0) hasTabSwitch = true;
        });
      });
      if (hasTabSwitch) tabTeams++;
    });

    return {
      teamMap: map,
      totalSolved: solvedCount,
      registeredCount: regTotal,
      flaggedTabCount: tabTeams,
    };
  }, [teams, liveLogs, teamProgressRows, puzzleLevelById, puzzlePointsById]);

  const normalizedSearch = searchTerm.trim().toLowerCase();

  const filteredStandardTeams = useMemo(() => {
    let list = Object.values(teamMap);
    if (normalizedSearch) {
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(normalizedSearch) ||
          t.teamName.toLowerCase().includes(normalizedSearch) ||
          t.aliases.some((a) => a.toLowerCase().includes(normalizedSearch)) ||
          String(t.email || '').toLowerCase().includes(normalizedSearch) ||
          String(t.tid || '').toLowerCase().includes(normalizedSearch)
      );
    }

    if (activeTab === 'REG') {
      list = list.filter((t) => t.registered);
    }

    if (languageFilter !== 'ALL') {
      list = list.filter((t) => normalizeLanguageFilterValue(t.language) === languageFilter);
    }

    if (levelFilter !== 'ALL') {
      const lvlKey = levelFilter as 'L1' | 'L2' | 'L3';
      list = list.filter(
        (t) =>
          (t.levels[lvlKey] && t.levels[lvlKey].length > 0) ||
          teamMatchesLevel(t.missions, t.mission, levelFilter)
      );
    }

    if (typeFilter !== 'ALL') {
      list = list.filter((t) => teamMatchesTypeFilter(t.missions, t.mission, typeFilter));
    }

    const levelsForFilter: Array<'L1' | 'L2' | 'L3'> =
      levelFilter !== 'ALL'
        ? [levelFilter as 'L1' | 'L2' | 'L3']
        : ['L1', 'L2', 'L3'];

    if (securityFilter.hint) {
      list = list.filter((t) => {
        if (activeTab === 'REG') return false;
        return levelsForFilter.some((l) => t.levels[l]?.some((r) => r.hintUsed));
      });
    }
    if (securityFilter.malpractice) {
      list = list.filter((t) => {
        if (activeTab === 'REG') return false;
        return levelsForFilter.some((l) =>
          t.levels[l]?.some((r) => (r.tabSwitches || 0) > 0)
        );
      });
    }
    if (securityFilter.exit || securityFilter.repeat) {
      list = list.filter((t) => {
        if (activeTab === 'REG') return false;
        return levelsForFilter.some((l) =>
          t.levels[l]?.some((r) => {
            const st = String(r.status || '').trim().toUpperCase();
            return (
              (securityFilter.exit && st === 'EXIT') ||
              (securityFilter.repeat && st === 'REPEAT_SOLVE')
            );
          })
        );
      });
    }

    return list;
  }, [
    teamMap,
    normalizedSearch,
    activeTab,
    levelFilter,
    typeFilter,
    languageFilter,
    securityFilter,
  ]);

  const baseLbRows = useMemo(() => {
    const leaderboardLevels: Array<'L1' | 'L2' | 'L3'> =
      levelFilter === 'ALL' ? ['L1', 'L2', 'L3'] : [levelFilter as 'L1' | 'L2' | 'L3'];

    const sourceTeams =
      levelFilter === 'ALL'
        ? Object.values(teamMap)
        : Object.values(teamMap).filter((t) => {
            const lvlKey = levelFilter as 'L1' | 'L2' | 'L3';
            return (
              (t.levels[lvlKey] && t.levels[lvlKey].length > 0) ||
              teamMatchesLevel(t.missions, t.mission, levelFilter)
            );
          });

    const rows = sourceTeams.map((t) => {
      const solvedEvents: Array<{ puzzleId: number; timestamp: number; order: number }> = [];
      let solveOrder = 0;
      let totalHints = 0;
      let nonSyntheticTabs = 0;
      let syntheticMaxTabs = 0;
      let pointsFromRecords = 0;
      let solveSecondsFromRecords = 0;
      let hasPointData = false;
      let latestTimestamp = '';
      let latestTimestampMs = -1;
      let hasHint = false;
      let hasMalpractice = false;
      let hasExit = false;
      let hasRepeat = false;
      let latestScore = 0;

      leaderboardLevels.forEach((l) => {
        const recs = t.levels[l];
        if (!Array.isArray(recs)) return;
        recs.forEach((r) => {
          const st = String(r.status || '').trim().toUpperCase();
          if (st === 'SOLVED' || st === 'REPEAT_SOLVE') {
            const puzzleId = Math.floor(Number(r.puzzleId));
            if (puzzleId > 0) {
              const timestamp = Date.parse(r.timestamp || '');
              solvedEvents.push({
                puzzleId,
                timestamp: Number.isFinite(timestamp) ? timestamp : Number.MAX_SAFE_INTEGER,
                order: solveOrder++,
              });
            }
          }
          if (st === 'EXIT') hasExit = true;
          if (st === 'REPEAT_SOLVE') hasRepeat = true;
          if (r.hintUsed) {
            totalHints++;
            hasHint = true;
          }
          const rowTabs = Math.max(0, r.tabSwitches || 0);
          if (r.isSynthetic) {
            syntheticMaxTabs = Math.max(syntheticMaxTabs, rowTabs);
          } else {
            nonSyntheticTabs += rowTabs;
          }
          if (rowTabs > 0) hasMalpractice = true;

          if (st === 'SOLVED' || st === 'REPEAT_SOLVE' || st === 'EXIT') {
            pointsFromRecords += Number(r.points || 0);
            hasPointData = true;
            solveSecondsFromRecords += Math.max(0, Number(r.solveSeconds || 0));
          }

          const recordTimestamp = r.timestamp || '';
          const ms = recordTimestamp ? Date.parse(recordTimestamp) : NaN;
          if (Number.isFinite(ms) && ms >= latestTimestampMs) {
            latestTimestampMs = ms;
            latestTimestamp = recordTimestamp;
            latestScore = Number(r.totalScore || 0);
          }
        });
      });

      solvedEvents.sort((a, b) => a.timestamp - b.timestamp || a.order - b.order);
      const solvedPuzzles = Array.from(new Set(solvedEvents.map((event) => event.puzzleId)));
      const solved = solvedPuzzles.length;
      const solvedEndPuzzleIds = solvedPuzzles.filter(
        (pid) => puzzleRevealModeById[pid] === 'end_celebration'
      );
      const solvedMiniPuzzleIds = solvedPuzzles.filter(
        (pid) => puzzleRevealModeById[pid] === 'mini_celebration'
      );
      const solvedMapPuzzleIds = solvedPuzzles.filter(
        (pid) => puzzleRevealModeById[pid] === 'map_celebration'
      );
      const hasEndCelebrationSolved = solvedEndPuzzleIds.length > 0;
      const hasMiniCelebrationSolved = solvedMiniPuzzleIds.length > 0;
      const hasMapCelebrationSolved = solvedMapPuzzleIds.length > 0;
      const hasAnyCelebrationSolved =
        hasEndCelebrationSolved || hasMiniCelebrationSolved || hasMapCelebrationSolved;
      if (!latestTimestamp) latestTimestamp = t.regTime || '';
      const useAuthoritativeOverall = levelFilter === 'ALL' && Boolean(t.hasAuthoritativeScore);
      const totalTabs = useAuthoritativeOverall
        ? Math.max(nonSyntheticTabs, t.authoritativeTabSwitches ?? 0)
        : Math.max(nonSyntheticTabs, syntheticMaxTabs);
      if (totalTabs > 0) hasMalpractice = true;
      const pts = useAuthoritativeOverall
        ? Math.round(Number(t.authoritativeScore ?? 0) * 100) / 100
        : hasPointData
          ? Math.round(pointsFromRecords * 100) / 100
          : Math.round(latestScore * 100) / 100;
      if (useAuthoritativeOverall && pts !== 0) {
        hasPointData = true;
      }
      const totalSolveSeconds =
        levelFilter === 'ALL'
          ? Math.max(solveSecondsFromRecords, Number(t.totalSolveSeconds || 0))
          : solveSecondsFromRecords;

      return {
        name: t.name,
        teamName: t.teamName,
        email: t.email,
        language: t.language || 'PYTHON',
        registered: t.registered,
        tid: t.tid || '-',
        timestamp: latestTimestamp,
        solved,
        solvedPuzzleIds: solvedPuzzles,
        solvedEndPuzzleIds,
        solvedMiniPuzzleIds,
        solvedMapPuzzleIds,
        hasEndCelebrationSolved,
        hasMiniCelebrationSolved,
        hasMapCelebrationSolved,
        hasAnyCelebrationSolved,
        totalHints,
        totalTabs,
        totalSolveSeconds,
        pts,
        hasPointData,
        mission: t.mission,
        missions: t.missions,
        aliases: t.aliases,
        hasHint,
        hasMalpractice,
        hasExit,
        hasRepeat,
      };
    });

    rows.sort(
      (a, b) =>
        b.pts - a.pts ||
        (a.solved > 0 && b.solved > 0 && a.totalSolveSeconds !== b.totalSolveSeconds
          ? a.totalSolveSeconds - b.totalSolveSeconds
          : 0) ||
        b.solved - a.solved ||
        a.name.localeCompare(b.name) ||
        a.tid.localeCompare(b.tid, undefined, { numeric: true })
    );
    return rows;
  }, [teamMap, levelFilter, puzzleRevealModeById]);

  const lbRows = useMemo(() => {
    let rows = baseLbRows;
    if (normalizedSearch) {
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(normalizedSearch) ||
          r.teamName.toLowerCase().includes(normalizedSearch) ||
          r.aliases.some((a) => a.toLowerCase().includes(normalizedSearch)) ||
          String(r.email || '').toLowerCase().includes(normalizedSearch) ||
          String(r.tid || '').toLowerCase().includes(normalizedSearch)
      );
    }
    if (typeFilter !== 'ALL') {
      rows = rows.filter((r) => teamMatchesTypeFilter(r.missions, r.mission, typeFilter));
    }
    if (languageFilter !== 'ALL') {
      rows = rows.filter((r) => normalizeLanguageFilterValue(r.language) === languageFilter);
    }
    if (celebrationFilter === 'ANY') {
      rows = rows.filter((r) => r.hasAnyCelebrationSolved);
    } else if (celebrationFilter === 'END') {
      rows = rows.filter((r) => r.hasEndCelebrationSolved);
    } else if (celebrationFilter === 'MINI') {
      rows = rows.filter((r) => r.hasMiniCelebrationSolved);
    } else if (celebrationFilter === 'MAP') {
      rows = rows.filter((r) => r.hasMapCelebrationSolved);
    }
    if (securityFilter.hint) rows = rows.filter((r) => r.hasHint);
    if (securityFilter.malpractice) rows = rows.filter((r) => r.hasMalpractice);
    if (securityFilter.exit || securityFilter.repeat) {
      rows = rows.filter(
        (r) => (securityFilter.exit && r.hasExit) || (securityFilter.repeat && r.hasRepeat)
      );
    }
    return rows;
  }, [baseLbRows, normalizedSearch, typeFilter, languageFilter, celebrationFilter, securityFilter]);

  const filteredSummary = useMemo(
    () => ({
      registeredCount: lbRows.filter((row) => row.registered).length,
      teamCount: lbRows.length,
      totalSolved: lbRows.reduce((sum, row) => sum + row.solved, 0),
      flaggedTabCount: lbRows.filter((row) => row.totalTabs > 0).length,
    }),
    [lbRows]
  );

  const levelAssertRows = useMemo(() => {
    if (activeTab !== 'LOGS') return [];
    const hasRowFilter =
      typeFilter !== 'ALL' ||
      celebrationFilter !== 'ALL' ||
      securityFilter.hint ||
      securityFilter.malpractice ||
      securityFilter.exit ||
      securityFilter.repeat;
    const rows: Array<{ team: TeamMapRecord; record: LevelRecord; level: 'L1' | 'L2' | 'L3' }> = [];
    filteredStandardTeams.forEach((team) => {
      const levels: Array<'L1' | 'L2' | 'L3'> =
        levelFilter === 'ALL' ? ['L1', 'L2', 'L3'] : [levelFilter as 'L1' | 'L2' | 'L3'];
      const records = levels.flatMap((level) =>
        team.levels[level].map((record) => ({ record, level }))
      );
      const chronologicalRecs = records.sort((a, b) => {
          const aTime = Date.parse(a.record.timestamp || '');
          const bTime = Date.parse(b.record.timestamp || '');
          const aValid = Number.isFinite(aTime);
          const bValid = Number.isFinite(bTime);
          if (aValid && bValid && aTime !== bTime) return aTime - bTime;
          if (aValid !== bValid) return aValid ? -1 : 1;
          return a.record.puzzleId - b.record.puzzleId;
        });
      chronologicalRecs.forEach(({ record: r, level }) => {
          if (hasRowFilter) {
            if (typeFilter !== 'ALL' && !missionMatchesFilter(r.mission, typeFilter)) return;
            if (celebrationFilter !== 'ALL') {
              const st = String(r.status || '').trim().toUpperCase();
              const isSolvedRow = st === 'SOLVED' || st === 'REPEAT_SOLVE';
              if (!isSolvedRow) return;
              const mode = puzzleRevealModeById[r.puzzleId] || 'normal';
              if (
                celebrationFilter === 'ANY' &&
                mode !== 'end_celebration' &&
                mode !== 'mini_celebration' &&
                mode !== 'map_celebration'
              ) {
                return;
              }
              if (celebrationFilter === 'END' && mode !== 'end_celebration') return;
              if (celebrationFilter === 'MINI' && mode !== 'mini_celebration') return;
              if (celebrationFilter === 'MAP' && mode !== 'map_celebration') return;
            }
            if (securityFilter.hint && !r.hintUsed) return;
            if (securityFilter.malpractice && (r.tabSwitches || 0) <= 0) return;
            if (securityFilter.exit || securityFilter.repeat) {
              const st = String(r.status || '').trim().toUpperCase();
              const statusMatch =
                (securityFilter.exit && st === 'EXIT') ||
                (securityFilter.repeat && st === 'REPEAT_SOLVE');
              if (!statusMatch) return;
            }
          }
          rows.push({ team, record: r, level });
        });
    });
    return rows;
  }, [
    filteredStandardTeams,
    activeTab,
    typeFilter,
    celebrationFilter,
    puzzleRevealModeById,
    securityFilter,
    levelFilter,
  ]);

  useEffect(() => {
    setTablePage(1);
  }, [
    activeTab,
    normalizedSearch,
    typeFilter,
    levelFilter,
    languageFilter,
    celebrationFilter,
    securityFilter,
  ]);

  const sortedRegMissionRows = useMemo(() => {
    if (activeTab !== 'REG') return [];
    const rows = filteredStandardTeams.flatMap((team, teamIdx) => {
      const missions =
        team.missions && team.missions.length > 0 ? team.missions : ['UNASSIGNED'];
      return missions
        .filter(
          (mission) =>
            (levelFilter === 'ALL' || matchesLevel(mission, levelFilter)) &&
            (typeFilter === 'ALL' || missionMatchesFilter(mission, typeFilter))
        )
        .map((mission) => ({
          team,
          mission,
          rowKey: `${team.tid || `NOTID_${teamIdx}`}-${team.name}-${mission}`,
        }));
    });
    rows.sort(
      (a, b) =>
        a.team.name.localeCompare(b.team.name) ||
        a.team.tid.localeCompare(b.team.tid, undefined, { numeric: true }) ||
        a.mission.localeCompare(b.mission)
    );
    return rows;
  }, [activeTab, filteredStandardTeams, levelFilter, typeFilter]);

  const activeTableTotalRows =
    activeTab === 'LB'
      ? lbRows.length
      : activeTab === 'REG'
        ? sortedRegMissionRows.length
        : levelAssertRows.length;

  const totalTablePages = Math.max(1, Math.ceil(activeTableTotalRows / ROWS_PER_PAGE));
  const safeTablePage = Math.min(Math.max(1, tablePage), totalTablePages);
  const tableStartIdx = (safeTablePage - 1) * ROWS_PER_PAGE;

  const pagedLbRows = useMemo(
    () => lbRows.slice(tableStartIdx, tableStartIdx + ROWS_PER_PAGE),
    [lbRows, tableStartIdx]
  );
  const pagedRegMissionRows = useMemo(
    () => sortedRegMissionRows.slice(tableStartIdx, tableStartIdx + ROWS_PER_PAGE),
    [sortedRegMissionRows, tableStartIdx]
  );
  const pagedLevelAssertRows = useMemo(
    () => levelAssertRows.slice(tableStartIdx, tableStartIdx + ROWS_PER_PAGE),
    [levelAssertRows, tableStartIdx]
  );

  const hasActiveFilters =
    searchTerm.trim() !== '' ||
    typeFilter !== 'ALL' ||
    levelFilter !== 'ALL' ||
    languageFilter !== 'ALL' ||
    celebrationFilter !== 'ALL' ||
    securityFilter.hint ||
    securityFilter.malpractice ||
    securityFilter.exit ||
    securityFilter.repeat;

  const clearAllFilters = () => {
    setSearchTerm('');
    setTypeFilter('ALL');
    setLevelFilter('ALL');
    setLanguageFilter('ALL');
    setCelebrationFilter('ALL');
    setSecurityFilter({ hint: false, malpractice: false, exit: false, repeat: false });
  };

  const handleAdminLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidateEmail = adminEmailInput.trim().toLowerCase();
    const candidatePass = passwordInput.trim();
    if (!candidateEmail || !candidatePass) {
      setAuthError('Enter both Admin Email ID and Password.');
      return;
    }
    if (!isValidEmail(candidateEmail)) {
      setAuthError('Enter a valid email address.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    try {
      const ok = await verifyAdminCredentials(candidateEmail, candidatePass);
      if (!ok) {
        setAuthError('Invalid admin email or password.');
        setIsAdmin(false);
        return;
      }
      const sessionToken = getActiveAdminSessionToken();
      const nextSession = {
        email: candidateEmail,
        password: sessionToken ? '' : candidatePass,
      };
      nextSinceRowRef.current = 2;
      lastPollEpochRef.current = 0;
      setAdminSession(nextSession);
      setAdminSessionCredential(sessionToken || '');
      setAdminEmailInput('');
      setPasswordInput('');
      setIsAdmin(true);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to verify admin credentials.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminLogout = () => {
    clearActiveAdminSession(true);
    clearPersistedAdminSession();
    setAdminSession({ email: '', password: '' });
    setAdminSessionCredential('');
    setIsAdmin(false);
    setLiveLogs([]);
    setTeamProgressRows([]);
    setSyncErrorNotice(null);
    nextSinceRowRef.current = 2;
    lastPollEpochRef.current = 0;
  };

  const toggleAutoRefresh = () => {
    setAutoRefresh((prev) => {
      const next = !prev;
      if (next) {
        setSystemStatusText('Connected');
        setSystemStateKind('ok');
      } else {
        setSystemStatusText('Paused');
        setSystemStateKind('paused');
      }
      return next;
    });
  };

  const handleNewStart = () => {
    setConfirmMode('none');
    setSyncErrorNotice(null);
    setSystemStatusText('Refreshing...');
    setSystemStateKind('paused');
    window.setTimeout(() => {
      fetchAdminLogs(adminKey, 2)
        .then((res) => {
          lastPollEpochRef.current = res.epoch;
          nextSinceRowRef.current = Math.max(2, res.nextSinceRow);
          setLiveLogs(res.logs);
          setTeamProgressRows(res.teamProgress);
          setSyncErrorNotice(null);
          setLastUpdatedText(
            `Updated ${new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}`
          );
          setSystemStatusText(autoRefresh ? 'Connected' : 'Paused');
          setSystemStateKind(autoRefresh ? 'ok' : 'paused');
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : 'Unable to refresh telemetry.';
          setSyncErrorNotice(msg);
          setSystemStatusText(/unauthorized/i.test(msg) ? 'Auth mismatch' : 'Refresh error');
          setSystemStateKind('error');
        });
    }, 150);
  };

  const handleResetEverything = async () => {
    if (!adminKey) return;
    const enteredPass = resetPasswordInput.trim();
    if (!enteredPass) {
      setResetPasswordError('Enter your admin password to confirm reset.');
      return;
    }

    setResetting(true);
    setResetPasswordError('');

    try {
      let passwordValid = false;
      let freshToken = '';
      if (adminSession.email) {
        try {
          passwordValid = await verifyAdminCredentials(adminSession.email, enteredPass);
          if (passwordValid) {
            freshToken = getActiveAdminSessionToken() || '';
            setAdminSession((prev) => ({
              ...prev,
              password: freshToken ? '' : enteredPass,
            }));
            setAdminSessionCredential(freshToken);
          }
        } catch (error) {
          setResetPasswordError(
            error instanceof Error
              ? error.message
              : 'Could not verify your password. Check your connection and try again.'
          );
          setResetting(false);
          return;
        }
      }

      if (!passwordValid) {
        setResetPasswordError('Incorrect admin password.');
        setResetting(false);
        return;
      }

      resetGenRef.current += 1;
      setSystemStatusText('Clearing...');
      setSystemStateKind('error');
      setLastUpdatedText('Clearing event data...');

      const nextEpoch = await adminResetAllData(adminKey, clearCustomCatalog);
      setConfirmMode('none');
      setResetPasswordInput('');
      setResetPasswordError('');
      nextSinceRowRef.current = 2;
      lastPollEpochRef.current = nextEpoch;
      setLiveLogs([]);
      setTeamProgressRows([]);
      setTablePage(1);
      await reloadCatalog(adminKey);
      setClearCustomCatalog(false);
      setSystemStatusText('Reset complete');
      setSystemStateKind('ok');
      setLastUpdatedText('Event & penalty data cleared');
      window.setTimeout(() => {
        setSystemStatusText(autoRefresh ? 'Connected' : 'Paused');
        setSystemStateKind(autoRefresh ? 'ok' : 'paused');
      }, 2500);
    } catch (err) {
      console.error('Reset failed:', err);
      const errMsg = err instanceof Error ? err.message : 'Permission or network error';
      setResetPasswordError(errMsg);
      setSystemStatusText('Reset failed');
      setSystemStateKind('error');
      setLastUpdatedText(errMsg);
    } finally {
      setResetting(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Timestamp',
      'Action',
      'Level',
      'TID',
      'TeamName',
      'Email',
      'Mission',
      'Language',
      'PuzzleID',
      'Status',
      'WrongAttempts',
      'TabSwitches',
      'HintUsed',
      'SolveSeconds',
      'Points',
      'TotalScore',
    ];
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? '');
      const neutralized = /^[\t\r\n ]*[=+\-@]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const rows = liveLogs.map((l) =>
      [
        l.timestamp,
        l.action,
        l.level,
        l.tid,
        l.teamName,
        l.email || '',
        l.mission,
        l.language,
        l.puzzleId,
        l.status,
        l.wrongAttempts,
        l.tabSwitches,
        l.hintUsed ? '1' : '0',
        l.solveSeconds,
        l.points,
        l.totalScore,
      ]
        .map(escapeCsv)
        .join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pykachu-go-telemetry-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const tabIcon = (tab: AdminTab) => {
    switch (tab) {
      case 'REG':
        return <ClipboardList className="w-4 h-4 shrink-0" />;
      case 'LB':
        return <Trophy className="w-4 h-4 shrink-0" />;
      case 'LOGS':
        return <Layers className="w-4 h-4 shrink-0" />;
      case 'CREATE':
        return <Database className="w-4 h-4 shrink-0" />;
      case 'TIMER':
        return <ShieldAlert className="w-4 h-4 shrink-0" />;
      case 'MAP':
        return <Compass className="w-4 h-4 shrink-0" />;
      case 'ADMINS':
        return <ShieldCheck className="w-4 h-4 shrink-0" />;
      case 'ATTACKS':
        return <Sparkles className="w-4 h-4 shrink-0" />;
    }
  };

  const attentionAlertCount = blockedTeamsCount + deviceLockBadgeCount;

  const liveNavTabs: AdminTab[] = ['REG', 'LB', 'LOGS'];
  const creatorNavTabs: { mode: CreatorMode; label: string; Icon: React.ElementType; count?: number }[] = [
    { mode: 'TEAM', label: 'Teams', Icon: Users, count: teams.length },
    { mode: 'PUZZLE', label: 'Puzzles', Icon: PuzzleIcon, count: puzzles.length },
    { mode: 'MEME', label: 'Memes', Icon: Film, count: memes.length },
    { mode: 'QR', label: 'QR Builder', Icon: QrCode },
  ];

  return (
    <div className="admin-viewport">
      {/* Organizer Sign-In Gate */}
      {!isAdmin && (
        <div
          id="adminAuthModal"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#090D16] px-3 sm:px-4 py-4 sm:py-6"
        >
          <form
            onSubmit={handleAdminLoginSubmit}
            className="my-auto w-full max-w-sm rounded-xl border border-slate-800 bg-[#0E1420] p-5 sm:p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2.5 mb-2">
              <img
                src="/assets/img/pokeball.svg"
                alt=""
                className="w-5 h-5 object-contain"
              />
              <span className="text-sm font-semibold text-white">Pykachu Go</span>
            </div>
            <h1 className="text-xl font-semibold text-white tracking-tight">
              Organizer Sign In
            </h1>
            <p className="mt-1.5 text-sm text-slate-400">
              Sign in with your organizer email address and password.
            </p>

            <div className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="adminEmailInput"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Admin Email ID
                </label>
                <input
                  type="email"
                  id="adminEmailInput"
                  value={adminEmailInput}
                  onChange={(e) => setAdminEmailInput(e.target.value)}
                  placeholder="admin@pykachu.go"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={authChecking || authBusy}
                  className="w-full h-11 rounded-lg border border-slate-800 bg-[#090D16] px-3.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="adminPasswordInput"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Password
                </label>
                <input
                  type="password"
                  id="adminPasswordInput"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  disabled={authChecking || authBusy}
                  className="w-full h-11 rounded-lg border border-slate-800 bg-[#090D16] px-3.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            {authError && (
              <p
                id="adminAuthError"
                className="mt-3 text-xs text-rose-400 bg-rose-950/30 border border-rose-500/30 rounded-lg px-3 py-2"
              >
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={authChecking || authBusy}
              className="mt-5 w-full h-11 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {authChecking
                ? 'Checking session...'
                : authBusy
                  ? 'Verifying...'
                  : 'Sign In'}
            </button>

            <a
              href="/"
              className="mt-4 block text-center text-xs text-slate-400 hover:text-white transition-colors"
            >
              Return to Pokédex Terminal
            </a>
          </form>
        </div>
      )}

      {/* Confirmation Modals */}
      {confirmMode !== 'none' && (
        <div
          ref={confirmDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="adminConfirmTitle"
          tabIndex={-1}
          className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-slate-950/85 backdrop-blur-sm p-3 sm:p-4"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (resetting) return;
              if (confirmMode === 'new_start') handleNewStart();
              else if (confirmMode === 'reset_1') {
                setResetPasswordInput('');
                setResetPasswordError('');
                setConfirmMode('reset_2');
              } else {
                void handleResetEverything();
              }
            }}
            className="my-auto max-h-[calc(100dvh-1.5rem)] overflow-y-auto w-full max-w-sm rounded-xl border border-slate-800 bg-[#0E1420] p-5 sm:p-6 shadow-2xl fade-in"
          >
            <h3 id="adminConfirmTitle" className="text-base font-semibold text-white">
              {confirmMode === 'new_start'
                ? 'Refresh Telemetry Feed?'
                : confirmMode === 'reset_1'
                  ? 'Reset Event Data?'
                  : 'Confirm Permanent Reset'}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              {confirmMode === 'new_start'
                ? 'Reloads live telemetry logs from the backend for the current session.'
                : confirmMode === 'reset_1'
                  ? 'Clears all telemetry logs, team scores, hint usage, penalty timers, tab-switch counts, team blocks, and player progress across local storage and Supabase.'
                  : 'Every team’s saved score, progress, penalties, blocks, and logs will be erased for a fresh game start and the event epoch will advance. This action cannot be undone.'}
            </p>
            {(confirmMode === 'reset_1' || confirmMode === 'reset_2') && (
              <label className="mt-4 flex items-start gap-2.5 rounded-lg border border-slate-800 bg-[#090D16] p-3 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={clearCustomCatalog}
                  disabled={resetting}
                  onChange={(e) => setClearCustomCatalog(e.target.checked)}
                  className="mt-0.5 accent-rose-500"
                />
                <span>Also clear custom Creator Studio edits (teams, puzzles &amp; memes)</span>
              </label>
            )}
            {confirmMode === 'reset_2' && (
              <div className="mt-4 space-y-1.5">
                <label
                  htmlFor="resetAdminPasswordInput"
                  className="block text-xs font-medium text-slate-300"
                >
                  Admin Password ({adminSession.email || 'Organizer'})
                </label>
                <input
                  type="password"
                  id="resetAdminPasswordInput"
                  value={resetPasswordInput}
                  onChange={(e) => {
                    setResetPasswordInput(e.target.value);
                    if (resetPasswordError) setResetPasswordError('');
                  }}
                  placeholder="Enter your admin password"
                  autoComplete="current-password"
                  autoFocus
                  disabled={resetting}
                  className="w-full h-10 rounded-lg border border-slate-800 bg-[#090D16] px-3 text-xs text-white placeholder-slate-500 focus:border-rose-500 focus:outline-none"
                />
                {resetPasswordError && (
                  <p className="text-xs text-rose-400">{resetPasswordError}</p>
                )}
              </div>
            )}
            <div className="mt-5 flex gap-2.5">
              <button
                ref={confirmCancelButtonRef}
                type="button"
                disabled={resetting}
                onClick={() => {
                  setClearCustomCatalog(false);
                  setResetPasswordInput('');
                  setResetPasswordError('');
                  setConfirmMode('none');
                }}
                className="flex-1 h-10 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetting || (confirmMode === 'reset_2' && !resetPasswordInput.trim())}
                className={`flex-1 h-10 rounded-lg text-xs font-medium text-white cursor-pointer disabled:opacity-50 ${
                  confirmMode === 'new_start'
                    ? 'bg-indigo-600 hover:bg-indigo-500'
                    : 'bg-rose-600 hover:bg-rose-500'
                }`}
              >
                {confirmMode === 'new_start'
                  ? 'Refresh Now'
                  : confirmMode === 'reset_1'
                    ? 'Continue'
                    : resetting
                      ? 'Verifying...'
                      : 'Reset Everything'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Workspace Shell: Clean 240px Sidebar + Main Content */}
      <div className="flex flex-1 min-h-[100dvh]">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-60 shrink-0 flex-col justify-between bg-[#0B101B] border-r border-slate-800/80">
          <div className="p-5 space-y-7">
            {/* Brand Zone (Single Line) */}
            <div className="flex items-center gap-2.5 px-2">
              <img
                src="/assets/img/pokeball.svg"
                alt=""
                className="w-5 h-5 object-contain shrink-0"
              />
              <span className="text-base font-semibold text-white tracking-tight whitespace-nowrap">
                Pykachu Go
              </span>
            </div>

            {/* Navigation Groups */}
            <nav className="space-y-6" aria-label="Console Navigation">
              <div>
                <div className="px-2.5 mb-2 text-[11px] font-medium text-slate-500">
                  Live Monitor
                </div>
                <div className="space-y-1">
                  {liveNavTabs.map((tab) => {
                    const active = activeTab === tab;
                    const badgeCount =
                      tab === 'REG'
                        ? registeredCount
                        : tab === 'LB'
                          ? lbRows.length
                          : undefined;
                    return (
                      <button
                        key={tab}
                        type="button"
                        id={`tab-${tab}`}
                        onClick={() => setActiveTab(tab)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-indigo-600/15 text-indigo-300'
                            : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {tabIcon(tab)}
                          <span className="truncate">{TAB_META[tab].label}</span>
                        </span>
                        {badgeCount !== undefined && (
                          <span className="font-mono tabular-nums text-[11px] text-slate-500">
                            {badgeCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="px-2.5 mb-2 text-[11px] font-medium text-slate-500">
                  Event Controls
                </div>
                <div className="space-y-1">
                  <button
                    type="button"
                    id="tab-TIMER"
                    onClick={() => {
                      setControlInitialFilter(undefined);
                      setActiveTab('TIMER');
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      activeTab === 'TIMER'
                        ? 'bg-emerald-600/15 text-emerald-300'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Clock className="w-4 h-4 shrink-0" />
                      <span className="truncate">{TAB_META.TIMER.label}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      {attentionAlertCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded font-mono tabular-nums text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/35">
                          {attentionAlertCount}
                        </span>
                      )}
                      <span
                        className={`font-mono tabular-nums text-[11px] ${
                          globalTimerCfg.enabled
                            ? globalTimerCfg.durationSeconds <= 0
                              ? 'text-rose-400'
                              : 'text-emerald-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {globalTimerCfg.enabled
                          ? `${Math.max(0, Math.round(globalTimerCfg.durationSeconds / 60))}m`
                          : 'Off'}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    id="tab-MAP"
                    onClick={() => setActiveTab('MAP')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      activeTab === 'MAP'
                        ? 'bg-cyan-600/15 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Compass className="w-4 h-4 shrink-0" />
                      <span className="truncate">{TAB_META.MAP.label}</span>
                    </span>
                    <span
                      className={`font-mono tabular-nums text-[11px] ${
                        mapConfigState.enabled ? 'text-cyan-400' : 'text-slate-500'
                      }`}
                    >
                      {mapConfigState.totalFragments}p
                    </span>
                  </button>
                </div>
              </div>

              <div>
                <div className="px-2.5 mb-2 text-[11px] font-medium text-slate-500">
                  Catalog &amp; Tools
                </div>
                <div className="space-y-1">
                  {creatorNavTabs.map(({ mode, label, Icon, count }) => {
                    const active = activeTab === 'CREATE' && creatorMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        id={`catalog-tab-${mode}`}
                        onClick={() => {
                          setCreatorMode(mode);
                          setActiveTab('CREATE');
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-indigo-600/15 text-indigo-300'
                            : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{label}</span>
                        </span>
                        {count !== undefined && <span className="font-mono tabular-nums text-[11px] text-slate-500">{count}</span>}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    id="tab-ATTACKS"
                    onClick={() => setActiveTab('ATTACKS')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      activeTab === 'ATTACKS'
                        ? 'bg-indigo-600/15 text-indigo-300'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      {tabIcon('ATTACKS')}
                      <span className="truncate">{TAB_META.ATTACKS.label}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {MAX_ATTACK_ID}
                    </span>
                  </button>
                  <button
                    type="button"
                    id="tab-ADMINS"
                    onClick={() => setActiveTab('ADMINS')}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      activeTab === 'ADMINS'
                        ? 'bg-indigo-600/15 text-indigo-300'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      {tabIcon('ADMINS')}
                      <span className="truncate">{TAB_META.ADMINS.label}</span>
                    </span>
                  </button>
                </div>
              </div>
            </nav>
          </div>

          {/* Sidebar Bottom Controls */}
          <div className="p-4 border-t border-slate-800/80 space-y-3">
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setConfirmMode('new_start')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-slate-800/50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                <span>Refresh Feed</span>
              </button>

              <button
                type="button"
                disabled={resetting}
                onClick={() => setConfirmMode('reset_1')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Reset Event Data</span>
              </button>
            </div>

            <div className="pt-3 border-t border-slate-800/60 flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200 truncate">
                  {adminSession.email || 'Organizer'}
                </div>
              </div>
              <button
                type="button"
                onClick={handleAdminLogout}
                className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Top Bar Contract: Single Clean Row */}
          <header className="h-14 sm:h-16 px-3 sm:px-6 lg:px-8 border-b border-slate-800/80 bg-[#090D16] flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30">
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline">Console</span>
              <span className="text-slate-600 hidden sm:inline">/</span>
              <h1 className="font-semibold text-white truncate">
                {TAB_META[activeTab].label}
              </h1>
            </div>

            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
              <span className="hidden md:inline text-xs text-slate-500 whitespace-nowrap" id="lastUpdated">
                {lastUpdatedText}
              </span>

              <button
                type="button"
                onClick={toggleAutoRefresh}
                className="h-9 px-2.5 sm:px-3 rounded-lg border border-slate-800 bg-[#0E1420] hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title={autoRefresh ? 'Pause automatic updates' : 'Resume automatic updates'}
              >
                {autoRefresh ? (
                  <Pause className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span className="sm:hidden">{autoRefresh ? 'Sync' : 'Paused'}</span>
                <span className="hidden sm:inline">{autoRefresh ? 'Auto-sync: On' : 'Paused'}</span>
              </button>

              {activeTab !== 'CREATE' && activeTab !== 'TIMER' && activeTab !== 'MAP' && activeTab !== 'ATTACKS' && activeTab !== 'ADMINS' && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="h-9 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Export CSV</span>
                  <span className="sm:hidden">CSV</span>
                </button>
              )}

              {/* Mobile Sign Out / Reset quick actions */}
              <button
                type="button"
                onClick={handleAdminLogout}
                className="lg:hidden h-9 px-2.5 rounded-lg border border-slate-800 bg-[#0E1420] text-slate-300 hover:text-white inline-flex items-center cursor-pointer"
                aria-label="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </header>

          {/* Mobile Navigation Bar */}
          <div className="lg:hidden px-3 sm:px-4 py-2.5 border-b border-slate-800/80 bg-[#0B101B] flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
            {liveNavTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  activeTab === tab
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
                }`}
              >
                {TAB_META[tab].shortLabel}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setControlInitialFilter(undefined);
                setActiveTab('TIMER');
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'TIMER'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
              }`}
            >
              <span>{TAB_META.TIMER.shortLabel}</span>
              {attentionAlertCount > 0 && (
                <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-rose-500/25 text-rose-200">
                  {attentionAlertCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('MAP')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'MAP'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
              }`}
            >
              {TAB_META.MAP.shortLabel}
            </button>
            {creatorNavTabs.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setCreatorMode(mode);
                  setActiveTab('CREATE');
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  activeTab === 'CREATE' && creatorMode === mode
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setActiveTab('ATTACKS')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'ATTACKS'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
              }`}
            >
              {TAB_META.ATTACKS.shortLabel}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ADMINS')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'ADMINS'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200 bg-slate-900/60'
              }`}
            >
              {TAB_META.ADMINS.shortLabel}
            </button>
          </div>

          {/* Workspace Body */}
          <main className="flex-1 max-w-[1360px] w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4 sm:space-y-6">
            {/* Section Context Header */}
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  {activeTab === 'CREATE'
                    ? creatorNavTabs.find((item) => item.mode === creatorMode)?.label
                    : TAB_META[activeTab].label}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {activeTab === 'CREATE'
                    ? 'Manage catalog entries, imports, QR codes, and exports.'
                    : TAB_META[activeTab].description}
                </p>
              </div>

              {/* Mobile-only Reset / Refresh Actions */}
              <div className="flex lg:hidden items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmMode('new_start')}
                  className="px-3 py-1.5 rounded-lg border border-slate-800 bg-[#0E1420] text-xs text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmMode('reset_1')}
                  className="px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-950/20 text-xs text-rose-400 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {syncErrorNotice && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/35 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200"
              >
                <span className="min-w-0 break-words">{syncErrorNotice}</span>
                <button
                  type="button"
                  onClick={() => setSyncErrorNotice(null)}
                  className="shrink-0 rounded p-1 text-rose-300 hover:bg-rose-900/40 hover:text-white cursor-pointer"
                  aria-label="Dismiss error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {activeTab === 'ATTACKS' ? (
              <Suspense fallback={<AdminPanelFallback />}>
                <AdminAttackLabPanel />
              </Suspense>
            ) : activeTab === 'TIMER' ? (
              <Suspense fallback={<AdminPanelFallback />}>
                <AdminTeamControlsPanel
                  adminKey={adminKey}
                  teams={teams}
                  teamProgressRows={teamProgressRows}
                  tabSwitchesByTid={tabSwitchesByTid}
                  initialSearchTid={timerFocusTid}
                  initialFilter={controlInitialFilter}
                  onClearInitialFocus={() => {
                    setTimerFocusTid('');
                    setControlInitialFilter(undefined);
                  }}
                  onCatalogUpdated={() => reloadCatalog(adminKey)}
                  onRefreshProgress={() => refreshTeamProgressSnapshot(adminKey)}
                  onDeviceLocksSynced={handleDeviceLocksSynced}
                  onTeamTabSwitchesReset={(resetTid) => {
                    setTeamProgressRows((prev) =>
                      prev.map((row) =>
                        String(row.tid || '').trim().toUpperCase() === resetTid
                          ? { ...row, tabSwitches: 0 }
                          : row
                      )
                    );
                  }}
                  onAllTeamsUnblocked={(unblockedTids) => {
                    const tidSet = new Set(
                      unblockedTids.map((id) => String(id || '').trim().toUpperCase())
                    );
                    setTeams((prev) =>
                      prev.map((t) =>
                        tidSet.size === 0 || tidSet.has(String(t.tid || '').trim().toUpperCase())
                          ? { ...t, isBlocked: false, blockedReason: '', blockedAt: null }
                          : t
                      )
                    );
                    setTeamProgressRows((prev) =>
                      prev.map((row) =>
                        tidSet.size === 0 || tidSet.has(String(row.tid || '').trim().toUpperCase())
                          ? { ...row, tabSwitches: 0 }
                          : row
                      )
                    );
                  }}
                  onTeamTimerUpdated={handleTeamTimerUpdated}
                  onGlobalTimerReset={handleGlobalTimerReset}
                />
              </Suspense>
            ) : activeTab === 'MAP' ? (
              <Suspense fallback={<AdminPanelFallback />}>
                <AdminMapPanel
                  adminKey={adminKey}
                  puzzles={puzzles}
                  onMapConfigUpdated={setMapConfigState}
                />
              </Suspense>
            ) : activeTab === 'ADMINS' ? (
              <Suspense fallback={<AdminPanelFallback />}>
                <AdminAccountsPanel
                  adminEmail={adminSession.email}
                  adminKey={adminKey}
                  onSelfPasswordChanged={(nextPassword) =>
                    verifyAdminCredentials(adminSession.email, nextPassword)
                      .then((ok) => {
                        if (ok) {
                          const token = getActiveAdminSessionToken() || '';
                          setAdminSession((prev) => ({
                            ...prev,
                            password: token ? '' : nextPassword,
                          }));
                          setAdminSessionCredential(token);
                        } else {
                          clearPersistedAdminSession();
                          setAdminSession((prev) => ({ ...prev, password: '' }));
                          setAdminSessionCredential('');
                        }
                      })
                      .catch(() => {
                        clearPersistedAdminSession();
                        setAdminSession((prev) => ({ ...prev, password: '' }));
                        setAdminSessionCredential('');
                      })
                  }
                />
              </Suspense>
            ) : activeTab === 'CREATE' ? (
              <Suspense fallback={<AdminPanelFallback />}>
                <AdminCreatorPanel
                  adminKey={adminKey}
                  teams={teams}
                  memes={memes}
                  puzzles={puzzles}
                  mode={creatorMode}
                  onCatalogUpdated={reloadCatalog}
                />
              </Suspense>
            ) : (
              <>
                {/* Unified Summary Strip */}
                <section
                  aria-label="Event summary"
                  className="rounded-xl border border-slate-800/80 bg-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-px overflow-hidden"
                >
                  <div className="bg-[#0E1420] p-3.5 sm:px-5 sm:py-4 min-w-0">
                    <div className="text-xs text-slate-400 truncate">Registered Teams</div>
                    <div
                      id="teamCount"
                      className="mt-1.5 text-xl sm:text-2xl font-semibold text-white font-mono tabular-nums"
                    >
                      {filteredSummary.registeredCount}
                      <span className="text-sm font-normal text-slate-500">
                        {' '}/ {filteredSummary.teamCount}
                      </span>
                    </div>
                  </div>

                  <div className="bg-[#0E1420] p-3.5 sm:px-5 sm:py-4 min-w-0">
                    <div className="text-xs text-slate-400 truncate">Puzzles Solved</div>
                    <div
                      id="badgeCount"
                      className="mt-1.5 text-xl sm:text-2xl font-semibold text-white font-mono tabular-nums"
                    >
                      {filteredSummary.totalSolved}
                    </div>
                  </div>

                  <div className="bg-[#0E1420] p-3.5 sm:px-5 sm:py-4 min-w-0 flex flex-col justify-between">
                    <div className="text-xs text-slate-400 truncate">Tab Switches &amp; Alerts</div>
                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-xl sm:text-2xl font-semibold text-white font-mono tabular-nums">
                        {filteredSummary.flaggedTabCount}
                      </span>
                      {attentionAlertCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setControlInitialFilter('NEEDS_ACTION');
                            setActiveTab('TIMER');
                          }}
                          className="text-[11px] font-medium text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer whitespace-nowrap"
                        >
                          {attentionAlertCount} alert{attentionAlertCount === 1 ? '' : 's'} →
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bg-[#0E1420] p-3.5 sm:px-5 sm:py-4 min-w-0">
                    <div className="text-xs text-slate-400 truncate">Live Sync</div>
                    <div
                      id="systemStatus"
                      className={`mt-1.5 text-sm sm:text-base font-semibold flex items-center gap-1.5 ${
                        systemStateKind === 'ok'
                          ? 'text-emerald-400'
                          : systemStateKind === 'paused'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      {systemStateKind === 'ok' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <Activity className="w-4 h-4 shrink-0" />
                      )}
                      <span className="truncate">{systemStatusText}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 truncate">{lastUpdatedText}</div>
                  </div>
                </section>

                {/* Clean Two-Row Filter Toolbar */}
                <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative w-full sm:flex-1 sm:min-w-[220px] sm:max-w-sm">
                      <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        id="teamSearch"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="Search team name, TID, or email..."
                        className="w-full h-10 bg-[#090D16] border border-slate-800 text-slate-200 text-xs rounded-lg pl-9 pr-8 focus:outline-none focus:border-indigo-500 transition-colors"
                      />
                      {searchTerm && (
                        <button
                          type="button"
                          onClick={() => setSearchTerm('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                          aria-label="Clear search"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
                      <div className="w-full sm:w-36">
                        <CustomSelect
                          id="typeFilter"
                          size="compact"
                          value={typeFilter}
                          onChange={setTypeFilter}
                          options={typeSelectOptions}
                          placeholder="All Types"
                          playClick={false}
                        />
                      </div>

                      <div className="w-full sm:w-36">
                        <CustomSelect
                          id="levelFilter"
                          size="compact"
                          value={levelFilter}
                          onChange={setLevelFilter}
                          options={levelSelectOptions}
                          placeholder="All Levels"
                          playClick={false}
                        />
                      </div>

                      {(activeTab === 'LB' || activeTab === 'REG') && (
                        <div className="w-full sm:w-36">
                          <CustomSelect
                            id="languageFilter"
                            size="compact"
                            value={languageFilter}
                            onChange={setLanguageFilter}
                            options={[
                              { value: 'ALL', label: 'All Languages' },
                              { value: 'PYTHON', label: 'Python' },
                              { value: 'CPP', label: 'C++' },
                            ]}
                            placeholder="All Languages"
                            playClick={false}
                          />
                        </div>
                      )}

                      {(activeTab === 'LB' || activeTab === 'LOGS') && (
                        <div className="w-full sm:w-44">
                          <CustomSelect
                            id="celebrationFilter"
                            size="compact"
                            value={celebrationFilter}
                            onChange={(val) => setCelebrationFilter(val as CelebrationFilter)}
                            options={[
                              { value: 'ALL', label: 'All Progress' },
                              { value: 'ANY', label: 'Any Celebration' },
                              { value: 'END', label: 'End Celebration' },
                              { value: 'MINI', label: 'Mini Celebration' },
                              { value: 'MAP', label: 'Map Celebration' },
                            ]}
                            placeholder="All Progress"
                            playClick={false}
                          />
                        </div>
                      )}
                    </div>

                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={clearAllFilters}
                        className="h-9 px-3 rounded-lg border border-slate-800 bg-[#090D16] text-xs font-medium text-slate-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset filters</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    {activeTab !== 'REG' ? (
                      <div
                        className="inline-flex flex-wrap items-center gap-0.5 p-1 rounded-lg bg-[#090D16] border border-slate-800/80"
                        role="group"
                        aria-label="Activity flags"
                      >
                        <button
                          type="button"
                          id="filterAll"
                          aria-pressed={
                            !securityFilter.hint &&
                            !securityFilter.malpractice &&
                            !securityFilter.exit &&
                            !securityFilter.repeat
                          }
                          onClick={() =>
                            setSecurityFilter({
                              hint: false,
                              malpractice: false,
                              exit: false,
                              repeat: false,
                            })
                          }
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            !securityFilter.hint &&
                            !securityFilter.malpractice &&
                            !securityFilter.exit &&
                            !securityFilter.repeat
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          All Activity
                        </button>
                        <button
                          type="button"
                          id="filterHint"
                          aria-pressed={securityFilter.hint}
                          onClick={() => setSecurityFilter((current) => ({ ...current, hint: !current.hint }))}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            securityFilter.hint
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Hint Used
                        </button>
                        <button
                          type="button"
                          id="filterMalpractice"
                          aria-pressed={securityFilter.malpractice}
                          onClick={() => setSecurityFilter((current) => ({ ...current, malpractice: !current.malpractice }))}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            securityFilter.malpractice
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Tab Switches
                        </button>
                        <button
                          type="button"
                          id="filterExit"
                          aria-pressed={securityFilter.exit}
                          onClick={() => setSecurityFilter((current) => ({ ...current, exit: !current.exit }))}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            securityFilter.exit
                              ? 'bg-orange-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Exit
                        </button>
                        <button
                          type="button"
                          id="filterRepeat"
                          aria-pressed={securityFilter.repeat}
                          onClick={() => setSecurityFilter((current) => ({ ...current, repeat: !current.repeat }))}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            securityFilter.repeat
                              ? 'bg-amber-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Repeat
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">
                        Showing team registrations locked to a mission and language
                      </span>
                    )}

                    <span className="text-xs font-mono tabular-nums text-slate-400 ml-auto">
                      {activeTableTotalRows} {activeTableTotalRows === 1 ? 'record' : 'records'}
                    </span>
                  </div>
                </section>

                {/* High-Readability Semantic Data Table */}
                <div className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
                  <div className="overflow-x-auto" id="logsContainer">
                    {activeTab === 'LB' ? (
                      lbRows.length === 0 ? (
                        <EmptyTabNotice />
                      ) : (
                        <table className="w-full text-left border-collapse min-w-[880px]">
                          <thead>
                            <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                              <th className="py-3 px-4 w-16">Rank</th>
                              <th className="py-3 px-4 w-24">TID</th>
                              <th className="py-3 px-4">Team Name</th>
                              <th className="py-3 px-4 w-28">Last Active</th>
                              <th className="py-3 px-4 text-right w-20">Solved</th>
                              <th className="py-3 px-4 w-40">Solved Puzzles</th>
                              <th className="py-3 px-4 text-right w-20">Hints</th>
                              <th className="py-3 px-4 text-right w-28">Tab Switches</th>
                              <th className="py-3 px-4 text-right w-28">Total Time</th>
                              <th className="py-3 px-4 text-right w-28">Total Pts</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60 text-xs">
                            {pagedLbRows.map((r, i) => {
                              const rank = tableStartIdx + i + 1;
                              return (
                                <tr
                                  key={`${r.tid}-${r.name}-${i}`}
                                  className="hover:bg-slate-800/30 transition-colors"
                                >
                                  <td className="py-3 px-4 font-mono tabular-nums font-semibold">
                                    {rank <= 3 ? (
                                      <span className="inline-flex items-center gap-1 text-amber-300">
                                        <Award className="w-3.5 h-3.5" />
                                        {rank}
                                      </span>
                                    ) : (
                                      <span className="text-slate-500">{rank}</span>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                                    {r.tid}
                                  </td>
                                  <td className="py-3 px-4 font-medium text-white">
                                    {r.name}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-slate-400">
                                    {formatTime(r.timestamp)}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-200">
                                    {r.solved}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-cyan-300">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span>
                                        {r.solvedPuzzleIds.length > 0
                                          ? `[${r.solvedPuzzleIds.join(', ')}]`
                                          : '-'}
                                      </span>
                                      {r.hasEndCelebrationSolved && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-yellow-500/20 text-yellow-200 border border-yellow-500/40">
                                          End
                                        </span>
                                      )}
                                      {r.hasMiniCelebrationSolved && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/35">
                                          Mini
                                        </span>
                                      )}
                                      {r.hasMapCelebrationSolved && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-cyan-500/15 text-cyan-200 border border-cyan-500/35">
                                          Map
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td
                                    className={`py-3 px-4 font-mono tabular-nums text-right ${
                                      r.totalHints > 0 ? 'text-amber-300' : 'text-slate-600'
                                    }`}
                                  >
                                    {r.totalHints}
                                  </td>
                                  <td
                                    className={`py-3 px-4 font-mono tabular-nums text-right ${
                                      r.totalTabs > 0 ? 'text-rose-400 font-medium' : 'text-slate-600'
                                    }`}
                                  >
                                    {r.totalTabs}
                                  </td>
                                  <td
                                    className={`py-3 px-4 font-mono tabular-nums text-right ${
                                      r.solved > 0 ? 'text-cyan-300' : 'text-slate-600'
                                    }`}
                                  >
                                    {r.solved > 0 ? formatDuration(r.totalSolveSeconds) : '-'}
                                  </td>
                                  <td
                                    className={`py-3 px-4 font-mono tabular-nums text-right font-semibold ${
                                      r.solved > 0 || r.hasPointData || r.pts !== 0
                                        ? r.pts > 0
                                          ? 'text-emerald-400'
                                          : r.pts < 0
                                            ? 'text-rose-400'
                                            : 'text-slate-400'
                                        : 'text-slate-500'
                                    }`}
                                  >
                                    {r.solved > 0 || r.hasPointData || r.pts !== 0 ? formatPoints(r.pts) : '-'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )
                    ) : activeTab === 'REG' ? (
                      sortedRegMissionRows.length === 0 ? (
                        <EmptyTabNotice label="No registered teams yet." />
                      ) : (
                        <table className="w-full text-left border-collapse min-w-[720px]">
                          <thead>
                            <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                              <th className="py-3 px-4 w-16">#</th>
                              <th className="py-3 px-4 w-28">Time</th>
                              <th className="py-3 px-4 w-24">TID</th>
                              <th className="py-3 px-4">Team Name</th>
                              <th className="py-3 px-4">Email ID</th>
                              <th className="py-3 px-4 w-28">Language</th>
                              <th className="py-3 px-4 w-36">Mission</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60 text-xs">
                            {pagedRegMissionRows.map((row, i) => {
                              const team = row.team;
                              const index = tableStartIdx + i;
                              return (
                                <tr
                                  key={row.rowKey}
                                  className="hover:bg-slate-800/30 transition-colors"
                                >
                                  <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                                    {index + 1}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-slate-400">
                                    {formatTime(team.regTime)}
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums text-slate-300 font-medium">
                                    {team.tid || '-'}
                                  </td>
                                  <td className="py-3 px-4 font-medium text-white">{team.name}</td>
                                  <td className="py-3 px-4 font-mono text-slate-300 max-w-[240px] truncate">
                                    {team.email || '-'}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-slate-300">
                                    {team.language || 'PYTHON'}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-indigo-300">
                                    {row.mission}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )
                    ) : levelAssertRows.length === 0 ? (
                      <EmptyTabNotice label={`No ${TAB_META[activeTab].label.toLowerCase()} logged yet.`} />
                    ) : (
                      <table className="w-full text-left border-collapse min-w-[960px]">
                        <thead>
                          <tr className="border-b border-slate-800/80 bg-slate-900/40 text-xs font-medium text-slate-400">
                            <th className="py-3 px-3 w-12">#</th>
                            <th className="py-3 px-3 w-20">TID</th>
                            <th className="py-3 px-3">Team</th>
                            <th className="py-3 px-3 w-28">Mission</th>
                            <th className="py-3 px-3 w-16">Level</th>
                            <th className="py-3 px-3 min-w-[104px]">Puzzle</th>
                            <th className="py-3 px-3 w-24">Status</th>
                            <th className="py-3 px-3 text-right w-16">Wrong</th>
                            <th className="py-3 px-3 text-right w-16">Tabs</th>
                            <th className="py-3 px-3 text-right w-16">Hint</th>
                            <th className="py-3 px-3 text-right w-16">Pts</th>
                            <th className="py-3 px-3 text-right w-20">Score</th>
                            <th className="py-3 px-3 w-24">Unlocked</th>
                            <th className="py-3 px-3 text-right w-20">Solve Time</th>
                            <th className="py-3 px-3 text-right w-24">Time</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 text-xs">
                          {pagedLevelAssertRows.map(({ team, record, level }, index) => {
                            const globalIndex = tableStartIdx + index;
                            const lvlData = record;

                            const timestampStr = formatTime(lvlData.timestamp);
                            const recordStatus = String(lvlData.status || '').trim().toUpperCase();
                            const isRepeatSolve = recordStatus === 'REPEAT_SOLVE';
                            const isExitStatus = recordStatus === 'EXIT';
                            const isSolved = recordStatus === 'SOLVED' || isRepeatSolve;
                            const isOutcomeWithScore = isSolved || isExitStatus;
                            const isActive = recordStatus === 'ACTIVE';
                            const isIdle = recordStatus === 'IDLE';
                            const netPts = isOutcomeWithScore ? Number(lvlData.points || 0) : null;
                            const lid = puzzleLinkById[lvlData.puzzleId];

                            return (
                              <tr
                                key={`${team.tid}-${team.name}-${level}-${lvlData.puzzleId}-${globalIndex}`}
                                className="hover:bg-slate-800/30 transition-colors"
                              >
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500">
                                  {globalIndex + 1}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                                  {lvlData.tid || '-'}
                                </td>
                                <td className="py-2.5 px-3 font-medium text-white max-w-[160px] truncate" title={team.name}>
                                  {team.name}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-400 truncate max-w-[120px]">
                                  {lvlData.mission || team.mission}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-400">{level}</td>
                                <td className="py-2.5 px-3 font-mono tabular-nums">
                                  <div className="inline-flex items-center gap-1.5">
                                    {lvlData.puzzleId && lid ? (
                                      <a
                                        href={`/?linkid=${encodeURIComponent(lid)}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 hover:underline underline-offset-2"
                                        title={`Open Puzzle ${lvlData.puzzleId} (${lid})`}
                                      >
                                        <span>P{lvlData.puzzleId}</span>
                                        <ExternalLink className="w-3 h-3" />
                                      </a>
                                    ) : lvlData.puzzleId ? (
                                      <span className="text-slate-300">P{lvlData.puzzleId}</span>
                                    ) : (
                                      <span className="text-slate-600">-</span>
                                    )}
                                    {isSolved && puzzleRevealModeById[lvlData.puzzleId] === 'end_celebration' && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-yellow-500/20 text-yellow-200 border border-yellow-500/40">
                                        End
                                      </span>
                                    )}
                                    {isSolved && puzzleRevealModeById[lvlData.puzzleId] === 'mini_celebration' && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/35">
                                        Mini
                                      </span>
                                    )}
                                    {isSolved && puzzleRevealModeById[lvlData.puzzleId] === 'map_celebration' && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold bg-cyan-500/15 text-cyan-200 border border-cyan-500/35">
                                        Map
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 font-medium">
                                  {isExitStatus ? (
                                    <span className="text-orange-400">Exit</span>
                                  ) : isRepeatSolve ? (
                                    <span className="text-amber-300">Repeat</span>
                                  ) : isSolved ? (
                                    <span className="text-emerald-400">Solved</span>
                                  ) : isActive ? (
                                    <span className="text-cyan-400">Active</span>
                                  ) : isIdle ? (
                                    <span className="text-slate-500">Idle</span>
                                  ) : (
                                    <span className="text-rose-400">Unsolved</span>
                                  )}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono tabular-nums text-right ${
                                    lvlData.wrongAttempts > 0 ? 'text-rose-400 font-medium' : 'text-slate-600'
                                  }`}
                                >
                                  {lvlData.wrongAttempts}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono tabular-nums text-right ${
                                    lvlData.tabSwitches > 0 ? 'text-rose-400 font-medium' : 'text-slate-600'
                                  }`}
                                >
                                  {lvlData.tabSwitches}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono tabular-nums text-right ${
                                    lvlData.hintUsed ? 'text-amber-300 font-medium' : 'text-slate-600'
                                  }`}
                                >
                                  {lvlData.hintUsed ? 'Yes' : 'No'}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono tabular-nums text-right font-medium ${
                                    isOutcomeWithScore && netPts !== null
                                      ? netPts > 0
                                        ? 'text-emerald-400'
                                        : netPts < 0
                                          ? 'text-rose-400'
                                          : 'text-slate-500'
                                      : 'text-slate-600'
                                  }`}
                                >
                                  {isOutcomeWithScore && netPts !== null ? formatPoints(netPts) : '-'}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-200 font-medium">
                                  {formatPoints(lvlData.totalScore || 0)}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-400 truncate max-w-[100px]">
                                  {lvlData.unlockedPuzzles || '-'}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono tabular-nums text-right ${
                                    isOutcomeWithScore ? 'text-cyan-300' : 'text-slate-600'
                                  }`}
                                >
                                  {isOutcomeWithScore ? formatDuration(lvlData.solveSeconds) : '-'}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-400">
                                  {timestampStr}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>

                  {/* Clean Pagination Footer */}
                  {totalTablePages > 1 && (
                    <div className="px-4 py-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span className="font-mono tabular-nums">
                        Showing {tableStartIdx + 1}–
                        {Math.min(tableStartIdx + ROWS_PER_PAGE, activeTableTotalRows)} of{' '}
                        {activeTableTotalRows}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={safeTablePage <= 1}
                          onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                          className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>Previous</span>
                        </button>
                        <span className="font-mono tabular-nums text-slate-300 px-1">
                          {safeTablePage} / {totalTablePages}
                        </span>
                        <button
                          type="button"
                          disabled={safeTablePage >= totalTablePages}
                          onClick={() => setTablePage((p) => Math.min(totalTablePages, p + 1))}
                          className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
};

const EmptyTabNotice: React.FC<{ label?: string }> = ({
  label = 'No records available for this view yet.',
}) => (
  <div className="flex flex-col items-center justify-center text-slate-500 py-14 px-4 fade-in">
    <ClipboardList className="w-8 h-8 mb-2.5 text-slate-600" />
    <p className="text-sm text-slate-400">{label}</p>
  </div>
);
