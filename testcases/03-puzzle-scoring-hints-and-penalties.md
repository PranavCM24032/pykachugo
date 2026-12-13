# 03 — Puzzle Gameplay, Scoring, Hints & Tab-Switch Penalties

### TC-GAME-01: SHA-256 Digest & Plaintext Answer Verification
- **Preconditions:** `verifyPuzzleAnswer` and `isExitAnswerInput` in `src/utils/puzzleUtils.ts`.
- **Steps:** Verify lowercase/whitespace answer inputs against `answerDigest` and plaintext `answer`, and verify `' exitt '` via `isExitAnswerInput`.
- **Expected:** Normalized matching succeeds without exposing plaintext answers in digest-only puzzles; `'EXITT'` (case-insensitive) triggers exit detection.

### TC-GAME-02: Hint Validity & Question Formatting Helpers
- **Preconditions:** `isHintValid`, `puzzleHasHint`, `getPokemonArtworkUrl`, and `getBadgeUrl`.
- **Steps:** Test `'none'`, `'false'`, `'null'`, `''`, `false`, `true`, real hint strings, valid/invalid Pokémon IDs, and badge IDs.
- **Expected:** Placeholder strings return `false`; `puzzleHasHint` respects `hasHint === true` or valid hint text; invalid Pokémon ID defaults to `/assets/img/pikachu.png`.

### TC-GAME-03: Per-Level vs Overall Tab-Switch Limit Resolution
- **Preconditions:** `normalizeTabSwitchLimits`, `extractMissionLevelNumber`, and `resolveTabSwitchLimitForLevel` in `src/services/gameBackend.ts`.
- **Steps:** Evaluate `'overall'` and `'level'` configurations across puzzle levels `1..3` and mission codes `'L1_FIRE'`, `'L2_GHOST'`, `'L3_PIKACHU'`, plus out-of-bounds clamping (`-5`, `150`).
- **Expected:** Limits clamp cleanly to `[0, 99]`; `'overall'` returns overall limit everywhere; `'level'` picks `l1`/`l2`/`l3` accurately with `0` meaning penalty-only (no auto-block).

### TC-GAME-04: Server Scoring Precedence (Exit `-3x` Requires `3x` Score, Repeat `-1x`, Wrong Attempt `-2%` Until `0`)
- **Preconditions:** `sync_submission_batch` in `supabase/schema.sql` and scoring logic in `src/App.tsx`.
- **Steps:** Inspect SQL batch processor rules for `EXITT` (`score >= 3x`, blocked on mini/end celebration), `REPEAT_ENTRY` anchor (`_rep_`), and normal solve `ROUND(points / 50.0, 2)` deduction capped at `points`.
- **Expected:** `EXITT` requires score >= `3 * points`, is disabled on mini/end celebrations, and deducts `3 * points`; repeat entries deduct `-1 * points` cleanly; normal wrong penalties deduct `2%` per wrong attempt capped at `points` (until puzzle gain reaches `0`).

### TC-GAME-05: Negative Signed Scores Without Zero Clamping
- **Preconditions:** `api/restore-state.ts`, `supabase/schema.sql` (`team_progress.score`), and `src/App.tsx`.
- **Steps:** Verify `sanitizeSignedNumber` in `api/restore-state.ts` and `sync_submission_batch` signed arithmetic on penalties/EXITT from score `0`.
- **Expected:** Negative scores (e.g., `-30`, `-15.5`) are preserved accurately across PostgreSQL, `/api/restore-state`, and client restore without `Math.max(0, score)` clamping.

### TC-GAME-06: Authoritative Progress Reconciliation Gate
- **Preconditions:** `hasPendingPointMutationsIdb` in `src/services/localCacheDb.ts` and subscriber logic in `src/services/gameBackend.ts`.
- **Steps:** Enqueue `SOLVE` and `REPEAT_ENTRY` mutations in local cache memory fallback, then mark synced (`markSubmissionSyncedIdb`).
- **Expected:** `hasPendingPointMutationsIdb(tid, epoch)` returns `true` while point-mutating records are pending/syncing in that epoch and `false` once drained or in a different epoch.

### TC-GAME-07: Server Tab-Switch Auto-Block RPC Integrity
- **Preconditions:** `check_team_block_status` and `report_team_tab_switch_block` in `supabase/schema.sql`.
- **Steps:** Inspect SQL threshold logic for overall and `level` (`l1`/`l2`/`l3`) modes.
- **Expected:** Server validates `p_session_token`, computes effective threshold (`v_limit`), refuses blocking when `v_limit = 0`, marks `teams.is_blocked = TRUE` when `v_effective_tabs >= v_limit`, and revokes `team_sessions`.

### TC-TIMER-01: Global Countdown Reverse Timer, Step-3 Start & 2s Expiry Lockout
- **Preconditions:** `normalizeGlobalTimerConfig`, `readLocalTeamTimerStart`, `writeLocalTeamTimerStart`, `api/restore-state.ts`, `AdminTeamControlsPanel.tsx`, and `src/App.tsx`.
- **Steps:** Verify config normalization/clamping, monotonic earliest `timerStartedAt` persistence per `(tid, epoch)`, `/api/restore-state` restoration of `globalTimerStartedAt`, Step 3 first-entry clock start, and `GLOBAL_TIMER_EXPIRY_GRACE_MS = 2000` lockout + `"Time is over"` on Step 2 scanner.
- **Expected:** Countdown starts once on first Terminal entry, stays monotonic across reloads, and exits Terminal cleanly on expiry while letting players already on Step 4 stay until continuing.

### TC-TIMER-02: Irreversible Countdown Across Block/Multi-Device/Penalty/Hint & Per-Team Admin Adjustment
- **Preconditions:** `start_team_timer`, `admin_adjust_team_timer`, `check_team_block_status`, `computeGlobalTimerUnclampedRemainingMs`, `computeGlobalTimerRemainingMs`, and `AdminTeamControlsPanel.tsx`.
- **Steps:** Verify unclamped negative ms vs 0-clamped remaining ms, signed per-team `timerOffsetSeconds` (`[-86400, 86400]`) isolation by `(tid, epoch)`, `/api/restore-state` forwarding of `teamTimerOffsetSeconds`/`serverNowMs`, SQL preservation of `timer_started_at` across block/device-lock RPCs, and unified per-team `+min` / `-min` / `reset` controls alongside block & device-lock actions.
- **Expected:** Once started, a team's reverse countdown never pauses or resets on blocks, multi-device locks, Officer Jenny penalties, or Brock hints, while admins can add, deduct, or reset individual team minutes, block/unblock teams, and clear device locks from a single tab.

### TC-TIMER-03: Global Reset Time, Mid-Game Duration Update, Live Adjustments & Expiry Sync
- **Preconditions:** `admin_set_global_timer` (`'set'`, `'reset'`, `'adjust'`), `admin_adjust_team_timer` (`'restart'`), `save_team_gameplay_state`, `start_team_timer`, `normalizeGlobalTimerConfig`, `clearLocalTeamTimerState`, `buildBasicResumeFromTeamState`, `/api/restore-state`, `AdminTeamControlsPanel.tsx`, `AdminDashboard.tsx`, and `src/App.tsx`.
- **Steps:** Verify `session` and `updatedAtMs` preservation in `normalizeGlobalTimerConfig`; monotonic starts within the same timer session vs automatic invalidation when server `timerSession >= 2` or >24h `serverReanchored` advances; `clearLocalTeamTimerState` clearing `pykachuGameState.globalTimerStartedAt` and cached offsets; mid-game `Set Timer` duration update keeping running teams' elapsed `timer_started_at` and `session` intact; `-X min` reaching `0` disabling the timer (`enabled = FALSE`) cleanly; `Reset Time` honoring edited `Duration (min)` input; single-team `restart` reset; immediate lockout without a 2s window when logging in or booting already expired; live `+5 min` calculation on active teams (`20m` set -> `15m` left -> `+5m` -> `20m` left); and expired team revival on positive adjustments.
- **Expected:** Updating duration mid-game via `"Set Timer"` preserves running teams' elapsed time; `"Reset Time"` increments global timer session (`>= 2`), resets all teams cleanly using the edited duration, and unblocks expired users; `-X min` down to `0` turns the timer off cleanly; single-team `"Reset"` restarts one team without affecting others; and live `+5m` adds 5 minutes for active players and rescues expired teams (including >24h expired teams).

