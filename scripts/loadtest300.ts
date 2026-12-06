import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Window } from 'happy-dom';
import 'fake-indexeddb/auto';
import { createClient } from '@supabase/supabase-js';

// Load .env / .env.local into process.env BEFORE importing Edge handlers or client modules
for (const envName of ['.env.local', '.env']) {
  const envPath = path.resolve(process.cwd(), envName);
  if (!fs.existsSync(envPath)) continue;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[k]) process.env[k] = v;
  }
}

import { getSupabaseAnonKey, getSupabaseUrl } from '../src/services/supabaseClient';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || getSupabaseUrl();
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || getSupabaseAnonKey();
if (!process.env.VITE_SUPABASE_URL) process.env.VITE_SUPABASE_URL = SUPABASE_URL;
if (!process.env.VITE_SUPABASE_ANON_KEY) process.env.VITE_SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error('Missing Supabase URL or publishable/anon key');
}

const ADMIN_EMAIL = process.env.LOADTEST_ADMIN_EMAIL || '';
const ADMIN_PASS = process.env.LOADTEST_ADMIN_PASSWORD || '';
if (!ADMIN_EMAIL || !ADMIN_PASS) {
  throw new Error('Set LOADTEST_ADMIN_EMAIL and LOADTEST_ADMIN_PASSWORD for the load test');
}
const LOADTEST_PLAYER_EMAIL = process.env.LOADTEST_PLAYER_EMAIL || '';
const LOADTEST_PLAYER_KEY = process.env.LOADTEST_PLAYER_KEY || '';
if (!LOADTEST_PLAYER_EMAIL || !LOADTEST_PLAYER_KEY) {
  throw new Error('Set LOADTEST_PLAYER_EMAIL and LOADTEST_PLAYER_KEY for the load test');
}
const USER_COUNT = 300;
const TEST_EPOCH = 999; // Isolates solve/progress rows from live epoch 7 leaderboard while hitting the exact same DB tables & RPCs
const CLEANUP_TEST_TEAMS = process.env.KEEP_TEST_TEAMS !== '1';
const SKIP_DB_WRITES = process.env.SKIP_DB_WRITES === '1';

interface MetricSummary {
  label: string;
  total: number;
  ok: number;
  failed: number;
  timeouts: number;
  rateLimited: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  totalWallMs: number;
  sampleErrors: string[];
}

function summarizeMetrics(
  label: string,
  results: Array<{ ok: boolean; ms: number; error?: string; timeout?: boolean; rateLimited?: boolean }>,
  totalWallMs: number
): MetricSummary {
  const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p: number) => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
    return Math.round(sorted[idx] * 10) / 10;
  };
  const errCounts = new Map<string, number>();
  for (const r of results) {
    if (!r.ok && r.error) {
      errCounts.set(r.error, (errCounts.get(r.error) || 0) + 1);
    }
  }
  const sampleErrors = Array.from(errCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([msg, count]) => `${count}x: ${msg}`);

  return {
    label,
    total: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    timeouts: results.filter((r) => r.timeout).length,
    rateLimited: results.filter((r) => r.rateLimited).length,
    minMs: sorted.length ? Math.round(sorted[0] * 10) / 10 : 0,
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    p99Ms: pct(0.99),
    maxMs: sorted.length ? Math.round(sorted[sorted.length - 1] * 10) / 10 : 0,
    totalWallMs: Math.round(totalWallMs),
    sampleErrors,
  };
}

function printSummary(m: MetricSummary): void {
  console.log(
    `[${m.label}] ok=${m.ok}/${m.total} fail=${m.failed} (timeout=${m.timeouts}, rateLimit=${m.rateLimited}) ` +
      `wall=${m.totalWallMs}ms | p50=${m.p50Ms}ms p95=${m.p95Ms}ms p99=${m.p99Ms}ms max=${m.maxMs}ms`
  );
  if (m.sampleErrors.length > 0) {
    console.log(`   errors: ${m.sampleErrors.join(' | ')}`);
  }
}

function memMb(): { rssMb: number; heapUsedMb: number; heapTotalMb: number } {
  const mu = process.memoryUsage();
  return {
    rssMb: Math.round((mu.rss / (1024 * 1024)) * 10) / 10,
    heapUsedMb: Math.round((mu.heapUsed / (1024 * 1024)) * 10) / 10,
    heapTotalMb: Math.round((mu.heapTotal / (1024 * 1024)) * 10) / 10,
  };
}

function createPooledRpcCaller(supabaseUrl: string, anonKey: string, maxSockets = 45) {
  const parsed = new URL(supabaseUrl);
  const agent = new https.Agent({ keepAlive: true, maxSockets, timeout: 30000 });
  const callRpc = <T = unknown>(
    fnName: string,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<{ ms: number; status: number; data: T | null; error?: string; timeout?: boolean }> =>
    new Promise((resolve) => {
      const t0 = performance.now();
      const body = JSON.stringify(payload);
      let settled = false;
      const done = (res: { ms: number; status: number; data: T | null; error?: string; timeout?: boolean }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const timer = setTimeout(() => {
        req.destroy(new Error(`${fnName} timed out after ${timeoutMs}ms`));
        done({
          ms: performance.now() - t0,
          status: 0,
          data: null,
          timeout: true,
          error: `${fnName} timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      const req = https.request(
        {
          hostname: parsed.hostname,
          port: 443,
          path: `/rest/v1/rpc/${fnName}`,
          method: 'POST',
          agent,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            clearTimeout(timer);
            const ms = performance.now() - t0;
            const status = res.statusCode || 0;
            try {
              const json = raw ? (JSON.parse(raw) as T & { message?: string }) : null;
              if (status >= 400) {
                const msg = (json as { message?: string } | null)?.message || raw || `HTTP ${status}`;
                done({ ms, status, data: null, error: msg });
              } else {
                done({ ms, status, data: json });
              }
            } catch {
              done({ ms, status, data: null, error: raw.slice(0, 120) || `HTTP ${status}` });
            }
          });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        done({ ms: performance.now() - t0, status: 0, data: null, error: err.message });
      });
      req.write(body);
      req.end();
    });

  return {
    callRpc,
    close: () => agent.destroy(),
  };
}

function setupBrowserGlobals(): Window {
  const TEST_SITE_ORIGIN =
    process.env.VITE_SITE_URL || process.env.APP_URL || 'https://example.invalid';
  const win = new Window({ url: TEST_SITE_ORIGIN });
  (globalThis as unknown as Record<string, unknown>).window = win;
  (globalThis as unknown as Record<string, unknown>).document = win.document;
  Object.defineProperty(globalThis, 'navigator', {
    value: win.navigator,
    configurable: true,
    writable: true,
  });
  (globalThis as unknown as Record<string, unknown>).localStorage = win.localStorage;
  (globalThis as unknown as Record<string, unknown>).sessionStorage = win.sessionStorage;
  (globalThis as unknown as Record<string, unknown>).screen = win.screen;
  (globalThis as unknown as Record<string, unknown>).devicePixelRatio = 1;
  (globalThis as unknown as Record<string, unknown>).Node = win.Node;
  (globalThis as unknown as Record<string, unknown>).Element = win.Element;
  (globalThis as unknown as Record<string, unknown>).HTMLElement = win.HTMLElement;
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
  (globalThis as unknown as Record<string, unknown>).HTMLSelectElement = win.HTMLSelectElement;
  (globalThis as unknown as Record<string, unknown>).HTMLButtonElement = win.HTMLButtonElement;
  (globalThis as unknown as Record<string, unknown>).HTMLFormElement = win.HTMLFormElement;
  (globalThis as unknown as Record<string, unknown>).HTMLCanvasElement = win.HTMLCanvasElement;
  (globalThis as unknown as Record<string, unknown>).CustomEvent = win.CustomEvent;
  (globalThis as unknown as Record<string, unknown>).Event = win.Event;
  (globalThis as unknown as Record<string, unknown>).KeyboardEvent = win.KeyboardEvent;
  (globalThis as unknown as Record<string, unknown>).MouseEvent = win.MouseEvent;
  (globalThis as unknown as Record<string, unknown>).URLSearchParams = win.URLSearchParams;
  (globalThis as unknown as Record<string, unknown>).AbortController = AbortController;
  (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  class MockKeyframeEffect {
    target: unknown;
    keyframes: unknown;
    options: unknown;
    constructor(target?: unknown, keyframes?: unknown, options?: unknown) {
      this.target = target;
      this.keyframes = keyframes;
      this.options = options;
    }
    getTiming() {
      return { duration: 0, iterations: 1 };
    }
    getKeyframes() {
      return [];
    }
  }
  class MockAnimation {
    effect: unknown;
    timeline: unknown;
    finished = Promise.resolve(this);
    ready = Promise.resolve(this);
    currentTime: number | null = 0;
    startTime: number | null = 0;
    playbackRate = 1;
    playState = 'finished';
    onfinish: (() => void) | null = null;
    oncancel: (() => void) | null = null;
    constructor(effect?: unknown, timeline?: unknown) {
      this.effect = effect;
      this.timeline = timeline;
    }
    cancel() {}
    finish() {
      this.onfinish?.();
    }
    pause() {}
    play() {}
    reverse() {}
    persist() {}
    commitStyles() {}
    addEventListener() {}
    removeEventListener() {}
  }
  (globalThis as unknown as Record<string, unknown>).Animation = MockAnimation;
  (globalThis as unknown as Record<string, unknown>).KeyframeEffect = MockKeyframeEffect;
  (win as unknown as Record<string, unknown>).Animation = MockAnimation;
  (win as unknown as Record<string, unknown>).KeyframeEffect = MockKeyframeEffect;
  if (win.Element?.prototype) {
    (win.Element.prototype as unknown as { animate: (k?: unknown, o?: unknown) => MockAnimation }).animate = function (
      k?: unknown,
      o?: unknown
    ) {
      return new MockAnimation(new MockKeyframeEffect(this, k, o));
    };
  }
  if (!(globalThis as unknown as Record<string, unknown>).ResizeObserver) {
    (globalThis as unknown as Record<string, unknown>).ResizeObserver =
      (win as unknown as { ResizeObserver?: unknown }).ResizeObserver ||
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
  }
  if (!win.requestAnimationFrame) {
    win.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16)) as unknown as typeof win.requestAnimationFrame;
  }
  if (!win.cancelAnimationFrame) {
    win.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as unknown as typeof win.cancelAnimationFrame;
  }
  return win;
}

async function startEdgeServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
  getUpstreamCalls: () => { starter: number; pool: number };
  resetUpstreamCalls: () => void;
}> {
  const starterMod = await import('../api/starter-pack');
  const poolMod = await import('../api/puzzle-pool');
  const starterHandler = starterMod.default;
  const poolHandler = poolMod.default;

  const origFetch = globalThis.fetch;
  let upstreamStarter = 0;
  let upstreamPool = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('/rest/v1/rpc/get_starter_puzzle_pack')) upstreamStarter += 1;
    if (urlStr.includes('/rest/v1/rpc/get_linked_puzzle_pool')) upstreamPool += 1;
    return origFetch(input, init);
  }) as typeof fetch;

  const server = http.createServer(async (req, res) => {
    const reqUrl = `http://127.0.0.1${req.url || '/'}`;
    const webReq = new Request(reqUrl, {
      method: req.method || 'GET',
      headers: req.headers as HeadersInit,
    });
    try {
      let webRes: Response;
      if ((req.url || '').startsWith('/api/starter-pack')) {
        webRes = await starterHandler(webReq);
      } else if ((req.url || '').startsWith('/api/puzzle-pool')) {
        webRes = await poolHandler(webReq);
      } else {
        webRes = new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
      }
      const headers: Record<string, string> = {};
      webRes.headers.forEach((v, k) => {
        headers[k] = v;
      });
      res.writeHead(webRes.status, headers);
      res.end(await webRes.text());
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Server error' }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3999;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      globalThis.fetch = origFetch;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    getUpstreamCalls: () => ({ starter: upstreamStarter, pool: upstreamPool }),
    resetUpstreamCalls: () => {
      upstreamStarter = 0;
      upstreamPool = 0;
    },
  };
}

async function runEdgeTests(baseUrl: string, p1Digest: string, liveEpoch: number, liveVer: number) {
  console.log('\n=== PHASE 1: EDGE CACHE API + RAM (300 CONCURRENT USERS) ===');
  const m0 = memMb();

  // Test 1A: 300 cold-boot clients requesting ?epoch=1&v=1 (when live DB is epoch=7, ver=4)
  const tStartA = performance.now();
  const coldResults = await Promise.all(
    Array.from({ length: USER_COUNT }, async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}/api/starter-pack?epoch=1&v=1`);
        const body = await res.json();
        const cc = res.headers.get('cache-control') || '';
        const xc = res.headers.get('x-starter-cache') || '';
        return {
          ok: res.ok && Array.isArray(body.puzzles) && body.puzzles.length > 0,
          ms: performance.now() - t0,
          cc,
          xc,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };
      } catch (e) {
        return { ok: false, ms: performance.now() - t0, cc: '', xc: '', error: String(e) };
      }
    })
  );
  const wallA = performance.now() - tStartA;
  printSummary(summarizeMetrics('Edge /api/starter-pack cold (?epoch=1&v=1)', coldResults, wallA));
  const noStoreCount = coldResults.filter((r) => r.cc.includes('no-store')).length;
  console.log(`   Edge Cache-Control=no-store count on fresh client (?epoch=1&v=1): ${noStoreCount}/${USER_COUNT}`);

  // Test 1B: 300 aligned clients requesting ?epoch=live&v=live
  const tStartB = performance.now();
  const alignedResults = await Promise.all(
    Array.from({ length: USER_COUNT }, async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}/api/starter-pack?epoch=${liveEpoch}&v=${liveVer}`);
        const body = await res.json();
        const cc = res.headers.get('cache-control') || '';
        return {
          ok: res.ok && Array.isArray(body.puzzles) && body.puzzles.length > 0,
          ms: performance.now() - t0,
          cc,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };
      } catch (e) {
        return { ok: false, ms: performance.now() - t0, cc: '', error: String(e) };
      }
    })
  );
  const wallB = performance.now() - tStartB;
  printSummary(summarizeMetrics(`Edge /api/starter-pack aligned (?epoch=${liveEpoch}&v=${liveVer})`, alignedResults, wallB));
  console.log(`   Edge Cache-Control cacheable (s-maxage) count: ${alignedResults.filter((r) => r.cc.includes('s-maxage')).length}/${USER_COUNT}`);

  // Test 1C: 300 concurrent /api/puzzle-pool requests at T=0
  const tStartC = performance.now();
  const poolResults = await Promise.all(
    Array.from({ length: USER_COUNT }, async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}/api/puzzle-pool?rootId=1&epoch=${liveEpoch}&v=${liveVer}&digest=${p1Digest}`);
        const body = await res.json();
        return {
          ok: res.ok && Array.isArray(body.puzzles) && body.puzzles.length > 0,
          ms: performance.now() - t0,
          cc: res.headers.get('cache-control') || '',
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };
      } catch (e) {
        return { ok: false, ms: performance.now() - t0, cc: '', error: String(e) };
      }
    })
  );
  const wallC = performance.now() - tStartC;
  printSummary(summarizeMetrics('Edge /api/puzzle-pool (300 concurrent)', poolResults, wallC));
  const m1 = memMb();
  console.log(`   RAM Edge phase: heapUsed ${m0.heapUsedMb}MB -> ${m1.heapUsedMb}MB (rss=${m1.rssMb}MB)`);
}

async function runSupabase300UsersTest() {
  console.log('\n=== PHASE 2: LIVE SUPABASE DB (300 CONCURRENT USERS AT EXACT T=0) ===');
  const adminSb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'lt-admin' },
  });

  // Read live catalog first
  const catRes = await adminSb.rpc('admin_get_catalog', { p_email: ADMIN_EMAIL, p_password: ADMIN_PASS });
  if (catRes.error || !catRes.data) {
    throw new Error(`admin_get_catalog failed: ${catRes.error?.message}`);
  }
  const liveEpoch = Number(catRes.data.epoch || 1);
  const liveVer = Number(catRes.data.catalogVersion || 1);
  const puzzles = (catRes.data.puzzles || []) as Array<{
    id: number;
    linkid: string;
    answer: string;
    level: number;
    points: number;
    start_code?: string;
    next_puzzle_id?: number[];
  }>;
  const allTeams = (catRes.data.teams || []) as Array<{ tid: string; team: string; email?: string; security_key?: string }>;
  const existingTeams = allTeams.filter((t) => !t.tid.toUpperCase().startsWith('LT'));
  console.log(`Live DB baseline: epoch=${liveEpoch}, catalogVersion=${liveVer}, realTeams=${existingTeams.length}, totalTeams=${allTeams.length}, puzzles=${puzzles.length}`);

  let testTeams: Array<{
    tid: string;
    team: string;
    email: string;
    emails: string[];
    security_key: string;
    team_members: string[];
  }> = [];

  const rpcPool = createPooledRpcCaller(SUPABASE_URL, SUPABASE_ANON_KEY, 45);
  try {
    // Also test 40 real teams shared by 300 concurrent users (7500ms + 1 jittered retry, matching fixed gameBackend.ts)
    console.log('\n--- 2A. 300 Concurrent Users Sharing 40 Existing Teams (7-8 members/team) ---');
    const tAuthShared0 = performance.now();
    let sharedRetries = 0;
    const sharedAuthRes = await Promise.all(
      Array.from({ length: USER_COUNT }, async (_, idx) => {
        const team = existingTeams[idx % existingTeams.length];
        const email = team.email || `${team.tid.toLowerCase()}@pykachu.go`;
        const key = team.security_key;
        if (!key) {
          return { ok: false, ms: 0, error: 'missing_team_security_key' };
        }
        const r1 = await rpcPool.callRpc<{ authorized?: boolean; reason?: string }>(
          'authenticate_team',
          { p_email: email, p_security_key: key },
          7500
        );
        let r = r1;
        let totalMs = r1.ms;
        if (r1.error || r1.timeout) {
          sharedRetries += 1;
          await new Promise((res) => setTimeout(res, 350 + Math.floor(Math.random() * 400)));
          const r2 = await rpcPool.callRpc<{ authorized?: boolean; reason?: string }>(
            'authenticate_team',
            { p_email: email, p_security_key: key },
            7500
          );
          r = r2;
          totalMs += r2.ms;
        }
        if (r.error) return { ok: false, ms: totalMs, timeout: r.timeout, error: r.error };
        if (!r.data?.authorized) {
          return {
            ok: false,
            ms: totalMs,
            rateLimited: r.data?.reason === 'RATE_LIMITED',
            error: `auth_failed:${r.data?.reason || 'unknown'}`,
          };
        }
        return { ok: true, ms: totalMs };
      })
    );
    printSummary(summarizeMetrics(`Supabase authenticate_team (300 users / 40 teams, 7500ms+retry, retries=${sharedRetries})`, sharedAuthRes, performance.now() - tAuthShared0));

    // Test direct starter pack stampede (when Edge endpoint is unavailable/bypassed)
    console.log('\n--- 2B. 300 Direct Starter Pack Stampede (if Edge endpoint unavailable in dev/fallback) ---');
    const tStarter0 = performance.now();
    const starterDirectRes = await Promise.all(
      Array.from({ length: USER_COUNT }, async (_, idx) => {
        const team = existingTeams[idx % existingTeams.length];
        const r = await rpcPool.callRpc('get_starter_puzzle_pack', { p_tid: team.tid, p_session_id: `LT_S_${idx}` }, 6000);
        if (r.error) {
          return { ok: false, ms: r.ms, timeout: r.timeout, rateLimited: r.error.toLowerCase().includes('rate limit'), error: r.error };
        }
        return { ok: true, ms: r.ms };
      })
    );
    printSummary(summarizeMetrics('Supabase get_starter_puzzle_pack (300 users / 40 teams)', starterDirectRes, performance.now() - tStarter0));

    if (SKIP_DB_WRITES) {
      console.log('\nSKIP_DB_WRITES=1 set — skipping LT001..LT300 DB write test.');
      return { liveEpoch, liveVer, puzzles, testTeams: [] as Array<{ tid: string }> };
    }

    // Ensure 300 distinct test teams LT001..LT300 exist
    testTeams = Array.from({ length: USER_COUNT }, (_, i) => {
      const num = String(i + 1).padStart(3, '0');
      return {
        tid: `LT${num}`,
        team: `LOADTEAM_${num}`,
        email: `lt${num}@pykachu.go`,
        emails: [`lt${num}@pykachu.go`],
        security_key: `KEY${num}`,
        team_members: ['A', 'B', 'C', 'D'],
      };
    });

    const existingSet = new Set(allTeams.map((t) => t.tid.toUpperCase()));
    const missingTeams = testTeams.filter((t) => !existingSet.has(t.tid));
    if (missingTeams.length > 0) {
      console.log(`\n--- 2C. Provisioning ${missingTeams.length} Missing Test Teams (LT001..LT300) ---`);
      for (let i = 0; i < missingTeams.length; i += 200) {
        const up = await adminSb.rpc('admin_upsert_teams', {
          p_email: ADMIN_EMAIL,
          p_password: ADMIN_PASS,
          p_rows: missingTeams.slice(i, i + 200),
        });
        if (up.error) throw new Error(`admin_upsert_teams failed: ${up.error.message}`);
      }
    } else {
      console.log('\n--- 2C. All 300 Distinct Test Teams (LT001..LT300) Ready ---');
    }

    const callWithClientRetry = async <T>(
      fnName: string,
      payload: Record<string, unknown>,
      timeoutMs: number
    ) => {
      const r1 = await rpcPool.callRpc<T>(fnName, payload, timeoutMs);
      if (!r1.error && !r1.timeout) return { ...r1, retried: false };
      await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 400)));
      const r2 = await rpcPool.callRpc<T>(fnName, payload, timeoutMs);
      return { ...r2, ms: r1.ms + r2.ms, retried: true };
    };

      // Phase 2C-1: 300 distinct teams authenticate concurrently at T=0 (using fixed 7500ms + 1 jittered retry)
      const tAuth300Start = performance.now();
      const auth300Res = await Promise.all(
        testTeams.map(async (team) => {
          const r = await callWithClientRetry<{ authorized?: boolean; reason?: string }>(
            'authenticate_team',
            { p_email: team.email, p_security_key: team.security_key },
            7500
          );
          if (r.error) return { ok: false, ms: r.ms, timeout: r.timeout, error: r.error };
          return r.data?.authorized ? { ok: true, ms: r.ms } : { ok: false, ms: r.ms, error: r.data?.reason || 'unauthorized' };
        })
      );
      printSummary(summarizeMetrics('Supabase authenticate_team (300 distinct, 7500ms+retry)', auth300Res, performance.now() - tAuth300Start));

      // Phase 2C-2: 300 distinct teams sync registration record concurrently (using fixed 7500ms + 1 jittered retry)
      const tReg300Start = performance.now();
      const reg300Res = await Promise.all(
        testTeams.map(async (team, i) => {
          const r = await callWithClientRetry(
            'sync_registration_record',
            {
              p_registration_id: `reg_${team.tid}_ep${liveEpoch}`,
              p_tid: team.tid,
              p_team_name: team.team,
              p_email: team.email,
              p_mission: 'L1_GRASS',
              p_language: i % 2 === 0 ? 'PYTHON' : 'C++',
              p_session_id: `SES_LT_${i}`,
              p_client_epoch: liveEpoch,
            },
            7500
          );
          if (r.error) return { ok: false, ms: r.ms, timeout: r.timeout, error: r.error };
          return { ok: true, ms: r.ms };
        })
      );
      printSummary(summarizeMetrics('Supabase sync_registration_record (300 concurrent, 7500ms+retry)', reg300Res, performance.now() - tReg300Start));

      // Phase 2C-3: 300 concurrent linked puzzle pool fetches (using fixed 7500ms + retry)
      const { sha256NormalizedHex } = await import('../src/services/localCacheDb');
      const p1 = puzzles.find((p) => p.id === 1) || puzzles[0];
      const p1Digest = p1?.start_code ? sha256NormalizedHex(p1.start_code) : '';
      const tPool300Start = performance.now();
      const pool300Res = await Promise.all(
        testTeams.map(async (team) => {
          const r = await callWithClientRetry(
            'get_linked_puzzle_pool',
            { p_root_id: p1.id, p_start_code_digest: p1Digest, p_tid: team.tid },
            7500
          );
          if (r.error) return { ok: false, ms: r.ms, timeout: r.timeout, rateLimited: r.error.toLowerCase().includes('rate limit'), error: r.error };
          return { ok: true, ms: r.ms };
        })
      );
      printSummary(summarizeMetrics('Supabase get_linked_puzzle_pool (300 distinct, 7500ms+retry)', pool300Res, performance.now() - tPool300Start));

      // Phase 2C-4: 300 concurrent teams solving puzzles & submitting batches at exact T=0
      console.log('\n--- 2D. 300 Concurrent Teams Solving Puzzles & Submitting Batches ---');
      const runTag = Date.now();
      const solveWave = async (puzzleIdx: number) => {
        const pz = puzzles[puzzleIdx];
        const tW0 = performance.now();
        const resArr = await Promise.all(
          testTeams.map(async (team, i) => {
            const subId = `sub_${team.tid}_ep${TEST_EPOCH}_p${pz.id}_solve_${runTag}`;
            const r = await rpcPool.callRpc<Array<{ ok?: boolean; error?: string }>>(
              'sync_submission_batch',
              {
                p_submissions: [
                  {
                    submissionId: subId,
                    action: 'SOLVED',
                    tid: team.tid,
                    teamName: team.team,
                    email: team.email,
                    mission: 'L1_GRASS',
                    language: i % 2 === 0 ? 'PYTHON' : 'C++',
                    sessionId: `SES_LT_${i}`,
                    epoch: TEST_EPOCH,
                    puzzleId: pz.id,
                    linkid: pz.linkid,
                    levelTag: `L${pz.level}`,
                    submittedAnswer: pz.answer,
                    repeat: false,
                    wrongAttempts: i % 3,
                    tabSwitches: 0,
                    tabSwitchesTotal: 0,
                    hintUsed: false,
                    scanCount: 1,
                    totalScore: pz.points,
                    unlockedPuzzles: (pz.next_puzzle_id || []).join(','),
                    logId: `L${pz.level}_${team.tid}_P${pz.id}`,
                    status: 'SOLVED',
                    clientTimestamp: new Date().toISOString(),
                  },
                ],
              },
              10000
            );
            if (r.error) return { ok: false, ms: r.ms, timeout: r.timeout, error: r.error };
            const rows = Array.isArray(r.data) ? r.data : [];
            const itemOk = rows[0]?.ok === true;
            return { ok: itemOk, ms: r.ms, error: itemOk ? undefined : rows[0]?.error || 'bad batch response' };
          })
        );
        printSummary(summarizeMetrics(`Supabase sync_submission_batch P${pz.id} (300 concurrent)`, resArr, performance.now() - tW0));
      };

      await solveWave(0);
      const tIdemp0 = performance.now();
      const idempRes = await Promise.all(
        testTeams.map(async (team, i) => {
          const pz1 = puzzles[0];
          const pz2 = puzzles[1];
          const r = await rpcPool.callRpc<Array<{ ok?: boolean; duplicate?: boolean; error?: string }>>(
            'sync_submission_batch',
            {
              p_submissions: [
                {
                  submissionId: `sub_${team.tid}_ep${TEST_EPOCH}_p${pz1.id}_solve_${runTag}`,
                  action: 'SOLVED',
                  tid: team.tid,
                  teamName: team.team,
                  epoch: TEST_EPOCH,
                  puzzleId: pz1.id,
                  submittedAnswer: pz1.answer,
                },
                {
                  submissionId: `sub_${team.tid}_ep${TEST_EPOCH}_p${pz2.id}_solve_${runTag}`,
                  action: 'SOLVED',
                  tid: team.tid,
                  teamName: team.team,
                  email: team.email,
                  mission: 'L1_GRASS',
                  language: 'PYTHON',
                  sessionId: `SES_LT_${i}`,
                  epoch: TEST_EPOCH,
                  puzzleId: pz2.id,
                  linkid: pz2.linkid,
                  levelTag: `L${pz2.level}`,
                  submittedAnswer: pz2.answer,
                  clientTimestamp: new Date().toISOString(),
                },
              ],
            },
            10000
          );
          if (r.error) return { ok: false, ms: r.ms, timeout: r.timeout, error: r.error };
          const rows = Array.isArray(r.data) ? r.data : [];
          const ok = rows.length === 2 && rows[0]?.ok === true && rows[0]?.duplicate === true && rows[1]?.ok === true;
          return { ok, ms: r.ms, error: ok ? undefined : JSON.stringify(rows) };
        })
      );
      printSummary(summarizeMetrics('Supabase idempotency + P2 submit (300 concurrent)', idempRes, performance.now() - tIdemp0));

      const tHb0 = performance.now();
      const hbRes = await Promise.all(
        testTeams.map(async (team, i) => {
          const r = await rpcPool.callRpc(
            'set_team_current_puzzle',
            { p_tid: team.tid, p_session_id: `SES_LT_${i}`, p_puzzle_id: puzzles[2]?.id || 3 },
            5000
          );
          return { ok: !r.error, ms: r.ms, timeout: r.timeout, error: r.error };
        })
      );
      printSummary(summarizeMetrics('Supabase set_team_current_puzzle (300 concurrent)', hbRes, performance.now() - tHb0));
  } finally {
    rpcPool.close();
  }

  return { liveEpoch, liveVer, puzzles, testTeams };
}

async function runClientDomAndRamTests(
  edgeBaseUrl: string,
  puzzles: Array<{ id: number; linkid: string; answer: string; level: number; points: number }>
) {
  console.log('\n=== PHASE 3: REAL CLIENT DOM INTERACTION + INDEXEDDB + CONCURRENT SOLVE FLUSH + 300-USER RAM ===');
  const mBefore = memMb();

  // Point relative /api/* fetch calls in happy-dom to our running Edge HTTP server
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return origFetch(`${edgeBaseUrl}${input}`, init);
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const AppMod = await import('../src/App');
    const App = AppMod.default;
    const localCacheDb = await import('../src/services/localCacheDb');
    const gameBackend = await import('../src/services/gameBackend');

    // Mount real <App /> into DOM
    const rootDiv = document.createElement('div');
    rootDiv.id = 'root';
    document.body.appendChild(rootDiv);
    const root = createRoot(rootDiv);

    const tMount0 = performance.now();
    await act(async () => {
      root.render(React.createElement(App));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1200));
    });
    console.log(`App mounted & booted in ${Math.round(performance.now() - tMount0)}ms`);

    const localEpochAfterBoot = Number(window.localStorage.getItem('pykachuGameEpoch') || '1');
    console.log(`After boot: localStorage epoch=${localEpochAfterBoot}`);

    // Click Step 0 "Accept" button (.oak-ready-button)
    const step0Btn = document.querySelector('#step0 .oak-ready-button') as HTMLButtonElement | null;
    if (!step0Btn) {
      throw new Error('Could not find #step0 .oak-ready-button in Step0Rules');
    }
    await act(async () => {
      step0Btn.click();
    });

    // Step 1: fill email + securityKey and submit form using real T001 creds
    const emailEl = document.getElementById('trainerEmail') as HTMLInputElement | null;
    const keyEl = document.getElementById('teamSecurityKey') as HTMLInputElement | null;
    const regForm = document.getElementById('registrationForm') as HTMLFormElement | null;
    if (!emailEl || !keyEl || !regForm) {
      throw new Error('Could not find Step1Login form inputs (#trainerEmail, #teamSecurityKey, #registrationForm)');
    }

    const setNativeInputValue = (el: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const tLogin0 = performance.now();
    await act(async () => {
      setNativeInputValue(emailEl, LOADTEST_PLAYER_EMAIL);
      setNativeInputValue(keyEl, LOADTEST_PLAYER_KEY);
    });
    await act(async () => {
      regForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 2500));
    });
    const loginMs = Math.round(performance.now() - tLogin0);
    const step2Active = document.getElementById('step2')?.classList.contains('active');
    const regFeedback = document.getElementById('registrationFeedback')?.textContent?.trim();
    console.log(`DOM Login interaction completed in ${loginMs}ms | step2Active=${step2Active} | feedback="${regFeedback || 'none'}"`);

    // Step 2: open Manual Override and submit XG01
    const manualOpenBtn = Array.from(document.querySelectorAll('#step2 button')).find((b) =>
      b.textContent?.toLowerCase().includes('manual override')
    ) as HTMLButtonElement | undefined;
    if (manualOpenBtn) {
      await act(async () => {
        manualOpenBtn.click();
      });
    }
    const manualInput = document.getElementById('manualSignalId') as HTMLInputElement | null;
    const decodeBtn = Array.from(document.querySelectorAll('#manualEntryContainer button')).find((b) =>
      b.textContent?.toUpperCase().includes('DECODE')
    ) as HTMLButtonElement | undefined;
    if (manualInput && decodeBtn) {
      await act(async () => {
        setNativeInputValue(manualInput, 'XG01');
      });
      await act(async () => {
        decodeBtn.click();
        await new Promise((r) => setTimeout(r, 500));
      });
    }
    console.log(`After manual scan XG01: startcodeActive=${document.getElementById('startcode')?.classList.contains('active')}`);

    // StartCodeStep: wrong key first, then real key "START"
    const unlockInput = document.getElementById('unlockCode') as HTMLInputElement | null;
    const unlockForm = document.getElementById('unlockForm') as HTMLFormElement | null;
    if (unlockInput && unlockForm) {
      await act(async () => {
        setNativeInputValue(unlockInput, 'WRONG');
      });
      await act(async () => {
        unlockForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 200));
      });
      const errText = document.getElementById('unlockFeedback')?.textContent || '';
      console.log(`StartCode wrong key feedback shown=${Boolean(errText)} ("${errText}")`);

      await act(async () => {
        setNativeInputValue(unlockInput, 'START');
      });
      await act(async () => {
        unlockForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        for (let w = 0; w < 20; w++) {
          await new Promise((r) => setTimeout(r, 100));
          if (document.getElementById('step3')?.classList.contains('active')) break;
        }
      });
    }

    // Step 3: wrong answer local rejection (without mutating live T001 score)
    const liveClientEpoch = Number(window.localStorage.getItem('pykachuGameEpoch') || localEpochAfterBoot || '1');
    const ansInput = document.getElementById('puzzleAnswer') as HTMLInputElement | null;
    const ansForm = document.getElementById('answerForm') as HTMLFormElement | null;
    const qText = document.getElementById('puzzleQuestion')?.textContent?.slice(0, 60) || '';
    console.log(`Step 3 puzzle loaded (epoch=${liveClientEpoch}): active=${document.getElementById('step3')?.classList.contains('active')}, ansInputPresent=${Boolean(ansInput)}, q="${qText}"`);
    console.log(`Client IndexedDB diagnostics (after boot+login+scan): ${JSON.stringify(await localCacheDb.getCacheDiagnosticsIdb())}`);
    if (ansInput && ansForm) {
      await act(async () => {
        setNativeInputValue(ansInput, '99999');
      });
      await act(async () => {
        ansForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 200));
      });
      console.log(`Wrong answer local rejection tested (no DB call, step3 still active=${document.getElementById('step3')?.classList.contains('active')})`);
    }

    await act(async () => {
      root.unmount();
    });
    rootDiv.remove();

    // Test real gameBackend solve + queued flush concurrency (simulated flushInFlight collision on LT002 TEST_EPOCH=999)
    const pTest = puzzles[0];
    if (pTest) {
      const p1Full = await gameBackend.getCachedPuzzleById(liveClientEpoch, pTest.id);
      if (!p1Full) {
        throw new Error(`Expected cached puzzle ${pTest.id} at epoch=${liveClientEpoch} in IndexedDB`);
      }
      const bgFlush = gameBackend.flushPendingSubmissions(false);
      await gameBackend.recordPuzzleSolveToDb({
        tid: 'LT002',
        teamName: 'LOADTEAM_002',
        mission: 'L1_GRASS',
        language: 'PYTHON',
        sessionId: 'SES_CONC_TEST',
        puzzle: p1Full,
        submittedAnswer: pTest.answer,
        repeat: false,
        pointsDelta: pTest.points,
        newScore: pTest.points,
        solved: [pTest.id],
        unlocked: [pTest.id],
        hintsUsed: [],
        tabSwitchesTotal: 0,
        epoch: TEST_EPOCH,
      });
      await Promise.all([bgFlush, gameBackend.flushPendingSubmissions(true)]);
      await new Promise((r) => setTimeout(r, 1400));
      const outboxAfter = gameBackend.getSyncStatusSnapshot();
      console.log(`Concurrent recordPuzzleSolveToDb + flushPendingSubmissions(true): ${JSON.stringify(outboxAfter)}`);
    }

    // Also benchmark AdminDashboard dataset prep & memory with 300 teams x 7 puzzles = 2100 logs
    const tAgg0 = performance.now();
    const syntheticLogs: Array<Record<string, unknown>> = [];
    const syntheticProgress: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 300; i++) {
      const tid = `T${String(i).padStart(3, '0')}`;
      syntheticProgress.push({
        tid,
        teamName: `TEAM_${i}`,
        email: `team${i}@pykachu.go`,
        mission: i % 2 === 0 ? 'L1_GRASS' : 'L2_GHOST',
        language: i % 2 === 0 ? 'PYTHON' : 'C++',
        sessionId: `SES_${i}`,
        score: 110,
        solved: [1, 2, 3, 4, 5, 6, 7],
        unlocked: [1, 2, 3, 4, 5, 6, 7],
        hintsUsed: i % 4 === 0 ? [1] : [],
        currentPuzzle: 7,
        tabSwitches: i % 5 === 0 ? 2 : 0,
        epoch: 7,
        registeredAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      for (let p = 1; p <= 7; p++) {
        syntheticLogs.push({
          id: `L1_${tid}_P${p}`,
          action: 'SUMMARY',
          level: p >= 7 ? 'L3' : p >= 5 ? 'L2' : 'L1',
          tid,
          teamName: `TEAM_${i}`,
          mission: 'L1_GRASS',
          language: 'PYTHON',
          sessionId: `SES_${i}`,
          puzzleId: p,
          linkid: `XG0${p}`,
          status: 'SOLVED',
          wrongAttempts: i % 3,
          tabSwitches: 0,
          hintUsed: false,
          scanCount: 1,
          pointsEarned: 10,
          pointsLost: 0,
          points: 10,
          totalScore: p * 10,
          unlockedPuzzles: '1,2,3,4,5,6,7',
          timestamp: new Date().toISOString(),
          lastActive: new Date().toISOString(),
          registeredAt: new Date().toISOString(),
        });
      }
    }

    const clientProgressMaps = Array.from({ length: USER_COUNT }, (_, i) => ({
      tid: `T${String(i + 1).padStart(3, '0')}`,
      score: 110,
      solved: [1, 2, 3, 4, 5, 6, 7],
      unlocked: [1, 2, 3, 4, 5, 6, 7],
      logs: syntheticLogs.slice(i * 7, i * 7 + 7),
    }));
    const mAfter = memMb();
    console.log(
      `Admin/Client 300-team x 7-puzzle dataset prep (${syntheticLogs.length} logs, ${syntheticProgress.length} progress, ${clientProgressMaps.length} client states): ${Math.round(performance.now() - tAgg0)}ms`
    );
    console.log(`RAM Client+DOM phase: heapUsed ${mBefore.heapUsedMb}MB -> ${mAfter.heapUsedMb}MB (rss=${mAfter.rssMb}MB)`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

(async () => {
  setupBrowserGlobals();
  const edge = await startEdgeServer();
  try {
    const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'lt-init' },
    });
    const starter = await sb.rpc('get_starter_puzzle_pack', { p_tid: 'EDGE_CACHE', p_session_id: 'INIT' });
    const liveEpoch = Number(starter.data?.epoch || 7);
    const liveVer = Number(starter.data?.catalogVersion || 4);
    const p1 = (starter.data?.puzzles || []).find((p: { id: number }) => p.id === 1);
    const p1Digest = p1?.startCodeDigest || '';

    edge.resetUpstreamCalls();
    await runEdgeTests(edge.baseUrl, p1Digest, liveEpoch, liveVer);
    console.log(`Edge upstream Supabase RPC calls during 900 Edge requests (3x300): starter=${edge.getUpstreamCalls().starter}, pool=${edge.getUpstreamCalls().pool}`);

    const dbInfo = await runSupabase300UsersTest();
    try {
      await runClientDomAndRamTests(edge.baseUrl, dbInfo.puzzles);
    } finally {
      if (CLEANUP_TEST_TEAMS && !SKIP_DB_WRITES && dbInfo.testTeams.length > 0) {
        console.log('\n--- Cleaning up LT001..LT300 ---');
        const cleanupPool = createPooledRpcCaller(SUPABASE_URL, SUPABASE_ANON_KEY, 25);
        try {
          const bulkDel = await cleanupPool.callRpc<number>(
            'admin_delete_teams_bulk',
            {
              p_email: ADMIN_EMAIL,
              p_password: ADMIN_PASS,
              p_tids: dbInfo.testTeams.map((t) => t.tid),
            },
            15000
          );
          if (!bulkDel.error) {
            console.log(`Bulk cleaned up LT001..LT300: deleted=${bulkDel.data} rows in ${Math.round(bulkDel.ms)}ms`);
          } else {
            let deleted = 0;
            for (let i = 0; i < dbInfo.testTeams.length; i += 20) {
              const batch = dbInfo.testTeams.slice(i, i + 20);
              const resBatch = await Promise.all(
                batch.map((t) =>
                  cleanupPool.callRpc(
                    'admin_delete_team',
                    { p_email: ADMIN_EMAIL, p_password: ADMIN_PASS, p_tid: t.tid },
                    10000
                  )
                )
              );
              deleted += resBatch.filter((r) => !r.error).length;
            }
            console.log(`Fallback batched cleanup of LT001..LT300 finished: deleted=${deleted}/${dbInfo.testTeams.length} teams.`);
          }
        } finally {
          cleanupPool.close();
        }
      }
    }
  } finally {
    await edge.close();
  }
})();

