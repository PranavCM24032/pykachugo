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
- **Steps:** Send `GET` (405), invalid JSON (400), missing, zero, and fractional `rootId` (400), overlong `startCode` (400), invalid start code 403 (`invalid start`), and valid `POST` followed by cached hit + `If-None-Match` 304.
- **Expected:** Validates inputs strictly, rejects non-integer IDs instead of truncating them, propagates 403 without stale cache pollution on bad start code, and caches valid linked pools per `(epoch, version, rootId, sha256(startCode))`.

### TC-EDGE-07: Restore State Edge Route (`/api/restore-state`) Auth & Validation
- **Preconditions:** `api/restore-state.ts` handler.
- **Steps:** Send `GET` (405), invalid `tid` (400), missing `sessionId`/`sessionToken` (401), and upstream 401 unauthorized response.
- **Expected:** Rejects bad methods/IDs cleanly and maps missing or upstream rejected sessions to HTTP 401 with `Cache-Control: no-store`.

### TC-EDGE-08: Restore State Edge Queue Ordering, Negative Score & Mode Filtering
- **Preconditions:** `api/restore-state.ts` with mocked `restore_team_gameplay_state` RPC payload containing `currentPuzzle`, `solved`, `unlocked`, negative `score: -45.5`, active penalty, and `gameplayState`.
- **Steps:** Call `/api/restore-state` in both `'basic'` mode and `'full'` mode.
- **Expected:** Preserves negative signed score `-45.5`, prioritizes `currentPuzzle` at front of pending `queue`, computes remaining penalty time, omits `email`/`gameplayState` in `'basic'` mode, and includes them in `'full'` mode.

### TC-EDGE-09: Edge Singleflight Coalescing & Bounded Query Version Params (300-User Stampede Guard)
- **Preconditions:** `api/starter-pack.ts`, `api/puzzle-pool.ts`, and `api/restore-state.ts`.
- **Steps:** Dispatch concurrent cold `/api/starter-pack` requests with mismatched `epoch`/`v` params (`?epoch=77&v=1` and `?epoch=77&v=2`) and concurrent cold `/api/puzzle-pool` `POST` requests sharing `(rootId, startCode)` with mismatched `?epoch=&v=`; verify bounded `MAX_PARAM_VERSION` clamping (`1_000_000`) and isolated alias caches.
- **Expected:** Concurrent cold starter-pack requests collapse onto 1 upstream `get_starter_puzzle_pack` RPC and concurrent `(rootId, startCode)` pool requests collapse onto 1 `get_linked_puzzle_pool` RPC; follow-up aligned requests serve `HIT` without hitting upstream; out-of-range version params clamp to `1_000_000` without evicting authoritative cache entries.

### TC-EDGE-10: Admin-Only Shared Realtime Channel, Block-Status Piggyback & Client Storm Guards
- **Preconditions:** `src/services/gameBackend.ts`, `src/App.tsx`, `src/components/admin/AdminDashboard.tsx`, `src/components/admin/AdminMapPanel.tsx`, and `src/components/admin/AdminTeamControlsPanel.tsx`.
- **Steps:** Call `fetchTeamBlockStatus` concurrently with the same `(tid, sessionId)` and inspect `epoch` / `catalogVersion` parsing; inspect `subscribeGlobalTimerUpdates` / `subscribeMapConfigUpdates` shared `game-meta-live` Realtime channel gating (`options?.enableRealtime`), `App.tsx` visibility cooldown + reconnect jitter, and `AdminTeamControlsPanel.tsx` lock poll overlap guard.
- **Expected:** Concurrent `fetchTeamBlockStatus` calls coalesce onto 1 `check_team_block_status` RPC and extract authoritative `epoch`/`catalogVersion`; timer + map updates share 1 Supabase Realtime channel (`game-meta-live`) exclusively for Admin views while players keep 0 Realtime WebSockets; `App.tsx` debounces rapid visibility focus checks (5s), skips redundant Step 2 epoch checks within 15s, and jitters reconnect syncs; admin device lock polling prevents overlapping interval calls.

### TC-EDGE-11: 300-User Supabase Free-Tier Guardrails, Stale Alias Protection & Query-Log Integrity
- **Preconditions:** `api/starter-pack.ts`, `api/puzzle-pool.ts`, `supabase/schema.sql`, `src/services/gameBackend.ts`, and `src/App.tsx`.
- **Steps:** Dispatch stale upstream `(epoch=1, catalogVersion=1)` responses to `/api/starter-pack?epoch=99&v=2` and `/api/puzzle-pool?rootId=5&epoch=99&v=2`; verify `supabase/schema.sql` rate-limit `EDGE_CACHE` bypass, 64 KB JSONB snapshot limit, `check_team_block_status` session check, `sync_submission_batch` solve score update after wrong attempts, and single-pass `idx_puzzle_logs_epoch_last_active_desc` ordering; verify `subscribeAdminRealtime` omits unpublished `puzzle_logs` WebSocket listeners and `App.tsx` eliminates duplicate `updateTeamCurrentPuzzleInDb` / unlock autosaves.
- **Expected:** Stale responses receive `Cache-Control: no-store` without poisoning alias caches so a subsequent fresh response is served cleanly; Edge cache reads never lock `rate_limit_windows`; oversized `gameplay_state` snapshots are rejected; prior `UNSOLVED` wrong-attempt logs update accurately on solve; and player flows trigger zero redundant puzzle-open/unlock writes.

