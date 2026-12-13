# Pykachu Go — Codebase Map

Fast reference for navigating the repository without scanning large files.

---

## 1. Root & Configuration

| File | Role |
|---|---|
| `index.html` | HTML entry point, fonts, OpenGraph/canonical tags |
| `package.json` | Scripts (`dev`, `build`, `lint`, `verify`, `test`, `loadtest`), dependencies |
| `vite.config.ts` | Vite + Tailwind CSS v4 + `vite-plugin-pwa` config |
| `vercel.json` | Vercel SPA rewrites, CSP/security headers, & `/api/*` routing |
| `data/config.json` | Static public config (Supabase URL/publishable key, languages, missions, cache TTL, sync batching, gameplay timers) |
| `.env.example` | Public client/edge env var template (`VITE_SUPABASE_*`, `SUPABASE_*`, `VITE_SITE_URL`) |
| `metadata.json` | AI Studio app metadata |
| `docs/` | Organizer design notes & event reference documents (kept outside `public/` bundle) |

---

## 2. Tier 1 — Presentation (`src/`)

### Entry & Orchestration
- `src/main.tsx`: React 19 root mount + PWA registration.
- `src/index.css` (3,691L): Tailwind v4 import, Pokédex CRT/HUD styling, animations, responsive rules.
- `src/types/game.ts` (330L): Core types (`Puzzle`, `TeamEntry`, `MemeEntry`, `GameConfig`, `TeamProgressDoc`, `CachedSubmissionRecord`, `STORAGE_KEYS`, `HINT_SETTINGS`).
- `src/App.tsx` (6,398L):
  - Routes `/admin` (`#admin`, `?admin=1`) -> lazy `AdminDashboard` and `/privacy`, `/terms` -> `LegalDocsPage`.
  - Player state machine (`StepId`: `0` -> `1` -> `2` -> `'startcode'` -> `3` -> `4`), deep-link handling (`?linkid=`, `?memid=`) + URL cleanup, global countdown sync, hint timer, malpractice/tab-switch penalty watchdog, and local-first solve/sync orchestration.

### Player Steps (`src/components/steps/`)
| File | Lines | Responsibility |
|---|---|---|
| `Step0Rules.tsx` | 225 | Event rules & Proceed gate |
| `Step1Login.tsx` | 305 | Team email + security key sign-in, language/mission selection, and Forgot Key coordinator notice |
| `Step2Scanner.tsx` | 749 | Camera QR scanner (`BarcodeDetector` + `jsQR`), pinch/slider zoom, manual signal override |
| `StartCodeStep.tsx` | 175 | Start Key verification screen for starter puzzles |
| `Step3Puzzle.tsx` | 441 | Python/C++ code challenge display, answer/EXITT input, hint trigger |
| `Step4Success.tsx` | 982 | Reward reveal card, Pokémon artwork, points/penalties, next location clue |
| `Step4Stage3D.tsx` | 1,511 | 3D/celebration reward stage for milestone/final clears |
| `step4Constants.ts` | 11 | Physics/timing constants for Pokéball bounce animation |

### Overlays & UI Primitives (`src/components/overlays/`, `src/components/ui/`, `src/components/legal/`)
- **Overlays:** `PenaltyOverlay.tsx`, `MemePlayerOverlay.tsx`, `CameraGuideOverlay.tsx`, `MapOverlay.tsx`, `MapDustTransferOverlay.tsx`, `MiniCelebrationOverlay.tsx`, `PortraitLockOverlay.tsx`, `SignOutOverlay.tsx`.
- **UI:** `LoaderSplash.tsx`, `OfflineIndicator.tsx`, `PWAInstallButton.tsx`, `CustomSelect.tsx`, `AppIcon.tsx`, `ToastContainer.tsx`.
- **Legal:** `LegalDocsPage.tsx`.

### Admin Console (`src/components/admin/`)
| File | Responsibility |
|---|---|
| `AdminDashboard.tsx` | `/admin` gate (`verifyAdminCredentials`), live telemetry polling + Realtime subscription, `REG`/`LB`/`L1`/`L2`/`L3`/`TIMER`/`MAP` views, CSV export, event reset |
| `AdminCreatorPanel.tsx` | Create/edit/delete teams, puzzles, memes, Excel import/export |
| `AdminTeamControlsPanel.tsx` | Tab-switch limits, global countdown & per-team timer controls, device lock & block actions |
| `AdminMapPanel.tsx` | Global map partition (`N` fragments, editable per-part & full-map puzzle arrays) |
| `AdminAccountsPanel.tsx` | Manage admin accounts (`adminListAdmins`, `adminUpsertAdmin`, `adminDeleteAdmin`) & reset team security keys |
| `AdminAttackLabPanel.tsx` | Preview & catalog of all wrong-answer attack effects (`ATTACK_CATALOG`) |
| `PuzzleConnectionMap.tsx` | Visual graph editor/map of puzzle `next_puzzle_id` edges |
| `QrCodeModal.tsx` | Branded Pokémon QR sticker & combined PNG sheet generator |

### Attack Effects (`src/attacks/`)
- `WrongAnswerGlassFx.tsx`: Elemental attack router & glass-shatter/badge FX wrapper with WebGL fallback.
- `AttackClock.tsx`, `AttackPokemonSprite.tsx`, `pokemonSpriteTexture.ts`: Shared timing & sprite texture helpers.
- `ConicalStormBase.tsx` + individual Three.js / Canvas elemental attack components (`OneMVoltAttack.tsx`, `SolarBeamAttack.tsx`, `GMaxWildfireAttack.tsx`, `RockBreakAttack.tsx`, `SmokescreenAttack.tsx`, `SandAttack.tsx`, etc.).

---

## 3. Tier 2 — Services, Hooks & Utilities (`src/`)

### Hooks (`src/hooks/`)
- `useDialogFocus.ts` (74L): Modal focus trap & Escape handler.
- `useMobileKeyboardPan.ts` (239L): Mobile virtual-keyboard viewport pan calculation (`--pokedex-kb-pan`).
- `useOnlineStatus.ts` (22L): Browser online/offline state.
- `usePWAInstall.ts` (94L): `beforeinstallprompt` install flow.

### Utilities (`src/utils/`)
- `appRoutes.ts` (100L): Route matchers (`/admin`, `/privacy`, `/terms`), timer clock formatting, and remote save signature builder.
- `puzzleUtils.ts` (277L): Deep-link extraction + `clearDeepLinkFromLocation`, `computeLocalUnlocked`, answer/start-code SHA-256 verification, gating rules.
- `revealMode.ts` (141L): Computes `'start' | 'normal' | 'mini_celebration' | 'end_celebration' | 'map_celebration'`.
- `excelCatalog.ts` (744L): Parses/builds Excel workbooks for teams, puzzles, and memes.
- `elementResolver.ts` (322L): Maps Pokémon/level/attack IDs to elemental FX kinds.
- `mapProgress.ts` (475L): Partition math & progressive map fragment state.
- `mobileKeyboardPan.ts` (112L): Pure keyboard-pan offset math for Pokédex shell.
- `formatPoints.ts` (6L): Point display formatter.
- `webglCapabilities.ts` (53L): WebGL & software-renderer detection.

### Services (`src/services/` & `src/services/core/`)
| File | Lines | Responsibility |
|---|---|---|
| `gameBackend.ts` | 9,105 | Main backend facade: team auth (`authenticateTeamCredentials`), starter pack & linked pool loading, solve submission queue, state save/restore, admin RPCs (`verifyAdminCredentials`, `loadAdminCatalog`, `fetchAdminLogs`, CRUD) |
| `localCacheDb.ts` | 1,786 | IndexedDB (`pykachu_go_cache` v3) + memory fallback for catalog, registrations, session state, and ordered submission outbox |
| `supabaseClient.ts` | 93 | Singleton `@supabase/supabase-js` client from `data/config.json` / Vite env |
| `configService.ts` | 135 | Synchronous public config loader |
| `audio.ts` | 3,900+ | Web Audio API synthesized Pokédex/attack SFX & speech synthesis indicator |
| `assetPreloader.ts` | 353+ | Preloads core images, starter Pokémon sprites, and lazy chunks |
| `siteUrl.ts` | 23 | Canonical site origin helper |
| `core/networkResilience.ts` | 471 | `NetworkQualityMonitor`, `PriorityRequestScheduler`, `AdaptiveCircuitBreaker`, `SingleflightCoalescer`, `SlidingWindowRateLimiter` |
| `core/edgeCatalogClient.ts` | 144+ | Fetches `/api/starter-pack` & `/api/puzzle-pool` with fallback |
| `core/outboxSyncEngine.ts` | 274+ | Background retry/batching loop for `CachedSubmissionRecord` outbox |

---

## 4. Tier 3 — API, Database & Verification

### Vercel Edge API Endpoints (`api/`)
| Endpoint | Purpose |
|---|---|
| `api/starter-pack.ts` | Serves initial team/starter puzzle bundle without exposing locked puzzles |
| `api/puzzle-pool.ts` | Serves linked-pool puzzles for an active team session |
| `api/restore-state.ts` | Restores persisted team progress & gameplay state |

### Supabase PostgreSQL (`supabase/`)
- `supabase/schema.sql`: Tables (`game_meta`, `game_config`, `admins`, `teams`, `team_sessions`, `puzzles`, `memes`, `team_registrations`, `team_progress`, `puzzle_logs`, `rate_limit_windows`), RLS policies (all sensitive tables locked from `anon`/`authenticated`), and `SECURITY DEFINER` RPCs:
  - Player: `authenticate_team`, `sync_registration_record`, `get_starter_puzzle_pack`, `get_linked_puzzle_pool`, `verify_team_start_code`, `sync_submission_batch`, `save_team_gameplay_state`, `restore_team_gameplay_state`, `start_team_timer`
  - Admin: `verify_admin_login`, `admin_get_catalog`, `admin_fetch_logs`, `admin_upsert_teams`, `admin_delete_team`, `admin_delete_teams_bulk`, `admin_upsert_puzzles`, `admin_delete_puzzle`, `admin_upsert_memes`, `admin_delete_meme`, `admin_reset_all_data`, `admin_new_start_solved_only`, `admin_list_admins`, `admin_upsert_admin`, `admin_delete_admin`, `admin_set_team_password`, `admin_set_global_timer`, `admin_adjust_team_timer`, `admin_set_map_config`, `admin_unblock_all_teams`
- `supabase/seed.sql`: Seeds `game_meta`, `game_config`, `memes`, 6 teams (`T001`–`T006`), puzzles `1`–`7`, and commented Step 7 one-time password/admin setup block.
- `supabase/restartgameplay.sql`: Quick gameplay reset helper.

### Tests (`testcases/`)
- `testcases/verifyTestcases.ts` (2,900+L): Happy-dom + mocked-Supabase integration & audit regression suite (`npm run verify` / `npm run test`).
- `testcases/*.md`: Test case specifications & documentation.

---

## 5. Quick Edit Guide (Where to Go First)

- **Admin login / dashboard issues:** `src/components/admin/AdminDashboard.tsx`, `src/services/gameBackend.ts` (`verifyAdminCredentials`, `loadAdminCatalog`, `fetchAdminLogs`), `supabase/schema.sql` (`verify_admin_login`).
- **Admin accounts / team keys:** `src/components/admin/AdminAccountsPanel.tsx`, `supabase/seed.sql` (Step 7), `supabase/schema.sql` (`admin_upsert_admin`).
- **Map partitions & overlays:** `src/components/admin/AdminMapPanel.tsx`, `src/components/overlays/MapOverlay.tsx`, `src/components/overlays/MapDustTransferOverlay.tsx`, `src/utils/mapProgress.ts`.
- **Puzzle flow / scoring / penalties:** `src/App.tsx`, `src/utils/puzzleUtils.ts`, `supabase/schema.sql` (`sync_submission_batch`).
- **QR scanning / stickers:** `src/components/steps/Step2Scanner.tsx`, `src/components/admin/QrCodeModal.tsx`.
