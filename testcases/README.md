# Pykachu Go — Test Cases Suite

This folder contains the complete, architecture-aligned functional, security, edge-cache, scoring, and admin test case specifications for **Pykachu Go**, alongside the automated verification runner (`verifyTestcases.ts`) executed by `npm test`.

## Test Suites

| File | Scope | Test IDs |
| :--- | :--- | :--- |
| [01-player-auth-and-security.md](./01-player-auth-and-security.md) | Team auth, block enforcement, admin-only key reset policy, static config & secret isolation | `TC-AUTH-01` .. `TC-AUTH-07` |
| [02-scanner-startcode-and-deeplinks.md](./02-scanner-startcode-and-deeplinks.md) | Deep link parsing, QR code URL extraction, lead/start-code puzzles, DAG unlock & gating | `TC-SCN-01` .. `TC-SCN-06` |
| [03-puzzle-scoring-hints-and-penalties.md](./03-puzzle-scoring-hints-and-penalties.md) | Answer digests, EXITT & repeat scoring rules, negative scores, hints, tab-switch block limits | `TC-GAME-01` .. `TC-GAME-07` |
| [04-offline-outbox-restore-and-edge.md](./04-offline-outbox-restore-and-edge.md) | Pure TS SHA-256 parity, IDB memory fallback, rate limiters, Edge routes (`/api/starter-pack`, `/api/puzzle-pool`, `/api/restore-state`), singleflight & Realtime coalescing | `TC-EDGE-01` .. `TC-EDGE-11` |
| [05-admin-catalog-csv-and-attacks.md](./05-admin-catalog-csv-and-attacks.md) | CSV import/export & formula guard, reveal modes, 36 elemental attacks, SQL schema, RLS contracts & dead code hygiene | `TC-ADM-01` .. `TC-ADM-11` |
| [06-dependency-install.md](./06-dependency-install.md) | Package manifest and lockfile consistency for clean installs | `TC-DEP-01` |

## Running Automated Verification

- **Run all testcases & check compliance count:**
  ```bash
  npm test
  ```
- **Run full type-check + tests + production build:**
  ```bash
  npm run lint && npm test && npm run build
  ```
- **Windows quick launch (`npm install` + `npm run dev`):**
  Run `start.bat` from the repository root.

`verifyTestcases.ts` automatically scans every `TC-*` ID defined across `testcases/*.md`, runs the corresponding automated check against the real codebase, and prints exact **Followed (Passed)** vs **Not Followed (Failed / Missing)** counts.
