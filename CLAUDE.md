# CLAUDE.md

## Project overview

Pykachu Go is a React 19, TypeScript, and Vite puzzle hunt with a browser PWA, Supabase PostgreSQL backend, and Vercel API routes. `ARCHITECTURE.md` is the detailed source of truth for gameplay flow, scoring, data model, and system design; read it before changing cross-layer behavior.

## Key areas

- `src/App.tsx`: player flow, session restore, gameplay timers, answer submission, and score reconciliation.
- `src/components/steps/`: login, QR scanning, puzzle solving, and success/reveal screens.
- `src/components/admin/`: admin dashboard and catalog/penalty tools.
- `src/services/gameBackend.ts`: backend facade, remote RPCs, catalog access, and synchronization.
- `src/services/localCacheDb.ts`: IndexedDB cache and offline submission outbox.
- `src/services/core/`: network scheduling, retry/outbox engine, and edge catalog client.
- `src/utils/`: puzzle rules, reveal behavior, and shared transformations.
- `api/`: Vercel Edge handlers for starter catalog, linked puzzle pools, and state restore.
- `supabase/schema.sql`: authoritative tables, policies, triggers, and RPC functions.
- `data/config.json`: public client configuration and gameplay settings. Never put secrets here.

## Local setup

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env` and configure the required Supabase values. Keep service-role keys and other server secrets out of `VITE_*` variables and source control.
3. Apply `supabase/schema.sql` and `supabase/seed.sql` to the Supabase project.
4. Start development with `npm run dev`.

## Useful commands

- `npm run lint`: TypeScript check (`tsc --noEmit`).
- `npm run build`: production Vite build.
- `npm run verify`: lint followed by build.

## Change guidance

- Keep player scoring authoritative on the server and preserve the offline outbox/idempotency behavior.
- Do not expose plaintext puzzle answers, start codes, team credentials, or private operational data in `public/` or client configuration.
- Preserve epoch scoping and session validation when changing cache, restore, or synchronization logic.
- Keep IndexedDB fallback behavior usable when browser storage is unavailable.
- Update `ARCHITECTURE.md` when a change materially alters system structure, data flow, or gameplay rules.
