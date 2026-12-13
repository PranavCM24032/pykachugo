import type { MapConfig, MapRewardMode, PuzzleSummary } from '../types/game';

export const MAP_IMAGE_PATH = '/assets/img/map.png';
export const MAP_IMAGE_WIDTH = 975;
export const MAP_IMAGE_HEIGHT = 544;
export const MAP_IMAGE_ASPECT_RATIO = '975 / 544';

export const MIN_MAP_FRAGMENTS = 1;
export const MAX_MAP_FRAGMENTS = 20;
const DEFAULT_MAP_FRAGMENTS = 6;

export const DEFAULT_MAP_CONFIG: MapConfig = {
  enabled: false,
  totalFragments: DEFAULT_MAP_FRAGMENTS,
  partPuzzleIds: Array.from({ length: DEFAULT_MAP_FRAGMENTS }, () => []),
  fullMapPuzzleIds: [],
  updatedAt: null,
};

export interface MapTileRect {
  index: number;
  topPct: number;
  leftPct: number;
  widthPct: number;
  heightPct: number;
}

export interface MapRewardEvent {
  kind: 'fragment' | 'complete';
  puzzleId: number;
  unlockedCount: number;
  totalFragments: number;
  newlyUnlockedIndices: number[];
  previewRect: MapTileRect | null;
}

export interface MapUnlockState {
  enabled: boolean;
  totalFragments: number;
  collectedCount: number;
  unlockedCount: number;
  isComplete: boolean;
  rects: MapTileRect[];
  unlockedIndices: number[];
  lockedIndices: number[];
}

export function clampTotalMapFragments(raw: unknown, fallback = DEFAULT_MAP_FRAGMENTS): number {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return Math.max(MIN_MAP_FRAGMENTS, Math.min(MAX_MAP_FRAGMENTS, fallback));
  }
  const num = Math.trunc(Number(raw));
  if (!Number.isFinite(num)) {
    return Math.max(MIN_MAP_FRAGMENTS, Math.min(MAX_MAP_FRAGMENTS, fallback));
  }
  return Math.max(MIN_MAP_FRAGMENTS, Math.min(MAX_MAP_FRAGMENTS, num));
}

export function parsePuzzleIdArrayInput(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return normalizeCollectedPuzzleIds(raw);
  }
  if (typeof raw !== 'string') return [];
  const matches = raw.match(/\d+/g);
  if (!matches) return [];
  return normalizeCollectedPuzzleIds(matches.map((token) => Number(token)));
}

export function normalizePartPuzzleIds(
  raw: unknown,
  totalFragments: number
): number[][] {
  const count = clampTotalMapFragments(totalFragments, DEFAULT_MAP_FRAGMENTS);
  const out: number[][] = Array.from({ length: count }, () => []);
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < count && i < raw.length; i++) {
    out[i] = parsePuzzleIdArrayInput(raw[i]);
  }
  return out;
}

export function normalizeUnlockedMapParts(
  raw: unknown,
  totalFragments: number
): number[] {
  if (!Array.isArray(raw)) return [];
  const count = clampTotalMapFragments(totalFragments, DEFAULT_MAP_FRAGMENTS);
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const idx = Math.floor(Number(item));
    if (Number.isSafeInteger(idx) && idx >= 0 && idx < count && !seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  return out.sort((a, b) => a - b);
}

export function formatPuzzleIdArrayInput(ids: number[]): string {
  return normalizeCollectedPuzzleIds(ids).join(', ');
}

export function normalizeMapConfig(raw: unknown): MapConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!obj) {
    return {
      ...DEFAULT_MAP_CONFIG,
      partPuzzleIds: Array.from({ length: DEFAULT_MAP_FRAGMENTS }, () => []),
      fullMapPuzzleIds: [],
    };
  }
  const enabled = Boolean(obj.enabled);
  const totalFragments = clampTotalMapFragments(obj.totalFragments, DEFAULT_MAP_FRAGMENTS);
  const partPuzzleIds = normalizePartPuzzleIds(
    obj.partPuzzleIds ?? obj.part_puzzle_ids,
    totalFragments
  );
  const fullMapPuzzleIds = parsePuzzleIdArrayInput(
    obj.fullMapPuzzleIds ?? obj.full_map_puzzle_ids
  );
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : null;
  return {
    enabled,
    totalFragments,
    partPuzzleIds,
    fullMapPuzzleIds,
    updatedAt,
  };
}

export function normalizeMapReward(raw: unknown): MapRewardMode | undefined {
  if (raw === undefined || raw === null) return undefined;
  const norm = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!norm) return undefined;
  if (norm === 'none' || norm === 'no' || norm === 'false' || norm === '0' || norm === 'off') {
    return 'none';
  }
  if (
    norm === 'fragment' ||
    norm === 'yes' ||
    norm === 'true' ||
    norm === '1' ||
    norm === 'piece' ||
    norm === 'part' ||
    norm === 'shard' ||
    norm === 'unlock' ||
    norm === 'unlock_fragment'
  ) {
    return 'fragment';
  }
  if (
    norm === 'complete' ||
    norm === 'completed' ||
    norm === 'full' ||
    norm === 'full_map' ||
    norm === 'map_complete' ||
    norm === 'finish'
  ) {
    return 'complete';
  }
  return undefined;
}

export function resolveEffectiveMapReward(
  puzzle?: Pick<PuzzleSummary, 'mapReward'> | null
): MapRewardMode {
  return normalizeMapReward(puzzle?.mapReward) ?? 'none';
}

export function getLinkedPartIndicesForPuzzle(
  mapConfig: MapConfig,
  puzzleId: number
): number[] {
  const pid = Math.floor(Number(puzzleId));
  if (!Number.isSafeInteger(pid) || pid < 1) return [];
  const parts = normalizePartPuzzleIds(
    mapConfig.partPuzzleIds,
    mapConfig.totalFragments
  );
  const indices: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].includes(pid)) {
      indices.push(i);
    }
  }
  return indices;
}

export function isPuzzleInFullMapList(
  mapConfig: MapConfig,
  puzzleId: number
): boolean {
  const pid = Math.floor(Number(puzzleId));
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  const fullIds = parsePuzzleIdArrayInput(mapConfig.fullMapPuzzleIds);
  return fullIds.includes(pid);
}

/**
 * Seamlessly partitions the entire 100% x 100% map canvas into `N` rectangular tiles
 * (for any `N` in 1..20) with zero overlaps and zero gaps, ordered outward from
 * the bottom-left start toward the top-right destination.
 */
export function computeMapTileRects(totalFragments: number): MapTileRect[] {
  const n = clampTotalMapFragments(totalFragments, DEFAULT_MAP_FRAGMENTS);
  const rows = n <= 2 ? 1 : n <= 6 ? 2 : n <= 12 ? 3 : 4;
  const baseCols = Math.floor(n / rows);
  const extraRows = n % rows;

  const rawRects: Array<{
    topPct: number;
    leftPct: number;
    widthPct: number;
    heightPct: number;
    score: number;
  }> = [];

  for (let rowFromTop = 0; rowFromTop < rows; rowFromTop++) {
    const rowFromBottom = rows - 1 - rowFromTop;
    const colsInRow = baseCols + (rowFromBottom < extraRows ? 1 : 0);
    const topPct = (rowFromTop * 100) / rows;
    const heightPct = 100 / rows;

    for (let col = 0; col < colsInRow; col++) {
      const leftPct = (col * 100) / colsInRow;
      const widthPct = 100 / colsInRow;
      const centerX = leftPct + widthPct / 2;
      const centerY = topPct + heightPct / 2;
      // Normalized diagonal progression from bottom-left (0, 100) toward top-right (100, 0)
      const score = centerX / 100 + (100 - centerY) / 100;
      rawRects.push({ topPct, leftPct, widthPct, heightPct, score });
    }
  }

  rawRects.sort((a, b) => {
    const diff = a.score - b.score;
    if (Math.abs(diff) > 0.0001) return diff;
    return a.leftPct - b.leftPct;
  });

  return rawRects.map((r, index) => ({
    index,
    topPct: r.topPct,
    leftPct: r.leftPct,
    widthPct: r.widthPct,
    heightPct: r.heightPct,
  }));
}

export function normalizeCollectedPuzzleIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const id = Math.floor(Number(item));
    if (Number.isSafeInteger(id) && id >= 1 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out.sort((a, b) => a - b);
}

export function computeMapUnlockState(params: {
  mapConfig: MapConfig;
  collectedPuzzleIds: number[];
  unlockedParts?: number[];
  mapCompleted: boolean;
}): MapUnlockState {
  const totalFragments = clampTotalMapFragments(params.mapConfig.totalFragments, DEFAULT_MAP_FRAGMENTS);
  const rects = computeMapTileRects(totalFragments);
  const collected = normalizeCollectedPuzzleIds(params.collectedPuzzleIds);
  const partPuzzleIds = normalizePartPuzzleIds(params.mapConfig.partPuzzleIds, totalFragments);
  const fullMapPuzzleIds = parsePuzzleIdArrayInput(params.mapConfig.fullMapPuzzleIds);
  const collectedSet = new Set<number>(collected);

  const unlockedSet = new Set<number>(
    normalizeUnlockedMapParts(params.unlockedParts, totalFragments)
  );

  // Unlock every specific part linked to any collected puzzle ID
  const mappedPuzzleIds = new Set<number>();
  for (let partIdx = 0; partIdx < totalFragments; partIdx++) {
    for (const pid of partPuzzleIds[partIdx]) {
      mappedPuzzleIds.add(pid);
      if (collectedSet.has(pid)) {
        unlockedSet.add(partIdx);
      }
    }
  }

  const triggeredFullByPuzzle = fullMapPuzzleIds.some((pid) => collectedSet.has(pid));

  // Backward-compatible sequential fallback only when unlockedParts is omitted (e.g. legacy callers/tests)
  if (params.unlockedParts === undefined) {
    const unmappedCollectedCount = collected.filter(
      (pid) => !mappedPuzzleIds.has(pid) && !fullMapPuzzleIds.includes(pid)
    ).length;
    let remainingToAssign = unmappedCollectedCount;
    for (let i = 0; i < totalFragments && remainingToAssign > 0; i++) {
      if (!unlockedSet.has(i)) {
        unlockedSet.add(i);
        remainingToAssign -= 1;
      }
    }
  }

  const isComplete =
    Boolean(params.mapCompleted) ||
    triggeredFullByPuzzle ||
    unlockedSet.size >= totalFragments;

  if (isComplete) {
    for (let i = 0; i < totalFragments; i++) {
      unlockedSet.add(i);
    }
  }

  const unlockedIndices: number[] = [];
  const lockedIndices: number[] = [];
  for (let i = 0; i < totalFragments; i++) {
    if (unlockedSet.has(i)) unlockedIndices.push(i);
    else lockedIndices.push(i);
  }

  return {
    enabled: Boolean(params.mapConfig.enabled),
    totalFragments,
    collectedCount: collected.length,
    unlockedCount: unlockedIndices.length,
    isComplete,
    rects,
    unlockedIndices,
    lockedIndices,
  };
}

export function resolvePuzzleMapUnlockEffects(params: {
  mapConfig: MapConfig;
  puzzleId: number;
  puzzleMapReward?: MapRewardMode | null;
  puzzleRevealMode?: PuzzleSummary['revealMode'];
  collectedPuzzleIds: number[];
  unlockedParts?: number[];
  mapCompleted: boolean;
}): {
  hasReward: boolean;
  effectiveReward: MapRewardMode;
  nextCollectedPuzzleIds: number[];
  nextUnlockedParts: number[];
  nextMapCompleted: boolean;
  newlyUnlockedIndices: number[];
  event: MapRewardEvent | null;
} {
  const pid = Math.floor(Number(params.puzzleId));
  const currentCollected = normalizeCollectedPuzzleIds(params.collectedPuzzleIds);
  const currentUnlockedParts = normalizeUnlockedMapParts(
    params.unlockedParts,
    params.mapConfig.totalFragments
  );

  if (!params.mapConfig.enabled || !Number.isSafeInteger(pid) || pid < 1) {
    return {
      hasReward: false,
      effectiveReward: 'none',
      nextCollectedPuzzleIds: currentCollected,
      nextUnlockedParts: currentUnlockedParts,
      nextMapCompleted: Boolean(params.mapCompleted),
      newlyUnlockedIndices: [],
      event: null,
    };
  }

  const linkedIndices = getLinkedPartIndicesForPuzzle(params.mapConfig, pid);
  const inFullList = isPuzzleInFullMapList(params.mapConfig, pid);
  const explicitReward = resolveEffectiveMapReward({
    mapReward: params.puzzleMapReward ?? undefined,
  });

  let effectiveReward: MapRewardMode = 'none';
  if (inFullList || explicitReward === 'complete' || params.puzzleRevealMode === 'map_celebration') {
    effectiveReward = 'complete';
  } else if (linkedIndices.length > 0 || explicitReward === 'fragment') {
    effectiveReward = 'fragment';
  }

  if (effectiveReward === 'none' || currentCollected.includes(pid)) {
    return {
      hasReward: false,
      effectiveReward,
      nextCollectedPuzzleIds: currentCollected,
      nextUnlockedParts: currentUnlockedParts,
      nextMapCompleted: Boolean(params.mapCompleted),
      newlyUnlockedIndices: [],
      event: null,
    };
  }

  const beforeState = computeMapUnlockState({
    mapConfig: params.mapConfig,
    collectedPuzzleIds: currentCollected,
    unlockedParts: currentUnlockedParts,
    mapCompleted: Boolean(params.mapCompleted),
  });
  const beforeUnlockedSet = new Set<number>(beforeState.unlockedIndices);

  const nextUnlockedSet = new Set<number>(beforeState.unlockedIndices);
  if (effectiveReward === 'complete') {
    for (let i = 0; i < beforeState.totalFragments; i++) {
      nextUnlockedSet.add(i);
    }
  } else if (linkedIndices.length > 0) {
    for (const idx of linkedIndices) {
      if (idx >= 0 && idx < beforeState.totalFragments) {
        nextUnlockedSet.add(idx);
      }
    }
  } else if (beforeState.lockedIndices.length > 0) {
    nextUnlockedSet.add(beforeState.lockedIndices[0]);
  }

  const nextUnlockedParts = Array.from(nextUnlockedSet).sort((a, b) => a - b);
  const nextCollectedPuzzleIds = normalizeCollectedPuzzleIds([...currentCollected, pid]);
  const nextMapCompleted =
    Boolean(params.mapCompleted) ||
    effectiveReward === 'complete' ||
    nextUnlockedParts.length >= beforeState.totalFragments;

  const afterState = computeMapUnlockState({
    mapConfig: params.mapConfig,
    collectedPuzzleIds: nextCollectedPuzzleIds,
    unlockedParts: nextUnlockedParts,
    mapCompleted: nextMapCompleted,
  });

  const newlyUnlockedIndices = afterState.unlockedIndices.filter(
    (idx) => !beforeUnlockedSet.has(idx)
  );

  const shouldCelebrate =
    newlyUnlockedIndices.length > 0 || (afterState.isComplete && !beforeState.isComplete);
  if (!shouldCelebrate) {
    return {
      hasReward: false,
      effectiveReward,
      nextCollectedPuzzleIds,
      nextUnlockedParts,
      nextMapCompleted: afterState.isComplete,
      newlyUnlockedIndices: [],
      event: null,
    };
  }

  const previewIdx =
    newlyUnlockedIndices[0] ?? afterState.unlockedIndices[0] ?? 0;

  return {
    hasReward: true,
    effectiveReward,
    nextCollectedPuzzleIds,
    nextUnlockedParts,
    nextMapCompleted: afterState.isComplete,
    newlyUnlockedIndices,
    event: {
      kind: afterState.isComplete && !beforeState.isComplete ? 'complete' : effectiveReward,
      puzzleId: pid,
      unlockedCount: afterState.unlockedCount,
      totalFragments: afterState.totalFragments,
      newlyUnlockedIndices,
      previewRect: afterState.rects[previewIdx] ?? null,
    },
  };
}
