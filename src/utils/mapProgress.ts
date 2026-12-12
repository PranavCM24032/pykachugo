import type { MapConfig, MapRewardMode, PuzzleSummary } from '../types/game';

export const MAP_IMAGE_PATH = '/assets/img/map.png';
export const MAP_IMAGE_WIDTH = 975;
export const MAP_IMAGE_HEIGHT = 544;
export const MAP_IMAGE_ASPECT_RATIO = '975 / 544';

export const MIN_MAP_FRAGMENTS = 1;
export const MAX_MAP_FRAGMENTS = 20;
export const DEFAULT_MAP_FRAGMENTS = 6;

export const DEFAULT_MAP_CONFIG: MapConfig = {
  enabled: false,
  totalFragments: DEFAULT_MAP_FRAGMENTS,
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

export function normalizeMapConfig(raw: unknown): MapConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!obj) return { ...DEFAULT_MAP_CONFIG };
  const enabled = Boolean(obj.enabled);
  const totalFragments = clampTotalMapFragments(obj.totalFragments, DEFAULT_MAP_FRAGMENTS);
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : null;
  return {
    enabled,
    totalFragments,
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

export const MAP_REWARD_OPTIONS: ReadonlyArray<{ value: MapRewardMode; label: string }> = [
  { value: 'none', label: 'None (No Map Reveal)' },
  { value: 'fragment', label: 'Unlock Map Fragment' },
  { value: 'complete', label: 'Complete Full Map' },
];

export function getMapRewardMeta(reward: MapRewardMode): {
  value: MapRewardMode;
  label: string;
  shortLabel: string;
  badgeClass: string;
} {
  if (reward === 'complete') {
    return {
      value: 'complete',
      label: 'Complete Full Map',
      shortLabel: 'Full Map',
      badgeClass: 'text-amber-300 border-amber-500/40 bg-amber-500/15',
    };
  }
  if (reward === 'fragment') {
    return {
      value: 'fragment',
      label: 'Unlock Map Fragment',
      shortLabel: 'Fragment',
      badgeClass: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/15',
    };
  }
  return {
    value: 'none',
    label: 'None',
    shortLabel: '—',
    badgeClass: 'text-slate-400 border-slate-700/60 bg-slate-800/40',
  };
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
  mapCompleted: boolean;
}): MapUnlockState {
  const totalFragments = clampTotalMapFragments(params.mapConfig.totalFragments, DEFAULT_MAP_FRAGMENTS);
  const rects = computeMapTileRects(totalFragments);
  const collected = normalizeCollectedPuzzleIds(params.collectedPuzzleIds);
  const isComplete = Boolean(params.mapCompleted) || collected.length >= totalFragments;
  const unlockedCount = isComplete ? totalFragments : Math.min(totalFragments, collected.length);

  const unlockedIndices: number[] = [];
  const lockedIndices: number[] = [];
  for (let i = 0; i < totalFragments; i++) {
    if (i < unlockedCount) unlockedIndices.push(i);
    else lockedIndices.push(i);
  }

  return {
    enabled: Boolean(params.mapConfig.enabled),
    totalFragments,
    collectedCount: collected.length,
    unlockedCount,
    isComplete,
    rects,
    unlockedIndices,
    lockedIndices,
  };
}
