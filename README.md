# Pykachu Go

A Pokédex-styled interactive Python & C++ coding puzzle hunt built with **React 19**, **TypeScript**, **Tailwind CSS v4**, and **Vite**, structured cleanly in a **Three-Tier Architecture** with **Local Configuration**, **IndexedDB Local-First Persistence**, **Controlled Bulk Synchronization**, and **Supabase PostgreSQL**.

---

## Architecture Overview

1. **Local Static Configuration (`/data/config.json` + `/src/services/configService.ts`)**
   - Public Supabase URL/publishable key, languages, mission sectors, mission groups, cache TTL/version, sync batching policies, and gameplay timers are loaded synchronously from local configuration at boot without private secrets.
2. **Tier 1 — Presentation Layer (`src/App.tsx`, `src/components/{steps,admin,overlays,ui}/*`, `src/attacks/*`)**
   - `steps/`: Core player flow (`Step0Rules`, `Step1Login`, `StartCodeStep`, `Step2Scanner`, `Step3Puzzle`, `Step4Success`, `Step4Stage3D`).
   - `admin/`: Admin Command Node (`/admin`) with live presence, creator studio, accounts, QR generator, and attack lab.
   - `overlays/` & `ui/`: Modals, penalty lockouts, celebrations, CRT chrome, and shared primitives.
   - `attacks/`: Lazy-loaded 2D/3D WebGL elemental wrong-answer effects.
3. **Tier 2 — Application, Utilities & Cache Layer (`src/services/*`, `src/utils/*`, `src/hooks/*`)**
   - Persistent IndexedDB cache (`localCacheDb.ts`) for teams, puzzles, memes, registration drafts/status, team progress, and ordered submission outbox.
   - Pure puzzle/graph/deep-link helpers (`utils/puzzleUtils.ts`), reveal mode logic (`utils/revealMode.ts`), and network/outbox engines (`services/core/*`, `services/gameBackend.ts`).
4. **Tier 3 — Database & API Layer (`/supabase/schema.sql`, `/supabase/seed.sql`)**
   - Normalized PostgreSQL schema with unique `submission_id` deduplication, targeted indexes, salted hashed credentials via `pgcrypto`, Row Level Security (RLS), and `SECURITY DEFINER` RPCs. Teams sign in with non-deliverable `@pykachu.go` IDs. Admins can reset team security keys in the Admin Panel.

---

## Setup & Commands

1. **Database Setup**: Run `/supabase/schema.sql`, then `/supabase/seed.sql`, in your Supabase SQL Editor. Admin passwords are verified against salted bcrypt hashes. The schema also removes the weak default team key for new records; manually rotate any existing team key that is still `123`. Create or reset an admin privately in the SQL Editor with a unique password:
   ```sql
   INSERT INTO public.admins (email, password, password_hash, updated_at)
   VALUES (
     LOWER(TRIM('admin@example.com')),
     '[HASHED]',
     crypt('REPLACE_WITH_A_UNIQUE_PASSWORD', gen_salt('bf', 10)),
     NOW()
   )
   ON CONFLICT (email) DO UPDATE SET
     password = EXCLUDED.password,
     password_hash = EXCLUDED.password_hash,
     updated_at = NOW();
   ```
   Never commit real admin credentials. The seed generates random team security keys for new teams and prints them in its final query; rerunning the seed preserves existing keys. New team sign-ins require Supabase; only previously verified sessions can resume offline.
2. **Environment**: Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the client. Add the corresponding public values in Vercel Project Settings. Never prefix a service-role key with `VITE_` or expose it to the browser.
3. **Development & Verification**:
   ```bash
   npm install
   npm run dev    # Dev server on http://localhost:3000
   npm run lint   # TypeScript verification
   npm run build  # Production bundle in ./dist
   ```

If IndexedDB is blocked or unavailable, unsynced data is kept only in memory for the current page session; the player UI warns that this data is not durable.
