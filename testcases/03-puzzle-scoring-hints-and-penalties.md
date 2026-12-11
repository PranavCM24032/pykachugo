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
