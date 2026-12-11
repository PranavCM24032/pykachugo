type KeyboardPanOptions = {
  viewportEl: HTMLElement;
  shellEl: HTMLElement;
  focusedEl: HTMLElement;
  visibleTopEdge: number;
  visibleBottomEdge: number;
  scale: number;
  shellUnscaledHeight: number;
  currentPanY: number;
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
}: KeyboardPanOptions): { panY: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const viewportRect = viewportEl.getBoundingClientRect();
  const shellRect = shellEl.getBoundingClientRect();
  const inputRect = focusedEl.getBoundingClientRect();
  const top = visibleTopEdge + 12;
  const bottom = visibleBottomEdge - 20;
  const unpannedTop = inputRect.top - currentPanY;
  const unpannedBottom = inputRect.bottom - currentPanY;
  let shift = unpannedBottom > bottom ? (bottom - unpannedBottom) / safeScale : 0;
  if (unpannedTop + shift * safeScale < top) {
    shift += (top - (unpannedTop + shift * safeScale)) / safeScale;
  }
  const shellTop = shellRect.top - viewportRect.top - currentPanY;
  const maxUp = Math.max(0, shellUnscaledHeight - 240 - shellTop);
  const panY = Math.max(-maxUp, Math.min(0, shift));
  return { panY };
}
