# 05 — Admin Login, Filters, Telemetry Tabs, Strict `tid` Aggregation & Reset

Covers `AdminDashboard` (`/?admin=true`): Organizer Sign-In, Live Operations tabs (`REG`, `LB`, `L1`, `L2`, `L3`), all search/type/level/security filters, strict `tid` aggregation, CSV export, Auto-sync, Refresh Feed, and Event Reset.

---

## A. Organizer Sign-In & Session Lifecycle (`adminAuthModal`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-ADM-01` | Open Admin Sign-In Gate | Signed out of Admin | 1. Visit `/?admin=true`. | Renders `Organizer Sign In` modal with `Admin Email ID`, `Password`, `Sign In` button, and `Return to Pokédex Terminal` link. | `[ ]` |
| `TC-ADM-02` | Empty email or password validation | On Admin Sign-In modal | 1. Submit with blank email or blank password. | Displays `Enter both Admin Email ID and Password.` in `#adminAuthError`. | `[ ]` |
| `TC-ADM-03` | Invalid email format check | On Admin Sign-In modal | 1. Enter `admin@invalid` and password `secret`.<br>2. Submit. | Displays `Enter a valid email address.` without server auth call. | `[ ]` |
| `TC-ADM-04` | Invalid admin credentials | On Admin Sign-In modal | 1. Enter wrong admin email or wrong password.<br>2. Click `Sign In`. | Displays `Invalid admin email or password.` and keeps `isAdmin === false`. | `[ ]` |
| `TC-ADM-05` | Valid admin sign-in without persistent secrets | Valid organizer email & password | 1. Enter valid credentials and submit.<br>2. Inspect browser storage. | Unlocks console (`REG` tab default); browser storage contains no plaintext admin password or reusable credential session. | `[ ]` |
| `TC-ADM-06` | Admin Sign-Out | Signed in on Admin Console | 1. Click sidebar `Sign out` icon (or mobile header `LogOut`). | Clears `sessionStorage`, wipes in-memory `liveLogs` & `teamProgressRows`, resets poll cursor, returns to Sign-In modal. | `[ ]` |

---

## B. Navigation Tabs & Summary Strip

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-ADM-07` | Switch across all Console tabs | Signed in Admin | 1. Click `Registrations` (`REG`), `Leaderboard` (`LB`), `Level 1` (`L1`), `Level 2` (`L2`), `Level 3` (`L3`), `Teams`/`Puzzles`/`Memes`/`QR Builder` (`CREATE`), `Attack Studio` (`ATTACKS`). | Header breadcrumb updates to active tab, matching data view renders, mobile bottom/top nav stays synced. | `[ ]` |
| `TC-ADM-08` | Summary metrics accuracy | Teams registered, puzzles solved, tab switches > 0 | 1. Inspect the 4-cell Event Summary bar. | `Registered Teams` shows `registeredCount / teams.length`, `Puzzles Solved` shows total `SOLVED` rows, `Teams With Tab Switches` shows count of teams with `tabSwitches > 0`, `Backend Feed` shows `Connected`. | `[ ]` |
| `TC-ADM-09` | **Strict `tid`-only team isolation in Dashboard** | Catalog/logs have Team 1 (`tid: "T001"`, `teamName: "FIRE_SQUAD"`) and Team 2 (`tid: "T002"`, `teamName: "FIRE_SQUAD"`) | 1. Open `REG`, `LB`, and `L1`–`L3` tabs. | `T001` and `T002` appear as **two completely separate rows** with independent scores, solved counts, hints, and missions (never merged by name). | `[ ]` |
| `TC-ADM-10` | Missing teamName with valid `tid` | Log or progress row has `tid: "T099"` and empty/`UNKNOWN` `teamName` | 1. Open Admin Dashboard. | Row is NOT dropped; team appears keyed under `T099` with `T099` fallback display label. | `[ ]` |

---

## C. All Dashboard Filters (`Search`, `Type`, `Level`, `Security Flags`, `Clear`, `Pagination`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-ADM-11` | Search filter by `TID` | Teams `T001`, `T012`, `T105` exist | 1. Type `T012` in `#teamSearch`. | Filters `REG`, `LB`, and `L1`–`L3` immediately to rows matching `T012`. | `[ ]` |
| `TC-ADM-12` | Search filter by Team Name / Alias / Email | Teams with distinct names & emails | 1. Search partial team name, then email substring, then mission-prefixed alias. | Matches case-insensitively across `name`, `teamName`, `aliases`, `email`, and `tid`. | `[ ]` |
| `TC-ADM-13` | Clear search (`X`) button | Non-empty `#teamSearch` | 1. Click `Clear search` (`X`) inside search box. | Empties `#teamSearch` and restores unfiltered rows. | `[ ]` |
| `TC-ADM-14` | Type filter (`#typeFilter`) | Teams in `GRASS`, `FIRE`, `WATER`, `GROUND`, `ROCK`, `GHOST`, `FAIRY`, `PIKACHU` | 1. Select `FIRE` in `#typeFilter`.<br>2. Check `REG`, `LB`, and `L1`. | Only teams/records belonging to `FIRE` sector remain visible; `All Types` resets filter. | `[ ]` |
| `TC-ADM-15` | Level filter (`#levelFilter`) on Leaderboard & Tabs | Teams with activity in `L1`, `L2`, `L3` | 1. Select `LEVEL 2` (`L2`) in `#levelFilter` while on `LB`. | `LB` recalculates `Solved`, `Hints`, `Tab Switches`, `Total Time`, and `Total Pts` strictly from `L2` records and hides non-L2 teams. | `[ ]` |
| `TC-ADM-16` | Security Flag buttons hidden on `REG` tab | Switch to `REG` tab | 1. Inspect filter bar. | Activity flag group (`All`, `Hint Used`, `Tab Switches`, `Exit`, `Repeat`) is hidden on `REG` (relevant only to `LB` and `L1`–`L3`). | `[ ]` |
| `TC-ADM-17` | Filter: `Hint Used` (`#filterHint`) | Mix of teams/records with and without hints on `LB` and `L1` | 1. Open `LB` -> toggle `Hint Used`.<br>2. Open `L1` -> verify rows. | Only teams/puzzle records with `hintUsed === true` are shown; `All` button `aria-pressed` turns `false`. | `[ ]` |
| `TC-ADM-18` | Filter: `Tab Switches` (`#filterMalpractice`) | Mix of clean teams and teams with `tabSwitches > 0` | 1. Toggle `Tab Switches`. | Only teams/records with `tabSwitches > 0` are displayed. | `[ ]` |
| `TC-ADM-19` | Filter: `Exit` (`#filterExit`) | Mix of normal solves and `EXIT` bypass solves | 1. Toggle `Exit`. | Shows only teams/records where `status === 'EXIT'`. | `[ ]` |
| `TC-ADM-20` | Filter: `Repeat` (`#filterRepeat`) | Mix of normal solves and `REPEAT_SOLVE` entries | 1. Toggle `Repeat`. | Shows only teams/records where `status === 'REPEAT_SOLVE'`. | `[ ]` |
| `TC-ADM-21` | **Multi-flag & compound filter combination** | Active records across multiple types/levels/flags | 1. Combine `#teamSearch` + `#typeFilter = GRASS` + `#levelFilter = L1` + `Hint Used` + `Tab Switches` simultaneously.<br>2. Then click `All` (`#filterAll`). | Only records satisfying search, type, level, and active flags match; clicking `All` clears all 4 security flags at once while keeping search/type/level. | `[ ]` |
| `TC-ADM-22` | `Clear Filters` reset button & auto page reset | Any filter active while on page 2 (`tablePage > 1`) | 1. Activate filter -> verify page resets to `1`.<br>2. Click `Clear filters` button. | Resets search, `typeFilter`, `levelFilter`, and all 4 `securityFilter` flags back to defaults and hides `Clear filters` button. | `[ ]` |
| `TC-ADM-23` | Pagination (`> 100` rows) | Dataset with `>= 101` rows in active tab | 1. Scroll to table footer.<br>2. Click `Next` and `Previous`. | Displays `Showing 1–100 of N`, advances to `2 / M`, disables `Previous` on page 1 and `Next` on last page. | `[ ]` |

---

## D. Leaderboard Sorting, `REG` Rows & Level Activity Details

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-ADM-24` | Leaderboard tie-break ordering | Teams tied on `pts`, differing on `totalSolveSeconds`, `solved`, `name`, and `tid` | 1. Open `LB`. | Sorted descending by `pts`, then ascending by `totalSolveSeconds` (when both `solved > 0`), then descending `solved`, then ascending `name`, then ascending numeric `tid`. | `[ ]` |
| `TC-ADM-25` | `REG` tab unassigned & multi-mission rows | Registered team `T001` with `missions: []`, and `T002` with `["L1_FIRE", "L2_GHOST"]` | 1. Open `REG`. | `T001` still renders 1 row with mission `UNASSIGNED`; `T002` renders 2 rows (one per mission) with unique keys; sorted by `name`, `tid`, `mission`. | `[ ]` |
| `TC-ADM-26` | `L1`/`L2`/`L3` deep-link puzzle link & color statuses | Level records with `SOLVED`, `ACTIVE`, `EXIT`, `REPEAT_SOLVE`, `IDLE` | 1. Open `L1`.<br>2. Click `P1` external link icon. | Shows color-coded statuses, `Yes`/`No` hints, `solveSeconds` (`MM:SS`), and opens `/?linkid=<lid>` in a new tab. | `[ ]` |

---

## E. Sync, Export & Destructive Actions

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-ADM-27` | Auto-sync toggle (`Pause` / `Resume`) | On Admin Console | 1. Click `Auto-sync: On`.<br>2. Click `Paused`. | Toggles to `Paused` (`Backend Feed: Paused`) and stops background polling/realtime updates until re-enabled. | `[ ]` |
| `TC-ADM-28` | CSV Export & formula injection protection | At least 1 row in `liveLogs` including a team name starting with `=` or `+` | 1. Click `Export CSV`.<br>2. Open downloaded `.csv` in text editor. | Downloads `pykachu-go-telemetry-YYYY-MM-DD.csv` with all 16 columns; cells starting with `=`, `+`, `-`, `@` are safely single-quote prefixed. | `[ ]` |
| `TC-ADM-29` | Refresh Feed confirmation | On Admin Console | 1. Click `Refresh Feed` -> click `Refresh Now`. | Reloads full snapshot from `row 2`, updates `liveLogs` and `teamProgressRows` cleanly. | `[ ]` |
| `TC-ADM-30` | **2-Step Password-Protected Event Reset** | On Admin Console; current `supabase/schema.sql` deployed | 1. Click `Reset Event Data` -> `Continue`.<br>2. Leave password empty -> verify disabled/error.<br>3. Enter wrong password -> submit.<br>4. Optionally toggle `Also clear custom Creator Studio edits`, enter valid admin password -> `Reset Everything`. | Wrong password shows `Incorrect admin password.` and aborts; valid password clears Supabase & local logs/progress, increments event epoch (`epoch + 1`), and wipes custom catalog only if checked. If the reset RPC is missing, show an actionable schema-update error; do not report success or attempt direct table deletes. | `[ ]` |
