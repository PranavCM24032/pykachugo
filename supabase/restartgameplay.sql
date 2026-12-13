-- Reset live gameplay state, sessions, logs, team penalty blocks, and rate limits while preserving catalog and admin accounts.
DELETE FROM public.puzzle_logs WHERE TRUE;
DELETE FROM public.team_progress WHERE TRUE;
DELETE FROM public.team_registrations WHERE TRUE;
DELETE FROM public.team_sessions WHERE TRUE;
DELETE FROM public.rate_limit_windows WHERE TRUE;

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
  updated_at = NOW();
