type KeyboardPanOptions = {
  viewportEl: HTMLElement;
  shellEl: HTMLElement;
  focusedEl: HTMLElement;
  visibleTopEdge: number;
  visibleBottomEdge: number;
  scale: number;
  shellUnscaledHeight: number;
};

export function isEditableMobileInput(element: HTMLElement): boolean {
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  return !['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'].includes(
    element.type.toLowerCase()
  );
}

function getRenderedTranslateY(element: HTMLElement): number {
  const individualTranslate = window.getComputedStyle(element).translate;
  const individualY = individualTranslate.split(/\s+/)[1];
  const individualOffset = individualY && individualY !== 'none' ? Number.parseFloat(individualY) || 0 : 0;
  const transform = window.getComputedStyle(element).transform;
  if (!transform || transform === 'none') return individualOffset;
  const matrix3d = transform.match(/^matrix3d\((.+)\)$/);
  if (matrix3d) return (Number(matrix3d[1].split(',')[13]) || 0) + individualOffset;
  const matrix2d = transform.match(/^matrix\((.+)\)$/);
  if (matrix2d) return (Number(matrix2d[1].split(',')[5]) || 0) + individualOffset;
  return individualOffset;
}

export function computeMobileKeyboardPan({
  viewportEl,
  shellEl,
  focusedEl,
  visibleTopEdge,
  visibleBottomEdge,
  scale,
  shellUnscaledHeight,
}: KeyboardPanOptions): { panY: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const viewportRect = viewportEl.getBoundingClientRect();
  const shellRect = shellEl.getBoundingClientRect();
  const inputRect = focusedEl.getBoundingClientRect();
  const top = visibleTopEdge + 12;
  const bottom = visibleBottomEdge - 20;
  const renderedPanY = getRenderedTranslateY(shellEl) + getRenderedTranslateY(focusedEl);
  const unpannedTop = inputRect.top - renderedPanY;
  const unpannedBottom = inputRect.bottom - renderedPanY;
  let shift = unpannedBottom > bottom ? (bottom - unpannedBottom) / safeScale : 0;
  if (unpannedTop + shift * safeScale < top) {
    shift += (top - (unpannedTop + shift * safeScale)) / safeScale;
  }
  const shellTop = shellRect.top - viewportRect.top - renderedPanY;
  const maxUp = Math.max(0, shellUnscaledHeight - 240 - shellTop);
  const panY = Math.max(-maxUp, Math.min(0, shift));
  return { panY };
}
