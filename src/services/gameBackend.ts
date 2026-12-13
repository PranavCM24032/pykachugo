import {
  MAX_POKEMON_ID,
  MAX_PUZZLE_ID,
  STORAGE_KEYS,
  type CachedRegistrationRecord,
  type CachedSubmissionRecord,
  type FirestoreLanguage,
  type GameConfig,
  type GlobalTimerConfig,
  type LanguageCode,
  type MapConfig,
  type MemeEntry,
  type PersistedGameplayState,
  type PersistedPenaltySnapshot,
  type Puzzle,
  type PuzzleEventAction,
  type PuzzleEventStatus,
  type PuzzleNotebookEntry,
  type PuzzleSummary,
  type StepId,
  type SyncStatusSummary,
  type TeamEntry,
  type TeamProgressDoc,
} from '../types/game';
import { getCacheConfig, getGameConfig, getGameplayConfig } from './configService';
import { normalizeRevealMode } from '../utils/revealMode';
import {
  clampTotalMapFragments,
  DEFAULT_MAP_CONFIG,
  MAX_MAP_FRAGMENTS,
  normalizeCollectedPuzzleIds,
  normalizeMapConfig,
  normalizeMapReward,
  normalizePartPuzzleIds,
  normalizeUnlockedMapParts,
  parsePuzzleIdArrayInput,
} from '../utils/mapProgress';
import { MAX_ATTACK_ID } from '../utils/elementResolver';
import {
  claimReadySubmissionsBatchIdb,
  clearAllLocalCacheIdb,
  clearEpochProgressInIdb,
  deleteRegistrationRecordIdb,
  deleteSessionStateIdb,
  enqueueSubmissionIdb,
  getCacheDiagnosticsIdb,
  getCatalogMetaIdb,
  getLatestRegistrationRecordIdb,
  getMemeByIdIdb,
  getPendingOrFailedRegistrationsIdb,
  getPuzzleByIdIdb,
  getPuzzleByLinkIdIdb,
  getPuzzleSummariesIdb,
  getPuzzlesByIdsIdb,
  getQueuedSolvedPuzzleIdsIdb,
  getRegistrationByIdIdb,
  getSessionStateIdb,
  getSubmissionQueueCountsIdb,
  hasLinkedPoolLoadedIdb,
  hasPendingPointMutationsIdb,
  hasValidCatalogInIdb,
  invalidateCatalogCacheIdb,
  markSubmissionsOutcomeIdb,
  mergeCatalogChunkIdb,
  openCacheDb,
  pruneExpiredSyncedCacheIdb,
  recoverStuckSyncingSubmissionsIdb,
  saveRegistrationRecordIdb,
  setSessionStateIdb,
  sha256NormalizedHex,
  storeStarterCatalogIdb,
  updateRegistrationStatusIdb,
  type CacheDiagnostics,
} from './localCacheDb';
import {
  getSupabaseClient,
  hasSupabaseBackend,
} from './supabaseClient';
import {
  AdaptiveCircuitBreaker,
  NetworkQualityMonitor,
  PriorityRequestScheduler,
  RequestPriority,
  SingleflightCoalescer,
  SlidingWindowRateLimiter,
} from './core/networkResilience';
import { EdgeCatalogClient } from './core/edgeCatalogClient';
import { OutboxSyncEngine } from './core/outboxSyncEngine';
import {
  clearDeepLinkFromLocation,
  computeLocalUnlocked,
  extractUniversalScanCode,
  generateEventId,
  generateSessionId,
  getBadgeUrl,
  getDeepLinkCodeFromLocation,
  getLeadPuzzleIds,
  getNextPuzzles,
  getPokemonArtworkUrl,
  getPuzzleQuestion,
  isExitAnswerInput,
  isHintValid,
  isPuzzleAllowed,
  isStartingPuzzle,
  puzzleGateMessage,
  puzzleHasHint,
  standardizeString,
  toFirestoreLanguage,
  verifyPuzzleAnswer,
  verifyPuzzleStartCode,
} from '../utils/puzzleUtils';

export { getCacheDiagnosticsIdb, hasPendingPointMutationsIdb, hasSupabaseBackend, sha256NormalizedHex };
export type { CacheDiagnostics };
export {
  clearDeepLinkFromLocation,
  computeLocalUnlocked,
  extractUniversalScanCode,
  generateEventId,
  generateSessionId,
  getBadgeUrl,
  getDeepLinkCodeFromLocation,
  getLeadPuzzleIds,
  getNextPuzzles,
  getPokemonArtworkUrl,
  getPuzzleQuestion,
  isExitAnswerInput,
  isHintValid,
  isPuzzleAllowed,
  isStartingPuzzle,
  puzzleGateMessage,
  puzzleHasHint,
  standardizeString,
  toFirestoreLanguage,
  verifyPuzzleAnswer,
  verifyPuzzleStartCode,
};

// ==========================================
// CONNECTIVITY, NETWORK MONITOR & TIMEOUT HELPERS
// ==========================================
const networkMonitor = new NetworkQualityMonitor();
const requestScheduler = new PriorityRequestScheduler(networkMonitor);
const edgeClient = new EdgeCatalogClient(networkMonitor);
const authSingleflight = new SingleflightCoalescer();
const linkedPoolCoalescer = new SingleflightCoalescer();
const starterFetchCoalescer = new SingleflightCoalescer();

export const TEAM_SESSION_REVOKED_EVENT = 'pykachu-team-session-revoked';

let fallbackInMemoryDeviceId = '';

export function getOrCreateDeviceId(): string {
  try {
    const existing = String(localStorage.getItem(STORAGE_KEYS.deviceId) || '').trim();
    if (/^[a-z0-9_-]{8,128}$/i.test(existing)) {
      return existing.toLowerCase();
    }
  } catch {
    // ignore storage errors
  }

  let nextId = fallbackInMemoryDeviceId;
  if (!nextId) {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        nextId = `dev_${crypto.randomUUID().replace(/-/g, '')}`;
      }
    } catch {
      // ignore crypto fallback
    }
    if (!nextId) {
      nextId = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    }
    nextId = nextId.toLowerCase().slice(0, 64);
    fallbackInMemoryDeviceId = nextId;
  }

  try {
    localStorage.setItem(STORAGE_KEYS.deviceId, nextId);
  } catch {
    // ignore storage errors
  }
  return nextId;
}

function emitTeamSessionRevoked(tid: string): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid || typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(TEAM_SESSION_REVOKED_EVENT, { detail: { tid: cleanTid } }));
  } catch {
    // ignore dispatch errors
  }
}

export function isBrowserOnline(): boolean {
  return networkMonitor.isOnline();
}

export function hasRemoteBackend(): boolean {
  return hasSupabaseBackend();
}

async function withPromiseTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs = 5000,
  label = 'Remote request',
  onTimeout?: () => void
): Promise<T> {
  let timerId = 0;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timerId = window.setTimeout(() => {
          try {
            onTimeout?.();
          } catch {
            // ignore abort hook errors
          }
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId) window.clearTimeout(timerId);
  }
}

async function withAbortableRpcTimeout<T>(
  buildQuery: (signal: AbortSignal) => PromiseLike<T>,
  timeoutMs = 5000,
  label = 'Remote request'
): Promise<T> {
  const controller = new AbortController();
  return withPromiseTimeout(buildQuery(controller.signal), timeoutMs, label, () => {
    controller.abort();
  });
}

const RPC_UNAVAILABLE_TTL_MS = 30_000;
const unavailableRpcs = new Map<string, number>();

function isRpcMarkedUnavailable(rpcName: string): boolean {
  const markedAt = unavailableRpcs.get(rpcName);
  if (markedAt === undefined) return false;
  if (Date.now() - markedAt > RPC_UNAVAILABLE_TTL_MS) {
    unavailableRpcs.delete(rpcName);
    return false;
  }
  return true;
}

function markRpcUnavailable(rpcName: string): void {
  unavailableRpcs.set(rpcName, Date.now());
}

function clearUnavailableRpcs(): void {
  unavailableRpcs.clear();
}

function isRpcMissingError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    msg.includes('could not find the function') ||
    (msg.includes('function public.') && msg.includes('does not exist'))
  );
}

function isSupabaseSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (isRpcMissingError(error)) return true;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42883' ||
    code === '42P01' ||
    code === '42703' ||
    code === '42501' ||
    msg.includes('gen_random_bytes') ||
    msg.includes('does not exist')
  );
}

function isRateLimitError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return code === '429' || msg.includes('rate limit') || msg.includes('too many');
}

function formatSupabaseRpcError(
  error: { code?: string; message?: string } | null | undefined,
  actionLabel: string
): string {
  const errorCode = String(error?.code || '').toUpperCase();
  const rawMsg = String(error?.message || '').trim();
  const lower = rawMsg.toLowerCase();
  if (/unauthorized/i.test(rawMsg)) {
    return rawMsg;
  }
  if (isRateLimitError(error)) {
    return `${actionLabel} rate-limited. Wait a moment and try again.`;
  }
  if (isRpcMissingError(error)) {
    return `${actionLabel} RPC is not installed in Supabase. Re-run supabase/schema.sql in Supabase SQL Editor.`;
  }
  if (errorCode === '42883' || errorCode === '42P01' || errorCode === '42703' || lower.includes('gen_random_bytes')) {
    return `Database schema error (${errorCode || 'SQL'}) during ${actionLabel}. Re-run supabase/schema.sql in Supabase SQL Editor.`;
  }
  if (errorCode === '42501') {
    return `Database permission denied (42501) during ${actionLabel}. Re-run supabase/schema.sql and verify admin login.`;
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes('err_network')
  ) {
    return `Network error during ${actionLabel}: could not reach the backend server. Check your internet connection and Supabase configuration.`;
  }
  return rawMsg || `${actionLabel} failed${errorCode ? ` (${errorCode})` : ''}.`;
}

// ==========================================
// CIRCUIT BREAKER, ERROR CLASSIFICATION & TELEMETRY
// ==========================================
export type BackendCircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BackendHealthSnapshot {
  circuitState: BackendCircuitState;
  openUntil: number;
  consecutiveTransientFailures: number;
  totalRequests: number;
  failedRequests: number;
  rateLimitedCount: number;
  timeoutCount: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  lastError?: string;
}

const circuitBreaker = new AdaptiveCircuitBreaker(5, 10_000, 60_000, networkMonitor);

export function isTransientBackendError(message: string): boolean {
  const m = String(message || '').toLowerCase();
  return (
    m.includes('timed out') ||
    m.includes('429') ||
    m.includes('rate limit') ||
    m.includes('too many requests') ||
    m.includes('500') ||
    m.includes('502') ||
    m.includes('503') ||
    m.includes('504') ||
    m.includes('network') ||
    m.includes('fetch') ||
    m.includes('connection') ||
    m.includes('unavailable')
  );
}

export function isNonRetryableSubmissionError(message: string): boolean {
  const m = String(message || '').toLowerCase();
  return (
    m.includes('unknown team id') ||
    m.includes('puzzle not found') ||
    m.includes('server answer verification failed') ||
    m.includes('missing submissionid or tid') ||
    m.includes('invalid input syntax')
  );
}

function canAttemptSupabaseRequest(): { allowed: boolean; isProbe: boolean } {
  return circuitBreaker.canAttempt();
}

function recordSupabaseCallSuccess(latencyMs: number): void {
  circuitBreaker.recordSuccess(latencyMs);
}

function recordSupabaseCallFailure(
  latencyMs: number,
  errorMessage?: string,
  transient = true
): void {
  circuitBreaker.recordFailure(latencyMs, errorMessage, transient);
}

// ==========================================
// SLIDING WINDOW RATE LIMITERS (O(1) Circular Ring Buffers)
// ==========================================
const authLoginLimiter = new SlidingWindowRateLimiter(60_000, 10);
const metaCheckLimiter = new SlidingWindowRateLimiter(60_000, 6);
const catalogLimiter = new SlidingWindowRateLimiter(60_000, 6);
const batchSyncLimiter = new SlidingWindowRateLimiter(60_000, 15);
const heartbeatLimiter = new SlidingWindowRateLimiter(60_000, 10);

// ==========================================
// LIVE SYNC STATUS EMITTER (TIER 2 -> TIER 1)
// ==========================================
type SyncStatusListener = (summary: SyncStatusSummary) => void;
const syncListeners = new Set<SyncStatusListener>();
const activeRegistrationSyncIds = new Set<string>();
let activeCatalogSyncCount = 0;

let lastKnownSyncSummary: SyncStatusSummary = {
  online: isBrowserOnline(),
  storageBackend: 'memory-fallback',
  pendingCount: 0,
  syncingCount: 0,
  failedCount: 0,
  syncedCount: 0,
  catalogSyncing: false,
  registrationStatus: null,
};

async function computeSyncStatusSummary(): Promise<SyncStatusSummary> {
  const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  const [counts, latestReg, cacheDb] = await Promise.all([
    getSubmissionQueueCountsIdb(),
    getLatestRegistrationRecordIdb(localEpoch),
    openCacheDb(),
  ]);

  const summary: SyncStatusSummary = {
    online: isBrowserOnline(),
    storageBackend: cacheDb ? 'indexeddb' : 'memory-fallback',
    pendingCount: counts.pending,
    syncingCount: counts.syncing,
    failedCount: counts.failed,
    syncedCount: counts.synced,
    catalogSyncing: activeCatalogSyncCount > 0,
    registrationStatus: latestReg?.status ?? null,
    registrationError: latestReg?.lastError,
    lastSyncError: counts.lastError || latestReg?.lastError,
    lastSyncedAt:
      latestReg?.syncedAt ?? (counts.synced > 0 ? lastKnownSyncSummary.lastSyncedAt : undefined),
  };
  lastKnownSyncSummary = summary;
  return summary;
}

let refreshSyncInFlight: Promise<SyncStatusSummary> | null = null;
let refreshSyncDirty = false;

export async function refreshSyncStatus(): Promise<SyncStatusSummary> {
  if (refreshSyncInFlight) {
    refreshSyncDirty = true;
    return refreshSyncInFlight;
  }
  const run = (async (): Promise<SyncStatusSummary> => {
    let latest: SyncStatusSummary;
    do {
      refreshSyncDirty = false;
      latest = await computeSyncStatusSummary();
    } while (refreshSyncDirty);

    syncListeners.forEach((listener) => {
      try {
        listener(latest);
      } catch {
        // ignore subscriber render errors
      }
    });
    return latest;
  })().finally(() => {
    refreshSyncInFlight = null;
  });
  refreshSyncInFlight = run;
  return run;
}

export function getSyncStatusSnapshot(): SyncStatusSummary {
  return lastKnownSyncSummary;
}

export function subscribeSyncStatus(listener: SyncStatusListener): () => void {
  syncListeners.add(listener);
  listener(lastKnownSyncSummary);
  void refreshSyncStatus();
  return () => {
    syncListeners.delete(listener);
  };
}

type AuthoritativeProgressListener = (progress: TeamProgressDoc) => void;
const authoritativeProgressListeners = new Set<AuthoritativeProgressListener>();

export function subscribeAuthoritativeProgress(
  listener: AuthoritativeProgressListener
): () => void {
  authoritativeProgressListeners.add(listener);
  return () => {
    authoritativeProgressListeners.delete(listener);
  };
}

// String & puzzle helpers live in src/utils/puzzleUtils.ts and are re-exported above.

// ==========================================
// STATIC CONFIG & LOCAL OVERRIDES
// ==========================================

function normalizeLoadedPuzzle(raw: Partial<Puzzle>, isCustom = false): Puzzle {
  const id = Math.min(MAX_PUZZLE_ID, Math.max(1, Math.floor(Number(raw.id || 1))));
  const rawHint = typeof raw.hint === 'string' ? raw.hint.trim() : raw.hint;
  const hasHintFlag =
    typeof raw.hasHint === 'boolean' ? raw.hasHint : isHintValid(rawHint);
  const startCodeVal = raw.startCode ? String(raw.startCode).trim() : undefined;
  const answerVal = String(raw.answer ?? '');
  const rawAttackId = Math.floor(Number(raw.attackId || 0));
  return {
    id,
    linkid: String(raw.linkid || `P${id}`).trim(),
    badgeId: raw.badgeId && Number(raw.badgeId) > 0 ? Number(raw.badgeId) : undefined,
    questionPython: String(raw.questionPython || ''),
    questionCpp: String(raw.questionCpp || ''),
    answer: answerVal,
    answerDigest: raw.answerDigest || (answerVal ? sha256NormalizedHex(answerVal) : undefined),
    nextPuzzleId: Array.isArray(raw.nextPuzzleId)
      ? raw.nextPuzzleId
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isSafeInteger(n) && n >= 1 && n <= MAX_PUZZLE_ID)
      : [],
    startCode: startCodeVal,
    startCodeDigest:
      raw.startCodeDigest || (startCodeVal ? sha256NormalizedHex(startCodeVal) : undefined),
    requiresStartCode: Boolean(raw.requiresStartCode || raw.startCodeDigest || startCodeVal),
    locationClue: String(raw.locationClue || ''),
    level: Math.max(1, Math.floor(Number(raw.level || 1))),
    points: Math.max(0, Number(raw.points ?? 10)),
    hint: isHintValid(rawHint) ? rawHint : undefined,
    hasHint: hasHintFlag,
    hintPenalty: raw.hintPenalty !== undefined ? Number(raw.hintPenalty) : 60,
    tabSwitchPenaltySeconds: raw.tabSwitchPenaltySeconds !== undefined
      ? Math.max(0, Math.floor(Number(raw.tabSwitchPenaltySeconds)))
      : 15,
    pokemonId: Math.min(MAX_POKEMON_ID, Math.max(0, Math.floor(Number(raw.pokemonId ?? 25)))),
    pokemonName: String(raw.pokemonName || 'Pikachu'),
    attackId: rawAttackId >= 1 && rawAttackId <= MAX_ATTACK_ID ? rawAttackId : undefined,
    revealMode: normalizeRevealMode(raw.revealMode),
    mapReward: normalizeMapReward(raw.mapReward),
    isCustom,
  };
}

interface LocalCatalogOverrides {
  teamsUpsert: Record<string, TeamEntry>;
  teamsDelete: string[];
  memesUpsert: Record<string, MemeEntry>;
  memesDelete: string[];
  puzzlesUpsert: Record<string, Puzzle>;
  puzzlesDelete: number[];
  catalogVersion: number;
}

function readLocalOverrides(): LocalCatalogOverrides {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.localCatalogOverrides);
    if (raw) {
      const p = JSON.parse(raw) as Partial<LocalCatalogOverrides>;
      return {
        teamsUpsert: p.teamsUpsert || {},
        teamsDelete: Array.isArray(p.teamsDelete) ? p.teamsDelete : [],
        memesUpsert: p.memesUpsert || {},
        memesDelete: Array.isArray(p.memesDelete) ? p.memesDelete : [],
        puzzlesUpsert: p.puzzlesUpsert || {},
        puzzlesDelete: Array.isArray(p.puzzlesDelete) ? p.puzzlesDelete.map(Number) : [],
        catalogVersion: Math.max(1, Number(p.catalogVersion || 1)),
      };
    }
  } catch {
    // ignore
  }
  return {
    teamsUpsert: {},
    teamsDelete: [],
    memesUpsert: {},
    memesDelete: [],
    puzzlesUpsert: {},
    puzzlesDelete: [],
    catalogVersion: 1,
  };
}

function writeLocalOverrides(next: LocalCatalogOverrides): void {
  try {
    localStorage.setItem(STORAGE_KEYS.localCatalogOverrides, JSON.stringify(next));
  } catch {
    // ignore
  }
}

function mapSupabaseTeamRow(row: Record<string, unknown>): TeamEntry {
  const tid = String(row.tid || '').trim().toUpperCase();
  const team = String(row.team || '').trim();
  const emails = extractTeamEmails({
    email: row.email ? String(row.email) : undefined,
    emails: Array.isArray(row.emails) ? row.emails.map(String) : undefined,
    team_members: Array.isArray(row.team_members) ? row.team_members.map(String) : undefined,
  });
  return {
    tid,
    team,
    email: emails[0] || undefined,
    emails,
    securityKey: String(row.security_key ?? row.securityKey ?? ''),
    team_members: Array.isArray(row.team_members) ? row.team_members.map(String) : [],
    isCustom: true,
    isBlocked: Boolean(row.is_blocked ?? row.isBlocked ?? false),
    blockedReason: String(row.blocked_reason ?? row.blockedReason ?? '').trim() || undefined,
    blockedAt: row.blocked_at ? String(row.blocked_at) : row.blockedAt ? String(row.blockedAt) : null,
    deviceLocked: Boolean(row.device_locked ?? row.deviceLocked ?? false),
    lockedDeviceTag: String(row.locked_device_tag ?? row.lockedDeviceTag ?? '').trim() || undefined,
    deviceLockedAt: row.device_locked_at
      ? String(row.device_locked_at)
      : row.deviceLockedAt
        ? String(row.deviceLockedAt)
        : null,
    multiDeviceAttempts: Math.max(0, Math.floor(Number(row.multi_device_attempts ?? row.multiDeviceAttempts ?? 0))),
    lastMultiDeviceAt: row.last_multi_device_at
      ? String(row.last_multi_device_at)
      : row.lastMultiDeviceAt
        ? String(row.lastMultiDeviceAt)
        : null,
  };
}

function toSupabaseTeamRow(entry: TeamEntry): Record<string, unknown> {
  const tid = String(entry.tid || '').trim().toUpperCase();
  const emails = extractTeamEmails(entry).slice(0, 12);
  return {
    tid,
    team: String(entry.team || '').trim().slice(0, 60),
    email: emails[0] || null,
    emails,
    security_key: String(entry.securityKey || '').trim().slice(0, 64),
    team_members: (entry.team_members || []).map(String).filter(Boolean).slice(0, 12),
    updated_at: new Date().toISOString(),
  };
}

function mapSupabasePuzzleRow(row: Record<string, unknown>, includeSecrets = false): Puzzle {
  return normalizeLoadedPuzzle(
    {
      id: Number(row.id),
      linkid: String(row.linkid || ''),
      badgeId: row.badge_id !== null && row.badge_id !== undefined ? Number(row.badge_id) : undefined,
      questionPython: String(row.question_python ?? ''),
      questionCpp: String(row.question_cpp ?? ''),
      answer: includeSecrets ? String(row.answer ?? '') : '',
      answerDigest: row.answer_digest
        ? String(row.answer_digest)
        : row.answer
          ? sha256NormalizedHex(row.answer)
          : undefined,
      nextPuzzleId: Array.isArray(row.next_puzzle_id) ? row.next_puzzle_id.map(Number) : [],
      startCode: includeSecrets && row.start_code ? String(row.start_code) : undefined,
      startCodeDigest: row.start_code_digest
        ? String(row.start_code_digest)
        : row.start_code
          ? sha256NormalizedHex(row.start_code)
          : undefined,
      requiresStartCode:
        typeof row.requires_start_code === 'boolean'
          ? row.requires_start_code
          : Boolean(row.start_code || row.start_code_digest),
      locationClue: String(row.location_clue ?? ''),
      level: Number(row.level ?? 1),
      points: Number(row.points ?? 10),
      hint: row.hint ? String(row.hint) : undefined,
      hasHint: typeof row.has_hint === 'boolean' ? row.has_hint : undefined,
      hintPenalty: row.hint_penalty !== null && row.hint_penalty !== undefined ? Number(row.hint_penalty) : 60,
      tabSwitchPenaltySeconds: row.tab_switch_penalty_seconds !== null && row.tab_switch_penalty_seconds !== undefined
        ? Number(row.tab_switch_penalty_seconds)
        : 15,
      pokemonId: Number(row.pokemon_id ?? 25),
      pokemonName: String(row.pokemon_name ?? 'Pikachu'),
      attackId:
        row.attack_id !== null && row.attack_id !== undefined
          ? Number(row.attack_id)
          : undefined,
      revealMode: normalizeRevealMode(row.reveal_mode),
      mapReward: normalizeMapReward(row.map_reward),
    },
    true
  );
}

function toSupabasePuzzleRow(puzzle: Puzzle): Record<string, unknown> {
  const cleanStartCode = puzzle.startCode ? String(puzzle.startCode).trim() : '';
  const attackIdNum = Math.floor(Number(puzzle.attackId || 0));
  return {
    id: Math.min(MAX_PUZZLE_ID, Math.max(1, Math.floor(Number(puzzle.id)))),
    linkid: String(puzzle.linkid || '').trim().toUpperCase(),
    badge_id: puzzle.badgeId && Number(puzzle.badgeId) > 0 ? Math.floor(Number(puzzle.badgeId)) : null,
    question_python: String(puzzle.questionPython || ''),
    question_cpp: String(puzzle.questionCpp || ''),
    answer: String(puzzle.answer ?? ''),
    next_puzzle_id: Array.isArray(puzzle.nextPuzzleId)
      ? puzzle.nextPuzzleId
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isSafeInteger(n) && n >= 1 && n <= MAX_PUZZLE_ID)
      : [],
    start_code: cleanStartCode || null,
    requires_start_code: Boolean(cleanStartCode),
    location_clue: String(puzzle.locationClue || ''),
    level: Math.max(1, Math.floor(Number(puzzle.level || 1))),
    points: Math.max(0, Number(puzzle.points ?? 10)),
    hint: puzzle.hint && typeof puzzle.hint === 'string' ? puzzle.hint : null,
    has_hint: Boolean(puzzle.hasHint),
    hint_penalty: puzzle.hintPenalty !== undefined ? Number(puzzle.hintPenalty) : 60,
    tab_switch_penalty_seconds: puzzle.tabSwitchPenaltySeconds !== undefined
      ? Math.max(0, Math.floor(Number(puzzle.tabSwitchPenaltySeconds)))
      : 15,
    pokemon_id: Math.min(MAX_POKEMON_ID, Math.max(0, Math.floor(Number(puzzle.pokemonId ?? 25)))),
    pokemon_name: String(puzzle.pokemonName || 'Pikachu'),
    attack_id: attackIdNum >= 1 && attackIdNum <= MAX_ATTACK_ID ? attackIdNum : null,
    reveal_mode: normalizeRevealMode(puzzle.revealMode) ?? null,
    map_reward: normalizeMapReward(puzzle.mapReward) ?? null,
    updated_at: new Date().toISOString(),
  };
}

function mapSupabaseMemeRow(row: Record<string, unknown>): MemeEntry {
  return {
    memeid: String(row.memeid || '').trim().toUpperCase(),
    ytlink: String(row.ytlink || '').trim(),
    starttime: Number(row.starttime || 0),
    endtime: Number(row.endtime || 0),
    isCustom: true,
  };
}

function toSupabaseMemeRow(meme: MemeEntry): Record<string, unknown> {
  return {
    memeid: String(meme.memeid || '').trim().toUpperCase(),
    ytlink: String(meme.ytlink || '').trim(),
    starttime: Math.max(0, Math.floor(Number(meme.starttime || 0))),
    endtime: Math.max(0, Math.floor(Number(meme.endtime || 0))),
    updated_at: new Date().toISOString(),
  };
}

// ==========================================
// TEAM AUTHENTICATION & ADMIN CATALOG LOADER
// ==========================================
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(raw: string): boolean {
  return EMAIL_REGEX.test(String(raw || '').trim());
}

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

export function extractTeamEmails(entry: Partial<TeamEntry>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushEmail = (candidate: unknown) => {
    String(candidate ?? '')
      .split(/[,;\n\r\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .forEach((email) => {
        if (EMAIL_REGEX.test(email) && !seen.has(email)) {
          seen.add(email);
          out.push(email);
        }
      });
  };
  pushEmail(entry.email);
  if (Array.isArray(entry.emails)) entry.emails.forEach(pushEmail);
  if (Array.isArray(entry.team_members)) {
    entry.team_members.forEach((m) => {
      if (typeof m === 'string' && m.includes('@')) pushEmail(m);
    });
  }
  return out;
}

let teamsMemoryCache: TeamEntry[] | null = null;
let teamsLoadInFlight: Promise<TeamEntry[]> | null = null;

function rebuildTeamsIndex(teams: TeamEntry[]): void {
  teamsMemoryCache = teams;
}

function mergeBaseTeamsWithOverrides(baseTeams: Partial<TeamEntry>[]): TeamEntry[] {
  const overrides = readLocalOverrides();
  const deletedSet = new Set(overrides.teamsDelete.map((s) => s.toUpperCase()));
  const mergedMap = new Map<string, TeamEntry>();

  baseTeams.forEach((t) => {
    const tid = String(t.tid || '').trim().toUpperCase();
    const team = String(t.team || '').trim();
    if (!tid || !team || deletedSet.has(tid)) return;
    const emails = extractTeamEmails(t);
    mergedMap.set(tid, {
      tid,
      team,
      email: emails[0] || undefined,
      emails,
      securityKey: String(t.securityKey || ''),
      team_members: Array.isArray(t.team_members) ? t.team_members.map(String) : [],
      isCustom: false,
    });
  });

  Object.values(overrides.teamsUpsert).forEach((t) => {
    const tid = String(t.tid || '').trim().toUpperCase();
    if (!tid || deletedSet.has(tid)) return;
    const emails = extractTeamEmails(t);
    mergedMap.set(tid, {
      ...t,
      tid,
      email: emails[0] || undefined,
      emails,
      isCustom: true,
    });
  });

  return Array.from(mergedMap.values()).sort((a, b) =>
    a.tid.localeCompare(b.tid, undefined, { numeric: true })
  );
}

export async function loadMergedTeams(): Promise<TeamEntry[]> {
  if (teamsLoadInFlight) return teamsLoadInFlight;
  teamsLoadInFlight = (async () => {
    try {
      const cachedIdbTeams = (await getSessionStateIdb<TeamEntry[]>('teams_fallback')) || [];
      const baseSource: Partial<TeamEntry>[] =
        cachedIdbTeams.length > 0 ? cachedIdbTeams : teamsMemoryCache || [];
      const sorted = mergeBaseTeamsWithOverrides(baseSource);

      if (sorted.length > 0) {
        void setSessionStateIdb('teams_fallback', sorted);
        rebuildTeamsIndex(sorted);
      } else {
        rebuildTeamsIndex([]);
      }
      return teamsMemoryCache || sorted;
    } finally {
      teamsLoadInFlight = null;
    }
  })();
  return teamsLoadInFlight;
}

/**
 * Authoritative Team Authentication:
 * - Online: Prefers server-side `authenticate_team` RPC (validates key in PostgreSQL without leaking roster keys)
 * - Offline: Only previously verified IndexedDB sessions can resume; new sign-ins require the server
 */
export type TeamAuthFailureReason =
  | 'NOT_FOUND'
  | 'INVALID_KEY'
  | 'KEY_NOT_SET'
  | 'BLOCKED'
  | 'MULTI_DEVICE_BLOCKED'
  | 'UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'SCHEMA_ERROR'
  | 'NOT_CONFIGURED'
  | 'OFFLINE';

export async function authenticateTeamCredentials(
  emailInput: string,
  securityKeyInput: string,
  preferredSessionId = '',
  preferredDeviceId = ''
): Promise<{
  ok: boolean;
  reason?: TeamAuthFailureReason;
  errorMessage?: string;
  retryAfterSeconds?: number;
  team?: {
    tid: string;
    team: string;
    email: string;
    sessionId?: string;
    sessionToken?: string;
    epoch?: number;
    tabSwitchLimits?: TabSwitchLimitsConfig;
    globalTimer?: GlobalTimerConfig;
    mapConfig?: MapConfig;
    tabSwitches?: number;
    hasProgress?: boolean;
    timerStartedAt?: number | null;
    timerOffsetSeconds?: number;
    timerSession?: number;
    serverNowMs?: number | null;
  };
}> {
  const cleanEmail = normalizeEmail(emailInput);
  const cleanKey = String(securityKeyInput || '').trim();
  if (!cleanEmail || !cleanKey) return { ok: false, reason: 'NOT_FOUND' };

  const keyDigest = sha256NormalizedHex(cleanKey);
  const authCacheKey = `auth_team:${cleanEmail}`;

  // 1. Instant IndexedDB verifier hit when key digest matches (0ms network wait on repeat/cached logins)
  const cachedAuth = await getSessionStateIdb<{
    tid: string;
    team: string;
    email: string;
    keyDigest: string;
    sessionId?: string;
    sessionToken?: string;
    verifiedAt?: number;
  }>(authCacheKey);

  const client = isBrowserOnline() ? getSupabaseClient() : null;

  // Sliding window rate check for active login attempts (paces gently up to 1.5s)
  const rateSlot = await authLoginLimiter.acquireOrWait(cleanEmail, 1500);
  if (!rateSlot.acquired) {
    return {
      ok: false,
      reason: 'RATE_LIMITED',
      retryAfterSeconds: Math.max(1, Math.ceil(rateSlot.waitMs / 1000)),
    };
  }

  // 2. Online: coalesce concurrent attempts for same credentials and use CRITICAL lane
  if (!isBrowserOnline()) {
    if (cachedAuth && cachedAuth.tid && cachedAuth.team && cachedAuth.keyDigest !== keyDigest) {
      return { ok: false, reason: 'INVALID_KEY' };
    }
    return {
      ok: false,
      reason: 'OFFLINE',
      errorMessage: 'You are offline. Connect to the internet to sign in on this device.',
    };
  }

  if (!hasSupabaseBackend() || !client) {
    if (cachedAuth && cachedAuth.tid && cachedAuth.team && cachedAuth.keyDigest !== keyDigest) {
      return { ok: false, reason: 'INVALID_KEY' };
    }
    return {
      ok: false,
      reason: 'NOT_CONFIGURED',
      errorMessage:
        'Sign-in server is not configured. Add your public Supabase URL and Publishable/Anon key in data/config.json.',
    };
  }

  type AuthRpcOutcome =
    | {
        ok: true;
        team: {
          tid: string;
          team: string;
          email: string;
          sessionId?: string;
          sessionToken?: string;
          epoch?: number;
          tabSwitchLimits?: TabSwitchLimitsConfig;
          globalTimer?: GlobalTimerConfig;
          mapConfig?: MapConfig;
          tabSwitches?: number;
          hasProgress?: boolean;
          timerStartedAt?: number | null;
          timerOffsetSeconds?: number;
          timerSession?: number;
          serverNowMs?: number | null;
        };
      }
    | {
        ok: false;
        reason: TeamAuthFailureReason;
        errorMessage?: string;
        retryAfterSeconds?: number;
      };

  const rpcResult = await authSingleflight.run<AuthRpcOutcome>(
    `auth:${cleanEmail}:${keyDigest}`,
    async () => {
      return requestScheduler.schedule(RequestPriority.CRITICAL, async () => {
        const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(15_000);
        let lastFailure: AuthRpcOutcome = {
          ok: false,
          reason: 'UNAVAILABLE',
          errorMessage: 'Sign-in server is busy right now. Please tap START GO again.',
        };

        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) {
            const baseWait = attempt === 1 ? 350 : 850;
            const retryJitter = baseWait + Math.floor(Math.random() * (attempt * 400));
            await new Promise<void>((resolve) => window.setTimeout(resolve, retryJitter));
          }

          const cleanDeviceId =
            String(preferredDeviceId || '').trim().toLowerCase() || getOrCreateDeviceId();
          const startedAt = Date.now();
          try {
            const rpcRes = await withAbortableRpcTimeout(
              (signal) =>
                client
                  .rpc('authenticate_team', {
                    p_email: cleanEmail,
                    p_security_key: cleanKey,
                    p_session_id: preferredSessionId,
                    p_device_id: cleanDeviceId,
                  })
                  .abortSignal(signal),
              rpcTimeoutMs,
              'Supabase authenticate_team RPC'
            );

            if (rpcRes.error) {
              if (isRateLimitError(rpcRes.error)) {
                recordSupabaseCallFailure(Date.now() - startedAt, rpcRes.error.message, true);
                return { ok: false, reason: 'RATE_LIMITED', retryAfterSeconds: 5 };
              }
              if (isSupabaseSchemaError(rpcRes.error)) {
                const detail = formatSupabaseRpcError(rpcRes.error, 'team sign-in');
                recordSupabaseCallFailure(Date.now() - startedAt, detail, false);
                return { ok: false, reason: 'SCHEMA_ERROR', errorMessage: detail };
              }
              const transient = isTransientBackendError(rpcRes.error.message);
              recordSupabaseCallFailure(Date.now() - startedAt, rpcRes.error.message, transient);
              lastFailure = {
                ok: false,
                reason: 'UNAVAILABLE',
                errorMessage: formatSupabaseRpcError(rpcRes.error, 'team sign-in'),
              };
              if (attempt < 2 && transient && isBrowserOnline()) {
                continue;
              }
              break;
            }

            if (rpcRes.data && typeof rpcRes.data === 'object') {
              recordSupabaseCallSuccess(Date.now() - startedAt);
              const payload = rpcRes.data as {
                authorized?: boolean;
                reason?: string;
                blockedReason?: string;
                retryAfterSeconds?: number;
                tid?: string;
                team?: string;
                email?: string;
                sessionId?: string;
                sessionToken?: string;
                epoch?: number;
                tabSwitchLimit?: number;
                tabSwitchLimits?: unknown;
                globalTimer?: unknown;
                mapConfig?: unknown;
                tabSwitches?: number;
                hasProgress?: boolean;
                timerStartedAt?: number | null;
                timerOffsetSeconds?: number;
                timerSession?: number;
                serverNowMs?: number;
              };
              if (payload.authorized && payload.tid && payload.team) {
                const normTid = String(payload.tid).trim().toUpperCase();
                trackAuthEmailForTid(normTid, cleanEmail);
                if (payload.sessionToken) {
                  setActiveTeamSession(normTid, payload.sessionToken, payload.sessionId || '');
                }
                const hasInlineLimits =
                  payload.tabSwitchLimits !== undefined || payload.tabSwitchLimit !== undefined;
                const parsedLimits = hasInlineLimits
                  ? normalizeTabSwitchLimits(
                      payload.tabSwitchLimits,
                      clampTabLimit(payload.tabSwitchLimit)
                    )
                  : undefined;
                if (parsedLimits) {
                  writeLocalTabSwitchLimits(parsedLimits);
                }
                const parsedGlobalTimer =
                  payload.globalTimer !== undefined
                    ? normalizeGlobalTimerConfig(payload.globalTimer)
                    : undefined;
                if (parsedGlobalTimer) {
                  writeLocalGlobalTimerConfig(parsedGlobalTimer);
                }
                const parsedMapConfig =
                  payload.mapConfig !== undefined
                    ? normalizeMapConfig(payload.mapConfig)
                    : undefined;
                if (parsedMapConfig) {
                  writeLocalMapConfig(parsedMapConfig);
                }
                const parsedEpoch = Number(payload.epoch);
                const resolvedAuthEpoch =
                  Number.isFinite(parsedEpoch) && parsedEpoch >= 1 ? Math.floor(parsedEpoch) : undefined;
                const parsedTabSwitches =
                  payload.tabSwitches !== undefined
                    ? Math.max(0, Math.floor(Number(payload.tabSwitches || 0)))
                    : undefined;
                const parsedHasProgress =
                  typeof payload.hasProgress === 'boolean' ? payload.hasProgress : undefined;
                const rawTimerStartedAt = Number(payload.timerStartedAt ?? 0);
                const parsedTimerStartedAt =
                  Number.isFinite(rawTimerStartedAt) && rawTimerStartedAt > 0
                    ? Math.floor(rawTimerStartedAt)
                    : null;
                const parsedTimerOffsetSeconds =
                  payload.timerOffsetSeconds !== undefined
                    ? clampTeamTimerOffsetSeconds(payload.timerOffsetSeconds)
                    : undefined;
                const rawTimerSession = Number(
                  payload.timerSession ?? parsedGlobalTimer?.session ?? 0
                );
                const parsedTimerSession =
                  Number.isFinite(rawTimerSession) && rawTimerSession >= 0
                    ? Math.floor(rawTimerSession)
                    : undefined;
                const rawServerNow = Number(payload.serverNowMs ?? 0);
                const parsedServerNowMs =
                  Number.isFinite(rawServerNow) && rawServerNow > 0
                    ? Math.floor(rawServerNow)
                    : null;
                if (resolvedAuthEpoch) {
                  if (parsedTimerStartedAt !== null) {
                    writeLocalTeamTimerStart(
                      normTid,
                      resolvedAuthEpoch,
                      parsedTimerStartedAt,
                      parsedTimerSession,
                      true
                    );
                  } else if (parsedTimerSession !== undefined && parsedTimerSession >= 2) {
                    clearLocalTeamTimerState(normTid, resolvedAuthEpoch, parsedTimerSession);
                  }
                  if (parsedTimerOffsetSeconds !== undefined) {
                    writeLocalTeamTimerOffset(normTid, resolvedAuthEpoch, parsedTimerOffsetSeconds);
                  }
                }
                void setSessionStateIdb(authCacheKey, {
                  tid: normTid,
                  team: payload.team,
                  email: cleanEmail,
                  keyDigest,
                  sessionId: payload.sessionId,
                  sessionToken: payload.sessionToken,
                  verifiedAt: Date.now(),
                }).catch(() => {});
                return {
                  ok: true,
                  team: {
                    tid: normTid,
                    team: payload.team,
                    email: cleanEmail,
                    sessionId: payload.sessionId,
                    sessionToken: payload.sessionToken,
                    epoch: resolvedAuthEpoch,
                    tabSwitchLimits: parsedLimits,
                    globalTimer: parsedGlobalTimer,
                    mapConfig: parsedMapConfig,
                    tabSwitches: parsedTabSwitches,
                    hasProgress: parsedHasProgress,
                    timerStartedAt: parsedTimerStartedAt,
                    timerOffsetSeconds: parsedTimerOffsetSeconds,
                    timerSession: parsedTimerSession,
                    serverNowMs: parsedServerNowMs,
                  },
                };
              }
              if (payload.reason === 'MULTI_DEVICE_BLOCKED') {
                await deleteSessionStateIdb(authCacheKey).catch(() => {});
                return {
                  ok: false,
                  reason: 'MULTI_DEVICE_BLOCKED',
                  errorMessage:
                    String(payload.blockedReason || '').trim() ||
                    'Multi-device login blocked: this team is already active on another device. Sign out there or ask an admin to clear the device lock.',
                };
              }
              if (payload.reason === 'BLOCKED') {
                await deleteSessionStateIdb(authCacheKey).catch(() => {});
                return {
                  ok: false,
                  reason: 'BLOCKED',
                  errorMessage:
                    String(payload.blockedReason || '').trim() ||
                    'Your team is blocked. Contact admin immediately to unblock.',
                };
              }
              if (payload.reason === 'INVALID_KEY') {
                return { ok: false, reason: 'INVALID_KEY' };
              }
              if (payload.reason === 'KEY_NOT_SET') {
                return { ok: false, reason: 'KEY_NOT_SET' };
              }
              if (payload.reason === 'NOT_FOUND') {
                return { ok: false, reason: 'NOT_FOUND' };
              }
              if (payload.reason === 'RATE_LIMITED') {
                return {
                  ok: false,
                  reason: 'RATE_LIMITED',
                  retryAfterSeconds: Math.max(1, Number(payload.retryAfterSeconds || 5)),
                };
              }
              break;
            }

            recordSupabaseCallFailure(Date.now() - startedAt, 'Invalid authenticate_team response', true);
            if (attempt === 0 && isBrowserOnline()) continue;
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'authenticate_team error';
            const transient = isTransientBackendError(msg);
            recordSupabaseCallFailure(Date.now() - startedAt, msg, transient);
            lastFailure = { ok: false, reason: 'UNAVAILABLE', errorMessage: msg };
            if (attempt === 0 && transient && isBrowserOnline()) {
              continue;
            }
          }
        }
        return lastFailure;
      });
    }
  );

  // If cached auth existed with a different key when server couldn't verify, reject immediately
  if (
    !rpcResult.ok &&
    rpcResult.reason !== 'SCHEMA_ERROR' &&
    rpcResult.reason !== 'RATE_LIMITED' &&
    rpcResult.reason !== 'KEY_NOT_SET' &&
    rpcResult.reason !== 'BLOCKED' &&
    rpcResult.reason !== 'MULTI_DEVICE_BLOCKED' &&
    cachedAuth &&
    cachedAuth.tid &&
    cachedAuth.team &&
    cachedAuth.keyDigest !== keyDigest
  ) {
    return { ok: false, reason: 'INVALID_KEY' };
  }

  return rpcResult;
}

/**
 * Clear Team Device Lock:
 * Called when a user signs out to clear the server-side device lock,
 * so they can log in again on any device without getting MULTI_DEVICE_BLOCKED.
 * Uses the active team session (works even after page refresh) or email + security key.
 */
export async function clearTeamDeviceLock(
  email: string,
  securityKey: string,
  sessionFallback?: { tid?: string; sessionId?: string }
): Promise<{ ok: boolean; alreadyCleared?: boolean; tid?: string; team?: string; error?: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanKey = String(securityKey || '').trim();
  const cleanTid = String(sessionFallback?.tid || '').trim().toUpperCase();
  const sessionToken = cleanTid ? activeTeamSessionTokens.get(cleanTid) || '' : '';
  const cleanSid = String(
    sessionFallback?.sessionId || (cleanTid ? activeTeamSessionIds.get(cleanTid) : '') || ''
  ).trim();

  const hasSessionAuth = Boolean(cleanTid && cleanSid && sessionToken);
  const hasCredentialAuth = Boolean(cleanEmail && cleanKey);
  if (!hasSessionAuth && !hasCredentialAuth) {
    return { ok: false, error: 'Active session or email and security key required.' };
  }

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) return { ok: false, error: 'You must be online with Supabase configured.' };

  let rpcRes: { data: unknown; error: { code?: string; message?: string } | null } | null = null;
  let lastThrownMessage = '';

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      const retryJitter = 300 + Math.floor(Math.random() * 350);
      await new Promise<void>((resolve) => window.setTimeout(resolve, retryJitter));
      if (!isBrowserOnline()) {
        return { ok: false, error: 'Connection lost while clearing device lock.' };
      }
    }

    try {
      let attemptRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('clear_team_device_lock', {
              p_email: cleanEmail,
              p_security_key: cleanKey,
              p_tid: cleanTid,
              p_session_id: cleanSid,
              p_session_token: sessionToken,
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase clear_team_device_lock RPC'
      );

      if (attemptRes.error && isRpcMissingError(attemptRes.error) && hasCredentialAuth) {
        attemptRes = await withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('clear_team_device_lock', {
                p_email: cleanEmail,
                p_security_key: cleanKey,
              })
              .abortSignal(signal),
          networkMonitor.getAdaptiveRpcTimeoutMs(8000),
          'Supabase clear_team_device_lock legacy RPC'
        );
      }

      rpcRes = attemptRes;
      if (
        attempt === 0 &&
        attemptRes.error &&
        !isRpcMissingError(attemptRes.error) &&
        !isSupabaseSchemaError(attemptRes.error) &&
        isTransientBackendError(attemptRes.error.message) &&
        isBrowserOnline()
      ) {
        continue;
      }
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to clear device lock.';
      lastThrownMessage = msg;
      if (attempt === 0 && isTransientBackendError(msg) && isBrowserOnline()) {
        continue;
      }
      return { ok: false, error: msg };
    }
  }

  if (!rpcRes) {
    return { ok: false, error: lastThrownMessage || 'Unable to clear device lock.' };
  }

  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      return { ok: false, error: 'Run the latest supabase/schema.sql in Supabase SQL Editor to enable Device Locks.' };
    }
    return { ok: false, error: formatSupabaseRpcError(rpcRes.error, 'clearing device lock') };
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    ok?: boolean;
    tid?: string;
    team?: string;
    error?: string;
  };
  const resolvedTid = String(payload.tid || cleanTid || '').trim().toUpperCase();
  const errStr = payload.error ? String(payload.error) : '';
  const alreadyCleared = payload.ok !== true && /invalid or expired team session/i.test(errStr);
  if (payload.ok === true || alreadyCleared) {
    await invalidateCachedTeamAuth({
      tid: resolvedTid,
      emails: cleanEmail ? [cleanEmail] : [],
    }).catch(() => {});
  }
  return {
    ok: payload.ok === true,
    alreadyCleared,
    tid: resolvedTid,
    team: String(payload.team || '').trim(),
    error: errStr || undefined,
  };
}

// ==========================================
// TIER 3 META & BULK PUZZLE CATALOG CACHE (INDEXEDDB)
// Static config ALWAYS comes from configService.ts (never Supabase!)
// ==========================================
let lastMetaCheckAt = 0;
let metaFetchInFlight: Promise<{
  epoch: number;
  catalogVersion: number;
  catalogInitialized: boolean;
}> | null = null;

function jitteredMetaMinInterval(baseMs: number): number {
  return Math.round(baseMs * (0.85 + Math.random() * 0.35));
}

export function getLocalGameMeta(): {
  epoch: number;
  catalogVersion: number;
  catalogInitialized: boolean;
} {
  const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  const localOverrides = readLocalOverrides();
  return {
    epoch: localEpoch,
    catalogVersion: localOverrides.catalogVersion,
    catalogInitialized: true,
  };
}

export async function fetchGameMeta(): Promise<{
  epoch: number;
  catalogVersion: number;
  catalogInitialized: boolean;
}> {
  if (metaFetchInFlight) return metaFetchInFlight;

  metaFetchInFlight = (async () => {
    const localMeta = getLocalGameMeta();
    const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
    if (supabaseClient) {
      const gate = canAttemptSupabaseRequest();
      if (!gate.allowed || !metaCheckLimiter.tryAcquire('game_meta').allowed) {
        return localMeta;
      }
      const startedAt = Date.now();
      try {
        const res = await requestScheduler.schedule(RequestPriority.BACKGROUND, () =>
          withPromiseTimeout(
            supabaseClient.from('game_meta').select('epoch, catalog_version').eq('id', 1).maybeSingle(),
            networkMonitor.getAdaptiveRpcTimeoutMs(2200),
            'Supabase game_meta'
          )
        );
        if (!res.error && res.data) {
          recordSupabaseCallSuccess(Date.now() - startedAt);
          const remoteEpoch = Number(res.data.epoch || 1);
          const remoteCatalogVer = Number(res.data.catalog_version || 1);
          return {
            epoch: Math.max(
              localMeta.epoch,
              Number.isFinite(remoteEpoch) && remoteEpoch >= 1 ? Math.floor(remoteEpoch) : 1
            ),
            catalogVersion: Math.max(
              localMeta.catalogVersion,
              Number.isFinite(remoteCatalogVer) && remoteCatalogVer >= 1
                ? Math.floor(remoteCatalogVer)
                : 1
            ),
            catalogInitialized: true,
          };
        }
        if (res.error) {
          recordSupabaseCallFailure(
            Date.now() - startedAt,
            res.error.message,
            isTransientBackendError(res.error.message)
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Supabase game_meta error';
        recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
      }
    }
    return localMeta;
  })();

  try {
    return await metaFetchInFlight;
  } finally {
    metaFetchInFlight = null;
  }
}

export async function fetchServerGameEpoch(force = false): Promise<number> {
  const minInterval = jitteredMetaMinInterval(getCacheConfig().metaCheckMinIntervalMs);
  if (!force && lastMetaCheckAt > 0 && Date.now() - lastMetaCheckAt < minInterval) {
    return getLocalGameMeta().epoch;
  }
  lastMetaCheckAt = Date.now();
  const meta = await fetchGameMeta();
  return meta.epoch;
}

/**
 * Hydrates ONLY lightweight navigation summaries from IndexedDB if valid and unexpired.
 * Never makes a Supabase request on cold boot if cache is missing (waits for authorized QR scan or explicit sync)
 * or if cache is still fresh.
 */
export async function readCachedCatalogSummaries(epoch?: number): Promise<{
  summaries: PuzzleSummary[];
  epoch: number;
  catalogVersion: number;
  isValid: boolean;
} | null> {
  const targetEpoch = Math.max(
    1,
    Math.floor(epoch ?? Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1))
  );
  const meta = await getCatalogMetaIdb(targetEpoch);
  if (!meta || !meta.verifiedStorage || meta.puzzleCount <= 0) return null;
  const summaries = await getPuzzleSummariesIdb(targetEpoch);
  if (summaries.length === 0) return null;
  return {
    summaries,
    epoch: meta.epoch,
    catalogVersion: meta.catalogVersion,
    isValid: Date.now() <= meta.expiresAt,
  };
}

async function fetchEdgeCacheEndpoint<T>(
  pathWithQuery: string,
  timeoutMs?: number,
  requestInit: RequestInit = {}
): Promise<{ ok: true; data: T } | { ok: false; routeMissing: boolean; status: number }> {
  return edgeClient.fetchJson<T>(pathWithQuery, timeoutMs, requestInit);
}

export async function rememberUnlockedStartRoot(
  epoch: number,
  rootPuzzleId: number,
  startCodeDigest: string
): Promise<void> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const cleanRoot = Math.max(1, Math.floor(rootPuzzleId));
  const cleanDigest = String(startCodeDigest || '').trim().toLowerCase();
  if (!cleanRoot) return;
  const key = `unlocked_roots:${cleanEpoch}`;
  const existing =
    (await getSessionStateIdb<Array<{ rootId: number; digest: string }>>(key)) || [];
  const filtered = existing.filter((entry) => entry.rootId !== cleanRoot);
  filtered.push({ rootId: cleanRoot, digest: cleanDigest });
  await setSessionStateIdb(key, filtered);
}

export async function getRememberedUnlockedRoots(
  epoch: number
): Promise<Array<{ rootId: number; digest: string }>> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const key = `unlocked_roots:${cleanEpoch}`;
  const existing = await getSessionStateIdb<Array<{ rootId: number; digest: string }>>(key);
  return Array.isArray(existing) ? existing : [];
}

export async function awaitPendingLinkedPoolsForEpoch(epoch: number): Promise<void> {
  const prefix = `${Math.max(1, Math.floor(epoch))}:`;
  const matching = linkedPoolCoalescer.keysWithPrefix(prefix);
  if (matching.length > 0) {
    await Promise.allSettled(matching);
  }
}

/**
 * Login Starter Pack Retrieval:
 * 1. Returns valid IndexedDB catalog immediately if present & unexpired.
 * 2. Otherwise fetches ONLY starter/start-key puzzles + shared memes (no linked downstream puzzles)
 *    preferring the singleflight Server/Edge cache (`/api/starter-pack`) before Supabase RPC.
 */
export async function retrieveAndCacheStarterPackOnLogin(params: {
  tid: string;
  sessionId: string;
  sessionToken?: string;
  epoch: number;
  catalogVersion?: number;
  forceRefresh?: boolean;
}): Promise<{
  summaries: PuzzleSummary[];
  epoch: number;
  catalogVersion: number;
  source: 'indexeddb' | 'edge-cache' | 'supabase';
  verifiedStorage: boolean;
}> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  if (!cleanTid) {
    throw new Error('Authorized team session required before retrieving starter puzzles.');
  }

  const cacheCfg = getCacheConfig();
  const targetEpoch = Math.max(1, Math.floor(params.epoch || 1));
  const now = Date.now();
  const existingMeta = await getCatalogMetaIdb(targetEpoch);

  if (!params.forceRefresh && existingMeta && (await hasValidCatalogInIdb(targetEpoch))) {
    const summaries = await getPuzzleSummariesIdb(targetEpoch);
    if (summaries.length > 0) {
      const minInterval = jitteredMetaMinInterval(cacheCfg.metaCheckMinIntervalMs);
      if (isBrowserOnline() && now - lastMetaCheckAt >= minInterval) {
        lastMetaCheckAt = now;
        void fetchGameMeta()
          .then((meta) => {
            if (meta.epoch > targetEpoch || meta.catalogVersion > existingMeta.catalogVersion) {
              void retrieveAndCacheStarterPackOnLogin({
                tid: cleanTid,
                sessionId: params.sessionId,
                sessionToken: params.sessionToken,
                epoch: meta.epoch,
                catalogVersion: meta.catalogVersion,
                forceRefresh: true,
              });
            }
          })
          .catch(() => {});
      }
      return {
        summaries,
        epoch: existingMeta.epoch,
        catalogVersion: existingMeta.catalogVersion,
        source: 'indexeddb',
        verifiedStorage: existingMeta.verifiedStorage,
      };
    }
  }

  if (!isBrowserOnline()) {
    const offlineSummaries = await getPuzzleSummariesIdb(targetEpoch);
    if (offlineSummaries.length > 0) {
      return {
        summaries: offlineSummaries,
        epoch: targetEpoch,
        catalogVersion: existingMeta?.catalogVersion || 1,
        source: 'indexeddb',
        verifiedStorage: Boolean(existingMeta?.verifiedStorage),
      };
    }
    throw new Error('Offline with no cached puzzle dataset. Reconnect and sign in again.');
  }

  const singleflightKey = params.forceRefresh ? `starter:${targetEpoch}:force:${now}` : `starter:${targetEpoch}`;

  return starterFetchCoalescer.run(singleflightKey, async () => {
    lastMetaCheckAt = now;
    activeCatalogSyncCount += 1;
    void refreshSyncStatus();

    try {
      let fetchedPuzzles: Puzzle[] = [];
      let fetchedMemes: MemeEntry[] = [];
      let resolvedEpoch = targetEpoch;
      const minCatalogVersion = Math.max(
        existingMeta?.catalogVersion || 1,
        Math.floor(params.catalogVersion || 0)
      );
      let resolvedVersion = minCatalogVersion;
      let starterOnly = true;
      let source: 'edge-cache' | 'supabase' = 'supabase';

      const applyPayload = (data: {
        epoch?: number;
        catalogVersion?: number;
        starterOnly?: boolean;
        puzzles?: Record<string, unknown>[];
        memes?: Record<string, unknown>[];
      }): boolean => {
        if (!Array.isArray(data.puzzles) || data.puzzles.length === 0) return false;
        const payloadEpoch = Math.max(1, Number(data.epoch || targetEpoch));
        const payloadVersion = Math.max(1, Number(data.catalogVersion || 1));
        if (payloadEpoch < targetEpoch || (payloadEpoch === targetEpoch && payloadVersion < minCatalogVersion)) {
          return false;
        }
        resolvedEpoch = payloadEpoch;
        resolvedVersion = payloadVersion;
        starterOnly = data.starterOnly !== false;
        fetchedPuzzles = data.puzzles.map((p) => normalizeLoadedPuzzle(p as Partial<Puzzle>, true));
        fetchedMemes = Array.isArray(data.memes)
          ? data.memes
              .map((m) => ({
                memeid: String(m.memeid || '').trim().toUpperCase(),
                ytlink: String(m.ytlink || '').trim(),
                starttime: Number(m.starttime || 0),
                endtime: Number(m.endtime || 0),
                isCustom: true,
              }))
              .filter((m) => Boolean(m.memeid && m.ytlink))
          : [];
        return fetchedPuzzles.length > 0;
      };

      // 1st choice: Shared Server/Edge cache (adaptive timeout)
      const edgeRes = await fetchEdgeCacheEndpoint<{
        epoch?: number;
        catalogVersion?: number;
        starterOnly?: boolean;
        puzzles?: Record<string, unknown>[];
        memes?: Record<string, unknown>[];
      }>(`/api/starter-pack?epoch=${targetEpoch}&v=${resolvedVersion}`);

      if (edgeRes.ok && applyPayload(edgeRes.data)) {
        source = 'edge-cache';
      }

      // 2nd choice: Supabase Starter Pack RPC (scheduled via HIGH lane with adaptive timeout)
      const supabaseClient = fetchedPuzzles.length === 0 ? getSupabaseClient() : null;
      if (
        fetchedPuzzles.length === 0 &&
        supabaseClient &&
        catalogLimiter.tryAcquire(cleanTid).allowed
      ) {
        const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(7500);
        await requestScheduler.schedule(RequestPriority.HIGH, async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt > 0) {
              await new Promise<void>((resolve) =>
                window.setTimeout(resolve, 300 + Math.floor(Math.random() * 350))
              );
            }
            const startedAt = Date.now();
            try {
              const rpcTid = cleanTid === 'GUEST' ? '' : cleanTid;
              const rpcRes = await withAbortableRpcTimeout(
                (signal) =>
                  supabaseClient
                    .rpc('get_starter_puzzle_pack', {
                      p_tid: rpcTid,
                      p_session_id: params.sessionId || '',
                    })
                    .abortSignal(signal),
                rpcTimeoutMs,
                'Supabase starter puzzle pack RPC'
              );

              if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
                recordSupabaseCallSuccess(Date.now() - startedAt);
                if (applyPayload(rpcRes.data as Record<string, unknown>)) {
                  source = 'supabase';
                }
                break;
              } else if (rpcRes.error) {
                if (isRpcMissingError(rpcRes.error)) {
                  const legacyRes = await withPromiseTimeout(
                    supabaseClient.rpc('get_authorized_puzzle_catalog', {
                      p_tid: rpcTid,
                      p_session_id: params.sessionId || '',
                      p_session_token: activeTeamSessionTokens.get(cleanTid) || params.sessionToken || '',
                    }),
                    networkMonitor.getAdaptiveRpcTimeoutMs(6000),
                    'Supabase authorized catalog RPC fallback'
                  );
                  if (!legacyRes.error && legacyRes.data && typeof legacyRes.data === 'object') {
                    recordSupabaseCallSuccess(Date.now() - startedAt);
                    applyPayload({
                      ...(legacyRes.data as Record<string, unknown>),
                      starterOnly: false,
                    });
                  }
                  break;
                }
                recordSupabaseCallFailure(
                  Date.now() - startedAt,
                  rpcRes.error.message,
                  isTransientBackendError(rpcRes.error.message)
                );
                if (attempt === 0 && isTransientBackendError(rpcRes.error.message)) continue;
                break;
              }
            } catch (rpcErr) {
              const msg = rpcErr instanceof Error ? rpcErr.message : 'Starter pack RPC error';
              recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
              if (attempt === 0 && isTransientBackendError(msg)) continue;
              break;
            }
          }
        });
      }

      if (fetchedPuzzles.length === 0) {
        const cachedSummaries = await getPuzzleSummariesIdb(targetEpoch);
        if (cachedSummaries.length > 0) {
          return {
            summaries: cachedSummaries,
            epoch: targetEpoch,
            catalogVersion: existingMeta?.catalogVersion || 1,
            source: 'indexeddb' as const,
            verifiedStorage: Boolean(existingMeta?.verifiedStorage),
          };
        }
        throw new Error('Could not load starter puzzles from server. Check connection and try again.');
      }

      const storeResult = await storeStarterCatalogIdb({
        epoch: resolvedEpoch,
        catalogVersion: resolvedVersion,
        puzzles: fetchedPuzzles,
        memes: fetchedMemes,
        teamTid: cleanTid,
        ttlMs: cacheCfg.catalogTtlMs,
        isPartialCatalog: starterOnly,
      });

      if (!storeResult.verified) {
        throw new Error('Failed to verify the local starter puzzle cache.');
      }

      const summaries = await getPuzzleSummariesIdb(resolvedEpoch);
      return {
        summaries,
        epoch: resolvedEpoch,
        catalogVersion: resolvedVersion,
        source,
        verifiedStorage: storeResult.meta.verifiedStorage,
      };
    } finally {
      activeCatalogSyncCount = Math.max(0, activeCatalogSyncCount - 1);
      void refreshSyncStatus();
    }
  });
}

/**
 * Background / On-Demand Linked Puzzle Pool Preloader:
 * Fetches ONLY the connected puzzle graph starting from `rootPuzzleId`, using the
 * shared Edge/Server cache (`/api/puzzle-pool`) first so 300 concurrent teams hit Edge RAM
 * instead of hammering Supabase PostgreSQL, then merges cleanly into IndexedDB.
 */
export async function preloadLinkedPuzzlePool(params: {
  rootPuzzleId: number;
  startCode?: string;
  startCodeDigest?: string;
  tid: string;
  sessionId?: string;
  sessionToken?: string;
  epoch: number;
  catalogVersion?: number;
  forceRefresh?: boolean;
}): Promise<{
  summaries: PuzzleSummary[];
  epoch: number;
  catalogVersion: number;
  source: 'indexeddb' | 'edge-cache' | 'supabase';
  rootPuzzleId: number;
} | null> {
  const cleanRootId = Math.max(1, Math.floor(params.rootPuzzleId || 0));
  if (!cleanRootId) return null;

  const targetEpoch = Math.max(1, Math.floor(params.epoch || 1));
  const cleanTid = String(params.tid || 'GUEST').trim().toUpperCase();
  const digest = String(
    params.startCodeDigest || (params.startCode ? sha256NormalizedHex(params.startCode) : '')
  )
    .trim()
    .toLowerCase();

  if (digest) {
    void rememberUnlockedStartRoot(targetEpoch, cleanRootId, digest).catch(() => {});
  }

  if (!params.forceRefresh && (await hasLinkedPoolLoadedIdb(targetEpoch, cleanRootId, params.catalogVersion))) {
    const existingMeta = await getCatalogMetaIdb(targetEpoch);
    const summaries = await getPuzzleSummariesIdb(targetEpoch);
    return {
      summaries,
      epoch: existingMeta?.epoch || targetEpoch,
      catalogVersion: existingMeta?.catalogVersion || params.catalogVersion || 1,
      source: 'indexeddb',
      rootPuzzleId: cleanRootId,
    };
  }

  if (!isBrowserOnline()) {
    return null;
  }

  const inFlightKey = params.forceRefresh
    ? `${targetEpoch}:${cleanRootId}:force:${Date.now()}`
    : `${targetEpoch}:${cleanRootId}`;
  const cacheCfg = getCacheConfig();

  return linkedPoolCoalescer.run(inFlightKey, async () => {
    activeCatalogSyncCount += 1;
    void refreshSyncStatus();
    try {
      const existingMeta = await getCatalogMetaIdb(targetEpoch);
      let resolvedEpoch = targetEpoch;
      let resolvedVersion = Math.max(
        1,
        existingMeta?.catalogVersion || 1,
        Math.floor(params.catalogVersion || 0)
      );
      let fetchedPuzzles: Puzzle[] = [];
      let isPartial = true;
      let source: 'edge-cache' | 'supabase' = 'supabase';

      const applyPoolPayload = (data: {
        epoch?: number;
        catalogVersion?: number;
        puzzles?: Record<string, unknown>[];
      }): boolean => {
        if (!Array.isArray(data.puzzles) || data.puzzles.length === 0) return false;
        const payloadEpoch = Math.max(1, Number(data.epoch || targetEpoch));
        const payloadVersion = Math.max(1, Number(data.catalogVersion || 1));
        if (payloadEpoch < targetEpoch || (payloadEpoch === targetEpoch && payloadVersion < resolvedVersion)) {
          return false;
        }
        resolvedEpoch = payloadEpoch;
        resolvedVersion = payloadVersion;
        fetchedPuzzles = data.puzzles.map((p) => normalizeLoadedPuzzle(p as Partial<Puzzle>, true));
        return fetchedPuzzles.length > 0;
      };

      // 1st choice: Shared Server/Edge cache (skip when re-hydrating a start-code-gated track
      // without the plaintext startCode, because edge uses EDGE_CACHE and requires a startCode)
      const hasPlainStartCode = String(params.startCode || '').trim().length > 0;
      const requiresTeamSessionFallback =
        !hasPlainStartCode && String(params.startCodeDigest || '').trim().length > 0;
      const query = new URLSearchParams({
        rootId: String(cleanRootId),
        epoch: String(targetEpoch),
        v: String(resolvedVersion),
      });
      const maxEdgeAttempts = requiresTeamSessionFallback
        ? 0
        : networkMonitor.getTier() === 'slow'
          ? 1
          : 2;

      for (let attempt = 0; attempt < maxEdgeAttempts; attempt++) {
        if (edgeClient.isInCooldown()) break;
        if (attempt > 0) {
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, 250 + Math.floor(Math.random() * 350))
          );
        }
        const edgeRes = await fetchEdgeCacheEndpoint<{
          epoch?: number;
          catalogVersion?: number;
          puzzles?: Record<string, unknown>[];
        }>(`/api/puzzle-pool?${query.toString()}`, undefined, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: params.startCode || '' }),
        });

        if (edgeRes.ok) {
          if (applyPoolPayload(edgeRes.data)) {
            source = 'edge-cache';
          }
          break;
        }
        if (edgeRes.routeMissing || edgeRes.status === 403 || edgeRes.status === 400 || edgeRes.status === 0) {
          break;
        }
      }

      // 2nd choice: Supabase Recursive Linked Pool RPC
      const supabaseClient = fetchedPuzzles.length === 0 ? getSupabaseClient() : null;
      if (
        fetchedPuzzles.length === 0 &&
        supabaseClient &&
        catalogLimiter.tryAcquire(`pool:${cleanTid}:${cleanRootId}`).allowed
      ) {
        const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(7500);
        await requestScheduler.schedule(RequestPriority.HIGH, async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt > 0) {
              await new Promise<void>((resolve) =>
                window.setTimeout(resolve, 300 + Math.floor(Math.random() * 350))
              );
            }
            const startedAt = Date.now();
            try {
              const rpcRes = await withAbortableRpcTimeout(
                (signal) =>
                  supabaseClient
                    .rpc('get_linked_puzzle_pool', {
                      p_root_id: cleanRootId,
                      p_start_code: params.startCode || '',
                      p_tid: cleanTid,
                      p_session_id: params.sessionId || '',
                      p_session_token: activeTeamSessionTokens.get(cleanTid) || params.sessionToken || '',
                    })
                    .abortSignal(signal),
                rpcTimeoutMs,
                'Supabase linked puzzle pool RPC'
              );

              if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
                recordSupabaseCallSuccess(Date.now() - startedAt);
                if (applyPoolPayload(rpcRes.data as Record<string, unknown>)) {
                  source = 'supabase';
                }
                break;
              } else if (rpcRes.error) {
                if (isRpcMissingError(rpcRes.error)) {
                  const legacyRes = await withPromiseTimeout(
                    supabaseClient.rpc('get_authorized_puzzle_catalog', {
                      p_tid: cleanTid,
                      p_session_id: params.sessionId || '',
                      p_session_token: activeTeamSessionTokens.get(cleanTid) || params.sessionToken || '',
                    }),
                    networkMonitor.getAdaptiveRpcTimeoutMs(6000),
                    'Supabase catalog fallback RPC'
                  );
                  if (!legacyRes.error && legacyRes.data && typeof legacyRes.data === 'object') {
                    recordSupabaseCallSuccess(Date.now() - startedAt);
                    if (applyPoolPayload(legacyRes.data as Record<string, unknown>)) {
                      isPartial = false;
                    }
                  }
                  break;
                }
                if (/unauthorized team session/i.test(String(rpcRes.error.message || '')) && cleanTid) {
                  emitTeamSessionRevoked(cleanTid);
                }
                recordSupabaseCallFailure(
                  Date.now() - startedAt,
                  rpcRes.error.message,
                  isTransientBackendError(rpcRes.error.message)
                );
                if (attempt === 0 && isTransientBackendError(rpcRes.error.message)) continue;
                break;
              }
            } catch (rpcErr) {
              const msg = rpcErr instanceof Error ? rpcErr.message : 'Linked pool RPC error';
              recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
              if (attempt === 0 && isTransientBackendError(msg)) continue;
              break;
            }
          }
        });
      }

      if (fetchedPuzzles.length === 0) return null;

      await mergeCatalogChunkIdb({
        epoch: resolvedEpoch,
        catalogVersion: resolvedVersion,
        puzzles: fetchedPuzzles,
        rootPuzzleId: cleanRootId,
        teamTid: cleanTid,
        ttlMs: cacheCfg.catalogTtlMs,
        isPartialCatalog: isPartial,
      });

      const summaries = await getPuzzleSummariesIdb(resolvedEpoch);
      return {
        summaries,
        epoch: resolvedEpoch,
        catalogVersion: resolvedVersion,
        source,
        rootPuzzleId: cleanRootId,
      };
    } finally {
      activeCatalogSyncCount = Math.max(0, activeCatalogSyncCount - 1);
      void refreshSyncStatus();
    }
  });
}

/**
 * Ensures any background linked-pool preloads (or missing child pools for already-unlocked roots)
 * are awaited and hydrated before rejecting a QR scan as invalid.
 */
export async function hydrateMissingTrackPoolsForScan(params: {
  epoch: number;
  tid: string;
  sessionId: string;
  catalogVersion?: number;
  solvedIds: number[];
  unlockedIds: number[];
}): Promise<PuzzleSummary[]> {
  const targetEpoch = Math.max(1, Math.floor(params.epoch || 1));

  // 1. Wait for any in-flight background pool fetch started after Start Key
  await awaitPendingLinkedPoolsForEpoch(targetEpoch);

  const initialSummaries = await getPuzzleSummariesIdb(targetEpoch);
  if (!isBrowserOnline()) return initialSummaries;

  const knownIds = new Set(initialSummaries.map((s) => Number(s.id)));
  const rememberedRoots = await getRememberedUnlockedRoots(targetEpoch);
  const rootDigests = new Map<number, string>(
    rememberedRoots.map((r) => [r.rootId, r.digest])
  );

  // Collect any starter/solved puzzles whose nextPuzzleId targets aren't in IndexedDB yet
  const candidateRoots = new Set<number>(rememberedRoots.map((r) => r.rootId));
  initialSummaries.forEach((s) => {
    const id = Number(s.id);
    const childIds = (s.nextPuzzleId || []).map(Number).filter((n) => n > 0 && !Number.isNaN(n));
    const hasMissingChild = childIds.some((childId) => !knownIds.has(childId));
    const hasTouchedChild = childIds.some(
      (childId) => params.solvedIds.includes(childId) || params.unlockedIds.includes(childId)
    );
    const isTouched =
      params.solvedIds.includes(id) ||
      (params.unlockedIds.includes(id) && !isStartingPuzzle(s)) ||
      hasTouchedChild;
    if (isTouched && hasMissingChild) {
      candidateRoots.add(id);
    }
  });

  if (candidateRoots.size > 0) {
    await Promise.allSettled(
      Array.from(candidateRoots).map(async (rootId) => {
        const alreadyLoaded = await hasLinkedPoolLoadedIdb(
          targetEpoch,
          rootId,
          params.catalogVersion
        );
        if (alreadyLoaded) return null;
        const cachedPuzzle = await getPuzzleByIdIdb(targetEpoch, rootId);
        const digest =
          rootDigests.get(rootId) || String(cachedPuzzle?.startCodeDigest || '').trim();
        return preloadLinkedPuzzlePool({
          rootPuzzleId: rootId,
          startCodeDigest: digest,
          tid: params.tid,
          sessionId: params.sessionId,
          epoch: targetEpoch,
          catalogVersion: params.catalogVersion,
        });
      })
    );
  }

  return getPuzzleSummariesIdb(targetEpoch);
}

// Cache-first single-item lookups (ZERO Supabase requests)
export async function getCachedPuzzleById(epoch: number, id: number): Promise<Puzzle | null> {
  return getPuzzleByIdIdb(epoch, id);
}

export async function getCachedPuzzleByLinkId(
  epoch: number,
  linkid: string
): Promise<Puzzle | null> {
  return getPuzzleByLinkIdIdb(epoch, linkid);
}

export async function getCachedNextPuzzles(
  epoch: number,
  puzzle: Puzzle | PuzzleSummary | null
): Promise<Puzzle[]> {
  if (
    !puzzle ||
    puzzle.revealMode === 'mini_celebration' ||
    puzzle.revealMode === 'end_celebration' ||
    !Array.isArray(puzzle.nextPuzzleId) ||
    puzzle.nextPuzzleId.length === 0
  ) {
    return [];
  }
  return getPuzzlesByIdsIdb(epoch, puzzle.nextPuzzleId);
}

export async function getCachedMemeById(epoch: number, memeid: string): Promise<MemeEntry | null> {
  return getMemeByIdIdb(epoch, memeid);
}

// Admin Studio Catalog Loader (Admin-only; loads full editable objects via secure RPC first)
export async function loadAdminCatalog(adminKey?: string): Promise<{
  puzzles: Puzzle[];
  teams: TeamEntry[];
  memes: MemeEntry[];
  config: GameConfig;
  catalogInitialized: boolean;
}> {
  const overrides = readLocalOverrides();
  if (hasSupabaseBackend() && !isBrowserOnline()) {
    throw new Error('You are offline. Connect to the internet to load the organizer catalog.');
  }
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);

  if (supabaseClient && adminCreds && !isRpcMarkedUnavailable('admin_get_catalog')) {
    const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(10_000);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250 + Math.floor(Math.random() * 250)));
      }
      const startedAt = Date.now();
      let rpcRes: { data: unknown; error: { code?: string; message?: string } | null };
      try {
        rpcRes = await requestScheduler.schedule(RequestPriority.HIGH, () =>
          withAbortableRpcTimeout(
            (signal) =>
              supabaseClient
                .rpc('admin_get_catalog', {
                  p_email: adminCreds.email,
                  p_password: adminCreds.password,
                })
                .abortSignal(signal),
            rpcTimeoutMs,
            'Supabase admin_get_catalog RPC'
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Admin catalog request failed';
        const transient = isTransientBackendError(msg);
        recordSupabaseCallFailure(Date.now() - startedAt, msg, transient);
        if (attempt === 0 && transient && isBrowserOnline()) {
          continue;
        }
        throw new Error(transient ? 'Admin server is busy loading catalog. Try again.' : msg);
      }

      if (rpcRes.error) {
        if (isRpcMissingError(rpcRes.error)) {
          markRpcUnavailable('admin_get_catalog');
          break;
        }
        const errMsg = rpcRes.error.message || '';
        const transient = isTransientBackendError(errMsg);
        recordSupabaseCallFailure(Date.now() - startedAt, errMsg, transient);
        if (attempt === 0 && transient && isBrowserOnline()) {
          continue;
        }
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'loading admin catalog'));
      }

      if (rpcRes.data && typeof rpcRes.data === 'object') {
        recordSupabaseCallSuccess(Date.now() - startedAt);
        const payload = rpcRes.data as {
          teams?: Record<string, unknown>[];
          puzzles?: Record<string, unknown>[];
          memes?: Record<string, unknown>[];
        };
        const remoteTeams = Array.isArray(payload.teams)
          ? payload.teams
              .map((row) => mapSupabaseTeamRow(row))
              .filter((t) => Boolean(t.tid && t.team))
              .sort((a, b) => a.tid.localeCompare(b.tid, undefined, { numeric: true }))
          : [];
        const remoteMemes = Array.isArray(payload.memes)
          ? payload.memes
              .map((row) => mapSupabaseMemeRow(row))
              .filter((m) => Boolean(m.memeid && m.ytlink))
              .sort((a, b) => a.memeid.localeCompare(b.memeid, undefined, { numeric: true }))
          : [];
        const remotePuzzles = Array.isArray(payload.puzzles)
          ? payload.puzzles
              .map((row) => mapSupabasePuzzleRow(row, true))
              .filter((p) => Boolean(p.id && p.linkid))
              .sort((a, b) => a.id - b.id)
          : [];

        if (remoteTeams.length > 0) {
          void setSessionStateIdb('teams_fallback', remoteTeams);
          rebuildTeamsIndex(remoteTeams);
        }

        return {
          puzzles: remotePuzzles,
          teams: remoteTeams,
          memes: remoteMemes,
          config: getGameConfig(),
          catalogInitialized: true,
        };
      }

      recordSupabaseCallFailure(Date.now() - startedAt, 'Invalid admin_get_catalog response', true);
      if (attempt === 0 && isBrowserOnline()) continue;
      throw new Error('Admin catalog server returned an invalid response.');
    }
  }

  if (hasSupabaseBackend() && !adminCreds) {
    throw new Error('Admin session expired. Sign in again to load the catalog.');
  }

  const [teams, remoteMemesRes, remotePuzzlesRes] = await Promise.all([
    loadMergedTeams(),
    supabaseClient
      ? withPromiseTimeout(
          supabaseClient.from('memes').select('memeid,ytlink,starttime,endtime'),
          networkMonitor.getAdaptiveRpcTimeoutMs(5000),
          'Supabase admin memes'
        )
      : Promise.resolve(null),
    supabaseClient
      ? withPromiseTimeout(
          supabaseClient
            .from('puzzles')
            .select(
              'id,linkid,badge_id,question_python,question_cpp,answer,next_puzzle_id,start_code,requires_start_code,location_clue,level,points,hint,has_hint,hint_penalty,tab_switch_penalty_seconds,pokemon_id,pokemon_name,attack_id,reveal_mode,map_reward'
            ),
          networkMonitor.getAdaptiveRpcTimeoutMs(5000),
          'Supabase admin puzzles'
        )
      : Promise.resolve(null),
  ]);

  if (remoteMemesRes?.error) {
    throw new Error(formatSupabaseRpcError(remoteMemesRes.error, 'loading memes catalog'));
  }
  if (remotePuzzlesRes?.error) {
    throw new Error(formatSupabaseRpcError(remotePuzzlesRes.error, 'loading puzzles catalog'));
  }

  const remoteMemes =
    remoteMemesRes && !remoteMemesRes.error && Array.isArray(remoteMemesRes.data)
      ? remoteMemesRes.data
          .map((row) => mapSupabaseMemeRow(row as Record<string, unknown>))
          .filter((m) => Boolean(m.memeid && m.ytlink))
      : [];

  const deletedMemes = new Set(overrides.memesDelete.map((m) => m.toUpperCase()));
  const memesMap = new Map<string, MemeEntry>();
  remoteMemes.forEach((m) => {
    const memeid = String(m.memeid || '').trim().toUpperCase();
    const ytlink = String(m.ytlink || '').trim();
    if (!memeid || !ytlink) return;
    memesMap.set(memeid, {
      memeid,
      ytlink,
      starttime: Number(m.starttime || 0),
      endtime: Number(m.endtime || 0),
      isCustom: Boolean(m.isCustom),
    });
  });
  Object.values(overrides.memesUpsert).forEach((m) => {
    const memeid = String(m.memeid || '').trim().toUpperCase();
    if (!memeid || deletedMemes.has(memeid)) return;
    memesMap.set(memeid, { ...m, memeid });
  });

  const remotePuzzles =
    remotePuzzlesRes && !remotePuzzlesRes.error && Array.isArray(remotePuzzlesRes.data)
      ? remotePuzzlesRes.data
          .map((row) => mapSupabasePuzzleRow(row as Record<string, unknown>, true))
          .filter((p) => Boolean(p.id && p.linkid))
      : [];

  const deletedPuzzles = new Set(overrides.puzzlesDelete);
  const puzzlesMap = new Map<number, Puzzle>();
  remotePuzzles.forEach((p) => {
    const norm = normalizeLoadedPuzzle(p, Boolean(p.isCustom));
    puzzlesMap.set(norm.id, norm);
  });
  Object.values(overrides.puzzlesUpsert).forEach((p) => {
    const norm = normalizeLoadedPuzzle(p, true);
    if (!deletedPuzzles.has(norm.id)) puzzlesMap.set(norm.id, norm);
  });

  return {
    puzzles: Array.from(puzzlesMap.values()).sort((a, b) => a.id - b.id),
    teams,
    memes: Array.from(memesMap.values()).sort((a, b) =>
      a.memeid.localeCompare(b.memeid, undefined, { numeric: true })
    ),
    config: getGameConfig(),
    catalogInitialized: true,
  };
}

// ==========================================
// SESSION, NOTEBOOK & PROGRESS CACHE (IndexedDB + Fast Memory Map)
// ==========================================
export interface RememberedTeamInfo {
  email?: string;
  teamName: string;
  tid: string;
  mission: string;
  language: LanguageCode;
}

export interface SavedGameState {
  currentStep: StepId;
  currentTeam: string;
  currentTeamTid: string;
  currentMissionLevel: string;
  currentLanguage: LanguageCode;
  sessionId: string;
  tabSwitchCount: number;
  currentPuzzleId: number | null;
  lastSolveExit?: boolean;
  lastSolveRepeat?: boolean;
  lastSolveRepeatPenaltyPoints?: number;
  activeRepeatAnchor?: { puzzleId: number; amount: number; anchorId: string } | null;
  revealKey?: number;
  penaltyVisible?: boolean;
  penaltyRemainingMs?: number;
  penaltyTotalSeconds?: number;
  penaltyRingIteration?: number;
  penaltyResetCount?: number;
  globalTimerStartedAt?: number | null;
  globalTimerSession?: number;
  collectedMapPuzzles?: number[];
  unlockedMapParts?: number[];
  mapCompleted?: boolean;
}

let activeRememberedTeam: RememberedTeamInfo | null = null;
let activeSavedGameState: Partial<SavedGameState> = {};
const activeProgressMap = new Map<string, TeamProgressDoc>();
const activeTeamSessionTokens = new Map<string, string>();
const activeTeamSessionIds = new Map<string, string>();
const cachedAuthEmailsByTid = new Map<string, Set<string>>();

function trackAuthEmailForTid(tid: string, email: string): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEmail = normalizeEmail(email);
  if (!cleanTid || !cleanEmail) return;
  let set = cachedAuthEmailsByTid.get(cleanTid);
  if (!set) {
    set = new Set<string>();
    cachedAuthEmailsByTid.set(cleanTid, set);
  }
  set.add(cleanEmail);
}

async function invalidateCachedTeamAuth(params: {
  tid?: string;
  emails?: Array<string | undefined | null>;
}): Promise<void> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  const emailsToClear = new Set<string>();
  (params.emails || []).forEach((email) => {
    const clean = normalizeEmail(String(email || ''));
    if (clean) emailsToClear.add(clean);
  });

  if (cleanTid) {
    activeTeamSessionTokens.delete(cleanTid);
    activeTeamSessionIds.delete(cleanTid);
    const tracked = cachedAuthEmailsByTid.get(cleanTid);
    if (tracked) {
      tracked.forEach((e) => emailsToClear.add(e));
      cachedAuthEmailsByTid.delete(cleanTid);
    }
    const remembered = await getSessionStateIdb<RememberedTeamInfo>('remembered_team').catch(() => null);
    if (remembered?.email && String(remembered.tid || '').trim().toUpperCase() === cleanTid) {
      emailsToClear.add(normalizeEmail(remembered.email));
    }
    const overrides = readLocalOverrides();
    const overrideTeam = overrides.teamsUpsert[cleanTid];
    if (overrideTeam) {
      extractTeamEmails(overrideTeam).forEach((e) => emailsToClear.add(normalizeEmail(e)));
    }
  }

  await Promise.all(
    Array.from(emailsToClear).map((email) =>
      deleteSessionStateIdb(`auth_team:${email}`).catch(() => {})
    )
  );
}

export function setActiveTeamSession(tid: string, sessionToken: string, sessionId = ''): void {
  const cleanTid = tid.trim().toUpperCase();
  if (cleanTid && sessionToken) {
    activeTeamSessionTokens.set(cleanTid, sessionToken);
    if (sessionId.trim()) activeTeamSessionIds.set(cleanTid, sessionId.trim());
  }
}

export function getActiveTeamSessionId(tid: string): string {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return '';
  return activeTeamSessionIds.get(cleanTid) || '';
}

function clearCurrentPuzzleDebounceTimer(): void {
  if (currentPuzzleDebounceTimer !== null) {
    window.clearTimeout(currentPuzzleDebounceTimer);
    currentPuzzleDebounceTimer = null;
  }
}

function clearGameplayTimersForTid(tid?: string): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (cleanTid) {
    const timerId = gameplayDebounceTimerMap.get(cleanTid);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      gameplayDebounceTimerMap.delete(cleanTid);
    }
    pendingGameplaySaveMap.delete(cleanTid);
    return;
  }
  gameplayDebounceTimerMap.forEach((timerId) => window.clearTimeout(timerId));
  gameplayDebounceTimerMap.clear();
  pendingGameplaySaveMap.clear();
}

export function clearActiveTeamSession(
  tid?: string,
  options?: { scrubPersistentAuth?: boolean; keepTokenForFlush?: boolean }
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  clearCurrentPuzzleDebounceTimer();

  if (options?.keepTokenForFlush) {
    if (cleanTid) {
      activeTeamSessionIds.delete(cleanTid);
    } else {
      activeTeamSessionIds.clear();
    }
    if (options?.scrubPersistentAuth) {
      void scrubPersistedTeamAuth(cleanTid || undefined);
    }
    return;
  }

  clearGameplayTimersForTid(cleanTid || undefined);
  if (cleanTid) {
    activeTeamSessionTokens.delete(cleanTid);
    activeTeamSessionIds.delete(cleanTid);
  } else {
    activeTeamSessionTokens.clear();
    activeTeamSessionIds.clear();
  }
  if (options?.scrubPersistentAuth !== false) {
    void scrubPersistedTeamAuth(cleanTid || undefined);
  }
}

async function scrubPersistedTeamAuth(tid?: string): Promise<void> {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const emailsToClear = new Set<string>();
  if (cleanTid) {
    const tracked = cachedAuthEmailsByTid.get(cleanTid);
    if (tracked) {
      tracked.forEach((e) => emailsToClear.add(e));
      cachedAuthEmailsByTid.delete(cleanTid);
    }
    const remembered = await getSessionStateIdb<RememberedTeamInfo>('remembered_team').catch(() => null);
    if (remembered?.email && String(remembered.tid || '').trim().toUpperCase() === cleanTid) {
      emailsToClear.add(normalizeEmail(remembered.email));
    }
  } else {
    cachedAuthEmailsByTid.forEach((emails) => emails.forEach((e) => emailsToClear.add(e)));
    cachedAuthEmailsByTid.clear();
    const remembered = await getSessionStateIdb<RememberedTeamInfo>('remembered_team').catch(() => null);
    if (remembered?.email) {
      emailsToClear.add(normalizeEmail(remembered.email));
    }
  }
  await Promise.all(
    Array.from(emailsToClear).map((email) =>
      deleteSessionStateIdb(`auth_team:${email}`).catch(() => {})
    )
  );
}

export async function verifyTeamStartCode(params: {
  tid: string;
  sessionId: string;
  rootPuzzleId: number;
  startCode: string;
}): Promise<{ ok: boolean; error?: string }> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  const client = getSupabaseClient();
  const sessionToken = activeTeamSessionTokens.get(cleanTid) || '';
  if (!cleanTid || !params.sessionId || !sessionToken || !client) {
    return { ok: false, error: 'A verified team session is required to unlock this puzzle.' };
  }

  try {
    const { data, error } = await requestScheduler.schedule(RequestPriority.CRITICAL, () =>
      withAbortableRpcTimeout(
        (signal) => client.rpc('verify_team_start_code', {
          p_tid: cleanTid,
          p_session_id: params.sessionId,
          p_root_id: params.rootPuzzleId,
          p_start_code: params.startCode,
          p_session_token: sessionToken,
        }).abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(6500),
        'Team start-code verification'
      )
    );
    if (error) {
      if (/unauthorized team session/i.test(String(error.message || ''))) {
        emitTeamSessionRevoked(cleanTid);
      }
      return { ok: false, error: error.message };
    }
    const result = data as { ok?: boolean; error?: string } | null;
    return result?.ok ? { ok: true } : { ok: false, error: result?.error || 'Start code was not accepted.' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Start-code verification unavailable.' };
  }
}
const activeNotebookMap = new Map<string, Record<string, PuzzleNotebookEntry>>();
const activeHintMap = new Set<string>();

export async function hydrateSessionFromIndexedDb(epoch: number): Promise<{
  rememberedTeam: RememberedTeamInfo | null;
  savedState: Partial<SavedGameState>;
  latestRegistration: CachedRegistrationRecord | null;
  recoveredSubmissions: number;
  restoredProgressEpoch: number | null;
}> {
  await openCacheDb();
  void recoverStuckSyncingSubmissionsIdb().then((count) => {
    if (count > 0) void refreshSyncStatus();
  });

  const [remembered, saved, latestReg, storedHints] = await Promise.all([
    getSessionStateIdb<RememberedTeamInfo>('remembered_team'),
    getSessionStateIdb<Partial<SavedGameState>>('active_session'),
    getLatestRegistrationRecordIdb(epoch),
    getSessionStateIdb<string[]>('hint_used_keys'),
  ]);

  if (remembered) activeRememberedTeam = remembered;
  if (saved) activeSavedGameState = saved;
  if (Array.isArray(storedHints)) {
    storedHints.forEach((k) => activeHintMap.add(k));
  }

  let restoredProgressEpoch: number | null = null;
  const tidKey = String(saved?.currentTeamTid || remembered?.tid || '').trim().toUpperCase();
  if (tidKey) {
    let signedOut = false;
    try {
      signedOut = localStorage.getItem(STORAGE_KEYS.signedOutLock) === '1';
    } catch {
      // A storage failure should not prevent restoring locally cached progress.
    }
    const authEmail = String(remembered?.email || latestReg?.email || '').trim().toLowerCase();
    if (!signedOut && authEmail) {
      const cachedAuth = await getSessionStateIdb<{
        tid?: string;
        sessionId?: string;
        sessionToken?: string;
      }>(`auth_team:${authEmail}`);
      if (
        cachedAuth?.sessionToken &&
        String(cachedAuth.tid || '').trim().toUpperCase() === tidKey
      ) {
        setActiveTeamSession(tidKey, cachedAuth.sessionToken, cachedAuth.sessionId || '');
      }
    }
    if (
      !signedOut &&
      !activeTeamSessionTokens.get(tidKey) &&
      latestReg?.sessionToken &&
      String(latestReg.tid || '').trim().toUpperCase() === tidKey
    ) {
      setActiveTeamSession(tidKey, latestReg.sessionToken, latestReg.sessionId || '');
    }
    const [prog, nb] = await Promise.all([
      getSessionStateIdb<TeamProgressDoc>(`progress:${tidKey}`),
      getSessionStateIdb<Record<string, PuzzleNotebookEntry>>(`notebook:${tidKey}`),
    ]);
    // Load progress if it exists; epoch advance is handled by admin wipeAllLocalGameStorage
    if (prog) {
      restoredProgressEpoch = Math.max(1, Number(prog.epoch || 1));
      const queuedSolved = await getQueuedSolvedPuzzleIdsIdb(tidKey, restoredProgressEpoch);
      if (queuedSolved.length > 0) {
        prog.solved = Array.from(
          new Set([...(prog.solved || []).map(Number), ...queuedSolved])
        )
          .filter((n) => n > 0 && !Number.isNaN(n))
          .sort((a, b) => a - b);
        prog.unlocked = Array.from(
          new Set([...(prog.unlocked || []).map(Number), ...queuedSolved])
        )
          .filter((n) => n > 0 && !Number.isNaN(n))
          .sort((a, b) => a - b);
      }
      activeProgressMap.set(tidKey, prog);
    }
    if (nb) {
      activeNotebookMap.set(tidKey, nb);
    }
  }

  void refreshSyncStatus();
  return {
    rememberedTeam: activeRememberedTeam,
    savedState: activeSavedGameState,
    latestRegistration: latestReg,
    recoveredSubmissions: 0,
    restoredProgressEpoch,
  };
}

export function getRememberedTeamInfo(): RememberedTeamInfo | null {
  return activeRememberedTeam;
}

export function saveRememberedTeamInfo(info: RememberedTeamInfo): void {
  const normalized: RememberedTeamInfo = {
    ...info,
    tid: String(info.tid || '').trim().toUpperCase(),
  };
  activeRememberedTeam = normalized;
  void setSessionStateIdb('remembered_team', normalized);
}

export function getSavedGameState(): Partial<SavedGameState> {
  return activeSavedGameState;
}

export function saveGameStateLocal(state: SavedGameState): void {
  const normalized: SavedGameState = {
    ...state,
    currentTeamTid: String(state.currentTeamTid || '').trim().toUpperCase(),
  };
  activeSavedGameState = normalized;
  void setSessionStateIdb('active_session', normalized);
}

export function clearGameStateLocal(): void {
  activeSavedGameState = {};
  void deleteSessionStateIdb('active_session');
}

export function getTeamScoreStateLocal(tid: string): {
  score: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
} {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return { score: 0, solved: [], unlocked: [], hintsUsed: [] };
  const prog = activeProgressMap.get(cleanTid);
  if (!prog) return { score: 0, solved: [], unlocked: [], hintsUsed: [] };
  return {
    score: Number(prog.score || 0),
    solved: Array.isArray(prog.solved) ? prog.solved.map(Number) : [],
    unlocked: Array.isArray(prog.unlocked) ? prog.unlocked.map(Number) : [],
    hintsUsed: Array.isArray(prog.hintsUsed) ? prog.hintsUsed.map(Number) : [],
  };
}

export function saveTeamScoreStateLocal(
  tid: string,
  state: { score: number; solved: number[]; unlocked: number[]; hintsUsed: number[] }
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return;
  const prev = activeProgressMap.get(cleanTid);
  const nowIso = new Date().toISOString();
  const currentEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  const fallbackTeamName =
    activeSavedGameState.currentTeam ||
    activeRememberedTeam?.teamName ||
    cleanTid;
  const fallbackMission =
    activeSavedGameState.currentMissionLevel ||
    activeRememberedTeam?.mission ||
    '';
  const fallbackLanguage = toFirestoreLanguage(
    activeSavedGameState.currentLanguage || activeRememberedTeam?.language || 'PYTHON'
  );
  const next: TeamProgressDoc = prev
    ? {
        ...prev,
        score: state.score,
        solved: state.solved,
        unlocked: state.unlocked,
        hintsUsed: state.hintsUsed,
        updatedAt: nowIso,
      }
    : {
        tid: cleanTid,
        teamName: fallbackTeamName,
        email: activeRememberedTeam?.email,
        mission: fallbackMission,
        language: fallbackLanguage,
        sessionId: activeSavedGameState.sessionId || '',
        score: state.score,
        solved: state.solved,
        unlocked: state.unlocked,
        hintsUsed: state.hintsUsed,
        currentPuzzle: Number(activeSavedGameState.currentPuzzleId || 0),
        tabSwitches: Number(activeSavedGameState.tabSwitchCount || 0),
        totalSolveSeconds: 0,
        epoch: currentEpoch,
        registeredAt: nowIso,
        updatedAt: nowIso,
      };
  activeProgressMap.set(cleanTid, next);
  void setSessionStateIdb(`progress:${cleanTid}`, next);
}

export function getTeamMapStateLocal(tid: string): {
  collectedMapPuzzles: number[];
  unlockedMapParts: number[];
  mapCompleted: boolean;
} {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return { collectedMapPuzzles: [], unlockedMapParts: [], mapCompleted: false };
  const gp = activeProgressMap.get(cleanTid)?.gameplayState;
  if (!gp) return { collectedMapPuzzles: [], unlockedMapParts: [], mapCompleted: false };
  return {
    collectedMapPuzzles: normalizeCollectedPuzzleIds(gp.collectedMapPuzzles),
    unlockedMapParts: normalizeUnlockedMapParts(gp.unlockedMapParts, MAX_MAP_FRAGMENTS),
    mapCompleted: Boolean(gp.mapCompleted),
  };
}

export function saveTeamMapStateLocal(
  tid: string,
  mapState: {
    collectedMapPuzzles: number[];
    unlockedMapParts: number[];
    mapCompleted: boolean;
  }
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return;
  const prev = activeProgressMap.get(cleanTid);
  if (!prev) return;
  const mergedMapPuzzles = normalizeCollectedPuzzleIds([
    ...(prev.gameplayState?.collectedMapPuzzles || []),
    ...(mapState.collectedMapPuzzles || []),
  ]);
  const mergedUnlockedMapParts = normalizeUnlockedMapParts(
    [
      ...(prev.gameplayState?.unlockedMapParts || []),
      ...(mapState.unlockedMapParts || []),
    ],
    MAX_MAP_FRAGMENTS
  );
  const mergedMapCompleted = Boolean(prev.gameplayState?.mapCompleted || mapState.mapCompleted);
  const next: TeamProgressDoc = {
    ...prev,
    gameplayState: {
      ...(prev.gameplayState || {}),
      collectedMapPuzzles: mergedMapPuzzles,
      unlockedMapParts: mergedUnlockedMapParts,
      mapCompleted: mergedMapCompleted,
    },
    updatedAt: new Date().toISOString(),
  };
  activeProgressMap.set(cleanTid, next);
  void setSessionStateIdb(`progress:${cleanTid}`, next);
}

export function getHintUsedLocal(tid: string, puzzleId: number): boolean {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid || !puzzleId) return false;
  return activeHintMap.has(`${cleanTid}_${puzzleId}`);
}

export function saveHintUsedLocal(tid: string, puzzleId: number): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid || !puzzleId) return;
  activeHintMap.add(`${cleanTid}_${puzzleId}`);
  void setSessionStateIdb('hint_used_keys', Array.from(activeHintMap));
}

export function getPuzzleNotebook(tid: string): Record<string, PuzzleNotebookEntry> {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return {};
  return activeNotebookMap.get(cleanTid) || {};
}

export function savePuzzleNotebook(
  tid: string,
  notebook: Record<string, PuzzleNotebookEntry>
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return;
  activeNotebookMap.set(cleanTid, notebook);
  void setSessionStateIdb(`notebook:${cleanTid}`, notebook);
}

export function deletePuzzleNotebookEntry(tid: string, puzzleId: number): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid) return;
  const nb = { ...getPuzzleNotebook(cleanTid) };
  delete nb[String(puzzleId)];
  savePuzzleNotebook(cleanTid, nb);
}

export function createNotebookEntry(
  notebook: Record<string, PuzzleNotebookEntry>,
  puzzle: PuzzleSummary
): PuzzleNotebookEntry {
  const entry: PuzzleNotebookEntry = {
    puzzleId: puzzle.id,
    linkid: puzzle.linkid,
    level: puzzle.level,
    startedAt: Date.now(),
    unlockedAt: null,
    scanCount: 0,
    wrongAttempts: 0,
    hintsUsed: 0,
    tabSwitches: 0,
    solvedAt: null,
    dirty: false,
    lastActivityAt: Date.now(),
  };
  notebook[String(puzzle.id)] = entry;
  return entry;
}

export function notepadStartLocal(tid: string, puzzle: PuzzleSummary | null): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid || !puzzle) return;
  const nb = { ...getPuzzleNotebook(cleanTid) };
  const key = String(puzzle.id);
  const n = nb[key] ? { ...nb[key] } : createNotebookEntry(nb, puzzle);
  n.unlockedAt = n.unlockedAt || Date.now();
  n.lastActivityAt = Date.now();
  n.dirty = true;
  nb[key] = n;
  savePuzzleNotebook(cleanTid, nb);
}

export function notepadBumpLocal(
  tid: string,
  field: 'scan' | 'wrong' | 'hint' | 'tabswitch',
  puzzle: PuzzleSummary | null
): PuzzleNotebookEntry | null {
  const cleanTid = String(tid || '').trim().toUpperCase();
  if (!cleanTid || !puzzle) return null;
  const nb = { ...getPuzzleNotebook(cleanTid) };
  const key = String(puzzle.id);
  const n = nb[key] ? { ...nb[key] } : createNotebookEntry(nb, puzzle);
  if (field === 'scan') n.scanCount += 1;
  else if (field === 'wrong') n.wrongAttempts += 1;
  else if (field === 'hint') n.hintsUsed += 1;
  else if (field === 'tabswitch') n.tabSwitches += 1;
  n.lastActivityAt = Date.now();
  n.dirty = true;
  nb[key] = n;
  savePuzzleNotebook(cleanTid, nb);
  return n;
}

export function wipeAllLocalGameStorage(
  newEpoch?: number,
  includeCatalogOverrides = false,
  clearSessionIdentity = false
): void {
  clearCurrentPuzzleDebounceTimer();
  clearGameplayTimersForTid();
  lastAuthoritativeBatchByTid.clear();
  activeSavedGameState = {};
  activeProgressMap.clear();
  activeNotebookMap.clear();
  activeHintMap.clear();
  teamsMemoryCache = null;

  if (clearSessionIdentity || includeCatalogOverrides) {
    activeRememberedTeam = null;
    activeTeamSessionTokens.clear();
    activeTeamSessionIds.clear();
    cachedAuthEmailsByTid.clear();
  }

  try {
    if (includeCatalogOverrides) {
      localStorage.removeItem(STORAGE_KEYS.localCatalogOverrides);
    } else {
      const overrides = readLocalOverrides();
      const teamEntries = Object.entries(overrides.teamsUpsert);
      let modifiedOverrides = false;
      const nextTeamsUpsert: Record<string, TeamEntry> = {};
      for (const [tidKey, entry] of teamEntries) {
        if (entry.isBlocked || entry.blockedReason || entry.blockedAt) {
          modifiedOverrides = true;
          nextTeamsUpsert[tidKey] = {
            ...entry,
            isBlocked: false,
            blockedReason: undefined,
            blockedAt: null,
          };
        } else {
          nextTeamsUpsert[tidKey] = entry;
        }
      }
      if (modifiedOverrides) {
        writeLocalOverrides({ ...overrides, teamsUpsert: nextTeamsUpsert });
      }
    }

    localStorage.removeItem(STORAGE_KEYS.hintState);
    localStorage.removeItem(STORAGE_KEYS.gameState);
    localStorage.removeItem(STORAGE_KEYS.puzzleNotebook);
    localStorage.removeItem(STORAGE_KEYS.scoreState);
    localStorage.removeItem(STORAGE_KEYS.localLogs);
    localStorage.removeItem(STORAGE_KEYS.localTeamProgress);
    localStorage.removeItem(STORAGE_KEYS.pendingSyncQueue);
    localStorage.removeItem(STORAGE_KEYS.teamsCache);
    localStorage.removeItem(STORAGE_KEYS.catalogCache);
    localStorage.removeItem(STORAGE_KEYS.adminsCache);
    localStorage.removeItem(STORAGE_KEYS.signedOutLock);
    localStorage.removeItem(STORAGE_KEYS.signedOutResume);
    localStorage.removeItem(STORAGE_KEYS.globalTimerTeamStart);
    localStorage.removeItem(STORAGE_KEYS.globalTimerTeamOffsets);
    if (clearSessionIdentity || includeCatalogOverrides) {
      localStorage.removeItem(STORAGE_KEYS.teamInfo);
    }
  } catch {
    // ignore storage errors
  }

  const targetEpoch = typeof newEpoch === 'number' && newEpoch >= 1 ? newEpoch : 1;
  try {
    localStorage.setItem(STORAGE_KEYS.gameEpoch, String(targetEpoch));
  } catch {
    // ignore storage errors
  }
  void clearEpochProgressInIdb(targetEpoch, includeCatalogOverrides, clearSessionIdentity);
  void refreshSyncStatus();
}

// ==========================================
// SECTION 3: REGISTRATION CACHE SYSTEM (IndexedDB-first, Explicit Sync)
// ==========================================
function buildRegistrationId(tidOrDraft: string, epoch: number): string {
  const clean = String(tidOrDraft || 'draft').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  return `reg_${clean}_ep${Math.max(1, Math.floor(epoch))}`;
}

/**
 * Validates and persists registration form draft locally into IndexedDB.
 * NEVER sends registration data to Supabase on input changes!
 */
export async function saveRegistrationDraftLocal(params: {
  email: string;
  language: LanguageCode;
  mission: string;
  sessionId: string;
  epoch: number;
  hasSecurityKey: boolean;
}): Promise<CachedRegistrationRecord | null> {
  const cleanEmail = normalizeEmail(params.email);
  const valid = isValidEmail(cleanEmail) && Boolean(params.language) && Boolean(params.mission);
  if (!valid) return null;

  const existing = await getLatestRegistrationRecordIdb(params.epoch);
  // Do not overwrite an already-pending/failed/synced team registration record with a plain draft
  if (
    existing &&
    existing.email === cleanEmail &&
    (existing.status === 'synced' ||
      existing.status === 'syncing' ||
      existing.status === 'pending' ||
      existing.status === 'failed')
  ) {
    if (existing.language !== params.language || existing.mission !== params.mission) {
      const updated = await saveRegistrationRecordIdb({
        ...existing,
        language: params.language,
        mission: params.mission,
        updatedAt: Date.now(),
      });
      await refreshSyncStatus();
      return updated;
    }
    return existing;
  }

  const now = Date.now();
  const draftId = buildRegistrationId(`DRAFT_${sha256NormalizedHex(cleanEmail).slice(0, 10)}`, params.epoch);
  const record: CachedRegistrationRecord = {
    registrationId: draftId,
    tid: existing?.email === cleanEmail ? existing.tid : '',
    teamName: existing?.email === cleanEmail ? existing.teamName : '',
    email: cleanEmail,
    language: params.language,
    mission: params.mission,
    sessionId: params.sessionId,
    epoch: Math.max(1, Math.floor(params.epoch || 1)),
    isValidated: params.hasSecurityKey && valid,
    status: 'draft',
    retryCount: 0,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await saveRegistrationRecordIdb(record);
  await refreshSyncStatus();
  return record;
}

function toLevelTag(levelNum: number | string | undefined): 'REG' | 'L1' | 'L2' | 'L3' {
  const raw = String(levelNum ?? '').toUpperCase().trim();
  if (raw === 'REG') return 'REG';
  if (raw === 'L1' || raw === '1') return 'L1';
  if (raw === 'L2' || raw === '2') return 'L2';
  if (raw === 'L3' || raw === '3') return 'L3';
  const digits = raw.replace(/\D/g, '');
  if (digits === '2') return 'L2';
  if (digits === '3') return 'L3';
  return 'L1';
}

function toNumericLevel(levelNum: number | string | undefined, mission?: string): number {
  const tag = toLevelTag(levelNum || mission);
  if (tag === 'L2') return 2;
  if (tag === 'L3') return 3;
  return 1;
}

async function dispatchRegistrationRecordToSupabase(
  reg: CachedRegistrationRecord,
  _teamProgress: TeamProgressDoc,
  sessionToken?: string
): Promise<{
  epoch: number;
  teamState: Partial<TeamProgressDoc> | null;
}> {
  const client = getSupabaseClient();
  if (!client || !isBrowserOnline()) {
    throw new Error('Offline — registration saved locally in IndexedDB and queued for sync.');
  }

  const cleanTid = String(reg.tid || '').trim().toUpperCase();
  const effectiveSessionId = (cleanTid && activeTeamSessionIds.get(cleanTid)) || reg.sessionId;
  const effectiveSessionToken =
    sessionToken ||
    (cleanTid ? activeTeamSessionTokens.get(cleanTid) || '' : '') ||
    reg.sessionToken ||
    '';

  // 1. Prefer idempotent PostgreSQL RPC with 1 jittered retry and AbortController cancellation (skip if known unmigrated)
  if (!unavailableRpcs.has('sync_registration_record')) {
    return requestScheduler.schedule(RequestPriority.CRITICAL, async () => {
      const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(7500);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, 350 + Math.floor(Math.random() * 450))
          );
        }
        const startedAt = Date.now();
        try {
          const rpcRes = await withAbortableRpcTimeout(
            (signal) =>
              client
                .rpc('sync_registration_record', {
                  p_registration_id: reg.registrationId,
                  p_tid: reg.tid,
                  p_team_name: reg.teamName,
                  p_email: reg.email,
                  p_mission: reg.mission,
                  p_language: toFirestoreLanguage(reg.language),
                  p_session_id: effectiveSessionId,
                  p_client_epoch: reg.epoch,
                  p_session_token: effectiveSessionToken,
                })
                .abortSignal(signal),
            rpcTimeoutMs,
            'Supabase sync_registration_record RPC'
          );

          if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
            recordSupabaseCallSuccess(Date.now() - startedAt);
            lastMetaCheckAt = Date.now();
            const data = rpcRes.data as {
              epoch?: number;
              teamState?: {
                score?: number;
                solved?: number[];
                unlocked?: number[];
                hintsUsed?: number[];
                tabSwitches?: number;
                currentPuzzle?: number;
                totalSolveSeconds?: number;
                stateVersion?: number;
                currentStep?: StepId;
                starterRootId?: number;
                starterKeyDigest?: string;
                gameplayState?: PersistedGameplayState;
                timerStartedAt?: number | null;
                timerOffsetSeconds?: number;
                timerSession?: number;
                serverNowMs?: number;
              };
            };
            return {
              epoch: Math.max(1, Math.floor(Number(data.epoch || reg.epoch))),
              teamState: data.teamState || null,
            };
          }
          if (rpcRes.error) {
            if (isRpcMissingError(rpcRes.error)) {
              markRpcUnavailable('sync_registration_record');
              break;
            }
            if (/unauthorized team session/i.test(String(rpcRes.error.message || '')) && reg.tid) {
              emitTeamSessionRevoked(reg.tid);
            }
            recordSupabaseCallFailure(
              Date.now() - startedAt,
              rpcRes.error.message,
              isTransientBackendError(rpcRes.error.message)
            );
            if (attempt === 0 && isTransientBackendError(rpcRes.error.message)) {
              continue;
            }
            throw new Error(rpcRes.error.message);
          }
        } catch (err) {
          if (unavailableRpcs.has('sync_registration_record')) break;
          const msg = err instanceof Error ? err.message : 'sync_registration_record error';
          recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
          if (attempt === 0 && isTransientBackendError(msg)) {
            continue;
          }
          throw err;
        }
      }
      throw new Error('Registration RPC is unavailable. Apply the current Supabase schema and retry.');
    });
  }

  throw new Error('Registration RPC is unavailable. Apply the current Supabase schema and retry.');
}

/**
 * Explicit Registration Submission & Sync (Section 3):
 * 1. Validates fields & authenticates team.
 * 2. Saves validated registration in IndexedDB with unique registrationId ('pending').
 * 3. Sends registration to Supabase on button click ('syncing').
 * 4. Waits for explicit DB confirmation -> updates IndexedDB to 'synced' (or 'failed' while preserving local data!).
 */
export async function submitAndSyncRegistration(params: {
  tid: string;
  teamName: string;
  email: string;
  mission: string;
  language: LanguageCode;
  sessionId: string;
  sessionToken?: string;
  puzzles: PuzzleSummary[];
  epoch: number;
  onLocalReady?: (local: { epoch: number; teamProgress: TeamProgressDoc }) => void;
}): Promise<{
  epoch: number;
  registration: CachedRegistrationRecord;
  teamProgress: TeamProgressDoc;
  synced: boolean;
  syncError?: string;
  serverNowMs?: number | null;
}> {
  const cleanTid = params.tid.trim().toUpperCase().slice(0, 32);
  const cleanTeam = params.teamName.trim().slice(0, 60);
  const cleanEmail = normalizeEmail(params.email).slice(0, 120);
  const cleanMission = params.mission.trim().slice(0, 40);
  const fsLang = toFirestoreLanguage(params.language);
  const localEpoch = Math.max(1, Math.floor(params.epoch || 1));
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  localStorage.setItem(STORAGE_KEYS.gameEpoch, String(localEpoch));

  const registrationId = buildRegistrationId(cleanTid, localEpoch);
  const existingReg = await getRegistrationByIdIdb(registrationId);

  const starterUnlocked = computeLocalUnlocked(params.puzzles, []);
  const storedProg = await getSessionStateIdb<TeamProgressDoc>(`progress:${cleanTid}`);
  const sameEpochProg = storedProg && storedProg.epoch === localEpoch ? storedProg : null;
  const queuedLocalSolved = await getQueuedSolvedPuzzleIdsIdb(cleanTid, localEpoch);

  const solved = Array.from(
    new Set([...(sameEpochProg?.solved || []).map(Number), ...queuedLocalSolved])
  )
    .filter((n) => n > 0 && !Number.isNaN(n))
    .sort((a, b) => a - b);
  const hintsUsed = (sameEpochProg?.hintsUsed || [])
    .map(Number)
    .filter((n) => n > 0 && !Number.isNaN(n));
  const unlocked = Array.from(
    new Set([
      ...starterUnlocked,
      ...computeLocalUnlocked(params.puzzles, solved),
      ...(sameEpochProg?.unlocked || []).map(Number),
      ...solved,
    ])
  )
    .filter((n) => n > 0 && !Number.isNaN(n))
    .sort((a, b) => a - b);

  let teamProgress: TeamProgressDoc = {
    tid: cleanTid,
    teamName: cleanTeam,
    email: cleanEmail,
    mission: cleanMission,
    language: fsLang,
    sessionId: params.sessionId,
    score: sameEpochProg?.score ?? 0,
    solved,
    unlocked,
    hintsUsed,
    currentPuzzle: sameEpochProg?.currentPuzzle ?? 0,
    tabSwitches: sameEpochProg?.tabSwitches ?? 0,
    totalSolveSeconds: sameEpochProg?.totalSolveSeconds ?? 0,
    epoch: localEpoch,
    registeredAt: sameEpochProg?.registeredAt || nowIso,
    updatedAt: nowIso,
  };

  activeProgressMap.set(cleanTid, teamProgress);
  await setSessionStateIdb(`progress:${cleanTid}`, teamProgress);

  // Persist pending registration in IndexedDB BEFORE attempting network call
  let regRecord: CachedRegistrationRecord = {
    registrationId,
    tid: cleanTid,
    teamName: cleanTeam,
    email: cleanEmail,
    language: params.language,
    mission: cleanMission,
    sessionId: params.sessionId,
    sessionToken: params.sessionToken || activeTeamSessionTokens.get(cleanTid) || '',
    epoch: localEpoch,
    isValidated: true,
    status: 'pending',
    retryCount: existingReg?.retryCount ?? 0,
    createdAt: existingReg?.createdAt ?? now,
    updatedAt: now,
    syncedAt: existingReg?.syncedAt,
  };
  await saveRegistrationRecordIdb(regRecord);
  outboxEngine.markRegistrationsDirty();
  await refreshSyncStatus();
  params.onLocalReady?.({ epoch: localEpoch, teamProgress });

  if (!hasRemoteBackend() || !isBrowserOnline()) {
    regRecord =
      (await updateRegistrationStatusIdb(registrationId, 'failed', {
        lastError: 'Offline — registration saved locally in IndexedDB.',
      })) || regRecord;
    outboxEngine.markRegistrationsDirty();
    await refreshSyncStatus();
    return {
      epoch: localEpoch,
      registration: regRecord,
      teamProgress,
      synced: false,
      syncError: regRecord.lastError,
    };
  }

  // Transition to 'syncing' and wait for explicit DB confirmation
  regRecord = (await updateRegistrationStatusIdb(registrationId, 'syncing')) || regRecord;
  await refreshSyncStatus();
  activeRegistrationSyncIds.add(registrationId);

  try {
    const remoteResult = await dispatchRegistrationRecordToSupabase(regRecord, teamProgress);
    const effectiveEpoch = Math.max(1, remoteResult.epoch);
    const rState = remoteResult.teamState;
    const rSolved = Array.isArray(rState?.solved)
      ? rState.solved.map(Number).filter((n) => n > 0 && !Number.isNaN(n))
      : [];
    const rUnlocked = Array.isArray(rState?.unlocked)
      ? rState.unlocked.map(Number).filter((n) => n > 0 && !Number.isNaN(n))
      : [];
    const rHints = Array.isArray(rState?.hintsUsed)
      ? rState.hintsUsed.map(Number).filter((n) => n > 0 && !Number.isNaN(n))
      : [];
    const rVersion = Math.max(1, Math.floor(Number((rState as { stateVersion?: number } | null)?.stateVersion || 1)));
    const rStepRaw = (rState as { currentStep?: StepId | string } | null)?.currentStep;
    const rStep: StepId | undefined =
      rStepRaw === 'startcode'
        ? 'startcode'
        : rStepRaw === 0 || rStepRaw === 1 || rStepRaw === 2 || rStepRaw === 3 || rStepRaw === 4 || rStepRaw === '0' || rStepRaw === '1' || rStepRaw === '2' || rStepRaw === '3' || rStepRaw === '4'
          ? (Number(rStepRaw) as StepId)
          : undefined;
    const rRootId = Math.max(0, Math.floor(Number((rState as { starterRootId?: number } | null)?.starterRootId || 0)));
    const rKeyDigest = String((rState as { starterKeyDigest?: string } | null)?.starterKeyDigest || '').trim().toLowerCase();
    const rGameplayState = (rState as { gameplayState?: PersistedGameplayState } | null)?.gameplayState;
    const rTimerStartRaw = Number(
      (rState as { timerStartedAt?: number | null } | null)?.timerStartedAt ??
        rGameplayState?.globalTimerStartedAt ??
        0
    );
    const rTimerStartedAt =
      Number.isFinite(rTimerStartRaw) && rTimerStartRaw > 0 ? Math.floor(rTimerStartRaw) : null;
    const rTimerOffsetSeconds =
      (rState as { timerOffsetSeconds?: number } | null)?.timerOffsetSeconds !== undefined
        ? clampTeamTimerOffsetSeconds(
            (rState as { timerOffsetSeconds?: number } | null)?.timerOffsetSeconds
          )
        : undefined;
    const rTimerSessionRaw = Number(
      (rState as { timerSession?: number } | null)?.timerSession ??
        rGameplayState?.globalTimerSession ??
        0
    );
    const rTimerSession =
      Number.isFinite(rTimerSessionRaw) && rTimerSessionRaw >= 0
        ? Math.floor(rTimerSessionRaw)
        : 0;
    const rServerNowRaw = Number((rState as { serverNowMs?: number } | null)?.serverNowMs ?? 0);
    const rServerNowMs =
      Number.isFinite(rServerNowRaw) && rServerNowRaw > 0 ? Math.floor(rServerNowRaw) : null;

    if (rRootId > 0 && rKeyDigest) {
      void rememberUnlockedStartRoot(effectiveEpoch, rRootId, rKeyDigest).catch(() => {});
    }

    const hasLocalQueuedPoints = await hasPendingPointMutationsIdb(cleanTid, effectiveEpoch);

    if (effectiveEpoch > localEpoch) {
      localStorage.setItem(STORAGE_KEYS.gameEpoch, String(effectiveEpoch));
      const sameEffectiveLocal = storedProg && storedProg.epoch === effectiveEpoch ? storedProg : null;
      const localTimerSession = Math.max(
        0,
        Math.floor(
          Number(
            sameEffectiveLocal?.timerSession ??
              sameEffectiveLocal?.gameplayState?.globalTimerSession ??
              0
          ) || 0
        )
      );
      const serverResetTimer = rTimerSession >= 2 && localTimerSession < rTimerSession;
      if (serverResetTimer && rTimerStartedAt === null) {
        clearLocalTeamTimerState(cleanTid, effectiveEpoch, rTimerSession);
      }
      const queuedEffectiveSolved = await getQueuedSolvedPuzzleIdsIdb(cleanTid, effectiveEpoch);
      const mergedSolved = Array.from(
        new Set([
          ...rSolved,
          ...(sameEffectiveLocal?.solved || []).map(Number),
          ...queuedEffectiveSolved,
        ])
      )
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);
      const mergedHints = Array.from(
        new Set([...rHints, ...(sameEffectiveLocal?.hintsUsed || []).map(Number)])
      )
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);
      const mergedUnlocked = Array.from(
        new Set([
          ...starterUnlocked,
          ...computeLocalUnlocked(params.puzzles, mergedSolved),
          ...rUnlocked,
          ...(sameEffectiveLocal?.unlocked || []).map(Number),
          ...mergedSolved,
        ])
      )
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);

      const effectiveTimerStartCandidates = serverResetTimer
        ? [rTimerStartedAt].filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
          )
        : [
            rTimerStartedAt,
            sameEffectiveLocal?.timerStartedAt,
            sameEffectiveLocal?.gameplayState?.globalTimerStartedAt,
          ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const effectiveTimerStart =
        rTimerStartedAt !== null
          ? serverResetTimer
            ? rTimerStartedAt
            : effectiveTimerStartCandidates.length > 0
              ? Math.floor(Math.min(...effectiveTimerStartCandidates))
              : null
          : serverResetTimer
            ? null
            : effectiveTimerStartCandidates.length > 0
              ? Math.floor(Math.min(...effectiveTimerStartCandidates))
              : null;
      const effectiveTimerOffset = serverResetTimer
        ? (rTimerOffsetSeconds ?? 0)
        : (rTimerOffsetSeconds ?? sameEffectiveLocal?.timerOffsetSeconds ?? 0);
      const effectiveTimerSession = Math.max(rTimerSession, serverResetTimer ? rTimerSession : localTimerSession);
      const baseGp =
        rVersion >= (sameEffectiveLocal?.stateVersion ?? 0) &&
        rGameplayState &&
        typeof rGameplayState === 'object'
          ? { ...rGameplayState }
          : { ...(sameEffectiveLocal?.gameplayState || {}) };
      if (effectiveTimerStart) {
        baseGp.globalTimerStartedAt = effectiveTimerStart;
      } else {
        delete baseGp.globalTimerStartedAt;
      }
      if (effectiveTimerSession > 0) {
        baseGp.globalTimerSession = effectiveTimerSession;
      }

      teamProgress = {
        ...teamProgress,
        epoch: effectiveEpoch,
        score:
          hasLocalQueuedPoints && sameEffectiveLocal
            ? sameEffectiveLocal.score
            : typeof rState?.score === 'number' && Number.isFinite(rState.score)
              ? Math.round(rState.score * 100) / 100
              : (sameEffectiveLocal?.score ?? 0),
        solved: mergedSolved,
        unlocked: mergedUnlocked,
        hintsUsed: mergedHints,
        tabSwitches: Math.max(
          sameEffectiveLocal?.tabSwitches ?? 0,
          typeof rState?.tabSwitches === 'number' ? rState.tabSwitches : 0
        ),
        currentPuzzle:
          sameEffectiveLocal?.currentPuzzle ||
          (typeof rState?.currentPuzzle === 'number' ? rState.currentPuzzle : 0),
        totalSolveSeconds: Math.max(
          sameEffectiveLocal?.totalSolveSeconds ?? 0,
          typeof rState?.totalSolveSeconds === 'number' ? rState.totalSolveSeconds : 0
        ),
        stateVersion: Math.max(sameEffectiveLocal?.stateVersion ?? 1, rVersion),
        currentStep:
          rVersion >= (sameEffectiveLocal?.stateVersion ?? 0) && rStep !== undefined
            ? rStep
            : sameEffectiveLocal?.currentStep,
        starterRootId: rRootId > 0 ? rRootId : (sameEffectiveLocal?.starterRootId ?? 0),
        starterKeyDigest: rKeyDigest || (sameEffectiveLocal?.starterKeyDigest ?? ''),
        gameplayState: baseGp,
        timerStartedAt: effectiveTimerStart,
        timerOffsetSeconds: effectiveTimerOffset,
        timerSession: effectiveTimerSession,
        updatedAt: new Date().toISOString(),
      };
    } else if (rState) {
      const localTimerSession = Math.max(
        0,
        Math.floor(
          Number(
            teamProgress.timerSession ?? teamProgress.gameplayState?.globalTimerSession ?? 0
          ) || 0
        )
      );
      const serverResetTimer = rTimerSession >= 2 && localTimerSession < rTimerSession;
      if (serverResetTimer && rTimerStartedAt === null) {
        clearLocalTeamTimerState(cleanTid, effectiveEpoch, rTimerSession);
      }
      const mergedSolved = Array.from(new Set([...teamProgress.solved, ...rSolved]))
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);
      const mergedHints = Array.from(new Set([...teamProgress.hintsUsed, ...rHints]))
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);
      const mergedUnlocked = Array.from(
        new Set([
          ...teamProgress.unlocked,
          ...rUnlocked,
          ...starterUnlocked,
          ...computeLocalUnlocked(params.puzzles, mergedSolved),
          ...mergedSolved,
        ])
      )
        .filter((n) => n > 0 && !Number.isNaN(n))
        .sort((a, b) => a - b);

      const effectiveTimerStartCandidates = serverResetTimer
        ? [rTimerStartedAt].filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
          )
        : [
            rTimerStartedAt,
            teamProgress.timerStartedAt,
            teamProgress.gameplayState?.globalTimerStartedAt,
            readLocalTeamTimerStart(cleanTid, effectiveEpoch, rTimerSession || undefined),
          ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const effectiveTimerStart = serverResetTimer
        ? rTimerStartedAt
        : effectiveTimerStartCandidates.length > 0
          ? Math.floor(Math.min(...effectiveTimerStartCandidates))
          : null;
      const effectiveTimerOffset = serverResetTimer
        ? (rTimerOffsetSeconds ?? 0)
        : (rTimerOffsetSeconds ?? teamProgress.timerOffsetSeconds ?? 0);
      const effectiveTimerSession = Math.max(rTimerSession, serverResetTimer ? rTimerSession : localTimerSession);
      const baseGpRaw =
        rVersion >= (teamProgress.stateVersion ?? 0) &&
        rGameplayState &&
        typeof rGameplayState === 'object'
          ? { ...rGameplayState }
          : { ...(teamProgress.gameplayState || {}) };
      const regMapPuzzles = normalizeCollectedPuzzleIds([
        ...(teamProgress.gameplayState?.collectedMapPuzzles || []),
        ...(rGameplayState?.collectedMapPuzzles || []),
      ]);
      const regUnlockedMapParts = normalizeUnlockedMapParts(
        [
          ...(teamProgress.gameplayState?.unlockedMapParts || []),
          ...(rGameplayState?.unlockedMapParts || []),
        ],
        MAX_MAP_FRAGMENTS
      );
      const regMapCompleted = Boolean(
        teamProgress.gameplayState?.mapCompleted || rGameplayState?.mapCompleted
      );
      const baseGp: PersistedGameplayState = {
        ...baseGpRaw,
        collectedMapPuzzles: regMapPuzzles,
        unlockedMapParts: regUnlockedMapParts,
        mapCompleted: regMapCompleted,
      };
      if (effectiveTimerStart) {
        baseGp.globalTimerStartedAt = effectiveTimerStart;
      } else {
        delete baseGp.globalTimerStartedAt;
      }
      if (effectiveTimerSession > 0) {
        baseGp.globalTimerSession = effectiveTimerSession;
      }

      teamProgress = {
        ...teamProgress,
        score:
          hasLocalQueuedPoints
            ? teamProgress.score
            : typeof rState.score === 'number' && Number.isFinite(rState.score)
              ? Math.round(rState.score * 100) / 100
              : teamProgress.score,
        solved: mergedSolved,
        unlocked: mergedUnlocked,
        hintsUsed: mergedHints,
        tabSwitches:
          typeof rState.tabSwitches === 'number'
            ? Math.max(teamProgress.tabSwitches, rState.tabSwitches)
            : teamProgress.tabSwitches,
        stateVersion: Math.max(teamProgress.stateVersion ?? 1, rVersion),
        currentStep:
          rVersion >= (teamProgress.stateVersion ?? 0) && rStep !== undefined
            ? rStep
            : teamProgress.currentStep,
        starterRootId: rRootId > 0 ? rRootId : (teamProgress.starterRootId ?? 0),
        starterKeyDigest: rKeyDigest || (teamProgress.starterKeyDigest ?? ''),
        gameplayState: baseGp,
        timerStartedAt: effectiveTimerStart,
        timerOffsetSeconds: effectiveTimerOffset,
        timerSession: effectiveTimerSession,
        currentPuzzle:
          typeof rState.currentPuzzle === 'number' && rState.currentPuzzle > 0
            ? teamProgress.currentPuzzle || rState.currentPuzzle
            : teamProgress.currentPuzzle,
        totalSolveSeconds:
          typeof rState.totalSolveSeconds === 'number'
            ? Math.max(teamProgress.totalSolveSeconds ?? 0, rState.totalSolveSeconds)
            : teamProgress.totalSolveSeconds,
        updatedAt: new Date().toISOString(),
      };
    }

    if (teamProgress.timerStartedAt && teamProgress.timerStartedAt > 0) {
      writeLocalTeamTimerStart(
        cleanTid,
        effectiveEpoch,
        teamProgress.timerStartedAt,
        teamProgress.timerSession,
        rTimerSession >= 2
      );
    } else if ((teamProgress.timerSession ?? 0) >= 2) {
      clearLocalTeamTimerState(cleanTid, effectiveEpoch, teamProgress.timerSession);
    }
    if (teamProgress.timerOffsetSeconds !== undefined) {
      writeLocalTeamTimerOffset(cleanTid, effectiveEpoch, teamProgress.timerOffsetSeconds);
    }

    activeProgressMap.set(cleanTid, teamProgress);
    await setSessionStateIdb(`progress:${cleanTid}`, teamProgress);

    const syncedAt = Date.now();
    if (effectiveEpoch !== localEpoch) {
      const finalRegistrationId = buildRegistrationId(cleanTid, effectiveEpoch);
      const existingFinal = await getRegistrationByIdIdb(finalRegistrationId);
      regRecord = await saveRegistrationRecordIdb({
        ...regRecord,
        registrationId: finalRegistrationId,
        epoch: effectiveEpoch,
        status: 'synced',
        lastError: undefined,
        createdAt: existingFinal?.createdAt ?? regRecord.createdAt,
        updatedAt: syncedAt,
        syncedAt,
      });
      await deleteRegistrationRecordIdb(registrationId);
    } else {
      regRecord =
        (await updateRegistrationStatusIdb(registrationId, 'synced', {
          epoch: effectiveEpoch,
          lastError: undefined,
          syncedAt,
        })) || regRecord;
    }
    await refreshSyncStatus();

    return {
      epoch: effectiveEpoch,
      registration: regRecord,
      teamProgress,
      synced: true,
      serverNowMs: rServerNowMs,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Database sync failed';
    outboxEngine.markRegistrationsDirty();
    regRecord =
      (await updateRegistrationStatusIdb(registrationId, 'failed', {
        retryCount: regRecord.retryCount + 1,
        lastError: errMsg,
      })) || regRecord;
    await refreshSyncStatus();

    return {
      epoch: localEpoch,
      registration: regRecord,
      teamProgress,
      synced: false,
      syncError: errMsg,
    };
  } finally {
    activeRegistrationSyncIds.delete(registrationId);
  }
}

export async function retryPendingRegistrations(): Promise<{
  attempted: number;
  synced: number;
}> {
  if (!hasRemoteBackend() || !isBrowserOnline()) return { attempted: 0, synced: 0 };
  const gate = canAttemptSupabaseRequest();
  if (!gate.allowed) return { attempted: 0, synced: 0 };
  const pendingRegs = await getPendingOrFailedRegistrationsIdb();
  const actionable = pendingRegs.filter(
    (r) =>
      Boolean(r.tid && r.isValidated) &&
      !activeRegistrationSyncIds.has(r.registrationId)
  );
  let synced = 0;

  for (const reg of actionable) {
    activeRegistrationSyncIds.add(reg.registrationId);
    try {
      await updateRegistrationStatusIdb(reg.registrationId, 'syncing');
      await refreshSyncStatus();
      const prog =
        activeProgressMap.get(reg.tid.toUpperCase()) ||
        (await getSessionStateIdb<TeamProgressDoc>(`progress:${reg.tid.toUpperCase()}`)) || {
          tid: reg.tid,
          teamName: reg.teamName || reg.tid,
          email: reg.email,
          mission: reg.mission,
          language: toFirestoreLanguage(reg.language),
          sessionId: reg.sessionId,
          score: 0,
          solved: [],
          unlocked: [],
          hintsUsed: [],
          currentPuzzle: 0,
          tabSwitches: 0,
          epoch: reg.epoch,
          registeredAt: new Date(reg.createdAt).toISOString(),
          updatedAt: new Date().toISOString(),
        };

      try {
        const remoteRes = await dispatchRegistrationRecordToSupabase(reg, prog);
        const effectiveEpoch = Math.max(1, remoteRes.epoch);
        const syncedAt = Date.now();
        if (effectiveEpoch !== reg.epoch) {
          const finalRegistrationId = buildRegistrationId(reg.tid, effectiveEpoch);
          await saveRegistrationRecordIdb({
            ...reg,
            registrationId: finalRegistrationId,
            epoch: effectiveEpoch,
            status: 'synced',
            lastError: undefined,
            updatedAt: syncedAt,
            syncedAt,
          });
          await deleteRegistrationRecordIdb(reg.registrationId);
        } else {
          await updateRegistrationStatusIdb(reg.registrationId, 'synced', {
            lastError: undefined,
            syncedAt,
          });
        }
        synced++;
      } catch (err) {
        await updateRegistrationStatusIdb(reg.registrationId, 'failed', {
          retryCount: reg.retryCount + 1,
          lastError: err instanceof Error ? err.message : 'Registration sync retry failed',
        });
      }
    } finally {
      activeRegistrationSyncIds.delete(reg.registrationId);
    }
  }

  if (actionable.length > 0) {
    await refreshSyncStatus();
  }
  return { attempted: actionable.length, synced };
}

// ==========================================
// SECTION 5: PUZZLE SUBMISSION CACHE & CONTROLLED BULK SYNC
// ==========================================
interface AuthoritativeBatchSnap {
  tid: string;
  epoch: number;
  score: number;
  solved?: number[];
  unlocked?: number[];
  totalSolveSeconds?: number;
}
const lastAuthoritativeBatchByTid = new Map<string, AuthoritativeBatchSnap>();

async function dispatchSubmissionBatchToSupabase(
  batch: CachedSubmissionRecord[]
): Promise<Array<{ submissionId: string; ok: boolean; error?: string }>> {
  const client = getSupabaseClient();
  if (!client) {
    return batch.map((b) => ({
      submissionId: b.submissionId,
      ok: false,
      error: 'Supabase client unavailable',
    }));
  }

  // Coalesce redundant same-logId EVENT records within the same batch window so
  // repeated wrong scans/tab-switches don't contend on the same puzzle_logs row lock.
  const latestEventByLogId = new Map<string, CachedSubmissionRecord>();
  const supersededEventWinners = new Map<string, string>();
  const compactedBatch: CachedSubmissionRecord[] = [];
  for (let i = batch.length - 1; i >= 0; i--) {
    const item = batch[i];
    if (item.kind === 'EVENT' && item.logId) {
      const winner = latestEventByLogId.get(item.logId);
      if (winner) {
        supersededEventWinners.set(item.submissionId, winner.submissionId);
        continue;
      }
      latestEventByLogId.set(item.logId, item);
    }
    compactedBatch.push(item);
  }
  compactedBatch.reverse();

  const itemMetaBySubId = new Map<string, CachedSubmissionRecord>();
  compactedBatch.forEach((b) => itemMetaBySubId.set(b.submissionId, b));

  // 1. Prefer authoritative PostgreSQL RPC `sync_submission_batch` (handles server answer check + per-item outcomes)
  const rpcPayload = compactedBatch.map((b) => ({
    submissionId: b.submissionId,
    action: b.action,
    tid: b.tid,
    teamName: b.teamName,
    email: b.email || '',
    mission: b.mission,
    language: b.language,
    sessionId: b.sessionId,
    epoch: b.epoch,
    puzzleId: b.puzzleId,
    linkid: b.linkid,
    levelTag: b.levelTag,
    submittedAnswer: b.submittedAnswer || '',
    starterCode: b.starterCode || '',
    repeat: b.repeat,
    isExit: Boolean(b.isExit),
    wrongAttempts: b.wrongAttempts,
    tabSwitches: b.tabSwitches,
    tabSwitchesTotal: b.tabSwitchesTotal,
    hintUsed: b.hintUsed,
    scanCount: b.scanCount,
    pointsLost: Number(b.pointsLost ?? 0),
    solveSeconds: Math.max(0, Math.floor(Number(b.solveSeconds || 0))),
    totalScore: Math.round(Number(b.newScore || 0) * 100) / 100,
    unlockedPuzzles: b.unlocked.join(','),
    logId: b.logId || '',
    status: b.statusValue || 'UNSOLVED',
    progressPatch: b.progressPatch || null,
    clientTimestamp: new Date(b.createdAt).toISOString(),
  }));

  if (!unavailableRpcs.has('sync_submission_batch')) {
    const startedAt = Date.now();
    let failureRecorded = false;
    try {
      const rpcRes = await requestScheduler.schedule(RequestPriority.CRITICAL, () =>
        withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('sync_submission_batch', {
                p_submissions: rpcPayload,
                p_session_id:
                  activeTeamSessionIds.get(String(rpcPayload[0]?.tid || '').trim().toUpperCase()) ||
                  rpcPayload[0]?.sessionId || '',
                p_session_token: activeTeamSessionTokens.get(String(rpcPayload[0]?.tid || '').trim().toUpperCase()) || '',
              })
              .abortSignal(signal),
          networkMonitor.getAdaptiveRpcTimeoutMs(10_000),
          'Supabase sync_submission_batch RPC'
        )
      );

      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        recordSupabaseCallSuccess(Date.now() - startedAt);
        const outcomeMap = new Map<string, { ok: boolean; error?: string }>();
        (
          rpcRes.data as Array<{
            submissionId?: string;
            ok?: boolean;
            error?: string;
            score?: number;
            solved?: number[];
            unlocked?: number[];
            totalSolveSeconds?: number;
          }>
        ).forEach((row) => {
          if (row.submissionId) {
            const ok = Boolean(row.ok);
            outcomeMap.set(row.submissionId, {
              ok,
              error: row.error ? String(row.error) : undefined,
            });
            const srcItem = itemMetaBySubId.get(row.submissionId);
            if (srcItem) {
              const cleanTid = String(srcItem.tid || '').trim().toUpperCase();
              if (ok && cleanTid && typeof row.score === 'number' && Number.isFinite(row.score)) {
                lastAuthoritativeBatchByTid.set(cleanTid, {
                  tid: cleanTid,
                  epoch: srcItem.epoch,
                  score: Math.round(row.score * 100) / 100,
                  solved: Array.isArray(row.solved) ? row.solved.map(Number) : undefined,
                  unlocked: Array.isArray(row.unlocked) ? row.unlocked.map(Number) : undefined,
                  totalSolveSeconds:
                    typeof row.totalSolveSeconds === 'number' && Number.isFinite(row.totalSolveSeconds)
                      ? Math.max(0, Math.floor(row.totalSolveSeconds))
                      : undefined,
                });
              } else if (!ok && cleanTid && /unauthorized team session/i.test(String(row.error || ''))) {
                emitTeamSessionRevoked(cleanTid);
              }
            }
          }
        });
        return batch.map((b) => {
          const targetId = supersededEventWinners.get(b.submissionId) || b.submissionId;
          return {
            submissionId: b.submissionId,
            ok: outcomeMap.get(targetId)?.ok ?? false,
            error: outcomeMap.get(targetId)?.error ?? 'Missing server confirmation',
          };
        });
      }

      if (rpcRes.error) {
        if (isRpcMissingError(rpcRes.error)) {
          markRpcUnavailable('sync_submission_batch');
        } else {
          if (/unauthorized team session/i.test(String(rpcRes.error.message || '')) && batch[0]?.tid) {
            emitTeamSessionRevoked(batch[0].tid);
          }
          failureRecorded = true;
          recordSupabaseCallFailure(
            Date.now() - startedAt,
            rpcRes.error.message,
            isTransientBackendError(rpcRes.error.message)
          );
          throw new Error(rpcRes.error.message);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Batch RPC failed';
      if (!failureRecorded) {
        recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
      }
      if (err instanceof Error && !err.message.toLowerCase().includes('function')) {
        return batch.map((b) => ({
          submissionId: b.submissionId,
          ok: false,
          error: err.message,
        }));
      }
    }
  }

  return batch.map((b) => ({
    submissionId: b.submissionId,
    ok: false,
    error: 'Submission RPC is unavailable. Apply the current Supabase schema and retry.',
  }));
}

const outboxEngine = new OutboxSyncEngine({
  hasRemoteBackend,
  networkMonitor,
  circuitBreaker,
  batchRateLimiter: batchSyncLimiter,
  getEpoch: () => Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1)),
  retryPendingRegistrations,
  recoverStuckSyncing: () => recoverStuckSyncingSubmissionsIdb(),
  claimReadyBatch: (limit, maxRetries) => claimReadySubmissionsBatchIdb(limit, maxRetries),
  dispatchBatch: dispatchSubmissionBatchToSupabase,
  markBatchOutcome: async (outcomes) => {
    await markSubmissionsOutcomeIdb(outcomes);
    if (lastAuthoritativeBatchByTid.size > 0) {
      const entries = Array.from(lastAuthoritativeBatchByTid.entries());
      lastAuthoritativeBatchByTid.clear();
      for (const [tid, serverSnap] of entries) {
        try {
          const stillPending = await hasPendingPointMutationsIdb(tid, serverSnap.epoch);
          if (stillPending) continue;
          const existing =
            activeProgressMap.get(tid) ||
            (await getSessionStateIdb<TeamProgressDoc>(`progress:${tid}`));
          if (existing && Number(existing.epoch || 1) === serverSnap.epoch) {
            const updated: TeamProgressDoc = {
              ...existing,
              score: serverSnap.score,
              solved: Array.isArray(serverSnap.solved) ? serverSnap.solved : existing.solved,
              unlocked: Array.isArray(serverSnap.unlocked) ? serverSnap.unlocked : existing.unlocked,
              totalSolveSeconds:
                typeof serverSnap.totalSolveSeconds === 'number'
                  ? Math.max(existing.totalSolveSeconds || 0, serverSnap.totalSolveSeconds)
                  : existing.totalSolveSeconds,
              updatedAt: new Date().toISOString(),
            };
            activeProgressMap.set(tid, updated);
            await setSessionStateIdb(`progress:${tid}`, updated);
            authoritativeProgressListeners.forEach((listener) => {
              try {
                listener(updated);
              } catch {
                // ignore subscriber errors
              }
            });
          }
        } catch {
          // ignore reconciliation errors
        }
      }
    }
  },
  isNonRetryableError: isNonRetryableSubmissionError,
  pruneSynced: async (ep) => {
    await pruneExpiredSyncedCacheIdb(ep);
  },
  refreshSyncStatus,
  flushGameplayState: () => flushPendingGameplayState(),
});

function scheduleCoalescedEventFlush(): void {
  outboxEngine.scheduleCoalescedEventFlush();
}

export async function flushPendingSubmissions(ignoreRetryBackoff = false): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
}> {
  return outboxEngine.flush(ignoreRetryBackoff);
}

export function startOutboxSyncLoop(): () => void {
  return outboxEngine.startLoop();
}

export async function recordPuzzleSolveToDb(params: {
  tid: string;
  teamName: string;
  mission: string;
  language: LanguageCode;
  sessionId: string;
  puzzle: Puzzle;
  submittedAnswer: string;
  starterCode?: string;
  repeat: boolean;
  isExit?: boolean;
  pointsDelta: number;
  newScore: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
  tabSwitchesTotal: number;
  notebook?: PuzzleNotebookEntry | null;
  epoch: number;
  solvedAt?: number;
  solveSeconds?: number;
  repeatAnchorId?: string;
  maxWrongPenaltyPercent?: number;
}): Promise<void> {
  if (!params.tid) return;
  const cleanTid = params.tid.trim().toUpperCase().slice(0, 32);
  const now = typeof params.solvedAt === 'number' && params.solvedAt > 0 ? params.solvedAt : Date.now();
  const nowIso = new Date(now).toISOString();
  const fsLang = toFirestoreLanguage(params.language);
  const wrongAttempts = Math.max(0, Math.floor(params.notebook?.wrongAttempts ?? 0));
  const rawPoints = Math.max(0, Number(params.puzzle.points || 0));
  const isExit = Boolean(params.isExit) || isExitAnswerInput(params.submittedAnswer);
  const maxWrongPct = Math.min(
    100,
    Math.max(0, Number(params.maxWrongPenaltyPercent ?? getGameplayConfig().maxWrongPenaltyPercent ?? 100))
  );
  const maxWrongPenaltyCap = Math.round(rawPoints * (maxWrongPct / 100) * 100) / 100;
  const rawWrongPenaltyTotal = Math.round(wrongAttempts * (rawPoints / 50) * 100) / 100;
  const wrongPenaltyTotal = Math.min(maxWrongPenaltyCap, rawWrongPenaltyTotal);
  const repeatPenaltyTotal = Math.round(rawPoints * 100) / 100;
  const exitPenaltyTotal = Math.round(rawPoints * 3 * 100) / 100;
  // Strict priority (only ONE penalty applies, no stacking):
  // Exit Bypass (-3x, requires score >= 3x) > Repeat Solve (-1x) > Wrong Answer (-2% per wrong attempt until 0)
  const pointsEarned = isExit || params.repeat ? 0 : rawPoints;
  const pointsLost = isExit
    ? exitPenaltyTotal
    : params.repeat
      ? repeatPenaltyTotal
      : wrongPenaltyTotal;
  const netPuzzlePoints = isExit
    ? -exitPenaltyTotal
    : params.repeat
      ? -repeatPenaltyTotal
      : Math.round((pointsEarned - wrongPenaltyTotal) * 100) / 100;
  const resolvedStatus: PuzzleEventStatus = isExit
    ? 'EXIT'
    : params.repeat
      ? 'REPEAT_SOLVE'
      : 'SOLVED';
  const cleanNewScore = Math.round(Number(params.newScore || 0) * 100) / 100;
  const puzzleTabSwitches = Math.max(0, Math.floor(params.notebook?.tabSwitches ?? 0));
  const scanCount = Math.max(0, Math.floor(params.notebook?.scanCount ?? 0));
  const cleanSolveSeconds = Math.max(
    0,
    Math.floor(
      typeof params.solveSeconds === 'number' && Number.isFinite(params.solveSeconds)
        ? params.solveSeconds
        : params.notebook?.startedAt && params.notebook.startedAt > 0
          ? (now - params.notebook.startedAt) / 1000
          : 0
    )
  );
  const hintUsed = Boolean(
    (params.notebook?.hintsUsed ?? 0) > 0 || params.hintsUsed.includes(Number(params.puzzle.id))
  );
  const levelTag = toLevelTag(params.puzzle.level);
  const puzzleLevel = toNumericLevel(params.puzzle.level, params.mission);

  // Deterministic submissionId & dedupeKey for first solves prevents duplicate DB rows
  const submissionId = params.repeat
    ? `sub_${cleanTid}_ep${params.epoch}_p${params.puzzle.id}_${isExit ? 'exit' : 'rep'}_${now}_${Math.random().toString(36).slice(2, 6)}`
    : isExit
      ? `sub_${cleanTid}_ep${params.epoch}_p${params.puzzle.id}_exit_${now}_${Math.random().toString(36).slice(2, 6)}`
      : `sub_${cleanTid}_ep${params.epoch}_p${params.puzzle.id}_solve`;
  const dedupeKey = params.repeat
    ? `${isExit ? 'exit' : 'repeat'}::${cleanTid}::${params.epoch}::${params.puzzle.id}::${now}`
    : isExit
      ? `exit::${cleanTid}::${params.epoch}::${params.puzzle.id}`
      : `solve::${cleanTid}::${params.epoch}::${params.puzzle.id}`;

  const existingProg = activeProgressMap.get(cleanTid);
  const resolvedEmail = existingProg?.email || activeRememberedTeam?.email;
  const prevTotalSolveSeconds =
    existingProg && Number(existingProg.epoch || 1) === params.epoch
      ? Math.max(0, Math.floor(Number(existingProg.totalSolveSeconds || 0)))
      : 0;
  const nextTotalSolveSeconds = prevTotalSolveSeconds + cleanSolveSeconds;

  const nextProgress: TeamProgressDoc = {
    ...(existingProg || {}),
    tid: cleanTid,
    teamName: params.teamName,
    email: resolvedEmail,
    mission: params.mission,
    language: fsLang,
    sessionId: params.sessionId,
    score: cleanNewScore,
    solved: params.solved,
    unlocked: params.unlocked,
    hintsUsed: params.hintsUsed,
    currentPuzzle: params.puzzle.id,
    tabSwitches: params.tabSwitchesTotal,
    totalSolveSeconds: nextTotalSolveSeconds,
    epoch: params.epoch,
    registeredAt: existingProg?.registeredAt || nowIso,
    updatedAt: nowIso,
  };

  activeProgressMap.set(cleanTid, nextProgress);
  await setSessionStateIdb(`progress:${cleanTid}`, nextProgress);

  const cleanRepeatAnchor = String(params.repeatAnchorId || '').trim();
  const anchorId = params.repeat
    ? cleanRepeatAnchor && cleanRepeatAnchor.startsWith(`${levelTag}_${cleanTid}_P${params.puzzle.id}_`)
      ? cleanRepeatAnchor
      : `${levelTag}_${cleanTid}_P${params.puzzle.id}_${isExit ? 'exit' : 'repeat'}_${submissionId}`
    : `${levelTag}_${cleanTid}_P${params.puzzle.id}`;

  const supabaseLog: Record<string, unknown> = {
    id: anchorId,
    action: 'SUMMARY',
    level: levelTag,
    tid: cleanTid,
    team_name: params.teamName,
    email: resolvedEmail || null,
    mission: params.mission,
    language: fsLang,
    session_id: params.sessionId,
    puzzle_id: params.puzzle.id,
    linkid: String(params.puzzle.linkid || ''),
    status: resolvedStatus,
    wrong_attempts: wrongAttempts,
    tab_switches: puzzleTabSwitches,
    hint_used: hintUsed,
    scan_count: scanCount,
    points_earned: pointsEarned,
    points_lost: pointsLost,
    points: netPuzzlePoints,
    total_score: cleanNewScore,
    solve_seconds: cleanSolveSeconds,
    unlocked_puzzles: params.unlocked.join(','),
    solved_puzzles: params.solved.join(','),
    epoch: params.epoch,
    client_timestamp: nowIso,
    last_active: nowIso,
    registered_at: existingProg?.registeredAt || nowIso,
  };

  const record: CachedSubmissionRecord = {
    submissionId,
    dedupeKey,
    kind: 'SOLVE',
    action: 'SOLVED',
    tid: cleanTid,
    teamName: params.teamName.trim().slice(0, 60),
    email: resolvedEmail,
    mission: params.mission.trim().slice(0, 40),
    language: fsLang,
    sessionId: params.sessionId.trim().slice(0, 64),
    epoch: params.epoch,
    puzzleId: params.puzzle.id,
    linkid: String(params.puzzle.linkid || ''),
    level: puzzleLevel,
    levelTag,
    submittedAnswer: params.submittedAnswer,
    starterCode: params.starterCode?.trim() || '',
    repeat: params.repeat,
    isExit,
    pointsDelta: netPuzzlePoints,
    newScore: cleanNewScore,
    solved: params.solved,
    unlocked: params.unlocked,
    hintsUsed: params.hintsUsed,
    tabSwitchesTotal: params.tabSwitchesTotal,
    wrongAttempts,
    tabSwitches: puzzleTabSwitches,
    hintUsed,
    scanCount,
    pointsLost,
    solveSeconds: cleanSolveSeconds,
    logId: anchorId,
    statusValue: resolvedStatus,
    supabaseLog,
    supabaseProgress: nextProgress,
    status: 'pending',
    retryCount: 0,
    nextRetryAt: now,
    createdAt: now,
  };

  await enqueueSubmissionIdb(record);
  await refreshSyncStatus();

  if (hasRemoteBackend() && isBrowserOnline()) {
    void flushPendingSubmissions(true);
  }
}

export async function recordPuzzleEventToDb(params: {
  tid: string;
  teamName: string;
  mission: string;
  language: LanguageCode;
  sessionId: string;
  action: PuzzleEventAction;
  status: PuzzleEventStatus;
  puzzleId?: number;
  linkid?: string;
  level?: number | string;
  wrongAttempts?: number;
  tabSwitches?: number;
  hintUsed?: boolean;
  scanCount?: number;
  pointsLost?: number;
  totalScore: number;
  unlocked: number[];
  hintsUsedList?: number[];
  teamTabSwitches?: number;
  epoch: number;
  logId?: string;
  updateProgressFields?: Partial<{
    score: number;
    hintsUsed: number[];
    tabSwitches: number;
    currentPuzzle: number;
  }>;
}): Promise<void> {
  if (!params.tid) return;
  const cleanTid = params.tid.trim().toUpperCase().slice(0, 32);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const fsLang = toFirestoreLanguage(params.language);
  const puzzleId = Math.max(0, Math.floor(params.puzzleId ?? 0));
  const wrongAttempts = Math.max(0, Math.floor(params.wrongAttempts ?? 0));
  const tabSwitches = Math.max(0, Math.floor(params.tabSwitches ?? 0));
  const hintUsed = Boolean(params.hintUsed);
  const puzzleLevel = toNumericLevel(params.level, params.mission);
  const levelTag = toLevelTag(puzzleLevel);
  const cleanPointsLost = Math.max(0, Math.round(Number(params.pointsLost ?? 0) * 100) / 100);
  const cleanTotalScore = Math.round(Number(params.totalScore ?? 0) * 100) / 100;

  let latestProgress = activeProgressMap.get(cleanTid) || null;
  const resolvedEventEmail = latestProgress?.email || activeRememberedTeam?.email;
  if (params.updateProgressFields && latestProgress) {
    latestProgress = {
      ...latestProgress,
      score: params.updateProgressFields.score ?? latestProgress.score,
      hintsUsed: params.updateProgressFields.hintsUsed ?? latestProgress.hintsUsed,
      tabSwitches: params.updateProgressFields.tabSwitches ?? latestProgress.tabSwitches,
      currentPuzzle: params.updateProgressFields.currentPuzzle ?? latestProgress.currentPuzzle,
      updatedAt: nowIso,
    };
    activeProgressMap.set(cleanTid, latestProgress);
    await setSessionStateIdb(`progress:${cleanTid}`, latestProgress);
  }

  const submissionId = generateEventId();
  const isRepeatEntryEvent = params.action === 'REPEAT_ENTRY' || params.status === 'REPEAT_SOLVE';
  const anchorId = params.logId?.trim()
    ? params.logId.trim()
    : puzzleId > 0
      ? isRepeatEntryEvent
        ? `${levelTag}_${cleanTid}_P${puzzleId}_rep_${now}`
        : `${levelTag}_${cleanTid}_P${puzzleId}`
      : `evt_${cleanTid}_${submissionId}`;
  const dedupeKey = isRepeatEntryEvent
    ? `event::${cleanTid}::${params.epoch}::REPEAT_ENTRY::${puzzleId}::${anchorId}`
    : `event::${cleanTid}::${params.epoch}::${params.action}::${puzzleId}::${wrongAttempts}::${tabSwitches}::${hintUsed}`;
  const resolvedEventStatus: PuzzleEventStatus | '' =
    params.status === 'UNSOLVED'
      ? 'UNSOLVED'
      : isRepeatEntryEvent
        ? 'REPEAT_SOLVE'
        : '';

  const supabaseLog: Record<string, unknown> = {
    id: anchorId,
    action: isRepeatEntryEvent ? 'REPEAT_SOLVE' : 'SUMMARY',
    level: levelTag,
    tid: cleanTid,
    team_name: params.teamName,
    email: resolvedEventEmail || null,
    mission: params.mission,
    language: fsLang,
    session_id: params.sessionId,
    puzzle_id: puzzleId,
    linkid: String(params.linkid || ''),
    status: resolvedEventStatus,
    wrong_attempts: wrongAttempts,
    tab_switches: tabSwitches,
    hint_used: hintUsed,
    scan_count: Math.max(0, Math.floor(params.scanCount ?? 0)),
    points_earned: 0,
    points_lost: cleanPointsLost,
    points: cleanPointsLost > 0 ? -cleanPointsLost : 0,
    total_score: cleanTotalScore,
    unlocked_puzzles: params.unlocked.join(','),
    epoch: params.epoch,
    client_timestamp: nowIso,
    last_active: nowIso,
    registered_at: latestProgress?.registeredAt || nowIso,
  };

  const record: CachedSubmissionRecord = {
    submissionId,
    dedupeKey,
    kind: 'EVENT',
    action: params.action,
    tid: cleanTid,
    teamName: params.teamName.trim().slice(0, 60),
    email: resolvedEventEmail,
    mission: params.mission.trim().slice(0, 40),
    language: fsLang,
    sessionId: params.sessionId.trim().slice(0, 64),
    epoch: params.epoch,
    puzzleId,
    linkid: String(params.linkid || ''),
    level: puzzleLevel,
    levelTag,
    repeat: isRepeatEntryEvent,
    pointsDelta: cleanPointsLost > 0 ? -cleanPointsLost : 0,
    newScore: cleanTotalScore,
    solved: latestProgress?.solved || [],
    unlocked: params.unlocked,
    hintsUsed: latestProgress?.hintsUsed || [],
    tabSwitchesTotal: latestProgress?.tabSwitches || tabSwitches,
    wrongAttempts,
    tabSwitches,
    hintUsed,
    scanCount: Math.max(0, Math.floor(params.scanCount ?? 0)),
    pointsLost: cleanPointsLost,
    logId: anchorId,
    statusValue: resolvedEventStatus,
    progressPatch: params.updateProgressFields,
    supabaseLog,
    supabaseProgress: latestProgress || undefined,
    status: 'pending',
    retryCount: 0,
    nextRetryAt: now,
    createdAt: now,
  };

  await enqueueSubmissionIdb(record);
  await refreshSyncStatus();

  scheduleCoalescedEventFlush();
}

let currentPuzzleDebounceTimer: number | null = null;

export async function updateTeamCurrentPuzzleInDb(tid: string, puzzleId: number): Promise<void> {
  if (!tid) return;
  const cleanTid = tid.trim().toUpperCase().slice(0, 32);
  const cleanPid = Math.max(0, Math.floor(puzzleId));
  const nowIso = new Date().toISOString();
  const existing = activeProgressMap.get(cleanTid);
  const sessionId = existing?.sessionId || '';
  if (existing) {
    const next = { ...existing, currentPuzzle: cleanPid, updatedAt: nowIso };
    activeProgressMap.set(cleanTid, next);
    void setSessionStateIdb(`progress:${cleanTid}`, next);
  }
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) return;

  if (currentPuzzleDebounceTimer !== null) {
    window.clearTimeout(currentPuzzleDebounceTimer);
  }
  currentPuzzleDebounceTimer = window.setTimeout(() => {
    currentPuzzleDebounceTimer = null;
    if (!isBrowserOnline()) return;
    // Skip redundant heartbeat RPC if full gameplay state save is already queued/active for this team
    if (
      pendingGameplaySaveMap.has(cleanTid) ||
      gameplayDebounceTimerMap.has(cleanTid) ||
      inFlightGameplaySaveMap.has(cleanTid)
    ) {
      return;
    }
    if (!canAttemptSupabaseRequest().allowed) return;
    if (!heartbeatLimiter.tryAcquire(cleanTid).allowed) return;

    if (!unavailableRpcs.has('set_team_current_puzzle') && sessionId) {
      void requestScheduler.schedule(RequestPriority.BACKGROUND, () =>
        withPromiseTimeout(
          client.rpc('set_team_current_puzzle', {
            p_tid: cleanTid,
            p_session_id: sessionId,
            p_puzzle_id: cleanPid,
            p_session_token: activeTeamSessionTokens.get(cleanTid) || '',
          }),
          networkMonitor.getAdaptiveRpcTimeoutMs(3500),
          'Supabase set_team_current_puzzle RPC'
        )
      )
        .then((res) => {
          if (res.error && isRpcMissingError(res.error)) {
            markRpcUnavailable('set_team_current_puzzle');
          }
        })
        .catch(() => {
          // ignore transient offline update error
        });
    }
  }, 1500);
}

export interface SaveTeamGameplayStateParams {
  tid: string;
  teamName?: string;
  email?: string;
  mission?: string;
  language?: LanguageCode;
  sessionId: string;
  epoch: number;
  currentStep: StepId;
  currentPuzzleId: number | null;
  starterRootId?: number;
  starterKeyDigest?: string;
  score: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
  tabSwitches: number;
  totalSolveSeconds?: number;
  gameplayState?: PersistedGameplayState;
  immediate?: boolean;
}

const pendingGameplaySaveMap = new Map<string, SaveTeamGameplayStateParams & { stateVersion: number }>();
const inFlightGameplaySaveMap = new Map<string, Promise<void>>();
const gameplayDebounceTimerMap = new Map<string, number>();

function nextMonotonicStateVersion(tid: string, existing?: number): number {
  const cleanTid = tid.trim().toUpperCase();
  const prevProg = activeProgressMap.get(cleanTid);
  const currentMax = Math.max(
    1,
    Number(prevProg?.stateVersion || 0),
    Number(existing || 0),
    Number(pendingGameplaySaveMap.get(cleanTid)?.stateVersion || 0)
  );
  return currentMax + 1;
}

function requeueGameplaySaveIfNewer(
  cleanTid: string,
  payload: SaveTeamGameplayStateParams & { stateVersion: number }
): void {
  const existing = pendingGameplaySaveMap.get(cleanTid);
  if (!existing || payload.stateVersion >= existing.stateVersion) {
    pendingGameplaySaveMap.set(cleanTid, payload);
  }
}

async function dispatchGameplayStateToSupabase(
  payload: SaveTeamGameplayStateParams & { stateVersion: number }
): Promise<void> {
  const cleanTid = payload.tid.trim().toUpperCase();
  if (!cleanTid || !isBrowserOnline() || !hasRemoteBackend()) {
    requeueGameplaySaveIfNewer(cleanTid, payload);
    return;
  }
  const client = getSupabaseClient();
  if (!client || unavailableRpcs.has('save_team_gameplay_state')) {
    return;
  }

  try {
    const priority = payload.immediate ? RequestPriority.HIGH : RequestPriority.BACKGROUND;
    const rpcRes = await requestScheduler.schedule(priority, () =>
      withAbortableRpcTimeout(
        (signal) =>
          client.rpc('save_team_gameplay_state', {
            p_tid: cleanTid,
            p_session_id: payload.sessionId || '',
            p_epoch: Math.max(1, Math.floor(payload.epoch || 1)),
            p_state_version: payload.stateVersion,
            p_current_step: String(payload.currentStep ?? '2'),
            p_current_puzzle: Math.max(0, Math.floor(Number(payload.currentPuzzleId || 0))),
            p_starter_root_id: Math.max(0, Math.floor(Number(payload.starterRootId || 0))),
            p_starter_key_digest: String(payload.starterKeyDigest || '').trim().toLowerCase(),
            p_score: payload.score,
            p_solved: payload.solved,
            p_unlocked: payload.unlocked,
            p_hints_used: payload.hintsUsed,
            p_tab_switches: Math.max(0, Math.floor(payload.tabSwitches || 0)),
            p_total_solve_seconds: Math.max(0, Math.floor(payload.totalSolveSeconds || 0)),
            p_gameplay_state: payload.gameplayState || {},
            p_session_token: activeTeamSessionTokens.get(cleanTid) || '',
          }).abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(4500),
        'Supabase save_team_gameplay_state RPC'
      )
    );

    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('save_team_gameplay_state');
        pendingGameplaySaveMap.delete(cleanTid);
        return;
      }
      if (/unauthorized team session/i.test(String(rpcRes.error.message || ''))) {
        emitTeamSessionRevoked(cleanTid);
        pendingGameplaySaveMap.delete(cleanTid);
        return;
      }
      requeueGameplaySaveIfNewer(cleanTid, payload);
      return;
    }

    const resData = rpcRes.data as {
      ok?: boolean;
      stateVersion?: number;
      epochMismatch?: boolean;
      globalTimer?: unknown;
      timerStartedAt?: number | null;
      timerOffsetSeconds?: number;
      timerSession?: number;
    } | null;
    if (resData?.epochMismatch) {
      pendingGameplaySaveMap.delete(cleanTid);
      return;
    }
    if (resData?.globalTimer !== undefined) {
      const syncedTimer = writeLocalGlobalTimerConfig(
        resData.globalTimer as GlobalTimerConfig,
        false
      );
      emitLocalGlobalTimerConfigUpdate(syncedTimer);
    }
    const rawResSession = Number(resData?.timerSession ?? 0);
    const confirmedTimerSession =
      Number.isFinite(rawResSession) && rawResSession >= 0
        ? Math.floor(rawResSession)
        : undefined;
    const confirmedTimerStartRaw = Number(resData?.timerStartedAt ?? 0);
    const confirmedTimerStart =
      Number.isFinite(confirmedTimerStartRaw) && confirmedTimerStartRaw > 0
        ? Math.floor(confirmedTimerStartRaw)
        : null;
    if (confirmedTimerStart !== null) {
      writeLocalTeamTimerStart(
        cleanTid,
        payload.epoch,
        confirmedTimerStart,
        confirmedTimerSession,
        Boolean(confirmedTimerSession && confirmedTimerSession >= 2)
      );
    } else if (confirmedTimerSession !== undefined && confirmedTimerSession >= 2) {
      clearLocalTeamTimerState(cleanTid, payload.epoch, confirmedTimerSession);
    }
    if (resData?.timerOffsetSeconds !== undefined) {
      const syncedOffset = writeLocalTeamTimerOffset(
        cleanTid,
        payload.epoch,
        clampTeamTimerOffsetSeconds(resData.timerOffsetSeconds)
      );
      emitLocalTeamTimerOffsetUpdate(cleanTid, payload.epoch, syncedOffset);
    }
    if (
      (resData?.stateVersion && Number(resData.stateVersion) > payload.stateVersion) ||
      confirmedTimerStart !== null ||
      confirmedTimerSession !== undefined ||
      resData?.timerOffsetSeconds !== undefined
    ) {
      const existing = activeProgressMap.get(cleanTid);
      if (existing) {
        if (resData?.stateVersion && Number(resData.stateVersion) > payload.stateVersion) {
          existing.stateVersion = Number(resData.stateVersion);
        }
        if (confirmedTimerStart !== null) {
          existing.timerStartedAt = confirmedTimerStart;
        } else if (confirmedTimerSession !== undefined && confirmedTimerSession >= 2) {
          existing.timerStartedAt = null;
        }
        if (confirmedTimerSession !== undefined) {
          existing.timerSession = confirmedTimerSession;
        }
        if (resData?.timerOffsetSeconds !== undefined) {
          existing.timerOffsetSeconds = clampTeamTimerOffsetSeconds(resData.timerOffsetSeconds);
        }
        await setSessionStateIdb(`progress:${cleanTid}`, existing).catch(() => {});
      }
    }
  } catch {
    requeueGameplaySaveIfNewer(cleanTid, payload);
  }
}

function scheduleDrainGameplaySave(tid: string): void {
  const cleanTid = tid.trim().toUpperCase();
  if (inFlightGameplaySaveMap.has(cleanTid)) return;

  const run = (async () => {
    try {
      while (pendingGameplaySaveMap.has(cleanTid)) {
        const nextPayload = pendingGameplaySaveMap.get(cleanTid)!;
        pendingGameplaySaveMap.delete(cleanTid);
        await dispatchGameplayStateToSupabase(nextPayload);
        // If dispatch re-queued the exact same version due to offline/transient error, stop looping until online/next save
        const reQueued = pendingGameplaySaveMap.get(cleanTid);
        if (reQueued && reQueued.stateVersion === nextPayload.stateVersion) {
          break;
        }
      }
    } finally {
      inFlightGameplaySaveMap.delete(cleanTid);
    }
  })();

  inFlightGameplaySaveMap.set(cleanTid, run);
}

/**
 * Save/Update State API:
 * Persists full gameplay state locally in IndexedDB immediately and synchronizes to Supabase
 * with a monotonically increasing `stateVersion` (immediate for critical events, debounced for drafts).
 */
export async function saveTeamGameplayStateToDb(
  params: SaveTeamGameplayStateParams
): Promise<number> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  if (!cleanTid) return 1;

  const cleanEpoch = Math.max(1, Math.floor(params.epoch || 1));
  const prevProg =
    activeProgressMap.get(cleanTid) ||
    (await getSessionStateIdb<TeamProgressDoc>(`progress:${cleanTid}`));
  const sameEpochPrev = prevProg && prevProg.epoch === cleanEpoch ? prevProg : null;

  const nextVersion = nextMonotonicStateVersion(cleanTid, sameEpochPrev?.stateVersion);
  const mergedSolved = Array.from(
    new Set([...(sameEpochPrev?.solved || []).map(Number), ...(params.solved || []).map(Number)])
  )
    .filter((n) => n > 0 && !Number.isNaN(n))
    .sort((a, b) => a - b);
  const mergedUnlocked = Array.from(
    new Set([
      ...(sameEpochPrev?.unlocked || []).map(Number),
      ...(params.unlocked || []).map(Number),
      ...mergedSolved,
    ])
  )
    .filter((n) => n > 0 && !Number.isNaN(n))
    .sort((a, b) => a - b);
  const mergedHints = Array.from(
    new Set([...(sameEpochPrev?.hintsUsed || []).map(Number), ...(params.hintsUsed || []).map(Number)])
  )
    .filter((n) => n > 0 && !Number.isNaN(n))
    .sort((a, b) => a - b);

  const starterRootId =
    params.starterRootId && params.starterRootId > 0
      ? Math.floor(params.starterRootId)
      : (sameEpochPrev?.starterRootId ?? 0);
  const starterKeyDigest =
    String(params.starterKeyDigest || '').trim().toLowerCase() ||
    (sameEpochPrev?.starterKeyDigest ?? '');

  if (starterRootId > 0 && starterKeyDigest) {
    void rememberUnlockedStartRoot(cleanEpoch, starterRootId, starterKeyDigest).catch(() => {});
  }

  const isGameplayStep = (s: StepId | undefined): s is 2 | 3 | 4 | 'startcode' =>
    s === 2 || s === 3 || s === 4 || s === 'startcode';
  const effectiveCurrentStep: StepId = isGameplayStep(params.currentStep)
    ? params.currentStep
    : isGameplayStep(sameEpochPrev?.currentStep)
      ? sameEpochPrev.currentStep
      : 2;

  const localTimerStartVal = Number(
    params.gameplayState?.globalTimerStartedAt ??
      sameEpochPrev?.timerStartedAt ??
      sameEpochPrev?.gameplayState?.globalTimerStartedAt ??
      0
  );
  const resolvedDocTimerStart =
    Number.isFinite(localTimerStartVal) && localTimerStartVal > 0
      ? Math.floor(localTimerStartVal)
      : null;
  const mergedMapPuzzles = normalizeCollectedPuzzleIds([
    ...(sameEpochPrev?.gameplayState?.collectedMapPuzzles || []),
    ...(params.gameplayState?.collectedMapPuzzles || []),
  ]);
  const mergedUnlockedMapParts = normalizeUnlockedMapParts(
    [
      ...(sameEpochPrev?.gameplayState?.unlockedMapParts || []),
      ...(params.gameplayState?.unlockedMapParts || []),
    ],
    MAX_MAP_FRAGMENTS
  );
  const mergedMapCompleted = Boolean(
    sameEpochPrev?.gameplayState?.mapCompleted || params.gameplayState?.mapCompleted
  );
  const mergedGameplayState: PersistedGameplayState = {
    ...(params.gameplayState || sameEpochPrev?.gameplayState || {}),
    collectedMapPuzzles: mergedMapPuzzles,
    unlockedMapParts: mergedUnlockedMapParts,
    mapCompleted: mergedMapCompleted,
    ...(resolvedDocTimerStart ? { globalTimerStartedAt: resolvedDocTimerStart } : {}),
  };

  const nextDoc: TeamProgressDoc = {
    tid: cleanTid,
    teamName: params.teamName || sameEpochPrev?.teamName || cleanTid,
    email: params.email ?? sameEpochPrev?.email,
    mission: params.mission || sameEpochPrev?.mission || '',
    language: params.language ? toFirestoreLanguage(params.language) : (sameEpochPrev?.language || 'PYTHON'),
    sessionId: params.sessionId || sameEpochPrev?.sessionId || '',
    score: params.score,
    solved: mergedSolved,
    unlocked: mergedUnlocked,
    hintsUsed: mergedHints,
    currentPuzzle:
      isGameplayStep(params.currentStep)
        ? Math.max(0, Math.floor(Number(params.currentPuzzleId || 0)))
        : Math.max(0, Math.floor(Number(sameEpochPrev?.currentPuzzle || 0))),
    tabSwitches: Math.max(sameEpochPrev?.tabSwitches ?? 0, Math.floor(params.tabSwitches || 0)),
    totalSolveSeconds: Math.max(
      sameEpochPrev?.totalSolveSeconds ?? 0,
      Math.floor(params.totalSolveSeconds || 0)
    ),
    stateVersion: nextVersion,
    currentStep: effectiveCurrentStep,
    starterRootId,
    starterKeyDigest,
    gameplayState: mergedGameplayState,
    timerStartedAt: resolvedDocTimerStart,
    timerOffsetSeconds: sameEpochPrev?.timerOffsetSeconds ?? readLocalTeamTimerOffset(cleanTid, cleanEpoch),
    epoch: cleanEpoch,
    registeredAt: sameEpochPrev?.registeredAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  activeProgressMap.set(cleanTid, nextDoc);
  await setSessionStateIdb(`progress:${cleanTid}`, nextDoc).catch(() => {});

  const payloadWithVersion = {
    ...params,
    currentStep: effectiveCurrentStep,
    currentPuzzleId: nextDoc.currentPuzzle || null,
    tid: cleanTid,
    epoch: cleanEpoch,
    solved: mergedSolved,
    unlocked: mergedUnlocked,
    hintsUsed: mergedHints,
    starterRootId,
    starterKeyDigest,
    stateVersion: nextVersion,
  };
  pendingGameplaySaveMap.set(cleanTid, payloadWithVersion);

  const existingTimer = gameplayDebounceTimerMap.get(cleanTid);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
    gameplayDebounceTimerMap.delete(cleanTid);
  }

  if (params.immediate) {
    scheduleDrainGameplaySave(cleanTid);
    const activePromise = inFlightGameplaySaveMap.get(cleanTid);
    if (activePromise) {
      await activePromise.catch(() => {});
    }
  } else {
    const timerId = window.setTimeout(() => {
      gameplayDebounceTimerMap.delete(cleanTid);
      scheduleDrainGameplaySave(cleanTid);
    }, 1200);
    gameplayDebounceTimerMap.set(cleanTid, timerId);
  }

  return nextVersion;
}

export async function flushPendingGameplayState(tid?: string): Promise<void> {
  const targets = tid
    ? [tid.trim().toUpperCase()]
    : Array.from(new Set([...pendingGameplaySaveMap.keys(), ...gameplayDebounceTimerMap.keys()]));

  await Promise.allSettled(
    targets.map(async (cleanTid) => {
      if (!cleanTid) return;
      const timerId = gameplayDebounceTimerMap.get(cleanTid);
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        gameplayDebounceTimerMap.delete(cleanTid);
      }
      if (pendingGameplaySaveMap.has(cleanTid)) {
        scheduleDrainGameplaySave(cleanTid);
      }
      const active = inFlightGameplaySaveMap.get(cleanTid);
      if (active) {
        await active.catch(() => {});
      }
    })
  );
}

/**
 * Restore State API:
 * Fetches the authoritative team gameplay state from Supabase, merges monotonically with
 * local IndexedDB + pending outbox solves, and persists the reconciled snapshot locally.
 */
export async function restoreTeamGameplayStateFromDb(params: {
  tid: string;
  sessionId?: string;
  epoch: number;
}): Promise<{
  found: boolean;
  epoch: number;
  teamProgress: TeamProgressDoc | null;
  source: 'supabase' | 'indexeddb';
  serverNowMs?: number | null;
}> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  const localEpoch = Math.max(1, Math.floor(params.epoch || 1));
  if (!cleanTid) {
    return { found: false, epoch: localEpoch, teamProgress: null, source: 'indexeddb' };
  }

  const localProg =
    activeProgressMap.get(cleanTid) ||
    (await getSessionStateIdb<TeamProgressDoc>(`progress:${cleanTid}`));
  const sameEpochLocal = localProg && localProg.epoch === localEpoch ? localProg : null;
  const queuedLocalSolved = await getQueuedSolvedPuzzleIdsIdb(cleanTid, localEpoch);

  if (!isBrowserOnline() || !hasRemoteBackend() || unavailableRpcs.has('restore_team_gameplay_state')) {
    return {
      found: Boolean(sameEpochLocal),
      epoch: sameEpochLocal?.epoch || localEpoch,
      teamProgress: sameEpochLocal,
      source: 'indexeddb',
    };
  }

  const client = getSupabaseClient();
  if (!client) {
    return {
      found: Boolean(sameEpochLocal),
      epoch: sameEpochLocal?.epoch || localEpoch,
      teamProgress: sameEpochLocal,
      source: 'indexeddb',
    };
  }

  try {
    const rpcRes = await requestScheduler.schedule(RequestPriority.HIGH, () =>
      withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('restore_team_gameplay_state', {
              p_tid: cleanTid,
              p_session_id: activeTeamSessionIds.get(cleanTid) || params.sessionId || '',
              p_client_epoch: localEpoch,
              p_session_token: activeTeamSessionTokens.get(cleanTid) || '',
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(5500),
        'Supabase restore_team_gameplay_state RPC'
      )
    );

    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('restore_team_gameplay_state');
      } else if (/unauthorized team session/i.test(String(rpcRes.error.message || ''))) {
        emitTeamSessionRevoked(cleanTid);
      }
      return {
        found: Boolean(sameEpochLocal),
        epoch: sameEpochLocal?.epoch || localEpoch,
        teamProgress: sameEpochLocal,
        source: 'indexeddb',
      };
    }

    const payload = rpcRes.data as {
      ok?: boolean;
      found?: boolean;
      epoch?: number;
      teamState?: {
        tid?: string;
        teamName?: string;
        email?: string;
        mission?: string;
        language?: FirestoreLanguage;
        sessionId?: string;
        score?: number;
        solved?: number[];
        unlocked?: number[];
        hintsUsed?: number[];
        tabSwitches?: number;
        currentPuzzle?: number;
        totalSolveSeconds?: number;
        stateVersion?: number;
        currentStep?: StepId | string;
        starterRootId?: number;
        starterKeyDigest?: string;
        gameplayState?: PersistedGameplayState;
        timerStartedAt?: number | null;
        timerOffsetSeconds?: number;
        timerSession?: number;
        serverNowMs?: number;
        updatedAt?: string;
      };
    } | null;

    const remoteEpoch = Math.max(1, Math.floor(Number(payload?.epoch || localEpoch)));
    if (!payload?.found || !payload.teamState) {
      return {
        found: Boolean(sameEpochLocal && remoteEpoch === localEpoch),
        epoch: remoteEpoch,
        teamProgress: remoteEpoch === localEpoch ? sameEpochLocal : null,
        source: 'indexeddb',
      };
    }

    const r = payload.teamState;
    const remoteVersion = Math.max(1, Math.floor(Number(r.stateVersion || 1)));
    const localEffective = localProg && localProg.epoch === remoteEpoch ? localProg : null;
    const localVersion = Math.max(0, Math.floor(Number(localEffective?.stateVersion || 0)));
    const queuedForRemoteEpoch =
      remoteEpoch === localEpoch
        ? queuedLocalSolved
        : await getQueuedSolvedPuzzleIdsIdb(cleanTid, remoteEpoch);

    const rSolved = Array.isArray(r.solved) ? r.solved.map(Number) : [];
    const rUnlocked = Array.isArray(r.unlocked) ? r.unlocked.map(Number) : [];
    const rHints = Array.isArray(r.hintsUsed) ? r.hintsUsed.map(Number) : [];

    const mergedSolved = Array.from(
      new Set([...rSolved, ...(localEffective?.solved || []).map(Number), ...queuedForRemoteEpoch])
    )
      .filter((n) => n > 0 && !Number.isNaN(n))
      .sort((a, b) => a - b);

    const mergedUnlocked = Array.from(
      new Set([
        ...rUnlocked,
        ...(localEffective?.unlocked || []).map(Number),
        ...mergedSolved,
      ])
    )
      .filter((n) => n > 0 && !Number.isNaN(n))
      .sort((a, b) => a - b);

    const mergedHints = Array.from(
      new Set([...rHints, ...(localEffective?.hintsUsed || []).map(Number)])
    )
      .filter((n) => n > 0 && !Number.isNaN(n))
      .sort((a, b) => a - b);

    const remoteIsNewer =
      remoteVersion > localVersion ||
      (remoteVersion === localVersion && rSolved.length >= (localEffective?.solved?.length ?? 0));

    const rStepRaw = r.currentStep;
    const rStep: StepId =
      rStepRaw === 'startcode'
        ? 'startcode'
        : rStepRaw === 0 || rStepRaw === 1 || rStepRaw === 2 || rStepRaw === 3 || rStepRaw === 4 || rStepRaw === '0' || rStepRaw === '1' || rStepRaw === '2' || rStepRaw === '3' || rStepRaw === '4'
          ? (Number(rStepRaw) as StepId)
          : 2;

    const starterRootId =
      Math.max(0, Math.floor(Number(r.starterRootId || 0))) ||
      (localEffective?.starterRootId ?? 0);
    const starterKeyDigest =
      String(r.starterKeyDigest || '').trim().toLowerCase() ||
      (localEffective?.starterKeyDigest ?? '');

    if (starterRootId > 0 && starterKeyDigest) {
      void rememberUnlockedStartRoot(remoteEpoch, starterRootId, starterKeyDigest).catch(() => {});
    }

    const remoteTimerSessionRaw = Number(
      r.timerSession ?? r.gameplayState?.globalTimerSession ?? 0
    );
    const remoteTimerSession =
      Number.isFinite(remoteTimerSessionRaw) && remoteTimerSessionRaw >= 0
        ? Math.floor(remoteTimerSessionRaw)
        : 0;
    const localTimerSession = Math.max(
      0,
      Math.floor(
        Number(localEffective?.timerSession ?? localEffective?.gameplayState?.globalTimerSession ?? 0) ||
          0
      )
    );
    const serverResetTimer = remoteTimerSession >= 2 && localTimerSession < remoteTimerSession;
    const remoteTimerStartRaw = Number(
      r.timerStartedAt ?? r.gameplayState?.globalTimerStartedAt ?? 0
    );
    const remoteTimerStartClean =
      Number.isFinite(remoteTimerStartRaw) && remoteTimerStartRaw > 0
        ? Math.floor(remoteTimerStartRaw)
        : null;
    if (serverResetTimer && remoteTimerStartClean === null) {
      clearLocalTeamTimerState(cleanTid, remoteEpoch, remoteTimerSession);
    }
    const localTimerStartRaw = serverResetTimer
      ? 0
      : Number(
          localEffective?.timerStartedAt ??
            localEffective?.gameplayState?.globalTimerStartedAt ??
            readLocalTeamTimerStart(cleanTid, remoteEpoch, remoteTimerSession || undefined) ??
            0
        );
    const startCandidates = [remoteTimerStartRaw, localTimerStartRaw].filter(
      (n) => Number.isFinite(n) && n > 0
    );
    const reconciledTimerStart = serverResetTimer
      ? remoteTimerStartClean
      : remoteTimerStartClean !== null &&
          remoteIsNewer &&
          remoteTimerStartClean > localTimerStartRaw &&
          localTimerStartRaw > 0
        ? remoteTimerStartClean
        : startCandidates.length > 0
          ? Math.floor(Math.min(...startCandidates))
          : null;
    const reconciledTimerOffset = serverResetTimer
      ? clampTeamTimerOffsetSeconds(r.timerOffsetSeconds ?? 0)
      : r.timerOffsetSeconds !== undefined
        ? clampTeamTimerOffsetSeconds(r.timerOffsetSeconds)
        : (localEffective?.timerOffsetSeconds ?? readLocalTeamTimerOffset(cleanTid, remoteEpoch));
    const reconciledTimerSession = Math.max(
      remoteTimerSession,
      serverResetTimer ? remoteTimerSession : localTimerSession
    );
    const restoreServerNowRaw = Number(r.serverNowMs ?? 0);
    const restoreServerNowMs =
      Number.isFinite(restoreServerNowRaw) && restoreServerNowRaw > 0
        ? Math.floor(restoreServerNowRaw)
        : null;

    if (reconciledTimerStart !== null) {
      writeLocalTeamTimerStart(
        cleanTid,
        remoteEpoch,
        reconciledTimerStart,
        reconciledTimerSession || undefined,
        serverResetTimer
      );
    } else if (reconciledTimerSession >= 2) {
      clearLocalTeamTimerState(cleanTid, remoteEpoch, reconciledTimerSession);
    }
    writeLocalTeamTimerOffset(cleanTid, remoteEpoch, reconciledTimerOffset);

    const baseGameplayState: PersistedGameplayState = {
      ...(remoteIsNewer
        ? (r.gameplayState || localEffective?.gameplayState || {})
        : (localEffective?.gameplayState || r.gameplayState || {})),
    };
    const reconciledMapPuzzles = normalizeCollectedPuzzleIds([
      ...(r.gameplayState?.collectedMapPuzzles || []),
      ...(localEffective?.gameplayState?.collectedMapPuzzles || []),
    ]);
    const reconciledUnlockedMapParts = normalizeUnlockedMapParts(
      [
        ...(r.gameplayState?.unlockedMapParts || []),
        ...(localEffective?.gameplayState?.unlockedMapParts || []),
      ],
      MAX_MAP_FRAGMENTS
    );
    const reconciledMapCompleted = Boolean(
      r.gameplayState?.mapCompleted || localEffective?.gameplayState?.mapCompleted
    );
    const reconciledGameplayState: PersistedGameplayState = {
      ...baseGameplayState,
      collectedMapPuzzles: reconciledMapPuzzles,
      unlockedMapParts: reconciledUnlockedMapParts,
      mapCompleted: reconciledMapCompleted,
    };
    if (reconciledTimerStart) {
      reconciledGameplayState.globalTimerStartedAt = reconciledTimerStart;
    } else {
      delete reconciledGameplayState.globalTimerStartedAt;
    }
    if (reconciledTimerSession > 0) {
      reconciledGameplayState.globalTimerSession = reconciledTimerSession;
    }

    const reconciled: TeamProgressDoc = {
      tid: cleanTid,
      teamName: r.teamName || localEffective?.teamName || cleanTid,
      email: r.email || localEffective?.email,
      mission: r.mission || localEffective?.mission || '',
      language: r.language || localEffective?.language || 'PYTHON',
      sessionId: params.sessionId || r.sessionId || localEffective?.sessionId || '',
      score: remoteIsNewer
        ? Number(r.score ?? localEffective?.score ?? 0)
        : Number(localEffective?.score ?? r.score ?? 0),
      solved: mergedSolved,
      unlocked: mergedUnlocked,
      hintsUsed: mergedHints,
      currentPuzzle: remoteIsNewer
        ? Math.max(0, Math.floor(Number(r.currentPuzzle || 0)))
        : Math.max(0, Math.floor(Number(localEffective?.currentPuzzle || r.currentPuzzle || 0))),
      tabSwitches: Math.max(
        Number(r.tabSwitches || 0),
        Number(localEffective?.tabSwitches || 0)
      ),
      totalSolveSeconds: Math.max(
        Number(r.totalSolveSeconds || 0),
        Number(localEffective?.totalSolveSeconds || 0)
      ),
      stateVersion: Math.max(remoteVersion, localVersion, 1),
      currentStep: remoteIsNewer ? rStep : (localEffective?.currentStep ?? rStep),
      starterRootId,
      starterKeyDigest,
      gameplayState: reconciledGameplayState,
      timerStartedAt: reconciledTimerStart,
      timerOffsetSeconds: reconciledTimerOffset,
      timerSession: reconciledTimerSession,
      epoch: remoteEpoch,
      registeredAt: localEffective?.registeredAt,
      updatedAt: r.updatedAt || new Date().toISOString(),
    };

    activeProgressMap.set(cleanTid, reconciled);
    await setSessionStateIdb(`progress:${cleanTid}`, reconciled).catch(() => {});

    // Sync reconciled notebook & hints locally so Step 3 restores exact attempts/timers
    if (reconciled.gameplayState?.notebook) {
      const mergedNb: Record<string, PuzzleNotebookEntry> = {
        ...(activeNotebookMap.get(cleanTid) || {}),
      };
      Object.entries(reconciled.gameplayState.notebook).forEach(([pidKey, entry]) => {
        if (entry && !mergedSolved.includes(Number(pidKey))) {
          const existing = mergedNb[pidKey];
          if (!existing || (entry.lastActivityAt || 0) >= (existing.lastActivityAt || 0)) {
            mergedNb[pidKey] = {
              puzzleId: Number(entry.puzzleId || pidKey),
              linkid: entry.linkid || existing?.linkid || '',
              level: entry.level ?? existing?.level ?? 1,
              startedAt: entry.startedAt || existing?.startedAt || Date.now(),
              unlockedAt: entry.unlockedAt ?? existing?.unlockedAt ?? null,
              scanCount: Math.max(existing?.scanCount ?? 0, entry.scanCount ?? 0),
              wrongAttempts: Math.max(existing?.wrongAttempts ?? 0, entry.wrongAttempts ?? 0),
              hintsUsed: Math.max(existing?.hintsUsed ?? 0, entry.hintsUsed ?? 0),
              tabSwitches: Math.max(existing?.tabSwitches ?? 0, entry.tabSwitches ?? 0),
              solvedAt: entry.solvedAt ?? existing?.solvedAt ?? null,
              dirty: Boolean(existing?.dirty || entry.dirty),
              lastActivityAt: Math.max(existing?.lastActivityAt ?? 0, entry.lastActivityAt ?? 0),
              pendingEventId: entry.pendingEventId || existing?.pendingEventId,
            };
          }
        }
      });
      activeNotebookMap.set(cleanTid, mergedNb);
      await setSessionStateIdb(`notebook:${cleanTid}`, mergedNb).catch(() => {});
    }

    return {
      found: true,
      epoch: remoteEpoch,
      teamProgress: reconciled,
      source: 'supabase',
      serverNowMs: restoreServerNowMs,
    };
  } catch {
    return {
      found: Boolean(sameEpochLocal),
      epoch: sameEpochLocal?.epoch || localEpoch,
      teamProgress: sameEpochLocal,
      source: 'indexeddb',
    };
  }
}

// ==========================================
// ADMIN AUTHENTICATION (Server-Side RPC First; In-Memory Session Only)
// ==========================================
let activeAdminCredentials: {
  email: string;
  password: string;
  sessionToken?: string;
} | null = null;
const adminVerificationInFlight = new Map<string, Promise<boolean>>();
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface PersistedAdminSession {
  email: string;
  token: string;
  expiresAt: number;
}

function persistAdminSession(email: string, token: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const session: PersistedAdminSession = {
      email,
      token,
      expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
    };
    sessionStorage.setItem(STORAGE_KEYS.adminSessionKey, JSON.stringify(session));
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEYS.adminSessionKey);
    }
  } catch {
    // Private browsing or storage policy may prevent persistence; sign-in still works this tab.
  }
}

export function getPersistedAdminSession(): PersistedAdminSession | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEYS.adminSessionKey);
    }
    const raw = sessionStorage.getItem(STORAGE_KEYS.adminSessionKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAdminSession>;
    const email = normalizeEmail(parsed.email);
    const token = String(parsed.token || '').trim();
    const expiresAt = Number(parsed.expiresAt);
    if (
      !isValidEmail(email) ||
      !token.startsWith('adm_') ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    ) {
      sessionStorage.removeItem(STORAGE_KEYS.adminSessionKey);
      return null;
    }
    return { email, token, expiresAt };
  } catch {
    try {
      sessionStorage.removeItem(STORAGE_KEYS.adminSessionKey);
    } catch {
      // Ignore storage cleanup failures.
    }
    return null;
  }
}

export function clearPersistedAdminSession(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(STORAGE_KEYS.adminSessionKey);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEYS.adminSessionKey);
    }
  } catch {
    // Ignore storage cleanup failures.
  }
}

export function getActiveAdminSessionToken(): string | null {
  return activeAdminCredentials?.sessionToken || null;
}

export async function restoreAdminSession(email: string, token: string): Promise<boolean> {
  const cleanEmail = normalizeEmail(email);
  const cleanToken = String(token || '').trim();
  if (!isValidEmail(cleanEmail) || !cleanToken.startsWith('adm_') || !isBrowserOnline()) {
    return false;
  }
  const client = getSupabaseClient();
  if (!client) return false;

  try {
    const rpcRes = await withAbortableRpcTimeout(
      (signal) =>
        client
          .rpc('admin_list_admins', { p_email: cleanEmail, p_password: cleanToken })
          .abortSignal(signal),
      networkMonitor.getAdaptiveRpcTimeoutMs(8000),
      'Supabase admin session restore'
    );
    if (rpcRes.error || !Array.isArray(rpcRes.data)) return false;
    activeAdminCredentials = { email: cleanEmail, password: '', sessionToken: cleanToken };
    lastAdminDeltaEpoch = 0;
    lastAdminDeltaCursorIso = null;
    return true;
  } catch {
    return false;
  }
}

export function clearActiveAdminSession(revokeOnServer = false): void {
  const credsSnapshot = activeAdminCredentials;
  if (
    revokeOnServer &&
    credsSnapshot?.email &&
    credsSnapshot.sessionToken &&
    credsSnapshot.sessionToken.startsWith('adm_') &&
    isBrowserOnline() &&
    !isRpcMarkedUnavailable('revoke_admin_session')
  ) {
    const client = getSupabaseClient();
    if (client) {
      void withPromiseTimeout(
        client.rpc('revoke_admin_session', {
          p_email: credsSnapshot.email,
          p_token: credsSnapshot.sessionToken,
        }),
        4000,
        'Supabase revoke_admin_session RPC'
      )
        .then((res) => {
          if (res.error && isRpcMissingError(res.error)) {
            markRpcUnavailable('revoke_admin_session');
          }
        })
        .catch(() => {
          // Best-effort revocation; local session still cleared synchronously below.
        });
    }
  }
  activeAdminCredentials = null;
  lastAdminDeltaEpoch = 0;
  lastAdminDeltaCursorIso = null;
  clearUnavailableRpcs();
  adminVerificationInFlight.clear();
}

function getStoredAdminCredentials(passwordOverride?: string): { email: string; password: string } | null {
  const overridePass = String(passwordOverride || '').trim();
  if (activeAdminCredentials && activeAdminCredentials.email) {
    // Prefer fast O(1) SHA-256 session token whenever caller omits override, passes active password, or holds a prior adm_ token
    if (
      activeAdminCredentials.sessionToken &&
      (!overridePass ||
        overridePass === activeAdminCredentials.password ||
        overridePass.startsWith('adm_'))
    ) {
      return { email: activeAdminCredentials.email, password: activeAdminCredentials.sessionToken };
    }
    // Never forward a stale/revoked adm_ token from React state once activeAdminCredentials.sessionToken was cleared
    const safeOverridePass = overridePass.startsWith('adm_') ? '' : overridePass;
    const password = safeOverridePass || activeAdminCredentials.password;
    if (password) {
      return { email: activeAdminCredentials.email, password };
    }
  }
  return null;
}

export async function verifyAdminCredentials(
  adminEmail: string,
  adminPassword: string,
  _allowRecentVerifiedCache = false
): Promise<boolean> {
  const cleanEmail = normalizeEmail(adminEmail);
  const cleanPass = String(adminPassword || '').trim();
  if (!cleanEmail || !isValidEmail(cleanEmail) || !cleanPass) return false;

  const existingRequest = adminVerificationInFlight.get(cleanEmail);
  if (existingRequest) return existingRequest;

  const verification = (async () => {
    if (!isBrowserOnline()) {
      throw new Error('You are offline. Connect to the internet to sign in as admin.');
    }
    if (!hasSupabaseBackend()) {
      throw new Error(
        'Admin sign-in is not configured. Add your public Supabase URL and Publishable/Anon key in data/config.json.'
      );
    }
    const client = getSupabaseClient();
    if (!client) {
      throw new Error(
        'Could not initialize the admin sign-in server. Check your public Supabase URL and Publishable/Anon key in data/config.json.'
      );
    }

    const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(10_000);
    let rpcRes: { data: unknown; error: { code?: string; message?: string } | null } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const startedAt = Date.now();
      try {
        rpcRes = await requestScheduler.schedule(RequestPriority.CRITICAL, () =>
          withAbortableRpcTimeout(
            (signal) =>
              client
                .rpc('verify_admin_login', {
                  p_email: cleanEmail,
                  p_password: cleanPass,
                })
                .abortSignal(signal),
            rpcTimeoutMs,
            'Supabase verify_admin_login RPC'
          )
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Admin sign-in request failed';
        const transient = isTransientBackendError(message);
        recordSupabaseCallFailure(Date.now() - startedAt, message, transient);
        if (transient && attempt === 0 && isBrowserOnline()) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
          continue;
        }
        throw new Error(
          transient
            ? 'Admin sign-in server is busy right now. Please try again.'
            : message
        );
      }

      if (rpcRes.error) {
        const errorCode = String(rpcRes.error.code || '').toUpperCase();
        const rawMsg = String(rpcRes.error.message || '').trim();
        const message = `${errorCode} ${rawMsg}`.trim();
        if (isSupabaseSchemaError(rpcRes.error)) {
          const detail = formatSupabaseRpcError(rpcRes.error, 'admin sign-in');
          recordSupabaseCallFailure(Date.now() - startedAt, detail, false);
          throw new Error(detail);
        }
        const transient = isTransientBackendError(message);
        recordSupabaseCallFailure(Date.now() - startedAt, message, transient);
        if (transient && attempt === 0 && isBrowserOnline()) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
          continue;
        }
        if (isRateLimitError(rpcRes.error)) {
          throw new Error('Too many failed admin sign-in attempts. Wait a minute, then try again.');
        }
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'admin sign-in'));
      }
      recordSupabaseCallSuccess(Date.now() - startedAt);
      break;
    }

    if (!rpcRes) {
      throw new Error('Could not reach the admin sign-in server after retrying. Check your connection and try again.');
    }
    if (typeof rpcRes.data !== 'boolean') {
      throw new Error('The admin sign-in server returned an invalid response. Please try again.');
    }

    if (rpcRes.data) {
      let sessionToken: string | undefined;
      if (!isRpcMarkedUnavailable('create_admin_session')) {
        try {
          const tokRes = await withAbortableRpcTimeout(
            (signal) =>
              client
                .rpc('create_admin_session', {
                  p_email: cleanEmail,
                  p_password: cleanPass,
                })
                .abortSignal(signal),
            rpcTimeoutMs,
            'Supabase create_admin_session RPC'
          );
          if (tokRes.error && isRpcMissingError(tokRes.error)) {
            markRpcUnavailable('create_admin_session');
          } else if (
            tokRes.data &&
            typeof tokRes.data === 'object' &&
            (tokRes.data as { ok?: boolean; token?: string }).ok &&
            typeof (tokRes.data as { token?: string }).token === 'string'
          ) {
            sessionToken = (tokRes.data as { token: string }).token;
          }
        } catch {
          // Graceful fallback to verified password when schema hasn't been updated yet
        }
      }
      activeAdminCredentials = {
        email: cleanEmail,
        password: sessionToken ? '' : cleanPass,
        sessionToken,
      };
      if (sessionToken) persistAdminSession(cleanEmail, sessionToken);
      else clearPersistedAdminSession();
      lastAdminDeltaEpoch = 0;
      lastAdminDeltaCursorIso = null;
      clearUnavailableRpcs();
    } else if (activeAdminCredentials?.email === cleanEmail) {
      activeAdminCredentials = null;
    }
    return rpcRes.data;
  })();

  adminVerificationInFlight.set(cleanEmail, verification);
  try {
    return await verification;
  } finally {
    if (adminVerificationInFlight.get(cleanEmail) === verification) {
      adminVerificationInFlight.delete(cleanEmail);
    }
  }
}

export interface NormalizedAdminLogRow {
  id: string;
  action: string;
  level: string;
  tid: string;
  teamName: string;
  email?: string;
  mission: string;
  language: string;
  sessionId: string;
  puzzleId: number;
  linkid: string;
  status: string;
  wrongAttempts: number;
  tabSwitches: number;
  hintUsed: boolean;
  scanCount: number;
  pointsEarned: number;
  pointsLost: number;
  points: number;
  totalScore: number;
  solveSeconds: number;
  unlockedPuzzles: string;
  solvedPuzzles?: string;
  timestamp: string;
  lastActive: string;
  registeredAt: string;
}

function normalizeRemoteAdminRow(raw: Record<string, unknown>, idx: number): NormalizedAdminLogRow {
  const action = String(raw.action || 'SUMMARY').toUpperCase();
  const ts = String(
    raw.timestamp ??
      raw.client_timestamp ??
      raw.registeredAt ??
      raw.registered_at ??
      raw.lastActive ??
      raw.last_active ??
      ''
  );
  const pts = Number(raw.points ?? 0) || 0;
  const rawPtsEarned = raw.pointsEarned ?? raw.points_earned;
  const rawPtsLost = raw.pointsLost ?? raw.points_lost;
  const rawPid = raw.puzzleId ?? raw.puzzle_id;
  return {
    id: String(raw.id || `${action}_${raw.tid || idx}_${rawPid || 0}_${idx}`),
    action,
    level: action === 'REGISTRATION' ? 'REG' : toLevelTag(raw.level as string | number | undefined),
    tid: String(raw.tid || ''),
    teamName: String(raw.teamName ?? raw.team_name ?? ''),
    email: raw.email ? normalizeEmail(raw.email) : undefined,
    mission: String(raw.mission || ''),
    language: String(raw.language || 'PYTHON'),
    sessionId: String(raw.sessionId ?? raw.session_id ?? ''),
    puzzleId: Number(rawPid || 0) || 0,
    linkid: String(raw.linkid || ''),
    status: String(raw.status || (action === 'REGISTRATION' ? 'REGISTERED' : 'UNSOLVED')),
    wrongAttempts: Number(raw.wrongAttempts ?? raw.wrong_attempts ?? 0) || 0,
    tabSwitches: Number(raw.tabSwitches ?? raw.tab_switches ?? 0) || 0,
    hintUsed: Boolean(raw.hintUsed ?? raw.hint_used),
    scanCount: Number(raw.scanCount ?? raw.scan_count ?? 0) || 0,
    pointsEarned: rawPtsEarned !== undefined ? Number(rawPtsEarned) || 0 : pts > 0 ? pts : 0,
    pointsLost: rawPtsLost !== undefined ? Number(rawPtsLost) || 0 : pts < 0 ? Math.abs(pts) : 0,
    points: pts,
    totalScore: Number(raw.totalScore ?? raw.total_score ?? 0) || 0,
    solveSeconds: Math.max(0, Number(raw.solveSeconds ?? raw.solve_seconds ?? 0) || 0),
    unlockedPuzzles: String(raw.unlockedPuzzles ?? raw.unlocked_puzzles ?? ''),
    solvedPuzzles: String(raw.solvedPuzzles ?? raw.solved_puzzles ?? ''),
    timestamp: ts,
    lastActive: String(raw.lastActive ?? raw.last_active ?? ts),
    registeredAt: String(raw.registeredAt ?? raw.registered_at ?? ts),
  };
}

let lastAdminDeltaEpoch = 0;
let lastAdminDeltaCursorIso: string | null = null;

interface ActivityTimestampRow {
  last_active?: unknown;
  updated_at?: unknown;
  updatedAt?: unknown;
  created_at?: unknown;
  client_timestamp?: unknown;
}

function extractMaxActivityIso(rows: ActivityTimestampRow[]): string | null {
  let maxMs = 0;
  let maxIso: string | null = null;
  for (const r of rows) {
    const candidates = [
      r.last_active,
      r.updated_at,
      r.updatedAt,
      r.created_at,
      r.client_timestamp,
    ];
    for (const value of candidates) {
      const candidate = String(value || '');
      if (!candidate) continue;
      const ms = Date.parse(candidate);
      if (!Number.isNaN(ms) && ms > maxMs) {
        maxMs = ms;
        maxIso = new Date(ms).toISOString();
      }
    }
  }
  return maxIso;
}

export interface AdminTeamProgressRow {
  tid: string;
  teamName: string;
  email: string;
  mission: string;
  language: string;
  sessionId: string;
  score: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
  currentPuzzle: number;
  tabSwitches: number;
  totalSolveSeconds: number;
  timerStartedAt: number | null;
  timerOffsetSeconds: number;
  timerSession?: number;
  epoch: number;
  registeredAt: string;
  updatedAt: string;
}

const ADMIN_LOG_SELECT_COLUMNS =
  'id,action,level,tid,team_name,email,mission,language,session_id,puzzle_id,linkid,status,wrong_attempts,tab_switches,hint_used,scan_count,points_earned,points_lost,points,total_score,solve_seconds,unlocked_puzzles,solved_puzzles,client_timestamp,last_active,registered_at,created_at';
const ADMIN_LOG_LEGACY_SELECT_COLUMNS =
  'id,action,level,tid,team_name,email,mission,language,session_id,puzzle_id,linkid,status,wrong_attempts,tab_switches,hint_used,scan_count,points_earned,points_lost,points,total_score,unlocked_puzzles,solved_puzzles,client_timestamp,last_active,registered_at,created_at';

const ADMIN_PROGRESS_SELECT_COLUMNS =
  'tid,team_name,email,mission,language,session_id,score,solved,unlocked,hints_used,current_puzzle,tab_switches,total_solve_seconds,timer_started_at,timer_offset_seconds,timer_session,epoch,registered_at,updated_at';
const ADMIN_PROGRESS_LEGACY_SELECT_COLUMNS =
  'tid,team_name,email,mission,language,session_id,score,solved,unlocked,hints_used,current_puzzle,tab_switches,epoch,registered_at,updated_at';

function normalizeAdminProgressRow(raw: Record<string, unknown>): AdminTeamProgressRow {
  const rawTimerStart = Number(raw.timerStartedAt ?? raw.timer_started_at ?? 0);
  const timerStartedAt =
    Number.isFinite(rawTimerStart) && rawTimerStart > 0 ? Math.floor(rawTimerStart) : null;
  const rawTimerOffset = Math.trunc(Number(raw.timerOffsetSeconds ?? raw.timer_offset_seconds ?? 0));
  const timerOffsetSeconds = Number.isFinite(rawTimerOffset)
    ? Math.max(-86_400, Math.min(86_400, rawTimerOffset))
    : 0;
  const rawTimerSession = Math.floor(Number(raw.timerSession ?? raw.timer_session ?? 0));
  const timerSession =
    Number.isFinite(rawTimerSession) && rawTimerSession >= 0 ? rawTimerSession : 0;
  return {
    tid: String(raw.tid || '').trim().toUpperCase(),
    teamName: String(raw.team_name || ''),
    email: raw.email ? normalizeEmail(raw.email) : '',
    mission: String(raw.mission || ''),
    language: String(raw.language || 'PYTHON'),
    sessionId: String(raw.session_id || ''),
    score: Number(raw.score || 0) || 0,
    solved: Array.isArray(raw.solved) ? raw.solved.map(Number) : [],
    unlocked: Array.isArray(raw.unlocked) ? raw.unlocked.map(Number) : [],
    hintsUsed: Array.isArray(raw.hints_used) ? raw.hints_used.map(Number) : [],
    currentPuzzle: Number(raw.current_puzzle || 0) || 0,
    tabSwitches: Number(raw.tab_switches || 0) || 0,
    totalSolveSeconds: Math.max(0, Number(raw.totalSolveSeconds ?? raw.total_solve_seconds ?? 0) || 0),
    timerStartedAt,
    timerOffsetSeconds,
    timerSession,
    epoch: Number(raw.epoch || 1) || 1,
    registeredAt: String(raw.registered_at || ''),
    updatedAt: String(raw.updated_at || ''),
  };
}

export function subscribeAdminRealtime(onChange: () => void): () => void {
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  if (!supabaseClient) return () => {};

  // Leading + trailing 4.5s throttle keeps live dashboard responsive while coalescing 300-device bursts
  const MIN_GAP_MS = 4_500;
  let lastTriggerAt = 0;
  let throttleTimer: number | null = null;
  let pendingWhileHidden = false;

  const fireChange = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      pendingWhileHidden = true;
      return;
    }
    pendingWhileHidden = false;
    lastTriggerAt = Date.now();
    onChange();
  };

  const trigger = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      pendingWhileHidden = true;
      return;
    }
    const now = Date.now();
    const elapsed = now - lastTriggerAt;
    if (elapsed >= MIN_GAP_MS) {
      if (throttleTimer !== null) {
        window.clearTimeout(throttleTimer);
        throttleTimer = null;
      }
      fireChange();
      return;
    }
    if (throttleTimer === null) {
      throttleTimer = window.setTimeout(() => {
        throttleTimer = null;
        fireChange();
      }, MIN_GAP_MS - elapsed);
    }
  };

  const handleVisibility = () => {
    if (!document.hidden && pendingWhileHidden) {
      pendingWhileHidden = false;
      trigger();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }

  const channel = supabaseClient
    .channel(`admin-live-${Date.now()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'puzzle_logs' },
      trigger
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'team_progress' },
      trigger
    )
    .subscribe();

  return () => {
    if (throttleTimer !== null) window.clearTimeout(throttleTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    void supabaseClient.removeChannel(channel);
  };
}

export async function fetchAdminLogs(
  adminKey: string,
  sinceRow = 2
): Promise<{
  epoch: number;
  logs: NormalizedAdminLogRow[];
  teamProgress: AdminTeamProgressRow[];
  nextSinceRow: number;
  fullSnapshot: boolean;
}> {
  if (hasSupabaseBackend() && !isBrowserOnline()) {
    throw new Error('You are offline. Reconnect to sync live telemetry.');
  }
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  if (supabaseClient) {
    const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
    const adminCreds = getStoredAdminCredentials(adminKey);

    const cursorMs = Date.parse(lastAdminDeltaCursorIso || '');
    const overlapIso = Number.isNaN(cursorMs)
      ? new Date(Date.now() - 10000).toISOString()
      : new Date(Math.max(0, cursorMs - 4000)).toISOString();

    const PAGE_SIZE = 1000;
    const SNAPSHOT_MAX_PAGES = 10;
    const DELTA_MAX_PAGES = 3;

    // 1. Prefer authenticated SECURITY DEFINER RPC in a single round-trip (RPC already queries game_meta)
    if (adminCreds && !isRpcMarkedUnavailable('admin_fetch_logs')) {
      const initialNeedsFull =
        sinceRow <= 2 || !lastAdminDeltaCursorIso || lastAdminDeltaEpoch <= 0;
      const rpcTimeoutMs = networkMonitor.getAdaptiveRpcTimeoutMs(12_000);

      const runAdminFetchRpc = async (sinceIsoParam: string | null) => {
        let resolvedEpoch = Math.max(localEpoch, lastAdminDeltaEpoch || localEpoch);
        let rpcProgress: AdminTeamProgressRow[] = [];
        const collectedRpcLogs: Record<string, unknown>[] = [];
        let used = false;
        const maxPages = sinceIsoParam === null ? SNAPSHOT_MAX_PAGES : DELTA_MAX_PAGES;

        for (let page = 0; page < maxPages; page++) {
          let pageRes: { data: unknown; error: { code?: string; message?: string } | null } | null = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt > 0) {
              await new Promise<void>((resolve) => window.setTimeout(resolve, 250 + Math.floor(Math.random() * 250)));
            }
            const startedAt = Date.now();
            try {
              pageRes = await requestScheduler.schedule(RequestPriority.HIGH, () =>
                withAbortableRpcTimeout(
                  (signal) =>
                    supabaseClient
                      .rpc('admin_fetch_logs', {
                        p_email: adminCreds.email,
                        p_password: adminCreds.password,
                        p_since_iso: sinceIsoParam,
                        p_offset: page * PAGE_SIZE,
                        p_limit: PAGE_SIZE,
                      })
                      .abortSignal(signal),
                  rpcTimeoutMs,
                  'Supabase admin_fetch_logs RPC'
                )
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Admin telemetry request failed';
              const transient = isTransientBackendError(msg);
              recordSupabaseCallFailure(Date.now() - startedAt, msg, transient);
              if (attempt === 0 && transient && isBrowserOnline()) {
                continue;
              }
              throw new Error(transient ? 'Telemetry server is busy right now. Retrying...' : msg);
            }

            if (pageRes.error) {
              if (isRpcMissingError(pageRes.error)) {
                markRpcUnavailable('admin_fetch_logs');
                return { used: false, resolvedEpoch, rpcProgress, collectedRpcLogs };
              }
              const errMsg = pageRes.error.message || '';
              const transient = isTransientBackendError(errMsg);
              recordSupabaseCallFailure(Date.now() - startedAt, errMsg, transient);
              if (attempt === 0 && transient && isBrowserOnline()) {
                continue;
              }
              throw new Error(formatSupabaseRpcError(pageRes.error, 'fetching admin logs'));
            }

            recordSupabaseCallSuccess(Date.now() - startedAt);
            break;
          }

          if (!pageRes || pageRes.error) {
            break;
          }

          used = true;
          const payload = (pageRes.data || {}) as {
            epoch?: number;
            teamProgress?: Record<string, unknown>[];
            logs?: Record<string, unknown>[];
          };
          resolvedEpoch = Math.max(localEpoch, Math.floor(Number(payload.epoch || localEpoch)));
          if (page === 0 && Array.isArray(payload.teamProgress)) {
            rpcProgress = payload.teamProgress
              .map(normalizeAdminProgressRow)
              .filter((r) => Boolean(r.tid));
          }
          const chunk = Array.isArray(payload.logs) ? payload.logs : [];
          collectedRpcLogs.push(...chunk);
          if (chunk.length < PAGE_SIZE) break;
        }

        return { used, resolvedEpoch, rpcProgress, collectedRpcLogs };
      };

      let effectiveFullSnapshot = initialNeedsFull;
      let rpcBatch = await runAdminFetchRpc(effectiveFullSnapshot ? null : overlapIso);

      // If admin reset incremented game_meta.epoch since last delta poll, upgrade cleanly to full snapshot
      if (
        rpcBatch.used &&
        !effectiveFullSnapshot &&
        rpcBatch.resolvedEpoch !== lastAdminDeltaEpoch
      ) {
        effectiveFullSnapshot = true;
        lastAdminDeltaEpoch = rpcBatch.resolvedEpoch;
        lastAdminDeltaCursorIso = null;
        rpcBatch = await runAdminFetchRpc(null);
      }

      if (rpcBatch.used) {
        const maxIso = extractMaxActivityIso([
          ...rpcBatch.collectedRpcLogs,
          ...rpcBatch.rpcProgress,
        ]);
        if (effectiveFullSnapshot) {
          lastAdminDeltaEpoch = rpcBatch.resolvedEpoch;
          lastAdminDeltaCursorIso = maxIso || new Date().toISOString();
        } else if (maxIso) {
          lastAdminDeltaCursorIso = maxIso;
        }
        const logs = rpcBatch.collectedRpcLogs.map((r, i) => normalizeRemoteAdminRow(r, i));
        return {
          epoch: rpcBatch.resolvedEpoch,
          logs,
          teamProgress: rpcBatch.rpcProgress,
          nextSinceRow: effectiveFullSnapshot
            ? Math.max(3, logs.length + 2)
            : Math.max(3, sinceRow + logs.length),
          fullSnapshot: effectiveFullSnapshot,
        };
      }
    }

    // 2. Fallback ONLY when admin_fetch_logs RPC is missing (legacy pre-lockdown schema)
    const metaRes = await withPromiseTimeout(
      supabaseClient.from('game_meta').select('epoch').eq('id', 1).maybeSingle(),
      networkMonitor.getAdaptiveRpcTimeoutMs(4500),
      'Supabase admin meta check'
    );
    if (metaRes.error) throw new Error(formatSupabaseRpcError(metaRes.error, 'reading game metadata'));
    const remoteEpoch = Math.max(localEpoch, Math.floor(Number(metaRes.data?.epoch || localEpoch)));
    const needsFullSnapshot =
      sinceRow <= 2 || !lastAdminDeltaCursorIso || lastAdminDeltaEpoch !== remoteEpoch;

    let primaryProgressQuery = supabaseClient
      .from('team_progress')
      .select(ADMIN_PROGRESS_SELECT_COLUMNS)
      .eq('epoch', remoteEpoch);
    if (!needsFullSnapshot) {
      primaryProgressQuery = primaryProgressQuery.gte('updated_at', overlapIso);
    }
    const primaryProgressRes = await withPromiseTimeout(
      primaryProgressQuery.order('updated_at', { ascending: false }).limit(1000),
      networkMonitor.getAdaptiveRpcTimeoutMs(6000),
      'Supabase admin team_progress'
    );
    let progressError = primaryProgressRes.error;
    let rawProgressData: unknown = primaryProgressRes.data;
    if (progressError && /total_solve_seconds|column/i.test(progressError.message || '')) {
      let legacyProgressQuery = supabaseClient
        .from('team_progress')
        .select(ADMIN_PROGRESS_LEGACY_SELECT_COLUMNS)
        .eq('epoch', remoteEpoch);
      if (!needsFullSnapshot) {
        legacyProgressQuery = legacyProgressQuery.gte('updated_at', overlapIso);
      }
      const legacyProgressRes = await withPromiseTimeout(
        legacyProgressQuery.order('updated_at', { ascending: false }).limit(1000),
        networkMonitor.getAdaptiveRpcTimeoutMs(6000),
        'Supabase admin team_progress legacy'
      );
      progressError = legacyProgressRes.error;
      rawProgressData = legacyProgressRes.data;
    }
    if (progressError) {
      throw new Error(formatSupabaseRpcError(progressError, 'fetching team progress'));
    }

    const teamProgress = Array.isArray(rawProgressData)
      ? (rawProgressData as Record<string, unknown>[])
          .map(normalizeAdminProgressRow)
          .filter((r) => Boolean(r.tid))
      : [];

    const collected: Record<string, unknown>[] = [];
    let useLegacyLogCols = false;

    if (needsFullSnapshot) {
      for (let page = 0; page < SNAPSHOT_MAX_PAGES; page++) {
        const from = page * PAGE_SIZE;
        const runLogsSnapshot = (legacy: boolean) =>
          withPromiseTimeout(
            supabaseClient
              .from('puzzle_logs')
              .select(legacy ? ADMIN_LOG_LEGACY_SELECT_COLUMNS : ADMIN_LOG_SELECT_COLUMNS)
              .eq('epoch', remoteEpoch)
              .order('last_active', { ascending: true })
              .order('id', { ascending: true })
              .range(from, from + PAGE_SIZE - 1),
            networkMonitor.getAdaptiveRpcTimeoutMs(10_000),
            legacy ? 'Supabase admin logs snapshot legacy' : 'Supabase admin logs snapshot'
          );
        let logsRes = await runLogsSnapshot(useLegacyLogCols);
        if (!useLegacyLogCols && logsRes.error && /solve_seconds|column/i.test(logsRes.error.message || '')) {
          useLegacyLogCols = true;
          logsRes = await runLogsSnapshot(true);
        }
        if (logsRes.error) throw new Error(formatSupabaseRpcError(logsRes.error, 'fetching admin logs'));
        const chunk = ((logsRes.data || []) as unknown) as Record<string, unknown>[];
        collected.push(...chunk);
        if (chunk.length < PAGE_SIZE) break;
      }

      const maxIso = extractMaxActivityIso(collected) || new Date().toISOString();
      lastAdminDeltaEpoch = remoteEpoch;
      lastAdminDeltaCursorIso = maxIso;

      const logs = collected.map((r, i) => normalizeRemoteAdminRow(r, i));
      return {
        epoch: remoteEpoch,
        logs,
        teamProgress,
        nextSinceRow: Math.max(3, logs.length + 2),
        fullSnapshot: true,
      };
    }

    for (let page = 0; page < DELTA_MAX_PAGES; page++) {
      const from = page * PAGE_SIZE;
      const runLogsDelta = (legacy: boolean) =>
        withPromiseTimeout(
          supabaseClient
            .from('puzzle_logs')
            .select(legacy ? ADMIN_LOG_LEGACY_SELECT_COLUMNS : ADMIN_LOG_SELECT_COLUMNS)
            .eq('epoch', remoteEpoch)
            .gte('last_active', overlapIso)
            .order('last_active', { ascending: true })
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1),
          networkMonitor.getAdaptiveRpcTimeoutMs(8000),
          legacy ? 'Supabase admin logs delta legacy' : 'Supabase admin logs delta'
        );
      let deltaRes = await runLogsDelta(useLegacyLogCols);
      if (!useLegacyLogCols && deltaRes.error && /solve_seconds|column/i.test(deltaRes.error.message || '')) {
        useLegacyLogCols = true;
        deltaRes = await runLogsDelta(true);
      }
      if (deltaRes.error) throw new Error(formatSupabaseRpcError(deltaRes.error, 'fetching admin delta logs'));
      const chunk = ((deltaRes.data || []) as unknown) as Record<string, unknown>[];
      collected.push(...chunk);
      if (chunk.length < PAGE_SIZE) break;
    }

    const maxIso = extractMaxActivityIso([...collected, ...teamProgress]);
    if (maxIso) lastAdminDeltaCursorIso = maxIso;

    const deltaLogs = collected.map((r, i) => normalizeRemoteAdminRow(r, i));
    return {
      epoch: remoteEpoch,
      logs: deltaLogs,
      teamProgress,
      nextSinceRow: Math.max(3, sinceRow + deltaLogs.length),
      fullSnapshot: false,
    };
  }

  const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  return {
    epoch: localEpoch,
    logs: [],
    teamProgress: [],
    nextSinceRow: 2,
    fullSnapshot: true,
  };
}

export async function adminResetAllData(
  adminKey: string,
  clearCustomCatalog = false
): Promise<number> {
  lastAdminDeltaEpoch = 0;
  lastAdminDeltaCursorIso = null;
  const curEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  let nextEpoch = Math.min(1000000, curEpoch + 1);

  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !supabaseClient) {
    throw new Error('You must be online to reset event data in Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (supabaseClient) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before resetting event data.');
    }

    const rpcRes = await withAbortableRpcTimeout(
      (signal) =>
        supabaseClient
          .rpc('admin_reset_all_data', {
            p_email: adminCreds.email,
            p_password: adminCreds.password,
            p_clear_catalog: clearCustomCatalog,
          })
          .abortSignal(signal),
      networkMonitor.getAdaptiveRpcTimeoutMs(12_000),
      'Supabase admin_reset_all_data RPC'
    );
    if (rpcRes.error) {
      throw new Error(formatSupabaseRpcError(rpcRes.error, 'resetting event data'));
    }
    if (typeof rpcRes.data !== 'number' || !Number.isFinite(rpcRes.data)) {
      throw new Error('Supabase reset returned an invalid response.');
    }
    nextEpoch = Math.max(1, Math.min(1000000, Math.floor(rpcRes.data)));
  }

  wipeAllLocalGameStorage(nextEpoch, clearCustomCatalog, true);
  writeLocalGlobalTimerConfig(
    {
      enabled: false,
      durationSeconds: 0,
      session: 0,
      updatedAtMs: Date.now(),
      updatedAt: new Date().toISOString(),
    },
    true
  );
  await clearAllLocalCacheIdb();
  broadcastEpochReset(nextEpoch, clearCustomCatalog);
  await refreshSyncStatus();
  return nextEpoch;
}

async function bumpSupabaseCatalogVersion(localVersion: number): Promise<number> {
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) return localVersion;
  try {
    const curRes = await withPromiseTimeout(
      client.from('game_meta').select('catalog_version').eq('id', 1).maybeSingle(),
      3500,
      'Supabase read catalog version'
    );
    const remoteVer = Number(curRes.data?.catalog_version || 0);
    const nextVersion = Math.max(localVersion, remoteVer + 1);
    await withPromiseTimeout(
      client
        .from('game_meta')
        .upsert(
          { id: 1, catalog_version: nextVersion, updated_at: new Date().toISOString() },
          { onConflict: 'id' }
        ),
      4000,
      'Supabase catalog version bump'
    );
    const currentOverrides = readLocalOverrides();
    if (nextVersion > currentOverrides.catalogVersion) {
      currentOverrides.catalogVersion = nextVersion;
      writeLocalOverrides(currentOverrides);
    }
    return nextVersion;
  } catch {
    return localVersion;
  }
}

// ==========================================
// ADMIN CREATOR STUDIO (SUPABASE + IDB INVALIDATION)
// ==========================================
export function sanitizeCatalogId(raw: string, maxLen: number): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
}

export async function adminUpsertTeams(entries: TeamEntry[], adminKey: string): Promise<number> {
  if (!entries.length) return 0;
  const overrides = readLocalOverrides();
  const delSet = new Set(overrides.teamsDelete.map((d) => d.toUpperCase()));
  const validNormalized: TeamEntry[] = [];
  entries.forEach((e) => {
    const tid = sanitizeCatalogId(String(e.tid || '').toUpperCase(), 32);
    const team = String(e.team || '').trim().slice(0, 60);
    const securityKey = String(e.securityKey || '').trim().slice(0, 64);
    const emails = extractTeamEmails(e).slice(0, 12);
    if (!tid || !team || !securityKey) return;
    delSet.delete(tid);
    validNormalized.push({
      tid,
      team,
      email: emails[0] || undefined,
      emails,
      securityKey,
      team_members: (e.team_members || []).map(String).filter(Boolean).slice(0, 12),
      isCustom: true,
    });
  });
  if (validNormalized.length === 0) return 0;

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to save teams to Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before saving teams.');
    }
    let syncedViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_upsert_teams')) {
      let rpcWorked = true;
      // Chunk to 25 teams/RPC so server-side bcrypt (cost 10) never hits PostgREST statement timeout on 300-team CSV imports
      const TEAM_UPSERT_CHUNK = 25;
      for (let i = 0; i < validNormalized.length; i += TEAM_UPSERT_CHUNK) {
        const chunk = validNormalized.slice(i, i + TEAM_UPSERT_CHUNK).map(toSupabaseTeamRow);
        const rpcRes = await withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('admin_upsert_teams', {
                p_email: adminCreds.email,
                p_password: adminCreds.password,
                p_rows: chunk,
              })
              .abortSignal(signal),
          networkMonitor.getAdaptiveRpcTimeoutMs(25_000),
          'Supabase admin_upsert_teams RPC'
        );
        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('admin_upsert_teams');
            rpcWorked = false;
            break;
          }
          throw new Error(formatSupabaseRpcError(rpcRes.error, 'saving teams'));
        }
      }
      syncedViaRpc = rpcWorked;
    }

    if (!syncedViaRpc) {
      for (let i = 0; i < validNormalized.length; i += 200) {
        const chunk = validNormalized.slice(i, i + 200).map(toSupabaseTeamRow);
        const { error } = await withPromiseTimeout(
          client.from('teams').upsert(chunk, { onConflict: 'tid' }),
          networkMonitor.getAdaptiveRpcTimeoutMs(10_000),
          'Supabase upsert teams'
        );
        if (error) throw new Error(formatSupabaseRpcError(error, 'saving teams'));
      }
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }

    // Never persist plaintext team security keys in localStorage once Supabase is active
    validNormalized.forEach((cleanEntry) => {
      delete overrides.teamsUpsert[cleanEntry.tid];
    });
  } else {
    validNormalized.forEach((cleanEntry) => {
      overrides.teamsUpsert[cleanEntry.tid] = cleanEntry;
    });
  }
  overrides.teamsDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await Promise.all(
    validNormalized.map((team) =>
      invalidateCachedTeamAuth({ tid: team.tid, emails: extractTeamEmails(team) })
    )
  );
  await invalidateCatalogCacheIdb();
  await loadMergedTeams();
  return validNormalized.length;
}

export async function adminDeleteTeamCatalog(tid: string, adminKey: string): Promise<void> {
  const cleanTid = sanitizeCatalogId(tid.toUpperCase(), 32);
  if (!cleanTid) return;
  const overrides = readLocalOverrides();

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to delete teams from Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before deleting teams.');
    }
    let handledViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_delete_team')) {
      const rpcRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('admin_delete_team', {
              p_email: adminCreds.email,
              p_password: adminCreds.password,
              p_tid: cleanTid,
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase admin_delete_team RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_team');
      } else {
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'deleting team'));
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('teams').delete().eq('tid', cleanTid),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase delete team'
      );
      if (error) throw new Error(formatSupabaseRpcError(error, 'deleting team'));
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }
  }

  delete overrides.teamsUpsert[cleanTid];
  if (!hasSupabaseBackend() && !overrides.teamsDelete.includes(cleanTid)) {
    overrides.teamsDelete.push(cleanTid);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCatalogCacheIdb();
  await loadMergedTeams();
}

export async function adminUpsertMemes(entries: MemeEntry[], adminKey: string): Promise<number> {
  if (!entries.length) return 0;
  const overrides = readLocalOverrides();
  const delSet = new Set(overrides.memesDelete.map((d) => d.toUpperCase()));
  const validNormalized: MemeEntry[] = [];
  entries.forEach((e) => {
    const memeid = sanitizeCatalogId(String(e.memeid || '').toUpperCase(), 32);
    const ytlink = String(e.ytlink || '').trim().slice(0, 512);
    if (!memeid || ytlink.length < 5) return;
    const start = Math.max(0, Number(e.starttime || 0));
    const end = Math.max(0, Number(e.endtime || 0));
    delSet.delete(memeid);
    validNormalized.push({
      memeid,
      ytlink,
      starttime: start,
      endtime: end > 0 && end < start ? start : end,
      isCustom: true,
    });
  });
  if (validNormalized.length === 0) return 0;

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to save memes to Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before saving memes.');
    }
    let handledViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_upsert_memes')) {
      const rpcRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('admin_upsert_memes', {
              p_email: adminCreds.email,
              p_password: adminCreds.password,
              p_rows: validNormalized.map(toSupabaseMemeRow),
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(10_000),
        'Supabase admin_upsert_memes RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_upsert_memes');
      } else {
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'saving memes'));
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('memes').upsert(validNormalized.map(toSupabaseMemeRow), { onConflict: 'memeid' }),
        networkMonitor.getAdaptiveRpcTimeoutMs(10_000),
        'Supabase upsert memes'
      );
      if (error) throw new Error(formatSupabaseRpcError(error, 'saving memes'));
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }
    validNormalized.forEach((cleanEntry) => {
      delete overrides.memesUpsert[cleanEntry.memeid];
    });
  } else {
    validNormalized.forEach((cleanEntry) => {
      overrides.memesUpsert[cleanEntry.memeid] = cleanEntry;
    });
  }
  overrides.memesDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCatalogCacheIdb();
  return validNormalized.length;
}

export async function adminDeleteMemeCatalog(memeid: string, adminKey: string): Promise<void> {
  const cleanId = sanitizeCatalogId(memeid.toUpperCase(), 32);
  if (!cleanId) return;
  const overrides = readLocalOverrides();

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to delete memes from Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before deleting memes.');
    }
    let handledViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_delete_meme')) {
      const rpcRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('admin_delete_meme', {
              p_email: adminCreds.email,
              p_password: adminCreds.password,
              p_memeid: cleanId,
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase admin_delete_meme RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_meme');
      } else {
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'deleting meme'));
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('memes').delete().eq('memeid', cleanId),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase delete meme'
      );
      if (error) throw new Error(formatSupabaseRpcError(error, 'deleting meme'));
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }
  }

  delete overrides.memesUpsert[cleanId];
  if (!hasSupabaseBackend() && !overrides.memesDelete.includes(cleanId)) {
    overrides.memesDelete.push(cleanId);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCatalogCacheIdb();
}

export async function adminUpsertPuzzles(entries: Puzzle[], adminKey: string): Promise<number> {
  if (!entries.length) return 0;
  const overrides = readLocalOverrides();
  const delSet = new Set(overrides.puzzlesDelete);
  const validNormalized: Puzzle[] = [];
  entries.forEach((e) => {
    const norm = normalizeLoadedPuzzle(e, true);
    if (!norm.id || !norm.linkid || !norm.answer) return;
    delSet.delete(norm.id);
    validNormalized.push(norm);
  });
  if (validNormalized.length === 0) return 0;

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to save puzzles to Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before saving puzzles.');
    }
    let syncedViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_upsert_puzzles')) {
      let rpcWorked = true;
      for (let i = 0; i < validNormalized.length; i += 100) {
        const chunk = validNormalized.slice(i, i + 100).map(toSupabasePuzzleRow);
        const rpcRes = await withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('admin_upsert_puzzles', {
                p_email: adminCreds.email,
                p_password: adminCreds.password,
                p_rows: chunk,
              })
              .abortSignal(signal),
          networkMonitor.getAdaptiveRpcTimeoutMs(12_000),
          'Supabase admin_upsert_puzzles RPC'
        );
        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('admin_upsert_puzzles');
            rpcWorked = false;
            break;
          }
          throw new Error(formatSupabaseRpcError(rpcRes.error, 'saving puzzles'));
        }
      }
      syncedViaRpc = rpcWorked;
    }

    if (!syncedViaRpc) {
      for (let i = 0; i < validNormalized.length; i += 100) {
        const chunk = validNormalized.slice(i, i + 100).map(toSupabasePuzzleRow);
        const { error } = await withPromiseTimeout(
          client.from('puzzles').upsert(chunk, { onConflict: 'id' }),
          networkMonitor.getAdaptiveRpcTimeoutMs(12_000),
          'Supabase upsert puzzles'
        );
        if (error) throw new Error(formatSupabaseRpcError(error, 'saving puzzles'));
      }
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }

    // Never retain plaintext puzzle answers/start codes in localStorage once Supabase is active
    validNormalized.forEach((norm) => {
      delete overrides.puzzlesUpsert[String(norm.id)];
    });
  } else {
    validNormalized.forEach((norm) => {
      overrides.puzzlesUpsert[String(norm.id)] = norm;
    });
  }
  overrides.puzzlesDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCatalogCacheIdb();
  return validNormalized.length;
}

export async function adminDeletePuzzleCatalog(id: number, adminKey: string): Promise<void> {
  const pid = Math.floor(Number(id));
  if (!pid || Number.isNaN(pid)) return;
  const overrides = readLocalOverrides();

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (hasSupabaseBackend() && !client) {
    throw new Error('You must be online to delete puzzles from Supabase.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    if (!adminCreds) {
      throw new Error('Admin session expired. Sign in again before deleting puzzles.');
    }
    let handledViaRpc = false;
    if (!isRpcMarkedUnavailable('admin_delete_puzzle')) {
      const rpcRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('admin_delete_puzzle', {
              p_email: adminCreds.email,
              p_password: adminCreds.password,
              p_id: pid,
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase admin_delete_puzzle RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_puzzle');
      } else {
        throw new Error(formatSupabaseRpcError(rpcRes.error, 'deleting puzzle'));
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('puzzles').delete().eq('id', pid),
        networkMonitor.getAdaptiveRpcTimeoutMs(8000),
        'Supabase delete puzzle'
      );
      if (error) throw new Error(formatSupabaseRpcError(error, 'deleting puzzle'));
      await bumpSupabaseCatalogVersion(overrides.catalogVersion + 1);
    }
  }

  delete overrides.puzzlesUpsert[String(pid)];
  if (!hasSupabaseBackend() && !overrides.puzzlesDelete.includes(pid)) {
    overrides.puzzlesDelete.push(pid);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCatalogCacheIdb();
}

export async function adminSyncAllCatalogToSupabase(
  teams: TeamEntry[],
  memes: MemeEntry[],
  puzzles: Puzzle[]
): Promise<{ teams: number; memes: number; puzzles: number }> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase anon key (VITE_SUPABASE_ANON_KEY) is not configured yet.');
  }
  if (!isBrowserOnline()) {
    throw new Error('Internet connection required to push catalog to Supabase.');
  }

  const adminCreds = getStoredAdminCredentials();
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again before pushing catalog to Supabase.');
  }

  let syncedTeams = 0;
  let syncedMemes = 0;
  let syncedPuzzles = 0;

  // Prefer authenticated SECURITY DEFINER RPCs when installed
  if (!isRpcMarkedUnavailable('admin_upsert_teams')) {
    syncedTeams = await adminUpsertTeams(teams, adminCreds.password);
    syncedMemes = await adminUpsertMemes(memes, adminCreds.password);
    syncedPuzzles = await adminUpsertPuzzles(puzzles, adminCreds.password);
    await invalidateCatalogCacheIdb();
    return { teams: syncedTeams, memes: syncedMemes, puzzles: syncedPuzzles };
  }

  for (let i = 0; i < teams.length; i += 200) {
    const chunk = teams.slice(i, i + 200).map(toSupabaseTeamRow);
    const { error } = await withPromiseTimeout(
      client.from('teams').upsert(chunk, { onConflict: 'tid' }),
      12000,
      'Supabase push teams'
    );
    if (error) throw new Error(error.message);
    syncedTeams += chunk.length;
  }

  if (memes.length > 0) {
    const { error } = await withPromiseTimeout(
      client.from('memes').upsert(memes.map(toSupabaseMemeRow), { onConflict: 'memeid' }),
      10000,
      'Supabase push memes'
    );
    if (error) throw new Error(error.message);
    syncedMemes = memes.length;
  }

  for (let i = 0; i < puzzles.length; i += 100) {
    const chunk = puzzles.slice(i, i + 100).map(toSupabasePuzzleRow);
    const { error } = await withPromiseTimeout(
      client.from('puzzles').upsert(chunk, { onConflict: 'id' }),
      12000,
      'Supabase push puzzles'
    );
    if (error) throw new Error(error.message);
    syncedPuzzles += chunk.length;
  }

  const localMeta = getLocalGameMeta();
  await bumpSupabaseCatalogVersion(localMeta.catalogVersion + 1);
  await invalidateCatalogCacheIdb();
  return { teams: syncedTeams, memes: syncedMemes, puzzles: syncedPuzzles };
}

// ==========================================
// ADMIN ACCOUNT & DIRECT PASSWORD MANAGEMENT
// ==========================================
export interface AdminAccountRecord {
  email: string;
  updatedAt?: string | null;
  hasHash?: boolean;
}

export async function adminListAdmins(adminKey?: string): Promise<AdminAccountRecord[]> {
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to manage admin accounts.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }
  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_list_admins', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(8000),
    'Supabase admin_list_admins RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable admin account management.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'loading admin accounts'));
  }
  const rows = Array.isArray(rpcRes.data) ? rpcRes.data : [];
  return rows
    .map((item) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        email: normalizeEmail(String(obj.email || '')),
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
        hasHash: Boolean(obj.hasHash),
      };
    })
    .filter((row) => Boolean(row.email));
}

export async function adminUpsertAdmin(
  targetEmail: string,
  targetPassword: string,
  adminKey?: string
): Promise<{ email: string; created: boolean; updatedSelf: boolean }> {
  const cleanTargetEmail = normalizeEmail(targetEmail);
  const cleanTargetPass = String(targetPassword || '').trim();
  if (!cleanTargetEmail || !isValidEmail(cleanTargetEmail)) {
    throw new Error('Enter a valid admin email address.');
  }
  if (cleanTargetPass.length < 6 || cleanTargetPass.length > 128) {
    throw new Error('Admin password must be between 6 and 128 characters.');
  }

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to save admin accounts.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_upsert_admin', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_target_email: cleanTargetEmail,
          p_target_password: cleanTargetPass,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_upsert_admin RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable admin creation.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'saving admin account'));
  }

  const updatedSelf = cleanTargetEmail === normalizeEmail(adminCreds.email);
  if (updatedSelf) {
    clearPersistedAdminSession();
    let refreshedToken: string | undefined;
    if (!isRpcMarkedUnavailable('create_admin_session')) {
      try {
        const tokRes = await withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('create_admin_session', {
                p_email: cleanTargetEmail,
                p_password: cleanTargetPass,
              })
              .abortSignal(signal),
          networkMonitor.getAdaptiveRpcTimeoutMs(10000),
          'Supabase create_admin_session RPC'
        );
        if (tokRes.error && isRpcMissingError(tokRes.error)) {
          markRpcUnavailable('create_admin_session');
        } else if (
          tokRes.data &&
          typeof tokRes.data === 'object' &&
          (tokRes.data as { ok?: boolean; token?: string }).ok &&
          typeof (tokRes.data as { token?: string }).token === 'string'
        ) {
          refreshedToken = (tokRes.data as { token: string }).token;
        }
      } catch {
        // Fallback to raw password credentials in memory for current tab
      }
    }
    activeAdminCredentials = {
      email: cleanTargetEmail,
      password: refreshedToken ? '' : cleanTargetPass,
      sessionToken: refreshedToken,
    };
    if (refreshedToken) {
      persistAdminSession(cleanTargetEmail, refreshedToken);
    }
  }
  const payload = (rpcRes.data && typeof rpcRes.data === 'object'
    ? rpcRes.data
    : {}) as Record<string, unknown>;
  return {
    email: cleanTargetEmail,
    created: Boolean(payload.created),
    updatedSelf,
  };
}

export async function adminDeleteAdmin(
  targetEmail: string,
  adminKey?: string
): Promise<void> {
  const cleanTargetEmail = normalizeEmail(targetEmail);
  if (!cleanTargetEmail || !isValidEmail(cleanTargetEmail)) {
    throw new Error('Enter a valid admin email address.');
  }

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to delete admin accounts.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_delete_admin', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_target_email: cleanTargetEmail,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(8000),
    'Supabase admin_delete_admin RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable admin deletion.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'deleting admin account'));
  }
}



export async function adminSetTeamSecurityKey(
  tid: string,
  newSecurityKey: string,
  adminKey?: string
): Promise<{ tid: string; team: string }> {
  const cleanTid = sanitizeCatalogId(tid.toUpperCase(), 32);
  const cleanKey = String(newSecurityKey || '').trim();
  if (!cleanTid) {
    throw new Error('Team ID is required.');
  }
  if (cleanKey.length < 4 || cleanKey.length > 50) {
    throw new Error('Team security key must be between 4 and 50 characters.');
  }
  if (cleanKey.toUpperCase() === '[HASHED]') {
    throw new Error('Choose a valid security key.');
  }

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to update a team security key.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_set_team_password', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_tid: cleanTid,
          p_new_security_key: cleanKey,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_set_team_password RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable team password reset.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'updating team security key'));
  }

  const overrides = readLocalOverrides();
  if (overrides.teamsUpsert[cleanTid]) {
    overrides.teamsUpsert[cleanTid] = {
      ...overrides.teamsUpsert[cleanTid],
      securityKey: '[HASHED]',
    };
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  await invalidateCachedTeamAuth({ tid: cleanTid });
  await invalidateCatalogCacheIdb();

  const payload = (rpcRes.data && typeof rpcRes.data === 'object'
    ? rpcRes.data
    : {}) as Record<string, unknown>;
  return {
    tid: cleanTid,
    team: String(payload.team || cleanTid),
  };
}

export interface TabSwitchLimitsConfig {
  mode: 'overall' | 'level';
  overall: number;
  l1: number;
  l2: number;
  l3: number;
}

export const DEFAULT_TAB_SWITCH_LIMITS: TabSwitchLimitsConfig = {
  mode: 'overall',
  overall: 0,
  l1: 0,
  l2: 0,
  l3: 0,
};

const LOCAL_TAB_LIMITS_STORAGE_KEY = 'pykachu_tab_switch_limits_v1';

function clampTabLimit(val: unknown): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(99, n);
}

export function normalizeTabSwitchLimits(
  raw: unknown,
  fallbackOverall = 0
): TabSwitchLimitsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!obj) {
    return {
      mode: 'overall',
      overall: clampTabLimit(fallbackOverall),
      l1: 0,
      l2: 0,
      l3: 0,
    };
  }
  return {
    mode: String(obj.mode || '').toLowerCase() === 'level' ? 'level' : 'overall',
    overall: clampTabLimit(obj.overall ?? fallbackOverall),
    l1: clampTabLimit(obj.l1 ?? 0),
    l2: clampTabLimit(obj.l2 ?? 0),
    l3: clampTabLimit(obj.l3 ?? 0),
  };
}

export function readLocalTabSwitchLimits(): TabSwitchLimitsConfig {
  try {
    const raw = window.localStorage.getItem(LOCAL_TAB_LIMITS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TAB_SWITCH_LIMITS };
    return normalizeTabSwitchLimits(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TAB_SWITCH_LIMITS };
  }
}

export function writeLocalTabSwitchLimits(limits: TabSwitchLimitsConfig): void {
  try {
    window.localStorage.setItem(
      LOCAL_TAB_LIMITS_STORAGE_KEY,
      JSON.stringify(normalizeTabSwitchLimits(limits))
    );
  } catch {
    // ignore storage errors
  }
}

export function extractMissionLevelNumber(
  puzzleLevel?: number | null,
  missionCode?: string | null
): number {
  const numeric = Math.floor(Number(puzzleLevel || 0));
  if (numeric >= 1 && numeric <= 3) return numeric;
  const code = String(missionCode || '').trim().toUpperCase();
  if (code.startsWith('L1')) return 1;
  if (code.startsWith('L2')) return 2;
  if (code.startsWith('L3')) return 3;
  return 0;
}

/**
 * Returns the active tab-switch auto-block limit.
 * 0 = penalty only (NEVER auto-block on any count).
 */
export function resolveTabSwitchLimitForLevel(
  limits: TabSwitchLimitsConfig,
  puzzleLevel?: number | null,
  missionCode?: string | null
): number {
  const clean = normalizeTabSwitchLimits(limits);
  if (clean.mode === 'overall') return clean.overall;
  const lvl = extractMissionLevelNumber(puzzleLevel, missionCode);
  if (lvl === 1) return clean.l1;
  if (lvl === 2) return clean.l2;
  if (lvl === 3) return clean.l3;
  return clean.overall;
}

export const DEFAULT_GLOBAL_TIMER_CONFIG: GlobalTimerConfig = {
  enabled: false,
  durationSeconds: 0,
  updatedAt: null,
};

const GLOBAL_TIMER_CHANNEL_NAME = 'pykachu_global_timer_v1';

export function normalizeGlobalTimerConfig(raw: unknown): GlobalTimerConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!obj) return { ...DEFAULT_GLOBAL_TIMER_CONFIG };
  const rawSec = Math.floor(Number(obj.durationSeconds ?? 0));
  const durationSeconds = Number.isFinite(rawSec)
    ? Math.max(0, Math.min(86_400, rawSec))
    : 0;
  const enabled = Boolean(obj.enabled);
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : null;
  const rawSession = Number(obj.session);
  const session =
    obj.session !== undefined && obj.session !== null && Number.isFinite(rawSession)
      ? Math.max(0, Math.floor(rawSession))
      : undefined;
  const rawUpdatedAtMs = Number(obj.updatedAtMs);
  const updatedAtMs =
    obj.updatedAtMs !== undefined &&
    obj.updatedAtMs !== null &&
    Number.isFinite(rawUpdatedAtMs) &&
    rawUpdatedAtMs > 0
      ? Math.floor(rawUpdatedAtMs)
      : undefined;
  return {
    enabled,
    durationSeconds,
    ...(session !== undefined ? { session } : {}),
    ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
    updatedAt,
  };
}

export function readLocalGlobalTimerConfig(): GlobalTimerConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.globalTimerConfig);
    if (!raw) return { ...DEFAULT_GLOBAL_TIMER_CONFIG };
    return normalizeGlobalTimerConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_GLOBAL_TIMER_CONFIG };
  }
}

export function writeLocalGlobalTimerConfig(
  cfg: GlobalTimerConfig,
  broadcast = false
): GlobalTimerConfig {
  const clean = normalizeGlobalTimerConfig(cfg);
  try {
    window.localStorage.setItem(STORAGE_KEYS.globalTimerConfig, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  if (broadcast && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(GLOBAL_TIMER_CHANNEL_NAME);
      ch.postMessage(clean);
      ch.close();
    } catch {
      // ignore broadcast errors
    }
  }
  return clean;
}

const TEAM_TIMER_CHANNEL_NAME = 'pykachu_team_timer_v1';
const localGlobalTimerListeners = new Set<(cfg: GlobalTimerConfig) => void>();
const localTeamTimerOffsetListeners = new Set<
  (detail: { tid: string; epoch: number; offsetSeconds: number }) => void
>();

function emitLocalGlobalTimerConfigUpdate(cfg: GlobalTimerConfig): void {
  localGlobalTimerListeners.forEach((cb) => {
    try {
      cb(cfg);
    } catch {
      // ignore listener errors
    }
  });
}

function emitLocalTeamTimerOffsetUpdate(tid: string, epoch: number, offsetSeconds: number): void {
  localTeamTimerOffsetListeners.forEach((cb) => {
    try {
      cb({ tid, epoch, offsetSeconds });
    } catch {
      // ignore listener errors
    }
  });
}

export function clampTeamTimerOffsetSeconds(raw: unknown): number {
  const num = Math.trunc(Number(raw || 0));
  if (!Number.isFinite(num)) return 0;
  return Math.max(-86_400, Math.min(86_400, num));
}

export function computeGlobalTimerUnclampedRemainingMs(
  cfg: GlobalTimerConfig,
  startedAtMs: number | null,
  nowMs: number,
  teamOffsetSeconds = 0
): number | null {
  if (!cfg.enabled) return null;
  const baseSec = Math.max(0, Math.floor(Number(cfg.durationSeconds) || 0));
  const offsetSec = Number.isFinite(Number(teamOffsetSeconds))
    ? Math.trunc(Number(teamOffsetSeconds))
    : 0;
  const totalMs = Math.max(0, baseSec + offsetSec) * 1000;
  if (startedAtMs === null || !Number.isFinite(startedAtMs) || startedAtMs <= 0) {
    return totalMs;
  }
  const elapsedMs = Math.max(0, nowMs - startedAtMs);
  return totalMs - elapsedMs;
}

export function computeGlobalTimerRemainingMs(
  cfg: GlobalTimerConfig,
  startedAtMs: number | null,
  nowMs: number,
  teamOffsetSeconds = 0
): number | null {
  const unclamped = computeGlobalTimerUnclampedRemainingMs(
    cfg,
    startedAtMs,
    nowMs,
    teamOffsetSeconds
  );
  return unclamped === null ? null : Math.max(0, unclamped);
}

type StoredTeamTimerStartEntry = { s: number; t: number };

function parseStoredTeamTimerStartEntry(rawVal: unknown): StoredTeamTimerStartEntry | null {
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) && rawVal > 0 ? { s: 0, t: Math.floor(rawVal) } : null;
  }
  if (rawVal && typeof rawVal === 'object') {
    const obj = rawVal as { s?: unknown; t?: unknown };
    const t = Math.floor(Number(obj.t ?? 0));
    const s = Math.max(0, Math.floor(Number(obj.s ?? 0) || 0));
    if (Number.isFinite(t) && t > 0) {
      return { s, t };
    }
  }
  return null;
}

export function readLocalTeamTimerStart(
  tid: string,
  epoch: number,
  expectedSession?: number
): number | null {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  if (!cleanTid) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamStart);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, unknown>;
    const entry = parseStoredTeamTimerStartEntry(map[`${cleanTid}:${cleanEpoch}`]);
    if (!entry) return null;
    if (
      expectedSession !== undefined &&
      Number.isFinite(expectedSession) &&
      expectedSession >= 2 &&
      entry.s < Math.floor(expectedSession)
    ) {
      return null;
    }
    return entry.t;
  } catch {
    return null;
  }
}

export function writeLocalTeamTimerStart(
  tid: string,
  epoch: number,
  startedAtMs: number,
  session?: number,
  forceReplace = false
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  const ts = Math.floor(Number(startedAtMs || 0));
  if (!cleanTid || !Number.isFinite(ts) || ts <= 0) return;
  const incomingSession =
    session !== undefined && Number.isFinite(session) ? Math.max(0, Math.floor(session)) : undefined;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamStart);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const next: Record<string, StoredTeamTimerStartEntry> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k.endsWith(`:${cleanEpoch}`)) {
        const parsedEntry = parseStoredTeamTimerStartEntry(v);
        if (parsedEntry) {
          next[k] = parsedEntry;
        }
      }
    }
    const key = `${cleanTid}:${cleanEpoch}`;
    const existing = next[key];
    if (!existing) {
      next[key] = { s: incomingSession ?? 0, t: ts };
    } else if (
      forceReplace ||
      (incomingSession !== undefined && incomingSession > existing.s)
    ) {
      next[key] = { s: Math.max(existing.s, incomingSession ?? 0), t: ts };
    } else {
      next[key] = {
        s: Math.max(existing.s, incomingSession ?? 0),
        t: Math.min(existing.t, ts),
      };
    }
    window.localStorage.setItem(STORAGE_KEYS.globalTimerTeamStart, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function clearLocalTeamTimerState(
  tid: string,
  epoch: number,
  nextSession?: number
): void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  if (!cleanTid) return;
  const key = `${cleanTid}:${cleanEpoch}`;
  try {
    const rawStarts = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamStart);
    if (rawStarts) {
      const parsed = JSON.parse(rawStarts) as Record<string, unknown>;
      if (key in parsed) {
        delete parsed[key];
        window.localStorage.setItem(STORAGE_KEYS.globalTimerTeamStart, JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  try {
    const rawOffsets = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamOffsets);
    if (rawOffsets) {
      const parsed = JSON.parse(rawOffsets) as Record<string, unknown>;
      if (key in parsed) {
        delete parsed[key];
        window.localStorage.setItem(STORAGE_KEYS.globalTimerTeamOffsets, JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  try {
    const rawState = window.localStorage.getItem(STORAGE_KEYS.gameState);
    if (rawState) {
      const parsed = JSON.parse(rawState) as Record<string, unknown>;
      if (String(parsed.currentTeamTid || '').trim().toUpperCase() === cleanTid) {
        delete parsed.globalTimerStartedAt;
        if (nextSession !== undefined && Number.isFinite(nextSession)) {
          parsed.globalTimerSession = Math.max(0, Math.floor(nextSession));
        }
        window.localStorage.setItem(STORAGE_KEYS.gameState, JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  if (String(activeSavedGameState.currentTeamTid || '').trim().toUpperCase() === cleanTid) {
    const updatedSessionState: Partial<SavedGameState> = {
      ...activeSavedGameState,
      globalTimerStartedAt: null,
      ...(nextSession !== undefined && Number.isFinite(nextSession)
        ? { globalTimerSession: Math.max(0, Math.floor(nextSession)) }
        : {}),
    };
    activeSavedGameState = updatedSessionState;
    void setSessionStateIdb('active_session', updatedSessionState).catch(() => {});
  }
  const existingDoc = activeProgressMap.get(cleanTid);
  if (existingDoc && existingDoc.epoch === cleanEpoch) {
    existingDoc.timerStartedAt = null;
    existingDoc.timerOffsetSeconds = 0;
    if (nextSession !== undefined && Number.isFinite(nextSession)) {
      existingDoc.timerSession = Math.max(0, Math.floor(nextSession));
    }
    if (existingDoc.gameplayState && typeof existingDoc.gameplayState === 'object') {
      delete existingDoc.gameplayState.globalTimerStartedAt;
      if (nextSession !== undefined && Number.isFinite(nextSession)) {
        existingDoc.gameplayState.globalTimerSession = Math.max(0, Math.floor(nextSession));
      }
    }
    void setSessionStateIdb(`progress:${cleanTid}`, existingDoc).catch(() => {});
  }
}

export function readLocalTeamTimerOffset(tid: string, epoch: number): number {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  if (!cleanTid) return 0;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamOffsets);
    if (!raw) return 0;
    const map = JSON.parse(raw) as Record<string, unknown>;
    return clampTeamTimerOffsetSeconds(map[`${cleanTid}:${cleanEpoch}`] ?? 0);
  } catch {
    return 0;
  }
}

export function writeLocalTeamTimerOffset(
  tid: string,
  epoch: number,
  offsetSeconds: number,
  broadcast = false
): number {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  const cleanOffset = clampTeamTimerOffsetSeconds(offsetSeconds);
  if (!cleanTid) return 0;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.globalTimerTeamOffsets);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const next: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Number.isFinite(Number(v))) {
        next[k] = clampTeamTimerOffsetSeconds(v);
      }
    }
    next[`${cleanTid}:${cleanEpoch}`] = cleanOffset;
    window.localStorage.setItem(STORAGE_KEYS.globalTimerTeamOffsets, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  if (broadcast && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(TEAM_TIMER_CHANNEL_NAME);
      ch.postMessage({
        tid: cleanTid,
        epoch: cleanEpoch,
        timerOffsetSeconds: cleanOffset,
      });
      ch.close();
    } catch {
      // ignore broadcast errors
    }
  }
  return cleanOffset;
}

export function subscribeTeamTimerOffsetUpdates(
  tid: string,
  epoch: number,
  onUpdate: (offsetSeconds: number) => void
): () => void {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch || 1)));
  if (!cleanTid) return () => {};
  const cleanups: Array<() => void> = [];

  const localListener = (detail: { tid: string; epoch: number; offsetSeconds: number }) => {
    if (detail.tid === cleanTid && detail.epoch === cleanEpoch) {
      onUpdate(detail.offsetSeconds);
    }
  };
  localTeamTimerOffsetListeners.add(localListener);
  cleanups.push(() => localTeamTimerOffsetListeners.delete(localListener));

  if (typeof window !== 'undefined') {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEYS.globalTimerTeamOffsets) {
        onUpdate(readLocalTeamTimerOffset(cleanTid, cleanEpoch));
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(TEAM_TIMER_CHANNEL_NAME);
        ch.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as {
            tid?: string;
            epoch?: number;
            timerOffsetSeconds?: number;
          } | null;
          if (
            msg &&
            typeof msg === 'object' &&
            String(msg.tid || '').trim().toUpperCase() === cleanTid &&
            Math.max(1, Math.floor(Number(msg.epoch || cleanEpoch))) === cleanEpoch &&
            msg.timerOffsetSeconds !== undefined
          ) {
            const cleanOffset = writeLocalTeamTimerOffset(
              cleanTid,
              cleanEpoch,
              msg.timerOffsetSeconds,
              false
            );
            onUpdate(cleanOffset);
          }
        };
        cleanups.push(() => ch.close());
      } catch {
        // ignore BroadcastChannel failures
      }
    }
  }

  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
  };
}

export function subscribeAllTeamTimerOffsetUpdates(
  onUpdate: (detail: { tid: string; epoch: number; offsetSeconds: number }) => void
): () => void {
  const cleanups: Array<() => void> = [];
  if (typeof window !== 'undefined') {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEYS.globalTimerTeamOffsets && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) {
            const idx = k.lastIndexOf(':');
            if (idx <= 0) continue;
            const tid = k.slice(0, idx).trim().toUpperCase();
            const epoch = Math.max(1, Math.floor(Number(k.slice(idx + 1) || 1)));
            if (tid && Number.isFinite(Number(v))) {
              onUpdate({
                tid,
                epoch,
                offsetSeconds: clampTeamTimerOffsetSeconds(v),
              });
            }
          }
        } catch {
          // ignore malformed storage
        }
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(TEAM_TIMER_CHANNEL_NAME);
        ch.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as {
            tid?: string;
            epoch?: number;
            timerOffsetSeconds?: number;
          } | null;
          if (msg && typeof msg === 'object' && msg.tid && msg.timerOffsetSeconds !== undefined) {
            const cleanTid = String(msg.tid).trim().toUpperCase();
            const cleanEpoch = Math.max(1, Math.floor(Number(msg.epoch || 1)));
            const offsetSeconds = writeLocalTeamTimerOffset(
              cleanTid,
              cleanEpoch,
              msg.timerOffsetSeconds,
              false
            );
            onUpdate({ tid: cleanTid, epoch: cleanEpoch, offsetSeconds });
          }
        };
        cleanups.push(() => ch.close());
      } catch {
        // ignore BroadcastChannel failures
      }
    }
  }
  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
  };
}

type GameMetaRealtimeState = {
  globalTimerListeners: Set<(cfg: GlobalTimerConfig) => void>;
  mapConfigListeners: Set<(cfg: MapConfig) => void>;
  channel: ReturnType<NonNullable<ReturnType<typeof getSupabaseClient>>['channel']> | null;
  client: ReturnType<typeof getSupabaseClient> | null;
};

const sharedGameMetaRealtime: GameMetaRealtimeState = {
  globalTimerListeners: new Set(),
  mapConfigListeners: new Set(),
  channel: null,
  client: null,
};

function syncSharedGameMetaRealtimeChannel(): void {
  const totalListeners =
    sharedGameMetaRealtime.globalTimerListeners.size +
    sharedGameMetaRealtime.mapConfigListeners.size;

  if (totalListeners <= 0) {
    if (sharedGameMetaRealtime.channel && sharedGameMetaRealtime.client) {
      try {
        void sharedGameMetaRealtime.client.removeChannel(sharedGameMetaRealtime.channel);
      } catch {
        // ignore channel cleanup errors
      }
    }
    sharedGameMetaRealtime.channel = null;
    sharedGameMetaRealtime.client = null;
    return;
  }

  if (sharedGameMetaRealtime.channel) return;
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) return;

  sharedGameMetaRealtime.client = client;
  sharedGameMetaRealtime.channel = client
    .channel('game-meta-shared-v1')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'game_meta', filter: 'id=eq.1' },
      (payload: { new?: Record<string, unknown> | null }) => {
        const row = payload?.new;
        if (!row) return;
        if (row.global_timer !== undefined) {
          const nextTimer = writeLocalGlobalTimerConfig(
            row.global_timer as GlobalTimerConfig,
            false
          );
          sharedGameMetaRealtime.globalTimerListeners.forEach((cb) => {
            try {
              cb(nextTimer);
            } catch {
              // ignore listener errors
            }
          });
        }
        if (row.map_config !== undefined) {
          const nextMap = writeLocalMapConfig(normalizeMapConfig(row.map_config), false);
          sharedGameMetaRealtime.mapConfigListeners.forEach((cb) => {
            try {
              cb(nextMap);
            } catch {
              // ignore listener errors
            }
          });
        }
      }
    )
    .subscribe();
}

export function subscribeGlobalTimerUpdates(
  onUpdate: (cfg: GlobalTimerConfig) => void,
  options?: { enableRealtime?: boolean }
): () => void {
  const cleanups: Array<() => void> = [];

  localGlobalTimerListeners.add(onUpdate);
  cleanups.push(() => localGlobalTimerListeners.delete(onUpdate));

  if (typeof window !== 'undefined') {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEYS.globalTimerConfig) {
        onUpdate(readLocalGlobalTimerConfig());
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(GLOBAL_TIMER_CHANNEL_NAME);
        ch.onmessage = (ev: MessageEvent) => {
          if (ev.data && typeof ev.data === 'object') {
            const next = writeLocalGlobalTimerConfig(ev.data as GlobalTimerConfig, false);
            onUpdate(next);
          }
        };
        cleanups.push(() => ch.close());
      } catch {
        // ignore BroadcastChannel failures
      }
    }
  }

  // Only Admin consoles subscribe to Supabase Realtime to stay well under the 200-connection ceiling;
  // player tabs sync globalTimer via login, tab return, server piggyback, and periodic fetchTeamBlockStatus polling.
  if (options?.enableRealtime) {
    sharedGameMetaRealtime.globalTimerListeners.add(onUpdate);
    syncSharedGameMetaRealtimeChannel();
    cleanups.push(() => {
      sharedGameMetaRealtime.globalTimerListeners.delete(onUpdate);
      syncSharedGameMetaRealtimeChannel();
    });
  }

  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
  };
}

const MAP_CONFIG_CHANNEL_NAME = 'pykachu_map_config_v1';
const EPOCH_RESET_CHANNEL_NAME = 'pykachu_epoch_reset_v1';

export { DEFAULT_MAP_CONFIG, normalizeMapConfig };

export function broadcastEpochReset(nextEpoch: number, clearCatalog = false): void {
  const cleanEpoch = Math.max(1, Math.floor(Number(nextEpoch || 1)));
  if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(EPOCH_RESET_CHANNEL_NAME);
      ch.postMessage({ epoch: cleanEpoch, clearCatalog: Boolean(clearCatalog) });
      ch.close();
    } catch {
      // ignore broadcast errors
    }
  }
}

export function subscribeEpochReset(
  onReset: (payload: { epoch: number; clearCatalog: boolean }) => void
): () => void {
  const cleanups: Array<() => void> = [];

  if (typeof window !== 'undefined') {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEYS.gameEpoch && ev.newValue) {
        const parsed = Math.floor(Number(ev.newValue));
        if (Number.isFinite(parsed) && parsed >= 1) {
          onReset({ epoch: parsed, clearCatalog: false });
        }
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(EPOCH_RESET_CHANNEL_NAME);
        ch.onmessage = (ev: MessageEvent) => {
          const data = ev.data as { epoch?: number; clearCatalog?: boolean } | null;
          const parsed = Math.floor(Number(data?.epoch || 0));
          if (Number.isFinite(parsed) && parsed >= 1) {
            onReset({ epoch: parsed, clearCatalog: Boolean(data?.clearCatalog) });
          }
        };
        cleanups.push(() => ch.close());
      } catch {
        // ignore BroadcastChannel failures
      }
    }
  }

  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
  };
}

export function readLocalMapConfig(): MapConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.mapConfig);
    if (!raw) return { ...DEFAULT_MAP_CONFIG };
    return normalizeMapConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MAP_CONFIG };
  }
}

export function writeLocalMapConfig(cfg: MapConfig, broadcast = false): MapConfig {
  const clean = normalizeMapConfig(cfg);
  try {
    window.localStorage.setItem(STORAGE_KEYS.mapConfig, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  if (broadcast && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(MAP_CONFIG_CHANNEL_NAME);
      ch.postMessage(clean);
      ch.close();
    } catch {
      // ignore broadcast errors
    }
  }
  return clean;
}

export function subscribeMapConfigUpdates(
  onUpdate: (cfg: MapConfig) => void,
  options?: { enableRealtime?: boolean }
): () => void {
  const cleanups: Array<() => void> = [];

  if (typeof window !== 'undefined') {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEYS.mapConfig) {
        onUpdate(readLocalMapConfig());
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(MAP_CONFIG_CHANNEL_NAME);
        ch.onmessage = (ev: MessageEvent) => {
          if (ev.data && typeof ev.data === 'object') {
            const next = writeLocalMapConfig(ev.data as MapConfig, false);
            onUpdate(next);
          }
        };
        cleanups.push(() => ch.close());
      } catch {
        // ignore BroadcastChannel failures
      }
    }
  }

  if (options?.enableRealtime) {
    sharedGameMetaRealtime.mapConfigListeners.add(onUpdate);
    syncSharedGameMetaRealtimeChannel();
    cleanups.push(() => {
      sharedGameMetaRealtime.mapConfigListeners.delete(onUpdate);
      syncSharedGameMetaRealtimeChannel();
    });
  }

  return () => {
    cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
  };
}

export async function startTeamTimerInDb(params: {
  tid: string;
  sessionId?: string;
  startedAtMs?: number;
  epoch?: number;
  timerSession?: number;
}): Promise<{
  ok: boolean;
  globalTimer?: GlobalTimerConfig;
  timerStartedAt: number | null;
  timerOffsetSeconds: number;
  timerSession?: number;
  serverNowMs: number | null;
  epoch?: number;
}> {
  const cleanTid = sanitizeCatalogId(String(params.tid || '').toUpperCase(), 32);
  const localEpoch = Math.max(
    1,
    Math.floor(Number(params.epoch || localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1))
  );
  const candidateStart = Math.max(0, Math.floor(Number(params.startedAtMs || Date.now())));
  if (!cleanTid) {
    return { ok: false, timerStartedAt: null, timerOffsetSeconds: 0, serverNowMs: null };
  }
  if (candidateStart > 0) {
    writeLocalTeamTimerStart(cleanTid, localEpoch, candidateStart, params.timerSession);
  }
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client || unavailableRpcs.has('start_team_timer')) {
    return {
      ok: false,
      timerStartedAt: readLocalTeamTimerStart(cleanTid, localEpoch, params.timerSession),
      timerOffsetSeconds: readLocalTeamTimerOffset(cleanTid, localEpoch),
      timerSession: params.timerSession,
      serverNowMs: null,
      epoch: localEpoch,
    };
  }
  const cleanSid = String(params.sessionId || activeTeamSessionIds.get(cleanTid) || '').trim();
  const sessionToken = activeTeamSessionTokens.get(cleanTid) || '';
  if (!cleanSid || !sessionToken) {
    return {
      ok: false,
      timerStartedAt: readLocalTeamTimerStart(cleanTid, localEpoch, params.timerSession),
      timerOffsetSeconds: readLocalTeamTimerOffset(cleanTid, localEpoch),
      timerSession: params.timerSession,
      serverNowMs: null,
      epoch: localEpoch,
    };
  }
  try {
    const rpcRes = await requestScheduler.schedule(RequestPriority.CRITICAL, () =>
      withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('start_team_timer', {
              p_tid: cleanTid,
              p_session_id: cleanSid,
              p_session_token: sessionToken,
              p_started_at_ms: candidateStart,
            })
            .abortSignal(signal),
        networkMonitor.getAdaptiveRpcTimeoutMs(6000),
        'Supabase start_team_timer RPC'
      )
    );
    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('start_team_timer');
      } else if (/unauthorized team session/i.test(String(rpcRes.error.message || ''))) {
        emitTeamSessionRevoked(cleanTid);
      }
      return {
        ok: false,
        timerStartedAt: readLocalTeamTimerStart(cleanTid, localEpoch, params.timerSession),
        timerOffsetSeconds: readLocalTeamTimerOffset(cleanTid, localEpoch),
        timerSession: params.timerSession,
        serverNowMs: null,
        epoch: localEpoch,
      };
    }
    const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
      ok?: boolean;
      epoch?: number;
      globalTimer?: unknown;
      timerStartedAt?: number | null;
      timerOffsetSeconds?: number;
      timerSession?: number;
      serverNowMs?: number;
    };
    const resolvedEpoch = Math.max(1, Math.floor(Number(payload.epoch || localEpoch)));
    const resolvedGlobalTimer =
      payload.globalTimer !== undefined
        ? writeLocalGlobalTimerConfig(payload.globalTimer as GlobalTimerConfig, false)
        : undefined;
    if (resolvedGlobalTimer) {
      emitLocalGlobalTimerConfigUpdate(resolvedGlobalTimer);
    }
    const rawSession = Number(payload.timerSession ?? resolvedGlobalTimer?.session ?? params.timerSession ?? 0);
    const resolvedTimerSession =
      Number.isFinite(rawSession) && rawSession >= 0 ? Math.floor(rawSession) : undefined;
    const rawStart = Number(payload.timerStartedAt ?? 0);
    const timerStartedAt =
      Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart) : null;
    const timerOffsetSeconds = clampTeamTimerOffsetSeconds(payload.timerOffsetSeconds ?? 0);
    const rawNow = Number(payload.serverNowMs ?? 0);
    const serverNowMs = Number.isFinite(rawNow) && rawNow > 0 ? Math.floor(rawNow) : null;
    if (timerStartedAt !== null) {
      const serverReanchored = Boolean(
        resolvedGlobalTimer?.updatedAtMs && timerStartedAt >= resolvedGlobalTimer.updatedAtMs - 10_000
      );
      writeLocalTeamTimerStart(
        cleanTid,
        resolvedEpoch,
        timerStartedAt,
        resolvedTimerSession,
        Boolean((resolvedTimerSession && resolvedTimerSession >= 2) || serverReanchored)
      );
    } else if (resolvedTimerSession !== undefined && resolvedTimerSession >= 2) {
      clearLocalTeamTimerState(cleanTid, resolvedEpoch, resolvedTimerSession);
    }
    writeLocalTeamTimerOffset(cleanTid, resolvedEpoch, timerOffsetSeconds);
    return {
      ok: Boolean(payload.ok ?? true),
      globalTimer: resolvedGlobalTimer,
      timerStartedAt,
      timerOffsetSeconds,
      timerSession: resolvedTimerSession,
      serverNowMs,
      epoch: resolvedEpoch,
    };
  } catch {
    return {
      ok: false,
      timerStartedAt: readLocalTeamTimerStart(cleanTid, localEpoch, params.timerSession),
      timerOffsetSeconds: readLocalTeamTimerOffset(cleanTid, localEpoch),
      timerSession: params.timerSession,
      serverNowMs: null,
      epoch: localEpoch,
    };
  }
}

const blockStatusCoalescer = new SingleflightCoalescer();

export async function fetchTeamBlockStatus(
  tid = '',
  sessionId = ''
): Promise<{
  epoch: number;
  isBlocked: boolean;
  blockedReason: string;
  sessionRevoked: boolean;
  tabSwitchLimit: number;
  tabSwitchLimits: TabSwitchLimitsConfig;
  globalTimer: GlobalTimerConfig;
  mapConfig: MapConfig;
  tabSwitches: number;
  teamTimerStartedAt: number | null;
  teamTimerOffsetSeconds: number;
  teamTimerSession: number;
  serverNowMs: number | null;
  fromServer: boolean;
}> {
  const cleanTid = sanitizeCatalogId(String(tid || '').toUpperCase(), 32);
  const cleanSid = String(sessionId || activeTeamSessionIds.get(cleanTid) || '').trim();
  const coalesceKey = `${cleanTid}:${cleanSid}`;
  return blockStatusCoalescer.run(coalesceKey, async () => {
    const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
    const localLimits = readLocalTabSwitchLimits();
    const localTimer = readLocalGlobalTimerConfig();
    const localMapConfig = readLocalMapConfig();
    const localSession = Math.max(0, Math.floor(Number(localTimer.session || 0)));
    const localStart = cleanTid
      ? readLocalTeamTimerStart(cleanTid, localEpoch, localSession || undefined)
      : null;
    const localOffset = cleanTid ? readLocalTeamTimerOffset(cleanTid, localEpoch) : 0;
    const offlineFallback = {
      epoch: localEpoch,
      isBlocked: false,
      blockedReason: '',
      sessionRevoked: false,
      tabSwitchLimit: localLimits.overall,
      tabSwitchLimits: localLimits,
      globalTimer: localTimer,
      mapConfig: localMapConfig,
      tabSwitches: 0,
      teamTimerStartedAt: localStart,
      teamTimerOffsetSeconds: localOffset,
      teamTimerSession: localSession,
      serverNowMs: null,
      fromServer: false,
    };
    const client = isBrowserOnline() ? getSupabaseClient() : null;
    if (!client || !canAttemptSupabaseRequest().allowed) {
      return offlineFallback;
    }
    const startedAt = Date.now();
    try {
      const rpcRes = await requestScheduler.schedule(RequestPriority.BACKGROUND, () =>
        withPromiseTimeout(
          client.rpc('check_team_block_status', {
            p_tid: cleanTid,
            p_session_id: cleanSid,
          }),
          networkMonitor.getAdaptiveRpcTimeoutMs(5000),
          'check_team_block_status'
        )
      );
      if (rpcRes.error || !rpcRes.data || typeof rpcRes.data !== 'object') {
        if (rpcRes.error) {
          recordSupabaseCallFailure(
            Date.now() - startedAt,
            rpcRes.error.message,
            isTransientBackendError(rpcRes.error.message)
          );
        }
        return offlineFallback;
      }
      recordSupabaseCallSuccess(Date.now() - startedAt);
      const payload = rpcRes.data as {
        epoch?: number;
        isBlocked?: boolean;
        blockedReason?: string;
        sessionRevoked?: boolean;
        tabSwitchLimit?: number;
        tabSwitchLimits?: unknown;
        globalTimer?: unknown;
        mapConfig?: unknown;
        tabSwitches?: number;
        teamTimerStartedAt?: number | null;
        teamTimerOffsetSeconds?: number;
        teamTimerSession?: number;
        serverNowMs?: number;
      };
      const parsedEpoch = Number(payload.epoch ?? localEpoch);
      const serverEpoch = Number.isFinite(parsedEpoch) && parsedEpoch >= 1 ? Math.floor(parsedEpoch) : localEpoch;
      const isBlocked = Boolean(payload.isBlocked);
      const sessionRevoked = Boolean(payload.sessionRevoked);
      if ((isBlocked || sessionRevoked) && cleanTid) {
        await invalidateCachedTeamAuth({ tid: cleanTid }).catch(() => {});
      }
      const limits = normalizeTabSwitchLimits(
        payload.tabSwitchLimits,
        clampTabLimit(payload.tabSwitchLimit)
      );
      writeLocalTabSwitchLimits(limits);
      const globalTimer =
        payload.globalTimer !== undefined
          ? writeLocalGlobalTimerConfig(payload.globalTimer as GlobalTimerConfig, false)
          : localTimer;
      const mapConfig =
        payload.mapConfig !== undefined
          ? writeLocalMapConfig(normalizeMapConfig(payload.mapConfig), false)
          : localMapConfig;
      const rawTeamTimerSession = Number(
        payload.teamTimerSession ?? globalTimer.session ?? localSession
      );
      const teamTimerSession =
        Number.isFinite(rawTeamTimerSession) && rawTeamTimerSession >= 0
          ? Math.floor(rawTeamTimerSession)
          : 0;
      const rawTeamStart = Number(payload.teamTimerStartedAt ?? 0);
      const teamTimerStartedAt =
        Number.isFinite(rawTeamStart) && rawTeamStart > 0 ? Math.floor(rawTeamStart) : null;
      const teamTimerOffsetSeconds =
        payload.teamTimerOffsetSeconds !== undefined
          ? clampTeamTimerOffsetSeconds(payload.teamTimerOffsetSeconds)
          : localOffset;
      const rawServerNow = Number(payload.serverNowMs ?? 0);
      const serverNowMs =
        Number.isFinite(rawServerNow) && rawServerNow > 0 ? Math.floor(rawServerNow) : null;
      if (cleanTid && serverEpoch <= localEpoch) {
        if (teamTimerStartedAt !== null) {
          const serverReanchored = Boolean(
            globalTimer.updatedAtMs && teamTimerStartedAt >= globalTimer.updatedAtMs - 10_000
          );
          writeLocalTeamTimerStart(
            cleanTid,
            serverEpoch,
            teamTimerStartedAt,
            teamTimerSession || undefined,
            teamTimerSession >= 2 || serverReanchored
          );
        } else if (teamTimerSession >= 2) {
          clearLocalTeamTimerState(cleanTid, serverEpoch, teamTimerSession);
        }
        if (payload.teamTimerOffsetSeconds !== undefined) {
          writeLocalTeamTimerOffset(cleanTid, serverEpoch, teamTimerOffsetSeconds);
        }
      }
      return {
        epoch: serverEpoch,
        isBlocked,
        blockedReason: String(payload.blockedReason || '').trim(),
        sessionRevoked,
        tabSwitchLimit: limits.overall,
        tabSwitchLimits: limits,
        globalTimer,
        mapConfig,
        tabSwitches: Math.max(0, Math.floor(Number(payload.tabSwitches || 0))),
        teamTimerStartedAt,
        teamTimerOffsetSeconds,
        teamTimerSession,
        serverNowMs,
        fromServer: true,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err || '');
      recordSupabaseCallFailure(
        Date.now() - startedAt,
        errMsg,
        isTransientBackendError(errMsg)
      );
      return offlineFallback;
    }
  });
}

export async function reportTeamTabSwitchBlock(params: {
  tid: string;
  sessionId: string;
  tabSwitches: number;
  level?: number;
  reason?: string;
}): Promise<{ ok: boolean; blocked: boolean; tabSwitchLimit: number }> {
  const cleanTid = sanitizeCatalogId(String(params.tid || '').toUpperCase(), 32);
  const tabs = Math.max(0, Math.floor(Number(params.tabSwitches || 0)));
  const lvl = Math.max(0, Math.min(3, Math.floor(Number(params.level || 0))));
  if (!cleanTid) return { ok: false, blocked: false, tabSwitchLimit: 0 };
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) return { ok: false, blocked: false, tabSwitchLimit: 0 };
  const sessionToken = activeTeamSessionTokens.get(cleanTid) || '';
  try {
    const rpcRes = await withPromiseTimeout(
      client.rpc('report_team_tab_switch_block', {
        p_tid: cleanTid,
        p_session_id: String(params.sessionId || '').trim(),
        p_tab_switches: tabs,
        p_reason: String(params.reason || 'TAB_SWITCH_LIMIT').trim(),
        p_session_token: sessionToken,
        p_level: lvl,
      }),
      8000,
      'report_team_tab_switch_block'
    );
    if (rpcRes.error) {
      if (/unauthorized team session/i.test(String(rpcRes.error.message || ''))) {
        emitTeamSessionRevoked(cleanTid);
      }
      return { ok: false, blocked: false, tabSwitchLimit: 0 };
    }
    if (!rpcRes.data || typeof rpcRes.data !== 'object') {
      return { ok: false, blocked: false, tabSwitchLimit: 0 };
    }
    const payload = rpcRes.data as { ok?: boolean; blocked?: boolean; tabSwitchLimit?: number };
    if (payload.blocked) {
      await invalidateCachedTeamAuth({ tid: cleanTid }).catch(() => {});
      clearActiveTeamSession(cleanTid);
    }
    return {
      ok: Boolean(payload.ok),
      blocked: Boolean(payload.blocked),
      tabSwitchLimit: clampTabLimit(payload.tabSwitchLimit),
    };
  } catch {
    return { ok: false, blocked: false, tabSwitchLimit: 0 };
  }
}

export async function adminSetTeamBlocked(params: {
  tid: string;
  blocked: boolean;
  reason?: string;
  resetTabSwitches?: boolean;
  adminKey?: string;
}): Promise<{ tid: string; team: string; isBlocked: boolean; resetTabSwitches: boolean }> {
  const cleanTid = sanitizeCatalogId(String(params.tid || '').toUpperCase(), 32);
  if (!cleanTid) throw new Error('Team ID is required.');
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to block or unblock a team.');
  }
  const adminCreds = getStoredAdminCredentials(params.adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }
  const shouldReset = params.blocked ? false : params.resetTabSwitches !== false;

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_set_team_blocked', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_tid: cleanTid,
          p_blocked: Boolean(params.blocked),
          p_reason: String(params.reason || '').trim().slice(0, 200),
          p_reset_tab_switches: shouldReset,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_set_team_blocked RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable team block/unblock.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, params.blocked ? 'blocking team' : 'unblocking team'));
  }

  await invalidateCachedTeamAuth({ tid: cleanTid }).catch(() => {});
  await invalidateCatalogCacheIdb();

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    tid?: string;
    team?: string;
    isBlocked?: boolean;
    resetTabSwitches?: boolean;
  };
  return {
    tid: String(payload.tid || cleanTid).trim().toUpperCase(),
    team: String(payload.team || cleanTid).trim(),
    isBlocked: Boolean(payload.isBlocked ?? params.blocked),
    resetTabSwitches: Boolean(payload.resetTabSwitches ?? shouldReset),
  };
}

export async function adminUnblockAllTeams(
  adminKey?: string
): Promise<{ unblockedCount: number; unblockedTids: string[] }> {
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to unblock all teams.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_unblock_all_teams', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(12000),
    'Supabase admin_unblock_all_teams RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable Unblock All Teams.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'unblocking all teams'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    unblockedCount?: number;
    unblockedTids?: unknown;
  };
  const unblockedTids = Array.isArray(payload.unblockedTids)
    ? payload.unblockedTids.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const unblockedCount = Math.max(
    unblockedTids.length,
    Math.floor(Number(payload.unblockedCount || 0))
  );

  await Promise.all([
    ...unblockedTids.map((tid) => invalidateCachedTeamAuth({ tid }).catch(() => {})),
    invalidateCatalogCacheIdb().catch(() => {}),
  ]);

  return {
    unblockedCount,
    unblockedTids,
  };
}

export interface TeamDeviceLockRow {
  tid: string;
  team: string;
  email: string;
  emails: string[];
  isBlocked: boolean;
  deviceLocked: boolean;
  lockedDeviceTag: string;
  deviceLockedAt: string | null;
  multiDeviceAttempts: number;
  lastMultiDeviceAt: string | null;
}

export async function adminListDeviceLocks(adminKey?: string): Promise<TeamDeviceLockRow[]> {
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to inspect device locks.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_list_device_locks', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_list_device_locks RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable Device Locks.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'loading device locks'));
  }

  const rows = Array.isArray(rpcRes.data) ? (rpcRes.data as Record<string, unknown>[]) : [];
  return rows
    .map((row) => ({
      tid: String(row.tid || '').trim().toUpperCase(),
      team: String(row.team || '').trim(),
      email: String(row.email || '').trim().toLowerCase(),
      emails: Array.isArray(row.emails) ? row.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : [],
      isBlocked: Boolean(row.isBlocked),
      deviceLocked: Boolean(row.deviceLocked),
      lockedDeviceTag: String(row.lockedDeviceTag || '').trim().toUpperCase(),
      deviceLockedAt: row.deviceLockedAt ? String(row.deviceLockedAt) : null,
      multiDeviceAttempts: Math.max(0, Math.floor(Number(row.multiDeviceAttempts || 0))),
      lastMultiDeviceAt: row.lastMultiDeviceAt ? String(row.lastMultiDeviceAt) : null,
    }))
    .filter((row) => Boolean(row.tid));
}

export async function adminClearTeamDeviceLock(
  tid: string,
  adminKey?: string
): Promise<{ tid: string; team: string }> {
  const cleanTid = sanitizeCatalogId(String(tid || '').toUpperCase(), 32);
  if (!cleanTid) throw new Error('Team ID is required.');
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to clear a device lock.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_clear_team_device_lock', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_tid: cleanTid,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_clear_team_device_lock RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable Device Locks.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'clearing device lock'));
  }

  await invalidateCachedTeamAuth({ tid: cleanTid }).catch(() => {});

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    tid?: string;
    team?: string;
  };
  return {
    tid: String(payload.tid || cleanTid).trim().toUpperCase(),
    team: String(payload.team || cleanTid).trim(),
  };
}

export async function adminClearAllDeviceLocks(adminKey?: string): Promise<{ clearedCount: number }> {
  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to clear device locks.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_clear_all_device_locks', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_clear_all_device_locks RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      throw new Error('Run the latest supabase/schema.sql in Supabase SQL Editor to enable Device Locks.');
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'clearing all device locks'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    clearedCount?: number;
  };
  return {
    clearedCount: Math.max(0, Math.floor(Number(payload.clearedCount || 0))),
  };
}

export async function adminSetTabSwitchLimits(
  limits: TabSwitchLimitsConfig,
  adminKey?: string
): Promise<{ tabSwitchLimits: TabSwitchLimitsConfig; syncedToServer: boolean; warning?: string }> {
  const clean = normalizeTabSwitchLimits(limits);
  writeLocalTabSwitchLimits(clean);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    return {
      tabSwitchLimits: clean,
      syncedToServer: false,
      warning: 'Saved locally (offline). Re-save when online to sync to all devices.',
    };
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_set_tab_switch_limit', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_limit: clean.overall,
          p_limits: clean,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_set_tab_switch_limit RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error)) {
      return {
        tabSwitchLimits: clean,
        syncedToServer: false,
        warning: 'Saved on this device. Run updated supabase/schema.sql in Supabase SQL Editor to sync across all teams.',
      };
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'updating tab-switch limits'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    tabSwitchLimit?: number;
    tabSwitchLimits?: unknown;
  };
  const saved = normalizeTabSwitchLimits(payload.tabSwitchLimits ?? clean, payload.tabSwitchLimit ?? clean.overall);
  writeLocalTabSwitchLimits(saved);
  return {
    tabSwitchLimits: saved,
    syncedToServer: true,
  };
}

export async function adminSetGlobalTimer(
  params: { mode: 'set' | 'adjust' | 'reset' | 'disable'; minutes?: number },
  adminKey?: string
): Promise<{
  globalTimer: GlobalTimerConfig;
  revivedTeams?: number;
  syncedToServer: boolean;
  warning?: string;
}> {
  const mode = params.mode;
  const minutes = Math.max(-1440, Math.min(1440, Math.trunc(Number(params.minutes || 0))));
  const prev = readLocalGlobalTimerConfig();
  const prevSession = Math.max(0, Math.floor(Number(prev.session ?? (prev.enabled ? 1 : 0))));
  const nowMs = Date.now();
  let optimistic: GlobalTimerConfig;
  if (mode === 'disable') {
    optimistic = {
      enabled: false,
      durationSeconds: 0,
      session: prevSession,
      updatedAtMs: nowMs,
      updatedAt: new Date(nowMs).toISOString(),
    };
  } else if (mode === 'reset') {
    const prevDuration = Math.max(0, Math.floor(Number(prev.durationSeconds || 0)));
    const editedDuration = minutes > 0 ? Math.min(86_400, minutes * 60) : 0;
    const nextDuration = editedDuration > 0 ? editedDuration : prevDuration;
    const nextSession = Math.max(2, prevSession + 1);
    optimistic =
      nextDuration <= 0
        ? {
            enabled: false,
            durationSeconds: 0,
            session: nextSession,
            updatedAtMs: nowMs,
            updatedAt: new Date(nowMs).toISOString(),
          }
        : {
            enabled: true,
            durationSeconds: nextDuration,
            session: nextSession,
            updatedAtMs: nowMs,
            updatedAt: new Date(nowMs).toISOString(),
          };
  } else if (mode === 'adjust') {
    const nextDuration = Math.max(0, Math.min(86_400, prev.durationSeconds + minutes * 60));
    const turningOnFromOff = !prev.enabled && minutes > 0;
    optimistic =
      nextDuration <= 0
        ? {
            enabled: false,
            durationSeconds: 0,
            session: prevSession,
            updatedAtMs: nowMs,
            updatedAt: new Date(nowMs).toISOString(),
          }
        : {
            enabled: prev.enabled || minutes > 0,
            durationSeconds: nextDuration,
            session: turningOnFromOff ? Math.max(1, prevSession + 1) : Math.max(1, prevSession),
            updatedAtMs: nowMs,
            updatedAt: new Date(nowMs).toISOString(),
          };
  } else {
    optimistic =
      minutes <= 0
        ? {
            enabled: false,
            durationSeconds: 0,
            session: prevSession,
            updatedAtMs: nowMs,
            updatedAt: new Date(nowMs).toISOString(),
          }
        : prev.enabled
          ? {
              enabled: true,
              durationSeconds: Math.min(86_400, minutes * 60),
              session: Math.max(1, prevSession),
              updatedAtMs: nowMs,
              updatedAt: new Date(nowMs).toISOString(),
            }
          : {
              enabled: true,
              durationSeconds: Math.min(86_400, minutes * 60),
              session: prevSession >= 1 ? Math.max(2, prevSession + 1) : 1,
              updatedAtMs: nowMs,
              updatedAt: new Date(nowMs).toISOString(),
            };
  }

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    writeLocalGlobalTimerConfig(optimistic, true);
    return {
      globalTimer: optimistic,
      syncedToServer: false,
      warning: 'Saved locally (offline). Re-apply when online to sync to all devices.',
    };
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_set_global_timer', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_mode: mode,
          p_minutes: minutes,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_set_global_timer RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error) || isSupabaseSchemaError(rpcRes.error)) {
      writeLocalGlobalTimerConfig(optimistic, true);
      return {
        globalTimer: optimistic,
        syncedToServer: false,
        warning:
          'Saved on this device. Run updated supabase/schema.sql in Supabase SQL Editor to sync across all players.',
      };
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'updating global timer'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    globalTimer?: unknown;
    revivedTeams?: number;
  };
  const saved = writeLocalGlobalTimerConfig(
    payload.globalTimer ? normalizeGlobalTimerConfig(payload.globalTimer) : optimistic,
    true
  );
  return {
    globalTimer: saved,
    revivedTeams:
      typeof payload.revivedTeams === 'number' && Number.isFinite(payload.revivedTeams)
        ? Math.max(0, Math.floor(payload.revivedTeams))
        : 0,
    syncedToServer: true,
  };
}

export async function adminSetMapConfig(
  params: {
    enabled: boolean;
    totalFragments: number;
    partPuzzleIds?: number[][];
    fullMapPuzzleIds?: number[];
  },
  adminKey?: string
): Promise<{ mapConfig: MapConfig; syncedToServer: boolean; warning?: string }> {
  const cleanFragments = clampTotalMapFragments(params.totalFragments, DEFAULT_MAP_CONFIG.totalFragments);
  const existingLocal = readLocalMapConfig();
  const cleanParts = normalizePartPuzzleIds(
    params.partPuzzleIds ?? existingLocal.partPuzzleIds,
    cleanFragments
  );
  const cleanFull = parsePuzzleIdArrayInput(
    params.fullMapPuzzleIds ?? existingLocal.fullMapPuzzleIds
  );
  const optimistic: MapConfig = {
    enabled: Boolean(params.enabled),
    totalFragments: cleanFragments,
    partPuzzleIds: cleanParts,
    fullMapPuzzleIds: cleanFull,
    updatedAt: new Date().toISOString(),
  };

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    writeLocalMapConfig(optimistic, true);
    return {
      mapConfig: optimistic,
      syncedToServer: false,
      warning: 'Saved locally (offline). Re-apply when online to sync to all devices.',
    };
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  let rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_set_map_config', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_enabled: optimistic.enabled,
          p_total_fragments: optimistic.totalFragments,
          p_part_puzzle_ids: optimistic.partPuzzleIds,
          p_full_map_puzzle_ids: optimistic.fullMapPuzzleIds,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_set_map_config RPC'
  );
  if (rpcRes.error && (isRpcMissingError(rpcRes.error) || isSupabaseSchemaError(rpcRes.error))) {
    const legacyRes = await withAbortableRpcTimeout(
      (signal) =>
        client
          .rpc('admin_set_map_config', {
            p_email: adminCreds.email,
            p_password: adminCreds.password,
            p_enabled: optimistic.enabled,
            p_total_fragments: optimistic.totalFragments,
          })
          .abortSignal(signal),
      networkMonitor.getAdaptiveRpcTimeoutMs(10000),
      'Supabase admin_set_map_config legacy RPC'
    );
    if (!legacyRes.error) {
      writeLocalMapConfig(optimistic, true);
      return {
        mapConfig: optimistic,
        syncedToServer: false,
        warning:
          'Basic toggle synced, but per-part puzzle arrays need updated supabase/schema.sql in Supabase SQL Editor.',
      };
    }
    rpcRes = legacyRes;
  }
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error) || isSupabaseSchemaError(rpcRes.error)) {
      writeLocalMapConfig(optimistic, true);
      return {
        mapConfig: optimistic,
        syncedToServer: false,
        warning:
          'Saved on this device. Run updated supabase/schema.sql in Supabase SQL Editor to sync across all players.',
      };
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'updating map fragmentation settings'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    mapConfig?: unknown;
  };
  const saved = writeLocalMapConfig(
    payload.mapConfig ? normalizeMapConfig(payload.mapConfig) : optimistic,
    true
  );
  return {
    mapConfig: saved,
    syncedToServer: true,
  };
}

export async function adminAdjustTeamTimer(
  params: { tid: string; mode: 'adjust' | 'set' | 'reset' | 'restart'; minutes?: number },
  adminKey?: string
): Promise<{
  tid: string;
  team: string;
  epoch: number;
  timerStartedAt: number | null;
  timerOffsetSeconds: number;
  timerSession?: number;
  serverNowMs: number | null;
  syncedToServer: boolean;
}> {
  const cleanTid = sanitizeCatalogId(String(params.tid || '').toUpperCase(), 32);
  if (!cleanTid) throw new Error('Team ID is required.');
  const mode = params.mode;
  const minutes = Math.max(-1440, Math.min(1440, Math.trunc(Number(params.minutes || 0))));

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  if (!client) {
    throw new Error('You must be online with Supabase configured to adjust a team timer.');
  }
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (!adminCreds) {
    throw new Error('Admin session expired. Sign in again.');
  }

  const rpcRes = await withAbortableRpcTimeout(
    (signal) =>
      client
        .rpc('admin_adjust_team_timer', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_tid: cleanTid,
          p_mode: mode,
          p_minutes: minutes,
        })
        .abortSignal(signal),
    networkMonitor.getAdaptiveRpcTimeoutMs(10000),
    'Supabase admin_adjust_team_timer RPC'
  );
  if (rpcRes.error) {
    if (isRpcMissingError(rpcRes.error) || isSupabaseSchemaError(rpcRes.error)) {
      throw new Error(
        'Run the latest supabase/schema.sql in Supabase SQL Editor to enable per-team timer adjustments.'
      );
    }
    throw new Error(formatSupabaseRpcError(rpcRes.error, 'adjusting team timer'));
  }

  const payload = (rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {}) as {
    tid?: string;
    team?: string;
    epoch?: number;
    timerStartedAt?: number | null;
    timerOffsetSeconds?: number;
    timerSession?: number;
    serverNowMs?: number;
  };
  const resTid = String(payload.tid || cleanTid).trim().toUpperCase();
  const resEpoch = Math.max(
    1,
    Math.floor(Number(payload.epoch || localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1))
  );
  const rawStart = Number(payload.timerStartedAt ?? 0);
  const timerStartedAt =
    Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart) : null;
  const timerOffsetSeconds = clampTeamTimerOffsetSeconds(payload.timerOffsetSeconds ?? 0);
  const rawSess = Number(payload.timerSession ?? 0);
  const timerSession =
    Number.isFinite(rawSess) && rawSess >= 0 ? Math.floor(rawSess) : undefined;
  const rawNow = Number(payload.serverNowMs ?? 0);
  const serverNowMs = Number.isFinite(rawNow) && rawNow > 0 ? Math.floor(rawNow) : null;
  if (timerStartedAt !== null) {
    writeLocalTeamTimerStart(resTid, resEpoch, timerStartedAt, timerSession, true);
  } else if (mode === 'restart' || (timerSession !== undefined && timerSession >= 2)) {
    clearLocalTeamTimerState(resTid, resEpoch, timerSession);
  }
  writeLocalTeamTimerOffset(resTid, resEpoch, timerOffsetSeconds, true);
  return {
    tid: resTid,
    team: String(payload.team || resTid).trim(),
    epoch: resEpoch,
    timerStartedAt,
    timerOffsetSeconds,
    timerSession,
    serverNowMs,
    syncedToServer: true,
  };
}

// ==========================================
// LIGHTWEIGHT BASIC RESUME RESTORE API CLIENT
// ==========================================
export interface BasicTeamPenaltySummary {
  wrongAttempts: number;
  pointsLost: number;
  tabSwitches: number;
  hintCount: number;
  lastSolveRepeatPenaltyPoints: number;
  activePenalty: PersistedPenaltySnapshot | null;
}

export interface BasicTeamResumeState {
  tid: string;
  teamName: string;
  mission: string;
  language: string;
  score: number;
  solved: number[];
  unlocked: number[];
  queue: number[];
  hintsUsed: number[];
  penalty?: BasicTeamPenaltySummary;
  currentPuzzle: number;
  currentStep: string;
  starterRootId: number;
  starterKeyDigest: string;
  totalSolveSeconds: number;
  tabSwitches: number;
  stateVersion: number;
  globalTimerStartedAt?: number | null;
  teamTimerOffsetSeconds?: number;
  globalTimerSession?: number;
  collectedMapPuzzles?: number[];
  unlockedMapParts?: number[];
  mapCompleted?: boolean;
  serverNowMs?: number;
  updatedAt: string | null;
}

let restoreApiBypassUntil = 0;

function normalizePositiveIntArrayField(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const num = Math.floor(Number(item));
    if (Number.isFinite(num) && num >= 1 && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  }
  return out;
}

export function buildBasicResumeFromTeamState(
  tid: string,
  state: Record<string, unknown>
): BasicTeamResumeState {
  const solved = normalizePositiveIntArrayField(state.solved);
  const solvedSet = new Set(solved);
  const unlocked = normalizePositiveIntArrayField(state.unlocked);
  const hintsUsed = normalizePositiveIntArrayField(state.hintsUsed);
  const currentPuzzle = Math.max(0, Math.floor(Number(state.currentPuzzle || 0)));
  const tabSwitches = Math.max(0, Math.floor(Number(state.tabSwitches || 0)));

  const rpcQueue = normalizePositiveIntArrayField(state.queue).filter((id) => !solvedSet.has(id));
  const pendingUnlocked = unlocked.filter((id) => !solvedSet.has(id));
  const baseQueue = rpcQueue.length > 0 ? rpcQueue : pendingUnlocked;
  const queue =
    currentPuzzle >= 1 && !solvedSet.has(currentPuzzle) && baseQueue.includes(currentPuzzle)
      ? [currentPuzzle, ...baseQueue.filter((id) => id !== currentPuzzle)]
      : baseQueue;

  const rawGameplay =
    state.gameplayState && typeof state.gameplayState === 'object' && !Array.isArray(state.gameplayState)
      ? (state.gameplayState as Record<string, unknown>)
      : {};
  const rawPenaltyObj =
    state.penalty && typeof state.penalty === 'object' && !Array.isArray(state.penalty)
      ? (state.penalty as Record<string, unknown>)
      : {};
  const rawActive =
    rawPenaltyObj.activePenalty &&
    typeof rawPenaltyObj.activePenalty === 'object' &&
    !Array.isArray(rawPenaltyObj.activePenalty)
      ? (rawPenaltyObj.activePenalty as Record<string, unknown>)
      : rawGameplay.penalty &&
          typeof rawGameplay.penalty === 'object' &&
          !Array.isArray(rawGameplay.penalty)
        ? (rawGameplay.penalty as Record<string, unknown>)
        : null;

  let activePenalty: PersistedPenaltySnapshot | null = null;
  if (rawActive) {
    const updatedAtMs = Math.max(0, Math.floor(Number(rawActive.updatedAt || 0)));
    const rawRemaining = Math.max(0, Math.floor(Number(rawActive.remainingMs || 0)));
    const elapsedMs = updatedAtMs > 0 ? Math.max(0, Date.now() - updatedAtMs) : 0;
    const adjustedRemaining = Math.max(0, rawRemaining - elapsedMs);
    if (Boolean(rawActive.visible) && adjustedRemaining > 0) {
      activePenalty = {
        visible: true,
        remainingMs: adjustedRemaining,
        totalSeconds: Math.max(1, Math.floor(Number(rawActive.totalSeconds || 1))),
        ringIteration: Math.max(0, Math.floor(Number(rawActive.ringIteration || 0))),
        resetCount: Math.max(0, Math.floor(Number(rawActive.resetCount || 0))),
        updatedAt: Date.now(),
      };
    }
  }

  const penalty: BasicTeamPenaltySummary = {
    wrongAttempts: Math.max(0, Math.floor(Number(rawPenaltyObj.wrongAttempts || 0))),
    pointsLost: Math.max(0, Number(rawPenaltyObj.pointsLost || 0) || 0),
    tabSwitches: Math.max(
      tabSwitches,
      Math.floor(Number(rawPenaltyObj.tabSwitches || 0)) || 0
    ),
    hintCount: Math.max(
      hintsUsed.length,
      Math.floor(Number(rawPenaltyObj.hintCount || 0)) || 0
    ),
    lastSolveRepeatPenaltyPoints: Math.max(
      0,
      Number(rawPenaltyObj.lastSolveRepeatPenaltyPoints ?? rawGameplay.lastSolveRepeatPenaltyPoints ?? 0) || 0
    ),
    activePenalty,
  };

  const rawTimerStart = Number(
    state.timerStartedAt ?? state.globalTimerStartedAt ?? rawGameplay.globalTimerStartedAt
  );
  const globalTimerStartedAt =
    Number.isFinite(rawTimerStart) && rawTimerStart > 0 ? Math.floor(rawTimerStart) : null;
  const teamTimerOffsetSeconds = clampTeamTimerOffsetSeconds(
    state.timerOffsetSeconds ?? state.teamTimerOffsetSeconds ?? 0
  );
  const rawTimerSession = Math.floor(
    Number(state.timerSession ?? state.globalTimerSession ?? rawGameplay.globalTimerSession ?? 0)
  );
  const globalTimerSession =
    Number.isFinite(rawTimerSession) && rawTimerSession >= 0 ? rawTimerSession : 0;
  const rawServerNow = Number(state.serverNowMs ?? 0);
  const serverNowMs =
    Number.isFinite(rawServerNow) && rawServerNow > 0 ? Math.floor(rawServerNow) : undefined;

  return {
    tid: String(state.tid || tid).trim().toUpperCase(),
    teamName: String(state.teamName || '').trim(),
    mission: String(state.mission || '').trim(),
    language: String(state.language || '').trim(),
    score: Number.isFinite(Number(state.score))
      ? Math.round(Number(state.score) * 100) / 100
      : 0,
    solved,
    unlocked,
    queue,
    hintsUsed,
    penalty,
    currentPuzzle,
    currentStep: String(state.currentStep || '2').trim() || '2',
    starterRootId: Math.max(0, Math.floor(Number(state.starterRootId || 0))),
    starterKeyDigest: String(state.starterKeyDigest || '').trim(),
    totalSolveSeconds: Math.max(0, Number(state.totalSolveSeconds || 0) || 0),
    tabSwitches: penalty.tabSwitches,
    stateVersion: Math.max(1, Math.floor(Number(state.stateVersion || 1))),
    globalTimerStartedAt,
    teamTimerOffsetSeconds,
    globalTimerSession,
    collectedMapPuzzles: normalizeCollectedPuzzleIds(rawGameplay.collectedMapPuzzles),
    unlockedMapParts: normalizeUnlockedMapParts(rawGameplay.unlockedMapParts, MAX_MAP_FRAGMENTS),
    mapCompleted: Boolean(rawGameplay.mapCompleted),
    serverNowMs,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
  };
}

/**
 * Restores minimal resume progress (`solved`, `unlocked`, `queue`, `hintsUsed`, `score`, etc.).
 * Tries `/api/restore-state` when active and automatically bypasses to the direct
 * `restore_team_gameplay_state` Supabase RPC when Vercel env vars are unset.
 */
export async function restoreTeamBasicStateViaApi(params: {
  tid: string;
  sessionId?: string;
  sessionToken?: string;
  epoch?: number;
}): Promise<{
  ok: boolean;
  found: boolean;
  epoch: number;
  resume: BasicTeamResumeState | null;
  error?: string;
}> {
  const cleanTid = String(params.tid || '').trim().toUpperCase();
  const epoch = Math.max(1, Math.floor(params.epoch || 1));
  if (!cleanTid) {
    return { ok: false, found: false, epoch, resume: null, error: 'Team ID is required.' };
  }
  if (!isBrowserOnline()) {
    return { ok: false, found: false, epoch, resume: null, error: 'Offline.' };
  }
  const sessionId = String(params.sessionId || activeTeamSessionIds.get(cleanTid) || '').trim();
  const sessionToken = String(
    params.sessionToken || activeTeamSessionTokens.get(cleanTid) || ''
  ).trim();
  if (!sessionId || !sessionToken) {
    return { ok: false, found: false, epoch, resume: null, error: 'Active team session required.' };
  }

  let shouldBypassToDirectRpc = Date.now() < restoreApiBypassUntil;

  if (!shouldBypassToDirectRpc) {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      networkMonitor.getAdaptiveRpcTimeoutMs(6000)
    );
    try {
      const res = await fetch('/api/restore-state', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authorization': `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          tid: cleanTid,
          sessionId,
          epoch,
          mode: 'basic',
        }),
        cache: 'no-store',
        signal: controller.signal,
      });

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (
        res.status === 404 ||
        res.status === 501 ||
        res.status === 503 ||
        !contentType.includes('application/json')
      ) {
        restoreApiBypassUntil = Date.now() + 300_000;
        shouldBypassToDirectRpc = true;
      } else {
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          found?: boolean;
          epoch?: number;
          resume?: BasicTeamResumeState | null;
          error?: string;
        } | null;

        if (!res.ok || !data?.ok) {
          if (res.status === 401 || res.status === 403) {
            emitTeamSessionRevoked(cleanTid);
          }
          return {
            ok: false,
            found: false,
            epoch,
            resume: null,
            error: data?.error || 'Unable to restore team progress.',
          };
        }
        return {
          ok: true,
          found: Boolean(data.found && data.resume),
          epoch: Math.max(1, Math.floor(Number(data.epoch || epoch))),
          resume: data.resume ?? null,
        };
      }
    } catch {
      restoreApiBypassUntil = Date.now() + 300_000;
      shouldBypassToDirectRpc = true;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  if (shouldBypassToDirectRpc && !unavailableRpcs.has('restore_team_gameplay_state')) {
    const client = getSupabaseClient();
    if (client) {
      const startedAt = Date.now();
      try {
        const rpcRes = await requestScheduler.schedule(RequestPriority.HIGH, () =>
          withAbortableRpcTimeout(
            (signal) =>
              client
                .rpc('restore_team_gameplay_state', {
                  p_tid: cleanTid,
                  p_session_id: sessionId,
                  p_client_epoch: epoch,
                  p_session_token: sessionToken,
                })
                .abortSignal(signal),
            networkMonitor.getAdaptiveRpcTimeoutMs(5500),
            'Supabase restore_team_gameplay_state RPC'
          )
        );
        if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
          recordSupabaseCallSuccess(Date.now() - startedAt);
          const rpcPayload = rpcRes.data as {
            found?: boolean;
            epoch?: number;
            teamState?: Record<string, unknown> | null;
          };
          const resolvedEpoch = Math.max(1, Math.floor(Number(rpcPayload.epoch || epoch)));
          if (!rpcPayload.found || !rpcPayload.teamState || typeof rpcPayload.teamState !== 'object') {
            return { ok: true, found: false, epoch: resolvedEpoch, resume: null };
          }
          return {
            ok: true,
            found: true,
            epoch: resolvedEpoch,
            resume: buildBasicResumeFromTeamState(cleanTid, rpcPayload.teamState),
          };
        }
        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('restore_team_gameplay_state');
          } else if (/unauthorized team session/i.test(String(rpcRes.error.message || ''))) {
            emitTeamSessionRevoked(cleanTid);
          }
        }
      } catch {
        // fall through to offline/error result
      }
    }
  }

  return {
    ok: false,
    found: false,
    epoch,
    resume: null,
    error: 'Restore request unavailable.',
  };
}



