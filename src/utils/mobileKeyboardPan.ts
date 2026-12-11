export function isEditableMobileInput(element: HTMLElement): boolean {
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  return !['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'].includes(
    element.type.toLowerCase()
  );
}

export function scrollFocusedInputIntoView(
  focusedEl: HTMLElement,
  scrollContainer: HTMLElement,
  visibleTopEdge: number,
  visibleBottomEdge: number,
): void {
  const containerRect = scrollContainer.getBoundingClientRect();
  const inputRect = focusedEl.getBoundingClientRect();
  const top = Math.max(visibleTopEdge + 12, containerRect.top + 8);
  const bottom = Math.min(visibleBottomEdge - 20, containerRect.bottom - 8);
  let nextScrollTop = scrollContainer.scrollTop;

  if (inputRect.bottom > bottom) nextScrollTop += inputRect.bottom - bottom;
  if (inputRect.top < top) nextScrollTop -= top - inputRect.top;

  const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
  nextScrollTop = Math.max(0, Math.min(maxScrollTop, nextScrollTop));
  if (Math.abs(nextScrollTop - scrollContainer.scrollTop) > 1) {
    scrollContainer.scrollTo({ top: nextScrollTop, behavior: 'auto' });
  }
}
