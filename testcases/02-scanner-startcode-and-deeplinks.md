# 02 — QR Scanner, Start Codes & Deep Links

### TC-SCN-01: Universal QR / URL Code Extraction
- **Preconditions:** `extractUniversalScanCode` from `src/utils/puzzleUtils.ts`.
- **Steps:** Pass plain code `' xg01 '`, deep-link query `'https://pykachu.example/?linkid=xg05'`, hash deep link `'https://pykachu.example/#/?memid=m03'`, and path slug `'https://pykachu.example/XG09'`.
- **Expected:** Extracts normalized uppercase `'XG01'`, `'XG05'`, `'M03'`, and `'XG09'` respectively.

### TC-SCN-02: Start-Code & Lead Puzzle Identification
- **Preconditions:** `isStartingPuzzle`, `getLeadPuzzleIds` in `src/utils/puzzleUtils.ts`.
- **Steps:** Evaluate mixed puzzle graph with `requiresStartCode`, non-empty `startCode`, untargeted roots, and downstream nodes.
- **Expected:** Any puzzle with `requiresStartCode` or `startCode`, as well as any untargeted root node, is included in `getLeadPuzzleIds()`; cyclic fallback selects minimum positive ID when all nodes are targeted.

### TC-SCN-03: Start-Code Verification Against Digest & Plaintext
- **Preconditions:** `verifyPuzzleStartCode` and `sha256NormalizedHex`.
- **Steps:** Verify a starting puzzle configured with `startCodeDigest` (normalized SHA-256) and a legacy puzzle configured with plaintext `startCode`, plus empty/wrong inputs and non-starting puzzles.
- **Expected:** Case/whitespace-insensitive matches succeed against both digest and plaintext; empty, wrong, or non-starting puzzles return `false`.

### TC-SCN-04: Downstream DAG Unlocking & Sequence Gating
- **Preconditions:** `computeLocalUnlocked`, `isPuzzleAllowed`, and `getNextPuzzles`.
- **Steps:** Given root P1 (`nextPuzzleId: [2, 3]`) and leaf P4 (`nextPuzzleId: []` targeted from P2), compute allowed puzzles before and after solving P1.
- **Expected:** Before solving P1, P1 is allowed and P2/P3 are locked; after solving P1, `[1, 2, 3]` are unlocked and `getNextPuzzles` resolves `[P2, P3]`.

### TC-SCN-05: Context-Aware Lock Gate Messages
- **Preconditions:** `puzzleGateMessage` in `src/utils/puzzleUtils.ts`.
- **Steps:** Request gate messages for invalid (`null`) puzzle, locked child puzzle with no active puzzle, out-of-sequence child puzzle when another puzzle is active, and root puzzle.
- **Expected:** Returns clear status messages (`Invalid Signal`, `Locked! Solve P<id> first.`, `Out of sequence`, or `Scan the starting QR first.`).

### TC-SCN-06: Deep Link Parsing & Language Question Fallback
- **Preconditions:** `getDeepLinkCodeFromLocation` and `getPuzzleQuestion` in `src/utils/puzzleUtils.ts`.
- **Steps:** Simulate `window.location` with `?linkid=xg11`, `?memid=m02`, and path `/xg99` (while ignoring `/admin`); request question text for `PYTHON` and `CPP` with missing secondary snippet.
- **Expected:** Correctly separates `linkId`, `memeId`, and `rawSlug` (ignoring `ADMIN`); `getPuzzleQuestion` falls back to the available language snippet when one is empty.
