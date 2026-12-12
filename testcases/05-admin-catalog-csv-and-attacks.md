# 05 — Admin Catalog CSV, Reveal Modes, Elemental Attacks & SQL Schema

### TC-ADM-01: CSV Parser & Formula Injection Protection
- **Preconditions:** `parseCsvText` and `csvFromRows` in `src/utils/excelCatalog.ts`.
- **Steps:** Parse UTF-8 BOM CSV with escaped quotes, commas, and multiline cells; parse unterminated quotes, quotes inside unquoted fields, and characters after a closing quote; serialize rows starting with `=`, `+`, `-`, `@` via `csvFromRows`.
- **Expected:** Multiline quoted fields parse intact; malformed quoting is rejected instead of silently corrupting row values; dangerous spreadsheet formula prefixes are escaped with a leading apostrophe (`'=SUM(...)`, `'+1`, etc.).

### TC-ADM-02: Teams, Memes & Puzzles CSV Import Validation
- **Preconditions:** `parseTeamsSpreadsheet`, `parseMemesSpreadsheet`, and `parsePuzzlesSpreadsheet`.
- **Steps:** Import valid + malformed rows (missing key/email, duplicate puzzle IDs/linkIds, invalid attack ID > 36, terminal reveal mode clearing `nextPuzzleId`).
- **Expected:** Valid rows normalize TIDs, multi-emails, and types cleanly; invalid rows report exact row number & reason; terminal modes enforce `nextPuzzleId: []`.

### TC-ADM-03: Reveal Mode Normalization & Exit Eligibility
- **Preconditions:** `src/utils/revealMode.ts`.
- **Steps:** Test `normalizeRevealMode`, `resolveEffectiveRevealMode`, `isEndRevealPuzzle`, and `isExitAllowedForPuzzle` across explicit aliases (`isEndCelebration`, `anar`, `Map Celebration`, `start selection`) and implicit fallbacks (`requiresStartCode`, empty `nextPuzzleId`).
- **Expected:** Aliases normalize deterministically; terminal puzzles (`mini_celebration`, `end_celebration`, or empty `nextPuzzleId`) flag `isEndRevealPuzzle = true` and celebration modes (`mini_celebration`, `map_celebration`, `end_celebration`) disallow `EXITT` bypass.

### TC-ADM-04: Elemental Attack Registry (36 Unique Moves) & Mission Resolver
- **Preconditions:** `src/utils/elementResolver.ts`.
- **Steps:** Inspect `ATTACK_OPTION_LIST` (`1..36`), `ATTACK_ELEMENT_BY_ID`, `getAttackMetaById()`, and `resolveMissionElement()`.
- **Expected:** Exactly 36 contiguous attack options (`id` 1..36) with unique elements; explicit `attackId` overrides mission text; Charizard/Mega X/G-Max Wildfire/Pikachu/Storm/Sand Attack/Sandstorm/Scorching Sands/Poison Jab aliases resolve accurately.

### TC-ADM-05: Attack Stage Artwork Facing & Component Integrity
- **Preconditions:** `src/attacks/FlamethrowerAttack.tsx`, `GMaxWildfireAttack.tsx`, `OneMVoltAttack.tsx`, `SolarBeamAttack.tsx`, `SandAttack.tsx`, `SandStormAttack.tsx`, `ScorchingSandsAttack.tsx`, `PoisonJabAttack.tsx`, and `src/components/admin/AdminAttackLabPanel.tsx`.
- **Steps:** Verify all 36 `ElementalAttackKind` files/variants resolve cleanly in codebase and check Charizard orientation fix in `FlamethrowerAttack.tsx` / `GMaxWildfireAttack.tsx`.
- **Expected:** Every attack kind compiles cleanly under `tsc`, legacy lowercase duplicates (`oneMvolt.tsx`/`solarbeam.tsx`) are absent, and artwork facing helpers exist.

### TC-ADM-06: Authoritative SQL Schema & Catalog Digest Triggers
- **Preconditions:** `supabase/schema.sql` loaded.
- **Steps:** Check presence of core tables, trigger-computed `answer_digest` / `start_code_digest`, and admin RPCs (`admin_get_catalog`, `admin_fetch_logs`, `admin_set_team_blocked`, `admin_set_tab_switch_limit`, `admin_upsert_*`).
- **Expected:** All core RPC signatures and digest triggers exist cleanly in `supabase/schema.sql`.

### TC-ADM-07: Full Reset Cleans Penalty Data & Unblocks Teams for New Game Start
- **Preconditions:** Teams blocked or carrying hint/penalty timers, cached `auth_team:*` flags, old-epoch submissions, or `rate_limit_windows`.
- **Steps:** Inspect `admin_reset_all_data` (`supabase/schema.sql`) and `supabase/restartgameplay.sql`; execute `wipeAllLocalGameStorage(nextEpoch, false, true)` + `clearEpochProgressInIdb` with seeded penalty/hint/block caches; check `AdminDashboard.tsx` post-reset reload.
- **Expected:** SQL resets `teams.is_blocked = FALSE`, clears `blocked_reason` / `blocked_at`, deletes all `rate_limit_windows` and `team_progress` / `puzzle_logs`, bumps both `epoch` and `catalog_version`; local reset wipes `pykachuHintState`, `pykachuGameState`, `teamsCache`, `auth_team:*`, `unlocked_roots` from older epochs, and unblocks `teamsUpsert` overrides; `AdminDashboard.tsx` unconditionally reloads the catalog after reset.

### TC-ADM-08: Generalized Pokémon Sprite Facing & Non-Wing Mouth Origin Sync
- **Preconditions:** `src/attacks/pokemonSpriteTexture.ts` and directional/overlay attack modules under `src/attacks/*.tsx`.
- **Steps:** Run `analyzePokemonRgbaBuffer` without `pokemonId` overrides on synthetic winged silhouettes (left & right) and synthetic shelled/armored Blastoise-style silhouettes (convex dark carapace vs bright front jaw/eye cluster, both left & right); verify zero-ID-override parity (`analyzePokemonRgbaBuffer` produces identical pixel-driven facing regardless of `pokemonId`); verify `computePokemonFlipX`, `computePokemonTextureFlipBool`, `computeThreeCastOrigin`, offline fallback sets, and static sync across all directional `src/attacks/*.tsx` modules.
- **Expected:** Distance-transform core separation strips wingtips/tails, locates upper-body head/eye contrast accurately for winged, biped, and shelled Pokémon alike, and outputs matching facing & mouth coordinates purely from pixels; zero legacy unsynced flip heuristics remain across attack components.

### TC-ADM-09: 100-Billion Puzzle & Pokémon IDs, 64-Bit SQL Types & Admin Pokémon Previews
- **Preconditions:** `MAX_PUZZLE_ID` & `MAX_POKEMON_ID` (`src/types/game.ts`), `parsePuzzlesSpreadsheet` (`src/utils/excelCatalog.ts`), `/api/puzzle-pool` & `/api/restore-state`, `supabase/schema.sql`, and `src/components/admin/AdminPokemonPreview.tsx`.
- **Steps:** Assert `MAX_PUZZLE_ID === 100_000_000_000` and `MAX_POKEMON_ID === 100_000_000_000`; parse CSV rows with `id = 100000000000`, `pokemonId = 100000000000`, `nextPuzzleId = 100000000000` and out-of-range `100000000001`; query `puzzlePoolHandler` (`rootId=100000000000`) and `restoreStateHandler` with 12-digit IDs; inspect `supabase/schema.sql` for `BIGINT`/`BIGINT[]` columns & RPC signatures plus admin preview integration across `AdminCreatorPanel`, `AdminAttackLabPanel`, `PuzzleConnectionMap`, and `QrCodeModal`.
- **Expected:** Valid 100-billion IDs parse, normalize, serve from Edge APIs, and store via `BIGINT`/`BIGINT[]` RPCs while rejecting `100000000001`; all Admin Pokémon ID panels render `<AdminPokemonPreview />`.

### TC-ADM-10: Admin Device Locks Resolution Panel & Session Revocation
- **Preconditions:** `supabase/schema.sql`, `src/services/gameBackend.ts`, `src/components/admin/AdminTeamControlsPanel.tsx`, and `src/components/admin/AdminDashboard.tsx`.
- **Steps:** Inspect `admin_list_device_locks`, `admin_clear_team_device_lock`, `admin_clear_all_device_locks`, `admin_get_catalog`, `AdminTeamControlsPanel.tsx`, and `AdminDashboard.tsx`.
- **Expected:** Admin catalog redacts raw `locked_device_id`/`locked_session_id` tokens; `AdminTeamControlsPanel` displays locked/flagged teams inside the unified `Timer & Locks` tab and lets admins clear locks (deleting active `team_sessions` so the previous device logs out).

### TC-ADM-11: SQL Batch Limits, Schema Hygiene & Dead Fallback Removal
- **Preconditions:** `supabase/schema.sql`, `src/services/gameBackend.ts`, and repository source tree.
- **Steps:** Inspect `sync_submission_batch` and `check_team_block_status` in `supabase/schema.sql`, check `src/services/gameBackend.ts` for removed direct-table/legacy RPC fallbacks, and verify orphan source files are absent.
- **Expected:** `sync_submission_batch` rejects batches exceeding 50 items; `check_team_block_status` returns `epoch` and `catalogVersion`; `get_authorized_puzzle_catalog` and unreachable direct `.from(...)` fallbacks are removed; confirmed orphan files (`AdminDeviceLocksPanel.tsx`, `AdminPenaltyPanel.tsx`, `mobileKeyboardPan.ts`) do not exist.


