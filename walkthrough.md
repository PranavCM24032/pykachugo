# Security Summary

**Reviewed Files**: 110
**Issues Resolved**: 14

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Player Realtime Connection Exhaustion (300-User Cap) | `src/services/gameBackend.ts`, `src/App.tsx`, `src/components/admin/*.tsx` | 6695, 1079, — | Every player browser opened a persistent Supabase Realtime WebSocket (`game-meta-live`), exceeding Supabase Free Tier's 200 concurrent Realtime connections limit at 300 players and triggering reconnect storms. Also `subscribeAdminRealtime` listened to unpublished `puzzle_logs`. | High | Fixed | Gated `ensureSharedGameMetaChannel` behind `{ enableRealtime: true }` for Admin dashboards only (`AdminDashboard`, `AdminMapPanel`, `AdminTeamControlsPanel`) while players sync timer/map updates via coalesced HTTP status polls and local `BroadcastChannel`; removed the unused `puzzle_logs` Realtime subscription. |
| Unauthenticated Email-Spray Sequential Table Scans & Missing Clear-Lock Throttle | `supabase/schema.sql` | 735, 4743 | `authenticate_team` ran an unindexed `LOWER(TRIM(...))` / `UNNEST(emails)` fallback scan BEFORE applying `_check_sliding_rate_limit`, and `clear_team_device_lock` performed an unindexed credential scan with no rate limit or block return check. | High | Fixed | Enforced `_check_sliding_rate_limit` immediately after the indexed lookup (before any fallback scan) in `authenticate_team` and enforced a 15/min per-email rate limit inside `clear_team_device_lock`. |
| Unbounded `gameplay_state` JSONB Snapshot & Unauthenticated Team Status Telemetry | `supabase/schema.sql` | 2463, 3962 | `save_team_gameplay_state` accepted unbounded `JSONB` payloads into `team_progress.gameplay_state`, and `check_team_block_status` queried and returned team `tabSwitches` and timer timestamps to any caller knowing a `tid` without a valid active session. | Medium | Fixed | Enforced a 64 KB (`65536` byte) server-side limit on `gameplay_state` objects in `save_team_gameplay_state`, and gated `team_progress` timer/tab telemetry in `check_team_block_status` behind an authenticated, non-revoked session. |
| Stale Edge Alias Cache Poisoning | `api/starter-pack.ts`, `api/puzzle-pool.ts` | 227, 358, 327, 498 | When a client requested a newer `?epoch=&v=` while upstream returned older metadata, `/api/starter-pack` and `/api/puzzle-pool` cached the stale payload under the new key in `aliasCache`/`aliasPoolCache` with `s-maxage=25`, forcing 300 clients into Supabase fallback. | Medium | Fixed | Verified `authEpoch > reqEpoch \|\| (authEpoch === reqEpoch && authVersion >= reqVersion)` before populating alias caches or returning `s-maxage` headers (`no-store` for stale responses). |
| Contention on Shared `EDGE_CACHE` Rate-Limit Row & Double-Sorted Admin Logs | `supabase/schema.sql`, `src/services/gameBackend.ts` | 545, 634, 1263, 1402, 3137, 5550 | `EDGE_CACHE` edge-miss reads serialized on a `SELECT ... FOR UPDATE` row lock inside `rate_limit_windows`; stale buckets lingered for 1 day; and `admin_fetch_logs` performed a 10,000-row inner-desc/outer-asc double sort per page using Postgres `work_mem`. | Medium | Fixed | Bypassed `rate_limit_windows` writes for read-only `EDGE_CACHE` coalesced fetches, tightened stale bucket cleanup to `1 hour`, added `idx_puzzle_logs_epoch_last_active_desc` so `admin_fetch_logs` scans one index page per RPC with zero sort memory, and reversed snapshot pages once in JS. |
| Stale Wrong-Attempt Score Lockout & Duplicate Client State Writes | `supabase/schema.sql`, `src/App.tsx` | 2042, 3024, 4502 | `sync_submission_batch` used `GREATEST(existing.total_score, EXCLUDED.total_score)` on solve, freezing outdated scores when an earlier `UNSOLVED` wrong-attempt row existed; `App.tsx` also fired redundant `updateTeamCurrentPuzzleInDb` and duplicate post-unlock `saveTeamGameplayStateToDb` RPCs. | Medium | Fixed | Updated `sync_submission_batch` to overwrite `UNSOLVED` rows cleanly with authoritative `EXCLUDED.total_score`, removed the redundant puzzle-open `updateTeamCurrentPuzzleInDb` write, and aligned `handleUnlockSubmit`'s snapshot signature with `persistGameStateSnapshot`. |
| Unindexed Upper-Case ID Scans in Admin/Sync RPCs | `supabase/schema.sql` | 1050, 1257, 1388, 1664, 2470, 3288, 3352, 3849 | Several team and meme RPCs wrapped `tid`/`memeid` in `UPPER(...)`, bypassing primary-key B-tree indexes. | Low | Fixed | Switched lookups and deletes (`sync_registration_record`, `get_starter_puzzle_pack`, `get_linked_puzzle_pool`, `sync_submission_batch`, `save_team_gameplay_state`, `admin_delete_team`, `admin_delete_meme`, `admin_set_team_password`) to direct primary-key equality since IDs are normalized on write. |
| Unbounded Submission Batch Array | `supabase/schema.sql` | 1642 | `sync_submission_batch(p_submissions, ...)` iterated over arbitrary-length JSON arrays without a server-side item limit, letting a forged payload send thousands of entries in a single RPC call. | Medium | Fixed | Added `IF jsonb_array_length(p_submissions) > 50 THEN RAISE EXCEPTION ...` (matching the client's 25-item batch limit with safe headroom). |
| Edge Cache-Busting Version Flood & Stampede Amplification | `api/starter-pack.ts`, `api/puzzle-pool.ts`, `api/restore-state.ts` | 16–43, 17–49, 209 | Unbounded `?epoch=` / `?v=` query parameters keyed cold `inFlightRequests` and shared the authoritative LRU cache, allowing different `?epoch=&v=` requests to bypass singleflight coalescing and evict valid cached packs. | Medium | Fixed | Clamped `epoch`/`v` inputs to `1_000_000`, coalesced concurrent cold requests across mismatched version parameters, and isolated bounded `aliasCache` / `aliasPoolCache` from authoritative cache entries. |
| Dead Legacy RPC & Unreachable Direct-Table Fallbacks | `supabase/schema.sql`, `src/services/gameBackend.ts` | — | Locked tables blocked direct anonymous `.from(...)` queries and revoked `get_authorized_puzzle_catalog`, but client fallback code still contained unreachable direct-table branches and legacy RPC calls. | Low | Fixed | Dropped the dead `get_authorized_puzzle_catalog` function definition from SQL and removed all unreachable direct-table fallback branches from `src/services/gameBackend.ts`. |
| Unbounded / Null JSON Request Body Handling | `api/puzzle-pool.ts` | 260 | `POST /api/puzzle-pool` parsed arbitrary-size JSON and read `requestBody.startCode` without checking that the parsed value was a non-null plain object, triggering unhandled errors on `null`/`[]`. | Medium | Fixed | Added a 2 KB `MAX_BODY_BYTES` size guard and verified the parsed payload is a non-null plain JSON object before accessing `startCode`, returning HTTP 400 otherwise. |
| Unsafe Dynamic Link & Download Filename | `src/components/admin/QrCodeModal.tsx` | 43, 367, 506 | Custom QR payloads were rendered directly inside `<a href={fullUrl}>` without protocol validation (allowing `javascript:` or `data:` links), and `item.code` was interpolated directly into `a.download`. | Medium | Fixed | Added `getSafeQrExternalHref` to enforce `http://` / `https://` schemes before rendering an external `<a>` link and added `sanitizeQrDownloadSlug` for PNG download filenames. |
| Stale Revoked Admin Session Token After Password Rotation | `src/services/gameBackend.ts`, `src/components/admin/AdminAccountsPanel.tsx`, `src/components/admin/AdminDashboard.tsx` | 4811, 93, 2293 | Updating the signed-in admin's own password revoked their server-side `adm_` session token immediately, but `AdminAccountsPanel` triggered `loadAdmins()` before token rotation completed. | Medium | Fixed | Filtered out stale `adm_` overrides in `getStoredAdminCredentials` once `activeAdminCredentials.sessionToken` is cleared, returned the `verifyAdminCredentials` promise from `onSelfPasswordChanged`, and awaited token rotation prior to `loadAdmins()`. |
| Stale Session Credentials on Queued Registration Retry | `src/services/gameBackend.ts` | 2896, 3078 | Pending IndexedDB registration records could retry `sync_registration_record` using outdated or empty `reg.sessionId` / `reg.sessionToken` after re-authentication on the same device. | Low | Fixed | Resolved live `activeTeamSessionIds` and `activeTeamSessionTokens` first in `dispatchRegistrationRecordToSupabase` and populated `sessionToken` fallback in `submitAndSyncRegistration`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Database Access & Privilege Isolation | `supabase/schema.sql` | Strict Row-Level Security blocks direct anonymous table reads/writes on sensitive tables; all auth, scoring, registration, catalog, and admin operations execute through locked-down `SECURITY DEFINER` RPCs with explicit `REVOKE ALL` / `GRANT EXECUTE` controls and bounded batch/payload limits. |
| Credential Hashing & Digests | `supabase/schema.sql` | Admin passwords and team security keys use `pgcrypto` bcrypt hashes; puzzle answers and start codes are verified via normalized SHA-256 digests (`answer_digest`, `start_code_digest`) without exposing secrets in starter packs. |
| Single-Device Share Lock & Session Tokens | `supabase/schema.sql`, `src/services/gameBackend.ts` | Team sign-ins bind a unique `sessionId` and cryptographic `sessionToken` (`SHA-256` digest stored server-side) and enforce device lock checks on protected state syncs. |
| Edge Caching & Request Validation | `api/starter-pack.ts`, `api/puzzle-pool.ts`, `api/restore-state.ts` | Clamps numeric version/ID inputs, prevents stale upstream metadata from poisoning alias caches, coalesces concurrent upstream calls onto shared singleflight promises, strips private fields on basic restores, enforces `X-Content-Type-Options: nosniff`, and applies `no-store` headers on authenticated/stale responses. |
| 300-User Free-Tier Scaling & Zero-WebSocket Player Mode | `src/services/gameBackend.ts`, `src/App.tsx`, `src/components/admin/*.tsx` | Keeps player devices at 0 Realtime WebSockets (reserving shared `game-meta-live` Realtime for Admin views only), coalesces concurrent `fetchTeamBlockStatus` polls with 5s visibility cooldowns and reconnect jitter, eliminates duplicate puzzle-open/unlock saves, and uses zero-sort descending index scans for `admin_fetch_logs`. |
| CSV Import/Export Safety | `src/utils/excelCatalog.ts` | Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) when exporting CSVs and validates imported rows. |
| Framing & DOM Sinks | `vercel.json`, `src/components/overlays/MemePlayerOverlay.tsx`, `src/components/admin/AdminCreatorPanel.tsx` | Enforces `X-Frame-Options: DENY` aligned with `frame-ancestors 'none'`, constructs DOM nodes safely via `replaceChildren`, and validates external URLs with `^https?://`. |
| Dependency Security | `package.json`, `package-lock.json` | Audited workspace production dependencies (`npm audit --omit=dev --audit-level=moderate`) with 0 vulnerabilities found. |

---

## PoC Verification

### Player Realtime Connection Exhaustion & Unpublished Log Listener
#### Summary
| Field | Value |
|---|---|
| Issue Type | Realtime WebSocket Connection Limit Exhaustion (300 Concurrent Users vs 200 Connection Cap) |
| Impact | High |
| Affected File | `src/services/gameBackend.ts:6695`, `src/App.tsx:1079` |
| Test Scenario | 300 player clients mount `App.tsx` concurrently, invoking `subscribeGlobalTimerUpdates` and `subscribeMapConfigUpdates` during startup. |

#### How It Was Fixed
Gated `ensureSharedGameMetaChannel()` and `sharedTimerListeners`/`sharedMapListeners` registration behind `options?.enableRealtime === true`. Only Admin components (`AdminDashboard.tsx`, `AdminMapPanel.tsx`, `AdminTeamControlsPanel.tsx`) opt in; player mounts use `BroadcastChannel`, `storage` events, and already-coalesced `fetchTeamBlockStatus` HTTP polls. Also removed the unpublished `puzzle_logs` subscription in `subscribeAdminRealtime`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 300 players mount `App.tsx` and execute `subscribeGlobalTimerUpdates(...)` / `subscribeMapConfigUpdates(...)` at `src/App.tsx:1079,1087`. | Invokes `gameBackend.ts:6695` with `options?.enableRealtime` undefined (`false`) |
| 2 | Guard `if (options?.enableRealtime)` at `src/services/gameBackend.ts:6724,6801` evaluates to false. | `ensureSharedGameMetaChannel()` is not called (`0` WebSockets opened by players) |
| 3 | Admin opens `AdminDashboard.tsx:500` with `{ enableRealtime: true }`. | Shares 1 `game-meta-live` WebSocket for instant admin updates |
| 4 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - 300 concurrent player clients consume 0 Supabase Realtime connections, keeping connection counts safely within Free Tier's 200-connection limit while Admin screens retain live pushes.

---

### Pre-Rate-Limit Sequential Table Scans & Unthrottled Clear-Lock Brute Force
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing / Misordered Brute-Force Rate Limiting & Unindexed Table Scan |
| Impact | High |
| Affected File | `supabase/schema.sql:735`, `supabase/schema.sql:4743` |
| Test Scenario | Unauthenticated caller sends repeated `authenticate_team` or `clear_team_device_lock` requests with non-existent or malformed emails. |

#### How It Was Fixed
Moved `public._check_sliding_rate_limit(...)` in `authenticate_team` directly after the indexed `(email, emails)` lookup so unknown/bogus emails trigger rate-limit checks before any fallback sequential scan executes. Added a 15-requests-per-60s `_check_sliding_rate_limit('clear_lock:' || ...)` check with immediate rejection inside `clear_team_device_lock` before querying `public.teams` on the indexed columns only.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Attacker sprays random emails against `authenticate_team` or `clear_team_device_lock`. | Indexed lookup misses `idx_teams_email_lower` / `idx_teams_emails_gin` at `supabase/schema.sql:732` or enters `clear_team_device_lock` at `4755` |
| 2 | `_check_sliding_rate_limit` executes before any fallback table scan (`supabase/schema.sql:740,4756`). | Exceeded buckets immediately return `RATE_LIMITED` / error JSON |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Repeated invalid credential probes are blocked by bounded rate limits without triggering full-table sequential scans on `public.teams`.

---

### Unbounded `gameplay_state` JSONB & Unauthenticated Team Status Telemetry
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unbounded Payload Size & Missing Active Session Check on Telemetry Read |
| Impact | Medium |
| Affected File | `supabase/schema.sql:2463`, `supabase/schema.sql:3962` |
| Test Scenario | (a) Client sends a >64 KB nested JSON object to `save_team_gameplay_state`; (b) Unauthenticated caller invokes `check_team_block_status('T001', '')`. |

#### How It Was Fixed
Added strict JSON object normalization and a 65,536-byte (`pg_column_size(v_clean_gameplay) > 65536`) hard limit in `save_team_gameplay_state`, and moved `team_progress` timer/tab queries inside the authenticated active-session branch of `check_team_block_status`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Oversized `p_gameplay_state` reaches `save_team_gameplay_state` (`supabase/schema.sql:2466`). | `pg_column_size(v_clean_gameplay) > 65536` raises an exception before updating `team_progress` |
| 2 | Caller calls `check_team_block_status('T001', '')` without a matching active `session_id`. | Session verification at `supabase/schema.sql:3955–3962` skips `team_progress` query and returns `tabSwitches: 0`, `teamTimerStartedAt: 0`, `teamTimerOffsetSeconds: 0` |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Database RAM/storage cannot be bloated by oversized autosave snapshots, and per-team timer/tab counters remain private to active team sessions.

---

### Stale Edge Alias Cache Poisoning on Version/Epoch Advancement
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cache Poisoning During Version/Epoch Rollout |
| Impact | Medium |
| Affected File | `api/starter-pack.ts:227`, `api/starter-pack.ts:358`, `api/puzzle-pool.ts:327`, `api/puzzle-pool.ts:498` |
| Test Scenario | Client requests `?epoch=99&v=2` right as an Edge isolate receives an older `(epoch=99, catalogVersion=1)` upstream payload. |

#### How It Was Fixed
Added a monotonic version/epoch guard (`authEpoch > reqEpoch || (authEpoch === reqEpoch && authVersion >= reqVersion)`) in both Edge handlers so stale payloads are never stored in `aliasCache`/`aliasPoolCache` under newer query keys and always emit `Cache-Control: no-store`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request for `?epoch=99&v=2` reaches `api/starter-pack.ts` / `api/puzzle-pool.ts` and upstream returns `catalogVersion: 1`. | `isAtLeastRequested` evaluates to `false` |
| 2 | Alias write is skipped at `api/starter-pack.ts:359` (`api/puzzle-pool.ts:499`) and response emits `Cache-Control: no-store`. | Next request fetches fresh `catalogVersion: 2` cleanly |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Stale upstream payloads cannot poison future `?epoch=&v=` cache keys at the CDN or Edge isolate layer.

---

### `EDGE_CACHE` Rate-Limit Lock Contention & Double-Sorted Admin Telemetry
#### Summary
| Field | Value |
|---|---|
| Issue Type | Database Lock Contention & Unnecessary Sort Memory Under Load |
| Impact | Medium |
| Affected File | `supabase/schema.sql:545`, `supabase/schema.sql:1263`, `supabase/schema.sql:1402`, `supabase/schema.sql:3137`, `src/services/gameBackend.ts:5550` |
| Test Scenario | Cold Edge misses call `get_starter_puzzle_pack` / `get_linked_puzzle_pool` with `p_tid = 'EDGE_CACHE'`, while Admin polls `admin_fetch_logs`. |

#### How It Was Fixed
Skipped `_check_sliding_rate_limit` writes when `v_tid = 'EDGE_CACHE'`, tightened stale bucket retention from 1 day to 1 hour, added `idx_puzzle_logs_epoch_last_active_desc` so `admin_fetch_logs` reads bounded pages in a single descending index scan with zero sort memory, and reversed snapshot pages once in JS inside `fetchAdminLogs`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Edge worker calls `get_starter_puzzle_pack('EDGE_CACHE', 'EDGE_CACHE')`. | `IF v_tid <> 'EDGE_CACHE' THEN` at `supabase/schema.sql:1263` skips `rate_limit_windows` lock |
| 2 | Admin calls `admin_fetch_logs` (`p_since_iso IS NULL`). | Uses `idx_puzzle_logs_epoch_last_active_desc` directly at `supabase/schema.sql:3140` (`fetchAdminLogs` reverses once at `gameBackend.ts:5550`) |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Shared Edge misses incur zero row-lock contention and `admin_fetch_logs` operates without sorting 10,000 rows per page in Postgres RAM.

---

### Solve-After-Wrong-Attempt Score Freeze & Redundant Client State Writes
#### Summary
| Field | Value |
|---|---|
| Issue Type | Incorrect Score Upsert & Redundant Puzzle-Open / Unlock RPC Calls |
| Impact | Medium |
| Affected File | `supabase/schema.sql:2042`, `src/App.tsx:3024`, `src/App.tsx:4502` |
| Test Scenario | (a) Team logs `WRONG_ATTEMPT` (`status = 'UNSOLVED'`, `total_score = 50`), loses points elsewhere, then solves (`total_score = 35`); (b) Team unlocks a start-code puzzle or opens a linked puzzle. |

#### How It Was Fixed
Updated `sync_submission_batch`'s `ON CONFLICT (id) DO UPDATE` clause so `UNSOLVED -> SOLVED` transitions take authoritative `EXCLUDED.total_score` (preserving `public.puzzle_logs.total_score` only when already `SOLVED` or `EXIT`), removed the redundant `updateTeamCurrentPuzzleInDb` RPC from `activatePuzzle`, and aligned `handleUnlockSubmit`'s 23-field `lastRemoteSaveSigRef` and `gameplayState` snapshot with `persistGameStateSnapshot`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Prior `UNSOLVED` log (`total_score = 50`) receives `SOLVED` with `EXCLUDED.total_score = 35`. | Guard at `supabase/schema.sql:2042–2047` skips stale `GREATEST(50, 35)` and writes `35` |
| 2 | Player unlocks a puzzle via `handleUnlockSubmit` (`src/App.tsx:4491–4540`). | Single immediate `saveTeamGameplayStateToDb` matches 23-field signature cleanly (**No redundant follow-up save**) |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Post-wrong-attempt puzzle logs record accurate team totals and puzzle opens/unlocks no longer emit duplicate database writes.
