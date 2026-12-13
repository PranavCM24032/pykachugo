import { useEffect, useRef, type RefObject } from 'react';
import { computeMobileKeyboardPan, isEditableMobileInput } from '../utils/mobileKeyboardPan';
import type { StepId } from '../types/game';

/**
 * Keeps `.pokedex-shell` physically solid (locked to its resting pre-keyboard height)
 * and drifts it smoothly upward via `--pokedex-kb-pan` so active inputs and their
 * Verify / Decode / Submit buttons stay visible above mobile soft keyboards.
 */
export function useMobileKeyboardPan(
  viewportRef: RefObject<HTMLElement | null>,
  shellRef: RefObject<HTMLElement | null>,
  activeStep: StepId
): void {
  const restingHeightRef = useRef<number>(0);
  const lockedHeightRef = useRef<number | null>(null);
  const currentPanYRef = useRef<number>(0);
  const currentStep3PadRef = useRef<number>(0);
  const pointerDownRef = useRef<boolean>(false);

  useEffect(() => {
    const viewportEl = viewportRef.current;
    const shellEl = shellRef.current;
    if (!viewportEl || !shellEl || typeof window === 'undefined') return;

    let rafId: number | null = null;
    const timers: number[] = [];
    let resetTimer: number | null = null;
    let releaseLockTimer: number | null = null;

    const clearScheduledTimers = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      while (timers.length > 0) {
        const id = timers.pop();
        if (id !== undefined) window.clearTimeout(id);
      }
    };

    const clearResetTimers = () => {
      if (resetTimer !== null) {
        window.clearTimeout(resetTimer);
        resetTimer = null;
      }
      if (releaseLockTimer !== null) {
        window.clearTimeout(releaseLockTimer);
        releaseLockTimer = null;
      }
    };

    const releaseShellHeightLock = () => {
      if (lockedHeightRef.current === null) return;
      lockedHeightRef.current = null;
      shellEl.style.removeProperty('height');
      shellEl.style.removeProperty('min-height');
      shellEl.style.removeProperty('max-height');
      shellEl.style.removeProperty('flex-shrink');
    };

    const lockShellHeightIfNeeded = () => {
      if (lockedHeightRef.current !== null) return;
      const measured = Math.round(shellEl.getBoundingClientRect().height);
      const resting = restingHeightRef.current;
      const solidH = resting > 0 ? Math.max(resting, measured) : measured;
      if (solidH <= 0) return;
      lockedHeightRef.current = solidH;
      shellEl.style.height = `${solidH}px`;
      shellEl.style.minHeight = `${solidH}px`;
      shellEl.style.maxHeight = `${solidH}px`;
      shellEl.style.flexShrink = '0';
    };

    const applyPanValues = (panY: number, step3TopPad: number) => {
      currentPanYRef.current = panY;
      currentStep3PadRef.current = step3TopPad;
      shellEl.style.setProperty('--pokedex-kb-pan', `${panY}px`);
      shellEl.style.setProperty('--step3-top-pad', `${step3TopPad}px`);
      if (panY > 0) {
        shellEl.classList.add('is-kb-panned');
      } else {
        shellEl.classList.remove('is-kb-panned');
      }
    };

    const resetPan = () => {
      clearScheduledTimers();
      clearResetTimers();
      applyPanValues(0, 0);
      releaseLockTimer = window.setTimeout(() => {
        releaseLockTimer = null;
        if (!isEditableMobileInput(document.activeElement)) {
          releaseShellHeightLock();
          restingHeightRef.current = Math.round(shellEl.getBoundingClientRect().height);
        }
      }, 220);
    };

    const measureNow = () => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (!activeEl || !viewportEl.contains(activeEl) || !isEditableMobileInput(activeEl)) {
        if (!pointerDownRef.current && (currentPanYRef.current > 0 || lockedHeightRef.current !== null)) {
          resetPan();
        }
        return;
      }

      clearResetTimers();
      lockShellHeightIfNeeded();

      const vv = window.visualViewport;
      const visibleTopEdge = vv ? vv.offsetTop : 0;
      const visibleBottomEdge = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const scale = vv?.scale && vv.scale > 0 ? vv.scale : 1;
      const shellUnscaledHeight =
        lockedHeightRef.current ?? Math.round(shellEl.getBoundingClientRect().height / scale);

      const { panY, step3TopPad } = computeMobileKeyboardPan({
        viewportEl,
        shellEl,
        focusedEl: activeEl,
        visibleTopEdge,
        visibleBottomEdge,
        scale,
        shellUnscaledHeight,
        currentPanY: currentPanYRef.current,
        currentStep3Pad: currentStep3PadRef.current,
      });

      applyPanValues(panY, step3TopPad);
    };

    const scheduleMeasureBurst = () => {
      clearScheduledTimers();
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureNow();
      });
      for (const delay of [60, 160, 300, 460]) {
        timers.push(window.setTimeout(measureNow, delay));
      }
    };

    const syncRestingHeight = () => {
      if (isEditableMobileInput(document.activeElement)) return;
      const vv = window.visualViewport;
      const kbLikelyOpen = Boolean(vv && window.innerHeight - vv.height > 120);
      if (kbLikelyOpen) return;
      releaseShellHeightLock();
      restingHeightRef.current = Math.round(shellEl.getBoundingClientRect().height);
    };

    syncRestingHeight();

    const onFocusIn = (event: FocusEvent) => {
      if (!isEditableMobileInput(event.target)) return;
      clearResetTimers();
      lockShellHeightIfNeeded();
      scheduleMeasureBurst();
    };

    const onFocusOut = () => {
      clearResetTimers();
      const delay = pointerDownRef.current ? 180 : 90;
      resetTimer = window.setTimeout(() => {
        resetTimer = null;
        if (!pointerDownRef.current && !isEditableMobileInput(document.activeElement)) {
          resetPan();
        }
      }, delay);
    };

    const onPointerDown = () => {
      pointerDownRef.current = true;
    };

    const onPointerRelease = () => {
      if (!pointerDownRef.current) return;
      pointerDownRef.current = false;
      if (!isEditableMobileInput(document.activeElement)) {
        clearResetTimers();
        resetTimer = window.setTimeout(() => {
          resetTimer = null;
          if (!isEditableMobileInput(document.activeElement)) {
            resetPan();
          }
        }, 120);
      }
    };

    const onViewportChange = () => {
      if (isEditableMobileInput(document.activeElement)) {
        measureNow();
      } else {
        syncRestingHeight();
      }
    };

    viewportEl.addEventListener('focusin', onFocusIn);
    viewportEl.addEventListener('focusout', onFocusOut);
    viewportEl.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerRelease, true);
    window.addEventListener('pointercancel', onPointerRelease, true);
    window.addEventListener('resize', onViewportChange);
    window.visualViewport?.addEventListener('resize', onViewportChange);
    window.visualViewport?.addEventListener('scroll', onViewportChange);

    return () => {
      clearScheduledTimers();
      clearResetTimers();
      viewportEl.removeEventListener('focusin', onFocusIn);
      viewportEl.removeEventListener('focusout', onFocusOut);
      viewportEl.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerRelease, true);
      window.removeEventListener('pointercancel', onPointerRelease, true);
      window.removeEventListener('resize', onViewportChange);
      window.visualViewport?.removeEventListener('resize', onViewportChange);
      window.visualViewport?.removeEventListener('scroll', onViewportChange);
      shellEl.style.removeProperty('--pokedex-kb-pan');
      shellEl.style.removeProperty('--step3-top-pad');
      shellEl.classList.remove('is-kb-panned');
      releaseShellHeightLock();
    };
  }, [viewportRef, shellRef]);

  useEffect(() => {
    const shellEl = shellRef.current;
    if (!shellEl) return;
    const activeEl = document.activeElement as HTMLElement | null;
    if (!activeEl || !isEditableMobileInput(activeEl)) {
      currentPanYRef.current = 0;
      currentStep3PadRef.current = 0;
      shellEl.style.setProperty('--pokedex-kb-pan', '0px');
      shellEl.style.setProperty('--step3-top-pad', '0px');
      shellEl.classList.remove('is-kb-panned');
    }
  }, [activeStep, shellRef]);
}
