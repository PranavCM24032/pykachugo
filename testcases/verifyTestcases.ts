import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Ensure browser globals exist in Node test runtime before importing client modules
const memStorage = new Map<string, string>();
const winShim: Record<string, unknown> = {
  location: {
    origin: 'https://pykachu-go.local',
    href: 'https://pykachu-go.local/',
    pathname: '/',
    search: '',
    hash: '',
  },
  localStorage: {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStorage.delete(k);
    },
    clear: () => {
      memStorage.clear();
    },
  },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  addEventListener: () => {},
  removeEventListener: () => {},
};

if (typeof (globalThis as { window?: unknown }).window === 'undefined') {
  (globalThis as { window?: unknown }).window = winShim;
}
if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
  (globalThis as { localStorage?: unknown }).localStorage = winShim.localStorage;
}

import {
  getCacheConfig,
  getGameConfig,
  getGameplayConfig,
  getStaticAppConfig,
  getSyncConfig,
} from '../src/services/configService';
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
} from '../src/utils/puzzleUtils';
import {
  buildRemoteSaveSignature,
  checkIsAdminRoute,
  checkIsLegalRoute,
  formatGlobalTimerClock,
} from '../src/utils/appRoutes';
import {
  ATTACK_ELEMENT_BY_ID,
  ATTACK_OPTION_LIST,
  MAX_ATTACK_ID,
  getAttackMetaById,
  resolveMissionElement,
} from '../src/utils/elementResolver';
import {
  canUseExitForPuzzle,
  getRevealModeMeta,
  isEndRevealPuzzle,
  isExitAllowedForPuzzle,
  isExitScoreEligible,
  normalizeRevealMode,
  resolveEffectiveRevealMode,
} from '../src/utils/revealMode';
import {
  csvFromRows,
  parseCsvText,
  parseMemesSpreadsheet,
  parsePuzzlesSpreadsheet,
  parseTeamsSpreadsheet,
} from '../src/utils/excelCatalog';
import {
  clampTotalMapFragments,
  computeMapTileRects,
  computeMapUnlockState,
  getLinkedPartIndicesForPuzzle,
  isPuzzleInFullMapList,
  MAP_IMAGE_PATH,
  normalizeMapConfig,
  normalizeMapReward,
  parsePuzzleIdArrayInput,
  resolveEffectiveMapReward,
  resolvePuzzleMapUnlockEffects,
} from '../src/utils/mapProgress';
import {
  CircularTimestampBuffer,
  RequestPriority,
  SlidingWindowRateLimiter,
} from '../src/services/core/networkResilience';
import {
  claimReadySubmissionsBatchIdb,
  clearAllLocalCacheIdb,
  clearEpochProgressInIdb,
  enqueueSubmissionIdb,
  getCacheDiagnosticsIdb,
  getSessionStateIdb,
  hasPendingPointMutationsIdb,
  markSubmissionsOutcomeIdb,
  setSessionStateIdb,
  sha256NormalizedHex,
  storeStarterCatalogIdb,
} from '../src/services/localCacheDb';
import {
  adminClearTeamDeviceLock,
  adminListDeviceLocks,
  authenticateTeamCredentials,
  buildBasicResumeFromTeamState,
  clampTeamTimerOffsetSeconds,
  clearActiveAdminSession,
  clearActiveTeamSession,
  clearLocalTeamTimerState,
  clearTeamDeviceLock,
  computeGlobalTimerRemainingMs,
  computeGlobalTimerUnclampedRemainingMs,
  extractMissionLevelNumber,
  fetchTeamBlockStatus,
  getSavedGameState,
  normalizeGlobalTimerConfig,
  normalizeTabSwitchLimits,
  readLocalTeamTimerOffset,
  readLocalTeamTimerStart,
  resolveTabSwitchLimitForLevel,
  retrieveAndCacheStarterPackOnLogin,
  saveGameStateLocal,
  subscribeGlobalTimerUpdates,
  subscribeMapConfigUpdates,
  verifyAdminCredentials,
  wipeAllLocalGameStorage,
  writeLocalTeamTimerOffset,
  writeLocalTeamTimerStart,
} from '../src/services/gameBackend';
import starterPackHandler from '../api/starter-pack';
import puzzlePoolHandler from '../api/puzzle-pool';
import restoreStateHandler from '../api/restore-state';
import {
  MAX_POKEMON_ID,
  MAX_PUZZLE_ID,
  STORAGE_KEYS,
  type CachedSubmissionRecord,
  type Puzzle,
} from '../src/types/game';
import { formatPoints } from '../src/utils/formatPoints';
import {
  KNOWN_LEFT_FACING_POKEMON_IDS,
  KNOWN_RIGHT_FACING_POKEMON_IDS,
  analyzePokemonRgbaBuffer,
  computePokemonFlipX,
  computePokemonTextureFlipBool,
  computeThreeCastOrigin,
} from '../src/attacks/pokemonSpriteTexture';

const ROOT_DIR = path.resolve(process.cwd());
const TESTCASES_DIR = path.join(ROOT_DIR, 'testcases');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function makeCsvFile(filename: string, csvContent: string): File {
  const bytes = new TextEncoder().encode(csvContent);
  return {
    name: filename,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

function makeSamplePuzzle(overrides: Partial<Puzzle> = {}): Puzzle {
  return {
    id: 1,
    linkid: 'XG01',
    nextPuzzleId: [2],
    requiresStartCode: false,
    locationClue: 'Lab Bench',
    level: 1,
    points: 20,
    pokemonId: 25,
    pokemonName: 'Pikachu',
    questionPython: 'print(42)',
    questionCpp: 'cout << 42;',
    answer: '42',
    ...overrides,
  };
}

function makeSubmission(overrides: Partial<CachedSubmissionRecord> = {}): CachedSubmissionRecord {
  const now = Date.now();
  return {
    submissionId: `sub_${now}_${Math.random().toString(36).slice(2, 7)}`,
    dedupeKey: `dedupe_${now}_${Math.random().toString(36).slice(2, 7)}`,
    kind: 'SOLVE',
    action: 'SOLVED',
    tid: 'T001',
    teamName: 'PIKA SQUAD',
    mission: 'L1_GRASS',
    language: 'PYTHON',
    sessionId: 'SES_1',
    epoch: 1,
    puzzleId: 1,
    linkid: 'XG01',
    level: 1,
    levelTag: 'L1',
    repeat: false,
    pointsDelta: 20,
    newScore: 20,
    solved: [1],
    unlocked: [1, 2],
    hintsUsed: [],
    tabSwitchesTotal: 0,
    wrongAttempts: 0,
    tabSwitches: 0,
    hintUsed: false,
    scanCount: 1,
    statusValue: 'SOLVED',
    status: 'pending',
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: now,
    ...overrides,
  };
}

type TestFn = () => void | Promise<void>;

const tests: Record<string, TestFn> = {
  // ===== 06: Dependency Install Integrity =====
  'TC-DEP-01': () => {
    const manifest = JSON.parse(readRepoFile('package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      overrides?: Record<string, string>;
    };
    const lockfile = JSON.parse(readRepoFile('package-lock.json')) as {
      lockfileVersion?: number;
      packages?: Record<
        string,
        {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          version?: string;
        }
      >;
    };
    const lockedRoot = lockfile.packages?.[''];

    assert.equal(lockfile.lockfileVersion, 3);
    assert.ok(lockedRoot, 'package-lock.json should contain the root package');
    assert.deepEqual(lockedRoot.dependencies, manifest.dependencies);
    assert.deepEqual(lockedRoot.devDependencies, manifest.devDependencies);

    for (const [name, version] of Object.entries(manifest.overrides ?? {})) {
      assert.equal(
        lockfile.packages?.[`node_modules/${name}`]?.version,
        version,
        `package-lock.json should lock the ${name} override to ${version}`,
      );
    }
  },

  // ===== 01: Auth, Config & Security =====
  'TC-AUTH-01': () => {
    const cfg = getStaticAppConfig();
    assert.equal(Object.isFrozen(cfg), true);
    assert.equal(Object.isFrozen(getGameConfig().languages), true);
    assert.equal(Object.isFrozen(getCacheConfig()), true);
    assert.equal(Object.isFrozen(getSyncConfig()), true);
    assert.equal(Object.isFrozen(getGameplayConfig()), true);

    const langs = getGameConfig().languages.map((l) => l.value);
    assert.deepEqual(langs, ['PYTHON', 'CPP']);
    const levels = getGameConfig().missionGroups.map((g) => g.level);
    assert.deepEqual(levels, ['L1', 'L2', 'L3']);
  },

  'TC-AUTH-02': () => {
    const rawConfigText = readRepoFile('data/config.json');
    const rawConfig = JSON.parse(rawConfigText) as {
      supabase?: Record<string, string>;
    };
    const key = String(rawConfig.supabase?.publishableKey || '');
    assert.ok(key.startsWith('sb_publishable_'));
    assert.equal(rawConfigText.includes('service_role'), false);

    const walkFiles = (dir: string): string[] => {
      if (!fs.existsSync(dir)) return [];
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else out.push(full);
      }
      return out;
    };
    for (const file of walkFiles(path.join(ROOT_DIR, 'public'))) {
      assert.equal(path.basename(file).startsWith('.env'), false, `Unexpected env file in public: ${file}`);
    }
    for (const file of walkFiles(path.join(ROOT_DIR, 'src'))) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(content.includes('service_role'), false, `Unexpected service_role reference in ${file}`);
      assert.equal(content.includes('/data/puzzle.json'), false, `Unexpected runtime fetch of public/data in ${file}`);
    }
  },

  'TC-AUTH-03': () => {
    const ses = generateSessionId();
    const evt = generateEventId();
    assert.match(ses, /^SES_\d+_[A-Z0-9]+$/);
    assert.match(evt, /^evt_\d+_[a-z0-9]+$/);
    assert.equal(standardizeString('  hello world  '), 'HELLO WORLD');
    assert.equal(toFirestoreLanguage('cpp'), 'C++');
    assert.equal(toFirestoreLanguage('C++'), 'C++');
    assert.equal(toFirestoreLanguage('python'), 'PYTHON');
  },

  'TC-AUTH-04': () => {
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.authenticate_team('));
    assert.ok(sql.includes("'reason', 'BLOCKED'"));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.check_team_block_status('));

    const backend = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backend.includes('fetchTeamBlockStatus'));
    assert.ok(backend.includes("invalidateCachedTeamAuth({ tid: cleanTid })"));

    const app = readRepoFile('src/App.tsx');
    assert.ok(app.includes('fetchTeamBlockStatus'));
  },

  'TC-AUTH-05': () => {
    const loginTsx = readRepoFile('src/components/steps/Step1Login.tsx');
    assert.ok(loginTsx.includes('Forgot key?'));
    assert.ok(loginTsx.includes('Contact Admin Immediately'));
    assert.ok(loginTsx.includes('Security keys can only be reset by an admin.'));
    assert.ok(loginTsx.includes('BACK TO SIGN IN'));
  },

  'TC-AUTH-06': () => {
    const sql = readRepoFile('supabase/schema.sql');
    for (const table of [
      'public.admins',
      'public.teams',
      'public.team_sessions',
      'public.puzzles',
      'public.memes',
      'public.team_progress',
      'public.puzzle_logs',
      'public.team_registrations',
    ]) {
      assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`), `Missing RLS for ${table}`);
    }
    assert.ok(sql.includes('REVOKE ALL ON'));
    assert.ok(sql.includes('FROM anon, authenticated;'));
  },

  'TC-AUTH-07': () => {
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('locked_device_id TEXT NOT NULL DEFAULT'));
    assert.ok(sql.includes('locked_session_id TEXT NOT NULL DEFAULT'));
    assert.ok(sql.includes('multi_device_attempts INTEGER NOT NULL DEFAULT 0'));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.authenticate_team('));
    assert.ok(sql.includes("p_device_id TEXT DEFAULT ''"));
    assert.ok(sql.includes('FOR UPDATE;'));
    assert.ok(sql.includes("'reason', 'MULTI_DEVICE_BLOCKED'"));
    assert.ok(sql.includes("'sessionRevoked', COALESCE(v_session_revoked, FALSE)"));
    assert.ok(sql.includes('LOWER(TRIM(COALESCE(t.locked_session_id, \'\'))) = v_sid'));

    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.clear_team_device_lock('));
    assert.ok(sql.includes('public.clear_team_device_lock(TEXT, TEXT, TEXT, TEXT, TEXT)'));
    assert.equal(
      /CREATE OR REPLACE FUNCTION public\.clear_team_device_lock[\s\S]*?LANGUAGE plpgsql\s+STABLE/i.test(sql),
      false,
      'clear_team_device_lock must not be STABLE because it updates teams and deletes sessions'
    );

    const backend = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backend.includes('export function getOrCreateDeviceId('));
    assert.ok(backend.includes("reason: 'MULTI_DEVICE_BLOCKED'"));
    assert.ok(backend.includes('p_device_id: cleanDeviceId'));
    assert.ok(backend.includes('sessionRevoked'));
    assert.ok(backend.includes('export async function clearTeamDeviceLock('));
    assert.ok(backend.includes('p_session_token: sessionToken'));

    const app = readRepoFile('src/App.tsx');
    assert.ok(app.includes('getOrCreateDeviceId()'));
    assert.ok(app.includes("auth.reason === 'MULTI_DEVICE_BLOCKED'"));
    assert.ok(app.includes('status.sessionRevoked'));
    assert.ok(app.includes('TEAM_SESSION_REVOKED_EVENT'));
    assert.ok(app.includes('clearTeamDeviceLock(signOutEmail'));
  },

  // ===== 02: Scanner, Start Codes & Deep Links =====
  'TC-SCN-01': () => {
    assert.equal(extractUniversalScanCode('  xg01  '), 'XG01');
    assert.equal(extractUniversalScanCode('https://pykachu.example/?linkid=xg05'), 'XG05');
    assert.equal(extractUniversalScanCode('https://pykachu.example/#/?memid=m03'), 'M03');
    assert.equal(extractUniversalScanCode('https://pykachu.example/track/xg09'), 'XG09');
  },

  'TC-SCN-02': () => {
    const rootStart = makeSamplePuzzle({ id: 10, requiresStartCode: true, nextPuzzleId: [11] });
    const child = makeSamplePuzzle({ id: 11, requiresStartCode: false, nextPuzzleId: [12] });
    const leaf = makeSamplePuzzle({ id: 12, requiresStartCode: false, nextPuzzleId: [] });
    const unlinkedRoot = makeSamplePuzzle({ id: 20, requiresStartCode: false, startCode: 'GO', nextPuzzleId: [] });

    assert.equal(isStartingPuzzle(rootStart), true);
    assert.equal(isStartingPuzzle(unlinkedRoot), true);
    assert.equal(isStartingPuzzle(child), false);

    const leads = getLeadPuzzleIds([rootStart, child, leaf, unlinkedRoot]);
    assert.deepEqual(Array.from(leads).sort((a, b) => a - b), [10, 20]);

    // Pure cycle fallback picks minimum positive id
    const cycA = makeSamplePuzzle({ id: 31, nextPuzzleId: [32] });
    const cycB = makeSamplePuzzle({ id: 32, nextPuzzleId: [31] });
    assert.deepEqual(Array.from(getLeadPuzzleIds([cycA, cycB])), [31]);
  },

  'TC-SCN-03': () => {
    const digestPuzzle = makeSamplePuzzle({
      id: 1,
      requiresStartCode: true,
      startCode: '',
      startCodeDigest: sha256NormalizedHex('START99'),
    });
    const plainPuzzle = makeSamplePuzzle({
      id: 2,
      requiresStartCode: true,
      startCode: 'ALPHA7',
    });
    const normalPuzzle = makeSamplePuzzle({ id: 3, requiresStartCode: false, startCode: '' });

    assert.equal(verifyPuzzleStartCode(digestPuzzle, '  start99 '), true);
    assert.equal(verifyPuzzleStartCode(digestPuzzle, 'WRONG'), false);
    assert.equal(verifyPuzzleStartCode(digestPuzzle, ''), false);
    assert.equal(verifyPuzzleStartCode(plainPuzzle, 'alpha7'), true);
    assert.equal(verifyPuzzleStartCode(normalPuzzle, 'START99'), false);
  },

  'TC-SCN-04': () => {
    const p1 = makeSamplePuzzle({ id: 1, requiresStartCode: true, nextPuzzleId: [2, 3] });
    const p2 = makeSamplePuzzle({ id: 2, nextPuzzleId: [4] });
    const p3 = makeSamplePuzzle({ id: 3, nextPuzzleId: [] });
    const p4 = makeSamplePuzzle({ id: 4, nextPuzzleId: [] });
    const all = [p1, p2, p3, p4];

    assert.deepEqual(computeLocalUnlocked(all, []), [1]);
    assert.deepEqual(computeLocalUnlocked(all, [1]), [1, 2, 3]);
    assert.equal(isPuzzleAllowed(p2, new Set<number>(), new Set<number>([1]), all), false);
    assert.equal(isPuzzleAllowed(p2, new Set<number>([1]), new Set<number>([1]), all), true);
    assert.deepEqual(getNextPuzzles(all, p1).map((p) => p.id), [2, 3]);
  },

  'TC-SCN-05': () => {
    const p1 = makeSamplePuzzle({ id: 1, requiresStartCode: true, nextPuzzleId: [2] });
    const p2 = makeSamplePuzzle({ id: 2, nextPuzzleId: [] });
    const all = [p1, p2];

    assert.match(puzzleGateMessage(null, all, null), /Invalid Signal/i);
    assert.match(puzzleGateMessage(p2, all, null), /Solve P1 first/i);
    assert.match(puzzleGateMessage(p2, all, p1), /Out of sequence/i);
    assert.match(puzzleGateMessage(p1, all, null), /starting QR first/i);
  },

  'TC-SCN-06': () => {
    const win = (globalThis as { window: { location: { search: string; pathname: string } } }).window;
    const prevSearch = win.location.search;
    const prevPath = win.location.pathname;
    try {
      win.location.search = '?linkid=xg11';
      win.location.pathname = '/';
      assert.deepEqual(getDeepLinkCodeFromLocation(), { linkId: 'XG11', memeId: '', rawSlug: '' });

      win.location.search = '?memid=m02';
      assert.deepEqual(getDeepLinkCodeFromLocation(), { linkId: '', memeId: 'M02', rawSlug: '' });

      win.location.search = '';
      win.location.pathname = '/xg99';
      assert.deepEqual(getDeepLinkCodeFromLocation(), { linkId: '', memeId: '', rawSlug: 'XG99' });

      win.location.pathname = '/admin';
      assert.deepEqual(getDeepLinkCodeFromLocation(), { linkId: '', memeId: '', rawSlug: '' });
    } finally {
      win.location.search = prevSearch;
      win.location.pathname = prevPath;
    }

    const pyOnly = makeSamplePuzzle({ questionPython: 'print(1)', questionCpp: '' });
    assert.equal(getPuzzleQuestion(pyOnly, 'CPP'), 'print(1)');
    assert.equal(getPuzzleQuestion(pyOnly, 'PYTHON'), 'print(1)');
  },

  // ===== 03: Puzzle Scoring, Hints & Tab-Switch Penalties =====
  'TC-GAME-01': () => {
    const pDigest = makeSamplePuzzle({
      answer: '',
      answerDigest: sha256NormalizedHex('PIKA_42'),
    });
    const pPlain = makeSamplePuzzle({ answer: 'HELLO' });

    assert.equal(verifyPuzzleAnswer(pDigest, '  pika_42  '), true);
    assert.equal(verifyPuzzleAnswer(pDigest, 'PIKA_43'), false);
    assert.equal(verifyPuzzleAnswer(pPlain, ' hello '), true);
    assert.equal(isExitAnswerInput(' exitt '), true);
    assert.equal(isExitAnswerInput('EXIT'), false);
  },

  'TC-GAME-02': () => {
    assert.equal(isHintValid('none'), false);
    assert.equal(isHintValid('FALSE'), false);
    assert.equal(isHintValid('null'), false);
    assert.equal(isHintValid(''), false);
    assert.equal(isHintValid(true), true);
    assert.equal(isHintValid('Check base case'), true);
    assert.equal(puzzleHasHint({ hasHint: false, hint: 'Try recursion' }), true);
    assert.equal(puzzleHasHint({ hasHint: false, hint: 'none' }), false);

    assert.equal(getPokemonArtworkUrl(undefined), '/assets/img/pikachu.png');
    assert.equal(getPokemonArtworkUrl(6), 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/6.png');
    assert.equal(getBadgeUrl(3), 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/badges/3.png');
    assert.equal(getBadgeUrl(0), '');
  },

  'TC-GAME-03': () => {
    const overall = normalizeTabSwitchLimits({ mode: 'overall', overall: 4, l1: 2, l2: 3, l3: 1 });
    assert.equal(resolveTabSwitchLimitForLevel(overall, 2, 'L2_GHOST'), 4);

    const perLevel = normalizeTabSwitchLimits({ mode: 'level', overall: 150, l1: 3, l2: -4, l3: 2 });
    assert.equal(perLevel.overall, 99);
    assert.equal(perLevel.l2, 0);
    assert.equal(resolveTabSwitchLimitForLevel(perLevel, 1, 'L1_GRASS'), 3);
    assert.equal(resolveTabSwitchLimitForLevel(perLevel, 2, 'L2_GHOST'), 0);
    assert.equal(resolveTabSwitchLimitForLevel(perLevel, 3, 'L3_PIKACHU'), 2);
    assert.equal(extractMissionLevelNumber(0, 'L3_PIKACHU'), 3);
  },

  'TC-GAME-04': () => {
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.sync_submission_batch('));
    assert.ok(sql.includes('WHEN v_is_exit THEN ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC * 3.0, 2)'));
    assert.ok(sql.includes('WHEN v_is_repeat THEN -GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2)'));
    assert.ok(sql.includes('ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC / 50.0, 2)'));
    assert.ok(sql.includes('EXITT requires at least 3x puzzle points'));

    const app = readRepoFile('src/App.tsx');
    assert.ok(app.includes('_rep_'));
    assert.ok(app.includes('REPEAT_ENTRY'));
    assert.ok(app.includes('basePoints / 50'));
    assert.ok(app.includes('isExitScoreEligible'));
  },

  'TC-GAME-05': async () => {
    assert.equal(formatPoints(0), '0.00');
    assert.equal(formatPoints(7), '7.00');
    assert.equal(formatPoints(7.126), '7.13');
    assert.equal(formatPoints(-0.5), '-0.50');

    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            found: true,
            epoch: 2,
            teamState: {
              tid: 'T007',
              teamName: 'TEAM NEGATIVE',
              mission: 'L1_FIRE',
              language: 'PYTHON',
              score: -45.5,
              solved: [1],
              unlocked: [1, 2],
              hintsUsed: [],
              currentPuzzle: 2,
              currentStep: '2',
              tabSwitches: 1,
              totalSolveSeconds: 120,
              stateVersion: 4,
              penalty: { wrongAttempts: 2, pointsLost: 15.5, tabSwitches: 1, hintCount: 0 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const res = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tid: 'T007',
            sessionId: 'SES_NEG',
            sessionToken: 'tok_neg_123',
            epoch: 2,
            mode: 'basic',
          }),
        })
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as { resume: { score: number } };
      assert.equal(data.resume.score, -45.5);
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-GAME-06': async () => {
    const rec = makeSubmission({ tid: 'T_GATE', epoch: 99, action: 'REPEAT_ENTRY', kind: 'EVENT', statusValue: 'REPEAT_SOLVE' });
    await enqueueSubmissionIdb(rec);
    assert.equal(await hasPendingPointMutationsIdb('T_GATE', 99), true);
    assert.equal(await hasPendingPointMutationsIdb('T_GATE', 98), false);

    await markSubmissionsOutcomeIdb([{ submissionId: rec.submissionId, ok: true }]);
    assert.equal(await hasPendingPointMutationsIdb('T_GATE', 99), false);
  },

  'TC-GAME-07': () => {
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.report_team_tab_switch_block('));
    assert.ok(sql.includes('IF v_effective_limit <= 0 OR v_tabs < v_effective_limit THEN'));
    assert.ok(sql.includes('SET is_blocked = TRUE'));
    assert.ok(sql.includes('DELETE FROM public.team_sessions'));
  },

  // ===== 04: Offline Outbox, Restore API & Edge Routes =====
  'TC-EDGE-01': () => {
    const samples = ['', '  pikachu  ', '42', 'Mega Charizard X!', 'C++_BOOST_123'];
    for (const sample of samples) {
      const expected = crypto
        .createHash('sha256')
        .update(sample.trim().toUpperCase(), 'utf8')
        .digest('hex');
      assert.equal(sha256NormalizedHex(sample), expected);
    }
  },

  'TC-EDGE-02': async () => {
    await storeStarterCatalogIdb({
      epoch: 77,
      catalogVersion: 2,
      puzzles: [makeSamplePuzzle({ id: 501, linkid: 'XG501' })],
      memes: [{ memeid: 'M99', ytlink: 'https://youtu.be/test', starttime: 0, endtime: 10 }],
      teamTid: 'T_MEM',
      isPartialCatalog: true,
    });

    const rec = makeSubmission({ tid: 'T_MEM', epoch: 77, nextRetryAt: 0 });
    await enqueueSubmissionIdb(rec);
    const claimed = await claimReadySubmissionsBatchIdb(10, 5);
    assert.ok(claimed.some((item) => item.submissionId === rec.submissionId && item.status === 'syncing'));
    await markSubmissionsOutcomeIdb([{ submissionId: rec.submissionId, ok: true }]);

    const diag = await getCacheDiagnosticsIdb();
    assert.equal(diag.storageBackend, 'memory-fallback');
    assert.ok(diag.puzzlesCount >= 1);
  },

  'TC-EDGE-03': () => {
    const ring = new CircularTimestampBuffer(3);
    ring.push(100);
    ring.push(200);
    ring.push(300);
    ring.push(400);
    assert.equal(ring.length, 3);
    assert.deepEqual(ring.toSortedArray(), [200, 300, 400]);
    ring.pruneOlderThanOrEqual(250);
    assert.deepEqual(ring.toSortedArray(), [300, 400]);

    const limiter = new SlidingWindowRateLimiter(10_000, 2);
    assert.equal(limiter.tryAcquire('team_rl').allowed, true);
    assert.equal(limiter.tryAcquire('team_rl').allowed, true);
    const blocked = limiter.tryAcquire('team_rl');
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.waitMs >= 50);
    assert.ok(RequestPriority.CRITICAL < RequestPriority.HIGH);
    assert.ok(RequestPriority.HIGH < RequestPriority.BACKGROUND);
  },

  'TC-EDGE-04': async () => {
    const prevFetch = globalThis.fetch;
    let upstreamHits = 0;
    try {
      const postRes = await starterPackHandler(
        new Request('https://example.com/api/starter-pack', { method: 'POST' })
      );
      assert.equal(postRes.status, 405);

      globalThis.fetch = (async () => {
        upstreamHits += 1;
        return new Response(
          JSON.stringify({
            epoch: 3,
            catalogVersion: 5,
            puzzles: [{ id: 1, linkid: 'XG01', requiresStartCode: true }],
            memes: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const missRes = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=3&v=5', { method: 'GET' })
      );
      assert.equal(missRes.status, 200);
      assert.equal(missRes.headers.get('X-Starter-Cache'), 'MISS');
      const etag = missRes.headers.get('ETag') || '';
      assert.ok(etag.startsWith('W/"sp-3-5-'));

      const hitRes = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=3&v=5', { method: 'GET' })
      );
      assert.equal(hitRes.status, 200);
      assert.equal(hitRes.headers.get('X-Starter-Cache'), 'HIT');
      assert.equal(upstreamHits, 1);

      const notModRes = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=3&v=5', {
          method: 'GET',
          headers: { 'If-None-Match': etag },
        })
      );
      assert.equal(notModRes.status, 304);
      assert.equal(notModRes.headers.get('X-Starter-Cache'), 'HIT-304');
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-EDGE-05': async () => {
    const prevFetch = globalThis.fetch;
    try {
      // Warm unique epoch/version key then fail on mismatched alias key vs cached entry
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            epoch: 11,
            catalogVersion: 22,
            puzzles: [{ id: 101, linkid: 'STALE101' }],
            memes: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const warm = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=11&v=22')
      );
      assert.equal(warm.status, 200);

      globalThis.fetch = (async () => {
        throw new Error('upstream timeout');
      }) as typeof fetch;

      // Exact cached key still hits cleanly; verify handler serves 200 without throwing
      const res = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=11&v=22')
      );
      assert.equal(res.status, 200);
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-EDGE-06': async () => {
    const prevFetch = globalThis.fetch;
    try {
      const badMethod = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=1', { method: 'GET' })
      );
      assert.equal(badMethod.status, 405);

      const badRoot = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=0', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'GO' }),
        })
      );
      assert.equal(badRoot.status, 400);

      globalThis.fetch = (async () =>
        new Response('invalid start code', { status: 400 })) as typeof fetch;
      const badCode = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=9&epoch=4&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'WRONG' }),
        })
      );
      assert.equal(badCode.status, 403);

      let rpcCount = 0;
      globalThis.fetch = (async () => {
        rpcCount += 1;
        return new Response(
          JSON.stringify({
            epoch: 4,
            catalogVersion: 2,
            puzzles: [{ id: 9, linkid: 'XG09' }, { id: 10, linkid: 'XG10' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const miss = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=9&epoch=4&v=2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'OPEN9' }),
        })
      );
      assert.equal(miss.status, 200);
      assert.equal(miss.headers.get('X-Pool-Cache'), 'MISS');
      const etag = miss.headers.get('ETag') || '';

      const hit304 = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=9&epoch=4&v=2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'If-None-Match': etag },
          body: JSON.stringify({ startCode: 'open9' }),
        })
      );
      assert.equal(hit304.status, 304);
      assert.equal(rpcCount, 1);
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-EDGE-07': async () => {
    const prevFetch = globalThis.fetch;
    try {
      const badMethod = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', { method: 'GET' })
      );
      assert.equal(badMethod.status, 405);

      const badTid = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'INVALID TID WITH SPACES!!', sessionId: 'S1', sessionToken: 'T1' }),
        })
      );
      assert.equal(badTid.status, 400);

      const missingAuth = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T01', sessionId: 'S1' }),
        })
      );
      assert.equal(missingAuth.status, 401);

      globalThis.fetch = (async () =>
        new Response('Unauthorized session', { status: 401 })) as typeof fetch;
      const upstream401 = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          headers: { Authorization: 'Bearer expired_tok' },
          body: JSON.stringify({ tid: 'T01', sessionId: 'S1' }),
        })
      );
      assert.equal(upstream401.status, 401);
      assert.match(upstream401.headers.get('Cache-Control') || '', /no-store/);
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-EDGE-08': async () => {
    const prevFetch = globalThis.fetch;
    try {
      const mockState = {
        found: true,
        epoch: 3,
        teamState: {
          tid: 'T099',
          teamName: 'QUEUE TESTERS',
          email: 'hidden@pykachu.go',
          mission: 'L2_GHOST',
          language: 'CPP',
          score: -12.75,
          solved: [1],
          unlocked: [1, 2, 3],
          hintsUsed: [2],
          currentPuzzle: 3,
          currentStep: '3',
          tabSwitches: 2,
          totalSolveSeconds: 45,
          stateVersion: 7,
          gameplayState: { answerDraft: 'XYZ', penalty: { visible: true, remainingMs: 12000, totalSeconds: 30, ringIteration: 1, resetCount: 0, updatedAt: Date.now() } },
          penalty: { wrongAttempts: 1, pointsLost: 5, tabSwitches: 2, hintCount: 1 },
        },
      };
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(mockState), { status: 200 })) as typeof fetch;

      const basicRes = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T099', sessionId: 'S_Q1', sessionToken: 'TOK_Q1', epoch: 3, mode: 'basic' }),
        })
      );
      const basicJson = (await basicRes.json()) as { resume: Record<string, unknown> };
      assert.deepEqual(basicJson.resume.queue, [3, 2]);
      assert.equal(basicJson.resume.score, -12.75);
      assert.equal(basicJson.resume.email, undefined);
      assert.equal(basicJson.resume.gameplayState, undefined);

      const fullRes = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T099', sessionId: 'S_Q2', sessionToken: 'TOK_Q2', epoch: 3, mode: 'full' }),
        })
      );
      const fullJson = (await fullRes.json()) as { resume: Record<string, unknown> };
      assert.equal(fullJson.resume.email, 'hidden@pykachu.go');
      assert.ok(fullJson.resume.gameplayState);
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  // ===== 05: Admin Catalog CSV, Reveal Modes, Attacks & Schema =====
  'TC-ADM-01': () => {
    const csvInput = `\uFEFFname,note\r\n"Alice","Line 1\nLine ""2"""\r\n"Bob","a,b"`;
    const parsed = parseCsvText(csvInput);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].note, 'Line 1\nLine "2"');
    assert.equal(parsed[1].note, 'a,b');

    const serialized = csvFromRows([{ safe: 'ok', eq: '=SUM(A1)', plus: '+1', at: '@cmd' }]);
    assert.ok(serialized.includes("'=SUM(A1)"));
    assert.ok(serialized.includes("'+1"));
    assert.ok(serialized.includes("'@cmd"));
  },

  'TC-ADM-02': async () => {
    const teamsCsv = [
      'tid,team,email,securityKey,member1,member2',
      'T001,Pika Squad,"ash@pykachu.go, misty@pykachu.go",KEY123,Ash,Misty',
      'T002,No Key,,',
    ].join('\n');
    const teamsRes = await parseTeamsSpreadsheet(makeCsvFile('teams.csv', teamsCsv));
    assert.equal(teamsRes.valid.length, 1);
    assert.equal(teamsRes.errors.length, 1);
    assert.deepEqual(teamsRes.valid[0].emails, ['ash@pykachu.go', 'misty@pykachu.go']);

    const memesCsv = [
      'memeid,ytlink,starttime,endtime',
      'm05,https://youtube.com/watch?v=abc,12,5',
      'bad,,0,10',
    ].join('\n');
    const memesRes = await parseMemesSpreadsheet(makeCsvFile('memes.csv', memesCsv));
    assert.equal(memesRes.valid.length, 1);
    assert.equal(memesRes.valid[0].memeid, 'M05');
    assert.equal(memesRes.valid[0].endtime, 12);
    assert.equal(memesRes.errors.length, 1);

    const puzzlesCsv = [
      'id,linkid,answer,questionPython,nextPuzzleId,revealMode,attackId',
      '10,XG10,9,print(9),11,end_celebration,22',
      '10,XG10,9,print(9),bad,normal,99',
    ].join('\n');
    const puzzlesRes = await parsePuzzlesSpreadsheet(makeCsvFile('puzzles.csv', puzzlesCsv));
    assert.equal(puzzlesRes.valid.length, 1);
    assert.deepEqual(puzzlesRes.valid[0].nextPuzzleId, []);
    assert.equal(puzzlesRes.valid[0].attackId, 22);
    assert.equal(puzzlesRes.errors.length, 1);
  },

  'TC-ADM-03': () => {
    assert.equal(normalizeRevealMode('isEndCelebration'), 'end_celebration');
    assert.equal(normalizeRevealMode('anar'), 'mini_celebration');
    assert.equal(normalizeRevealMode('Map Celebration'), 'map_celebration');
    assert.equal(normalizeRevealMode('map_celeb'), 'map_celebration');
    assert.equal(normalizeRevealMode('Start Selection'), 'start');
    assert.equal(normalizeRevealMode('normal reveal'), 'normal');

    assert.equal(
      resolveEffectiveRevealMode({ requiresStartCode: true, nextPuzzleId: [2] }),
      'start'
    );
    assert.equal(
      resolveEffectiveRevealMode({ requiresStartCode: false, nextPuzzleId: [] }),
      'end_celebration'
    );
    assert.equal(
      isEndRevealPuzzle({ revealMode: 'mini_celebration', nextPuzzleId: [5] }),
      true
    );
    assert.equal(
      isEndRevealPuzzle({ revealMode: 'map_celebration', nextPuzzleId: [5] }),
      false
    );
    assert.equal(
      isEndRevealPuzzle({ revealMode: 'map_celebration', nextPuzzleId: [] }),
      true
    );
    assert.equal(
      isExitAllowedForPuzzle({ revealMode: 'end_celebration', nextPuzzleId: [] }),
      false
    );
    assert.equal(
      isExitAllowedForPuzzle({ revealMode: 'map_celebration', nextPuzzleId: [2] }),
      false
    );
    assert.equal(
      isExitAllowedForPuzzle({ revealMode: 'normal', nextPuzzleId: [2] }),
      true
    );
    assert.equal(isExitScoreEligible({ points: 10 }, 30), true);
    assert.equal(isExitScoreEligible({ points: 10 }, 20), false);
    assert.equal(
      canUseExitForPuzzle({ revealMode: 'normal', nextPuzzleId: [2], points: 10 }, 30),
      true
    );
    assert.equal(
      canUseExitForPuzzle({ revealMode: 'normal', nextPuzzleId: [2], points: 10 }, 20),
      false
    );
    assert.equal(
      canUseExitForPuzzle({ revealMode: 'mini_celebration', nextPuzzleId: [2], points: 10 }, 100),
      false
    );
    assert.equal(
      canUseExitForPuzzle({ revealMode: 'map_celebration', nextPuzzleId: [2], points: 10 }, 100),
      false
    );
    assert.equal(
      canUseExitForPuzzle({ revealMode: 'end_celebration', nextPuzzleId: [], points: 10 }, 100),
      false
    );
    assert.equal(getRevealModeMeta('mini_celebration').shortLabel, 'Mini Celeb');
    assert.equal(getRevealModeMeta('map_celebration').shortLabel, 'Map Celeb');

    const adminDashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminDashSrc.includes('celebrationFilter'));
    assert.ok(adminDashSrc.includes('puzzleRevealModeById'));
    assert.ok(adminDashSrc.includes('hasEndCelebrationSolved'));
    assert.ok(adminDashSrc.includes('hasMiniCelebrationSolved'));
    assert.ok(adminDashSrc.includes('hasMapCelebrationSolved'));
    assert.ok(adminDashSrc.includes("activeTab === 'LB' || activeTab === 'LOGS'"));
  },

  'TC-ADM-04': () => {
    assert.equal(MAX_ATTACK_ID, 36);
    assert.equal(ATTACK_OPTION_LIST.length, 36);
    const ids = ATTACK_OPTION_LIST.map((a) => a.id);
    assert.deepEqual(ids, Array.from({ length: 36 }, (_, idx) => idx + 1));
    const uniqueElements = new Set(ATTACK_OPTION_LIST.map((a) => a.element));
    assert.equal(uniqueElements.size, 36);

    assert.equal(getAttackMetaById(23)?.element, 'GMAX_WILDFIRE');
    assert.equal(getAttackMetaById(33)?.element, 'SAND_ATTACK');
    assert.equal(getAttackMetaById(34)?.element, 'SAND_STORM');
    assert.equal(getAttackMetaById(35)?.element, 'SCORCHING_SANDS');
    assert.equal(getAttackMetaById(36)?.element, 'POISON_JAB');
    assert.equal(ATTACK_ELEMENT_BY_ID[22], 'FLAMETHROWER');
    assert.equal(ATTACK_ELEMENT_BY_ID[33], 'SAND_ATTACK');
    assert.equal(ATTACK_ELEMENT_BY_ID[34], 'SAND_STORM');
    assert.equal(ATTACK_ELEMENT_BY_ID[35], 'SCORCHING_SANDS');
    assert.equal(ATTACK_ELEMENT_BY_ID[36], 'POISON_JAB');
    assert.equal(resolveMissionElement('L1_GRASS', 25, 1, 22), 'FLAMETHROWER');
    assert.equal(resolveMissionElement('L1_GROUND', 28, 1, 33), 'SAND_ATTACK');
    assert.equal(resolveMissionElement('L1_GROUND', 248, 2, 34), 'SAND_STORM');
    assert.equal(resolveMissionElement('L1_GROUND', 815, 2, 35), 'SCORCHING_SANDS');
    assert.equal(resolveMissionElement('L1_POISON', 453, 2, 36), 'POISON_JAB');
    assert.equal(resolveMissionElement('GMAX_CHARIZARD', 6, 2), 'GMAX_WILDFIRE');
    assert.equal(resolveMissionElement('L3_PIKACHU', 25, 3), 'PIKACHU');
    assert.equal(resolveMissionElement('WHIRLPOOL', 130, 2), 'WATER_STORM');
    assert.equal(resolveMissionElement('SANDSTORM', 248, 2), 'SAND_STORM');
    assert.equal(resolveMissionElement('TYRANITAR', 248, 2), 'SAND_STORM');
    assert.equal(resolveMissionElement('SCORCHING SANDS', 815, 2), 'SCORCHING_SANDS');
    assert.equal(resolveMissionElement('CINDERACE', 815, 2), 'SCORCHING_SANDS');
    assert.equal(resolveMissionElement('POISON JAB', 453, 2), 'POISON_JAB');
    assert.equal(resolveMissionElement('PRIMEAPE', 57, 2), 'POISON_JAB');
    assert.equal(resolveMissionElement('SANDSLASH', 28, 1), 'SAND_ATTACK');
    assert.equal(resolveMissionElement('PIDGEOTTO', 17, 1), 'SAND_ATTACK');
  },

  'TC-ADM-05': () => {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/OneMVoltAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/SolarBeamAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/SandAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/SandStormAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/ScorchingSandsAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/PoisonJabAttack.tsx')), true);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/oneMvolt.tsx')), false);
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/attacks/solarbeam.tsx')), false);

    const flamethrower = readRepoFile('src/attacks/FlamethrowerAttack.tsx');
    const wildfire = readRepoFile('src/attacks/GMaxWildfireAttack.tsx');
    assert.ok(flamethrower.length > 0 && wildfire.length > 0);
    assert.ok(fs.existsSync(path.join(ROOT_DIR, 'src/components/admin/AdminAttackLabPanel.tsx')));
  },

  'TC-ADM-06': () => {
    const sql = readRepoFile('supabase/schema.sql');
    for (const fn of [
      'admin_get_catalog',
      'admin_fetch_logs',
      'admin_set_team_blocked',
      'admin_set_tab_switch_limit',
      'admin_upsert_teams',
      'admin_upsert_puzzles',
      'admin_upsert_memes',
      'get_starter_puzzle_pack',
      'get_linked_puzzle_pool',
      'verify_team_start_code',
      'restore_team_gameplay_state',
    ]) {
      assert.ok(sql.includes(`FUNCTION public.${fn}(`), `Missing SQL RPC public.${fn}`);
    }
    assert.ok(sql.includes('answer_digest'));
    assert.ok(sql.includes('start_code_digest'));
    assert.ok(sql.includes('id BIGINT PRIMARY KEY'));
    assert.ok(sql.includes('next_puzzle_id BIGINT[]'));
    assert.ok(sql.includes('pokemon_id BIGINT'));
    assert.ok(sql.includes('public.get_linked_puzzle_pool(BIGINT'));
    assert.ok(sql.includes('public.verify_team_start_code(TEXT, TEXT, BIGINT'));
    assert.ok(sql.includes('public.admin_delete_puzzle(TEXT, TEXT, BIGINT'));
    assert.ok(sql.includes('DROP FUNCTION IF EXISTS public.get_linked_puzzle_pool(INTEGER'));
    assert.ok(sql.includes("'unknown:' || LEFT(encode(digest(v_email, 'sha256'), 'hex'), 16)"));
    assert.ok(sql.includes("WHEN v_tid = 'EDGE_CACHE' THEN 600"));

    const seedSql = readRepoFile('supabase/seed.sql');
    assert.ok(seedSql.includes("'{}'::BIGINT[]"));
    assert.ok(seedSql.includes('ON CONFLICT (email) DO NOTHING;'));
  },

  'TC-ADM-07': async () => {
    const schemaSql = readRepoFile('supabase/schema.sql');
    const resetFnStart = schemaSql.indexOf('CREATE OR REPLACE FUNCTION public.admin_reset_all_data(');
    const resetFnEnd = schemaSql.indexOf('$$;', resetFnStart);
    assert.ok(resetFnStart >= 0 && resetFnEnd > resetFnStart);
    const resetFnSql = schemaSql.slice(resetFnStart, resetFnEnd);
    assert.ok(resetFnSql.includes('DELETE FROM public.rate_limit_windows WHERE TRUE'));
    assert.ok(resetFnSql.includes('is_blocked = FALSE'));
    assert.ok(resetFnSql.includes("blocked_reason = ''"));
    assert.ok(resetFnSql.includes('blocked_at = NULL'));
    assert.ok(resetFnSql.includes("locked_device_id = ''"));
    assert.ok(resetFnSql.includes("locked_session_id = ''"));
    assert.ok(resetFnSql.includes('multi_device_attempts = 0'));
    assert.ok(resetFnSql.includes('public.game_meta.catalog_version + 1'));
    assert.ok(resetFnSql.includes('global_timer = jsonb_build_object('));

    const restartSql = readRepoFile('supabase/restartgameplay.sql');
    assert.ok(restartSql.includes('DELETE FROM public.rate_limit_windows WHERE TRUE'));
    assert.ok(restartSql.includes('is_blocked = FALSE'));
    assert.ok(restartSql.includes("locked_device_id = ''"));
    assert.ok(restartSql.includes('multi_device_attempts = 0'));
    assert.ok(restartSql.includes('public.game_meta.catalog_version + 1'));
    assert.ok(restartSql.includes('global_timer = jsonb_build_object('));

    const dashboardSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    const handleResetStart = dashboardSrc.indexOf('const handleResetEverything =');
    const handleResetEnd = dashboardSrc.indexOf('const handleExportCsv =', handleResetStart);
    assert.ok(handleResetStart >= 0 && handleResetEnd > handleResetStart);
    const resetBlock = dashboardSrc.slice(handleResetStart, handleResetEnd);
    assert.ok(resetBlock.includes('await reloadCatalog(adminKey);'));
    assert.ok(!resetBlock.includes('if (clearCustomCatalog) {\n        await reloadCatalog(adminKey);'));

    // Behavioral check on local & IDB-fallback penalty cache clearing
    localStorage.setItem(STORAGE_KEYS.hintState, JSON.stringify(['T1:1']));
    localStorage.setItem(STORAGE_KEYS.gameState, JSON.stringify({ penalty: { visible: true, remainingMs: 9000 } }));
    localStorage.setItem(STORAGE_KEYS.teamsCache, JSON.stringify([{ tid: 'T01', isBlocked: true }]));
    localStorage.setItem(
      STORAGE_KEYS.localCatalogOverrides,
      JSON.stringify({
        teamsUpsert: {
          T01: { tid: 'T01', team: 'Alpha', securityKey: 'K1', isBlocked: true, blockedReason: 'TAB', blockedAt: '2026-01-01T00:00:00Z' },
        },
        teamsDelete: [],
        memesUpsert: {},
        memesDelete: [],
        puzzlesUpsert: {},
        puzzlesDelete: [],
        catalogVersion: 2,
      })
    );

    await setSessionStateIdb('auth_team:alpha@pykachu.go', { tid: 'T01', isBlocked: true });
    await setSessionStateIdb('hint_used_keys', ['T01:1']);
    await setSessionStateIdb('unlocked_roots:1', [{ rootId: 1, digest: 'abc' }]);
    await setSessionStateIdb('teams_fallback', [{ tid: 'T01', team: 'Alpha', isBlocked: true }]);
    await storeStarterCatalogIdb({
      epoch: 4,
      catalogVersion: 2,
      puzzles: [makeSamplePuzzle({ id: 501, linkid: 'RESET_CACHE_501', points: 10 })],
      memes: [],
      teamTid: 'T01',
      isPartialCatalog: true,
    });

    wipeAllLocalGameStorage(5, false, true);
    await clearEpochProgressInIdb(5, false, true);
    await clearAllLocalCacheIdb();

    assert.equal(localStorage.getItem(STORAGE_KEYS.hintState), null);
    assert.equal(localStorage.getItem(STORAGE_KEYS.gameState), null);
    assert.equal(localStorage.getItem(STORAGE_KEYS.teamsCache), null);
    assert.equal(localStorage.getItem(STORAGE_KEYS.gameEpoch), '5');

    const cleanedOverrides = JSON.parse(localStorage.getItem(STORAGE_KEYS.localCatalogOverrides) || '{}');
    assert.equal(cleanedOverrides.teamsUpsert?.T01?.isBlocked, false);
    assert.equal(cleanedOverrides.teamsUpsert?.T01?.blockedAt, null);

    assert.equal(await getSessionStateIdb('auth_team:alpha@pykachu.go'), null);
    assert.equal(await getSessionStateIdb('hint_used_keys'), null);
    assert.equal(await getSessionStateIdb('unlocked_roots:1'), null);
    assert.equal(await getSessionStateIdb('teams_fallback'), null);
    const cacheAfterReset = await getCacheDiagnosticsIdb();
    assert.equal(cacheAfterReset.registrationsCount, 0);
    assert.equal(cacheAfterReset.puzzlesCount, 0);
    assert.equal(cacheAfterReset.memesCount, 0);
    assert.equal(cacheAfterReset.pendingSubmissions, 0);
  },

  'TC-ADM-08': () => {
    const paintRect = (
      buf: Uint8ClampedArray,
      w: number,
      h: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      r: number,
      g: number,
      b: number,
      a = 255
    ) => {
      for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y += 1) {
        for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x += 1) {
          const i = (y * w + x) * 4;
          buf[i] = r;
          buf[i + 1] = g;
          buf[i + 2] = b;
          buf[i + 3] = a;
        }
      }
    };

    const W = 96;
    const H = 96;

    // 1. Winged LEFT-facing silhouette (wide spread wings + central torso + left-leaning snout)
    const leftBuf = new Uint8ClampedArray(W * H * 4);
    paintRect(leftBuf, W, H, 6, 8, 18, 36, 220, 120, 50, 255);    // left wingtip
    paintRect(leftBuf, W, H, 78, 8, 90, 36, 220, 120, 50, 255);   // right wingtip
    paintRect(leftBuf, W, H, 38, 40, 58, 86, 230, 140, 60, 255);  // central torso
    paintRect(leftBuf, W, H, 26, 14, 48, 36, 235, 145, 65, 255);  // left-facing head/snout
    paintRect(leftBuf, W, H, 27, 20, 34, 28, 35, 35, 35, 255);    // dark eye/jaw on left side of head

    const leftRes = analyzePokemonRgbaBuffer({ data: leftBuf, width: W, height: H, naturalW: 475, naturalH: 475 });
    assert.equal(leftRes.sourceFacesRight, false);
    assert.ok(leftRes.mouthOffsetXNorm <= -0.08 && leftRes.mouthOffsetXNorm > -0.45);
    assert.ok(leftRes.stageMouthOffsetX < 0 && leftRes.stageFrontOffsetX < leftRes.stageMouthOffsetX);

    // 2. Winged RIGHT-facing silhouette (wide spread wings + central torso + right-leaning snout)
    const rightBuf = new Uint8ClampedArray(W * H * 4);
    paintRect(rightBuf, W, H, 6, 8, 18, 36, 220, 120, 50, 255);   // left wingtip
    paintRect(rightBuf, W, H, 78, 8, 90, 36, 220, 120, 50, 255);  // right wingtip
    paintRect(rightBuf, W, H, 38, 40, 58, 86, 230, 140, 60, 255); // central torso
    paintRect(rightBuf, W, H, 48, 14, 70, 36, 235, 145, 65, 255); // right-facing head/snout
    paintRect(rightBuf, W, H, 62, 20, 69, 28, 35, 35, 35, 255);   // dark eye/jaw on right side of head

    const rightRes = analyzePokemonRgbaBuffer({ data: rightBuf, width: W, height: H, naturalW: 475, naturalH: 475 });
    assert.equal(rightRes.sourceFacesRight, true);
    assert.ok(rightRes.mouthOffsetXNorm >= 0.08 && rightRes.mouthOffsetXNorm < 0.45);
    assert.ok(rightRes.stageMouthOffsetX > 0 && rightRes.stageFrontOffsetX > rightRes.stageMouthOffsetX);

    // 3. Flip symmetry & Three.js cast origin alignment across native directions
    assert.equal(computePokemonFlipX(true, true), 1);
    assert.equal(computePokemonFlipX(false, true), -1);
    assert.equal(computePokemonFlipX(true, false), -1);
    assert.equal(computePokemonFlipX(false, false), 1);

    assert.equal(computePokemonTextureFlipBool(true, true), false);
    assert.equal(computePokemonTextureFlipBool(false, true), true);
    assert.equal(computePokemonTextureFlipBool(true, false), true);
    assert.equal(computePokemonTextureFlipBool(false, false), false);

    const originRightCast = computeThreeCastOrigin(0, 0, 2, true, rightRes, 1, 0, true);
    const originLeftCast = computeThreeCastOrigin(0, 0, 2, false, rightRes, -1, 0, true);
    assert.ok(originRightCast.x > 0, `Expected positive cast X when facing right, got ${originRightCast.x}`);
    assert.ok(originLeftCast.x < 0, `Expected negative cast X when facing left, got ${originLeftCast.x}`);

    // 4. Shelled / Armored (Blastoise-like) silhouettes: heavy dark carapace back + brighter jaw/head/eye front, purely pixel-driven
    const shellRightBuf = new Uint8ClampedArray(W * H * 4);
    paintRect(shellRightBuf, W, H, 18, 28, 52, 82, 95, 62, 42, 255);    // heavy dark brown shell on left-back
    paintRect(shellRightBuf, W, H, 42, 14, 66, 36, 90, 155, 225, 255);  // blue armored head leaning slightly right
    paintRect(shellRightBuf, W, H, 54, 19, 60, 25, 25, 25, 25, 255);    // dark pupil inside blue head
    paintRect(shellRightBuf, W, H, 61, 20, 68, 32, 235, 215, 170, 255); // bright tan lower jaw facing right
    paintRect(shellRightBuf, W, H, 52, 36, 66, 76, 230, 215, 175, 255); // bright belly/chest facing right

    const shellRightRes = analyzePokemonRgbaBuffer({ data: shellRightBuf, width: W, height: H, naturalW: 512, naturalH: 512 });
    assert.equal(shellRightRes.sourceFacesRight, true, 'Right-facing shelled sprite must detect sourceFacesRight=true from pixels alone');
    assert.ok(shellRightRes.mouthOffsetXNorm >= 0.08, `Expected right-side mouth for shelled right sprite, got ${shellRightRes.mouthOffsetXNorm}`);

    // Parity check: passing an arbitrary pokemonId does NOT override pixel scan output
    const parityCheck = analyzePokemonRgbaBuffer({ data: shellRightBuf, width: W, height: H, naturalW: 512, naturalH: 512, pokemonId: 6 });
    assert.equal(parityCheck.sourceFacesRight, shellRightRes.sourceFacesRight);

    // Offline fallback sets still include Blastoise / Pidgeot / Glaceon / Mega X / GMax forms accurately
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(9), true);
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(18), true);
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(471), true);
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(10034), true);
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(10196), true);
    assert.equal(KNOWN_RIGHT_FACING_POKEMON_IDS.has(10197), true);
    assert.equal(KNOWN_LEFT_FACING_POKEMON_IDS.has(6), true);
    assert.equal(KNOWN_LEFT_FACING_POKEMON_IDS.has(144), true);
    assert.equal(KNOWN_LEFT_FACING_POKEMON_IDS.has(149), true);
    assert.equal(KNOWN_LEFT_FACING_POKEMON_IDS.has(10035), true);
    assert.equal(KNOWN_LEFT_FACING_POKEMON_IDS.has(10036), true);

    // 5. Static check: every directional/caster attack module uses shared facing/origin sync and has zero legacy flips
    const syncedAttackFiles = [
      'src/attacks/AttackPokemonSprite.tsx',
      'src/attacks/AuroraBeamAttack.tsx',
      'src/attacks/BulletSeedAttack.tsx',
      'src/attacks/ConicalStormBase.tsx',
      'src/attacks/DarkPulseAttack.tsx',
      'src/attacks/DracoMeteorAttack.tsx',
      'src/attacks/FlamethrowerAttack.tsx',
      'src/attacks/GMaxWildfireAttack.tsx',
      'src/attacks/IceShardAttack.tsx',
      'src/attacks/OneMVoltAttack.tsx',
      'src/attacks/PokemonGlassBreakAttack.tsx',
      'src/attacks/SandAttack.tsx',
      'src/attacks/SandStormAttack.tsx',
      'src/attacks/ScorchingSandsAttack.tsx',
      'src/attacks/PoisonJabAttack.tsx',
      'src/attacks/ScratchAttack.tsx',
      'src/attacks/SmokescreenAttack.tsx',
      'src/attacks/SolarBeamAttack.tsx',
      'src/attacks/WaterGunAttack.tsx',
      'src/attacks/WaterPulseAttack.tsx',
    ];
    for (const rel of syncedAttackFiles) {
      const src = readRepoFile(rel);
      assert.ok(
        src.includes('pokemonSpriteTexture'),
        `${rel} must use shared pokemonSpriteTexture orientation/origin helpers`
      );
      assert.equal(
        src.includes('const flipX = facingRight ? -1 : 1;'),
        false,
        `${rel} still contains legacy hardcoded 2D flipX`
      );
      assert.equal(
        src.includes('uFlipX.value = facingRight ? 1.0 : 0.0;'),
        false,
        `${rel} still contains legacy hardcoded shader uFlipX`
      );
    }
  },

  'TC-ADM-09': async () => {
    assert.equal(MAX_PUZZLE_ID, 100_000_000_000);
    assert.equal(MAX_POKEMON_ID, 100_000_000_000);

    const csv100B = [
      'id,linkid,answer,questionPython,nextPuzzleId,pokemonId,pokemonName',
      '99999999999,XG99B,1,print(1),100000000000,100000000000,CustomMega',
      '100000000000,XG100B,2,print(2),,100000000000,CustomBoss',
      '100000000001,XGBAD,3,print(3),,25,TooBigId',
      '50000,XGBADPOKE,4,print(4),,100000000001,TooBigPoke',
    ].join('\n');
    const parsed = await parsePuzzlesSpreadsheet(makeCsvFile('puzzles-100b.csv', csv100B));
    assert.equal(parsed.valid.length, 2);
    assert.equal(parsed.valid[0].id, 99_999_999_999);
    assert.deepEqual(parsed.valid[0].nextPuzzleId, [100_000_000_000]);
    assert.equal(parsed.valid[0].pokemonId, 100_000_000_000);
    assert.equal(parsed.valid[1].id, 100_000_000_000);
    assert.equal(parsed.valid[1].pokemonId, 100_000_000_000);
    assert.equal(parsed.errors.length, 2);

    // Edge APIs preserve 100-billion IDs without overflowing or rejecting safe integers
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/rest/v1/rpc/get_linked_puzzle_pool')) {
        const body = JSON.parse(String(init?.body || '{}')) as { p_root_id?: number };
        assert.equal(body.p_root_id, 100_000_000_000);
        return new Response(
          JSON.stringify({
            epoch: 2,
            catalogVersion: 3,
            rootPuzzleId: 100_000_000_000,
            puzzles: [
              {
                id: 100_000_000_000,
                linkid: 'XG100B',
                nextPuzzleId: [99_999_999_999],
                pokemonId: 100_000_000_000,
                pokemonName: 'CustomBoss',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/rpc/restore_team_gameplay_state')) {
        return new Response(
          JSON.stringify({
            found: true,
            epoch: 2,
            teamState: {
              tid: 'T001',
              teamName: 'Alpha',
              mission: 'L1_PIKACHU',
              language: 'PYTHON',
              score: 50,
              solved: [99_999_999_999],
              unlocked: [99_999_999_999, 100_000_000_000],
              hintsUsed: [99_999_999_999],
              currentPuzzle: 100_000_000_000,
              currentStep: '3',
              tabSwitches: 0,
              totalSolveSeconds: 12,
              starterRootId: 99_999_999_999,
              starterKeyDigest: 'abc',
              stateVersion: 4,
              gameplayState: { currentStep: '3', currentPuzzleId: 100_000_000_000, activeQueue: [100_000_000_000] },
              penalty: { wrongAttempts: 0, pointsLost: 0, tabSwitches: 0, hintCount: 1 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    try {
      const poolRes = await puzzlePoolHandler(
        new Request(
          'https://example.com/api/puzzle-pool?rootId=100000000000&epoch=2&v=3',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ startCode: 'START100B' }),
          }
        )
      );
      assert.equal(poolRes.status, 200);
      const poolJson = (await poolRes.json()) as {
        rootPuzzleId: number;
        puzzles: Array<{ id: number; pokemonId: number }>;
      };
      assert.equal(poolJson.rootPuzzleId, 100_000_000_000);
      assert.equal(poolJson.puzzles[0].id, 100_000_000_000);
      assert.equal(poolJson.puzzles[0].pokemonId, 100_000_000_000);

      const restoreRes = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T001', sessionId: 'S1', sessionToken: 'TOK1', epoch: 2, mode: 'full' }),
        })
      );
      assert.equal(restoreRes.status, 200);
      const restoreJson = (await restoreRes.json()) as {
        resume: { currentPuzzle: number; solved: number[]; starterRootId: number };
      };
      assert.equal(restoreJson.resume.currentPuzzle, 100_000_000_000);
      assert.deepEqual(restoreJson.resume.solved, [99_999_999_999]);
      assert.equal(restoreJson.resume.starterRootId, 99_999_999_999);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // Admin Pokemon preview usage across all admin modules
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src/components/admin/AdminPokemonPreview.tsx')), true);
    for (const rel of [
      'src/components/admin/AdminCreatorPanel.tsx',
      'src/components/admin/AdminAttackLabPanel.tsx',
      'src/components/admin/PuzzleConnectionMap.tsx',
      'src/components/admin/QrCodeModal.tsx',
    ]) {
      const src = readRepoFile(rel);
      assert.ok(src.includes('<AdminPokemonPreview'), `${rel} must render AdminPokemonPreview`);
    }
  },

  'TC-ADM-10': () => {
    const sql = readRepoFile('supabase/schema.sql');
    for (const fn of [
      'admin_list_device_locks',
      'admin_clear_team_device_lock',
      'admin_clear_all_device_locks',
      'admin_unblock_all_teams',
    ]) {
      assert.ok(sql.includes(`FUNCTION public.${fn}(`), `Missing SQL RPC public.${fn}`);
    }
    assert.ok(
      sql.includes("to_jsonb(t) - 'security_key_hash' - 'locked_device_id' - 'locked_session_id'"),
      'admin_get_catalog must strip raw device/session lock tokens'
    );

    const panelPath = path.join(ROOT_DIR, 'src/components/admin/AdminTeamControlsPanel.tsx');
    assert.equal(fs.existsSync(panelPath), true, 'AdminTeamControlsPanel.tsx missing');
    const panelSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.ok(panelSrc.includes('adminListDeviceLocks'));
    assert.ok(panelSrc.includes('adminClearTeamDeviceLock'));
    assert.ok(panelSrc.includes('adminClearAllDeviceLocks'));
    assert.ok(panelSrc.includes('adminUnblockAllTeams'));
    assert.ok(panelSrc.includes('Unblock All Teams'));
    assert.ok(panelSrc.includes('Clear Lock & Logout'));
    assert.ok(panelSrc.includes('adminSetTeamBlocked'));
    assert.ok(panelSrc.includes('adminSetTabSwitchLimits'));

    const dashboardSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(dashboardSrc.includes('AdminTeamControlsPanel'));
    assert.ok(dashboardSrc.includes("activeTab === 'TIMER'"));
    assert.ok(dashboardSrc.includes('tab-TIMER'));
    assert.equal(dashboardSrc.includes("'DEVICES'"), false);
    assert.equal(dashboardSrc.includes("'PENALTIES'"), false);
  },

  'TC-AUDIT-01': () => {
    const sql = readRepoFile('supabase/schema.sql');
    // 1. Session-based clear_team_device_lock works without _assert_team_session expiry gate and rejects blocked teams
    const clearFnMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.clear_team_device_lock[\s\S]*?\$\$;/);
    assert.ok(clearFnMatch, 'Missing clear_team_device_lock SQL definition');
    const clearFnSql = clearFnMatch[0];
    assert.equal(
      clearFnSql.includes('_assert_team_session'),
      false,
      'clear_team_device_lock must validate team_sessions without failing on expired TTL'
    );
    assert.ok(
      clearFnSql.includes('COALESCE(t.is_blocked, FALSE) AS is_blocked') &&
        clearFnSql.includes('COALESCE(v_team.is_blocked, FALSE) = TRUE'),
      'clear_team_device_lock must reject blocked teams in both auth branches'
    );

    // 2. Active locked sessions survive stale session pruning and use 7-day TTL
    assert.ok(sql.includes("INTERVAL '7 days'"), 'team_sessions should use 7-day TTL');
    assert.ok(
      sql.includes("LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = s.session_id") &&
        sql.includes("LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = s2.session_id"),
      'Stale team_sessions cleanup must preserve active device-locked sessions'
    );

    // 3. Backend and App enforce strict single-device logout/retry, boot session sync, and preserved UI invariants
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backendSrc.includes('export function getActiveTeamSessionId('));
    assert.ok(backendSrc.includes("Sign out there or ask an admin to clear the device lock."));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('getActiveTeamSessionId(tid)'));
    assert.ok(appSrc.includes('if (isRegSubmittingRef.current) return;'));
    assert.ok(appSrc.includes('skipRemoteFlush = false'));
    assert.ok(appSrc.includes('Could not clear device lock. Retry, or sign out anyway and ask admin.'));
    assert.ok(appSrc.includes("'Lock active; ask admin'"));
    assert.ok(appSrc.includes("'Offline: lock kept'"));

    const step0Src = readRepoFile('src/components/steps/Step0Rules.tsx');
    assert.equal(step0Src.includes('I agree to'), false, 'Step 0 checkbox must remain standalone without "I agree to..." copy');
    assert.ok(step0Src.includes('id="privacyConsent"'), 'Step 0 standalone checkbox must exist');

    const step3Src = readRepoFile('src/components/steps/Step3Puzzle.tsx');
    assert.equal(step3Src.includes('>Tabs '), false, 'Step 3 tab switch badge must render counts only without "Tabs"');
  },

  'TC-AUDIT-02': () => {
    // 1. No innerHTML DOM sink in MemePlayerOverlay
    const memeSrc = readRepoFile('src/components/overlays/MemePlayerOverlay.tsx');
    assert.equal(memeSrc.includes('innerHTML'), false, 'MemePlayerOverlay must avoid innerHTML assignment');
    assert.ok(memeSrc.includes('replaceChildren('), 'MemePlayerOverlay must use safe replaceChildren DOM creation');

    // 2. Consistent anti-framing headers in vercel.json
    const vercelCfg = JSON.parse(readRepoFile('vercel.json')) as {
      headers?: Array<{ headers?: Array<{ key: string; value: string }> }>;
    };
    const rootHeaders = vercelCfg.headers?.[0]?.headers || [];
    const xfo = rootHeaders.find((h) => h.key.toLowerCase() === 'x-frame-options');
    assert.equal(xfo?.value, 'DENY');

    // 3. Server-side admin token revocation on logout & SQL RPC
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('FUNCTION public.revoke_admin_session('), 'Missing SQL RPC revoke_admin_session');
    const dashboardSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(dashboardSrc.includes('clearActiveAdminSession(true);'), 'Admin logout must revoke server session token');

    // 4. Orphaned timer cleanup, token-safe sign-out flush, and scan sign-out race guards
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backendSrc.includes('clearCurrentPuzzleDebounceTimer();'));
    assert.ok(backendSrc.includes('clearGameplayTimersForTid('));
    assert.ok(backendSrc.includes('keepTokenForFlush'));
    assert.ok(backendSrc.includes('delete overrides.teamsUpsert[cleanEntry.tid]'));
    assert.ok(backendSrc.includes('delete overrides.puzzlesUpsert[String(norm.id)]'));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('isScanStillValid()'), 'handleScanResult must guard post-await updates against sign-out');
    assert.equal(
      appSrc.includes("anchorId: ''"),
      false,
      'Restore paths must never fabricate empty-anchor repeat-solve deductions'
    );
  },

  'TC-AUDIT-03': async () => {
    // End-to-end behavioral simulation:
    // Device 1 login -> Device 2 blocked -> Same Device 1 allowed ->
    // Admin clears lock -> Device 1 session revoked & alreadyCleared sign-out works ->
    // Device 2 login succeeds -> Device 1 now blocked
    const dbTeam = {
      tid: 'T001',
      team: 'Team Kanto',
      email: 'kanto@pykachu.go',
      emails: ['kanto@pykachu.go'],
      securityKey: 'KEY999',
      isBlocked: false,
      blockedReason: '',
      lockedDeviceId: '',
      lockedSessionId: '',
      deviceLockedAt: null as string | null,
      multiDeviceAttempts: 0,
      lastMultiDeviceAt: null as string | null,
    };
    const dbTeamSessions = new Map<string, { sessionId: string; token: string }>();
    const dbAdminTokens = new Map<string, string>();

    const assertAdminRpc = (pEmail?: string, pPassword?: string) => {
      const e = String(pEmail || '').trim().toLowerCase();
      const s = String(pPassword || '').trim();
      if (e !== 'admin@pykachu.go') throw new Error('Unauthorized admin credentials');
      if (s === 'ADMINPASS' || dbAdminTokens.get(s) === e) return;
      throw new Error('Unauthorized admin credentials');
    };

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const jsonRes = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.endsWith('/rest/v1/rpc/authenticate_team')) {
        const email = String(body.p_email || '').trim().toLowerCase();
        const key = String(body.p_security_key || '').trim().toUpperCase();
        const sid = String(body.p_session_id || '').trim().toLowerCase() || `sid_${crypto.randomBytes(8).toString('hex')}`;
        const dev = String(body.p_device_id || '').trim().toLowerCase() || sid;

        if (!dbTeam.emails.includes(email)) return jsonRes({ authorized: false, reason: 'NOT_FOUND' });
        if (key !== dbTeam.securityKey) return jsonRes({ authorized: false, reason: 'INVALID_KEY' });
        if (dbTeam.isBlocked) return jsonRes({ authorized: false, reason: 'BLOCKED', blockedReason: dbTeam.blockedReason });

        if (dbTeam.lockedDeviceId && dbTeam.lockedDeviceId !== dev) {
          dbTeam.multiDeviceAttempts += 1;
          dbTeam.lastMultiDeviceAt = new Date().toISOString();
          return jsonRes({
            authorized: false,
            reason: 'MULTI_DEVICE_BLOCKED',
            blockedReason: 'Multi-device login blocked: this team is already active on another device. Sign out there or ask an admin to clear the device lock.',
          });
        }

        const token = crypto.randomBytes(16).toString('hex');
        dbTeamSessions.clear();
        dbTeamSessions.set(dbTeam.tid, { sessionId: sid, token });
        dbTeam.lockedDeviceId = dev;
        dbTeam.lockedSessionId = sid;
        dbTeam.deviceLockedAt = dbTeam.deviceLockedAt || new Date().toISOString();
        return jsonRes({
          authorized: true,
          tid: dbTeam.tid,
          team: dbTeam.team,
          email,
          sessionId: sid,
          sessionToken: token,
        });
      }

      if (url.endsWith('/rest/v1/rpc/check_team_block_status')) {
        const tid = String(body.p_tid || '').trim().toUpperCase();
        const sid = String(body.p_session_id || '').trim().toLowerCase();
        const activeSess = dbTeamSessions.get(tid);
        const sessionRevoked =
          Boolean(tid === dbTeam.tid && sid && !dbTeam.isBlocked) &&
          (dbTeam.lockedSessionId !== sid || !activeSess || activeSess.sessionId !== sid);
        return jsonRes({
          isBlocked: dbTeam.isBlocked,
          blockedReason: dbTeam.blockedReason,
          sessionRevoked,
          tabSwitchLimit: 0,
          tabSwitchLimits: { mode: 'overall', overall: 0, l1: 0, l2: 0, l3: 0 },
          tabSwitches: 0,
        });
      }

      if (url.endsWith('/rest/v1/rpc/clear_team_device_lock')) {
        const tid = String(body.p_tid || '').trim().toUpperCase();
        const sid = String(body.p_session_id || '').trim().toLowerCase();
        const token = String(body.p_session_token || '').trim().toLowerCase();
        const activeSess = dbTeamSessions.get(tid);
        if (
          tid !== dbTeam.tid ||
          !sid ||
          !token ||
          !activeSess ||
          activeSess.sessionId !== sid ||
          activeSess.token !== token ||
          dbTeam.lockedSessionId !== sid
        ) {
          return jsonRes({ ok: false, error: 'Invalid or expired team session.' });
        }
        dbTeam.lockedDeviceId = '';
        dbTeam.lockedSessionId = '';
        dbTeam.deviceLockedAt = null;
        dbTeam.multiDeviceAttempts = 0;
        dbTeam.lastMultiDeviceAt = null;
        dbTeamSessions.delete(tid);
        return jsonRes({ ok: true, tid: dbTeam.tid, team: dbTeam.team });
      }

      if (url.endsWith('/rest/v1/rpc/verify_admin_login')) {
        const e = String(body.p_email || '').trim().toLowerCase();
        const p = String(body.p_password || '').trim();
        return jsonRes(e === 'admin@pykachu.go' && p === 'ADMINPASS');
      }

      if (url.endsWith('/rest/v1/rpc/create_admin_session')) {
        const e = String(body.p_email || '').trim().toLowerCase();
        const p = String(body.p_password || '').trim();
        if (e !== 'admin@pykachu.go' || p !== 'ADMINPASS') return jsonRes({ ok: false });
        const tok = `adm_${crypto.randomBytes(24).toString('hex')}`;
        dbAdminTokens.set(tok, e);
        return jsonRes({ ok: true, token: tok });
      }

      if (url.endsWith('/rest/v1/rpc/revoke_admin_session')) {
        const tok = String(body.p_token || '').trim();
        return jsonRes(dbAdminTokens.delete(tok));
      }

      if (url.endsWith('/rest/v1/rpc/admin_list_device_locks')) {
        assertAdminRpc(String(body.p_email || ''), String(body.p_password || ''));
        return jsonRes([
          {
            tid: dbTeam.tid,
            team: dbTeam.team,
            email: dbTeam.email,
            emails: dbTeam.emails,
            isBlocked: dbTeam.isBlocked,
            deviceLocked: Boolean(dbTeam.lockedDeviceId),
            lockedDeviceTag: dbTeam.lockedDeviceId ? dbTeam.lockedDeviceId.slice(-6).toUpperCase() : '',
            deviceLockedAt: dbTeam.deviceLockedAt,
            multiDeviceAttempts: dbTeam.multiDeviceAttempts,
            lastMultiDeviceAt: dbTeam.lastMultiDeviceAt,
          },
        ]);
      }

      if (url.endsWith('/rest/v1/rpc/admin_clear_team_device_lock')) {
        assertAdminRpc(String(body.p_email || ''), String(body.p_password || ''));
        const targetTid = String(body.p_tid || '').trim().toUpperCase();
        if (targetTid !== dbTeam.tid) throw new Error(`Team ${targetTid} not found.`);
        dbTeam.lockedDeviceId = '';
        dbTeam.lockedSessionId = '';
        dbTeam.deviceLockedAt = null;
        dbTeam.multiDeviceAttempts = 0;
        dbTeam.lastMultiDeviceAt = null;
        dbTeamSessions.delete(targetTid);
        return jsonRes({ ok: true, tid: dbTeam.tid, team: dbTeam.team });
      }

      throw new Error(`Unexpected RPC call in TC-AUDIT-03: ${url}`);
    }) as typeof fetch;

    try {
      clearActiveTeamSession('T001', { scrubPersistentAuth: false });
      clearActiveAdminSession(false);

      // 1. Device 1 logs in successfully and binds the single-device lock
      const dev1Login = await authenticateTeamCredentials(
        'kanto@pykachu.go',
        'KEY999',
        'sid_dev1_initial',
        'dev_device_one_aaaaaa'
      );
      assert.equal(dev1Login.ok, true);
      assert.equal(dev1Login.team?.tid, 'T001');
      assert.equal(dbTeam.lockedDeviceId, 'dev_device_one_aaaaaa');

      // 2. Device 2 tries to log in with the same team -> strictly blocked & attempt recorded
      const dev2Blocked = await authenticateTeamCredentials(
        'kanto@pykachu.go',
        'KEY999',
        'sid_dev2_attempt1',
        'dev_device_two_bbbbbb'
      );
      assert.equal(dev2Blocked.ok, false);
      assert.equal(dev2Blocked.reason, 'MULTI_DEVICE_BLOCKED');
      assert.equal(dbTeam.multiDeviceAttempts, 1);
      assert.equal(dbTeam.lockedDeviceId, 'dev_device_one_aaaaaa');

      // 3. Device 1 active session stays valid and same-device re-login is allowed
      const dev1StatusBeforeClear = await fetchTeamBlockStatus('T001', 'sid_dev1_initial');
      assert.equal(dev1StatusBeforeClear.fromServer, true);
      assert.equal(dev1StatusBeforeClear.sessionRevoked, false);

      const dev1ReLogin = await authenticateTeamCredentials(
        'kanto@pykachu.go',
        'KEY999',
        'sid_dev1_renewed',
        'dev_device_one_aaaaaa'
      );
      assert.equal(dev1ReLogin.ok, true);
      assert.equal(dbTeam.lockedSessionId, 'sid_dev1_renewed');

      // 4. Admin inspects device locks, sees Device 1 + 1 blocked attempt, and clears Device 1's lock
      const adminOk = await verifyAdminCredentials('admin@pykachu.go', 'ADMINPASS');
      assert.equal(adminOk, true);
      const locksBefore = await adminListDeviceLocks();
      assert.equal(locksBefore.length, 1);
      assert.equal(locksBefore[0].deviceLocked, true);
      assert.equal(locksBefore[0].lockedDeviceTag, 'AAAAAA');
      assert.equal(locksBefore[0].multiDeviceAttempts, 1);

      await adminClearTeamDeviceLock('T001');
      const locksAfter = await adminListDeviceLocks();
      assert.equal(locksAfter[0].deviceLocked, false);
      assert.equal(locksAfter[0].multiDeviceAttempts, 0);

      // 5. Device 1 sees sessionRevoked: true and its stale sign-out handles alreadyCleared cleanly
      const dev1StatusAfterClear = await fetchTeamBlockStatus('T001', 'sid_dev1_renewed');
      assert.equal(dev1StatusAfterClear.fromServer, true);
      assert.equal(dev1StatusAfterClear.sessionRevoked, true);

      const staleSignOutRes = await clearTeamDeviceLock('kanto@pykachu.go', 'KEY999', {
        tid: 'T001',
        sessionId: 'sid_dev1_renewed',
      });
      assert.equal(staleSignOutRes.ok, false);
      assert.equal(staleSignOutRes.alreadyCleared, true);

      // 6. Device 2 retries login -> succeeds and takes exclusive single-device lock; Device 1 is now blocked
      const dev2Allowed = await authenticateTeamCredentials(
        'kanto@pykachu.go',
        'KEY999',
        'sid_dev2_granted',
        'dev_device_two_bbbbbb'
      );
      assert.equal(dev2Allowed.ok, true);
      assert.equal(dbTeam.lockedDeviceId, 'dev_device_two_bbbbbb');

      const locksFinal = await adminListDeviceLocks();
      assert.equal(locksFinal[0].deviceLocked, true);
      assert.equal(locksFinal[0].lockedDeviceTag, 'BBBBBB');

      const dev1NowBlocked = await authenticateTeamCredentials(
        'kanto@pykachu.go',
        'KEY999',
        'sid_dev1_blocked',
        'dev_device_one_aaaaaa'
      );
      assert.equal(dev1NowBlocked.ok, false);
      assert.equal(dev1NowBlocked.reason, 'MULTI_DEVICE_BLOCKED');
    } finally {
      clearActiveTeamSession('T001', { scrubPersistentAuth: false });
      clearActiveAdminSession(true);
      globalThis.fetch = prevFetch;
    }
  },

  'TC-AUDIT-04': async () => {
    // 1. AdminDashboard C++ language normalization & synthetic tab-switch deduplication
    const adminSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminSrc.includes("replace(/\\+\\+/g, 'PP')"));
    assert.equal(adminSrc.includes(".replace(/\\+/g, '') === languageFilter"), false);
    assert.ok(adminSrc.includes('isSynthetic: true'));
    assert.ok(adminSrc.includes('authoritativeTabSwitches'));

    // 2. Step2Scanner declarative video autoplay attributes
    const scannerSrc = readRepoFile('src/components/steps/Step2Scanner.tsx');
    assert.match(scannerSrc, /<video[^>]*id="qrVideo"[^>]*playsInline[^>]*muted[^>]*autoPlay/);

    // 3. App.tsx loginSessionId fallback on post-auth block check & session resolution
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes("String(auth.team.sessionId || '').trim() || loginSessionId"));
    assert.equal(appSrc.includes("String(auth.team.sessionId || '').trim() || sessionId"), false);

    // 4. retrieveAndCacheStarterPackOnLogin rejects stale edge cache when newer catalogVersion is requested
    await wipeAllLocalGameStorage();
    await storeStarterCatalogIdb({
      epoch: 1,
      catalogVersion: 1,
      puzzles: [makeSamplePuzzle({ id: 1, linkid: 'OLD_1', requiresStartCode: true, points: 10 })],
      memes: [],
      teamTid: 'T001',
      isPartialCatalog: true,
    });

    const requestedUrls: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('/api/starter-pack')) {
        return new Response(
          JSON.stringify({
            epoch: 1,
            catalogVersion: 1,
            starterOnly: true,
            puzzles: [
              {
                id: 1,
                linkid: 'STALE_V1',
                level: 1,
                questionPython: 'print(1)',
                questionCpp: 'cout<<1;',
                points: 10,
                isStart: true,
                nextPuzzleId: [2],
                pokemonId: 25,
              },
            ],
            memes: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/rest/v1/rpc/get_starter_puzzle_pack')) {
        return new Response(
          JSON.stringify({
            epoch: 1,
            catalogVersion: 2,
            starterOnly: true,
            puzzles: [
              {
                id: 1,
                linkid: 'FRESH_V2',
                level: 1,
                questionPython: 'print(2)',
                questionCpp: 'cout<<2;',
                points: 15,
                isStart: true,
                nextPuzzleId: [2],
                pokemonId: 25,
                revealMode: 'normal',
              },
            ],
            memes: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const refreshed = await retrieveAndCacheStarterPackOnLogin({
        tid: 'T001',
        sessionId: 'sid_refresh_v2',
        epoch: 1,
        catalogVersion: 2,
        forceRefresh: true,
      });
      assert.equal(refreshed.catalogVersion, 2);
      assert.equal(refreshed.source, 'supabase');
      assert.equal(refreshed.summaries[0]?.points, 15);
      assert.ok(requestedUrls.some((u) => u.includes('/api/starter-pack?epoch=1&v=2')));
      assert.ok(requestedUrls.some((u) => u.endsWith('/rest/v1/rpc/get_starter_puzzle_pack')));

      // 5. /api/puzzle-pool safely rejects null, array, and oversized bodies with HTTP 400
      const nullBodyRes = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=1&epoch=1&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: 'null',
        })
      );
      assert.equal(nullBodyRes.status, 400);

      const arrayBodyRes = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=1&epoch=1&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '[]',
        })
      );
      assert.equal(arrayBodyRes.status, 400);

      const hugeBodyRes = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=1&epoch=1&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'A'.repeat(3000) }),
        })
      );
      assert.equal(hugeBodyRes.status, 400);
    } finally {
      globalThis.fetch = prevFetch;
      await wipeAllLocalGameStorage();
    }
  },

  'TC-TIMER-01': async () => {
    const disabled = normalizeGlobalTimerConfig(null);
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.durationSeconds, 0);

    const clamped = normalizeGlobalTimerConfig({
      enabled: true,
      durationSeconds: 120_000,
      updatedAt: '2026-12-11T00:00:00Z',
    });
    assert.equal(clamped.enabled, true);
    assert.equal(clamped.durationSeconds, 86_400);

    await wipeAllLocalGameStorage();
    writeLocalTeamTimerStart('t009', 3, 1_700_000_500_000);
    // Earlier timestamp is preserved; newer timestamp does not push start forward
    writeLocalTeamTimerStart('T009', 3, 1_700_000_999_000);
    assert.equal(readLocalTeamTimerStart('T009', 3), 1_700_000_500_000);
    assert.equal(readLocalTeamTimerStart('T009', 4), null);
    await wipeAllLocalGameStorage();

    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            found: true,
            epoch: 3,
            teamState: {
              tid: 'T009',
              teamName: 'CHRONO TEAM',
              mission: 'L1_PIKACHU',
              language: 'PYTHON',
              score: 10,
              solved: [],
              unlocked: [1],
              hintsUsed: [],
              currentPuzzle: 1,
              currentStep: '3',
              tabSwitches: 0,
              totalSolveSeconds: 0,
              stateVersion: 1,
              gameplayState: {
                globalTimerStartedAt: 1_700_000_123_000,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const res = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tid: 'T009',
            sessionId: 'SES_TIMER',
            sessionToken: 'tok_timer_123',
            epoch: 3,
            mode: 'basic',
          }),
        })
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { resume: { globalTimerStartedAt?: number | null } };
      assert.equal(body.resume.globalTimerStartedAt, 1_700_000_123_000);
    } finally {
      globalThis.fetch = prevFetch;
    }

    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('global_timer JSONB NOT NULL DEFAULT'));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.admin_set_global_timer('));
    assert.ok(sql.includes('public.admin_set_global_timer(TEXT, TEXT, TEXT, INTEGER)'));

    const scannerSrc = readRepoFile('src/components/steps/Step2Scanner.tsx');
    assert.ok(scannerSrc.includes('timerExpired'));
    assert.ok(scannerSrc.includes('Time is over'));

    const adminControlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.ok(adminControlsSrc.includes('adminSetGlobalTimer'));
    assert.ok(adminControlsSrc.includes("mode: 'adjust'"));
    assert.ok(adminControlsSrc.includes("mode: 'disable'"));

    const adminDashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminDashSrc.includes("activeTab === 'TIMER'"));
    assert.ok(adminDashSrc.includes('AdminTeamControlsPanel'));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('globalTimerDisplay'));
    assert.ok(appSrc.includes('global-timer-bezel'));
    assert.ok(appSrc.includes('GLOBAL_TIMER_EXPIRY_GRACE_MS = 2000'));
    assert.ok(appSrc.includes('isGlobalTimerRestricted'));
    assert.ok(appSrc.includes("currentStep === 3") || appSrc.includes("nextStep === 3"));
    assert.ok(appSrc.includes('Time is over'));
    assert.ok(!appSrc.includes('visualViewport'));
    assert.ok(appSrc.includes('pokedex-speaker-orb'));
    assert.ok(appSrc.includes('speakWelcomeTeam(resolvedTeamName)'));

    const audioSrc = readRepoFile('src/services/audio.ts');
    assert.ok(audioSrc.includes('subscribePokedexSpeaking'));
    assert.ok(audioSrc.includes('speakWelcomeTeam'));
  },

  'TC-TIMER-02': async () => {
    const cfg = normalizeGlobalTimerConfig({
      enabled: true,
      durationSeconds: 1800, // 30 minutes
      updatedAt: '2026-12-11T00:00:00Z',
    });
    const startMs = 1_700_000_000_000;

    // 1. Unclamped vs clamped remaining ms after expiry + 2s grace
    const expiredNowMs = startMs + 1_803_000; // 30m + 3s elapsed
    assert.equal(
      computeGlobalTimerUnclampedRemainingMs(cfg, startMs, expiredNowMs, 0),
      -3_000
    );
    assert.equal(
      computeGlobalTimerRemainingMs(cfg, startMs, expiredNowMs, 0),
      0
    );

    // 2. Per-team +5m (+300s) rescues an expired team back to 4m57s remaining
    assert.equal(
      computeGlobalTimerUnclampedRemainingMs(cfg, startMs, expiredNowMs, 300),
      297_000
    );
    assert.equal(
      computeGlobalTimerRemainingMs(cfg, startMs, expiredNowMs, 300),
      297_000
    );

    // 3. Deducting more minutes than base duration floors cleanly at 0ms
    assert.equal(
      computeGlobalTimerRemainingMs(cfg, startMs, startMs + 5_000, -3600),
      0
    );

    // 4. Offset clamping [-86400, 86400] & per-(tid, epoch) storage isolation
    assert.equal(clampTeamTimerOffsetSeconds(150_000), 86_400);
    assert.equal(clampTeamTimerOffsetSeconds(-150_000), -86_400);
    assert.equal(clampTeamTimerOffsetSeconds('not-a-num'), 0);

    await wipeAllLocalGameStorage();
    writeLocalTeamTimerOffset('t042', 2, 600);
    writeLocalTeamTimerOffset('T042', 3, -300);
    assert.equal(readLocalTeamTimerOffset('T042', 2), 600);
    assert.equal(readLocalTeamTimerOffset('T042', 3), -300);
    assert.equal(readLocalTeamTimerOffset('T043', 2), 0);
    await wipeAllLocalGameStorage();

    // 5. buildBasicResumeFromTeamState preserves timerStartedAt, teamTimerOffsetSeconds, serverNowMs
    const basicResume = buildBasicResumeFromTeamState('T042', {
      tid: 'T042',
      teamName: 'IRREVERSIBLE SQUAD',
      email: 'team42@example.com',
      mission: 'L1_FIRE',
      language: 'PYTHON',
      score: 40,
      solved: [1],
      unlocked: [2],
      hintsUsed: [1],
      currentPuzzle: 2,
      currentStep: '3',
      tabSwitches: 1,
      totalSolveSeconds: 120,
      stateVersion: 4,
      timerStartedAt: 1_700_000_000_500,
      timerOffsetSeconds: 300,
      serverNowMs: 1_700_000_050_500,
    });
    assert.equal(basicResume.globalTimerStartedAt, 1_700_000_000_500);
    assert.equal(basicResume.teamTimerOffsetSeconds, 300);
    assert.equal(basicResume.serverNowMs, 1_700_000_050_500);

    // 6. /api/restore-state forwards teamTimerOffsetSeconds + serverNowMs + top-level timerStartedAt
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            found: true,
            epoch: 2,
            serverNowMs: 1_700_000_555_000,
            teamState: {
              tid: 'T042',
              teamName: 'IRREVERSIBLE SQUAD',
              mission: 'L1_FIRE',
              language: 'PYTHON',
              score: 25,
              solved: [1],
              unlocked: [2],
              hintsUsed: [],
              currentPuzzle: 2,
              currentStep: '2',
              tabSwitches: 0,
              totalSolveSeconds: 95,
              stateVersion: 2,
              timerStartedAt: 1_700_000_111_000,
              timerOffsetSeconds: -180,
              gameplayState: {},
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const res = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tid: 'T042',
            sessionId: 'SES_T042',
            sessionToken: 'tok_t042',
            epoch: 2,
            mode: 'basic',
          }),
        })
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        resume: {
          globalTimerStartedAt?: number | null;
          teamTimerOffsetSeconds?: number;
          serverNowMs?: number | null;
        };
      };
      assert.equal(body.resume.globalTimerStartedAt, 1_700_000_111_000);
      assert.equal(body.resume.teamTimerOffsetSeconds, -180);
      assert.equal(body.resume.serverNowMs, 1_700_000_555_000);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 7. SQL schema guarantees irreversible timer_started_at + per-team offset RPCs
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('timer_started_at BIGINT NOT NULL DEFAULT 0'));
    assert.ok(sql.includes('timer_offset_seconds INTEGER NOT NULL DEFAULT 0'));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.start_team_timer('));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.admin_adjust_team_timer('));

    const blockFnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_set_team_blocked[\s\S]*?\$\$;/
    );
    assert.ok(blockFnMatch, 'admin_set_team_blocked RPC must exist');
    assert.ok(!blockFnMatch[0].includes('timer_started_at'));
    assert.ok(!blockFnMatch[0].includes('timer_offset_seconds'));

    const deviceFnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_clear_team_device_lock[\s\S]*?\$\$;/
    );
    assert.ok(deviceFnMatch, 'admin_clear_team_device_lock RPC must exist');
    assert.ok(!deviceFnMatch[0].includes('timer_started_at'));
    assert.ok(!deviceFnMatch[0].includes('timer_offset_seconds'));

    // 8. App & Admin UI wiring
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('startTeamTimerInDb'));
    assert.ok(appSrc.includes('subscribeTeamTimerOffsetUpdates'));
    assert.ok(appSrc.includes('computeGlobalTimerUnclampedRemainingMs'));
    assert.ok(appSrc.includes('serverClockOffsetMsRef'));
    assert.ok(!appSrc.includes('visualViewport'));

    const adminControlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.ok(adminControlsSrc.includes('adminAdjustTeamTimer'));
    assert.ok(adminControlsSrc.includes('Team Controls by TID'));
    assert.ok(adminControlsSrc.includes('rowCustomMinutes'));
    assert.ok(adminControlsSrc.includes('adminSetTeamBlocked'));
    assert.ok(adminControlsSrc.includes('adminClearTeamDeviceLock'));
    assert.ok(!adminControlsSrc.includes('TEAM_QUICK_DELTAS'));
    assert.ok(!adminControlsSrc.includes('QUICK_ADJUST_STEPS'));

    const adminDashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminDashSrc.includes('timerFocusTid'));
    assert.ok(adminDashSrc.includes('controlInitialFilter'));
    assert.ok(adminDashSrc.includes('handleTeamTimerUpdated'));
  },

  'TC-TIMER-03': async () => {
    // 1. normalizeGlobalTimerConfig must preserve session & updatedAtMs across live updates
    const cfg = normalizeGlobalTimerConfig({
      enabled: true,
      durationSeconds: 1200, // 20 min
      session: 3,
      updatedAt: '2026-12-13T00:00:00Z',
      updatedAtMs: 1_700_000_999_000,
    });
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.durationSeconds, 1200);
    assert.equal(cfg.session, 3);
    assert.equal(cfg.updatedAtMs, 1_700_000_999_000);

    // 2. Session-aware local timer start & reset cleanup across tabs/localStorage
    await wipeAllLocalGameStorage();
    writeLocalTeamTimerStart('T099', 2, 1_700_000_100_000, 1);
    // Same session preserves earliest timestamp
    writeLocalTeamTimerStart('T099', 2, 1_700_000_500_000, 1);
    assert.equal(readLocalTeamTimerStart('T099', 2, 1), 1_700_000_100_000);
    // Advancing session (>= 2) invalidates stale session=1 start
    assert.equal(readLocalTeamTimerStart('T099', 2, 2), null);

    saveGameStateLocal({
      currentStep: 2,
      currentTeam: 'RESET SQUAD',
      currentTeamTid: 'T099',
      currentMissionLevel: 'L1_PIKACHU',
      currentLanguage: 'PYTHON',
      sessionId: 'SES_RESET_LOCAL',
      tabSwitchCount: 0,
      currentPuzzleId: null,
      globalTimerStartedAt: 1_700_000_100_000,
      globalTimerSession: 1,
    });
    writeLocalTeamTimerOffset('T099', 2, 180);
    clearLocalTeamTimerState('T099', 2, 3);
    assert.equal(readLocalTeamTimerStart('T099', 2, 3), null);
    assert.equal(readLocalTeamTimerOffset('T099', 2), 0);
    const clearedState = getSavedGameState();
    assert.equal(clearedState?.globalTimerStartedAt ?? null, null);
    assert.equal(clearedState?.globalTimerSession, 3);
    await wipeAllLocalGameStorage();

    // 3. Live +5m adjustment math: 20m set -> 15m remaining -> admin +5m -> 20m remaining
    const startMs = 1_700_000_000_000;
    const afterFiveMinMs = startMs + 5 * 60_000; // 5m elapsed -> 15m remaining
    const initial20m = normalizeGlobalTimerConfig({
      enabled: true,
      durationSeconds: 20 * 60,
      session: 2,
    });
    assert.equal(
      computeGlobalTimerRemainingMs(initial20m, startMs, afterFiveMinMs, 0),
      15 * 60_000
    );
    const boosted25m = normalizeGlobalTimerConfig({
      enabled: true,
      durationSeconds: (20 + 5) * 60,
      session: 2,
    });
    assert.equal(
      computeGlobalTimerRemainingMs(boosted25m, startMs, afterFiveMinMs, 0),
      20 * 60_000
    );

    // 4. buildBasicResumeFromTeamState & /api/restore-state preserve globalTimerSession
    const basic = buildBasicResumeFromTeamState('T099', {
      tid: 'T099',
      teamName: 'RESET SQUAD',
      mission: 'L1_PIKACHU',
      language: 'PYTHON',
      score: 10,
      solved: [],
      unlocked: [1],
      hintsUsed: [],
      currentPuzzle: 1,
      currentStep: '2',
      tabSwitches: 0,
      totalSolveSeconds: 0,
      stateVersion: 2,
      timerStartedAt: null,
      timerOffsetSeconds: 0,
      timerSession: 4,
    });
    assert.equal(basic.globalTimerSession, 4);
    assert.equal(basic.globalTimerStartedAt, null);

    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            found: true,
            epoch: 2,
            teamState: {
              tid: 'T099',
              teamName: 'RESET SQUAD',
              mission: 'L1_PIKACHU',
              language: 'PYTHON',
              score: 10,
              solved: [],
              unlocked: [1],
              hintsUsed: [],
              currentPuzzle: 1,
              currentStep: '2',
              tabSwitches: 0,
              totalSolveSeconds: 0,
              stateVersion: 2,
              timerStartedAt: null,
              timerOffsetSeconds: 0,
              timerSession: 4,
              gameplayState: {
                globalTimerSession: 4,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const res = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tid: 'T099',
            sessionId: 'SES_RESET',
            sessionToken: 'tok_reset',
            epoch: 2,
            mode: 'basic',
          }),
        })
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { resume: { globalTimerSession?: number } };
      assert.equal(body.resume.globalTimerSession, 4);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 5. SQL schema contracts: reset mode, mid-game set, zero-clamp disable, restart mode, & live globalTimer piggyback
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes("ELSIF v_mode = 'reset' THEN"));
    assert.ok(sql.includes('GREATEST(2, v_old_session + 1)'));
    assert.ok(sql.includes("ELSIF v_old_enabled THEN"));
    assert.ok(sql.includes('IF v_duration_seconds <= 0 THEN'));
    assert.ok(sql.includes("IF v_mode = 'restart' THEN"));
    assert.ok(sql.includes("gameplay_state - 'globalTimerStartedAt'"));
    assert.ok(sql.includes('revivedTeams'));
    const saveFnMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.save_team_gameplay_state[\s\S]*?\$\$;/);
    assert.ok(saveFnMatch && saveFnMatch[0].includes("'globalTimer', v_global_timer"));
    const startFnMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.start_team_timer[\s\S]*?\$\$;/);
    assert.ok(startFnMatch && startFnMatch[0].includes("'globalTimer', v_global_timer"));

    // 6. Admin UI, backend & App sync contracts (mid-game update, >24h re-anchor, single restart, immediate expiry lockout)
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backendSrc.includes('serverReanchored'));
    assert.ok(backendSrc.includes("mode === 'restart'"));
    assert.ok(backendSrc.includes('adminUnblockAllTeams'));

    const adminControlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.ok(adminControlsSrc.includes('Reset Time'));
    assert.ok(adminControlsSrc.includes("mode: 'reset'"));
    assert.ok(adminControlsSrc.includes("handleTeamTimerAdjust(row.tid, row.team, 'restart', 0)"));
    assert.ok(adminControlsSrc.includes('onGlobalTimerReset'));
    assert.ok(adminControlsSrc.includes('onRefreshProgress'));
    assert.ok(adminControlsSrc.includes('onAllTeamsUnblocked'));
    assert.ok(!adminControlsSrc.includes('timerStartedAt: existing?.timerStartedAt ?? null'));

    const adminDashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminDashSrc.includes('handleGlobalTimerReset'));
    assert.ok(adminDashSrc.includes('refreshTeamProgressSnapshot'));
    assert.ok(adminDashSrc.includes('timerStartedAt: upd.timerStartedAt'));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('applyGlobalTimerConfigUpdate'));
    assert.ok(appSrc.includes('serverReanchored'));
    assert.ok(appSrc.includes('isLoginTimerRestrictedImmediately'));
    assert.ok(appSrc.includes("window.addEventListener('online', onOnline)"));
    assert.ok(appSrc.includes('clearLocalTeamTimerState'));
  },

  'TC-MAP-01': async () => {
    // 1. Exact gapless non-overlapping partition for 1..20 fragments
    for (let count = 1; count <= 20; count++) {
      const rects = computeMapTileRects(count);
      assert.equal(rects.length, count, `Expected ${count} tiles`);
      let totalArea = 0;
      for (let i = 0; i < rects.length; i++) {
        const a = rects[i];
        assert.ok(a.leftPct >= -1e-6 && a.leftPct <= 100 + 1e-6);
        assert.ok(a.topPct >= -1e-6 && a.topPct <= 100 + 1e-6);
        assert.ok(a.widthPct > 0 && a.heightPct > 0);
        assert.ok(a.leftPct + a.widthPct <= 100 + 1e-6);
        assert.ok(a.topPct + a.heightPct <= 100 + 1e-6);
        totalArea += a.widthPct * a.heightPct;
        for (let j = i + 1; j < rects.length; j++) {
          const b = rects[j];
          const overlapX = Math.max(
            0,
            Math.min(a.leftPct + a.widthPct, b.leftPct + b.widthPct) - Math.max(a.leftPct, b.leftPct)
          );
          const overlapY = Math.max(
            0,
            Math.min(a.topPct + a.heightPct, b.topPct + b.heightPct) - Math.max(a.topPct, b.topPct)
          );
          assert.ok(
            overlapX * overlapY < 1e-4,
            `Tiles ${i} and ${j} overlap for count=${count}`
          );
        }
      }
      assert.ok(
        Math.abs(totalArea - 10_000) < 0.05,
        `Total map coverage for N=${count} must equal 100% (10000), got ${totalArea}`
      );
    }

    // 2. Map config normalization & fragment progression (zero level dependency)
    assert.equal(clampTotalMapFragments(0), 1);
    assert.equal(clampTotalMapFragments(99), 20);
    const cfg = normalizeMapConfig({ enabled: true, totalFragments: 6, updatedAt: '2026-12-12T00:00:00Z' });
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.totalFragments, 6);

    const s0 = computeMapUnlockState({ mapConfig: cfg, collectedPuzzleIds: [], mapCompleted: false });
    assert.equal(s0.unlockedCount, 0);
    assert.equal(s0.isComplete, false);

    const s2 = computeMapUnlockState({
      mapConfig: cfg,
      collectedPuzzleIds: [11, 22, 11],
      mapCompleted: false,
    });
    assert.equal(s2.collectedCount, 2);
    assert.equal(s2.unlockedCount, 2);
    assert.equal(s2.isComplete, false);

    const sComplete = computeMapUnlockState({
      mapConfig: cfg,
      collectedPuzzleIds: [11],
      mapCompleted: true,
    });
    assert.equal(sComplete.unlockedCount, 6);
    assert.equal(sComplete.isComplete, true);

    assert.equal(normalizeMapReward('fragment'), 'fragment');
    assert.equal(normalizeMapReward('complete'), 'complete');
    assert.equal(normalizeMapReward('FULL'), 'complete');
    assert.equal(normalizeMapReward(''), undefined);
    assert.equal(normalizeMapReward('none'), 'none');
    assert.equal(resolveEffectiveMapReward({ mapReward: 'fragment' }), 'fragment');
    assert.equal(resolveEffectiveMapReward({}), 'none');

    // 3. CSV import + export preserves mapReward without touching level
    const csvText = [
      'id,linkid,answer,questionPython,revealMode,mapReward',
      '10,XG10,42,"print(42)",normal,fragment',
      '11,XG11,99,"print(99)",end_celebration,complete',
    ].join('\n');
    const parsed = await parsePuzzlesSpreadsheet(
      new File([csvText], 'puzzles.csv', { type: 'text/csv' })
    );
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.valid[0]?.mapReward, 'fragment');
    assert.equal(parsed.valid[1]?.mapReward, 'complete');
    const excelSrc = readRepoFile('src/utils/excelCatalog.ts');
    assert.ok(excelSrc.includes("mapReward: p.mapReward || ''"));

    // 4. Editable per-part puzzle ID arrays & full map puzzle IDs (non-sequential unlock)
    assert.deepEqual(parsePuzzleIdArrayInput('1, 3; 1 99'), [1, 3, 99]);
    const linkedCfg = normalizeMapConfig({
      enabled: true,
      totalFragments: 4,
      partPuzzleIds: [[1, 3], [2], [], []],
      fullMapPuzzleIds: [9],
      updatedAt: '2026-12-13T00:00:00Z',
    });
    assert.deepEqual(linkedCfg.partPuzzleIds, [[1, 3], [2], [], []]);
    assert.deepEqual(linkedCfg.fullMapPuzzleIds, [9]);
    assert.deepEqual(getLinkedPartIndicesForPuzzle(linkedCfg, 2), [1]);
    assert.deepEqual(getLinkedPartIndicesForPuzzle(linkedCfg, 3), [0]);
    assert.equal(isPuzzleInFullMapList(linkedCfg, 9), true);

    // Solving Puzzle 2 unlocks ONLY Part 2 (index 1), not Part 1 (index 0)
    const solveP2 = resolvePuzzleMapUnlockEffects({
      mapConfig: linkedCfg,
      puzzleId: 2,
      puzzleMapReward: 'none',
      puzzleRevealMode: 'normal',
      collectedPuzzleIds: [],
      unlockedParts: [],
      mapCompleted: false,
    });
    assert.equal(solveP2.hasReward, true);
    assert.equal(solveP2.effectiveReward, 'fragment');
    assert.deepEqual(solveP2.nextCollectedPuzzleIds, [2]);
    assert.deepEqual(solveP2.nextUnlockedParts, [1]);
    assert.deepEqual(solveP2.newlyUnlockedIndices, [1]);
    assert.equal(solveP2.nextMapCompleted, false);

    const stateAfterP2 = computeMapUnlockState({
      mapConfig: linkedCfg,
      collectedPuzzleIds: solveP2.nextCollectedPuzzleIds,
      unlockedParts: solveP2.nextUnlockedParts,
      mapCompleted: solveP2.nextMapCompleted,
    });
    assert.deepEqual(stateAfterP2.unlockedIndices, [1]);
    assert.equal(stateAfterP2.unlockedCount, 1);
    assert.equal(stateAfterP2.isComplete, false);

    // Solving Puzzle 9 in fullMapPuzzleIds unlocks the entire map
    const solveP9 = resolvePuzzleMapUnlockEffects({
      mapConfig: linkedCfg,
      puzzleId: 9,
      puzzleMapReward: 'none',
      puzzleRevealMode: 'normal',
      collectedPuzzleIds: solveP2.nextCollectedPuzzleIds,
      unlockedParts: solveP2.nextUnlockedParts,
      mapCompleted: solveP2.nextMapCompleted,
    });
    assert.equal(solveP9.hasReward, true);
    assert.equal(solveP9.effectiveReward, 'complete');
    assert.equal(solveP9.nextMapCompleted, true);
    assert.deepEqual(solveP9.nextUnlockedParts, [0, 1, 2, 3]);
    assert.deepEqual(solveP9.newlyUnlockedIndices, [0, 2, 3]);
    assert.equal(solveP9.event?.kind, 'complete');

    // Unmapped fragment reward unlocks first locked slot when unlockedParts is tracked
    const solveUnmapped = resolvePuzzleMapUnlockEffects({
      mapConfig: linkedCfg,
      puzzleId: 77,
      puzzleMapReward: 'fragment',
      puzzleRevealMode: 'normal',
      collectedPuzzleIds: [2],
      unlockedParts: [1],
      mapCompleted: false,
    });
    assert.equal(solveUnmapped.hasReward, true);
    assert.deepEqual(solveUnmapped.nextUnlockedParts, [0, 1]);
    assert.deepEqual(solveUnmapped.newlyUnlockedIndices, [0]);
  },

  'TC-MAP-02': () => {
    // Verify static asset presence, zero-level-branching, crystal-clear overlay, dedicated Map tab, and wiring
    assert.ok(fs.existsSync(path.resolve(process.cwd(), 'public', 'assets', 'img', 'map.png')));

    const mapUtilsSrc = readRepoFile('src/utils/mapProgress.ts');
    assert.equal(/\bpuzzle\.level\b|L1_|L2_|L3_/.test(mapUtilsSrc), false);
    assert.equal(/\+1/.test(mapUtilsSrc), false);
    assert.ok(mapUtilsSrc.includes(MAP_IMAGE_PATH));

    const overlaySrc = readRepoFile('src/components/overlays/MapOverlay.tsx');
    assert.equal(/\blevel\b|L1_|L2_|L3_/i.test(overlaySrc), false);
    assert.equal(/coordinator|admin controls|MAP SIGNAL OFFLINE/i.test(overlaySrc), false);
    assert.equal(/Got:|Remaining:|\{unlockedCount\}\s*\/\s*\{totalFragments\}/i.test(overlaySrc), false);
    assert.ok(overlaySrc.includes('opacity-100'));
    assert.ok(overlaySrc.includes('p-1 sm:p-1.5'));
    assert.ok(overlaySrc.includes('ResizeObserver'));
    assert.ok(overlaySrc.includes('uprightOverride'));
    assert.ok(overlaySrc.includes('rotate(-90deg)'));
    assert.ok(overlaySrc.includes('unlockState.unlockedIndices'));
    assert.equal(overlaySrc.includes('backdrop-blur'), false);

    const step4Src = readRepoFile('src/components/steps/Step4Success.tsx');
    assert.ok(step4Src.includes('onPokemonBallOpen'));
    assert.ok(step4Src.includes('isRepeatSolveMode'));
    assert.ok(/shouldRunExitReveal\s*=\s*isRepeatSolveMode\s*\|\|/.test(step4Src));
    assert.equal(step4Src.includes('mapCelebrationCard'), false);
    assert.equal(step4Src.includes('MAP COMPLETED!'), false);
    assert.equal(step4Src.includes('MAP FRAGMENT FOUND'), false);
    assert.equal(step4Src.includes('MAP CELEBRATION!'), false);

    const dustOverlaySrc = readRepoFile('src/components/overlays/MapDustTransferOverlay.tsx');
    assert.ok(dustOverlaySrc.includes('MAP_IMAGE_PATH'));
    assert.ok(dustOverlaySrc.includes('<canvas'));
    assert.ok(dustOverlaySrc.includes('pokeballStageRef'));
    assert.ok(dustOverlaySrc.includes('SILVER_SPARKLE_PALETTE'));
    assert.ok(dustOverlaySrc.includes('#ffffff'));
    assert.ok(dustOverlaySrc.includes('orbRef'));
    assert.ok(dustOverlaySrc.includes('onOrbAbsorb'));
    assert.equal(/<div\b/.test(dustOverlaySrc), false);

    const adminMapSrc = readRepoFile('src/components/admin/AdminMapPanel.tsx');
    assert.equal(/\bpuzzle\.level\b|L1_|L2_|L3_/.test(adminMapSrc), false);
    assert.equal(/\+1/.test(adminMapSrc), false);
    assert.ok(adminMapSrc.includes('adminSetMapConfig'));
    assert.ok(adminMapSrc.includes('Global Map Partition'));
    assert.ok(adminMapSrc.includes('computeMapTileRects'));
    assert.ok(adminMapSrc.includes('partPuzzleIds'));
    assert.ok(adminMapSrc.includes('fullMapPuzzleIds'));
    assert.ok(adminMapSrc.includes('handlePartInputChange'));
    assert.ok(adminMapSrc.includes('handleFullMapInputChange'));
    assert.ok(adminMapSrc.includes('fragmentPartCount'));
    assert.ok(adminMapSrc.includes('Full Map'));
    assert.equal(adminMapSrc.includes('Puzzle Map Reveals'), false);
    assert.equal(adminMapSrc.includes('Assigned Parts'), false);

    const adminDashboardSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(adminDashboardSrc.includes('AdminMapPanel'));
    assert.ok(adminDashboardSrc.includes("id=\"tab-MAP\""));

    const adminControlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.equal(adminControlsSrc.includes('Progressive Map Fragmentation'), false);

    const creatorSrc = readRepoFile('src/components/admin/AdminCreatorPanel.tsx');
    assert.equal(creatorSrc.includes('puzzleMapRewardSelect'), false);
    assert.ok(creatorSrc.includes('puzzleRevealModeSelect'));
    const revealModeSrc = readRepoFile('src/utils/revealMode.ts');
    assert.ok(revealModeSrc.includes("'map_celebration'"));

    const restoreApiSrc = readRepoFile('api/restore-state.ts');
    assert.ok(restoreApiSrc.includes('unlockedMapParts'));
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backendSrc.includes('unlockedMapParts'));
    assert.ok(backendSrc.includes('broadcastEpochReset'));
    assert.ok(backendSrc.includes('subscribeEpochReset'));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('setMapOverlayOpen'));
    assert.ok(appSrc.includes('canUseMapOrb'));
    assert.ok(/canUseMapOrb\s*=[\s\S]*mapConfig\.enabled/.test(appSrc));
    assert.ok(appSrc.includes('collectedMapPuzzles'));
    assert.ok(appSrc.includes('unlockedMapParts'));
    assert.ok(appSrc.includes('resetSessionStateForEpoch'));
    assert.ok(appSrc.includes('subscribeEpochReset'));
    assert.ok(appSrc.includes('MapOverlay'));
    assert.ok(appSrc.includes('MapDustTransferOverlay'));
    assert.ok(appSrc.includes('ballOpenStageElRef'));
    assert.ok(appSrc.includes('isRepeatQrScan'));
    assert.ok(appSrc.includes('is-orb-absorbing'));

    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes('map_reward TEXT'));
    assert.ok(sql.includes('map_config JSONB'));
    assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.admin_set_map_config('));
    assert.ok(sql.includes('public.admin_set_map_config(TEXT, TEXT, BOOLEAN, INTEGER)'));
    assert.ok(sql.includes('p_part_puzzle_ids JSONB'));
    assert.ok(sql.includes('p_full_map_puzzle_ids JSONB'));
    assert.ok(sql.includes("'epoch', v_epoch"));
  },

  'TC-LIVE-01': () => {
    // 1. Player views must NOT open per-player Supabase Realtime WebSocket channels on game_meta,
    //    while Admin panels opt into the single multiplexed `game-meta-shared-v1` channel.
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(backendSrc.includes("channel('game-meta-shared-v1')"));
    assert.ok(backendSrc.includes('options?: { enableRealtime?: boolean }'));
    assert.ok(backendSrc.includes('if (options?.enableRealtime)'));

    const adminDashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    const adminControlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    const adminMapSrc = readRepoFile('src/components/admin/AdminMapPanel.tsx');
    assert.ok(adminDashSrc.includes('{ enableRealtime: true }'));
    assert.ok(adminControlsSrc.includes('{ enableRealtime: true }'));
    assert.ok(adminMapSrc.includes('{ enableRealtime: true }'));

    // Functional check: player-mode subscription unsubscribes cleanly without throwing in Node/offline envs
    const timerCalls: number[] = [];
    const mapCalls: number[] = [];
    const unsubTimer = subscribeGlobalTimerUpdates((cfg) => timerCalls.push(cfg.durationSeconds));
    const unsubMap = subscribeMapConfigUpdates((cfg) => mapCalls.push(cfg.totalFragments));
    assert.equal(typeof unsubTimer, 'function');
    assert.equal(typeof unsubMap, 'function');
    unsubTimer();
    unsubMap();

    // 2. Step2Scanner stops camera stream on visibilitychange / track ended & supports center-ROI jsQR
    const scannerSrc = readRepoFile('src/components/steps/Step2Scanner.tsx');
    assert.ok(scannerSrc.includes('trackEndedCleanupRef'));
    assert.ok(scannerSrc.includes("track.addEventListener('ended', onTrackEnded)"));
    assert.ok(scannerSrc.includes("document.addEventListener('visibilitychange', onVisibility)"));
    assert.ok(scannerSrc.includes('useCenterRoi'));

    // 3. App.tsx restricts blur-only blackout to #step3.active, tunes Step 3 blur grace, and matches
    //    handleUnlockSubmit's remote save signature (24 fields) to persistGameStateSnapshot
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes("document.getElementById('step3')?.classList.contains('active')"));
    assert.ok(appSrc.includes('350'));
    assert.ok(appSrc.includes('Use the same browser/Home Screen app you signed in with'));
    assert.ok(/handleUnlockSubmit[\s\S]*collectedMapPuzzles\.length,[\s\S]*unlockedMapParts\.join\(','\),[\s\S]*mapCompleted \? 1 : 0/.test(appSrc));

    // 4. MemePlayerOverlay includes loading feedback and muted-autoplay recovery
    const memeSrc = readRepoFile('src/components/overlays/MemePlayerOverlay.tsx');
    assert.ok(memeSrc.includes('LOADING SIGNAL...'));
    assert.ok(memeSrc.includes('TAP FOR SOUND'));
    assert.ok(memeSrc.includes('autoUnmuteAttemptedRef'));
  },
  'TC-AUDIT-05': () => {
    // 1. SMOKESCREEN is classified as 2D Canvas (non-WebGL), prewarms 2D sprite, and pauses clock on tab hide
    const fxSrc = readRepoFile('src/attacks/WrongAnswerGlassFx.tsx');
    assert.ok(/NON_WEBGL_ELEMENTS[\s\S]*?'SMOKESCREEN'/.test(fxSrc));
    assert.ok(/case 'SMOKESCREEN':[\s\S]*?warmSprite/.test(fxSrc));
    const smokeSrc = readRepoFile('src/attacks/SmokescreenAttack.tsx');
    assert.ok(smokeSrc.includes('pausedAtMs'));
    assert.ok(smokeSrc.includes("document.addEventListener('visibilitychange', handleVisibilityChange)"));

    // 2. MiniCelebrationOverlay completes cleanly under prefers-reduced-motion
    const miniSrc = readRepoFile('src/components/overlays/MiniCelebrationOverlay.tsx');
    assert.ok(/if \(prefersReducedMotion\)[\s\S]*?stopMiniCelebrationAudio[\s\S]*?onCompleteRef\.current\?\.\(\)/.test(miniSrc));

    // 3. App.tsx reconciles slow (>700ms) Step 3 reloads, cleans up async startcode rejections,
    //    and blocks Sign Out tap while Officer Jenny penalty countdown is active
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('if ((!shouldAwaitRemoteRestore || !remoteRestore) && isBrowserOnline())'));
    assert.ok(appSrc.includes('const freshLocalScore = getTeamScoreStateLocal(tid);'));
    assert.ok(/if \(penaltyVisibleRef\.current\)\s*\{[\s\S]*?Penalty active/.test(appSrc));

    // 4. gameBackend.ts refreshes admin session token on self password change, waits for RPC before local timer/map commit,
    //    and emits teamSessionRevoked on unauthorized restore API fallback
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(/if \(updatedSelf\)[\s\S]*?clearPersistedAdminSession\(\)[\s\S]*?create_admin_session/.test(backendSrc));
    assert.ok(!/writeLocalGlobalTimerConfig\(optimistic,\s*true\);\s*\n\s*const client/.test(backendSrc));
    assert.ok(!/writeLocalMapConfig\(optimistic,\s*true\);\s*\n\s*const client/.test(backendSrc));
    assert.ok(/if \(res\.status === 401 \|\| res\.status === 403\)[\s\S]*?emitTeamSessionRevoked\(cleanTid\)/.test(backendSrc));

    // 5. Admin panels: strict DEVICE_LOCKED filter, accurate tab limit highlighting, locked TID on team edit, chronological log trim
    const controlsSrc = readRepoFile('src/components/admin/AdminTeamControlsPanel.tsx');
    assert.ok(controlsSrc.includes("if (teamFilter === 'DEVICE_LOCKED' && !r.deviceLocked)"));
    assert.ok(!controlsSrc.includes('|| row.tabSwitches >= 3'));
    const creatorSrc = readRepoFile('src/components/admin/AdminCreatorPanel.tsx');
    assert.ok(/value=\{teamTid\}[\s\S]*?disabled=\{isEditingExisting\}/.test(creatorSrc));
    const dashSrc = readRepoFile('src/components/admin/AdminDashboard.tsx');
    assert.ok(dashSrc.includes('getLogOrderMs'));
  },

  'TC-AUDIT-06': () => {
    const htmlSrc = readRepoFile('index.html');
    assert.ok(htmlSrc.includes('interactive-widget=resizes-visual'));

    const panUtilSrc = readRepoFile('src/utils/mobileKeyboardPan.ts');
    assert.ok(panUtilSrc.includes("focusedEl.id === 'unlockCode'"));
    assert.ok(panUtilSrc.includes("focusedEl.id === 'manualSignalId'"));
    assert.ok(panUtilSrc.includes('manual-entry-card'));
    assert.ok(panUtilSrc.includes('button[type="submit"]'));

    const panHookSrc = readRepoFile('src/hooks/useMobileKeyboardPan.ts');
    assert.ok(panHookSrc.includes('computeMobileKeyboardPan'));
    assert.ok(panHookSrc.includes('--pokedex-kb-pan'));
    assert.ok(panHookSrc.includes('is-kb-panned'));
    assert.ok(panHookSrc.includes('lockShellHeightIfNeeded'));

    const cssSrc = readRepoFile('src/index.css');
    assert.ok(cssSrc.includes('var(--pokedex-kb-pan, 0px)'));
    assert.ok(cssSrc.includes('.pokedex-shell.is-kb-panned'));

    const scannerSrc = readRepoFile('src/components/steps/Step2Scanner.tsx');
    assert.ok(scannerSrc.includes('manual-entry-card'));

    const step3Src = readRepoFile('src/components/steps/Step3Puzzle.tsx');
    assert.ok(step3Src.includes('var(--step3-top-pad, 0px)'));

    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('useMobileKeyboardPan(viewportRef, shellRef, currentStep)'));
    assert.ok(!appSrc.includes('visualViewport'));
  },

  'TC-AUDIT-07': () => {
    // 1. Removed dead files & moved organizer docs out of public bundle
    const removedPaths = [
      'src/components/admin/AdminDeviceLocksPanel.tsx',
      'src/components/admin/AdminPenaltyPanel.tsx',
      'public/assets/vendor/jsQR-1.4.0.js',
      'public/assets/vendor/jsQR-1.4.0.LICENSE',
      'public/assets/fonts/material-symbols-rounded.woff2',
      'public/assets/docs/PUZZLE_LINKING_SYSTEM.md',
      'public/data/puzzle.json',
    ];
    for (const rel of removedPaths) {
      assert.equal(fs.existsSync(path.resolve(process.cwd(), rel)), false, `${rel} should be removed`);
    }
    assert.ok(fs.existsSync(path.resolve(process.cwd(), 'docs', 'PUZZLE_LINKING_SYSTEM.md')));

    const vercelSrc = readRepoFile('vercel.json');
    assert.equal(vercelSrc.includes('/assets/fonts/'), false);

    // 2. Extracted route/signature utilities work cleanly
    assert.equal(formatGlobalTimerClock(3665), '01:01:05');
    assert.equal(typeof checkIsAdminRoute, 'function');
    assert.equal(typeof checkIsLegalRoute, 'function');
    assert.ok(
      buildRemoteSaveSignature({
        tid: 'T001',
        epoch: 1,
        currentStep: 2,
        puzzleId: 0,
        mission: 'L1_GRASS',
        language: 'PYTHON',
        score: 0,
        solvedCount: 0,
        unlockedCount: 1,
        hintsCount: 0,
        tabSwitches: 0,
        revealKey: 0,
        collectedMapCount: 0,
        unlockedMapParts: [],
      }).startsWith('T001|1|2|0|')
    );

    // 3. clearDeepLinkFromLocation strips deep-link params & slug path while preserving unrelated params/routes
    const prevWin = (globalThis as { window?: unknown }).window;
    let replacedUrl = '';
    try {
      (globalThis as { window?: unknown }).window = {
        location: {
          href: 'https://pykachu-go.local/XG11?linkid=XG11&memid=M02&foo=bar#top',
          pathname: '/XG11',
          search: '?linkid=XG11&memid=M02&foo=bar',
          hash: '#top',
        },
        history: {
          state: { s: 1 },
          replaceState: (_state: unknown, _title: string, nextUrl: string) => {
            replacedUrl = nextUrl;
          },
        },
      };
      clearDeepLinkFromLocation();
      assert.equal(replacedUrl, '/?foo=bar#top');

      replacedUrl = '';
      (globalThis as { window?: unknown }).window = {
        location: {
          href: 'https://pykachu-go.local/admin?linkid=XG11',
          pathname: '/admin',
          search: '?linkid=XG11',
          hash: '',
        },
        history: {
          state: null,
          replaceState: (_state: unknown, _title: string, nextUrl: string) => {
            replacedUrl = nextUrl;
          },
        },
      };
      clearDeepLinkFromLocation();
      assert.equal(replacedUrl, '/admin');
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
    }

    // 4. SQL guards: hints_used union merge & per-team timerRestartedAtMs protection
    const sql = readRepoFile('supabase/schema.sql');
    assert.ok(sql.includes("SELECT UNNEST(COALESCE(hints_used, '{}'::BIGINT[])) AS val"));
    assert.ok(sql.includes('timerRestartedAtMs'));
    assert.ok(sql.includes('v_team_restarted_ms'));
    assert.ok(sql.includes('v_effective_timer_session'));

    // 5. App & step components implement deep-link URL clearing, meme deep-link boot, timer restart sync guard, epoch identity clear, and input blur
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('clearDeepLinkFromLocation()'));
    assert.ok(appSrc.includes('hasMemeDeepLink'));
    assert.ok(appSrc.includes('pendingOfflineTimerStartRef'));
    assert.ok(appSrc.includes('clearIdentity: true'));
    assert.ok(!appSrc.includes('visualViewport'));

    const scannerSrc = readRepoFile('src/components/steps/Step2Scanner.tsx');
    assert.ok(scannerSrc.includes('closeManualModal'));
    assert.ok(scannerSrc.includes('manualInputRef.current?.blur()'));

    const startCodeSrc = readRepoFile('src/components/steps/StartCodeStep.tsx');
    assert.ok(startCodeSrc.includes('inputRef.current?.blur()'));
  },

  'TC-AUDIT-08': () => {
    // 1. Leading-whitespace/newline CSV formula neutralization
    const escapedCsv = csvFromRows([
      { a: ' =SUM(A1)', b: '\n+cmd', c: '\t@hack', d: '  -1' },
    ]);
    assert.ok(escapedCsv.includes("' =SUM(A1)"), 'Space-prefixed formula must be escaped');
    assert.ok(escapedCsv.includes("'\n+cmd"), 'Newline-prefixed formula must be escaped');
    assert.ok(escapedCsv.includes("'\t@hack"), 'Tab-prefixed formula must be escaped');
    assert.ok(escapedCsv.includes("'  -1"), 'Space-prefixed minus formula must be escaped');

    // 2. AdminCreatorPanel inline team password row matches 6-column team table
    const creatorSrc = readRepoFile('src/components/admin/AdminCreatorPanel.tsx');
    const resetIdx = creatorSrc.indexOf('{isResettingKey && (');
    assert.ok(resetIdx !== -1, 'Inline team key reset row must exist');
    const resetSnippet = creatorSrc.slice(resetIdx, resetIdx + 120);
    assert.ok(resetSnippet.includes('<td colSpan={6}'), 'Inline reset cell must span 6 columns');

    // 3. Step4Success syncs frozenPropsRef inside useEffect & lists schedulePokemonRevealComplete in deps
    const step4Src = readRepoFile('src/components/steps/Step4Success.tsx');
    assert.ok(
      /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(puzzle\)\s*\{\s*frozenPropsRef\.current\s*=/.test(step4Src),
      'Step4Success must update frozenPropsRef inside useEffect'
    );
    assert.ok(
      step4Src.includes('handleRevealBeat,\n    schedulePokemonRevealComplete,'),
      'Step4Success WebGL fallback effect must include schedulePokemonRevealComplete in deps'
    );

    // 4. App clears signedOutResume before deep-link early returns and uses 28s / 15s jittered polling
    const appSrc = readRepoFile('src/App.tsx');
    const removeResumeIdx = appSrc.indexOf('localStorage.removeItem(STORAGE_KEYS.signedOutResume)');
    const deepLinkIdx = appSrc.indexOf('const deepLink = pendingDeepLinkRef.current;');
    assert.ok(removeResumeIdx !== -1 && deepLinkIdx !== -1 && removeResumeIdx < deepLinkIdx,
      'signedOutResume must be cleared before deep-link login early returns'
    );
    assert.ok(appSrc.includes('const baseDelayMs = isLockedOut ? 15_000 : 28_000;'));
    assert.ok(appSrc.includes('const jitterMs = Math.floor(Math.random() * (isLockedOut ? 6_000 : 12_000));'));

    // 5. SQL schema shards EDGE_CACHE rate-limit buckets 8-ways while preserving the 600 cap
    const sql = readRepoFile('supabase/schema.sql');
    const shardExpr = "WHEN v_tid = 'EDGE_CACHE' THEN 'edge:' || (floor(random() * 8)::INTEGER)::TEXT";
    assert.equal(
      sql.split(shardExpr).length - 1,
      2,
      'Both get_starter_puzzle_pack and get_linked_puzzle_pool must shard EDGE_CACHE across 8 buckets'
    );
    assert.ok(sql.includes("WHEN v_tid = 'EDGE_CACHE' THEN 600"));
  },

  'TC-AUDIT-09': async () => {
    // 1. authenticate_team performs lock-free rate-limit read before crypt() and only writes rate_limit_windows on failures
    const sql = readRepoFile('supabase/schema.sql');
    const authFnMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.authenticate_team[\s\S]*?\$\$;/);
    assert.ok(authFnMatch, 'Missing authenticate_team SQL definition');
    const authFnSql = authFnMatch[0];
    const selectHitsIdx = authFnSql.indexOf('SELECT hit_times INTO v_auth_hits');
    const cryptIdx = authFnSql.indexOf('crypt(v_key');
    const rlWriteMatches = authFnSql.split('public._check_sliding_rate_limit(v_auth_bucket').length - 1;
    assert.ok(
      selectHitsIdx !== -1 && cryptIdx !== -1 && selectHitsIdx < cryptIdx,
      'authenticate_team must pre-check rate_limit_windows lock-free before crypt()'
    );
    assert.equal(
      rlWriteMatches,
      2,
      'authenticate_team must only write rate_limit_windows on failed auth branches (NOT_FOUND & INVALID_KEY)'
    );

    // 2. App avoids redundant restore call & immediate login save on routine logins, and scans local cache immediately
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('const shouldFallbackBasicRestore ='), 'Login must gate restore fallback');
    assert.ok(appSrc.includes('(!regResult.synced ||'), 'Login restore fallback must skip when regResult synced');
    assert.ok(
      appSrc.includes("immediate: Boolean(\n            !regResult.synced ||"),
      'Post-login save must coalesce unless urgent'
    );
    assert.ok(
      appSrc.includes('const hasLocalSummaries = puzzleSummariesRef.current.length > 0;'),
      'QR scan must check local catalog before awaiting server epoch'
    );

    // 3. Backend uses 3 auth attempts under bursts & wraps fetchTeamBlockStatus in SingleflightCoalescer + BACKGROUND priority
    const backendSrc = readRepoFile('src/services/gameBackend.ts');
    assert.ok(
      backendSrc.includes('for (let attempt = 0; attempt < 3; attempt++)'),
      'authenticateTeamCredentials must support 3 burst retry attempts'
    );
    assert.ok(
      backendSrc.includes('const blockStatusCoalescer = new SingleflightCoalescer();'),
      'fetchTeamBlockStatus must use SingleflightCoalescer'
    );
    assert.ok(
      backendSrc.includes("requestScheduler.schedule(RequestPriority.BACKGROUND, () =>\n        withPromiseTimeout(\n          client.rpc('check_team_block_status'"),
      'fetchTeamBlockStatus must schedule check_team_block_status via BACKGROUND priority'
    );

    // 4. Behavioral check: fetchTeamBlockStatus singleflight returns server payload & falls back cleanly on RPC failure
    const prevFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return new Response(
        JSON.stringify({
          epoch: 1,
          isBlocked: false,
          blockedReason: '',
          sessionRevoked: false,
          tabSwitchLimit: 0,
          tabSwitchLimits: { mode: 'overall', overall: 0, l1: 0, l2: 0, l3: 0 },
          tabSwitches: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const [r1, r2] = await Promise.all([
        fetchTeamBlockStatus('T001', 'sid_coalesce_test'),
        fetchTeamBlockStatus('T001', 'sid_coalesce_test'),
      ]);
      assert.equal(r1.fromServer, true);
      assert.equal(r2.fromServer, true);
      assert.equal(calls, 1, 'Concurrent identical fetchTeamBlockStatus calls must coalesce into 1 RPC');
    } finally {
      globalThis.fetch = prevFetch;
    }
  },

  'TC-EDGE-09': async () => {
    const prevFetch = globalThis.fetch;
    try {
      // 1. /api/starter-pack HEAD & upstream malformed JSON shape -> 502
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(['unexpected-array']), { status: 200 })) as typeof fetch;
      const spBadUpstream = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=77&v=1', { method: 'GET' })
      );
      assert.equal(spBadUpstream.status, 502);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            epoch: 78,
            catalogVersion: 1,
            puzzles: [{ id: 1, linkid: 'HEAD01', requiresStartCode: true }],
            memes: [],
          }),
          { status: 200 }
        )) as typeof fetch;
      const spHead = await starterPackHandler(
        new Request('https://example.com/api/starter-pack?epoch=78&v=1', { method: 'HEAD' })
      );
      assert.equal(spHead.status, 200);
      assert.equal(await spHead.text(), '');
      assert.ok((spHead.headers.get('ETag') || '').startsWith('W/"sp-78-1-'));

      // 2. /api/puzzle-pool rejects null, array, oversized bodies, >256 startCode, and non-object upstream JSON
      for (const badBody of ['null', '[]', '', 'x'.repeat(2100)]) {
        const res = await puzzlePoolHandler(
          new Request('https://example.com/api/puzzle-pool?rootId=1&epoch=1&v=1', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: badBody,
          })
        );
        assert.equal(res.status, 400);
      }
      const tooLongCodeRes = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=1&epoch=1&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'A'.repeat(257) }),
        })
      );
      assert.equal(tooLongCodeRes.status, 400);

      globalThis.fetch = (async () =>
        new Response(JSON.stringify(null), { status: 200 })) as typeof fetch;
      const poolBadUpstream = await puzzlePoolHandler(
        new Request('https://example.com/api/puzzle-pool?rootId=77&epoch=77&v=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startCode: 'EDGE77' }),
        })
      );
      assert.equal(poolBadUpstream.status, 502);

      // 3. /api/restore-state rejects malformed bodies, returns 502 on array/null upstream, and sanitizes map indices
      for (const badBody of ['null', '[]', 'x'.repeat(4200)]) {
        const res = await restoreStateHandler(
          new Request('https://example.com/api/restore-state', {
            method: 'POST',
            body: badBody,
          })
        );
        assert.equal(res.status, 400);
        assert.match(res.headers.get('Cache-Control') || '', /no-store/);
      }

      globalThis.fetch = (async () =>
        new Response(JSON.stringify(['invalid-array']), { status: 200 })) as typeof fetch;
      const rsBadUpstream = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T001', sessionId: 'S1', sessionToken: 'TOK1', epoch: 1 }),
        })
      );
      assert.equal(rsBadUpstream.status, 502);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            found: true,
            epoch: 2,
            teamState: {
              tid: 'T001',
              teamName: 'Map Check',
              score: 10,
              solved: [1],
              unlocked: [1, 2],
              hintsUsed: [],
              currentPuzzle: 2,
              gameplayState: {
                collectedMapPuzzles: [1, -3, 1],
                unlockedMapParts: [null, '', false, 1.5, -1, 2, 99, 'bad', 2],
                mapCompleted: false,
              },
              penalty: { wrongAttempts: 0, pointsLost: 0, tabSwitches: 0, hintCount: 0 },
            },
          }),
          { status: 200 }
        )) as typeof fetch;
      const rsMapRes = await restoreStateHandler(
        new Request('https://example.com/api/restore-state', {
          method: 'POST',
          body: JSON.stringify({ tid: 'T001', sessionId: 'S_MAP', sessionToken: 'TOK_MAP', epoch: 2 }),
        })
      );
      assert.equal(rsMapRes.status, 200);
      const rsMapJson = (await rsMapRes.json()) as {
        resume: { unlockedMapParts: number[]; collectedMapPuzzles: number[] };
      };
      assert.deepEqual(rsMapJson.resume.unlockedMapParts, [2]);
      assert.deepEqual(rsMapJson.resume.collectedMapPuzzles, [1]);

      // 4. Vercel deployment config, Git ignore rules & public asset integrity
      const vercelCfg = JSON.parse(readRepoFile('vercel.json')) as {
        rewrites?: Array<{ source: string; destination: string }>;
        headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
      };
      assert.ok((vercelCfg.rewrites || []).some((r) => r.source === '/admin' && r.destination === '/index.html'));
      assert.ok((vercelCfg.rewrites || []).some((r) => r.source.includes('(?!api/|assets/')));
      const rootHeaders = vercelCfg.headers?.[0]?.headers || [];
      const csp = rootHeaders.find((h) => h.key.toLowerCase() === 'content-security-policy')?.value || '';
      assert.ok(csp.includes("frame-ancestors 'none'"));
      assert.ok(csp.includes('https://*.supabase.co'));

      const gitignore = readRepoFile('.gitignore');
      for (const rule of ['.env', '.env.*', '!.env.example', 'dist/', '.vercel', 'node_modules/']) {
        assert.ok(gitignore.includes(rule), `.gitignore must include ${rule}`);
      }

      const gameCfg = getGameConfig();
      const assetFiles = [
        'public/pokeball-192x192.png',
        'public/pokeball-512x512.png',
        'public/pokeball-apple-touch-icon.png',
        'public/pokeball-maskable-512x512.png',
        'public/assets/img/og-card.jpg',
        'public/assets/img/pokeball.svg',
        'public/assets/sound.mp3',
        'public/assets/minicelebration.mp3',
        ...gameCfg.languages.map((l) => `public/${l.icon}`),
        ...gameCfg.missionTypes.map((m) => `public/${m.icon}`),
        ...gameCfg.missionGroups.flatMap((g) => g.missions.map((m) => `public/${m.icon}`)),
      ];
      for (const rel of new Set(assetFiles)) {
        assert.equal(fs.existsSync(path.join(ROOT_DIR, rel)), true, `Missing static asset ${rel}`);
      }
    } finally {
      globalThis.fetch = prevFetch;
    }
  },
};

function discoverDocumentedTestIds(): Array<{ id: string; file: string; title: string }> {
  const mdFiles = fs
    .readdirSync(TESTCASES_DIR)
    .filter((name) => /^\d+.*\.md$/i.test(name))
    .sort();
  const discovered: Array<{ id: string; file: string; title: string }> = [];
  for (const file of mdFiles) {
    const content = fs.readFileSync(path.join(TESTCASES_DIR, file), 'utf8');
    const matches = content.matchAll(/^###\s+(TC-[A-Z]+-\d+):\s*(.+)$/gm);
    for (const match of matches) {
      discovered.push({
        id: match[1].trim(),
        file,
        title: match[2].trim(),
      });
    }
  }
  return discovered;
}

async function main(): Promise<void> {
  const documented = discoverDocumentedTestIds();
  const docIdSet = new Set(documented.map((d) => d.id));
  const extraTestIds = Object.keys(tests).filter((id) => !docIdSet.has(id));

  console.log('\n============================================================');
  console.log('  PYKACHU GO — TEST CASE VERIFICATION REPORT');
  console.log('============================================================\n');

  let passed = 0;
  let failed = 0;
  let missing = 0;

  for (const item of documented) {
    const fn = tests[item.id];
    if (!fn) {
      missing += 1;
      console.log(`[NOT FOLLOWED] ${item.id} (${item.file}) — No automated test registered`);
      continue;
    }
    try {
      await fn();
      passed += 1;
      console.log(`[PASS]         ${item.id} — ${item.title}`);
    } catch (err) {
      failed += 1;
      const reason = err instanceof Error ? err.message : String(err);
      console.log(`[FAIL]         ${item.id} — ${item.title}\n               Reason: ${reason}`);
    }
  }

  for (const extraId of extraTestIds) {
    try {
      await tests[extraId]();
      passed += 1;
      console.log(`[PASS]         ${extraId} (extra)`);
    } catch (err) {
      failed += 1;
      const reason = err instanceof Error ? err.message : String(err);
      console.log(`[FAIL]         ${extraId} (extra)\n               Reason: ${reason}`);
    }
  }

  const totalDocumented = documented.length;
  const totalNotFollowed = failed + missing;

  console.log('\n------------------------------------------------------------');
  console.log(`  Documented Testcases : ${totalDocumented}`);
  console.log(`  Followed (PASSED)    : ${passed} / ${totalDocumented + extraTestIds.length}`);
  console.log(`  Not Followed (FAIL)  : ${failed}`);
  console.log(`  Missing Automation   : ${missing}`);
  console.log('------------------------------------------------------------\n');

  if (totalDocumented === 0 || totalNotFollowed > 0) {
    process.exitCode = 1;
  }
}

void main();
