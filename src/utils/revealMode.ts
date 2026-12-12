import type { PuzzleSummary, RevealMode } from '../types/game';

export const REVEAL_MODE_OPTIONS: Array<{
  value: RevealMode;
  label: string;
  shortLabel: string;
  badgeClass: string;
}> = [
  {
    value: 'normal',
    label: 'Normal Reveal',
    shortLabel: 'Normal',
    badgeClass: 'bg-slate-800/80 border-slate-700 text-slate-300',
  },
  {
    value: 'start',
    label: 'Start Selection (Badge ID + Start Key)',
    shortLabel: 'Start',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
  },
  {
    value: 'mini_celebration',
    label: 'Mini Celebration (Anar + Patakha)',
    shortLabel: 'Mini Celeb',
    badgeClass: 'bg-amber-500/15 border-amber-400/45 text-amber-200',
  },
  {
    value: 'map_celebration',
    label: 'Map Celebration (Map Reveal)',
    shortLabel: 'Map Celeb',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200',
  },
  {
    value: 'end_celebration',
    label: 'End Celebration (isEndCelebration)',
    shortLabel: 'End Celeb',
    badgeClass: 'bg-yellow-500/20 border-yellow-400/55 text-yellow-100',
  },
];

type RevealModePuzzle = Pick<
  PuzzleSummary,
  'revealMode' | 'nextPuzzleId' | 'requiresStartCode' | 'badgeId'
> & {
  startCode?: string;
};

export function normalizeRevealMode(raw: unknown): RevealMode | undefined {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!s) return undefined;
  if (s === 'start' || s === 'start_selection' || s === 'starter' || s === 'is_start') {
    return 'start';
  }
  if (s === 'normal' || s === 'normal_reveal' || s === 'default' || s === 'none') {
    return 'normal';
  }
  if (
    s === 'mini_celebration' ||
    s === 'minicelebration' ||
    s === 'mini' ||
    s === 'anar' ||
    s === 'mini_celeb'
  ) {
    return 'mini_celebration';
  }
  if (
    s === 'map_celebration' ||
    s === 'mapcelebration' ||
    s === 'map_celeb' ||
    s === 'map_celebrate' ||
    s === 'map'
  ) {
    return 'map_celebration';
  }
  if (
    s === 'end_celebration' ||
    s === 'endcelebration' ||
    s === 'isendcelebration' ||
    s === 'is_end_celebration' ||
    s === 'end' ||
    s === 'end_celeb'
  ) {
    return 'end_celebration';
  }
  return undefined;
}

export function resolveEffectiveRevealMode(puzzle: RevealModePuzzle | null | undefined): RevealMode {
  if (!puzzle) return 'normal';
  const explicit = normalizeRevealMode(puzzle.revealMode);
  if (explicit) return explicit;
  if (
    puzzle.requiresStartCode ||
    Boolean(puzzle.startCode && puzzle.startCode.trim()) ||
    (puzzle.badgeId && Number(puzzle.badgeId) > 0)
  ) {
    return 'start';
  }
  if (!Array.isArray(puzzle.nextPuzzleId) || puzzle.nextPuzzleId.length === 0) {
    return 'end_celebration';
  }
  return 'normal';
}

export function isEndRevealPuzzle(puzzle: RevealModePuzzle | null | undefined): boolean {
  if (!puzzle) return true;
  const mode = resolveEffectiveRevealMode(puzzle);
  if (mode === 'mini_celebration' || mode === 'end_celebration') return true;
  return !Array.isArray(puzzle.nextPuzzleId) || puzzle.nextPuzzleId.length === 0;
}

export function isExitAllowedForPuzzle(puzzle: RevealModePuzzle | null | undefined): boolean {
  if (!puzzle) return false;
  const mode = resolveEffectiveRevealMode(puzzle);
  if (mode === 'mini_celebration' || mode === 'map_celebration' || mode === 'end_celebration') {
    return false;
  }
  return !isEndRevealPuzzle(puzzle);
}

export function isExitScoreEligible(
  puzzle: Pick<PuzzleSummary, 'points'> | null | undefined,
  currentScore: number
): boolean {
  if (!puzzle) return false;
  const basePoints = Math.max(0, Number(puzzle.points || 0));
  const requiredScore = Math.round(basePoints * 3 * 100) / 100;
  const normalizedScore = Math.round(Number(currentScore || 0) * 100) / 100;
  return normalizedScore >= requiredScore;
}

export function canUseExitForPuzzle(
  puzzle: (RevealModePuzzle & Pick<PuzzleSummary, 'points'>) | null | undefined,
  currentScore: number
): boolean {
  return isExitAllowedForPuzzle(puzzle) && isExitScoreEligible(puzzle, currentScore);
}

export function getRevealModeMeta(mode: RevealMode) {
  return REVEAL_MODE_OPTIONS.find((opt) => opt.value === mode) || REVEAL_MODE_OPTIONS[0];
}
