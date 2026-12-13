import type { LegalDocTab } from '../components/legal/LegalDocsPage';
import type { LanguageCode, StepId } from '../types/game';

export function formatGlobalTimerClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function checkIsAdminRoute(): boolean {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const adminParam = (params.get('admin') || '').toLowerCase();
  return path.endsWith('/admin') || hash === '#admin' || adminParam === '1' || adminParam === 'true';
}

export function checkIsLegalRoute(): LegalDocTab | null {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const legalParam = (params.get('legal') || '').toLowerCase();
  if (
    path.endsWith('/privacy-policy') ||
    path.endsWith('/privacy') ||
    hash === '#privacy-policy' ||
    hash === '#privacy' ||
    legalParam === 'privacy'
  ) {
    return 'privacy';
  }
  if (
    path.endsWith('/terms') ||
    path.endsWith('/terms-and-conditions') ||
    hash === '#terms' ||
    hash === '#terms-and-conditions' ||
    legalParam === 'terms'
  ) {
    return 'terms';
  }
  return null;
}

export function buildRemoteSaveSignature(input: {
  tid: string;
  epoch: number;
  currentStep: StepId;
  puzzleId: number;
  mission: string;
  language: LanguageCode;
  score: number;
  solvedCount: number;
  unlockedCount: number;
  hintsCount: number;
  tabSwitches: number;
  lastSolveExit?: boolean;
  lastSolveRepeat?: boolean;
  lastSolveRepeatPenaltyPoints?: number;
  revealKey: number;
  penaltyVisible?: boolean;
  penaltyRingIteration?: number;
  penaltyResetCount?: number;
  penaltyBucketKey?: string | number;
  repeatAnchorId?: string;
  globalTimerStartedAt?: number | null;
  globalTimerSession?: number;
  collectedMapCount: number;
  unlockedMapParts: number[];
  mapCompleted?: boolean;
}): string {
  return [
    input.tid,
    input.epoch,
    input.currentStep,
    input.puzzleId,
    input.mission,
    input.language,
    input.score,
    input.solvedCount,
    input.unlockedCount,
    input.hintsCount,
    input.tabSwitches,
    input.lastSolveExit ? 1 : 0,
    input.lastSolveRepeat ? 1 : 0,
    input.lastSolveRepeatPenaltyPoints ?? 0,
    input.revealKey,
    input.penaltyVisible ? 1 : 0,
    input.penaltyRingIteration ?? 0,
    input.penaltyResetCount ?? 0,
    input.penaltyBucketKey ?? '0',
    input.repeatAnchorId ?? '',
    input.globalTimerStartedAt ?? 0,
    input.globalTimerSession ?? 0,
    input.collectedMapCount,
    input.unlockedMapParts.join(','),
    input.mapCompleted ? 1 : 0,
  ].join('|');
}
