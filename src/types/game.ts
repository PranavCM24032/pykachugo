export type LanguageCode = 'PYTHON' | 'CPP';
export type FirestoreLanguage = 'PYTHON' | 'C++';
export type StepId = 0 | 1 | 2 | 'startcode' | 3 | 4;
export type RevealMode = 'start' | 'normal' | 'mini_celebration' | 'map_celebration' | 'end_celebration';
export type MapRewardMode = 'none' | 'fragment' | 'complete';

export const MAX_PUZZLE_ID = 100_000_000_000;
export const MAX_POKEMON_ID = 100_000_000_000;

export interface PuzzleSummary {
  id: number;
  linkid: string;
  badgeId?: number;
  nextPuzzleId: number[];
  requiresStartCode?: boolean;
  locationClue: string;
  level: number;
  points: number;
  hasHint?: boolean;
  hintPenalty?: number;
  tabSwitchPenaltySeconds?: number;
  pokemonId: number;
  pokemonName: string;
  attackId?: number;
  revealMode?: RevealMode;
  mapReward?: MapRewardMode;
}

export interface Puzzle extends PuzzleSummary {
  questionPython: string;
  questionCpp: string;
  answer: string;
  answerDigest?: string;
  startCode?: string;
  startCodeDigest?: string;
  hint?: string | boolean;
  hintUsed?: boolean;
  isCustom?: boolean;
}

export interface TeamEntry {
  team: string;
  securityKey: string;
  tid: string;
  email?: string;
  emails?: string[];
  team_members: string[];
  isCustom?: boolean;
  isBlocked?: boolean;
  blockedReason?: string;
  blockedAt?: string | null;
  deviceLocked?: boolean;
  lockedDeviceTag?: string;
  deviceLockedAt?: string | null;
  multiDeviceAttempts?: number;
  lastMultiDeviceAt?: string | null;
}

export interface MemeEntry {
  memeid: string;
  ytlink: string;
  starttime: number;
  endtime: number;
  isCustom?: boolean;
}

export interface SelectOption {
  value: string;
  label: string;
  icon?: string;
}

export interface MissionGroup {
  label: string;
  level: string;
  labelClass?: string;
  missions: SelectOption[];
}

export interface GameConfig {
  languages: SelectOption[];
  missionTypes: SelectOption[];
  missionGroups: MissionGroup[];
}

export interface PuzzleNotebookEntry {
  puzzleId: number;
  linkid: string;
  level: number | string;
  startedAt: number;
  unlockedAt: number | null;
  scanCount: number;
  wrongAttempts: number;
  hintsUsed: number;
  tabSwitches: number;
  solvedAt: number | null;
  dirty: boolean;
  lastActivityAt: number;
  pendingEventId?: string;
}

export interface ToastMessage {
  id: string;
  message: string;
  type: 'info' | 'success' | 'error';
}

export type PuzzleEventAction =
  | 'REGISTRATION'
  | 'SUMMARY'
  | 'SOLVED'
  | 'PUZZLE_ABANDONED'
  | 'WRONG_ATTEMPT'
  | 'HINT_USED'
  | 'PENALTY_TRIGGERED'
  | 'REPEAT_ENTRY'
  | 'QR_SCANNED'
  | 'QR_BLOCKED'
  | 'PUZZLE_UNLOCKED'
  | 'UNLOCK_FAILED';

export type PuzzleEventStatus =
  | 'REGISTERED'
  | 'ACTIVE'
  | 'SOLVED'
  | 'REPEAT_SOLVE'
  | 'EXIT'
  | 'UNSOLVED'
  | 'ABANDONED'
  | 'BLOCKED';

export interface PersistedPenaltySnapshot {
  visible: boolean;
  remainingMs: number;
  totalSeconds: number;
  ringIteration: number;
  resetCount: number;
  updatedAt?: number;
}

export interface GlobalTimerConfig {
  enabled: boolean;
  durationSeconds: number;
  session?: number;
  updatedAtMs?: number | null;
  updatedAt?: string | null;
}

export interface MapConfig {
  enabled: boolean;
  totalFragments: number;
  partPuzzleIds?: number[][];
  fullMapPuzzleIds?: number[];
  updatedAt?: string | null;
}

export interface PersistedGameplayState {
  notebook?: Record<string, PuzzleNotebookEntry>;
  penalty?: PersistedPenaltySnapshot | null;
  lastSolveExit?: boolean;
  lastSolveRepeat?: boolean;
  lastSolveRepeatPenaltyPoints?: number;
  activeRepeatAnchor?: { puzzleId: number; amount: number; anchorId: string } | null;
  revealKey?: number;
  answerDraft?: string;
  globalTimerStartedAt?: number | null;
  globalTimerSession?: number;
  collectedMapPuzzles?: number[];
  unlockedMapParts?: number[];
  mapCompleted?: boolean;
  updatedAtClient?: number;
}

export interface TeamProgressDoc {
  tid: string;
  teamName: string;
  email?: string;
  mission: string;
  language: FirestoreLanguage;
  sessionId: string;
  score: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
  currentPuzzle: number;
  tabSwitches: number;
  totalSolveSeconds?: number;
  stateVersion?: number;
  currentStep?: StepId;
  starterRootId?: number;
  starterKeyDigest?: string;
  gameplayState?: PersistedGameplayState;
  timerStartedAt?: number | null;
  timerOffsetSeconds?: number;
  timerSession?: number;
  epoch: number;
  registeredAt?: string;
  updatedAt?: string;
}

export const STORAGE_KEYS = {
  hintState: 'pykachuHintState',
  gameState: 'pykachuGameState',
  teamInfo: 'pykachuTeam',
  scoreState: 'pykachuScoreState',
  gameEpoch: 'pykachuGameEpoch',
  puzzleNotebook: 'pykachuPuzzleNotebook',
  catalogCache: 'pykachuCatalogCache_v1',
  teamsCache: 'pykachuTeamsCache_v1',
  localCatalogOverrides: 'pykachuLocalCatalogOverrides_v1',
  localLogs: 'pykachuLocalTelemetryLogs_v1',
  localTeamProgress: 'pykachuLocalTeamProgress_v1',
  pendingSyncQueue: 'pykachuPendingSyncQueue_v1',
  adminsCache: 'pykachuAdminsCache_v1',
  adminSessionKey: 'pykachuAdminSessionKey',
  signedOutLock: 'pykachuSignedOutLock_v1',
  signedOutResume: 'pykachuSignedOutResume_v1',
  deviceId: 'pykachu_device_id_v1',
  globalTimerConfig: 'pykachu_global_timer_v1',
  globalTimerTeamStart: 'pykachu_global_timer_team_start_v1',
  globalTimerTeamOffsets: 'pykachu_team_timer_offsets_v1',
  mapConfig: 'pykachu_map_config_v1',
  privacyConsentGiven: 'pykachuPrivacyConsentGiven_v1',
  privacyConsentTimestamp: 'pykachuPrivacyConsentTimestamp_v1',
} as const;

export const HINT_SETTINGS = {
  defaultPenalty: 60,
  hintRequestTimeout: 30,
} as const;

export type RegistrationSyncStatus = 'draft' | 'pending' | 'syncing' | 'synced' | 'failed';
export type SubmissionSyncStatus = 'pending' | 'syncing' | 'synced' | 'failed';

export interface CachedRegistrationRecord {
  registrationId: string;
  tid: string;
  teamName: string;
  email: string;
  language: LanguageCode;
  mission: string;
  sessionId: string;
  sessionToken?: string;
  epoch: number;
  isValidated: boolean;
  status: RegistrationSyncStatus;
  retryCount: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
  syncedAt?: number;
}

export interface CachedSubmissionRecord {
  submissionId: string;
  dedupeKey: string;
  kind: 'SOLVE' | 'EVENT';
  action: PuzzleEventAction;
  tid: string;
  teamName: string;
  email?: string;
  mission: string;
  language: FirestoreLanguage;
  sessionId: string;
  epoch: number;
  puzzleId: number;
  linkid: string;
  level: number;
  levelTag: 'REG' | 'L1' | 'L2' | 'L3';
  submittedAnswer?: string;
  starterCode?: string;
  repeat: boolean;
  isExit?: boolean;
  pointsDelta: number;
  newScore: number;
  solved: number[];
  unlocked: number[];
  hintsUsed: number[];
  tabSwitchesTotal: number;
  wrongAttempts: number;
  tabSwitches: number;
  hintUsed: boolean;
  scanCount: number;
  pointsLost?: number;
  solveSeconds?: number;
  logId?: string;
  statusValue: PuzzleEventStatus | '';
  progressPatch?: Partial<{
    hintsUsed: number[];
    tabSwitches: number;
    currentPuzzle: number;
  }>;
  supabaseLog?: Record<string, unknown>;
  supabaseProgress?: TeamProgressDoc;
  status: SubmissionSyncStatus;
  retryCount: number;
  nextRetryAt: number;
  lastError?: string;
  createdAt: number;
  syncedAt?: number;
}

export interface CatalogCacheMeta {
  metaKey: string;
  epoch: number;
  catalogVersion: number;
  puzzleCount: number;
  memeCount: number;
  teamTid: string;
  fetchedAt: number;
  expiresAt: number;
  verifiedStorage: boolean;
  isPartialCatalog?: boolean;
  loadedRoots?: number[];
}

export interface SyncStatusSummary {
  online: boolean;
  storageBackend: 'indexeddb' | 'memory-fallback';
  pendingCount: number;
  syncingCount: number;
  failedCount: number;
  syncedCount: number;
  catalogSyncing: boolean;
  registrationStatus: RegistrationSyncStatus | null;
  registrationError?: string;
  lastSyncError?: string;
  lastSyncedAt?: number;
}

