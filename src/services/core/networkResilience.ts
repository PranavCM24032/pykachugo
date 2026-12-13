import type { BackendCircuitState, BackendHealthSnapshot } from '../gameBackend';

export type NetworkTier = 'offline' | 'slow' | 'moderate' | 'fast';

export enum RequestPriority {
  CRITICAL = 0, // Auth, StartCode, Solves, SignOut flush
  HIGH = 1, // Starter pack, Linked puzzle pools, Gameplay state restore
  BACKGROUND = 2, // Game meta, telemetry events, heartbeat/current_puzzle
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
}

/**
 * O(1) Fixed-capacity circular buffer backed by Float64Array.
 * Eliminates array shifting/splicing allocations under 60-300 user bursts.
 */
export class CircularTimestampBuffer {
  private readonly buffer: Float64Array;
  private head = 0;
  private count = 0;

  constructor(private readonly capacity: number) {
    this.buffer = new Float64Array(Math.max(1, capacity));
  }

  get length(): number {
    return this.count;
  }

  push(value: number): void {
    const idx = (this.head + this.count) % this.capacity;
    if (this.count < this.capacity) {
      this.buffer[idx] = value;
      this.count += 1;
    } else {
      this.buffer[this.head] = value;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  oldest(): number {
    if (this.count === 0) return 0;
    return this.buffer[this.head];
  }

  pruneOlderThanOrEqual(cutoff: number): void {
    while (this.count > 0 && this.buffer[this.head] <= cutoff) {
      this.head = (this.head + 1) % this.capacity;
      this.count -= 1;
    }
  }

  toSortedArray(): number[] {
    if (this.count === 0) return [];
    const out = new Array<number>(this.count);
    for (let i = 0; i < this.count; i++) {
      out[i] = this.buffer[(this.head + i) % this.capacity];
    }
    out.sort((a, b) => a - b);
    return out;
  }
}

/**
 * O(1) Sliding Window Rate Limiter using CircularTimestampBuffer per key.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, CircularTimestampBuffer>();
  private readonly maxKeys = 512;

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number
  ) {}

  private getPrunedBucket(key: string, now: number): CircularTimestampBuffer | null {
    const bucket = this.buckets.get(key);
    if (!bucket) return null;
    bucket.pruneOlderThanOrEqual(now - this.windowMs);
    if (bucket.length === 0) {
      this.buckets.delete(key);
      return null;
    }
    return bucket;
  }

  private ensureBucket(key: string): CircularTimestampBuffer {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) {
        const firstKey = this.buckets.keys().next().value;
        if (firstKey !== undefined) this.buckets.delete(firstKey);
      }
      bucket = new CircularTimestampBuffer(this.maxRequests);
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  check(key = 'default'): { allowed: boolean; waitMs: number; remaining: number } {
    const now = Date.now();
    const bucket = this.getPrunedBucket(key, now);
    const len = bucket ? bucket.length : 0;
    if (bucket && len >= this.maxRequests) {
      const waitMs = Math.max(50, bucket.oldest() + this.windowMs - now);
      return { allowed: false, waitMs, remaining: 0 };
    }
    return {
      allowed: true,
      waitMs: 0,
      remaining: Math.max(0, this.maxRequests - len),
    };
  }

  tryAcquire(key = 'default'): { allowed: boolean; waitMs: number; remaining: number } {
    const now = Date.now();
    const existing = this.getPrunedBucket(key, now);
    if (existing && existing.length >= this.maxRequests) {
      const waitMs = Math.max(50, existing.oldest() + this.windowMs - now);
      return { allowed: false, waitMs, remaining: 0 };
    }
    const bucket = existing || this.ensureBucket(key);
    bucket.push(now);
    return {
      allowed: true,
      waitMs: 0,
      remaining: Math.max(0, this.maxRequests - bucket.length),
    };
  }

  async acquireOrWait(
    key = 'default',
    maxWaitMs = 2000
  ): Promise<{ acquired: boolean; waitedMs: number; waitMs: number }> {
    const first = this.tryAcquire(key);
    if (first.allowed) return { acquired: true, waitedMs: 0, waitMs: 0 };
    if (first.waitMs > maxWaitMs) {
      return { acquired: false, waitedMs: 0, waitMs: first.waitMs };
    }
    const delay = first.waitMs + Math.floor(Math.random() * 120);
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    const second = this.tryAcquire(key);
    return {
      acquired: second.allowed,
      waitedMs: delay,
      waitMs: second.waitMs,
    };
  }
}

/**
 * Adaptive Network Quality Monitor combining browser NetworkInformation hints
 * with EWMA backend round-trip latency measurements.
 */
export class NetworkQualityMonitor {
  private ewmaRttMs = 0;
  private transientStreak = 0;

  private getConnectionInfo(): NetworkInformationLike | null {
    if (typeof navigator === 'undefined') return null;
    const nav = navigator as Navigator & {
      connection?: NetworkInformationLike;
      mozConnection?: NetworkInformationLike;
      webkitConnection?: NetworkInformationLike;
    };
    return nav.connection || nav.mozConnection || nav.webkitConnection || null;
  }

  isOnline(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  recordLatency(rttMs: number, ok: boolean): void {
    if (ok && Number.isFinite(rttMs) && rttMs >= 0) {
      const clamped = Math.min(20_000, Math.max(5, rttMs));
      this.ewmaRttMs =
        this.ewmaRttMs <= 0 ? clamped : Math.round(this.ewmaRttMs * 0.72 + clamped * 0.28);
      this.transientStreak = 0;
    } else if (!ok) {
      this.transientStreak = Math.min(8, this.transientStreak + 1);
    }
  }

  getTier(): NetworkTier {
    if (!this.isOnline()) return 'offline';
    const conn = this.getConnectionInfo();
    const eff = String(conn?.effectiveType || '').toLowerCase();
    const navRtt = Number(conn?.rtt || 0);
    const downlink = Number(conn?.downlink || 0);
    if (
      conn?.saveData ||
      eff === 'slow-2g' ||
      eff === '2g' ||
      (navRtt >= 900) ||
      (downlink > 0 && downlink < 0.45) ||
      this.ewmaRttMs >= 2600 ||
      this.transientStreak >= 3
    ) {
      return 'slow';
    }
    if (
      eff === '3g' ||
      navRtt >= 300 ||
      (downlink > 0 && downlink < 1.5) ||
      this.ewmaRttMs >= 1100 ||
      this.transientStreak >= 1
    ) {
      return 'moderate';
    }
    return 'fast';
  }

  getAdaptiveRpcTimeoutMs(baseMs: number): number {
    const tier = this.getTier();
    if (tier === 'slow') return Math.min(16_000, Math.round(baseMs * 1.65));
    if (tier === 'moderate') return Math.min(12_000, Math.round(baseMs * 1.25));
    return baseMs;
  }

  getAdaptiveEdgeTimeoutMs(): number {
    const tier = this.getTier();
    if (tier === 'slow') return 3500;
    if (tier === 'moderate') return 2600;
    return 1900;
  }

  getAdaptiveBatchSize(baseBatchSize: number): number {
    const tier = this.getTier();
    if (tier === 'slow') return Math.max(2, Math.min(5, Math.ceil(baseBatchSize * 0.4)));
    if (tier === 'moderate') return Math.max(4, Math.min(8, Math.ceil(baseBatchSize * 0.7)));
    return Math.max(1, baseBatchSize);
  }

  getMaxConcurrentRequests(): number {
    const tier = this.getTier();
    if (tier === 'slow') return 2;
    if (tier === 'moderate') return 3;
    return 4;
  }
}

/**
 * OOP Adaptive Circuit Breaker with typed latency ring buffer and telemetry snapshot.
 */
export class AdaptiveCircuitBreaker {
  private state: BackendCircuitState = 'CLOSED';
  private openUntil = 0;
  private tripCount = 0;
  private consecutiveTransientFailures = 0;
  private halfOpenProbeInFlight = false;
  private totalRequests = 0;
  private failedRequests = 0;
  private rateLimitedCount = 0;
  private timeoutCount = 0;
  private lastError: string | undefined;
  private readonly latencies = new CircularTimestampBuffer(100);

  constructor(
    private readonly failureThreshold = 5,
    private readonly baseCooldownMs = 10_000,
    private readonly maxCooldownMs = 60_000,
    private readonly monitor?: NetworkQualityMonitor
  ) {}

  canAttempt(): { allowed: boolean; isProbe: boolean } {
    if (this.state === 'CLOSED') {
      return { allowed: true, isProbe: false };
    }
    const now = Date.now();
    if (this.state === 'OPEN') {
      if (now < this.openUntil) {
        return { allowed: false, isProbe: false };
      }
      this.state = 'HALF_OPEN';
      this.halfOpenProbeInFlight = false;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenProbeInFlight) {
        return { allowed: false, isProbe: false };
      }
      this.halfOpenProbeInFlight = true;
      return { allowed: true, isProbe: true };
    }
    return { allowed: true, isProbe: false };
  }

  releaseProbe(): void {
    if (this.state === 'HALF_OPEN') {
      this.halfOpenProbeInFlight = false;
    }
  }

  recordSuccess(latencyMs: number): void {
    const clean = Math.max(0, Math.round(latencyMs));
    this.totalRequests += 1;
    this.latencies.push(clean);
    this.monitor?.recordLatency(clean, true);
    this.consecutiveTransientFailures = 0;
    this.tripCount = 0;
    this.openUntil = 0;
    this.halfOpenProbeInFlight = false;
    this.state = 'CLOSED';
  }

  recordFailure(latencyMs: number, errorMessage?: string, transient = true): void {
    const clean = Math.max(0, Math.round(latencyMs));
    this.totalRequests += 1;
    this.failedRequests += 1;
    this.latencies.push(clean);
    this.monitor?.recordLatency(clean, !transient);

    if (errorMessage) {
      this.lastError = errorMessage;
      const lower = errorMessage.toLowerCase();
      if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
        this.rateLimitedCount += 1;
      }
      if (lower.includes('timed out')) {
        this.timeoutCount += 1;
      }
    }

    this.halfOpenProbeInFlight = false;
    if (!transient) return;

    this.consecutiveTransientFailures += 1;
    if (this.state === 'HALF_OPEN' || this.consecutiveTransientFailures >= this.failureThreshold) {
      this.tripCount = Math.min(4, this.tripCount + 1);
      const base = this.baseCooldownMs * Math.pow(2, Math.max(0, this.tripCount - 1));
      const jitter = 0.8 + Math.random() * 0.4;
      const cooldown = Math.min(this.maxCooldownMs, Math.round(base * jitter));
      this.state = 'OPEN';
      this.openUntil = Date.now() + cooldown;
    }
  }

  getHealthSnapshot(): BackendHealthSnapshot {
    const sorted = this.latencies.toSortedArray();
    const percentile = (p: number): number => {
      if (sorted.length === 0) return 0;
      const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
      return sorted[idx];
    };
    return {
      circuitState: this.state,
      openUntil: this.openUntil,
      consecutiveTransientFailures: this.consecutiveTransientFailures,
      totalRequests: this.totalRequests,
      failedRequests: this.failedRequests,
      rateLimitedCount: this.rateLimitedCount,
      timeoutCount: this.timeoutCount,
      p50LatencyMs: percentile(0.5),
      p95LatencyMs: percentile(0.95),
      lastError: this.lastError,
    };
  }
}

/**
 * Singleflight coalescer: shares one in-flight Promise across identical keys.
 */
export class SingleflightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = Promise.resolve()
      .then(fn)
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  has(key: string): boolean {
    return this.inFlight.has(key);
  }

  keysWithPrefix(prefix: string): Array<Promise<unknown>> {
    const out: Array<Promise<unknown>> = [];
    this.inFlight.forEach((promise, key) => {
      if (key.startsWith(prefix)) out.push(promise);
    });
    return out;
  }
}

interface QueuedTask {
  priority: RequestPriority;
  task: () => Promise<void>;
}

/**
 * OS-style 3-lane Priority Request Scheduler.
 * CRITICAL lane (auth, startcode, solves) bypasses queued BACKGROUND work and
 * scales concurrency conservatively on 2G/slow connections to avoid TCP/HTTP head-of-line stalls.
 */
export class PriorityRequestScheduler {
  private activeCount = 0;
  private readonly queues: [QueuedTask[], QueuedTask[], QueuedTask[]] = [[], [], []];

  constructor(private readonly monitor: NetworkQualityMonitor) {}

  schedule<T>(priority: RequestPriority, fn: () => Promise<T>): Promise<T> {
    // CRITICAL requests never queue behind HIGH/BACKGROUND saturation when active <= max+1
    const maxConcurrent =
      priority === RequestPriority.CRITICAL
        ? this.monitor.getMaxConcurrentRequests() + 2
        : this.monitor.getMaxConcurrentRequests();

    if (this.activeCount < maxConcurrent) {
      return this.executeNow(fn);
    }

    return new Promise<T>((resolve, reject) => {
      this.queues[priority].push({
        priority,
        task: async () => {
          try {
            resolve(await fn());
          } catch (err) {
            reject(err);
          }
        },
      });
      this.drain();
    });
  }

  private async executeNow<T>(fn: () => Promise<T>): Promise<T> {
    this.activeCount += 1;
    try {
      return await fn();
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.drain();
    }
  }

  private drain(): void {
    while (true) {
      const next =
        this.queues[RequestPriority.CRITICAL][0] ||
        this.queues[RequestPriority.HIGH][0] ||
        this.queues[RequestPriority.BACKGROUND][0];
      if (!next) return;

      const limit =
        next.priority === RequestPriority.CRITICAL
          ? this.monitor.getMaxConcurrentRequests() + 2
          : this.monitor.getMaxConcurrentRequests();
      if (this.activeCount >= limit) return;

      this.queues[next.priority].shift();
      this.activeCount += 1;
      void next.task().finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drain();
      });
    }
  }
}
