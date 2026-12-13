-- ============================================================================
-- Pykachu Go — Tier 3: Supabase PostgreSQL Schema, Constraints, Indexes,
-- Security RPCs & RLS Policies
-- Run this in Supabase Dashboard -> SQL Editor -> New Query
-- Existing data in existing tables is preserved cleanly.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Game Metadata (Epoch & Catalog Version)
CREATE TABLE IF NOT EXISTS public.game_meta (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  epoch INTEGER NOT NULL DEFAULT 1 CHECK (epoch >= 1),
  catalog_version INTEGER NOT NULL DEFAULT 1 CHECK (catalog_version >= 1),
  tab_switch_limit INTEGER NOT NULL DEFAULT 0 CHECK (tab_switch_limit >= 0),
  tab_switch_limits JSONB NOT NULL DEFAULT '{"mode":"overall","overall":0,"l1":0,"l2":0,"l3":0}'::JSONB,
  global_timer JSONB NOT NULL DEFAULT '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB,
  map_config JSONB NOT NULL DEFAULT '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.game_meta
  ADD COLUMN IF NOT EXISTS tab_switch_limit INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.game_meta
  ADD COLUMN IF NOT EXISTS tab_switch_limits JSONB NOT NULL DEFAULT '{"mode":"overall","overall":0,"l1":0,"l2":0,"l3":0}'::JSONB;

ALTER TABLE public.game_meta
  ADD COLUMN IF NOT EXISTS global_timer JSONB NOT NULL DEFAULT '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;

ALTER TABLE public.game_meta
  ADD COLUMN IF NOT EXISTS map_config JSONB NOT NULL DEFAULT '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB;

-- 2. Admins Credentials (Verified server-side via verify_admin_login RPC using bcrypt password_hash)
CREATE TABLE IF NOT EXISTS public.admins (
  email TEXT PRIMARY KEY,
  password TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admins
  ADD COLUMN IF NOT EXISTS password TEXT;

ALTER TABLE public.admins
  ADD COLUMN IF NOT EXISTS password_hash TEXT;

-- One-time migration: move legacy plaintext admin passwords to bcrypt hashes.
-- Existing applications receive no plaintext credential fallback after this block.
UPDATE public.admins
SET
  password = '[HASHED]',
  password_hash = crypt(TRIM(password), gen_salt('bf', 8)),
  updated_at = NOW()
WHERE COALESCE(NULLIF(TRIM(password_hash), ''), '') = ''
  AND COALESCE(NULLIF(TRIM(password), ''), '') <> ''
  AND TRIM(password) <> '[HASHED]';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'admins'
      AND column_name = 'password_hash'
  ) THEN
    ALTER TABLE public.admins ALTER COLUMN password_hash DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_admins_email_normalized ON public.admins (LOWER(TRIM(email)));

-- 3. Game Runtime Config (Legacy admin sync compatibility; player static config is local)
CREATE TABLE IF NOT EXISTS public.game_config (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Teams Roster (Synthetic Login ID(s) -> Team Name + TID + Security Key)
CREATE TABLE IF NOT EXISTS public.teams (
  tid TEXT PRIMARY KEY,
  team TEXT NOT NULL,
  email TEXT,
  emails TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  security_key TEXT NOT NULL,
  team_members TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.teams
  ALTER COLUMN security_key DROP DEFAULT;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS security_key_hash TEXT;

ALTER TABLE public.teams
  DROP COLUMN IF EXISTS recovery_email;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS locked_device_id TEXT NOT NULL DEFAULT '';

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS locked_session_id TEXT NOT NULL DEFAULT '';

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS device_locked_at TIMESTAMPTZ;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS multi_device_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS last_multi_device_at TIMESTAMPTZ;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS blocked_reason TEXT NOT NULL DEFAULT '';

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ;

-- One-time migration: move legacy plaintext team keys to bcrypt hashes.
UPDATE public.teams
SET
  security_key = '[HASHED]',
  security_key_hash = crypt(UPPER(TRIM(security_key)), gen_salt('bf', 8)),
  updated_at = NOW()
WHERE COALESCE(NULLIF(TRIM(security_key_hash), ''), '') = ''
  AND COALESCE(NULLIF(TRIM(security_key), ''), '') <> ''
  AND UPPER(TRIM(security_key)) <> '[HASHED]';

CREATE INDEX IF NOT EXISTS idx_teams_tid_upper ON public.teams (UPPER(tid));
CREATE INDEX IF NOT EXISTS idx_teams_email_lower ON public.teams (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_teams_emails_gin ON public.teams USING GIN (emails);
CREATE INDEX IF NOT EXISTS idx_teams_device_locked
  ON public.teams (locked_device_id) WHERE locked_device_id <> '';

-- Remove obsolete email reset RPCs before dropping their backing table.
DROP FUNCTION IF EXISTS public.prepare_team_key_reset(TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.complete_team_key_reset(TEXT, TEXT, TEXT);
DROP TABLE IF EXISTS public.team_key_reset_requests CASCADE;

-- Short-lived opaque team sessions. The bearer token is returned once and only
-- its SHA-256 digest is stored; gameplay writes validate both the TID and session.
CREATE TABLE IF NOT EXISTS public.team_sessions (
  tid TEXT NOT NULL REFERENCES public.teams(tid) ON UPDATE CASCADE ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  token_digest TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  PRIMARY KEY (tid, session_id)
);

CREATE INDEX IF NOT EXISTS idx_team_sessions_expires_at
  ON public.team_sessions (expires_at);

-- 5. Puzzles Catalog
CREATE TABLE IF NOT EXISTS public.puzzles (
  id BIGINT PRIMARY KEY CHECK (id >= 1),
  linkid TEXT NOT NULL UNIQUE,
  badge_id INTEGER,
  question_python TEXT NOT NULL DEFAULT '',
  question_cpp TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL,
  next_puzzle_id BIGINT[] NOT NULL DEFAULT '{}'::BIGINT[],
  start_code TEXT,
  requires_start_code BOOLEAN NOT NULL DEFAULT FALSE,
  location_clue TEXT NOT NULL DEFAULT '',
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  points INTEGER NOT NULL DEFAULT 10 CHECK (points >= 0),
  hint TEXT,
  has_hint BOOLEAN NOT NULL DEFAULT FALSE,
  hint_penalty INTEGER NOT NULL DEFAULT 60 CHECK (hint_penalty >= 0),
  tab_switch_penalty_seconds INTEGER NOT NULL DEFAULT 15 CHECK (tab_switch_penalty_seconds >= 0),
  pokemon_id BIGINT NOT NULL DEFAULT 25,
  pokemon_name TEXT NOT NULL DEFAULT 'Pikachu',
  attack_id INTEGER CHECK (attack_id IS NULL OR (attack_id >= 1 AND attack_id <= 36)),
  reveal_mode TEXT CHECK (reveal_mode IS NULL OR reveal_mode IN ('start', 'normal', 'mini_celebration', 'map_celebration', 'end_celebration')),
  map_reward TEXT CHECK (map_reward IS NULL OR map_reward IN ('none', 'fragment', 'complete')),
  answer_digest TEXT,
  start_code_digest TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS tab_switch_penalty_seconds INTEGER NOT NULL DEFAULT 15
  CHECK (tab_switch_penalty_seconds >= 0);

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS answer_digest TEXT;

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS start_code_digest TEXT;

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS attack_id INTEGER CHECK (attack_id IS NULL OR (attack_id >= 1 AND attack_id <= 36));

DO $$
DECLARE
  v_cname TEXT;
BEGIN
  FOR v_cname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.puzzles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~* 'attack_id'
      AND pg_get_constraintdef(oid) !~* '36'
  LOOP
    EXECUTE format('ALTER TABLE public.puzzles DROP CONSTRAINT IF EXISTS %I', v_cname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.puzzles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~* 'attack_id'
      AND pg_get_constraintdef(oid) ~* '36'
  ) THEN
    ALTER TABLE public.puzzles
      ADD CONSTRAINT puzzles_attack_id_check
      CHECK (attack_id IS NULL OR (attack_id >= 1 AND attack_id <= 36));
  END IF;
END $$;

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS reveal_mode TEXT CHECK (reveal_mode IS NULL OR reveal_mode IN ('start', 'normal', 'mini_celebration', 'map_celebration', 'end_celebration'));

DO $$
DECLARE
  v_cname TEXT;
BEGIN
  FOR v_cname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.puzzles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~* 'reveal_mode'
      AND pg_get_constraintdef(oid) !~* 'map_celebration'
  LOOP
    EXECUTE format('ALTER TABLE public.puzzles DROP CONSTRAINT IF EXISTS %I', v_cname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.puzzles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~* 'reveal_mode'
      AND pg_get_constraintdef(oid) ~* 'map_celebration'
  ) THEN
    ALTER TABLE public.puzzles
      ADD CONSTRAINT puzzles_reveal_mode_check
      CHECK (reveal_mode IS NULL OR reveal_mode IN ('start', 'normal', 'mini_celebration', 'map_celebration', 'end_celebration'));
  END IF;
END $$;

ALTER TABLE public.puzzles
  ADD COLUMN IF NOT EXISTS map_reward TEXT CHECK (map_reward IS NULL OR map_reward IN ('none', 'fragment', 'complete'));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puzzles'
      AND column_name = 'id' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.puzzles ALTER COLUMN id TYPE BIGINT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puzzles'
      AND column_name = 'pokemon_id' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.puzzles ALTER COLUMN pokemon_id TYPE BIGINT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puzzles'
      AND column_name = 'next_puzzle_id' AND udt_name = '_int4'
  ) THEN
    ALTER TABLE public.puzzles
      ALTER COLUMN next_puzzle_id DROP DEFAULT,
      ALTER COLUMN next_puzzle_id TYPE BIGINT[] USING COALESCE(next_puzzle_id::BIGINT[], '{}'::BIGINT[]),
      ALTER COLUMN next_puzzle_id SET DEFAULT '{}'::BIGINT[];
  END IF;
END $$;

-- Precompute normalized SHA-256 digests on write so 300 concurrent catalog reads do 0 live hashing
CREATE OR REPLACE FUNCTION public._puzzles_compute_digests()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  NEW.answer_digest := CASE
    WHEN COALESCE(TRIM(NEW.answer), '') <> ''
    THEN encode(digest(UPPER(TRIM(NEW.answer)), 'sha256'), 'hex')
    ELSE NULL
  END;
  NEW.start_code_digest := CASE
    WHEN COALESCE(TRIM(NEW.start_code), '') <> ''
    THEN encode(digest(UPPER(TRIM(NEW.start_code)), 'sha256'), 'hex')
    ELSE NULL
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_puzzles_compute_digests ON public.puzzles;
CREATE TRIGGER trg_puzzles_compute_digests
  BEFORE INSERT OR UPDATE OF answer, start_code ON public.puzzles
  FOR EACH ROW
  EXECUTE FUNCTION public._puzzles_compute_digests();

UPDATE public.puzzles
SET
  answer_digest = CASE
    WHEN COALESCE(TRIM(answer), '') <> ''
    THEN encode(digest(UPPER(TRIM(answer)), 'sha256'), 'hex')
    ELSE NULL
  END,
  start_code_digest = CASE
    WHEN COALESCE(TRIM(start_code), '') <> ''
    THEN encode(digest(UPPER(TRIM(start_code)), 'sha256'), 'hex')
    ELSE NULL
  END
WHERE answer_digest IS DISTINCT FROM (
    CASE WHEN COALESCE(TRIM(answer), '') <> '' THEN encode(digest(UPPER(TRIM(answer)), 'sha256'), 'hex') ELSE NULL END
  )
  OR start_code_digest IS DISTINCT FROM (
    CASE WHEN COALESCE(TRIM(start_code), '') <> '' THEN encode(digest(UPPER(TRIM(start_code)), 'sha256'), 'hex') ELSE NULL END
  );

CREATE INDEX IF NOT EXISTS idx_puzzles_level_id ON public.puzzles (level, id);
CREATE INDEX IF NOT EXISTS idx_puzzles_linkid_upper ON public.puzzles (UPPER(linkid));
CREATE INDEX IF NOT EXISTS idx_puzzles_next_puzzle_gin ON public.puzzles USING GIN (next_puzzle_id);

-- 6. Memes Catalog
CREATE TABLE IF NOT EXISTS public.memes (
  memeid TEXT PRIMARY KEY,
  ytlink TEXT NOT NULL,
  starttime INTEGER NOT NULL DEFAULT 0 CHECK (starttime >= 0),
  endtime INTEGER NOT NULL DEFAULT 0 CHECK (endtime >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Persistent Team Registrations (Unique per Team + Epoch, Duplicate Prevention)
CREATE TABLE IF NOT EXISTS public.team_registrations (
  registration_id TEXT PRIMARY KEY,
  tid TEXT NOT NULL REFERENCES public.teams(tid) ON UPDATE CASCADE ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 1 CHECK (epoch >= 1),
  team_name TEXT NOT NULL,
  email TEXT NOT NULL,
  mission TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'PYTHON',
  session_id TEXT NOT NULL DEFAULT '',
  sync_status TEXT NOT NULL DEFAULT 'synced' CHECK (sync_status IN ('synced')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_team_registrations_tid_epoch UNIQUE (tid, epoch)
);

CREATE INDEX IF NOT EXISTS idx_team_registrations_tid_epoch
  ON public.team_registrations (tid, epoch);
CREATE INDEX IF NOT EXISTS idx_team_registrations_email_lower
  ON public.team_registrations (LOWER(email));

-- 8. Live Team Progress State
CREATE TABLE IF NOT EXISTS public.team_progress (
  tid TEXT PRIMARY KEY,
  team_name TEXT NOT NULL,
  email TEXT,
  mission TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'PYTHON',
  session_id TEXT NOT NULL DEFAULT '',
  score NUMERIC(10,2) NOT NULL DEFAULT 0,
  solved BIGINT[] NOT NULL DEFAULT '{}'::BIGINT[],
  unlocked BIGINT[] NOT NULL DEFAULT '{}'::BIGINT[],
  hints_used BIGINT[] NOT NULL DEFAULT '{}'::BIGINT[],
  current_puzzle BIGINT NOT NULL DEFAULT 0,
  tab_switches INTEGER NOT NULL DEFAULT 0 CHECK (tab_switches >= 0),
  total_solve_seconds INTEGER NOT NULL DEFAULT 0 CHECK (total_solve_seconds >= 0),
  epoch INTEGER NOT NULL DEFAULT 1 CHECK (epoch >= 1),
  registered_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS total_solve_seconds INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS state_version BIGINT NOT NULL DEFAULT 1;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS current_step TEXT NOT NULL DEFAULT '2';

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS starter_root_id BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS starter_key_digest TEXT NOT NULL DEFAULT '';

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS gameplay_state JSONB NOT NULL DEFAULT '{}'::JSONB;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS timer_started_at BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS timer_offset_seconds INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.team_progress
  ADD COLUMN IF NOT EXISTS timer_session INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'score' AND data_type <> 'numeric'
  ) THEN
    ALTER TABLE public.team_progress
      ALTER COLUMN score TYPE NUMERIC(10,2) USING COALESCE(score, 0)::NUMERIC(10,2);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'current_puzzle' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.team_progress ALTER COLUMN current_puzzle TYPE BIGINT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'starter_root_id' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.team_progress ALTER COLUMN starter_root_id TYPE BIGINT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'solved' AND udt_name = '_int4'
  ) THEN
    ALTER TABLE public.team_progress
      ALTER COLUMN solved DROP DEFAULT,
      ALTER COLUMN solved TYPE BIGINT[] USING COALESCE(solved::BIGINT[], '{}'::BIGINT[]),
      ALTER COLUMN solved SET DEFAULT '{}'::BIGINT[];
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'unlocked' AND udt_name = '_int4'
  ) THEN
    ALTER TABLE public.team_progress
      ALTER COLUMN unlocked DROP DEFAULT,
      ALTER COLUMN unlocked TYPE BIGINT[] USING COALESCE(unlocked::BIGINT[], '{}'::BIGINT[]),
      ALTER COLUMN unlocked SET DEFAULT '{}'::BIGINT[];
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'team_progress'
      AND column_name = 'hints_used' AND udt_name = '_int4'
  ) THEN
    ALTER TABLE public.team_progress
      ALTER COLUMN hints_used DROP DEFAULT,
      ALTER COLUMN hints_used TYPE BIGINT[] USING COALESCE(hints_used::BIGINT[], '{}'::BIGINT[]),
      ALTER COLUMN hints_used SET DEFAULT '{}'::BIGINT[];
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_team_progress_epoch_updated
  ON public.team_progress (epoch, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_team_progress_epoch_score
  ON public.team_progress (epoch, score DESC, updated_at ASC);

-- 9. Telemetry, Submissions & Summary Event Logs
CREATE TABLE IF NOT EXISTS public.puzzle_logs (
  id TEXT PRIMARY KEY,
  submission_id TEXT,
  action TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'L1',
  tid TEXT NOT NULL,
  team_name TEXT NOT NULL,
  email TEXT,
  mission TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'PYTHON',
  session_id TEXT NOT NULL DEFAULT '',
  puzzle_id BIGINT NOT NULL DEFAULT 0,
  linkid TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  wrong_attempts INTEGER NOT NULL DEFAULT 0,
  tab_switches INTEGER NOT NULL DEFAULT 0,
  hint_used BOOLEAN NOT NULL DEFAULT FALSE,
  scan_count INTEGER NOT NULL DEFAULT 0,
  points_earned NUMERIC(10,2) NOT NULL DEFAULT 0,
  points_lost NUMERIC(10,2) NOT NULL DEFAULT 0,
  points NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_score NUMERIC(10,2) NOT NULL DEFAULT 0,
  solve_seconds INTEGER NOT NULL DEFAULT 0 CHECK (solve_seconds >= 0),
  unlocked_puzzles TEXT NOT NULL DEFAULT '',
  solved_puzzles TEXT NOT NULL DEFAULT '',
  epoch INTEGER NOT NULL DEFAULT 1,
  client_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  registered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.puzzle_logs
  ADD COLUMN IF NOT EXISTS submission_id TEXT;

ALTER TABLE public.puzzle_logs
  ADD COLUMN IF NOT EXISTS solve_seconds INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puzzle_logs'
      AND column_name = 'total_score' AND data_type <> 'numeric'
  ) THEN
    ALTER TABLE public.puzzle_logs
      ALTER COLUMN points_earned TYPE NUMERIC(10,2) USING COALESCE(points_earned, 0)::NUMERIC(10,2),
      ALTER COLUMN points_lost TYPE NUMERIC(10,2) USING COALESCE(points_lost, 0)::NUMERIC(10,2),
      ALTER COLUMN points TYPE NUMERIC(10,2) USING COALESCE(points, 0)::NUMERIC(10,2),
      ALTER COLUMN total_score TYPE NUMERIC(10,2) USING COALESCE(total_score, 0)::NUMERIC(10,2);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'puzzle_logs'
      AND column_name = 'puzzle_id' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.puzzle_logs ALTER COLUMN puzzle_id TYPE BIGINT;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_puzzle_logs_submission_id
  ON public.puzzle_logs (submission_id)
  WHERE submission_id IS NOT NULL;

DROP INDEX IF EXISTS public.idx_puzzle_logs_tid;
DROP INDEX IF EXISTS public.idx_puzzle_logs_epoch_last_active;
CREATE INDEX IF NOT EXISTS idx_puzzle_logs_tid_epoch_puzzle ON public.puzzle_logs (tid, epoch, puzzle_id);
CREATE INDEX IF NOT EXISTS idx_puzzle_logs_tid_epoch_active ON public.puzzle_logs (tid, epoch, last_active DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_puzzle_logs_epoch_created ON public.puzzle_logs (epoch, created_at);
CREATE INDEX IF NOT EXISTS idx_puzzle_logs_epoch_last_active_id ON public.puzzle_logs (epoch, last_active ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_puzzle_logs_epoch_action ON public.puzzle_logs (epoch, action);

-- Normalize player login IDs and aliases (preserve existing emails while ensuring @pykachu.go alias exists).
WITH normalized_teams AS (
  SELECT
    tid,
    COALESCE(
      NULLIF(LOWER(REGEXP_REPLACE(TRIM(team), '[^a-zA-Z0-9]+', '', 'g')), ''),
      NULLIF(LOWER(REGEXP_REPLACE(TRIM(tid), '[^a-zA-Z0-9]+', '', 'g')), '')
    ) AS username
  FROM public.teams
),
unique_teams AS (
  SELECT tid, username, COUNT(*) OVER (PARTITION BY username) AS username_count
  FROM normalized_teams
),
login_ids AS (
  SELECT tid,
    CASE WHEN username_count = 1 THEN username
      ELSE username || '-' || LOWER(REGEXP_REPLACE(TRIM(tid), '[^a-zA-Z0-9]+', '', 'g'))
    END || '@pykachu.go' AS login_id
  FROM unique_teams
)
UPDATE public.teams AS team
SET email = COALESCE(NULLIF(LOWER(TRIM(team.email)), ''), login_ids.login_id),
    emails = ARRAY(
      SELECT DISTINCT e
      FROM UNNEST(
        COALESCE(team.emails, '{}'::TEXT[])
        || ARRAY[NULLIF(LOWER(TRIM(COALESCE(team.email, ''))), ''), login_ids.login_id]
      ) AS e
      WHERE e IS NOT NULL AND e <> ''
      ORDER BY e
    ),
    updated_at = NOW()
FROM login_ids
WHERE team.tid = login_ids.tid
  AND (
    COALESCE(NULLIF(LOWER(TRIM(team.email)), ''), '') = ''
    OR NOT (COALESCE(team.emails, '{}'::TEXT[]) @> ARRAY[login_ids.login_id])
  );

-- 10. Sliding-Window Rate Limiter State (UNLOGGED = zero WAL overhead, microsecond checks)
CREATE UNLOGGED TABLE IF NOT EXISTS public.rate_limit_windows (
  bucket_key TEXT PRIMARY KEY,
  hit_times TIMESTAMPTZ[] NOT NULL DEFAULT '{}'::TIMESTAMPTZ[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_windows_updated_at
  ON public.rate_limit_windows (updated_at);

-- ============================================================================
-- Authoritative Server-Side Validation & Bulk RPCs (SECURITY DEFINER)
-- ============================================================================

-- Sliding-window rate limit check (per account / per TID so shared campus Wi-Fi NATs never collide)
CREATE OR REPLACE FUNCTION public._check_sliding_rate_limit(
  p_bucket_key TEXT,
  p_window_seconds INTEGER DEFAULT 60,
  p_max_hits INTEGER DEFAULT 15
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_win INTEGER := GREATEST(1, COALESCE(p_window_seconds, 60));
  v_max INTEGER := GREATEST(1, COALESCE(p_max_hits, 15));
  v_cutoff TIMESTAMPTZ := v_now - make_interval(secs => v_win);
  v_existing TIMESTAMPTZ[];
  v_pruned TIMESTAMPTZ[];
  v_count INTEGER;
  v_retry_after INTEGER := 0;
BEGIN
  IF COALESCE(TRIM(p_bucket_key), '') = '' THEN
    RETURN jsonb_build_object('allowed', TRUE, 'retry_after_seconds', 0, 'remaining', v_max);
  END IF;
  IF LENGTH(p_bucket_key) > 256 THEN
    RAISE EXCEPTION 'Invalid rate-limit bucket key';
  END IF;

  -- Prune stale buckets probabilistically (~2% of calls) to avoid DELETE lock churn under 300-user bursts
  IF random() < 0.02 THEN
    DELETE FROM public.rate_limit_windows
    WHERE bucket_key IN (
      SELECT bucket_key
      FROM public.rate_limit_windows
      WHERE updated_at < v_now - INTERVAL '1 day'
        AND bucket_key <> p_bucket_key
      ORDER BY updated_at
      LIMIT 100
    );
  END IF;

  INSERT INTO public.rate_limit_windows (bucket_key, hit_times, updated_at)
  VALUES (p_bucket_key, '{}'::TIMESTAMPTZ[], v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT hit_times INTO v_existing
  FROM public.rate_limit_windows
  WHERE bucket_key = p_bucket_key
  FOR UPDATE;

  SELECT COALESCE(ARRAY(
    SELECT t
    FROM UNNEST(COALESCE(v_existing, '{}'::TIMESTAMPTZ[])) AS t
    WHERE t > v_cutoff
    ORDER BY t ASC
  ), '{}'::TIMESTAMPTZ[]) INTO v_pruned;

  v_count := COALESCE(array_length(v_pruned, 1), 0);
  IF v_count >= v_max THEN
    v_retry_after := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM ((v_pruned[1] + make_interval(secs => v_win)) - v_now)))::INTEGER
    );
    UPDATE public.rate_limit_windows
    SET hit_times = v_pruned, updated_at = v_now
    WHERE bucket_key = p_bucket_key;

    RETURN jsonb_build_object(
      'allowed', FALSE,
      'retry_after_seconds', v_retry_after,
      'remaining', 0
    );
  END IF;

  UPDATE public.rate_limit_windows
  SET hit_times = v_pruned || v_now, updated_at = v_now
  WHERE bucket_key = p_bucket_key;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'retry_after_seconds', 0,
    'remaining', GREATEST(0, v_max - v_count - 1)
  );
END;
$$;

-- A. Server-side Team Authentication (never exposes full roster security keys; enforces strict single-device share lock)
DROP FUNCTION IF EXISTS public.authenticate_team(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.authenticate_team(TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.authenticate_team(
  p_email TEXT,
  p_security_key TEXT,
  p_session_id TEXT DEFAULT '',
  p_device_id TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_key TEXT := UPPER(TRIM(COALESCE(p_security_key, '')));
  v_team RECORD;
  v_lock RECORD;
  v_rl JSONB;
  v_auth_bucket TEXT;
  v_auth_limit INTEGER := 20;
  v_auth_hits TIMESTAMPTZ[];
  v_auth_recent INTEGER := 0;
  v_team_found BOOLEAN;
  v_session_id TEXT := LOWER(TRIM(COALESCE(p_session_id, '')));
  v_device_id TEXT := LEFT(LOWER(TRIM(COALESCE(p_device_id, ''))), 128);
  v_token TEXT;
  v_tid TEXT;
  v_epoch INTEGER := 1;
  v_limit INTEGER := 0;
  v_limits JSONB := '{"mode":"overall","overall":0,"l1":0,"l2":0,"l3":0}'::JSONB;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_map_config JSONB := '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB;
  v_tab_switches INTEGER := 0;
  v_has_progress BOOLEAN := FALSE;
  v_global_session INTEGER := 0;
  v_timer_started_at BIGINT := 0;
  v_timer_offset_seconds INTEGER := 0;
  v_timer_session INTEGER := 0;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_tp RECORD;
BEGIN
  IF v_email = '' OR v_key = '' THEN
    RETURN jsonb_build_object('authorized', FALSE, 'reason', 'MISSING_CREDENTIALS');
  END IF;

  -- Index-backed fast path first (hits idx_teams_email_lower & idx_teams_emails_gin)
  SELECT tid, team, email, emails, security_key, security_key_hash,
         COALESCE(is_blocked, FALSE) AS is_blocked,
         COALESCE(blocked_reason, '') AS blocked_reason
  INTO v_team
  FROM public.teams
  WHERE LOWER(email) = v_email
     OR emails @> ARRAY[v_email]
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT tid, team, email, emails, security_key, security_key_hash,
           COALESCE(is_blocked, FALSE) AS is_blocked,
           COALESCE(blocked_reason, '') AS blocked_reason
    INTO v_team
    FROM public.teams
    WHERE LOWER(TRIM(COALESCE(email, ''))) = v_email
       OR v_email = ANY (SELECT LOWER(TRIM(e)) FROM UNNEST(emails) AS e)
    LIMIT 1;
  END IF;

  v_team_found := FOUND;
  v_auth_bucket := 'auth:' || CASE
    WHEN v_team_found THEN UPPER(TRIM(v_team.tid))
    ELSE 'unknown:' || LEFT(encode(digest(v_email, 'sha256'), 'hex'), 16)
  END;
  v_auth_limit := CASE WHEN v_team_found THEN 30 ELSE 20 END;

  -- Lock-free pre-check prevents row locks & writes on valid logins under 300-user bursts
  SELECT hit_times INTO v_auth_hits
  FROM public.rate_limit_windows
  WHERE bucket_key = v_auth_bucket;

  IF v_auth_hits IS NOT NULL THEN
    SELECT COUNT(*)::INTEGER INTO v_auth_recent
    FROM UNNEST(v_auth_hits) AS t
    WHERE t > (NOW() - INTERVAL '60 seconds');
    IF v_auth_recent >= v_auth_limit THEN
      RETURN jsonb_build_object(
        'authorized', FALSE,
        'reason', 'RATE_LIMITED',
        'retryAfterSeconds', 10
      );
    END IF;
  END IF;

  IF NOT v_team_found THEN
    v_rl := public._check_sliding_rate_limit(v_auth_bucket, 60, v_auth_limit);
    IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
      RETURN jsonb_build_object(
        'authorized', FALSE,
        'reason', 'RATE_LIMITED',
        'retryAfterSeconds', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 5)
      );
    END IF;
    RETURN jsonb_build_object('authorized', FALSE, 'reason', 'NOT_FOUND');
  END IF;

  IF COALESCE(NULLIF(TRIM(v_team.security_key_hash), ''), '') <> '' THEN
    IF crypt(v_key, v_team.security_key_hash) <> v_team.security_key_hash
       AND (
         TRIM(COALESCE(p_security_key, '')) = v_key
         OR crypt(TRIM(COALESCE(p_security_key, '')), v_team.security_key_hash) <> v_team.security_key_hash
       ) THEN
      v_rl := public._check_sliding_rate_limit(v_auth_bucket, 60, v_auth_limit);
      IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
        RETURN jsonb_build_object(
          'authorized', FALSE,
          'reason', 'RATE_LIMITED',
          'retryAfterSeconds', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 5)
        );
      END IF;
      RETURN jsonb_build_object('authorized', FALSE, 'reason', 'INVALID_KEY');
    END IF;
  ELSE
    RETURN jsonb_build_object('authorized', FALSE, 'reason', 'KEY_NOT_SET');
  END IF;

  IF COALESCE(v_team.is_blocked, FALSE) = TRUE THEN
    RETURN jsonb_build_object(
      'authorized', FALSE,
      'reason', 'BLOCKED',
      'blockedReason', COALESCE(NULLIF(TRIM(v_team.blocked_reason), ''), 'Blocked by admin due to tab switch violation.')
    );
  END IF;

  v_tid := UPPER(TRIM(v_team.tid));
  IF v_session_id = '' THEN
    v_session_id := encode(gen_random_bytes(24), 'hex');
  END IF;
  IF v_device_id = '' THEN
    v_device_id := v_session_id;
  END IF;

  -- Serialize concurrent logins for the same team row so two devices cannot race past the share lock.
  SELECT
    LOWER(TRIM(COALESCE(t.locked_device_id, ''))) AS locked_device_id,
    LOWER(TRIM(COALESCE(t.locked_session_id, ''))) AS locked_session_id
  INTO v_lock
  FROM public.teams t
  WHERE t.tid = v_tid
  FOR UPDATE;

  IF COALESCE(v_lock.locked_device_id, '') <> '' AND v_lock.locked_device_id <> v_device_id THEN
    UPDATE public.teams
    SET
      multi_device_attempts = COALESCE(multi_device_attempts, 0) + 1,
      last_multi_device_at = NOW(),
      updated_at = NOW()
    WHERE tid = v_tid;

    RETURN jsonb_build_object(
      'authorized', FALSE,
      'reason', 'MULTI_DEVICE_BLOCKED',
      'blockedReason', 'Multi-device login blocked: this team is already active on another device. Sign out there or ask an admin to clear the device lock.'
    );
  END IF;

  v_token := encode(gen_random_bytes(32), 'hex');

  -- Strictly 1 active session per team at all times.
  DELETE FROM public.team_sessions
  WHERE tid = v_tid;

  IF random() < 0.02 THEN
    DELETE FROM public.team_sessions s
    WHERE (s.tid, s.session_id) IN (
      SELECT s2.tid, s2.session_id
      FROM public.team_sessions s2
      WHERE s2.expires_at <= NOW()
        AND NOT EXISTS (
          SELECT 1
          FROM public.teams t
          WHERE t.tid = s2.tid
            AND LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = s2.session_id
            AND COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> ''
        )
      LIMIT 200
    );
  END IF;

  UPDATE public.teams
  SET
    locked_device_id = v_device_id,
    locked_session_id = v_session_id,
    device_locked_at = COALESCE(device_locked_at, NOW()),
    updated_at = NOW()
  WHERE tid = v_tid;

  INSERT INTO public.team_sessions (tid, session_id, token_digest, issued_at, expires_at)
  VALUES (
    v_tid,
    v_session_id,
    encode(digest(v_token, 'sha256'), 'hex'),
    NOW(),
    NOW() + INTERVAL '7 days'
  )
  ON CONFLICT (tid, session_id) DO UPDATE SET
    token_digest = EXCLUDED.token_digest,
    issued_at = EXCLUDED.issued_at,
    expires_at = EXCLUDED.expires_at;

  SELECT
    GREATEST(1, COALESCE(epoch, 1)),
    GREATEST(0, COALESCE(tab_switch_limit, 0)),
    COALESCE(
      tab_switch_limits,
      jsonb_build_object(
        'mode', 'overall',
        'overall', GREATEST(0, COALESCE(tab_switch_limit, 0)),
        'l1', 0,
        'l2', 0,
        'l3', 0
      )
    ),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"updatedAt":null}'::JSONB),
    COALESCE(map_config, '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB)
  INTO v_epoch, v_limit, v_limits, v_global_timer, v_map_config
  FROM public.game_meta
  WHERE id = 1;

  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );

  SELECT
    COALESCE(tp.tab_switches, 0) AS tab_switches,
    COALESCE(tp.score, 0) AS score,
    tp.solved,
    tp.hints_used,
    COALESCE(tp.state_version, 1) AS state_version,
    COALESCE(tp.starter_root_id, 0) AS starter_root_id,
    COALESCE(tp.current_puzzle, 0) AS current_puzzle,
    COALESCE(tp.timer_started_at, 0) AS timer_started_at,
    COALESCE(tp.timer_offset_seconds, 0) AS timer_offset_seconds,
    COALESCE(tp.timer_session, 0) AS timer_session,
    tp.gameplay_state
  INTO v_tp
  FROM public.team_progress tp
  WHERE tp.tid = v_tid
    AND tp.epoch = v_epoch
  LIMIT 1;

  IF FOUND THEN
    v_tab_switches := GREATEST(0, COALESCE(v_tp.tab_switches, 0));
    v_timer_session := COALESCE(v_tp.timer_session, 0);
    IF v_global_session <= 1 OR v_timer_session >= v_global_session THEN
      v_timer_offset_seconds := COALESCE(v_tp.timer_offset_seconds, 0);
      v_timer_started_at := GREATEST(0::BIGINT, COALESCE(v_tp.timer_started_at, 0::BIGINT));
      IF v_timer_started_at = 0
         AND v_tp.gameplay_state IS NOT NULL
         AND jsonb_typeof(v_tp.gameplay_state) = 'object'
         AND (v_tp.gameplay_state->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
        v_timer_started_at := GREATEST(0::BIGINT, (v_tp.gameplay_state->>'globalTimerStartedAt')::BIGINT);
      END IF;
    ELSE
      v_timer_offset_seconds := 0;
      v_timer_started_at := 0;
      v_timer_session := v_global_session;
    END IF;
    v_has_progress :=
      COALESCE(v_tp.score, 0) <> 0
      OR COALESCE(ARRAY_LENGTH(v_tp.solved, 1), 0) > 0
      OR COALESCE(ARRAY_LENGTH(v_tp.hints_used, 1), 0) > 0
      OR v_tab_switches > 0
      OR COALESCE(v_tp.state_version, 1) > 1
      OR COALESCE(v_tp.starter_root_id, 0) > 0
      OR COALESCE(v_tp.current_puzzle, 0) > 0
      OR v_timer_started_at > 0
      OR v_timer_offset_seconds <> 0;
  ELSE
    v_timer_session := v_global_session;
    v_has_progress := EXISTS (
      SELECT 1
      FROM public.puzzle_logs pl
      WHERE pl.tid = v_tid
        AND pl.epoch = v_epoch
      LIMIT 1
    );
  END IF;

  RETURN jsonb_build_object(
    'authorized', TRUE,
    'tid', v_tid,
    'team', TRIM(v_team.team),
    'email', v_email,
    'sessionId', v_session_id,
    'sessionToken', v_token,
    'epoch', v_epoch,
    'tabSwitchLimit', v_limit,
    'tabSwitchLimits', v_limits,
    'globalTimer', v_global_timer,
    'mapConfig', v_map_config,
    'tabSwitches', v_tab_switches,
    'timerStartedAt', v_timer_started_at,
    'timerOffsetSeconds', v_timer_offset_seconds,
    'timerSession', GREATEST(v_timer_session, v_global_session),
    'serverNowMs', v_server_now_ms,
    'hasProgress', v_has_progress
  );
END;
$$;

-- B. Server-side Admin Credential Check (rate-limits FAILED attempts only so valid polling/bulk admin ops never self-lockout)
CREATE OR REPLACE FUNCTION public.verify_admin_login(
  p_email TEXT,
  p_password TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_pass TEXT := TRIM(COALESCE(p_password, ''));
  v_match BOOLEAN := FALSE;
  v_rl JSONB;
  v_fail_bucket TEXT;
  v_legacy_hash TEXT;
  v_admin_found BOOLEAN;
  v_existing TIMESTAMPTZ[];
  v_recent_fails INTEGER := 0;
  v_retry_after INTEGER := 10;
BEGIN
  IF v_email = '' OR v_pass = '' THEN
    RETURN FALSE;
  END IF;

  SELECT TRIM(COALESCE(to_jsonb(a)->>'password_hash', ''))
  INTO v_legacy_hash
  FROM public.admins a
  WHERE LOWER(TRIM(a.email)) = v_email
  LIMIT 1;
  v_admin_found := FOUND;
  v_fail_bucket := 'admin_fail:' || CASE
    WHEN v_admin_found THEN v_email
    ELSE 'unknown:' || LEFT(encode(digest(v_email, 'sha256'), 'hex'), 16)
  END;

  SELECT hit_times INTO v_existing
  FROM public.rate_limit_windows
  WHERE bucket_key = v_fail_bucket;

  IF v_existing IS NOT NULL THEN
    SELECT COUNT(*)::INTEGER INTO v_recent_fails
    FROM UNNEST(v_existing) AS t
    WHERE t > (NOW() - INTERVAL '60 seconds');
    IF v_recent_fails >= 10 THEN
      RAISE EXCEPTION 'Too many failed admin sign-in attempts. Please wait % seconds.', v_retry_after;
    END IF;
  END IF;

  IF v_admin_found THEN
    IF v_legacy_hash <> '' THEN
      v_match := (crypt(v_pass, v_legacy_hash) = v_legacy_hash);
    END IF;
  END IF;

  IF NOT v_match THEN
    v_rl := public._check_sliding_rate_limit(v_fail_bucket, 60, 10);
    IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
      RAISE EXCEPTION 'Too many failed admin sign-in attempts. Please wait % seconds.', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 10);
    END IF;
  END IF;

  RETURN v_match;
END;
$$;

-- C. Idempotent Registration Sync RPC
DROP FUNCTION IF EXISTS public.sync_registration_record(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER);
CREATE OR REPLACE FUNCTION public.sync_registration_record(
  p_registration_id TEXT,
  p_tid TEXT,
  p_team_name TEXT,
  p_email TEXT,
  p_mission TEXT,
  p_language TEXT,
  p_session_id TEXT,
  p_client_epoch INTEGER DEFAULT 1,
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_reg_id TEXT := TRIM(COALESCE(p_registration_id, ''));
  v_remote_epoch INTEGER := 1;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_global_session INTEGER := 0;
  v_team_exists BOOLEAN := FALSE;
  v_prog RECORD;
  v_starter_unlocked BIGINT[];
  v_locked_timer_start BIGINT := 0;
  v_timer_offset_seconds INTEGER := 0;
  v_timer_session INTEGER := 0;
  v_gameplay_out JSONB := '{}'::JSONB;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required';
  END IF;

  SELECT (
    EXISTS (SELECT 1 FROM public.teams WHERE tid = v_tid)
    OR EXISTS (SELECT 1 FROM public.teams WHERE UPPER(tid) = v_tid)
  ) INTO v_team_exists;
  IF NOT v_team_exists THEN
    RAISE EXCEPTION 'Unauthorized team ID %', v_tid;
  END IF;

  BEGIN
    PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Unauthorized team session';
  END;

  SELECT
    COALESCE(epoch, 1),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_remote_epoch, v_global_timer
  FROM public.game_meta
  WHERE id = 1;
  v_remote_epoch := GREATEST(1, COALESCE(v_remote_epoch, 1));
  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );

  IF v_reg_id = '' THEN
    v_reg_id := 'reg_' || v_tid || '_ep' || v_remote_epoch::TEXT;
  END IF;

  INSERT INTO public.team_registrations (
    registration_id, tid, epoch, team_name, email, mission, language, session_id, sync_status, updated_at
  ) VALUES (
    v_reg_id, v_tid, v_remote_epoch, TRIM(p_team_name), v_email, TRIM(p_mission),
    UPPER(TRIM(COALESCE(p_language, 'PYTHON'))), TRIM(COALESCE(p_session_id, '')), 'synced', NOW()
  )
  ON CONFLICT (tid, epoch) DO UPDATE SET
    team_name = EXCLUDED.team_name,
    email = EXCLUDED.email,
    mission = EXCLUDED.mission,
    language = EXCLUDED.language,
    session_id = EXCLUDED.session_id,
    updated_at = NOW();

  SELECT epoch INTO v_prog FROM public.team_progress WHERE tid = v_tid;

  IF NOT FOUND OR COALESCE(v_prog.epoch, 1) <> v_remote_epoch THEN
    SELECT ARRAY(
      SELECT DISTINCT p.id
      FROM public.puzzles p
      WHERE p.requires_start_code = TRUE
         OR COALESCE(TRIM(p.start_code), '') <> ''
         OR NOT EXISTS (
           SELECT 1
           FROM public.puzzles parent
           WHERE parent.id <> p.id
             AND p.id = ANY(parent.next_puzzle_id)
         )
      ORDER BY p.id
    ) INTO v_starter_unlocked;

    INSERT INTO public.team_progress (
      tid, team_name, email, mission, language, session_id,
      score, solved, unlocked, hints_used, current_puzzle, tab_switches, total_solve_seconds,
      timer_started_at, timer_offset_seconds, timer_session, epoch, registered_at, updated_at
    ) VALUES (
      v_tid, TRIM(p_team_name), NULLIF(v_email, ''), TRIM(p_mission),
      CASE WHEN UPPER(TRIM(p_language)) IN ('CPP', 'C++') THEN 'C++' ELSE 'PYTHON' END,
      TRIM(COALESCE(p_session_id, '')),
      0, '{}'::BIGINT[], COALESCE(v_starter_unlocked, '{}'::BIGINT[]), '{}'::BIGINT[],
      0, 0, 0, 0, 0, v_global_session, v_remote_epoch, NOW(), NOW()
    )
    ON CONFLICT (tid) DO UPDATE SET
      team_name = EXCLUDED.team_name,
      email = EXCLUDED.email,
      mission = EXCLUDED.mission,
      language = EXCLUDED.language,
      session_id = EXCLUDED.session_id,
      score = 0,
      solved = '{}'::BIGINT[],
      unlocked = EXCLUDED.unlocked,
      hints_used = '{}'::BIGINT[],
      current_puzzle = 0,
      tab_switches = 0,
      total_solve_seconds = 0,
      state_version = 1,
      current_step = '2',
      starter_root_id = 0,
      starter_key_digest = '',
      gameplay_state = '{}'::JSONB,
      timer_started_at = 0,
      timer_offset_seconds = 0,
      timer_session = v_global_session,
      epoch = EXCLUDED.epoch,
      registered_at = COALESCE(public.team_progress.registered_at, NOW()),
      updated_at = NOW();
  ELSE
    UPDATE public.team_progress SET
      team_name = TRIM(p_team_name),
      email = NULLIF(v_email, ''),
      mission = TRIM(p_mission),
      language = CASE WHEN UPPER(TRIM(p_language)) IN ('CPP', 'C++') THEN 'C++' ELSE 'PYTHON' END,
      session_id = TRIM(COALESCE(p_session_id, '')),
      updated_at = NOW()
    WHERE tid = v_tid;
  END IF;

  SELECT
    score,
    unlocked,
    solved,
    hints_used,
    tab_switches,
    current_puzzle,
    total_solve_seconds,
    state_version,
    current_step,
    starter_root_id,
    starter_key_digest,
    gameplay_state,
    timer_started_at,
    timer_offset_seconds,
    timer_session,
    updated_at
  INTO v_prog
  FROM public.team_progress
  WHERE tid = v_tid;

  v_timer_session := COALESCE(v_prog.timer_session, 0);
  v_gameplay_out := COALESCE(v_prog.gameplay_state, '{}'::JSONB);
  IF v_global_session <= 1 OR v_timer_session >= v_global_session THEN
    v_locked_timer_start := GREATEST(0::BIGINT, COALESCE(v_prog.timer_started_at, 0::BIGINT));
    v_timer_offset_seconds := COALESCE(v_prog.timer_offset_seconds, 0);
    IF v_locked_timer_start = 0
       AND jsonb_typeof(v_gameplay_out) = 'object'
       AND (v_gameplay_out->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
      v_locked_timer_start := GREATEST(0::BIGINT, (v_gameplay_out->>'globalTimerStartedAt')::BIGINT);
    END IF;
    IF v_locked_timer_start > 0 AND jsonb_typeof(v_gameplay_out) = 'object' THEN
      v_gameplay_out := jsonb_set(v_gameplay_out, '{globalTimerStartedAt}', to_jsonb(v_locked_timer_start), TRUE);
    END IF;
  ELSE
    v_locked_timer_start := 0;
    v_timer_offset_seconds := 0;
    v_timer_session := v_global_session;
    IF jsonb_typeof(v_gameplay_out) = 'object' THEN
      v_gameplay_out := (v_gameplay_out - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_global_session);
    END IF;
  END IF;

  INSERT INTO public.puzzle_logs (
    id, submission_id, action, level, tid, team_name, email, mission, language,
    session_id, puzzle_id, linkid, status, total_score, unlocked_puzzles, solved_puzzles,
    epoch, client_timestamp, last_active, registered_at
  ) VALUES (
    'reg_' || v_tid,
    v_reg_id,
    'REGISTRATION',
    'REG',
    v_tid,
    TRIM(p_team_name),
    NULLIF(v_email, ''),
    TRIM(p_mission),
    CASE WHEN UPPER(TRIM(p_language)) IN ('CPP', 'C++') THEN 'C++' ELSE 'PYTHON' END,
    TRIM(COALESCE(p_session_id, '')),
    0,
    '',
    'REGISTERED',
    COALESCE(v_prog.score, 0),
    COALESCE(array_to_string(v_prog.unlocked, ','), ''),
    COALESCE(array_to_string(v_prog.solved, ','), ''),
    v_remote_epoch,
    NOW(),
    NOW(),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    team_name = EXCLUDED.team_name,
    email = EXCLUDED.email,
    mission = EXCLUDED.mission,
    language = EXCLUDED.language,
    session_id = EXCLUDED.session_id,
    epoch = EXCLUDED.epoch,
    last_active = NOW();

  RETURN jsonb_build_object(
    'ok', TRUE,
    'registration_id', v_reg_id,
    'epoch', v_remote_epoch,
    'teamState', jsonb_build_object(
      'score', v_prog.score,
      'solved', v_prog.solved,
      'unlocked', v_prog.unlocked,
      'hintsUsed', v_prog.hints_used,
      'tabSwitches', v_prog.tab_switches,
      'currentPuzzle', v_prog.current_puzzle,
      'totalSolveSeconds', COALESCE(v_prog.total_solve_seconds, 0),
      'stateVersion', COALESCE(v_prog.state_version, 1),
      'currentStep', COALESCE(NULLIF(v_prog.current_step, ''), '2'),
      'starterRootId', COALESCE(v_prog.starter_root_id, 0),
      'starterKeyDigest', COALESCE(v_prog.starter_key_digest, ''),
      'gameplayState', v_gameplay_out,
      'timerStartedAt', v_locked_timer_start,
      'timerOffsetSeconds', v_timer_offset_seconds,
      'timerSession', GREATEST(v_timer_session, v_global_session),
      'serverNowMs', v_server_now_ms,
      'updatedAt', v_prog.updated_at
    )
  );
END;
$$;

-- D. Authorized Bulk Puzzle Catalog Retrieval (Selective Columns + Digests, No Plaintext Secrets)
DROP FUNCTION IF EXISTS public.get_authorized_puzzle_catalog(TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.get_authorized_puzzle_catalog(
  p_tid TEXT,
  p_session_id TEXT DEFAULT '',
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_rl_bucket TEXT;
  v_meta RECORD;
  v_puzzles JSONB;
  v_memes JSONB;
  v_rl JSONB;
BEGIN
  IF v_tid = '' OR NOT EXISTS (
    SELECT 1 FROM public.teams WHERE tid = v_tid OR UPPER(tid) = v_tid
  ) THEN
    RAISE EXCEPTION 'Unauthorized team access';
  END IF;

  PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);

  v_rl_bucket := 'catalog:' || v_tid;
  v_rl := public._check_sliding_rate_limit(v_rl_bucket, 60, 12);
  IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
    RAISE EXCEPTION 'Catalog rate limit exceeded. Wait %s', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 5);
  END IF;

  SELECT COALESCE(epoch, 1) AS epoch, COALESCE(catalog_version, 1) AS catalog_version
  INTO v_meta
  FROM public.game_meta
  WHERE id = 1;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'linkid', p.linkid,
        'badgeId', p.badge_id,
        'questionPython', p.question_python,
        'questionCpp', p.question_cpp,
        'nextPuzzleId', p.next_puzzle_id,
        'requiresStartCode', p.requires_start_code OR (COALESCE(TRIM(p.start_code), '') <> ''),
        'startCodeDigest', CASE
          WHEN COALESCE(TRIM(p.start_code), '') <> ''
          THEN COALESCE(NULLIF(p.start_code_digest, ''), encode(digest(UPPER(TRIM(p.start_code)), 'sha256'), 'hex'))
          ELSE NULL
        END,
        'answerDigest', COALESCE(
          NULLIF(p.answer_digest, ''),
          encode(digest(UPPER(TRIM(p.answer)), 'sha256'), 'hex')
        ),
        'locationClue', p.location_clue,
        'level', p.level,
        'points', p.points,
        'hint', p.hint,
        'hasHint', p.has_hint,
        'hintPenalty', p.hint_penalty,
        'tabSwitchPenaltySeconds', p.tab_switch_penalty_seconds,
        'pokemonId', p.pokemon_id,
        'pokemonName', p.pokemon_name,
        'attackId', p.attack_id,
        'revealMode', p.reveal_mode,
        'mapReward', p.map_reward
      )
      ORDER BY p.id ASC
    ),
    '[]'::JSONB
  ) INTO v_puzzles
  FROM public.puzzles p;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'memeid', m.memeid,
        'ytlink', m.ytlink,
        'starttime', m.starttime,
        'endtime', m.endtime
      )
      ORDER BY m.memeid ASC
    ),
    '[]'::JSONB
  ) INTO v_memes
  FROM public.memes m;

  RETURN jsonb_build_object(
    'epoch', GREATEST(1, COALESCE(v_meta.epoch, 1)),
    'catalogVersion', GREATEST(1, COALESCE(v_meta.catalog_version, 1)),
    'puzzles', v_puzzles,
    'memes', v_memes
  );
END;
$$;

-- D2. Starter Pack Retrieval (Entry/Start-Key Puzzles + Memes Only — No Linked Downstream Puzzles)
CREATE OR REPLACE FUNCTION public.get_starter_puzzle_pack(
  p_tid TEXT DEFAULT '',
  p_session_id TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_rl_bucket TEXT;
  v_meta RECORD;
  v_puzzles JSONB;
  v_memes JSONB;
  v_rl JSONB;
BEGIN
  IF v_tid <> '' AND v_tid <> 'GUEST' AND v_tid <> 'EDGE_CACHE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.teams WHERE tid = v_tid)
       AND NOT EXISTS (SELECT 1 FROM public.teams WHERE UPPER(tid) = v_tid) THEN
      RAISE EXCEPTION 'Unauthorized team access';
    END IF;
  END IF;

  v_rl_bucket := 'starter:' || CASE
    WHEN v_tid = 'EDGE_CACHE' THEN 'edge:' || (floor(random() * 8)::INTEGER)::TEXT
    WHEN v_tid IN ('GUEST', '') AND COALESCE(TRIM(p_session_id), '') <> ''
      THEN 'guest:' || LEFT(encode(digest(TRIM(p_session_id), 'sha256'), 'hex'), 12)
    WHEN v_tid IN ('GUEST', '')
      THEN 'anon:' || (floor(random() * 16)::INTEGER)::TEXT
    ELSE v_tid
  END;
  v_rl := public._check_sliding_rate_limit(
    v_rl_bucket,
    60,
    CASE
      WHEN v_tid = 'EDGE_CACHE' THEN 600
      WHEN v_tid IN ('GUEST', '') THEN 40
      ELSE 25
    END
  );
  IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
    RAISE EXCEPTION 'Starter pack rate limit exceeded. Wait %s', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 5);
  END IF;

  SELECT COALESCE(epoch, 1) AS epoch, COALESCE(catalog_version, 1) AS catalog_version
  INTO v_meta
  FROM public.game_meta
  WHERE id = 1;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'linkid', p.linkid,
        'badgeId', p.badge_id,
        'questionPython', p.question_python,
        'questionCpp', p.question_cpp,
        'nextPuzzleId', p.next_puzzle_id,
        'requiresStartCode', p.requires_start_code OR (COALESCE(TRIM(p.start_code), '') <> ''),
        'startCodeDigest', CASE
          WHEN COALESCE(TRIM(p.start_code), '') <> ''
          THEN COALESCE(NULLIF(p.start_code_digest, ''), encode(digest(UPPER(TRIM(p.start_code)), 'sha256'), 'hex'))
          ELSE NULL
        END,
        'answerDigest', COALESCE(
          NULLIF(p.answer_digest, ''),
          encode(digest(UPPER(TRIM(p.answer)), 'sha256'), 'hex')
        ),
        'locationClue', p.location_clue,
        'level', p.level,
        'points', p.points,
        'hint', p.hint,
        'hasHint', p.has_hint,
        'hintPenalty', p.hint_penalty,
        'tabSwitchPenaltySeconds', p.tab_switch_penalty_seconds,
        'pokemonId', p.pokemon_id,
        'pokemonName', p.pokemon_name,
        'attackId', p.attack_id,
        'revealMode', p.reveal_mode,
        'mapReward', p.map_reward
      )
      ORDER BY p.id ASC
    ),
    '[]'::JSONB
  ) INTO v_puzzles
  FROM public.puzzles p
  WHERE p.requires_start_code = TRUE
     OR COALESCE(TRIM(p.start_code), '') <> ''
     OR NOT EXISTS (
       SELECT 1
       FROM public.puzzles parent
       WHERE parent.id <> p.id
         AND p.id = ANY(parent.next_puzzle_id)
     );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'memeid', m.memeid,
        'ytlink', m.ytlink,
        'starttime', m.starttime,
        'endtime', m.endtime
      )
      ORDER BY m.memeid ASC
    ),
    '[]'::JSONB
  ) INTO v_memes
  FROM public.memes m;

  RETURN jsonb_build_object(
    'epoch', GREATEST(1, COALESCE(v_meta.epoch, 1)),
    'catalogVersion', GREATEST(1, COALESCE(v_meta.catalog_version, 1)),
    'starterOnly', TRUE,
    'puzzles', v_puzzles,
    'memes', v_memes
  );
END;
$$;

-- D3. Linked Puzzle Pool Retrieval (Traverses next_puzzle_id Graph from Verified Start Root Only)
DROP FUNCTION IF EXISTS public.get_linked_puzzle_pool(INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_linked_puzzle_pool(INTEGER, TEXT, TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.get_linked_puzzle_pool(
  p_root_id BIGINT,
  p_start_code TEXT DEFAULT '',
  p_tid TEXT DEFAULT '',
  p_session_id TEXT DEFAULT '',
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_start_code TEXT := UPPER(TRIM(COALESCE(p_start_code, '')));
  v_rl_bucket TEXT;
  v_root RECORD;
  v_expected_digest TEXT;
  v_meta RECORD;
  v_puzzles JSONB;
  v_rl JSONB;
BEGIN
  IF p_root_id IS NULL OR p_root_id < 1 THEN
    RAISE EXCEPTION 'Valid root puzzle ID is required';
  END IF;

  IF v_tid <> '' AND v_tid <> 'GUEST' AND v_tid <> 'EDGE_CACHE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.teams WHERE tid = v_tid)
       AND NOT EXISTS (SELECT 1 FROM public.teams WHERE UPPER(tid) = v_tid) THEN
      RAISE EXCEPTION 'Unauthorized team access';
    END IF;
  END IF;

  SELECT id, start_code, start_code_digest, requires_start_code
  INTO v_root
  FROM public.puzzles
  WHERE id = p_root_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Root puzzle not found';
  END IF;

  v_rl_bucket := 'pool:' ||
    CASE
      WHEN v_tid = 'EDGE_CACHE' THEN 'edge:' || (floor(random() * 8)::INTEGER)::TEXT
      WHEN v_tid IN ('GUEST', '') AND COALESCE(TRIM(p_session_id), '') <> ''
        THEN 'guest:' || LEFT(encode(digest(TRIM(p_session_id), 'sha256'), 'hex'), 12)
      WHEN v_tid IN ('GUEST', '')
        THEN 'anon:' || (floor(random() * 16)::INTEGER)::TEXT
      ELSE v_tid
    END || ':' || p_root_id::TEXT;
  v_rl := public._check_sliding_rate_limit(
    v_rl_bucket,
    60,
    CASE WHEN v_tid = 'EDGE_CACHE' THEN 600 ELSE 60 END
  );
  IF COALESCE((v_rl->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
    RAISE EXCEPTION 'Linked puzzle pool rate limit exceeded. Wait %s', COALESCE((v_rl->>'retry_after_seconds')::INTEGER, 5);
  END IF;

  IF v_root.requires_start_code OR COALESCE(TRIM(v_root.start_code), '') <> '' THEN
    v_expected_digest := LOWER(COALESCE(
      NULLIF(v_root.start_code_digest, ''),
      CASE
        WHEN COALESCE(TRIM(v_root.start_code), '') <> ''
        THEN encode(digest(UPPER(TRIM(v_root.start_code)), 'sha256'), 'hex')
        ELSE ''
      END
    ));
    IF v_expected_digest = '' THEN
      RAISE EXCEPTION 'Start code is not configured for this puzzle';
    END IF;

    IF v_start_code <> '' THEN
      IF encode(digest(v_start_code, 'sha256'), 'hex') <> v_expected_digest THEN
        RAISE EXCEPTION 'Invalid start code';
      END IF;
    ELSE
      IF v_tid IN ('', 'GUEST', 'EDGE_CACHE') THEN
        RAISE EXCEPTION 'A verified team start code is required';
      END IF;
      PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);
      IF NOT EXISTS (
        SELECT 1
        FROM public.team_progress tp
        WHERE tp.tid = v_tid
          AND tp.epoch = (SELECT COALESCE(epoch, 1) FROM public.game_meta WHERE id = 1)
          AND (
            (tp.starter_root_id = p_root_id AND tp.starter_key_digest = v_expected_digest)
            OR p_root_id = ANY(tp.solved)
            OR EXISTS (
              SELECT 1
              FROM public.puzzles rp
              WHERE rp.id = p_root_id
                AND (tp.solved && rp.next_puzzle_id OR tp.unlocked && rp.next_puzzle_id)
            )
          )
      ) THEN
        RAISE EXCEPTION 'Start code has not been verified for this team';
      END IF;
    END IF;
  ELSE
    -- Intermediate/downstream nodes without their own start code cannot be scraped anonymously.
    IF EXISTS (
      SELECT 1
      FROM public.puzzles parent
      WHERE parent.id <> p_root_id
        AND p_root_id = ANY(parent.next_puzzle_id)
    ) THEN
      IF v_tid IN ('', 'GUEST', 'EDGE_CACHE') THEN
        RAISE EXCEPTION 'Team session required for downstream puzzle pool';
      END IF;
      PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);
      IF NOT EXISTS (
        SELECT 1
        FROM public.team_progress tp
        WHERE tp.tid = v_tid
          AND tp.epoch = (SELECT COALESCE(epoch, 1) FROM public.game_meta WHERE id = 1)
          AND (p_root_id = ANY(tp.unlocked) OR p_root_id = ANY(tp.solved))
      ) THEN
        RAISE EXCEPTION 'Puzzle pool is locked for this team';
      END IF;
    END IF;
  END IF;

  SELECT COALESCE(epoch, 1) AS epoch, COALESCE(catalog_version, 1) AS catalog_version
  INTO v_meta
  FROM public.game_meta
  WHERE id = 1;

  WITH RECURSIVE linked AS (
    SELECT p.id
    FROM public.puzzles p
    WHERE p.id = p_root_id
    UNION
    SELECT child.id
    FROM linked l
    JOIN public.puzzles parent ON parent.id = l.id
    JOIN public.puzzles child ON child.id = ANY(parent.next_puzzle_id)
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'linkid', p.linkid,
        'badgeId', p.badge_id,
        'questionPython', p.question_python,
        'questionCpp', p.question_cpp,
        'nextPuzzleId', p.next_puzzle_id,
        'requiresStartCode', p.requires_start_code OR (COALESCE(TRIM(p.start_code), '') <> ''),
        'startCodeDigest', CASE
          WHEN COALESCE(TRIM(p.start_code), '') <> ''
          THEN COALESCE(NULLIF(p.start_code_digest, ''), encode(digest(UPPER(TRIM(p.start_code)), 'sha256'), 'hex'))
          ELSE NULL
        END,
        'answerDigest', COALESCE(
          NULLIF(p.answer_digest, ''),
          encode(digest(UPPER(TRIM(p.answer)), 'sha256'), 'hex')
        ),
        'locationClue', p.location_clue,
        'level', p.level,
        'points', p.points,
        'hint', p.hint,
        'hasHint', p.has_hint,
        'hintPenalty', p.hint_penalty,
        'tabSwitchPenaltySeconds', p.tab_switch_penalty_seconds,
        'pokemonId', p.pokemon_id,
        'pokemonName', p.pokemon_name,
        'attackId', p.attack_id,
        'revealMode', p.reveal_mode,
        'mapReward', p.map_reward
      )
      ORDER BY p.id ASC
    ),
    '[]'::JSONB
  ) INTO v_puzzles
  FROM public.puzzles p
  JOIN linked l ON l.id = p.id;

  RETURN jsonb_build_object(
    'epoch', GREATEST(1, COALESCE(v_meta.epoch, 1)),
    'catalogVersion', GREATEST(1, COALESCE(v_meta.catalog_version, 1)),
    'rootPuzzleId', p_root_id,
    'puzzles', v_puzzles
  );
END;
$$;

-- E. Bulk Authoritative Submission Sync RPC (Idempotent + Partial Batch Failure Support)
CREATE OR REPLACE FUNCTION public._assert_team_session(
  p_tid TEXT,
  p_session_id TEXT,
  p_session_token TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := LOWER(TRIM(COALESCE(p_session_id, '')));
  v_token TEXT := LOWER(TRIM(COALESCE(p_session_token, '')));
BEGIN
  IF v_tid = '' OR v_sid = '' OR v_token = '' THEN
    RAISE EXCEPTION 'Unauthorized team session';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.team_sessions s
    JOIN public.teams t ON t.tid = s.tid
    WHERE s.tid = v_tid
      AND s.session_id = v_sid
      AND s.expires_at > NOW()
      AND s.token_digest = encode(digest(v_token, 'sha256'), 'hex')
      AND COALESCE(t.is_blocked, FALSE) = FALSE
      AND LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = v_sid
  ) THEN
    RAISE EXCEPTION 'Unauthorized team session';
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.sync_submission_batch(JSONB);
CREATE OR REPLACE FUNCTION public.sync_submission_batch(
  p_submissions JSONB,
  p_session_id TEXT DEFAULT '',
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item JSONB;
  v_results JSONB := '[]'::JSONB;
  v_sub_id TEXT;
  v_tid TEXT;
  v_action TEXT;
  v_puzzle_id BIGINT;
  v_epoch INTEGER;
  v_puzzle RECORD;
  v_prog RECORD;
  v_submitted_answer TEXT;
  v_already_exists BOOLEAN;
  v_is_repeat BOOLEAN;
  v_is_exit BOOLEAN;
  v_points_delta NUMERIC(10,2);
  v_next_solved BIGINT[];
  v_next_unlocked BIGINT[];
  v_next_hints BIGINT[];
  v_next_score NUMERIC(10,2);
  v_unit_penalty NUMERIC(10,2);
  v_existing_lost NUMERIC(10,2);
  v_existing_wrong INTEGER;
  v_wrong_attempts INTEGER;
  v_total_lost NUMERIC(10,2);
  v_unapplied_lost NUMERIC(10,2);
  v_net_puzzle_pts NUMERIC(10,2);
  v_already_solved BOOLEAN;
  v_same_epoch BOOLEAN;
  v_solve_seconds INTEGER;
  v_next_solve_seconds INTEGER;
  v_starter_unlocked BIGINT[] := NULL;
  v_lvl_tag TEXT;
  v_anchor_id TEXT;
  v_start_code TEXT;
  v_start_code_validated BOOLEAN := FALSE;
  v_expected_start_digest TEXT;
BEGIN
  IF p_submissions IS NULL OR jsonb_typeof(p_submissions) <> 'array' THEN
    RETURN '[]'::JSONB;
  END IF;
  IF jsonb_array_length(p_submissions) > 100 THEN
    RAISE EXCEPTION 'Submission batch too large';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_submissions) LOOP
    v_sub_id := TRIM(COALESCE(v_item->>'submissionId', ''));
    v_tid := UPPER(TRIM(COALESCE(v_item->>'tid', '')));
    v_action := UPPER(TRIM(COALESCE(v_item->>'action', 'SOLVED')));
    v_puzzle_id := COALESCE((v_item->>'puzzleId')::BIGINT, 0);
    v_epoch := GREATEST(1, COALESCE((v_item->>'epoch')::INTEGER, 1));
    v_start_code_validated := FALSE;
    v_expected_start_digest := '';

    BEGIN
      IF v_sub_id = '' OR v_tid = '' THEN
        v_results := v_results || jsonb_build_object(
          'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Missing submissionId or tid'
        );
        CONTINUE;
      END IF;

      BEGIN
        PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);
      EXCEPTION WHEN OTHERS THEN
        v_results := v_results || jsonb_build_object(
          'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Unauthorized team session'
        );
        CONTINUE;
      END;

      -- Ownership validation (PK fast-path first)
      IF NOT EXISTS (SELECT 1 FROM public.teams WHERE tid = v_tid)
         AND NOT EXISTS (SELECT 1 FROM public.teams WHERE UPPER(tid) = v_tid) THEN
        v_results := v_results || jsonb_build_object(
          'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Unknown team ID'
        );
        CONTINUE;
      END IF;

      -- Idempotency check
      SELECT EXISTS (
        SELECT 1 FROM public.puzzle_logs WHERE submission_id = v_sub_id
      ) INTO v_already_exists;

      IF v_already_exists THEN
        SELECT score, solved, unlocked, total_solve_seconds
        INTO v_prog
        FROM public.team_progress
        WHERE tid = v_tid AND epoch = v_epoch;
        IF FOUND THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id,
            'ok', TRUE,
            'duplicate', TRUE,
            'score', v_prog.score,
            'solved', v_prog.solved,
            'unlocked', v_prog.unlocked,
            'totalSolveSeconds', COALESCE(v_prog.total_solve_seconds, 0)
          );
        ELSE
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', TRUE, 'duplicate', TRUE
          );
        END IF;
        CONTINUE;
      END IF;

      IF v_action = 'SOLVED' THEN
        SELECT id, linkid, answer, start_code, start_code_digest, requires_start_code, level, points, reveal_mode, next_puzzle_id
        INTO v_puzzle
        FROM public.puzzles
        WHERE id = v_puzzle_id;
        IF NOT FOUND THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Puzzle not found'
          );
          CONTINUE;
        END IF;

        -- Server-side authoritative answer check when submittedAnswer is provided (EXITT bypasses with 3x penalty)
        v_submitted_answer := UPPER(TRIM(COALESCE(v_item->>'submittedAnswer', '')));
        v_is_exit := COALESCE((v_item->>'isExit')::BOOLEAN, FALSE) OR (v_submitted_answer = 'EXITT');
        IF v_is_exit AND (
          LOWER(TRIM(COALESCE(v_puzzle.reveal_mode, ''))) IN (
            'mini_celebration', 'minicelebration', 'mini', 'anar', 'mini_celeb',
            'map_celebration', 'mapcelebration', 'map_celeb', 'map_celebrate',
            'end_celebration', 'endcelebration', 'isendcelebration', 'is_end_celebration', 'end', 'end_celeb'
          )
          OR (
            LOWER(TRIM(COALESCE(v_puzzle.reveal_mode, ''))) = ''
            AND NOT COALESCE(v_puzzle.requires_start_code, FALSE)
            AND COALESCE(TRIM(v_puzzle.start_code), '') = ''
            AND COALESCE(array_length(v_puzzle.next_puzzle_id, 1), 0) = 0
          )
        ) THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'EXITT is disabled for this puzzle'
          );
          CONTINUE;
        END IF;
        IF NOT v_is_exit AND v_submitted_answer = '' THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Answer is required'
          );
          CONTINUE;
        END IF;
        IF NOT v_is_exit AND v_submitted_answer <> UPPER(TRIM(COALESCE(v_puzzle.answer, ''))) THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Server answer verification failed'
          );
          CONTINUE;
        END IF;

        IF v_starter_unlocked IS NULL THEN
          SELECT ARRAY(
            SELECT DISTINCT p.id
            FROM public.puzzles p
            WHERE p.requires_start_code = TRUE
               OR COALESCE(TRIM(p.start_code), '') <> ''
               OR NOT EXISTS (
                 SELECT 1 FROM public.puzzles parent
                 WHERE parent.id <> p.id AND p.id = ANY(parent.next_puzzle_id)
               )
            ORDER BY p.id
          ) INTO v_starter_unlocked;
        END IF;

        v_solve_seconds := LEAST(86400, GREATEST(0, COALESCE((v_item->>'solveSeconds')::INTEGER, 0)));

        v_lvl_tag := CASE
          WHEN v_puzzle.level = 2 THEN 'L2'
          WHEN v_puzzle.level = 3 THEN 'L3'
          ELSE 'L1'
        END;

        SELECT
          epoch,
          solved,
          unlocked,
          hints_used,
          score,
          total_solve_seconds,
          starter_root_id,
          starter_key_digest
        INTO v_prog
        FROM public.team_progress
        WHERE tid = v_tid
        FOR UPDATE;
        v_same_epoch := FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch;

        IF v_same_epoch THEN
          IF NOT COALESCE(v_puzzle_id = ANY(COALESCE(v_prog.unlocked, '{}'::BIGINT[])), FALSE) THEN
            v_results := v_results || jsonb_build_object(
              'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Puzzle is not unlocked for this team'
            );
            CONTINUE;
          END IF;
        ELSIF NOT COALESCE(v_puzzle_id = ANY(COALESCE(v_starter_unlocked, '{}'::BIGINT[])), FALSE) THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Puzzle is not an available starting puzzle'
          );
          CONTINUE;
        END IF;

        IF v_puzzle.requires_start_code OR COALESCE(TRIM(v_puzzle.start_code), '') <> '' THEN
          v_expected_start_digest := LOWER(COALESCE(
            NULLIF(v_puzzle.start_code_digest, ''),
            CASE WHEN COALESCE(TRIM(v_puzzle.start_code), '') <> ''
              THEN encode(digest(UPPER(TRIM(v_puzzle.start_code)), 'sha256'), 'hex')
              ELSE ''
            END
          ));
          IF v_expected_start_digest = '' THEN
            v_results := v_results || jsonb_build_object(
              'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Start code is not configured for this puzzle'
            );
            CONTINUE;
          END IF;

          IF v_same_epoch
             AND v_prog.starter_root_id = v_puzzle_id
             AND v_prog.starter_key_digest = v_expected_start_digest THEN
            v_start_code_validated := FALSE;
          ELSE
            v_start_code := UPPER(TRIM(COALESCE(v_item->>'starterCode', '')));
            IF v_start_code = '' OR encode(digest(v_start_code, 'sha256'), 'hex') <> v_expected_start_digest THEN
              v_results := v_results || jsonb_build_object(
                'submissionId', v_sub_id, 'ok', FALSE, 'error', 'Start code verification failed'
              );
              CONTINUE;
            END IF;
            v_start_code_validated := TRUE;
          END IF;
        END IF;

        v_is_repeat := COALESCE((v_item->>'repeat')::BOOLEAN, FALSE);
        IF v_same_epoch THEN
          v_is_repeat := v_puzzle_id = ANY(v_prog.solved);
          v_next_solved := CASE
            WHEN v_is_repeat THEN v_prog.solved
            ELSE ARRAY(SELECT DISTINCT x FROM UNNEST(v_prog.solved || v_puzzle_id) AS x ORDER BY x)
          END;
          v_next_hints := v_prog.hints_used;
          v_next_solve_seconds := GREATEST(0, COALESCE(v_prog.total_solve_seconds, 0)) + v_solve_seconds;
        ELSE
          v_is_repeat := FALSE;
          v_next_solved := ARRAY[v_puzzle_id];
          v_next_hints := '{}'::BIGINT[];
          v_next_solve_seconds := v_solve_seconds;
        END IF;

        v_anchor_id := TRIM(COALESCE(v_item->>'logId', ''));
        IF v_is_repeat THEN
          IF v_anchor_id = '' OR v_anchor_id !~ ('^' || v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT || '_(rep|repeat|exit)_[A-Za-z0-9_:-]+$') THEN
            v_anchor_id := v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT || CASE WHEN v_is_exit THEN '_exit_' ELSE '_repeat_' END || v_sub_id;
          END IF;
        ELSE
          v_anchor_id := v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT;
        END IF;

        v_existing_lost := 0;
        v_existing_wrong := 0;
        SELECT
          COALESCE(points_lost, 0),
          COALESCE(wrong_attempts, 0)
        INTO v_existing_lost, v_existing_wrong
        FROM public.puzzle_logs
        WHERE id = v_anchor_id AND epoch = v_epoch;
        v_existing_lost := COALESCE(v_existing_lost, 0);
        v_existing_wrong := COALESCE(v_existing_wrong, 0);

        IF v_is_exit AND (
          CASE WHEN v_same_epoch THEN COALESCE(v_prog.score, 0) ELSE 0::NUMERIC END
        ) < ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC * 3.0, 2) THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', FALSE, 'error', 'EXITT requires at least 3x puzzle points'
          );
          CONTINUE;
        END IF;

        v_wrong_attempts := GREATEST(
          v_existing_wrong,
          LEAST(10000, GREATEST(0, COALESCE((v_item->>'wrongAttempts')::INTEGER, 0)))
        );
        v_unit_penalty := ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC / 50.0, 2);
        v_total_lost := CASE
          WHEN v_is_exit THEN ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC * 3.0, 2)
          WHEN v_is_repeat THEN GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2)
          ELSE LEAST(
            GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2),
            ROUND(v_wrong_attempts * v_unit_penalty, 2)
          )
        END;
        v_unapplied_lost := CASE
          WHEN v_is_repeat OR v_is_exit THEN 0::NUMERIC(10,2)
          ELSE GREATEST(0::NUMERIC(10,2), ROUND(v_total_lost - v_existing_lost, 2))
        END;
        v_points_delta := CASE
          WHEN v_is_exit THEN ROUND(-v_total_lost + v_existing_lost, 2)
          WHEN v_is_repeat THEN ROUND(-v_total_lost + v_existing_lost, 2)
          ELSE ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC - v_unapplied_lost, 2)
        END;
        v_net_puzzle_pts := CASE
          WHEN v_is_exit THEN -v_total_lost
          WHEN v_is_repeat THEN -GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2)
          ELSE ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC - v_total_lost, 2)
        END;
        v_next_score := ROUND(
          (CASE WHEN v_same_epoch THEN COALESCE(v_prog.score, 0) ELSE 0::NUMERIC END) + v_points_delta,
          2
        );

        SELECT ARRAY(
          SELECT DISTINCT u FROM (
            SELECT UNNEST(COALESCE(v_starter_unlocked, '{}'::BIGINT[])) AS u
            UNION
            SELECT UNNEST(p2.next_puzzle_id) AS u
            FROM public.puzzles p2
            WHERE p2.id = ANY(v_next_solved)
            UNION
            SELECT UNNEST(v_next_solved) AS u
          ) sub
          WHERE u IS NOT NULL AND u > 0
          ORDER BY u
        ) INTO v_next_unlocked;

        INSERT INTO public.team_progress (
          tid, team_name, email, mission, language, session_id, starter_root_id, starter_key_digest,
          score, solved, unlocked, hints_used, current_puzzle, tab_switches, total_solve_seconds,
          epoch, registered_at, updated_at
        ) VALUES (
          v_tid,
          COALESCE(v_item->>'teamName', v_tid),
          NULLIF(LOWER(TRIM(COALESCE(v_item->>'email', ''))), ''),
          COALESCE(v_item->>'mission', ''),
          COALESCE(v_item->>'language', 'PYTHON'),
          COALESCE(v_item->>'sessionId', ''),
          CASE WHEN v_start_code_validated THEN v_puzzle_id ELSE 0 END,
          CASE WHEN v_start_code_validated THEN v_expected_start_digest ELSE '' END,
          v_next_score,
          v_next_solved,
          v_next_unlocked,
          COALESCE(v_next_hints, '{}'::BIGINT[]),
          v_puzzle_id,
          LEAST(100000, GREATEST(0, COALESCE((v_item->>'tabSwitchesTotal')::INTEGER, 0))),
          v_next_solve_seconds,
          v_epoch,
          NOW(),
          NOW()
        )
        ON CONFLICT (tid) DO UPDATE SET
          team_name = EXCLUDED.team_name,
          email = COALESCE(EXCLUDED.email, public.team_progress.email),
          mission = EXCLUDED.mission,
          language = EXCLUDED.language,
          session_id = EXCLUDED.session_id,
          starter_root_id = CASE WHEN v_start_code_validated THEN v_puzzle_id ELSE public.team_progress.starter_root_id END,
          starter_key_digest = CASE WHEN v_start_code_validated THEN v_expected_start_digest ELSE public.team_progress.starter_key_digest END,
          score = v_next_score,
          solved = v_next_solved,
          unlocked = v_next_unlocked,
          hints_used = CASE
            WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.hints_used
            ELSE '{}'::BIGINT[]
          END,
          current_puzzle = v_puzzle_id,
          tab_switches = CASE
            WHEN public.team_progress.epoch = v_epoch
            THEN GREATEST(public.team_progress.tab_switches, EXCLUDED.tab_switches)
            ELSE EXCLUDED.tab_switches
          END,
          total_solve_seconds = v_next_solve_seconds,
          timer_started_at = CASE
            WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_started_at
            ELSE 0
          END,
          timer_offset_seconds = CASE
            WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_offset_seconds
            ELSE 0
          END,
          timer_session = CASE
            WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_session
            ELSE 0
          END,
          epoch = v_epoch,
          updated_at = NOW();

        INSERT INTO public.puzzle_logs (
          id, submission_id, action, level, tid, team_name, email, mission, language, session_id,
          puzzle_id, linkid, status, wrong_attempts, tab_switches, hint_used, scan_count,
          points_earned, points_lost, points, total_score, solve_seconds, unlocked_puzzles, solved_puzzles,
          epoch, client_timestamp, last_active, registered_at
        ) VALUES (
          v_anchor_id,
          v_sub_id,
          'SUMMARY',
          v_lvl_tag,
          v_tid,
          COALESCE(v_item->>'teamName', v_tid),
          NULLIF(LOWER(TRIM(COALESCE(v_item->>'email', ''))), ''),
          COALESCE(v_item->>'mission', ''),
          COALESCE(v_item->>'language', 'PYTHON'),
          COALESCE(v_item->>'sessionId', ''),
          v_puzzle_id,
          COALESCE(v_puzzle.linkid, ''),
          CASE WHEN v_is_exit THEN 'EXIT' WHEN v_is_repeat THEN 'REPEAT_SOLVE' ELSE 'SOLVED' END,
          v_wrong_attempts,
          GREATEST(0, COALESCE((v_item->>'tabSwitches')::INTEGER, 0)),
          COALESCE((v_item->>'hintUsed')::BOOLEAN, FALSE),
          GREATEST(0, COALESCE((v_item->>'scanCount')::INTEGER, 0)),
          CASE WHEN v_is_exit OR v_is_repeat THEN 0 ELSE GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2) END,
          v_total_lost,
          v_net_puzzle_pts,
          v_next_score,
          v_solve_seconds,
          array_to_string(v_next_unlocked, ','),
          array_to_string(v_next_solved, ','),
          v_epoch,
          COALESCE((v_item->>'clientTimestamp')::TIMESTAMPTZ, NOW()),
          NOW(),
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          submission_id = CASE
            WHEN EXCLUDED.epoch >= public.puzzle_logs.epoch THEN EXCLUDED.submission_id
            ELSE public.puzzle_logs.submission_id
          END,
          email = COALESCE(EXCLUDED.email, public.puzzle_logs.email),
          client_timestamp = CASE
            WHEN EXCLUDED.epoch >= public.puzzle_logs.epoch THEN EXCLUDED.client_timestamp
            ELSE public.puzzle_logs.client_timestamp
          END,
          status = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.status
            WHEN public.puzzle_logs.status IN ('SOLVED', 'EXIT') AND EXCLUDED.status NOT IN ('REPEAT_SOLVE', 'EXIT') THEN public.puzzle_logs.status
            ELSE EXCLUDED.status
          END,
          wrong_attempts = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.wrong_attempts
            ELSE GREATEST(public.puzzle_logs.wrong_attempts, EXCLUDED.wrong_attempts)
          END,
          tab_switches = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.tab_switches
            ELSE GREATEST(public.puzzle_logs.tab_switches, EXCLUDED.tab_switches)
          END,
          hint_used = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.hint_used
            ELSE public.puzzle_logs.hint_used OR EXCLUDED.hint_used
          END,
          points_earned = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.points_earned
            WHEN EXCLUDED.status IN ('REPEAT_SOLVE', 'EXIT') THEN 0::NUMERIC(10,2)
            ELSE GREATEST(public.puzzle_logs.points_earned, EXCLUDED.points_earned)
          END,
          points_lost = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.points_lost
            ELSE GREATEST(public.puzzle_logs.points_lost, EXCLUDED.points_lost)
          END,
          points = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.points
            WHEN public.puzzle_logs.status = 'SOLVED' THEN public.puzzle_logs.points
            ELSE EXCLUDED.points
          END,
          total_score = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.total_score
            WHEN EXCLUDED.status IN ('REPEAT_SOLVE', 'EXIT') THEN EXCLUDED.total_score
            ELSE GREATEST(public.puzzle_logs.total_score, EXCLUDED.total_score)
          END,
          solve_seconds = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.solve_seconds
            WHEN public.puzzle_logs.status = 'SOLVED' AND public.puzzle_logs.solve_seconds > 0 THEN public.puzzle_logs.solve_seconds
            ELSE EXCLUDED.solve_seconds
          END,
          unlocked_puzzles = EXCLUDED.unlocked_puzzles,
          solved_puzzles = EXCLUDED.solved_puzzles,
          epoch = GREATEST(public.puzzle_logs.epoch, EXCLUDED.epoch),
          last_active = NOW();

        v_results := v_results || jsonb_build_object(
          'submissionId', v_sub_id,
          'ok', TRUE,
          'duplicate', FALSE,
          'score', v_next_score,
          'solved', v_next_solved,
          'unlocked', v_next_unlocked,
          'totalSolveSeconds', v_next_solve_seconds
        );
      ELSE
        -- Telemetry / Repeat Entry (-1x) / Wrong Attempt (points / 50 deduction) / Penalty / Hint / Abandon event
        v_lvl_tag := COALESCE(NULLIF(UPPER(v_item->>'levelTag'), ''), 'L1');
        v_anchor_id := COALESCE(
          NULLIF(v_item->>'logId', ''),
          CASE WHEN v_puzzle_id > 0 THEN v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT ELSE v_sub_id END
        );

        v_wrong_attempts := LEAST(10000, GREATEST(0, COALESCE((v_item->>'wrongAttempts')::INTEGER, 0)));
        v_total_lost := 0;
        v_next_score := COALESCE((v_item->>'totalScore')::NUMERIC(10,2), 0);

        IF v_action IN ('REPEAT_ENTRY', 'QR_SCANNED')
           AND UPPER(COALESCE(v_item->>'status', '')) = 'REPEAT_SOLVE'
           AND v_puzzle_id > 0 THEN
          SELECT id, linkid, level, points
          INTO v_puzzle
          FROM public.puzzles
          WHERE id = v_puzzle_id;
          IF FOUND THEN
            v_lvl_tag := CASE
              WHEN v_puzzle.level = 2 THEN 'L2'
              WHEN v_puzzle.level = 3 THEN 'L3'
              ELSE 'L1'
            END;
            v_anchor_id := TRIM(COALESCE(v_item->>'logId', ''));
            IF v_anchor_id = '' OR v_anchor_id !~ ('^' || v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT || '_(rep|repeat|exit)_[A-Za-z0-9_:-]+$') THEN
              v_anchor_id := v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT || '_rep_' || v_sub_id;
            END IF;

            SELECT epoch, solved, unlocked, score, total_solve_seconds
            INTO v_prog
            FROM public.team_progress
            WHERE tid = v_tid
            FOR UPDATE;
            v_same_epoch := FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch;
            v_already_solved := v_same_epoch AND (v_puzzle_id = ANY(v_prog.solved));

            SELECT COALESCE(points_lost, 0)
            INTO v_existing_lost
            FROM public.puzzle_logs
            WHERE id = v_anchor_id AND epoch = v_epoch;
            v_existing_lost := COALESCE(v_existing_lost, 0);

            IF v_already_solved THEN
              v_total_lost := GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2);
              v_unapplied_lost := GREATEST(0::NUMERIC(10,2), ROUND(v_total_lost - v_existing_lost, 2));
              v_next_score := ROUND(COALESCE(v_prog.score, 0) - v_unapplied_lost, 2);
              UPDATE public.team_progress SET
                score = v_next_score,
                current_puzzle = v_puzzle_id,
                updated_at = NOW()
              WHERE tid = v_tid AND epoch = v_epoch;
            ELSE
              v_total_lost := v_existing_lost;
              IF v_same_epoch THEN
                v_next_score := COALESCE(v_prog.score, v_next_score);
              END IF;
            END IF;
          END IF;
        ELSIF v_action = 'WRONG_ATTEMPT' AND v_puzzle_id > 0 THEN
          SELECT id, linkid, level, points
          INTO v_puzzle
          FROM public.puzzles
          WHERE id = v_puzzle_id;
          IF FOUND THEN
            v_lvl_tag := CASE
              WHEN v_puzzle.level = 2 THEN 'L2'
              WHEN v_puzzle.level = 3 THEN 'L3'
              ELSE 'L1'
            END;
            v_anchor_id := v_lvl_tag || '_' || v_tid || '_P' || v_puzzle_id::TEXT;

            SELECT epoch, solved, unlocked, score
            INTO v_prog
            FROM public.team_progress
            WHERE tid = v_tid
            FOR UPDATE;
            v_same_epoch := FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch;
            v_already_solved := v_same_epoch AND (v_puzzle_id = ANY(v_prog.solved));

            SELECT
              COALESCE(points_lost, 0),
              COALESCE(wrong_attempts, 0)
            INTO v_existing_lost, v_existing_wrong
            FROM public.puzzle_logs
            WHERE id = v_anchor_id AND epoch = v_epoch;
            v_existing_lost := COALESCE(v_existing_lost, 0);
            v_existing_wrong := COALESCE(v_existing_wrong, 0);
            v_wrong_attempts := GREATEST(v_existing_wrong, v_wrong_attempts);
            v_unit_penalty := ROUND(GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC / 50.0, 2);

            IF v_starter_unlocked IS NULL THEN
              SELECT ARRAY(
                SELECT DISTINCT p.id
                FROM public.puzzles p
                WHERE p.requires_start_code = TRUE
                   OR COALESCE(TRIM(p.start_code), '') <> ''
                   OR NOT EXISTS (
                     SELECT 1 FROM public.puzzles parent
                     WHERE parent.id <> p.id AND p.id = ANY(parent.next_puzzle_id)
                   )
                ORDER BY p.id
              ) INTO v_starter_unlocked;
            END IF;

            IF NOT v_already_solved
               AND v_unit_penalty > 0
               AND v_wrong_attempts > 0
               AND (
                 (v_same_epoch AND v_puzzle_id = ANY(COALESCE(v_prog.unlocked, '{}'::BIGINT[])))
                 OR (NOT v_same_epoch AND v_puzzle_id = ANY(COALESCE(v_starter_unlocked, '{}'::BIGINT[])))
               ) THEN
              v_total_lost := LEAST(
                GREATEST(0, COALESCE(v_puzzle.points, 0))::NUMERIC(10,2),
                ROUND(v_wrong_attempts * v_unit_penalty, 2)
              );
              v_unapplied_lost := GREATEST(0::NUMERIC(10,2), ROUND(v_total_lost - v_existing_lost, 2));
              v_next_score := ROUND(
                (CASE WHEN v_same_epoch THEN COALESCE(v_prog.score, 0) ELSE 0::NUMERIC END) - v_unapplied_lost,
                2
              );
              v_next_unlocked := COALESCE(v_starter_unlocked, '{}'::BIGINT[]);

              INSERT INTO public.team_progress (
                tid, team_name, email, mission, language, session_id, score, solved, unlocked,
                hints_used, current_puzzle, tab_switches, total_solve_seconds, epoch, registered_at, updated_at
              ) VALUES (
                v_tid,
                COALESCE(v_item->>'teamName', v_tid),
                NULLIF(LOWER(TRIM(COALESCE(v_item->>'email', ''))), ''),
                COALESCE(v_item->>'mission', ''),
                COALESCE(v_item->>'language', 'PYTHON'),
                COALESCE(v_item->>'sessionId', ''),
                v_next_score,
                '{}'::BIGINT[],
                v_next_unlocked,
                '{}'::BIGINT[],
                v_puzzle_id,
                LEAST(100000, GREATEST(0, COALESCE((v_item->>'tabSwitchesTotal')::INTEGER, 0))),
                0,
                v_epoch,
                NOW(),
                NOW()
              )
              ON CONFLICT (tid) DO UPDATE SET
                score = v_next_score,
                solved = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.solved
                  ELSE '{}'::BIGINT[]
                END,
                unlocked = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.unlocked
                  ELSE EXCLUDED.unlocked
                END,
                hints_used = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.hints_used
                  ELSE '{}'::BIGINT[]
                END,
                tab_switches = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.tab_switches
                  ELSE EXCLUDED.tab_switches
                END,
                total_solve_seconds = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.total_solve_seconds
                  ELSE 0
                END,
                starter_root_id = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.starter_root_id
                  ELSE 0
                END,
                starter_key_digest = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.starter_key_digest
                  ELSE ''
                END,
                timer_started_at = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_started_at
                  ELSE 0
                END,
                timer_offset_seconds = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_offset_seconds
                  ELSE 0
                END,
                timer_session = CASE
                  WHEN public.team_progress.epoch = v_epoch THEN public.team_progress.timer_session
                  ELSE 0
                END,
                epoch = v_epoch,
                updated_at = NOW();
            ELSE
              v_total_lost := v_existing_lost;
              IF v_same_epoch THEN
                v_next_score := COALESCE(v_prog.score, v_next_score);
              END IF;
            END IF;
          END IF;
        ELSE
          SELECT COALESCE(score, v_next_score)
          INTO v_next_score
          FROM public.team_progress
          WHERE tid = v_tid AND epoch = v_epoch;
          v_next_score := COALESCE(v_next_score, COALESCE((v_item->>'totalScore')::NUMERIC(10,2), 0));
        END IF;

        INSERT INTO public.puzzle_logs (
          id, submission_id, action, level, tid, team_name, email, mission, language, session_id,
          puzzle_id, linkid, status, wrong_attempts, tab_switches, hint_used, scan_count,
          points_lost, points, total_score, unlocked_puzzles, epoch, client_timestamp, last_active, registered_at
        ) VALUES (
          v_anchor_id,
          v_sub_id,
          'SUMMARY',
          v_lvl_tag,
          v_tid,
          COALESCE(v_item->>'teamName', v_tid),
          NULLIF(LOWER(TRIM(COALESCE(v_item->>'email', ''))), ''),
          COALESCE(v_item->>'mission', ''),
          COALESCE(v_item->>'language', 'PYTHON'),
          COALESCE(v_item->>'sessionId', ''),
          v_puzzle_id,
          COALESCE(v_item->>'linkid', ''),
          COALESCE(NULLIF(v_item->>'status', ''), 'UNSOLVED'),
          v_wrong_attempts,
          GREATEST(0, COALESCE((v_item->>'tabSwitches')::INTEGER, 0)),
          COALESCE((v_item->>'hintUsed')::BOOLEAN, FALSE),
          GREATEST(0, COALESCE((v_item->>'scanCount')::INTEGER, 0)),
          v_total_lost,
          CASE WHEN v_total_lost > 0 THEN -v_total_lost ELSE 0::NUMERIC(10,2) END,
          v_next_score,
          COALESCE(v_item->>'unlockedPuzzles', ''),
          v_epoch,
          COALESCE((v_item->>'clientTimestamp')::TIMESTAMPTZ, NOW()),
          NOW(),
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          email = COALESCE(EXCLUDED.email, public.puzzle_logs.email),
          status = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.status
            WHEN public.puzzle_logs.status IN ('SOLVED', 'REPEAT_SOLVE', 'EXIT') THEN public.puzzle_logs.status
            ELSE EXCLUDED.status
          END,
          wrong_attempts = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.wrong_attempts
            ELSE GREATEST(public.puzzle_logs.wrong_attempts, EXCLUDED.wrong_attempts)
          END,
          tab_switches = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.tab_switches
            ELSE GREATEST(public.puzzle_logs.tab_switches, EXCLUDED.tab_switches)
          END,
          hint_used = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.hint_used
            ELSE public.puzzle_logs.hint_used OR EXCLUDED.hint_used
          END,
          points_lost = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.points_lost
            ELSE GREATEST(public.puzzle_logs.points_lost, EXCLUDED.points_lost)
          END,
          points = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.points
            WHEN public.puzzle_logs.status IN ('SOLVED', 'REPEAT_SOLVE', 'EXIT') THEN public.puzzle_logs.points
            WHEN GREATEST(public.puzzle_logs.points_lost, EXCLUDED.points_lost) > 0
              THEN -GREATEST(public.puzzle_logs.points_lost, EXCLUDED.points_lost)
            ELSE public.puzzle_logs.points
          END,
          total_score = CASE
            WHEN EXCLUDED.epoch > public.puzzle_logs.epoch THEN EXCLUDED.total_score
            WHEN public.puzzle_logs.status IN ('SOLVED', 'EXIT') THEN public.puzzle_logs.total_score
            WHEN EXCLUDED.status IN ('REPEAT_SOLVE', 'EXIT') THEN EXCLUDED.total_score
            ELSE EXCLUDED.total_score
          END,
          epoch = GREATEST(public.puzzle_logs.epoch, EXCLUDED.epoch),
          last_active = NOW();

        IF jsonb_typeof(v_item->'progressPatch') = 'object' THEN
          UPDATE public.team_progress SET
            tab_switches = GREATEST(
              tab_switches,
              COALESCE((v_item->'progressPatch'->>'tabSwitches')::INTEGER, tab_switches)
            ),
            hints_used = CASE
              WHEN jsonb_typeof(v_item->'progressPatch'->'hintsUsed') = 'array' THEN
                ARRAY(
                  SELECT DISTINCT val
                  FROM (
                    SELECT UNNEST(COALESCE(hints_used, '{}'::BIGINT[])) AS val
                    UNION ALL
                    SELECT FLOOR(TRIM(x)::NUMERIC)::BIGINT AS val
                    FROM jsonb_array_elements_text(v_item->'progressPatch'->'hintsUsed') AS x
                    WHERE TRIM(x) ~ '^[0-9]+$' AND FLOOR(TRIM(x)::NUMERIC)::BIGINT > 0
                  ) merged_hints
                  WHERE val > 0
                  ORDER BY val
                )
              ELSE hints_used
            END,
            current_puzzle = COALESCE((v_item->'progressPatch'->>'currentPuzzle')::BIGINT, current_puzzle),
            updated_at = NOW()
          WHERE tid = v_tid AND epoch = v_epoch;
        END IF;

        IF v_action IN ('REPEAT_ENTRY', 'QR_SCANNED')
           AND UPPER(COALESCE(v_item->>'status', '')) = 'REPEAT_SOLVE'
           AND v_same_epoch THEN
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id,
            'ok', TRUE,
            'duplicate', FALSE,
            'score', v_next_score,
            'solved', v_prog.solved,
            'unlocked', v_prog.unlocked,
            'totalSolveSeconds', COALESCE(v_prog.total_solve_seconds, 0)
          );
        ELSE
          v_results := v_results || jsonb_build_object(
            'submissionId', v_sub_id, 'ok', TRUE, 'duplicate', FALSE, 'score', v_next_score
          );
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_results := v_results || jsonb_build_object(
        'submissionId', v_sub_id, 'ok', FALSE, 'error', SQLERRM
      );
    END;
  END LOOP;

  RETURN v_results;
END;
$$;

-- F. Session-scoped Active Puzzle Heartbeat (replaces direct anon UPDATE on team_progress)
DROP FUNCTION IF EXISTS public.set_team_current_puzzle(TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.set_team_current_puzzle(TEXT, TEXT, BIGINT);
DROP FUNCTION IF EXISTS public.set_team_current_puzzle(TEXT, TEXT, INTEGER, TEXT);
CREATE OR REPLACE FUNCTION public.set_team_current_puzzle(
  p_tid TEXT,
  p_session_id TEXT,
  p_puzzle_id BIGINT,
  p_session_token TEXT DEFAULT ''
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := TRIM(COALESCE(p_session_id, ''));
  v_pid BIGINT := GREATEST(0::BIGINT, COALESCE(p_puzzle_id, 0::BIGINT));
  v_epoch INTEGER := 1;
BEGIN
  IF v_tid = '' OR v_sid = '' THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM public._assert_team_session(v_tid, v_sid, p_session_token);
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;
  SELECT GREATEST(1, COALESCE(epoch, 1)) INTO v_epoch FROM public.game_meta WHERE id = 1;
  v_epoch := GREATEST(1, COALESCE(v_epoch, 1));
  UPDATE public.team_progress
  SET current_puzzle = v_pid, updated_at = NOW()
  WHERE tid = v_tid AND epoch = v_epoch AND (session_id = '' OR session_id = v_sid);
END;
$$;

DROP FUNCTION IF EXISTS public.save_team_gameplay_state(TEXT, TEXT, INTEGER, BIGINT, TEXT, INTEGER, INTEGER, TEXT, NUMERIC, INTEGER[], INTEGER[], INTEGER[], INTEGER, INTEGER, JSONB);
DROP FUNCTION IF EXISTS public.save_team_gameplay_state(TEXT, TEXT, INTEGER, BIGINT, TEXT, INTEGER, INTEGER, TEXT, NUMERIC, INTEGER[], INTEGER[], INTEGER[], INTEGER, INTEGER, JSONB, TEXT);
CREATE OR REPLACE FUNCTION public.save_team_gameplay_state(
  p_tid TEXT,
  p_session_id TEXT DEFAULT '',
  p_epoch INTEGER DEFAULT 1,
  p_state_version BIGINT DEFAULT 1,
  p_current_step TEXT DEFAULT '2',
  p_current_puzzle BIGINT DEFAULT 0,
  p_starter_root_id BIGINT DEFAULT 0,
  p_starter_key_digest TEXT DEFAULT '',
  p_score NUMERIC DEFAULT NULL,
  p_solved BIGINT[] DEFAULT NULL,
  p_unlocked BIGINT[] DEFAULT NULL,
  p_hints_used BIGINT[] DEFAULT NULL,
  p_tab_switches INTEGER DEFAULT NULL,
  p_total_solve_seconds INTEGER DEFAULT NULL,
  p_gameplay_state JSONB DEFAULT '{}'::JSONB,
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := TRIM(COALESCE(p_session_id, ''));
  v_remote_epoch INTEGER := 1;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_global_session INTEGER := 0;
  v_round_updated_ms BIGINT := 0;
  v_client_epoch INTEGER := GREATEST(1, COALESCE(p_epoch, 1));
  v_incoming_version BIGINT := GREATEST(1, COALESCE(p_state_version, 1));
  v_step TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_current_step, '')), ''), '2');
  v_pid BIGINT := GREATEST(0::BIGINT, COALESCE(p_current_puzzle, 0::BIGINT));
  v_root_id BIGINT := GREATEST(0::BIGINT, COALESCE(p_starter_root_id, 0::BIGINT));
  v_key_digest TEXT := LOWER(TRIM(COALESCE(p_starter_key_digest, '')));
  v_prog RECORD;
  v_merged_solved BIGINT[];
  v_merged_unlocked BIGINT[];
  v_merged_hints BIGINT[];
  v_next_score NUMERIC(10,2);
  v_next_tabs INTEGER;
  v_next_seconds INTEGER;
  v_next_root BIGINT;
  v_next_digest TEXT;
  v_locked_timer_start BIGINT := 0;
  v_locked_timer_offset INTEGER := 0;
  v_locked_timer_session INTEGER := 0;
  v_effective_timer_session INTEGER := 0;
  v_team_restarted_ms BIGINT := 0;
  v_incoming_timer_start BIGINT := 0;
  v_incoming_timer_session INTEGER := 0;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_clean_gameplay JSONB := COALESCE(p_gameplay_state, '{}'::JSONB);
BEGIN
  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required';
  END IF;

  IF jsonb_typeof(v_clean_gameplay) <> 'object' THEN
    v_clean_gameplay := '{}'::JSONB;
  END IF;
  IF pg_column_size(v_clean_gameplay) > 65536 THEN
    RAISE EXCEPTION 'Gameplay state payload too large';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.teams WHERE tid = v_tid OR UPPER(tid) = v_tid) THEN
    RAISE EXCEPTION 'Unauthorized team ID %', v_tid;
  END IF;

  BEGIN
    PERFORM public._assert_team_session(v_tid, v_sid, p_session_token);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Unauthorized team session';
  END;

  SELECT
    COALESCE(epoch, 1),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_remote_epoch, v_global_timer
  FROM public.game_meta
  WHERE id = 1;
  v_remote_epoch := GREATEST(1, COALESCE(v_remote_epoch, 1));
  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );
  IF (v_global_timer->>'updatedAtMs') ~ '^[0-9]+$' THEN
    v_round_updated_ms := GREATEST(0::BIGINT, (v_global_timer->>'updatedAtMs')::BIGINT);
  END IF;

  IF v_client_epoch <> v_remote_epoch THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'epochMismatch', TRUE,
      'epoch', v_remote_epoch
    );
  END IF;

  SELECT
    epoch,
    state_version,
    updated_at,
    solved,
    unlocked,
    hints_used,
    score,
    tab_switches,
    total_solve_seconds,
    starter_root_id,
    starter_key_digest,
    timer_started_at,
    timer_offset_seconds,
    timer_session,
    gameplay_state
  INTO v_prog
  FROM public.team_progress
  WHERE tid = v_tid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'notFound', TRUE,
      'epoch', v_remote_epoch
    );
  END IF;

  IF COALESCE(v_prog.epoch, 1) <> v_remote_epoch THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'epochMismatch', TRUE,
      'epoch', v_remote_epoch
    );
  END IF;

  v_locked_timer_session := COALESCE(v_prog.timer_session, 0);
  v_effective_timer_session := GREATEST(v_locked_timer_session, v_global_session);
  v_team_restarted_ms := v_round_updated_ms;
  IF v_prog.gameplay_state IS NOT NULL
     AND jsonb_typeof(v_prog.gameplay_state) = 'object'
     AND (v_prog.gameplay_state->>'timerRestartedAtMs') ~ '^[0-9]+$' THEN
    v_team_restarted_ms := GREATEST(
      v_team_restarted_ms,
      (v_prog.gameplay_state->>'timerRestartedAtMs')::BIGINT
    );
  END IF;

  IF v_global_session <= 1 OR v_locked_timer_session >= v_global_session THEN
    -- Irreversible timer lock within active round: once started in DB, never erase or push back.
    v_locked_timer_offset := COALESCE(v_prog.timer_offset_seconds, 0);
    v_locked_timer_start := GREATEST(0::BIGINT, COALESCE(v_prog.timer_started_at, 0::BIGINT));
    IF v_locked_timer_start = 0
       AND v_prog.gameplay_state IS NOT NULL
       AND jsonb_typeof(v_prog.gameplay_state) = 'object'
       AND (v_prog.gameplay_state->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
      v_locked_timer_start := GREATEST(0::BIGINT, (v_prog.gameplay_state->>'globalTimerStartedAt')::BIGINT);
    END IF;
  ELSE
    -- Server advanced to a newer timer session; discard previous round timestamp & offset.
    v_locked_timer_start := 0;
    v_locked_timer_offset := 0;
    v_locked_timer_session := v_global_session;
  END IF;

  IF v_locked_timer_start = 0
     AND jsonb_typeof(v_clean_gameplay) = 'object'
     AND (v_clean_gameplay->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
    v_incoming_timer_session := CASE
      WHEN (v_clean_gameplay->>'globalTimerSession') ~ '^[0-9]+$'
      THEN (v_clean_gameplay->>'globalTimerSession')::INTEGER
      ELSE 0
    END;
    v_incoming_timer_start := (v_clean_gameplay->>'globalTimerStartedAt')::BIGINT;
    IF (v_effective_timer_session <= 1 OR v_incoming_timer_session >= v_effective_timer_session)
       AND (v_team_restarted_ms = 0 OR v_incoming_timer_start >= v_team_restarted_ms) THEN
      IF v_round_updated_ms > 0 AND v_effective_timer_session >= 2 AND v_incoming_timer_start < v_round_updated_ms THEN
        v_locked_timer_start := v_server_now_ms;
      ELSIF v_incoming_timer_start >= (v_server_now_ms - 86400000) AND v_incoming_timer_start <= (v_server_now_ms + 60000) THEN
        v_locked_timer_start := v_incoming_timer_start;
      ELSIF v_incoming_timer_start > 0 THEN
        v_locked_timer_start := v_server_now_ms;
      END IF;
      v_locked_timer_session := GREATEST(v_locked_timer_session, v_effective_timer_session);
    END IF;
  END IF;

  -- Reject stale out-of-order autosaves without overwriting newer state
  IF v_incoming_version <= COALESCE(v_prog.state_version, 0) THEN
    IF v_locked_timer_start > 0 AND (COALESCE(v_prog.timer_started_at, 0) = 0 OR COALESCE(v_prog.timer_session, 0) < v_global_session) THEN
      UPDATE public.team_progress
      SET timer_started_at = v_locked_timer_start,
          timer_offset_seconds = v_locked_timer_offset,
          timer_session = GREATEST(COALESCE(timer_session, 0), v_locked_timer_session),
          updated_at = NOW()
      WHERE tid = v_tid;
    END IF;
    RETURN jsonb_build_object(
      'ok', TRUE,
      'stale', TRUE,
      'epoch', v_remote_epoch,
      'stateVersion', COALESCE(v_prog.state_version, 1),
      'globalTimer', v_global_timer,
      'timerStartedAt', v_locked_timer_start,
      'timerOffsetSeconds', v_locked_timer_offset,
      'timerSession', GREATEST(v_locked_timer_session, v_global_session),
      'serverNowMs', v_server_now_ms,
      'updatedAt', v_prog.updated_at
    );
  END IF;

  -- Gameplay autosave may persist UI metadata but cannot mutate authoritative
  -- score, solved/unlocked/hints arrays; submission RPC owns those mutations.
  v_merged_solved := COALESCE(v_prog.solved, '{}'::BIGINT[]);
  v_merged_unlocked := COALESCE(v_prog.unlocked, '{}'::BIGINT[]);
  v_merged_hints := COALESCE(v_prog.hints_used, '{}'::BIGINT[]);
  v_next_score := COALESCE(v_prog.score, 0);
  v_next_tabs := LEAST(
    100000,
    GREATEST(COALESCE(v_prog.tab_switches, 0), LEAST(100000, GREATEST(0, COALESCE(p_tab_switches, 0))))
  );
  v_next_seconds := LEAST(
    315360000,
    GREATEST(
      COALESCE(v_prog.total_solve_seconds, 0),
      LEAST(315360000, GREATEST(0, COALESCE(p_total_solve_seconds, 0)))
    )
  );
  -- Start-code verification owns these fields; gameplay autosaves cannot forge them.
  v_next_root := COALESCE(v_prog.starter_root_id, 0);
  v_next_digest := COALESCE(v_prog.starter_key_digest, '');

  IF jsonb_typeof(v_clean_gameplay) = 'object' THEN
    v_clean_gameplay := v_clean_gameplay - 'timerRestartedAtMs';
    IF v_team_restarted_ms > v_round_updated_ms THEN
      v_clean_gameplay := jsonb_set(v_clean_gameplay, '{timerRestartedAtMs}', to_jsonb(v_team_restarted_ms), TRUE);
    END IF;
    IF v_locked_timer_start > 0 THEN
      v_clean_gameplay := jsonb_set(v_clean_gameplay, '{globalTimerStartedAt}', to_jsonb(v_locked_timer_start), TRUE);
    ELSE
      v_clean_gameplay := v_clean_gameplay - 'globalTimerStartedAt';
    END IF;
    v_clean_gameplay := jsonb_set(
      v_clean_gameplay,
      '{globalTimerSession}',
      to_jsonb(GREATEST(v_locked_timer_session, v_global_session)),
      TRUE
    );
  END IF;

  UPDATE public.team_progress SET
    session_id = CASE WHEN v_sid <> '' THEN v_sid ELSE session_id END,
    state_version = v_incoming_version,
    current_step = v_step,
    current_puzzle = v_pid,
    starter_root_id = v_next_root,
    starter_key_digest = v_next_digest,
    score = v_next_score,
    solved = COALESCE(v_merged_solved, '{}'::BIGINT[]),
    unlocked = COALESCE(v_merged_unlocked, '{}'::BIGINT[]),
    hints_used = COALESCE(v_merged_hints, '{}'::BIGINT[]),
    tab_switches = v_next_tabs,
    total_solve_seconds = v_next_seconds,
    timer_started_at = v_locked_timer_start,
    timer_offset_seconds = v_locked_timer_offset,
    timer_session = GREATEST(v_locked_timer_session, v_global_session),
    gameplay_state = v_clean_gameplay,
    updated_at = NOW()
  WHERE tid = v_tid;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'stale', FALSE,
    'epoch', v_remote_epoch,
    'stateVersion', v_incoming_version,
    'globalTimer', v_global_timer,
    'timerStartedAt', v_locked_timer_start,
    'timerOffsetSeconds', v_locked_timer_offset,
    'timerSession', GREATEST(v_locked_timer_session, v_global_session),
    'serverNowMs', v_server_now_ms,
    'updatedAt', NOW()
  );
END;
$$;

DROP FUNCTION IF EXISTS public.restore_team_gameplay_state(TEXT, TEXT, INTEGER);
CREATE OR REPLACE FUNCTION public.restore_team_gameplay_state(
  p_tid TEXT,
  p_session_id TEXT DEFAULT '',
  p_client_epoch INTEGER DEFAULT 1,
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_remote_epoch INTEGER := 1;
  v_prog RECORD;
  v_has_prog BOOLEAN := FALSE;
  v_has_logs BOOLEAN := FALSE;
  v_log_solved BIGINT[] := '{}'::BIGINT[];
  v_log_hints BIGINT[] := '{}'::BIGINT[];
  v_log_wrong INTEGER := 0;
  v_log_points_lost NUMERIC(10,2) := 0;
  v_log_tab_switches INTEGER := 0;
  v_log_solve_seconds INTEGER := 0;
  v_log_latest_score NUMERIC(10,2) := 0;
  v_log_team_name TEXT := '';
  v_log_email TEXT := '';
  v_log_mission TEXT := '';
  v_log_language TEXT := 'PYTHON';
  v_log_last_active TIMESTAMPTZ := NULL;
  v_merged_solved BIGINT[] := '{}'::BIGINT[];
  v_derived_unlocked BIGINT[] := '{}'::BIGINT[];
  v_merged_unlocked BIGINT[] := '{}'::BIGINT[];
  v_pending_queue BIGINT[] := '{}'::BIGINT[];
  v_merged_hints BIGINT[] := '{}'::BIGINT[];
  v_current_puzzle BIGINT := 0;
  v_tab_switches INTEGER := 0;
  v_gameplay_state JSONB := '{}'::JSONB;
  v_active_penalty JSONB := NULL;
  v_repeat_penalty NUMERIC(10,2) := 0;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_global_session INTEGER := 0;
  v_timer_started_at BIGINT := 0;
  v_timer_offset_seconds INTEGER := 0;
  v_timer_session INTEGER := 0;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required';
  END IF;

  BEGIN
    PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Unauthorized team session';
  END;

  SELECT
    COALESCE(epoch, 1),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_remote_epoch, v_global_timer
  FROM public.game_meta
  WHERE id = 1;
  v_remote_epoch := GREATEST(1, COALESCE(v_remote_epoch, 1));
  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );

  SELECT
    team_name,
    email,
    mission,
    language,
    session_id,
    score,
    solved,
    unlocked,
    hints_used,
    current_puzzle,
    tab_switches,
    total_solve_seconds,
    state_version,
    current_step,
    starter_root_id,
    starter_key_digest,
    gameplay_state,
    timer_started_at,
    timer_offset_seconds,
    timer_session,
    updated_at
  INTO v_prog
  FROM public.team_progress
  WHERE tid = v_tid
    AND epoch = v_remote_epoch
  LIMIT 1;
  v_has_prog := FOUND;

  -- Aggregate authoritative solved, hint, and penalty data from puzzle_logs for this TID & epoch
  SELECT
    COUNT(*) > 0,
    COALESCE(
      ARRAY_AGG(DISTINCT pl.puzzle_id ORDER BY pl.puzzle_id)
        FILTER (WHERE pl.puzzle_id >= 1 AND UPPER(COALESCE(pl.status, '')) IN ('SOLVED', 'REPEAT_SOLVE', 'EXIT')),
      '{}'::BIGINT[]
    ),
    COALESCE(
      ARRAY_AGG(DISTINCT pl.puzzle_id ORDER BY pl.puzzle_id)
        FILTER (WHERE pl.puzzle_id >= 1 AND (COALESCE(pl.hint_used, FALSE) = TRUE OR UPPER(COALESCE(pl.action, '')) = 'HINT_USED')),
      '{}'::BIGINT[]
    ),
    COALESCE(SUM(GREATEST(0, COALESCE(pl.wrong_attempts, 0))), 0)::INTEGER,
    COALESCE(SUM(GREATEST(0, COALESCE(pl.points_lost, 0))), 0)::NUMERIC(10,2),
    COALESCE(MAX(GREATEST(0, COALESCE(pl.tab_switches, 0))), 0)::INTEGER,
    COALESCE(SUM(GREATEST(0, COALESCE(pl.solve_seconds, 0)))
      FILTER (WHERE UPPER(COALESCE(pl.status, '')) IN ('SOLVED', 'EXIT')), 0)::INTEGER,
    MAX(COALESCE(pl.last_active, pl.created_at))
  INTO
    v_has_logs,
    v_log_solved,
    v_log_hints,
    v_log_wrong,
    v_log_points_lost,
    v_log_tab_switches,
    v_log_solve_seconds,
    v_log_last_active
  FROM public.puzzle_logs pl
  WHERE pl.tid = v_tid
    AND pl.epoch = v_remote_epoch;

  IF NOT v_has_prog AND NOT v_has_logs THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'found', FALSE,
      'epoch', v_remote_epoch
    );
  END IF;

  IF NOT v_has_prog THEN
    SELECT
      COALESCE(pl.team_name, ''),
      COALESCE(pl.email, ''),
      COALESCE(pl.mission, ''),
      COALESCE(NULLIF(pl.language, ''), 'PYTHON'),
      COALESCE(pl.total_score, 0)::NUMERIC(10,2)
    INTO v_log_team_name, v_log_email, v_log_mission, v_log_language, v_log_latest_score
    FROM public.puzzle_logs pl
    WHERE pl.tid = v_tid
      AND pl.epoch = v_remote_epoch
    ORDER BY pl.last_active DESC, pl.id DESC
    LIMIT 1;
  END IF;

  -- 1. Solved queue: union of team_progress.solved + puzzle_logs solved rows
  SELECT COALESCE(ARRAY_AGG(DISTINCT x ORDER BY x), '{}'::BIGINT[])
  INTO v_merged_solved
  FROM UNNEST(
    CASE WHEN v_has_prog THEN COALESCE(v_prog.solved, '{}'::BIGINT[]) ELSE '{}'::BIGINT[] END
    || COALESCE(v_log_solved, '{}'::BIGINT[])
  ) AS x
  WHERE x >= 1;

  -- 2. Derived unlocked puzzles from puzzles.next_puzzle_id of every solved puzzle
  SELECT COALESCE(ARRAY_AGG(DISTINCT nxt ORDER BY nxt), '{}'::BIGINT[])
  INTO v_derived_unlocked
  FROM public.puzzles p,
       LATERAL UNNEST(COALESCE(p.next_puzzle_id, '{}'::BIGINT[])) AS nxt
  WHERE p.id = ANY(v_merged_solved)
    AND nxt >= 1;

  -- Also include non-locked starter roots (puzzles referenced by no next_puzzle_id and not start-code gated)
  SELECT COALESCE(ARRAY_AGG(DISTINCT x ORDER BY x), '{}'::BIGINT[])
  INTO v_merged_unlocked
  FROM UNNEST(
    CASE WHEN v_has_prog THEN COALESCE(v_prog.unlocked, '{}'::BIGINT[]) ELSE '{}'::BIGINT[] END
    || COALESCE(v_derived_unlocked, '{}'::BIGINT[])
    || COALESCE(v_merged_solved, '{}'::BIGINT[])
  ) AS x
  WHERE x >= 1;

  -- 3. Hints queue: union of team_progress.hints_used + puzzle_logs hint rows
  SELECT COALESCE(ARRAY_AGG(DISTINCT x ORDER BY x), '{}'::BIGINT[])
  INTO v_merged_hints
  FROM UNNEST(
    CASE WHEN v_has_prog THEN COALESCE(v_prog.hints_used, '{}'::BIGINT[]) ELSE '{}'::BIGINT[] END
    || COALESCE(v_log_hints, '{}'::BIGINT[])
  ) AS x
  WHERE x >= 1;

  -- 4. Pending unlocked queue (unlocked but not yet solved)
  v_current_puzzle := CASE WHEN v_has_prog THEN COALESCE(v_prog.current_puzzle, 0) ELSE 0 END;
  SELECT COALESCE(ARRAY_AGG(x ORDER BY CASE WHEN x = v_current_puzzle THEN 0 ELSE 1 END, x), '{}'::BIGINT[])
  INTO v_pending_queue
  FROM UNNEST(v_merged_unlocked) AS x
  WHERE NOT (x = ANY(v_merged_solved));

  -- 5. Penalty summary + active timer snapshot from gameplay_state
  v_tab_switches := CASE
    WHEN v_has_prog THEN COALESCE(v_prog.tab_switches, 0)
    ELSE COALESCE(v_log_tab_switches, 0)
  END;
  v_gameplay_state := CASE WHEN v_has_prog THEN COALESCE(v_prog.gameplay_state, '{}'::JSONB) ELSE '{}'::JSONB END;
  v_timer_session := CASE WHEN v_has_prog THEN COALESCE(v_prog.timer_session, 0) ELSE v_global_session END;
  IF v_has_prog AND (v_global_session <= 1 OR v_timer_session >= v_global_session) THEN
    v_timer_started_at := GREATEST(0::BIGINT, COALESCE(v_prog.timer_started_at, 0::BIGINT));
    v_timer_offset_seconds := COALESCE(v_prog.timer_offset_seconds, 0);
    IF v_timer_started_at = 0
       AND jsonb_typeof(v_gameplay_state) = 'object'
       AND (v_gameplay_state->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
      v_timer_started_at := GREATEST(0::BIGINT, (v_gameplay_state->>'globalTimerStartedAt')::BIGINT);
    END IF;
    IF v_timer_started_at > 0 AND jsonb_typeof(v_gameplay_state) = 'object' THEN
      v_gameplay_state := jsonb_set(v_gameplay_state, '{globalTimerStartedAt}', to_jsonb(v_timer_started_at), TRUE);
    END IF;
  ELSE
    v_timer_started_at := 0;
    v_timer_offset_seconds := 0;
    v_timer_session := v_global_session;
    IF jsonb_typeof(v_gameplay_state) = 'object' THEN
      v_gameplay_state := (v_gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_global_session);
    END IF;
  END IF;
  IF jsonb_typeof(v_gameplay_state->'penalty') = 'object' THEN
    v_active_penalty := v_gameplay_state->'penalty';
  END IF;
  IF (v_gameplay_state->>'lastSolveRepeatPenaltyPoints') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_repeat_penalty := (v_gameplay_state->>'lastSolveRepeatPenaltyPoints')::NUMERIC(10,2);
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'found', TRUE,
    'epoch', v_remote_epoch,
    'teamState', jsonb_build_object(
      'tid', v_tid,
      'teamName', CASE WHEN v_has_prog THEN COALESCE(v_prog.team_name, v_log_team_name) ELSE v_log_team_name END,
      'email', CASE WHEN v_has_prog THEN COALESCE(v_prog.email, v_log_email, '') ELSE COALESCE(v_log_email, '') END,
      'mission', CASE WHEN v_has_prog THEN COALESCE(v_prog.mission, v_log_mission) ELSE v_log_mission END,
      'language', CASE WHEN v_has_prog THEN COALESCE(v_prog.language, v_log_language) ELSE v_log_language END,
      'sessionId', CASE WHEN v_has_prog THEN COALESCE(v_prog.session_id, p_session_id) ELSE p_session_id END,
      'score', CASE
        WHEN v_has_prog THEN COALESCE(v_prog.score, 0)
        ELSE COALESCE(v_log_latest_score, 0)
      END,
      'solved', v_merged_solved,
      'unlocked', v_merged_unlocked,
      'queue', v_pending_queue,
      'hintsUsed', v_merged_hints,
      'penalty', jsonb_build_object(
        'wrongAttempts', v_log_wrong,
        'pointsLost', v_log_points_lost,
        'tabSwitches', v_tab_switches,
        'hintCount', COALESCE(ARRAY_LENGTH(v_merged_hints, 1), 0),
        'lastSolveRepeatPenaltyPoints', v_repeat_penalty,
        'activePenalty', v_active_penalty
      ),
      'tabSwitches', v_tab_switches,
      'currentPuzzle', v_current_puzzle,
      'totalSolveSeconds', GREATEST(
        CASE WHEN v_has_prog THEN COALESCE(v_prog.total_solve_seconds, 0) ELSE 0 END,
        COALESCE(v_log_solve_seconds, 0)
      ),
      'stateVersion', CASE WHEN v_has_prog THEN COALESCE(v_prog.state_version, 1) ELSE 1 END,
      'currentStep', CASE WHEN v_has_prog THEN COALESCE(NULLIF(v_prog.current_step, ''), '2') ELSE '2' END,
      'starterRootId', CASE WHEN v_has_prog THEN COALESCE(v_prog.starter_root_id, 0) ELSE 0 END,
      'starterKeyDigest', CASE WHEN v_has_prog THEN COALESCE(v_prog.starter_key_digest, '') ELSE '' END,
      'gameplayState', v_gameplay_state,
      'timerStartedAt', v_timer_started_at,
      'timerOffsetSeconds', v_timer_offset_seconds,
      'timerSession', GREATEST(v_timer_session, v_global_session),
      'serverNowMs', v_server_now_ms,
      'updatedAt', CASE WHEN v_has_prog THEN COALESCE(v_prog.updated_at, v_log_last_active) ELSE v_log_last_active END
    )
  );
END;
$$;

DROP FUNCTION IF EXISTS public.verify_team_start_code(TEXT, TEXT, INTEGER, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.verify_team_start_code(
  p_tid TEXT,
  p_session_id TEXT,
  p_root_id BIGINT,
  p_start_code TEXT,
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_code TEXT := UPPER(TRIM(COALESCE(p_start_code, '')));
  v_expected_digest TEXT;
  v_rate JSONB;
  v_epoch INTEGER;
BEGIN
  PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);

  v_rate := public._check_sliding_rate_limit('start:' || v_tid || ':' || COALESCE(p_root_id, 0)::TEXT, 60, 10);
  IF COALESCE((v_rate->>'allowed')::BOOLEAN, TRUE) = FALSE THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', 'RATE_LIMITED');
  END IF;

  SELECT COALESCE(epoch, 1) INTO v_epoch FROM public.game_meta WHERE id = 1;
  SELECT LOWER(COALESCE(
    NULLIF(start_code_digest, ''),
    CASE WHEN COALESCE(TRIM(start_code), '') <> ''
      THEN encode(digest(UPPER(TRIM(start_code)), 'sha256'), 'hex')
      ELSE ''
    END
  )) INTO v_expected_digest
  FROM public.puzzles
  WHERE id = p_root_id
    AND (requires_start_code = TRUE OR COALESCE(TRIM(start_code), '') <> '');

  IF NOT FOUND OR v_expected_digest = '' OR v_code = ''
     OR encode(digest(v_code, 'sha256'), 'hex') <> v_expected_digest THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', 'INVALID_START_CODE');
  END IF;

  UPDATE public.team_progress
  SET starter_root_id = p_root_id,
      starter_key_digest = v_expected_digest,
      updated_at = NOW()
  WHERE tid = v_tid AND epoch = COALESCE(v_epoch, 1);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', 'TEAM_PROGRESS_NOT_FOUND');
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'rootPuzzleId', p_root_id);
END;
$$;

-- ============================================================================
-- G. Authenticated Admin RPCs (SECURITY DEFINER; allows full table RLS lockdown)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  token_digest TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '12 hours')
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_email
  ON public.admin_sessions (email);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
  ON public.admin_sessions (expires_at);

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_sessions FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_admin_session(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_token TEXT;
BEGIN
  IF NOT public.verify_admin_login(p_email, p_password) THEN
    RETURN jsonb_build_object('ok', FALSE);
  END IF;

  IF random() < 0.1 THEN
    DELETE FROM public.admin_sessions WHERE expires_at <= NOW();
  END IF;

  v_token := 'adm_' || encode(gen_random_bytes(32), 'hex');
  INSERT INTO public.admin_sessions (token_digest, email, issued_at, expires_at)
  VALUES (
    encode(digest(v_token, 'sha256'), 'hex'),
    v_email,
    NOW(),
    NOW() + INTERVAL '12 hours'
  );

  RETURN jsonb_build_object('ok', TRUE, 'token', v_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_admin_session(
  p_email TEXT,
  p_token TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_token TEXT := TRIM(COALESCE(p_token, ''));
BEGIN
  DELETE FROM public.admin_sessions WHERE expires_at <= NOW();

  IF v_email = '' OR NOT (v_token LIKE 'adm_%') OR LENGTH(v_token) < 40 THEN
    RETURN FALSE;
  END IF;

  DELETE FROM public.admin_sessions
  WHERE token_digest = encode(digest(v_token, 'sha256'), 'hex')
    AND email = v_email;

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public._assert_admin(
  p_email TEXT,
  p_password TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_secret TEXT := TRIM(COALESCE(p_password, ''));
BEGIN
  IF v_email <> '' AND v_secret LIKE 'adm_%' AND LENGTH(v_secret) >= 40 THEN
    IF EXISTS (
      SELECT 1
      FROM public.admin_sessions s
      WHERE s.token_digest = encode(digest(v_secret, 'sha256'), 'hex')
        AND s.email = v_email
        AND s.expires_at > NOW()
    ) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'Unauthorized admin credentials';
  END IF;

  IF NOT public.verify_admin_login(p_email, p_password) THEN
    RAISE EXCEPTION 'Unauthorized admin credentials';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_catalog(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_meta RECORD;
  v_teams JSONB;
  v_puzzles JSONB;
  v_memes JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT COALESCE(epoch, 1) AS epoch, COALESCE(catalog_version, 1) AS catalog_version
  INTO v_meta
  FROM public.game_meta
  WHERE id = 1;

  SELECT COALESCE(
    jsonb_agg(
      (
        (to_jsonb(t) - 'security_key_hash' - 'locked_device_id' - 'locked_session_id')
        || jsonb_build_object(
          'device_locked', COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> '',
          'locked_device_tag', CASE
            WHEN COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> ''
              THEN UPPER(RIGHT(TRIM(t.locked_device_id), 6))
            ELSE ''
          END
        )
      )
      ORDER BY t.tid ASC
    ),
    '[]'::JSONB
  )
  INTO v_teams
  FROM public.teams t;

  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id ASC), '[]'::JSONB)
  INTO v_puzzles
  FROM public.puzzles p;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.memeid ASC), '[]'::JSONB)
  INTO v_memes
  FROM public.memes m;

  RETURN jsonb_build_object(
    'epoch', GREATEST(1, COALESCE(v_meta.epoch, 1)),
    'catalogVersion', GREATEST(1, COALESCE(v_meta.catalog_version, 1)),
    'teams', v_teams,
    'puzzles', v_puzzles,
    'memes', v_memes
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_fetch_logs(
  p_email TEXT,
  p_password TEXT,
  p_since_iso TIMESTAMPTZ DEFAULT NULL,
  p_offset INTEGER DEFAULT 0,
  p_limit INTEGER DEFAULT 1000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_epoch INTEGER := 1;
  v_offset INTEGER := GREATEST(0, COALESCE(p_offset, 0));
  v_limit INTEGER := LEAST(1000, GREATEST(1, COALESCE(p_limit, 1000)));
  v_progress JSONB := '[]'::JSONB;
  v_logs JSONB := '[]'::JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT COALESCE(epoch, 1) INTO v_epoch FROM public.game_meta WHERE id = 1;
  v_epoch := GREATEST(1, COALESCE(v_epoch, 1));

  IF v_offset = 0 THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(tp) ORDER BY tp.updated_at DESC), '[]'::JSONB)
    INTO v_progress
    FROM (
      SELECT tid, team_name, email, mission, language, session_id, score, solved, unlocked,
             hints_used, current_puzzle, tab_switches, total_solve_seconds, timer_started_at, timer_offset_seconds,
             timer_session, epoch, registered_at, updated_at
      FROM public.team_progress
      WHERE epoch = v_epoch
        AND (p_since_iso IS NULL OR updated_at >= p_since_iso)
      ORDER BY updated_at DESC
      LIMIT 1000
    ) tp;
  END IF;

  IF p_since_iso IS NULL THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(pl)), '[]'::JSONB)
    INTO v_logs
    FROM (
      SELECT *
      FROM (
        SELECT id, action, level, tid, team_name, email, mission, language, session_id,
               puzzle_id, linkid, status, wrong_attempts, tab_switches, hint_used, scan_count,
               points_earned, points_lost, points, total_score, solve_seconds, unlocked_puzzles, solved_puzzles,
               client_timestamp, last_active, registered_at, created_at
        FROM public.puzzle_logs
        WHERE epoch = v_epoch
        ORDER BY last_active DESC, id DESC
        LIMIT 10000
      ) latest_window
      ORDER BY last_active ASC, id ASC
      OFFSET v_offset
      LIMIT v_limit
    ) pl;
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(pl)), '[]'::JSONB)
    INTO v_logs
    FROM (
      SELECT id, action, level, tid, team_name, email, mission, language, session_id,
             puzzle_id, linkid, status, wrong_attempts, tab_switches, hint_used, scan_count,
             points_earned, points_lost, points, total_score, solve_seconds, unlocked_puzzles, solved_puzzles,
             client_timestamp, last_active, registered_at, created_at
      FROM public.puzzle_logs
      WHERE epoch = v_epoch
        AND last_active >= p_since_iso
      ORDER BY last_active ASC, id ASC
      OFFSET v_offset
      LIMIT v_limit
    ) pl;
  END IF;

  RETURN jsonb_build_object(
    'epoch', v_epoch,
    'teamProgress', v_progress,
    'logs', v_logs
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._admin_bump_catalog_ver()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_ver INTEGER;
BEGIN
  INSERT INTO public.game_meta (id, epoch, catalog_version, updated_at)
  VALUES (1, 1, 2, NOW())
  ON CONFLICT (id) DO UPDATE SET
    catalog_version = public.game_meta.catalog_version + 1,
    updated_at = NOW()
  RETURNING catalog_version INTO v_ver;
  RETURN COALESCE(v_ver, 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_teams(
  p_email TEXT,
  p_password TEXT,
  p_rows JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item JSONB;
  v_tid TEXT;
  v_raw_key TEXT;
  v_security_key TEXT;
  v_security_key_hash TEXT;
  v_count INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RETURN 0;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_tid := UPPER(TRIM(COALESCE(v_item->>'tid', '')));
    IF v_tid = '' THEN CONTINUE; END IF;
    v_raw_key := NULLIF(TRIM(COALESCE(v_item->>'security_key', '')), '');
    v_security_key := NULL;
    v_security_key_hash := NULL;

    IF v_raw_key IS NOT NULL AND UPPER(v_raw_key) <> '[HASHED]' THEN
      v_security_key := '[HASHED]';
      v_security_key_hash := crypt(UPPER(v_raw_key), gen_salt('bf', 8));
    ELSE
      SELECT NULLIF(TRIM(security_key), ''), NULLIF(TRIM(security_key_hash), '')
      INTO v_security_key, v_security_key_hash
      FROM public.teams
      WHERE tid = v_tid;
      IF v_security_key IS NULL AND v_security_key_hash IS NULL THEN
        v_raw_key := encode(gen_random_bytes(24), 'hex');
        v_security_key := '[HASHED]';
        v_security_key_hash := crypt(UPPER(v_raw_key), gen_salt('bf', 8));
      ELSIF v_security_key IS NULL THEN
        v_security_key := '[HASHED]';
      END IF;
    END IF;

    INSERT INTO public.teams (tid, team, email, emails, security_key, security_key_hash, team_members, updated_at)
    VALUES (
      v_tid,
      TRIM(COALESCE(v_item->>'team', '')),
      NULLIF(LOWER(TRIM(COALESCE(v_item->>'email', ''))), ''),
      ARRAY(SELECT LOWER(TRIM(x)) FROM jsonb_array_elements_text(COALESCE(v_item->'emails', '[]'::JSONB)) AS x WHERE TRIM(x) <> ''),
      v_security_key,
      v_security_key_hash,
      ARRAY(SELECT TRIM(x) FROM jsonb_array_elements_text(COALESCE(v_item->'team_members', '[]'::JSONB)) AS x WHERE TRIM(x) <> ''),
      NOW()
    )
    ON CONFLICT (tid) DO UPDATE SET
      team = EXCLUDED.team,
      email = EXCLUDED.email,
      emails = EXCLUDED.emails,
      security_key = EXCLUDED.security_key,
      security_key_hash = COALESCE(EXCLUDED.security_key_hash, public.teams.security_key_hash),
      team_members = EXCLUDED.team_members,
      updated_at = NOW();
    v_count := v_count + 1;
  END LOOP;

  PERFORM public._admin_bump_catalog_ver();
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_team(
  p_email TEXT,
  p_password TEXT,
  p_tid TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  IF v_clean_tid = '' THEN
    RETURN;
  END IF;
  DELETE FROM public.puzzle_logs WHERE UPPER(tid) = v_clean_tid;
  DELETE FROM public.team_progress WHERE UPPER(tid) = v_clean_tid;
  DELETE FROM public.teams WHERE UPPER(tid) = v_clean_tid;
  PERFORM public._admin_bump_catalog_ver();
END;
$$;

DROP FUNCTION IF EXISTS public.admin_delete_teams_bulk(TEXT, TEXT, TEXT[]);

CREATE OR REPLACE FUNCTION public.admin_upsert_memes(
  p_email TEXT,
  p_password TEXT,
  p_rows JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item JSONB;
  v_memeid TEXT;
  v_count INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RETURN 0;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_memeid := UPPER(TRIM(COALESCE(v_item->>'memeid', '')));
    IF v_memeid = '' THEN CONTINUE; END IF;
    INSERT INTO public.memes (memeid, ytlink, starttime, endtime, updated_at)
    VALUES (
      v_memeid,
      TRIM(COALESCE(v_item->>'ytlink', '')),
      GREATEST(0, COALESCE((v_item->>'starttime')::INTEGER, 0)),
      GREATEST(0, COALESCE((v_item->>'endtime')::INTEGER, 0)),
      NOW()
    )
    ON CONFLICT (memeid) DO UPDATE SET
      ytlink = EXCLUDED.ytlink,
      starttime = EXCLUDED.starttime,
      endtime = EXCLUDED.endtime,
      updated_at = NOW();
    v_count := v_count + 1;
  END LOOP;

  PERFORM public._admin_bump_catalog_ver();
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_meme(
  p_email TEXT,
  p_password TEXT,
  p_memeid TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  DELETE FROM public.memes WHERE UPPER(memeid) = UPPER(TRIM(COALESCE(p_memeid, '')));
  PERFORM public._admin_bump_catalog_ver();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_puzzles(
  p_email TEXT,
  p_password TEXT,
  p_rows JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item JSONB;
  v_pid BIGINT;
  v_count INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RETURN 0;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_pid := COALESCE((v_item->>'id')::BIGINT, 0);
    IF v_pid <= 0 THEN CONTINUE; END IF;
    INSERT INTO public.puzzles (
      id, linkid, badge_id, question_python, question_cpp, answer,
      next_puzzle_id, start_code, requires_start_code, location_clue,
      level, points, hint, has_hint, hint_penalty, tab_switch_penalty_seconds,
      pokemon_id, pokemon_name, attack_id, reveal_mode, map_reward, updated_at
    ) VALUES (
      v_pid,
      UPPER(TRIM(COALESCE(v_item->>'linkid', ''))),
      NULLIF(COALESCE((v_item->>'badge_id')::INTEGER, 0), 0),
      COALESCE(v_item->>'question_python', ''),
      COALESCE(v_item->>'question_cpp', ''),
      COALESCE(v_item->>'answer', ''),
      ARRAY(
        SELECT DISTINCT FLOOR(TRIM(x)::NUMERIC)::BIGINT
        FROM jsonb_array_elements_text(COALESCE(v_item->'next_puzzle_id', '[]'::JSONB)) AS x
        WHERE TRIM(x) ~ '^[0-9]+$' AND FLOOR(TRIM(x)::NUMERIC)::BIGINT > 0
      ),
      NULLIF(TRIM(COALESCE(v_item->>'start_code', '')), ''),
      COALESCE((v_item->>'requires_start_code')::BOOLEAN, FALSE),
      COALESCE(v_item->>'location_clue', ''),
      GREATEST(1, COALESCE((v_item->>'level')::INTEGER, 1)),
      GREATEST(0, COALESCE((v_item->>'points')::INTEGER, 10)),
      NULLIF(COALESCE(v_item->>'hint', ''), ''),
      COALESCE((v_item->>'has_hint')::BOOLEAN, FALSE),
      GREATEST(0, COALESCE((v_item->>'hint_penalty')::INTEGER, 60)),
      GREATEST(0, COALESCE((v_item->>'tab_switch_penalty_seconds')::INTEGER, 15)),
      GREATEST(0::BIGINT, COALESCE((v_item->>'pokemon_id')::BIGINT, 25::BIGINT)),
      COALESCE(NULLIF(TRIM(v_item->>'pokemon_name'), ''), 'Pikachu'),
      CASE
        WHEN COALESCE((v_item->>'attack_id')::INTEGER, 0) BETWEEN 1 AND 36
        THEN (v_item->>'attack_id')::INTEGER
        ELSE NULL
      END,
      CASE
        WHEN LOWER(TRIM(COALESCE(v_item->>'reveal_mode', ''))) IN ('start', 'normal', 'mini_celebration', 'map_celebration', 'end_celebration')
        THEN LOWER(TRIM(v_item->>'reveal_mode'))
        ELSE NULL
      END,
      CASE
        WHEN LOWER(TRIM(COALESCE(v_item->>'map_reward', ''))) IN ('none', 'fragment', 'complete')
        THEN LOWER(TRIM(v_item->>'map_reward'))
        ELSE NULL
      END,
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      linkid = EXCLUDED.linkid,
      badge_id = EXCLUDED.badge_id,
      question_python = EXCLUDED.question_python,
      question_cpp = EXCLUDED.question_cpp,
      answer = EXCLUDED.answer,
      next_puzzle_id = EXCLUDED.next_puzzle_id,
      start_code = EXCLUDED.start_code,
      requires_start_code = EXCLUDED.requires_start_code,
      location_clue = EXCLUDED.location_clue,
      level = EXCLUDED.level,
      points = EXCLUDED.points,
      hint = EXCLUDED.hint,
      has_hint = EXCLUDED.has_hint,
      hint_penalty = EXCLUDED.hint_penalty,
      tab_switch_penalty_seconds = EXCLUDED.tab_switch_penalty_seconds,
      pokemon_id = EXCLUDED.pokemon_id,
      pokemon_name = EXCLUDED.pokemon_name,
      attack_id = EXCLUDED.attack_id,
      reveal_mode = EXCLUDED.reveal_mode,
      map_reward = EXCLUDED.map_reward,
      updated_at = NOW();
    v_count := v_count + 1;
  END LOOP;

  PERFORM public._admin_bump_catalog_ver();
  RETURN v_count;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_delete_puzzle(TEXT, TEXT, INTEGER);
CREATE OR REPLACE FUNCTION public.admin_delete_puzzle(
  p_email TEXT,
  p_password TEXT,
  p_id BIGINT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public._assert_admin(p_email, p_password);
  DELETE FROM public.puzzles WHERE id = p_id;
  PERFORM public._admin_bump_catalog_ver();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_all_data(
  p_email TEXT,
  p_password TEXT,
  p_clear_catalog BOOLEAN DEFAULT FALSE
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_next_epoch INTEGER;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  DELETE FROM public.puzzle_logs WHERE TRUE;
  DELETE FROM public.team_progress WHERE TRUE;
  DELETE FROM public.team_registrations WHERE TRUE;
  DELETE FROM public.team_sessions WHERE TRUE;
  DELETE FROM public.admin_sessions WHERE expires_at <= NOW();
  DELETE FROM public.rate_limit_windows WHERE TRUE;

  IF p_clear_catalog THEN
    DELETE FROM public.teams WHERE TRUE;
    DELETE FROM public.memes WHERE TRUE;
    DELETE FROM public.puzzles WHERE TRUE;
  ELSE
    UPDATE public.teams
    SET
      is_blocked = FALSE,
      blocked_reason = '',
      blocked_at = NULL,
      locked_device_id = '',
      locked_session_id = '',
      device_locked_at = NULL,
      multi_device_attempts = 0,
      last_multi_device_at = NULL,
      updated_at = NOW()
    WHERE is_blocked = TRUE
       OR COALESCE(blocked_reason, '') <> ''
       OR blocked_at IS NOT NULL
       OR COALESCE(locked_device_id, '') <> ''
       OR COALESCE(locked_session_id, '') <> ''
       OR device_locked_at IS NOT NULL
       OR COALESCE(multi_device_attempts, 0) > 0
       OR last_multi_device_at IS NOT NULL;
  END IF;

  INSERT INTO public.game_meta (id, epoch, catalog_version, global_timer, updated_at)
  VALUES (
    1,
    2,
    2,
    jsonb_build_object(
      'enabled', FALSE,
      'durationSeconds', 0,
      'session', 0,
      'updatedAtMs', FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
      'updatedAt', NOW()
    ),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    epoch = LEAST(1000000, public.game_meta.epoch + 1),
    catalog_version = LEAST(1000000, public.game_meta.catalog_version + 1),
    global_timer = jsonb_build_object(
      'enabled', FALSE,
      'durationSeconds', 0,
      'session', 0,
      'updatedAtMs', FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
      'updatedAt', NOW()
    ),
    updated_at = NOW()
  RETURNING epoch INTO v_next_epoch;

  RETURN COALESCE(v_next_epoch, 2);
END;
$$;

DROP FUNCTION IF EXISTS public.admin_new_start_solved_only(TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.admin_prune_stale_data(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_epoch INTEGER := 1;
  v_deleted_logs INTEGER := 0;
  v_deleted_progress INTEGER := 0;
  v_deleted_regs INTEGER := 0;
  v_deleted_team_sessions INTEGER := 0;
  v_deleted_admin_sessions INTEGER := 0;
  v_deleted_rate_limits INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT GREATEST(1, COALESCE(epoch, 1)) INTO v_epoch
  FROM public.game_meta WHERE id = 1;

  DELETE FROM public.puzzle_logs WHERE epoch < v_epoch;
  GET DIAGNOSTICS v_deleted_logs = ROW_COUNT;

  DELETE FROM public.team_progress WHERE epoch < v_epoch;
  GET DIAGNOSTICS v_deleted_progress = ROW_COUNT;

  DELETE FROM public.team_registrations WHERE epoch < v_epoch;
  GET DIAGNOSTICS v_deleted_regs = ROW_COUNT;

  DELETE FROM public.team_sessions s
  WHERE s.expires_at <= NOW()
    AND NOT EXISTS (
      SELECT 1
      FROM public.teams t
      WHERE t.tid = s.tid
        AND LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = s.session_id
        AND COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> ''
    );
  GET DIAGNOSTICS v_deleted_team_sessions = ROW_COUNT;

  DELETE FROM public.admin_sessions WHERE expires_at <= NOW();
  GET DIAGNOSTICS v_deleted_admin_sessions = ROW_COUNT;

  DELETE FROM public.rate_limit_windows WHERE updated_at < NOW() - INTERVAL '1 hour';
  GET DIAGNOSTICS v_deleted_rate_limits = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'currentEpoch', v_epoch,
    'deletedLogs', v_deleted_logs,
    'deletedProgress', v_deleted_progress,
    'deletedRegistrations', v_deleted_regs,
    'deletedTeamSessions', v_deleted_team_sessions,
    'deletedAdminSessions', v_deleted_admin_sessions,
    'deletedRateLimits', v_deleted_rate_limits
  );
END;
$$;

-- ============================================================================
-- Strict Row Level Security (RLS) Policies & Grants
-- Direct anon reads/writes to sensitive tables are revoked; clients communicate
-- strictly through SECURITY DEFINER RPCs above (plus read-only game_meta).
-- ============================================================================
ALTER TABLE public.game_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.puzzles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.puzzle_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limit_windows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon all admins" ON public.admins;
DROP POLICY IF EXISTS "Allow anon write game_meta" ON public.game_meta;
DROP POLICY IF EXISTS "Allow anon all game_config" ON public.game_config;
DROP POLICY IF EXISTS "Allow anon all teams" ON public.teams;
DROP POLICY IF EXISTS "Allow anon all puzzles" ON public.puzzles;
DROP POLICY IF EXISTS "Allow anon all memes" ON public.memes;
DROP POLICY IF EXISTS "Allow anon all team_registrations" ON public.team_registrations;
DROP POLICY IF EXISTS "Allow anon all team_progress" ON public.team_progress;
DROP POLICY IF EXISTS "Allow anon all puzzle_logs" ON public.puzzle_logs;

DROP POLICY IF EXISTS "Allow anon read game_meta" ON public.game_meta;
CREATE POLICY "Allow anon read game_meta" ON public.game_meta FOR SELECT TO anon, authenticated USING (true);

REVOKE ALL ON
  public.admins,
  public.game_meta,
  public.game_config,
  public.teams,
  public.team_sessions,
  public.puzzles,
  public.memes,
  public.team_registrations,
  public.team_progress,
  public.puzzle_logs,
  public.rate_limit_windows
FROM anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.game_meta TO anon, authenticated;

REVOKE EXECUTE ON FUNCTION
  public._assert_admin(TEXT, TEXT),
  public._admin_bump_catalog_ver(),
  public._check_sliding_rate_limit(TEXT, INTEGER, INTEGER),
  public._assert_team_session(TEXT, TEXT, TEXT),
  public.get_authorized_puzzle_catalog(TEXT, TEXT, TEXT),
  public.verify_team_start_code(TEXT, TEXT, BIGINT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.authenticate_team(TEXT, TEXT, TEXT, TEXT),
  public.verify_admin_login(TEXT, TEXT),
  public.sync_registration_record(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT),
  public.get_starter_puzzle_pack(TEXT, TEXT),
  public.get_linked_puzzle_pool(BIGINT, TEXT, TEXT, TEXT, TEXT),
  public.verify_team_start_code(TEXT, TEXT, BIGINT, TEXT, TEXT),
  public.sync_submission_batch(JSONB, TEXT, TEXT),
  public.set_team_current_puzzle(TEXT, TEXT, BIGINT, TEXT),
  public.save_team_gameplay_state(TEXT, TEXT, INTEGER, BIGINT, TEXT, BIGINT, BIGINT, TEXT, NUMERIC, BIGINT[], BIGINT[], BIGINT[], INTEGER, INTEGER, JSONB, TEXT),
  public.restore_team_gameplay_state(TEXT, TEXT, INTEGER, TEXT),
  public.admin_get_catalog(TEXT, TEXT),
  public.admin_fetch_logs(TEXT, TEXT, TIMESTAMPTZ, INTEGER, INTEGER),
  public.admin_upsert_teams(TEXT, TEXT, JSONB),
  public.admin_delete_team(TEXT, TEXT, TEXT),
  public.admin_upsert_memes(TEXT, TEXT, JSONB),
  public.admin_delete_meme(TEXT, TEXT, TEXT),
  public.admin_upsert_puzzles(TEXT, TEXT, JSONB),
  public.admin_delete_puzzle(TEXT, TEXT, BIGINT),
  public.admin_reset_all_data(TEXT, TEXT, BOOLEAN)
TO anon, authenticated;

-- Remove legacy email-based team-key reset support; admins manage keys directly.
DROP FUNCTION IF EXISTS public.reset_team_security_key_verified(TEXT);
DROP FUNCTION IF EXISTS public.create_team_reset_otp(TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.verify_team_reset_otp_and_update_key(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.reset_team_security_key_after_auth(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.prepare_team_key_reset(TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.complete_team_key_reset(TEXT, TEXT, TEXT);
DROP TABLE IF EXISTS public.password_reset_otps;

-- ============================================================================
-- H. Admin Account & Direct Credential Management RPCs (bcrypt server-side)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_list_admins(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'email', LOWER(TRIM(a.email)),
        'updatedAt', a.updated_at,
        'hasHash', COALESCE(NULLIF(TRIM(a.password_hash), ''), '') <> ''
      )
      ORDER BY LOWER(TRIM(a.email)) ASC
    ),
    '[]'::JSONB
  )
  INTO v_rows
  FROM public.admins a;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_admin(
  p_email TEXT,
  p_password TEXT,
  p_target_email TEXT,
  p_target_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_target_email TEXT := LOWER(TRIM(COALESCE(p_target_email, '')));
  v_target_pass TEXT := TRIM(COALESCE(p_target_password, ''));
  v_existing_email TEXT;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_target_email = '' OR v_target_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR LENGTH(v_target_email) > 180 THEN
    RAISE EXCEPTION 'Enter a valid admin email address.';
  END IF;

  IF LENGTH(v_target_pass) < 6 OR LENGTH(v_target_pass) > 128 THEN
    RAISE EXCEPTION 'Admin password must be between 6 and 128 characters.';
  END IF;

  SELECT a.email
  INTO v_existing_email
  FROM public.admins a
  WHERE LOWER(TRIM(a.email)) = v_target_email
  LIMIT 1;

  IF v_existing_email IS NOT NULL THEN
    UPDATE public.admins
    SET email = v_target_email,
        password = '[HASHED]',
        password_hash = crypt(v_target_pass, gen_salt('bf', 8)),
        updated_at = NOW()
    WHERE email = v_existing_email;
    DELETE FROM public.admin_sessions WHERE email = v_target_email;
  ELSE
    INSERT INTO public.admins (email, password, password_hash, updated_at)
    VALUES (
      v_target_email,
      '[HASHED]',
      crypt(v_target_pass, gen_salt('bf', 8)),
      NOW()
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'email', v_target_email,
    'created', v_existing_email IS NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_admin(
  p_email TEXT,
  p_password TEXT,
  p_target_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_caller_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_target_email TEXT := LOWER(TRIM(COALESCE(p_target_email, '')));
  v_total INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_target_email = '' THEN
    RAISE EXCEPTION 'Target admin email is required.';
  END IF;

  IF v_target_email = v_caller_email THEN
    RAISE EXCEPTION 'You cannot delete the admin account you are currently signed in with.';
  END IF;

  SELECT COUNT(*) INTO v_total FROM public.admins;
  IF v_total <= 1 THEN
    RAISE EXCEPTION 'At least one admin account must remain.';
  END IF;

  DELETE FROM public.admins
  WHERE LOWER(TRIM(email)) = v_target_email;
  DELETE FROM public.admin_sessions
  WHERE email = v_target_email;

  RETURN jsonb_build_object('ok', TRUE, 'email', v_target_email);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_team_password(
  p_email TEXT,
  p_password TEXT,
  p_tid TEXT,
  p_new_security_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_new_key TEXT := TRIM(COALESCE(p_new_security_key, ''));
  v_team_name TEXT;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required.';
  END IF;

  IF LENGTH(v_new_key) < 4 OR LENGTH(v_new_key) > 50 THEN
    RAISE EXCEPTION 'Team security key must be between 4 and 50 characters.';
  END IF;

  IF UPPER(v_new_key) = '[HASHED]' THEN
    RAISE EXCEPTION 'Invalid security key value.';
  END IF;

  UPDATE public.teams
  SET security_key = '[HASHED]',
      security_key_hash = crypt(UPPER(v_new_key), gen_salt('bf', 8)),
      locked_device_id = '',
      locked_session_id = '',
      device_locked_at = NULL,
      multi_device_attempts = 0,
      last_multi_device_at = NULL,
      updated_at = NOW()
  WHERE UPPER(TRIM(tid)) = v_tid
  RETURNING team INTO v_team_name;

  IF v_team_name IS NULL THEN
    RAISE EXCEPTION 'Team % not found.', v_tid;
  END IF;

  DELETE FROM public.team_sessions
  WHERE tid = v_tid;

  RETURN jsonb_build_object('ok', TRUE, 'tid', v_tid, 'team', v_team_name);
END;
$$;

REVOKE ALL ON FUNCTION
  public.admin_list_admins(TEXT, TEXT),
  public.admin_upsert_admin(TEXT, TEXT, TEXT, TEXT),
  public.admin_delete_admin(TEXT, TEXT, TEXT),
  public.admin_set_team_password(TEXT, TEXT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.admin_list_admins(TEXT, TEXT),
  public.admin_upsert_admin(TEXT, TEXT, TEXT, TEXT),
  public.admin_delete_admin(TEXT, TEXT, TEXT),
  public.admin_set_team_password(TEXT, TEXT, TEXT, TEXT)
TO anon, authenticated;

DROP FUNCTION IF EXISTS public.authenticate_team_with_oauth(TEXT);
DROP FUNCTION IF EXISTS public.reset_team_security_key_oauth(TEXT);

-- ============================================================================
-- J. Team Block / Unblock & Tab-Switch Auto-Block Limit Controls
-- ============================================================================
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS blocked_reason TEXT NOT NULL DEFAULT '';

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ;

DROP FUNCTION IF EXISTS public.check_team_block_status(TEXT);
CREATE OR REPLACE FUNCTION public.check_team_block_status(
  p_tid TEXT DEFAULT '',
  p_session_id TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := LOWER(TRIM(COALESCE(p_session_id, '')));
  v_limit INTEGER := 0;
  v_limits JSONB := '{"mode":"overall","overall":0,"l1":0,"l2":0,"l3":0}'::JSONB;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_map_config JSONB := '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB;
  v_blocked BOOLEAN := FALSE;
  v_reason TEXT := '';
  v_locked_session TEXT := '';
  v_team_found BOOLEAN := FALSE;
  v_session_revoked BOOLEAN := FALSE;
  v_epoch INTEGER := 1;
  v_global_session INTEGER := 0;
  v_tab_switches INTEGER := 0;
  v_team_timer_started_at BIGINT := 0;
  v_team_timer_offset_seconds INTEGER := 0;
  v_team_timer_session INTEGER := 0;
  v_team_gameplay JSONB := NULL;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  SELECT
    GREATEST(0, COALESCE(tab_switch_limit, 0)),
    COALESCE(
      tab_switch_limits,
      jsonb_build_object(
        'mode', 'overall',
        'overall', GREATEST(0, COALESCE(tab_switch_limit, 0)),
        'l1', 0,
        'l2', 0,
        'l3', 0
      )
    ),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB),
    COALESCE(map_config, '{"enabled":false,"totalFragments":6,"updatedAt":null}'::JSONB),
    GREATEST(1, COALESCE(epoch, 1))
  INTO v_limit, v_limits, v_global_timer, v_map_config, v_epoch
  FROM public.game_meta
  WHERE id = 1;

  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );

  IF v_tid <> '' THEN
    SELECT
      COALESCE(t.is_blocked, FALSE),
      COALESCE(t.blocked_reason, ''),
      LOWER(TRIM(COALESCE(t.locked_session_id, '')))
    INTO v_blocked, v_reason, v_locked_session
    FROM public.teams t
    WHERE t.tid = v_tid
    LIMIT 1;
    v_team_found := FOUND;

    IF v_team_found AND v_sid <> '' AND NOT COALESCE(v_blocked, FALSE) THEN
      IF v_locked_session <> v_sid
         OR NOT EXISTS (
           SELECT 1
           FROM public.team_sessions s
           WHERE s.tid = v_tid
             AND s.session_id = v_sid
             AND s.expires_at > NOW()
         ) THEN
        v_session_revoked := TRUE;
      END IF;
    END IF;

    SELECT
      COALESCE(tp.tab_switches, 0),
      COALESCE(tp.timer_started_at, 0),
      COALESCE(tp.timer_offset_seconds, 0),
      COALESCE(tp.timer_session, 0),
      tp.gameplay_state
    INTO v_tab_switches, v_team_timer_started_at, v_team_timer_offset_seconds, v_team_timer_session, v_team_gameplay
    FROM public.team_progress tp
    WHERE tp.tid = v_tid
      AND tp.epoch = v_epoch
    LIMIT 1;

    IF v_global_session <= 1 OR v_team_timer_session >= v_global_session THEN
      IF COALESCE(v_team_timer_started_at, 0) = 0
         AND v_team_gameplay IS NOT NULL
         AND jsonb_typeof(v_team_gameplay) = 'object'
         AND (v_team_gameplay->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
        v_team_timer_started_at := GREATEST(0::BIGINT, (v_team_gameplay->>'globalTimerStartedAt')::BIGINT);
      END IF;
    ELSE
      v_team_timer_started_at := 0;
      v_team_timer_offset_seconds := 0;
      v_team_timer_session := v_global_session;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'epoch', v_epoch,
    'isBlocked', COALESCE(v_blocked, FALSE),
    'blockedReason', COALESCE(v_reason, ''),
    'sessionRevoked', COALESCE(v_session_revoked, FALSE),
    'tabSwitchLimit', COALESCE(v_limit, 0),
    'tabSwitchLimits', v_limits,
    'globalTimer', v_global_timer,
    'mapConfig', v_map_config,
    'tabSwitches', COALESCE(v_tab_switches, 0),
    'teamTimerStartedAt', COALESCE(v_team_timer_started_at, 0),
    'teamTimerOffsetSeconds', COALESCE(v_team_timer_offset_seconds, 0),
    'teamTimerSession', GREATEST(COALESCE(v_team_timer_session, 0), v_global_session),
    'serverNowMs', v_server_now_ms
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.start_team_timer(
  p_tid TEXT,
  p_session_id TEXT DEFAULT '',
  p_session_token TEXT DEFAULT '',
  p_started_at_ms BIGINT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := TRIM(COALESCE(p_session_id, ''));
  v_epoch INTEGER := 1;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_global_session INTEGER := 0;
  v_round_updated_ms BIGINT := 0;
  v_team_restarted_ms BIGINT := 0;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_candidate_start BIGINT := v_server_now_ms;
  v_effective_start BIGINT := 0;
  v_offset_seconds INTEGER := 0;
  v_team_session INTEGER := 0;
  v_prog RECORD;
  v_team RECORD;
  v_starter_unlocked BIGINT[];
BEGIN
  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required.';
  END IF;

  PERFORM public._assert_team_session(v_tid, v_sid, p_session_token);

  SELECT
    GREATEST(1, COALESCE(epoch, 1)),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_epoch, v_global_timer
  FROM public.game_meta
  WHERE id = 1;

  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE) THEN 1 ELSE 0 END
    )
  );
  IF (v_global_timer->>'updatedAtMs') ~ '^[0-9]+$' THEN
    v_round_updated_ms := GREATEST(0::BIGINT, (v_global_timer->>'updatedAtMs')::BIGINT);
  END IF;

  SELECT epoch, timer_started_at, timer_offset_seconds, timer_session, gameplay_state
  INTO v_prog
  FROM public.team_progress
  WHERE tid = v_tid
  FOR UPDATE;

  v_team_restarted_ms := v_round_updated_ms;
  IF FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch
     AND v_prog.gameplay_state IS NOT NULL
     AND jsonb_typeof(v_prog.gameplay_state) = 'object'
     AND (v_prog.gameplay_state->>'timerRestartedAtMs') ~ '^[0-9]+$' THEN
    v_team_restarted_ms := GREATEST(
      v_team_restarted_ms,
      (v_prog.gameplay_state->>'timerRestartedAtMs')::BIGINT
    );
  END IF;

  IF p_started_at_ms IS NOT NULL
     AND p_started_at_ms >= (v_server_now_ms - 86400000)
     AND p_started_at_ms <= v_server_now_ms THEN
    IF v_team_restarted_ms > 0
       AND (v_global_session >= 2 OR (FOUND AND COALESCE(v_prog.timer_session, 0) >= 2))
       AND p_started_at_ms < v_team_restarted_ms THEN
      v_candidate_start := v_server_now_ms;
    ELSE
      v_candidate_start := p_started_at_ms;
    END IF;
  END IF;

  IF FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch THEN
    v_team_session := COALESCE(v_prog.timer_session, 0);
    IF v_global_session >= 2 AND v_team_session < v_global_session THEN
      -- New timer round started by admin: start fresh second timestamp cleanly
      v_effective_start := v_candidate_start;
      v_offset_seconds := 0;
      v_team_session := v_global_session;
      UPDATE public.team_progress
      SET timer_started_at = v_effective_start,
          timer_offset_seconds = 0,
          timer_session = v_team_session,
          gameplay_state = CASE
            WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
              THEN (gameplay_state || jsonb_build_object('globalTimerStartedAt', v_effective_start, 'globalTimerSession', v_team_session))
            ELSE jsonb_build_object('globalTimerStartedAt', v_effective_start, 'globalTimerSession', v_team_session)
          END,
          updated_at = NOW()
      WHERE tid = v_tid AND epoch = v_epoch;
    ELSE
      v_offset_seconds := COALESCE(v_prog.timer_offset_seconds, 0);
      v_effective_start := GREATEST(0::BIGINT, COALESCE(v_prog.timer_started_at, 0::BIGINT));
      IF v_effective_start = 0
         AND v_prog.gameplay_state IS NOT NULL
         AND jsonb_typeof(v_prog.gameplay_state) = 'object'
         AND (v_prog.gameplay_state->>'globalTimerStartedAt') ~ '^[0-9]+$' THEN
        v_effective_start := GREATEST(0::BIGINT, (v_prog.gameplay_state->>'globalTimerStartedAt')::BIGINT);
      END IF;
      IF v_effective_start = 0 THEN
        v_effective_start := v_candidate_start;
      END IF;
      v_team_session := GREATEST(v_team_session, v_global_session);
      -- Persist timer_started_at write-once if column wasn't stamped yet for this round
      IF COALESCE(v_prog.timer_started_at, 0) = 0 OR COALESCE(v_prog.timer_session, 0) < v_team_session THEN
        UPDATE public.team_progress
        SET timer_started_at = v_effective_start,
            timer_session = v_team_session,
            gameplay_state = CASE
              WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
                THEN (gameplay_state || jsonb_build_object('globalTimerStartedAt', v_effective_start, 'globalTimerSession', v_team_session))
              ELSE jsonb_build_object('globalTimerStartedAt', v_effective_start, 'globalTimerSession', v_team_session)
            END,
            updated_at = NOW()
        WHERE tid = v_tid AND epoch = v_epoch;
      END IF;
    END IF;
  ELSE
    SELECT team, COALESCE(email, '') AS email
    INTO v_team
    FROM public.teams
    WHERE tid = v_tid
    LIMIT 1;

    SELECT ARRAY(
      SELECT DISTINCT p.id
      FROM public.puzzles p
      WHERE p.requires_start_code = TRUE
         OR COALESCE(TRIM(p.start_code), '') <> ''
         OR NOT EXISTS (
           SELECT 1 FROM public.puzzles parent
           WHERE parent.id <> p.id AND p.id = ANY(parent.next_puzzle_id)
         )
      ORDER BY p.id
    ) INTO v_starter_unlocked;

    v_effective_start := v_candidate_start;
    v_offset_seconds := 0;
    v_team_session := v_global_session;

    INSERT INTO public.team_progress (
      tid, team_name, email, mission, language, session_id,
      score, solved, unlocked, hints_used, current_puzzle, tab_switches, total_solve_seconds,
      timer_started_at, timer_offset_seconds, timer_session, gameplay_state, epoch, registered_at, updated_at
    ) VALUES (
      v_tid, COALESCE(NULLIF(TRIM(v_team.team), ''), v_tid), NULLIF(LOWER(TRIM(COALESCE(v_team.email, ''))), ''),
      '', 'PYTHON', v_sid,
      0, '{}'::BIGINT[], COALESCE(v_starter_unlocked, '{}'::BIGINT[]), '{}'::BIGINT[],
      0, 0, 0, v_effective_start, 0, v_team_session,
      jsonb_build_object('globalTimerStartedAt', v_effective_start, 'globalTimerSession', v_team_session),
      v_epoch, NOW(), NOW()
    )
    ON CONFLICT (tid) DO UPDATE SET
      score = 0,
      solved = '{}'::BIGINT[],
      unlocked = EXCLUDED.unlocked,
      hints_used = '{}'::BIGINT[],
      current_puzzle = 0,
      tab_switches = 0,
      total_solve_seconds = 0,
      state_version = 1,
      current_step = '3',
      starter_root_id = 0,
      starter_key_digest = '',
      timer_started_at = v_effective_start,
      timer_offset_seconds = 0,
      timer_session = v_team_session,
      gameplay_state = EXCLUDED.gameplay_state,
      epoch = EXCLUDED.epoch,
      updated_at = NOW();
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tid', v_tid,
    'epoch', v_epoch,
    'globalTimer', v_global_timer,
    'timerStartedAt', v_effective_start,
    'timerOffsetSeconds', v_offset_seconds,
    'timerSession', GREATEST(v_team_session, v_global_session),
    'serverNowMs', v_server_now_ms
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.report_team_tab_switch_block(
  p_tid TEXT,
  p_session_id TEXT,
  p_tab_switches INTEGER,
  p_reason TEXT DEFAULT 'TAB_SWITCH_LIMIT',
  p_session_token TEXT DEFAULT '',
  p_level INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_tabs INTEGER := GREATEST(0, COALESCE(p_tab_switches, 0));
  v_level INTEGER := GREATEST(0, LEAST(3, COALESCE(p_level, 0)));
  v_limit INTEGER := 0;
  v_limits JSONB := '{"mode":"overall","overall":0,"l1":0,"l2":0,"l3":0}'::JSONB;
  v_mode TEXT := 'overall';
  v_effective_limit INTEGER := 0;
  v_epoch INTEGER := 1;
  v_reason TEXT := LEFT(TRIM(COALESCE(p_reason, 'TAB_SWITCH_LIMIT')), 200);
BEGIN
  IF v_tid = '' THEN
    RETURN jsonb_build_object('ok', FALSE, 'blocked', FALSE, 'tabSwitchLimit', 0);
  END IF;

  PERFORM public._assert_team_session(v_tid, p_session_id, p_session_token);

  SELECT
    GREATEST(0, COALESCE(tab_switch_limit, 0)),
    COALESCE(tab_switch_limits, jsonb_build_object('mode', 'overall', 'overall', GREATEST(0, COALESCE(tab_switch_limit, 0)), 'l1', 0, 'l2', 0, 'l3', 0)),
    GREATEST(1, COALESCE(epoch, 1))
  INTO v_limit, v_limits, v_epoch
  FROM public.game_meta
  WHERE id = 1;

  v_mode := CASE WHEN LOWER(COALESCE(v_limits->>'mode', 'overall')) = 'level' THEN 'level' ELSE 'overall' END;
  IF v_mode = 'level' THEN
    IF v_level = 1 THEN
      v_effective_limit := GREATEST(0, COALESCE((v_limits->>'l1')::INTEGER, 0));
    ELSIF v_level = 2 THEN
      v_effective_limit := GREATEST(0, COALESCE((v_limits->>'l2')::INTEGER, 0));
    ELSIF v_level = 3 THEN
      v_effective_limit := GREATEST(0, COALESCE((v_limits->>'l3')::INTEGER, 0));
    ELSE
      v_effective_limit := GREATEST(0, COALESCE((v_limits->>'overall')::INTEGER, v_limit));
    END IF;
  ELSE
    v_effective_limit := GREATEST(0, COALESCE((v_limits->>'overall')::INTEGER, v_limit));
  END IF;

  -- Limit 0 means penalty only — NEVER auto-block on any tab-switch count
  IF v_effective_limit <= 0 OR v_tabs < v_effective_limit THEN
    RETURN jsonb_build_object('ok', TRUE, 'blocked', FALSE, 'tabSwitchLimit', v_effective_limit);
  END IF;

  UPDATE public.teams
  SET is_blocked = TRUE,
      blocked_reason = CASE
        WHEN v_reason = '' OR v_reason = 'TAB_SWITCH_LIMIT' THEN
          CASE
            WHEN v_mode = 'level' AND v_level IN (1, 2, 3)
              THEN 'Auto-blocked: Level ' || v_level || ' tab-switch limit reached (' || v_tabs || '/' || v_effective_limit || ').'
            ELSE 'Auto-blocked: tab-switch limit reached (' || v_tabs || '/' || v_effective_limit || ').'
          END
        ELSE v_reason
      END,
      blocked_at = NOW(),
      locked_session_id = '',
      updated_at = NOW()
  WHERE tid = v_tid;

  UPDATE public.team_progress
  SET tab_switches = GREATEST(COALESCE(tab_switches, 0), v_tabs),
      updated_at = NOW()
  WHERE tid = v_tid
    AND epoch = v_epoch;

  DELETE FROM public.team_sessions
  WHERE tid = v_tid;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'blocked', TRUE,
    'tid', v_tid,
    'tabSwitches', v_tabs,
    'tabSwitchLimit', v_effective_limit
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_team_blocked(
  p_email TEXT,
  p_password TEXT,
  p_tid TEXT,
  p_blocked BOOLEAN,
  p_reason TEXT DEFAULT '',
  p_reset_tab_switches BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_blocked BOOLEAN := COALESCE(p_blocked, FALSE);
  v_reason TEXT := LEFT(TRIM(COALESCE(p_reason, '')), 200);
  v_team_name TEXT;
  v_epoch INTEGER := 1;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required.';
  END IF;

  SELECT GREATEST(1, COALESCE(epoch, 1))
  INTO v_epoch
  FROM public.game_meta
  WHERE id = 1;

  UPDATE public.teams
  SET is_blocked = v_blocked,
      blocked_reason = CASE
        WHEN v_blocked THEN COALESCE(NULLIF(v_reason, ''), 'Blocked by admin due to tab switch.')
        ELSE ''
      END,
      blocked_at = CASE WHEN v_blocked THEN NOW() ELSE NULL END,
      locked_session_id = CASE WHEN v_blocked THEN '' ELSE locked_session_id END,
      updated_at = NOW()
  WHERE tid = v_tid
  RETURNING team INTO v_team_name;

  IF v_team_name IS NULL THEN
    RAISE EXCEPTION 'Team % not found.', v_tid;
  END IF;

  IF v_blocked THEN
    DELETE FROM public.team_sessions
    WHERE tid = v_tid;
  ELSIF COALESCE(p_reset_tab_switches, TRUE) = TRUE THEN
    -- Always reset tab switches back to 0 when unblocking a team
    UPDATE public.team_progress
    SET tab_switches = 0,
        gameplay_state = CASE
          WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN gameplay_state - 'penalty'
          ELSE gameplay_state
        END,
        updated_at = NOW()
    WHERE tid = v_tid
      AND epoch = v_epoch;

    UPDATE public.puzzle_logs
    SET tab_switches = 0
    WHERE tid = v_tid
      AND epoch = v_epoch
      AND tab_switches > 0;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tid', v_tid,
    'team', v_team_name,
    'isBlocked', v_blocked,
    'resetTabSwitches', (NOT v_blocked AND COALESCE(p_reset_tab_switches, TRUE))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_unblock_all_teams(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_epoch INTEGER := 1;
  v_unblocked_tids TEXT[] := '{}'::TEXT[];
  v_unblocked_count INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT GREATEST(1, COALESCE(epoch, 1))
  INTO v_epoch
  FROM public.game_meta
  WHERE id = 1;

  WITH updated_teams AS (
    UPDATE public.teams
    SET is_blocked = FALSE,
        blocked_reason = '',
        blocked_at = NULL,
        updated_at = NOW()
    WHERE is_blocked = TRUE
    RETURNING tid
  )
  SELECT COALESCE(ARRAY_AGG(tid), '{}'::TEXT[])
  INTO v_unblocked_tids
  FROM updated_teams;

  v_unblocked_count := COALESCE(ARRAY_LENGTH(v_unblocked_tids, 1), 0);

  IF v_unblocked_count > 0 THEN
    UPDATE public.team_progress
    SET tab_switches = 0,
        gameplay_state = CASE
          WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN gameplay_state - 'penalty'
          ELSE gameplay_state
        END,
        updated_at = NOW()
    WHERE tid = ANY(v_unblocked_tids)
      AND epoch = v_epoch;

    UPDATE public.puzzle_logs
    SET tab_switches = 0
    WHERE tid = ANY(v_unblocked_tids)
      AND epoch = v_epoch
      AND tab_switches > 0;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'unblockedCount', v_unblocked_count,
    'unblockedTids', COALESCE(TO_JSONB(v_unblocked_tids), '[]'::JSONB)
  );
END;
$$;

DROP FUNCTION IF EXISTS public.admin_set_tab_switch_limit(TEXT, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.admin_set_tab_switch_limit(
  p_email TEXT,
  p_password TEXT,
  p_limit INTEGER DEFAULT 0,
  p_limits JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_mode TEXT := 'overall';
  v_overall INTEGER := GREATEST(0, LEAST(99, COALESCE(p_limit, 0)));
  v_l1 INTEGER := 0;
  v_l2 INTEGER := 0;
  v_l3 INTEGER := 0;
  v_clean JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF p_limits IS NOT NULL AND jsonb_typeof(p_limits) = 'object' THEN
    v_mode := CASE WHEN LOWER(COALESCE(p_limits->>'mode', 'overall')) = 'level' THEN 'level' ELSE 'overall' END;
    v_overall := GREATEST(0, LEAST(99, COALESCE((p_limits->>'overall')::INTEGER, v_overall)));
    v_l1 := GREATEST(0, LEAST(99, COALESCE((p_limits->>'l1')::INTEGER, 0)));
    v_l2 := GREATEST(0, LEAST(99, COALESCE((p_limits->>'l2')::INTEGER, 0)));
    v_l3 := GREATEST(0, LEAST(99, COALESCE((p_limits->>'l3')::INTEGER, 0)));
  END IF;

  v_clean := jsonb_build_object(
    'mode', v_mode,
    'overall', v_overall,
    'l1', v_l1,
    'l2', v_l2,
    'l3', v_l3
  );

  INSERT INTO public.game_meta (id, epoch, catalog_version, tab_switch_limit, tab_switch_limits, updated_at)
  VALUES (1, 1, 1, v_overall, v_clean, NOW())
  ON CONFLICT (id) DO UPDATE SET
    tab_switch_limit = EXCLUDED.tab_switch_limit,
    tab_switch_limits = EXCLUDED.tab_switch_limits,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tabSwitchLimit', v_overall,
    'tabSwitchLimits', v_clean
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_global_timer(
  p_email TEXT,
  p_password TEXT,
  p_mode TEXT DEFAULT 'set',
  p_minutes INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_mode TEXT := LOWER(TRIM(COALESCE(p_mode, 'set')));
  v_minutes INTEGER := GREATEST(-1440, LEAST(1440, COALESCE(p_minutes, 0)));
  v_existing JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_epoch INTEGER := 1;
  v_old_enabled BOOLEAN := FALSE;
  v_old_duration INTEGER := 0;
  v_old_session INTEGER := 0;
  v_enabled BOOLEAN := FALSE;
  v_duration_seconds INTEGER := 0;
  v_next_session INTEGER := 0;
  v_max_team_session INTEGER := 0;
  v_revived_count INTEGER := 0;
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_clean JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT
    GREATEST(1, COALESCE(epoch, 1)),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_epoch, v_existing
  FROM public.game_meta
  WHERE id = 1;

  v_old_enabled := COALESCE((v_existing->>'enabled')::BOOLEAN, FALSE);
  v_old_duration := GREATEST(0, COALESCE((v_existing->>'durationSeconds')::INTEGER, 0));
  v_old_session := GREATEST(
    0,
    COALESCE(
      (v_existing->>'session')::INTEGER,
      CASE WHEN v_old_enabled THEN 1 ELSE 0 END
    )
  );

  IF v_mode = 'disable' THEN
    v_enabled := FALSE;
    v_duration_seconds := 0;
    v_next_session := v_old_session;
  ELSIF v_mode = 'reset' THEN
    -- Reset all teams' countdowns back to full duration (respecting edited duration input) and bump session >= 2
    v_duration_seconds := CASE
      WHEN v_minutes > 0 THEN LEAST(86400, v_minutes * 60)
      WHEN v_old_duration > 0 THEN LEAST(86400, v_old_duration)
      ELSE 0
    END;
    v_enabled := v_duration_seconds > 0;
    SELECT COALESCE(MAX(timer_session), 0)
    INTO v_max_team_session
    FROM public.team_progress
    WHERE epoch = v_epoch;
    v_next_session := GREATEST(GREATEST(2, v_old_session + 1), v_max_team_session + 1);

    UPDATE public.team_progress
    SET
      timer_started_at = 0,
      timer_offset_seconds = 0,
      timer_session = v_next_session,
      gameplay_state = CASE
        WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
          THEN (gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_next_session)
        ELSE jsonb_build_object('globalTimerSession', v_next_session)
      END,
      updated_at = NOW()
    WHERE epoch = v_epoch;
  ELSIF v_mode = 'adjust' THEN
    v_duration_seconds := GREATEST(0, LEAST(86400, v_old_duration + (v_minutes * 60)));
    IF v_duration_seconds <= 0 THEN
      -- Reducing duration down to 0 turns the timer off cleanly instead of deadlocking players at 00:00:00
      v_enabled := FALSE;
      v_duration_seconds := 0;
      v_next_session := v_old_session;
    ELSIF NOT v_old_enabled AND v_minutes > 0 THEN
      -- Turning timer on via +X minutes starts a clean round session
      v_enabled := TRUE;
      SELECT COALESCE(MAX(timer_session), 0)
      INTO v_max_team_session
      FROM public.team_progress
      WHERE epoch = v_epoch;
      v_next_session := CASE
        WHEN v_old_session >= 1 OR v_max_team_session >= 1 OR EXISTS (
          SELECT 1
          FROM public.team_progress tp
          WHERE tp.epoch = v_epoch
            AND (tp.timer_started_at > 0 OR COALESCE(tp.timer_offset_seconds, 0) <> 0)
        )
        THEN GREATEST(GREATEST(2, v_old_session + 1), v_max_team_session + 1)
        ELSE 1
      END;
      UPDATE public.team_progress
      SET
        timer_started_at = 0,
        timer_offset_seconds = 0,
        timer_session = v_next_session,
        gameplay_state = CASE
          WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN (gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_next_session)
          ELSE jsonb_build_object('globalTimerSession', v_next_session)
        END,
        updated_at = NOW()
      WHERE epoch = v_epoch;
    ELSIF v_old_enabled AND v_minutes > 0 THEN
      -- Adding extra time in active round: running teams get +v_minutes, and already-expired teams
      -- are revived cleanly so they receive the full v_minutes starting from NOW.
      v_enabled := TRUE;
      v_next_session := GREATEST(1, v_old_session);

      UPDATE public.team_progress tp
      SET
        timer_started_at = CASE
          WHEN (
            CEIL((v_server_now_ms - tp.timer_started_at)::NUMERIC / 1000.0)::BIGINT
            + (v_minutes * 60)
            - v_duration_seconds
          ) BETWEEN -86400 AND 86400
          THEN tp.timer_started_at
          ELSE v_server_now_ms
        END,
        timer_offset_seconds = CASE
          WHEN (
            CEIL((v_server_now_ms - tp.timer_started_at)::NUMERIC / 1000.0)::BIGINT
            + (v_minutes * 60)
            - v_duration_seconds
          ) BETWEEN -86400 AND 86400
          THEN (
            CEIL((v_server_now_ms - tp.timer_started_at)::NUMERIC / 1000.0)::BIGINT
            + (v_minutes * 60)
            - v_duration_seconds
          )::INTEGER
          ELSE GREATEST(-86400, LEAST(86400, (v_minutes * 60) - v_duration_seconds))
        END,
        timer_session = GREATEST(COALESCE(tp.timer_session, 0), v_next_session),
        gameplay_state = CASE
          WHEN tp.gameplay_state IS NOT NULL AND jsonb_typeof(tp.gameplay_state) = 'object'
            THEN jsonb_set(
              tp.gameplay_state,
              '{globalTimerStartedAt}',
              to_jsonb(
                CASE
                  WHEN (
                    CEIL((v_server_now_ms - tp.timer_started_at)::NUMERIC / 1000.0)::BIGINT
                    + (v_minutes * 60)
                    - v_duration_seconds
                  ) BETWEEN -86400 AND 86400
                  THEN tp.timer_started_at
                  ELSE v_server_now_ms
                END
              ),
              TRUE
            )
          ELSE tp.gameplay_state
        END,
        updated_at = NOW()
      WHERE tp.epoch = v_epoch
        AND tp.timer_started_at > 0
        AND (
          (v_next_session <= 1 AND COALESCE(tp.timer_session, 0) IN (0, 1))
          OR COALESCE(tp.timer_session, 0) >= v_next_session
        )
        AND (
          tp.timer_started_at + ((v_old_duration + COALESCE(tp.timer_offset_seconds, 0))::BIGINT * 1000)
        ) <= v_server_now_ms;

      GET DIAGNOSTICS v_revived_count = ROW_COUNT;
    ELSE
      v_enabled := v_old_enabled;
      v_next_session := GREATEST(1, v_old_session);
    END IF;
  ELSE
    IF v_minutes <= 0 THEN
      v_enabled := FALSE;
      v_duration_seconds := 0;
      v_next_session := v_old_session;
    ELSIF v_old_enabled THEN
      -- Updating duration mid-game keeps every team's running timer_started_at & offset intact
      v_enabled := TRUE;
      v_duration_seconds := LEAST(86400, v_minutes * 60);
      v_next_session := GREATEST(1, v_old_session);
    ELSE
      -- Turning a disabled timer ON starts a clean round session so stale previous runs do not carry over
      v_enabled := TRUE;
      v_duration_seconds := LEAST(86400, v_minutes * 60);
      SELECT COALESCE(MAX(timer_session), 0)
      INTO v_max_team_session
      FROM public.team_progress
      WHERE epoch = v_epoch;
      v_next_session := CASE
        WHEN v_old_session >= 1 OR v_max_team_session >= 1 OR EXISTS (
          SELECT 1
          FROM public.team_progress tp
          WHERE tp.epoch = v_epoch
            AND (tp.timer_started_at > 0 OR COALESCE(tp.timer_offset_seconds, 0) <> 0)
        )
        THEN GREATEST(GREATEST(2, v_old_session + 1), v_max_team_session + 1)
        ELSE 1
      END;

      UPDATE public.team_progress
      SET
        timer_started_at = 0,
        timer_offset_seconds = 0,
        timer_session = v_next_session,
        gameplay_state = CASE
          WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN (gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_next_session)
          ELSE jsonb_build_object('globalTimerSession', v_next_session)
        END,
        updated_at = NOW()
      WHERE epoch = v_epoch;
    END IF;
  END IF;

  v_clean := jsonb_build_object(
    'enabled', v_enabled,
    'durationSeconds', v_duration_seconds,
    'session', v_next_session,
    'updatedAtMs', v_server_now_ms,
    'updatedAt', NOW()
  );

  INSERT INTO public.game_meta (id, epoch, catalog_version, global_timer, updated_at)
  VALUES (1, 1, 1, v_clean, NOW())
  ON CONFLICT (id) DO UPDATE SET
    global_timer = EXCLUDED.global_timer,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'ok', TRUE,
    'globalTimer', v_clean,
    'revivedTeams', v_revived_count
  );
END;
$$;

DROP FUNCTION IF EXISTS public.admin_set_map_config(TEXT, TEXT, BOOLEAN, INTEGER);
CREATE OR REPLACE FUNCTION public.admin_set_map_config(
  p_email TEXT,
  p_password TEXT,
  p_enabled BOOLEAN DEFAULT FALSE,
  p_total_fragments INTEGER DEFAULT 6,
  p_part_puzzle_ids JSONB DEFAULT NULL,
  p_full_map_puzzle_ids JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_enabled BOOLEAN := COALESCE(p_enabled, FALSE);
  v_total_fragments INTEGER := GREATEST(1, LEAST(20, COALESCE(p_total_fragments, 6)));
  v_existing JSONB := '{}'::JSONB;
  v_parts_raw JSONB;
  v_full_raw JSONB;
  v_parts_clean JSONB := '[]'::JSONB;
  v_full_clean JSONB := '[]'::JSONB;
  v_idx INTEGER;
  v_item JSONB;
  v_arr JSONB;
  v_clean JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT COALESCE(map_config, '{}'::JSONB)
  INTO v_existing
  FROM public.game_meta
  WHERE id = 1;

  v_parts_raw := COALESCE(
    CASE WHEN p_part_puzzle_ids IS NOT NULL AND jsonb_typeof(p_part_puzzle_ids) = 'array' THEN p_part_puzzle_ids ELSE NULL END,
    CASE WHEN jsonb_typeof(v_existing->'partPuzzleIds') = 'array' THEN v_existing->'partPuzzleIds' ELSE '[]'::JSONB END
  );

  v_full_raw := COALESCE(
    CASE WHEN p_full_map_puzzle_ids IS NOT NULL AND jsonb_typeof(p_full_map_puzzle_ids) = 'array' THEN p_full_map_puzzle_ids ELSE NULL END,
    CASE WHEN jsonb_typeof(v_existing->'fullMapPuzzleIds') = 'array' THEN v_existing->'fullMapPuzzleIds' ELSE '[]'::JSONB END
  );

  FOR v_idx IN 0..(v_total_fragments - 1) LOOP
    v_item := COALESCE(v_parts_raw->v_idx, '[]'::JSONB);
    IF jsonb_typeof(v_item) = 'array' THEN
      SELECT COALESCE(jsonb_agg(DISTINCT val ORDER BY val), '[]'::JSONB)
      INTO v_arr
      FROM (
        SELECT FLOOR((elem#>>'{}')::NUMERIC)::BIGINT AS val
        FROM jsonb_array_elements(v_item) AS elem
        WHERE (elem#>>'{}') ~ '^[0-9]+$'
          AND FLOOR((elem#>>'{}')::NUMERIC)::BIGINT >= 1
      ) sub;
    ELSE
      v_arr := '[]'::JSONB;
    END IF;
    v_parts_clean := v_parts_clean || jsonb_build_array(COALESCE(v_arr, '[]'::JSONB));
  END LOOP;

  SELECT COALESCE(jsonb_agg(DISTINCT val ORDER BY val), '[]'::JSONB)
  INTO v_full_clean
  FROM (
    SELECT FLOOR((elem#>>'{}')::NUMERIC)::BIGINT AS val
    FROM jsonb_array_elements(v_full_raw) AS elem
    WHERE (elem#>>'{}') ~ '^[0-9]+$'
      AND FLOOR((elem#>>'{}')::NUMERIC)::BIGINT >= 1
  ) sub;

  v_clean := jsonb_build_object(
    'enabled', v_enabled,
    'totalFragments', v_total_fragments,
    'partPuzzleIds', v_parts_clean,
    'fullMapPuzzleIds', COALESCE(v_full_clean, '[]'::JSONB),
    'updatedAt', NOW()
  );

  INSERT INTO public.game_meta (id, epoch, catalog_version, map_config, updated_at)
  VALUES (1, 1, 1, v_clean, NOW())
  ON CONFLICT (id) DO UPDATE SET
    map_config = EXCLUDED.map_config,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'ok', TRUE,
    'mapConfig', v_clean
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_adjust_team_timer(
  p_email TEXT,
  p_password TEXT,
  p_tid TEXT,
  p_mode TEXT DEFAULT 'adjust',
  p_minutes INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_mode TEXT := LOWER(TRIM(COALESCE(p_mode, 'adjust')));
  v_minutes INTEGER := GREATEST(-1440, LEAST(1440, COALESCE(p_minutes, 0)));
  v_epoch INTEGER := 1;
  v_global_timer JSONB := '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB;
  v_global_enabled BOOLEAN := FALSE;
  v_base_duration_sec INTEGER := 0;
  v_global_session INTEGER := 0;
  v_team RECORD;
  v_prog RECORD;
  v_curr_offset INTEGER := 0;
  v_next_offset INTEGER := 0;
  v_timer_started_at BIGINT := 0;
  v_team_session INTEGER := 0;
  v_curr_deadline_ms BIGINT := 0;
  v_needed_offset BIGINT := 0;
  v_starter_unlocked BIGINT[];
  v_server_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required.';
  END IF;

  SELECT tid, team, COALESCE(email, '') AS email
  INTO v_team
  FROM public.teams
  WHERE tid = v_tid
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found.', v_tid;
  END IF;

  SELECT
    GREATEST(1, COALESCE(epoch, 1)),
    COALESCE(global_timer, '{"enabled":false,"durationSeconds":0,"session":0,"updatedAt":null}'::JSONB)
  INTO v_epoch, v_global_timer
  FROM public.game_meta
  WHERE id = 1;

  v_global_enabled := COALESCE((v_global_timer->>'enabled')::BOOLEAN, FALSE);
  v_base_duration_sec := GREATEST(0, COALESCE((v_global_timer->>'durationSeconds')::INTEGER, 0));
  v_global_session := GREATEST(
    0,
    COALESCE(
      (v_global_timer->>'session')::INTEGER,
      CASE WHEN v_global_enabled THEN 1 ELSE 0 END
    )
  );

  SELECT epoch, timer_started_at, timer_offset_seconds, timer_session, gameplay_state
  INTO v_prog
  FROM public.team_progress
  WHERE tid = v_tid
  FOR UPDATE;

  IF FOUND AND COALESCE(v_prog.epoch, 1) = v_epoch THEN
    v_team_session := COALESCE(v_prog.timer_session, 0);
    IF v_global_session <= 1 OR v_team_session >= v_global_session THEN
      v_timer_started_at := GREATEST(0::BIGINT, COALESCE(v_prog.timer_started_at, 0::BIGINT));
      v_curr_offset := COALESCE(v_prog.timer_offset_seconds, 0);
    ELSE
      v_timer_started_at := 0;
      v_curr_offset := 0;
      v_team_session := v_global_session;
    END IF;
    v_team_session := GREATEST(v_team_session, v_global_session);

    IF v_mode = 'restart' THEN
      v_timer_started_at := 0;
      v_next_offset := 0;
      v_team_session := GREATEST(2, v_global_session + 1, v_team_session + 1);
    ELSIF v_mode = 'reset' THEN
      v_next_offset := 0;
    ELSIF v_mode = 'set' THEN
      v_next_offset := GREATEST(-86400, LEAST(86400, v_minutes * 60));
    ELSE
      IF v_minutes > 0 AND v_global_enabled AND v_timer_started_at > 0 THEN
        v_curr_deadline_ms := v_timer_started_at + ((v_base_duration_sec + v_curr_offset)::BIGINT * 1000);
        IF v_curr_deadline_ms <= v_server_now_ms THEN
          -- Team already expired: grant the full v_minutes starting from NOW
          v_needed_offset := CEIL((v_server_now_ms - v_timer_started_at)::NUMERIC / 1000.0)::BIGINT + (v_minutes * 60) - v_base_duration_sec;
          IF v_needed_offset > 86400 OR v_needed_offset < -86400 THEN
            v_timer_started_at := v_server_now_ms;
            v_next_offset := GREATEST(-86400, LEAST(86400, (v_minutes * 60) - v_base_duration_sec));
          ELSE
            v_next_offset := v_needed_offset::INTEGER;
          END IF;
        ELSE
          v_next_offset := GREATEST(-86400, LEAST(86400, v_curr_offset + (v_minutes * 60)));
        END IF;
      ELSE
        v_next_offset := GREATEST(-86400, LEAST(86400, v_curr_offset + (v_minutes * 60)));
      END IF;
    END IF;

    UPDATE public.team_progress
    SET timer_started_at = v_timer_started_at,
        timer_offset_seconds = v_next_offset,
        timer_session = v_team_session,
        gameplay_state = CASE
          WHEN v_mode = 'restart' AND gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN (gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_team_session, 'timerRestartedAtMs', v_server_now_ms)
          WHEN v_mode = 'restart'
            THEN jsonb_build_object('globalTimerSession', v_team_session, 'timerRestartedAtMs', v_server_now_ms)
          WHEN v_timer_started_at > 0 AND gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN gameplay_state || jsonb_build_object('globalTimerStartedAt', v_timer_started_at, 'globalTimerSession', v_team_session)
          WHEN gameplay_state IS NOT NULL AND jsonb_typeof(gameplay_state) = 'object'
            THEN (gameplay_state - 'globalTimerStartedAt') || jsonb_build_object('globalTimerSession', v_team_session)
          ELSE gameplay_state
        END,
        updated_at = NOW()
    WHERE tid = v_tid
      AND epoch = v_epoch;
  ELSE
    v_timer_started_at := 0;
    IF v_mode = 'restart' THEN
      v_team_session := GREATEST(2, v_global_session + 1);
      v_next_offset := 0;
    ELSIF v_mode = 'reset' THEN
      v_team_session := v_global_session;
      v_next_offset := 0;
    ELSE
      v_team_session := v_global_session;
      v_next_offset := GREATEST(-86400, LEAST(86400, v_minutes * 60));
    END IF;

    SELECT ARRAY(
      SELECT DISTINCT p.id
      FROM public.puzzles p
      WHERE p.requires_start_code = TRUE
         OR COALESCE(TRIM(p.start_code), '') <> ''
         OR NOT EXISTS (
           SELECT 1 FROM public.puzzles parent
           WHERE parent.id <> p.id AND p.id = ANY(parent.next_puzzle_id)
         )
      ORDER BY p.id
    ) INTO v_starter_unlocked;

    INSERT INTO public.team_progress (
      tid, team_name, email, mission, language, session_id,
      score, solved, unlocked, hints_used, current_puzzle, tab_switches, total_solve_seconds,
      timer_started_at, timer_offset_seconds, timer_session, gameplay_state, epoch, registered_at, updated_at
    ) VALUES (
      v_tid, COALESCE(NULLIF(TRIM(v_team.team), ''), v_tid),
      NULLIF(LOWER(TRIM(COALESCE(v_team.email, ''))), ''), '', 'PYTHON', '',
      0, '{}'::BIGINT[], COALESCE(v_starter_unlocked, '{}'::BIGINT[]), '{}'::BIGINT[],
      0, 0, 0, 0, v_next_offset, v_team_session,
      CASE
        WHEN v_mode = 'restart'
          THEN jsonb_build_object('globalTimerSession', v_team_session, 'timerRestartedAtMs', v_server_now_ms)
        ELSE '{}'::JSONB
      END,
      v_epoch, NOW(), NOW()
    )
    ON CONFLICT (tid) DO UPDATE SET
      score = 0,
      solved = '{}'::BIGINT[],
      unlocked = EXCLUDED.unlocked,
      hints_used = '{}'::BIGINT[],
      current_puzzle = 0,
      tab_switches = 0,
      total_solve_seconds = 0,
      state_version = 1,
      current_step = '2',
      starter_root_id = 0,
      starter_key_digest = '',
      gameplay_state = EXCLUDED.gameplay_state,
      timer_started_at = 0,
      timer_offset_seconds = v_next_offset,
      timer_session = v_team_session,
      epoch = EXCLUDED.epoch,
      updated_at = NOW();
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tid', v_tid,
    'team', TRIM(v_team.team),
    'epoch', v_epoch,
    'timerStartedAt', v_timer_started_at,
    'timerOffsetSeconds', v_next_offset,
    'timerSession', GREATEST(v_team_session, v_global_session),
    'serverNowMs', v_server_now_ms
  );
END;
$$;

-- K. Admin Device Share-Lock Inspection & Resolution RPCs
CREATE OR REPLACE FUNCTION public.admin_list_device_locks(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'tid', UPPER(TRIM(t.tid)),
        'team', TRIM(t.team),
        'email', COALESCE(t.email, ''),
        'emails', COALESCE(t.emails, '{}'::TEXT[]),
        'isBlocked', COALESCE(t.is_blocked, FALSE),
        'deviceLocked', COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> '',
        'lockedDeviceTag', CASE
          WHEN COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> ''
            THEN UPPER(RIGHT(TRIM(t.locked_device_id), 6))
          ELSE ''
        END,
        'deviceLockedAt', t.device_locked_at,
        'multiDeviceAttempts', COALESCE(t.multi_device_attempts, 0),
        'lastMultiDeviceAt', t.last_multi_device_at
      )
      ORDER BY
        (COALESCE(t.multi_device_attempts, 0) > 0) DESC,
        (COALESCE(NULLIF(TRIM(t.locked_device_id), ''), '') <> '') DESC,
        UPPER(TRIM(t.tid)) ASC
    ),
    '[]'::JSONB
  )
  INTO v_rows
  FROM public.teams t;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_clear_team_device_lock(
  p_email TEXT,
  p_password TEXT,
  p_tid TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_team_name TEXT;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  IF v_tid = '' THEN
    RAISE EXCEPTION 'Team ID is required.';
  END IF;

  UPDATE public.teams
  SET
    locked_device_id = '',
    locked_session_id = '',
    device_locked_at = NULL,
    multi_device_attempts = 0,
    last_multi_device_at = NULL,
    updated_at = NOW()
  WHERE tid = v_tid
  RETURNING team INTO v_team_name;

  IF v_team_name IS NULL THEN
    RAISE EXCEPTION 'Team % not found.', v_tid;
  END IF;

  DELETE FROM public.team_sessions
  WHERE tid = v_tid;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tid', v_tid,
    'team', v_team_name
  );
END;
$$;

DROP FUNCTION IF EXISTS public.clear_team_device_lock(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.clear_team_device_lock(TEXT, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.clear_team_device_lock(
  p_email TEXT DEFAULT '',
  p_security_key TEXT DEFAULT '',
  p_tid TEXT DEFAULT '',
  p_session_id TEXT DEFAULT '',
  p_session_token TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_email TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_key TEXT := UPPER(TRIM(COALESCE(p_security_key, '')));
  v_tid TEXT := UPPER(TRIM(COALESCE(p_tid, '')));
  v_sid TEXT := LOWER(TRIM(COALESCE(p_session_id, '')));
  v_token TEXT := LOWER(TRIM(COALESCE(p_session_token, '')));
  v_team RECORD;
BEGIN
  IF v_tid <> '' AND v_sid <> '' AND v_token <> '' THEN
    SELECT t.tid, t.team, COALESCE(t.is_blocked, FALSE) AS is_blocked
    INTO v_team
    FROM public.team_sessions s
    JOIN public.teams t ON t.tid = s.tid
    WHERE s.tid = v_tid
      AND s.session_id = v_sid
      AND s.token_digest = encode(digest(v_token, 'sha256'), 'hex')
      AND LOWER(TRIM(COALESCE(t.locked_session_id, ''))) = v_sid
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', FALSE, 'error', 'Invalid or expired team session.');
    END IF;

    IF COALESCE(v_team.is_blocked, FALSE) = TRUE THEN
      RETURN jsonb_build_object('ok', FALSE, 'error', 'Team is blocked.');
    END IF;
  ELSIF v_email <> '' AND v_key <> '' THEN
    SELECT tid, team, security_key_hash, COALESCE(is_blocked, FALSE) AS is_blocked
    INTO v_team
    FROM public.teams
    WHERE LOWER(email) = v_email
       OR emails @> ARRAY[v_email]
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT tid, team, security_key_hash, COALESCE(is_blocked, FALSE) AS is_blocked
      INTO v_team
      FROM public.teams
      WHERE LOWER(TRIM(COALESCE(email, ''))) = v_email
         OR v_email = ANY (SELECT LOWER(TRIM(e)) FROM UNNEST(emails) AS e)
      LIMIT 1;
    END IF;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', FALSE, 'error', 'Invalid email or security key.');
    END IF;

    IF COALESCE(NULLIF(TRIM(v_team.security_key_hash), ''), '') = ''
       OR (
         crypt(v_key, v_team.security_key_hash) <> v_team.security_key_hash
         AND (
           TRIM(COALESCE(p_security_key, '')) = v_key
           OR crypt(TRIM(COALESCE(p_security_key, '')), v_team.security_key_hash) <> v_team.security_key_hash
         )
       ) THEN
      RETURN jsonb_build_object('ok', FALSE, 'error', 'Invalid email or security key.');
    END IF;

    IF COALESCE(v_team.is_blocked, FALSE) = TRUE THEN
      RETURN jsonb_build_object('ok', FALSE, 'error', 'Team is blocked.');
    END IF;

    v_tid := UPPER(TRIM(v_team.tid));
  ELSE
    RETURN jsonb_build_object('ok', FALSE, 'error', 'Active session or email and security key required.');
  END IF;

  -- Clear the device lock & active session for this team so another device can sign in cleanly
  UPDATE public.teams
  SET
    locked_device_id = '',
    locked_session_id = '',
    device_locked_at = NULL,
    multi_device_attempts = 0,
    last_multi_device_at = NULL,
    updated_at = NOW()
  WHERE tid = v_tid;

  DELETE FROM public.team_sessions
  WHERE tid = v_tid;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tid', v_tid,
    'team', TRIM(v_team.team)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_clear_all_device_locks(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cleared INTEGER := 0;
BEGIN
  PERFORM public._assert_admin(p_email, p_password);

  UPDATE public.teams
  SET
    locked_device_id = '',
    locked_session_id = '',
    device_locked_at = NULL,
    multi_device_attempts = 0,
    last_multi_device_at = NULL,
    updated_at = NOW()
  WHERE COALESCE(locked_device_id, '') <> ''
     OR COALESCE(locked_session_id, '') <> ''
     OR device_locked_at IS NOT NULL
     OR COALESCE(multi_device_attempts, 0) > 0
     OR last_multi_device_at IS NOT NULL;

  GET DIAGNOSTICS v_cleared = ROW_COUNT;

  DELETE FROM public.team_sessions WHERE TRUE;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'clearedCount', v_cleared
  );
END;
$$;

DROP FUNCTION IF EXISTS public.report_team_tab_switch_block(TEXT, TEXT, INTEGER, TEXT, TEXT);

REVOKE ALL ON FUNCTION
  public.check_team_block_status(TEXT, TEXT),
  public.start_team_timer(TEXT, TEXT, TEXT, BIGINT),
  public.report_team_tab_switch_block(TEXT, TEXT, INTEGER, TEXT, TEXT, INTEGER),
  public.admin_set_team_blocked(TEXT, TEXT, TEXT, BOOLEAN, TEXT, BOOLEAN),
  public.admin_unblock_all_teams(TEXT, TEXT),
  public.admin_set_tab_switch_limit(TEXT, TEXT, INTEGER, JSONB),
  public.admin_set_global_timer(TEXT, TEXT, TEXT, INTEGER),
  public.admin_set_map_config(TEXT, TEXT, BOOLEAN, INTEGER, JSONB, JSONB),
  public.admin_adjust_team_timer(TEXT, TEXT, TEXT, TEXT, INTEGER),
  public.admin_list_device_locks(TEXT, TEXT),
  public.admin_clear_team_device_lock(TEXT, TEXT, TEXT),
  public.clear_team_device_lock(TEXT, TEXT, TEXT, TEXT, TEXT),
  public.admin_clear_all_device_locks(TEXT, TEXT),
  public.admin_prune_stale_data(TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_team_progress_tid_epoch
  ON public.team_progress (tid, epoch);
CREATE INDEX IF NOT EXISTS idx_teams_is_blocked
  ON public.teams (is_blocked) WHERE is_blocked = TRUE;

REVOKE ALL ON FUNCTION public.create_admin_session(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_admin_session(TEXT, TEXT) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.revoke_admin_session(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_session(TEXT, TEXT) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.check_team_block_status(TEXT, TEXT),
  public.start_team_timer(TEXT, TEXT, TEXT, BIGINT),
  public.report_team_tab_switch_block(TEXT, TEXT, INTEGER, TEXT, TEXT, INTEGER),
  public.admin_set_team_blocked(TEXT, TEXT, TEXT, BOOLEAN, TEXT, BOOLEAN),
  public.admin_unblock_all_teams(TEXT, TEXT),
  public.admin_set_tab_switch_limit(TEXT, TEXT, INTEGER, JSONB),
  public.admin_set_global_timer(TEXT, TEXT, TEXT, INTEGER),
  public.admin_set_map_config(TEXT, TEXT, BOOLEAN, INTEGER, JSONB, JSONB),
  public.admin_adjust_team_timer(TEXT, TEXT, TEXT, TEXT, INTEGER),
  public.admin_list_device_locks(TEXT, TEXT),
  public.admin_clear_team_device_lock(TEXT, TEXT, TEXT),
  public.clear_team_device_lock(TEXT, TEXT, TEXT, TEXT, TEXT),
  public.admin_clear_all_device_locks(TEXT, TEXT),
  public.admin_prune_stale_data(TEXT, TEXT)
TO anon, authenticated;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.game_meta;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.team_progress;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;




