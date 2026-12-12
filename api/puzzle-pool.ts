import appConfig from '../data/config.json';

export const config = {
  runtime: 'edge',
};

interface CachedPoolEntry {
  body: string;
  byteLength: number;
  etag: string;
  epoch: number;
  catalogVersion: number;
  expiresAt: number;
}

const MAX_PUZZLE_ID_PARAM = 100_000_000_000;
const MAX_PARAM_VERSION = 1_000_000;
const CACHE_TTL_MS = 300_000;
const ALIAS_CACHE_TTL_MS = 25_000;
const STALE_FALLBACK_MAX_AGE_MS = 900_000;
const UPSTREAM_TIMEOUT_MS = 6000;
const MAX_POOL_ENTRIES = 96;
const MAX_ALIAS_ENTRIES = 32;
const MAX_POOL_BYTES = 8 * 1024 * 1024; // 8 MB UTF-16 budget per edge isolate
const MAX_LATEST_ENTRIES = 48;
const MAX_LATEST_BYTES = 4 * 1024 * 1024;
const MAX_IN_FLIGHT_KEYS = 128;
const MAX_BODY_BYTES = 2048;
const ALIGNED_CACHE_CONTROL = 'public, max-age=30, s-maxage=300, stale-while-revalidate=3600';
const ALIAS_CACHE_CONTROL = 'public, max-age=5, s-maxage=25, stale-while-revalidate=60';

interface UpstreamPoolResult {
  status: number;
  body: string;
  etag?: string;
  authEpoch?: number;
  authVersion?: number;
  hasPuzzles?: boolean;
  isAuthFail?: boolean;
  errorCacheControl?: string;
  cacheHeader: string;
}

const memoryCache = new Map<string, CachedPoolEntry>();
const aliasPoolCache = new Map<string, CachedPoolEntry>();
let totalPoolBytes = 0;
const latestByRootDigest = new Map<string, CachedPoolEntry>();
let totalLatestBytes = 0;
const inFlightRequests = new Map<string, Promise<UpstreamPoolResult>>();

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

function parsePositiveInt(raw: string | null, fallback = 0, max = MAX_PARAM_VERSION): number {
  const value = String(raw || '').trim();
  if (!/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(max, parsed);
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function computeWeakEtag(
  rootId: number,
  epoch: number,
  version: number,
  body: string
): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const shortHex = Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  return `W/"pp-${rootId}-${epoch}-${version}-${bytes.byteLength}-${shortHex}"`;
}

function etagMatches(request: Request, etag: string | undefined): boolean {
  if (!etag) return false;
  const header = request.headers.get('if-none-match');
  if (!header || header.length > 512) return false;
  const cleanTarget = etag.replace(/^W\//i, '').trim();
  return header.split(',').some((candidate) => {
    const trimmed = candidate.trim();
    return trimmed === '*' || trimmed === etag || trimmed.replace(/^W\//i, '') === cleanTarget;
  });
}

function deletePoolEntry(key: string): void {
  const existing = memoryCache.get(key);
  if (!existing) return;
  totalPoolBytes = Math.max(0, totalPoolBytes - existing.byteLength);
  memoryCache.delete(key);
}

function pruneExpiredPoolEntries(now: number): void {
  for (const [key, entry] of memoryCache.entries()) {
    if (now - entry.expiresAt >= STALE_FALLBACK_MAX_AGE_MS) {
      deletePoolEntry(key);
    }
  }
  for (const [key, entry] of aliasPoolCache.entries()) {
    if (entry.expiresAt <= now) {
      aliasPoolCache.delete(key);
    }
  }
}

function getLruPoolEntry(key: string, now: number): CachedPoolEntry | undefined {
  const entry = memoryCache.get(key);
  if (entry) {
    if (entry.expiresAt > now) {
      memoryCache.delete(key);
      memoryCache.set(key, entry);
    }
    return entry;
  }
  const alias = aliasPoolCache.get(key);
  if (alias && alias.expiresAt > now) {
    aliasPoolCache.delete(key);
    aliasPoolCache.set(key, alias);
    return alias;
  }
  return undefined;
}

function setBoundedPoolCache(key: string, entry: CachedPoolEntry, now: number): void {
  if (entry.byteLength > MAX_POOL_BYTES) return;
  deletePoolEntry(key);
  if (memoryCache.size >= MAX_POOL_ENTRIES || totalPoolBytes + entry.byteLength > MAX_POOL_BYTES) {
    pruneExpiredPoolEntries(now);
  }
  while (
    memoryCache.size >= MAX_POOL_ENTRIES ||
    (totalPoolBytes + entry.byteLength > MAX_POOL_BYTES && memoryCache.size > 0)
  ) {
    const oldestKey = memoryCache.keys().next().value;
    if (!oldestKey) break;
    deletePoolEntry(oldestKey);
  }
  memoryCache.set(key, entry);
  totalPoolBytes += entry.byteLength;
}

function setBoundedAliasPoolCache(key: string, entry: CachedPoolEntry, now: number): void {
  if (entry.byteLength > MAX_POOL_BYTES / 4) return;
  aliasPoolCache.delete(key);
  pruneExpiredPoolEntries(now);
  while (aliasPoolCache.size >= MAX_ALIAS_ENTRIES) {
    const oldestKey = aliasPoolCache.keys().next().value;
    if (!oldestKey) break;
    aliasPoolCache.delete(oldestKey);
  }
  aliasPoolCache.set(key, entry);
}

function setBoundedLatestEntry(key: string, entry: CachedPoolEntry): void {
  if (entry.byteLength > MAX_LATEST_BYTES) return;
  const existing = latestByRootDigest.get(key);
  if (existing) {
    totalLatestBytes = Math.max(0, totalLatestBytes - existing.byteLength);
    latestByRootDigest.delete(key);
  }
  while (
    latestByRootDigest.size >= MAX_LATEST_ENTRIES ||
    (totalLatestBytes + entry.byteLength > MAX_LATEST_BYTES && latestByRootDigest.size > 0)
  ) {
    const oldestKey = latestByRootDigest.keys().next().value;
    if (!oldestKey) break;
    const evicted = latestByRootDigest.get(oldestKey);
    if (evicted) totalLatestBytes = Math.max(0, totalLatestBytes - evicted.byteLength);
    latestByRootDigest.delete(oldestKey);
  }
  latestByRootDigest.set(key, entry);
  totalLatestBytes += entry.byteLength;
}

function buildResponse(
  request: Request,
  body: string,
  status: number,
  cacheControl: string,
  cacheHeader: string,
  etag?: string
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'Vary': 'Accept-Encoding',
    'X-Content-Type-Options': 'nosniff',
    'X-Pool-Cache': cacheHeader,
  };
  if (etag) {
    headers['ETag'] = etag;
  }
  if (status === 200 && etag && etagMatches(request, etag)) {
    headers['X-Pool-Cache'] = `${cacheHeader}-304`;
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status, headers });
}

const DEFAULT_SUPABASE_URL = String(appConfig?.supabase?.url || '').trim();
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = String(appConfig?.supabase?.publishableKey || '').trim();

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return buildResponse(
      request,
      JSON.stringify({ error: 'Method not allowed' }),
      405,
      'no-store',
      'BYPASS'
    );
  }

  const supabaseUrl = (
    getEnvVar('SUPABASE_URL') ||
    getEnvVar('VITE_SUPABASE_URL') ||
    DEFAULT_SUPABASE_URL
  )
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
  const supabaseAnonKey =
    getEnvVar('SUPABASE_ANON_KEY') ||
    getEnvVar('SUPABASE_PUBLISHABLE_KEY') ||
    getEnvVar('VITE_SUPABASE_ANON_KEY') ||
    getEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY') ||
    DEFAULT_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey || !isValidHttpUrl(supabaseUrl)) {
    return buildResponse(
      request,
      JSON.stringify({ error: 'Puzzle pool edge cache not configured' }),
      501,
      'no-store',
      'BYPASS'
    );
  }

  const url = new URL(request.url);
  let requestBody: { startCode?: unknown };
  try {
    const rawBody = await request.text();
    if (!rawBody || rawBody.length > MAX_BODY_BYTES) {
      return buildResponse(
        request,
        JSON.stringify({ error: 'JSON request body is empty or too large' }),
        400,
        'no-store',
        'BYPASS'
      );
    }
    const parsed = JSON.parse(rawBody) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return buildResponse(
        request,
        JSON.stringify({ error: 'JSON object request body is required' }),
        400,
        'no-store',
        'BYPASS'
      );
    }
    requestBody = parsed as { startCode?: unknown };
  } catch {
    return buildResponse(
      request,
      JSON.stringify({ error: 'JSON request body is required' }),
      400,
      'no-store',
      'BYPASS'
    );
  }

  const rawRootParam = url.searchParams.get('rootId');
  const rootText = String(rawRootParam || '').trim();
  const parsedRootRaw = /^\d+$/.test(rootText) ? Number(rootText) : 0;
  const rootId =
    Number.isSafeInteger(parsedRootRaw) &&
    parsedRootRaw >= 1 &&
    parsedRootRaw <= MAX_PUZZLE_ID_PARAM
      ? parsedRootRaw
      : 0;
  if (rootId < 1) {
    return buildResponse(
      request,
      JSON.stringify({ error: 'Valid rootId is required' }),
      400,
      'no-store',
      'BYPASS'
    );
  }

  const rawStartCode = String(requestBody.startCode || '').trim();
  if (rawStartCode.length > 256) {
    return buildResponse(
      request,
      JSON.stringify({ error: 'Start code is too long' }),
      400,
      'no-store',
      'BYPASS'
    );
  }

  const codeCacheKey = await sha256Hex(rawStartCode.toUpperCase());
  const reqEpoch = parsePositiveInt(url.searchParams.get('epoch'), 1);
  const reqVersion = parsePositiveInt(url.searchParams.get('v'), 1);
  const rootDigestKey = `${rootId}:${codeCacheKey}`;
  const cacheKey = `${reqEpoch}:${reqVersion}:${rootDigestKey}`;
  const now = Date.now();

  const cached = getLruPoolEntry(cacheKey, now);
  if (
    cached &&
    cached.expiresAt > now &&
    (cached.epoch > reqEpoch || (cached.epoch === reqEpoch && cached.catalogVersion >= reqVersion))
  ) {
    const alignedHit = cached.epoch === reqEpoch && cached.catalogVersion === reqVersion;
    return buildResponse(
      request,
      cached.body,
      200,
      alignedHit ? ALIGNED_CACHE_CONTROL : ALIAS_CACHE_CONTROL,
      'HIT',
      cached.etag
    );
  }

  // Coalesce concurrent upstream fetches across identical (rootId, startCode) regardless of ?epoch=&v=
  let pending = inFlightRequests.get(rootDigestKey);
  if (!pending) {
    if (inFlightRequests.size >= MAX_IN_FLIGHT_KEYS) {
      const latestForKey = latestByRootDigest.get(rootDigestKey);
      if (latestForKey && latestForKey.epoch === reqEpoch && latestForKey.catalogVersion === reqVersion) {
        return buildResponse(
          request,
          latestForKey.body,
          200,
          'no-store',
          'STALE',
          latestForKey.etag
        );
      }
      return buildResponse(
        request,
        JSON.stringify({ error: 'Puzzle pool edge cache is busy. Please retry.' }),
        503,
        'no-store',
        'BYPASS'
      );
    }

    pending = (async (): Promise<UpstreamPoolResult> => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      try {
        const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/get_linked_puzzle_pool`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${supabaseAnonKey}`,
          },
          body: JSON.stringify({
            p_root_id: rootId,
            p_start_code: rawStartCode,
            p_tid: 'EDGE_CACHE',
          }),
          signal: controller.signal,
        });

        const rawText = await rpcRes.text();
        if (!rpcRes.ok) {
          const isAuthFail = rawText.toLowerCase().includes('invalid start');
          const isMissing = rpcRes.status === 404 || rawText.includes('PGRST202');
          return {
            status: isMissing
              ? 501
              : isAuthFail
                ? 403
                : rpcRes.status >= 400 && rpcRes.status < 500
                  ? rpcRes.status
                  : rpcRes.status === 503 || rpcRes.status === 504
                    ? rpcRes.status
                    : 502,
            body: JSON.stringify({
              error: isMissing
                ? 'Linked puzzle pool RPC unavailable'
                : isAuthFail
                  ? 'Invalid start code'
                  : 'Upstream linked pool lookup failed',
            }),
            isAuthFail,
            errorCacheControl: 'no-store',
            cacheHeader: 'BYPASS',
          };
        }

        const parsed = JSON.parse(rawText) as {
          epoch?: number;
          catalogVersion?: number;
          puzzles?: unknown[];
        };
        const authEpoch = Math.max(1, Number(parsed.epoch || 1));
        const authVersion = Math.max(1, Number(parsed.catalogVersion || 1));
        const hasPuzzles = Array.isArray(parsed.puzzles) && parsed.puzzles.length > 0;
        const etag = hasPuzzles
          ? await computeWeakEtag(rootId, authEpoch, authVersion, rawText)
          : undefined;

        if (hasPuzzles && etag) {
          const updatedAt = Date.now();
          const byteLength = rawText.length * 2;
          const exactKey = `${authEpoch}:${authVersion}:${rootDigestKey}`;
          const exactEntry: CachedPoolEntry = {
            body: rawText,
            byteLength,
            etag,
            epoch: authEpoch,
            catalogVersion: authVersion,
            expiresAt: updatedAt + CACHE_TTL_MS,
          };
          setBoundedLatestEntry(rootDigestKey, exactEntry);
          setBoundedPoolCache(exactKey, exactEntry, updatedAt);
        }

        return {
          status: 200,
          body: rawText,
          etag,
          authEpoch,
          authVersion,
          hasPuzzles,
          cacheHeader: 'MISS',
        };
      } catch {
        return {
          status: 503,
          body: JSON.stringify({ error: 'Failed to reach upstream linked puzzle pool' }),
          errorCacheControl: 'no-store',
          cacheHeader: 'BYPASS',
        };
      } finally {
        clearTimeout(timeoutId);
        inFlightRequests.delete(rootDigestKey);
      }
    })();
    inFlightRequests.set(rootDigestKey, pending);
  }

  const result = await pending;
  if (result.status !== 200) {
    if (!result.isAuthFail) {
      const latestForRequest = latestByRootDigest.get(rootDigestKey);
      const fallbackStale =
        cached?.epoch === reqEpoch && cached.catalogVersion === reqVersion
          ? cached
          : latestForRequest?.epoch === reqEpoch && latestForRequest.catalogVersion === reqVersion
            ? latestForRequest
            : null;
      if (
        fallbackStale &&
        Date.now() - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS
      ) {
        return buildResponse(
          request,
          fallbackStale.body,
          200,
          'no-store',
          'STALE',
          fallbackStale.etag
        );
      }
    }
    return buildResponse(
      request,
      result.body,
      result.status,
      result.errorCacheControl || 'no-store',
      result.cacheHeader,
      result.etag
    );
  }

  const authEpoch = result.authEpoch ?? 1;
  const authVersion = result.authVersion ?? 1;
  const exactKey = `${authEpoch}:${authVersion}:${rootDigestKey}`;
  const isAtLeastRequested =
    authEpoch > reqEpoch || (authEpoch === reqEpoch && authVersion >= reqVersion);
  if (result.hasPuzzles && result.etag && cacheKey !== exactKey && isAtLeastRequested) {
    const aliasNow = Date.now();
    setBoundedAliasPoolCache(
      cacheKey,
      {
        body: result.body,
        byteLength: result.body.length * 2,
        etag: result.etag,
        epoch: authEpoch,
        catalogVersion: authVersion,
        expiresAt: aliasNow + ALIAS_CACHE_TTL_MS,
      },
      aliasNow
    );
  }

  const versionAligned = authEpoch === reqEpoch && authVersion === reqVersion;
  return buildResponse(
    request,
    result.body,
    200,
    !result.hasPuzzles || !isAtLeastRequested
      ? 'no-store'
      : versionAligned
        ? ALIGNED_CACHE_CONTROL
        : ALIAS_CACHE_CONTROL,
    result.cacheHeader,
    result.etag
  );
}
