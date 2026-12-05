# 02 — QR Scanner, Manual Entry, Deep Links, Unlock Gating & Start Key

Covers `Step2Scanner`, `CameraGuideOverlay`, `StartCodeStep`, URL deep-link resolution (`?linkid=`, `?memid=`), prerequisite puzzle gating, and `linkid` secrecy in player-facing messages.

---

## A. Camera Scanner & Permissions (`Step2Scanner` & `CameraGuideOverlay`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-SCN-01` | Open QR camera scanner successfully | Logged in, on Step 2, HTTPS context, camera permission granted | 1. Click `ACTIVATE SENSORS`. | Scanner overlay opens (`Scanner Active`), live camera stream plays with animated scan line and targeting reticle. | `[ ]` |
| `TC-SCN-02` | Close active QR scanner cleanly | Camera scanner open on Step 2 | 1. Click top-right red `X` (`Close scanner`). | Camera `MediaStream` tracks stop immediately (hardware camera LED turns off), overlay hides back to Step 2. | `[ ]` |
| `TC-SCN-03` | Scan valid puzzle QR code | Scanner open, valid puzzle QR (raw `linkid` or full URL `https://.../?linkid=...`) | 1. Point camera at QR code. | Detects via `BarcodeDetector` (or `jsQR` fallback), plays `scanFound`, stops camera, and routes to matching puzzle or `startcode`. | `[ ]` |
| `TC-SCN-04` | Camera zoom slider & pinch-to-zoom | Mobile/device camera exposing `caps.zoom` | 1. Drag `#qrZoomSlider` or pinch with two fingers inside scanner overlay. | `#zoomControlContainer` becomes visible; camera zoom updates smoothly within `[min, max]`. | `[ ]` |
| `TC-SCN-05` | Camera permission denied -> Guide modal | Browser camera permission blocked | 1. Click `ACTIVATE SENSORS`. | Opens `CameraGuideOverlay` in `permission` mode with `Android` / `iPhone` tabs and `Reload page` button. | `[ ]` |
| `TC-SCN-06` | In-app browser camera warning | Opened inside Instagram/WhatsApp/Telegram WebView | 1. Click `ACTIVATE SENSORS`. | Opens `CameraGuideOverlay` in `inapp` mode naming the detected app, showing 3-step Chrome/Safari instructions and working `Copy game link` button. | `[ ]` |
| `TC-SCN-07` | Insecure HTTP context camera fallback | Loaded over non-HTTPS non-localhost origin | 1. Click `ACTIVATE SENSORS`. | Shows `Camera needs HTTPS. Use manual code entry.` toast and automatically opens `MANUAL ENTRY` modal. | `[ ]` |
| `TC-SCN-08` | Camera busy or missing device fallback | No camera hardware or camera locked by another app | 1. Click `ACTIVATE SENSORS`. | Shows specific error toast (`No camera found...` or `Camera is busy...`) and automatically opens `MANUAL ENTRY`. | `[ ]` |

---

## B. Manual Override Modal (`Step2Scanner`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-SCN-09` | Open & cancel Manual Entry | On Step 2 | 1. Click `Manual Override`.<br>2. Click `CANCEL` (or click backdrop / press `Escape`). | Modal opens with focus in `#manualSignalId`; cancels cleanly and returns to Step 2 radar screen. | `[ ]` |
| `TC-SCN-10` | Empty manual code validation | Manual Entry modal open | 1. Leave `#manualSignalId` blank (or spaces only).<br>2. Click `DECODE` or press `Enter`. | Plays error sound, shows `Enter a valid code` toast, modal remains open. | `[ ]` |
| `TC-SCN-11` | Manual code length cap (> 50 chars) | Manual Entry modal open | 1. Paste or trigger > 50 characters (if bypassed via DOM) and submit. | Enforces `maxLength={50}` on input; server/handler rejects > 50 with `Max 50 characters` toast. | `[ ]` |
| `TC-SCN-12` | Manual signal case & whitespace normalization | Manual Entry modal open, puzzle link code `XG01` | 1. Type `  xg01  ` in lowercase.<br>2. Click `DECODE`. | Trims and uppercases input to `XG01`, closes modal, and resolves puzzle properly. | `[ ]` |
| `TC-SCN-13` | Invalid / unknown signal code | On Step 2 | 1. Scan or enter nonexistent code `INVALID999`. | Plays error sound, shows `Wrong QR, Don't jump` toast, stays on Step 2. | `[ ]` |

---

## C. Deep Links (`?linkid=`, `?memid=`, `?memeid=`, raw slug)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-SCN-14` | Starting puzzle deep link before login | Signed out, URL `/?linkid=<START_PUZZLE_LINKID>` | 1. Open URL.<br>2. Accept Step 0 Rules -> Sign in on Step 1. | Pending deep link is remembered across Step 0 & Step 1, then opens `StartCodeStep` (`Encryption Detected`) automatically after login. | `[ ]` |
| `TC-SCN-15` | Non-start unlocked puzzle deep link | Logged in (or completes login), URL `/?linkid=<UNLOCKED_NEXT_LINKID>` | 1. Open URL. | Opens Step 3 directly for that unlocked puzzle without stopping at `startcode`. | `[ ]` |
| `TC-SCN-16` | Locked puzzle deep link blocked cleanly | Logged in with prerequisite puzzle unsolved, URL `/?linkid=<LOCKED_LINKID>` | 1. Open URL. | Blocks access, shows prerequisite gate toast without revealing any internal `linkid`, and routes to Step 2 Scanner. | `[ ]` |
| `TC-SCN-17` | Meme deep link (`?memid=M01` or `/?memeid=M01`) | Valid meme ID in catalog, online | 1. Open `/?memid=M01` while signed out, then log in (or open while logged in). | `MemePlayerOverlay` opens automatically and loops the configured YouTube clip (`starttime` to `endtime`). | `[ ]` |

---

## D. Prerequisite Gating & `linkid` Secrecy

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-SCN-18` | Sequential puzzle gating (`Solve previous puzzle first`) | Team has NOT solved Puzzle 1 (`linkid: XG01`); Puzzle 2 (`linkid: XG02`) requires Puzzle 1 | 1. On Step 2, enter/scan Puzzle 2's code `XG02`. | Access is blocked; `QR_BLOCKED` telemetry logged; toast tells player they must solve the prerequisite puzzle first. | `[ ]` |
| `TC-SCN-19` | **Zero `linkid` exposure in player error messages** | On Step 2, scan ANY locked puzzle (e.g., `XG02` blocked by `XG01`, or Puzzle 5 blocked by Puzzle 4) | 1. Trigger blocked QR scan.<br>2. Inspect toast text and DOM. | Error message **NEVER** contains internal `linkid` codes such as `XG01`, `XG02`, etc. (only safe player-facing guidance/location or puzzle hint). | `[ ]` |
| `TC-SCN-20` | Un-gated root puzzle skips Start Key | Catalog has root puzzle with no `startCodeDigest` | 1. Scan/enter that root puzzle's code on Step 2. | Bypasses `StartCodeStep`, preloads attack assets & linked pool in background, and enters Step 3 directly. | `[ ]` |

---

## E. Start Key Verification (`StartCodeStep`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-SCN-21` | Invalid Start Key rejection (0 DB calls) | On `StartCodeStep` for a starting puzzle | 1. Enter wrong key `WRONGCODE`.<br>2. Click `VERIFY`. | Local SHA-256 digest mismatch shows `Incorrect key`, shakes `#unlockCode`, plays error sound; zero network/Supabase writes occur. | `[ ]` |
| `TC-SCN-22` | Valid Start Key unlock & Back button | On `StartCodeStep` | 1. Click back arrow button -> verify returns to Step 2.<br>2. Re-open `startcode`, enter valid start key, click `VERIFY`. | Preloads attack chunk & Pokémon artwork, calls `activatePuzzle`, preloads linked puzzle pool in background, and enters Step 3. | `[ ]` |
