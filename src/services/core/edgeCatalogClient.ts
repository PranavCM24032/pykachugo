import type { NetworkQualityMonitor } from './networkResilience';

export type EdgeFetchResult<T> =
  | { ok: true; data: T; notModified?: boolean }
  | { ok: false; routeMissing: boolean; status: number };

interface EtagCacheEntry {
  etag: string;
  data: unknown;
}

const MAX_ETAG_CACHE_ENTRIES = 16;

/**
 * Shared Edge/CDN JSON client with ETag (`If-None-Match` / `304 Not Modified`) support,
 * bounded LRU memory cache, adaptive timeouts, and progressive cooldown so stalled or
 * missing `/api/*` endpoints degrade rapidly to direct Supabase RPC without wasting
 * 8-10s per player during 60-300 concurrent spikes.
 */
export class EdgeCatalogClient {
  private unavailableUntil = 0;
  private consecutiveFailures = 0;
  private readonly etagCache = new Map<string, EtagCacheEntry>();

  constructor(private readonly monitor: NetworkQualityMonitor) {}

  isInCooldown(now = Date.now()): boolean {
    return now < this.unavailableUntil;
  }

  clearEtagCache(): void {
    this.etagCache.clear();
  }

  private getLruEtag(key: string): EtagCacheEntry | undefined {
    const entry = this.etagCache.get(key);
    if (!entry) return undefined;
    this.etagCache.delete(key);
    this.etagCache.set(key, entry);
    return entry;
  }

  private setLruEtag(key: string, etag: string, data: unknown): void {
    if (this.etagCache.has(key)) {
      this.etagCache.delete(key);
    }
    while (this.etagCache.size >= MAX_ETAG_CACHE_ENTRIES) {
      const oldest = this.etagCache.keys().next().value;
      if (!oldest) break;
      this.etagCache.delete(oldest);
    }
    this.etagCache.set(key, { etag, data });
  }

  private recordFailure(reason: 'missing' | 'server' | 'timeout'): void {
    this.consecutiveFailures = Math.min(5, this.consecutiveFailures + 1);
    const now = Date.now();
    if (reason === 'missing') {
      // Static preview, non-JSON SPA rewrite, or unconfigured Vercel route: bypass to direct Supabase RPCs
      this.unavailableUntil = Math.max(this.unavailableUntil, now + 300_000);
      return;
    }
    if (this.consecutiveFailures >= 2 || reason === 'server') {
      // Transient 5xx or consecutive aborted timeouts: back off edge temporarily (15s..60s)
      this.unavailableUntil = Math.max(
        this.unavailableUntil,
        now + Math.min(60_000, 15_000 * this.consecutiveFailures)
      );
    }
  }

  async fetchJson<T>(
    pathWithQuery: string,
    overrideTimeoutMs?: number,
    requestInit: RequestInit = {}
  ): Promise<EdgeFetchResult<T>> {
    if (this.isInCooldown()) {
      return { ok: false, routeMissing: true, status: 404 };
    }
    const method = String(requestInit.method || 'GET').toUpperCase();
    const isCacheableMethod = method === 'GET' || method === 'POST';
    const bodyKey =
      method === 'POST' && typeof requestInit.body === 'string' && requestInit.body.length <= 512
        ? `|${requestInit.body}`
        : '';
    const cacheKey = isCacheableMethod ? `${method}:${pathWithQuery}${bodyKey}` : '';
    const cachedEntry = cacheKey ? this.getLruEtag(cacheKey) : undefined;

    const timeoutMs = overrideTimeoutMs ?? this.monitor.getAdaptiveEdgeTimeoutMs();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...(requestInit.headers as Record<string, string> | undefined),
      };
      if (cachedEntry?.etag && !headers['If-None-Match'] && !headers['if-none-match']) {
        headers['If-None-Match'] = cachedEntry.etag;
      }

      const res = await fetch(pathWithQuery, {
        ...requestInit,
        headers,
        signal: controller.signal,
      });

      if (res.status === 304 && cachedEntry) {
        this.consecutiveFailures = 0;
        this.unavailableUntil = 0;
        this.monitor.recordLatency(Date.now() - startedAt, true);
        return { ok: true, data: cachedEntry.data as T, notModified: true };
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 404 || res.status === 501 || !contentType.includes('application/json')) {
        this.recordFailure('missing');
        return { ok: false, routeMissing: true, status: res.status };
      }
      if (!res.ok) {
        if (res.status >= 500) {
          this.recordFailure('server');
          this.monitor.recordLatency(Date.now() - startedAt, false);
        }
        return { ok: false, routeMissing: false, status: res.status };
      }
      const data = (await res.json()) as T;
      const responseEtag = res.headers.get('etag');
      if (cacheKey && responseEtag) {
        this.setLruEtag(cacheKey, responseEtag, data);
      }
      this.consecutiveFailures = 0;
      this.unavailableUntil = 0;
      this.monitor.recordLatency(Date.now() - startedAt, true);
      return { ok: true, data };
    } catch {
      this.recordFailure('timeout');
      this.monitor.recordLatency(Date.now() - startedAt, false);
      return { ok: false, routeMissing: false, status: 0 };
    } finally {
      clearTimeout(timer);
    }
  }
}
