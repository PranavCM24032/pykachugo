# Pykachu Go — Complete System Architecture, Workflows, Scoring Logic & Database Schema

> **Pykachu Go** is a Pokédex-styled interactive Python & C++ coding puzzle hunt built with **React 19 + TypeScript + Tailwind CSS v4 + Three.js**, an **IndexedDB Offline-First Outbox Engine**, **Vercel Edge Caching Routes**, and **Supabase PostgreSQL (`SECURITY DEFINER` RPCs + RLS)**.

---

## 1. High-Level Three-Tier Architecture

```mermaid
flowchart TB
    subgraph T1["Tier 1 — Presentation & Hardware UI (Browser / Mobile PWA)"]
        APP["src/App.tsx<br/>Core State Machine & Watchdogs"]
        STEPS["steps/*<br/>Step0Rules → Step1Login → StartCodeStep<br/>Step2Scanner → Step3Puzzle → Step4Success + Step4Stage3D"]
        OVERLAYS["overlays/*<br/>PenaltyOverlay (Officer Jenny) • MiniCelebration • MapOverlay<br/>MapDustTransfer • MemePlayerOverlay • CameraGuide • SignOut • PortraitLock"]
        ADMIN["admin/* (/admin)<br/>AdminDashboard • AdminCreatorPanel • AdminTeamControlsPanel<br/>AdminMapPanel • AdminAccountsPanel • QrCodeModal"]
        ATTACKS["attacks/* (Lazy WebGL/2D)<br/>32 Elemental Attack Shaders & Animations"]
        APP --> STEPS & OVERLAYS & ADMIN
        STEPS --> ATTACKS
    end

    subgraph T2["Tier 2 — Resilience, Local-First Persistence & Sync Engine"]
        CFG["configService.ts + data/config.json<br/>Static Sync, Cache & Gameplay Timers"]
        IDB["localCacheDb.ts<br/>IndexedDB (v3): puzzles, memes, registrations,<br/>submissions outbox, teamProgress, activeSession"]
        PRE["assetPreloader.ts<br/>On-Demand Active + Next 1-3 Image Preloader<br/>(MAX_DECODED_REMOTE_IMAGES = 12)"]
        AUDIO["audio.ts<br/>Web Audio Synth + BGM + Mystery Sting + Voice"]
        NET["core/networkResilience.ts<br/>3-Lane PriorityRequestScheduler • EWMA NetworkMonitor<br/>AdaptiveCircuitBreaker • SingleflightCoalescer • SlidingRateLimiter"]
        OUTBOX["core/outboxSyncEngine.ts<br/>Coalesced Batch Drain + Exponential Backoff"]
        EDGE_CLI["core/edgeCatalogClient.ts<br/>ETag 304 Client Cache + Rapid Failover"]
        BACKEND["gameBackend.ts<br/>Unified Facade + Authoritative Progress Subscribers"]

        BACKEND --> CFG & IDB & NET & OUTBOX & EDGE_CLI
        APP --> BACKEND & PRE & AUDIO
    end

    subgraph T3["Tier 3 — Vercel Edge Cache & Supabase PostgreSQL"]
        EDGE_SP["/api/starter-pack (Edge)<br/>LRU 4MB Cache + ETag • 120s TTL"]
        EDGE_PP["/api/puzzle-pool (Edge)<br/>LRU 8MB Cache + ETag • 300s TTL"]
        EDGE_RS["/api/restore-state (Edge)<br/>In-Flight Dedup • No-Store Session Resume"]
        RPC["Supabase PostgREST RPCs<br/>SECURITY DEFINER Functions"]
        RT["Supabase Realtime<br/>Broadcast & DB Changes"]
        PG[("Supabase PostgreSQL<br/>pgcrypto • RLS • UNLOGGED Rate Limiters")]

        EDGE_CLI --> EDGE_SP & EDGE_PP & EDGE_RS
        EDGE_SP & EDGE_PP & EDGE_RS --> RPC
        BACKEND -->|CRITICAL / Direct Fallback| RPC
        ADMIN <-->|Coalesced 4.5s+ Delta Sync| RT
        ADMIN --> RPC
        RPC --> PG
    end
```

### Text Topology Summary

```text
+-------------------------------------------------------------------------+
| TIER 1: Mobile PWA UI (React 19 + Three.js + Tailwind v4)               |
|  - CRT Pokédex Shell (Steps 0..4, Camera QR Scanner, 3D Capture Stage)  |
|  - Admin Command Console (/admin): Live Telemetry, Rankings, Studio     |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
| TIER 2: Local-First Client Engine (IndexedDB + Priority Scheduler)      |
|  - All player actions commit to IndexedDB immediately (0ms UI feedback) |
|  - 3-Lane Priority Scheduler: CRITICAL > HIGH > BACKGROUND              |
|  - Coalesced Outbox Sync Engine drains to PostgreSQL in batches         |
|  - Authoritative Progress Listener reconciles server-computed scores    |
+------------------+-----------------------------------+------------------+
                   | (Static/Graph Reads)              | (Writes / Auth)
                   v                                   v
+------------------------------------+  +---------------------------------+
| TIER 3A: Vercel Edge Cache         |  | TIER 3B: Supabase PostgreSQL    |
|  - /api/starter-pack (ETag + LRU)  |  |  - SECURITY DEFINER RPCs        |
|  - /api/puzzle-pool  (ETag + LRU)  |  |  - pgcrypto (bcrypt + SHA-256)  |
|  - /api/restore-state (No-Store)   |  |  - Strict RLS + Batch Dedupe    |
+------------------------------------+  +---------------------------------+
```

---

## 2. Player End-to-End Gameplay State Machine

```mermaid
stateDiagram-v2
    [*] --> Step0_Rules : Boot (hydrate IDB session + check deep link ?linkid / ?memid)
    Step0_Rules --> Step1_Login : User starts mission

    Step1_Login --> Step2_Scanner : authenticate_team() + sync_registration_record()<br/>Cache Starter Pack (Edge/RPC)
    Step1_Login --> StartCodeStep : Returning with Start-Puzzle Deep Link
    Step1_Login --> Step3_Puzzle : Reconnecting mid-terminal (restore + Officer Jenny Penalty)

    Step2_Scanner --> StartCodeStep : Scan QR / Enter Start Code Puzzle (requiresStartCode = true)
    Step2_Scanner --> MemeOverlay : Scan Meme QR (?memid= / Mxx)
    Step2_Scanner --> Step3_Puzzle : Scan Unlocked Normal/Terminal Puzzle
    note right of Step2_Scanner : If puzzle already solved,<br/>triggers REPEAT_ENTRY (-1x anchor)

    StartCodeStep --> Step3_Puzzle : verify_team_start_code()<br/>Load linked DAG via /api/puzzle-pool<br/>Auto-redirect if wrong track unless admin allowed

    Step3_Puzzle --> Step3_Puzzle : Wrong Answer → Attack Animation + Local Notebook Bump
    Step3_Puzzle --> PenaltyLock : Tab Switch / Window Blur → Increment Tab Switches + Timer
    PenaltyLock --> Step3_Puzzle : Countdown completes (Blocked if >= level/overall limit)
    Step3_Puzzle --> HintLock : Request Brock Hint → Cooldown Countdown → Reveal Hint
    HintLock --> Step3_Puzzle : Hint unlocked & logged (HINT_USED)
    Step3_Puzzle --> Step2_Scanner : Power/Exit to Scanner (if unsolved & dirty > idleAbandonMs → ABANDONED)

    Step3_Puzzle --> Step4_Reveal : Correct Answer OR "EXITT" Bypass
    Step4_Reveal --> Step2_Scanner : Continue Signal Hunt (unlocks nextPuzzleId[])
```

---

## 3. Authentication, Catalog & Outbox Sequence Flow

```mermaid
sequenceDiagram
    actor Player
    participant UI as App.tsx + Steps
    participant IDB as IndexedDB (localCacheDb)
    participant Edge as Vercel Edge (/api/*)
    participant DB as Supabase RPCs (PostgreSQL)

    rect rgb(20, 35, 65)
        Note over Player,DB: 1. Login & Registration Sync (epoch-aware)
        Player->>UI: Submit Email + Security Key + Language + Mission
        UI->>DB: authenticate_team(email, key, session_id)
        DB-->>UI: { authorized, tid, team, sessionId, sessionToken }
        UI->>IDB: Persist teamSession + starter pack + teamProgress
        UI->>DB: sync_registration_record(regId, tid, sessionToken, ...)
        DB-->>UI: { ok, epoch, teamState }
        UI->>Edge: GET /api/starter-pack?epoch=E&v=V (If-None-Match ETag)
        Edge-->>UI: Starter puzzles (answerDigest & startCodeDigest only, 0 plaintext answers)
    end

    rect rgb(25, 50, 45)
        Note over Player,DB: 2. Track Pool Unlock (Zero Spoiler Leak)
        Player->>UI: Enter Start Code on Root Puzzle
        UI->>DB: verify_team_start_code(tid, rootId, startCode, sessionToken)
        DB-->>UI: { ok: true, starterRootId, unlocked[] }
        UI->>Edge: POST /api/puzzle-pool?rootId=R&epoch=E { startCode }
        Edge-->>UI: Connected DAG puzzles reachable from rootId
        UI->>IDB: Cache track puzzles + preload focus PNGs only
    end

    rect rgb(55, 35, 30)
        Note over Player,DB: 3. Answer Submission, Offline Outbox & Authoritative Reconciliation
        Player->>UI: Submit Answer (or EXITT)
        UI->>UI: Local SHA-256 check vs answerDigest + Precedence Math
        UI->>IDB: Enqueue submission record (status: pending, submissionId)
        UI-->>Player: Instant Step 4 3D Pokéball Reveal (0ms block)
        UI->>DB: sync_submission_batch([batch], sessionId, sessionToken)
        DB-->>UI: { ok, score, solved, unlocked, totalSolveSeconds }
        UI->>IDB: Mark synced + check hasPendingPointMutationsIdb()
        alt No remaining pending point mutations in queue
            UI->>IDB: Store authoritative server team_progress
            UI-->>UI: Notify subscribeAuthoritativeProgress() -> Sync UI score
        end
    end
```

---

## 4. Exact Scoring & Penalty Rules Engine

All point math enforces **strict non-stacking precedence** identically on both the client (`src/App.tsx`, `src/services/gameBackend.ts`) and PostgreSQL (`sync_submission_batch` in `supabase/schema.sql`).

### Precedence & Formulas

| Scenario | Trigger | Precedence Rule | Net Point Change (`points`) | Total Score Update |
| :--- | :--- | :--- | :--- | :--- |
| **1. Exit Bypass** | Answer input = `EXITT` (case-insensitive) | **Highest** (overrides Repeat & Wrong) | `-3 × points` | Subtract `3 × points` (adjusts `+alreadyDeductedOnEntry` if entered as repeat) |
| **2. Repeat Solve** | Re-entering an already solved puzzle (`puzzleId ∈ solved`) | **Middle** (overrides Wrong attempts) | `-1 × points` | Deducted once on `REPEAT_ENTRY` (`_rep_` anchor); reuses anchor on submit so net = `-1 × points` (never `-2x` on reload or resubmit) |
| **3. Normal First Solve** | Correct `answerDigest` on unsolved puzzle | **Base** (applies wrong-attempt penalty) | `+points - min(cap, wrongAttempts × round(points / 20, 2))` | `cap = round(points × maxWrongPenaltyPercent / 100, 2)` (`5%` per wrong attempt) |
| **4. Unsolved / Telemetry** | `WRONG_ATTEMPT` local bump, `HINT_USED`, `TAB_SWITCH`, `PUZZLE_ABANDONED` | No point deduction (unless `SOLVED`) | `0` (`puzzle_logs` records wrong count / hint / tab switches) | `team_progress.score` remains untouched |

### Repeat-Solve Reload & Exit Protection (Anchor System)

```mermaid
flowchart LR
    Enter["Enter Solved Puzzle P<br/>Score = S"] -->|Generate anchorId<br/>L1_TID_P_rep_TS| Deduct["Client & Server deduct -1x<br/>anchorId persisted in localStorage + gameplay_state"]
    Deduct --> Reload{"Page Reloaded?"}
    Reload -->|Yes| Restore["Restore activeRepeatAnchor<br/>from SavedGameState / server<br/>(isRestore = true -> NO 2nd -1x charge)"]
    Reload -->|No| Submit
    Restore --> Submit["Submit Answer on Puzzle P"]
    Submit -->|Normal Answer| Reuse1["Reuse anchorId<br/>Client adjustment: +1x - 1x = 0<br/>Server: -v_total_lost + v_existing_lost = 0<br/>Final Score = S - 1x"]
    Submit -->|EXITT Typed| Reuse3["Reuse anchorId<br/>Client adjustment: +1x - 3x = -2x<br/>Server: -3x + 1x = -2x<br/>Final Score = S - 3x"]
```

### Negative Score & Authority Integrity
- Both client (`/api/restore-state.ts` `sanitizeSignedNumber`, `gameBackend.ts`, `App.tsx`) and Admin (`AdminDashboard.tsx` `baseLbRows`) support **negative scores** without clamping `Math.max(0, score)`.
- On login, boot restore, and post-batch sync, client **never** uses `Math.max(localScore, serverScore)`. Instead, `hasPendingPointMutationsIdb(tid, epoch)` gates reconciliation:
  - **Queue has pending point writes**: preserve local optimistic score until outbox flushes.
  - **Queue empty**: accept `team_progress.score` from PostgreSQL as 100% authoritative.

---

## 5. Peak-Load RAM, Bandwidth & Concurrency Design (300+ Teams)

```mermaid
flowchart LR
    subgraph Device["Player Browser (Phone RAM Budget)"]
        A1["On-Demand Preloading<br/>MAX_DECODED_REMOTE_IMAGES = 12<br/>Only active + next 1-3 puzzles"]
        A2["Bounded IDB / Session Caches<br/>MAX_SESSION_READ_CACHE = 24<br/>Synced retention = 15 min / 20 rows"]
        A3["3D WebGL Hygiene<br/>Offscreen dispose(), loseContext(),<br/>hidden-tab RAF pause & low-spec throttle"]
    end

    subgraph Network["Network & Edge Isolation"]
        N1["3-Lane Priority Scheduler<br/>CRITICAL > HIGH > BACKGROUND<br/>Conservative slow-network concurrency"]
        N2["Vercel Edge + ETag 304<br/>starter-pack (4MB) & puzzle-pool (8MB)<br/>Zero Supabase catalog load on spike"]
        N3["Jittered Coalesced Flush<br/>1.8s–2.8s + random jitter<br/>Circuit Breaker backoff"]
    end

    subgraph Database["Supabase PostgreSQL & Admin Console"]
        D1["UNLOGGED rate_limit_windows<br/>Zero WAL writes on auth/rpc limits"]
        D2["Trimmed Indexes & Session GC<br/>2% probabilistic expired session prune<br/>Dropped duplicate prefix indexes"]
        D3["Admin Live Console<br/>4.5s Realtime coalesce • 10k log ring<br/>(keeps REGISTRATION) • skip idle tab work"]
    end

    Device --> Network --> Database
```

### Key Peak-Safety Parameters (`data/config.json` & Code Constants)
- **Outbox Sync**: `batchSize = 25`, `syncIntervalMs = 12000`, `maxRetries = 6`, `baseBackoffMs = 2500`.
- **Cache Hygiene**: `catalogTtlMs = 1800000` (30m), `metaCheckMinIntervalMs = 20000`, `syncedSubmissionRetentionMs = 900000` (15m), `maxCachedSyncedSubmissions = 20`.
- **Gameplay Watchdogs**: `idleAbandonMs = 60000`, `idleWatchdogMs = 20000`, `defaultHintPenaltySec = 60`, `maxWrongPenaltyPercent = 100`.
- **Security Strip**: Plaintext answers/teams/docs stay outside `public/` (in `docs/` and PostgreSQL); catalog RPCs transmit only normalized **SHA-256 digests** (`answerDigest`, `startCodeDigest`), never raw answers.

---

## 6. Admin Command Console (`/admin`) Workflow

```mermaid
flowchart TD
    Auth["Admin Login (verify_admin_login + create_admin_session)"] --> Load["admin_get_catalog + initial admin_fetch_logs (1000 progress / 10000 log cap)"]
    Load --> Loop["Supabase Realtime (4500ms coalesced) + Visibility-Aware Differential Poll"]
    Loop --> Merge["Build TID-keyed teamMap + preserve all REGISTRATION rows"]
    Merge --> Tabs

    subgraph Tabs["Command Tabs"]
        T_REG["Registrations<br/>Team identity, TID, mission, language, timestamp"]
        T_LB["Leaderboard<br/>Uses authoritative team_progress.score on ALL filter<br/>Sort: pts DESC -> solveSeconds ASC -> solved DESC"]
        T_LVL["L1 / L2 / L3 Activity<br/>Puzzle status, wrong attempts, tab switches, hints, duration"]
        T_CAT["Catalog Studio & QR Modal<br/>Puzzles, Memes, Teams CSV/XLSX/JSON + Branded QR PNGs"]
        T_PEN["Penalties & Security<br/>Overall/Level tab-switch auto-block limits + manual block/unblock"]
        T_ACC["Admin Accounts & Attack Studio<br/>Manage admins + test all 32 elemental WebGL/2D attacks"]
    end
```

---

## 7. Complete Supabase PostgreSQL Schema & RPC Reference

### Entity-Relationship Diagram

```mermaid
erDiagram
    GAME_META ||--o{ TEAM_PROGRESS : "scopes epoch"
    GAME_META ||--o{ PUZZLE_LOGS : "scopes epoch"
    TEAMS ||--o{ TEAM_SESSIONS : "has active"
    TEAMS ||--o{ TEAM_REGISTRATIONS : "registers per epoch"
    TEAMS ||--o| TEAM_PROGRESS : "tracks live state"
    TEAMS ||--o{ PUZZLE_LOGS : "emits events"
    PUZZLES ||--o{ PUZZLE_LOGS : "logged against"

    GAME_META {
        int id PK "CHECK id=1"
        int epoch "Game round epoch"
        int catalog_version "Cache bust version"
        int tab_switch_limit "Legacy overall limit"
        jsonb tab_switch_limits "mode, overall, l1, l2, l3"
    }

    TEAMS {
        text tid PK "Normalized Team ID"
        text team "Display team name"
        text email "Synthetic @pykachu.go login ID"
        text[] emails "Normalized login aliases (GIN)"
        text security_key_hash "Salted bcrypt digest (pgcrypto)"
        text[] team_members "Roster member names"
        boolean is_blocked "Tab-switch / admin block flag"
    }

    TEAM_SESSIONS {
        text tid PK,FK
        text session_id PK
        text token_digest "SHA-256 of opaque bearer token"
        timestamptz expires_at "12h TTL (GC pruned)"
    }

    TEAM_REGISTRATIONS {
        text registration_id PK
        text tid FK "UNIQUE(tid, epoch)"
        int epoch
        text mission
        text language "PYTHON | C++"
    }

    TEAM_PROGRESS {
        text tid PK
        numeric score "Signed NUMERIC(10,2) authoritative score"
        int[] solved "Solved puzzle IDs"
        int[] unlocked "Unlocked puzzle IDs"
        int[] hints_used "Hint-unlocked puzzle IDs"
        int current_puzzle
        int tab_switches
        int total_solve_seconds
        bigint state_version "Optimistic monotonic lock"
        text current_step
        int starter_root_id
        text starter_key_digest
        jsonb gameplay_state "notebook, penalty, activeRepeatAnchor"
        int epoch
    }

    PUZZLES {
        int id PK
        text linkid UK "QR / Manual signal slug"
        text question_python
        text question_cpp
        text answer "Protected by RLS (never exposed to players)"
        text answer_digest "Trigger-computed SHA-256"
        int[] next_puzzle_id "DAG edges (GIN indexed)"
        text start_code
        text start_code_digest "Trigger-computed SHA-256"
        boolean requires_start_code
        int level "1 | 2 | 3"
        int points
        int attack_id "1..32 elemental effect"
        text reveal_mode "start | normal | mini_celebration | end_celebration"
    }

    PUZZLE_LOGS {
        text id PK "Anchor ID (e.g. L1_TID_P5 or _rep_TS)"
        text submission_id UK "Idempotency key"
        text action "REGISTRATION | SUMMARY"
        text tid
        int puzzle_id
        text status "REGISTERED | ACTIVE | SOLVED | REPEAT_SOLVE | EXIT | ABANDONED"
        numeric points_earned
        numeric points_lost
        numeric points
        numeric total_score
        int epoch
    }

    ADMINS {
        text email PK
        text password_hash "bcrypt via pgcrypto"
    }

    ADMIN_SESSIONS {
        text token_digest PK
        text admin_email
        timestamptz expires_at
    }

    MEMES {
        text memeid PK
        text ytlink
        int starttime
        int endtime
    }

    RATE_LIMIT_WINDOWS {
        text bucket_key PK "UNLOGGED table"
        timestamptz[] hit_times
    }
```

### Core `SECURITY DEFINER` RPC Catalog (`supabase/schema.sql`)

| Domain | Function Name | Purpose & Guarantees |
| :--- | :--- | :--- |
| **Team Auth** | `authenticate_team` | Case-insensitive lookup (`idx_teams_email_lower` / GIN), bcrypt check (`pgcrypto`), per-TID sliding rate limit, opaque 32-byte `sessionToken` stored hashed in `team_sessions`, probabilistic expired-session pruning. |
| **Team Auth** | `sync_registration_record` | Idempotently inserts/updates `team_registrations(tid, epoch)`, initializes epoch-matched `team_progress` with starter roots, emits `REGISTRATION` log row, returns initial state. |
| **Catalog** | `get_starter_puzzle_pack` | Returns only entry/start-code puzzles + `memes` with SHA-256 digests (`answerDigest`, `startCodeDigest`) for `/api/starter-pack`. |
| **Catalog** | `verify_team_start_code` & `get_linked_puzzle_pool` | Validates root start key via `crypt`/digest lock, records `starter_root_id`, recursively traverses `next_puzzle_id` graph to return only the team's unlocked track. |
| **Scoring** | `sync_submission_batch` | Session-validated, `submission_id`-idempotent, row-locked (`FOR UPDATE` on `team_progress`) atomic batch processor. Computes authoritative signed score, caps wrong attempts, enforces Repeat/Exit anchor deltas, unlocks downstream `next_puzzle_id[]`, and returns updated `team_progress`. |
| **State Sync** | `save_team_gameplay_state` & `restore_team_gameplay_state` | Versioned (`state_version`), epoch-safe snapshot persistence of notebook, Officer Jenny cooldowns, and `activeRepeatAnchor`. |
| **Anti-Cheat** | `check_team_block_status` & `report_team_tab_switch_block` | Server-verified enforcement of overall or per-level tab-switch limits. |
| **Admin** | `verify_admin_login`, `create_admin_session`, `admin_get_catalog`, `admin_fetch_logs` | Bcrypt-backed admin session auth; differential `admin_fetch_logs` capped at `1,000` progress rows & `10,000` snapshot log rows (`ORDER BY last_active DESC` window). |
| **Admin Ops** | `admin_upsert_*`, `admin_delete_*`, `admin_reset_all_data`, `admin_prune_stale_data` | Catalog mutations automatically increment `game_meta.catalog_version` (`_admin_bump_catalog_ver`) to invalidate edge caches cleanly. |

---

## 8. Key Repository Map

- `src/App.tsx`: Master gameplay orchestrator, boot restore, deep-link routing, penalty/hint timers, answer & repeat scoring engine.
- `src/services/gameBackend.ts`: Backend API facade, Supabase client bindings, `sync_submission_batch` dispatcher, realtime coalescer, and authoritative score reconciliation.
- `src/services/localCacheDb.ts`: IndexedDB (`pykachu_go_cache` v3) offline store, outbox claims, pending point mutation detector (`hasPendingPointMutationsIdb`), and bounded read cache.
- `src/services/core/`: `networkResilience.ts`, `outboxSyncEngine.ts`, `edgeCatalogClient.ts`.
- `src/services/assetPreloader.ts` & `src/services/audio.ts`: Memory-bounded image preloader & Web Audio synthesizer/SFX engine.
- `src/components/steps/` & `src/components/overlays/`: Pokédex steps `0..4`, camera QR scanner, WebGL 3D Pokéball reveal, Officer Jenny & Brock overlays.
- `src/components/admin/`: Live Command Console, Catalog Studio, Branded QR Sticker renderer, Penalty Panel, Accounts Panel, Attack Lab.
- `api/`: Vercel Edge endpoints (`starter-pack.ts`, `puzzle-pool.ts`, `restore-state.ts`).
- `supabase/`: Authoritative PostgreSQL DDL, indexes, triggers, RLS policies, and RPCs (`schema.sql`, `seed.sql`, `restartgameplay.sql`).
- `docs/`: Offline organizer reference material (`docs/event/`, `docs/samples/`), kept outside `public/` so answers and keys are never bundled or exposed publicly.
