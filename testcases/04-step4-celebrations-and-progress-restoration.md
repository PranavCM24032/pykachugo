# 04 — Step 4 Celebrations, Location Reveals & Progress Restoration

Covers `Step4Success`, `Step4Stage3D`, `MiniCelebrationOverlay`, reveal modes (`normal`, `mini_celebration`, `end_celebration`), and revisiting / refreshing / re-logging into the app without losing solved or unlocked progress.

---

## A. Step 4 3D Reveal & Audio (`Step4Success` & `Step4Stage3D`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-S4-01` | Normal puzzle Pokéball 3D reveal | Solve a non-terminal puzzle (`revealMode: 'normal'`) | 1. Submit correct answer on Step 3. | Transitions to Step 4; 3D Pokéball drops (`drop1`, `drop2`), opens (`open`), Pokémon sprite emerges & bounces, catch voice speaks Pokémon name. | `[ ]` |
| `TC-S4-02` | WebGL unavailable fallback reveal | Browser/environment with WebGL disabled or context lost | 1. Solve a puzzle and enter Step 4. | Gracefully falls back to CSS `.pk-ball` / `.pk-platform` animation and fires monotonic visibility-paused beat timeline without errors. | `[ ]` |
| `TC-S4-03` | Pokémon image load failure fallback | Puzzle `pokemonId` points to unreachable/invalid image URL | 1. Enter Step 4. | `onError` cleanly swaps `#caughtPokemonImg` and silhouette to `/assets/img/pikachu.png` without broken image icon. | `[ ]` |
| `TC-S4-04` | Single next destination location card | Solved puzzle has 1 `nextPuzzleId` | 1. Enter Step 4. | `#locationCard` displays `Signal Source` and `nextPuzzles[0].locationClue`; `Scan Next Signal` button is visible. | `[ ]` |
| `TC-S4-05` | Branching multiple next locations | Solved puzzle has `>= 2` `nextPuzzleId` entries | 1. Enter Step 4. | `#locationCard` stays hidden; `#nextLocationList` renders one card per unlocked destination clue (`NEXT LOCATION`). | `[ ]` |
| `TC-S4-06` | `Scan Next Signal` returns to Step 2 | On Step 4 (non-terminal puzzle) | 1. Click `Scan Next Signal`. | Clears `unlockCode` & `urlLockedPuzzle`, returns to Step 2 Scanner ready to scan the unlocked target(s). | `[ ]` |

---

## B. Celebration Modes (`mini_celebration` vs `end_celebration`)

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-S4-07` | **Mini Celebration (`mini_celebration`)** | Puzzle configured with `revealMode: 'mini_celebration'` and `badgeId` | 1. Solve the puzzle. | Plays `MiniCelebrationOverlay` (bottom-corner anar + sky-shot patakha canvas), hides large spinning halos, shows `#completionMessage` (`BADGE UNLOCKED` / `YOU EARNED BADGE #<id>` + badge image), hides `Scan Next Signal` (terminal) or triggers audio cleanly. | `[ ]` |
| `TC-S4-08` | Mini Celebration missing badge fallback | `mini_celebration` puzzle with broken/unloaded `badgeId` image | 1. Solve the puzzle. | `onError` falls back cleanly to `/assets/img/poketropy.png`. | `[ ]` |
| `TC-S4-09` | **End Celebration (`end_celebration`)** | Terminal final puzzle (`revealMode: 'end_celebration'`) | 1. Solve the final puzzle. | Plays synchronized celebration track + `#celebrationCanvas` confetti bursts & star sparkles, shows `LEVEL <N> CHAMPION` trophy card, hides `Scan Next Signal`. | `[ ]` |
| `TC-S4-10` | `prefers-reduced-motion` safety | OS/Browser `prefers-reduced-motion: reduce` enabled | 1. Solve puzzle into Step 4. | Skips heavy confetti/drop animations and immediately completes reveal cleanly with audio/UI intact. | `[ ]` |
| `TC-S4-11` | Cleanup on leaving Step 4 | Celebration audio/confetti running on Step 4 | 1. Sign out or navigate away before celebration finishes. | `clearAll()` cancels RAF loops, resets confetti canvas, stops catch voice & mini-celebration audio immediately. | `[ ]` |

---

## C. Progress Restoration on App Revisit / Re-Login

| ID | Scenario | Preconditions | Steps | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TC-S4-12` | **Revisit app -> Continue to next puzzle works** | Solve Puzzle 1 (`XG01` -> unlocks Puzzle 2 `XG02`), then close & reopen app (or refresh browser) | 1. Reopen app.<br>2. On Step 2, scan/enter Puzzle 2 (`XG02`). | App restores `solvedIds` (`[1]`) and `unlockedIds` (`[1, 2]`); scanning Puzzle 2 opens Puzzle 2 immediately instead of saying it is not solved/unlocked. | `[ ]` |
| `TC-S4-13` | Sign out & log back in preserves progress | Team `T001` solves Puzzle 1 & Puzzle 2, signs out, then logs back in with same email & key | 1. Sign in again as `T001`.<br>2. On Step 2, scan Puzzle 3 (`nextPuzzleId` of Puzzle 2). | `submitAndSyncRegistration` merges local/remote/queued solves & recomputes unlocked graph (`computeLocalUnlocked`); Puzzle 3 opens cleanly. | `[ ]` |
| `TC-S4-14` | Queued offline solves survive app close and catalog TTL expiry | Team solves Puzzle 1 while offline (queued in IndexedDB outbox), closes the app, and the catalog TTL (30 min) expires | 1. Reopen the same app/browser later.<br>2. Scan Puzzle 2.<br>3. Reconnect and allow background sync. | The queued solve survives app close; `getQueuedSolvedPuzzleIdsIdb` restores Puzzle 1 and unlocks Puzzle 2 while catalog data refreshes independently. The outbox later syncs to Supabase. | `[ ]` |
| `TC-S4-15` | Multi-device / remote `team_progress` sync on login | Team `T001` solved Puzzle 1 & 2 on Device A and Admin Dashboard confirms the remote progress | 1. Authenticate with the same email/security key after 3–4 hours.<br>2. Select a different mission classification if available.<br>3. Scan Puzzle 3. | Authentication resolves the same `tid` (`T001`); remote `team_progress` restores score, solved and unlocked IDs. Puzzle 3 opens. Mission classification and catalog-cache expiry do not change identity or progress. | `[ ]` |
| `TC-S4-16` | Epoch bump wipes stale prior-event progress | Team `T001` played Event Epoch 1; Admin executes `Reset Event Data` (Epoch -> 2) | 1. Reopen app or return to Step 2. | Client detects `serverEpoch > localEpoch`, runs `wipeAllLocalGameStorage(serverEpoch)`, resets `score=0`, `solved=[]`, `hintsUsed=[]`, and shows `New game epoch started by admin!`. | `[ ]` |
| `TC-S4-17` | **Cloud progress does not expire with local cache TTL** | `T001` has a confirmed cloud save; puzzle catalog cache expires while the app is closed for 4 hours | 1. Open the app on another device and log in with the same credentials.<br>2. Allow catalog refresh if needed.<br>3. Scan the next unlocked puzzle. | The refreshed catalog loads independently; `team_progress` for `T001` still restores score, solved/unlocked IDs, and access. No 30-minute catalog or 1-hour local submission-cache TTL deletes cloud progress. | `[ ]` |
| `TC-S4-18` | **EXITT scope and platform reveal** | Test normal, mini, start, and end celebration puzzles with EXITT | 1. Enter EXITT on each puzzle type.<br>2. Solve mini/end puzzles with their real answer.<br>3. Watch the normal reveal animation. | EXITT is accepted on normal/start puzzles only; mini/end celebration puzzles reject it without solving or applying the exit penalty. On allowed EXIT reveals, the closed Poké Ball drops under gravity, bounces once, rolls off the platform, then Team Rocket appears standing at the same platform depth and foot baseline as the Pokémon reveal and speaks `Team Rocket caught your <Pokémon>!`. Reduced-motion mode skips the fall. | `[ ]` |
| `TC-S4-19` | **Repeat-solve deduction toast appears on Step 4** | Team has already solved an unlocked puzzle | 1. Re-enter the solved puzzle.<br>2. Confirm no deduction toast appears on Step 3.<br>3. Solve it again and view Step 4. | The repeat penalty is applied once; no repeat-deduction toast appears during puzzle entry or answer submission. Step 4 displays `REPEAT SOLVE: -<points> PTS DEDUCTED` using the existing global toast, not an inline banner. | `[ ]` |
