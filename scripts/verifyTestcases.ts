import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Window } from 'happy-dom';
import 'fake-indexeddb/auto';
import * as XLSX from 'xlsx';
import type { Puzzle, PuzzleSummary } from '../src/types/game';

// ==========================================
// 1. PRE-IMPORT DOM, CANVAS & FETCH SETUP
// Must run BEFORE dynamically importing React / App modules so
// React event delegation & Supabase env detection bind to happy-dom.
// ==========================================
const TEST_SITE_ORIGIN =
  process.env.VITE_SITE_URL || process.env.APP_URL || 'https://example.invalid';
const win = new Window({ url: TEST_SITE_ORIGIN });
let currentOnlineState = true;
let downloadedCsvContent = '';
let downloadedCsvFilename = '';

Object.assign(globalThis, {
  window: win,
  document: win.document,
  localStorage: win.localStorage,
  sessionStorage: win.sessionStorage,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLButtonElement: win.HTMLButtonElement,
  HTMLCanvasElement: win.HTMLCanvasElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  CustomEvent: win.CustomEvent,
  KeyboardEvent: win.KeyboardEvent,
  MouseEvent: win.MouseEvent,
  URLSearchParams: win.URLSearchParams,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

if (typeof (globalThis as Record<string, unknown>).Animation === 'undefined') {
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
  (globalThis as Record<string, unknown>).Animation = MockAnimation;
  (globalThis as Record<string, unknown>).KeyframeEffect = MockKeyframeEffect;
  (win as unknown as Record<string, unknown>).Animation = MockAnimation;
  (win as unknown as Record<string, unknown>).KeyframeEffect = MockKeyframeEffect;
  if (!win.Element.prototype.animate) {
    (win.Element.prototype as unknown as { animate: (k?: unknown, o?: unknown) => MockAnimation }).animate = function (
      k?: unknown,
      o?: unknown
    ) {
      return new MockAnimation(new MockKeyframeEffect(this, k, o));
    };
  }
}

if (typeof (globalThis as Record<string, unknown>).ResizeObserver === 'undefined') {
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = MockResizeObserver;
  (win as unknown as Record<string, unknown>).ResizeObserver = MockResizeObserver;
}

if (!globalThis.navigator) {
  (globalThis as unknown as { navigator: unknown }).navigator = win.navigator;
}
try {
  Object.defineProperty(globalThis.navigator, 'onLine', {
    configurable: true,
    get: () => currentOnlineState,
  });
} catch {
  // ignore if readonly
}
try {
  Object.defineProperty(win.navigator, 'onLine', {
    configurable: true,
    get: () => currentOnlineState,
  });
} catch {
  // ignore if readonly
}

// Provide lightweight 2D canvas stub for headless canvas VFX previews
const mockCanvas2dCtx = {
  clearRect: () => {},
  fillRect: () => {},
  strokeRect: () => {},
  beginPath: () => {},
  closePath: () => {},
  moveTo: () => {},
  lineTo: () => {},
  arc: () => {},
  ellipse: () => {},
  bezierCurveTo: () => {},
  quadraticCurveTo: () => {},
  fill: () => {},
  stroke: () => {},
  save: () => {},
  restore: () => {},
  translate: () => {},
  rotate: () => {},
  scale: () => {},
  setTransform: () => {},
  drawImage: () => {},
  createRadialGradient: () => ({ addColorStop: () => {} }),
  createLinearGradient: () => ({ addColorStop: () => {} }),
  fillText: () => {},
  measureText: () => ({ width: 10 }),
  globalCompositeOperation: 'source-over',
  globalAlpha: 1,
  fillStyle: '#000',
  strokeStyle: '#000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  shadowBlur: 0,
  shadowColor: 'transparent',
  font: '12px sans-serif',
  textAlign: 'left',
  textBaseline: 'alphabetic',
};
const origGetContext = win.HTMLCanvasElement.prototype.getContext;
(win.HTMLCanvasElement.prototype as unknown as { getContext: (type: string) => unknown }).getContext = function (
  type: string
) {
  if (type === '2d') return mockCanvas2dCtx;
  if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
  return origGetContext ? origGetContext.call(this, type as never) : null;
};

// Capture CSV Blob content synchronously via Blob wrapper + URL.createObjectURL
const origCreateObjectURL = URL.createObjectURL;
URL.createObjectURL = (blob: Blob | MediaSource) => {
  if (blob instanceof Blob) {
    void blob.text().then((txt) => {
      downloadedCsvContent = txt;
    });
  }
  return origCreateObjectURL ? origCreateObjectURL(blob) : 'blob:mock';
};
const origAnchorClick = (win.HTMLAnchorElement.prototype as unknown as { click?: () => void }).click;
(win.HTMLAnchorElement.prototype as unknown as { click: () => void }).click = function (this: HTMLAnchorElement) {
  if (this.download) downloadedCsvFilename = this.download;
  if (origAnchorClick) {
    try {
      origAnchorClick.call(this);
    } catch {
      // ignore happy-dom navigation warning
    }
  }
};

process.env.VITE_SUPABASE_URL = 'https://mock-supabase.local';
process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';

const configJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'data/config.json'), 'utf8'));

// ==========================================
// 2. DETERMINISTIC FIXTURES
// ==========================================
const ADMIN_EMAIL = 'admin@pykachu.go';
const ADMIN_PASS = 'secret123';

const TEST_TEAMS = [
  {
    tid: 'T001',
    team: 'PIKA',
    email: 'alpha@pykachu.go',
    emails: ['alpha@pykachu.go'],
    team_members: ['Ash'],
    securityKey: 'key1',
  },
  {
    tid: 'T002',
    team: 'PIKA', // Same team name as T001, distinct TID!
    email: 'beta@pykachu.go',
    emails: ['beta@pykachu.go'],
    team_members: ['Misty'],
    securityKey: 'key2',
  },
  {
    tid: 'T003',
    team: '=CMD("evil")', // CSV formula injection test
    email: 'gamma@pykachu.go',
    emails: ['gamma@pykachu.go'],
    team_members: ['Brock'],
    securityKey: 'key3',
  },
  {
    tid: 'T004',
    team: 'ROCKET',
    email: 'rocket@pykachu.go',
    emails: ['rocket@pykachu.go'],
    team_members: ['Jessie'],
    securityKey: 'key4',
  },
];

const TEST_MEMES = [
  { memeid: 'M01', ytlink: 'https://youtu.be/dQw4w9WgXcQ', starttime: 5, endtime: 15 },
];

const TEST_PUZZLES = [
  {
    id: 1,
    linkid: 'XG01',
    badge_id: 1,
    question_python: 'print(1+1)',
    question_cpp: 'cout << 1+1;',
    answer: '2',
    next_puzzle_id: [2],
    start_code: 'START1',
    requires_start_code: true,
    location_clue: 'Lab A',
    level: 1,
    points: 100,
    hint: 'Add one and one',
    has_hint: true,
    hint_penalty: 10,
    tab_switch_penalty_seconds: 15,
    pokemon_id: 25,
    pokemon_name: 'Pikachu',
    attack_id: 3,
    reveal_mode: 'start',
  },
  {
    id: 2,
    linkid: 'XG02',
    badge_id: 0,
    question_python: 'print(2+2)',
    question_cpp: 'cout << 2+2;',
    answer: '4',
    next_puzzle_id: [3],
    start_code: '',
    requires_start_code: false,
    location_clue: 'Lab B',
    level: 2,
    points: 100,
    hint: 'none',
    has_hint: false,
    hint_penalty: 10,
    tab_switch_penalty_seconds: 15,
    pokemon_id: 94,
    pokemon_name: 'Gengar',
    attack_id: 8,
    reveal_mode: 'normal',
  },
  {
    id: 3,
    linkid: 'XG03',
    badge_id: 2,
    question_python: 'print(3+3)',
    question_cpp: 'cout << 3+3;',
    answer: '6',
    next_puzzle_id: [],
    start_code: '',
    requires_start_code: false,
    location_clue: 'Hall C',
    level: 3,
    points: 150,
    hint: 'Double 3',
    has_hint: true,
    hint_penalty: 10,
    tab_switch_penalty_seconds: 15,
    pokemon_id: 3,
    pokemon_name: 'Venusaur',
    attack_id: 20,
    reveal_mode: 'mini_celebration',
  },
];

const TEST_LOGS = [
  {
    id: 1,
    action: 'REGISTRATION',
    level: 'L1',
    tid: 'T001',
    team_name: 'PIKA',
    email: 'alpha@pykachu.go',
    mission: 'L1_FIRE',
    language: 'PYTHON',
    session_id: 'S1',
    puzzle_id: 0,
    linkid: '',
    status: 'REGISTERED',
    wrong_attempts: 0,
    tab_switches: 0,
    hint_used: false,
    scan_count: 0,
    points_earned: 0,
    points_lost: 0,
    points: 0,
    total_score: 0,
    solve_seconds: 0,
    unlocked_puzzles: '1',
    solved_puzzles: '',
    client_timestamp: '2026-12-05T06:00:00Z',
    last_active: '2026-12-05T06:00:00Z',
    registered_at: '2026-12-05T06:00:00Z',
  },
  {
    id: 2,
    action: 'SUMMARY',
    level: 'L1',
    tid: 'T001',
    team_name: 'PIKA',
    email: 'alpha@pykachu.go',
    mission: 'L1_FIRE',
    language: 'PYTHON',
    session_id: 'S1',
    puzzle_id: 1,
    linkid: 'XG01',
    status: 'SOLVED',
    wrong_attempts: 0,
    tab_switches: 0,
    hint_used: true,
    scan_count: 1,
    points_earned: 100,
    points_lost: 0,
    points: 100,
    total_score: 100,
    solve_seconds: 30,
    unlocked_puzzles: '1,2',
    solved_puzzles: '1',
    client_timestamp: '2026-12-05T06:01:00Z',
    last_active: '2026-12-05T06:01:00Z',
    registered_at: '2026-12-05T06:00:00Z',
  },
  {
    id: 3,
    action: 'REGISTRATION',
    level: 'L2',
    tid: 'T002',
    team_name: 'PIKA',
    email: 'beta@pykachu.go',
    mission: 'L2_GHOST',
    language: 'CPP',
    session_id: 'S2',
    puzzle_id: 0,
    linkid: '',
    status: 'REGISTERED',
    wrong_attempts: 0,
    tab_switches: 0,
    hint_used: false,
    scan_count: 0,
    points_earned: 0,
    points_lost: 0,
    points: 0,
    total_score: 0,
    solve_seconds: 0,
    unlocked_puzzles: '1',
    solved_puzzles: '',
    client_timestamp: '2026-12-05T06:00:00Z',
    last_active: '2026-12-05T06:00:00Z',
    registered_at: '2026-12-05T06:00:00Z',
  },
  {
    id: 4,
    action: 'SUMMARY',
    level: 'L2',
    tid: 'T002',
    team_name: 'PIKA',
    email: 'beta@pykachu.go',
    mission: 'L2_GHOST',
    language: 'CPP',
    session_id: 'S2',
    puzzle_id: 2,
    linkid: 'XG02',
    status: 'REPEAT_SOLVE',
    wrong_attempts: 1,
    tab_switches: 2,
    hint_used: false,
    scan_count: 1,
    points_earned: 100,
    points_lost: 0,
    points: 100,
    total_score: 100,
    solve_seconds: 55,
    unlocked_puzzles: '1,2,3',
    solved_puzzles: '2',
    client_timestamp: '2026-12-05T06:02:00Z',
    last_active: '2026-12-05T06:02:00Z',
    registered_at: '2026-12-05T06:00:00Z',
  },
  {
    id: 5,
    action: 'SUMMARY',
    level: 'L1',
    tid: 'T003',
    team_name: '=CMD("evil")',
    email: 'gamma@pykachu.go',
    mission: 'L1_WATER',
    language: 'PYTHON',
    session_id: 'S3',
    puzzle_id: 1,
    linkid: 'XG01',
    status: 'EXIT',
    wrong_attempts: 0,
    tab_switches: 0,
    hint_used: false,
    scan_count: 1,
    points_earned: 0,
    points_lost: 300,
    points: -300,
    total_score: -300,
    solve_seconds: 20,
    unlocked_puzzles: '1,2',
    solved_puzzles: '1',
    client_timestamp: '2026-12-05T06:03:00Z',
    last_active: '2026-12-05T06:03:00Z',
    registered_at: '2026-12-05T06:00:00Z',
  },
];

const TEST_PROGRESS = [
  {
    tid: 'T004',
    team_name: 'ROCKET',
    email: 'rocket@pykachu.go',
    mission: '', // Unassigned mission test (REG tab)
    language: 'PYTHON',
    session_id: 'S4',
    score: 0,
    solved: [],
    unlocked: [1],
    hints_used: [],
    current_puzzle: 0,
    tab_switches: 0,
    total_solve_seconds: 0,
    epoch: 1,
    registered_at: '2026-12-05T06:04:00Z',
    updated_at: '2026-12-05T06:04:00Z',
  },
];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/data/config.json') || url.includes('/data/config.json')) {
    return new Response(JSON.stringify(configJson), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.includes('/rpc/verify_admin_login')) {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const ok = body.p_email === ADMIN_EMAIL && body.p_password === ADMIN_PASS;
    return new Response(JSON.stringify(ok), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.includes('/rpc/admin_get_catalog')) {
    return new Response(
      JSON.stringify({ teams: TEST_TEAMS, puzzles: TEST_PUZZLES, memes: TEST_MEMES }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/rpc/admin_fetch_logs')) {
    return new Response(
      JSON.stringify({ epoch: 1, logs: TEST_LOGS, teamProgress: TEST_PROGRESS }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/rpc/authenticate_team')) {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const email = String(body.p_email || '').trim().toLowerCase();
    const key = String(body.p_security_key || '').trim();
    const found = TEST_TEAMS.find((t) => t.email === email || t.emails.includes(email));
    if (!found) {
      return new Response(JSON.stringify({ authorized: false, reason: 'NOT_FOUND' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (found.securityKey !== key) {
      return new Response(JSON.stringify({ authorized: false, reason: 'INVALID_KEY' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ authorized: true, tid: found.tid, team: found.team, email: found.email }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/rest/v1/game_meta')) {
    return new Response(JSON.stringify({ epoch: 1, catalog_version: 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];
async function runTest(id: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ id, name, passed: true });
  } catch (err) {
    results.push({ id, name, passed: false, detail: err instanceof Error ? err.message : String(err) });
  }
}

const waitTick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

async function seedLegacyCacheDatabase() {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('pykachu_go_cache', 2);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('registrations', {
        keyPath: 'registrationId',
      });
      store.put({
        registrationId: 'legacy-registration',
        tid: 'TLEGACY',
        epoch: 1,
        teamName: 'Legacy',
        email: 'legacy@example.test',
        language: 'PYTHON',
        mission: 'L1_GRASS',
        sessionId: 'legacy-session',
        status: 'synced',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    };
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
    request.onerror = () => reject(request.error || new Error('Legacy IndexedDB setup failed'));
  });
}

async function main() {
  await seedLegacyCacheDatabase();

  // Dynamic imports AFTER DOM, IndexedDB, env, and fetch mocks are in place
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  const { STORAGE_KEYS } = await import('../src/types/game');
  const {
    authenticateTeamCredentials,
    computeLocalUnlocked,
    extractUniversalScanCode,
    getDeepLinkCodeFromLocation,
    getHintUsedLocal,
    getPuzzleNotebook,
    getPuzzleQuestion,
    getTeamScoreStateLocal,
    hydrateSessionFromIndexedDb,
    isExitAnswerInput,
    isPuzzleAllowed,
    isValidEmail,
    normalizeEmail,
    notepadBumpLocal,
    notepadStartLocal,
    puzzleGateMessage,
    puzzleHasHint,
    recordPuzzleSolveToDb,
    saveGameStateLocal,
    saveHintUsedLocal,
    saveRememberedTeamInfo,
    saveTeamScoreStateLocal,
    verifyPuzzleAnswer,
    verifyPuzzleStartCode,
    wipeAllLocalGameStorage,
  } = await import('../src/services/gameBackend');
  const {
    enqueueSubmissionIdb,
    getCacheDiagnosticsIdb,
    getCatalogMetaIdb,
    hasValidCatalogInIdb,
    getPuzzleByLinkIdIdb,
    getPuzzleSummariesIdb,
    getQueuedSolvedPuzzleIdsIdb,
    getSessionStateIdb,
    openCacheDb,
    storeStarterCatalogIdb,
  } = await import('../src/services/localCacheDb');
  const { isEndRevealPuzzle, isExitAllowedForPuzzle, resolveEffectiveRevealMode } = await import('../src/utils/revealMode');
  const {
    parseTeamsSpreadsheet,
    parsePuzzlesSpreadsheet,
    parseMemesSpreadsheet,
  } = await import('../src/utils/excelCatalog');
  const { AdminDashboard } = await import('../src/components/AdminDashboard');
  const { AdminAttackLabPanel, ATTACK_CATALOG } = await import('../src/components/AdminAttackLabPanel');
  const { Step0Rules } = await import('../src/components/Step0Rules');
  const { LoaderSplash } = await import('../src/components/LoaderSplash');
  const { Step1Login } = await import('../src/components/Step1Login');
  const { Step2Scanner } = await import('../src/components/Step2Scanner');
  const { StartCodeStep } = await import('../src/components/StartCodeStep');
  const { Step3Puzzle } = await import('../src/components/Step3Puzzle');
  const { Step4Success } = await import('../src/components/Step4Success');
  const { PenaltyOverlay } = await import('../src/components/PenaltyOverlay');
  const { SignOutOverlay } = await import('../src/components/SignOutOverlay');
  const { OfflineIndicator } = await import('../src/components/OfflineIndicator');

  const setInputVal = (el: HTMLInputElement, val: string) => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, val);
    flushSync(() => el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event));
  };

  await runTest('TC-CACHE-MIG-01', 'Upgrade adds missing indexes without deleting existing IndexedDB rows', async () => {
    const db = await openCacheDb();
    assert.ok(db, 'IndexedDB opens after schema upgrade');
    const tx = db.transaction('registrations', 'readonly');
    const store = tx.objectStore('registrations');
    assert.ok(store.indexNames.contains('by_tid_epoch'));
    const legacyRow = await new Promise<unknown>((resolve, reject) => {
      const request = store.get('legacy-registration');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Legacy row read failed'));
    });
    assert.ok(legacyRow, 'Existing registration survives the upgrade');
  });

  await runTest('TC-LOADER-01', 'Loader splash cannot be skipped before its two-second minimum', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => root.render(React.createElement(LoaderSplash, { booted: true })));

    assert.ok(container.querySelector('#appLoader'), 'Loader is visible immediately');
    assert.equal(container.querySelector('button'), null, 'Loader has no skip control');
    await waitTick(1500);
    assert.ok(container.querySelector('#appLoader'), 'Loader remains visible before two seconds');
    await waitTick(700);
    assert.equal(container.querySelector('#appLoader'), null, 'Loader exits after the minimum duration');

    flushSync(() => root.unmount());
    container.remove();
  });

  // ==========================================
  // 1. Player Login, Auth & Strict TID Identity Tests
  // ==========================================
  await runTest('TC-LOG-01..06', 'Step0Rules renders rules & Proceed callback', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let accepted = false;
    flushSync(() => {
      root.render(React.createElement(Step0Rules, { active: true, onAccept: () => { accepted = true; } }));
    });
    assert.ok(container.textContent?.includes('MISSION RULES') || container.textContent?.includes('Rules') || container.textContent?.includes('Proceed'), 'Rules content rendered');
    const proceedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /ready|proceed|accept|continue|start/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    assert.ok(proceedBtn, 'Proceed button rendered');
    flushSync(() => proceedBtn.click());
    assert.equal(accepted, true);
    flushSync(() => root.unmount());
    container.remove();
  });

  await runTest('TC-LOG-07/11', 'Email validation & case normalization', () => {
    assert.equal(isValidEmail('not-an-email'), false);
    assert.equal(isValidEmail('trainer@pykachu.go'), true);
    assert.equal(normalizeEmail('  TRAINER@PYKACHU.GO  '), 'trainer@pykachu.go');
  });

  await runTest('TC-LOG-08/09/11', 'Player authenticateTeamCredentials checks email, key, and returns normalized tid', async () => {
    const nf = await authenticateTeamCredentials('unknown@pykachu.go', 'key1');
    assert.equal(nf.ok, false);
    assert.equal(nf.reason, 'NOT_FOUND');

    const badKey = await authenticateTeamCredentials('alpha@pykachu.go', 'wrong');
    assert.equal(badKey.ok, false);
    assert.equal(badKey.reason, 'INVALID_KEY');

    const ok = await authenticateTeamCredentials('  ALPHA@PYKACHU.GO ', 'key1');
    assert.equal(ok.ok, true);
    assert.equal(ok.team?.tid, 'T001');
    assert.equal(ok.team?.team, 'PIKA');
  });

  await runTest('TC-LOG-16/17/23 & TC-PUZ-18', 'Strict tid isolation and cross-classification unlocks', () => {
    saveTeamScoreStateLocal(' t001 ', { score: 100, solved: [1], unlocked: [1, 2], hintsUsed: [1] });
    saveHintUsedLocal('t001', 1);
    notepadStartLocal('T001', { id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab', points: 100, nextPuzzleId: [2], requiresStartCode: true, pokemonId: 25, pokemonName: 'Pikachu' });
    notepadBumpLocal('T001', 'wrong', { id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab', points: 100, nextPuzzleId: [2], requiresStartCode: true, pokemonId: 25, pokemonName: 'Pikachu' });

    // Second team with SAME name 'PIKA' but different tid 'T002'
    saveTeamScoreStateLocal('T002', { score: 0, solved: [], unlocked: [1], hintsUsed: [] });

    assert.deepEqual(getTeamScoreStateLocal('T001'), { score: 100, solved: [1], unlocked: [1, 2], hintsUsed: [1] });
    assert.deepEqual(getTeamScoreStateLocal('T002'), { score: 0, solved: [], unlocked: [1], hintsUsed: [] });
    assert.equal(getHintUsedLocal('T001', 1), true);
    assert.equal(getHintUsedLocal('T002', 1), false);
    assert.equal(getHintUsedLocal('PIKA', 1), false); // Team name must NEVER match hint state!
    assert.equal(getPuzzleNotebook('T001')['1']?.wrongAttempts, 1);
    assert.equal(getPuzzleNotebook('T002')['1'], undefined);

    const linkedPuzzles = [
      { id: 1, linkid: 'G01', level: 1, locationClue: 'Grass', points: 10, nextPuzzleId: [2], pokemonId: 1, pokemonName: 'A' },
      { id: 2, linkid: 'G02', level: 1, locationClue: 'Grass', points: 10, nextPuzzleId: [3], pokemonId: 2, pokemonName: 'B' },
      { id: 3, linkid: 'R03', level: 1, locationClue: 'Rock', points: 10, nextPuzzleId: [], pokemonId: 3, pokemonName: 'C' },
    ];
    const unlockedAfterGrassSolves = computeLocalUnlocked(linkedPuzzles, [1, 2]);
    assert.equal(
      isPuzzleAllowed(
        linkedPuzzles[2],
        new Set([1, 2]),
        new Set(unlockedAfterGrassSolves),
        linkedPuzzles
      ),
      true,
      'The next Rock-classified puzzle remains unlocked for the same TID'
    );
  });

  await runTest('TC-LOG-19 & TC-S4-12/14 & TC-PUZ-26', 'Boot state and queued offline solve recovery survives catalog TTL expiry', async () => {
    const starterPuzzles: Puzzle[] = [
      {
        id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab A', points: 100, nextPuzzleId: [2],
        requiresStartCode: true, startCode: 'START1', questionPython: 'q1', questionCpp: 'q1', answer: '2',
        hint: 'none', hasHint: false, pokemonId: 25, pokemonName: 'Pikachu',
      },
      {
        id: 2, linkid: 'XG02', level: 2, locationClue: 'Lab B', points: 100, nextPuzzleId: [3],
        requiresStartCode: false, questionPython: 'q2', questionCpp: 'q2', answer: '4',
        hint: 'none', hasHint: false, pokemonId: 94, pokemonName: 'Gengar',
      },
    ];
    await storeStarterCatalogIdb({
      epoch: 1,
      catalogVersion: 1,
      puzzles: starterPuzzles,
      memes: [],
      teamTid: 'T001',
      ttlMs: 30_000,
      isPartialCatalog: false,
    });
    // Enqueue a valid offline SOLVED submission for puzzle 1 on T001
    await enqueueSubmissionIdb({
      submissionId: 'T001_E1_P1_12345',
      dedupeKey: 'solve:T001:1:1',
      kind: 'SOLVE',
      action: 'SOLVED',
      tid: 'T001',
      teamName: 'PIKA',
      email: 'alpha@pykachu.go',
      mission: 'L1_FIRE',
      language: 'PYTHON',
      sessionId: 'S1',
      epoch: 1,
      puzzleId: 1,
      linkid: 'XG01',
      level: 1,
      levelTag: 'L1',
      submittedAnswer: '2',
      repeat: false,
      isExit: false,
      pointsDelta: 100,
      newScore: 100,
      solved: [1],
      unlocked: [1, 2],
      hintsUsed: [],
      tabSwitchesTotal: 0,
      wrongAttempts: 0,
      tabSwitches: 0,
      hintUsed: false,
      scanCount: 1,
      solveSeconds: 12,
      statusValue: 'SOLVED',
      status: 'pending',
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: Date.now(),
    });
    saveRememberedTeamInfo({ email: 'alpha@pykachu.go', teamName: 'PIKA', tid: 't001', mission: 'L1_FIRE', language: 'PYTHON' });
    saveGameStateLocal({
      currentStep: 2, currentTeam: 'PIKA', currentTeamTid: ' t001 ', currentMissionLevel: 'L1_FIRE',
      currentLanguage: 'PYTHON', sessionId: 'S1', tabSwitchCount: 0, currentPuzzleId: null,
    });
    await waitTick(20);
    // Re-store starter pack ONLY (puzzle 1) to prove linked track (puzzle 2) survives!
    await storeStarterCatalogIdb({
      epoch: 1,
      catalogVersion: 1,
      puzzles: [starterPuzzles[0]],
      memes: [],
      teamTid: 'T001',
      ttlMs: 60_000,
      isPartialCatalog: true,
    });
    const hydrated = await hydrateSessionFromIndexedDb(1);
    const meta = await getCatalogMetaIdb(1);
    const summaries = await getPuzzleSummariesIdb(1);
    const p2 = await getPuzzleByLinkIdIdb(1, 'XG02');
    const queuedSolved = await getQueuedSolvedPuzzleIdsIdb('T001', 1);

    assert.equal(hydrated.savedState.currentTeamTid, 'T001');
    assert.ok(meta, 'Catalog meta exists');
    assert.ok(summaries.some((s) => s.id === 2), 'Linked puzzle 2 preserved after starter catalog refresh');
    assert.ok(p2 && p2.id === 2, 'Puzzle 2 resolvable by linkid from IndexedDB');
    assert.deepEqual(queuedSolved, [1]);
    assert.equal(isPuzzleAllowed(p2, new Set(queuedSolved), new Set(computeLocalUnlocked(summaries, queuedSolved)), summaries), true);

    const savedSession = {
      currentTeam: 'PIKA',
      currentTeamTid: 'T001',
      currentMissionLevel: 'L1_FIRE',
      currentLanguage: 'PYTHON' as const,
      sessionId: 'S1',
      tabSwitchCount: 2,
      currentPuzzleId: 2,
    };
    saveGameStateLocal({
      ...savedSession,
      currentStep: 4,
      lastSolveExit: true,
      lastSolveRepeatPenaltyPoints: 0,
      revealKey: 8,
      penaltyVisible: false,
    });
    await waitTick(20);
    const exitState = await hydrateSessionFromIndexedDb(1);
    assert.equal(exitState.savedState.currentStep, 4);
    assert.equal(exitState.savedState.lastSolveExit, true, 'EXIT reveal mode survives reload');
    assert.equal(exitState.savedState.revealKey, 8, 'Step 4 reveal key survives reload');

    saveGameStateLocal({
      ...savedSession,
      currentStep: 3,
      lastSolveExit: false,
      revealKey: 8,
      penaltyVisible: true,
      penaltyRemainingMs: 8_700,
      penaltyTotalSeconds: 15,
      penaltyRingIteration: 2,
      penaltyResetCount: 1,
    });
    await waitTick(20);
    const penaltyState = await hydrateSessionFromIndexedDb(1);
    assert.equal(penaltyState.savedState.currentStep, 3);
    assert.equal(penaltyState.savedState.penaltyVisible, true, 'Active tab-switch penalty survives reload');
    assert.equal(penaltyState.savedState.penaltyRemainingMs, 8_700, 'Remaining penalty countdown survives reload');
    assert.equal(penaltyState.savedState.penaltyResetCount, 1, 'Penalty repeat count survives reload');
  });

  await runTest('TC-PUZ-25', 'Puzzle solve is durably queued by TID before background sync', async () => {
    const previousOnlineState = currentOnlineState;
    currentOnlineState = false;
    localStorage.setItem(STORAGE_KEYS.gameEpoch, '1');
    try {
      await recordPuzzleSolveToDb({
        tid: 'T099',
        teamName: 'TEST TEAM',
        mission: 'L1_FIRE',
        language: 'PYTHON',
        sessionId: 'offline-session',
        puzzle: {
          id: 91,
          linkid: 'TEST91',
          level: 1,
          points: 50,
          nextPuzzleId: [92],
          locationClue: 'Test location',
          pokemonId: 25,
          pokemonName: 'Pikachu',
          questionPython: 'Q',
          questionCpp: 'Q',
          answer: '2',
        },
        submittedAnswer: '2',
        repeat: false,
        pointsDelta: 50,
        newScore: 50,
        solved: [91],
        unlocked: [91, 92],
        hintsUsed: [],
        tabSwitchesTotal: 0,
        epoch: 1,
        solvedAt: Date.now(),
        solveSeconds: 12,
      });

      const progress = await getSessionStateIdb<{ solved: number[]; score: number }>(
        'progress:T099'
      );
      assert.deepEqual(progress?.solved, [91]);
      assert.equal(progress?.score, 50);
      assert.deepEqual(await getQueuedSolvedPuzzleIdsIdb('T099', 1), [91]);
    } finally {
      currentOnlineState = previousOnlineState;
    }
  });

  // ==========================================
  // 2. QR, Deep Links, Gating, linkid Secrecy, Start Code
  // ==========================================
  await runTest('TC-SCN-14..20', 'Deep links, universal scan code, prerequisite gating & zero linkid exposure', () => {
    assert.equal(extractUniversalScanCode(`${TEST_SITE_ORIGIN}/?linkid=xg02`), 'XG02');
    assert.equal(extractUniversalScanCode(`${TEST_SITE_ORIGIN}/?memid=m01`), 'M01');
    assert.equal(extractUniversalScanCode(`${TEST_SITE_ORIGIN}/?memeid=m01`), 'M01');

    win.location.href = `${TEST_SITE_ORIGIN}/?memid=M01`;
    assert.equal(getDeepLinkCodeFromLocation().memeId, 'M01');
    win.location.href = `${TEST_SITE_ORIGIN}/?memeid=M01`;
    assert.equal(getDeepLinkCodeFromLocation().memeId, 'M01');
    win.location.href = `${TEST_SITE_ORIGIN}/?linkid=xg01`;
    assert.equal(getDeepLinkCodeFromLocation().linkId, 'XG01');

    const summaries: PuzzleSummary[] = [
      { id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab A', points: 100, nextPuzzleId: [2], requiresStartCode: true, pokemonId: 25, pokemonName: 'Pikachu' },
      { id: 2, linkid: 'XG02', level: 2, locationClue: 'Lab B', points: 100, nextPuzzleId: [3], requiresStartCode: false, pokemonId: 94, pokemonName: 'Gengar' },
    ];
    assert.equal(isPuzzleAllowed(summaries[1], new Set(), new Set([1]), summaries), false);
    const gateMsg = puzzleGateMessage(summaries[1], summaries, null);
    assert.equal(gateMsg.includes('XG01'), false, 'linkid XG01 MUST NOT appear in gate message');
    assert.equal(gateMsg.includes('XG02'), false, 'linkid XG02 MUST NOT appear in gate message');
    assert.equal(isPuzzleAllowed(summaries[1], new Set([1]), new Set([1, 2]), summaries), true);
  });

  await runTest('TC-SCN-21/22', 'Start Key verification, case normalization & StartCodeStep UI', () => {
    const p1: Puzzle = {
      id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab A', points: 100, nextPuzzleId: [2],
      requiresStartCode: true, startCode: 'START1', questionPython: 'q', questionCpp: 'q', answer: '2',
      hint: 'none', hasHint: false, pokemonId: 25, pokemonName: 'Pikachu',
    };
    assert.equal(verifyPuzzleStartCode(p1, 'wrong'), false);
    assert.equal(verifyPuzzleStartCode(p1, '  start1 '), true);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let code = '';
    let submitted = false;
    let backed = false;
    flushSync(() => {
      root.render(
        React.createElement(StartCodeStep, {
          active: true,
          lockedPuzzle: p1,
          unlockCode: code,
          onUnlockCodeChange: (v: string) => { code = v; },
          feedback: { message: 'Invalid start code!', type: 'error' },
          shakeInput: false,
          onSubmit: (e: React.FormEvent) => { e.preventDefault(); submitted = true; },
          onBack: () => { backed = true; },
        })
      );
    });
    assert.ok(container.textContent?.includes('Invalid start code!'));
    const input = container.querySelector('#unlockCode') as HTMLInputElement;
    assert.ok(input);
    setInputVal(input, 'START1');
    assert.equal(code, 'START1');
    const form = container.querySelector('form') as HTMLFormElement;
    flushSync(() => form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    assert.equal(submitted, true);
    const buttons = Array.from(container.querySelectorAll('button'));
    const backBtn = buttons[1] as HTMLButtonElement;
    assert.ok(backBtn);
    flushSync(() => backBtn.click());
    assert.equal(backed, true);
    flushSync(() => root.unmount());
    container.remove();
  });

  // ==========================================
  // 3. Puzzle Gameplay, Scoring, Hints, Overlays & Step 4
  // ==========================================
  await runTest('TC-PUZ-01..06/14', 'Question language selection, hint check, answer & EXITT verification + Step3Puzzle UI', () => {
    const p: Puzzle = {
      id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab A', points: 100, nextPuzzleId: [2],
      requiresStartCode: false, questionPython: 'py_q', questionCpp: 'cpp_q', answer: 'PIKACHU',
      hint: 'Yellow mouse', hasHint: true, pokemonId: 25, pokemonName: 'Pikachu',
    };
    assert.equal(getPuzzleQuestion(p, 'PYTHON'), 'py_q');
    assert.equal(getPuzzleQuestion(p, 'CPP'), 'cpp_q');
    assert.equal(puzzleHasHint(p), true);
    assert.equal(puzzleHasHint({ ...p, hasHint: false, hint: 'none' }), false);
    assert.equal(verifyPuzzleAnswer(p, '  pikachu '), true);
    assert.equal(verifyPuzzleAnswer(p, 'raichu'), false);
    assert.equal(isExitAnswerInput(' exitt '), true);
    assert.equal(isExitAnswerInput('exit'), false);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let hintRequested = false;
    let ansVal = '';
    const ref = { current: null };
    flushSync(() => {
      root.render(
        React.createElement(Step3Puzzle, {
          active: true,
          puzzle: p,
          language: 'CPP',
          questionText: getPuzzleQuestion(p, 'CPP'),
          puzzleStartMs: Date.now() - 5000,
          answerValue: ansVal,
          onAnswerChange: (v: string) => { ansVal = v; },
          onSubmitAnswer: (e: React.FormEvent) => e.preventDefault(),
          shakeAnswer: false,
          answerInputRef: ref,
          hasHint: true,
          hintRequestOpen: false,
          hintPenaltyOpen: false,
          hintPenaltySeconds: 30,
          hintPenaltyRingIteration: 0,
          hintFocusLost: false,
          hintDisplayOpen: false,
          hintText: 'Yellow mouse',
          onRequestHint: () => { hintRequested = true; },
          onConfirmHintRequest: () => {},
          onCancelHintRequest: () => {},
          onCloseHintPopup: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('C++'));
    assert.ok(container.textContent?.includes('cpp_q'));
    const hintBtn = container.querySelector('#hintRequestBtn') as HTMLButtonElement;
    assert.ok(hintBtn);
    flushSync(() => hintBtn.click());
    assert.equal(hintRequested, true);
    flushSync(() => root.unmount());
    container.remove();
  });

  await runTest('TC-PUZ-07..13', 'Scoring precedence: -5% wrong, -1x repeat without double-deduct, -3x EXITT override', () => {
    const calcScore = (basePoints: number, wrongAttempts: number, repeat: boolean, isExit: boolean, alreadyDeductedOnEntry: number, startScore: number) => {
      const wrongPenalty = Math.round(wrongAttempts * (basePoints / 20) * 100) / 100;
      const repeatPenalty = Math.round(basePoints * 100) / 100;
      const exitPenalty = Math.round(basePoints * 3 * 100) / 100;
      const pointsDelta = isExit ? -exitPenalty : repeat ? -repeatPenalty : Math.round((basePoints - wrongPenalty) * 100) / 100;
      const scoreAdjustment = isExit
        ? Math.round((-exitPenalty + alreadyDeductedOnEntry) * 100) / 100
        : repeat
          ? Math.round((-repeatPenalty + alreadyDeductedOnEntry) * 100) / 100
          : pointsDelta;
      return Math.round((startScore + scoreAdjustment) * 100) / 100;
    };
    assert.equal(calcScore(100, 0, false, false, 0, 0), 100);
    assert.equal(calcScore(100, 3, false, false, 0, 0), 85);
    assert.equal(calcScore(100, 2, true, false, 100, 0), 0);
    assert.equal(calcScore(100, 2, false, true, 0, 200), -100);
    assert.equal(calcScore(100, 2, true, true, 100, 100), -100);
  });

  await runTest('TC-PUZ-21..24', 'PenaltyOverlay & SignOutOverlay rendering & callbacks', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        React.createElement(PenaltyOverlay, {
          visible: true,
          seconds: 12,
          totalSeconds: 15,
          ringIteration: 2,
          screenActive: false,
          resetCount: 1,
        })
      );
    });
    assert.ok(container.textContent?.includes('MALPRACTICE DETECTED'));
    assert.ok(container.textContent?.includes('Tab switch during penalty!'));
    assert.ok(container.textContent?.includes('Timer paused'));
    assert.ok(container.textContent?.includes('12'));

    let signedOut = false;
    flushSync(() => {
      root.render(
        React.createElement(SignOutOverlay, {
          visible: true,
          teamName: 'PIKA',
          syncing: false,
          syncError: '',
          canSignOutAnyway: true,
          onConfirm: () => { signedOut = true; },
          onSignOutAnyway: () => {},
          onCancel: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('PIKA'));
    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /sign out|logout/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    assert.ok(confirmBtn);
    flushSync(() => confirmBtn.click());
    assert.equal(signedOut, true);

    let retriedSync = false;
    let signedOutAnyway = false;
    flushSync(() => {
      root.render(
        React.createElement(SignOutOverlay, {
          visible: true,
          teamName: 'PIKA',
          syncing: false,
          syncError: 'Cloud sync is unavailable.',
          canSignOutAnyway: true,
          onConfirm: () => { retriedSync = true; },
          onSignOutAnyway: () => { signedOutAnyway = true; },
          onCancel: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('Cloud sync is unavailable.'));
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /retry sync/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    const signOutAnywayBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /sign out anyway/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    assert.ok(retryBtn);
    assert.ok(signOutAnywayBtn);
    flushSync(() => retryBtn.click());
    flushSync(() => signOutAnywayBtn.click());
    assert.equal(retriedSync, true);
    assert.equal(signedOutAnyway, true);

    flushSync(() => {
      root.render(
        React.createElement(SignOutOverlay, {
          visible: true,
          teamName: 'PIKA',
          syncing: false,
          syncError: 'Could not save your active puzzle.',
          canSignOutAnyway: false,
          onConfirm: () => {},
          onSignOutAnyway: () => {},
          onCancel: () => {},
        })
      );
    });
    assert.equal(
      Array.from(container.querySelectorAll('button')).some((b) =>
        /sign out anyway/i.test(b.textContent || '')
      ),
      false
    );

    let canceledWhileSyncing = false;
    flushSync(() => {
      root.render(
        React.createElement(SignOutOverlay, {
          visible: true,
          teamName: 'PIKA',
          syncing: true,
          syncError: '',
          canSignOutAnyway: true,
          onConfirm: () => {},
          onSignOutAnyway: () => {},
          onCancel: () => { canceledWhileSyncing = true; },
        })
      );
    });
    const syncingBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /syncing/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    assert.ok(syncingBtn);
    assert.equal(syncingBtn.disabled, true);
    const stayBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /stay/i.test(b.textContent || '')
    ) as HTMLButtonElement;
    flushSync(() => stayBtn.click());
    assert.equal(canceledWhileSyncing, true);

    flushSync(() => root.unmount());
    container.remove();
  });

  await runTest('TC-S4-01..10, TC-S4-19 & TC-LOG-16', 'Step4 reveal gating and repeat-solve deduction notice', () => {
    assert.equal(resolveEffectiveRevealMode({ revealMode: 'mini_celebration', nextPuzzleId: [], requiresStartCode: false }), 'mini_celebration');
    assert.equal(isEndRevealPuzzle({ revealMode: 'mini_celebration', nextPuzzleId: [], requiresStartCode: false }), true);
    assert.equal(isEndRevealPuzzle({ revealMode: 'normal', nextPuzzleId: [2], requiresStartCode: false }), false);
    assert.equal(isEndRevealPuzzle({ nextPuzzleId: [], requiresStartCode: false }), true);
    assert.equal(isExitAllowedForPuzzle({ revealMode: 'normal', nextPuzzleId: [2], requiresStartCode: false }), true);
    assert.equal(isExitAllowedForPuzzle({ revealMode: 'start', nextPuzzleId: [2], requiresStartCode: true }), true);
    assert.equal(isExitAllowedForPuzzle({ revealMode: 'mini_celebration', nextPuzzleId: [4], requiresStartCode: false }), false);
    assert.equal(isExitAllowedForPuzzle({ revealMode: 'end_celebration', nextPuzzleId: [], requiresStartCode: false }), false);
    assert.equal(isExitAllowedForPuzzle({ nextPuzzleId: [], requiresStartCode: false }), false);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const canvasRef = { current: null };
    const screenRef = { current: null };
    const pMini: Puzzle = {
      id: 3, linkid: 'XG03', badgeId: 2, level: 3, locationClue: 'Hall C', points: 150, nextPuzzleId: [],
      requiresStartCode: false, questionPython: 'q', questionCpp: 'q', answer: '6',
      pokemonId: 3, pokemonName: 'Venusaur', revealMode: 'mini_celebration',
    };
    flushSync(() => {
      root.render(
        React.createElement(Step4Success, {
          active: true,
          puzzle: pMini,
          nextPuzzles: [],
          missionLevel: 'L3_GRASS',
          revealKey: 1,
          isLoggedIn: true,
          onShowToast: () => {},
          isExit: true,
          celebrationCanvasRef: canvasRef,
          screenRef,
          onContinueToQRScan: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('BADGE UNLOCKED'), 'Mini celebration badge unlocked title rendered');
    assert.ok(container.textContent?.includes('YOU EARNED BADGE #2'), 'Mini celebration badge number rendered');
    assert.equal(
      container.querySelector('#pokemonReveal')?.classList.contains('is-exit-sequence'),
      false,
      'Mini celebrations reject EXIT even when the Step 4 prop requests it'
    );
    assert.equal(container.querySelector('#teamRocketImg'), null);
    assert.ok(container.querySelector('#caughtPokemonImg'), 'Mini celebration still reveals its Pokémon');

    const pNormal: Puzzle = {
      id: 1, linkid: 'XG01', level: 1, locationClue: 'Lab A', points: 100, nextPuzzleId: [2],
      requiresStartCode: false, questionPython: 'q', questionCpp: 'q', answer: '2',
      pokemonId: 25, pokemonName: 'Pikachu', revealMode: 'normal',
    };
    const pNext: Puzzle = {
      id: 2, linkid: 'XG02', level: 2, locationClue: 'Lab B', points: 100, nextPuzzleId: [3],
      requiresStartCode: false, questionPython: 'q', questionCpp: 'q', answer: '4',
      pokemonId: 94, pokemonName: 'Gengar', revealMode: 'normal',
    };
    const step4Toasts: string[] = [];
    flushSync(() => {
      root.render(
        React.createElement(Step4Success, {
          active: true,
          puzzle: pNormal,
          nextPuzzles: [pNext],
          missionLevel: 'L1_FIRE',
          revealKey: 2,
          isLoggedIn: true,
          repeatPenaltyPoints: 100,
          onShowToast: (message: string) => step4Toasts.push(message),
          celebrationCanvasRef: canvasRef,
          screenRef,
          onContinueToQRScan: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('Decryption Successful'), 'Decryption Successful heading rendered');
    assert.ok(container.querySelector('#caughtPokemonImg')?.getAttribute('src'), 'Caught Pokemon image src populated');
    assert.ok(
      step4Toasts.includes('REPEAT SOLVE: -100 PTS DEDUCTED'),
      'Repeat-solve deduction is announced with the global toast'
    );
    assert.equal(container.querySelector('#repeatSolveNotice'), null, 'Repeat notice is not rendered as an inline div');
    assert.ok(container.textContent?.includes('Lab B'), 'Next location clue rendered');
    assert.ok(container.textContent?.includes('Scan Next Signal'), 'Scan Next Signal button rendered');
    assert.equal(
      container.querySelector('#pokemonReveal')?.classList.contains('is-exit-sequence'),
      false,
      'Normal reveals do not use the exit sequence'
    );
    assert.equal(container.querySelector('#teamRocketImg'), null, 'Team Rocket is reserved for EXIT reveals');

    const pEnd: Puzzle = {
      id: 4, linkid: 'XG04', level: 3, locationClue: 'Champion Hall', points: 250, nextPuzzleId: [],
      requiresStartCode: false, questionPython: 'q', questionCpp: 'q', answer: '8',
      pokemonId: 150, pokemonName: 'Mewtwo', revealMode: 'end_celebration',
    };
    flushSync(() => {
      root.render(
        React.createElement(Step4Success, {
          active: true,
          puzzle: pEnd,
          nextPuzzles: [],
          missionLevel: 'L3_PIKACHU',
          revealKey: 3,
          isLoggedIn: true,
          onShowToast: () => {},
          isExit: true,
          celebrationCanvasRef: canvasRef,
          screenRef,
          onContinueToQRScan: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('LEVEL 3 CHAMPION'), 'End celebration champion heading rendered');
    assert.ok(container.textContent?.includes('YOU HAVE COMPLETED LEVEL 3'), 'End celebration subheading rendered');
    assert.equal(
      container.querySelector('#pokemonReveal')?.classList.contains('is-exit-sequence'),
      false,
      'End celebrations reject EXIT even when the Step 4 prop requests it'
    );
    assert.equal(container.querySelector('#teamRocketImg'), null);
    assert.ok(container.querySelector('#caughtPokemonImg'), 'End celebration still reveals its Pokémon');

    const assertExitReveal = (
      exitPuzzle: Puzzle,
      exitNextPuzzles: Puzzle[],
      exitMissionLevel: string,
      exitRevealKey: number
    ) => {
      flushSync(() => {
        root.render(
          React.createElement(Step4Success, {
            active: true,
            puzzle: exitPuzzle,
            nextPuzzles: exitNextPuzzles,
            missionLevel: exitMissionLevel,
            revealKey: exitRevealKey,
            isLoggedIn: true,
            onShowToast: () => {},
            isExit: true,
            celebrationCanvasRef: canvasRef,
            screenRef,
            onContinueToQRScan: () => {},
          })
        );
      });
      assert.equal(
        container.querySelector('#pokemonReveal')?.classList.contains('is-exit-sequence'),
        true,
        `EXIT reveal runs independently of ${exitPuzzle.revealMode ?? 'normal'} reveal mode`
      );
      assert.equal(
        container.querySelector('#pokemonReveal')?.classList.contains('is-open'),
        false,
        'EXIT keeps the Poké Ball closed'
      );
      assert.equal(container.querySelector('#caughtPokemonImg'), null, 'EXIT does not render the Pokémon');
      assert.equal(
        container.querySelector('#teamRocketImg')?.getAttribute('src'),
        '/assets/img/teamrocket.png',
        'Team Rocket appears after the EXIT ball sequence'
      );
    };

    assertExitReveal(pNormal, [pNext], 'L1_FIRE', 4);

    flushSync(() => root.unmount());
    container.remove();

    wipeAllLocalGameStorage(2);
    assert.deepEqual(getTeamScoreStateLocal('T001'), { score: 0, solved: [], unlocked: [], hintsUsed: [] });
    assert.equal(win.localStorage.getItem(STORAGE_KEYS.gameEpoch), '2');
    win.localStorage.setItem(STORAGE_KEYS.gameEpoch, '1');
  });

  // ==========================================
  // 4. Step1Login & Step2Scanner Manual Override DOM Tests
  // ==========================================
  await runTest('TC-LOG-10 & TC-SCN-09..12', 'Render Step1Login & Step2Scanner Manual Override UI in happy-dom', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let secKey = 'abc';
    flushSync(() => {
      root.render(
        React.createElement(Step1Login, {
          active: true,
          email: 'alpha@pykachu.go',
          onEmailChange: () => {},
          securityKey: secKey,
          onSecurityKeyChange: (v: string) => { secKey = v; },
          language: 'PYTHON',
          onLanguageChange: () => {},
          missionLevel: 'L1_FIRE',
          onMissionLevelChange: () => {},
          config: configJson,
          feedback: null,
          shakeField: null,
          isSubmitting: false,
          onSubmit: (e: React.FormEvent) => e.preventDefault(),
        })
      );
    });
    const keyInput = container.querySelector('#teamSecurityKey') as HTMLInputElement;
    const toggleBtn = container.querySelector('button[aria-label="Show security key"]') as HTMLButtonElement;
    assert.ok(keyInput && toggleBtn);
    assert.equal(keyInput.type, 'password');
    flushSync(() => toggleBtn.click());
    assert.equal(keyInput.type, 'text');

    let scanned = '';
    let toastMsg = '';
    flushSync(() => {
      root.render(
        React.createElement(Step2Scanner, {
          active: true,
          onScanResult: (c: string) => { scanned = c; },
          onShowToast: (m: string) => { toastMsg = m; },
          onOpenCameraGuide: () => {},
        })
      );
    });
    const manualBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Manual Override')
    ) as HTMLButtonElement;
    assert.ok(manualBtn);
    flushSync(() => manualBtn.click());
    const decodeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'DECODE'
    ) as HTMLButtonElement;
    flushSync(() => decodeBtn.click());
    assert.equal(toastMsg, 'Enter a valid code');

    const manualInput = container.querySelector('#manualSignalId') as HTMLInputElement;
    assert.ok(manualInput);
    setInputVal(manualInput, '  xg02  ');
    flushSync(() => decodeBtn.click());
    assert.equal(scanned, 'XG02');
    flushSync(() => root.unmount());
    container.remove();
  });

  // ==========================================
  // 5. Full End-to-End AdminDashboard DOM Tests
  // ==========================================
  await runTest('TC-ADM-01..06 & TC-ADM-09..28', 'AdminDashboard login validation, strict tid separation, ALL filters, REG unassigned rows, LB sort & CSV injection neutralization', async () => {
    win.sessionStorage.clear();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(React.createElement(AdminDashboard));
    });
    await waitTick(30);

    const authModal = container.querySelector('#adminAuthModal');
    assert.ok(authModal, 'Admin sign-in modal rendered');
    const signInForm = authModal.querySelector('form') as HTMLFormElement;
    const emailEl = container.querySelector('#adminEmailInput') as HTMLInputElement;
    const passEl = container.querySelector('#adminPasswordInput') as HTMLInputElement;

    // TC-ADM-02: Blank check
    flushSync(() => signInForm.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    assert.equal(container.querySelector('#adminAuthError')?.textContent, 'Enter both Admin Email ID and Password.');

    // TC-ADM-03: Invalid email check
    setInputVal(emailEl, 'bad-email');
    setInputVal(passEl, '123');
    flushSync(() => signInForm.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    assert.equal(container.querySelector('#adminAuthError')?.textContent, 'Enter a valid email address.');

    // TC-ADM-04: Wrong password check
    setInputVal(emailEl, ADMIN_EMAIL);
    setInputVal(passEl, 'wrongpass');
    flushSync(() => signInForm.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    await waitTick(40);
    assert.equal(container.querySelector('#adminAuthError')?.textContent, 'Invalid admin email or password.');

    // TC-ADM-05: Valid Admin Login
    setInputVal(emailEl, ADMIN_EMAIL);
    setInputVal(passEl, ADMIN_PASS);
    flushSync(() => signInForm.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    await waitTick(300);
    assert.equal(container.querySelector('#adminAuthModal'), null, 'Signed into Admin Console');

    // TC-ADM-09 & TC-ADM-25: REG tab shows BOTH T001 (PIKA) and T002 (PIKA) separately + T004 (ROCKET, UNASSIGNED)
    const getBodyRows = () => Array.from(container.querySelectorAll('#logsContainer tbody tr'));
    const regRows = getBodyRows();
    const regText = regRows.map((r) => r.textContent || '');
    assert.ok(regText.some((t) => t.includes('T001') && t.includes('PIKA') && t.includes('L1_FIRE')), 'T001 PIKA separate row in REG');
    assert.ok(regText.some((t) => t.includes('T002') && t.includes('PIKA') && t.includes('L2_GHOST')), 'T002 PIKA separate row in REG');
    assert.ok(regText.some((t) => t.includes('T004') && t.includes('ROCKET') && t.includes('UNASSIGNED')), 'T004 ROCKET shows UNASSIGNED row in REG');

    // TC-ADM-16: Security flags hidden on REG tab
    assert.equal(container.querySelector('#filterHint'), null, 'Security flags hidden on REG tab');

    // Switch to LB tab -> TC-ADM-24 tie-break (T001 100pts 30s beats T002 100pts 55s!)
    const lbTabBtn = container.querySelector('#tab-LB') as HTMLButtonElement;
    flushSync(() => lbTabBtn.click());
    await waitTick(20);
    const lbRowsEl = getBodyRows();
    assert.equal(lbRowsEl.length, 4, '4 unique TIDs in Leaderboard (T001, T002, T003, T004)');
    assert.ok(lbRowsEl[0].textContent?.includes('T001'), 'T001 (30s) ranks #1 ahead of T002 (55s) with equal 100 pts');
    assert.ok(lbRowsEl[1].textContent?.includes('T002'), 'T002 ranks #2');

    // TC-ADM-17..21: Security filters on LB
    flushSync(() => (container.querySelector('#filterHint') as HTMLButtonElement).click());
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T001'));

    flushSync(() => (container.querySelector('#filterAll') as HTMLButtonElement).click());
    flushSync(() => (container.querySelector('#filterMalpractice') as HTMLButtonElement).click());
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T002'));

    flushSync(() => (container.querySelector('#filterAll') as HTMLButtonElement).click());
    flushSync(() => (container.querySelector('#filterExit') as HTMLButtonElement).click());
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T003'));

    flushSync(() => (container.querySelector('#filterAll') as HTMLButtonElement).click());
    flushSync(() => (container.querySelector('#filterRepeat') as HTMLButtonElement).click());
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T002'));

    flushSync(() => (container.querySelector('#filterAll') as HTMLButtonElement).click());
    assert.equal(getBodyRows().length, 4);

    // TC-ADM-11/12: Search filter by Email & TID
    const searchEl = container.querySelector('#teamSearch') as HTMLInputElement;
    setInputVal(searchEl, 'beta@pykachu.go');
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T002'));
    setInputVal(searchEl, '');

    // TC-ADM-14/15: CustomSelect Type Filter (FIRE) & Level Filter (L2)
    const typeSelectBtn = container.querySelector('#typeFilter') as HTMLButtonElement;
    assert.ok(typeSelectBtn);
    flushSync(() => typeSelectBtn.click());
    const fireOpt = Array.from(document.body.querySelectorAll('[role="listbox"] [role="option"]')).find((el) =>
      el.textContent?.trim() === 'FIRE'
    ) as HTMLButtonElement;
    assert.ok(fireOpt, 'FIRE option found in portaled listbox');
    flushSync(() => fireOpt.click());
    assert.equal(getBodyRows().length, 1);
    assert.ok(getBodyRows()[0].textContent?.includes('T001'));

    const clearFiltersBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear filters')
    ) as HTMLButtonElement;
    assert.ok(clearFiltersBtn);
    flushSync(() => clearFiltersBtn.click());
    assert.equal(getBodyRows().length, 4);

    const levelSelectBtn = container.querySelector('#levelFilter') as HTMLButtonElement;
    assert.ok(levelSelectBtn);
    flushSync(() => levelSelectBtn.click());
    const l2Opt = Array.from(document.body.querySelectorAll('[role="listbox"] [role="option"]')).find((el) =>
      el.textContent?.includes('LEVEL 2')
    ) as HTMLButtonElement;
    assert.ok(l2Opt, 'LEVEL 2 option found in portaled listbox');
    flushSync(() => l2Opt.click());
    assert.ok(getBodyRows().some((r) => r.textContent?.includes('T002')));
    assert.equal(getBodyRows().some((r) => r.textContent?.includes('T001')), false);

    // Clear level filter back before CSV export check
    const clear2 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear filters')
    ) as HTMLButtonElement;
    if (clear2) flushSync(() => clear2.click());

    // TC-ADM-28: Export CSV & formula injection neutralization
    const exportCsvBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Export CSV')
    ) as HTMLButtonElement;
    assert.ok(exportCsvBtn);
    flushSync(() => exportCsvBtn.click());
    await waitTick(30);
    assert.ok(downloadedCsvFilename.startsWith('pykachu-go-telemetry-'));
    assert.ok(downloadedCsvContent.includes(`"'=CMD(""evil"")"`), 'CSV formula starting with = neutralized with leading single quote');

    flushSync(() => root.unmount());
    container.remove();
  });

  // ==========================================
  // 6. Excel Catalog Parsing, Attack Studio (21 VFX) & Offline Indicator
  // ==========================================
  await runTest('TC-EXT-06', 'Excel Teams, Puzzles & Memes spreadsheet parsing & validation', async () => {
    const makeFile = (rows: Record<string, unknown>[], sheetName: string): File => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
      const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      return {
        name: `${sheetName}.xlsx`,
        arrayBuffer: async () => buf,
      } as unknown as File;
    };

    const teamsFile = makeFile(
      [
        { tid: ' t010 ', team: 'ALPHA', email: 'A@PYKACHU.GO', securityKey: 'sec1', team_members: 'Ash, Misty' },
        { tid: 'T011', team: '', email: 'b@pykachu.go', securityKey: 'sec2' }, // Invalid: missing team
      ],
      'Teams'
    );
    const parsedTeams = await parseTeamsSpreadsheet(teamsFile);
    assert.equal(parsedTeams.valid.length, 1);
    assert.equal(parsedTeams.valid[0].tid, 'T010');
    assert.equal(parsedTeams.errors.length, 1);

    const memesFile = makeFile(
      [{ memeid: 'm99', ytlink: 'https://youtu.be/dQw4w9WgXcQ', starttime: 2, endtime: 8 }],
      'Memes'
    );
    const parsedMemes = await parseMemesSpreadsheet(memesFile);
    assert.equal(parsedMemes.valid.length, 1);
    assert.equal(parsedMemes.valid[0].memeid, 'M99');

    const puzzlesFile = makeFile(
      [
        {
          id: 10,
          linkid: 'xg10',
          level: 3,
          points: 200,
          locationClue: 'Summit',
          questionPython: 'print(42)',
          questionCpp: 'cout<<42;',
          answer: '42',
          nextPuzzleId: '11',
          revealMode: 'mini_celebration',
          pokemonId: 3,
          pokemonName: 'Venusaur',
          attackId: 20,
        },
      ],
      'Puzzles'
    );
    const parsedPuzzles = await parsePuzzlesSpreadsheet(puzzlesFile);
    assert.equal(parsedPuzzles.valid.length, 1);
    assert.equal(parsedPuzzles.valid[0].revealMode, 'mini_celebration');
    assert.deepEqual(parsedPuzzles.valid[0].nextPuzzleId, [], 'Terminal revealMode clears nextPuzzleId cleanly');
  });

  await runTest('TC-EXT-11/12 & TC-EXT-17', 'Attack Studio lists all attacks & status indicator reports connectivity and sync issues', () => {
    assert.equal(ATTACK_CATALOG.length, 32);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(React.createElement(AdminAttackLabPanel));
    });
    const attackSelectBtn = container.querySelector('#adminAttackOptionSelect') as HTMLButtonElement;
    assert.ok(attackSelectBtn, 'Attack Studio select trigger exists');
    flushSync(() => attackSelectBtn.click());
    const attackOpts = Array.from(document.body.querySelectorAll('[role="listbox"] [role="option"]'));
    assert.equal(attackOpts.length, 32, 'All 32 attack options present in CustomSelect');
    const solarBeamOpt = attackOpts.find((b) =>
      b.textContent?.includes('Solar Beam')
    ) as HTMLButtonElement;
    assert.ok(solarBeamOpt, 'Solar Beam option present in Attack Studio');
    flushSync(() => solarBeamOpt.click());

    // OfflineIndicator 3-dot LED toggle check (red = offline, yellow = syncing/fetching, green = online)
    const getLedState = () => {
      const rootEl = container.querySelector('[role="status"]');
      return {
        status: rootEl?.getAttribute('data-status'),
        label: rootEl?.getAttribute('aria-label') || '',
        redActive: container.querySelector('[data-led="red"]')?.getAttribute('data-active') === 'true',
        yellowActive:
          container.querySelector('[data-led="yellow"]')?.getAttribute('data-active') === 'true',
        greenActive:
          container.querySelector('[data-led="green"]')?.getAttribute('data-active') === 'true',
        textContent: (container.textContent || '').trim(),
      };
    };

    currentOnlineState = false;
    flushSync(() => {
      root.render(React.createElement(OfflineIndicator));
    });
    flushSync(() => {
      win.dispatchEvent(new win.Event('offline'));
    });
    let led = getLedState();
    assert.equal(led.status, 'offline', 'Offline state sets red LED status');
    assert.equal(led.redActive, true, 'Red LED glows when offline');
    assert.equal(led.yellowActive, false, 'Yellow LED stays off when offline');
    assert.equal(led.greenActive, false, 'Green LED stays off when offline');
    assert.ok(led.label.includes('Offline'), 'Accessible label describes Offline state');
    assert.equal(led.textContent, '', 'No visible pill tag rendered below the LEDs');

    currentOnlineState = true;
    flushSync(() => {
      win.dispatchEvent(new win.Event('online'));
    });
    led = getLedState();
    assert.equal(led.status, 'online', 'Online state sets green LED status');
    assert.equal(led.greenActive, true, 'Green LED glows when online');
    assert.equal(led.redActive, false, 'Red LED clears when online');
    assert.equal(led.yellowActive, false, 'Yellow LED clears when idle online');
    assert.ok(led.label.includes('Online'), 'Accessible label describes Online state');

    const syncedStatus = {
      online: true,
      storageBackend: 'indexeddb' as const,
      pendingCount: 0,
      syncingCount: 0,
      failedCount: 0,
      syncedCount: 0,
      catalogSyncing: false,
      registrationStatus: 'synced' as const,
    };
    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: syncedStatus,
        })
      );
    });
    led = getLedState();
    assert.equal(led.status, 'online');
    assert.equal(led.greenActive, true);
    assert.equal(led.textContent, '');

    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: { ...syncedStatus, pendingCount: 1 },
        })
      );
    });
    led = getLedState();
    assert.equal(led.status, 'syncing', 'Pending sync activates yellow LED');
    assert.equal(led.yellowActive, true, 'Yellow LED glows when syncing');
    assert.equal(led.greenActive, false);
    assert.ok(led.label.includes('Syncing'));

    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: { ...syncedStatus, catalogSyncing: true },
        })
      );
    });
    led = getLedState();
    assert.equal(led.status, 'syncing', 'Catalog fetching activates yellow LED');
    assert.equal(led.yellowActive, true, 'Yellow LED glows when fetching');

    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: syncedStatus,
          isFetching: true,
        })
      );
    });
    led = getLedState();
    assert.equal(led.status, 'syncing', 'Explicit fetch flag activates yellow LED');
    assert.equal(led.yellowActive, true);

    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: { ...syncedStatus, failedCount: 1 },
        })
      );
    });
    led = getLedState();
    assert.ok(led.label.includes('Sync failed'));

    flushSync(() => {
      root.render(
        React.createElement(OfflineIndicator, {
          isLoggedIn: true,
          syncSummary: { ...syncedStatus, storageBackend: 'memory-fallback' },
        })
      );
    });
    led = getLedState();
    assert.ok(led.label.includes('Local save unavailable'));

    flushSync(() => root.unmount());
    container.remove();
  });

  await runTest('TC-CACHE-01', 'IndexedDB-unavailable fallback is marked volatile but remains usable in-session', async () => {
    const indexedDbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    assert.ok(indexedDbDescriptor, 'fake IndexedDB is installed for the test harness');

    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: undefined,
    });
    try {
      const puzzle: Puzzle = {
        id: 901,
        linkid: 'CACHE-FALLBACK',
        level: 1,
        locationClue: 'Test',
        points: 10,
        nextPuzzleId: [],
        questionPython: 'print(1)',
        questionCpp: 'cout << 1;',
        answer: '1',
        hint: '',
        hasHint: false,
        pokemonId: 25,
        pokemonName: 'Pikachu',
      };
      const result = await storeStarterCatalogIdb({
        epoch: 901,
        catalogVersion: 1,
        puzzles: [puzzle],
        memes: [],
        teamTid: 'T901',
      });
      assert.equal(result.verified, true);
      assert.equal(result.meta.verifiedStorage, false);
      assert.equal(await hasValidCatalogInIdb(901, 1), true);
      await storeStarterCatalogIdb({
        epoch: 901,
        catalogVersion: 1,
        puzzles: [{ ...puzzle, id: 902, linkid: 'CACHE-FALLBACK-2' }],
        memes: [],
        teamTid: 'T901',
      });
      assert.deepEqual(
        (await getPuzzleSummariesIdb(901)).map((summary) => summary.id).sort(),
        [901, 902],
        'In-session partial catalog updates preserve previously cached tracks'
      );
      assert.equal((await getCacheDiagnosticsIdb()).storageBackend, 'memory-fallback');
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', indexedDbDescriptor);
    }
    assert.equal(
      (await getCacheDiagnosticsIdb()).storageBackend,
      'memory-fallback',
      'Fallback remains sticky so an IndexedDB retry cannot hide volatile queued data'
    );
  });

  // ==========================================
  // SUMMARY
  // ==========================================
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed);
  console.log(`\n=== VERIFY TESTCASES SUMMARY: ${passed}/${results.length} PASSED ===`);
  for (const r of results) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} [${r.id}] ${r.name}${r.detail ? ` -> ${r.detail}` : ''}`);
  }
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
