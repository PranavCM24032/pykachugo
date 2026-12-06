# 01 — Player Login, Validation, HUD & Strict `tid` Identity

Covers `Step0Rules`, `Step1Login`, `SignOutOverlay`, hardware controls, and the strict `tid`-only team/user identification architecture across `App.tsx`, `gameBackend.ts`, and `localCacheDb.ts`.

---

## A. Boot & Rules (`Step0Rules`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-LOG-01` | Initial boot splash & Step 0 display | Fresh browser session (no saved session in IndexedDB) | 1. Open `/`.<br>2. Wait for `LoaderSplash` to finish. | Loader cannot be dismissed and remains visible for at least 2 seconds; once startup is ready, Step 0 displays Professor Oak & "Oak's Master Rules" (4 numbered rules) and `I'M READY, PROFESSOR!` button; HUD shows `00`, `NO TEAM`, `SYS`. | `[ ]` |
| `TC-LOG-02` | Accept Professor Oak's rules | On Step 0 | 1. Click `I'M READY, PROFESSOR!`. | Sound plays (`ok`) and UI transitions smoothly to Step 1 (`Trainer Check / Sync Kanto Network`). | `[ ]` |
| `TC-LOG-03` | Auxiliary audio & BGM hardware toggles | Any step on Player Terminal | 1. Click bottom-left `aux-btn-1`.<br>2. Click `aux-btn-2`. | `aux-btn-1` toggles mute (`Audio Suspended` / `Audio Active` toast); `aux-btn-2` toggles background music (`BGM Active` / `BGM Suspended`). | `[ ]` |
| `TC-LOG-04` | CRT Power long-press toggle | Any step on Player Terminal | 1. Press and hold bottom-right `#power-button` for `>= 650ms`.<br>2. Repeat hold. | Screen dims/turns off (`brightness(0) contrast(2) opacity: 0.1`), then restores on second hold without logging the player out. | `[ ]` |

---

## B. Step 1 Trainer Sign-In & Credential Validation (`Step1Login`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-LOG-05` | Empty Email ID validation | On Step 1 | 1. Leave `Team ID / Email` blank.<br>2. Enter security key.<br>3. Submit `START GO`. | Error feedback shown (`Email ID and security key are required!`), email field shakes, no network login submitted. | `[ ]` |
| `TC-LOG-06` | Empty Security Key validation | On Step 1 | 1. Enter valid email `team1@pykachu.go`.<br>2. Leave `Security Key` empty.<br>3. Submit `START GO`. | Error feedback shown (`Email ID and security key are required!`), security key field shakes. | `[ ]` |
| `TC-LOG-07` | Invalid email format check | On Step 1 | 1. Enter `not-an-email` in Email ID and `123` in Security Key.<br>2. Submit `START GO`. | Error feedback shown (`Please enter a valid Email ID.`), email input shakes, error sound plays. | `[ ]` |
| `TC-LOG-08` | Unregistered email rejection | Valid format email not in `teams` | 1. Enter `unknown@pykachu.go` and any key.<br>2. Click `START GO`. | Sync bar resets; feedback shows `Email ID not registered. Check your email and try again.`; email field shakes. | `[ ]` |
| `TC-LOG-09` | Wrong security key rejection | Registered email with mismatched key | 1. Enter registered email.<br>2. Enter wrong security key.<br>3. Click `START GO`. | Sync bar resets; feedback shows `Invalid email ID or security key!`; `teamSecurityKey` input shakes. | `[ ]` |
| `TC-LOG-10` | Security key visibility toggle & auto-clear | On Step 1 | 1. Type security key.<br>2. Click eye icon (`Show security key`).<br>3. Leave Step 1 (sign in & sign out) and revisit Step 1. | Eye icon toggles `password`/`text`; re-entering Step 1 clears previous security key and resets eye toggle to hidden. | `[ ]` |
| `TC-LOG-11` | Case/whitespace email normalization on login | Registered email `Trainer@Pykachu.GO` | 1. Enter `  TRAINER@PYKACHU.GO  ` and valid key.<br>2. Click `START GO`. | Email normalizes to lowercase trimmed; authentication succeeds and logs team in. | `[ ]` |
| `TC-LOG-12` | Language & Mission dropdown selection | On Step 1 | 1. Select `C++` in `Language`.<br>2. Select `L2_GHOST` (`GHOST ASCENT`) in `Mission Discovery`.<br>3. Sign in. | HUD updates to `02`, team name, `GHOST`; Step 3 terminal displays `C++` badge and C++ question variant. | `[ ]` |
| `TC-LOG-13` | Rate-limit / Server busy feedback | Auth endpoint returns `RATE_LIMITED` or `UNAVAILABLE` | 1. Trigger repeated failed logins or simulate auth unavailability.<br>2. Submit `START GO`. | Shows `Too many login attempts. Please wait <N>s and try again.` or `Sign-in server is busy right now. Please tap START GO again.` without crashing. | `[ ]` |
| `TC-LOG-14` | Sync bar progress & double-submit guard | On Step 1 | 1. Submit valid credentials.<br>2. Click `START GO` repeatedly while `SYNCING...`. | Button disables (`isSubmitting`), thin blue HUD sync bar sweeps to completion before entering Step 2, stale requests ignored via token. | `[ ]` |

---

## C. Strict `tid`-Only Identity & Session Lifecycle

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-LOG-15` | Logged-in status strictly requires `tid` | Logged in session | 1. Sign in with valid credentials returning `tid: "T001"` and `team: "Alpha"`.<br>2. Inspect HUD & `#power-led`. | `isLoggedIn` is `true` based on normalized `currentTeamTid`; `#power-led` has `session-on`; HUD shows `currentTeam` (falling back to `tid` if blank). | `[ ]` |
| `TC-LOG-16` | Two accounts with identical `teamName` & different `tid` | Team A (`tid: "T001"`, `team: "PIKA"`, email `a@test.com`) & Team B (`tid: "T002"`, `team: "PIKA"`, email `b@test.com`) | 1. Sign in as Team A, unlock hint & solve Puzzle 1.<br>2. Sign out.<br>3. Sign in as Team B (same team name `PIKA`, different `tid`). | Team B starts fresh (`score: 0`, `solved: []`, `hintsUsed: []`); new `sessionId` is generated because `prevTid ("T001") !== resolvedTid ("T002")`; zero cross-team leak. | `[ ]` |
| `TC-LOG-17` | `tid` case/whitespace normalization across storage | Auth returns `tid: " t005 "` | 1. Log in and inspect IndexedDB `session_state` keys (`active_session`, `remembered_team`, `progress:T005`, `notebook:T005`, `hint_used_keys`). | All saved keys & records normalize `tid` to uppercase trimmed `"T005"`. | `[ ]` |
| `TC-LOG-18` | Same `tid` re-login preserves local session state | Logged in as `T001` on Step 3 or Step 2, then signs out or reloads Step 1 | 1. Log back in with credentials resolving to same `T001`. | `isDifferentTeam` is `false`; prior `sessionId` and saved progress/queued solves for `T001` are preserved and merged cleanly. | `[ ]` |
| `TC-LOG-19` | Boot recovery restores session on page refresh | Logged in (`T001`) on Step 2, `startcode`, Step 3, or Step 4 | 1. On Step 4 after EXITT, refresh and wait for boot hydration.<br>2. Separately refresh Step 3 while a tab-switch penalty is active. | Restores `currentTeamTid`, progress, and the correct Step 4 EXIT reveal mode. An active Step 3 penalty returns with its saved remaining time and stays blocking until the countdown completes. | `[ ]` |
| `TC-LOG-20` | Sign-Out overlay & cancel | Logged in (`isLoggedIn === true`) | 1. Tap `#power-button` (short tap).<br>2. Click `STAY` (or press `Escape`). | `SignOutOverlay` displays team name; clicking `STAY` or `Escape` closes overlay and keeps session active (`Stay in battle, trainer!`). | `[ ]` |
| `TC-LOG-21` | Sign-Out waits for cloud sync and preserves offline work | Logged in on Step 3 with an unsolved dirty puzzle and pending outbox work; IndexedDB available | 1. While online, tap `#power-button` -> `LOGOUT` and hold the network available.<br>2. Confirm sync completes.<br>3. Repeat with the network offline or a failed sync. | The `PUZZLE_ABANDONED` event is committed locally before logout proceeds. Online logout waits for pending submissions and registrations to sync, then clears `active_session` and returns to Step 0. Offline/failing sync keeps the dialog open with retry and explicit sign-out-anyway choices; choosing the latter preserves the IndexedDB queue and shows a warning. If IndexedDB is unavailable, the UI warns unsynced data is only in memory. A local puzzle-save failure does not offer sign-out-anyway. | `[ ]` |
| `TC-LOG-22` | Tapping `#power-button` while signed out | Signed out (`Step 0`) | 1. Tap `#power-button`. | Plays toggle sound, shows `Trainer sign-in required` toast, navigates to Step 1 login form. | `[ ]` |
| `TC-LOG-23` | **TID is identity; mission is classification only** | Database credentials resolve to `T001`; another account resolves to `T002`; mission options include Grass and Rock classifications | 1. Sign in as `T001` with Grass, solve two linked puzzles, and let the logout flow finish its sync wait.<br>2. Sign in again with the same credentials as Rock and scan the next linked puzzle.<br>3. Sign in as `T002`. | `T001` retains its score, solves, and unlocked puzzles across the Grass-to-Rock change; the next puzzle in the prerequisite chain remains accessible. Email/security-key authentication resolves identity from `tid`, while `T002` remains isolated. Mission never identifies a user or gates puzzle access. The Online/Offline tag reports connectivity, not whether progress reached the cloud. | `[ ]` |
| `TC-LOG-24` | **No first-time login from public roster data** | Supabase is unavailable; public roster is cached; no verified auth session exists in IndexedDB | 1. Attempt a first-time sign-in using an account from the roster.<br>2. Repeat after a successful online sign-in has cached the session. | First-time authentication fails with an unavailable-server message; roster data cannot authenticate users. A previously verified session can resume offline for the same TID. | `[ ]` |
