import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import {
  getMuted,
  initAudio,
  pauseBgmForLockdown,
  playElementalErrorSound,
  playSound,
  prewarmCelebrationAudio,
  resumeBgmAfterLockdown,
  speakWelcomeTeam,
  subscribePokedexSpeaking,
  toggleBgm,
  toggleMute,
  stopAllCelebrationAudio,
} from './services/audio';
import { getGameConfig, getGameplayConfig } from './services/configService';
import {
  authenticateTeamCredentials,
  awaitPendingLinkedPoolsForEpoch,
  clearActiveTeamSession,
  clearDeepLinkFromLocation,
  clearGameStateLocal,
  clearLocalTeamTimerState,
  clearTeamDeviceLock,
  computeGlobalTimerUnclampedRemainingMs,
  computeLocalUnlocked,
  deletePuzzleNotebookEntry,
  extractMissionLevelNumber,
  extractUniversalScanCode,
  fetchServerGameEpoch,
  fetchTeamBlockStatus,
  flushPendingGameplayState,
  flushPendingSubmissions,
  generateSessionId,
  getActiveTeamSessionId,
  getCachedMemeById,
  getCachedNextPuzzles,
  getCachedPuzzleById,
  getCachedPuzzleByLinkId,
  getDeepLinkCodeFromLocation,
  getHintUsedLocal,
  getOrCreateDeviceId,
  getPokemonArtworkUrl,
  getPuzzleNotebook,
  getPuzzleQuestion,
  getRememberedTeamInfo,
  getSavedGameState,
  getSyncStatusSnapshot,
  getTeamMapStateLocal,
  getTeamScoreStateLocal,
  hasPendingPointMutationsIdb,
  hasRemoteBackend,
  hydrateMissingTrackPoolsForScan,
  hydrateSessionFromIndexedDb,
  isBrowserOnline,
  isExitAnswerInput,
  isPuzzleAllowed,
  isStartingPuzzle,
  isValidEmail,
  normalizeEmail,
  notepadBumpLocal,
  notepadStartLocal,
  preloadLinkedPuzzlePool,
  puzzleGateMessage,
  puzzleHasHint,
  readCachedCatalogSummaries,
  readLocalGlobalTimerConfig,
  readLocalMapConfig,
  readLocalTabSwitchLimits,
  readLocalTeamTimerOffset,
  readLocalTeamTimerStart,
  recordPuzzleEventToDb,
  recordPuzzleSolveToDb,
  reportTeamTabSwitchBlock,
  resolveTabSwitchLimitForLevel,
  restoreTeamBasicStateViaApi,
  restoreTeamGameplayStateFromDb,
  retrieveAndCacheStarterPackOnLogin,
  saveGameStateLocal,
  saveHintUsedLocal,
  saveRegistrationDraftLocal,
  saveRememberedTeamInfo,
  saveTeamGameplayStateToDb,
  setActiveTeamSession,
  saveTeamMapStateLocal,
  saveTeamScoreStateLocal,
  type SavedGameState,
  type TabSwitchLimitsConfig,
  standardizeString,
  startOutboxSyncLoop,
  startTeamTimerInDb,
  submitAndSyncRegistration,
  subscribeAuthoritativeProgress,
  subscribeEpochReset,
  subscribeGlobalTimerUpdates,
  subscribeMapConfigUpdates,
  subscribeSyncStatus,
  subscribeTeamTimerOffsetUpdates,
  TEAM_SESSION_REVOKED_EVENT,
  updateTeamCurrentPuzzleInDb,
  verifyTeamStartCode,
  verifyPuzzleAnswer,
  verifyPuzzleStartCode,
  wipeAllLocalGameStorage,
  writeLocalTeamTimerOffset,
  writeLocalTeamTimerStart,
} from './services/gameBackend';
import {
  canUseExitForPuzzle,
  isEndRevealPuzzle,
  isExitAllowedForPuzzle,
  isExitScoreEligible,
  resolveEffectiveRevealMode,
} from './utils/revealMode';
import {
  computeMapUnlockState,
  MAX_MAP_FRAGMENTS,
  normalizeCollectedPuzzleIds,
  normalizeUnlockedMapParts,
  resolvePuzzleMapUnlockEffects,
  type MapRewardEvent,
} from './utils/mapProgress';
import { formatPoints } from './utils/formatPoints';
import {
  buildRemoteSaveSignature,
  checkIsAdminRoute,
  checkIsLegalRoute,
  formatGlobalTimerClock,
} from './utils/appRoutes';
import {
  preloadGameAssets,
  preloadPuzzleFocusAssets,
  preloadSingleImageAsync,
} from './services/assetPreloader';
import {
  HINT_SETTINGS,
  STORAGE_KEYS,
  type GlobalTimerConfig,
  type LanguageCode,
  type MapConfig,
  type MemeEntry,
  type Puzzle,
  type PuzzleSummary,
  type StepId,
  type SyncStatusSummary,
  type TeamProgressDoc,
  type ToastMessage,
} from './types/game';
import { LoaderSplash } from './components/ui/LoaderSplash';
import { ToastContainer } from './components/ui/ToastContainer';
import { Step0Rules } from './components/steps/Step0Rules';
import { Step1Login } from './components/steps/Step1Login';
import { PortraitLockOverlay } from './components/overlays/PortraitLockOverlay';
import { OfflineIndicator } from './components/ui/OfflineIndicator';
import { PWAInstallButton } from './components/ui/PWAInstallButton';
import { AppIcon } from './components/ui/AppIcon';
import { LegalDocsPage, type LegalDocTab } from './components/legal/LegalDocsPage';
import { useMobileKeyboardPan } from './hooks/useMobileKeyboardPan';
import {
  WrongAnswerGlassFx,
  preloadCatalogAttackChunks,
  preloadElementChunk,
  resolveMissionElement,
} from './attacks/WrongAnswerGlassFx';

const loadStep2Scanner = () => import('./components/steps/Step2Scanner');
const loadStartCodeStep = () => import('./components/steps/StartCodeStep');
const loadStep3Puzzle = () => import('./components/steps/Step3Puzzle');
const loadStep4Success = () => import('./components/steps/Step4Success');

const Step2Scanner = lazy(() => loadStep2Scanner().then((m) => ({ default: m.Step2Scanner })));
const StartCodeStep = lazy(() => loadStartCodeStep().then((m) => ({ default: m.StartCodeStep })));
const Step3Puzzle = lazy(() => loadStep3Puzzle().then((m) => ({ default: m.Step3Puzzle })));
const Step4Success = lazy(() => loadStep4Success().then((m) => ({ default: m.Step4Success })));
const MapOverlay = lazy(() =>
  import('./components/overlays/MapOverlay').then((m) => ({ default: m.MapOverlay }))
);
const MapDustTransferOverlay = lazy(() =>
  import('./components/overlays/MapDustTransferOverlay').then((m) => ({
    default: m.MapDustTransferOverlay,
  }))
);
const PenaltyOverlay = lazy(() =>
  import('./components/overlays/PenaltyOverlay').then((m) => ({ default: m.PenaltyOverlay }))
);
const SignOutOverlay = lazy(() =>
  import('./components/overlays/SignOutOverlay').then((m) => ({ default: m.SignOutOverlay }))
);
const CameraGuideOverlay = lazy(() =>
  import('./components/overlays/CameraGuideOverlay').then((m) => ({
    default: m.CameraGuideOverlay,
  }))
);
const MemePlayerOverlay = lazy(() =>
  import('./components/overlays/MemePlayerOverlay').then((m) => ({ default: m.MemePlayerOverlay }))
);
const AdminDashboard = lazy(() =>
  import('./components/admin/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);

const STEP_ORDER: Record<StepId, number> = {
  0: 0,
  1: 1,
  2: 2,
  startcode: 3,
  3: 4,
  4: 5,
};

export default function App() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(checkIsAdminRoute);
  const [legalRoute, setLegalRoute] = useState<LegalDocTab | null>(checkIsLegalRoute);

  useEffect(() => {
    const syncRoute = () => {
      setIsAdminRoute(checkIsAdminRoute());
      setLegalRoute(checkIsLegalRoute());
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  // Best-effort privacy blackout for screenshot shortcuts and app focus loss (player view only).
  useEffect(() => {
    if (isAdminRoute || legalRoute !== null) {
      document.documentElement.classList.remove('screenshot-blackout-active');
      return;
    }

    let restoreTimer: number | null = null;
    const blackout = (duration = 0) => {
      document.documentElement.classList.add('screenshot-blackout-active');
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
      restoreTimer = duration > 0
        ? window.setTimeout(() => {
            document.documentElement.classList.remove('screenshot-blackout-active');
            restoreTimer = null;
          }, duration)
        : null;
    };
    const restore = () => {
      if (document.hidden) return;
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(() => {
        document.documentElement.classList.remove('screenshot-blackout-active');
        restoreTimer = null;
      }, 350);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'PrintScreen' && event.code !== 'PrintScreen' && event.key !== 'Snapshot') return;
      event.preventDefault();
      blackout(1600);
    };
    const onBlur = () => {
      // Only blackout transient window blur on Step 3 (secret puzzle terminal) so OS camera/autofill
      // sheets on Login, Scanner, and Celebrations do not turn the player screen solid black.
      if (document.getElementById('step3')?.classList.contains('active')) {
        blackout();
      }
    };
    const onVisibilityChange = () => (document.hidden ? blackout() : restore());

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', restore);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', restore);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
      document.documentElement.classList.remove('screenshot-blackout-active');
    };
  }, [isAdminRoute, legalRoute]);

  useEffect(() => {
    if (window.location.protocol !== 'https:') return;
    const currentUrl = window.location.origin + window.location.pathname;
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonical) canonical.href = currentUrl;
    const ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (ogUrl) ogUrl.content = currentUrl;
  }, [isAdminRoute, legalRoute]);

  if (isAdminRoute) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#030712]" />}>
        <AdminDashboard />
      </Suspense>
    );
  }

  return (
    <PokedexGameApp
      initialLegalRoute={legalRoute}
      onClearLegalRoute={() => {
        window.history.pushState({}, '', '/');
        setLegalRoute(null);
      }}
    />
  );
}

interface PokedexGameAppProps {
  initialLegalRoute: LegalDocTab | null;
  onClearLegalRoute: () => void;
}

const PokedexGameApp: React.FC<PokedexGameAppProps> = ({
  initialLegalRoute,
  onClearLegalRoute,
}) => {
  // Static config (never fetched from Supabase) & lightweight navigation index
  const config = useMemo(() => getGameConfig(), []);
  const gameplayConfig = useMemo(() => getGameplayConfig(), []);
  const [puzzleSummaries, setPuzzleSummaries] = useState<PuzzleSummary[]>([]);
  const puzzleSummariesRef = useRef<PuzzleSummary[]>([]);
  puzzleSummariesRef.current = puzzleSummaries;
  const catalogVersionRef = useRef<number>(1);
  const [booted, setBooted] = useState(false);

  // Sync status summary (for silent outbox flush, login progress bar & beforeunload guard)
  const [syncSummary, setSyncSummary] = useState<SyncStatusSummary>(getSyncStatusSnapshot);
  const [syncBarPhase, setSyncBarPhase] = useState<'idle' | 'syncing' | 'completing'>('idle');
  const syncBarPhaseRef = useRef<'idle' | 'syncing' | 'completing'>('idle');
  const [syncBarProgress, setSyncBarProgress] = useState(0);
  const loginSyncTokenRef = useRef(0);
  const syncHideTimerRef = useRef<number | null>(null);
  const signOutAttemptRef = useRef(0);
  const lastRemoteSaveSigRef = useRef<string>('');

  // UI & Flow State
  const [currentStep, setCurrentStep] = useState<StepId>(0);
  const [exitingStep, setExitingStep] = useState<StepId | null>(null);
  const [hasStepTransition, setHasStepTransition] = useState(false);
  const [stepDirection, setStepDirection] = useState<'forward' | 'backward'>('forward');
  const [isStepTransitioning, setIsStepTransitioning] = useState(false);
  const prevStepRef = useRef<StepId>(0);
  const stepExitTimerRef = useRef<number | null>(null);
  const [isCrtOn, setIsCrtOn] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastTimerRef = useRef<number | null>(null);
  const [signOutVisible, setSignOutVisible] = useState(false);
  const [signOutSyncing, setSignOutSyncing] = useState(false);
  const [signOutSyncError, setSignOutSyncError] = useState('');
  const [signOutCanAnyway, setSignOutCanAnyway] = useState(true);
  const [cameraGuideState, setCameraGuideState] = useState<{
    visible: boolean;
    reason: 'inapp' | 'permission';
  }>({ visible: false, reason: 'permission' });
  const [activeMeme, setActiveMeme] = useState<MemeEntry | null>(null);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocTab | null>(initialLegalRoute);
  const [installGuideState, setInstallGuideState] = useState<{
    visible: boolean;
    isIOS: boolean;
  }>({ visible: false, isIOS: false });
  const [externalConsentTick, setExternalConsentTick] = useState(0);

  useEffect(() => {
    setLegalModalTab(initialLegalRoute);
  }, [initialLegalRoute]);

  const handleCloseLegalModal = useCallback(() => {
    setLegalModalTab(null);
    if (initialLegalRoute !== null) {
      onClearLegalRoute();
    }
  }, [initialLegalRoute, onClearLegalRoute]);

  // Team & Session State
  const [currentTeam, setCurrentTeam] = useState('');
  const [currentTeamTid, setCurrentTeamTid] = useState('');
  const [currentMissionLevel, setCurrentMissionLevel] = useState('');
  const [currentLanguage, setCurrentLanguage] = useState<LanguageCode>('PYTHON');
  const [sessionId, setSessionId] = useState<string>(() => generateSessionId());
  const [epoch, setEpoch] = useState<number>(() =>
    Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1))
  );
  const epochRef = useRef<number>(epoch);
  epochRef.current = epoch;

  // Progress State
  const [score, setScore] = useState(0);
  const scoreRef = useRef(score);
  scoreRef.current = score;
  const [solvedIds, setSolvedIds] = useState<number[]>([]);
  const [unlockedIds, setUnlockedIds] = useState<number[]>([]);
  const [hintsUsedIds, setHintsUsedIds] = useState<number[]>([]);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const tabSwitchCountRef = useRef(0);

  // Progressive Map Fragmentation State (strictly independent of level)
  const [mapConfig, setMapConfig] = useState<MapConfig>(() => readLocalMapConfig());
  const [collectedMapPuzzles, setCollectedMapPuzzles] = useState<number[]>([]);
  const [unlockedMapParts, setUnlockedMapParts] = useState<number[]>([]);
  const [mapCompleted, setMapCompleted] = useState(false);
  const [lastMapRewardEvent, setLastMapRewardEvent] = useState<MapRewardEvent | null>(null);
  const [mapOverlayOpen, setMapOverlayOpen] = useState(false);
  const [newlyUnlockedMapIndices, setNewlyUnlockedMapIndices] = useState<number[]>([]);
  const [hasUnseenMapUpdate, setHasUnseenMapUpdate] = useState(false);
  const [ballOpenedMapRevealKey, setBallOpenedMapRevealKey] = useState<number | null>(null);
  const [pokemonRevealCompletedKey, setPokemonRevealCompletedKey] = useState<number | null>(null);
  const ballOpenStageElRef = useRef<HTMLDivElement | null>(null);
  const [completedDustRevealKey, setCompletedDustRevealKey] = useState<number | null>(null);
  const [orbAbsorbPulse, setOrbAbsorbPulse] = useState(false);
  const mapUnlockState = useMemo(
    () =>
      computeMapUnlockState({
        mapConfig,
        collectedPuzzleIds: collectedMapPuzzles,
        unlockedParts: unlockedMapParts,
        mapCompleted,
      }),
    [mapConfig, collectedMapPuzzles, unlockedMapParts, mapCompleted]
  );

  // Active Puzzle (only active puzzle + immediate next cards loaded into RAM from IndexedDB)
  const [currentPuzzle, setCurrentPuzzle] = useState<Puzzle | null>(null);
  const [nextPuzzles, setNextPuzzles] = useState<Puzzle[]>([]);
  const [urlLockedPuzzle, setUrlLockedPuzzle] = useState<Puzzle | null>(null);
  const [lastSolveExit, setLastSolveExit] = useState(false);
  const [lastSolveRepeat, setLastSolveRepeat] = useState(false);
  const [lastSolveRepeatPenaltyPoints, setLastSolveRepeatPenaltyPoints] = useState(0);
  const pendingDeepLinkRef = useRef<{ linkId: string; memeId: string; rawSlug: string } | null>(null);
  const scanPendingRef = useRef(false);
  const starterRootIdRef = useRef<number>(0);
  const starterKeyDigestRef = useRef<string>('');
  const starterRawCodeRef = useRef<string>('');

  // Form fields (Step 1) — initialized eagerly from static config so options are never uninitialized
  const [formEmail, setFormEmail] = useState('');
  const [formSecurityKey, setFormSecurityKey] = useState('');
  const [formLanguage, setFormLanguage] = useState<LanguageCode>(
    () => (config.languages?.[0]?.value as LanguageCode) || 'PYTHON'
  );
  const [formMissionLevel, setFormMissionLevel] = useState<string>(
    () => config.missionGroups?.[0]?.missions?.[0]?.value || 'L1_GRASS'
  );
  const [regFeedback, setRegFeedback] = useState<{
    message: string;
    type: 'error' | 'success' | 'info';
  } | null>(null);
  const [regShakeField, setRegShakeField] = useState<'email' | 'teamSecurityKey' | null>(null);
  const [isRegSubmitting, setIsRegSubmitting] = useState(false);
  const [tabSwitchLimits, setTabSwitchLimits] = useState<TabSwitchLimitsConfig>(() =>
    readLocalTabSwitchLimits()
  );
  const tabSwitchLimitsRef = useRef<TabSwitchLimitsConfig>(tabSwitchLimits);
  tabSwitchLimitsRef.current = tabSwitchLimits;
  const [globalTimerConfig, setGlobalTimerConfig] = useState<GlobalTimerConfig>(() =>
    readLocalGlobalTimerConfig()
  );
  const globalTimerConfigRef = useRef<GlobalTimerConfig>(globalTimerConfig);
  globalTimerConfigRef.current = globalTimerConfig;
  const [globalTimerSession, setGlobalTimerSession] = useState<number>(() =>
    Math.max(0, Math.floor(Number(readLocalGlobalTimerConfig().session || 0)))
  );
  const globalTimerSessionRef = useRef<number>(globalTimerSession);
  globalTimerSessionRef.current = globalTimerSession;
  const [globalTimerStartedAt, setGlobalTimerStartedAt] = useState<number | null>(null);
  const globalTimerStartedAtRef = useRef<number | null>(null);
  globalTimerStartedAtRef.current = globalTimerStartedAt;
  const [teamTimerOffsetSeconds, setTeamTimerOffsetSeconds] = useState<number>(0);
  const teamTimerOffsetSecondsRef = useRef<number>(0);
  teamTimerOffsetSecondsRef.current = teamTimerOffsetSeconds;
  const serverClockOffsetMsRef = useRef<number>(0);
  const timerStartConfirmedKeyRef = useRef<string>('');
  const pendingOfflineTimerStartRef = useRef<boolean>(false);
  const syncServerClockOffset = useCallback((serverNowMs?: number | null) => {
    if (typeof serverNowMs === 'number' && Number.isFinite(serverNowMs) && serverNowMs > 0) {
      serverClockOffsetMsRef.current = Math.round(serverNowMs - Date.now());
    }
  }, []);
  const getSynchronizedNowMs = useCallback(
    () => Date.now() + serverClockOffsetMsRef.current,
    []
  );
  const GLOBAL_TIMER_EXPIRY_GRACE_MS = 2000;
  const [timerNowMs, setTimerNowMs] = useState<number>(() => Date.now());
  const [isPokedexSpeaking, setIsPokedexSpeaking] = useState(false);
  const [isGlobalTimerRestricted, setIsGlobalTimerRestricted] = useState(false);
  const isGlobalTimerRestrictedRef = useRef(false);
  isGlobalTimerRestrictedRef.current = isGlobalTimerRestricted;
  const finishSignOutRef = useRef<
    ((
      blockedMessage?: string,
      noticeKind?: 'blocked' | 'session_cleared',
      customToast?: { message: string; type: 'info' | 'success' | 'error' },
      skipRemoteFlush?: boolean
    ) => void) | null
  >(null);
  const blockKickInFlightRef = useRef(false);

  // Startcode form
  const [unlockCode, setUnlockCode] = useState('');
  const [unlockFeedback, setUnlockFeedback] = useState<{
    message: string;
    type: 'error' | 'success' | 'info';
  } | null>(null);
  const [unlockShake, setUnlockShake] = useState(false);

  // Step 3 Puzzle Terminal
  const [puzzleStartMs, setPuzzleStartMs] = useState<number>(Date.now());
  const [answerValue, setAnswerValue] = useState('');
  const [answerShake, setAnswerShake] = useState(false);
  const pendingHintResumeRef = useRef(false);
  const answerLockedRef = useRef(false);
  const repeatEntryDeductedRef = useRef<{ puzzleId: number; amount: number; anchorId: string } | null>(null);
  const answerInputRef = useRef<HTMLInputElement | null>(null);

  // Step 4 Reveal
  const [revealKey, setRevealKey] = useState(0);
  const revealKeyRef = useRef(0);
  revealKeyRef.current = revealKey;
  const [screenGlow, setScreenGlow] = useState(false);
  const [screenGlitch, setScreenGlitch] = useState(false);
  const [wrongFxBurstKey, setWrongFxBurstKey] = useState(0);
  const [glassImpact, setGlassImpact] = useState(false);
  const [stoneTombWobble, setStoneTombWobble] = useState(false);

  // Penalty (Officer Jenny)
  const [penaltyVisible, setPenaltyVisible] = useState(false);
  const [penaltySeconds, setPenaltySeconds] = useState(15);
  const [penaltyTotalSeconds, setPenaltyTotalSeconds] = useState(15);
  const [penaltyRingIteration, setPenaltyRingIteration] = useState(0);
  const [penaltyScreenActive, setPenaltyScreenActive] = useState(true);
  const [penaltyResetCount, setPenaltyResetCount] = useState(0);
  const penaltyVisibleRef = useRef(false);
  const penaltyRemainingMsRef = useRef<number>(15000);
  const penaltyLastTickMsRef = useRef<number | null>(null);
  const wasAwayRef = useRef<boolean>(false);
  const penaltyOnFinishRef = useRef<(() => void) | null>(null);

  // Hint System (Brock)
  const [hintRequestOpen, setHintRequestOpen] = useState(false);
  const [hintPenaltyOpen, setHintPenaltyOpen] = useState(false);
  const [hintPenaltySeconds, setHintPenaltySeconds] = useState<number>(HINT_SETTINGS.defaultPenalty);
  const [hintPenaltyRingIteration, setHintPenaltyRingIteration] = useState(0);
  const [hintScreenActive, setHintScreenActive] = useState(true);
  const [hintFocusLost, setHintFocusLost] = useState(false);
  const [hintDisplayOpen, setHintDisplayOpen] = useState(false);

  const hintRequestTimeoutRef = useRef<number | null>(null);
  const hintPenaltyIntervalRef = useRef<number | null>(null);
  const hintPenaltyActiveRef = useRef(false);
  const hintMalpracticeRunningRef = useRef(false);
  const hintRemainingMsRef = useRef<number>(HINT_SETTINGS.defaultPenalty * 1000);
  const hintLastTickMsRef = useRef<number | null>(null);
  const regShakeTimerRef = useRef<number | null>(null);
  const unlockShakeTimerRef = useRef<number | null>(null);
  const answerShakeTimerRef = useRef<number | null>(null);
  const glitchTimerRef = useRef<number | null>(null);
  const glassImpactDelayRef = useRef<number | null>(null);
  const glassImpactTimerRef = useRef<number | null>(null);
  const stoneTombWobbleDelayRef = useRef<number | null>(null);
  const stoneTombWobbleTimerRef = useRef<number | null>(null);
  const screenGlowTimerRef = useRef<number | null>(null);

  // Hardware & DOM Refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const orbRef = useRef<HTMLButtonElement | null>(null);
  const orbAbsorbTimerRef = useRef<number | null>(null);
  const celebrationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const powerTimerRef = useRef<number | null>(null);
  const powerLongPressedRef = useRef(false);
  const aux1Ref = useRef<HTMLDivElement | null>(null);
  const aux2Ref = useRef<HTMLDivElement | null>(null);

  useMobileKeyboardPan(viewportRef, shellRef, currentStep);

  const isLoggedIn = Boolean(currentTeamTid && currentTeamTid.trim() !== '');
  const canUseMapOrb =
    isLoggedIn &&
    currentStep !== 0 &&
    currentStep !== 1 &&
    (mapConfig.enabled ||
      mapCompleted ||
      unlockedMapParts.length > 0 ||
      collectedMapPuzzles.length > 0);
  const teamKey = currentTeamTid ? currentTeamTid.trim().toUpperCase() : '';
  const currentTeamTidRef = useRef(currentTeamTid);
  currentTeamTidRef.current = currentTeamTid;
  const isRegSubmittingRef = useRef(isRegSubmitting);
  isRegSubmittingRef.current = isRegSubmitting;
  tabSwitchCountRef.current = tabSwitchCount;

  useEffect(() => {
    initAudio();
  }, []);

  const openExplorerMap = useCallback(() => {
    if (!canUseMapOrb) return;
    playSound(mapUnlockState.isComplete && hasUnseenMapUpdate ? 'mapComplete' : 'mapOpen', 0.26);
    setHasUnseenMapUpdate(false);
    setCompletedDustRevealKey((prev) => (prev === revealKey ? prev : revealKey));
    setMapOverlayOpen(true);
  }, [canUseMapOrb, mapUnlockState.isComplete, hasUnseenMapUpdate, revealKey]);

  useEffect(() => {
    if (!canUseMapOrb) {
      setMapOverlayOpen(false);
      setHasUnseenMapUpdate(false);
      setNewlyUnlockedMapIndices([]);
    }
  }, [canUseMapOrb]);

  useEffect(() => {
    if (currentStep !== 4) {
      setBallOpenedMapRevealKey(null);
      ballOpenStageElRef.current = null;
      setCompletedDustRevealKey(null);
    }
  }, [currentStep]);

  useEffect(() => {
    return () => {
      if (orbAbsorbTimerRef.current !== null) {
        window.clearTimeout(orbAbsorbTimerRef.current);
      }
    };
  }, []);

  const solvedSet = useMemo(() => new Set<number>(solvedIds.map(Number)), [solvedIds]);
  const unlockedSet = useMemo(() => new Set<number>(unlockedIds.map(Number)), [unlockedIds]);
  const hintsUsedSet = useMemo(() => new Set<number>(hintsUsedIds.map(Number)), [hintsUsedIds]);

  const restorePenaltyFromSavedState = useCallback((savedState: Partial<SavedGameState>) => {
    const savedRemainingMs = Number(savedState.penaltyRemainingMs);
    if (
      savedState.penaltyVisible !== true ||
      !Number.isFinite(savedRemainingMs) ||
      savedRemainingMs <= 0
    ) {
      return;
    }

    const savedTotalSeconds = Number(savedState.penaltyTotalSeconds);
    const totalSeconds =
      Number.isFinite(savedTotalSeconds) && savedTotalSeconds > 0
        ? Math.max(1, Math.floor(savedTotalSeconds))
        : Math.ceil(savedRemainingMs / 1000);
    const remainingMs = Math.min(savedRemainingMs, totalSeconds * 1000);
    const savedRingIteration = Number(savedState.penaltyRingIteration);
    const savedResetCount = Number(savedState.penaltyResetCount);
    const isScreenActive =
      !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());

    penaltyVisibleRef.current = true;
    penaltyRemainingMsRef.current = remainingMs;
    penaltyLastTickMsRef.current = null;
    wasAwayRef.current = false;
    penaltyOnFinishRef.current = () => {
      window.requestAnimationFrame(() => answerInputRef.current?.focus());
    };
    setPenaltyVisible(true);
    setPenaltySeconds(Math.ceil(remainingMs / 1000));
    setPenaltyTotalSeconds(totalSeconds);
    setPenaltyRingIteration(
      Number.isFinite(savedRingIteration) ? Math.max(0, Math.floor(savedRingIteration)) : 0
    );
    setPenaltyResetCount(
      Number.isFinite(savedResetCount) ? Math.max(0, Math.floor(savedResetCount)) : 0
    );
    setPenaltyScreenActive(isScreenActive);
  }, []);

  const showToast = useCallback(
    (message: string, type: 'info' | 'success' | 'error' = 'info') => {
      const normalized = String(message || '').replace(/\s+/g, ' ').trim();
      const compactMessage =
        normalized.length > 44 ? `${normalized.slice(0, 41).trimEnd()}...` : normalized;
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      // Strictly one short toast visible at a time
      setToasts([{ id, message: compactMessage, type }]);
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3000);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const resetSessionStateForEpoch = useCallback(
    (
      nextEpoch: number,
      options?: {
        summaries?: PuzzleSummary[];
        clearCatalog?: boolean;
        clearIdentity?: boolean;
        nextStep?: StepId;
      }
    ) => {
      const cleanEpoch = Math.max(1, Math.floor(Number(nextEpoch || 1)));
      const clearCatalog = Boolean(options?.clearCatalog);
      const clearIdentity = Boolean(options?.clearIdentity);
      wipeAllLocalGameStorage(cleanEpoch, clearCatalog, clearIdentity);

      if (screenGlowTimerRef.current !== null) {
        window.clearTimeout(screenGlowTimerRef.current);
        screenGlowTimerRef.current = null;
      }
      if (orbAbsorbTimerRef.current !== null) {
        window.clearTimeout(orbAbsorbTimerRef.current);
        orbAbsorbTimerRef.current = null;
      }

      stopAllCelebrationAudio();
      timerStartConfirmedKeyRef.current = '';
      pendingOfflineTimerStartRef.current = false;
      globalTimerStartedAtRef.current = null;
      setGlobalTimerStartedAt(null);
      teamTimerOffsetSecondsRef.current = 0;
      setTeamTimerOffsetSeconds(0);
      isGlobalTimerRestrictedRef.current = false;
      setIsGlobalTimerRestricted(false);
      lastRemoteSaveSigRef.current = '';
      repeatEntryDeductedRef.current = null;
      answerLockedRef.current = false;

      epochRef.current = cleanEpoch;
      setEpoch(cleanEpoch);
      scoreRef.current = 0;
      setScore(0);
      setSolvedIds([]);
      setUnlockedIds(
        computeLocalUnlocked(options?.summaries ?? puzzleSummariesRef.current, [])
      );
      setHintsUsedIds([]);
      tabSwitchCountRef.current = 0;
      setTabSwitchCount(0);

      // Clear every user map progress & animation state on reset
      setCollectedMapPuzzles([]);
      setUnlockedMapParts([]);
      setMapCompleted(false);
      setLastMapRewardEvent(null);
      setMapOverlayOpen(false);
      setNewlyUnlockedMapIndices([]);
      setHasUnseenMapUpdate(false);
      setBallOpenedMapRevealKey(null);
      ballOpenStageElRef.current = null;
      setCompletedDustRevealKey(null);
      setOrbAbsorbPulse(false);

      setCurrentPuzzle(null);
      setNextPuzzles([]);
      setUrlLockedPuzzle(null);
      setLastSolveExit(false);
      setLastSolveRepeat(false);
      setLastSolveRepeatPenaltyPoints(0);
      setScreenGlow(false);

      if (clearIdentity) {
        starterRootIdRef.current = 0;
        starterKeyDigestRef.current = '';
        starterRawCodeRef.current = '';
        setCurrentTeam('');
        setCurrentTeamTid('');
        setCurrentMissionLevel('');
        setFormSecurityKey('');
        setActiveMeme(null);
      }

      if (options?.nextStep !== undefined) {
        setCurrentStep(options.nextStep);
      } else if (clearIdentity) {
        setCurrentStep((prev) => (prev === 0 ? 0 : 1));
      } else {
        setCurrentStep((prev) =>
          prev === 3 || prev === 4 || prev === 'startcode' ? 2 : prev
        );
      }
    },
    []
  );

  // Subscribe to Tier 2 outbox state for safe unload guard
  useEffect(() => {
    return subscribeSyncStatus(setSyncSummary);
  }, []);

  // Glow the blue Pokédex lens/speaker orb whenever Dexter speaks
  useEffect(() => {
    return subscribePokedexSpeaking(setIsPokedexSpeaking);
  }, []);

  const clearSyncBarTimers = useCallback(() => {
    if (syncHideTimerRef.current !== null) {
      window.clearTimeout(syncHideTimerRef.current);
      syncHideTimerRef.current = null;
    }
  }, []);

  const startSyncBar = useCallback(
    (initialProgress: number) => {
      clearSyncBarTimers();
      syncBarPhaseRef.current = 'syncing';
      setSyncBarPhase('syncing');
      setSyncBarProgress(Math.max(0.05, Math.min(0.95, initialProgress)));
    },
    [clearSyncBarTimers]
  );

  const advanceSyncBar = useCallback(
    (nextProgress: number) => {
      clearSyncBarTimers();
      syncBarPhaseRef.current = 'syncing';
      setSyncBarPhase('syncing');
      setSyncBarProgress((prev) => Math.max(prev, Math.min(0.95, nextProgress)));
    },
    [clearSyncBarTimers]
  );

  const completeSyncBar = useCallback(() => {
    clearSyncBarTimers();
    syncBarPhaseRef.current = 'completing';
    setSyncBarPhase('completing');
    setSyncBarProgress(1);
    syncHideTimerRef.current = window.setTimeout(() => {
      syncHideTimerRef.current = null;
      syncBarPhaseRef.current = 'idle';
      setSyncBarPhase('idle');
      setSyncBarProgress(0);
    }, 340);
  }, [clearSyncBarTimers]);

  const resetSyncBar = useCallback(() => {
    clearSyncBarTimers();
    syncBarPhaseRef.current = 'idle';
    setSyncBarPhase('idle');
    setSyncBarProgress(0);
  }, [clearSyncBarTimers]);

  useEffect(() => {
    return () => clearSyncBarTimers();
  }, [clearSyncBarTimers]);

  useEffect(() => {
    if (currentStep !== 1 && syncBarPhaseRef.current === 'syncing') {
      resetSyncBar();
    }
  }, [currentStep, resetSyncBar]);

  useEffect(() => {
    if (!booted) return;
    return startOutboxSyncLoop();
  }, [booted]);

  useEffect(() => {
    if (!booted) return;
    return subscribeAuthoritativeProgress((prog) => {
      const activeTid = currentTeamTidRef.current.trim().toUpperCase();
      if (!activeTid || prog.tid !== activeTid || Number(prog.epoch || 1) !== epoch) return;
      if (isRegSubmittingRef.current || answerLockedRef.current) return;
      const nextScore = Math.round(Number(prog.score || 0) * 100) / 100;
      scoreRef.current = nextScore;
      setScore(nextScore);
      setSolvedIds((prev) =>
        prev.length === prog.solved.length && prev.every((id, idx) => id === prog.solved[idx])
          ? prev
          : prog.solved
      );
      setUnlockedIds((prev) =>
        prev.length === prog.unlocked.length && prev.every((id, idx) => id === prog.unlocked[idx])
          ? prev
          : prog.unlocked
      );
      saveTeamScoreStateLocal(activeTid, {
        score: nextScore,
        solved: prog.solved,
        unlocked: prog.unlocked,
        hintsUsed: prog.hintsUsed,
      });
      if (prog.gameplayState) {
        const authMapIds = normalizeCollectedPuzzleIds(prog.gameplayState.collectedMapPuzzles);
        if (authMapIds.length > 0) {
          setCollectedMapPuzzles((prev) =>
            Array.from(new Set([...prev, ...authMapIds])).sort((a, b) => a - b)
          );
        }
        const authMapParts = normalizeUnlockedMapParts(
          prog.gameplayState.unlockedMapParts,
          MAX_MAP_FRAGMENTS
        );
        if (authMapParts.length > 0) {
          setUnlockedMapParts((prev) =>
            normalizeUnlockedMapParts([...prev, ...authMapParts], MAX_MAP_FRAGMENTS)
          );
        }
        if (prog.gameplayState.mapCompleted) {
          setMapCompleted(true);
        }
      }
    });
  }, [booted, epoch]);

  // Re-warm UI assets and celebration audio automatically if device reconnects online
  useEffect(() => {
    if (!booted) return;
    const handleReconnect = () => {
      preloadGameAssets(config);
      if (currentPuzzle) {
        const nextTargets = (currentPuzzle.nextPuzzleId || [])
          .map((nid) => puzzleSummaries.find((s) => Number(s.id) === Number(nid)))
          .filter((s): s is PuzzleSummary => Boolean(s));
        preloadPuzzleFocusAssets(currentPuzzle, nextTargets);
      }
      if (isLoggedIn) {
        void hydrateMissingTrackPoolsForScan({
          epoch,
          tid: currentTeamTid || 'GUEST',
          sessionId,
          catalogVersion: catalogVersionRef.current,
          solvedIds,
          unlockedIds,
        })
          .then((updated) => {
            if (updated.length > 0) setPuzzleSummaries(updated);
          })
          .catch(() => {});
      }
      prewarmCelebrationAudio();
    };
    window.addEventListener('online', handleReconnect);
    return () => window.removeEventListener('online', handleReconnect);
  }, [
    booted,
    puzzleSummaries,
    currentPuzzle,
    config,
    isLoggedIn,
    epoch,
    currentTeamTid,
    sessionId,
    solvedIds,
    unlockedIds,
  ]);

  // Pause active BGM cleanly while a blocking Officer Jenny penalty or YouTube meme overlay is showing
  useEffect(() => {
    if (penaltyVisible || Boolean(activeMeme)) {
      pauseBgmForLockdown();
    } else {
      resumeBgmAfterLockdown();
    }
  }, [penaltyVisible, activeMeme]);

  // Lightweight local-only snapshot builder (zero IDB/API calls — safe for 1s penalty ticks)
  const writeLocalGameStateSnapshot = useCallback((): SavedGameState | null => {
    if (!booted || !isLoggedIn) return null;
    if (currentStep === 0 || currentStep === 1) return null;
    const activeTid = String(currentTeamTid || '').trim().toUpperCase();
    const snapshot: SavedGameState = {
      currentStep,
      currentTeam,
      currentTeamTid: activeTid,
      currentMissionLevel,
      currentLanguage,
      sessionId,
      tabSwitchCount,
      currentPuzzleId: currentPuzzle ? currentPuzzle.id : null,
      lastSolveExit,
      lastSolveRepeat,
      lastSolveRepeatPenaltyPoints,
      revealKey,
      penaltyVisible,
      penaltyRemainingMs: penaltyVisible ? penaltyRemainingMsRef.current : 0,
      penaltyTotalSeconds,
      penaltyRingIteration,
      penaltyResetCount,
      activeRepeatAnchor: repeatEntryDeductedRef.current,
      globalTimerStartedAt,
      globalTimerSession,
      collectedMapPuzzles,
      unlockedMapParts,
      mapCompleted,
    };
    saveGameStateLocal(snapshot);
    return snapshot;
  }, [
    booted,
    isLoggedIn,
    currentStep,
    currentTeam,
    currentTeamTid,
    currentMissionLevel,
    currentLanguage,
    sessionId,
    tabSwitchCount,
    currentPuzzle,
    lastSolveExit,
    lastSolveRepeat,
    lastSolveRepeatPenaltyPoints,
    revealKey,
    penaltyVisible,
    penaltyTotalSeconds,
    penaltyRingIteration,
    penaltyResetCount,
    globalTimerStartedAt,
    globalTimerSession,
    collectedMapPuzzles,
    unlockedMapParts,
    mapCompleted,
  ]);

  // Persist active reveal, notebook, and penalty state locally + to backend (deduplicated so identical snapshots never double-call Supabase).
  const persistGameStateSnapshot = useCallback((immediate = false) => {
    const snapshot = writeLocalGameStateSnapshot();
    if (!snapshot || !snapshot.currentTeamTid) return;
    const activeTid = snapshot.currentTeamTid;
    const pid = snapshot.currentPuzzleId ?? 0;
    const penaltyBucketSec = penaltyVisible ? Math.ceil(penaltyRemainingMsRef.current / 1000) : 0;
    const sig = buildRemoteSaveSignature({
      tid: activeTid,
      epoch,
      currentStep,
      puzzleId: pid,
      mission: currentMissionLevel,
      language: currentLanguage,
      score: scoreRef.current,
      solvedCount: solvedIds.length,
      unlockedCount: unlockedIds.length,
      hintsCount: hintsUsedIds.length,
      tabSwitches: tabSwitchCount,
      lastSolveExit,
      lastSolveRepeat,
      lastSolveRepeatPenaltyPoints,
      revealKey,
      penaltyVisible,
      penaltyRingIteration,
      penaltyResetCount,
      penaltyBucketKey: immediate ? penaltyBucketSec : penaltyVisible ? 'p' : '0',
      repeatAnchorId: repeatEntryDeductedRef.current?.anchorId || '',
      globalTimerStartedAt,
      globalTimerSession,
      collectedMapCount: collectedMapPuzzles.length,
      unlockedMapParts,
      mapCompleted,
    });

    if (!immediate && sig === lastRemoteSaveSigRef.current) return;
    lastRemoteSaveSigRef.current = sig;

    const nb = getPuzzleNotebook(activeTid);
    void saveTeamGameplayStateToDb({
      tid: activeTid,
      teamName: currentTeam,
      mission: currentMissionLevel,
      language: currentLanguage,
      sessionId,
      epoch,
      currentStep,
      currentPuzzleId: snapshot.currentPuzzleId,
      starterRootId: starterRootIdRef.current,
      starterKeyDigest: starterKeyDigestRef.current,
      score: scoreRef.current,
      solved: solvedIds,
      unlocked: unlockedIds,
      hintsUsed: hintsUsedIds,
      tabSwitches: tabSwitchCount,
      gameplayState: {
        notebook: nb,
        penalty: penaltyVisible
          ? {
              visible: true,
              remainingMs: penaltyRemainingMsRef.current,
              totalSeconds: penaltyTotalSeconds,
              ringIteration: penaltyRingIteration,
              resetCount: penaltyResetCount,
              updatedAt: Date.now(),
            }
          : null,
        lastSolveExit,
        lastSolveRepeat,
        lastSolveRepeatPenaltyPoints,
        revealKey,
        activeRepeatAnchor: repeatEntryDeductedRef.current,
        ...(globalTimerStartedAt ? { globalTimerStartedAt } : {}),
        ...(globalTimerSession > 0 ? { globalTimerSession } : {}),
        collectedMapPuzzles,
        unlockedMapParts,
        mapCompleted,
        updatedAtClient: Date.now(),
      },
      immediate,
    }).catch(() => {});
  }, [
    writeLocalGameStateSnapshot,
    currentTeam,
    currentMissionLevel,
    currentLanguage,
    sessionId,
    epoch,
    currentStep,
    tabSwitchCount,
    solvedIds,
    unlockedIds,
    hintsUsedIds,
    lastSolveExit,
    lastSolveRepeat,
    lastSolveRepeatPenaltyPoints,
    revealKey,
    penaltyVisible,
    penaltyTotalSeconds,
    penaltyRingIteration,
    penaltyResetCount,
    globalTimerStartedAt,
    globalTimerSession,
    collectedMapPuzzles,
    unlockedMapParts,
    mapCompleted,
  ]);

  useEffect(() => {
    persistGameStateSnapshot(false);
  }, [persistGameStateSnapshot]);

  // Apply global timer session advances consistently across tabs, polling, and server-piggybacked updates.
  const applyGlobalTimerConfigUpdate = useCallback(
    (
      nextCfg: GlobalTimerConfig,
      options?: {
        tid?: string;
        targetEpoch?: number;
        teamTimerSession?: number;
        teamTimerStartedAt?: number | null;
        teamTimerOffsetSeconds?: number;
      }
    ) => {
      setGlobalTimerConfig(nextCfg);
      const nextSession = Math.max(
        0,
        Math.floor(Number(options?.teamTimerSession ?? nextCfg.session ?? 0) || 0)
      );
      const prevSession = globalTimerSessionRef.current;
      const targetTid = String(options?.tid ?? currentTeamTidRef.current ?? '')
        .trim()
        .toUpperCase();
      const targetEpoch = Math.max(1, Math.floor(Number(options?.targetEpoch ?? epochRef.current ?? 1)));

      if (nextSession >= 2 && nextSession > prevSession) {
        if (targetTid) {
          clearLocalTeamTimerState(targetTid, targetEpoch, nextSession);
        }
        timerStartConfirmedKeyRef.current = '';
        pendingOfflineTimerStartRef.current = false;
        const adoptedStart =
          options?.teamTimerStartedAt !== undefined &&
          options.teamTimerStartedAt !== null &&
          options.teamTimerStartedAt > 0
            ? Math.floor(options.teamTimerStartedAt)
            : null;
        if (targetTid && adoptedStart !== null) {
          writeLocalTeamTimerStart(targetTid, targetEpoch, adoptedStart, nextSession, true);
          timerStartConfirmedKeyRef.current = `${targetTid}:${targetEpoch}:${nextSession}`;
        }
        globalTimerStartedAtRef.current = adoptedStart;
        setGlobalTimerStartedAt(adoptedStart);
        const adoptedOffset = options?.teamTimerOffsetSeconds ?? 0;
        if (targetTid) {
          writeLocalTeamTimerOffset(targetTid, targetEpoch, adoptedOffset);
        }
        teamTimerOffsetSecondsRef.current = adoptedOffset;
        setTeamTimerOffsetSeconds(adoptedOffset);
        isGlobalTimerRestrictedRef.current = false;
        setIsGlobalTimerRestricted(false);
        globalTimerSessionRef.current = nextSession;
        setGlobalTimerSession(nextSession);
      } else if (nextSession > prevSession) {
        globalTimerSessionRef.current = nextSession;
        setGlobalTimerSession(nextSession);
      }
      setTimerNowMs(getSynchronizedNowMs());
    },
    [getSynchronizedNowMs]
  );

  // Subscribe to live Admin Global Timer updates (BroadcastChannel + localStorage + server-piggybacked RPCs)
  useEffect(() => {
    return subscribeGlobalTimerUpdates((nextCfg) => {
      applyGlobalTimerConfigUpdate(nextCfg);
    });
  }, [applyGlobalTimerConfigUpdate]);

  // Subscribe to live Admin Progressive Map Configuration updates
  useEffect(() => {
    return subscribeMapConfigUpdates((nextCfg) => {
      setMapConfig(nextCfg);
    });
  }, []);

  // Subscribe to cross-tab / same-browser Admin Reset broadcasts so user map & session state clear immediately
  useEffect(() => {
    return subscribeEpochReset(({ epoch: nextEpoch, clearCatalog }) => {
      if (nextEpoch > epochRef.current) {
        const hadTeam = Boolean(currentTeamTidRef.current);
        resetSessionStateForEpoch(nextEpoch, {
          clearCatalog,
          clearIdentity: true,
        });
        if (hadTeam) {
          showToast('New game started!', 'info');
        }
      }
    });
  }, [resetSessionStateForEpoch, showToast]);

  // Subscribe to per-team extra/deducted timer adjustments (local tabs & cross-device block poll)
  useEffect(() => {
    if (!booted || !isLoggedIn || !currentTeamTid) return;
    return subscribeTeamTimerOffsetUpdates(currentTeamTid, epoch, (nextOffset) => {
      teamTimerOffsetSecondsRef.current = nextOffset;
      setTeamTimerOffsetSeconds(nextOffset);
      setTimerNowMs(getSynchronizedNowMs());
    });
  }, [booted, isLoggedIn, currentTeamTid, epoch, getSynchronizedNowMs]);

  // Tick global reverse countdown smoothly while enabled and active for this team (never pauses)
  useEffect(() => {
    if (!globalTimerConfig.enabled || globalTimerStartedAt === null) return;
    setTimerNowMs(getSynchronizedNowMs());
    const id = window.setInterval(() => {
      setTimerNowMs(getSynchronizedNowMs());
    }, 250);
    return () => window.clearInterval(id);
  }, [globalTimerConfig.enabled, globalTimerStartedAt, getSynchronizedNowMs]);

  // Start the irreversible reverse timer on the team's first Terminal entry (Step 3) and anchor it in DB immediately
  useEffect(() => {
    if (!booted || !isLoggedIn || !currentTeamTid) return;
    const cleanTid = currentTeamTid.trim().toUpperCase();
    const activeSession = Math.max(
      0,
      Math.floor(Number(globalTimerConfig.session ?? globalTimerSession ?? 0) || 0)
    );
    const confirmKey = `${cleanTid}:${epoch}:${activeSession}`;

    const syncTimerStartToServer = (candidateStartMs: number) => {
      if (!isBrowserOnline() || timerStartConfirmedKeyRef.current === confirmKey) return;
      void startTeamTimerInDb({
        tid: cleanTid,
        sessionId,
        startedAtMs: candidateStartMs,
        epoch,
        timerSession: activeSession || undefined,
      }).then((res) => {
        if (currentTeamTidRef.current.trim().toUpperCase() !== cleanTid) return;
        syncServerClockOffset(res.serverNowMs);
        if (res.globalTimer) {
          applyGlobalTimerConfigUpdate(res.globalTimer, {
            tid: cleanTid,
            targetEpoch: res.epoch ?? epoch,
            teamTimerSession: res.timerSession,
            teamTimerStartedAt: res.timerStartedAt,
            teamTimerOffsetSeconds: res.timerOffsetSeconds,
          });
        }
        const resolvedSess = Math.max(
          activeSession,
          Math.floor(Number(res.timerSession ?? res.globalTimer?.session ?? 0) || 0)
        );
        const serverAdvancedRound = resolvedSess >= 2 && resolvedSess > activeSession;
        if (res.timerOffsetSeconds !== undefined) {
          teamTimerOffsetSecondsRef.current = res.timerOffsetSeconds;
          setTeamTimerOffsetSeconds(res.timerOffsetSeconds);
        }
        if (res.timerStartedAt !== null && res.timerStartedAt > 0) {
          const refCfg = res.globalTimer ?? globalTimerConfigRef.current;
          const serverReanchored = Boolean(
            refCfg?.updatedAtMs && res.timerStartedAt >= refCfg.updatedAtMs - 10_000
          );
          setGlobalTimerStartedAt((prev) => {
            const next =
              serverAdvancedRound || serverReanchored || !prev || prev <= 0
                ? res.timerStartedAt!
                : Math.min(prev, res.timerStartedAt!);
            globalTimerStartedAtRef.current = next;
            return next;
          });
        } else if (serverAdvancedRound) {
          globalTimerStartedAtRef.current = null;
          setGlobalTimerStartedAt(null);
        }
        if (res.ok) {
          timerStartConfirmedKeyRef.current = `${cleanTid}:${res.epoch ?? epoch}:${resolvedSess}`;
          pendingOfflineTimerStartRef.current = false;
        }
      });
    };

    if (globalTimerStartedAt === null) {
      const localStart = readLocalTeamTimerStart(cleanTid, epoch, activeSession || undefined);
      if (localStart !== null) {
        globalTimerStartedAtRef.current = localStart;
        setGlobalTimerStartedAt(localStart);
        const localOffset = readLocalTeamTimerOffset(cleanTid, epoch);
        teamTimerOffsetSecondsRef.current = localOffset;
        setTeamTimerOffsetSeconds(localOffset);
        if (currentStep === 3) {
          syncTimerStartToServer(localStart);
        }
        return;
      }
      if (currentStep === 3 && globalTimerConfig.enabled) {
        const now = Math.max(1, Math.floor(getSynchronizedNowMs()));
        writeLocalTeamTimerStart(cleanTid, epoch, now, activeSession || undefined, activeSession >= 2);
        pendingOfflineTimerStartRef.current = true;
        globalTimerStartedAtRef.current = now;
        setGlobalTimerStartedAt(now);
        setTimerNowMs(now);
        syncTimerStartToServer(now);
      }
      return;
    }

    if (
      globalTimerConfig.enabled &&
      timerStartConfirmedKeyRef.current !== confirmKey &&
      (pendingOfflineTimerStartRef.current || currentStep === 3)
    ) {
      syncTimerStartToServer(globalTimerStartedAt);
    }

    const handleOnlineTimerAnchor = () => {
      if (
        globalTimerStartedAtRef.current !== null &&
        globalTimerConfigRef.current.enabled &&
        timerStartConfirmedKeyRef.current !== confirmKey &&
        (pendingOfflineTimerStartRef.current || currentStep === 3)
      ) {
        syncTimerStartToServer(globalTimerStartedAtRef.current);
      }
    };
    window.addEventListener('online', handleOnlineTimerAnchor);
    return () => {
      window.removeEventListener('online', handleOnlineTimerAnchor);
    };
  }, [
    booted,
    isLoggedIn,
    currentTeamTid,
    epoch,
    sessionId,
    currentStep,
    globalTimerConfig.enabled,
    globalTimerConfig.session,
    globalTimerSession,
    globalTimerStartedAt,
    getSynchronizedNowMs,
    syncServerClockOffset,
    applyGlobalTimerConfigUpdate,
  ]);

  const timerUnclampedMs = computeGlobalTimerUnclampedRemainingMs(
    globalTimerConfig,
    globalTimerStartedAt,
    timerNowMs,
    teamTimerOffsetSeconds
  );
  const timerUnclampedMsRef = useRef<number | null>(timerUnclampedMs);
  timerUnclampedMsRef.current = timerUnclampedMs;
  const timerRemainingMs =
    timerUnclampedMs === null ? null : Math.max(0, timerUnclampedMs);
  const isGlobalTimerRunning = Boolean(
    globalTimerConfig.enabled && globalTimerStartedAt !== null
  );
  const isGlobalTimerExpired = Boolean(
    isGlobalTimerRunning && timerRemainingMs !== null && timerRemainingMs <= 0
  );
  useEffect(() => {
    if (!booted || !isLoggedIn || !isGlobalTimerExpired) {
      isGlobalTimerRestrictedRef.current = false;
      setIsGlobalTimerRestricted(false);
      return;
    }
    const currentUnclamped = timerUnclampedMsRef.current;
    const delayMs =
      currentUnclamped !== null
        ? Math.max(0, GLOBAL_TIMER_EXPIRY_GRACE_MS + currentUnclamped)
        : GLOBAL_TIMER_EXPIRY_GRACE_MS;
    if (delayMs <= 0) {
      isGlobalTimerRestrictedRef.current = true;
      setIsGlobalTimerRestricted(true);
      return;
    }
    const delayId = window.setTimeout(() => {
      isGlobalTimerRestrictedRef.current = true;
      setIsGlobalTimerRestricted(true);
    }, delayMs);
    return () => {
      window.clearTimeout(delayId);
    };
  }, [booted, isLoggedIn, isGlobalTimerExpired]);
  const timerRemainingSeconds =
    timerRemainingMs !== null ? Math.ceil(timerRemainingMs / 1000) : 0;
  const globalTimerDisplayText = !globalTimerConfig.enabled
    ? '00:00:00'
    : formatGlobalTimerClock(timerRemainingSeconds);
  const timerBezelStatusClass = !globalTimerConfig.enabled
    ? 'is-idle'
    : isGlobalTimerExpired
      ? 'is-expired'
      : isGlobalTimerRunning && timerRemainingSeconds <= 60
        ? 'is-warning'
        : '';

  // Flush cached gameplay state & outbox immediately when user hides tab or leaves mid-game
  useEffect(() => {
    if (!booted || !isLoggedIn) return;
    const flushNow = () => {
      persistGameStateSnapshot(true);
      void flushPendingGameplayState(currentTeamTid);
      void flushPendingSubmissions(true);
    };
    const onVisibilityFlush = () => {
      if (document.hidden) flushNow();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibilityFlush);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityFlush);
    };
  }, [booted, isLoggedIn, currentTeamTid, persistGameStateSnapshot]);

  // Coarse 1s localStorage-only persistence during active penalty countdown (zero IDB/API churn; tab-hide/pagehide flushes to DB)
  useEffect(() => {
    if (!booted || !isLoggedIn || !penaltyVisible) return;
    const id = window.setInterval(() => {
      writeLocalGameStateSnapshot();
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [booted, isLoggedIn, penaltyVisible, writeLocalGameStateSnapshot]);

  // Ensure wrong-answer attack FX only exists on Step 3 when typing a wrong answer
  useEffect(() => {
    const clearImpactTimers = () => {
      if (glassImpactDelayRef.current !== null) {
        window.clearTimeout(glassImpactDelayRef.current);
        glassImpactDelayRef.current = null;
      }
      if (glassImpactTimerRef.current !== null) {
        window.clearTimeout(glassImpactTimerRef.current);
        glassImpactTimerRef.current = null;
      }
      if (stoneTombWobbleDelayRef.current !== null) {
        window.clearTimeout(stoneTombWobbleDelayRef.current);
        stoneTombWobbleDelayRef.current = null;
      }
      if (stoneTombWobbleTimerRef.current !== null) {
        window.clearTimeout(stoneTombWobbleTimerRef.current);
        stoneTombWobbleTimerRef.current = null;
      }
    };
    if (currentStep === 3) {
      void loadStep4Success();
    } else {
      clearImpactTimers();
      setGlassImpact(false);
      setStoneTombWobble(false);
      setWrongFxBurstKey(0);
    }
    return clearImpactTimers;
  }, [currentStep]);

  useEffect(() => {
    const prevStep = prevStepRef.current;
    if (prevStep === currentStep) return;
    prevStepRef.current = currentStep;

    if (!booted) {
      if (stepExitTimerRef.current !== null) {
        window.clearTimeout(stepExitTimerRef.current);
        stepExitTimerRef.current = null;
      }
      setExitingStep(null);
      setHasStepTransition(false);
      return;
    }

    setStepDirection(STEP_ORDER[currentStep] < STEP_ORDER[prevStep] ? 'backward' : 'forward');
    setExitingStep(prevStep);
    setHasStepTransition(true);
    setIsStepTransitioning(true);

    if (stepExitTimerRef.current !== null) {
      window.clearTimeout(stepExitTimerRef.current);
    }
    stepExitTimerRef.current = window.setTimeout(() => {
      setExitingStep(null);
      setIsStepTransitioning(false);
      stepExitTimerRef.current = null;
    }, 220);
  }, [booted, currentStep]);

  useEffect(() => {
    return () => {
      if (stepExitTimerRef.current !== null) {
        window.clearTimeout(stepExitTimerRef.current);
      }
      if (screenGlowTimerRef.current !== null) {
        window.clearTimeout(screenGlowTimerRef.current);
        screenGlowTimerRef.current = null;
      }
    };
  }, []);

  // Boot app: instant local hydration from static config + IndexedDB (zero Supabase puzzle queries until scan)
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        // Check if user has already accepted privacy policy
        const consentGiven = localStorage.getItem(STORAGE_KEYS.privacyConsentGiven) === '1';

        // If user has given consent, skip the Oak rules screen
        if (consentGiven) {
          setCurrentStep(1);
        }

        const localEpoch = Math.max(1, Number(localStorage.getItem(STORAGE_KEYS.gameEpoch) || 1));
        const [
          { rememberedTeam, savedState, latestRegistration, restoredProgressEpoch },
          cachedCatalog,
        ] = await Promise.all([
          hydrateSessionFromIndexedDb(localEpoch),
          readCachedCatalogSummaries(localEpoch),
        ]);
        if (cancelled) return;

        initAudio();

        let loadedSummaries = cachedCatalog?.summaries || [];
        let effectiveCatalog = cachedCatalog;

        // Preload Start-Key entry puzzles + memes cleanly without blocking Step 1 when restoring non-Step-3 screens
        let activeBootEpoch = effectiveCatalog?.epoch || localEpoch;
        const needsCatalogImmediately =
          !cachedCatalog || !cachedCatalog.isValid || loadedSummaries.length === 0;
        const earlyDeepLink = getDeepLinkCodeFromLocation();
        const hasAnyDeepLink = Boolean(
          earlyDeepLink.linkId || earlyDeepLink.memeId || earlyDeepLink.rawSlug
        );
        const shouldWaitForStarterAtBoot =
          needsCatalogImmediately &&
          isBrowserOnline() &&
          (hasAnyDeepLink || savedState.currentStep === 3);

        if (needsCatalogImmediately && isBrowserOnline()) {
          const starterPrefetch = retrieveAndCacheStarterPackOnLogin({
            tid: 'GUEST',
            sessionId,
            epoch: localEpoch,
          })
            .then((res) => {
              if (!cancelled && res.summaries.length > 0) {
                setPuzzleSummaries(res.summaries);
                catalogVersionRef.current = res.catalogVersion;
                if (res.epoch > localEpoch) {
                  const highestLocalEpoch = Math.max(localEpoch, restoredProgressEpoch || 0);
                  if (
                    res.epoch > highestLocalEpoch &&
                    !isRegSubmittingRef.current &&
                    !currentTeamTidRef.current
                  ) {
                    resetSessionStateForEpoch(res.epoch, {
                      summaries: res.summaries,
                      clearIdentity: true,
                      nextStep: consentGiven ? 1 : 0,
                    });
                  } else {
                    localStorage.setItem(STORAGE_KEYS.gameEpoch, String(res.epoch));
                    setEpoch(res.epoch);
                  }
                }
              }
              return res;
            })
            .catch(() => null);

          if (shouldWaitForStarterAtBoot) {
            const earlyStarter = await Promise.race([
              starterPrefetch,
              new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 650)),
            ]);
            if (cancelled) return;
            if (earlyStarter && earlyStarter.summaries.length > 0) {
              loadedSummaries = earlyStarter.summaries;
              activeBootEpoch = earlyStarter.epoch;
              effectiveCatalog = {
                summaries: earlyStarter.summaries,
                epoch: earlyStarter.epoch,
                catalogVersion: earlyStarter.catalogVersion,
                isValid: true,
              };
            }
          }
        }

        if (effectiveCatalog && loadedSummaries.length > 0) {
          setPuzzleSummaries(loadedSummaries);
          catalogVersionRef.current = effectiveCatalog.catalogVersion;
        }

        const schedulePreload = () => {
          void loadStep2Scanner();
          preloadGameAssets(config);
        };
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(schedulePreload, { timeout: 1000 });
        } else {
          window.setTimeout(schedulePreload, 0);
        }

        const deepLink = getDeepLinkCodeFromLocation();
        if (deepLink.linkId || deepLink.memeId || deepLink.rawSlug) {
          pendingDeepLinkRef.current = deepLink;
          if (effectiveCatalog && (deepLink.memeId || deepLink.rawSlug)) {
            const memeId = deepLink.memeId || deepLink.rawSlug;
            const cachedMeme = await getCachedMemeById(activeBootEpoch, memeId);
            if (cachedMeme && !cancelled) {
              pendingDeepLinkRef.current = null;
              clearDeepLinkFromLocation();
              window.setTimeout(() => {
                if (!cancelled) setActiveMeme(cachedMeme);
              }, 50);
            }
          }
          if (effectiveCatalog && (deepLink.linkId || deepLink.rawSlug)) {
            const linkCode = deepLink.linkId || deepLink.rawSlug;
            const cachedDeepPuzzle = await getCachedPuzzleByLinkId(activeBootEpoch, linkCode);
            if (cachedDeepPuzzle && isStartingPuzzle(cachedDeepPuzzle) && !cancelled) {
              setUrlLockedPuzzle(cachedDeepPuzzle);
            }
          }
        }

        const defaultLang = (config.languages?.[0]?.value as LanguageCode) || 'PYTHON';
        const defaultMission = config.missionGroups?.[0]?.missions?.[0]?.value || 'L1_GRASS';
        const legacyMappings: Record<string, string> = {
          L2_CHARIZARD: 'L2_GHOST',
          L2_GRENINJA: 'L2_FAIRY',
        };

        if (latestRegistration) {
          setFormEmail(latestRegistration.email || '');
          setFormLanguage(latestRegistration.language || defaultLang);
          const mappedMission =
            legacyMappings[latestRegistration.mission] || latestRegistration.mission;
          setFormMissionLevel(mappedMission || defaultMission);
        } else if (rememberedTeam) {
          setFormEmail(rememberedTeam.email || '');
          setFormLanguage(rememberedTeam.language || defaultLang);
          const mappedMission =
            legacyMappings[rememberedTeam.mission] || rememberedTeam.mission;
          setFormMissionLevel(mappedMission || defaultMission);
        } else {
          setFormLanguage(defaultLang);
          setFormMissionLevel(defaultMission);
        }

        // If the trainer explicitly signed out, always open on Step 1 (registration/password screen)
        // after loading until they authenticate again, then restore their persisted screen.
        let isExplicitlySignedOut = false;
        try {
          isExplicitlySignedOut = localStorage.getItem(STORAGE_KEYS.signedOutLock) === '1';
        } catch {
          isExplicitlySignedOut = false;
        }
        if (isExplicitlySignedOut) {
          clearGameStateLocal();
          if (!cancelled) {
            setFormSecurityKey('');
            setCurrentStep(consentGiven ? 1 : 0);
          }
        }

        // Seamless cache-first session recovery across browser refresh (only if epoch did not advance past saved progress)
        const savedTid = String(savedState.currentTeamTid || '').trim().toUpperCase();
        if (
          !isExplicitlySignedOut &&
          (activeBootEpoch <= localEpoch || restoredProgressEpoch === activeBootEpoch) &&
          savedTid &&
          (savedState.currentStep === 2 ||
            savedState.currentStep === 3 ||
            savedState.currentStep === 4 ||
            savedState.currentStep === 'startcode')
        ) {
          const tid = savedTid;
          const restoredMission =
            legacyMappings[savedState.currentMissionLevel || ''] ||
            savedState.currentMissionLevel ||
            defaultMission;
          const restoredLanguage = (savedState.currentLanguage as LanguageCode) || defaultLang;
          const restoredSessionId = getActiveTeamSessionId(tid) || savedState.sessionId || sessionId;
          const localScoreState = getTeamScoreStateLocal(tid);
          const localBootStepQuick: StepId | undefined =
            savedState.currentStep === 2 ||
            savedState.currentStep === 3 ||
            savedState.currentStep === 4 ||
            savedState.currentStep === 'startcode'
              ? savedState.currentStep
              : undefined;
          const bootDeepLinkQuick = pendingDeepLinkRef.current;
          const hasDeepLinkQuick = Boolean(
            bootDeepLinkQuick &&
              (bootDeepLinkQuick.linkId || bootDeepLinkQuick.memeId || bootDeepLinkQuick.rawSlug)
          );
          const remoteRestorePromise = isBrowserOnline()
            ? restoreTeamGameplayStateFromDb({
                tid,
                sessionId: restoredSessionId,
                epoch: activeBootEpoch,
              }).catch(() => null)
            : Promise.resolve(null);
          // On cached Step 2/4/startcode returns without deep links, hydrate immediately from IDB and merge remote state quietly in background
          const shouldAwaitRemoteRestore =
            isBrowserOnline() && (hasDeepLinkQuick || localBootStepQuick === 3);
          const remoteRestore = shouldAwaitRemoteRestore
            ? await Promise.race([
                remoteRestorePromise,
                new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 700)),
              ])
            : null;
          if (cancelled) return;

          if ((!shouldAwaitRemoteRestore || !remoteRestore) && isBrowserOnline()) {
            void remoteRestorePromise.then(async (lateRestore) => {
              if (cancelled || !lateRestore) return;
              if (isRegSubmittingRef.current || currentTeamTidRef.current.trim().toUpperCase() !== tid) return;
              if (lateRestore.epoch > activeBootEpoch) {
                const newEpoch = lateRestore.epoch;
                const activeSummaries =
                  puzzleSummariesRef.current.length > 0 ? puzzleSummariesRef.current : loadedSummaries;
                resetSessionStateForEpoch(newEpoch, {
                  summaries: activeSummaries,
                  clearIdentity: true,
                });
                showToast('New game started!', 'info');
                void retrieveAndCacheStarterPackOnLogin({
                  tid: 'GUEST',
                  sessionId: restoredSessionId,
                  epoch: newEpoch,
                  forceRefresh: true,
                })
                  .then((res) => {
                    if (!cancelled && res.summaries.length > 0) {
                      setPuzzleSummaries(res.summaries);
                      catalogVersionRef.current = res.catalogVersion;
                      setUnlockedIds(computeLocalUnlocked(res.summaries, []));
                    }
                  })
                  .catch(() => {});
                return;
              }
              syncServerClockOffset(lateRestore.serverNowMs);
              if (!lateRestore.found || !lateRestore.teamProgress || lateRestore.epoch !== activeBootEpoch) {
                return;
              }
              const lp = lateRestore.teamProgress;
              if (lp.starterRootId && lp.starterRootId > 0) {
                starterRootIdRef.current = lp.starterRootId;
              }
              if (lp.starterKeyDigest) {
                starterKeyDigestRef.current = lp.starterKeyDigest;
              }
              const lateTimerSession = Math.max(
                0,
                Math.floor(Number(lp.timerSession ?? lp.gameplayState?.globalTimerSession ?? 0) || 0)
              );
              const lateSessionAdvanced =
                lateTimerSession >= 2 && lateTimerSession > globalTimerSessionRef.current;
              const lateTimerStartRaw = Number(
                lp.timerStartedAt ?? lp.gameplayState?.globalTimerStartedAt ?? 0
              );
              const cleanLateStart =
                Number.isFinite(lateTimerStartRaw) && lateTimerStartRaw > 0
                  ? Math.floor(lateTimerStartRaw)
                  : null;
              if (lateSessionAdvanced) {
                globalTimerSessionRef.current = lateTimerSession;
                setGlobalTimerSession(lateTimerSession);
              }
              if (cleanLateStart === null && (lateSessionAdvanced || !pendingOfflineTimerStartRef.current)) {
                clearLocalTeamTimerState(tid, activeBootEpoch, lateTimerSession || undefined);
                timerStartConfirmedKeyRef.current = '';
                pendingOfflineTimerStartRef.current = false;
                globalTimerStartedAtRef.current = null;
                setGlobalTimerStartedAt(null);
                isGlobalTimerRestrictedRef.current = false;
                setIsGlobalTimerRestricted(false);
              }
              if (cleanLateStart !== null) {
                const lateServerReanchored = Boolean(
                  globalTimerConfigRef.current.updatedAtMs &&
                    cleanLateStart >= globalTimerConfigRef.current.updatedAtMs - 10_000
                );
                writeLocalTeamTimerStart(
                  tid,
                  activeBootEpoch,
                  cleanLateStart,
                  lateTimerSession || undefined,
                  lateSessionAdvanced || lateServerReanchored
                );
                setGlobalTimerStartedAt((prev) => {
                  const next =
                    lateSessionAdvanced || lateServerReanchored || !prev || prev <= 0
                      ? cleanLateStart
                      : Math.min(prev, cleanLateStart);
                  globalTimerStartedAtRef.current = next;
                  return next;
                });
                timerStartConfirmedKeyRef.current = `${tid}:${activeBootEpoch}:${Math.max(
                  lateTimerSession,
                  globalTimerSessionRef.current
                )}`;
              }
              if (lp.timerOffsetSeconds !== undefined) {
                writeLocalTeamTimerOffset(tid, activeBootEpoch, lp.timerOffsetSeconds);
                teamTimerOffsetSecondsRef.current = lp.timerOffsetSeconds;
                setTeamTimerOffsetSeconds(lp.timerOffsetSeconds);
              }
              const hasPendingLocal = await hasPendingPointMutationsIdb(tid, activeBootEpoch);
              if (cancelled || isRegSubmittingRef.current || currentTeamTidRef.current.trim().toUpperCase() !== tid) {
                return;
              }
              const freshLocalScore = getTeamScoreStateLocal(tid);
              const activeSummaries =
                puzzleSummariesRef.current.length > 0 ? puzzleSummariesRef.current : loadedSummaries;
              const mergedSolved = Array.from(
                new Set([...freshLocalScore.solved, ...lp.solved])
              ).sort((a, b) => a - b);
              const mergedHints = Array.from(
                new Set([...freshLocalScore.hintsUsed, ...lp.hintsUsed])
              ).sort((a, b) => a - b);
              const mergedUnlocked = Array.from(
                new Set([
                  ...freshLocalScore.unlocked,
                  ...(lp.unlocked || []),
                  ...computeLocalUnlocked(activeSummaries, mergedSolved),
                  ...mergedSolved,
                ])
              ).sort((a, b) => a - b);
              const canAdoptRemoteScore =
                !hasPendingLocal &&
                !answerLockedRef.current &&
                repeatEntryDeductedRef.current === null &&
                freshLocalScore.solved.length <= lp.solved.length;
              const mergedScore = canAdoptRemoteScore ? lp.score : scoreRef.current;
              scoreRef.current = mergedScore;
              setScore(mergedScore);
              setSolvedIds(mergedSolved);
              setUnlockedIds(mergedUnlocked);
              setHintsUsedIds(mergedHints);
              setTabSwitchCount((prev) => Math.max(prev, Number(lp.tabSwitches || 0)));
              const lateMapIds = normalizeCollectedPuzzleIds(lp.gameplayState?.collectedMapPuzzles);
              if (lateMapIds.length > 0) {
                setCollectedMapPuzzles((prev) =>
                  Array.from(new Set([...prev, ...lateMapIds])).sort((a, b) => a - b)
                );
              }
              const lateMapParts = normalizeUnlockedMapParts(
                lp.gameplayState?.unlockedMapParts,
                MAX_MAP_FRAGMENTS
              );
              if (lateMapParts.length > 0) {
                setUnlockedMapParts((prev) =>
                  normalizeUnlockedMapParts([...prev, ...lateMapParts], MAX_MAP_FRAGMENTS)
                );
              }
              if (lp.gameplayState?.mapCompleted) {
                setMapCompleted(true);
              }
              saveTeamScoreStateLocal(tid, {
                score: mergedScore,
                solved: mergedSolved,
                unlocked: mergedUnlocked,
                hintsUsed: mergedHints,
              });
            });
          }

          const remoteProg =
            remoteRestore?.found && remoteRestore.teamProgress && remoteRestore.epoch === activeBootEpoch
              ? remoteRestore.teamProgress
              : null;

          const restoredSolved = remoteProg
            ? Array.from(new Set([...localScoreState.solved, ...remoteProg.solved])).sort((a, b) => a - b)
            : localScoreState.solved;
          const restoredHints = remoteProg
            ? Array.from(new Set([...localScoreState.hintsUsed, ...remoteProg.hintsUsed])).sort((a, b) => a - b)
            : localScoreState.hintsUsed;
          const localMapForTid = getTeamMapStateLocal(tid);
          const savedMatchesTid =
            String(savedState.currentTeamTid || '').trim().toUpperCase() === tid;
          const restoredCollectedMap = Array.from(
            new Set([
              ...localMapForTid.collectedMapPuzzles,
              ...(savedMatchesTid ? normalizeCollectedPuzzleIds(savedState.collectedMapPuzzles) : []),
              ...normalizeCollectedPuzzleIds(remoteProg?.gameplayState?.collectedMapPuzzles),
            ])
          ).sort((a, b) => a - b);
          const restoredUnlockedMapParts = normalizeUnlockedMapParts(
            [
              ...localMapForTid.unlockedMapParts,
              ...(savedMatchesTid ? (savedState.unlockedMapParts || []) : []),
              ...(remoteProg?.gameplayState?.unlockedMapParts || []),
            ],
            MAX_MAP_FRAGMENTS
          );
          const restoredMapDone = Boolean(
            localMapForTid.mapCompleted ||
              (savedMatchesTid && savedState.mapCompleted) ||
              remoteProg?.gameplayState?.mapCompleted
          );
          const hasQueuedBootPoints = remoteProg
            ? await hasPendingPointMutationsIdb(tid, activeBootEpoch)
            : false;
          const restoredScore = remoteProg && !hasQueuedBootPoints ? remoteProg.score : localScoreState.score;
          scoreRef.current = restoredScore;
          const restoredTabSwitches = Math.max(
            Number(savedState.tabSwitchCount || 0),
            Number(remoteProg?.tabSwitches || 0)
          );

          if (remoteProg?.starterRootId && remoteProg.starterRootId > 0) {
            starterRootIdRef.current = remoteProg.starterRootId;
          }
          if (remoteProg?.starterKeyDigest) {
            starterKeyDigestRef.current = remoteProg.starterKeyDigest;
          }

          let bootSummaries = loadedSummaries;
          let restoredUnlocked = Array.from(
            new Set([
              ...localScoreState.unlocked,
              ...(remoteProg?.unlocked || []),
              ...computeLocalUnlocked(bootSummaries, restoredSolved),
              ...restoredSolved,
            ])
          ).sort((a, b) => a - b);

          const localBootStep: StepId | undefined =
            savedState.currentStep === 2 ||
            savedState.currentStep === 3 ||
            savedState.currentStep === 4 ||
            savedState.currentStep === 'startcode'
              ? savedState.currentStep
              : undefined;
          const effectiveStep: StepId = localBootStep ?? remoteProg?.currentStep ?? 2;
          const effectivePuzzleId =
            localBootStep === 3 && savedState.currentPuzzleId
              ? Number(savedState.currentPuzzleId)
              : remoteProg?.currentPuzzle && remoteProg.currentPuzzle > 0
                ? remoteProg.currentPuzzle
                : savedState.currentPuzzleId
                  ? Number(savedState.currentPuzzleId)
                  : null;
          syncServerClockOffset(remoteRestore?.serverNowMs);
          const remoteGameplay = remoteProg?.gameplayState;
          const bootTimerCfg = readLocalGlobalTimerConfig();
          const serverBootTimerSession = Math.max(
            Number(bootTimerCfg.session || 0),
            Number(remoteProg?.timerSession ?? remoteGameplay?.globalTimerSession ?? 0)
          );
          const localBootTimerSession = Math.max(0, Math.floor(Number(savedState.globalTimerSession || 0)));
          const timerSessionAdvancedOnBoot =
            serverBootTimerSession >= 2 && serverBootTimerSession > localBootTimerSession;
          const effectiveBootTimerSession = Math.max(serverBootTimerSession, localBootTimerSession);
          globalTimerSessionRef.current = effectiveBootTimerSession;
          setGlobalTimerSession(effectiveBootTimerSession);
          if (timerSessionAdvancedOnBoot && !(remoteProg?.timerStartedAt && remoteProg.timerStartedAt > 0)) {
            clearLocalTeamTimerState(tid, activeBootEpoch, effectiveBootTimerSession);
          }
          const localBootTimerStart = timerSessionAdvancedOnBoot
            ? null
            : readLocalTeamTimerStart(tid, activeBootEpoch, effectiveBootTimerSession || undefined);
          const remoteBootTimerStartRaw = Number(
            remoteProg?.timerStartedAt ??
              remoteGameplay?.globalTimerStartedAt ??
              (timerSessionAdvancedOnBoot ? 0 : (savedState.globalTimerStartedAt ?? 0))
          );
          const remoteBootTimerStart =
            Number.isFinite(remoteBootTimerStartRaw) && remoteBootTimerStartRaw > 0
              ? Math.floor(remoteBootTimerStartRaw)
              : null;
          const bootServerReanchored = Boolean(
            remoteBootTimerStart !== null &&
              bootTimerCfg.updatedAtMs &&
              remoteBootTimerStart >= bootTimerCfg.updatedAtMs - 10_000
          );
          const bootStartCandidates = [localBootTimerStart, remoteBootTimerStart].filter(
            (v): v is number => v !== null && v > 0
          );
          const effectiveBootTimerStart =
            timerSessionAdvancedOnBoot || bootServerReanchored
              ? remoteBootTimerStart
              : bootStartCandidates.length > 0
                ? Math.min(...bootStartCandidates)
                : null;
          if (effectiveBootTimerStart !== null) {
            writeLocalTeamTimerStart(
              tid,
              activeBootEpoch,
              effectiveBootTimerStart,
              effectiveBootTimerSession || undefined,
              timerSessionAdvancedOnBoot || bootServerReanchored
            );
          }
          if (remoteProg?.timerStartedAt && remoteProg.timerStartedAt > 0) {
            timerStartConfirmedKeyRef.current = `${tid}:${activeBootEpoch}:${effectiveBootTimerSession}`;
          } else {
            timerStartConfirmedKeyRef.current = '';
          }
          const effectiveBootTimerOffset = timerSessionAdvancedOnBoot
            ? (remoteProg?.timerOffsetSeconds ?? 0)
            : (remoteProg?.timerOffsetSeconds ?? readLocalTeamTimerOffset(tid, activeBootEpoch));
          writeLocalTeamTimerOffset(tid, activeBootEpoch, effectiveBootTimerOffset);
          teamTimerOffsetSecondsRef.current = effectiveBootTimerOffset;
          setTeamTimerOffsetSeconds(effectiveBootTimerOffset);
          globalTimerStartedAtRef.current = effectiveBootTimerStart;
          setGlobalTimerStartedAt(effectiveBootTimerStart);
          const bootTimerUnclampedRem = computeGlobalTimerUnclampedRemainingMs(
            bootTimerCfg,
            effectiveBootTimerStart,
            Date.now() + serverClockOffsetMsRef.current,
            effectiveBootTimerOffset
          );
          const isBootTimerExpired = Boolean(
            bootTimerCfg.enabled &&
              effectiveBootTimerStart !== null &&
              bootTimerUnclampedRem !== null &&
              bootTimerUnclampedRem <= -GLOBAL_TIMER_EXPIRY_GRACE_MS
          );
          const effectiveLastSolveExit =
            effectiveStep === 4 &&
            (remoteGameplay?.lastSolveExit === true || savedState.lastSolveExit === true);
          const effectiveRepeatPenalty = Number(
            remoteGameplay?.lastSolveRepeatPenaltyPoints ?? savedState.lastSolveRepeatPenaltyPoints ?? 0
          );
          const effectiveLastSolveRepeat =
            effectiveStep === 4 &&
            !effectiveLastSolveExit &&
            (remoteGameplay?.lastSolveRepeat === true ||
              savedState.lastSolveRepeat === true ||
              effectiveRepeatPenalty > 0);
          const effectiveRevealKey = Number(
            remoteGameplay?.revealKey ?? savedState.revealKey ?? 0
          );
          const effectiveSavedForPenalty: Partial<SavedGameState> = remoteGameplay?.penalty?.visible
            ? {
                ...savedState,
                penaltyVisible: true,
                penaltyRemainingMs: remoteGameplay.penalty.remainingMs,
                penaltyTotalSeconds: remoteGameplay.penalty.totalSeconds,
                penaltyRingIteration: remoteGameplay.penalty.ringIteration,
                penaltyResetCount: remoteGameplay.penalty.resetCount,
              }
            : savedState;

          if (restoredProgressEpoch === activeBootEpoch && activeBootEpoch > localEpoch) {
            localStorage.setItem(STORAGE_KEYS.gameEpoch, String(activeBootEpoch));
            setEpoch(activeBootEpoch);
          }

          setCurrentTeam(remoteProg?.teamName || savedState.currentTeam || tid);
          setCurrentTeamTid(tid);
          setCurrentMissionLevel(restoredMission);
          setCurrentLanguage(restoredLanguage);
          if (restoredSessionId) setSessionId(restoredSessionId);
          setTabSwitchCount(restoredTabSwitches);
          setScore(restoredScore);
          setSolvedIds(restoredSolved);
          setUnlockedIds(restoredUnlocked);
          setHintsUsedIds(restoredHints);
          setCollectedMapPuzzles(restoredCollectedMap);
          setUnlockedMapParts(restoredUnlockedMapParts);
          setMapCompleted(restoredMapDone);
          saveTeamScoreStateLocal(tid, {
            score: restoredScore,
            solved: restoredSolved,
            unlocked: restoredUnlocked,
            hintsUsed: restoredHints,
          });
          setLastSolveExit(effectiveLastSolveExit);
          setLastSolveRepeat(effectiveLastSolveRepeat);
          setLastSolveRepeatPenaltyPoints(
            effectiveStep === 4 && Number.isFinite(effectiveRepeatPenalty)
              ? Math.max(0, effectiveRepeatPenalty)
              : 0
          );
          setRevealKey(
            Number.isFinite(effectiveRevealKey) ? Math.max(0, Math.floor(effectiveRevealKey)) : 0
          );

          if (starterRootIdRef.current > 0 && starterKeyDigestRef.current && isBrowserOnline()) {
            void preloadLinkedPuzzlePool({
              rootPuzzleId: starterRootIdRef.current,
              startCodeDigest: starterKeyDigestRef.current,
              tid,
              sessionId: restoredSessionId,
              epoch: activeBootEpoch,
              catalogVersion: effectiveCatalog?.catalogVersion,
            })
              .then((poolRes) => {
                if (poolRes && poolRes.summaries.length > 0 && !cancelled) {
                  setPuzzleSummaries(poolRes.summaries);
                  catalogVersionRef.current = poolRes.catalogVersion;
                }
              })
              .catch(() => {});
          }

          const syncHydratedBootState = (updated: PuzzleSummary[]) => {
            if (cancelled || updated.length === 0) return;
            bootSummaries = updated;
            setPuzzleSummaries(updated);
            restoredUnlocked = Array.from(
              new Set([
                ...restoredUnlocked,
                ...computeLocalUnlocked(updated, restoredSolved),
                ...restoredSolved,
              ])
            ).sort((a, b) => a - b);
            setUnlockedIds(restoredUnlocked);
            saveTeamScoreStateLocal(tid, {
              score: restoredScore,
              solved: restoredSolved,
              unlocked: restoredUnlocked,
              hintsUsed: restoredHints,
            });
          };

          const bootDeepLink = pendingDeepLinkRef.current;
          const hasMemeDeepLink = Boolean(bootDeepLink && bootDeepLink.memeId);
          const hasPuzzleDeepLink = Boolean(
            bootDeepLink && (bootDeepLink.linkId || bootDeepLink.rawSlug)
          );

          if (hasMemeDeepLink && bootDeepLink) {
            const cachedBootMeme = await getCachedMemeById(activeBootEpoch, bootDeepLink.memeId);
            if (cancelled) return;
            if (cachedBootMeme) {
              pendingDeepLinkRef.current = null;
              clearDeepLinkFromLocation();
              setCurrentPuzzle(null);
              setNextPuzzles([]);
              setUrlLockedPuzzle(null);
              setActiveMeme(cachedBootMeme);
              setCurrentStep(2);
              return;
            }
            if (!hasPuzzleDeepLink) {
              pendingDeepLinkRef.current = null;
              clearDeepLinkFromLocation();
            }
          }

          if (
            hasPuzzleDeepLink &&
            (restoredSolved.length > 0 || restoredUnlocked.length > 0) &&
            isBrowserOnline()
          ) {
            const updated = await hydrateMissingTrackPoolsForScan({
              epoch: activeBootEpoch,
              tid,
              sessionId: restoredSessionId,
              catalogVersion: effectiveCatalog?.catalogVersion,
              solvedIds: restoredSolved,
              unlockedIds: restoredUnlocked,
            }).catch(() => [] as PuzzleSummary[]);
            syncHydratedBootState(updated);
            if (cancelled) return;
          }

          if (hasPuzzleDeepLink && bootDeepLink) {
            const linkCode = bootDeepLink.linkId || bootDeepLink.rawSlug;
            let deepPuzzle = linkCode
              ? await getCachedPuzzleByLinkId(activeBootEpoch, linkCode)
              : null;
            if (!deepPuzzle && isBrowserOnline()) {
              const updated = await hydrateMissingTrackPoolsForScan({
                epoch: activeBootEpoch,
                tid,
                sessionId: restoredSessionId,
                catalogVersion: effectiveCatalog?.catalogVersion,
                solvedIds: restoredSolved,
                unlockedIds: restoredUnlocked,
              }).catch(() => [] as PuzzleSummary[]);
              syncHydratedBootState(updated);
              if (linkCode) {
                deepPuzzle = await getCachedPuzzleByLinkId(activeBootEpoch, linkCode);
              }
            }
            if (cancelled) return;
            pendingDeepLinkRef.current = null;
            clearDeepLinkFromLocation();
            if (deepPuzzle) {
              if (isBootTimerExpired) {
                showToast('Time is over', 'error');
                playSound('error');
                setCurrentStep(2);
                return;
              }
              const solvedS = new Set<number>(restoredSolved.map(Number));
              const unlockedS = new Set<number>([
                ...restoredUnlocked.map(Number),
                ...computeLocalUnlocked(bootSummaries, restoredSolved),
              ]);
              if (isPuzzleAllowed(deepPuzzle, solvedS, unlockedS, bootSummaries)) {
                const isRepeatDeepLink = solvedS.has(Number(deepPuzzle.id));
                if (isRepeatDeepLink) {
                  await Promise.race([
                    Promise.all([
                      loadStep4Success(),
                      deepPuzzle.pokemonId
                        ? preloadSingleImageAsync(getPokemonArtworkUrl(deepPuzzle.pokemonId), 1800)
                        : Promise.resolve(null),
                    ]),
                    new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
                  ]);
                  if (cancelled) return;
                  activatePuzzle(deepPuzzle, restoredMission, {
                    tidOverride: tid,
                    teamNameOverride: remoteProg?.teamName || savedState.currentTeam || tid,
                    languageOverride: restoredLanguage,
                    sessionIdOverride: restoredSessionId,
                    epochOverride: activeBootEpoch,
                    scoreOverride: restoredScore,
                    solvedOverride: restoredSolved,
                    unlockedOverride: restoredUnlocked,
                    hintsUsedOverride: restoredHints,
                  });
                  repeatEntryDeductedRef.current = null;
                  deletePuzzleNotebookEntry(tid, Number(deepPuzzle.id));
                  const repeatPen = Math.round(Math.max(0, Number(deepPuzzle.points || 0)) * 100) / 100;
                  const nextRevealKey = revealKeyRef.current + 1;
                  setLastSolveExit(false);
                  setLastSolveRepeat(true);
                  setLastSolveRepeatPenaltyPoints(repeatPen);
                  setRevealKey(nextRevealKey);
                  playSound('penalty', 0.3);
                  playSound('hologram');
                  setCurrentStep(4);
                  return;
                }
                if (isStartingPuzzle(deepPuzzle)) {
                  setUrlLockedPuzzle(deepPuzzle);
                  setCurrentStep('startcode');
                } else {
                  const fxElement = resolveMissionElement(
                    restoredMission,
                    deepPuzzle.pokemonId,
                    deepPuzzle.level,
                    deepPuzzle.attackId
                  );
                  await Promise.race([
                    Promise.all([
                      preloadElementChunk(fxElement, deepPuzzle.pokemonId),
                      deepPuzzle.pokemonId
                        ? preloadSingleImageAsync(getPokemonArtworkUrl(deepPuzzle.pokemonId), 1800)
                        : Promise.resolve(null),
                    ]),
                    new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
                  ]);
                  if (cancelled) return;
                  const nbEntry = getPuzzleNotebook(tid)[String(deepPuzzle.id)];
                  const isRestoringSamePuzzle =
                    savedState.currentStep === 3 && Number(savedState.currentPuzzleId) === Number(deepPuzzle.id);
                  activatePuzzle(deepPuzzle, restoredMission, {
                    isRestore: isRestoringSamePuzzle,
                    tidOverride: tid,
                    teamNameOverride: remoteProg?.teamName || savedState.currentTeam || tid,
                    languageOverride: restoredLanguage,
                    sessionIdOverride: restoredSessionId,
                    epochOverride: activeBootEpoch,
                    scoreOverride: restoredScore,
                    solvedOverride: restoredSolved,
                    unlockedOverride: restoredUnlocked,
                    hintsUsedOverride: restoredHints,
                    restoredRepeatAnchor:
                      savedState.activeRepeatAnchor || remoteGameplay?.activeRepeatAnchor || null,
                  });
                  if (nbEntry?.startedAt && nbEntry.startedAt > 0) {
                    setPuzzleStartMs(nbEntry.startedAt);
                  }
                  setCurrentStep(3);
                }
                return;
              }
              showToast(puzzleGateMessage(deepPuzzle, bootSummaries, null), 'error');
              setCurrentStep(2);
              return;
            }
          }

          // Persistence restores ONLY when the trainer left while in the Terminal (Step 3),
          // always returning to Terminal WITH the Officer Jenny penalty screen (unless global timer expired).
          // Leaving from QR (Step 2), startcode, or Pokémon Reveal (Step 4) always returns cleanly to QR (Step 2).
          if (effectiveStep === 3 && effectivePuzzleId && !isBootTimerExpired) {
            let restoredPuzzle = await getCachedPuzzleById(
              activeBootEpoch,
              Number(effectivePuzzleId)
            );
            if (!restoredPuzzle && isBrowserOnline()) {
              const updated = await Promise.race([
                hydrateMissingTrackPoolsForScan({
                  epoch: activeBootEpoch,
                  tid,
                  sessionId: restoredSessionId,
                  catalogVersion: effectiveCatalog?.catalogVersion,
                  solvedIds: restoredSolved,
                  unlockedIds: restoredUnlocked,
                }).catch(() => [] as PuzzleSummary[]),
                new Promise<PuzzleSummary[]>((resolve) => window.setTimeout(() => resolve([]), 2500)),
              ]);
              syncHydratedBootState(updated);
              if (cancelled) return;
              restoredPuzzle = await getCachedPuzzleById(
                activeBootEpoch,
                Number(effectivePuzzleId)
              );
            }
            if (restoredPuzzle && !cancelled) {
              const fxElement = resolveMissionElement(
                restoredMission,
                restoredPuzzle.pokemonId,
                restoredPuzzle.level,
                restoredPuzzle.attackId
              );
              await Promise.race([
                Promise.all([
                  preloadElementChunk(fxElement, restoredPuzzle.pokemonId),
                  restoredPuzzle.pokemonId
                    ? preloadSingleImageAsync(getPokemonArtworkUrl(restoredPuzzle.pokemonId), 1400)
                    : Promise.resolve(null),
                ]),
                new Promise<void>((resolve) => window.setTimeout(resolve, 1400)),
              ]);
              if (cancelled) return;
              const nbEntry = getPuzzleNotebook(tid)[String(restoredPuzzle.id)];
              const restoredAnchor =
                savedState.activeRepeatAnchor?.puzzleId === Number(restoredPuzzle.id)
                  ? savedState.activeRepeatAnchor
                  : remoteGameplay?.activeRepeatAnchor?.puzzleId === Number(restoredPuzzle.id)
                    ? remoteGameplay.activeRepeatAnchor
                    : null;
              repeatEntryDeductedRef.current =
                restoredAnchor && restoredAnchor.anchorId
                  ? restoredAnchor
                  : null;
              setPuzzleStartMs(
                nbEntry?.startedAt && nbEntry.startedAt > 0 ? nbEntry.startedAt : Date.now()
              );
              setCurrentPuzzle(restoredPuzzle);

              const hasExistingPenalty =
                effectiveSavedForPenalty.penaltyVisible === true &&
                Number(effectiveSavedForPenalty.penaltyRemainingMs) > 0;
              if (hasExistingPenalty) {
                restorePenaltyFromSavedState(effectiveSavedForPenalty);
              } else {
                const defaultPenSec = Math.max(
                  0,
                  Math.floor(Number(restoredPuzzle.tabSwitchPenaltySeconds ?? 15))
                );
                if (defaultPenSec > 0) {
                  restorePenaltyFromSavedState({
                    penaltyVisible: true,
                    penaltyRemainingMs: defaultPenSec * 1000,
                    penaltyTotalSeconds: defaultPenSec,
                    penaltyRingIteration: 1,
                    penaltyResetCount: 0,
                  });
                  playSound('penalty');
                }
              }

              setCurrentStep(3);
              void hydrateMissingTrackPoolsForScan({
                epoch: activeBootEpoch,
                tid,
                sessionId: restoredSessionId,
                catalogVersion: effectiveCatalog?.catalogVersion,
                solvedIds: restoredSolved,
                unlockedIds: restoredUnlocked,
              })
                .then((updated) => syncHydratedBootState(updated))
                .catch(() => {});
            } else if (!cancelled) {
              setCurrentPuzzle(null);
              setNextPuzzles([]);
              setUrlLockedPuzzle(null);
              setLastSolveExit(false);
              setLastSolveRepeatPenaltyPoints(0);
              setCurrentStep(2);
            }
          } else if (!cancelled) {
            setCurrentPuzzle(null);
            setNextPuzzles([]);
            setUrlLockedPuzzle(null);
            setLastSolveExit(false);
            setLastSolveRepeatPenaltyPoints(0);
            if (isBootTimerExpired) {
              isGlobalTimerRestrictedRef.current = true;
              setIsGlobalTimerRestricted(true);
              if (effectiveStep === 3 || effectiveStep === 'startcode') {
                showToast('Time is over', 'error');
                playSound('error');
              }
            } else {
              isGlobalTimerRestrictedRef.current = false;
              setIsGlobalTimerRestricted(false);
            }
            setCurrentStep(2);
            if (restoredSolved.length > 0 || restoredUnlocked.length > 0) {
              void hydrateMissingTrackPoolsForScan({
                epoch: activeBootEpoch,
                tid,
                sessionId: restoredSessionId,
                catalogVersion: effectiveCatalog?.catalogVersion,
                solvedIds: restoredSolved,
                unlockedIds: restoredUnlocked,
              })
                .then((updated) => syncHydratedBootState(updated))
                .catch(() => {});
            }
          }
        }
      } catch (err) {
        console.error('[Startup] Failed to hydrate IndexedDB session:', err);
      } finally {
        if (!cancelled) setBooted(true);
      }
    })();

    const onVisChange = () => {
      document.documentElement.classList.toggle('page-hidden', document.hidden);
    };
    document.addEventListener('visibilitychange', onVisChange);

    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      };
      if (orientation && typeof orientation.lock === 'function') {
        orientation.lock('portrait-primary').catch(() => {});
      }
    } catch {
      // ignore unsupported orientation lock
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [config, restorePenaltyFromSavedState]);

  // Save valid registration draft into IndexedDB without calling Supabase on input changes
  useEffect(() => {
    if (!booted || currentStep !== 1) return;
    const timer = window.setTimeout(() => {
      void saveRegistrationDraftLocal({
        email: formEmail,
        language: formLanguage,
        mission: formMissionLevel,
        sessionId,
        epoch,
        hasSecurityKey: Boolean(formSecurityKey.trim()),
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [booted, currentStep, formEmail, formLanguage, formMissionLevel, formSecurityKey, sessionId, epoch]);

  // Keep unlockedIds synced with current lead puzzles whenever summaries/solvedIds update
  useEffect(() => {
    if (!booted || puzzleSummaries.length === 0) return;
    setUnlockedIds((prev) => {
      const computed = computeLocalUnlocked(puzzleSummaries, solvedIds);
      const merged = Array.from(new Set([...prev, ...computed])).sort((a, b) => a - b);
      if (merged.length === prev.length && merged.every((v, i) => v === prev[i])) return prev;
      return merged;
    });
  }, [booted, puzzleSummaries, solvedIds]);

  // Load ONLY the 1-3 immediate next destination cards from IndexedDB when active puzzle changes
  useEffect(() => {
    if (!currentPuzzle) {
      setNextPuzzles([]);
      return;
    }
    let cancelled = false;
    void getCachedNextPuzzles(epoch, currentPuzzle).then((cards) => {
      if (!cancelled) setNextPuzzles(cards);
    });
    return () => {
      cancelled = true;
    };
  }, [epoch, currentPuzzle, puzzleSummaries]);

  // Warm Step 4 Three.js chunk & celebration audio immediately while player is on Step 3
  useEffect(() => {
    if (currentStep !== 3) return;
    const mode = resolveEffectiveRevealMode(currentPuzzle);
    const needsCelebrationAudio =
      Boolean(currentPuzzle) &&
      (mode === 'end_celebration' || mode === 'mini_celebration' || mode === 'map_celebration');
    const schedule =
      typeof window.requestIdleCallback === 'function'
        ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 250 })
        : (cb: () => void) => window.setTimeout(cb, 80);
    const id = schedule(() => {
      void loadStep4Success();
      if (mapConfig.enabled) {
        void import('./components/overlays/MapDustTransferOverlay');
      }
      if (needsCelebrationAudio) prewarmCelebrationAudio();
    });
    return () => {
      if (typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(id as number);
      } else {
        window.clearTimeout(id as number);
      }
    };
  }, [currentStep, currentPuzzle, mapConfig.enabled]);

  // Quietly warm the scanner, puzzle view & selected mission's default attack chunk while on Step 0/1
  useEffect(() => {
    if (!booted || (currentStep !== 0 && currentStep !== 1)) return;
    const fx = resolveMissionElement(formMissionLevel);
    const timer = window.setTimeout(() => {
      void loadStep2Scanner();
      void loadStep3Puzzle();
      void preloadElementChunk(fx);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [booted, currentStep, formMissionLevel]);

  // Cleanup helpers for Hint + Penalty
  const clearPenalty = useCallback(() => {
    penaltyVisibleRef.current = false;
    wasAwayRef.current = false;
    penaltyRemainingMsRef.current = 15000;
    penaltyLastTickMsRef.current = null;
    setPenaltyVisible(false);
    setPenaltySeconds(15);
    setPenaltyTotalSeconds(15);
    setPenaltyResetCount(0);
    setPenaltyScreenActive(true);
    penaltyOnFinishRef.current = null;
  }, []);

  const cleanupHintSystem = useCallback(() => {
    if (hintPenaltyIntervalRef.current !== null) {
      window.clearInterval(hintPenaltyIntervalRef.current);
      hintPenaltyIntervalRef.current = null;
    }
    if (hintRequestTimeoutRef.current !== null) {
      window.clearTimeout(hintRequestTimeoutRef.current);
      hintRequestTimeoutRef.current = null;
    }
    hintPenaltyActiveRef.current = false;
    hintMalpracticeRunningRef.current = false;
    pendingHintResumeRef.current = false;
    hintLastTickMsRef.current = null;
    hintRemainingMsRef.current = HINT_SETTINGS.defaultPenalty * 1000;
    setHintRequestOpen(false);
    setHintPenaltyOpen(false);
    setHintDisplayOpen(false);
    setHintFocusLost(false);
    setHintScreenActive(true);
  }, []);

  // Stop hint/penalty timers whenever leaving Step 3
  useEffect(() => {
    if (currentStep !== 3) {
      cleanupHintSystem();
      clearPenalty();
    }
  }, [currentStep, cleanupHintSystem, clearPenalty]);

  // Global Countdown Time-Over Enforcement (after 2s grace delay):
  // - If player is in Terminal (Step 3) or Start Code ('startcode'), fall back to QR Scanner (Step 2) with "Time is over".
  // - If player is on Pokemon Reveal (Step 4), allow them to stay on Step 4 until they move forward to Step 2.
  useEffect(() => {
    if (!booted || !isLoggedIn || !isGlobalTimerRestricted) return;
    if (currentStep !== 3 && currentStep !== 'startcode') return;

    cleanupHintSystem();
    clearPenalty();
    answerLockedRef.current = false;
    repeatEntryDeductedRef.current = null;
    setUnlockCode('');
    setUnlockFeedback(null);
    setUrlLockedPuzzle(null);
    setCurrentPuzzle(null);
    setNextPuzzles([]);
    setAnswerValue('');
    setCurrentStep(2);
    playSound('error');
    showToast('Time is over', 'error');
  }, [booted, isLoggedIn, isGlobalTimerRestricted, currentStep, cleanupHintSystem, clearPenalty, showToast]);

  const recordTabSwitchPenalty = useCallback(() => {
    const nextTabs = tabSwitchCountRef.current + 1;
    tabSwitchCountRef.current = nextTabs;
    setTabSwitchCount(nextTabs);

    if (teamKey && currentPuzzle) {
      const nb = notepadBumpLocal(teamKey, 'tabswitch', currentPuzzle);
      void recordPuzzleEventToDb({
        tid: currentTeamTid,
        teamName: currentTeam,
        mission: currentMissionLevel,
        language: currentLanguage,
        sessionId,
        action: 'PENALTY_TRIGGERED',
        status: 'ACTIVE',
        puzzleId: currentPuzzle.id,
        linkid: currentPuzzle.linkid,
        level: currentPuzzle.level,
        wrongAttempts: nb?.wrongAttempts ?? 0,
        tabSwitches: nb?.tabSwitches ?? nextTabs,
        hintUsed: hintsUsedSet.has(currentPuzzle.id),
        scanCount: nb?.scanCount ?? 0,
        totalScore: scoreRef.current,
        unlocked: unlockedIds,
        epoch,
        updateProgressFields: { tabSwitches: nextTabs },
      });
    }

    const activeLevelNum = extractMissionLevelNumber(currentPuzzle?.level, currentMissionLevel);
    const activeLimit = resolveTabSwitchLimitForLevel(
      tabSwitchLimitsRef.current,
      currentPuzzle?.level,
      currentMissionLevel
    );
    // Always ask the server to evaluate the configured limit. The client copy
    // can be stale when an admin changes limits while a team is playing.
    if (currentTeamTid) {
      const reachedLocalLimit = activeLimit > 0 && nextTabs >= activeLimit;
      void reportTeamTabSwitchBlock({
        tid: currentTeamTid,
        sessionId,
        tabSwitches: nextTabs,
        level: activeLevelNum,
        reason: 'TAB_SWITCH_LIMIT',
      }).then((result) => {
        if (result.blocked && !blockKickInFlightRef.current) {
          blockKickInFlightRef.current = true;
          const reason =
            tabSwitchLimitsRef.current.mode === 'level' && activeLevelNum >= 1 && activeLevelNum <= 3
              ? `Auto-blocked: Level ${activeLevelNum} tab-switch limit reached (${nextTabs}/${result.tabSwitchLimit}). Contact admin immediately to unblock.`
              : `Auto-blocked: tab-switch limit reached (${nextTabs}/${result.tabSwitchLimit}). Contact admin immediately to unblock.`;
          finishSignOutRef.current?.(reason, 'blocked', undefined, true);
          blockKickInFlightRef.current = false;
        } else if (!result.ok && reachedLocalLimit) {
          finishSignOutRef.current?.(
            'The tab-switch limit was reached, but the server could not confirm the block. Reconnect and contact an admin.',
            'blocked',
            undefined,
            true
          );
        }
      });
    }
  }, [
    teamKey,
    currentPuzzle,
    currentTeamTid,
    currentTeam,
    currentMissionLevel,
    currentLanguage,
    sessionId,
    hintsUsedSet,
    unlockedIds,
    epoch,
  ]);

  // Blocking Officer Jenny Penalty (ticks ONLY on active screen; resets + re-penalizes on repeat switch)
  const triggerJennyPenalty = useCallback(
    (onFinish?: () => void) => {
      const activeNow =
        !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());

      const penaltyDurationSeconds = Math.max(
        0,
        Math.floor(Number(currentPuzzle?.tabSwitchPenaltySeconds ?? 15))
      );

      if (penaltyDurationSeconds === 0) {
        recordTabSwitchPenalty();
        playSound('penalty');
        if (onFinish) onFinish();
        return;
      }

      penaltyRemainingMsRef.current = penaltyDurationSeconds * 1000;
      penaltyLastTickMsRef.current = null;
      setPenaltySeconds(penaltyDurationSeconds);
      setPenaltyTotalSeconds(penaltyDurationSeconds);
      setPenaltyRingIteration((n) => n + 1);
      setPenaltyScreenActive(activeNow);

      if (penaltyVisibleRef.current) {
        if (!penaltyOnFinishRef.current && onFinish) {
          penaltyOnFinishRef.current = onFinish;
        }
        setPenaltyResetCount((c) => c + 1);
        playSound('penalty');
        recordTabSwitchPenalty();
        showToast('Penalty reset! +1 tab', 'error');
        return;
      }

      penaltyVisibleRef.current = true;
      penaltyOnFinishRef.current = onFinish || null;
      setPenaltyResetCount(0);
      setPenaltyVisible(true);
      playSound('penalty');
      recordTabSwitchPenalty();
    },
    [currentPuzzle, recordTabSwitchPenalty, showToast]
  );

  // Active-screen-only countdown tick for Officer Jenny Penalty
  useEffect(() => {
    if (!penaltyVisible || !penaltyScreenActive) {
      penaltyLastTickMsRef.current = null;
      return;
    }

    penaltyLastTickMsRef.current = Date.now();
    const id = window.setInterval(() => {
      if (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())) {
        penaltyLastTickMsRef.current = null;
        setPenaltyScreenActive(false);
        return;
      }

      const now = Date.now();
      const last = penaltyLastTickMsRef.current ?? now;
      const delta = Math.max(0, now - last);
      penaltyLastTickMsRef.current = now;

      const nextMs = Math.max(0, penaltyRemainingMsRef.current - delta);
      penaltyRemainingMsRef.current = nextMs;
      const nextSec = Math.ceil(nextMs / 1000);
      setPenaltySeconds(nextSec);

      if (nextMs <= 0) {
        window.clearInterval(id);
        penaltyVisibleRef.current = false;
        penaltyLastTickMsRef.current = null;
        wasAwayRef.current = false;
        setPenaltyVisible(false);
        setPenaltyResetCount(0);
        playSound('penaltyComplete');
        const cb = penaltyOnFinishRef.current;
        penaltyOnFinishRef.current = null;
        if (cb) cb();
      }
    }, 200);

    return () => {
      window.clearInterval(id);
      penaltyLastTickMsRef.current = null;
    };
  }, [penaltyVisible, penaltyScreenActive]);

  // Complete Brock Hint Countdown -> Reveal Hint
  const completeHintCountdown = useCallback(() => {
    if (hintPenaltyIntervalRef.current !== null) {
      window.clearInterval(hintPenaltyIntervalRef.current);
      hintPenaltyIntervalRef.current = null;
    }
    hintPenaltyActiveRef.current = false;
    hintLastTickMsRef.current = null;
    setHintPenaltyOpen(false);
    setHintDisplayOpen(true);
    playSound('hintReveal');
    showToast('Hint unlocked!', 'success');

    if (currentPuzzle) {
      const pid = Number(currentPuzzle.id);
      const nextHints = Array.from(new Set([...hintsUsedIds, pid]));
      const firstUse = !hintsUsedIds.includes(pid);
      setHintsUsedIds(nextHints);
      if (teamKey) {
        const latestScore = scoreRef.current;
        saveHintUsedLocal(teamKey, pid);
        saveTeamScoreStateLocal(teamKey, {
          score: latestScore,
          solved: solvedIds,
          unlocked: unlockedIds,
          hintsUsed: nextHints,
        });
        if (firstUse) {
          notepadBumpLocal(teamKey, 'hint', currentPuzzle);
        }
        const nb = getPuzzleNotebook(teamKey)[String(pid)];
        void recordPuzzleEventToDb({
          tid: currentTeamTid,
          teamName: currentTeam,
          mission: currentMissionLevel,
          language: currentLanguage,
          sessionId,
          action: 'HINT_USED',
          status: 'ACTIVE',
          puzzleId: pid,
          linkid: currentPuzzle.linkid,
          level: currentPuzzle.level,
          wrongAttempts: nb?.wrongAttempts ?? 0,
          tabSwitches: nb?.tabSwitches ?? 0,
          hintUsed: true,
          scanCount: nb?.scanCount ?? 0,
          totalScore: latestScore,
          unlocked: unlockedIds,
          epoch,
          updateProgressFields: { hintsUsed: nextHints },
        });
      }
    }
  }, [
    currentPuzzle,
    hintsUsedIds,
    currentTeam,
    teamKey,
    solvedIds,
    unlockedIds,
    currentTeamTid,
    currentMissionLevel,
    currentLanguage,
    sessionId,
    epoch,
    showToast,
  ]);

  const startBrockCountdown = useCallback(
    (isReset = false) => {
      if (!currentPuzzle) return;
      const total =
        currentPuzzle.hintPenalty && currentPuzzle.hintPenalty > 0
          ? currentPuzzle.hintPenalty
          : HINT_SETTINGS.defaultPenalty;

      const activeNow =
        !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
      hintPenaltyActiveRef.current = true;
      hintRemainingMsRef.current = total * 1000;
      hintLastTickMsRef.current = activeNow ? Date.now() : null;
      let lastDisplayedSec = total;
      setHintPenaltySeconds(total);
      setHintPenaltyRingIteration((n) => n + 1);
      setHintPenaltyOpen(true);
      setHintFocusLost(isReset);
      setHintScreenActive(activeNow);

      if (hintPenaltyIntervalRef.current !== null) {
        window.clearInterval(hintPenaltyIntervalRef.current);
      }
      hintPenaltyIntervalRef.current = window.setInterval(() => {
        if (!hintPenaltyActiveRef.current) return;
        if (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())) {
          hintLastTickMsRef.current = null;
          setHintScreenActive(false);
          return;
        }
        setHintScreenActive(true);
        const now = Date.now();
        const last = hintLastTickMsRef.current ?? now;
        const delta = Math.max(0, now - last);
        hintLastTickMsRef.current = now;

        const nextMs = Math.max(0, hintRemainingMsRef.current - delta);
        hintRemainingMsRef.current = nextMs;
        const nextSec = Math.ceil(nextMs / 1000);
        if (nextSec !== lastDisplayedSec) {
          lastDisplayedSec = nextSec;
          setHintPenaltySeconds(nextSec);
        }
        if (nextMs <= 0) {
          completeHintCountdown();
        }
      }, 200);

      playSound(isReset ? 'penaltyReset' : 'hintStart');
    },
    [currentPuzzle, completeHintCountdown]
  );

  // Tab monitoring on Step 3 (triggers Officer Jenny penalty, re-penalizes on repeat switch, & coordinates Brock)
  useEffect(() => {
    if (currentStep !== 3 || !isLoggedIn) return;

    let blurTimer: number | null = null;

    const handleViolation = () => {
      if (penaltyVisibleRef.current) {
        triggerJennyPenalty();
        return;
      }

      if (hintPenaltyActiveRef.current) {
        if (hintMalpracticeRunningRef.current) return;
        hintMalpracticeRunningRef.current = true;
        pendingHintResumeRef.current = true;
        if (hintPenaltyIntervalRef.current !== null) {
          window.clearInterval(hintPenaltyIntervalRef.current);
          hintPenaltyIntervalRef.current = null;
        }
        triggerJennyPenalty(() => {
          hintMalpracticeRunningRef.current = false;
          if (pendingHintResumeRef.current && hintPenaltyActiveRef.current) {
            pendingHintResumeRef.current = false;
            startBrockCountdown(true);
          }
        });
      } else {
        triggerJennyPenalty(() => {
          window.requestAnimationFrame(() => {
            answerInputRef.current?.focus();
          });
        });
      }
    };

    const markReturned = () => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
      if (!document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus())) {
        wasAwayRef.current = false;
        setPenaltyScreenActive(true);
        setHintScreenActive(true);
      }
    };

    const handleLeave = () => {
      setPenaltyScreenActive(false);
      setHintScreenActive(false);
      if (wasAwayRef.current) return;
      wasAwayRef.current = true;
      handleViolation();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        handleLeave();
      } else {
        markReturned();
      }
    };

    const onBlur = () => {
      setPenaltyScreenActive(false);
      setHintScreenActive(false);
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        if (document.hidden || !document.hasFocus()) {
          handleLeave();
        } else {
          markReturned();
        }
      }, 350);
    };

    const onFocus = () => {
      markReturned();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [currentStep, isLoggedIn, startBrockCountdown, triggerJennyPenalty]);

  // Idle Notebook Watchdog (uses static gameplay policy timings from config.json)
  useEffect(() => {
    if (!isLoggedIn || !teamKey) return;
    const id = window.setInterval(() => {
      const nb = getPuzzleNotebook(teamKey);
      const now = Date.now();
      Object.values(nb).forEach((entry) => {
        if (!entry.dirty || entry.solvedAt) return;
        if (currentStep === 3 && currentPuzzle && Number(entry.puzzleId) === Number(currentPuzzle.id)) {
          return;
        }
        if (now - entry.lastActivityAt >= gameplayConfig.idleAbandonMs) {
          void recordPuzzleEventToDb({
            tid: currentTeamTid,
            teamName: currentTeam,
            mission: currentMissionLevel,
            language: currentLanguage,
            sessionId,
            action: 'PUZZLE_ABANDONED',
            status: 'ABANDONED',
            puzzleId: entry.puzzleId,
            linkid: entry.linkid,
            level: entry.level,
            wrongAttempts: entry.wrongAttempts,
            tabSwitches: entry.tabSwitches,
            hintUsed: entry.hintsUsed > 0,
            scanCount: entry.scanCount,
            totalScore: score,
            unlocked: unlockedIds,
            epoch,
          });
          deletePuzzleNotebookEntry(teamKey, entry.puzzleId);
        }
      });
    }, gameplayConfig.idleWatchdogMs);
    return () => window.clearInterval(id);
  }, [
    isLoggedIn,
    teamKey,
    currentStep,
    currentPuzzle,
    currentTeamTid,
    currentTeam,
    currentMissionLevel,
    currentLanguage,
    sessionId,
    score,
    unlockedIds,
    epoch,
    gameplayConfig.idleAbandonMs,
    gameplayConfig.idleWatchdogMs,
  ]);

  // Warn before unload only while actively serving a penalty
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (penaltyVisible || hintPenaltyOpen) {
        e.preventDefault();
        e.returnValue = 'You are currently serving a penalty. Are you sure you want to leave?';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [penaltyVisible, hintPenaltyOpen]);

  const unlockPendingRef = useRef(false);

  // Preload resolved attack FX chunk + decoded puzzle Pokémon sprite just before entering Step 3
  // Resolves in ~0ms when already warmed during startcode/Step 2; caps cold network wait at 1800ms.
  const preparePuzzleAttackAssets = useCallback(
    async (puzzle: Puzzle, missionOverride?: string): Promise<void> => {
      const fxElement = resolveMissionElement(
        missionOverride ?? currentMissionLevel,
        puzzle.pokemonId,
        puzzle.level,
        puzzle.attackId
      );
      await Promise.race([
        Promise.all([
          preloadElementChunk(fxElement, puzzle.pokemonId),
          puzzle.pokemonId
            ? preloadSingleImageAsync(getPokemonArtworkUrl(puzzle.pokemonId), 1800)
            : Promise.resolve(null),
        ]),
        new Promise<void>((resolve) => window.setTimeout(resolve, 450)),
      ]);
    },
    [currentMissionLevel]
  );

  // Warm the exact locked puzzle's attack animation while the player enters their start key
  useEffect(() => {
    if (currentStep !== 'startcode' || !urlLockedPuzzle) return;
    preloadPuzzleFocusAssets(urlLockedPuzzle, []);
    const fxElement = resolveMissionElement(
      currentMissionLevel,
      urlLockedPuzzle.pokemonId,
      urlLockedPuzzle.level,
      urlLockedPuzzle.attackId
    );
    void preloadElementChunk(fxElement, urlLockedPuzzle.pokemonId);
  }, [currentStep, urlLockedPuzzle, currentMissionLevel]);

  // On Step 2 (scanner), warm the next unlocked puzzles right away, then background-warm the remaining catalog attack chunks
  useEffect(() => {
    if (currentStep !== 2 || puzzleSummaries.length === 0) return;
    const immediate = puzzleSummaries
      .filter((s) => unlockedSet.has(Number(s.id)) && !solvedSet.has(Number(s.id)))
      .slice(0, 4);
    const immediateIds = new Set(immediate.map((s) => Number(s.id)));
    const rest = puzzleSummaries.filter((s) => !immediateIds.has(Number(s.id)));

    if (immediate.length > 0) {
      preloadPuzzleFocusAssets(null, immediate);
    }

    const targets = [...immediate, ...rest].map((target) => ({
      element: resolveMissionElement(
        currentMissionLevel,
        target.pokemonId,
        target.level,
        target.attackId
      ),
      pokemonId: target.pokemonId,
    }));

    // Warm immediate next targets right away, then batch-warm the rest during idle frames
    immediate.forEach((target) => {
      const fx = resolveMissionElement(
        currentMissionLevel,
        target.pokemonId,
        target.level,
        target.attackId
      );
      void preloadElementChunk(fx, target.pokemonId);
    });

    const cancelBatch = preloadCatalogAttackChunks(targets, 3);
    return () => cancelBatch();
  }, [currentStep, puzzleSummaries, unlockedSet, solvedSet, currentMissionLevel]);

  // Activate a puzzle and preload active immediately, deferring next targets to idle time
  const activatePuzzle = useCallback(
    (
      puzzle: Puzzle,
      missionOverride?: string,
      opts?: {
        isRestore?: boolean;
        tidOverride?: string;
        teamNameOverride?: string;
        languageOverride?: LanguageCode;
        sessionIdOverride?: string;
        epochOverride?: number;
        scoreOverride?: number;
        solvedOverride?: number[];
        unlockedOverride?: number[];
        hintsUsedOverride?: number[];
        restoredRepeatAnchor?: { puzzleId: number; amount: number; anchorId: string } | null;
      }
    ) => {
      setCurrentPuzzle(puzzle);
      setPuzzleStartMs(Date.now());
      setAnswerValue('');
      setLastSolveExit(false);
      setLastSolveRepeat(false);
      setLastSolveRepeatPenaltyPoints(0);
      setLastMapRewardEvent(null);
      setNewlyUnlockedMapIndices([]);
      answerLockedRef.current = false;
      repeatEntryDeductedRef.current = null;

      const nextTargets = (puzzle.nextPuzzleId || [])
        .map((nid) => puzzleSummaries.find((s) => Number(s.id) === Number(nid)))
        .filter((s): s is PuzzleSummary => Boolean(s));
      preloadPuzzleFocusAssets(puzzle, nextTargets);

      // Ensure active attack chunk & sprite are warm immediately (cached -> 0ms no-op)
      const missionForPreload = missionOverride ?? currentMissionLevel;
      const activeFx = resolveMissionElement(
        missionForPreload,
        puzzle.pokemonId,
        puzzle.level,
        puzzle.attackId
      );
      void preloadElementChunk(activeFx, puzzle.pokemonId);

      // Warm downstream target attack chunks quickly during idle time
      const upcoming = nextTargets.slice(0, 3);
      if (upcoming.length > 0) {
        const warmNext = () => {
          upcoming.forEach((nextTarget) => {
            const nextFx = resolveMissionElement(
              missionForPreload,
              nextTarget.pokemonId,
              nextTarget.level,
              nextTarget.attackId
            );
            void preloadElementChunk(nextFx, nextTarget.pokemonId);
          });
        };
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(warmNext, { timeout: 450 });
        } else {
          window.setTimeout(warmNext, 200);
        }
      }

      const activeTid = String(opts?.tidOverride ?? currentTeamTid ?? '')
        .trim()
        .toUpperCase();
      const activeTeamName = opts?.teamNameOverride ?? currentTeam;
      const activeKey = activeTid;
      const effSolved = opts?.solvedOverride ?? solvedIds;
      const effUnlocked = opts?.unlockedOverride ?? unlockedIds;
      const effHintsUsed = opts?.hintsUsedOverride ?? hintsUsedIds;
      const effScore = opts?.scoreOverride ?? scoreRef.current;
      const effLanguage = opts?.languageOverride ?? currentLanguage;
      const effSessionId = opts?.sessionIdOverride ?? sessionId;
      const effEpoch = opts?.epochOverride ?? epoch;

      const pid = Number(puzzle.id);
      const isAlreadySolved = effSolved.some((s) => Number(s) === pid);
      const repeatPenalty = Math.round(Math.max(0, Number(puzzle.points || 0)) * 100) / 100;

      if (isAlreadySolved && repeatPenalty > 0) {
        if (opts?.isRestore) {
          // Restoring an already-active repeat puzzle session: preserve verified anchor only
          repeatEntryDeductedRef.current =
            opts.restoredRepeatAnchor?.puzzleId === pid && opts.restoredRepeatAnchor.anchorId
              ? opts.restoredRepeatAnchor
              : null;
        } else {
          // Entering an already-solved puzzle immediately counts & deducts as Repeat Solve (-1x)
          const lvlTag = Number(puzzle.level) === 2 ? 'L2' : Number(puzzle.level) === 3 ? 'L3' : 'L1';
          const anchorId = `${lvlTag}_${activeTid}_P${pid}_rep_${Date.now()}`;
          const entryNewScore = Math.round((effScore - repeatPenalty) * 100) / 100;
          repeatEntryDeductedRef.current = { puzzleId: pid, amount: repeatPenalty, anchorId };
          scoreRef.current = entryNewScore;
          setScore(entryNewScore);
          if (activeKey) {
            saveTeamScoreStateLocal(activeKey, {
              score: entryNewScore,
              solved: effSolved,
              unlocked: effUnlocked,
              hintsUsed: effHintsUsed,
            });
          }
          if (activeTid) {
            void recordPuzzleEventToDb({
              tid: activeTid,
              teamName: activeTeamName,
              mission: missionForPreload,
              language: effLanguage,
              sessionId: effSessionId,
              action: 'REPEAT_ENTRY',
              status: 'REPEAT_SOLVE',
              puzzleId: pid,
              linkid: puzzle.linkid,
              level: puzzle.level,
              pointsLost: repeatPenalty,
              totalScore: entryNewScore,
              unlocked: effUnlocked,
              hintsUsedList: effHintsUsed,
              epoch: effEpoch,
              logId: anchorId,
              updateProgressFields: {
                score: entryNewScore,
                currentPuzzle: pid,
              },
            });
          }
        }
      }

      const alreadyUpdatedCurrentPuzzle = Boolean(isAlreadySolved && repeatPenalty > 0 && !opts?.isRestore && activeTid);
      if (activeKey) {
        notepadStartLocal(activeKey, puzzle);
        if (!alreadyUpdatedCurrentPuzzle) {
          void updateTeamCurrentPuzzleInDb(activeKey, puzzle.id);
        }
      }

      window.requestAnimationFrame(() => {
        answerInputRef.current?.focus();
      });
    },
    [
      puzzleSummaries,
      currentTeamTid,
      currentTeam,
      currentMissionLevel,
      currentLanguage,
      sessionId,
      epoch,
      solvedIds,
      unlockedIds,
      hintsUsedIds,
    ]
  );

  // Step 1: Simple Team Login (email + bcrypt security key verified server-side)
  const performRegistrationLogin = async () => {
    if (isRegSubmittingRef.current) return;
    const emailInput = normalizeEmail(formEmail);
    const secKey = formSecurityKey.trim();

    if (!formMissionLevel || !formLanguage) {
      setRegFeedback({
        message: 'Game options are unavailable. Refresh and try again.',
        type: 'error',
      });
      return;
    }

    if (!emailInput || !secKey) {
      setRegFeedback({
        message: 'Email ID and security key are required!',
        type: 'error',
      });
      if (regShakeTimerRef.current !== null) window.clearTimeout(regShakeTimerRef.current);
      setRegShakeField(!emailInput ? 'email' : 'teamSecurityKey');
      regShakeTimerRef.current = window.setTimeout(() => {
        regShakeTimerRef.current = null;
        setRegShakeField(null);
      }, 500);
      playSound('error');
      return;
    }

    if (!isValidEmail(emailInput)) {
      setRegFeedback({
        message: 'Please enter a valid Email ID.',
        type: 'error',
      });
      if (regShakeTimerRef.current !== null) window.clearTimeout(regShakeTimerRef.current);
      setRegShakeField('email');
      regShakeTimerRef.current = window.setTimeout(() => {
        regShakeTimerRef.current = null;
        setRegShakeField(null);
      }, 500);
      playSound('error');
      return;
    }

    setRegFeedback(null);
    isRegSubmittingRef.current = true;
    setIsRegSubmitting(true);
    const loginToken = ++loginSyncTokenRef.current;
    startSyncBar(0.22);

    try {
      const clientDeviceId = getOrCreateDeviceId();
      const loginSessionId = currentTeamTidRef.current ? sessionId : generateSessionId();
      const auth = await authenticateTeamCredentials(
        emailInput,
        secKey,
        loginSessionId,
        clientDeviceId
      );
      if (loginToken !== loginSyncTokenRef.current) return;
      if (!auth.ok || !auth.team) {
        resetSyncBar();
        const isMultiDeviceBlocked = auth.reason === 'MULTI_DEVICE_BLOCKED';
        const isBlocked = auth.reason === 'BLOCKED';
        const isInvalidKey = auth.reason === 'INVALID_KEY';
        const isKeyNotSet = auth.reason === 'KEY_NOT_SET';
        const isRateLimited = auth.reason === 'RATE_LIMITED';
        const isAuthUnavailable = auth.reason === 'UNAVAILABLE';
        const isSchemaError = auth.reason === 'SCHEMA_ERROR';
        const isNotConfigured = auth.reason === 'NOT_CONFIGURED';
        const isOfflineError = auth.reason === 'OFFLINE';
        const isSystemIssue =
          isMultiDeviceBlocked ||
          isBlocked ||
          isKeyNotSet ||
          isAuthUnavailable ||
          isRateLimited ||
          isSchemaError ||
          isNotConfigured ||
          isOfflineError;

        const message = isMultiDeviceBlocked
          ? auth.errorMessage ||
            'Multi-device login blocked: this team is already signed in on another device or browser. Use the same browser/Home Screen app you signed in with, or ask an admin to clear the device lock.'
          : isBlocked
            ? auth.errorMessage || 'Your team is blocked. Contact admin immediately to unblock.'
            : isRateLimited
              ? `Too many login attempts. Please wait ${auth.retryAfterSeconds || 5}s and try again.`
              : isOfflineError
                ? auth.errorMessage || 'You are offline. Connect to the internet to sign in on this device.'
                : isNotConfigured
                  ? auth.errorMessage || 'Sign-in server is not configured. Check Supabase settings.'
                  : isSchemaError
                    ? auth.errorMessage || 'Database sign-in setup needs an update. Re-run supabase/schema.sql.'
                    : isKeyNotSet
                      ? 'Team security key is not initialized in Supabase yet. Contact admin to set your key.'
                      : isAuthUnavailable
                        ? 'Sign-in server is busy right now. Please tap START GO again.'
                        : isInvalidKey
                          ? 'Invalid email ID or security key!'
                          : 'Email ID not registered. Check your email and try again.';

        setRegFeedback({
          message,
          type: 'error',
        });
        if (regShakeTimerRef.current !== null) window.clearTimeout(regShakeTimerRef.current);
        setRegShakeField(
          isSystemIssue ? null : isInvalidKey ? 'teamSecurityKey' : 'email'
        );
        regShakeTimerRef.current = window.setTimeout(() => {
          regShakeTimerRef.current = null;
          setRegShakeField(null);
        }, 500);
        playSound('error');
        return;
      }

      const resolvedTid = String(auth.team.tid || '').trim().toUpperCase();
      const authServerEpoch = Math.max(epoch, Number(auth.team.epoch || 0) || 1);
      const epochAdvancedAtAuth = authServerEpoch > epoch;
      if (epochAdvancedAtAuth) {
        resetSessionStateForEpoch(authServerEpoch);
      }
      syncServerClockOffset(auth.team.serverNowMs);
      let serverZeroedTabSwitches = false;
      if (auth.team.globalTimer) {
        setGlobalTimerConfig(auth.team.globalTimer);
      }
      if (auth.team.mapConfig) {
        setMapConfig(auth.team.mapConfig);
      }
      if (auth.team.tabSwitchLimits) {
        setTabSwitchLimits(auth.team.tabSwitchLimits);
        if (auth.team.tabSwitches === 0) {
          serverZeroedTabSwitches = true;
          tabSwitchCountRef.current = 0;
          setTabSwitchCount(0);
        }
      } else if (isBrowserOnline() && resolvedTid) {
        const blockCheck = await fetchTeamBlockStatus(
          resolvedTid,
          String(auth.team.sessionId || '').trim() || loginSessionId
        );
        if (loginToken !== loginSyncTokenRef.current) return;
        syncServerClockOffset(blockCheck.serverNowMs);
        setTabSwitchLimits(blockCheck.tabSwitchLimits);
        setGlobalTimerConfig(blockCheck.globalTimer);
        setMapConfig(blockCheck.mapConfig);
        if (blockCheck.isBlocked) {
          resetSyncBar();
          clearActiveTeamSession(resolvedTid);
          setRegFeedback({
            message:
              blockCheck.blockedReason ||
              'Your team is blocked. Contact admin immediately to unblock.',
            type: 'error',
          });
          playSound('error');
          return;
        }
        if (blockCheck.fromServer && blockCheck.tabSwitches === 0) {
          serverZeroedTabSwitches = true;
          tabSwitchCountRef.current = 0;
          setTabSwitchCount(0);
        }
      }
      const resolvedTeamName = String(auth.team.team || '').trim() || resolvedTid;
      const resolvedSessionId =
        String(auth.team.sessionId || '').trim() || loginSessionId;
      const resolvedSessionToken =
        String(auth.team.sessionToken || '').trim();
      setSessionId(resolvedSessionId);
      if (resolvedTid && resolvedSessionToken) {
        setActiveTeamSession(resolvedTid, resolvedSessionToken, resolvedSessionId);
      }
      const prevRemembered = getRememberedTeamInfo();
      const prevTid = String(prevRemembered?.tid || getSavedGameState().currentTeamTid || '')
        .trim()
        .toUpperCase();
      const isDifferentTeam = !prevTid || prevTid !== resolvedTid;

      let nextSessionId = resolvedSessionId;
      if (isDifferentTeam) {
        if (!nextSessionId) nextSessionId = generateSessionId();
        setSessionId(nextSessionId);
        clearGameStateLocal();
      }

      advanceSyncBar(0.52);

      let settledTasks = 0;
      const bumpLoginTask = () => {
        if (loginToken !== loginSyncTokenRef.current) return;
        settledTasks += 1;
        if (settledTasks === 1) {
          advanceSyncBar(0.8);
        }
      };

      const applyTeamSession = (
        targetEpoch: number,
        progress: {
          score: number;
          solved: number[];
          unlocked: number[];
          hintsUsed: number[];
          tabSwitches: number;
          collectedMapPuzzles?: number[];
          unlockedMapParts?: number[];
          mapCompleted?: boolean;
        }
      ) => {
        try {
          localStorage.removeItem(STORAGE_KEYS.signedOutLock);
        } catch {
          // ignore storage errors
        }
        setEpoch(targetEpoch);
        setCurrentTeam(resolvedTeamName);
        setCurrentTeamTid(resolvedTid);
        setCurrentMissionLevel(formMissionLevel);
        setCurrentLanguage(formLanguage);
        setScore(progress.score);
        setSolvedIds(progress.solved);
        setUnlockedIds(progress.unlocked);
        setHintsUsedIds(progress.hintsUsed);
        setTabSwitchCount(progress.tabSwitches);
        setCollectedMapPuzzles(progress.collectedMapPuzzles || []);
        setUnlockedMapParts(progress.unlockedMapParts || []);
        setMapCompleted(Boolean(progress.mapCompleted));
      };

      const hasCachedCatalogLocally = !epochAdvancedAtAuth && puzzleSummariesRef.current.length > 0;

      const regPromise = submitAndSyncRegistration({
        tid: resolvedTid,
        teamName: resolvedTeamName,
        email: emailInput,
        mission: formMissionLevel,
        language: formLanguage,
        sessionId: nextSessionId,
        sessionToken: resolvedSessionToken,
        puzzles: epochAdvancedAtAuth ? [] : puzzleSummariesRef.current,
        epoch: authServerEpoch,
      }).finally(bumpLoginTask);

      const catalogPromise = retrieveAndCacheStarterPackOnLogin({
        tid: resolvedTid,
        sessionId: nextSessionId,
        epoch: authServerEpoch,
        forceRefresh: epochAdvancedAtAuth,
      })
        .catch(() => null)
        .finally(bumpLoginTask);

      // If starter catalog summaries already exist in local cache, don't stall login waiting on remote starter-pack check
      const regResult = await regPromise;
      const shouldFallbackBasicRestore =
        isBrowserOnline() &&
        Boolean(resolvedSessionToken) &&
        auth.team.hasProgress !== false &&
        (!regResult.synced ||
          (auth.team.hasProgress === true &&
            regResult.teamProgress.solved.length === 0 &&
            Number(regResult.teamProgress.score || 0) === 0 &&
            (regResult.teamProgress.stateVersion || 1) <= 1));
      const basicRestoreResult = shouldFallbackBasicRestore
        ? await Promise.race([
            restoreTeamBasicStateViaApi({
              tid: resolvedTid,
              sessionId: nextSessionId,
              sessionToken: resolvedSessionToken,
              epoch: authServerEpoch,
            }).catch(() => null),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1200)),
          ])
        : null;
      const catalogResult = hasCachedCatalogLocally
        ? await Promise.race([
            catalogPromise,
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 220)),
          ])
        : await catalogPromise;

      if (hasCachedCatalogLocally && !catalogResult) {
        void catalogPromise.then((lateCatalog) => {
          if (loginToken !== loginSyncTokenRef.current || !lateCatalog) return;
          if (lateCatalog.epoch > Math.max(authServerEpoch, regResult.epoch)) {
            resetSessionStateForEpoch(lateCatalog.epoch, {
              summaries: lateCatalog.summaries,
              clearIdentity: true,
            });
            setRegFeedback({
              message: 'New game started! Sign in again to continue.',
              type: 'info',
            });
            showToast('New game started!', 'info');
            return;
          }
          if (lateCatalog.summaries.length > 0) {
            setPuzzleSummaries(lateCatalog.summaries);
            catalogVersionRef.current = lateCatalog.catalogVersion;
            if (lateCatalog.source !== 'indexeddb') {
              preloadGameAssets(config);
            }
          }
        });
      }

      if (loginToken !== loginSyncTokenRef.current) return;

      // Trigger brief completion sweep cleanly without blocking Step 2 entry
      completeSyncBar();

      const effectiveEpoch = Math.max(
        regResult.epoch,
        catalogResult?.epoch || regResult.epoch,
        basicRestoreResult?.ok ? basicRestoreResult.epoch : regResult.epoch
      );
      const epochBumpedMidLogin = Boolean(
        (catalogResult && catalogResult.epoch > regResult.epoch) ||
          (basicRestoreResult?.ok && basicRestoreResult.epoch > regResult.epoch)
      );
      if (epochBumpedMidLogin) {
        resetSessionStateForEpoch(effectiveEpoch, {
          summaries: catalogResult?.summaries,
          clearIdentity: true,
        });
        if (catalogResult?.summaries?.length) {
          setPuzzleSummaries(catalogResult.summaries);
          catalogVersionRef.current = catalogResult.catalogVersion;
        }
        setRegFeedback({
          message: 'New game started! Sign in again to continue.',
          type: 'info',
        });
        showToast('New game started!', 'info');
        return;
      }

      let activeSummaries = catalogResult?.summaries || puzzleSummariesRef.current;
      if (catalogResult) {
        setPuzzleSummaries(catalogResult.summaries);
        catalogVersionRef.current = catalogResult.catalogVersion;
        if (catalogResult.source !== 'indexeddb') {
          preloadGameAssets(config);
        }
      }

      const apiResume =
        !epochBumpedMidLogin &&
        basicRestoreResult?.ok &&
        basicRestoreResult.found &&
        basicRestoreResult.resume &&
        basicRestoreResult.epoch === effectiveEpoch
          ? basicRestoreResult.resume
          : null;

      syncServerClockOffset(apiResume?.serverNowMs ?? regResult.serverNowMs);

      const loginTimerCfg = auth.team.globalTimer ?? readLocalGlobalTimerConfig();
      const resolvedLoginTimerSession = Math.max(
        0,
        Math.floor(
          Number(
            loginTimerCfg.session ??
              auth.team.timerSession ??
              regResult.teamProgress.timerSession ??
              regResult.teamProgress.gameplayState?.globalTimerSession ??
              apiResume?.globalTimerSession ??
              0
          ) || 0
        )
      );
      const localSavedSessionBeforeLogin = Math.max(
        0,
        Math.floor(Number(globalTimerSessionRef.current || 0))
      );
      const serverResetOnLogin =
        resolvedLoginTimerSession >= 2 && resolvedLoginTimerSession > localSavedSessionBeforeLogin;
      globalTimerSessionRef.current = resolvedLoginTimerSession;
      setGlobalTimerSession(resolvedLoginTimerSession);
      if (epochBumpedMidLogin || serverResetOnLogin) {
        clearLocalTeamTimerState(resolvedTid, effectiveEpoch, resolvedLoginTimerSession);
        timerStartConfirmedKeyRef.current = '';
        pendingOfflineTimerStartRef.current = false;
      }

      const remoteLoginStartCandidates = [
        auth.team.timerStartedAt ?? null,
        regResult.teamProgress.timerStartedAt ?? null,
        apiResume?.globalTimerStartedAt ?? null,
      ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const latestRemoteLoginStart =
        remoteLoginStartCandidates.length > 0 ? Math.max(...remoteLoginStartCandidates) : null;
      const loginServerReanchored = Boolean(
        latestRemoteLoginStart !== null &&
          loginTimerCfg.updatedAtMs &&
          latestRemoteLoginStart >= loginTimerCfg.updatedAtMs - 10_000
      );
      const loginTimerStartCandidates = epochBumpedMidLogin
        ? []
        : serverResetOnLogin || loginServerReanchored
          ? remoteLoginStartCandidates
          : [
              readLocalTeamTimerStart(
                resolvedTid,
                effectiveEpoch,
                resolvedLoginTimerSession || undefined
              ),
              ...remoteLoginStartCandidates,
              Number(regResult.teamProgress.gameplayState?.globalTimerStartedAt ?? 0),
            ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const resolvedLoginTimerStart =
        loginTimerStartCandidates.length > 0
          ? Math.floor(Math.min(...loginTimerStartCandidates))
          : null;
      if (resolvedLoginTimerStart !== null) {
        writeLocalTeamTimerStart(
          resolvedTid,
          effectiveEpoch,
          resolvedLoginTimerStart,
          resolvedLoginTimerSession || undefined,
          serverResetOnLogin || loginServerReanchored
        );
      } else if (resolvedLoginTimerSession >= 2) {
        clearLocalTeamTimerState(resolvedTid, effectiveEpoch, resolvedLoginTimerSession);
      }
      if (
        !epochBumpedMidLogin &&
        (auth.team.timerStartedAt || regResult.teamProgress.timerStartedAt || apiResume?.globalTimerStartedAt)
      ) {
        timerStartConfirmedKeyRef.current = `${resolvedTid}:${effectiveEpoch}:${resolvedLoginTimerSession}`;
      }
      const resolvedLoginTimerOffset = epochBumpedMidLogin
        ? 0
        : (apiResume?.teamTimerOffsetSeconds ??
          regResult.teamProgress.timerOffsetSeconds ??
          auth.team.timerOffsetSeconds ??
          (serverResetOnLogin ? 0 : readLocalTeamTimerOffset(resolvedTid, effectiveEpoch)));
      writeLocalTeamTimerOffset(resolvedTid, effectiveEpoch, resolvedLoginTimerOffset);
      teamTimerOffsetSecondsRef.current = resolvedLoginTimerOffset;
      setTeamTimerOffsetSeconds(resolvedLoginTimerOffset);
      globalTimerStartedAtRef.current = resolvedLoginTimerStart;
      setGlobalTimerStartedAt(resolvedLoginTimerStart);
      const loginTimerUnclampedRem = computeGlobalTimerUnclampedRemainingMs(
        loginTimerCfg,
        resolvedLoginTimerStart,
        Date.now() + serverClockOffsetMsRef.current,
        resolvedLoginTimerOffset
      );
      const isLoginTimerExpired = Boolean(
        loginTimerCfg.enabled &&
          resolvedLoginTimerStart !== null &&
          loginTimerUnclampedRem !== null &&
          loginTimerUnclampedRem <= 0
      );
      const isLoginTimerRestrictedImmediately = Boolean(
        loginTimerCfg.enabled &&
          resolvedLoginTimerStart !== null &&
          loginTimerUnclampedRem !== null &&
          loginTimerUnclampedRem <= -GLOBAL_TIMER_EXPIRY_GRACE_MS
      );
      isGlobalTimerRestrictedRef.current = isLoginTimerRestrictedImmediately;
      setIsGlobalTimerRestricted(isLoginTimerRestrictedImmediately);

      const mergedSolvedOnLogin = apiResume
        ? Array.from(new Set([...regResult.teamProgress.solved, ...apiResume.solved])).sort(
            (a, b) => a - b
          )
        : regResult.teamProgress.solved;

      const mergedHintsOnLogin = apiResume
        ? Array.from(new Set([...regResult.teamProgress.hintsUsed, ...apiResume.hintsUsed])).sort(
            (a, b) => a - b
          )
        : regResult.teamProgress.hintsUsed;

      const mergedUnlockedOnLogin = Array.from(
        new Set([
          ...regResult.teamProgress.unlocked,
          ...(apiResume?.unlocked || []),
          ...(apiResume?.queue || []),
          ...computeLocalUnlocked(activeSummaries, mergedSolvedOnLogin),
          ...mergedSolvedOnLogin,
        ])
      ).sort((a, b) => a - b);

      const mergedMapPuzzlesOnLogin = Array.from(
        new Set([
          ...normalizeCollectedPuzzleIds(regResult.teamProgress.gameplayState?.collectedMapPuzzles),
          ...normalizeCollectedPuzzleIds(apiResume?.collectedMapPuzzles),
        ])
      ).sort((a, b) => a - b);
      const mergedUnlockedMapPartsOnLogin = normalizeUnlockedMapParts(
        [
          ...(regResult.teamProgress.gameplayState?.unlockedMapParts || []),
          ...(apiResume?.unlockedMapParts || []),
        ],
        MAX_MAP_FRAGMENTS
      );
      const mergedMapCompletedOnLogin = Boolean(
        regResult.teamProgress.gameplayState?.mapCompleted || apiResume?.mapCompleted
      );

      const resolvedProgress: Partial<TeamProgressDoc> & {
        score: number;
        solved: number[];
        unlocked: number[];
        hintsUsed: number[];
        tabSwitches: number;
        collectedMapPuzzles: number[];
        unlockedMapParts: number[];
        mapCompleted: boolean;
      } = epochBumpedMidLogin
        ? {
            score: 0,
            solved: [] as number[],
            unlocked: computeLocalUnlocked(activeSummaries, []),
            hintsUsed: [] as number[],
            tabSwitches: 0,
            collectedMapPuzzles: [] as number[],
            unlockedMapParts: [] as number[],
            mapCompleted: false,
            currentPuzzle: 0,
            currentStep: undefined,
            starterRootId: 0,
            starterKeyDigest: '',
            gameplayState: undefined,
          }
        : {
            ...regResult.teamProgress,
            score:
              apiResume &&
              ((apiResume.stateVersion || 0) > (regResult.teamProgress.stateVersion || 0) ||
                (regResult.teamProgress.solved.length === 0 && apiResume.solved.length > 0))
                ? apiResume.score
                : regResult.teamProgress.score,
            solved: mergedSolvedOnLogin,
            unlocked: mergedUnlockedOnLogin,
            hintsUsed: mergedHintsOnLogin,
            collectedMapPuzzles: mergedMapPuzzlesOnLogin,
            unlockedMapParts: mergedUnlockedMapPartsOnLogin,
            mapCompleted: mergedMapCompletedOnLogin,
            tabSwitches: serverZeroedTabSwitches
              ? 0
              : Math.max(
                  regResult.teamProgress.tabSwitches,
                  apiResume?.penalty?.tabSwitches || 0,
                  apiResume?.tabSwitches || 0
                ),
            totalSolveSeconds: Math.max(
              regResult.teamProgress.totalSolveSeconds || 0,
              apiResume?.totalSolveSeconds || 0
            ),
            stateVersion: Math.max(
              regResult.teamProgress.stateVersion || 1,
              apiResume?.stateVersion || 1
            ),
            currentPuzzle:
              regResult.teamProgress.currentPuzzle ||
              apiResume?.currentPuzzle ||
              apiResume?.queue?.[0] ||
              0,
            starterRootId:
              regResult.teamProgress.starterRootId || apiResume?.starterRootId || 0,
            starterKeyDigest:
              regResult.teamProgress.starterKeyDigest || apiResume?.starterKeyDigest || '',
            gameplayState:
              apiResume?.penalty?.activePenalty ||
              apiResume?.penalty?.lastSolveRepeatPenaltyPoints ||
              resolvedLoginTimerStart !== null ||
              mergedMapPuzzlesOnLogin.length > 0 ||
              mergedUnlockedMapPartsOnLogin.length > 0 ||
              mergedMapCompletedOnLogin
                ? {
                    ...(regResult.teamProgress.gameplayState || {}),
                    penalty:
                      regResult.teamProgress.gameplayState?.penalty ||
                      apiResume?.penalty?.activePenalty ||
                      null,
                    lastSolveRepeatPenaltyPoints: Math.max(
                      regResult.teamProgress.gameplayState?.lastSolveRepeatPenaltyPoints || 0,
                      apiResume?.penalty?.lastSolveRepeatPenaltyPoints || 0
                    ),
                    collectedMapPuzzles: mergedMapPuzzlesOnLogin,
                    unlockedMapParts: mergedUnlockedMapPartsOnLogin,
                    mapCompleted: mergedMapCompletedOnLogin,
                    ...(resolvedLoginTimerStart !== null
                      ? { globalTimerStartedAt: resolvedLoginTimerStart }
                      : {}),
                  }
                : regResult.teamProgress.gameplayState,
          };

      applyTeamSession(effectiveEpoch, resolvedProgress);
      if (resolvedProgress.starterRootId && resolvedProgress.starterRootId > 0) {
        starterRootIdRef.current = resolvedProgress.starterRootId;
      }
      if (resolvedProgress.starterKeyDigest) {
        starterKeyDigestRef.current = resolvedProgress.starterKeyDigest;
      }

      saveRememberedTeamInfo({
        email: emailInput,
        teamName: resolvedTeamName,
        tid: resolvedTid,
        mission: formMissionLevel,
        language: formLanguage,
      });
      saveTeamScoreStateLocal(resolvedTid, {
        score: resolvedProgress.score,
        solved: resolvedProgress.solved,
        unlocked: resolvedProgress.unlocked,
        hintsUsed: resolvedProgress.hintsUsed,
      });

      const deepLinkPending = pendingDeepLinkRef.current;
      const hasDeepLinkToResolve = Boolean(
        deepLinkPending && (deepLinkPending.linkId || deepLinkPending.memeId || deepLinkPending.rawSlug)
      );

      if (
        !epochBumpedMidLogin &&
        starterRootIdRef.current > 0 &&
        starterKeyDigestRef.current &&
        isBrowserOnline()
      ) {
        const linkedPoolPromise = preloadLinkedPuzzlePool({
          rootPuzzleId: starterRootIdRef.current,
          startCodeDigest: starterKeyDigestRef.current,
          tid: resolvedTid,
          sessionId: nextSessionId,
          epoch: effectiveEpoch,
          catalogVersion: catalogResult?.catalogVersion ?? catalogVersionRef.current,
        })
          .then((poolRes) => {
            if (loginToken !== loginSyncTokenRef.current) return null;
            if (poolRes && poolRes.summaries.length > 0) {
              activeSummaries = poolRes.summaries;
              setPuzzleSummaries(poolRes.summaries);
              catalogVersionRef.current = poolRes.catalogVersion;
            }
            return poolRes;
          })
          .catch(() => null);

        if (hasDeepLinkToResolve) {
          await Promise.race([
            linkedPoolPromise,
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
          ]);
          if (loginToken !== loginSyncTokenRef.current) return;
        }
      }

      if (
        !epochBumpedMidLogin &&
        (resolvedProgress.solved.length > 0 || resolvedProgress.unlocked.length > 0)
      ) {
        const trackHydratePromise = hydrateMissingTrackPoolsForScan({
          epoch: effectiveEpoch,
          tid: resolvedTid,
          sessionId: nextSessionId,
          catalogVersion: catalogResult?.catalogVersion ?? catalogVersionRef.current,
          solvedIds: resolvedProgress.solved,
          unlockedIds: resolvedProgress.unlocked,
        })
          .then((hydrated) => {
            if (loginToken !== loginSyncTokenRef.current) return hydrated;
            if (hydrated.length > 0) {
              activeSummaries = hydrated;
              setPuzzleSummaries(hydrated);
              const recomputedUnlocked = Array.from(
                new Set([
                  ...resolvedProgress.unlocked,
                  ...computeLocalUnlocked(activeSummaries, resolvedProgress.solved),
                  ...resolvedProgress.solved,
                ])
              ).sort((a, b) => a - b);
              resolvedProgress.unlocked = recomputedUnlocked;
              setUnlockedIds(recomputedUnlocked);
              saveTeamScoreStateLocal(resolvedTid, {
                score: resolvedProgress.score,
                solved: resolvedProgress.solved,
                unlocked: recomputedUnlocked,
                hintsUsed: resolvedProgress.hintsUsed,
              });
            }
            return hydrated;
          })
          .catch(() => [] as PuzzleSummary[]);

        // Only block Step 2 entry if there is an immediate URL deep-link puzzle to resolve
        if (hasDeepLinkToResolve) {
          await Promise.race([
            trackHydratePromise,
            new Promise<PuzzleSummary[]>((resolve) => window.setTimeout(() => resolve([]), 1500)),
          ]);
          if (loginToken !== loginSyncTokenRef.current) return;
        }
      }

      cleanupHintSystem();
      clearPenalty();
      playSound('powerUp');

      try {
        localStorage.removeItem(STORAGE_KEYS.signedOutResume);
      } catch {
        // ignore storage errors
      }

      const deepLink = pendingDeepLinkRef.current;
      if (deepLink && (deepLink.linkId || deepLink.memeId || deepLink.rawSlug)) {
        try {
          const targetMemeCode = deepLink.memeId || deepLink.rawSlug;
          if (deepLink.memeId && targetMemeCode) {
            const deepMeme = await getCachedMemeById(effectiveEpoch, targetMemeCode);
            if (deepMeme) {
              pendingDeepLinkRef.current = null;
              clearDeepLinkFromLocation();
              setActiveMeme(deepMeme);
              setCurrentStep(2);
              return;
            }
          }

          const targetCode = deepLink.linkId || deepLink.rawSlug;
          const deepPuzzle = targetCode
            ? await getCachedPuzzleByLinkId(effectiveEpoch, targetCode)
            : null;
          pendingDeepLinkRef.current = null;
          clearDeepLinkFromLocation();

          if (deepPuzzle) {
            if (isLoginTimerExpired) {
              showToast('Time is over', 'error');
              playSound('error');
              setCurrentStep(2);
              return;
            }
            const solvedS = new Set<number>(resolvedProgress.solved.map(Number));
            const unlockedS = new Set<number>([
              ...resolvedProgress.unlocked.map(Number),
              ...computeLocalUnlocked(activeSummaries, resolvedProgress.solved),
            ]);
            if (isPuzzleAllowed(deepPuzzle, solvedS, unlockedS, activeSummaries)) {
              const isRepeatDeepLink = solvedS.has(Number(deepPuzzle.id));
              if (isRepeatDeepLink) {
                await Promise.race([
                  Promise.all([
                    loadStep4Success(),
                    deepPuzzle.pokemonId
                      ? preloadSingleImageAsync(getPokemonArtworkUrl(deepPuzzle.pokemonId), 1800)
                      : Promise.resolve(null),
                  ]),
                  new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
                ]);
                activatePuzzle(deepPuzzle, formMissionLevel, {
                  tidOverride: resolvedTid,
                  teamNameOverride: resolvedTeamName,
                  languageOverride: formLanguage,
                  sessionIdOverride: nextSessionId,
                  epochOverride: effectiveEpoch,
                  scoreOverride: resolvedProgress.score,
                  solvedOverride: resolvedProgress.solved,
                  unlockedOverride: resolvedProgress.unlocked,
                  hintsUsedOverride: resolvedProgress.hintsUsed,
                });
                repeatEntryDeductedRef.current = null;
                deletePuzzleNotebookEntry(resolvedTid, Number(deepPuzzle.id));
                const repeatPen = Math.round(Math.max(0, Number(deepPuzzle.points || 0)) * 100) / 100;
                const nextRevealKey = revealKeyRef.current + 1;
                setLastSolveExit(false);
                setLastSolveRepeat(true);
                setLastSolveRepeatPenaltyPoints(repeatPen);
                setRevealKey(nextRevealKey);
                playSound('penalty', 0.3);
                playSound('hologram');
                setCurrentStep(4);
                return;
              }
              if (isStartingPuzzle(deepPuzzle)) {
                setUrlLockedPuzzle(deepPuzzle);
                setCurrentStep('startcode');
              } else {
                await preparePuzzleAttackAssets(deepPuzzle, formMissionLevel);
                activatePuzzle(deepPuzzle, formMissionLevel, {
                  tidOverride: resolvedTid,
                  teamNameOverride: resolvedTeamName,
                  languageOverride: formLanguage,
                  sessionIdOverride: nextSessionId,
                  epochOverride: effectiveEpoch,
                  scoreOverride: resolvedProgress.score,
                  solvedOverride: resolvedProgress.solved,
                  unlockedOverride: resolvedProgress.unlocked,
                  hintsUsedOverride: resolvedProgress.hintsUsed,
                });
                setCurrentStep(3);
              }
              return;
            }
            showToast(puzzleGateMessage(deepPuzzle, activeSummaries, null), 'error');
            setCurrentStep(2);
            return;
          }

          if (deepLink.rawSlug) {
            const fallbackMeme = await getCachedMemeById(effectiveEpoch, deepLink.rawSlug);
            if (fallbackMeme) {
              setActiveMeme(fallbackMeme);
              setCurrentStep(2);
              return;
            }
          }
        } catch {
          pendingDeepLinkRef.current = null;
          clearDeepLinkFromLocation();
        }
      }

      // Explicit sign-in / re-registration always follows:
      // Loader -> Registration (Step 1) -> QR Scanner (Step 2) -> Terminal (Step 3) -> Success (Step 4).
      // Active-screen persistence (e.g. returning to Step 3 Terminal) runs on boot reload when NOT signed out.
      setCurrentPuzzle(null);
      setNextPuzzles([]);
      setUrlLockedPuzzle(null);
      setLastSolveExit(false);
      setLastSolveRepeat(false);
      setLastSolveRepeatPenaltyPoints(0);
      setLastMapRewardEvent(null);
      setNewlyUnlockedMapIndices([]);
      saveGameStateLocal({
        currentStep: 2,
        currentTeam: resolvedTeamName,
        currentTeamTid: resolvedTid,
        currentMissionLevel: formMissionLevel,
        currentLanguage: formLanguage,
        sessionId: nextSessionId,
        tabSwitchCount: resolvedProgress.tabSwitches,
        currentPuzzleId: null,
        lastSolveExit: false,
        lastSolveRepeat: false,
        lastSolveRepeatPenaltyPoints: 0,
        revealKey: 0,
        penaltyVisible: false,
        penaltyRemainingMs: 0,
        penaltyTotalSeconds: 15,
        penaltyRingIteration: 0,
        penaltyResetCount: 0,
        globalTimerStartedAt: resolvedLoginTimerStart,
        globalTimerSession: resolvedLoginTimerSession,
        collectedMapPuzzles: resolvedProgress.collectedMapPuzzles,
        unlockedMapParts: resolvedProgress.unlockedMapParts,
        mapCompleted: resolvedProgress.mapCompleted,
      });
      lastRemoteSaveSigRef.current = buildRemoteSaveSignature({
        tid: resolvedTid,
        epoch: effectiveEpoch,
        currentStep: 2,
        puzzleId: 0,
        mission: formMissionLevel,
        language: formLanguage,
        score: resolvedProgress.score,
        solvedCount: resolvedProgress.solved.length,
        unlockedCount: resolvedProgress.unlocked.length,
        hintsCount: resolvedProgress.hintsUsed.length,
        tabSwitches: resolvedProgress.tabSwitches,
        revealKey: 0,
        globalTimerStartedAt: resolvedLoginTimerStart,
        globalTimerSession: resolvedLoginTimerSession,
        collectedMapCount: resolvedProgress.collectedMapPuzzles.length,
        unlockedMapParts: resolvedProgress.unlockedMapParts,
        mapCompleted: resolvedProgress.mapCompleted,
      });
      const localNotebook = getPuzzleNotebook(resolvedTid);
      const needsLoginStateSave =
        !regResult.synced ||
        epochBumpedMidLogin ||
        (resolvedLoginTimerStart !== null && !regResult.teamProgress.timerStartedAt) ||
        (resolvedProgress.currentStep !== undefined &&
          resolvedProgress.currentStep !== 2 &&
          String(resolvedProgress.currentStep) !== '2') ||
        Number(resolvedProgress.currentPuzzle || 0) > 0 ||
        Boolean(resolvedProgress.gameplayState?.penalty) ||
        Object.keys(localNotebook).length > 0;
      if (needsLoginStateSave) {
        void saveTeamGameplayStateToDb({
          tid: resolvedTid,
          teamName: resolvedTeamName,
          mission: formMissionLevel,
          language: formLanguage,
          sessionId: nextSessionId,
          epoch: effectiveEpoch,
          currentStep: 2,
          currentPuzzleId: null,
          starterRootId: starterRootIdRef.current,
          starterKeyDigest: starterKeyDigestRef.current,
          score: resolvedProgress.score,
          solved: resolvedProgress.solved,
          unlocked: resolvedProgress.unlocked,
          hintsUsed: resolvedProgress.hintsUsed,
          tabSwitches: resolvedProgress.tabSwitches,
          gameplayState: {
            notebook: localNotebook,
            penalty: null,
            lastSolveExit: false,
            lastSolveRepeat: false,
            lastSolveRepeatPenaltyPoints: 0,
            revealKey: 0,
            collectedMapPuzzles: resolvedProgress.collectedMapPuzzles,
            unlockedMapParts: resolvedProgress.unlockedMapParts,
            mapCompleted: resolvedProgress.mapCompleted,
            ...(resolvedLoginTimerStart !== null
              ? { globalTimerStartedAt: resolvedLoginTimerStart }
              : {}),
            ...(resolvedLoginTimerSession > 0
              ? { globalTimerSession: resolvedLoginTimerSession }
              : {}),
            updatedAtClient: Date.now(),
          },
          immediate: Boolean(
            !regResult.synced ||
              epochBumpedMidLogin ||
              (resolvedLoginTimerStart !== null && !regResult.teamProgress.timerStartedAt)
          ),
        }).catch(() => {});
      }
      setCurrentStep(2);
      speakWelcomeTeam(resolvedTeamName);
    } catch (err) {
      resetSyncBar();
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setRegFeedback({ message: msg, type: 'error' });
      playSound('error');
    } finally {
      isRegSubmittingRef.current = false;
      setIsRegSubmitting(false);
    }
  };

  const handleStep1Submit = (e: React.FormEvent) => {
    e.preventDefault();
    void performRegistrationLogin();
  };

  // Sync live overall / level-wise tab-switch auto-block limits & enforce admin block
  // Optimized for 300+ concurrent players: 28-40s jittered polling (15-21s when timer-expired), paused while tab is hidden,
  // immediate check on tab return (plus server-side session revocation on block).
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let timerId: number | null = null;

    const checkStatus = async () => {
      if (cancelled || inFlight) return;
      if (!isBrowserOnline()) {
        setTabSwitchLimits(readLocalTabSwitchLimits());
        setGlobalTimerConfig(readLocalGlobalTimerConfig());
        setMapConfig(readLocalMapConfig());
        return;
      }
      inFlight = true;
      try {
        const status = await fetchTeamBlockStatus(currentTeamTid, sessionId);
        if (cancelled) return;
        syncServerClockOffset(status.serverNowMs);
        setTabSwitchLimits(status.tabSwitchLimits);
        setMapConfig(status.mapConfig);
        if (status.fromServer && status.epoch > epochRef.current) {
          setGlobalTimerConfig(status.globalTimer);
          const nextSess = Math.max(0, Number(status.teamTimerSession ?? status.globalTimer.session ?? 0));
          globalTimerSessionRef.current = nextSess;
          setGlobalTimerSession(nextSess);
          const hadTeam = Boolean(currentTeamTidRef.current);
          resetSessionStateForEpoch(status.epoch, {
            clearIdentity: hadTeam,
          });
          if (hadTeam) {
            showToast('New game started!', 'info');
          }
          return;
        }
        const prevTimerSession = globalTimerSessionRef.current;
        const serverTimerSession = Math.max(
          0,
          Math.floor(Number(status.teamTimerSession ?? status.globalTimer.session ?? 0) || 0)
        );
        const timerSessionAdvanced =
          status.fromServer && serverTimerSession >= 2 && serverTimerSession > prevTimerSession;

        applyGlobalTimerConfigUpdate(status.globalTimer, {
          tid: currentTeamTid,
          targetEpoch: epoch,
          teamTimerSession: serverTimerSession,
          teamTimerStartedAt: status.teamTimerStartedAt,
          teamTimerOffsetSeconds: status.teamTimerOffsetSeconds,
        });

        if (currentTeamTid && status.fromServer && !timerSessionAdvanced) {
          const cleanTidUpper = currentTeamTid.trim().toUpperCase();
          const confirmKey = `${cleanTidUpper}:${epoch}:${serverTimerSession}`;
          teamTimerOffsetSecondsRef.current = status.teamTimerOffsetSeconds;
          setTeamTimerOffsetSeconds(status.teamTimerOffsetSeconds);
          if (status.teamTimerStartedAt !== null && status.teamTimerStartedAt > 0) {
            const wasConfirmedAlready = timerStartConfirmedKeyRef.current === confirmKey;
            const serverReanchored = Boolean(
              status.globalTimer.updatedAtMs &&
                status.teamTimerStartedAt >= status.globalTimer.updatedAtMs - 10_000
            );
            timerStartConfirmedKeyRef.current = confirmKey;
            setGlobalTimerStartedAt((prev) => {
              const next =
                wasConfirmedAlready || serverReanchored || !prev || prev <= 0
                  ? status.teamTimerStartedAt!
                  : Math.min(prev, status.teamTimerStartedAt!);
              globalTimerStartedAtRef.current = next;
              return next;
            });
          } else if (
            globalTimerStartedAtRef.current !== null &&
            (timerStartConfirmedKeyRef.current === confirmKey ||
              !pendingOfflineTimerStartRef.current ||
              (serverTimerSession >= 2 && serverTimerSession > prevTimerSession))
          ) {
            clearLocalTeamTimerState(currentTeamTid, epoch, serverTimerSession || undefined);
            timerStartConfirmedKeyRef.current = '';
            pendingOfflineTimerStartRef.current = false;
            globalTimerStartedAtRef.current = null;
            setGlobalTimerStartedAt(null);
            teamTimerOffsetSecondsRef.current = 0;
            setTeamTimerOffsetSeconds(0);
            isGlobalTimerRestrictedRef.current = false;
            setIsGlobalTimerRestricted(false);
          } else if (
            globalTimerStartedAtRef.current !== null &&
            status.globalTimer.enabled &&
            isBrowserOnline()
          ) {
            void startTeamTimerInDb({
              tid: currentTeamTid,
              sessionId,
              startedAtMs: globalTimerStartedAtRef.current,
              epoch,
              timerSession: serverTimerSession || undefined,
            }).then((res) => {
              if (res.globalTimer) {
                applyGlobalTimerConfigUpdate(res.globalTimer, {
                  tid: currentTeamTid,
                  targetEpoch: res.epoch ?? epoch,
                  teamTimerSession: res.timerSession,
                  teamTimerStartedAt: res.timerStartedAt,
                  teamTimerOffsetSeconds: res.timerOffsetSeconds,
                });
              }
            });
          }
          setTimerNowMs(getSynchronizedNowMs());
        } else if (timerSessionAdvanced) {
          showToast('Timer reset — ready to play!', 'info');
        }
        if (currentTeamTid && status.isBlocked && !blockKickInFlightRef.current) {
          blockKickInFlightRef.current = true;
          const msg =
            status.blockedReason ||
            'Your team has been blocked by admin. Contact admin immediately.';
          finishSignOutRef.current?.(msg, 'blocked', undefined, true);
          blockKickInFlightRef.current = false;
        } else if (
          currentTeamTid &&
          sessionId &&
          status.fromServer &&
          status.sessionRevoked &&
          !blockKickInFlightRef.current
        ) {
          blockKickInFlightRef.current = true;
          finishSignOutRef.current?.(
            'Your device lock was cleared by admin (previous session logged out). Sign in again if authorized.',
            'session_cleared',
            undefined,
            true
          );
          blockKickInFlightRef.current = false;
        } else if (
          currentTeamTid &&
          status.fromServer &&
          !status.isBlocked &&
          status.tabSwitches === 0 &&
          tabSwitchCountRef.current > 0
        ) {
          tabSwitchCountRef.current = 0;
          setTabSwitchCount(0);
        }
      } finally {
        inFlight = false;
      }
    };

    const scheduleNext = () => {
      if (cancelled || !currentTeamTid) return;
      if (timerId !== null) window.clearTimeout(timerId);
      const isLockedOut = isGlobalTimerRestrictedRef.current;
      const baseDelayMs = isLockedOut ? 15_000 : 28_000;
      const jitterMs = Math.floor(Math.random() * (isLockedOut ? 6_000 : 12_000));
      timerId = window.setTimeout(() => {
        timerId = null;
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.hidden) {
          scheduleNext();
          return;
        }
        void checkStatus().finally(scheduleNext);
      }, baseDelayMs + jitterMs);
    };

    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden && currentTeamTid) {
        void checkStatus().finally(scheduleNext);
      }
    };

    const onOnline = () => {
      if (currentTeamTid) {
        void checkStatus().finally(scheduleNext);
      }
    };

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'pykachu_tab_switch_limits_v1') {
        setTabSwitchLimits(readLocalTabSwitchLimits());
      }
    };

    const onSessionRevoked = (ev: Event) => {
      if (!currentTeamTid) return;
      const detailTid = String((ev as CustomEvent<{ tid?: string }>).detail?.tid || '')
        .trim()
        .toUpperCase();
      if (!detailTid || detailTid === currentTeamTid.trim().toUpperCase()) {
        void checkStatus();
      }
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener('online', onOnline);
    window.addEventListener(TEAM_SESSION_REVOKED_EVENT, onSessionRevoked);
    document.addEventListener('visibilitychange', onVisibility);
    void checkStatus().finally(scheduleNext);

    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(TEAM_SESSION_REVOKED_EVENT, onSessionRevoked);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [
    booted,
    currentTeamTid,
    sessionId,
    epoch,
    applyGlobalTimerConfigUpdate,
    getSynchronizedNowMs,
    resetSessionStateForEpoch,
    showToast,
    syncServerClockOffset,
  ]);

  // Step 2: QR Scan / Manual Entry Handler (Cache-first IndexedDB + Single Bulk Retrieval on Miss/Expiry)
  const handleScanResult = useCallback(
    (rawCode: string) => {
      if (scanPendingRef.current) return;
      if (isGlobalTimerRestrictedRef.current) {
        showToast('Time is over', 'error');
        playSound('error');
        return;
      }
      const code = extractUniversalScanCode(rawCode);
      if (!code) {
        showToast('❌ Invalid Signal', 'error');
        playSound('error');
        return;
      }

      const scanTid = currentTeamTidRef.current.trim().toUpperCase();
      const scanSignOutEpoch = signOutAttemptRef.current;
      const isScanStillValid = () =>
        signOutAttemptRef.current === scanSignOutEpoch &&
        (!scanTid || currentTeamTidRef.current.trim().toUpperCase() === scanTid);

      scanPendingRef.current = true;
      void (async () => {
        try {
          const hasLocalSummaries = puzzleSummariesRef.current.length > 0;
          if (hasLocalSummaries && isBrowserOnline()) {
            void fetchServerGameEpoch()
              .then((bgServerEpoch) => {
                if (!isScanStillValid()) return;
                if (bgServerEpoch > epochRef.current) {
                  resetSessionStateForEpoch(bgServerEpoch, { clearIdentity: Boolean(scanTid) });
                  showToast('New game started!', 'info');
                }
              })
              .catch(() => {});
          }
          const liveServerEpoch =
            !hasLocalSummaries && isBrowserOnline()
              ? await fetchServerGameEpoch().catch(() => epoch)
              : epoch;
          if (!isScanStillValid()) return;
          const baseScanEpoch = Math.max(epoch, liveServerEpoch);
          const catalog = await retrieveAndCacheStarterPackOnLogin({
            tid: scanTid || 'GUEST',
            sessionId,
            epoch: baseScanEpoch,
            forceRefresh: liveServerEpoch > epoch,
          });
          if (!isScanStillValid()) return;

          let effEpoch = epoch;
          let effScore = scoreRef.current;
          let effSolved = solvedIds;
          let effUnlocked = unlockedIds;
          let effHintsUsed = hintsUsedIds;
          let effCurrentPuzzle = currentPuzzle;

          const resolvedScanEpoch = Math.max(liveServerEpoch, catalog.epoch);
          if (resolvedScanEpoch > effEpoch) {
            resetSessionStateForEpoch(resolvedScanEpoch, {
              summaries: catalog.summaries,
              clearIdentity: Boolean(scanTid),
            });
            setPuzzleSummaries(catalog.summaries);
            catalogVersionRef.current = catalog.catalogVersion;
            showToast('New game started!', 'info');
            return;
          } else if (isGlobalTimerRestrictedRef.current) {
            showToast('Time is over', 'error');
            playSound('error');
            return;
          }
          let activeSummaries = catalog.summaries;
          setPuzzleSummaries(activeSummaries);
          catalogVersionRef.current = catalog.catalogVersion;
          if (catalog.source !== 'indexeddb') {
            preloadGameAssets(config);
          }

          // 1. Check meme library directly from IndexedDB
          const matchedMeme = await getCachedMemeById(catalog.epoch, code);
          if (!isScanStillValid()) return;
          if (matchedMeme) {
            playSound('success');
            setActiveMeme(matchedMeme);
            return;
          }

          // 2. Check puzzle catalog directly from IndexedDB (by_epoch_linkid index)
          let matchedPuzzle = await getCachedPuzzleByLinkId(catalog.epoch, code);
          if (!isScanStillValid()) return;

          // 2b. If player scanned next QR before background track preload finished, await in-flight/missing pools cleanly
          if (!matchedPuzzle) {
            await awaitPendingLinkedPoolsForEpoch(catalog.epoch);
            if (!isScanStillValid()) return;
            matchedPuzzle = await getCachedPuzzleByLinkId(catalog.epoch, code);
            if (!matchedPuzzle) {
              const refreshed = await hydrateMissingTrackPoolsForScan({
                epoch: catalog.epoch,
                tid: scanTid || 'GUEST',
                sessionId,
                catalogVersion: catalog.catalogVersion,
                solvedIds: effSolved,
                unlockedIds: effUnlocked,
              });
              if (!isScanStillValid()) return;
              if (refreshed.length > 0) {
                activeSummaries = refreshed;
                setPuzzleSummaries(refreshed);
              }
              matchedPuzzle = await getCachedPuzzleByLinkId(catalog.epoch, code);
            }
          }
          if (!isScanStillValid()) return;

          if (!matchedPuzzle) {
            showToast('Wrong QR, Don\'t jump', 'error');
            playSound('error');
            return;
          }

          // 3. Enforce unlock graph progression using lightweight summaries
          const effSolvedSet = new Set(effSolved.map(Number));
          const effUnlockedSet = new Set(effUnlocked.map(Number));
          const effectiveUnlocked = new Set<number>([
            ...Array.from(effUnlockedSet),
            ...computeLocalUnlocked(activeSummaries, effSolved),
            ...effSolved.map(Number).filter((n) => n > 0 && !Number.isNaN(n)),
          ]);
          if (effectiveUnlocked.size > effUnlockedSet.size) {
            const syncedUnlocked = Array.from(effectiveUnlocked).sort((a, b) => a - b);
            effUnlocked = syncedUnlocked;
            setUnlockedIds(syncedUnlocked);
            if (teamKey) {
              saveTeamScoreStateLocal(teamKey, {
                score: effScore,
                solved: effSolved,
                unlocked: syncedUnlocked,
                hintsUsed: effHintsUsed,
              });
            }
          }
          if (!isPuzzleAllowed(matchedPuzzle, effSolvedSet, effectiveUnlocked, activeSummaries)) {
            if (teamKey) notepadBumpLocal(teamKey, 'scan', matchedPuzzle);
            const gateMsg = puzzleGateMessage(matchedPuzzle, activeSummaries, effCurrentPuzzle);
            showToast(gateMsg, 'error');
            playSound('error');
            void recordPuzzleEventToDb({
              tid: scanTid,
              teamName: currentTeam,
              mission: currentMissionLevel,
              language: currentLanguage,
              sessionId,
              action: 'QR_BLOCKED',
              status: 'BLOCKED',
              puzzleId: matchedPuzzle.id,
              linkid: matchedPuzzle.linkid,
              level: matchedPuzzle.level,
              totalScore: effScore,
              unlocked: Array.from(effectiveUnlocked).sort((a, b) => a - b),
              epoch: catalog.epoch,
            });
            return;
          }

          if (teamKey) notepadBumpLocal(teamKey, 'scan', matchedPuzzle);

          const matchedPid = Number(matchedPuzzle.id);
          const isRepeatQrScan = effSolvedSet.has(matchedPid);

          // Ensure un-gated root puzzles also preload any missing downstream chain quietly
          const knownIds = new Set(activeSummaries.map((s) => Number(s.id)));
          const hasMissingChild = (matchedPuzzle.nextPuzzleId || []).some(
            (childId) => !knownIds.has(Number(childId))
          );
          if (hasMissingChild) {
            void preloadLinkedPuzzlePool({
              rootPuzzleId: matchedPuzzle.id,
              startCodeDigest: matchedPuzzle.startCodeDigest,
              tid: scanTid || 'GUEST',
              sessionId,
              epoch: catalog.epoch,
              catalogVersion: catalog.catalogVersion,
            })
              .then((poolRes) => {
                if (isScanStillValid() && poolRes && poolRes.summaries.length > 0) {
                  setPuzzleSummaries(poolRes.summaries);
                  catalogVersionRef.current = poolRes.catalogVersion;
                }
              })
              .catch(() => {});
          }

          if (isRepeatQrScan) {
            await Promise.race([
              Promise.all([
                loadStep4Success(),
                matchedPuzzle.pokemonId
                  ? preloadSingleImageAsync(getPokemonArtworkUrl(matchedPuzzle.pokemonId), 1800)
                  : Promise.resolve(null),
              ]),
              new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
            ]);
            if (!isScanStillValid()) return;
            activatePuzzle(matchedPuzzle, undefined, {
              epochOverride: effEpoch,
              scoreOverride: effScore,
              solvedOverride: effSolved,
              unlockedOverride: effUnlocked,
              hintsUsedOverride: effHintsUsed,
            });
            repeatEntryDeductedRef.current = null;
            if (teamKey) {
              deletePuzzleNotebookEntry(teamKey, matchedPid);
            }
            const repeatPen = Math.round(Math.max(0, Number(matchedPuzzle.points || 0)) * 100) / 100;
            const nextRevealKey = revealKeyRef.current + 1;
            setLastSolveExit(false);
            setLastSolveRepeat(true);
            setLastSolveRepeatPenaltyPoints(repeatPen);
            setRevealKey(nextRevealKey);
            playSound('penalty', 0.3);
            playSound('hologram');
            setCurrentStep(4);
            if (scanTid) {
              const timerStartOnRepeat = globalTimerStartedAtRef.current;
              lastRemoteSaveSigRef.current = buildRemoteSaveSignature({
                tid: scanTid,
                epoch: effEpoch,
                currentStep: 4,
                puzzleId: matchedPid,
                mission: currentMissionLevel,
                language: currentLanguage,
                score: scoreRef.current,
                solvedCount: effSolved.length,
                unlockedCount: effUnlocked.length,
                hintsCount: effHintsUsed.length,
                tabSwitches: tabSwitchCountRef.current,
                lastSolveRepeat: true,
                lastSolveRepeatPenaltyPoints: repeatPen,
                revealKey: nextRevealKey,
                globalTimerStartedAt: timerStartOnRepeat,
                globalTimerSession: globalTimerSessionRef.current,
                collectedMapCount: collectedMapPuzzles.length,
                unlockedMapParts,
                mapCompleted,
              });
              void saveTeamGameplayStateToDb({
                tid: scanTid,
                teamName: currentTeam,
                mission: currentMissionLevel,
                language: currentLanguage,
                sessionId,
                epoch: effEpoch,
                currentStep: 4,
                currentPuzzleId: matchedPid,
                starterRootId: starterRootIdRef.current,
                starterKeyDigest: starterKeyDigestRef.current,
                score: scoreRef.current,
                solved: effSolved,
                unlocked: effUnlocked,
                hintsUsed: effHintsUsed,
                tabSwitches: tabSwitchCountRef.current,
                gameplayState: {
                  notebook: getPuzzleNotebook(scanTid),
                  penalty: null,
                  lastSolveExit: false,
                  lastSolveRepeat: true,
                  lastSolveRepeatPenaltyPoints: repeatPen,
                  revealKey: nextRevealKey,
                  activeRepeatAnchor: null,
                  collectedMapPuzzles,
                  unlockedMapParts,
                  mapCompleted,
                  ...(timerStartOnRepeat ? { globalTimerStartedAt: timerStartOnRepeat } : {}),
                  ...(globalTimerSessionRef.current > 0
                    ? { globalTimerSession: globalTimerSessionRef.current }
                    : {}),
                  updatedAtClient: Date.now(),
                },
                immediate: true,
              }).catch(() => {});
            }
          } else if (isStartingPuzzle(matchedPuzzle)) {
            setUrlLockedPuzzle(matchedPuzzle);
            setUnlockCode('');
            setUnlockFeedback(null);
            playSound('success');
            setCurrentStep('startcode');
          } else {
            await preparePuzzleAttackAssets(matchedPuzzle);
            if (!isScanStillValid()) return;
            activatePuzzle(matchedPuzzle, undefined, {
              epochOverride: effEpoch,
              scoreOverride: effScore,
              solvedOverride: effSolved,
              unlockedOverride: effUnlocked,
              hintsUsedOverride: effHintsUsed,
            });
            playSound('success');
            setCurrentStep(3);
          }
        } catch (err) {
          if (!isScanStillValid()) return;
          const msg =
            err instanceof Error && err.message.trim().length <= 36
              ? err.message
              : 'Puzzle cache unavailable';
          showToast(msg, 'error');
          playSound('error');
        } finally {
          scanPendingRef.current = false;
        }
      })();
    },
    [
      currentTeamTid,
      sessionId,
      epoch,
      config,
      unlockedSet,
      unlockedIds,
      solvedSet,
      solvedIds,
      hintsUsedIds,
      teamKey,
      currentPuzzle,
      showToast,
      currentTeam,
      currentMissionLevel,
      currentLanguage,
      score,
      collectedMapPuzzles,
      unlockedMapParts,
      mapCompleted,
      resetSessionStateForEpoch,
      activatePuzzle,
      preparePuzzleAttackAssets,
    ]
  );

  // Startcode verification (100% local via SHA-256 digest in IndexedDB, 0 DB calls on failure)
  // On match: preloads attack chunk + Pokémon sprite, opens Puzzle 1 immediately & preloads linked pool in background
  const handleUnlockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (unlockPendingRef.current) return;
    if (isGlobalTimerRestrictedRef.current) {
      setUnlockCode('');
      setUnlockFeedback(null);
      setUrlLockedPuzzle(null);
      setCurrentStep(2);
      playSound('error');
      showToast('Time is over', 'error');
      return;
    }
    const code = standardizeString(unlockCode);
    if (!code) {
      setUnlockFeedback({ message: 'Enter start key', type: 'error' });
      return;
    }

    const requestedPuzzle =
      urlLockedPuzzle && isStartingPuzzle(urlLockedPuzzle) ? urlLockedPuzzle : null;

    if (requestedPuzzle && verifyPuzzleStartCode(requestedPuzzle, code)) {
      unlockPendingRef.current = true;
      setUnlockFeedback(null);
      starterRawCodeRef.current = code;
      starterRootIdRef.current = requestedPuzzle.id;
      if (requestedPuzzle.startCodeDigest) {
        starterKeyDigestRef.current = requestedPuzzle.startCodeDigest;
      }

      // Transition immediately upon local SHA-256 verification so poor connectivity never stalls puzzle entry
      activatePuzzle(requestedPuzzle);
      setCurrentStep(3);
      playSound('success');
      unlockPendingRef.current = false;

      // Warm attack sprites/chunks & linked puzzle pool asynchronously in background
      void preparePuzzleAttackAssets(requestedPuzzle).catch(() => {});

      const cleanTidAtUnlock = currentTeamTid ? currentTeamTid.trim().toUpperCase() : '';
      if (cleanTidAtUnlock && isBrowserOnline() && hasRemoteBackend()) {
        void verifyTeamStartCode({
          tid: cleanTidAtUnlock,
          sessionId,
          rootPuzzleId: requestedPuzzle.id,
          startCode: code,
        })
          .then((serverCheck) => {
            if (currentTeamTidRef.current.trim().toUpperCase() !== cleanTidAtUnlock) return;
            if (
              serverCheck.error === 'INVALID_START_CODE' ||
              serverCheck.error === 'TEAM_PROGRESS_NOT_FOUND'
            ) {
              deletePuzzleNotebookEntry(cleanTidAtUnlock, requestedPuzzle.id);
              starterRawCodeRef.current = '';
              if (serverCheck.error === 'INVALID_START_CODE') {
                starterRootIdRef.current = 0;
                starterKeyDigestRef.current = '';
              }
              cleanupHintSystem();
              clearPenalty();
              answerLockedRef.current = false;
              repeatEntryDeductedRef.current = null;
              setAnswerValue('');
              setCurrentPuzzle(null);
              setUrlLockedPuzzle(requestedPuzzle);
              setCurrentStep('startcode');
              setUnlockFeedback({
                message: 'Incorrect key or team session expired. Sign in again.',
                type: 'error',
              });
              playSound('error');
            }
          })
          .catch(() => {});
      }

      if (cleanTidAtUnlock) {
        const nextUnlockedStart = Array.from(new Set([...unlockedIds, requestedPuzzle.id])).sort(
          (a, b) => a - b
        );
        const timerStartOnUnlock = globalTimerStartedAtRef.current;
        lastRemoteSaveSigRef.current = [
          cleanTidAtUnlock,
          epoch,
          3,
          requestedPuzzle.id,
          currentMissionLevel,
          currentLanguage,
          scoreRef.current,
          solvedIds.length,
          nextUnlockedStart.length,
          hintsUsedIds.length,
          tabSwitchCount,
          0,
          0,
          0,
          revealKey,
          0,
          0,
          0,
          '0',
          '',
          timerStartOnUnlock ?? 0,
          globalTimerSessionRef.current,
          collectedMapPuzzles.length,
          unlockedMapParts.join(','),
          mapCompleted ? 1 : 0,
        ].join('|');
        void saveTeamGameplayStateToDb({
          tid: cleanTidAtUnlock,
          teamName: currentTeam,
          mission: currentMissionLevel,
          language: currentLanguage,
          sessionId,
          epoch,
          currentStep: 3,
          currentPuzzleId: requestedPuzzle.id,
          starterRootId: requestedPuzzle.id,
          starterKeyDigest: requestedPuzzle.startCodeDigest || '',
          score: scoreRef.current,
          solved: solvedIds,
          unlocked: nextUnlockedStart,
          hintsUsed: hintsUsedIds,
          tabSwitches: tabSwitchCount,
          gameplayState: {
            notebook: getPuzzleNotebook(cleanTidAtUnlock),
            ...(timerStartOnUnlock ? { globalTimerStartedAt: timerStartOnUnlock } : {}),
            ...(globalTimerSessionRef.current > 0
              ? { globalTimerSession: globalTimerSessionRef.current }
              : {}),
            collectedMapPuzzles,
            unlockedMapParts,
            mapCompleted,
            updatedAtClient: Date.now(),
          },
          immediate: true,
        }).catch(() => {});
      }

      void preloadLinkedPuzzlePool({
        rootPuzzleId: requestedPuzzle.id,
        startCode: code,
        startCodeDigest: requestedPuzzle.startCodeDigest,
        tid: currentTeamTid || 'GUEST',
        sessionId,
        epoch,
        catalogVersion: catalogVersionRef.current,
      })
        .then((poolRes) => {
          if (poolRes && poolRes.summaries.length > 0) {
            setPuzzleSummaries(poolRes.summaries);
            catalogVersionRef.current = poolRes.catalogVersion;
            preloadGameAssets(config);
          }
        })
        .catch(() => {});
      return;
    }

    setUnlockFeedback({ message: 'Incorrect key', type: 'error' });
    if (unlockShakeTimerRef.current !== null) window.clearTimeout(unlockShakeTimerRef.current);
    setUnlockShake(true);
    unlockShakeTimerRef.current = window.setTimeout(() => {
      unlockShakeTimerRef.current = null;
      setUnlockShake(false);
    }, 500);
    playSound('error');
  };

  // Step 3: Local Answer Verification (0 DB calls on wrong attempts) -> Capture exact timestamp on match & send full solve payload
  const handleSubmitAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGlobalTimerRestrictedRef.current) {
      cleanupHintSystem();
      clearPenalty();
      answerLockedRef.current = false;
      repeatEntryDeductedRef.current = null;
      setCurrentPuzzle(null);
      setNextPuzzles([]);
      setAnswerValue('');
      setCurrentStep(2);
      playSound('error');
      showToast('Time is over', 'error');
      return;
    }
    if (
      currentStep !== 3 ||
      answerLockedRef.current ||
      penaltyVisibleRef.current ||
      hintRequestOpen ||
      hintPenaltyOpen ||
      hintDisplayOpen ||
      signOutVisible ||
      Boolean(activeMeme) ||
      cameraGuideState.visible
    ) {
      return;
    }

    const raw = answerValue.trim();
    if (!raw) {
      showToast('INPUT REQUIRED', 'error');
      return;
    }
    if (!currentPuzzle) {
      showToast('NO PUZZLE LOADED', 'error');
      return;
    }

    const isExit = isExitAnswerInput(raw);
    if (isExit && !isExitAllowedForPuzzle(currentPuzzle)) {
      showToast('EXITT disabled here', 'error');
      setAnswerValue('');
      return;
    }
    if (isExit && !isExitScoreEligible(currentPuzzle, scoreRef.current)) {
      const requiredScore = Math.round(Math.max(0, Number(currentPuzzle.points || 0)) * 3 * 100) / 100;
      showToast(`EXITT requires ${formatPoints(requiredScore)} pts`, 'error');
      setAnswerValue('');
      return;
    }

    if (!isExit && !verifyPuzzleAnswer(currentPuzzle, raw)) {
      const fxElement = resolveMissionElement(
        currentMissionLevel,
        currentPuzzle?.pokemonId,
        currentPuzzle?.level,
        currentPuzzle?.attackId
      );
      playElementalErrorSound(fxElement);
      showToast('DECRYPTION FAILED', 'error');
      setWrongFxBurstKey((k) => k + 1);
      if (glassImpactDelayRef.current !== null) window.clearTimeout(glassImpactDelayRef.current);
      if (glassImpactTimerRef.current !== null) window.clearTimeout(glassImpactTimerRef.current);
      if (stoneTombWobbleDelayRef.current !== null) window.clearTimeout(stoneTombWobbleDelayRef.current);
      if (stoneTombWobbleTimerRef.current !== null) window.clearTimeout(stoneTombWobbleTimerRef.current);
      if (fxElement === 'STONE_TOMB' || fxElement === 'DRACO_METEOR') {
        setGlassImpact(false);
        setStoneTombWobble(false);
        const delayMs = fxElement === 'DRACO_METEOR' ? 640 : 330;
        const durMs = fxElement === 'DRACO_METEOR' ? 410 : 660;
        stoneTombWobbleDelayRef.current = window.setTimeout(() => {
          stoneTombWobbleDelayRef.current = null;
          setStoneTombWobble(true);
          stoneTombWobbleTimerRef.current = window.setTimeout(() => {
            stoneTombWobbleTimerRef.current = null;
            setStoneTombWobble(false);
          }, durMs);
        }, delayMs);
      } else {
        setStoneTombWobble(false);
        const impactDelayMs =
          fxElement === 'ONE_M_VOLT'
            ? 840
            : fxElement === 'WATER_PULSE'
              ? 620
              : fxElement === 'GMAX_WILDFIRE'
                ? 530
                : fxElement === 'DAZZLING_GLEAM'
                  ? 500
                  : fxElement === 'SOLAR_BEAM' || fxElement === 'SHADOW_BALL'
                    ? 445
                    : fxElement === 'PIKACHU'
                      ? 305
                      : fxElement === 'FLAMETHROWER'
                        ? 230
                        : fxElement === 'FAIRY' || fxElement === 'AURORA_BEAM'
                          ? 165
                          : fxElement === 'WATER_GUN' || fxElement === 'ICE_SHARD'
                            ? 140
                            : fxElement === 'ROCK' || fxElement === 'LIGHTNING' || fxElement === 'GROUND'
                              ? 90
                              : 105;
        glassImpactDelayRef.current = window.setTimeout(() => {
          glassImpactDelayRef.current = null;
          setGlassImpact(true);
          glassImpactTimerRef.current = window.setTimeout(() => {
            glassImpactTimerRef.current = null;
            setGlassImpact(false);
          }, 240);
        }, impactDelayMs);
      }
      if (glitchTimerRef.current !== null) window.clearTimeout(glitchTimerRef.current);
      setScreenGlitch(true);
      glitchTimerRef.current = window.setTimeout(() => {
        glitchTimerRef.current = null;
        setScreenGlitch(false);
      }, 400);
      setAnswerValue('');
      if (answerShakeTimerRef.current !== null) window.clearTimeout(answerShakeTimerRef.current);
      setAnswerShake(true);
      answerShakeTimerRef.current = window.setTimeout(() => {
        answerShakeTimerRef.current = null;
        setAnswerShake(false);
      }, 500);
      if (teamKey) {
        notepadBumpLocal(teamKey, 'wrong', currentPuzzle);
      }
      return;
    }

    const solvedAt = Date.now();
    answerLockedRef.current = true;
    const pid = Number(currentPuzzle.id);
    const repeat = solvedSet.has(pid);
    const isEnd = isEndRevealPuzzle(currentPuzzle);
    const basePoints = Math.max(0, Number(currentPuzzle.points || 0));
    const nbEntry = teamKey ? getPuzzleNotebook(teamKey)[String(pid)] || null : null;
    const wrongAttempts = Math.max(0, Math.floor(nbEntry?.wrongAttempts ?? 0));
    const maxWrongPct = Math.min(
      100,
      Math.max(0, Number(gameplayConfig.maxWrongPenaltyPercent ?? 100))
    );
    const maxWrongPenaltyCap = Math.round(basePoints * (maxWrongPct / 100) * 100) / 100;
    const wrongPenalty = Math.min(
      maxWrongPenaltyCap,
      Math.round(wrongAttempts * (basePoints / 50) * 100) / 100
    );
    const repeatPenalty = Math.round(basePoints * 100) / 100;
    const exitPenalty = Math.round(basePoints * 3 * 100) / 100;
    const activeRepeatAnchor =
      repeat && repeatEntryDeductedRef.current?.puzzleId === pid
        ? repeatEntryDeductedRef.current
        : null;
    const alreadyDeductedOnEntry = activeRepeatAnchor ? activeRepeatAnchor.amount : 0;
    repeatEntryDeductedRef.current = null;

    // Strict precedence (only ONE penalty applies — no stacking):
    // 1. Exit Bypass (-3x, requires score >= 3x) overrides Repeat Solve & Wrong Answer
    // 2. Repeat Solve (-1x, deducted on puzzle entry) overrides Wrong Answer
    // 3. Wrong Answer (-2% per wrong attempt until 0) applies only on first-time normal solve
    const pointsDelta = isExit
      ? -exitPenalty
      : repeat
        ? -repeatPenalty
        : Math.round((basePoints - wrongPenalty) * 100) / 100;
    const scoreAdjustment = isExit
      ? Math.round((-exitPenalty + alreadyDeductedOnEntry) * 100) / 100
      : repeat
        ? Math.round((-repeatPenalty + alreadyDeductedOnEntry) * 100) / 100
        : pointsDelta;
    const newScore = Math.round((scoreRef.current + scoreAdjustment) * 100) / 100;
    const nextSolved = repeat ? solvedIds.slice() : [...solvedIds, pid];
    const nextUnlocked = Array.from(
      new Set([
        ...unlockedIds,
        ...computeLocalUnlocked(puzzleSummaries, nextSolved),
        pid,
        ...(currentPuzzle.nextPuzzleId || [])
          .map(Number)
          .filter((n) => n > 0 && !Number.isNaN(n)),
      ])
    ).sort((a, b) => a - b);
    const effectiveStartMs =
      puzzleStartMs > 0
        ? puzzleStartMs
        : nbEntry?.startedAt && nbEntry.startedAt > 0
          ? nbEntry.startedAt
          : solvedAt;
    const solveSeconds = Math.max(0, Math.floor((solvedAt - effectiveStartMs) / 1000));

    // Progressive Map Fragment / Completion unlock (links puzzle IDs to exact part arrays or full map)
    const puzzleRevealMode = resolveEffectiveRevealMode(currentPuzzle);
    const mapResolution = resolvePuzzleMapUnlockEffects({
      mapConfig,
      puzzleId: pid,
      puzzleMapReward: currentPuzzle.mapReward,
      puzzleRevealMode,
      collectedPuzzleIds: collectedMapPuzzles,
      unlockedParts: unlockedMapParts,
      mapCompleted,
    });
    const nextCollectedMap = mapResolution.nextCollectedPuzzleIds;
    const nextUnlockedMapParts = mapResolution.nextUnlockedParts;
    const nextMapCompleted =
      mapResolution.nextMapCompleted || (!isExit && !repeat && puzzleRevealMode === 'map_celebration');
    const nextMapRewardEvent: MapRewardEvent | null =
      mapResolution.event ||
      (!isExit && !repeat && puzzleRevealMode === 'map_celebration'
        ? {
            kind: 'complete',
            puzzleId: pid,
            unlockedCount: mapConfig.totalFragments,
            totalFragments: mapConfig.totalFragments,
            newlyUnlockedIndices: Array.from(
              { length: mapConfig.totalFragments },
              (_, idx) => idx
            ),
            previewRect: null,
          }
        : null);
    const nextNewlyUnlockedTiles =
      mapResolution.newlyUnlockedIndices.length > 0
        ? mapResolution.newlyUnlockedIndices
        : nextMapCompleted && !mapCompleted
          ? Array.from({ length: mapConfig.totalFragments }, (_, idx) => idx)
          : [];

    scoreRef.current = newScore;
    setScore(newScore);
    setSolvedIds(nextSolved);
    setUnlockedIds(nextUnlocked);
    setCollectedMapPuzzles(nextCollectedMap);
    setUnlockedMapParts(nextUnlockedMapParts);
    setMapCompleted(nextMapCompleted);
    setLastMapRewardEvent(nextMapRewardEvent);
    setNewlyUnlockedMapIndices(nextNewlyUnlockedTiles);
    if (mapResolution.hasReward || (!isExit && !repeat && puzzleRevealMode === 'map_celebration')) {
      setHasUnseenMapUpdate(true);
    }
    if (teamKey) {
      saveTeamMapStateLocal(teamKey, {
        collectedMapPuzzles: nextCollectedMap,
        unlockedMapParts: nextUnlockedMapParts,
        mapCompleted: nextMapCompleted,
      });
    }
    setLastSolveExit(isExit);
    setLastSolveRepeat(repeat && !isExit);
    setLastSolveRepeatPenaltyPoints(repeat && !isExit ? repeatPenalty : 0);

    if (teamKey) {
      deletePuzzleNotebookEntry(teamKey, pid);
    }

    if (isExit) {
      playSound('penalty', 0.3);
      showToast(`PUZZLE EXITED: ${formatPoints(pointsDelta)} pts`, 'error');
    } else {
      playSound('victory');
      if (!repeat) {
        showToast(
          wrongPenalty > 0
            ? `SIGNAL DECRYPTED! +${formatPoints(pointsDelta)} pts (-${wrongPenalty} wrong)`
            : `SIGNAL DECRYPTED! +${formatPoints(pointsDelta)} pts`,
          'success'
        );
      }
    }

    if (!isEnd) {
      if (screenGlowTimerRef.current !== null) {
        window.clearTimeout(screenGlowTimerRef.current);
      }
      setScreenGlow(true);
      screenGlowTimerRef.current = window.setTimeout(() => {
        screenGlowTimerRef.current = null;
        setScreenGlow(false);
      }, 2000);
    }

    try {
      await recordPuzzleSolveToDb({
        tid: currentTeamTid,
        teamName: currentTeam,
        mission: currentMissionLevel,
        language: currentLanguage,
        sessionId,
        puzzle: currentPuzzle,
        submittedAnswer: raw,
        starterCode: currentPuzzle.id === starterRootIdRef.current ? starterRawCodeRef.current : '',
        repeat,
        isExit,
        pointsDelta,
        newScore,
        solved: nextSolved,
        unlocked: nextUnlocked,
        hintsUsed: hintsUsedIds,
        tabSwitchesTotal: tabSwitchCount,
        notebook: nbEntry,
        epoch,
        solvedAt,
        solveSeconds,
        repeatAnchorId: activeRepeatAnchor?.anchorId,
        maxWrongPenaltyPercent: gameplayConfig.maxWrongPenaltyPercent,
      });
    } catch (error) {
      console.error('[Progress] Failed to save puzzle solve locally:', error);
    }

    const nextRevealKey = revealKey + 1;
    setRevealKey(nextRevealKey);
    setCurrentStep(4);
    playSound('hologram');

    if (currentTeamTid) {
      const cleanTid = currentTeamTid.trim().toUpperCase();
      const repeatPenVal = repeat && !isExit ? repeatPenalty : 0;
      const timerStartOnSolve = globalTimerStartedAtRef.current;
      lastRemoteSaveSigRef.current = buildRemoteSaveSignature({
        tid: cleanTid,
        epoch,
        currentStep: 4,
        puzzleId: pid,
        mission: currentMissionLevel,
        language: currentLanguage,
        score: newScore,
        solvedCount: nextSolved.length,
        unlockedCount: nextUnlocked.length,
        hintsCount: hintsUsedIds.length,
        tabSwitches: tabSwitchCount,
        lastSolveExit: isExit,
        lastSolveRepeat: repeat && !isExit,
        lastSolveRepeatPenaltyPoints: repeatPenVal,
        revealKey: nextRevealKey,
        globalTimerStartedAt: timerStartOnSolve,
        globalTimerSession: globalTimerSessionRef.current,
        collectedMapCount: nextCollectedMap.length,
        unlockedMapParts: nextUnlockedMapParts,
        mapCompleted: nextMapCompleted,
      });
      void saveTeamGameplayStateToDb({
        tid: cleanTid,
        teamName: currentTeam,
        mission: currentMissionLevel,
        language: currentLanguage,
        sessionId,
        epoch,
        currentStep: 4,
        currentPuzzleId: pid,
        starterRootId: starterRootIdRef.current,
        starterKeyDigest: starterKeyDigestRef.current,
        score: newScore,
        solved: nextSolved,
        unlocked: nextUnlocked,
        hintsUsed: hintsUsedIds,
        tabSwitches: tabSwitchCount,
        gameplayState: {
          notebook: getPuzzleNotebook(cleanTid),
          penalty: null,
          lastSolveExit: isExit,
          lastSolveRepeat: repeat && !isExit,
          lastSolveRepeatPenaltyPoints: repeatPenVal,
          revealKey: nextRevealKey,
          activeRepeatAnchor: null,
          collectedMapPuzzles: nextCollectedMap,
          unlockedMapParts: nextUnlockedMapParts,
          mapCompleted: nextMapCompleted,
          ...(timerStartOnSolve ? { globalTimerStartedAt: timerStartOnSolve } : {}),
          ...(globalTimerSessionRef.current > 0
            ? { globalTimerSession: globalTimerSessionRef.current }
            : {}),
          updatedAtClient: Date.now(),
        },
        immediate: true,
      }).catch(() => {});
    }
  };

  // Hint Request Handlers
  const handleRequestHint = () => {
    if (!currentPuzzle) return;
    const pid = Number(currentPuzzle.id);
    const alreadyPaid =
      hintsUsedSet.has(pid) || (teamKey ? getHintUsedLocal(teamKey, pid) : false);
    if (alreadyPaid) {
      answerInputRef.current?.blur();
      setHintDisplayOpen(true);
      return;
    }
    if (!puzzleHasHint(currentPuzzle)) {
      showToast('No hint available', 'info');
      return;
    }
    answerInputRef.current?.blur();
    setHintRequestOpen(true);
    if (hintRequestTimeoutRef.current !== null) {
      window.clearTimeout(hintRequestTimeoutRef.current);
    }
    hintRequestTimeoutRef.current = window.setTimeout(() => {
      setHintRequestOpen(false);
      showToast('Hint timed out', 'error');
    }, HINT_SETTINGS.hintRequestTimeout * 1000);
  };

  const handleConfirmHintRequest = () => {
    if (hintRequestTimeoutRef.current !== null) {
      window.clearTimeout(hintRequestTimeoutRef.current);
      hintRequestTimeoutRef.current = null;
    }
    setHintRequestOpen(false);
    startBrockCountdown(false);
  };

  const handleCancelHintRequest = () => {
    if (hintRequestTimeoutRef.current !== null) {
      window.clearTimeout(hintRequestTimeoutRef.current);
      hintRequestTimeoutRef.current = null;
    }
    cleanupHintSystem();
    playSound('error');
    window.requestAnimationFrame(() => {
      answerInputRef.current?.focus();
    });
  };

  // Step 4 -> Scan Next Signal (uses cached IndexedDB dataset)
  const handleContinueToQRScan = () => {
    stopAllCelebrationAudio();
    if (screenGlowTimerRef.current !== null) {
      window.clearTimeout(screenGlowTimerRef.current);
      screenGlowTimerRef.current = null;
    }
    if (lastMapRewardEvent && canUseMapOrb && completedDustRevealKey !== revealKey) {
      setHasUnseenMapUpdate(true);
    }
    setScreenGlow(false);
    setUnlockCode('');
    setUrlLockedPuzzle(null);
    setCurrentPuzzle(null);
    setNextPuzzles([]);
    setLastSolveExit(false);
    setLastSolveRepeat(false);
    setLastSolveRepeatPenaltyPoints(0);
    setCurrentStep(2);
    if (isGlobalTimerRestrictedRef.current) {
      playSound('error');
      showToast('Time is over', 'error');
    }
  };

  const finishSignOut = (
    blockedMessage?: string,
    noticeKind: 'blocked' | 'session_cleared' = 'blocked',
    customToast?: { message: string; type: 'info' | 'success' | 'error' },
    skipRemoteFlush = false
  ) => {
    signOutAttemptRef.current += 1;
    scanPendingRef.current = false;
    lastRemoteSaveSigRef.current = '';
    if (screenGlowTimerRef.current !== null) {
      window.clearTimeout(screenGlowTimerRef.current);
      screenGlowTimerRef.current = null;
    }
    setScreenGlow(false);
    setSignOutVisible(false);
    setSignOutSyncing(false);
    setSignOutSyncError('');
    setSignOutCanAnyway(true);
    playSound(blockedMessage ? 'error' : 'click');
    if ('vibrate' in navigator) navigator.vibrate(blockedMessage ? [80, 40, 80] : 40);
    const signOutTid = currentTeamTid.trim().toUpperCase();
    if (!skipRemoteFlush && !blockedMessage && signOutTid) {
      clearActiveTeamSession(signOutTid, { keepTokenForFlush: true, scrubPersistentAuth: true });
      void Promise.race([
        Promise.allSettled([
          flushPendingGameplayState(signOutTid),
          flushPendingSubmissions(true),
        ]),
        new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
      ]).finally(() => {
        if (currentTeamTidRef.current.trim().toUpperCase() !== signOutTid) {
          clearActiveTeamSession(signOutTid);
        }
      });
    } else {
      clearActiveTeamSession(signOutTid);
    }
    starterRootIdRef.current = 0;
    starterKeyDigestRef.current = '';
    starterRawCodeRef.current = '';

    stopAllCelebrationAudio();
    loginSyncTokenRef.current += 1;
    resetSyncBar();
    cleanupHintSystem();
    clearPenalty();
    answerLockedRef.current = false;
    repeatEntryDeductedRef.current = null;

    try {
      localStorage.setItem(STORAGE_KEYS.signedOutLock, '1');
      localStorage.removeItem(STORAGE_KEYS.signedOutResume);
    } catch {
      // ignore storage errors
    }

    timerStartConfirmedKeyRef.current = '';
    pendingOfflineTimerStartRef.current = false;
    globalTimerStartedAtRef.current = null;
    setGlobalTimerStartedAt(null);
    globalTimerSessionRef.current = 0;
    setGlobalTimerSession(0);
    isGlobalTimerRestrictedRef.current = false;
    setIsGlobalTimerRestricted(false);
    teamTimerOffsetSecondsRef.current = 0;
    setTeamTimerOffsetSeconds(0);
    setCurrentTeam('');
    setCurrentTeamTid('');
    setCurrentMissionLevel('');
    setFormSecurityKey('');
    setRegFeedback(blockedMessage ? { message: blockedMessage, type: 'error' } : null);
    isRegSubmittingRef.current = false;
    setIsRegSubmitting(false);
    setSessionId(generateSessionId());
    setCurrentPuzzle(null);
    setNextPuzzles([]);
    setUrlLockedPuzzle(null);
    setLastSolveExit(false);
    setLastSolveRepeat(false);
    setLastSolveRepeatPenaltyPoints(0);
    setActiveMeme(null);
    setTabSwitchCount(0);
    setScore(0);
    setSolvedIds([]);
    setUnlockedIds([]);
    setHintsUsedIds([]);
    setCollectedMapPuzzles([]);
    setUnlockedMapParts([]);
    setMapCompleted(false);
    setLastMapRewardEvent(null);
    setMapOverlayOpen(false);
    setNewlyUnlockedMapIndices([]);
    setHasUnseenMapUpdate(false);
    setBallOpenedMapRevealKey(null);
    setPokemonRevealCompletedKey(null);
    ballOpenStageElRef.current = null;
    setCompletedDustRevealKey(null);
    setOrbAbsorbPulse(false);
    clearGameStateLocal();

    if (customToast) {
      showToast(customToast.message, customToast.type);
    } else {
      showToast(
        blockedMessage
          ? noticeKind === 'session_cleared'
            ? 'Session cleared'
            : 'Team blocked'
          : 'Trainer signed out',
        blockedMessage ? 'error' : 'success'
      );
    }
    setCurrentStep(1);
  };
  finishSignOutRef.current = finishSignOut;

  const handleConfirmSignOut = async () => {
    if (signOutSyncing) return;

    const attemptId = ++signOutAttemptRef.current;
    setSignOutSyncing(true);
    setSignOutSyncError('');
    setSignOutCanAnyway(true);

    let syncFailedWhileOnline = false;
    try {
      if (teamKey && currentPuzzle && !solvedSet.has(Number(currentPuzzle.id))) {
        const nb = getPuzzleNotebook(teamKey)[String(currentPuzzle.id)];
        if (nb && nb.dirty) {
          await recordPuzzleEventToDb({
            tid: currentTeamTid,
            teamName: currentTeam,
            mission: currentMissionLevel,
            language: currentLanguage,
            sessionId,
            action: 'PUZZLE_ABANDONED',
            status: 'ABANDONED',
            puzzleId: currentPuzzle.id,
            linkid: currentPuzzle.linkid,
            level: currentPuzzle.level,
            wrongAttempts: nb.wrongAttempts,
            tabSwitches: nb.tabSwitches,
            hintUsed: nb.hintsUsed > 0,
            scanCount: nb.scanCount,
            totalScore: score,
            unlocked: unlockedIds,
            epoch,
          }).catch(() => {});
          deletePuzzleNotebookEntry(teamKey, currentPuzzle.id);
        }
      }

      if (attemptId !== signOutAttemptRef.current) return;

      if (isBrowserOnline() && hasRemoteBackend()) {
        const outcome = await Promise.race([
          Promise.all([
            flushPendingGameplayState(currentTeamTid),
            flushPendingSubmissions(true),
          ]).then(([, subRes]) => ({ timedOut: false, failed: subRes.failed })),
          new Promise<{ timedOut: boolean; failed: number }>((resolve) =>
            window.setTimeout(() => resolve({ timedOut: true, failed: 0 }), 2500)
          ),
        ]);
        if (!outcome.timedOut && outcome.failed > 0) {
          syncFailedWhileOnline = true;
        }
      }
    } catch {
      if (isBrowserOnline() && hasRemoteBackend()) {
        syncFailedWhileOnline = true;
      }
    }

    if (attemptId !== signOutAttemptRef.current) return;

    if (syncFailedWhileOnline) {
      setSignOutSyncing(false);
      setSignOutSyncError('Cloud sync could not finish right now. Retry sync or sign out anyway.');
      setSignOutCanAnyway(true);
      return;
    }

    // Clear server-side device lock so another device can log in strictly after logout
    let signOutToast: { message: string; type: 'info' | 'success' | 'error' } | undefined;
    if (isBrowserOnline() && hasRemoteBackend() && currentTeamTid) {
      let lockCleared = false;
      let sessionAlreadyCleared = false;
      try {
        const signOutEmail = formEmail || getRememberedTeamInfo()?.email || '';
        const clearRes = await clearTeamDeviceLock(signOutEmail, formSecurityKey, {
          tid: currentTeamTid,
          sessionId,
        });
        if (attemptId !== signOutAttemptRef.current) return;
        lockCleared = Boolean(clearRes.ok);
        sessionAlreadyCleared = Boolean(clearRes.alreadyCleared);
      } catch {
        if (attemptId !== signOutAttemptRef.current) return;
        lockCleared = false;
      }

      if (!lockCleared && !sessionAlreadyCleared) {
        setSignOutSyncing(false);
        setSignOutSyncError(
          'Could not clear device lock. Retry, or sign out anyway and ask admin.'
        );
        setSignOutCanAnyway(true);
        return;
      }
      signOutToast = sessionAlreadyCleared
        ? { message: 'Session already cleared', type: 'info' }
        : { message: 'Signed out', type: 'success' };
    } else if (!isBrowserOnline() && hasRemoteBackend() && currentTeamTid) {
      signOutToast = { message: 'Offline: lock kept', type: 'info' };
    }

    setSignOutSyncing(false);
    finishSignOut(undefined, 'blocked', signOutToast, true);
  };

  const handleSignOutAnyway = async () => {
    if (signOutSyncing) return;
    const attemptId = ++signOutAttemptRef.current;
    let signOutToast: { message: string; type: 'info' | 'success' | 'error' } | undefined;
    if (isBrowserOnline() && hasRemoteBackend() && currentTeamTid) {
      setSignOutSyncing(true);
      try {
        const signOutEmail = formEmail || getRememberedTeamInfo()?.email || '';
        const clearRes = await Promise.race([
          clearTeamDeviceLock(signOutEmail, formSecurityKey, {
            tid: currentTeamTid,
            sessionId,
          }).catch(() => null),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2500)),
        ]);
        if (attemptId !== signOutAttemptRef.current) return;
        if (clearRes?.ok) {
          signOutToast = { message: 'Signed out', type: 'success' };
        } else if (clearRes?.alreadyCleared) {
          signOutToast = { message: 'Session already cleared', type: 'info' };
        } else {
          signOutToast = {
            message: 'Lock active; ask admin',
            type: 'info',
          };
        }
      } finally {
        setSignOutSyncing(false);
      }
    } else if (!isBrowserOnline() && hasRemoteBackend() && currentTeamTid) {
      signOutToast = { message: 'Offline: lock kept', type: 'info' };
    }
    if (attemptId !== signOutAttemptRef.current) return;
    finishSignOut(undefined, 'blocked', signOutToast, true);
  };

  const handleCancelSignOut = () => {
    playSound('cancel', 0.22);
    signOutAttemptRef.current += 1;
    setSignOutVisible(false);
    setSignOutSyncing(false);
    setSignOutSyncError('');
    showToast('Stay in battle, trainer!', 'info');
  };

  // Hardware Aux & Power Button Controls
  const handleAuxClick = (btnId: 1 | 2) => {
    if ('vibrate' in navigator) navigator.vibrate(20);

    const el = btnId === 1 ? aux1Ref.current : aux2Ref.current;
    if (el) {
      el.style.background = 'white';
      window.setTimeout(() => {
        if (el) el.style.background = '';
      }, 60);
    }

    if (btnId === 1) {
      const muted = toggleMute();
      if (!muted) playSound('ok', 0.25);
      showToast(muted ? 'Audio Suspended' : 'Audio Active', muted ? 'error' : 'success');
    } else {
      const playing = toggleBgm();
      playSound(playing ? 'ok' : 'cancel', 0.24);
      showToast(playing ? 'BGM Active' : 'BGM Suspended', playing ? 'success' : 'info');
    }
  };

  const toggleCrtPower = () => {
    setIsCrtOn((prev) => {
      const next = !prev;
      playSound(next ? 'powerUp' : 'cancel', 0.28);
      return next;
    });
  };

  const handlePowerTap = () => {
    if (isLoggedIn) {
      if (penaltyVisibleRef.current) {
        playSound('error');
        showToast('Penalty active — wait to finish', 'error');
        return;
      }
      if (!signOutVisible) {
        setSignOutSyncing(false);
        setSignOutSyncError('');
        setSignOutCanAnyway(true);
        setSignOutVisible(true);
        playSound('toggle', 0.25);
      }
    } else {
      playSound('toggle', 0.25);
      showToast('Trainer sign-in required', 'info');
      setCurrentStep(1);
    }
  };

  const clearPowerPress = () => {
    if (powerTimerRef.current !== null) {
      window.clearTimeout(powerTimerRef.current);
      powerTimerRef.current = null;
    }
  };

  // Re-check server epoch gently whenever logged in & returning to Step 2
  useEffect(() => {
    if (!isLoggedIn || currentStep !== 2 || !isBrowserOnline()) return;
    fetchServerGameEpoch()
      .then((serverEpoch) => {
        if (serverEpoch > epoch) {
          resetSessionStateForEpoch(serverEpoch, { clearIdentity: true });
          showToast('New game started!', 'info');
          void retrieveAndCacheStarterPackOnLogin({
            tid: 'GUEST',
            sessionId,
            epoch: serverEpoch,
            forceRefresh: true,
          })
            .then((res) => {
              if (res.summaries.length > 0) {
                setPuzzleSummaries(res.summaries);
                catalogVersionRef.current = res.catalogVersion;
                setUnlockedIds(computeLocalUnlocked(res.summaries, []));
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [isLoggedIn, currentStep, epoch, sessionId, resetSessionStateForEpoch, showToast]);

  // Derived HUD strings
  const hudPointsValue = isLoggedIn ? Math.round(score * 100) / 100 : 0;
  const hudPoints = formatPoints(hudPointsValue);
  const hudTabSwitches = isLoggedIn ? Math.max(0, Math.floor(tabSwitchCount || 0)) : 0;
  const hudTabLimit = isLoggedIn
    ? Math.max(
        0,
        resolveTabSwitchLimitForLevel(
          tabSwitchLimits,
          currentPuzzle?.level,
          currentMissionLevel
        )
      )
    : 0;
  const hudLang = isLoggedIn ? (currentLanguage === 'CPP' ? 'CPP' : 'PY') : '--';
  const hudType =
    isLoggedIn && currentMissionLevel
      ? currentMissionLevel.trim().replace(/[_\s]+/g, '-').toUpperCase()
      : 'SYS';
  const hudTeamLabel = (currentTeam || teamKey).trim();
  const hudTeamName = isLoggedIn
    ? hudTeamLabel.length > 8
      ? `${hudTeamLabel.slice(0, 7)}...`
      : hudTeamLabel
    : 'NO TEAM';
  const currentPuzzleWrongAttempts =
    teamKey && currentPuzzle
      ? Math.max(
          0,
          Math.floor(
            Number(
              getPuzzleNotebook(teamKey)[String(currentPuzzle.id)]?.wrongAttempts ?? 0
            )
          )
        )
      : 0;

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={viewportRef}
        className="pokedex-viewport bg-[#050810] font-mono overflow-x-hidden touch-manipulation"
      >
      <div ref={shellRef} className="pokedex-shell flex flex-col">
        {/* Top Header Section */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 sm:gap-3 mb-1 sm:mb-2.5 px-1 sm:px-2 pt-0.5 sm:pt-1 flex-shrink-0">
          {/* Blue Camera / Pokédex Speaker Orb = Interactive Map Toggle Button */}
          <button
            ref={orbRef}
            type="button"
            disabled={!canUseMapOrb}
            tabIndex={canUseMapOrb ? undefined : -1}
            aria-label={
              !canUseMapOrb
                ? 'Pokédex Scanner Orb'
                : mapOverlayOpen
                  ? 'Close Explorer Map'
                  : 'Open Explorer Map'
            }
            aria-expanded={canUseMapOrb ? mapOverlayOpen : undefined}
            title={
              !canUseMapOrb
                ? undefined
                : mapOverlayOpen
                  ? 'Close Explorer Map'
                  : 'Open Explorer Map'
            }
            onClick={() => {
              if (!canUseMapOrb) return;
              if (mapOverlayOpen) {
                playSound('cancel', 0.22);
                setMapOverlayOpen(false);
                setNewlyUnlockedMapIndices([]);
                setHasUnseenMapUpdate(false);
              } else {
                openExplorerMap();
              }
            }}
            data-speaking={isPokedexSpeaking ? 'true' : 'false'}
            className={`pokedex-speaker-orb${isPokedexSpeaking ? ' is-speaking' : ''}${
              canUseMapOrb ? ' is-map-ready' : ' cursor-default'
            }${canUseMapOrb && mapOverlayOpen ? ' is-map-open' : ''}${
              canUseMapOrb && hasUnseenMapUpdate ? ' has-map-alert' : ''
            }${orbAbsorbPulse ? ' is-orb-absorbing' : ''} justify-self-start w-[clamp(36px,9vmin,58px)] h-[clamp(36px,9vmin,58px)] rounded-full flex items-center justify-center relative flex-shrink-0 bg-transparent border-0 p-0 focus:outline-none`}
          >
            <div className="pokedex-orb-aura absolute -inset-1.5 bg-blue-400/30 rounded-full blur-sm pointer-events-none"></div>
            <div className="pokedex-orb-lens absolute inset-0 rounded-full bg-gradient-to-br from-blue-400 via-blue-500 to-blue-600 border-2 sm:border-[3px] md:border-4 border-white shadow-[inset_0_-4px_8px_rgba(0,0,0,0.3),inset_0_4px_8px_rgba(255,255,255,0.2),0_4px_12px_rgba(0,0,0,0.4)] overflow-hidden">
              <div className="pokedex-orb-core absolute inset-[10%] rounded-full bg-[radial-gradient(circle_at_45%_45%,rgba(255,255,255,0.96)_0%,rgba(165,243,252,0.85)_42%,rgba(34,211,238,0)_78%)] pointer-events-none"></div>
              <div className="absolute inset-0 rounded-full bg-gradient-to-br from-transparent via-blue-300/20 to-transparent"></div>
              <div className="absolute top-[12%] left-[12%] w-[22%] h-[22%] bg-gradient-to-br from-white to-blue-100 rounded-full opacity-75"></div>
              <div className="absolute top-[8%] right-[14%] w-[16%] h-[16%] bg-gradient-to-br from-white/60 to-transparent rounded-full blur-[1px]"></div>
              <div className="absolute inset-[16%] border border-white/30 rounded-full"></div>
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-[14%] h-[14%] bg-white/40 rounded-full blur-[1px]"></div>
              </div>
            </div>
          </button>

          {/* Center Brand Lockup */}
          <div className="brand-lockup justify-self-center flex-shrink-0 text-center flex flex-col justify-center items-center">
            <div className="brand-mark-row">
              <img
                src="/assets/img/pykachu.png"
                alt="Pykachu"
                className="brand-pykachu select-none pointer-events-none"
              />
              <img
                src="/assets/img/go.png"
                alt="Go"
                className="brand-go select-none pointer-events-none"
              />
            </div>
            <p className="brand-tagline text-[9.5px] min-[370px]:text-[10px] sm:text-xs md:text-sm text-slate-200 font-medium text-center whitespace-nowrap truncate">
              Decode Code. Capture Pikachu.
            </p>
          </div>

          {/* Red/Yellow/Green Status LEDs with Black-Glass Global Countdown Below */}
          <div className="justify-self-end self-center pr-0.5 flex flex-col items-center justify-center gap-1 sm:gap-1.5 flex-shrink-0">
            <OfflineIndicator
              isLoggedIn={isLoggedIn}
              syncSummary={syncSummary}
              isFetching={syncBarPhase === 'syncing' || isRegSubmitting || signOutSyncing}
            />
            <div
              id="globalTimerDisplay"
              role="timer"
              aria-live="off"
              aria-label={
                globalTimerConfig.enabled
                  ? `Global countdown timer: ${globalTimerDisplayText}`
                  : 'Global countdown timer off'
              }
              title={
                globalTimerConfig.enabled
                  ? globalTimerStartedAt !== null
                    ? isGlobalTimerExpired
                      ? 'Time is over'
                      : `Time remaining: ${globalTimerDisplayText}`
                    : `Starts on Terminal entry (${globalTimerDisplayText})`
                  : 'Global timer not set'
              }
              className={`global-timer-bezel${timerBezelStatusClass ? ` ${timerBezelStatusClass}` : ''}`}
            >
              {globalTimerDisplayText}
            </div>
          </div>
        </div>

        {/* Main CRT Display Area */}
        <div
          className={`crt-container flex-1 min-h-0${glassImpact ? ' is-glass-impact' : ''}${
            stoneTombWobble ? ' is-stone-tomb-wobble' : ''
          }`}
        >
          <div
            ref={screenRef}
            id="screen"
            className={`crt-screen overflow-hidden relative${
              currentStep === 0 || currentStep === 1 || currentStep === 2 ? ' is-white-glow' : ''
            }${currentStep === 4 ? ' is-step4' : ''}${
              screenGlow ? ' premium-glow' : ''
            }${screenGlitch ? ' glitch-active' : ''}`}
            style={
              isCrtOn
                ? { opacity: 1 }
                : { filter: 'brightness(0) contrast(2)', opacity: 0.1 }
            }
          >
            <ToastContainer toasts={toasts} />

            <canvas
              ref={celebrationCanvasRef}
              id="celebrationCanvas"
              className="absolute inset-0 w-full h-full pointer-events-none z-[100]"
            ></canvas>

            <LoaderSplash booted={booted} />

            {/* Full-Width Minimal Internal Status HUD */}
            <div className="internal-status-bar">
              {/* Left: Static Trainer Identity (Team · Lang · Mission) */}
              <div className="status-hud-identity">
                <div
                  id="statusTeam"
                  className={`status-item status-item-team min-w-0 ${isLoggedIn ? 'is-filled' : 'is-empty'}`}
                  title={isLoggedIn ? hudTeamLabel : 'NO TEAM'}
                >
                  <span id="teamNameInput" className="team-val font-bold">
                    {hudTeamName}
                  </span>
                </div>

                <span className="status-dot" aria-hidden="true">·</span>

                <div
                  id="statusLang"
                  className={`status-item ${isLoggedIn ? 'is-filled' : 'is-empty'}`}
                  title="Language"
                >
                  <span id="teamLangDisplay" className="status-val">
                    {hudLang}
                  </span>
                </div>

                <span className="status-dot" aria-hidden="true">·</span>

                <div
                  id="statusType"
                  className={`status-item status-item-mission ${isLoggedIn ? 'is-filled' : 'is-empty'}`}
                  title="Active Mission"
                >
                  <span id="teamTypeDisplay" className="status-val truncate">
                    {hudType}
                  </span>
                </div>
              </div>

              {/* Right: Live Player Telemetry (TABS | SCORE) */}
              <div className="status-hud-metrics">
                <div
                  id="statusTabSwitches"
                  className={`status-item ${
                    !isLoggedIn
                      ? 'is-empty'
                      : hudTabSwitches === 0
                        ? 'is-filled'
                        : (hudTabLimit > 0 && hudTabSwitches >= hudTabLimit) || hudTabSwitches >= 2
                          ? 'is-tab-danger'
                          : 'is-tab-warn'
                  }`}
                  title={`Tab switches: ${hudTabSwitches}`}
                  aria-label={`Tab switches: ${hudTabSwitches}`}
                >
                  <span className="status-label">TABS</span>
                  <span id="teamTabSwitchesDisplay" className="status-val tabular-nums">
                    {hudTabSwitches}
                  </span>
                </div>

                <div className="status-divider" aria-hidden="true"></div>

                <div
                  id="statusPoints"
                  className={`status-item ${!isLoggedIn || hudPointsValue < 0 ? 'is-empty' : 'is-filled'}`}
                  title="Total Current Score"
                >
                  <span className="status-label">SCORE</span>
                  <span id="teamPointsDisplay" className="status-val tabular-nums">
                    {hudPoints}
                  </span>
                </div>
              </div>

              {(currentStep === 1 || syncBarPhase !== 'idle') && (
                <div className="hud-sync-track" aria-hidden="true">
                  <div
                    className={`hud-sync-bar${
                      syncBarPhase === 'syncing'
                        ? ' is-syncing'
                        : syncBarPhase === 'completing'
                          ? ' is-completing'
                          : ''
                    }`}
                    style={{
                      transform: `scaleX(${syncBarPhase === 'idle' ? 0 : syncBarProgress})`,
                      opacity: syncBarPhase === 'idle' ? 0 : 1,
                    }}
                  />
                </div>
              )}
            </div>

            <div
              data-direction={stepDirection}
              className={`flow-stage${hasStepTransition ? ' has-transition' : ''}${
                isStepTransitioning ? ' is-transitioning' : ''
              }`}
            >
              <Step0Rules
                active={currentStep === 0}
                exiting={exitingStep === 0}
                externalConsentTick={externalConsentTick}
                onOpenLegalDoc={(tab) => setLegalModalTab(tab)}
                onBlockedSubmit={() => {
                  showToast('Not working — tick box!', 'error');
                }}
                onAccept={() => {
                  playSound('ok');
                  // Save privacy consent to localStorage
                  try {
                    localStorage.setItem(STORAGE_KEYS.privacyConsentGiven, '1');
                    localStorage.setItem(STORAGE_KEYS.privacyConsentTimestamp, String(Date.now()));
                  } catch {
                    // ignore storage errors
                  }
                  setCurrentStep(1);
                }}
              />

              <Step1Login
                active={currentStep === 1}
                exiting={exitingStep === 1}
                email={formEmail}
                onEmailChange={setFormEmail}
                securityKey={formSecurityKey}
                onSecurityKeyChange={setFormSecurityKey}
                language={formLanguage}
                onLanguageChange={setFormLanguage}
                missionLevel={formMissionLevel}
                onMissionLevelChange={setFormMissionLevel}
                config={config}
                feedback={regFeedback}
                shakeField={regShakeField}
                isSubmitting={isRegSubmitting}
                onSubmit={handleStep1Submit}
                onOpenLegalDoc={(tab) => setLegalModalTab(tab)}
              />

              <Suspense fallback={null}>
                {(isLoggedIn || currentStep === 2 || exitingStep === 2) && (
                  <Step2Scanner
                    active={currentStep === 2}
                    exiting={exitingStep === 2}
                    timerExpired={isGlobalTimerRestricted}
                    canOpenMap={canUseMapOrb}
                    isMapComplete={mapUnlockState.isComplete}
                    mapUnlockedCount={mapUnlockState.unlockedCount}
                    onOpenMap={openExplorerMap}
                    onScanResult={handleScanResult}
                    onShowToast={showToast}
                    onOpenCameraGuide={(reason) =>
                      setCameraGuideState({ visible: true, reason })
                    }
                  />
                )}

                {(currentStep === 'startcode' || exitingStep === 'startcode') && (
                  <StartCodeStep
                    active={currentStep === 'startcode'}
                    exiting={exitingStep === 'startcode'}
                    lockedPuzzle={urlLockedPuzzle}
                    unlockCode={unlockCode}
                    onUnlockCodeChange={setUnlockCode}
                    feedback={unlockFeedback}
                    shakeInput={unlockShake}
                    onSubmit={handleUnlockSubmit}
                    onBack={() => setCurrentStep(2)}
                  />
                )}

                {(isLoggedIn || currentStep === 3 || exitingStep === 3) && (
                  <Step3Puzzle
                    active={currentStep === 3}
                    exiting={exitingStep === 3}
                    puzzle={currentPuzzle}
                    questionText={getPuzzleQuestion(currentPuzzle, currentLanguage)}
                    puzzleStartMs={puzzleStartMs}
                    answerValue={answerValue}
                    onAnswerChange={setAnswerValue}
                    onSubmitAnswer={handleSubmitAnswer}
                    shakeAnswer={answerShake}
                    answerInputRef={answerInputRef}
                    hasHint={puzzleHasHint(currentPuzzle)}
                    hintRequestOpen={hintRequestOpen}
                    hintPenaltyOpen={hintPenaltyOpen}
                    hintPenaltySeconds={hintPenaltySeconds}
                    hintPenaltyRingIteration={hintPenaltyRingIteration}
                    hintScreenActive={hintScreenActive}
                    hintFocusLost={hintFocusLost}
                    hintDisplayOpen={hintDisplayOpen}
                    hintText={
                      currentPuzzle && typeof currentPuzzle.hint === 'string'
                        ? currentPuzzle.hint
                        : ''
                    }
                    onRequestHint={handleRequestHint}
                    onConfirmHintRequest={handleConfirmHintRequest}
                    onCancelHintRequest={handleCancelHintRequest}
                    onCloseHintPopup={() => {
                      setHintDisplayOpen(false);
                      window.requestAnimationFrame(() => {
                        answerInputRef.current?.focus();
                      });
                    }}
                    wrongAttempts={currentPuzzleWrongAttempts}
                    canUseExit={canUseExitForPuzzle(currentPuzzle, isLoggedIn ? score : 0)}
                  />
                )}

                {(currentStep === 4 || exitingStep === 4) && (
                  <Step4Success
                    active={currentStep === 4}
                    exiting={exitingStep === 4}
                    puzzle={currentPuzzle}
                    nextPuzzles={nextPuzzles}
                    missionLevel={currentMissionLevel}
                    revealKey={revealKey}
                    isLoggedIn={isLoggedIn}
                    isExit={lastSolveExit}
                    isRepeatSolve={lastSolveRepeat || lastSolveRepeatPenaltyPoints > 0}
                    repeatPenaltyPoints={lastSolveRepeatPenaltyPoints}
                    canOpenMap={canUseMapOrb}
                    isMapComplete={mapUnlockState.isComplete}
                    hasMapReward={
                      Boolean(lastMapRewardEvent) ||
                      (Boolean(currentPuzzle) &&
                        resolveEffectiveRevealMode(currentPuzzle) === 'map_celebration')
                    }
                    mapUnlockedCount={mapUnlockState.unlockedCount}
                    onOpenMap={openExplorerMap}
                    onPokemonBallOpen={(key, stageEl) => {
                      ballOpenStageElRef.current = stageEl;
                      setBallOpenedMapRevealKey(key);
                    }}
                    onPokemonRevealComplete={(key, stageEl) => {
                      ballOpenStageElRef.current = stageEl;
                      setPokemonRevealCompletedKey(key);
                    }}
                    onShowToast={showToast}
                    celebrationCanvasRef={celebrationCanvasRef}
                    screenRef={screenRef}
                    onContinueToQRScan={handleContinueToQRScan}
                  />
                )}
              </Suspense>
            </div>

            <Suspense fallback={null}>
              {penaltyVisible && (
                <PenaltyOverlay
                  visible={penaltyVisible}
                  seconds={penaltySeconds}
                  totalSeconds={penaltyTotalSeconds}
                  ringIteration={penaltyRingIteration}
                  screenActive={penaltyScreenActive}
                  resetCount={penaltyResetCount}
                  onInteract={() => {
                    if (!document.hidden) {
                      wasAwayRef.current = false;
                      setPenaltyScreenActive(true);
                      setHintScreenActive(true);
                    }
                  }}
                />
              )}

              {activeMeme !== null && (
                <MemePlayerOverlay
                  meme={activeMeme}
                  onClose={() => setActiveMeme(null)}
                  onShowToast={showToast}
                />
              )}

              {signOutVisible && (
                <SignOutOverlay
                  visible={signOutVisible}
                  teamName={currentTeam}
                  syncing={signOutSyncing}
                  syncError={signOutSyncError}
                  canSignOutAnyway={signOutCanAnyway}
                  onConfirm={handleConfirmSignOut}
                  onSignOutAnyway={handleSignOutAnyway}
                  onCancel={handleCancelSignOut}
                />
              )}

              {cameraGuideState.visible && (
                <CameraGuideOverlay
                  visible={cameraGuideState.visible}
                  reason={cameraGuideState.reason}
                  onClose={() =>
                    setCameraGuideState((prev) => ({ ...prev, visible: false }))
                  }
                  onShowToast={showToast}
                />
              )}

              {canUseMapOrb && mapOverlayOpen && (
                <MapOverlay
                  visible={mapOverlayOpen}
                  unlockState={mapUnlockState}
                  newlyUnlockedIndices={newlyUnlockedMapIndices}
                  onClose={() => {
                    setMapOverlayOpen(false);
                    setHasUnseenMapUpdate(false);
                    setNewlyUnlockedMapIndices([]);
                  }}
                />
              )}
            </Suspense>

            {legalModalTab !== null && (
              <LegalDocsPage
                initialTab={legalModalTab}
                mode="modal"
                onClose={handleCloseLegalModal}
                onAgreeAndReturn={
                  currentStep === 0 && initialLegalRoute === null
                    ? () => {
                        setExternalConsentTick((n) => n + 1);
                        handleCloseLegalModal();
                      }
                    : undefined
                }
              />
            )}

            {installGuideState.visible && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Install Offline App"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    playSound('cancel', 0.2);
                    setInstallGuideState((prev) => ({ ...prev, visible: false }));
                  }
                }}
                className="absolute inset-0 z-[175] flex items-center justify-center bg-[#070b14]/92 p-3 sm:p-4 overscroll-contain"
              >
                <div className="w-full max-w-xs max-h-full overflow-y-auto rounded-xl border border-blue-500/40 bg-slate-950 p-4 sm:p-5 text-left shadow-2xl">
                  <div className="flex items-center gap-2 mb-2">
                    <AppIcon name="install_mobile" className="text-xl text-blue-400" />
                    <h3 className="font-pixel text-[11px] sm:text-xs text-blue-300 uppercase">
                      Install Offline App
                    </h3>
                  </div>
                  {installGuideState.isIOS ? (
                    <p className="text-xs text-slate-300 leading-relaxed">
                      1. Tap the <strong className="text-white">Share</strong> icon in Safari&apos;s toolbar.
                      <br />
                      2. Scroll down and select <strong className="text-white">Add to Home Screen</strong>.
                    </p>
                  ) : (
                    <p className="text-xs text-slate-300 leading-relaxed">
                      1. Open your browser menu (<strong className="text-white">⋮</strong>) or click the{' '}
                      <strong className="text-white">Install</strong> icon in the address bar.
                      <br />
                      2. Select <strong className="text-white">Install Pykachu Go</strong> /{' '}
                      <strong className="text-white">Add to Home Screen</strong>.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      playSound('ok', 0.25);
                      setInstallGuideState((prev) => ({ ...prev, visible: false }));
                    }}
                    className="btn-pokedex mt-4 w-full"
                  >
                    GOT IT
                  </button>
                </div>
              </div>
            )}
          </div>
          <WrongAnswerGlassFx
            active={currentStep === 3}
            burstKey={wrongFxBurstKey}
            element={resolveMissionElement(
              currentMissionLevel,
              currentPuzzle?.pokemonId,
              currentPuzzle?.level,
              currentPuzzle?.attackId
            )}
            pokemonId={currentPuzzle?.pokemonId}
          />
        </div>

        {/* Compact Auxiliary Interface */}
        <div className="flex justify-between items-center mt-1 sm:mt-1.5 px-1 sm:px-1.5 flex-shrink-0 gap-1.5 sm:gap-2">
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              id="aux-btn-1"
              onClick={() => handleAuxClick(1)}
              aria-label={`Audio toggle button (${getMuted() ? 'muted' : 'active'})`}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer focus:outline-none group"
            >
              <span
                ref={aux1Ref}
                className="pokedex-button-bar block w-9 h-3.5 sm:w-12 sm:h-4 bg-slate-800 rounded-full shadow-lg group-hover:bg-slate-700 transition-colors"
              />
            </button>
            <button
              type="button"
              id="aux-btn-2"
              onClick={() => handleAuxClick(2)}
              aria-label="BGM toggle button"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer focus:outline-none group"
            >
              <span
                ref={aux2Ref}
                className="pokedex-button-bar block w-9 h-3.5 sm:w-12 sm:h-4 bg-slate-800 rounded-full shadow-lg group-hover:bg-slate-700 transition-colors"
              />
            </button>
          </div>

          <div className="flex items-center justify-center gap-1.5 min-w-0">
            <PWAInstallButton
              onOpenGuide={(isIOS) => setInstallGuideState({ visible: true, isIOS })}
            />
          </div>

          <button
            type="button"
            id="power-button"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center bg-transparent border-0 p-0 group focus:outline-none cursor-pointer shrink-0"
            aria-label="Sign in/out status (hold for power)"
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              powerLongPressedRef.current = false;
              clearPowerPress();
              powerTimerRef.current = window.setTimeout(() => {
                powerLongPressedRef.current = true;
                toggleCrtPower();
              }, 650);
            }}
            onPointerUp={() => {
              clearPowerPress();
              if (powerLongPressedRef.current) {
                powerLongPressedRef.current = false;
                return;
              }
              handlePowerTap();
            }}
            onPointerCancel={clearPowerPress}
            onPointerLeave={clearPowerPress}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              handlePowerTap();
            }}
          >
            <span className="pokedex-button-alt w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center">
              <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-slate-900 shadow-inner flex items-center justify-center group-active:scale-95 transition-transform">
                <span
                  id="power-led"
                  className={`block w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full ${
                    isLoggedIn ? 'session-on' : 'session-idle'
                  } transition-all`}
                />
              </span>
            </span>
          </button>
        </div>
      </div>

      <PortraitLockOverlay />

      <Suspense fallback={null}>
        {currentStep === 4 &&
          isLoggedIn &&
          canUseMapOrb &&
          !lastSolveExit &&
          !lastSolveRepeat &&
          lastSolveRepeatPenaltyPoints <= 0 &&
          !mapOverlayOpen &&
          ballOpenedMapRevealKey === revealKey &&
          pokemonRevealCompletedKey === revealKey &&
          completedDustRevealKey !== revealKey &&
          (Boolean(lastMapRewardEvent) ||
            (Boolean(currentPuzzle) &&
              resolveEffectiveRevealMode(currentPuzzle) === 'map_celebration')) && (
            <MapDustTransferOverlay
              active
              revealKey={revealKey}
              mapRewardEvent={lastMapRewardEvent}
              unlockedIndices={mapUnlockState.unlockedIndices}
              isMapCelebration={
                Boolean(currentPuzzle) &&
                resolveEffectiveRevealMode(currentPuzzle) === 'map_celebration'
              }
              screenRef={screenRef}
              pokeballStageRef={ballOpenStageElRef}
              orbRef={orbRef}
              onOrbAbsorb={() => {
                setHasUnseenMapUpdate(true);
                setOrbAbsorbPulse(true);
                if (orbAbsorbTimerRef.current !== null) {
                  window.clearTimeout(orbAbsorbTimerRef.current);
                }
                orbAbsorbTimerRef.current = window.setTimeout(() => {
                  orbAbsorbTimerRef.current = null;
                  setOrbAbsorbPulse(false);
                }, 720);
              }}
              onComplete={() => setCompletedDustRevealKey(revealKey)}
            />
          )}
      </Suspense>
      </div>
    </MotionConfig>
  );
};
