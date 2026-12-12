import { getCacheConfig, getSyncConfig } from './configService';
import { MAX_ATTACK_ID } from '../utils/elementResolver';
import type {
  CachedRegistrationRecord,
  CachedSubmissionRecord,
  CatalogCacheMeta,
  MemeEntry,
  Puzzle,
  PuzzleSummary,
  RegistrationSyncStatus,
  SubmissionSyncStatus,
} from '../types/game';

const STORE_REGISTRATIONS = 'registrations';
const STORE_PUZZLES = 'puzzles';
const STORE_MEMES = 'memes';
const STORE_CATALOG_META = 'catalog_meta';
const STORE_SUBMISSIONS = 'submissions';
const STORE_SESSION_STATE = 'session_state';

interface StoredPuzzleRow extends Puzzle {
  cacheKey: string;
  epoch: number;
  linkidUpper: string;
}

interface StoredMemeRow extends MemeEntry {
  cacheKey: string;
  epoch: number;
  memeidUpper: string;
}

interface StoredSessionStateRow {
  stateKey: string;
  value: unknown;
  updatedAt: number;
}

export interface CacheDiagnostics {
  storageBackend: 'indexeddb' | 'memory-fallback';
  registrationsCount: number;
  puzzlesCount: number;
  memesCount: number;
  pendingSubmissions: number;
  syncingSubmissions: number;
  failedSubmissions: number;
  syncedSubmissions: number;
  estimatedUsageBytes: number | null;
  estimatedQuotaBytes: number | null;
}

// ==========================================
// PURE TYPESCRIPT SHA-256 (OFFLINE VERIFIER)
// Matches PostgreSQL encode(digest(UPPER(TRIM(val)), 'sha256'), 'hex')
// ==========================================
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256NormalizedHex(input: unknown): string {
  const normalized = String(input ?? '').trim().toUpperCase();
  const encoder = new TextEncoder();
  const bytes = encoder.encode(normalized);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

// ==========================================
// INDEXEDDB CONNECTION & SAFE FALLBACK
// ==========================================
let dbPromise: Promise<IDBDatabase | null> | null = null;
let memoryFallbackActive = false;
let fullCacheResetInProgress = false;
let sessionWriteGeneration = 0;
const memoryFallbackStores = {
  registrations: new Map<string, CachedRegistrationRecord>(),
  puzzles: new Map<string, StoredPuzzleRow>(),
  memes: new Map<string, StoredMemeRow>(),
  catalogMeta: new Map<string, CatalogCacheMeta>(),
  submissions: new Map<string, CachedSubmissionRecord>(),
  sessionState: new Map<string, StoredSessionStateRow>(),
};
const sessionStateReadCache = new Map<string, StoredSessionStateRow>();
const pendingSessionWrites = new Map<string, StoredSessionStateRow>();
const sessionWriteFlushers = new Map<string, Promise<void>>();

function hasIndexedDbSupport(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export async function openCacheDb(): Promise<IDBDatabase | null> {
  if (memoryFallbackActive || !hasIndexedDbSupport()) {
    memoryFallbackActive = true;
    return null;
  }
  if (dbPromise) return dbPromise;

  const { dbName, dbVersion } = getCacheConfig();

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(dbName, dbVersion);

      request.onupgradeneeded = () => {
        const db = request.result;
        const upgradeTransaction = request.transaction;
        if (!upgradeTransaction) throw new Error('IndexedDB upgrade transaction unavailable');

        const getStore = (name: string, keyPath: string) =>
          db.objectStoreNames.contains(name)
            ? upgradeTransaction.objectStore(name)
            : db.createObjectStore(name, { keyPath });
        const ensureIndex = (
          store: IDBObjectStore,
          name: string,
          keyPath: string | string[]
        ) => {
          if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, { unique: false });
        };

        const regStore = getStore(STORE_REGISTRATIONS, 'registrationId');
        ensureIndex(regStore, 'by_tid_epoch', ['tid', 'epoch']);
        ensureIndex(regStore, 'by_status', 'status');
        ensureIndex(regStore, 'by_updated_at', 'updatedAt');

        const puzzleStore = getStore(STORE_PUZZLES, 'cacheKey');
        ensureIndex(puzzleStore, 'by_epoch', 'epoch');
        ensureIndex(puzzleStore, 'by_epoch_linkid', ['epoch', 'linkidUpper']);

        const memeStore = getStore(STORE_MEMES, 'cacheKey');
        ensureIndex(memeStore, 'by_epoch', 'epoch');

        getStore(STORE_CATALOG_META, 'metaKey');

        const subStore = getStore(STORE_SUBMISSIONS, 'submissionId');
        ensureIndex(subStore, 'by_status', 'status');
        ensureIndex(subStore, 'by_dedupe_key', 'dedupeKey');
        ensureIndex(subStore, 'by_tid_epoch', ['tid', 'epoch']);
        ensureIndex(subStore, 'by_next_retry', 'nextRetryAt');

        getStore(STORE_SESSION_STATE, 'stateKey');
      };

      request.onsuccess = () => {
        const db = request.result;
        if (memoryFallbackActive) {
          db.close();
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        memoryFallbackActive = true;
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        memoryFallbackActive = true;
        dbPromise = null;
        resolve(null);
      };
    } catch {
      memoryFallbackActive = true;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function toPuzzleSummary(p: Puzzle): PuzzleSummary {
  return {
    id: p.id,
    linkid: p.linkid,
    badgeId: p.badgeId,
    nextPuzzleId: Array.isArray(p.nextPuzzleId) ? p.nextPuzzleId : [],
    requiresStartCode: Boolean(p.requiresStartCode || p.startCodeDigest || p.startCode),
    locationClue: p.locationClue || '',
    level: p.level,
    points: p.points,
    hasHint: p.hasHint,
    hintPenalty: p.hintPenalty,
    tabSwitchPenaltySeconds: p.tabSwitchPenaltySeconds,
    pokemonId: p.pokemonId,
    pokemonName: p.pokemonName,
    attackId:
      p.attackId && Number(p.attackId) >= 1 && Number(p.attackId) <= MAX_ATTACK_ID
        ? Math.floor(Number(p.attackId))
        : undefined,
    revealMode: p.revealMode,
    mapReward: p.mapReward,
  };
}

function stripStorageKeysFromPuzzle(row: StoredPuzzleRow): Puzzle {
  const { cacheKey: _ck, epoch: _ep, linkidUpper: _lu, ...rest } = row;
  return rest;
}

function stripStorageKeysFromMeme(row: StoredMemeRow): MemeEntry {
  const { cacheKey: _ck, epoch: _ep, memeidUpper: _mu, ...rest } = row;
  return rest;
}

// ==========================================
// 1. REGISTRATION CACHE (IndexedDB)
// ==========================================
export async function saveRegistrationRecordIdb(
  record: CachedRegistrationRecord
): Promise<CachedRegistrationRecord> {
  const db = await openCacheDb();
  if (!db) {
    memoryFallbackStores.registrations.set(record.registrationId, record);
    return record;
  }

  const tx = db.transaction(STORE_REGISTRATIONS, 'readwrite');
  const store = tx.objectStore(STORE_REGISTRATIONS);
  store.put(record);
  await idbTxDone(tx);
  return record;
}

export async function getRegistrationByIdIdb(
  registrationId: string
): Promise<CachedRegistrationRecord | null> {
  if (!registrationId) return null;
  const db = await openCacheDb();
  if (!db) {
    return memoryFallbackStores.registrations.get(registrationId) || null;
  }
  const tx = db.transaction(STORE_REGISTRATIONS, 'readonly');
  const res = await idbReq<CachedRegistrationRecord | undefined>(
    tx.objectStore(STORE_REGISTRATIONS).get(registrationId)
  );
  return res || null;
}

export async function getLatestRegistrationRecordIdb(
  epoch?: number
): Promise<CachedRegistrationRecord | null> {
  const hasEpochFilter = typeof epoch === 'number' && epoch > 0;
  const db = await openCacheDb();
  if (!db) {
    let best: CachedRegistrationRecord | null = null;
    for (const row of memoryFallbackStores.registrations.values()) {
      if (hasEpochFilter && row.epoch !== epoch) continue;
      if (!best || row.updatedAt > best.updatedAt) {
        best = row;
      }
    }
    return best;
  }

  const tx = db.transaction(STORE_REGISTRATIONS, 'readonly');
  const idx = tx.objectStore(STORE_REGISTRATIONS).index('by_updated_at');
  return new Promise<CachedRegistrationRecord | null>((resolve, reject) => {
    const req = idx.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(null);
        return;
      }
      const row = cursor.value as CachedRegistrationRecord;
      if (!hasEpochFilter || row.epoch === epoch) {
        resolve(row);
        return;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('Failed to scan registrations'));
  });
}

export async function getPendingOrFailedRegistrationsIdb(): Promise<CachedRegistrationRecord[]> {
  const staleCutoff = Date.now() - 15000;
  const db = await openCacheDb();
  let pending: CachedRegistrationRecord[] = [];
  let failed: CachedRegistrationRecord[] = [];
  let syncing: CachedRegistrationRecord[] = [];

  if (!db) {
    for (const r of memoryFallbackStores.registrations.values()) {
      if (r.status === 'pending') pending.push(r);
      else if (r.status === 'failed') failed.push(r);
      else if (r.status === 'syncing') syncing.push(r);
    }
  } else {
    const tx = db.transaction(STORE_REGISTRATIONS, 'readonly');
    const statusIdx = tx.objectStore(STORE_REGISTRATIONS).index('by_status');
    [pending, failed, syncing] = await Promise.all([
      idbReq<CachedRegistrationRecord[]>(statusIdx.getAll(IDBKeyRange.only('pending'))),
      idbReq<CachedRegistrationRecord[]>(statusIdx.getAll(IDBKeyRange.only('failed'))),
      idbReq<CachedRegistrationRecord[]>(statusIdx.getAll(IDBKeyRange.only('syncing'))),
    ]);
  }

  return [
    ...pending,
    ...failed,
    ...syncing.filter((r) => r.updatedAt < staleCutoff),
  ].sort((a, b) => a.createdAt - b.createdAt);
}

export async function updateRegistrationStatusIdb(
  registrationId: string,
  status: RegistrationSyncStatus,
  patch?: Partial<CachedRegistrationRecord>
): Promise<CachedRegistrationRecord | null> {
  const existing = await getRegistrationByIdIdb(registrationId);
  if (!existing) return null;
  const next: CachedRegistrationRecord = {
    ...existing,
    ...patch,
    status,
    updatedAt: Date.now(),
  };
  return saveRegistrationRecordIdb(next);
}

export async function deleteRegistrationRecordIdb(registrationId: string): Promise<void> {
  if (!registrationId) return;
  const db = await openCacheDb();
  if (!db) {
    memoryFallbackStores.registrations.delete(registrationId);
    return;
  }
  const tx = db.transaction(STORE_REGISTRATIONS, 'readwrite');
  tx.objectStore(STORE_REGISTRATIONS).delete(registrationId);
  await idbTxDone(tx);
}

// ==========================================
// 2. BULK PUZZLE & MEME CATALOG CACHE (IndexedDB)
// ==========================================
export function getCatalogMetaKey(epoch: number): string {
  return `catalog_ep_${Math.max(1, Math.floor(epoch))}`;
}

export async function getCatalogMetaIdb(epoch: number): Promise<CatalogCacheMeta | null> {
  const metaKey = getCatalogMetaKey(epoch);
  const db = await openCacheDb();
  if (!db) {
    return memoryFallbackStores.catalogMeta.get(metaKey) || null;
  }
  const tx = db.transaction(STORE_CATALOG_META, 'readonly');
  const meta = await idbReq<CatalogCacheMeta | undefined>(
    tx.objectStore(STORE_CATALOG_META).get(metaKey)
  );
  return meta || null;
}

export async function hasValidCatalogInIdb(
  epoch: number,
  expectedCatalogVersion?: number
): Promise<boolean> {
  const meta = await getCatalogMetaIdb(epoch);
  if (!meta || meta.puzzleCount <= 0) return false;
  if (Date.now() > meta.expiresAt) return false;
  if (
    typeof expectedCatalogVersion === 'number' &&
    expectedCatalogVersion > 0 &&
    meta.catalogVersion !== expectedCatalogVersion
  ) {
    return false;
  }
  if (meta.verifiedStorage) return true;

  const db = await openCacheDb();
  if (db) return false;
  const memoryPuzzleCount = Array.from(memoryFallbackStores.puzzles.values()).filter(
    (puzzle) => puzzle.epoch === Math.max(1, Math.floor(epoch))
  ).length;
  return memoryPuzzleCount >= meta.puzzleCount;
}

export async function storeBulkCatalogIdb(params: {
  epoch: number;
  catalogVersion: number;
  puzzles: Puzzle[];
  memes: MemeEntry[];
  teamTid: string;
  ttlMs?: number;
  isPartialCatalog?: boolean;
  loadedRoots?: number[];
}): Promise<{ verified: boolean; puzzleCount: number; meta: CatalogCacheMeta }> {
  const cleanEpoch = Math.max(1, Math.floor(params.epoch));
  const baseTtlMs = Math.max(30_000, params.ttlMs ?? getCacheConfig().catalogTtlMs);
  // ±15% TTL jitter prevents all 300 devices from expiring & re-fetching catalog at the exact same second
  const jitterFactor = 0.85 + Math.random() * 0.3;
  const ttlMs = Math.max(30_000, Math.round(baseTtlMs * jitterFactor));
  const now = Date.now();
  const metaKey = getCatalogMetaKey(cleanEpoch);

  const dedupedPuzzlesMap = new Map<string, StoredPuzzleRow>();
  params.puzzles.forEach((p) => {
    const row: StoredPuzzleRow = {
      ...p,
      answerDigest: p.answerDigest || (p.answer ? sha256NormalizedHex(p.answer) : undefined),
      startCodeDigest:
        p.startCodeDigest || (p.startCode ? sha256NormalizedHex(p.startCode) : undefined),
      requiresStartCode: Boolean(
        p.requiresStartCode || p.startCodeDigest || (p.startCode && p.startCode.trim() !== '')
      ),
      cacheKey: `${cleanEpoch}::${p.id}`,
      epoch: cleanEpoch,
      linkidUpper: String(p.linkid || '').trim().toUpperCase(),
    };
    dedupedPuzzlesMap.set(row.cacheKey, row);
  });
  const normalizedPuzzles = Array.from(dedupedPuzzlesMap.values());

  const dedupedMemesMap = new Map<string, StoredMemeRow>();
  params.memes.forEach((m) => {
    const cleanMemeId = String(m.memeid || '').trim().toUpperCase();
    if (!cleanMemeId) return;
    const row: StoredMemeRow = {
      ...m,
      memeid: cleanMemeId,
      cacheKey: `${cleanEpoch}::${cleanMemeId}`,
      epoch: cleanEpoch,
      memeidUpper: cleanMemeId,
    };
    dedupedMemesMap.set(row.cacheKey, row);
  });
  const normalizedMemes = Array.from(dedupedMemesMap.values());

  const db = await openCacheDb();
  if (!db) {
    Array.from(memoryFallbackStores.puzzles.keys()).forEach((k) => {
      if (k.startsWith(`${cleanEpoch}::`)) memoryFallbackStores.puzzles.delete(k);
    });
    normalizedPuzzles.forEach((p) => memoryFallbackStores.puzzles.set(p.cacheKey, p));
    Array.from(memoryFallbackStores.memes.keys()).forEach((k) => {
      if (k.startsWith(`${cleanEpoch}::`)) memoryFallbackStores.memes.delete(k);
    });
    normalizedMemes.forEach((m) => memoryFallbackStores.memes.set(m.cacheKey, m));

    const meta: CatalogCacheMeta = {
      metaKey,
      epoch: cleanEpoch,
      catalogVersion: params.catalogVersion,
      puzzleCount: normalizedPuzzles.length,
      memeCount: normalizedMemes.length,
      teamTid: params.teamTid,
      fetchedAt: now,
      expiresAt: now + ttlMs,
      verifiedStorage: false,
      ...(params.isPartialCatalog !== undefined
        ? { isPartialCatalog: Boolean(params.isPartialCatalog) }
        : {}),
      ...(params.loadedRoots !== undefined ? { loadedRoots: params.loadedRoots } : {}),
    };
    memoryFallbackStores.catalogMeta.set(metaKey, meta);
    return { verified: normalizedPuzzles.length > 0, puzzleCount: normalizedPuzzles.length, meta };
  }

  // Single atomic readwrite transaction across puzzles, memes, and catalog_meta
  const tx = db.transaction([STORE_PUZZLES, STORE_MEMES, STORE_CATALOG_META], 'readwrite');
  const pStore = tx.objectStore(STORE_PUZZLES);
  const mStore = tx.objectStore(STORE_MEMES);
  const metaStore = tx.objectStore(STORE_CATALOG_META);

  // Clear stale rows for this epoch via index cursor
  await new Promise<void>((resolve, reject) => {
    const range = IDBKeyRange.only(cleanEpoch);
    const req = pStore.index('by_epoch').openKeyCursor(range);
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        pStore.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    req.onerror = () => reject(req.error);
  });

  await new Promise<void>((resolve, reject) => {
    const range = IDBKeyRange.only(cleanEpoch);
    const req = mStore.index('by_epoch').openKeyCursor(range);
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        mStore.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    req.onerror = () => reject(req.error);
  });

  normalizedPuzzles.forEach((row) => pStore.put(row));
  normalizedMemes.forEach((row) => mStore.put(row));

  const storedCount = await idbReq<number>(
    pStore.index('by_epoch').count(IDBKeyRange.only(cleanEpoch))
  );
  const verified = storedCount === normalizedPuzzles.length;
  const finalMeta: CatalogCacheMeta = {
    metaKey,
    epoch: cleanEpoch,
    catalogVersion: params.catalogVersion,
    puzzleCount: normalizedPuzzles.length,
    memeCount: normalizedMemes.length,
    teamTid: params.teamTid,
    fetchedAt: now,
    expiresAt: now + ttlMs,
    verifiedStorage: verified,
    ...(params.isPartialCatalog !== undefined
      ? { isPartialCatalog: Boolean(params.isPartialCatalog) }
      : {}),
    ...(params.loadedRoots !== undefined ? { loadedRoots: params.loadedRoots } : {}),
  };
  metaStore.put(finalMeta);
  await idbTxDone(tx);

  return { verified, puzzleCount: storedCount, meta: finalMeta };
}

export async function storeStarterCatalogIdb(params: {
  epoch: number;
  catalogVersion: number;
  puzzles: Puzzle[];
  memes: MemeEntry[];
  teamTid: string;
  ttlMs?: number;
  isPartialCatalog?: boolean;
}): Promise<{ verified: boolean; puzzleCount: number; meta: CatalogCacheMeta }> {
  const cleanEpoch = Math.max(1, Math.floor(params.epoch));
  const existingMeta = await getCatalogMetaIdb(cleanEpoch);
  const db = await openCacheDb();
  const canMergePreserveTracks =
    Boolean(existingMeta) &&
    existingMeta!.catalogVersion === params.catalogVersion &&
    (existingMeta!.verifiedStorage || !db) &&
    (params.isPartialCatalog !== false || !existingMeta!.isPartialCatalog);

  // If version hasn't changed, merge starter rows + memes cleanly without wiping already-preloaded linked tracks (even across TTL refresh)
  if (!canMergePreserveTracks) {
    return storeBulkCatalogIdb({
      ...params,
      isPartialCatalog: Boolean(params.isPartialCatalog),
      loadedRoots: [],
    });
  }

  return mergeCatalogChunkIdb({
    epoch: cleanEpoch,
    catalogVersion: params.catalogVersion,
    puzzles: params.puzzles,
    memes: params.memes,
    teamTid: params.teamTid,
    ttlMs: params.ttlMs,
    isPartialCatalog: params.isPartialCatalog,
  });
}

export async function mergeCatalogChunkIdb(params: {
  epoch: number;
  catalogVersion: number;
  puzzles: Puzzle[];
  memes?: MemeEntry[];
  rootPuzzleId?: number;
  teamTid: string;
  ttlMs?: number;
  isPartialCatalog?: boolean;
}): Promise<{ verified: boolean; puzzleCount: number; meta: CatalogCacheMeta }> {
  const cleanEpoch = Math.max(1, Math.floor(params.epoch));
  const existingMeta = await getCatalogMetaIdb(cleanEpoch);
  const baseTtlMs = Math.max(30_000, params.ttlMs ?? getCacheConfig().catalogTtlMs);
  const jitterFactor = 0.85 + Math.random() * 0.3;
  const ttlMs = Math.max(30_000, Math.round(baseTtlMs * jitterFactor));
  const now = Date.now();
  const metaKey = getCatalogMetaKey(cleanEpoch);

  const dedupedPuzzlesMap = new Map<string, StoredPuzzleRow>();
  params.puzzles.forEach((p) => {
    const row: StoredPuzzleRow = {
      ...p,
      answerDigest: p.answerDigest || (p.answer ? sha256NormalizedHex(p.answer) : undefined),
      startCodeDigest:
        p.startCodeDigest || (p.startCode ? sha256NormalizedHex(p.startCode) : undefined),
      requiresStartCode: Boolean(
        p.requiresStartCode || p.startCodeDigest || (p.startCode && p.startCode.trim() !== '')
      ),
      cacheKey: `${cleanEpoch}::${p.id}`,
      epoch: cleanEpoch,
      linkidUpper: String(p.linkid || '').trim().toUpperCase(),
    };
    dedupedPuzzlesMap.set(row.cacheKey, row);
  });
  const normalizedPuzzles = Array.from(dedupedPuzzlesMap.values());

  const dedupedMemesMap = new Map<string, StoredMemeRow>();
  (params.memes || []).forEach((m) => {
    const cleanMemeId = String(m.memeid || '').trim().toUpperCase();
    if (!cleanMemeId) return;
    const row: StoredMemeRow = {
      ...m,
      memeid: cleanMemeId,
      cacheKey: `${cleanEpoch}::${cleanMemeId}`,
      epoch: cleanEpoch,
      memeidUpper: cleanMemeId,
    };
    dedupedMemesMap.set(row.cacheKey, row);
  });
  const normalizedMemes = Array.from(dedupedMemesMap.values());

  const nextLoadedRoots = Array.from(
    new Set([
      ...(Array.isArray(existingMeta?.loadedRoots) ? existingMeta!.loadedRoots : []),
      ...(typeof params.rootPuzzleId === 'number' && params.rootPuzzleId > 0
        ? [Math.floor(params.rootPuzzleId)]
        : []),
    ])
  ).sort((a, b) => a - b);

  const db = await openCacheDb();
  if (!db) {
    normalizedPuzzles.forEach((p) => memoryFallbackStores.puzzles.set(p.cacheKey, p));
    normalizedMemes.forEach((m) => memoryFallbackStores.memes.set(m.cacheKey, m));
    const puzzleCount = Array.from(memoryFallbackStores.puzzles.values()).filter(
      (p) => p.epoch === cleanEpoch
    ).length;
    const memeCount = Array.from(memoryFallbackStores.memes.values()).filter(
      (m) => m.epoch === cleanEpoch
    ).length;
    const meta: CatalogCacheMeta = {
      metaKey,
      epoch: cleanEpoch,
      catalogVersion: params.catalogVersion,
      puzzleCount,
      memeCount,
      teamTid: params.teamTid,
      fetchedAt: now,
      expiresAt: now + ttlMs,
      verifiedStorage: false,
      isPartialCatalog: params.isPartialCatalog ?? existingMeta?.isPartialCatalog ?? true,
      loadedRoots: nextLoadedRoots,
    };
    memoryFallbackStores.catalogMeta.set(metaKey, meta);
    return { verified: puzzleCount > 0, puzzleCount, meta };
  }

  const tx = db.transaction([STORE_PUZZLES, STORE_MEMES, STORE_CATALOG_META], 'readwrite');
  const pStore = tx.objectStore(STORE_PUZZLES);
  const mStore = tx.objectStore(STORE_MEMES);
  const metaStore = tx.objectStore(STORE_CATALOG_META);

  normalizedPuzzles.forEach((row) => pStore.put(row));
  normalizedMemes.forEach((row) => mStore.put(row));

  const [storedPuzzleCount, storedMemeCount] = await Promise.all([
    idbReq<number>(pStore.index('by_epoch').count(IDBKeyRange.only(cleanEpoch))),
    idbReq<number>(mStore.index('by_epoch').count(IDBKeyRange.only(cleanEpoch))),
  ]);

  const verified = storedPuzzleCount >= normalizedPuzzles.length && storedPuzzleCount > 0;
  const finalMeta: CatalogCacheMeta = {
    metaKey,
    epoch: cleanEpoch,
    catalogVersion: params.catalogVersion,
    puzzleCount: storedPuzzleCount,
    memeCount: storedMemeCount,
    teamTid: params.teamTid,
    fetchedAt: now,
    expiresAt: now + ttlMs,
    verifiedStorage: verified,
    isPartialCatalog: params.isPartialCatalog ?? existingMeta?.isPartialCatalog ?? true,
    loadedRoots: nextLoadedRoots,
  };
  metaStore.put(finalMeta);
  await idbTxDone(tx);

  return { verified, puzzleCount: storedPuzzleCount, meta: finalMeta };
}

export async function hasLinkedPoolLoadedIdb(
  epoch: number,
  rootPuzzleId: number,
  expectedCatalogVersion?: number
): Promise<boolean> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const cleanRoot = Math.max(1, Math.floor(rootPuzzleId));
  const meta = await getCatalogMetaIdb(cleanEpoch);
  if (!meta || !meta.verifiedStorage || Date.now() > meta.expiresAt) return false;
  if (
    typeof expectedCatalogVersion === 'number' &&
    expectedCatalogVersion > 0 &&
    meta.catalogVersion !== expectedCatalogVersion
  ) {
    return false;
  }
  if (!meta.isPartialCatalog) return true;
  if (!Array.isArray(meta.loadedRoots) || !meta.loadedRoots.includes(cleanRoot)) {
    return false;
  }
  const visited = new Set<number>();
  const queue: number[] = [cleanRoot];
  while (queue.length > 0) {
    const batch = queue.splice(0, 16).filter((id) => id > 0 && !visited.has(id));
    if (batch.length === 0) continue;
    batch.forEach((id) => visited.add(id));
    const fetched = await getPuzzlesByIdsIdb(cleanEpoch, batch);
    if (fetched.length < batch.length) {
      return false;
    }
    for (const p of fetched) {
      if (Array.isArray(p.nextPuzzleId)) {
        for (const childId of p.nextPuzzleId) {
          const nid = Math.floor(Number(childId));
          if (nid > 0 && !visited.has(nid)) {
            queue.push(nid);
          }
        }
      }
    }
  }
  return true;
}

export async function getPuzzleSummariesIdb(epoch: number): Promise<PuzzleSummary[]> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const db = await openCacheDb();
  let rows: StoredPuzzleRow[] = [];
  if (!db) {
    rows = Array.from(memoryFallbackStores.puzzles.values()).filter((p) => p.epoch === cleanEpoch);
  } else {
    const tx = db.transaction(STORE_PUZZLES, 'readonly');
    rows = await idbReq<StoredPuzzleRow[]>(
      tx.objectStore(STORE_PUZZLES).index('by_epoch').getAll(IDBKeyRange.only(cleanEpoch))
    );
  }
  return rows.map(toPuzzleSummary).sort((a, b) => a.id - b.id);
}

export async function getPuzzleByIdIdb(epoch: number, id: number): Promise<Puzzle | null> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const key = `${cleanEpoch}::${Math.floor(id)}`;
  const db = await openCacheDb();
  if (!db) {
    const hit = memoryFallbackStores.puzzles.get(key);
    return hit ? stripStorageKeysFromPuzzle(hit) : null;
  }
  const tx = db.transaction(STORE_PUZZLES, 'readonly');
  const hit = await idbReq<StoredPuzzleRow | undefined>(tx.objectStore(STORE_PUZZLES).get(key));
  return hit ? stripStorageKeysFromPuzzle(hit) : null;
}

export async function getPuzzleByLinkIdIdb(
  epoch: number,
  linkid: string
): Promise<Puzzle | null> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const upperLink = String(linkid || '').trim().toUpperCase();
  if (!upperLink) return null;

  const db = await openCacheDb();
  if (!db) {
    const hit = Array.from(memoryFallbackStores.puzzles.values()).find(
      (p) => p.epoch === cleanEpoch && p.linkidUpper === upperLink
    );
    return hit ? stripStorageKeysFromPuzzle(hit) : null;
  }
  const tx = db.transaction(STORE_PUZZLES, 'readonly');
  const hit = await idbReq<StoredPuzzleRow | undefined>(
    tx.objectStore(STORE_PUZZLES).index('by_epoch_linkid').get([cleanEpoch, upperLink])
  );
  return hit ? stripStorageKeysFromPuzzle(hit) : null;
}

export async function getPuzzlesByIdsIdb(epoch: number, ids: number[]): Promise<Puzzle[]> {
  if (!ids || ids.length === 0) return [];
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const uniqueIds = Array.from(
    new Set(ids.map((id) => Math.floor(Number(id))).filter((n) => n > 0 && !Number.isNaN(n)))
  );
  if (uniqueIds.length === 0) return [];

  const db = await openCacheDb();
  if (!db) {
    return uniqueIds
      .map((id) => memoryFallbackStores.puzzles.get(`${cleanEpoch}::${id}`))
      .filter((row): row is StoredPuzzleRow => Boolean(row))
      .map(stripStorageKeysFromPuzzle);
  }

  const tx = db.transaction(STORE_PUZZLES, 'readonly');
  const store = tx.objectStore(STORE_PUZZLES);
  const rows = await Promise.all(
    uniqueIds.map((id) => idbReq<StoredPuzzleRow | undefined>(store.get(`${cleanEpoch}::${id}`)))
  );
  return rows
    .filter((row): row is StoredPuzzleRow => Boolean(row))
    .map(stripStorageKeysFromPuzzle);
}

export async function getMemeByIdIdb(epoch: number, memeid: string): Promise<MemeEntry | null> {
  const cleanEpoch = Math.max(1, Math.floor(epoch));
  const upperId = String(memeid || '').trim().toUpperCase();
  if (!upperId) return null;
  const key = `${cleanEpoch}::${upperId}`;
  const db = await openCacheDb();
  if (!db) {
    const hit = memoryFallbackStores.memes.get(key);
    return hit ? stripStorageKeysFromMeme(hit) : null;
  }
  const tx = db.transaction(STORE_MEMES, 'readonly');
  const hit = await idbReq<StoredMemeRow | undefined>(tx.objectStore(STORE_MEMES).get(key));
  return hit ? stripStorageKeysFromMeme(hit) : null;
}

export async function invalidateCatalogCacheIdb(epoch?: number): Promise<void> {
  const db = await openCacheDb();
  if (!db) {
    if (typeof epoch === 'number') {
      memoryFallbackStores.catalogMeta.delete(getCatalogMetaKey(epoch));
    } else {
      memoryFallbackStores.catalogMeta.clear();
    }
    return;
  }
  const tx = db.transaction(STORE_CATALOG_META, 'readwrite');
  const store = tx.objectStore(STORE_CATALOG_META);
  if (typeof epoch === 'number') {
    store.delete(getCatalogMetaKey(epoch));
  } else {
    store.clear();
  }
  await idbTxDone(tx);
}

// ==========================================
// 3. PUZZLE SUBMISSION CACHE & BULK SYNC STORE
// ==========================================
export async function enqueueSubmissionIdb(
  record: CachedSubmissionRecord
): Promise<{ inserted: boolean; record: CachedSubmissionRecord }> {
  const mergeEventRecord = (
    existing: CachedSubmissionRecord,
    incoming: CachedSubmissionRecord
  ): CachedSubmissionRecord => ({
    ...incoming,
    // Keep stable earlier submissionId + createdAt while merging latest cumulative telemetry
    submissionId: existing.submissionId,
    createdAt: Math.min(existing.createdAt, incoming.createdAt),
    wrongAttempts: Math.max(existing.wrongAttempts, incoming.wrongAttempts),
    tabSwitches: Math.max(existing.tabSwitches, incoming.tabSwitches),
    tabSwitchesTotal: Math.max(existing.tabSwitchesTotal, incoming.tabSwitchesTotal),
    scanCount: Math.max(existing.scanCount, incoming.scanCount),
    hintUsed: existing.hintUsed || incoming.hintUsed,
    retryCount: 0,
    nextRetryAt: incoming.nextRetryAt,
    status: 'pending',
    lastError: undefined,
  });

  const db = await openCacheDb();
  if (!db) {
    for (const existing of memoryFallbackStores.submissions.values()) {
      if (existing.dedupeKey === record.dedupeKey) {
        return { inserted: false, record: existing };
      }
      if (
        record.kind === 'EVENT' &&
        record.logId &&
        existing.kind === 'EVENT' &&
        existing.logId === record.logId &&
        (existing.status === 'pending' || existing.status === 'failed')
      ) {
        const merged = mergeEventRecord(existing, record);
        memoryFallbackStores.submissions.set(existing.submissionId, merged);
        return { inserted: false, record: merged };
      }
    }
    memoryFallbackStores.submissions.set(record.submissionId, record);
    return { inserted: true, record };
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readwrite');
  const store = tx.objectStore(STORE_SUBMISSIONS);
  const dedupeIdx = store.index('by_dedupe_key');
  const existing = await idbReq<CachedSubmissionRecord[]>(
    dedupeIdx.getAll(IDBKeyRange.only(record.dedupeKey))
  );

  if (existing.length > 0) {
    const activeSame = existing.find(
      (e) => e.action === 'SOLVED' || e.status === 'pending' || e.status === 'syncing'
    );
    if (activeSame && record.action === 'SOLVED') {
      await idbTxDone(tx);
      return { inserted: false, record: activeSame };
    }
  }

  // Coalesce offline/pending EVENT telemetry sharing the same logId in place so outbox stays bounded
  if (record.kind === 'EVENT' && record.logId) {
    const teamEpochRows = await idbReq<CachedSubmissionRecord[]>(
      store.index('by_tid_epoch').getAll(IDBKeyRange.only([record.tid, record.epoch]))
    );
    const queuedSameLog = teamEpochRows.find(
      (e) =>
        e.kind === 'EVENT' &&
        e.logId === record.logId &&
        (e.status === 'pending' || e.status === 'failed')
    );
    if (queuedSameLog) {
      const merged = mergeEventRecord(queuedSameLog, record);
      store.put(merged);
      await idbTxDone(tx);
      return { inserted: false, record: merged };
    }
  }

  store.put(record);
  await idbTxDone(tx);
  return { inserted: true, record };
}

export async function recoverStuckSyncingSubmissionsIdb(): Promise<number> {
  const isLegacySchemaBlocked = (s: CachedSubmissionRecord): boolean => {
    const err = String(s.lastError || '').toLowerCase();
    const hasLegacyCol =
      Boolean(s.supabaseLog && 'submission_id' in s.supabaseLog) ||
      err.includes('submission_id') ||
      err.includes('schema cache');
    return s.status === 'failed' && hasLegacyCol;
  };

  const sanitizeLegacyRecord = (s: CachedSubmissionRecord): CachedSubmissionRecord => {
    if (!s.supabaseLog || !('submission_id' in s.supabaseLog)) return s;
    const { submission_id: _omit, ...cleanLog } = s.supabaseLog;
    return { ...s, supabaseLog: cleanLog };
  };

  const db = await openCacheDb();
  if (!db) {
    let recovered = 0;
    memoryFallbackStores.submissions.forEach((s, key) => {
      if (s.status === 'syncing' || isLegacySchemaBlocked(s)) {
        const clean = sanitizeLegacyRecord(s);
        memoryFallbackStores.submissions.set(key, {
          ...clean,
          status: 'pending',
          retryCount: isLegacySchemaBlocked(s) ? 0 : clean.retryCount,
          nextRetryAt: 0,
          lastError: undefined,
        });
        recovered++;
      }
    });
    return recovered;
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readwrite');
  const store = tx.objectStore(STORE_SUBMISSIONS);
  const statusIdx = store.index('by_status');
  const [syncing, failed] = await Promise.all([
    idbReq<CachedSubmissionRecord[]>(statusIdx.getAll(IDBKeyRange.only('syncing'))),
    idbReq<CachedSubmissionRecord[]>(statusIdx.getAll(IDBKeyRange.only('failed'))),
  ]);

  let recovered = 0;
  syncing.forEach((s) => {
    const clean = sanitizeLegacyRecord(s);
    store.put({ ...clean, status: 'pending' as SubmissionSyncStatus });
    recovered++;
  });
  failed.forEach((s) => {
    if (isLegacySchemaBlocked(s)) {
      const clean = sanitizeLegacyRecord(s);
      store.put({
        ...clean,
        status: 'pending' as SubmissionSyncStatus,
        retryCount: 0,
        nextRetryAt: 0,
        lastError: undefined,
      });
      recovered++;
    }
  });
  await idbTxDone(tx);
  return recovered;
}

export async function claimReadySubmissionsBatchIdb(
  batchSize?: number,
  maxRetries?: number
): Promise<CachedSubmissionRecord[]> {
  const syncCfg = getSyncConfig();
  const limit = Math.max(1, batchSize ?? syncCfg.batchSize);
  const retryCap = Math.max(1, maxRetries ?? syncCfg.maxRetries);
  const now = Date.now();

  const prioritizeCandidates = (a: CachedSubmissionRecord, b: CachedSubmissionRecord): number => {
    const aSolve = a.kind === 'SOLVE' || a.action === 'SOLVED' ? 0 : 1;
    const bSolve = b.kind === 'SOLVE' || b.action === 'SOLVED' ? 0 : 1;
    if (aSolve !== bSolve) return aSolve - bSolve;
    return a.createdAt - b.createdAt;
  };

  const db = await openCacheDb();
  if (!db) {
    const candidates = Array.from(memoryFallbackStores.submissions.values())
      .filter(
        (s) =>
          (s.status === 'pending' || s.status === 'failed') &&
          s.nextRetryAt <= now &&
          s.retryCount < retryCap
      )
      .sort(prioritizeCandidates);
    const batchTid = String(candidates[0]?.tid || '').trim().toUpperCase();
    const ready = candidates
      .filter((s) => String(s.tid || '').trim().toUpperCase() === batchTid)
      .slice(0, limit);
    ready.forEach((s) => {
      memoryFallbackStores.submissions.set(s.submissionId, { ...s, status: 'syncing' });
    });
    return ready.map((s) => ({ ...s, status: 'syncing' as const }));
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readwrite');
  const store = tx.objectStore(STORE_SUBMISSIONS);
  const statusIdx = store.index('by_status');

  const [pendingList, failedList] = await Promise.all([
    idbReq<CachedSubmissionRecord[]>(statusIdx.getAll(IDBKeyRange.only('pending'))),
    idbReq<CachedSubmissionRecord[]>(statusIdx.getAll(IDBKeyRange.only('failed'))),
  ]);

  const candidates = [...pendingList, ...failedList]
    .filter((s) => s.nextRetryAt <= now && s.retryCount < retryCap)
    .sort(prioritizeCandidates);
  // The authoritative sync RPC accepts one team session per call. Keep each
  // batch scoped to a single team so one team's token cannot reject another's rows.
  const batchTid = String(candidates[0]?.tid || '').trim().toUpperCase();
  const ready = candidates
    .filter((s) => String(s.tid || '').trim().toUpperCase() === batchTid)
    .slice(0, limit);

  const claimed = ready.map((item) => {
    const next: CachedSubmissionRecord = { ...item, status: 'syncing' };
    store.put(next);
    return next;
  });

  await idbTxDone(tx);
  return claimed;
}

export async function markSubmissionsOutcomeIdb(
  outcomes: Array<{
    submissionId: string;
    ok: boolean;
    error?: string;
    resetToPendingImmediately?: boolean;
    nonRetryable?: boolean;
  }>
): Promise<void> {
  if (outcomes.length === 0) return;
  const syncCfg = getSyncConfig();
  const now = Date.now();
  const db = await openCacheDb();

  const computeNext = (
    item: CachedSubmissionRecord,
    outcome: {
      ok: boolean;
      error?: string;
      resetToPendingImmediately?: boolean;
      nonRetryable?: boolean;
    }
  ): CachedSubmissionRecord => {
    if (outcome.ok) {
      return {
        ...item,
        status: 'synced',
        starterCode: undefined,
        lastError: undefined,
        syncedAt: now,
      };
    }
    if (outcome.resetToPendingImmediately) {
      return {
        ...item,
        status: 'pending',
        nextRetryAt: now,
        lastError: outcome.error,
      };
    }
    if (outcome.nonRetryable) {
      return {
        ...item,
        status: 'failed',
        starterCode: undefined,
        retryCount: Math.max(item.retryCount + 1, syncCfg.maxRetries),
        nextRetryAt: Number.MAX_SAFE_INTEGER,
        lastError: outcome.error || 'Non-retryable validation rejection',
      };
    }
    const nextRetryCount = item.retryCount + 1;
    const jitter = Math.floor(Math.random() * 400);
    const backoff = Math.min(
      60_000,
      syncCfg.baseBackoffMs * Math.pow(2, Math.max(0, nextRetryCount - 1)) + jitter
    );
    return {
      ...item,
      status: 'failed',
      retryCount: nextRetryCount,
      nextRetryAt: now + backoff,
      lastError: outcome.error || 'Sync failed',
    };
  };

  if (!db) {
    outcomes.forEach((o) => {
      const existing = memoryFallbackStores.submissions.get(o.submissionId);
      if (existing) {
        memoryFallbackStores.submissions.set(o.submissionId, computeNext(existing, o));
      }
    });
    return;
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readwrite');
  const store = tx.objectStore(STORE_SUBMISSIONS);
  for (const outcome of outcomes) {
    const existing = await idbReq<CachedSubmissionRecord | undefined>(
      store.get(outcome.submissionId)
    );
    if (existing) {
      store.put(computeNext(existing, outcome));
    }
  }
  await idbTxDone(tx);
}

export async function hasPendingPointMutationsIdb(
  tid: string,
  epoch: number
): Promise<boolean> {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(epoch || 1));
  if (!cleanTid) return false;

  const isPointMutating = (s: CachedSubmissionRecord): boolean => {
    if (s.epoch !== cleanEpoch) return false;
    if (s.status !== 'pending' && s.status !== 'syncing' && s.status !== 'failed') return false;
    return (
      s.kind === 'SOLVE' ||
      s.action === 'SOLVED' ||
      s.action === 'REPEAT_ENTRY' ||
      (s.action === 'QR_SCANNED' && s.statusValue === 'REPEAT_SOLVE')
    );
  };

  const db = await openCacheDb();
  if (!db) {
    for (const s of memoryFallbackStores.submissions.values()) {
      if (String(s.tid || '').trim().toUpperCase() === cleanTid && isPointMutating(s)) {
        return true;
      }
    }
    return false;
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readonly');
  const rows = await idbReq<CachedSubmissionRecord[]>(
    tx.objectStore(STORE_SUBMISSIONS).index('by_tid_epoch').getAll(IDBKeyRange.only([cleanTid, cleanEpoch]))
  );
  return rows.some(isPointMutating);
}

export async function getSubmissionQueueCountsIdb(): Promise<{
  pending: number;
  syncing: number;
  failed: number;
  synced: number;
  lastError?: string;
}> {
  const db = await openCacheDb();
  if (!db) {
    let pending = 0;
    let syncing = 0;
    let failed = 0;
    let synced = 0;
    let lastError: string | undefined;

    for (const item of memoryFallbackStores.submissions.values()) {
      if (item.status === 'pending') pending++;
      else if (item.status === 'syncing') syncing++;
      else if (item.status === 'failed') {
        failed++;
        if (item.lastError) lastError = item.lastError;
      } else if (item.status === 'synced') synced++;
    }
    return { pending, syncing, failed, synced, lastError };
  }

  const tx = db.transaction(STORE_SUBMISSIONS, 'readonly');
  const statusIdx = tx.objectStore(STORE_SUBMISSIONS).index('by_status');
  const [pending, syncing, failed, synced] = await Promise.all([
    idbReq<number>(statusIdx.count(IDBKeyRange.only('pending'))),
    idbReq<number>(statusIdx.count(IDBKeyRange.only('syncing'))),
    idbReq<number>(statusIdx.count(IDBKeyRange.only('failed'))),
    idbReq<number>(statusIdx.count(IDBKeyRange.only('synced'))),
  ]);

  let lastError: string | undefined;
  if (failed > 0) {
    lastError = await new Promise<string | undefined>((resolve) => {
      let scanned = 0;
      const req = statusIdx.openCursor(IDBKeyRange.only('failed'), 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || scanned >= 8) {
          resolve(undefined);
          return;
        }
        scanned++;
        const row = cursor.value as CachedSubmissionRecord;
        if (row.lastError) {
          resolve(row.lastError);
          return;
        }
        cursor.continue();
      };
      req.onerror = () => resolve(undefined);
    });
  }

  return { pending, syncing, failed, synced, lastError };
}

export async function getQueuedSolvedPuzzleIdsIdb(
  tid: string,
  epoch: number
): Promise<number[]> {
  const cleanTid = String(tid || '').trim().toUpperCase();
  const cleanEpoch = Math.max(1, Math.floor(epoch || 1));
  if (!cleanTid) return [];

  const db = await openCacheDb();
  let rows: CachedSubmissionRecord[] = [];
  if (!db) {
    rows = Array.from(memoryFallbackStores.submissions.values()).filter(
      (s) => s.tid === cleanTid && s.epoch === cleanEpoch
    );
  } else {
    const tx = db.transaction(STORE_SUBMISSIONS, 'readonly');
    rows = await idbReq<CachedSubmissionRecord[]>(
      tx
        .objectStore(STORE_SUBMISSIONS)
        .index('by_tid_epoch')
        .getAll(IDBKeyRange.only([cleanTid, cleanEpoch]))
    );
  }

  const ids = new Set<number>();
  rows.forEach((s) => {
    if (s.kind === 'SOLVE' || s.action === 'SOLVED') {
      const pid = Number(s.puzzleId);
      if (pid > 0 && !Number.isNaN(pid)) ids.add(pid);
    }
  });
  return Array.from(ids).sort((a, b) => a - b);
}

/**
 * Safe cache maintenance:
 * - Removes ONLY 'synced' submission records older than syncedSubmissionRetentionMs
 *   or exceeding maxCachedSyncedSubmissions.
 * - NEVER deletes 'pending', 'syncing', or 'failed' submissions.
 * - Cleans stale catalog rows from old superseded epochs.
 */
export async function pruneExpiredSyncedCacheIdb(currentEpoch: number): Promise<number> {
  const cacheCfg = getCacheConfig();
  const cutoff = Date.now() - cacheCfg.syncedSubmissionRetentionMs;
  const maxSynced = cacheCfg.maxCachedSyncedSubmissions;
  let removed = 0;

  const db = await openCacheDb();
  if (!db) {
    const syncedRows = Array.from(memoryFallbackStores.submissions.values())
      .filter((s) => s.status === 'synced')
      .sort((a, b) => (b.syncedAt || b.createdAt) - (a.syncedAt || a.createdAt));
    syncedRows.forEach((row, idx) => {
      const ts = row.syncedAt || row.createdAt;
      if (ts < cutoff || idx >= maxSynced) {
        memoryFallbackStores.submissions.delete(row.submissionId);
        removed++;
      }
    });
    return removed;
  }

  const tx = db.transaction([STORE_SUBMISSIONS, STORE_PUZZLES, STORE_MEMES], 'readwrite');
  const subStore = tx.objectStore(STORE_SUBMISSIONS);
  const syncedRows = await idbReq<CachedSubmissionRecord[]>(
    subStore.index('by_status').getAll(IDBKeyRange.only('synced'))
  );

  syncedRows.sort((a, b) => (b.syncedAt || b.createdAt) - (a.syncedAt || a.createdAt));
  syncedRows.forEach((row, idx) => {
    const ts = row.syncedAt || row.createdAt;
    if (ts < cutoff || idx >= maxSynced) {
      subStore.delete(row.submissionId);
      removed++;
    }
  });

  // Remove puzzle/meme rows belonging to older superseded epochs (never current epoch)
  if (currentEpoch > 1) {
    const pStore = tx.objectStore(STORE_PUZZLES);
    const mStore = tx.objectStore(STORE_MEMES);
    const range = IDBKeyRange.upperBound(currentEpoch - 1);
    await Promise.all([
      new Promise<void>((resolve) => {
        const req = pStore.index('by_epoch').openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            pStore.delete(cursor.primaryKey);
            cursor.continue();
          } else {
            resolve();
          }
        };
        req.onerror = () => resolve();
      }),
      new Promise<void>((resolve) => {
        const req = mStore.index('by_epoch').openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            mStore.delete(cursor.primaryKey);
            cursor.continue();
          } else {
            resolve();
          }
        };
        req.onerror = () => resolve();
      }),
    ]);
  }

  await idbTxDone(tx);
  return removed;
}

// ==========================================
// 4. SESSION STATE & PROGRESS CACHE (IndexedDB)
// ==========================================
const MAX_SESSION_READ_CACHE_ENTRIES = 24;

function setBoundedSessionReadCache(stateKey: string, row: StoredSessionStateRow): void {
  if (sessionStateReadCache.has(stateKey)) {
    sessionStateReadCache.delete(stateKey);
  }
  while (sessionStateReadCache.size >= MAX_SESSION_READ_CACHE_ENTRIES) {
    const oldestKey = sessionStateReadCache.keys().next().value;
    if (!oldestKey) break;
    sessionStateReadCache.delete(oldestKey);
  }
  sessionStateReadCache.set(stateKey, row);
}

export async function getSessionStateIdb<T>(stateKey: string): Promise<T | null> {
  if (!stateKey || fullCacheResetInProgress) return null;
  const readGeneration = sessionWriteGeneration;
  const cached = sessionStateReadCache.get(stateKey);
  if (cached) {
    sessionStateReadCache.delete(stateKey);
    sessionStateReadCache.set(stateKey, cached);
    return cached.value as T;
  }

  const db = await openCacheDb();
  if (fullCacheResetInProgress || readGeneration !== sessionWriteGeneration) return null;
  if (!db) {
    const hit = memoryFallbackStores.sessionState.get(stateKey);
    if (hit) setBoundedSessionReadCache(stateKey, hit);
    return hit ? (hit.value as T) : null;
  }
  const tx = db.transaction(STORE_SESSION_STATE, 'readonly');
  const row = await idbReq<StoredSessionStateRow | undefined>(
    tx.objectStore(STORE_SESSION_STATE).get(stateKey)
  );
  if (fullCacheResetInProgress || readGeneration !== sessionWriteGeneration) return null;
  if (row) {
    setBoundedSessionReadCache(stateKey, row);
    return row.value as T;
  }
  return null;
}

export async function setSessionStateIdb<T>(stateKey: string, value: T): Promise<void> {
  if (!stateKey || fullCacheResetInProgress) return;
  const writeGeneration = sessionWriteGeneration;
  const row: StoredSessionStateRow = { stateKey, value, updatedAt: Date.now() };
  setBoundedSessionReadCache(stateKey, row);
  pendingSessionWrites.set(stateKey, row);

  const db = await openCacheDb();
  if (fullCacheResetInProgress || writeGeneration !== sessionWriteGeneration) return;
  if (!db) {
    pendingSessionWrites.delete(stateKey);
    memoryFallbackStores.sessionState.set(stateKey, row);
    return;
  }

  // Coalesce burst writes to the same stateKey so only the latest snapshot hits IDB
  const inFlight = sessionWriteFlushers.get(stateKey);
  if (inFlight) {
    await inFlight;
    if (
      fullCacheResetInProgress ||
      writeGeneration !== sessionWriteGeneration ||
      !pendingSessionWrites.has(stateKey)
    ) return;
  }

  const flushTask = (async () => {
    while (pendingSessionWrites.has(stateKey)) {
      if (fullCacheResetInProgress || writeGeneration !== sessionWriteGeneration) {
        pendingSessionWrites.delete(stateKey);
        break;
      }
      const nextRow = pendingSessionWrites.get(stateKey)!;
      pendingSessionWrites.delete(stateKey);
      const tx = db.transaction(STORE_SESSION_STATE, 'readwrite');
      tx.objectStore(STORE_SESSION_STATE).put(nextRow);
      await idbTxDone(tx);
    }
  })().finally(() => {
    if (sessionWriteFlushers.get(stateKey) === flushTask) {
      sessionWriteFlushers.delete(stateKey);
    }
  });

  sessionWriteFlushers.set(stateKey, flushTask);
  await flushTask;
}

export async function deleteSessionStateIdb(stateKey: string): Promise<void> {
  if (!stateKey) return;
  sessionStateReadCache.delete(stateKey);
  pendingSessionWrites.delete(stateKey);
  const db = await openCacheDb();
  if (!db) {
    memoryFallbackStores.sessionState.delete(stateKey);
    return;
  }
  const tx = db.transaction(STORE_SESSION_STATE, 'readwrite');
  tx.objectStore(STORE_SESSION_STATE).delete(stateKey);
  await idbTxDone(tx);
}

export async function clearEpochProgressInIdb(
  newEpoch: number,
  clearCatalog = false,
  clearSessionIdentity = false
): Promise<void> {
  const cleanNewEpoch = Math.max(1, Math.floor(Number(newEpoch || 1)));
  const shouldClearSessionKey = (key: string): boolean => {
    if (
      key.startsWith('progress:') ||
      key.startsWith('notebook:') ||
      key.startsWith('auth_team:') ||
      key === 'active_session' ||
      key === 'hint_used_keys' ||
      key === 'teams_fallback'
    ) {
      return true;
    }
    if ((clearSessionIdentity || clearCatalog) && key === 'remembered_team') {
      return true;
    }
    if (key.startsWith('unlocked_roots:')) {
      const keyEpoch = Math.floor(Number(key.slice('unlocked_roots:'.length) || 0));
      return !Number.isFinite(keyEpoch) || keyEpoch < cleanNewEpoch;
    }
    return false;
  };

  for (const key of Array.from(sessionStateReadCache.keys())) {
    if (shouldClearSessionKey(key)) {
      sessionStateReadCache.delete(key);
      pendingSessionWrites.delete(key);
    }
  }
  const db = await openCacheDb();
  if (!db) {
    Array.from(memoryFallbackStores.sessionState.keys()).forEach((key) => {
      if (shouldClearSessionKey(key)) {
        memoryFallbackStores.sessionState.delete(key);
      }
    });
    // Remove all submissions & registrations belonging to superseded game epochs
    Array.from(memoryFallbackStores.submissions.values()).forEach((s) => {
      if (s.epoch < cleanNewEpoch) {
        memoryFallbackStores.submissions.delete(s.submissionId);
      }
    });
    Array.from(memoryFallbackStores.registrations.values()).forEach((r) => {
      if (r.epoch < cleanNewEpoch || clearSessionIdentity || clearCatalog) {
        memoryFallbackStores.registrations.delete(r.registrationId);
      }
    });
    if (clearCatalog) {
      memoryFallbackStores.puzzles.clear();
      memoryFallbackStores.memes.clear();
      memoryFallbackStores.catalogMeta.clear();
    }
    return;
  }

  const stores = clearCatalog
    ? [
        STORE_SESSION_STATE,
        STORE_SUBMISSIONS,
        STORE_REGISTRATIONS,
        STORE_PUZZLES,
        STORE_MEMES,
        STORE_CATALOG_META,
      ]
    : [STORE_SESSION_STATE, STORE_SUBMISSIONS, STORE_REGISTRATIONS];
  const tx = db.transaction(stores, 'readwrite');
  const sStore = tx.objectStore(STORE_SESSION_STATE);
  const subStore = tx.objectStore(STORE_SUBMISSIONS);
  const regStore = tx.objectStore(STORE_REGISTRATIONS);
  await Promise.all([
    new Promise<void>((resolve) => {
      const req = sStore.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const key = String(cursor.primaryKey);
          if (shouldClearSessionKey(key)) {
            sStore.delete(cursor.primaryKey);
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    }),
    new Promise<void>((resolve) => {
      const req = subStore.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const row = cursor.value as CachedSubmissionRecord | undefined;
          if (!row || row.epoch < cleanNewEpoch) {
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    }),
    new Promise<void>((resolve) => {
      const req = regStore.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const row = cursor.value as CachedRegistrationRecord | undefined;
          if (!row || row.epoch < cleanNewEpoch || clearSessionIdentity || clearCatalog) {
            cursor.delete();
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    }),
  ]);

  if (clearCatalog) {
    tx.objectStore(STORE_PUZZLES).clear();
    tx.objectStore(STORE_MEMES).clear();
    tx.objectStore(STORE_CATALOG_META).clear();
  }
  await idbTxDone(tx);
}

/** Clear every local cache store without changing locally configured catalog overrides. */
export async function clearAllLocalCacheIdb(): Promise<void> {
  fullCacheResetInProgress = true;
  sessionWriteGeneration += 1;
  try {
    await Promise.allSettled(Array.from(sessionWriteFlushers.values()));
    sessionStateReadCache.clear();
    pendingSessionWrites.clear();
    memoryFallbackStores.registrations.clear();
    memoryFallbackStores.puzzles.clear();
    memoryFallbackStores.memes.clear();
    memoryFallbackStores.catalogMeta.clear();
    memoryFallbackStores.submissions.clear();
    memoryFallbackStores.sessionState.clear();

    const db = await openCacheDb();
    if (!db) return;
    const storeNames = [
      STORE_REGISTRATIONS,
      STORE_PUZZLES,
      STORE_MEMES,
      STORE_CATALOG_META,
      STORE_SUBMISSIONS,
      STORE_SESSION_STATE,
    ];
    const tx = db.transaction(storeNames, 'readwrite');
    storeNames.forEach((storeName) => tx.objectStore(storeName).clear());
    await idbTxDone(tx);
  } finally {
    fullCacheResetInProgress = false;
  }
}

export async function getCacheDiagnosticsIdb(): Promise<CacheDiagnostics> {
  const db = await openCacheDb();
  let estimate: StorageEstimate | null = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      estimate = await navigator.storage.estimate();
    }
  } catch {
    estimate = null;
  }

  if (!db) {
    const subCounts = await getSubmissionQueueCountsIdb();
    return {
      storageBackend: 'memory-fallback',
      registrationsCount: memoryFallbackStores.registrations.size,
      puzzlesCount: memoryFallbackStores.puzzles.size,
      memesCount: memoryFallbackStores.memes.size,
      pendingSubmissions: subCounts.pending,
      syncingSubmissions: subCounts.syncing,
      failedSubmissions: subCounts.failed,
      syncedSubmissions: subCounts.synced,
      estimatedUsageBytes: estimate?.usage ?? null,
      estimatedQuotaBytes: estimate?.quota ?? null,
    };
  }

  const tx = db.transaction(
    [STORE_REGISTRATIONS, STORE_PUZZLES, STORE_MEMES, STORE_SUBMISSIONS],
    'readonly'
  );
  const [regCount, puzCount, memeCount, subCounts] = await Promise.all([
    idbReq<number>(tx.objectStore(STORE_REGISTRATIONS).count()),
    idbReq<number>(tx.objectStore(STORE_PUZZLES).count()),
    idbReq<number>(tx.objectStore(STORE_MEMES).count()),
    getSubmissionQueueCountsIdb(),
  ]);

  return {
    storageBackend: 'indexeddb',
    registrationsCount: regCount,
    puzzlesCount: puzCount,
    memesCount: memeCount,
    pendingSubmissions: subCounts.pending,
    syncingSubmissions: subCounts.syncing,
    failedSubmissions: subCounts.failed,
    syncedSubmissions: subCounts.synced,
    estimatedUsageBytes: estimate?.usage ?? null,
    estimatedQuotaBytes: estimate?.quota ?? null,
  };
}
