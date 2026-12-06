function readSiteUrl(): string {
  const metaEnv = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  )?.env;
  const configured = String(
    metaEnv?.VITE_SITE_URL ||
    metaEnv?.SITE_URL ||
    ''
  ).trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export const SITE_URL = readSiteUrl();

export function getSiteUrl(path = ''): string {
  const base = SITE_URL.replace(/\/+$/, '');
  const suffix = String(path || '').replace(/^\/+/, '');
  return base && suffix ? `${base}/${suffix}` : base || `/${suffix}`;
}
