# 06 — Creator Studio, Attack Studio, Meme Overlay, Offline Sync & PWA

Covers `AdminCreatorPanel` (Teams, Puzzles, Memes, Excel, Connection Map, QR Builder), `AdminAttackLabPanel` (32 attacks), `MemePlayerOverlay`, IndexedDB outbox sync, `OfflineIndicator`, `PWAInstallButton`, and `PortraitLockOverlay`.

---

## A. Catalog Studio (`AdminCreatorPanel`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-EXT-01` | Create, Edit & Delete Team | Admin -> `Event Data` -> `Teams` | 1. Add new team (verify auto-suggested `T00N` TID, email, team name, security key).<br>2. Edit team name/email.<br>3. Delete team with confirmation. | Team persists in catalog, updates summary count, and syncs cleanly to backend. | `[ ]` |
| `TC-EXT-02` | Duplicate / normalized `tid` handling in Teams | Existing team `T001` | 1. Try creating or editing a team with `t001` or whitespace ` T001 `. | `tid` normalizes uppercase trimmed and updates/validates cleanly without creating phantom duplicate IDs. | `[ ]` |
| `TC-EXT-03` | Create, Edit & Delete Puzzle | Admin -> `Event Data` -> `Puzzles` | 1. Create puzzle with level (`1`–`3`), `linkid`, `points`, `pokemonId`, `attackId`, `revealMode` (`normal` / `mini_celebration` / `end_celebration`), `badgeId`, Python/C++ questions, answer, hint & `nextPuzzleId`.<br>2. Save and reload catalog. | All puzzle fields save & reload accurately; terminal `revealMode` & `attackId` propagate to player terminal. | `[ ]` |
| `TC-EXT-04` | Puzzle Graph / Connection Map (`PuzzleConnectionMap`) | Multiple linked puzzles in catalog | 1. Open Connection Map view inside `Puzzles`. | Visually renders prerequisite -> `nextPuzzleId` links, starting puzzles, terminal puzzles, and warns on broken/orphan links if any. | `[ ]` |
| `TC-EXT-05` | Create, Edit & Delete Meme | Admin -> `Event Data` -> `Memes` | 1. Add meme (`M01`, YouTube URL, `starttime`, `endtime`).<br>2. Edit & delete meme. | Saves cleanly and reflects in `Memes` count badge & `?memid=` deep link. | `[ ]` |
| `TC-EXT-06` | Excel Template Download, Import & Export | In `Teams`, `Puzzles`, or `Memes` tab | 1. Download `.xlsx` template.<br>2. Export current catalog to `.xlsx`.<br>3. Import valid sheet vs sheet missing required columns/fields. | Valid Excel imports upsert rows accurately; invalid rows report clear row number & reason (e.g., `Missing team name`) without corrupting existing data. | `[ ]` |
| `TC-EXT-07` | Sync All Catalog to Supabase | Supabase configured, modified local catalog | 1. Click `Sync All to Supabase`. | Pushes teams, puzzles, and memes cleanly and increments `catalogVersion` so clients pick up updates. | `[ ]` |
| `TC-EXT-08` | Catalog Search & Pagination | Many teams/puzzles/memes | 1. Type search query in Creator search box and paginate. | Filters & paginates cleanly; search resets on mode switch (`TEAM` / `PUZZLE` / `MEME` / `QR`). | `[ ]` |

---

## B. QR Builder (`QR` Mode & `QrCodeModal`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-EXT-09` | Single Puzzle / Meme QR Sticker generation | Admin -> `QR Builder` (or QR icon on puzzle/meme row) | 1. Generate QR sticker for puzzle (`/?linkid=...`) and meme (`/?memid=...`).<br>2. Download PNG sticker. | Renders crisp branded QR with Pokémon artwork overlay, location/ID label, and downloads valid PNG file. | `[ ]` |
| `TC-EXT-10` | Custom Bulk QR Excel Import & Batch Sheet | Admin -> `QR Builder` | 1. Download `pykachu_qr_bulk_template.xlsx`.<br>2. Upload custom QR Excel sheet.<br>3. Open Batch Sheet / Print Preview. | Generates custom colored stickers with configurable `pokemonId` and `pokemonSizePercent`, and formats printable batch sheet cleanly. | `[ ]` |

---

## C. Attack Studio (`AdminAttackLabPanel`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-EXT-11` | All 32 Attack VFX Catalog Preview | Admin -> `Attack Studio` | 1. Select each attack from `01 Ember` through `32 Whirlpool Vortex`.<br>2. Click Play / trigger burst. | All 32 attacks render smoothly on the preview stage without runtime/WebGL/Canvas errors, including `Solar Beam`, `Draco Meteor`, `Stone Tomb`, `G-Max Wildfire`, and `Whirlpool Vortex`. | `[ ]` |
| `TC-EXT-12` | Attack Studio Pokémon ID & Sound Controls | In `Attack Studio` | 1. Change Pokémon ID (e.g., `25`, `6`, `94`).<br>2. Toggle sound mute on/off and play attack. | Origin/facing & sprite size adapt to chosen Pokémon artwork; sound respects mute state cleanly. | `[ ]` |

---

## D. Meme Player Overlay (`MemePlayerOverlay`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-EXT-13` | YouTube URL format parsing & segment loop | Valid meme with `youtu.be/...`, `youtube.com/shorts/...`, or `?v=...` + `starttime`/`endtime` | 1. Open meme via deep link or QR scan. | Loads YouTube IFrame player, crops top/bottom chrome, unmutes audio, and loops `[starttime, endtime]`. | `[ ]` |
| `TC-EXT-14` | Meme playback while Offline | Browser network offline (`navigator.onLine === false`) | 1. Scan meme QR or open `/?memid=...`. | Immediately closes overlay and displays `Meme video requires an internet connection.` toast. | `[ ]` |
| `TC-EXT-15` | Invalid meme link / player error | Meme record has malformed URL | 1. Trigger meme playback. | Displays `Invalid meme link` (or `Unable to play meme clip...`) toast and closes overlay safely. | `[ ]` |
| `TC-EXT-16` | Return to Scanner & BGM pause/resume | Player playing BGM enters `MemePlayerOverlay` | 1. Verify BGM pauses while meme is open.<br>2. Click `BACK TO SCANNER`. | BGM pauses during meme playback, destroys YouTube player on close, and resumes BGM cleanly. | `[ ]` |

---

## E. Offline-First Sync, PWA & Viewport Guards

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-EXT-17` | `OfflineIndicator` visibility | Open Player Terminal | 1. Toggle browser DevTools to `Offline`.<br>2. Toggle back to `Online`.<br>3. Simulate IndexedDB being unavailable while logged in. | `Online`/`Offline` pill appears below the red/yellow/green status LEDs and updates immediately with connectivity. No cloud-save success label is shown. If IndexedDB is unavailable, a `Local save unavailable` warning is shown. | `[ ]` |
| `TC-EXT-18` | Play & queue solves completely Offline | Logged in, starter catalog cached, network `Offline` | 1. Scan QR / enter Signal ID.<br>2. Enter Start Key & solve 2 puzzles offline. | Start Key verification, question display, wrong-answer VFX, scoring, and Step 4 reveal all work 100% offline; solves queue in IndexedDB outbox. | `[ ]` |
| `TC-EXT-19` | Recover pending work after abrupt app exit | Pending/failed submissions are already committed to the IndexedDB outbox | 1. Close or refresh the app before sync finishes (do not use the in-app logout flow).<br>2. Accept the optional `beforeunload` confirmation.<br>3. Reopen the same app/browser. | Abrupt close/refresh cannot wait for Supabase; the outbox remains stored locally and is available for retry on the next launch. In-app logout behavior is covered by `TC-LOG-21`. | `[ ]` |
| `TC-EXT-20` | Automatic outbox flush on reconnect | Device has queued offline solves (`TC-EXT-18`/`TC-EXT-19`) | 1. Restore internet connection (`online` event) and wait up to `12s` sync loop.<br>2. Confirm queued results appear in Admin Dashboard before switching devices. | Status pill changes to `Online`; a temporary `Syncing` or `Sync failed` badge reports outstanding sync state. Outbox flushes queued solves/registrations to Supabase automatically and Admin Dashboard reflects updated scores & solved puzzles. | `[ ]` |
| `TC-EXT-21` | `PWAInstallButton` & Offline-Ready Toast | Supported Chromium browser, `beforeinstallprompt` fires | 1. Wait for SW precache.<br>2. Click `PWAInstallButton` when visible. | Shows `App cached for offline play!` toast once SW completes precache; install button triggers native PWA install prompt. | `[ ]` |
| `TC-EXT-22` | `PortraitLockOverlay` on mobile landscape | Mobile/touch viewport rotated to landscape (`height < 500` & `width > height`) | 1. Rotate phone/emulator to landscape on Player Terminal. | Displays portrait lock prompt instructing trainer to rotate device upright; disappears immediately in portrait mode. | `[ ]` |
| `TC-EXT-23` | Toast auto-dismissal (`ToastContainer`) | Trigger any info/success/error toast | 1. Trigger toast and wait `3s`. | Toast animates in with proper severity styling and auto-dismisses after `3000ms`. | `[ ]` |
| `TC-EXT-24` | Type-safety & production build sanity check | Clean repo after code edits | 1. Run `npm run lint` (`tsc --noEmit`).<br>2. Run `npm run build`. | Both complete with exit code `0`, zero TypeScript errors, and valid `dist/` bundle. | `[ ]` |
| `TC-EXT-25` | **Connectivity status and safe device switch** | Logged in; a solve is queued or a previous solve has synced | 1. Solve while online, then simulate pending and failed sync states.<br>2. Switch offline and solve again, then reconnect.<br>3. Confirm progress in Admin Dashboard before switching devices. | Indicator shows `Online` or `Offline` beneath the three status LEDs, with `Syncing` or `Sync failed` only when applicable. Offline progress remains queued in IndexedDB and flushes on reconnect; the connectivity tag alone does not claim cloud persistence. | `[ ]` |
| `TC-EXT-26` | IndexedDB unavailable fallback warning | Logged in with IndexedDB blocked or unavailable | 1. Queue a solve while offline.<br>2. Observe the local-save indicator and attempt logout. | The UI warns that unsynced data is only in memory and may be lost when the page closes. Any later cloud sync still works while the page remains open. | `[ ]` |
