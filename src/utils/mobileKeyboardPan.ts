export interface MobileKeyboardPanResult {
  panY: number;
  step3TopPad: number;
}

export function isEditableMobileInput(
  el: EventTarget | null
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  if (!(el instanceof HTMLInputElement)) return false;
  const nonText = new Set([
    'checkbox',
    'radio',
    'range',
    'button',
    'submit',
    'reset',
    'file',
    'hidden',
    'color',
  ]);
  return !el.disabled && !el.readOnly && !nonText.has((el.type || 'text').toLowerCase());
}

/**
 * Computes a smooth upward pan for `.pokedex-shell` (without ever shrinking or
 * squishing the Pokédex hardware casing) plus optional Step 3 terminal top-clearance
 * so Line 1 of the code puzzle remains visible right above the input bar.
 */
export function computeMobileKeyboardPan(params: {
  viewportEl: HTMLElement;
  shellEl: HTMLElement;
  focusedEl: HTMLElement | null;
  visibleTopEdge: number;
  visibleBottomEdge: number;
  scale?: number;
  shellUnscaledHeight: number;
  currentPanY: number;
  currentStep3Pad: number;
}): MobileKeyboardPanResult {
  const {
    viewportEl,
    focusedEl,
    visibleTopEdge,
    visibleBottomEdge,
    scale = 1,
    shellUnscaledHeight,
    currentPanY,
    currentStep3Pad,
  } = params;

  if (!focusedEl || !viewportEl.contains(focusedEl) || !isEditableMobileInput(focusedEl)) {
    return { panY: 0, step3TopPad: 0 };
  }

  const safeScale = scale > 0 ? scale : 1;
  const inputRect = focusedEl.getBoundingClientRect();

  // Pick a natural bottom anchor so the active input and its Verify/Decode/Submit button stay clear of the keyboard.
  let anchorBottom = inputRect.bottom + 14 * safeScale;
  if (focusedEl.closest('#answerForm')) {
    const form = focusedEl.closest('#answerForm') as HTMLElement;
    anchorBottom = Math.max(inputRect.bottom, form.getBoundingClientRect().bottom) + 8 * safeScale;
  } else if (focusedEl.id === 'unlockCode') {
    const form = focusedEl.closest<HTMLElement>('#unlockForm');
    const submitBtn = form?.querySelector<HTMLElement>('button[type="submit"]');
    const targetBottom = Math.max(
      inputRect.bottom,
      submitBtn?.getBoundingClientRect().bottom ?? 0,
      form?.getBoundingClientRect().bottom ?? 0
    );
    anchorBottom = targetBottom + 14 * safeScale;
  } else if (focusedEl.id === 'manualSignalId') {
    const card = focusedEl.closest<HTMLElement>('.manual-entry-card');
    const form = focusedEl.closest<HTMLElement>('form');
    const submitBtn = form?.querySelector<HTMLElement>('button[type="submit"]');
    const targetBottom = Math.max(
      inputRect.bottom,
      submitBtn?.getBoundingClientRect().bottom ?? 0,
      card?.getBoundingClientRect().bottom ?? 0
    );
    anchorBottom = targetBottom + 14 * safeScale;
  }

  const unpannedAnchorBottom = anchorBottom + currentPanY * safeScale;
  const safeBottom = visibleBottomEdge - 10 * safeScale;
  const rawPan = (unpannedAnchorBottom - safeBottom) / safeScale;
  const maxPan = Math.max(0, shellUnscaledHeight - 170);
  const panY = Math.max(0, Math.min(maxPan, Math.ceil(rawPan)));

  let step3TopPad = 0;
  const step3El = viewportEl.querySelector<HTMLElement>('#step3.active');
  if (step3El && panY > 0) {
    const terminalEl = step3El.querySelector<HTMLElement>('.code-terminal');
    if (terminalEl) {
      const termRect = terminalEl.getBoundingClientRect();
      const termTopBase =
        termRect.top + currentPanY * safeScale - currentStep3Pad * safeScale;
      const desiredTop = visibleTopEdge + 8 * safeScale;
      const projectedTop = termTopBase - panY * safeScale;
      if (projectedTop < desiredTop) {
        const rawPad = Math.ceil((desiredTop - projectedTop) / safeScale);
        const termHeightUnscaled = termRect.height / safeScale + currentStep3Pad;
        const maxPad = Math.max(0, termHeightUnscaled - 140);
        step3TopPad = Math.max(0, Math.min(maxPad, rawPad));
      }
    }
  }

  return { panY, step3TopPad };
}
