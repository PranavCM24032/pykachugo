# 01 — Player Auth, Security Policy & Block Enforcement

### TC-AUTH-01: Static Config Validation & Immutability
- **Preconditions:** `data/config.json` and `src/services/configService.ts` loaded.
- **Steps:** Inspect `getStaticAppConfig()`, `getGameConfig()`, `getCacheConfig()`, `getSyncConfig()`, and `getGameplayConfig()`.
- **Expected:** Top-level config, nested game arrays, cache, sync, and gameplay policies are frozen (`Object.isFrozen`), languages include `PYTHON` and `CPP`, and `missionGroups` cover L1/L2/L3.

### TC-AUTH-02: Zero Private Secrets in Client Config & Public Bundle
- **Preconditions:** Repository `public/` directory, `src/`, and `data/config.json` exist.
- **Steps:** Inspect `data/config.json` and recursively scan `public/` and `src/` for `service_role` keys, SMTP/API secrets, or `.env*` files; confirm runtime never imports `public/data/`.
- **Expected:** Only public `supabase.publishableKey` (`sb_publishable_*`) is present in `data/config.json`; zero `service_role` keys, `.env*` files, or private secrets appear in `public/` or `src/`.

### TC-AUTH-03: Session & Event ID Generation + Language Normalization
- **Preconditions:** `src/utils/puzzleUtils.ts` loaded.
- **Steps:** Call `generateSessionId()`, `generateEventId()`, `standardizeString()`, and `toFirestoreLanguage()`.
- **Expected:** Session IDs start with `SES_`, event IDs start with `evt_`, strings normalize trimmed uppercase, and `'cpp'`/`'C++'` map to `'C++'` while other inputs default to `'PYTHON'`.

### TC-AUTH-04: Team Block Enforcement on Login & Server Check
- **Preconditions:** `supabase/schema.sql`, `src/services/gameBackend.ts`, and `src/App.tsx` loaded.
- **Steps:** Verify `authenticate_team` and `check_team_block_status` SQL RPCs and `fetchTeamBlockStatus()` in `gameBackend.ts`.
- **Expected:** Blocked teams (`is_blocked = TRUE`) are rejected on `authenticate_team` with `TEAM_BLOCKED`, and cached online logins invalidate local auth cache when `fetchTeamBlockStatus()` reports blocked.

### TC-AUTH-05: Admin-Only Security Key Reset Policy in UI
- **Preconditions:** `src/components/steps/Step1Login.tsx` rendered.
- **Steps:** Inspect the "Forgot key?" view and login form structure in `Step1Login.tsx`.
- **Expected:** Self-service email OTP reset is disabled; clicking "Forgot key?" displays "Contact Admin Immediately" and "Security keys can only be reset by an admin." alongside "BACK TO SIGN IN".

### TC-AUTH-06: Row-Level Security & Strict RPC Execution Grants
- **Preconditions:** `supabase/schema.sql` loaded.
- **Steps:** Inspect RLS enablement and `REVOKE ALL` / `GRANT EXECUTE` rules in `supabase/schema.sql`.
- **Expected:** Direct table access on `admins`, `teams`, `team_sessions`, `puzzles`, `memes`, `team_progress`, `puzzle_logs`, and `team_registrations` is revoked from `anon, authenticated`; players interact exclusively via `SECURITY DEFINER` RPCs.

### TC-AUTH-07: Single-Device Share Lock & Multi-Device Login Block
- **Preconditions:** `supabase/schema.sql`, `src/services/gameBackend.ts`, and `src/App.tsx` loaded.
- **Steps:** Inspect `authenticate_team`, `_assert_team_session`, and `check_team_block_status` in `supabase/schema.sql`, `getOrCreateDeviceId()` + `authenticateTeamCredentials()` in `gameBackend.ts`, and `performRegistrationLogin` + session-revocation listener in `App.tsx`.
- **Expected:** `authenticate_team` acquires a `FOR UPDATE` row lock on `public.teams`, binds a team to one device ID (`locked_device_id` / `locked_session_id`), blocks any second device with `MULTI_DEVICE_BLOCKED` while incrementing `multi_device_attempts`, enforces 1 active session per team, and `check_team_block_status` reports `sessionRevoked = TRUE` when cleared so the previous device signs out immediately.
