import {
  STORAGE_KEYS,
  type AdminCredential,
  type CachedRegistrationRecord,
  type CachedSubmissionRecord,
  type FirestoreLanguage,
  type GameConfig,
  type LanguageCode,
  type MemeEntry,
  type PersistedGameplayState,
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
import { getCacheConfig, getGameConfig, getSyncConfig } from './configService';
import { normalizeRevealMode } from '../utils/revealMode';
import {
  claimReadySubmissionsBatchIdb,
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
import { getSupabaseClient, hasSupabaseBackend } from './supabaseClient';

export { getCacheDiagnosticsIdb, hasSupabaseBackend, sha256NormalizedHex };
export type { CacheDiagnostics };

// ==========================================
// CONNECTIVITY & TIMEOUT HELPERS
// ==========================================
export function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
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

const UNAVAILABLE_RPCS_STORAGE_KEY = 'pykachu_unavailable_rpcs';
const unavailableRpcs = new Set<string>((() => {
  try {
    const raw = sessionStorage.getItem(UNAVAILABLE_RPCS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
})());

function markRpcUnavailable(rpcName: string): void {
  unavailableRpcs.add(rpcName);
  try {
    sessionStorage.setItem(UNAVAILABLE_RPCS_STORAGE_KEY, JSON.stringify(Array.from(unavailableRpcs)));
  } catch {
    // ignore storage errors
  }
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

const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_BASE_COOLDOWN_MS = 10_000;
const CIRCUIT_MAX_COOLDOWN_MS = 60_000;
const MAX_LATENCY_SAMPLES = 100;

let circuitState: BackendCircuitState = 'CLOSED';
let circuitOpenUntil = 0;
let circuitTripCount = 0;
let consecutiveTransientFailures = 0;
let halfOpenProbeInFlight = false;

let totalBackendRequests = 0;
let failedBackendRequests = 0;
let rateLimitedBackendRequests = 0;
let timeoutBackendRequests = 0;
let lastBackendError: string | undefined;
const recentLatenciesMs: number[] = [];

function recordLatencySample(latencyMs: number): void {
  const clean = Math.max(0, Math.round(latencyMs));
  recentLatenciesMs.push(clean);
  if (recentLatenciesMs.length > MAX_LATENCY_SAMPLES) {
    recentLatenciesMs.shift();
  }
}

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
  if (circuitState === 'CLOSED') {
    return { allowed: true, isProbe: false };
  }
  const now = Date.now();
  if (circuitState === 'OPEN') {
    if (now < circuitOpenUntil) {
      return { allowed: false, isProbe: false };
    }
    circuitState = 'HALF_OPEN';
    halfOpenProbeInFlight = false;
  }
  if (circuitState === 'HALF_OPEN') {
    if (halfOpenProbeInFlight) {
      return { allowed: false, isProbe: false };
    }
    halfOpenProbeInFlight = true;
    return { allowed: true, isProbe: true };
  }
  return { allowed: true, isProbe: false };
}

function recordSupabaseCallSuccess(latencyMs: number): void {
  totalBackendRequests += 1;
  recordLatencySample(latencyMs);
  consecutiveTransientFailures = 0;
  circuitTripCount = 0;
  circuitOpenUntil = 0;
  halfOpenProbeInFlight = false;
  circuitState = 'CLOSED';
}

function recordSupabaseCallFailure(
  latencyMs: number,
  errorMessage?: string,
  transient = true
): void {
  totalBackendRequests += 1;
  failedBackendRequests += 1;
  recordLatencySample(latencyMs);
  if (errorMessage) {
    lastBackendError = errorMessage;
    const lower = errorMessage.toLowerCase();
    if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
      rateLimitedBackendRequests += 1;
    }
    if (lower.includes('timed out')) {
      timeoutBackendRequests += 1;
    }
  }
  halfOpenProbeInFlight = false;
  if (!transient) {
    return;
  }
  consecutiveTransientFailures += 1;
  if (circuitState === 'HALF_OPEN' || consecutiveTransientFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitTripCount = Math.min(4, circuitTripCount + 1);
    const base = CIRCUIT_BASE_COOLDOWN_MS * Math.pow(2, Math.max(0, circuitTripCount - 1));
    const jitter = 0.8 + Math.random() * 0.4;
    const cooldown = Math.min(CIRCUIT_MAX_COOLDOWN_MS, Math.round(base * jitter));
    circuitState = 'OPEN';
    circuitOpenUntil = Date.now() + cooldown;
  }
}

export function getBackendHealthSnapshot(): BackendHealthSnapshot {
  const sorted = [...recentLatenciesMs].sort((a, b) => a - b);
  const percentile = (p: number): number => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
    return sorted[idx];
  };
  return {
    circuitState,
    openUntil: circuitOpenUntil,
    consecutiveTransientFailures,
    totalRequests: totalBackendRequests,
    failedRequests: failedBackendRequests,
    rateLimitedCount: rateLimitedBackendRequests,
    timeoutCount: timeoutBackendRequests,
    p50LatencyMs: percentile(0.5),
    p95LatencyMs: percentile(0.95),
    lastError: lastBackendError,
  };
}

// ==========================================
// SLIDING WINDOW RATE LIMITER (True Timestamp Log)
// ==========================================
class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number
  ) {}

  private prune(key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing || existing.length === 0) return [];
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid] <= cutoff) {
      firstValid++;
    }
    const next = firstValid === 0 ? existing : existing.slice(firstValid);
    if (next.length === 0) {
      this.buckets.delete(key);
    } else if (firstValid > 0) {
      this.buckets.set(key, next);
    }
    return next;
  }

  check(key = 'default'): { allowed: boolean; waitMs: number; remaining: number } {
    const now = Date.now();
    const hits = this.prune(key, now);
    if (hits.length >= this.maxRequests) {
      const waitMs = Math.max(50, hits[0] + this.windowMs - now);
      return { allowed: false, waitMs, remaining: 0 };
    }
    return {
      allowed: true,
      waitMs: 0,
      remaining: Math.max(0, this.maxRequests - hits.length),
    };
  }

  tryAcquire(key = 'default'): { allowed: boolean; waitMs: number; remaining: number } {
    const now = Date.now();
    const hits = this.prune(key, now);
    if (hits.length >= this.maxRequests) {
      const waitMs = Math.max(50, hits[0] + this.windowMs - now);
      return { allowed: false, waitMs, remaining: 0 };
    }
    hits.push(now);
    this.buckets.set(key, hits);
    return {
      allowed: true,
      waitMs: 0,
      remaining: Math.max(0, this.maxRequests - hits.length),
    };
  }

  async acquireOrWait(
    key = 'default',
    maxWaitMs = 2000
  ): Promise<{ acquired: boolean; waitedMs: number; waitMs: number }> {
    const first = this.tryAcquire(key);
    if (first.allowed) return { acquired: true, waitedMs: 0, waitMs: 0 };
    if (first.waitMs > maxWaitMs) {
      return { acquired: false, waitedMs: 0, waitMs: first.waitMs };
    }
    const delay = first.waitMs + Math.floor(Math.random() * 120);
    await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
    const second = this.tryAcquire(key);
    return {
      acquired: second.allowed,
      waitedMs: delay,
      waitMs: second.waitMs,
    };
  }
}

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

export async function refreshSyncStatus(): Promise<SyncStatusSummary> {
  const next = await computeSyncStatusSummary();
  syncListeners.forEach((listener) => {
    try {
      listener(next);
    } catch {
      // ignore subscriber render errors
    }
  });
  return next;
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

// ==========================================
// STRING & PUZZLE HELPERS
// ==========================================
export function standardizeString(str: unknown): string {
  return String(str ?? '').trim().toUpperCase();
}

export function generateSessionId(): string {
  return `SES_${Date.now()}_${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

export function generateEventId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
}

export function toFirestoreLanguage(lang: LanguageCode | string): FirestoreLanguage {
  return standardizeString(lang) === 'CPP' || standardizeString(lang) === 'C++' ? 'C++' : 'PYTHON';
}

export function fromFirestoreLanguage(lang: string): LanguageCode {
  return standardizeString(lang) === 'C++' || standardizeString(lang) === 'CPP' ? 'CPP' : 'PYTHON';
}

export function isStartingPuzzle(puzzle: Pick<PuzzleSummary, 'requiresStartCode'> & { startCode?: string } | null | undefined): boolean {
  if (!puzzle) return false;
  return Boolean(puzzle.requiresStartCode || (puzzle.startCode && String(puzzle.startCode).trim() !== ''));
}

export function getLeadPuzzleIds(puzzles: PuzzleSummary[]): Set<number> {
  const leads = new Set<number>();
  if (!Array.isArray(puzzles) || puzzles.length === 0) return leads;

  const activeIds = new Set<number>();
  const targetedIds = new Set<number>();

  puzzles.forEach((p) => {
    const id = Number(p.id);
    if (id > 0) activeIds.add(id);
    if (isStartingPuzzle(p)) leads.add(id);
  });

  puzzles.forEach((p) => {
    (p.nextPuzzleId || []).forEach((rawNext) => {
      const nextId = Number(rawNext);
      if (activeIds.has(nextId) && nextId !== Number(p.id)) {
        targetedIds.add(nextId);
      }
    });
  });

  puzzles.forEach((p) => {
    const id = Number(p.id);
    if (id > 0 && !targetedIds.has(id)) {
      leads.add(id);
    }
  });

  if (leads.size === 0) {
    const minId = Math.min(...Array.from(activeIds));
    if (Number.isFinite(minId) && minId > 0) leads.add(minId);
  }

  return leads;
}

export function isHintValid(hint: unknown): boolean {
  if (hint === null || hint === undefined) return false;
  if (typeof hint === 'boolean') return hint === true;
  if (typeof hint === 'string') {
    const lower = hint.toLowerCase().trim();
    return lower !== 'none' && lower !== 'false' && lower !== '' && lower !== 'null';
  }
  return false;
}

export function puzzleHasHint(puzzle: Partial<Puzzle> | null | undefined): boolean {
  if (!puzzle) return false;
  if (puzzle.hasHint === true) return true;
  return isHintValid(puzzle.hint);
}

export function getPuzzleQuestion(puzzle: Puzzle | null, language: LanguageCode): string {
  if (!puzzle) return '';
  if (language === 'CPP') return puzzle.questionCpp || puzzle.questionPython || '';
  return puzzle.questionPython || puzzle.questionCpp || '';
}

export function getPokemonArtworkUrl(pokemonId: number | string | undefined): string {
  const id = Number(pokemonId);
  if (!id || Number.isNaN(id)) return '/assets/img/pikachu.png';
  return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/${id}.png`;
}

export function getBadgeUrl(badgeId: number | string | undefined): string {
  const id = Number(badgeId);
  if (!id || Number.isNaN(id)) return '';
  return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/badges/${id}.png`;
}

export function computeLocalUnlocked(puzzles: PuzzleSummary[], solvedIds: number[]): number[] {
  const byId = new Map<number, PuzzleSummary>();
  const allowed = getLeadPuzzleIds(puzzles);
  puzzles.forEach((p) => {
    byId.set(Number(p.id), p);
  });
  solvedIds.forEach((rawId) => {
    const p = byId.get(Number(rawId));
    if (!p) return;
    allowed.add(Number(p.id));
    (p.nextPuzzleId || []).forEach((n) => allowed.add(Number(n)));
  });
  return Array.from(allowed).sort((a, b) => a - b);
}

export function isPuzzleAllowed(
  puzzle: PuzzleSummary | null | undefined,
  solvedIds: Set<number>,
  unlockedIds: Set<number>,
  allPuzzles?: PuzzleSummary[]
): boolean {
  if (!puzzle) return false;
  if (isStartingPuzzle(puzzle)) return true;
  const id = Number(puzzle.id);
  if (solvedIds.has(id) || unlockedIds.has(id)) return true;
  if (allPuzzles && allPuzzles.length > 0) {
    if (getLeadPuzzleIds(allPuzzles).has(id)) return true;
    return allPuzzles.some(
      (p) =>
        solvedIds.has(Number(p.id)) &&
        Array.isArray(p.nextPuzzleId) &&
        p.nextPuzzleId.some((n) => Number(n) === id)
    );
  }
  return false;
}

export function puzzleGateMessage(
  puzzle: PuzzleSummary | null | undefined,
  puzzles: PuzzleSummary[],
  currentPuzzle: PuzzleSummary | null
): string {
  if (!puzzle) return '❌ Invalid Signal - Access Denied';
  const activeIds = new Set(puzzles.map((p) => Number(p.id)));
  const prereqs = puzzles.filter(
    (p) =>
      activeIds.has(Number(p.id)) &&
      Array.isArray(p.nextPuzzleId) &&
      p.nextPuzzleId.some((n) => Number(n) === Number(puzzle.id))
  );
  if (prereqs.length > 0) {
    if (!currentPuzzle) {
      return `🔒 Locked! Solve P${prereqs[0].id} first.`;
    }
    return '🔒 Out of sequence! Finish your current puzzle first.';
  }
  return currentPuzzle
    ? '🔒 Locked! Finish your current puzzle first.'
    : '🔒 Locked! Scan the starting QR first.';
}

export function getNextPuzzles<T extends PuzzleSummary>(puzzles: T[], puzzle: PuzzleSummary | null): T[] {
  if (!puzzle || !Array.isArray(puzzle.nextPuzzleId)) return [];
  return puzzle.nextPuzzleId
    .map((id) => puzzles.find((p) => Number(p.id) === Number(id)))
    .filter((p): p is T => Boolean(p));
}

export function isExitAnswerInput(rawInput: string): boolean {
  return String(rawInput || '').trim().toUpperCase() === 'EXITT';
}

export function verifyPuzzleAnswer(puzzle: Puzzle | null, rawInput: string): boolean {
  if (!puzzle) return false;
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return false;
  if (puzzle.answerDigest) {
    return sha256NormalizedHex(trimmed) === puzzle.answerDigest;
  }
  return standardizeString(trimmed) === standardizeString(puzzle.answer);
}

export function verifyPuzzleStartCode(puzzle: Puzzle | null, rawCode: string): boolean {
  if (!puzzle || !isStartingPuzzle(puzzle)) return false;
  const trimmed = String(rawCode || '').trim();
  if (!trimmed) return false;
  if (puzzle.startCodeDigest) {
    return sha256NormalizedHex(trimmed) === puzzle.startCodeDigest;
  }
  return standardizeString(trimmed) === standardizeString(puzzle.startCode);
}

export function extractUniversalScanCode(rawCode: string): string {
  let code = standardizeString(rawCode);
  if (rawCode.includes('?')) {
    try {
      const url = new URL(rawCode.trim(), window.location.origin);
      const params = new URLSearchParams(
        url.search || (url.hash.includes('?') ? url.hash.slice(url.hash.indexOf('?')) : '')
      );
      let extracted = '';
      params.forEach((val, key) => {
        const k = key.toLowerCase();
        if (!extracted && (k === 'linkid' || k === 'memid' || k === 'memeid')) {
          extracted = val;
        }
      });
      if (extracted) code = standardizeString(extracted);
    } catch {
      // ignore malformed URL
    }
  } else if (code.includes('/')) {
    const seg = code.split('/').filter(Boolean).pop();
    if (seg) code = seg;
  }
  return code;
}

export function getDeepLinkCodeFromLocation(): { linkId: string; memeId: string; rawSlug: string } {
  const params = new URLSearchParams(window.location.search);
  const linkId = standardizeString(params.get('linkid'));
  const memeId = standardizeString(params.get('memid') || params.get('memeid'));
  let rawSlug = '';
  if (!linkId && !memeId) {
    const seg = (window.location.pathname || '').split('/').filter(Boolean).pop();
    if (seg && standardizeString(seg) !== 'ADMIN') {
      rawSlug = standardizeString(seg);
    }
  }
  return { linkId, memeId, rawSlug };
}

export function resolveUniversalLink(
  puzzles: Puzzle[],
  memes: MemeEntry[]
): { puzzle: Puzzle | null; meme: MemeEntry | null } {
  const { linkId, memeId, rawSlug } = getDeepLinkCodeFromLocation();
  let resolvedLink = linkId;
  let resolvedMeme = memeId;
  if (!resolvedLink && !resolvedMeme && rawSlug) {
    if (memes.some((m) => standardizeString(m.memeid) === rawSlug)) resolvedMeme = rawSlug;
    else if (puzzles.some((p) => standardizeString(p.linkid) === rawSlug)) resolvedLink = rawSlug;
  }
  const puzzle = resolvedLink
    ? puzzles.find((p) => standardizeString(p.linkid) === resolvedLink) || null
    : null;
  const meme = resolvedMeme
    ? memes.find((m) => standardizeString(m.memeid) === resolvedMeme) || null
    : null;
  return { puzzle, meme };
}

// ==========================================
// STATIC CONFIG & LOCAL OVERRIDES
// ==========================================
export const DEFAULT_GAME_CONFIG: GameConfig = getGameConfig();

function normalizeLoadedPuzzle(raw: Partial<Puzzle>, isCustom = false): Puzzle {
  const id = Math.max(1, Math.floor(Number(raw.id || 1)));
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
      ? raw.nextPuzzleId.map(Number).filter((n) => !Number.isNaN(n) && n > 0)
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
    pokemonId: Math.max(0, Math.floor(Number(raw.pokemonId ?? 25))),
    pokemonName: String(raw.pokemonName || 'Pikachu'),
    attackId: rawAttackId >= 1 && rawAttackId <= 32 ? rawAttackId : undefined,
    revealMode: normalizeRevealMode(raw.revealMode),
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

async function fetchJsonSafe<T>(path: string, fallback: T, timeoutMs = 2500): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, { signal: controller.signal });
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  } finally {
    window.clearTimeout(timer);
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
    },
    true
  );
}

function toSupabasePuzzleRow(puzzle: Puzzle): Record<string, unknown> {
  const cleanStartCode = puzzle.startCode ? String(puzzle.startCode).trim() : '';
  const attackIdNum = Math.floor(Number(puzzle.attackId || 0));
  return {
    id: Math.max(1, Math.floor(Number(puzzle.id))),
    linkid: String(puzzle.linkid || '').trim().toUpperCase(),
    badge_id: puzzle.badgeId && Number(puzzle.badgeId) > 0 ? Math.floor(Number(puzzle.badgeId)) : null,
    question_python: String(puzzle.questionPython || ''),
    question_cpp: String(puzzle.questionCpp || ''),
    answer: String(puzzle.answer ?? ''),
    next_puzzle_id: Array.isArray(puzzle.nextPuzzleId)
      ? puzzle.nextPuzzleId.map(Number).filter((n) => !Number.isNaN(n) && n > 0)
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
    pokemon_id: Math.max(0, Math.floor(Number(puzzle.pokemonId ?? 25))),
    pokemon_name: String(puzzle.pokemonName || 'Pikachu'),
    attack_id: attackIdNum >= 1 && attackIdNum <= 32 ? attackIdNum : null,
    reveal_mode: normalizeRevealMode(puzzle.revealMode) ?? null,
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
const teamAuthRefreshInFlight = new Set<string>();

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
      const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
      const fetchAllRemoteTeams = async () => {
        if (!supabaseClient) return null;
        const PAGE_SIZE = 1000;
        const rows: Record<string, unknown>[] = [];
        for (let page = 0; page < 20; page++) {
          const from = page * PAGE_SIZE;
          const res = await withPromiseTimeout(
            supabaseClient
              .from('teams')
              .select('tid, team, email, emails, security_key, team_members')
              .order('tid', { ascending: true })
              .range(from, from + PAGE_SIZE - 1),
            2500,
            'Supabase teams'
          );
          if (res.error) return null;
          const chunk = (res.data || []) as Record<string, unknown>[];
          rows.push(...chunk);
          if (chunk.length < PAGE_SIZE) break;
        }
        return rows;
      };

      const remoteRowsRaw = await fetchAllRemoteTeams().catch(() => null);

      const remoteRows =
        Array.isArray(remoteRowsRaw) && remoteRowsRaw.length > 0
          ? remoteRowsRaw.map((row) => mapSupabaseTeamRow(row)).filter((t) => Boolean(t.tid && t.team))
          : [];

      const cachedIdbTeams = (await getSessionStateIdb<TeamEntry[]>('teams_fallback')) || [];
      const hasAuthoritativeRemote = remoteRows.length > 0;
      const baseSource: Partial<TeamEntry>[] = hasAuthoritativeRemote ? remoteRows : cachedIdbTeams;

      const sorted = hasAuthoritativeRemote
        ? remoteRows.sort((a, b) => a.tid.localeCompare(b.tid, undefined, { numeric: true }))
        : mergeBaseTeamsWithOverrides(baseSource);

      if (sorted.length > 0) {
        void setSessionStateIdb('teams_fallback', sorted);
        rebuildTeamsIndex(sorted);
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
export async function authenticateTeamCredentials(
  emailInput: string,
  securityKeyInput: string,
  preferredSessionId = ''
): Promise<{
  ok: boolean;
  reason?: 'NOT_FOUND' | 'INVALID_KEY' | 'UNAVAILABLE' | 'RATE_LIMITED';
  retryAfterSeconds?: number;
  team?: { tid: string; team: string; email: string; sessionId?: string; sessionToken?: string };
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

  if (cachedAuth && cachedAuth.tid && cachedAuth.team && cachedAuth.keyDigest === keyDigest) {
    const cachedTid = String(cachedAuth.tid).trim().toUpperCase();
    if (cachedTid && cachedAuth.sessionToken) {
      setActiveTeamSession(cachedTid, cachedAuth.sessionToken);
    }
    if (
      client &&
      Date.now() - (cachedAuth.verifiedAt || 0) > 300_000 &&
      !teamAuthRefreshInFlight.has(authCacheKey) &&
      authLoginLimiter.check(`bg:${cleanEmail}`).allowed
    ) {
      authLoginLimiter.tryAcquire(`bg:${cleanEmail}`);
      teamAuthRefreshInFlight.add(authCacheKey);
      void withPromiseTimeout(
        client.rpc('authenticate_team', {
          p_email: cleanEmail,
          p_security_key: cleanKey,
          p_session_id: preferredSessionId,
        }),
        3000,
        'Background authenticate_team refresh'
      )
        .then((rpcRes) => {
          if (rpcRes.error && isRpcMissingError(rpcRes.error)) {
            return;
          }
          const payload = rpcRes.data as {
            authorized?: boolean;
            tid?: string;
            team?: string;
            sessionId?: string;
            sessionToken?: string;
          } | null;
          if (payload?.authorized && payload.tid && payload.team) {
            const normTid = String(payload.tid).trim().toUpperCase();
            const refreshedSessionId = String(payload.sessionId || cachedAuth.sessionId || preferredSessionId || '').trim();
            const refreshedSessionToken = String(payload.sessionToken || cachedAuth.sessionToken || '').trim();
            void setSessionStateIdb(authCacheKey, {
              tid: normTid,
              team: payload.team,
              email: cleanEmail,
              keyDigest,
              sessionId: refreshedSessionId,
              sessionToken: refreshedSessionToken,
              verifiedAt: Date.now(),
            }).catch(() => {});
            if (refreshedSessionId && refreshedSessionToken) {
              setActiveTeamSession(normTid, refreshedSessionToken);
            }
          } else if (payload?.authorized === false && (payload as { reason?: string }).reason !== 'RATE_LIMITED') {
            void deleteSessionStateIdb(authCacheKey).catch(() => {});
          }
        })
        .catch(() => {})
        .finally(() => teamAuthRefreshInFlight.delete(authCacheKey));
    }
    return {
      ok: true,
      team: {
        tid: String(cachedAuth.tid).trim().toUpperCase(),
        team: cachedAuth.team,
        email: cleanEmail,
        sessionId: cachedAuth.sessionId,
        sessionToken: cachedAuth.sessionToken,
      },
    };
  }

  // Sliding window rate check for active login attempts (paces gently up to 1.5s)
  const rateSlot = await authLoginLimiter.acquireOrWait(cleanEmail, 1500);
  if (!rateSlot.acquired) {
    return {
      ok: false,
      reason: 'RATE_LIMITED',
      retryAfterSeconds: Math.max(1, Math.ceil(rateSlot.waitMs / 1000)),
    };
  }

  // 2. Online: try authoritative RPC with 1 smooth jittered retry on transient timeout/429/5xx
  if (client) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        const retryJitter = 350 + Math.floor(Math.random() * 400);
        await new Promise<void>((resolve) => window.setTimeout(resolve, retryJitter));
      }

      const startedAt = Date.now();
      try {
        const rpcRes = await withAbortableRpcTimeout(
          (signal) =>
            client
              .rpc('authenticate_team', {
                p_email: cleanEmail,
                p_security_key: cleanKey,
                p_session_id: preferredSessionId,
              })
              .abortSignal(signal),
          7500,
          'Supabase authenticate_team RPC'
        );

        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            break;
          }
          recordSupabaseCallFailure(
            Date.now() - startedAt,
            rpcRes.error.message,
            isTransientBackendError(rpcRes.error.message)
          );
          if (attempt === 0 && isTransientBackendError(rpcRes.error.message)) {
            continue;
          }
          break;
        }

        if (rpcRes.data && typeof rpcRes.data === 'object') {
          recordSupabaseCallSuccess(Date.now() - startedAt);
          const payload = rpcRes.data as {
            authorized?: boolean;
            reason?: string;
            retryAfterSeconds?: number;
            tid?: string;
            team?: string;
            email?: string;
            sessionId?: string;
            sessionToken?: string;
          };
          if (payload.authorized && payload.tid && payload.team) {
            const normTid = String(payload.tid).trim().toUpperCase();
            if (payload.sessionToken) setActiveTeamSession(normTid, payload.sessionToken);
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
              },
            };
          }
          if (payload.reason === 'INVALID_KEY') {
            return { ok: false, reason: 'INVALID_KEY' };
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
        if (attempt === 0) continue;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'authenticate_team error';
        recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
        if (attempt === 0 && isTransientBackendError(msg)) {
          continue;
        }
      }
    }
  }

  // If cached auth existed with a different key when offline/transiently unreachable, reject immediately
  if (cachedAuth && cachedAuth.tid && cachedAuth.team && cachedAuth.keyDigest !== keyDigest) {
    return { ok: false, reason: 'INVALID_KEY' };
  }

  return { ok: false, reason: 'UNAVAILABLE' };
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
        const res = await withPromiseTimeout(
          supabaseClient.from('game_meta').select('epoch, catalog_version').eq('id', 1).maybeSingle(),
          2200,
          'Supabase game_meta'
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

/**
 * Starter Pack & Linked Puzzle Pool Retrieval (Section 4):
 * Uses IndexedDB cache-first lookups, falling back to starter/pool endpoints.
 */
const starterFetchInFlight = new Map<
  number,
  Promise<{
    summaries: PuzzleSummary[];
    epoch: number;
    catalogVersion: number;
    source: 'indexeddb' | 'edge-cache' | 'supabase';
    verifiedStorage: boolean;
  }>
>();

const linkedPoolFetchInFlight = new Map<
  string,
  Promise<{
    summaries: PuzzleSummary[];
    epoch: number;
    catalogVersion: number;
    source: 'indexeddb' | 'edge-cache' | 'supabase';
    rootPuzzleId: number;
  } | null>
>();

let edgeCacheUnavailableUntil = 0;

async function fetchEdgeCacheEndpoint<T>(
  pathWithQuery: string,
  timeoutMs = 4500
): Promise<{ ok: true; data: T } | { ok: false; routeMissing: boolean; status: number }> {
  if (Date.now() < edgeCacheUnavailableUntil) {
    return { ok: false, routeMissing: true, status: 404 };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(pathWithQuery, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 404 || (res.ok && !contentType.includes('application/json'))) {
      // Retry Edge endpoint after 30s cooldown instead of permanently disabling it for the whole session
      edgeCacheUnavailableUntil = Date.now() + 30_000;
      return { ok: false, routeMissing: true, status: res.status };
    }
    if (res.status === 501) {
      return { ok: false, routeMissing: true, status: 501 };
    }
    if (!res.ok) {
      return { ok: false, routeMissing: false, status: res.status };
    }
    const data = (await res.json()) as T;
    edgeCacheUnavailableUntil = 0;
    return { ok: true, data };
  } catch {
    return { ok: false, routeMissing: false, status: 0 };
  } finally {
    window.clearTimeout(timer);
  }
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
  const matching = Array.from(linkedPoolFetchInFlight.entries())
    .filter(([key]) => key.startsWith(prefix))
    .map(([, promise]) => promise);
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

  if (!params.forceRefresh) {
    const inFlight = starterFetchInFlight.get(targetEpoch);
    if (inFlight) return inFlight;
  }

  lastMetaCheckAt = now;
  activeCatalogSyncCount += 1;
  void refreshSyncStatus();

  const runFetch = (async () => {
    try {
      let fetchedPuzzles: Puzzle[] = [];
      let fetchedMemes: MemeEntry[] = [];
      let resolvedEpoch = targetEpoch;
      let resolvedVersion = existingMeta?.catalogVersion || 1;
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
        resolvedEpoch = Math.max(resolvedEpoch, Number(data.epoch || 1));
        resolvedVersion = Math.max(resolvedVersion, Number(data.catalogVersion || 1));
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

      // 1st choice: Shared Server/Edge cache (0 DB hits once warmed by 1st player)
      const edgeRes = await fetchEdgeCacheEndpoint<{
        epoch?: number;
        catalogVersion?: number;
        starterOnly?: boolean;
        puzzles?: Record<string, unknown>[];
        memes?: Record<string, unknown>[];
      }>(`/api/starter-pack?epoch=${targetEpoch}&v=${resolvedVersion}`, 4200);

      if (edgeRes.ok && applyPayload(edgeRes.data)) {
        source = 'edge-cache';
      }

      // 2nd choice: Supabase Starter Pack RPC (falls back to full catalog RPC if schema is older)
      const supabaseClient = fetchedPuzzles.length === 0 ? getSupabaseClient() : null;
      if (
        fetchedPuzzles.length === 0 &&
        supabaseClient &&
        catalogLimiter.tryAcquire(cleanTid).allowed
      ) {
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
              7500,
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
                // Graceful fallback to legacy full catalog RPC until new SQL is applied
                const legacyRes = await withPromiseTimeout(
                  supabaseClient.rpc('get_authorized_puzzle_catalog', {
                    p_tid: rpcTid,
                    p_session_id: params.sessionId || '',
                  }),
                  6000,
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
      starterFetchInFlight.delete(targetEpoch);
      activeCatalogSyncCount = Math.max(0, activeCatalogSyncCount - 1);
      void refreshSyncStatus();
    }
  })();

  starterFetchInFlight.set(targetEpoch, runFetch);
  return runFetch;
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

  const inFlightKey = `${targetEpoch}:${cleanRootId}`;
  if (!params.forceRefresh) {
    const existingPromise = linkedPoolFetchInFlight.get(inFlightKey);
    if (existingPromise) return existingPromise;
  }

  const cacheCfg = getCacheConfig();
  activeCatalogSyncCount += 1;
  void refreshSyncStatus();

  const runPoolFetch = (async () => {
    try {
      const existingMeta = await getCatalogMetaIdb(targetEpoch);
      let resolvedEpoch = targetEpoch;
      let resolvedVersion = Math.max(
        1,
        params.catalogVersion || existingMeta?.catalogVersion || 1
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
        resolvedEpoch = Math.max(resolvedEpoch, Number(data.epoch || 1));
        resolvedVersion = Math.max(resolvedVersion, Number(data.catalogVersion || 1));
        fetchedPuzzles = data.puzzles.map((p) => normalizeLoadedPuzzle(p as Partial<Puzzle>, true));
        return fetchedPuzzles.length > 0;
      };

      // 1st choice: Shared Server/Edge cache (1st player warms RAM, next 299+ get 0-DB hits)
      const query = new URLSearchParams({
        rootId: String(cleanRootId),
        epoch: String(targetEpoch),
        v: String(resolvedVersion),
      });
      if (digest) query.set('digest', digest);

      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, 250 + Math.floor(Math.random() * 350))
          );
        }
        const edgeRes = await fetchEdgeCacheEndpoint<{
          epoch?: number;
          catalogVersion?: number;
          puzzles?: Record<string, unknown>[];
        }>(`/api/puzzle-pool?${query.toString()}`, 5000);

        if (edgeRes.ok) {
          if (applyPoolPayload(edgeRes.data)) {
            source = 'edge-cache';
          }
          break;
        }
        if (edgeRes.routeMissing || edgeRes.status === 403 || edgeRes.status === 400) {
          break;
        }
      }

      // 2nd choice: Supabase Recursive Linked Pool RPC (used in dev preview or if Edge route bypassed)
      const supabaseClient = fetchedPuzzles.length === 0 ? getSupabaseClient() : null;
      if (
        fetchedPuzzles.length === 0 &&
        supabaseClient &&
        catalogLimiter.tryAcquire(`pool:${cleanTid}:${cleanRootId}`).allowed
      ) {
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
                    p_start_code_digest: digest,
                    p_tid: cleanTid,
                  })
                  .abortSignal(signal),
              7500,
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
                  }),
                  6000,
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
      linkedPoolFetchInFlight.delete(inFlightKey);
      activeCatalogSyncCount = Math.max(0, activeCatalogSyncCount - 1);
      void refreshSyncStatus();
    }
  })();

  linkedPoolFetchInFlight.set(inFlightKey, runPoolFetch);
  return runPoolFetch;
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
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);

  if (supabaseClient && adminCreds && !unavailableRpcs.has('admin_get_catalog')) {
    try {
      const rpcRes = await withPromiseTimeout(
        supabaseClient.rpc('admin_get_catalog', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
        }),
        6000,
        'Supabase admin_get_catalog RPC'
      );
      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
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
          rebuildTeamsIndex(remoteTeams);
        }

        if (remoteTeams.length > 0 || remotePuzzles.length > 0 || remoteMemes.length > 0) {
          return {
            puzzles: remotePuzzles,
            teams: remoteTeams,
            memes: remoteMemes,
            config: getGameConfig(),
            catalogInitialized: true,
          };
        }
      }
      if (rpcRes.error) {
        if (isRpcMissingError(rpcRes.error)) {
          markRpcUnavailable('admin_get_catalog');
        } else {
          throw new Error(rpcRes.error.message);
        }
      }
    } catch (err) {
      if (err instanceof Error && /unauthorized/i.test(err.message)) {
        throw err;
      }
    }
  }

  const [teams, remoteMemesRes, remotePuzzlesRes] = await Promise.all([
    loadMergedTeams(),
    supabaseClient
      ? withPromiseTimeout(
          supabaseClient.from('memes').select('memeid,ytlink,starttime,endtime'),
          4000,
          'Supabase admin memes'
        ).catch(() => null)
      : Promise.resolve(null),
    supabaseClient
      ? withPromiseTimeout(
          supabaseClient
            .from('puzzles')
            .select(
              'id,linkid,badge_id,question_python,question_cpp,answer,next_puzzle_id,start_code,requires_start_code,location_clue,level,points,hint,has_hint,hint_penalty,tab_switch_penalty_seconds,pokemon_id,pokemon_name,attack_id,reveal_mode'
            ),
          4000,
          'Supabase admin puzzles'
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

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
  lastSolveRepeatPenaltyPoints?: number;
  revealKey?: number;
  penaltyVisible?: boolean;
  penaltyRemainingMs?: number;
  penaltyTotalSeconds?: number;
  penaltyRingIteration?: number;
  penaltyResetCount?: number;
}

let activeRememberedTeam: RememberedTeamInfo | null = null;
let activeSavedGameState: Partial<SavedGameState> = {};
const activeProgressMap = new Map<string, TeamProgressDoc>();
const activeTeamSessionTokens = new Map<string, string>();

export function setActiveTeamSession(tid: string, sessionToken: string): void {
  const cleanTid = tid.trim().toUpperCase();
  if (cleanTid && sessionToken) activeTeamSessionTokens.set(cleanTid, sessionToken);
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
  const tidKey = String(remembered?.tid || saved?.currentTeamTid || '').trim().toUpperCase();
  if (tidKey) {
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

export function wipeAllLocalGameStorage(newEpoch?: number, includeCatalogOverrides = false): void {
  activeSavedGameState = {};
  activeProgressMap.clear();
  activeNotebookMap.clear();
  activeHintMap.clear();
  if (includeCatalogOverrides) {
    activeRememberedTeam = null;
    teamsMemoryCache = null;
    localStorage.removeItem(STORAGE_KEYS.localCatalogOverrides);
  }
  try {
    localStorage.removeItem(STORAGE_KEYS.signedOutLock);
    localStorage.removeItem(STORAGE_KEYS.signedOutResume);
  } catch {
    // ignore storage errors
  }
  const targetEpoch = typeof newEpoch === 'number' && newEpoch >= 1 ? newEpoch : 1;
  localStorage.setItem(STORAGE_KEYS.gameEpoch, String(targetEpoch));
  void clearEpochProgressInIdb(targetEpoch, includeCatalogOverrides);
  void refreshSyncStatus();
}

export function wipeLocalSolvedDataOnly(newEpoch?: number): void {
  activeNotebookMap.clear();
  activeHintMap.clear();
  activeProgressMap.forEach((doc, key) => {
    activeProgressMap.set(key, {
      ...doc,
      score: 0,
      solved: [],
      unlocked: [],
      hintsUsed: [],
      currentPuzzle: 0,
      tabSwitches: 0,
      epoch: typeof newEpoch === 'number' && newEpoch >= 1 ? newEpoch : doc.epoch,
      updatedAt: new Date().toISOString(),
    });
  });
  const targetEpoch =
    typeof newEpoch === 'number' && newEpoch >= 1
      ? newEpoch
      : Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  localStorage.setItem(STORAGE_KEYS.gameEpoch, String(targetEpoch));
  void clearEpochProgressInIdb(targetEpoch, false);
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

function buildSupabaseProgressRow(progress: TeamProgressDoc): Record<string, unknown> {
  return {
    tid: String(progress.tid || '').trim().toUpperCase(),
    team_name: String(progress.teamName || '').trim(),
    email: progress.email ? normalizeEmail(progress.email) : null,
    mission: String(progress.mission || ''),
    language: String(progress.language || 'PYTHON'),
    session_id: String(progress.sessionId || ''),
    score: Number(progress.score || 0),
    solved: Array.isArray(progress.solved) ? progress.solved.map(Number) : [],
    unlocked: Array.isArray(progress.unlocked) ? progress.unlocked.map(Number) : [],
    hints_used: Array.isArray(progress.hintsUsed) ? progress.hintsUsed.map(Number) : [],
    current_puzzle: Math.max(0, Math.floor(Number(progress.currentPuzzle || 0))),
    tab_switches: Math.max(0, Math.floor(Number(progress.tabSwitches || 0))),
    total_solve_seconds: Math.max(0, Math.floor(Number(progress.totalSolveSeconds || 0))),
    epoch: Math.max(1, Math.floor(Number(progress.epoch || 1))),
    registered_at: progress.registeredAt || new Date().toISOString(),
    updated_at: progress.updatedAt || new Date().toISOString(),
  };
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
  teamProgress: TeamProgressDoc,
  sessionToken = reg.sessionToken || ''
): Promise<{
  epoch: number;
  teamState: Partial<TeamProgressDoc> | null;
}> {
  const client = getSupabaseClient();
  if (!client || !isBrowserOnline()) {
    throw new Error('Offline — registration saved locally in IndexedDB and queued for sync.');
  }

  // 1. Prefer idempotent PostgreSQL RPC with 1 jittered retry and AbortController cancellation (skip if known unmigrated)
  if (!unavailableRpcs.has('sync_registration_record')) {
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
                p_session_id: reg.sessionId,
                p_client_epoch: reg.epoch,
                p_session_token: sessionToken,
              })
              .abortSignal(signal),
          7500,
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
  }

  if (unavailableRpcs.has('sync_registration_record')) {
    throw new Error('Registration RPC is unavailable. Apply the current Supabase schema and retry.');
  }

  // Legacy direct-table fallback is disabled; registration requires the authoritative RPC.
  const [metaRes, progRes] = await withPromiseTimeout(
    Promise.all([
      client.from('game_meta').select('epoch').eq('id', 1).maybeSingle(),
      client.from('team_progress').select('*').eq('tid', reg.tid).maybeSingle(),
    ]),
    3500,
    'Supabase registration fallback check'
  );
  if (metaRes.error) throw new Error(metaRes.error.message);
  if (progRes.error) throw new Error(progRes.error.message);

  const remoteEpoch = Math.max(1, Math.floor(Number(metaRes.data?.epoch || reg.epoch)));
  const remoteProgRow = progRes.data as Record<string, unknown> | null;
  const remoteSameEpoch =
    remoteProgRow && Number(remoteProgRow.epoch || 1) === remoteEpoch
      ? {
          score: Number(remoteProgRow.score || 0),
          solved: Array.isArray(remoteProgRow.solved) ? remoteProgRow.solved.map(Number) : [],
          unlocked: Array.isArray(remoteProgRow.unlocked) ? remoteProgRow.unlocked.map(Number) : [],
          hintsUsed: Array.isArray(remoteProgRow.hints_used)
            ? remoteProgRow.hints_used.map(Number)
            : [],
          tabSwitches: Number(remoteProgRow.tab_switches || 0),
          currentPuzzle: Number(remoteProgRow.current_puzzle || 0),
          totalSolveSeconds: Number(remoteProgRow.total_solve_seconds || 0),
        }
      : null;

  const nowIso = new Date().toISOString();
  const ops: PromiseLike<{ error: { message: string } | null }>[] = [];

  if (!remoteSameEpoch) {
    ops.push(
      client
        .from('team_progress')
        .upsert(buildSupabaseProgressRow({ ...teamProgress, epoch: remoteEpoch }), {
          onConflict: 'tid',
        })
    );
  } else {
    ops.push(
      client
        .from('team_progress')
        .update({
          team_name: reg.teamName,
          email: reg.email,
          mission: reg.mission,
          language: toFirestoreLanguage(reg.language),
          session_id: reg.sessionId,
          updated_at: nowIso,
        })
        .eq('tid', reg.tid)
    );
  }

  ops.push(
    client.from('puzzle_logs').upsert(
      {
        id: `reg_${reg.tid}`,
        action: 'REGISTRATION',
        level: 'REG',
        tid: reg.tid,
        team_name: reg.teamName,
        email: reg.email,
        mission: reg.mission,
        language: toFirestoreLanguage(reg.language),
        session_id: reg.sessionId,
        puzzle_id: 0,
        linkid: '',
        status: 'REGISTERED',
        total_score: remoteSameEpoch?.score ?? teamProgress.score,
        unlocked_puzzles: (remoteSameEpoch?.unlocked ?? teamProgress.unlocked).join(','),
        solved_puzzles: (remoteSameEpoch?.solved ?? teamProgress.solved).join(','),
        epoch: remoteEpoch,
        client_timestamp: nowIso,
        last_active: nowIso,
        registered_at: teamProgress.registeredAt || nowIso,
      },
      { onConflict: 'id' }
    )
  );

  const results = await withPromiseTimeout(Promise.all(ops), 6000, 'Supabase registration upsert');
  const failed = results.find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);

  return { epoch: remoteEpoch, teamState: remoteSameEpoch };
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
    sessionToken: params.sessionToken,
    epoch: localEpoch,
    isValidated: true,
    status: 'pending',
    retryCount: existingReg?.retryCount ?? 0,
    createdAt: existingReg?.createdAt ?? now,
    updatedAt: now,
    syncedAt: existingReg?.syncedAt,
  };
  await saveRegistrationRecordIdb(regRecord);
  await refreshSyncStatus();
  params.onLocalReady?.({ epoch: localEpoch, teamProgress });

  if (!hasRemoteBackend() || !isBrowserOnline()) {
    regRecord =
      (await updateRegistrationStatusIdb(registrationId, 'failed', {
        lastError: 'Offline — registration saved locally in IndexedDB.',
      })) || regRecord;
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

    if (rRootId > 0 && rKeyDigest) {
      void rememberUnlockedStartRoot(effectiveEpoch, rRootId, rKeyDigest).catch(() => {});
    }

    if (effectiveEpoch > localEpoch) {
      localStorage.setItem(STORAGE_KEYS.gameEpoch, String(effectiveEpoch));
      const sameEffectiveLocal = storedProg && storedProg.epoch === effectiveEpoch ? storedProg : null;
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

      teamProgress = {
        ...teamProgress,
        epoch: effectiveEpoch,
        score:
          sameEffectiveLocal && sameEffectiveLocal.solved.length > rSolved.length
            ? Math.max(sameEffectiveLocal.score, typeof rState?.score === 'number' ? rState.score : 0)
            : typeof rState?.score === 'number'
              ? Math.max(sameEffectiveLocal?.score ?? 0, rState.score)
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
        gameplayState:
          rVersion >= (sameEffectiveLocal?.stateVersion ?? 0) && rGameplayState && typeof rGameplayState === 'object'
            ? rGameplayState
            : sameEffectiveLocal?.gameplayState,
        updatedAt: new Date().toISOString(),
      };
    } else if (rState) {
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

      teamProgress = {
        ...teamProgress,
        score:
          typeof rState.score === 'number' && rSolved.length >= teamProgress.solved.length
            ? Math.max(teamProgress.score, rState.score)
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
        gameplayState:
          rVersion >= (teamProgress.stateVersion ?? 0) && rGameplayState && typeof rGameplayState === 'object'
            ? rGameplayState
            : teamProgress.gameplayState,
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
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Database sync failed';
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
let flushInFlight = false;
let pendingImmediateFlush = false;
let batchRetryTimerId: number | null = null;
let eventFlushTimerId: number | null = null;
let consecutiveBatchFailures = 0;

function scheduleDelayedRetryIfNeeded(): void {
  if (batchRetryTimerId !== null) return;
  const syncCfg = getSyncConfig();
  const expFactor = Math.min(8, Math.pow(2, consecutiveBatchFailures));
  const jitter = 0.75 + Math.random() * 0.65;
  const delayMs = Math.min(45000, Math.round(syncCfg.baseBackoffMs * expFactor * jitter));
  batchRetryTimerId = window.setTimeout(() => {
    batchRetryTimerId = null;
    void flushPendingSubmissions();
  }, delayMs);
}

function scheduleCoalescedEventFlush(): void {
  if (!hasRemoteBackend() || !isBrowserOnline()) return;
  if (eventFlushTimerId !== null) return;
  const jitterMs = Math.floor(Math.random() * 700);
  eventFlushTimerId = window.setTimeout(() => {
    eventFlushTimerId = null;
    void flushPendingSubmissions();
  }, 1800 + jitterMs);
}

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
    try {
      const rpcRes = await withAbortableRpcTimeout(
        (signal) =>
          client
            .rpc('sync_submission_batch', {
              p_submissions: rpcPayload,
              p_session_id: rpcPayload[0]?.sessionId || '',
              p_session_token: activeTeamSessionTokens.get(String(rpcPayload[0]?.tid || '').trim().toUpperCase()) || '',
            })
            .abortSignal(signal),
        10000,
        'Supabase sync_submission_batch RPC'
      );

      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        recordSupabaseCallSuccess(Date.now() - startedAt);
        const outcomeMap = new Map<string, { ok: boolean; error?: string }>();
        (rpcRes.data as Array<{ submissionId?: string; ok?: boolean; error?: string }>).forEach(
          (row) => {
            if (row.submissionId) {
              outcomeMap.set(row.submissionId, {
                ok: Boolean(row.ok),
                error: row.error ? String(row.error) : undefined,
              });
            }
          }
        );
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
      recordSupabaseCallFailure(Date.now() - startedAt, msg, isTransientBackendError(msg));
      if (err instanceof Error && !err.message.toLowerCase().includes('function')) {
        return batch.map((b) => ({
          submissionId: b.submissionId,
          ok: false,
          error: err.message,
        }));
      }
    }
  }

  if (unavailableRpcs.has('sync_submission_batch')) {
    return batch.map((b) => ({
      submissionId: b.submissionId,
      ok: false,
      error: 'Submission RPC is unavailable. Apply the current Supabase schema and retry.',
    }));
  }

  // Legacy direct-table fallback is disabled; batch submissions require the authoritative RPC.
  const progMetaByTid = new Map<
    string,
    { createdAt: number; solvedCount: number; row: Record<string, unknown> }
  >();
  const logEntryById = new Map<
    string,
    { cleanLogRow: Record<string, unknown>; owners: string[]; isSolve: boolean; createdAt: number }
  >();
  const unkeyedLogs: Array<{ cleanLogRow: Record<string, unknown>; owners: string[] }> = [];

  batch.forEach((b) => {
    if (b.supabaseProgress) {
      const tidKey = b.tid.toUpperCase();
      const solvedCount = Array.isArray(b.supabaseProgress.solved)
        ? b.supabaseProgress.solved.length
        : 0;
      const prev = progMetaByTid.get(tidKey);
      if (
        !prev ||
        b.createdAt > prev.createdAt ||
        (b.createdAt === prev.createdAt && solvedCount >= prev.solvedCount)
      ) {
        progMetaByTid.set(tidKey, {
          createdAt: b.createdAt,
          solvedCount,
          row: buildSupabaseProgressRow(b.supabaseProgress),
        });
      }
    }
    if (b.supabaseLog) {
      const { submission_id: _omitSubId, ...cleanLogRow } = b.supabaseLog;
      const logId = cleanLogRow.id ? String(cleanLogRow.id) : '';
      const isSolve =
        b.action === 'SOLVED' ||
        b.statusValue === 'SOLVED' ||
        b.statusValue === 'REPEAT_SOLVE' ||
        b.statusValue === 'EXIT';
      if (!logId) {
        unkeyedLogs.push({ cleanLogRow, owners: [b.submissionId] });
      } else {
        const existing = logEntryById.get(logId);
        if (!existing) {
          logEntryById.set(logId, {
            cleanLogRow,
            owners: [b.submissionId],
            isSolve,
            createdAt: b.createdAt,
          });
        } else {
          existing.owners.push(b.submissionId);
          const shouldReplace =
            b.createdAt > existing.createdAt ||
            (b.createdAt === existing.createdAt && isSolve && !existing.isSolve);
          if (shouldReplace) {
            existing.cleanLogRow = cleanLogRow;
            existing.isSolve = isSolve;
            existing.createdAt = b.createdAt;
          }
        }
      }
    }
  });

  const progRows = Array.from(progMetaByTid.values()).map((entry) => entry.row);
  const mergedLogEntries = [...Array.from(logEntryById.values()), ...unkeyedLogs];
  const logRows = mergedLogEntries.map((entry) => entry.cleanLogRow);
  const logRowOwners = mergedLogEntries.map((entry) => entry.owners);

  const outcomes = new Map<string, { ok: boolean; error?: string }>();
  batch.forEach((b) => outcomes.set(b.submissionId, { ok: true }));

  if (progRows.length > 0) {
    let pRes = await withPromiseTimeout(
      client.from('team_progress').upsert(progRows, { onConflict: 'tid' }),
      8000,
      'Supabase batch team_progress'
    );
    if (pRes.error && /total_solve_seconds|column/i.test(pRes.error.message || '')) {
      const legacyProgRows = progRows.map(({ total_solve_seconds: _omit, ...rest }) => rest);
      pRes = await withPromiseTimeout(
        client.from('team_progress').upsert(legacyProgRows, { onConflict: 'tid' }),
        8000,
        'Supabase batch team_progress legacy'
      );
    }
    if (pRes.error) {
      return batch.map((b) => ({
        submissionId: b.submissionId,
        ok: false,
        error: pRes.error!.message,
      }));
    }
  }

  if (logRows.length > 0) {
    let lRes = await withPromiseTimeout(
      client.from('puzzle_logs').upsert(logRows, { onConflict: 'id' }),
      8000,
      'Supabase batch puzzle_logs'
    );
    if (lRes.error && /solve_seconds|column/i.test(lRes.error.message || '')) {
      const legacyLogRows = logRows.map(({ solve_seconds: _omit, ...rest }) => rest);
      lRes = await withPromiseTimeout(
        client.from('puzzle_logs').upsert(legacyLogRows, { onConflict: 'id' }),
        8000,
        'Supabase batch puzzle_logs legacy'
      );
    }
    if (lRes.error) {
      // Partial-batch isolation: try individual rows so one bad row doesn't block valid rows
      for (let i = 0; i < logRows.length; i++) {
        let single = await withPromiseTimeout(
          client.from('puzzle_logs').upsert(logRows[i], { onConflict: 'id' }),
          5000,
          'Supabase single row isolation'
        );
        if (single.error && /solve_seconds|column/i.test(single.error.message || '')) {
          const { solve_seconds: _omit, ...legacyRow } = logRows[i];
          single = await withPromiseTimeout(
            client.from('puzzle_logs').upsert(legacyRow, { onConflict: 'id' }),
            5000,
            'Supabase single row isolation legacy'
          );
        }
        if (single.error) {
          logRowOwners[i].forEach((ownerId) => {
            outcomes.set(ownerId, { ok: false, error: single.error!.message });
          });
        }
      }
    }
  }

  return batch.map((b) => ({
    submissionId: b.submissionId,
    ok: outcomes.get(b.submissionId)?.ok ?? false,
    error: outcomes.get(b.submissionId)?.error,
  }));
}

export async function flushPendingSubmissions(ignoreRetryBackoff = false): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
}> {
  if (!hasRemoteBackend() || !isBrowserOnline()) {
    return { processed: 0, succeeded: 0, failed: 0 };
  }
  if (flushInFlight) {
    if (ignoreRetryBackoff) {
      pendingImmediateFlush = true;
    }
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  const circuitGate = canAttemptSupabaseRequest();
  if (!circuitGate.allowed) {
    scheduleDelayedRetryIfNeeded();
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  const batchRate = await batchSyncLimiter.acquireOrWait('outbox_flush', ignoreRetryBackoff ? 1200 : 300);
  if (!batchRate.acquired) {
    scheduleDelayedRetryIfNeeded();
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  flushInFlight = true;
  let totalProcessed = 0;
  let totalSucceeded = 0;
  let totalFailed = 0;

  try {
    // 1. Always ensure pending registrations sync before puzzle submissions
    await retryPendingRegistrations();

    const syncCfg = getSyncConfig();
    if (ignoreRetryBackoff) {
      await recoverStuckSyncingSubmissionsIdb();
    }

    // Drain controlled batches (up to 5 batches per cycle; single batch while probing HALF_OPEN)
    const maxRounds = circuitGate.isProbe ? 1 : 5;
    for (let round = 0; round < maxRounds; round++) {
      const batch = await claimReadySubmissionsBatchIdb(
        syncCfg.batchSize,
        syncCfg.maxRetries
      );
      if (batch.length === 0) break;

      await refreshSyncStatus();

      let rawOutcomes: Array<{ submissionId: string; ok: boolean; error?: string }>;
      try {
        rawOutcomes = await dispatchSubmissionBatchToSupabase(batch);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Network error during batch sync';
        rawOutcomes = batch.map((b) => ({
          submissionId: b.submissionId,
          ok: false,
          error: errMsg,
        }));
      }

      const outcomes = rawOutcomes.map((o) => ({
        ...o,
        nonRetryable: !o.ok && isNonRetryableSubmissionError(o.error || ''),
      }));

      await markSubmissionsOutcomeIdb(outcomes);
      totalProcessed += outcomes.length;
      const okCount = outcomes.filter((o) => o.ok).length;
      totalSucceeded += okCount;
      totalFailed += outcomes.length - okCount;

      const hasTransientFailure = outcomes.some((o) => !o.ok && !o.nonRetryable);
      if (okCount === 0 && hasTransientFailure) {
        // Entire batch failed transiently -> stop and back off with jitter + circuit breaker
        consecutiveBatchFailures = Math.min(5, consecutiveBatchFailures + 1);
        scheduleDelayedRetryIfNeeded();
        break;
      }
      consecutiveBatchFailures = 0;
    }

    const currentEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
    await pruneExpiredSyncedCacheIdb(currentEpoch);
    await refreshSyncStatus();
  } finally {
    flushInFlight = false;
    if (pendingImmediateFlush) {
      pendingImmediateFlush = false;
      window.setTimeout(() => {
        void flushPendingSubmissions(true);
      }, 25);
    }
  }

  return { processed: totalProcessed, succeeded: totalSucceeded, failed: totalFailed };
}

export function startOutboxSyncLoop(): () => void {
  const syncCfg = getSyncConfig();
  let stopped = false;
  let loopTimerId: number | null = null;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (loopTimerId !== null) window.clearTimeout(loopTimerId);
    loopTimerId = window.setTimeout(() => {
      loopTimerId = null;
      if (stopped) return;
      void flushPendingSubmissions().finally(() => {
        const jitter = Math.floor((Math.random() - 0.5) * 8000);
        scheduleNext(Math.max(5000, syncCfg.syncIntervalMs + jitter));
      });
    }, delayMs);
  };

  const handleOnline = () => {
    void refreshSyncStatus();
    // Spread reconnect bursts across 300-2800ms across 300 devices
    window.setTimeout(() => {
      if (!stopped) {
        void flushPendingSubmissions(true);
        void flushPendingGameplayState();
      }
    }, 300 + Math.floor(Math.random() * 2500));
  };
  const handleOffline = () => {
    void refreshSyncStatus();
  };

  scheduleNext(1200 + Math.floor(Math.random() * 2600));

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    stopped = true;
    if (loopTimerId !== null) {
      window.clearTimeout(loopTimerId);
      loopTimerId = null;
    }
    if (batchRetryTimerId !== null) {
      window.clearTimeout(batchRetryTimerId);
      batchRetryTimerId = null;
    }
    if (eventFlushTimerId !== null) {
      window.clearTimeout(eventFlushTimerId);
      eventFlushTimerId = null;
    }
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  };
}

export async function recordPuzzleSolveToDb(params: {
  tid: string;
  teamName: string;
  mission: string;
  language: LanguageCode;
  sessionId: string;
  puzzle: Puzzle;
  submittedAnswer: string;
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
}): Promise<void> {
  if (!params.tid) return;
  const cleanTid = params.tid.trim().toUpperCase().slice(0, 32);
  const now = typeof params.solvedAt === 'number' && params.solvedAt > 0 ? params.solvedAt : Date.now();
  const nowIso = new Date(now).toISOString();
  const fsLang = toFirestoreLanguage(params.language);
  const wrongAttempts = Math.max(0, Math.floor(params.notebook?.wrongAttempts ?? 0));
  const rawPoints = Math.max(0, Number(params.puzzle.points || 0));
  const isExit = Boolean(params.isExit) || isExitAnswerInput(params.submittedAnswer);
  const wrongPenaltyTotal = Math.round(wrongAttempts * (rawPoints / 20) * 100) / 100;
  const repeatPenaltyTotal = Math.round(rawPoints * 100) / 100;
  const exitPenaltyTotal = Math.round(rawPoints * 3 * 100) / 100;
  // Strict priority (only ONE penalty applies, no stacking):
  // Exit Bypass (-3x) > Repeat Solve (-1x) > Wrong Answer (-5% per wrong attempt)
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

  const anchorId = params.repeat
    ? `${levelTag}_${cleanTid}_P${params.puzzle.id}_${isExit ? 'exit' : 'repeat'}_${submissionId}`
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
  const isRepeatEntryEvent = params.status === 'REPEAT_SOLVE';
  const anchorId =
    puzzleId > 0
      ? isRepeatEntryEvent
        ? `${levelTag}_${cleanTid}_P${puzzleId}_rep_${now}`
        : `${levelTag}_${cleanTid}_P${puzzleId}`
      : `evt_${cleanTid}_${submissionId}`;
  const dedupeKey = isRepeatEntryEvent
    ? `event::${cleanTid}::${params.epoch}::REPEAT_ENTRY::${puzzleId}::${now}`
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
    if (!canAttemptSupabaseRequest().allowed) return;
    if (!heartbeatLimiter.tryAcquire(cleanTid).allowed) return;

    if (!unavailableRpcs.has('set_team_current_puzzle') && sessionId) {
      void withPromiseTimeout(
        client.rpc('set_team_current_puzzle', {
          p_tid: cleanTid,
          p_session_id: sessionId,
          p_puzzle_id: cleanPid,
          p_session_token: activeTeamSessionTokens.get(cleanTid) || '',
        }),
        3500,
        'Supabase set_team_current_puzzle RPC'
      )
        .then((res) => {
          if (res.error && isRpcMissingError(res.error)) {
            markRpcUnavailable('set_team_current_puzzle');
          }
        })
        .catch(() => {
          // ignore transient offline update error
        });
      return;
    }

    if (unavailableRpcs.has('set_team_current_puzzle')) {
      void withPromiseTimeout(
        client
          .from('team_progress')
          .update({ current_puzzle: cleanPid, updated_at: nowIso })
          .eq('tid', cleanTid),
        3500,
        'Supabase update current_puzzle'
      ).catch(() => {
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

async function dispatchGameplayStateToSupabase(
  payload: SaveTeamGameplayStateParams & { stateVersion: number }
): Promise<void> {
  const cleanTid = payload.tid.trim().toUpperCase();
  if (!cleanTid || !isBrowserOnline() || !hasRemoteBackend()) {
    pendingGameplaySaveMap.set(cleanTid, payload);
    return;
  }
  const client = getSupabaseClient();
  if (!client || unavailableRpcs.has('save_team_gameplay_state')) {
    return;
  }

  try {
    const rpcRes = await withPromiseTimeout(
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
      }),
      4500,
      'Supabase save_team_gameplay_state RPC'
    );

    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('save_team_gameplay_state');
        pendingGameplaySaveMap.delete(cleanTid);
        return;
      }
      pendingGameplaySaveMap.set(cleanTid, payload);
      return;
    }

    const resData = rpcRes.data as { ok?: boolean; stateVersion?: number; epochMismatch?: boolean } | null;
    if (resData?.epochMismatch) {
      pendingGameplaySaveMap.delete(cleanTid);
      return;
    }
    if (resData?.stateVersion && Number(resData.stateVersion) > payload.stateVersion) {
      const existing = activeProgressMap.get(cleanTid);
      if (existing) {
        existing.stateVersion = Number(resData.stateVersion);
        await setSessionStateIdb(`progress:${cleanTid}`, existing).catch(() => {});
      }
    }
  } catch {
    pendingGameplaySaveMap.set(cleanTid, payload);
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
    gameplayState: params.gameplayState || sameEpochPrev?.gameplayState || {},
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
    const rpcRes = await withAbortableRpcTimeout(
      (signal) =>
        client
          .rpc('restore_team_gameplay_state', {
            p_tid: cleanTid,
            p_session_id: params.sessionId || '',
            p_client_epoch: localEpoch,
            p_session_token: activeTeamSessionTokens.get(cleanTid) || '',
          })
          .abortSignal(signal),
      5500,
      'Supabase restore_team_gameplay_state RPC'
    );

    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('restore_team_gameplay_state');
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
      gameplayState: remoteIsNewer
        ? (r.gameplayState || localEffective?.gameplayState || {})
        : (localEffective?.gameplayState || r.gameplayState || {}),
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
// ADMIN AUTHENTICATION (Server-Side RPC First) + TELEMETRY
// ==========================================
function getStoredAdminCredentials(passwordOverride?: string): { email: string; password: string } | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEYS.adminSessionKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { email?: string; password?: string };
      const email = normalizeEmail(parsed?.email);
      const password = String(passwordOverride || parsed?.password || '').trim();
      if (email && password) return { email, password };
    }
  } catch {
    // ignore storage read error
  }
  return null;
}

const ADMIN_VERIFICATION_CACHE_TTL_MS = 60_000;
const adminVerificationInFlight = new Map<string, Promise<boolean>>();

export async function verifyAdminCredentials(
  adminEmail: string,
  adminPassword: string,
  allowRecentVerifiedCache = false
): Promise<boolean> {
  const cleanEmail = normalizeEmail(adminEmail);
  const cleanPass = String(adminPassword || '').trim();
  if (!cleanEmail || !isValidEmail(cleanEmail) || !cleanPass) return false;

  const digest = sha256NormalizedHex(`${cleanEmail}::${cleanPass}`);
  const cacheKey = `admin_verified:${cleanEmail}`;
  if (allowRecentVerifiedCache) {
    const cached = await getSessionStateIdb<{ digest?: string; at?: number }>(cacheKey);
    if (
      cached?.digest === digest &&
      Number.isFinite(cached.at) &&
      Date.now() - Number(cached.at) <= ADMIN_VERIFICATION_CACHE_TTL_MS
    ) {
      return true;
    }
  }

  const requestKey = `${cleanEmail}:${digest}`;
  const existingRequest = adminVerificationInFlight.get(requestKey);
  if (existingRequest) return existingRequest;

  const verification = (async () => {
    const client = isBrowserOnline() ? getSupabaseClient() : null;
    if (!client) {
      throw new Error('Could not reach the admin sign-in server. Check your connection and try again.');
    }

    let rpcRes: { data: unknown; error: { code?: string; message?: string } | null };
    try {
      rpcRes = await withPromiseTimeout(
        client.rpc('verify_admin_login', {
          p_email: cleanEmail,
          p_password: cleanPass,
        }),
        4000,
        'Supabase verify_admin_login RPC'
      );
    } catch {
      throw new Error('Could not reach the admin sign-in server. Check your connection and try again.');
    }

    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        throw new Error('Admin sign-in is unavailable. Apply the current Supabase schema and reload.');
      }
      throw new Error('Could not reach the admin sign-in server. Check your connection and try again.');
    }
    if (typeof rpcRes.data !== 'boolean') {
      throw new Error('The admin sign-in server returned an invalid response. Please try again.');
    }

    if (rpcRes.data) {
      void setSessionStateIdb(cacheKey, { digest, at: Date.now() }).catch(() => {});
    }
    return rpcRes.data;
  })();

  adminVerificationInFlight.set(requestKey, verification);
  try {
    return await verification;
  } finally {
    if (adminVerificationInFlight.get(requestKey) === verification) {
      adminVerificationInFlight.delete(requestKey);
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
  epoch: number;
  registeredAt: string;
  updatedAt: string;
}

const ADMIN_LOG_SELECT_COLUMNS =
  'id,action,level,tid,team_name,email,mission,language,session_id,puzzle_id,linkid,status,wrong_attempts,tab_switches,hint_used,scan_count,points_earned,points_lost,points,total_score,solve_seconds,unlocked_puzzles,solved_puzzles,client_timestamp,last_active,registered_at,created_at';
const ADMIN_LOG_LEGACY_SELECT_COLUMNS =
  'id,action,level,tid,team_name,email,mission,language,session_id,puzzle_id,linkid,status,wrong_attempts,tab_switches,hint_used,scan_count,points_earned,points_lost,points,total_score,unlocked_puzzles,solved_puzzles,client_timestamp,last_active,registered_at,created_at';

const ADMIN_PROGRESS_SELECT_COLUMNS =
  'tid,team_name,email,mission,language,session_id,score,solved,unlocked,hints_used,current_puzzle,tab_switches,total_solve_seconds,epoch,registered_at,updated_at';
const ADMIN_PROGRESS_LEGACY_SELECT_COLUMNS =
  'tid,team_name,email,mission,language,session_id,score,solved,unlocked,hints_used,current_puzzle,tab_switches,epoch,registered_at,updated_at';

function normalizeAdminProgressRow(raw: Record<string, unknown>): AdminTeamProgressRow {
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
    epoch: Number(raw.epoch || 1) || 1,
    registeredAt: String(raw.registered_at || ''),
    updatedAt: String(raw.updated_at || ''),
  };
}

export function subscribeAdminRealtime(onChange: () => void): () => void {
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  if (!supabaseClient) return () => {};

  // Leading + trailing 5s throttle prevents 300 active teams from flooding fetchAdminLogs
  const MIN_GAP_MS = 5000;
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
  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  if (supabaseClient) {
    try {
      const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
      const adminCreds = getStoredAdminCredentials(adminKey);

      const cursorMs = Date.parse(lastAdminDeltaCursorIso || '');
      const overlapIso = Number.isNaN(cursorMs)
        ? new Date(Date.now() - 10000).toISOString()
        : new Date(Math.max(0, cursorMs - 4000)).toISOString();

      const PAGE_SIZE = 1000;
      const MAX_PAGES = 100;

      // 1. Prefer authenticated SECURITY DEFINER RPC in a single round-trip (RPC already queries game_meta)
      if (adminCreds && !unavailableRpcs.has('admin_fetch_logs')) {
        try {
          const initialNeedsFull =
            sinceRow <= 2 || !lastAdminDeltaCursorIso || lastAdminDeltaEpoch <= 0;

          const runAdminFetchRpc = async (sinceIsoParam: string | null) => {
            let resolvedEpoch = Math.max(localEpoch, lastAdminDeltaEpoch || localEpoch);
            let rpcProgress: AdminTeamProgressRow[] = [];
            const collectedRpcLogs: Record<string, unknown>[] = [];
            let used = false;

            for (let page = 0; page < MAX_PAGES; page++) {
              const startedAt = Date.now();
              const rpcRes = await withPromiseTimeout(
                supabaseClient.rpc('admin_fetch_logs', {
                  p_email: adminCreds.email,
                  p_password: adminCreds.password,
                  p_since_iso: sinceIsoParam,
                  p_offset: page * PAGE_SIZE,
                  p_limit: PAGE_SIZE,
                }),
                10000,
                'Supabase admin_fetch_logs RPC'
              );

              if (rpcRes.error) {
                if (isRpcMissingError(rpcRes.error)) {
                  markRpcUnavailable('admin_fetch_logs');
                  break;
                }
                recordSupabaseCallFailure(
                  Date.now() - startedAt,
                  rpcRes.error.message,
                  isTransientBackendError(rpcRes.error.message)
                );
                throw new Error(rpcRes.error.message);
              }

              recordSupabaseCallSuccess(Date.now() - startedAt);
              used = true;
              const payload = (rpcRes.data || {}) as {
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
        } catch (rpcErr) {
          if (rpcErr instanceof Error && /unauthorized/i.test(rpcErr.message)) {
            throw rpcErr;
          }
        }
      }

      // 2. Fallback (legacy pre-lockdown schema): epoch-indexed query on game_meta + team_progress + puzzle_logs
      const metaRes = await withPromiseTimeout(
        supabaseClient.from('game_meta').select('epoch').eq('id', 1).maybeSingle(),
        4000,
        'Supabase admin meta check'
      );
      if (metaRes.error) throw new Error(metaRes.error.message);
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
        primaryProgressQuery.order('updated_at', { ascending: false }).limit(2000),
        5000,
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
          legacyProgressQuery.order('updated_at', { ascending: false }).limit(2000),
          5000,
          'Supabase admin team_progress legacy'
        );
        progressError = legacyProgressRes.error;
        rawProgressData = legacyProgressRes.data;
      }

      const teamProgress = (!progressError && Array.isArray(rawProgressData)
        ? (rawProgressData as Record<string, unknown>[])
            .map(normalizeAdminProgressRow)
            .filter((r) => Boolean(r.tid))
        : []);

      const collected: Record<string, unknown>[] = [];
      let useLegacyLogCols = false;

      if (needsFullSnapshot) {
        for (let page = 0; page < MAX_PAGES; page++) {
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
              10000,
              legacy ? 'Supabase admin logs snapshot legacy' : 'Supabase admin logs snapshot'
            );
          let logsRes = await runLogsSnapshot(useLegacyLogCols);
          if (!useLegacyLogCols && logsRes.error && /solve_seconds|column/i.test(logsRes.error.message || '')) {
            useLegacyLogCols = true;
            logsRes = await runLogsSnapshot(true);
          }
          if (logsRes.error) throw new Error(logsRes.error.message);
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

      for (let page = 0; page < MAX_PAGES; page++) {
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
            8000,
            legacy ? 'Supabase admin logs delta legacy' : 'Supabase admin logs delta'
          );
        let deltaRes = await runLogsDelta(useLegacyLogCols);
        if (!useLegacyLogCols && deltaRes.error && /solve_seconds|column/i.test(deltaRes.error.message || '')) {
          useLegacyLogCols = true;
          deltaRes = await runLogsDelta(true);
        }
        if (deltaRes.error) throw new Error(deltaRes.error.message);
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
    } catch (err) {
      if (err instanceof Error && /unauthorized/i.test(err.message)) {
        throw err;
      }
      console.warn('[Supabase] Admin fetch fallback:', err);
    }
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

    const rpcRes = await withPromiseTimeout(
      supabaseClient.rpc('admin_reset_all_data', {
        p_email: adminCreds.email,
        p_password: adminCreds.password,
        p_clear_catalog: clearCustomCatalog,
      }),
      10000,
      'Supabase admin_reset_all_data RPC'
    );
    if (rpcRes.error) {
      if (isRpcMissingError(rpcRes.error)) {
        throw new Error('Supabase reset is not installed. Apply the current supabase/schema.sql, then retry.');
      }
      throw new Error(rpcRes.error.message);
    }
    if (typeof rpcRes.data !== 'number' || !Number.isFinite(rpcRes.data)) {
      throw new Error('Supabase reset returned an invalid response.');
    }
    nextEpoch = Math.max(1, Math.min(1000000, Math.floor(rpcRes.data)));
  }

  wipeAllLocalGameStorage(nextEpoch, clearCustomCatalog);
  return nextEpoch;
}

export async function adminNewStartSolvedOnly(
  adminKey: string,
  currentPuzzles: Puzzle[] = []
): Promise<number> {
  lastAdminDeltaEpoch = 0;
  lastAdminDeltaCursorIso = null;
  const curEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
  let nextEpoch = Math.min(1000000, curEpoch + 1);

  const supabaseClient = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (supabaseClient) {
    let handledViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_new_start_solved_only')) {
      try {
        const rpcRes = await withPromiseTimeout(
          supabaseClient.rpc('admin_new_start_solved_only', {
            p_email: adminCreds.email,
            p_password: adminCreds.password,
          }),
          10000,
          'Supabase admin_new_start_solved_only RPC'
        );
        if (!rpcRes.error && typeof rpcRes.data === 'number') {
          nextEpoch = Math.max(nextEpoch, Math.floor(rpcRes.data));
          handledViaRpc = true;
        } else if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('admin_new_start_solved_only');
          } else {
            throw new Error(rpcRes.error.message);
          }
        }
      } catch (err) {
        if (handledViaRpc === false && err instanceof Error && !isRpcMissingError({ message: err.message })) {
          throw err;
        }
      }
    }

    if (!handledViaRpc) {
      try {
        const [metaRes, remotePuzzlesRes] = await withPromiseTimeout(
          Promise.all([
            supabaseClient.from('game_meta').select('epoch').eq('id', 1).maybeSingle(),
            currentPuzzles.length === 0
              ? supabaseClient
                  .from('puzzles')
                  .select(
                    'id,linkid,next_puzzle_id,requires_start_code,start_code,level,points,pokemon_id,pokemon_name,attack_id,reveal_mode,location_clue'
                  )
              : Promise.resolve({ data: null, error: null }),
          ]),
          4500,
          'Supabase new start meta'
        );

        const remoteEpoch = Number(metaRes.data?.epoch || curEpoch);
        nextEpoch = Math.min(1000000, Math.max(nextEpoch, Math.floor(remoteEpoch) + 1));

        const effectivePuzzles: PuzzleSummary[] =
          currentPuzzles.length > 0
            ? currentPuzzles
            : Array.isArray(remotePuzzlesRes?.data)
              ? (remotePuzzlesRes.data as Record<string, unknown>[]).map((r) =>
                  mapSupabasePuzzleRow(r, false)
                )
              : [];
        const starterUnlocked = computeLocalUnlocked(effectivePuzzles, []);
        const nowIso = new Date().toISOString();

        const ops = await withPromiseTimeout(
          Promise.all([
            supabaseClient.from('puzzle_logs').delete().neq('action', 'REGISTRATION'),
            supabaseClient
              .from('puzzle_logs')
              .update({
                epoch: nextEpoch,
                total_score: 0,
                solved_puzzles: '',
                unlocked_puzzles: starterUnlocked.join(','),
                last_active: nowIso,
              })
              .eq('action', 'REGISTRATION'),
            supabaseClient
              .from('team_progress')
              .update({
                score: 0,
                solved: [],
                unlocked: starterUnlocked,
                hints_used: [],
                current_puzzle: 0,
                tab_switches: 0,
                epoch: nextEpoch,
                updated_at: nowIso,
              })
              .neq('tid', ''),
            supabaseClient
              .from('game_meta')
              .upsert({ id: 1, epoch: nextEpoch, updated_at: nowIso }, { onConflict: 'id' }),
          ]),
          10000,
          'Supabase new start'
        );
        const failed = ops.find((r) => r.error);
        if (failed?.error) throw new Error(failed.error.message);
      } catch (err) {
        console.warn('[Supabase] New Start error:', err);
        throw err instanceof Error ? err : new Error('Failed to clear solved data in Supabase.');
      }
    }
  }

  wipeLocalSolvedDataOnly(nextEpoch);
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
    const cleanEntry: TeamEntry = {
      tid,
      team,
      email: emails[0] || undefined,
      emails,
      securityKey,
      team_members: (e.team_members || []).map(String).filter(Boolean).slice(0, 12),
      isCustom: true,
    };
    overrides.teamsUpsert[tid] = cleanEntry;
    validNormalized.push(cleanEntry);
  });
  overrides.teamsDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client && validNormalized.length > 0) {
    let syncedViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_upsert_teams')) {
      let rpcWorked = true;
      for (let i = 0; i < validNormalized.length; i += 200) {
        const chunk = validNormalized.slice(i, i + 200).map(toSupabaseTeamRow);
        const rpcRes = await withPromiseTimeout(
          client.rpc('admin_upsert_teams', {
            p_email: adminCreds.email,
            p_password: adminCreds.password,
            p_rows: chunk,
          }),
          10000,
          'Supabase admin_upsert_teams RPC'
        );
        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('admin_upsert_teams');
            rpcWorked = false;
            break;
          }
          throw new Error(rpcRes.error.message);
        }
      }
      syncedViaRpc = rpcWorked;
    }

    if (!syncedViaRpc) {
      for (let i = 0; i < validNormalized.length; i += 200) {
        const chunk = validNormalized.slice(i, i + 200).map(toSupabaseTeamRow);
        const { error } = await withPromiseTimeout(
          client.from('teams').upsert(chunk, { onConflict: 'tid' }),
          10000,
          'Supabase upsert teams'
        );
        if (error) throw new Error(error.message);
      }
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

  await invalidateCatalogCacheIdb();
  await loadMergedTeams();
  return validNormalized.length;
}

export async function adminDeleteTeamCatalog(tid: string, adminKey: string): Promise<void> {
  const cleanTid = sanitizeCatalogId(tid.toUpperCase(), 32);
  if (!cleanTid) return;
  const overrides = readLocalOverrides();
  delete overrides.teamsUpsert[cleanTid];
  if (!overrides.teamsDelete.includes(cleanTid)) {
    overrides.teamsDelete.push(cleanTid);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    let handledViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_delete_team')) {
      const rpcRes = await withPromiseTimeout(
        client.rpc('admin_delete_team', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_tid: cleanTid,
        }),
        6000,
        'Supabase admin_delete_team RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_team');
      } else {
        throw new Error(rpcRes.error.message);
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('teams').delete().eq('tid', cleanTid),
        6000,
        'Supabase delete team'
      );
      if (error) throw new Error(error.message);
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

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
    const cleanEntry: MemeEntry = {
      memeid,
      ytlink,
      starttime: start,
      endtime: end > 0 && end < start ? start : end,
      isCustom: true,
    };
    overrides.memesUpsert[memeid] = cleanEntry;
    validNormalized.push(cleanEntry);
  });
  overrides.memesDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client && validNormalized.length > 0) {
    let handledViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_upsert_memes')) {
      const rpcRes = await withPromiseTimeout(
        client.rpc('admin_upsert_memes', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_rows: validNormalized.map(toSupabaseMemeRow),
        }),
        8000,
        'Supabase admin_upsert_memes RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_upsert_memes');
      } else {
        throw new Error(rpcRes.error.message);
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('memes').upsert(validNormalized.map(toSupabaseMemeRow), { onConflict: 'memeid' }),
        8000,
        'Supabase upsert memes'
      );
      if (error) throw new Error(error.message);
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

  await invalidateCatalogCacheIdb();
  return validNormalized.length;
}

export async function adminDeleteMemeCatalog(memeid: string, adminKey: string): Promise<void> {
  const cleanId = sanitizeCatalogId(memeid.toUpperCase(), 32);
  if (!cleanId) return;
  const overrides = readLocalOverrides();
  delete overrides.memesUpsert[cleanId];
  if (!overrides.memesDelete.includes(cleanId)) {
    overrides.memesDelete.push(cleanId);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    let handledViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_delete_meme')) {
      const rpcRes = await withPromiseTimeout(
        client.rpc('admin_delete_meme', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_memeid: cleanId,
        }),
        6000,
        'Supabase admin_delete_meme RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_meme');
      } else {
        throw new Error(rpcRes.error.message);
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('memes').delete().eq('memeid', cleanId),
        6000,
        'Supabase delete meme'
      );
      if (error) throw new Error(error.message);
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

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
    overrides.puzzlesUpsert[String(norm.id)] = norm;
    validNormalized.push(norm);
  });
  overrides.puzzlesDelete = Array.from(delSet);
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client && validNormalized.length > 0) {
    let syncedViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_upsert_puzzles')) {
      let rpcWorked = true;
      for (let i = 0; i < validNormalized.length; i += 100) {
        const chunk = validNormalized.slice(i, i + 100).map(toSupabasePuzzleRow);
        const rpcRes = await withPromiseTimeout(
          client.rpc('admin_upsert_puzzles', {
            p_email: adminCreds.email,
            p_password: adminCreds.password,
            p_rows: chunk,
          }),
          10000,
          'Supabase admin_upsert_puzzles RPC'
        );
        if (rpcRes.error) {
          if (isRpcMissingError(rpcRes.error)) {
            markRpcUnavailable('admin_upsert_puzzles');
            rpcWorked = false;
            break;
          }
          throw new Error(rpcRes.error.message);
        }
      }
      syncedViaRpc = rpcWorked;
    }

    if (!syncedViaRpc) {
      for (let i = 0; i < validNormalized.length; i += 100) {
        const chunk = validNormalized.slice(i, i + 100).map(toSupabasePuzzleRow);
        const { error } = await withPromiseTimeout(
          client.from('puzzles').upsert(chunk, { onConflict: 'id' }),
          10000,
          'Supabase upsert puzzles'
        );
        if (error) throw new Error(error.message);
      }
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

  await invalidateCatalogCacheIdb();
  return validNormalized.length;
}

export async function adminDeletePuzzleCatalog(id: number, adminKey: string): Promise<void> {
  const pid = Math.floor(Number(id));
  if (!pid || Number.isNaN(pid)) return;
  const overrides = readLocalOverrides();
  delete overrides.puzzlesUpsert[String(pid)];
  if (!overrides.puzzlesDelete.includes(pid)) {
    overrides.puzzlesDelete.push(pid);
  }
  overrides.catalogVersion += 1;
  writeLocalOverrides(overrides);

  const client = isBrowserOnline() ? getSupabaseClient() : null;
  const adminCreds = getStoredAdminCredentials(adminKey);
  if (client) {
    let handledViaRpc = false;
    if (adminCreds && !unavailableRpcs.has('admin_delete_puzzle')) {
      const rpcRes = await withPromiseTimeout(
        client.rpc('admin_delete_puzzle', {
          p_email: adminCreds.email,
          p_password: adminCreds.password,
          p_id: pid,
        }),
        6000,
        'Supabase admin_delete_puzzle RPC'
      );
      if (!rpcRes.error) {
        handledViaRpc = true;
      } else if (isRpcMissingError(rpcRes.error)) {
        markRpcUnavailable('admin_delete_puzzle');
      } else {
        throw new Error(rpcRes.error.message);
      }
    }
    if (!handledViaRpc) {
      const { error } = await withPromiseTimeout(
        client.from('puzzles').delete().eq('id', pid),
        6000,
        'Supabase delete puzzle'
      );
      if (error) throw new Error(error.message);
      await bumpSupabaseCatalogVersion(overrides.catalogVersion);
    }
  }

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
  let syncedTeams = 0;
  let syncedMemes = 0;
  let syncedPuzzles = 0;

  // Prefer authenticated SECURITY DEFINER RPCs when installed
  if (adminCreds && !unavailableRpcs.has('admin_upsert_teams')) {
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

  const localAdmins = await fetchJsonSafe<AdminCredential[]>('/data/admin.json', []);
  if (localAdmins.length > 0) {
    try {
      await withPromiseTimeout(
        client.from('admins').upsert(
          localAdmins.map((a) => ({
            email: normalizeEmail(a.email),
            password: String(a.password || '').trim(),
            updated_at: new Date().toISOString(),
          })),
          { onConflict: 'email' }
        ),
        8000,
        'Supabase push admins'
      );
    } catch {
      // admins table is intentionally locked down via RLS in hardened deployments
    }
  }

  const localMeta = getLocalGameMeta();
  await bumpSupabaseCatalogVersion(localMeta.catalogVersion + 1);
  await invalidateCatalogCacheIdb();
  return { teams: syncedTeams, memes: syncedMemes, puzzles: syncedPuzzles };
}
