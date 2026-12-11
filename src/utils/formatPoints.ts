/** Keep score displays aligned while retaining fractional point values. */
export function formatPoints(value: number): string {
  const numeric = Number(value);
  const rounded = Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 0;
  const [whole, fraction = ''] = Math.abs(rounded).toFixed(2).split('.');
  const decimals = fraction.replace(/0+$/, '');
  return `${rounded < 0 ? '-' : ''}${whole.padStart(2, '0')}${decimals ? `.${decimals}` : ''}`;
}
