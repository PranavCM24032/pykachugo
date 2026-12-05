export const config = {
  runtime: 'edge',
};

interface CachedPoolEntry {
  body: string;
  epoch: number;
  catalogVersion: number;
  expiresAt: number;
}

const CACHE_TTL_MS = 300_000;
const ALIAS_CACHE_TTL_MS = 25_000;
const STALE_FALLBACK_MAX_AGE_MS = 900_000;
const UPSTREAM_TIMEOUT_MS = 6000;
const ALIGNED_CACHE_CONTROL = 'public, max-age=30, s-maxage=300, stale-while-revalidate=3600';
const ALIAS_CACHE_CONTROL = 'public, max-age=5, s-maxage=25, stale-while-revalidate=60';
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const memoryCache = new Map<string, CachedPoolEntry>();
const latestByRootDigest = new Map<string, CachedPoolEntry>();
const inFlightRequests = new Map<
  string,
  Promise<{ status: number; body: string; cacheControl: string; cacheHeader: string }>
>();

function getEnvVar(name: string): string {
  const procEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return String(procEnv?.[name] || '').trim();
}

function parsePositiveInt(raw: string | null, fallback = 0): number {
  const parsed = Number(raw || '');
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.floor(parsed);
}

function setBoundedPoolCache(key: string, entry: CachedPoolEntry): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, entry);
  if (memoryCache.size > 120) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
}

function jsonResponse(body: string, status: number, cacheControl: string, cacheHeader: string): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Pool-Cache': cacheHeader,
    },
  });
}

const DEFAULT_SUPABASE_URL = 'https://gapgwryagjpwpyxkcxck.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_K-OIqMYg7Q9Aju3jPdtFuA_q2Ee42ci';

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse(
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
  ).replace(/\/+$/, '');
  const supabaseAnonKey =
    getEnvVar('SUPABASE_ANON_KEY') ||
    getEnvVar('SUPABASE_PUBLISHABLE_KEY') ||
    getEnvVar('VITE_SUPABASE_ANON_KEY') ||
    getEnvVar('VITE_SUPABASE_PUBLISHABLE_KEY') ||
    DEFAULT_SUPABASE_PUBLISHABLE_KEY;

  const url = new URL(request.url);
  const rootId = parsePositiveInt(url.searchParams.get('rootId'), 0);
  if (rootId < 1) {
    return jsonResponse(
      JSON.stringify({ error: 'Valid rootId is required' }),
      400,
      'no-store',
      'BYPASS'
    );
  }

  const rawDigest = String(url.searchParams.get('digest') || '').trim().toLowerCase();
  if (rawDigest && !SHA256_HEX_REGEX.test(rawDigest)) {
    return jsonResponse(
      JSON.stringify({ error: 'Invalid start code digest format' }),
      400,
      'no-store',
      'BYPASS'
    );
  }

  const reqEpoch = parsePositiveInt(url.searchParams.get('epoch'), 1);
  const reqVersion = parsePositiveInt(url.searchParams.get('v'), 1);
  const rootDigestKey = `${rootId}:${rawDigest}`;
  const cacheKey = `${reqEpoch}:${reqVersion}:${rootDigestKey}`;
  const now = Date.now();

  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    const alignedHit = cached.epoch === reqEpoch && cached.catalogVersion === reqVersion;
    return jsonResponse(
      cached.body,
      200,
      alignedHit ? ALIGNED_CACHE_CONTROL : ALIAS_CACHE_CONTROL,
      'HIT'
    );
  }

  let pending = inFlightRequests.get(cacheKey);
  if (!pending) {
    pending = (async () => {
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
            p_start_code_digest: rawDigest,
            p_tid: 'EDGE_CACHE',
          }),
          signal: controller.signal,
        });

        const rawText = await rpcRes.text();
        if (!rpcRes.ok) {
          const isAuthFail = rawText.toLowerCase().includes('invalid start key');
          if (!isAuthFail) {
            const fallbackStale = cached || latestByRootDigest.get(rootDigestKey);
            if (
              fallbackStale &&
              Date.now() - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS
            ) {
              return {
                status: 200,
                body: fallbackStale.body,
                cacheControl: 'no-store',
                cacheHeader: 'STALE',
              };
            }
          }
          const isMissing = rpcRes.status === 404 || rawText.includes('PGRST202');
          return {
            status: isMissing ? 501 : isAuthFail ? 403 : rpcRes.status >= 400 ? rpcRes.status : 502,
            body: rawText || JSON.stringify({ error: 'Upstream linked pool lookup failed' }),
            cacheControl: 'no-store',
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
        const versionAligned = authEpoch === reqEpoch && authVersion === reqVersion;

        if (hasPuzzles) {
          const updatedAt = Date.now();
          const exactKey = `${authEpoch}:${authVersion}:${rootDigestKey}`;
          const exactEntry: CachedPoolEntry = {
            body: rawText,
            epoch: authEpoch,
            catalogVersion: authVersion,
            expiresAt: updatedAt + CACHE_TTL_MS,
          };
          if (latestByRootDigest.size > 60 && !latestByRootDigest.has(rootDigestKey)) {
            const firstKey = latestByRootDigest.keys().next().value;
            if (firstKey) latestByRootDigest.delete(firstKey);
          }
          latestByRootDigest.set(rootDigestKey, exactEntry);
          setBoundedPoolCache(exactKey, exactEntry);
          if (cacheKey !== exactKey) {
            setBoundedPoolCache(cacheKey, {
              body: rawText,
              epoch: authEpoch,
              catalogVersion: authVersion,
              expiresAt: updatedAt + ALIAS_CACHE_TTL_MS,
            });
          }
        }

        return {
          status: 200,
          body: rawText,
          cacheControl: !hasPuzzles
            ? 'no-store'
            : versionAligned
              ? ALIGNED_CACHE_CONTROL
              : ALIAS_CACHE_CONTROL,
          cacheHeader: 'MISS',
        };
      } catch {
        const fallbackStale = cached || latestByRootDigest.get(rootDigestKey);
        if (
          fallbackStale &&
          Date.now() - fallbackStale.expiresAt < STALE_FALLBACK_MAX_AGE_MS
        ) {
          return {
            status: 200,
            body: fallbackStale.body,
            cacheControl: 'no-store',
            cacheHeader: 'STALE',
          };
        }
        return {
          status: 502,
          body: JSON.stringify({ error: 'Failed to reach upstream linked puzzle pool' }),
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
  return jsonResponse(result.body, result.status, result.cacheControl, result.cacheHeader);
}
