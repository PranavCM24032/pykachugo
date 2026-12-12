import appConfig from '../data/config.json';

export const config = {
  runtime: 'edge',
};

interface CachedEntry {
  body: string;
  byteLength: number;
  etag: string;
  epoch: number;
  catalogVersion: number;
  expiresAt: number;
}

const MAX_PARAM_VERSION = 1_000_000;
const CACHE_TTL_MS = 120_000;
const ALIAS_CACHE_TTL_MS = 25_000;
const STALE_FALLBACK_MAX_AGE_MS = 900_000;
const UPSTREAM_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 32;
const MAX_ALIAS_ENTRIES = 16;
const MAX_CACHE_BYTES = 4 * 1024 * 1024; // 4 MB UTF-16 budget per edge isolate
const ALIGNED_CACHE_CONTROL = 'public, max-age=15, s-maxage=120, stale-while-revalidate=600';
const ALIAS_CACHE_CONTROL = 'public, max-age=5, s-maxage=25, stale-while-revalidate=60';

interface UpstreamFetchResult {
  status: number;
  body: string;
  etag?: string;
  authEpoch?: number;
  authVersion?: number;
  hasPuzzles?: boolean;
  errorCacheControl?: string;
  cacheHeader: string;
}

const memoryCache = new Map<string, CachedEntry>();
const aliasCache = new Map<string, CachedEntry>();
let totalCacheBytes = 0;
let latestValidEntry: CachedEntry | null = null;
let inFlightRefresh: Promise<UpstreamFetchResult> | null = null;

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

function parsePositiveInt(raw: string | null, fallback = 1, max = MAX_PARAM_VERSION): number {
  const parsed = Math.floor(Number(raw || ''));
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(max, parsed);
}

async function computeWeakEtag(epoch: number, version: number, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const shortHex = Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  return `W/"sp-${epoch}-${version}-${bytes.byteLength}-${shortHex}"`;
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

function deleteCacheEntry(key: string): void {
  const existing = memoryCache.get(key);
  if (!existing) return;
  totalCacheBytes = Math.max(0, totalCacheBytes - existing.byteLength);
  memoryCache.delete(key);
}

function pruneExpiredCache(now: number): void {
  for (const [key, entry] of memoryCache.entries()) {
    if (now - entry.expiresAt >= STALE_FALLBACK_MAX_AGE_MS) {
      deleteCacheEntry(key);
    }
  }
  for (const [key, entry] of aliasCache.entries()) {
    if (entry.expiresAt <= now) {
      aliasCache.delete(key);
    }
  }
}

function getLruEntry(key: string, now: number): CachedEntry | undefined {
  const entry = memoryCache.get(key);
  if (entry) {
    if (entry.expiresAt > now) {
      memoryCache.delete(key);
      memoryCache.set(key, entry);
    }
    return entry;
  }
  const alias = aliasCache.get(key);
  if (alias && alias.expiresAt > now) {
    aliasCache.delete(key);
    aliasCache.set(key, alias);
    return alias;
  }
  return undefined;
}

function setBoundedCache(key: string, entry: CachedEntry, now: number): void {
  if (entry.byteLength > MAX_CACHE_BYTES) return;
  deleteCacheEntry(key);
  if (memoryCache.size >= MAX_CACHE_ENTRIES || totalCacheBytes + entry.byteLength > MAX_CACHE_BYTES) {
    pruneExpiredCache(now);
  }
  while (
    memoryCache.size >= MAX_CACHE_ENTRIES ||
    (totalCacheBytes + entry.byteLength > MAX_CACHE_BYTES && memoryCache.size > 0)
  ) {
    const oldestKey = memoryCache.keys().next().value;
    if (!oldestKey) break;
    deleteCacheEntry(oldestKey);
  }
  memoryCache.set(key, entry);
  totalCacheBytes += entry.byteLength;
}

function setBoundedAliasCache(key: string, entry: CachedEntry, now: number): void {
  if (entry.byteLength > MAX_CACHE_BYTES / 2) return;
  aliasCache.delete(key);
  pruneExpiredCache(now);
  while (aliasCache.size >= MAX_ALIAS_ENTRIES) {
    const oldestKey = aliasCache.keys().next().value;
    if (!oldestKey) break;
    aliasCache.delete(oldestKey);
  }
  aliasCache.set(key, entry);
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
    'X-Starter-Cache': cacheHeader,
  };
  if (etag) {
    headers['ETag'] = etag;
  }
  if (status === 200 && etag && etagMatches(request, etag)) {
    headers['X-Starter-Cache'] = `${cacheHeader}-304`;
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status, headers });
  }
  return new Response(body, { status, headers });
}

const DEFAULT_SUPABASE_URL = String(appConfig?.supabase?.url || '').trim();
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = String(appConfig?.supabase?.publishableKey || '').trim();

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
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
      JSON.stringify({ error: 'Starter pack edge cache not configured' }),
      501,
      'no-store',
      'BYPASS'
    );
  }

  const url = new URL(request.url);
  const reqEpoch = parsePositiveInt(url.searchParams.get('epoch'), 1);
  const reqVersion = parsePositiveInt(url.searchParams.get('v'), 1);
  const cacheKey = `${reqEpoch}:${reqVersion}`;
  const now = Date.now();

  const cached = getLruEntry(cacheKey, now);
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

  if (!inFlightRefresh) {
    inFlightRefresh = (async (): Promise<UpstreamFetchResult> => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      try {
        const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/get_starter_puzzle_pack`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${supabaseAnonKey}`,
          },
          body: JSON.stringify({
            p_tid: 'EDGE_CACHE',
            p_session_id: 'EDGE_CACHE',
          }),
          signal: controller.signal,
        });

        const rawText = await rpcRes.text();
        if (!rpcRes.ok) {
          const isMissing = rpcRes.status === 404 || rawText.includes('PGRST202');
          return {
            status: isMissing
              ? 501
              : rpcRes.status >= 400 && rpcRes.status < 500
                ? rpcRes.status
                : rpcRes.status === 503 || rpcRes.status === 504
                  ? rpcRes.status
                  : 502,
            body: JSON.stringify({
              error: isMissing ? 'Starter pack RPC unavailable' : 'Upstream starter pack lookup failed',
            }),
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
        const etag = hasPuzzles ? await computeWeakEtag(authEpoch, authVersion, rawText) : undefined;

        if (hasPuzzles && etag) {
          const updatedAt = Date.now();
          const byteLength = rawText.length * 2;
          const exactKey = `${authEpoch}:${authVersion}`;
          const exactEntry: CachedEntry = {
            body: rawText,
            byteLength,
            etag,
            epoch: authEpoch,
            catalogVersion: authVersion,
            expiresAt: updatedAt + CACHE_TTL_MS,
          };
          latestValidEntry = exactEntry;
          setBoundedCache(exactKey, exactEntry, updatedAt);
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
          body: JSON.stringify({ error: 'Failed to reach upstream starter pack service' }),
          errorCacheControl: 'no-store',
          cacheHeader: 'BYPASS',
        };
      } finally {
        clearTimeout(timeoutId);
        inFlightRefresh = null;
      }
    })();
  }

  const result = await inFlightRefresh;
  if (result.status !== 200) {
    const staleAt = Date.now();
    const fallbackStale =
      cached?.epoch === reqEpoch && cached.catalogVersion === reqVersion
        ? cached
        : latestValidEntry?.epoch === reqEpoch && latestValidEntry.catalogVersion === reqVersion
          ? latestValidEntry
          : null;
    if (fallbackStale && staleAt - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS) {
      return buildResponse(
        request,
        fallbackStale.body,
        200,
        'no-store',
        'STALE',
        fallbackStale.etag
      );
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
  const exactKey = `${authEpoch}:${authVersion}`;
  const isAtLeastRequested =
    authEpoch > reqEpoch || (authEpoch === reqEpoch && authVersion >= reqVersion);
  if (result.hasPuzzles && result.etag && cacheKey !== exactKey && isAtLeastRequested) {
    const aliasNow = Date.now();
    setBoundedAliasCache(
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
