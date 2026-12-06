# Pykachu Go — Complete Test Case Suite

This folder contains the comprehensive manual and QA test case suite covering every player, organizer/admin, catalog, attack VFX, and offline/PWA workflow in **Pykachu Go**.

---

## Test Suite Index

| File | Coverage Area | Test IDs | Total Cases |
| :--- | :--- | :--- | :---: |
| [01-player-login-and-tid-identity.md](./01-player-login-and-tid-identity.md) | Rules Screen, Trainer Login, Credential Validation, TID Identity vs Mission Classification, Secure Offline Resume, HUD & Sign-Out | `TC-LOG-01` – `TC-LOG-24` | 24 |
| [02-qr-scanner-startcode-and-deeplinks.md](./02-qr-scanner-startcode-and-deeplinks.md) | Camera Scanner, Manual Entry, Deep Links (`?linkid=`, `?memid=`), Unlock Gating, Start Key | `TC-SCN-01` – `TC-SCN-22` | 22 |
| [03-puzzle-gameplay-scoring-hints-and-penalties.md](./03-puzzle-gameplay-scoring-hints-and-penalties.md) | Step 3 Terminal, Scoring, Hints, Penalties & Local-First Solve Queueing | `TC-PUZ-01` – `TC-PUZ-25` | 25 |
| [04-step4-celebrations-and-progress-restoration.md](./04-step4-celebrations-and-progress-restoration.md) | Step 4 Reveal, Progress Restoration, TID-Based Multi-Device Resume & Persistence Beyond Cache TTL | `TC-S4-01` – `TC-S4-17` | 17 |
| [05-admin-login-filters-and-dashboard.md](./05-admin-login-filters-and-dashboard.md) | Admin Sign-In, `REG`/`LB`/`L1`/`L2`/`L3` Tabs, All Filters, `tid` Aggregation, CSV Export & Reset | `TC-ADM-01` – `TC-ADM-30` | 30 |
| [06-creator-studio-attack-lab-and-offline-pwa.md](./06-creator-studio-attack-lab-and-offline-pwa.md) | Catalog Studio, Attack Studio, Offline/PWA, Outbox & Cloud-Save Status | `TC-EXT-01` – `TC-EXT-25` | 25 |

**Total Test Cases:** **143**

---

## Quick Verification Commands

Run static typechecking and production build verification from the repository root:

```bash
npm run lint
npm run build
```

---

## Routes & URL Entry Points

| Entry Point | URL / Trigger | Purpose |
| :--- | :--- | :--- |
| Player Pokédex Terminal | `/` | Step 0 Rules -> Step 1 Login -> Step 2 Scanner -> Start Key -> Step 3 Puzzle -> Step 4 Reveal |
| Puzzle Deep Link | `/?linkid=<LINK_CODE>` | Locks/routes directly to the matching puzzle (gates behind Step 1 login if signed out) |
| Meme Deep Link | `/?memid=<MEME_ID>` | Opens the looping YouTube meme overlay after login (or immediately if already logged in) |
| Organizer Admin Console | `/?admin=true` | Opens the Organizer Sign-In gate and Admin Dashboard |

---

## Standard Status Legend

- `[ ]` Not Run
- `[PASS]` Passed as expected
- `[FAIL]` Failed (log console error, screenshot, and reproducing steps)
- `[BLOCKED]` Blocked by external dependency (e.g., missing Supabase RPC/env)
