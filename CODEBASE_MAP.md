# Pykachu Go — Codebase Map

Fast reference for navigating the repository without scanning large files (~47.8k lines total).

---

## 1. Root & Configuration

| File | Role |
|---|---|
| `index.html` | HTML entry point, fonts, OpenGraph/canonical tags |
| `package.json` | Scripts (`dev`, `build`, `lint`, `test`, `loadtest`), dependencies |
| `vite.config.ts` | Vite + Tailwind CSS v4 + `vite-plugin-pwa` config |
| `vercel.json` | Vercel SPA rewrites & `/api/*` routing |
| `data/config.json` | Static public config (Supabase URL/publishable key, languages, missions, cache TTL, sync batching, gameplay timers) |
| `.env.example` | Server env vars for `/api/reset-otp` (`SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` / `BREVO_API_KEY` / `SMTP_*`) |
| `metadata.json` | AI Studio app metadata |

---

## 2. Tier 1 — Presentation (`src/`)

### Entry & Orchestration
- `src/main.tsx` (30L): React 19 root mount + PWA registration.
- `src/index.css` (3,513L): Tailwind v4 import, Pokédex CRT/HUD styling, animations, responsive rules.
- `src/types/game.ts` (289L): Core types (`Puzzle`, `TeamEntry`, `MemeEntry`, `GameConfig`, `TeamProgressDoc`, `CachedSubmissionRecord`, `STORAGE_KEYS`, `HINT_SETTINGS`).
- `src/App.tsx` (4,187L):
  - Routes `/admin` (`#admin`, `?admin=1`) -> lazy `AdminDashboard`.
  - Player state machine (`StepId`: `0` -> `1` -> `2` -> `'startcode'` -> `3` -> `4`), deep-link handling (`?linkid=`, `?memid=`), hint timer, malpractice/tab-switch penalty watchdog, and local-first solve/sync orchestration.

### Player Steps (`src/components/steps/`)
| File | Lines | Responsibility |
|---|---|---|
| `Step0Rules.tsx` | 80 | Event rules & Proceed gate |
| `Step1Login.tsx` | 759 | Team email + security key sign-in, language/mission selection, and Forgot Key alphanumeric OTP flow |
| `Step2Scanner.tsx` | 652 | Camera QR scanner (`BarcodeDetector` + `jsQR`), pinch/slider zoom, manual signal override |
| `StartCodeStep.tsx` | 166 | Start Key verification screen for starter puzzles |
| `Step3Puzzle.tsx` | 393 | Python/C++ code challenge display, answer/EXITT input, hint trigger |
| `Step4Success.tsx` | 854 | Reward reveal card, Pokémon artwork, points/penalties, next location clue |
| `Step4Stage3D.tsx` | 1,510 | 3D/celebration reward stage for milestone/final clears |

### Overlays & UI Primitives (`src/components/overlays/`, `src/components/ui/`)
- **Overlays:** `PenaltyOverlay.tsx` (122L), `MemePlayerOverlay.tsx` (317L), `CameraGuideOverlay.tsx` (477L), `LevelSwitcherOverlay.tsx` (144L), `MiniCelebrationOverlay.tsx` (1,721L), `PortraitLockOverlay.tsx` (36L), `SignOutOverlay.tsx` (136L).
- **UI:** `LoaderSplash.tsx` (87L), `OfflineIndicator.tsx` (142L), `PWAInstallButton.tsx` (78L), `ScreenTransitionCanvas.tsx` (227L), `CustomSelect.tsx` (274L), `AppIcon.tsx` (84L), `ToastContainer.tsx` (44L).

### Admin Console (`src/components/admin/`)
| File | Lines | Responsibility |
|---|---|---|
| `AdminDashboard.tsx` | 2,586 | `/admin` gate (`verifyAdminCredentials`), live telemetry polling + Realtime subscription, `REG`/`LB`/`L1`/`L2`/`L3` tables, CSV export, event reset |
| `AdminCreatorPanel.tsx` | 2,779 | Create/edit/delete teams, puzzles, memes, Excel import/export |
| `AdminAccountsPanel.tsx` | 624 | Manage admin accounts (`adminListAdmins`, `adminUpsertAdmin`, `adminDeleteAdmin`) & reset team security keys |
| `AdminAttackLabPanel.tsx` | 661 | Preview & catalog of all wrong-answer attack effects (`ATTACK_CATALOG`) |
| `PuzzleConnectionMap.tsx` | 696 | Visual graph editor/map of puzzle `next_puzzle_id` edges |
| `QrCodeModal.tsx` | 698 | Branded Pokémon QR sticker & combined PNG sheet generator |

### Attack Effects (`src/attacks/`)
- `WrongAnswerGlassFx.tsx`: Elemental attack router & glass-shatter/badge FX wrapper with WebGL fallback.
- `AttackClock.tsx`, `AttackPokemonSprite.tsx`, `pokemonSpriteTexture.ts`: Shared timing & sprite texture helpers.
- `ConicalStormBase.tsx` + 31 individual Three.js / Canvas elemental attack components (`OneMVoltAttack.tsx`, `SolarBeamAttack.tsx`, `GMaxWildfireAttack.tsx`, `RockBreakAttack.tsx`, etc.).

---

## 3. Tier 2 — Services, Hooks & Utilities (`src/`)

### Hooks (`src/hooks/`)
- `useDialogFocus.ts` (74L): Modal focus trap & Escape handler.
- `useOnlineStatus.ts` (22L): Browser online/offline state.
- `usePWAInstall.ts` (81L): `beforeinstallprompt` install flow.

### Utilities (`src/utils/`)
- `puzzleUtils.ts` (258L): Deep-link extraction, `computeLocalUnlocked`, answer/start-code SHA-256 verification, gating rules.
- `revealMode.ts` (108L): Computes `'start' | 'normal' | 'mini_celebration' | 'end_celebration'`.
- `excelCatalog.ts` (707L): Parses/builds Excel workbooks for teams, puzzles, and memes.
- `elementResolver.ts` (274L): Maps Pokémon/level/attack IDs to elemental FX kinds.
- `webglCapabilities.ts` (53L): WebGL & software-renderer detection.

### Services (`src/services/` & `src/services/core/`)
| File | Lines | Responsibility |
|---|---|---|
| `gameBackend.ts` | 6,294 | Main backend facade: team auth (`authenticateTeamCredentials`), starter pack & linked pool loading, solve submission queue, state save/restore, admin RPCs (`verifyAdminCredentials`, `loadAdminCatalog`, `fetchAdminLogs`, CRUD), `/api/reset-otp` client calls |
| `localCacheDb.ts` | 1,626 | IndexedDB (`pykachu_go_cache` v3) + memory fallback for catalog, registrations, session state, and ordered submission outbox |
| `supabaseClient.ts` | 93 | Singleton `@supabase/supabase-js` client from `data/config.json` / Vite env |
| `configService.ts` | 135 | Synchronous public config loader |
| `audio.ts` | 3,716 | Web Audio API synthesized Pokédex/attack SFX |
| `assetPreloader.ts` | 353 | Preloads core images, starter Pokémon sprites, and lazy chunks |
| `siteUrl.ts` | 23 | Canonical site origin helper |
| `core/networkResilience.ts` | 471 | `NetworkQualityMonitor`, `PriorityRequestScheduler`, `AdaptiveCircuitBreaker`, `SingleflightCoalescer`, `SlidingWindowRateLimiter` |
| `core/edgeCatalogClient.ts` | 144 | Fetches `/api/starter-pack` & `/api/puzzle-pool` with fallback |
| `core/outboxSyncEngine.ts` | 274 | Background retry/batching loop for `CachedSubmissionRecord` outbox |

---

## 4. Tier 3 — API, Database & Verification

### Vercel / Node API Endpoints (`api/`)
| Endpoint | Lines | Purpose |
|---|---|---|
| `api/reset-otp.ts` | 536 | **All OTP logic** (`POST /api/reset-otp`): generates 6-char unambiguous alphanumeric OTP, calls `create_team_reset_otp` / `verify_team_reset_otp_and_update_key` via `SUPABASE_SERVICE_ROLE_KEY`, sends link-free OTP email via Resend/Brevo/SMTP |
| `api/starter-pack.ts` | 363 | Serves initial team/starter puzzle bundle without exposing locked puzzles |
| `api/puzzle-pool.ts` | 450 | Serves linked-pool puzzles for an active team session |
| `api/restore-state.ts` | 396 | Restores persisted team progress & gameplay state |

### Supabase PostgreSQL (`supabase/`)
- `supabase/schema.sql` (3,285L): Tables (`game_meta`, `game_config`, `admins`, `teams`, `team_sessions`, `puzzles`, `memes`, `team_registrations`, `team_progress`, `puzzle_logs`, `rate_limit_windows`, `password_reset_otps`), RLS policies (all sensitive tables locked from `anon`/`authenticated`), and `SECURITY DEFINER` RPCs:
  - Player: `authenticate_team`, `sync_registration_record`, `get_starter_puzzle_pack`, `get_linked_puzzle_pool`, `verify_team_start_code`, `sync_submission_batch`, `save_team_gameplay_state`, `restore_team_gameplay_state`
  - Admin: `verify_admin_login`, `admin_get_catalog`, `admin_fetch_logs`, `admin_upsert_teams`, `admin_delete_team`, `admin_delete_teams_bulk`, `admin_upsert_puzzles`, `admin_delete_puzzle`, `admin_upsert_memes`, `admin_delete_meme`, `admin_reset_all_data`, `admin_new_start_solved_only`, `admin_list_admins`, `admin_upsert_admin`, `admin_delete_admin`, `admin_set_team_password`
  - OTP (service-role only): `create_team_reset_otp`, `verify_team_reset_otp_and_update_key`
- `supabase/seed.sql` (353L): Seeds `game_meta`, `game_config`, `memes`, 6 teams (`T001`–`T006`), puzzles `1`–`7`, and commented Step 7 one-time password/admin setup block.
- `supabase/restartgameplay.sql` (3L): Quick gameplay reset helper.

### Tests & Scripts (`scripts/`, `testcases/`)
- `scripts/verifyTestcases.ts` (2,268L): 22 happy-dom + mocked-Supabase integration tests (`npm run test`).
- `scripts/loadtest300.ts` (1,090L): 300-team concurrent load test against Supabase (`npm run loadtest`).
- `testcases/`: Test case specifications & documentation.

---

## 5. Quick Edit Guide (Where to Go First)

- **Admin login / dashboard issues:** `src/components/admin/AdminDashboard.tsx`, `src/services/gameBackend.ts` (`verifyAdminCredentials`, `loadAdminCatalog`, `fetchAdminLogs`), `supabase/schema.sql` (`verify_admin_login`).
- **Admin accounts / team keys:** `src/components/admin/AdminAccountsPanel.tsx`, `supabase/seed.sql` (Step 7), `supabase/schema.sql` (`admin_upsert_admin`).
- **Forgot key / Email OTP:** `api/reset-otp.ts` + `src/components/steps/Step1Login.tsx` + `src/services/gameBackend.ts` (`requestSecurityKeyResetOtp`, `completeSecurityKeyResetWithOtp`).
- **Puzzle flow / scoring / penalties:** `src/App.tsx`, `src/utils/puzzleUtils.ts`, `supabase/schema.sql` (`sync_submission_batch`).
- **QR scanning / stickers:** `src/components/steps/Step2Scanner.tsx`, `src/components/admin/QrCodeModal.tsx`.
