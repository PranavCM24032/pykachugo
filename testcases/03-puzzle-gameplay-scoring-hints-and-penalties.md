# 03 — Step 3 Puzzle Gameplay, Scoring Rules, Brock Hints & Officer Jenny Penalties

Covers `Step3Puzzle`, `WrongAnswerGlassFx` (32 attacks), scoring calculation & precedence, Brock hint countdown, Officer Jenny tab-switch malpractice detection, and idle abandon watchdog.

---

## A. Step 3 Terminal & Answer Submission (`Step3Puzzle`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-PUZ-01` | Language-specific puzzle question rendering | Logged in as `PYTHON` vs `CPP`, on Step 3 | 1. Open puzzle in `PYTHON` mode.<br>2. Re-login as `C++` and open same puzzle. | `#langBadge` shows `PYTHON` or `C++` accordingly; `#puzzleQuestion` displays matching language question text. | `[ ]` |
| `TC-PUZ-02` | Live elapsed timer (`#puzzleTimer`) | On Step 3 | 1. Stay on puzzle for 10 seconds.<br>2. Leave Step 3. | Timer increments every second (`00:00`, `00:01`...) while active on Step 3 and resets cleanly when leaving. | `[ ]` |
| `TC-PUZ-03` | Empty answer blocked | On Step 3 | 1. Clear `#puzzleAnswer` or enter spaces only.<br>2. Submit form. | Shows `INPUT REQUIRED` toast; no wrong-attempt penalty or attack VFX triggered. | `[ ]` |
| `TC-PUZ-04` | Wrong answer triggers VFX, glitch & local count | On Step 3, puzzle worth `100` pts | 1. Submit wrong answer `WRONG1`.<br>2. Observe screen & audio. | Toast shows `DECRYPTION FAILED`; screen glitches & input shakes; elemental wrong-answer attack VFX + audio plays; local notebook `wrongAttempts` increments (`0 DB calls`). | `[ ]` |
| `TC-PUZ-05` | Attack VFX per element & special moves | Puzzles mapped to `FIRE`, `WATER`, `PIKACHU`, `GRASS`, `GROUND`, `ROCK`, `GHOST`, `FAIRY`, `STONE_TOMB`, `DRACO_METEOR`, `SOLAR_BEAM`, `ONE_M_VOLT`, etc. | 1. Submit wrong answer on each attack type (or verify via Attack Studio). | Matching attack animation plays (`STONE_TOMB`/`DRACO_METEOR` trigger wobble; others trigger glass impact shake) with correct sprite orientation and sound. | `[ ]` |
| `TC-PUZ-06` | Case & whitespace tolerant answer verification | Puzzle answer `"PIKACHU"` | 1. Submit `"  pikachu  "`. | Standardizes answer string locally, accepts answer, locks submission (`answerLockedRef`), and transitions to Step 4. | `[ ]` |

---

## B. Scoring Precedence Rules

> **Precedence Rule (No Stacking):**
> 1. **Exit Bypass** (`-3x` base points) overrides Repeat Solve & Wrong Attempts.
> 2. **Repeat Solve** (`-1x` base points, deducted immediately upon entering an already-solved puzzle) overrides Wrong Attempts.
> 3. **Normal First Solve** (`basePoints - (wrongAttempts * (basePoints / 20))`, i.e., `-5%` per wrong attempt).

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-PUZ-07` | Clean first-time solve (0 wrong attempts) | Puzzle `points = 100`, 0 wrong attempts | 1. Submit correct answer on first try. | `score` increases by `+100` pts; toast `SIGNAL DECRYPTED! +100 pts`; status `SOLVED`; next puzzles unlocked. | `[ ]` |
| `TC-PUZ-08` | First-time solve with wrong attempts (`-5%` each) | Puzzle `points = 100`, starting score `0` | 1. Submit `3` wrong answers.<br>2. Submit correct answer. | Wrong penalty = `3 * (100 / 20) = 15`; score increases by `+85` pts; toast `SIGNAL DECRYPTED! +85 pts (-15 wrong)`. | `[ ]` |
| `TC-PUZ-09` | **Repeat Solve immediate entry deduction (`-1x`)** | Puzzle `points = 100` already in `solvedIds`, team score `100` | 1. Scan/enter the already-solved puzzle again on Step 2. | Immediately upon opening Step 3: `score` drops by `-100` to `0`, toast shows `REPEAT PUZZLE ENTRY: -100 pts`, and `REPEAT_SOLVE` event is recorded. | `[ ]` |
| `TC-PUZ-10` | **Repeat Solve completion does NOT double-deduct** | Entered already-solved `100`-pt puzzle (`-100` already deducted on entry; `score` is now `0`) | 1. Submit `2` wrong answers, then submit the correct answer. | `alreadyDeductedOnEntry (100)` offsets `repeatPenalty (-100)` -> net `scoreAdjustment = 0`; final score stays `0` (NOT `-200` and wrong penalty ignored); toast `REPEATED SOLVE: -100 pts`. | `[ ]` |
| `TC-PUZ-11` | Restoring active Repeat Solve after page refresh | Entered already-solved `100`-pt puzzle (`-100` deducted), then refreshed page while still on Step 3 | 1. Reload app (`F5`).<br>2. Wait for boot restore into Step 3. | `opts.isRestore = true` avoids re-deducting `-100` on restore; `repeatEntryDeductedRef` is re-armed so solving yields `0` net extra deduction. | `[ ]` |
| `TC-PUZ-12` | **Exit Bypass (`-3x`) on fresh puzzle** | Unsolved `100`-pt puzzle, team score `200`, `2` wrong attempts | 1. Enter configured exit bypass keyword.<br>2. Submit. | Score changes by `-300` (to `-100`); wrong penalty does NOT stack; Step 4 title displays `Signal Bypassed (Exit)` in orange; downstream puzzles unlock. | `[ ]` |
| `TC-PUZ-13` | **Exit Bypass (`-3x`) on already-solved Repeat puzzle** | Already-solved `100`-pt puzzle (`-100` already deducted on entry), score currently `100` | 1. Enter exit bypass keyword.<br>2. Submit. | Total net penalty from pre-entry score (`200`) is `-300` (`scoreAdjustment = -300 + 100 = -200` -> final score `-100`), never `-400`. | `[ ]` |

---

## C. Brock Hint System (`Step3Puzzle`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-PUZ-14` | Hint button visibility | Puzzle with hint vs puzzle without hint | 1. Open puzzle with hint.<br>2. Open puzzle without hint. | `#hintRequestBtn` (lightbulb) appears when `puzzleHasHint` is true and is hidden when no hint exists. | `[ ]` |
| `TC-PUZ-15` | Hint request confirmation timeout (30s) | On Step 3, click `#hintRequestBtn` | 1. Leave `Hint Request` modal idle for `30s` (`HINT_SETTINGS.hintRequestTimeout`) without clicking `PROCEED` or `CANCEL`. | Modal auto-closes and displays toast `Hint request timed out`. | `[ ]` |
| `TC-PUZ-16` | Cancel Hint Request or countdown | Hint Request or Brock Countdown modal open | 1. Click `CANCEL`. | Timer clears cleanly, overlay closes, hint is NOT marked used. | `[ ]` |
| `TC-PUZ-17` | Complete Brock Countdown & reveal hint | Click `PROCEED` on Hint Request modal, stay focused for full duration (`puzzle.hintPenalty` or `60s`) | 1. Wait for ring & countdown to hit `0`. | Ring animates smoothly (`hint-countdown`), reveals `#hintText`, plays `hintReveal`, shows `Hint unlocked!`, records `HINT_USED`, persists by `tid`. | `[ ]` |
| `TC-PUZ-18` | Hint persists by `tid` on re-open / refresh | Hint unlocked on Puzzle 1 for `tid = T001` | 1. Close hint (`CLOSE`), click lightbulb again.<br>2. Refresh page and click lightbulb again. | Hint opens **immediately** with zero countdown; switching to another `tid` (`T002`) still requires countdown. | `[ ]` |
| `TC-PUZ-19` | Focus lost during Brock countdown | Brock countdown running | 1. Switch browser tab or blur window.<br>2. Return to game tab. | Officer Jenny penalty triggers first, hint timer pauses, and upon Jenny completion Brock timer resets (`FOCUS LOST! Tab switch detected! Timer reset.`). | `[ ]` |

---

## D. Officer Jenny Tab-Switch Malpractice Penalty (`PenaltyOverlay`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-PUZ-20` | Trigger penalty on tab switch / blur in Step 3 | Logged in, on Step 3 (no penalty active) | 1. Switch browser tab (`visibilitychange`) or click outside window (`blur > 90ms`).<br>2. Return to tab. | `PenaltyOverlay` blocks screen (`MALPRACTICE DETECTED`), increments `tabSwitchCount`, records `PENALTY_TRIGGERED` for `tid`, starts active-screen-only countdown (default `15s`). | `[ ]` |
| `TC-PUZ-21` | **Countdown pauses when screen inactive** | `PenaltyOverlay` open with `12s` left | 1. Leave tab / minimize browser for `10s`.<br>2. Return to tab. | While away, timer pauses (`Timer paused — stay on this active screen`) and does NOT count down; resumes from remaining time when refocused. | `[ ]` |
| `TC-PUZ-22` | Repeat tab switch during active penalty | `PenaltyOverlay` already visible | 1. Switch tabs/windows again and return. | Increments `tabSwitchCount` again, logs extra `PENALTY_TRIGGERED`, resets ring & countdown back to full duration (`resetCount > 0` banner shown: `Tab switch during penalty!`). | `[ ]` |
| `TC-PUZ-23` | Zero-second penalty configuration | Puzzle has `tabSwitchPenaltySeconds = 0` | 1. Switch tab and return on Step 3. | Increments `tabSwitchCount` and plays penalty sound + DB telemetry without showing blocking countdown overlay. | `[ ]` |
| `TC-PUZ-24` | Idle Notebook Watchdog (`PUZZLE_ABANDONED`) | Open Puzzle A on Step 3 (create wrong/scan activity), go back to Step 2 via sign-out/nav without solving | 1. Wait `>= idleAbandonMs` (60s) on Step 2 while logged in. | Watchdog emits `PUZZLE_ABANDONED` event (`status: ABANDONED`) and cleans up stale notebook entry. | `[ ]` |
| `TC-PUZ-25` | **Persist full solve locally before background bulk sync** | Logged in as `T001`; outbox storage available; network is slow or offline | 1. Submit a correct answer.<br>2. Confirm Step 4 appears without waiting for Supabase.<br>3. Inspect the IndexedDB outbox before reconnecting. | Before Step 4, local progress and the complete solve payload are stored under `T001` and the current epoch, including puzzle, score, solved/unlocked IDs and points. Supabase bulk sync runs in the background; the app does not wait for the network. | `[ ]` |
| `TC-PUZ-26` | **Active tab-switch penalty survives reload** | Logged in on Step 3 with a nonzero tab-switch penalty countdown active | 1. Reload the page before the countdown ends.<br>2. Wait for session hydration. | The penalty overlay remains blocking and resumes with the saved remaining time, reset count and tab-switch total; reload cannot clear the penalty. | `[ ]` |
