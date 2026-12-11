/** Keep score displays aligned with exactly two decimal places. */
export function formatPoints(value: number): string {
  const numeric = Number(value);
  const rounded = Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 0;
  return `${rounded < 0 ? '-' : ''}${Math.abs(rounded).toFixed(2)}`;
}
