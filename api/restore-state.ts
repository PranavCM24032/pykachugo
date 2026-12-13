import appConfig from '../data/config.json';

export const config = {
  runtime: 'edge',
};

const UPSTREAM_TIMEOUT_MS = 6000;
const MAX_BODY_BYTES = 4096;
const MAX_IN_FLIGHT_KEYS = 128;

interface ActivePenaltySnapshot {
  visible: boolean;
  remainingMs: number;
  totalSeconds: number;
  ringIteration: number;
  resetCount: number;
  updatedAt?: number;
}

interface BasicPenaltySummary {
  wrongAttempts: number;
  pointsLost: number;
  tabSwitches: number;
  hintCount: number;
  lastSolveRepeatPenaltyPoints: number;
  activePenalty: ActivePenaltySnapshot | null;
}

interface BasicResumePayload {
  tid: string;
  teamName: string;
  mission: string;
  language: string;
  score: number;
  solved: number[];
  unlocked: number[];
  queue: number[];
  hintsUsed: number[];
  penalty: BasicPenaltySummary;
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
  email?: string;
  sessionId?: string;
  gameplayState?: Record<string, unknown>;
}

const inFlightRequests = new Map<string, Promise<{ status: number; body: string }>>();

function getEnvVar(name: string): string {
  const procEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return String(procEnv?.[name] || '').trim();
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function normalizePositiveIntList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const num = Math.floor(Number(item));
    if (Number.isSafeInteger(num) && num >= 1 && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  }
  return out;
}

function normalizeMapPartIndexList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' && (typeof item !== 'string' || item.trim() === '')) continue;
    const idx = Number(item);
    if (Number.isInteger(idx) && idx >= 0 && idx < 20 && !seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  return out.sort((a, b) => a - b);
}

function sanitizePositiveInt(raw: unknown, fallback = 0): number {
  const num = Math.floor(Number(raw));
  if (!Number.isSafeInteger(num) || num < 0) return fallback;
  return num;
}

function sanitizeNumber(raw: unknown, fallback = 0): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

function sanitizeSignedNumber(raw: unknown, fallback = 0): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(num * 100) / 100;
}

function sanitizeSignedInt(raw: unknown, min: number, max: number, fallback = 0): number {
  const num = Math.trunc(Number(raw));
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function buildJsonResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private, max-age=0',
      'Pragma': 'no-cache',
      'Vary': 'Authorization, Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function extractBearerToken(request: Request): string {
  const auth = request.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

function isUnauthorizedMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('unauthorized') || lower.includes('invalid session') || lower.includes('expired');
}

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Method not allowed. Use POST.' }),
      405
    );
  }

  const defaultSupabaseUrl = String(appConfig?.supabase?.url || '').trim();
  const defaultSupabaseKey = String(appConfig?.supabase?.publishableKey || '').trim();

  const supabaseUrl = (
    getEnvVar('SUPABASE_URL') ||
    getEnvVar('VITE_SUPABASE_URL') ||
    defaultSupabaseUrl
  )
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');

  const supabaseAnonKey =
    getEnvVar('SUPABASE_ANON_KEY') ||
    getEnvVar('SUPABASE_PUBLISHABLE_KEY') ||
    getEnvVar('VITE_SUPABASE_ANON_KEY') ||
    getEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY') ||
    getEnvVar('VITE_SUPABASE_KEY') ||
    defaultSupabaseKey;

  if (!supabaseUrl || !supabaseAnonKey || !isValidHttpUrl(supabaseUrl)) {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Restore service is not configured.' }),
      503
    );
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Invalid request body.' }),
      400
    );
  }

  if (!rawText || rawText.length > MAX_BODY_BYTES) {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Request body is empty or too large.' }),
      400
    );
  }

  let parsedBody: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object');
    }
    parsedBody = parsed as Record<string, unknown>;
  } catch {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Request body must be valid JSON.' }),
      400
    );
  }

  const tid = String(parsedBody.tid || '')
    .trim()
    .toUpperCase();
  const sessionId = String(parsedBody.sessionId || '').trim();
  const sessionToken =
    String(parsedBody.sessionToken || '').trim() || extractBearerToken(request);
  const clientEpoch = Math.max(1, sanitizePositiveInt(parsedBody.epoch, 1));
  const mode = String(parsedBody.mode || 'basic').trim().toLowerCase() === 'full' ? 'full' : 'basic';

  if (!tid || !/^[A-Z0-9_-]{1,32}$/.test(tid)) {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Valid team ID (tid) is required.' }),
      400
    );
  }

  if (!sessionId || sessionId.length > 128 || !sessionToken || sessionToken.length > 256) {
    return buildJsonResponse(
      JSON.stringify({ ok: false, error: 'Valid sessionId and sessionToken are required.' }),
      401
    );
  }

  // Deduplicate concurrent restore requests only when tid, sessionId, AND token digest all match
  const tokenBytes = new TextEncoder().encode(sessionToken);
  const tokenHashBuf = await crypto.subtle.digest('SHA-256', tokenBytes);
  const tokenHashHex = Array.from(new Uint8Array(tokenHashBuf).slice(0, 12), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  const dedupKey = `${tid}:${sessionId}:${tokenHashHex}:${clientEpoch}:${mode}`;
  const existingInFlight = inFlightRequests.get(dedupKey);
  if (existingInFlight) {
    const result = await existingInFlight;
    return buildJsonResponse(result.body, result.status);
  }

  const fetchPromise = (async (): Promise<{ status: number; body: string }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const upstreamRes = await fetch(
        `${supabaseUrl}/rest/v1/rpc/restore_team_gameplay_state`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'apikey': supabaseAnonKey,
            'Authorization': `Bearer ${supabaseAnonKey}`,
          },
          body: JSON.stringify({
            p_tid: tid,
            p_session_id: sessionId,
            p_client_epoch: clientEpoch,
            p_session_token: sessionToken,
          }),
          signal: controller.signal,
        }
      );

      const upstreamText = await upstreamRes.text();
      if (!upstreamRes.ok) {
        if (upstreamRes.status === 401 || upstreamRes.status === 403 || isUnauthorizedMessage(upstreamText)) {
          return {
            status: 401,
            body: JSON.stringify({ ok: false, error: 'Unauthorized or expired team session.' }),
          };
        }
        return {
          status: 503,
          body: JSON.stringify({ ok: false, error: 'Unable to restore team progress right now.' }),
        };
      }

      let data: Record<string, unknown> | null = null;
      try {
        const parsedUpstream: unknown = JSON.parse(upstreamText);
        if (!parsedUpstream || typeof parsedUpstream !== 'object' || Array.isArray(parsedUpstream)) {
          return {
            status: 502,
            body: JSON.stringify({ ok: false, error: 'Invalid response from progress store.' }),
          };
        }
        data = parsedUpstream as Record<string, unknown>;
      } catch {
        return {
          status: 502,
          body: JSON.stringify({ ok: false, error: 'Invalid response from progress store.' }),
        };
      }

      const epoch = Math.max(1, sanitizePositiveInt(data?.epoch, clientEpoch));
      const found = Boolean(data?.found && data?.teamState && typeof data.teamState === 'object');
      if (!found) {
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            found: false,
            epoch,
            resume: null,
          }),
        };
      }

      const state = data.teamState as Record<string, unknown>;
      const solved = normalizePositiveIntList(state.solved);
      const solvedSet = new Set(solved);
      const unlocked = normalizePositiveIntList(state.unlocked);
      const hintsUsed = normalizePositiveIntList(state.hintsUsed);
      const currentPuzzle = sanitizePositiveInt(state.currentPuzzle, 0);
      const tabSwitches = sanitizePositiveInt(state.tabSwitches, 0);

      // Prefer server-computed pending queue if present, otherwise derive from unlocked - solved
      const rpcQueue = normalizePositiveIntList(state.queue).filter((id) => !solvedSet.has(id));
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
        rawPenaltyObj.activePenalty && typeof rawPenaltyObj.activePenalty === 'object' && !Array.isArray(rawPenaltyObj.activePenalty)
          ? (rawPenaltyObj.activePenalty as Record<string, unknown>)
          : rawGameplay.penalty && typeof rawGameplay.penalty === 'object' && !Array.isArray(rawGameplay.penalty)
            ? (rawGameplay.penalty as Record<string, unknown>)
            : null;

      let activePenalty: ActivePenaltySnapshot | null = null;
      if (rawActive) {
        const updatedAtMs = sanitizePositiveInt(rawActive.updatedAt, 0);
        const rawRemaining = sanitizePositiveInt(rawActive.remainingMs, 0);
        const elapsedMs = updatedAtMs > 0 ? Math.max(0, Date.now() - updatedAtMs) : 0;
        const adjustedRemaining = Math.max(0, rawRemaining - elapsedMs);
        if (Boolean(rawActive.visible) && adjustedRemaining > 0) {
          activePenalty = {
            visible: true,
            remainingMs: adjustedRemaining,
            totalSeconds: Math.max(1, sanitizePositiveInt(rawActive.totalSeconds, 1)),
            ringIteration: sanitizePositiveInt(rawActive.ringIteration, 0),
            resetCount: sanitizePositiveInt(rawActive.resetCount, 0),
            updatedAt: Date.now(),
          };
        }
      }

      const penalty: BasicPenaltySummary = {
        wrongAttempts: sanitizePositiveInt(rawPenaltyObj.wrongAttempts, 0),
        pointsLost: sanitizeNumber(rawPenaltyObj.pointsLost, 0),
        tabSwitches: Math.max(tabSwitches, sanitizePositiveInt(rawPenaltyObj.tabSwitches, 0)),
        hintCount: Math.max(hintsUsed.length, sanitizePositiveInt(rawPenaltyObj.hintCount, 0)),
        lastSolveRepeatPenaltyPoints: sanitizeNumber(
          rawPenaltyObj.lastSolveRepeatPenaltyPoints ?? rawGameplay.lastSolveRepeatPenaltyPoints,
          0
        ),
        activePenalty,
      };

      const rawTimerStart = Number(
        state.timerStartedAt ?? state.globalTimerStartedAt ?? rawGameplay.globalTimerStartedAt
      );
      const globalTimerStartedAt =
        Number.isFinite(rawTimerStart) && rawTimerStart > 0 ? Math.floor(rawTimerStart) : null;
      const teamTimerOffsetSeconds = sanitizeSignedInt(
        state.timerOffsetSeconds ?? state.teamTimerOffsetSeconds,
        -86400,
        86400,
        0
      );
      const globalTimerSession = sanitizePositiveInt(
        state.timerSession ?? state.globalTimerSession ?? rawGameplay.globalTimerSession,
        0
      );
      const rawServerNow = Number(state.serverNowMs ?? data.serverNowMs);
      const serverNowMs =
        Number.isFinite(rawServerNow) && rawServerNow > 0 ? Math.floor(rawServerNow) : Date.now();

      const collectedMapPuzzles = normalizePositiveIntList(rawGameplay.collectedMapPuzzles);
      const unlockedMapParts = normalizeMapPartIndexList(rawGameplay.unlockedMapParts);
      const mapCompleted = Boolean(rawGameplay.mapCompleted);

      const resume: BasicResumePayload = {
        tid: String(state.tid || tid).trim().toUpperCase(),
        teamName: String(state.teamName || '').trim(),
        mission: String(state.mission || '').trim(),
        language: String(state.language || '').trim(),
        score: sanitizeSignedNumber(state.score, 0),
        solved,
        unlocked,
        queue,
        hintsUsed,
        penalty,
        currentPuzzle,
        currentStep: String(state.currentStep || '2').trim() || '2',
        starterRootId: sanitizePositiveInt(state.starterRootId, 0),
        starterKeyDigest: String(state.starterKeyDigest || '').trim(),
        totalSolveSeconds: sanitizeNumber(state.totalSolveSeconds, 0),
        tabSwitches: penalty.tabSwitches,
        stateVersion: Math.max(1, sanitizePositiveInt(state.stateVersion, 1)),
        globalTimerStartedAt,
        teamTimerOffsetSeconds,
        globalTimerSession,
        collectedMapPuzzles,
        unlockedMapParts,
        mapCompleted,
        serverNowMs,
        updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : null,
      };

      if (mode === 'full') {
        resume.email = String(state.email || '').trim().toLowerCase();
        resume.sessionId = String(state.sessionId || sessionId).trim();
        resume.gameplayState =
          state.gameplayState && typeof state.gameplayState === 'object' && !Array.isArray(state.gameplayState)
            ? (state.gameplayState as Record<string, unknown>)
            : {};
      }

      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          found: true,
          epoch,
          resume,
        }),
      };
    } catch {
      return {
        status: 503,
        body: JSON.stringify({ ok: false, error: 'Restore request timed out. Please try again.' }),
      };
    } finally {
      clearTimeout(timeoutId);
      inFlightRequests.delete(dedupKey);
    }
  })();

  if (inFlightRequests.size < MAX_IN_FLIGHT_KEYS) {
    inFlightRequests.set(dedupKey, fetchPromise);
  }

  const result = await fetchPromise;
  return buildJsonResponse(result.body, result.status);
}
