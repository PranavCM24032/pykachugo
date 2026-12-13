# 04 — Offline Outbox, Restore API & Edge Routes

### TC-EDGE-01: Pure TypeScript SHA-256 Parity With Node Crypto
- **Preconditions:** `sha256NormalizedHex` in `src/services/localCacheDb.ts` and Node `crypto.createHash('sha256')`.
- **Steps:** Compare outputs across ASCII, whitespace-padded lowercase inputs, Unicode strings, and empty strings.
- **Expected:** Every output matches `crypto.createHash('sha256').update(str.trim().toUpperCase()).digest('hex')` byte-for-byte.

### TC-EDGE-02: IndexedDB Memory Fallback & Outbox Lifecycle
- **Preconditions:** `src/services/localCacheDb.ts` running without browser `indexedDB` (automatic memory fallback).
- **Steps:** Save puzzles, memes, registration record, pending submission outbox items, claim next batch, mark synced, and check diagnostics.
- **Expected:** Fallback operates cleanly without throwing; `claimPendingSubmissionsIdb` transitions status to `'syncing'` and excludes empty/other-epoch/cooldown records; `getCacheDiagnosticsIdb` reports `'memory-fallback'`.

### TC-EDGE-03: CircularTimestampBuffer & SlidingWindowRateLimiter
- **Preconditions:** `src/services/core/networkResilience.ts`.
- **Steps:** Push past capacity on `CircularTimestampBuffer`, prune old entries, and call `SlidingWindowRateLimiter.tryAcquire()` beyond `maxRequests`.
- **Expected:** Buffer maintains bounded O(1) capacity keeping latest timestamps; rate limiter blocks once limit is reached with `waitMs >= 50` and exposes priority scheduler lanes (`CRITICAL < HIGH < BACKGROUND`).

### TC-EDGE-04: Starter Pack Edge Route (`/api/starter-pack`) Method, Caching & ETag 304
- **Preconditions:** `api/starter-pack.ts` handler with mocked `globalThis.fetch` upstream RPC.
- **Steps:** Send `POST` (expect 405), `GET` on cold miss (expect 200 + `X-Starter-Cache: MISS` + weak `ETag`), repeat `GET` (expect `HIT`), and send `If-None-Match` (expect `304`).
- **Expected:** Correctly enforces HTTP methods, caches bounded LRU response, serves `HIT` without extra upstream fetch, and returns `304 Not Modified` with `HIT-304`.

### TC-EDGE-05: Starter Pack Edge Stale-While-Revalidate on Upstream Failure
- **Preconditions:** Warm cache entry exists in `/api/starter-pack` for `(epoch, version)`.
- **Steps:** Simulate upstream RPC 503/network failure on subsequent request.
- **Expected:** Serves cached payload with HTTP 200 and `X-Starter-Cache: STALE` rather than failing the client boot path.

### TC-EDGE-06: Puzzle Pool Edge Route (`/api/puzzle-pool`) Validation & Caching
- **Preconditions:** `api/puzzle-pool.ts` handler with mocked upstream RPC.
- **Steps:** Send `GET` (405), invalid JSON (400), missing `rootId` (400), overlong `startCode` (400), invalid start code 403 (`invalid start`), and valid `POST` followed by cached hit + `If-None-Match` 304.
- **Expected:** Validates inputs strictly, propagates 403 without stale cache pollution on bad start code, and caches valid linked pools per `(epoch, version, rootId, sha256(startCode))`.

### TC-EDGE-07: Restore State Edge Route (`/api/restore-state`) Auth & Validation
- **Preconditions:** `api/restore-state.ts` handler.
- **Steps:** Send `GET` (405), invalid `tid` (400), missing `sessionId`/`sessionToken` (401), and upstream 401 unauthorized response.
- **Expected:** Rejects bad methods/IDs cleanly and maps missing or upstream rejected sessions to HTTP 401 with `Cache-Control: no-store`.

### TC-EDGE-08: Restore State Edge Queue Ordering, Negative Score & Mode Filtering
- **Preconditions:** `api/restore-state.ts` with mocked `restore_team_gameplay_state` RPC payload containing `currentPuzzle`, `solved`, `unlocked`, negative `score: -45.5`, active penalty, and `gameplayState`.
- **Steps:** Call `/api/restore-state` in both `'basic'` mode and `'full'` mode.
- **Expected:** Preserves negative signed score `-45.5`, prioritizes `currentPuzzle` at front of pending `queue`, computes remaining penalty time, omits `email`/`gameplayState` in `'basic'` mode, and includes them in `'full'` mode.

### TC-LIVE-01: Live 300-Player Realtime Socket Budget, Camera Lifecycle & Unlock Save Deduplication
- **Preconditions:** `src/services/gameBackend.ts`, `src/components/admin/*`, `src/components/steps/Step2Scanner.tsx`, `src/components/overlays/MemePlayerOverlay.tsx`, and `src/App.tsx`.
- **Steps:** Verify player `game_meta` subscriptions default to `enableRealtime` disabled (zero WebSocket sockets per player tab) while Admin panels share a single multiplexed `game-meta-shared-v1` channel; verify `Step2Scanner` stops cleanly on `document.hidden` / track `ended` and runs alternating center-ROI `jsQR` scans; verify `App.tsx` scopes blur-only blackout to `#step3.active` and matches `lastRemoteSaveSigRef` on start-code unlock; verify `MemePlayerOverlay` displays a loading indicator and falls back to muted playback if autoplay blocks unmute.
- **Expected:** 300 concurrent player tabs consume 0 Realtime `game_meta` sockets, camera streams release cleanly on backgrounding, duplicate start-code unlock DB saves are eliminated, and mobile video playback remains resilient.

