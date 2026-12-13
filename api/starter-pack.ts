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

const CACHE_TTL_MS = 120_000;
const ALIAS_CACHE_TTL_MS = 25_000;
const STALE_FALLBACK_MAX_AGE_MS = 900_000;
const UPSTREAM_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_BYTES = 4 * 1024 * 1024; // 4 MB UTF-16 budget per edge isolate
const MAX_IN_FLIGHT_KEYS = 64;
const ALIGNED_CACHE_CONTROL = 'public, max-age=15, s-maxage=120, stale-while-revalidate=600';
const ALIAS_CACHE_CONTROL = 'public, max-age=5, s-maxage=25, stale-while-revalidate=60';

const memoryCache = new Map<string, CachedEntry>();
let totalCacheBytes = 0;
let latestValidEntry: CachedEntry | null = null;
const inFlightRequests = new Map<
  string,
  Promise<{ status: number; body: string; etag?: string; cacheControl: string; cacheHeader: string }>
>();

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

function parsePositiveInt(raw: string | null, fallback = 1): number {
  const parsed = Math.floor(Number(raw || ''));
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return parsed;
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
}

function getLruEntry(key: string, now: number): CachedEntry | undefined {
  const entry = memoryCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt > now) {
    // True LRU promotion on fresh hit
    memoryCache.delete(key);
    memoryCache.set(key, entry);
  }
  return entry;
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
  if (cached && cached.expiresAt > now) {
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

  let pending = inFlightRequests.get(cacheKey);
  if (!pending) {
    if (
      inFlightRequests.size >= MAX_IN_FLIGHT_KEYS &&
      latestValidEntry &&
      latestValidEntry.epoch === reqEpoch &&
      latestValidEntry.catalogVersion === reqVersion
    ) {
      return buildResponse(
        request,
        latestValidEntry.body,
        200,
        'no-store',
        'STALE',
        latestValidEntry.etag
      );
    }

    pending = (async () => {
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
          const fallbackStale =
            cached?.epoch === reqEpoch && cached.catalogVersion === reqVersion
              ? cached
              : latestValidEntry?.epoch === reqEpoch && latestValidEntry.catalogVersion === reqVersion
                ? latestValidEntry
                : null;
          if (
            fallbackStale &&
            Date.now() - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS
          ) {
            return {
              status: 200,
              body: fallbackStale.body,
              etag: fallbackStale.etag,
              cacheControl: 'no-store',
              cacheHeader: 'STALE',
            };
          }
          const isMissing = rpcRes.status === 404 || rawText.includes('PGRST202');
          return {
            status: isMissing
              ? 501
              : rpcRes.status >= 400 && rpcRes.status < 500
                ? rpcRes.status
                : rpcRes.status === 503 || rpcRes.status === 504
                  ? rpcRes.status
                  : 502,
            body: JSON.stringify({ error: isMissing ? 'Starter pack RPC unavailable' : 'Upstream starter pack lookup failed' }),
            cacheControl: 'no-store',
            cacheHeader: 'BYPASS',
          };
        }

        const parsedRaw: unknown = JSON.parse(rawText);
        if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
          return {
            status: 502,
            body: JSON.stringify({ error: 'Invalid upstream starter pack payload' }),
            cacheControl: 'no-store',
            cacheHeader: 'BYPASS',
          };
        }
        const parsed = parsedRaw as {
          epoch?: number;
          catalogVersion?: number;
          puzzles?: unknown[];
        };
        const authEpoch = Math.max(1, Number(parsed.epoch || 1));
        const authVersion = Math.max(1, Number(parsed.catalogVersion || 1));
        const hasPuzzles = Array.isArray(parsed.puzzles) && parsed.puzzles.length > 0;
        const versionAligned = authEpoch === reqEpoch && authVersion === reqVersion;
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
          if (cacheKey !== exactKey) {
            setBoundedCache(
              cacheKey,
              {
                body: rawText,
                byteLength,
                etag,
                epoch: authEpoch,
                catalogVersion: authVersion,
                expiresAt: updatedAt + ALIAS_CACHE_TTL_MS,
              },
              updatedAt
            );
          }
        }

        return {
          status: 200,
          body: rawText,
          etag,
          cacheControl: !hasPuzzles
            ? 'no-store'
            : versionAligned
              ? ALIGNED_CACHE_CONTROL
              : ALIAS_CACHE_CONTROL,
          cacheHeader: 'MISS',
        };
      } catch {
        const fallbackStale =
          cached?.epoch === reqEpoch && cached.catalogVersion === reqVersion
            ? cached
            : latestValidEntry?.epoch === reqEpoch && latestValidEntry.catalogVersion === reqVersion
              ? latestValidEntry
              : null;
        if (
          fallbackStale &&
          Date.now() - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS
        ) {
          return {
            status: 200,
            body: fallbackStale.body,
            etag: fallbackStale.etag,
            cacheControl: 'no-store',
            cacheHeader: 'STALE',
          };
        }
        return {
          status: 503,
          body: JSON.stringify({ error: 'Failed to reach upstream starter pack service' }),
          cacheControl: 'no-store',
          cacheHeader: 'BYPASS',
        };
      } finally {
        clearTimeout(timeoutId);
        inFlightRequests.delete(cacheKey);
      }
    })();
    inFlightRequests.set(cacheKey, pending);
  }

  const result = await pending;
  return buildResponse(
    request,
    result.body,
    result.status,
    result.cacheControl,
    result.cacheHeader,
    result.etag
  );
}
