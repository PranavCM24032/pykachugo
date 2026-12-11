type KeyboardPanOptions = {
  viewportEl: HTMLElement;
  shellEl: HTMLElement;
  focusedEl: HTMLElement;
  visibleTopEdge: number;
  visibleBottomEdge: number;
  scale: number;
  shellUnscaledHeight: number;
  currentPanY: number;
  currentStep3Pad: number;
};

export function isEditableMobileInput(element: HTMLElement): boolean {
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  return !['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'].includes(
    element.type.toLowerCase()
  );
}

export function computeMobileKeyboardPan({
  viewportEl,
  shellEl,
  focusedEl,
  visibleTopEdge,
  visibleBottomEdge,
  scale,
  shellUnscaledHeight,
  currentPanY,
  currentStep3Pad,
}: KeyboardPanOptions): { panY: number; step3TopPad: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const viewportRect = viewportEl.getBoundingClientRect();
  const shellRect = shellEl.getBoundingClientRect();
  const inputRect = focusedEl.getBoundingClientRect();
  const top = visibleTopEdge + 12;
  const bottom = visibleBottomEdge - 20;
  let shift = inputRect.bottom > bottom ? (bottom - inputRect.bottom) / safeScale : 0;
  if (inputRect.top + shift * safeScale < top) {
    shift += (top - (inputRect.top + shift * safeScale)) / safeScale;
  }
  const shellTop = shellRect.top - viewportRect.top;
  const maxUp = Math.max(0, (shellUnscaledHeight - 320) - shellTop);
  const panY = Math.max(-maxUp, Math.min(0, shift));
  const step3TopPad = Math.max(0, Math.min(120, currentStep3Pad + (panY - currentPanY) * -0.25));
  return { panY, step3TopPad };
}
