import { sha256NormalizedHex } from '../services/localCacheDb';
import type {
  FirestoreLanguage,
  LanguageCode,
  Puzzle,
  PuzzleSummary,
} from '../types/game';

export function standardizeString(str: unknown): string {
  return String(str ?? '').trim().toUpperCase();
}

export function generateSessionId(): string {
  return `SES_${Date.now()}_${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

export function generateEventId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
}

export function toFirestoreLanguage(lang: LanguageCode | string): FirestoreLanguage {
  return standardizeString(lang) === 'CPP' || standardizeString(lang) === 'C++' ? 'C++' : 'PYTHON';
}

export function isStartingPuzzle(
  puzzle: (Pick<PuzzleSummary, 'requiresStartCode'> & { startCode?: string }) | null | undefined
): boolean {
  if (!puzzle) return false;
  return Boolean(puzzle.requiresStartCode || (puzzle.startCode && String(puzzle.startCode).trim() !== ''));
}

export function getLeadPuzzleIds(puzzles: PuzzleSummary[]): Set<number> {
  const leads = new Set<number>();
  if (!Array.isArray(puzzles) || puzzles.length === 0) return leads;

  const activeIds = new Set<number>();
  const targetedIds = new Set<number>();

  puzzles.forEach((p) => {
    const id = Number(p.id);
    if (id > 0) activeIds.add(id);
    if (isStartingPuzzle(p)) leads.add(id);
  });

  puzzles.forEach((p) => {
    (p.nextPuzzleId || []).forEach((rawNext) => {
      const nextId = Number(rawNext);
      if (activeIds.has(nextId) && nextId !== Number(p.id)) {
        targetedIds.add(nextId);
      }
    });
  });

  puzzles.forEach((p) => {
    const id = Number(p.id);
    if (id > 0 && !targetedIds.has(id)) {
      leads.add(id);
    }
  });

  if (leads.size === 0) {
    const minId = Math.min(...Array.from(activeIds));
    if (Number.isFinite(minId) && minId > 0) leads.add(minId);
  }

  return leads;
}

export function isHintValid(hint: unknown): boolean {
  if (hint === null || hint === undefined) return false;
  if (typeof hint === 'boolean') return hint === true;
  if (typeof hint === 'string') {
    const lower = hint.toLowerCase().trim();
    return lower !== 'none' && lower !== 'false' && lower !== '' && lower !== 'null';
  }
  return false;
}

export function puzzleHasHint(puzzle: Partial<Puzzle> | null | undefined): boolean {
  if (!puzzle) return false;
  if (puzzle.hasHint === true) return true;
  return isHintValid(puzzle.hint);
}

export function getPuzzleQuestion(puzzle: Puzzle | null, language: LanguageCode): string {
  if (!puzzle) return '';
  if (language === 'CPP') return puzzle.questionCpp || puzzle.questionPython || '';
  return puzzle.questionPython || puzzle.questionCpp || '';
}

export function getPokemonArtworkUrl(pokemonId: number | string | undefined): string {
  const id = Number(pokemonId);
  if (!id || Number.isNaN(id)) return '/assets/img/pikachu.png';
  return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/${id}.png`;
}

export function getBadgeUrl(badgeId: number | string | undefined): string {
  const id = Number(badgeId);
  if (!id || Number.isNaN(id)) return '';
  return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/badges/${id}.png`;
}

export function computeLocalUnlocked(puzzles: PuzzleSummary[], solvedIds: number[]): number[] {
  const byId = new Map<number, PuzzleSummary>();
  const allowed = getLeadPuzzleIds(puzzles);
  puzzles.forEach((p) => {
    byId.set(Number(p.id), p);
  });
  solvedIds.forEach((rawId) => {
    const p = byId.get(Number(rawId));
    if (!p) return;
    allowed.add(Number(p.id));
    (p.nextPuzzleId || []).forEach((n) => allowed.add(Number(n)));
  });
  return Array.from(allowed).sort((a, b) => a - b);
}

export function isPuzzleAllowed(
  puzzle: PuzzleSummary | null | undefined,
  solvedIds: Set<number>,
  unlockedIds: Set<number>,
  allPuzzles?: PuzzleSummary[]
): boolean {
  if (!puzzle) return false;
  if (isStartingPuzzle(puzzle)) return true;
  const id = Number(puzzle.id);
  if (solvedIds.has(id) || unlockedIds.has(id)) return true;
  if (allPuzzles && allPuzzles.length > 0) {
    if (getLeadPuzzleIds(allPuzzles).has(id)) return true;
    return allPuzzles.some(
      (p) =>
        solvedIds.has(Number(p.id)) &&
        Array.isArray(p.nextPuzzleId) &&
        p.nextPuzzleId.some((n) => Number(n) === id)
    );
  }
  return false;
}

export function puzzleGateMessage(
  puzzle: PuzzleSummary | null | undefined,
  puzzles: PuzzleSummary[],
  currentPuzzle: PuzzleSummary | null
): string {
  if (!puzzle) return '❌ Invalid Signal - Access Denied';
  const activeIds = new Set(puzzles.map((p) => Number(p.id)));
  const prereqs = puzzles.filter(
    (p) =>
      activeIds.has(Number(p.id)) &&
      Array.isArray(p.nextPuzzleId) &&
      p.nextPuzzleId.some((n) => Number(n) === Number(puzzle.id))
  );
  if (prereqs.length > 0) {
    if (!currentPuzzle) {
      return `🔒 Locked! Solve P${prereqs[0].id} first.`;
    }
    return '🔒 Out of sequence! Finish your current puzzle first.';
  }
  return currentPuzzle
    ? '🔒 Locked! Finish your current puzzle first.'
    : '🔒 Locked! Scan the starting QR first.';
}

export function getNextPuzzles<T extends PuzzleSummary>(puzzles: T[], puzzle: PuzzleSummary | null): T[] {
  if (!puzzle || !Array.isArray(puzzle.nextPuzzleId)) return [];
  return puzzle.nextPuzzleId
    .map((id) => puzzles.find((p) => Number(p.id) === Number(id)))
    .filter((p): p is T => Boolean(p));
}

export function isExitAnswerInput(rawInput: string): boolean {
  return String(rawInput || '').trim().toUpperCase() === 'EXITT';
}

export function verifyPuzzleAnswer(puzzle: Puzzle | null, rawInput: string): boolean {
  if (!puzzle) return false;
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return false;
  if (puzzle.answerDigest) {
    return sha256NormalizedHex(trimmed) === puzzle.answerDigest;
  }
  return standardizeString(trimmed) === standardizeString(puzzle.answer);
}

export function verifyPuzzleStartCode(puzzle: Puzzle | null, rawCode: string): boolean {
  if (!puzzle || !isStartingPuzzle(puzzle)) return false;
  const trimmed = String(rawCode || '').trim();
  if (!trimmed) return false;
  if (puzzle.startCodeDigest) {
    return sha256NormalizedHex(trimmed) === puzzle.startCodeDigest;
  }
  return standardizeString(trimmed) === standardizeString(puzzle.startCode);
}

export function extractUniversalScanCode(rawCode: string): string {
  let code = standardizeString(rawCode);
  if (rawCode.includes('?')) {
    try {
      const url = new URL(rawCode.trim(), window.location.origin);
      const params = new URLSearchParams(
        url.search || (url.hash.includes('?') ? url.hash.slice(url.hash.indexOf('?')) : '')
      );
      let extracted = '';
      params.forEach((val, key) => {
        const k = key.toLowerCase();
        if (!extracted && (k === 'linkid' || k === 'memid' || k === 'memeid')) {
          extracted = val;
        }
      });
      if (extracted) code = standardizeString(extracted);
    } catch {
      // ignore malformed URL
    }
  } else if (code.includes('/')) {
    const seg = code.split('/').filter(Boolean).pop();
    if (seg) code = seg;
  }
  return code;
}

export function getDeepLinkCodeFromLocation(): { linkId: string; memeId: string; rawSlug: string } {
  const params = new URLSearchParams(window.location.search);
  const linkId = standardizeString(params.get('linkid'));
  const memeId = standardizeString(params.get('memid') || params.get('memeid'));
  let rawSlug = '';
  if (!linkId && !memeId) {
    const seg = (window.location.pathname || '').split('/').filter(Boolean).pop();
    const normalizedSeg = seg ? standardizeString(seg) : '';
    if (
      normalizedSeg &&
      normalizedSeg !== 'ADMIN' &&
      normalizedSeg !== 'PRIVACY-POLICY' &&
      normalizedSeg !== 'PRIVACY' &&
      normalizedSeg !== 'TERMS' &&
      normalizedSeg !== 'TERMS-AND-CONDITIONS'
    ) {
      rawSlug = normalizedSeg;
    }
  }
  return { linkId, memeId, rawSlug };
}

const RESERVED_NON_DEEP_LINK_SEGMENTS = new Set([
  'ADMIN',
  'PRIVACY-POLICY',
  'PRIVACY',
  'TERMS',
  'TERMS-AND-CONDITIONS',
]);

export function clearDeepLinkFromLocation(): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
    return;
  }
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of Array.from(url.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (lower === 'linkid' || lower === 'memid' || lower === 'memeid') {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    const segs = url.pathname.split('/').filter(Boolean);
    const tail = segs.length > 0 ? standardizeString(segs[segs.length - 1]) : '';
    if (tail && !RESERVED_NON_DEEP_LINK_SEGMENTS.has(tail)) {
      url.pathname = '/';
      changed = true;
    }
    if (!changed) return;
    const nextUrl = `${url.pathname || '/'}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {
    // ignore history restriction errors
  }
}
