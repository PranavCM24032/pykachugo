import type { CachedSubmissionRecord } from '../../types/game';
import { getSyncConfig } from '../configService';
import type {
  AdaptiveCircuitBreaker,
  NetworkQualityMonitor,
  SlidingWindowRateLimiter,
} from './networkResilience';

export interface OutboxEngineDeps {
  hasRemoteBackend: () => boolean;
  networkMonitor: NetworkQualityMonitor;
  circuitBreaker: AdaptiveCircuitBreaker;
  batchRateLimiter: SlidingWindowRateLimiter;
  getEpoch: () => number;
  retryPendingRegistrations: () => Promise<{ attempted: number; synced: number }>;
  recoverStuckSyncing: () => Promise<number>;
  claimReadyBatch: (limit: number, maxRetries: number) => Promise<CachedSubmissionRecord[]>;
  dispatchBatch: (
    batch: CachedSubmissionRecord[]
  ) => Promise<Array<{ submissionId: string; ok: boolean; error?: string }>>;
  markBatchOutcome: (
    outcomes: Array<{ submissionId: string; ok: boolean; error?: string; nonRetryable?: boolean }>
  ) => Promise<void>;
  isNonRetryableError: (message: string) => boolean;
  pruneSynced: (epoch: number) => Promise<void>;
  refreshSyncStatus: () => Promise<unknown>;
  flushGameplayState: () => Promise<void>;
}

/**
 * OOP Outbox Sync Engine coordinating offline queue draining, registration dirty-flag gating,
 * adaptive slow-network batch sizing, exponential jittered backoff, and online recovery bursts.
 */
export class OutboxSyncEngine {
  private flushInFlight = false;
  private pendingImmediateFlush = false;
  private batchRetryTimerId: number | null = null;
  private eventFlushTimerId: number | null = null;
  private consecutiveBatchFailures = 0;
  // Null means unchecked on boot; once clean, idle ticks skip scanning the IDB registrations store.
  private registrationsDirty: boolean | null = null;

  constructor(private readonly deps: OutboxEngineDeps) {}

  markRegistrationsDirty(): void {
    this.registrationsDirty = true;
  }

  markRegistrationsClean(): void {
    this.registrationsDirty = false;
  }

  scheduleDelayedRetryIfNeeded(): void {
    if (this.batchRetryTimerId !== null) return;
    const syncCfg = getSyncConfig();
    const expFactor = Math.min(8, Math.pow(2, this.consecutiveBatchFailures));
    const jitter = 0.75 + Math.random() * 0.65;
    const delayMs = Math.min(45_000, Math.round(syncCfg.baseBackoffMs * expFactor * jitter));
    this.batchRetryTimerId = setTimeout(() => {
      this.batchRetryTimerId = null;
      void this.flush(false);
    }, delayMs) as unknown as number;
  }

  scheduleCoalescedEventFlush(): void {
    if (!this.deps.hasRemoteBackend() || !this.deps.networkMonitor.isOnline()) return;
    if (this.eventFlushTimerId !== null) return;
    const jitterMs = Math.floor(Math.random() * 700);
    const baseDelay = this.deps.networkMonitor.getTier() === 'slow' ? 2800 : 1800;
    this.eventFlushTimerId = setTimeout(() => {
      this.eventFlushTimerId = null;
      void this.flush(false);
    }, baseDelay + jitterMs) as unknown as number;
  }

  async flush(ignoreRetryBackoff = false): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
  }> {
    if (!this.deps.hasRemoteBackend() || !this.deps.networkMonitor.isOnline()) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }
    if (this.flushInFlight) {
      if (ignoreRetryBackoff) {
        this.pendingImmediateFlush = true;
      }
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    const circuitGate = this.deps.circuitBreaker.canAttempt();
    if (!circuitGate.allowed) {
      this.scheduleDelayedRetryIfNeeded();
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    const batchRate = await this.deps.batchRateLimiter.acquireOrWait(
      'outbox_flush',
      ignoreRetryBackoff ? 1200 : 300
    );
    if (!batchRate.acquired) {
      if (circuitGate.isProbe) {
        this.deps.circuitBreaker.releaseProbe();
      }
      this.scheduleDelayedRetryIfNeeded();
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    this.flushInFlight = true;
    let totalProcessed = 0;
    let totalSucceeded = 0;
    let totalFailed = 0;
    let didAttemptDispatch = false;

    try {
      // Only hit registrations IndexedDB store on initial boot check, forced sync, or when dirty.
      if (this.registrationsDirty !== false || ignoreRetryBackoff) {
        const regResult = await this.deps.retryPendingRegistrations();
        this.registrationsDirty = regResult.attempted > regResult.synced;
      }

      const syncCfg = getSyncConfig();
      if (ignoreRetryBackoff) {
        await this.deps.recoverStuckSyncing();
      }

      const adaptiveBatchSize = this.deps.networkMonitor.getAdaptiveBatchSize(syncCfg.batchSize);
      const maxRounds = circuitGate.isProbe ? 1 : 5;
      for (let round = 0; round < maxRounds; round++) {
        const batch = await this.deps.claimReadyBatch(adaptiveBatchSize, syncCfg.maxRetries);
        if (batch.length === 0) break;

        await this.deps.refreshSyncStatus();

        let rawOutcomes: Array<{ submissionId: string; ok: boolean; error?: string }>;
        try {
          didAttemptDispatch = true;
          rawOutcomes = await this.deps.dispatchBatch(batch);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Network error during batch sync';
          rawOutcomes = batch.map((b) => ({
            submissionId: b.submissionId,
            ok: false,
            error: errMsg,
          }));
        }

        const outcomes = rawOutcomes.map((o) => ({
          ...o,
          nonRetryable: !o.ok && this.deps.isNonRetryableError(o.error || ''),
        }));

        await this.deps.markBatchOutcome(outcomes);
        totalProcessed += outcomes.length;
        const okCount = outcomes.filter((o) => o.ok).length;
        totalSucceeded += okCount;
        totalFailed += outcomes.length - okCount;

        const hasTransientFailure = outcomes.some((o) => !o.ok && !o.nonRetryable);
        if (okCount === 0 && hasTransientFailure) {
          this.consecutiveBatchFailures = Math.min(5, this.consecutiveBatchFailures + 1);
          this.scheduleDelayedRetryIfNeeded();
          break;
        }
        this.consecutiveBatchFailures = 0;
      }

      await this.deps.flushGameplayState().catch(() => {});
      await this.deps.pruneSynced(this.deps.getEpoch());
      await this.deps.refreshSyncStatus();
    } finally {
      if (circuitGate.isProbe && !didAttemptDispatch) {
        this.deps.circuitBreaker.releaseProbe();
      }
      this.flushInFlight = false;
      if (this.pendingImmediateFlush) {
        this.pendingImmediateFlush = false;
        setTimeout(() => {
          void this.flush(true);
        }, 25);
      }
    }

    return { processed: totalProcessed, succeeded: totalSucceeded, failed: totalFailed };
  }

  startLoop(): () => void {
    const syncCfg = getSyncConfig();
    let stopped = false;
    let loopTimerId: number | null = null;
    let onlineBurstTimerId: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (stopped) return;
      if (loopTimerId !== null) clearTimeout(loopTimerId);
      loopTimerId = setTimeout(() => {
        loopTimerId = null;
        if (stopped) return;
        const isHidden = typeof document !== 'undefined' && document.hidden;
        const runFlush = isHidden ? Promise.resolve() : this.flush(false);
        void runFlush.finally(() => {
          const jitter = Math.floor((Math.random() - 0.5) * 8000);
          const tierBoost = this.deps.networkMonitor.getTier() === 'slow' ? 3000 : 0;
          const hiddenMultiplier = isHidden ? 2.5 : 1;
          scheduleNext(
            Math.max(5000, Math.round((syncCfg.syncIntervalMs + tierBoost) * hiddenMultiplier) + jitter)
          );
        });
      }, delayMs) as unknown as number;
    };

    const handleVisibilityChange = () => {
      if (stopped || typeof document === 'undefined') return;
      if (document.hidden) {
        // Best-effort quick flush of dirty gameplay state / outbox as user switches tabs
        void this.flush(false);
      } else if (this.deps.networkMonitor.isOnline()) {
        // Spread return-to-tab reconnects slightly to avoid simultaneous polls
        scheduleNext(400 + Math.floor(Math.random() * 1400));
      }
    };

    const handleOnline = () => {
      this.markRegistrationsDirty();
      void this.deps.refreshSyncStatus();
      if (onlineBurstTimerId !== null) {
        clearTimeout(onlineBurstTimerId);
      }
      // Spread reconnect bursts across 300-2800ms across 300 devices
      onlineBurstTimerId = setTimeout(() => {
        onlineBurstTimerId = null;
        if (!stopped) {
          void this.flush(true);
        }
      }, 300 + Math.floor(Math.random() * 2500)) as unknown as number;
    };

    const handleOffline = () => {
      void this.deps.refreshSyncStatus();
    };

    scheduleNext(1200 + Math.floor(Math.random() * 2600));
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      stopped = true;
      if (loopTimerId !== null) {
        clearTimeout(loopTimerId);
        loopTimerId = null;
      }
      if (onlineBurstTimerId !== null) {
        clearTimeout(onlineBurstTimerId);
        onlineBurstTimerId = null;
      }
      if (this.batchRetryTimerId !== null) {
        clearTimeout(this.batchRetryTimerId);
        this.batchRetryTimerId = null;
      }
      if (this.eventFlushTimerId !== null) {
        clearTimeout(this.eventFlushTimerId);
        this.eventFlushTimerId = null;
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }
}
