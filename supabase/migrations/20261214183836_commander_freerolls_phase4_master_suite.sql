-- @live-proof: to_regprocedure('public.commander_freeroll_aggregate_sessions(integer[],timestamptz,timestamptz,timestamptz)') IS NOT NULL AND to_regprocedure('public.commander_freeroll_podium_autoseat(integer,uuid,uuid,uuid,integer,integer)') IS NOT NULL AND to_regclass('public.commander_freeroll_hour_disputes') IS NOT NULL AND to_regclass('public.commander_freeroll_rsvp_nonces') IS NOT NULL AND to_regclass('public.commander_freeroll_club_templates') IS NOT NULL
-- Club Commander Free Rolls Phase 4 Master Suite — Additive Schema, Storage Bucket & Atomic RPCs
--
-- 1. Idempotent `commander-assets` public bucket provisioning (when Supabase `storage.buckets` exists)
-- 2. Partial index on open `commander_player_sessions` (`check_out_at IS NULL`) for live seated accrual
-- 3. Additive columns on `commander_freerolls` (`recurrence_rule`, `chop_agreement`, `last_full_sync_at`)
-- 4. Additive columns on `commander_freeroll_qualifications` (`integrity_score`, `integrity_flags`, `dispute_adjusted_minutes`)
-- 5. Service-role-bounded tables:
--    - `commander_freeroll_hour_disputes` (pre-event player missing-hours review queue)
--    - `commander_freeroll_rsvp_nonces` (single-use signed 1-tap RSVP replay protection)
--    - `commander_freeroll_club_templates` (reusable custom club freeroll presets)
-- 6. Set-based SQL session window & open-session aggregation RPC (`commander_freeroll_aggregate_sessions`)
-- 7. Atomic 1-scan Podium check-in balanced table/seat draw RPC (`commander_freeroll_podium_autoseat`)

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Provision public `commander-assets` bucket on Supabase instances for sponsor logos
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'commander-assets',
      'commander-assets',
      TRUE,
      3145728,
      ARRAY['image/png', 'image/jpeg', 'image/webp']
    )
    ON CONFLICT (id) DO UPDATE
      SET public = TRUE,
          file_size_limit = GREATEST(COALESCE(storage.buckets.file_size_limit, 0), 3145728);
  END IF;
END
$$;

-- 2. Partial index for currently seated (open) cash game sessions
CREATE INDEX IF NOT EXISTS idx_commander_player_sessions_venue_open
  ON public.commander_player_sessions (venue_id, check_in_at DESC)
  WHERE check_out_at IS NULL;

-- 3. Additive columns on public.commander_freerolls
ALTER TABLE public.commander_freerolls
  ADD COLUMN IF NOT EXISTS recurrence_rule JSONB,
  ADD COLUMN IF NOT EXISTS chop_agreement JSONB,
  ADD COLUMN IF NOT EXISTS last_full_sync_at TIMESTAMPTZ;

-- 4. Additive columns on public.commander_freeroll_qualifications
ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS integrity_score INTEGER NOT NULL DEFAULT 100
    CHECK (integrity_score >= 0 AND integrity_score <= 100),
  ADD COLUMN IF NOT EXISTS integrity_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS dispute_adjusted_minutes NUMERIC(10,2) NOT NULL DEFAULT 0;

-- 5A. Pre-event Missing-Hours Player Self-Service Dispute Queue
CREATE TABLE IF NOT EXISTS public.commander_freeroll_hour_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id INTEGER NOT NULL,
  freeroll_id UUID NOT NULL REFERENCES public.commander_freerolls(id) ON DELETE CASCADE,
  player_id UUID NOT NULL,
  player_name TEXT,
  session_date DATE NOT NULL,
  table_number INTEGER,
  claimed_minutes INTEGER NOT NULL CHECK (claimed_minutes > 0 AND claimed_minutes <= 1440),
  player_notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approved_minutes INTEGER CHECK (approved_minutes IS NULL OR (approved_minutes >= 0 AND approved_minutes <= 1440)),
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  reviewer_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_commander_freeroll_hour_disputes_venue_status
  ON public.commander_freeroll_hour_disputes (venue_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_freeroll_hour_disputes_freeroll_player
  ON public.commander_freeroll_hour_disputes (freeroll_id, player_id);

ALTER TABLE public.commander_freeroll_hour_disputes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_freeroll_hour_disputes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_freeroll_hour_disputes TO service_role;

-- 5B. Single-Use Nonce Ledger for Signed 1-Tap Confirm/Decline RSVP Links
CREATE TABLE IF NOT EXISTS public.commander_freeroll_rsvp_nonces (
  jti TEXT PRIMARY KEY,
  freeroll_id UUID NOT NULL REFERENCES public.commander_freerolls(id) ON DELETE CASCADE,
  venue_id INTEGER NOT NULL,
  player_id UUID NOT NULL,
  action_status TEXT NOT NULL CHECK (action_status IN ('confirmed', 'declined')),
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commander_freeroll_rsvp_nonces_expires
  ON public.commander_freeroll_rsvp_nonces (expires_at);

ALTER TABLE public.commander_freeroll_rsvp_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_freeroll_rsvp_nonces FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_freeroll_rsvp_nonces TO service_role;

-- 5C. Reusable Custom Club Freeroll Preset Library
CREATE TABLE IF NOT EXISTS public.commander_freeroll_club_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id INTEGER NOT NULL,
  operator_group_key TEXT,
  name TEXT NOT NULL,
  subtitle TEXT,
  category TEXT NOT NULL DEFAULT 'Custom Club Preset',
  qualification_type TEXT NOT NULL DEFAULT 'cash_hours',
  template_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_commander_freeroll_club_templates_venue
  ON public.commander_freeroll_club_templates (venue_id, created_at DESC);

ALTER TABLE public.commander_freeroll_club_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_freeroll_club_templates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_freeroll_club_templates TO service_role;

-- 6. High-Throughput Windowed & Open-Session Cash Aggregation RPC (removes 5,000-row JS cap)
CREATE OR REPLACE FUNCTION public.commander_freeroll_aggregate_sessions(
  p_venue_ids INTEGER[],
  p_window_start TIMESTAMPTZ DEFAULT NULL,
  p_window_end TIMESTAMPTZ DEFAULT NULL,
  p_as_of TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  session_id UUID,
  venue_id INTEGER,
  player_id UUID,
  player_name TEXT,
  check_in_at TIMESTAMPTZ,
  check_out_at TIMESTAMPTZ,
  effective_start TIMESTAMPTZ,
  effective_end TIMESTAMPTZ,
  clamped_minutes NUMERIC,
  paused_minutes NUMERIC,
  is_open_session BOOLEAN,
  auto_closed BOOLEAN,
  table_number INTEGER,
  is_private BOOLEAN,
  stakes TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH normalized AS (
    SELECT
      s.id AS session_id,
      s.venue_id,
      s.player_id,
      s.player_name,
      s.check_in_at,
      s.check_out_at,
      (s.check_out_at IS NULL AND COALESCE(s.status, 'active') IN ('active', 'seated', 'paused', 'open')) AS is_open_session,
      COALESCE((s.metadata->>'auto_closed')::boolean, FALSE)
        OR COALESCE(s.metadata->>'close_reason', '') IN ('auto_timeout', 'stale_cleanup', 'abandoned') AS auto_closed,
      CASE
        WHEN (s.metadata->>'table_number') ~ '^[0-9]+$' THEN (s.metadata->>'table_number')::integer
        ELSE NULL
      END AS table_number,
      COALESCE((s.metadata->>'is_private')::boolean, FALSE) AS is_private,
      COALESCE(s.metadata->>'stakes', '') AS stakes,
      GREATEST(0, COALESCE((s.metadata->>'total_paused_minutes')::numeric, 0)) AS raw_paused_minutes,
      s.total_time_minutes,
      CASE
        WHEN s.check_out_at IS NOT NULL AND s.check_out_at > s.check_in_at THEN s.check_out_at
        WHEN COALESCE(s.total_time_minutes, 0) > 0 THEN s.check_in_at + (s.total_time_minutes * INTERVAL '1 minute')
        WHEN s.check_out_at IS NULL AND COALESCE(s.status, 'active') IN ('active', 'seated', 'paused', 'open')
          THEN GREATEST(s.check_in_at, COALESCE(p_as_of, NOW()))
        ELSE s.check_in_at
      END AS raw_end
    FROM public.commander_player_sessions s
    WHERE p_venue_ids IS NOT NULL
      AND s.venue_id = ANY(p_venue_ids)
      AND s.player_id IS NOT NULL
      AND s.check_in_at IS NOT NULL
      AND COALESCE(s.status, 'completed') NOT IN ('cancelled', 'void', 'rejected')
      AND (p_window_end IS NULL OR s.check_in_at <= p_window_end)
      AND (
        p_window_start IS NULL
        OR s.check_out_at IS NULL
        OR s.check_out_at >= p_window_start
        OR (s.check_out_at IS NULL AND COALESCE(s.total_time_minutes, 0) > 0 AND (s.check_in_at + (s.total_time_minutes * INTERVAL '1 minute')) >= p_window_start)
      )
  ),
  clamped AS (
    SELECT
      n.*,
      GREATEST(n.check_in_at, COALESCE(p_window_start, n.check_in_at)) AS eff_start,
      LEAST(n.raw_end, COALESCE(p_window_end, n.raw_end), COALESCE(p_as_of, NOW())) AS eff_end,
      GREATEST(0.0, EXTRACT(EPOCH FROM (n.raw_end - n.check_in_at)) / 60.0) AS raw_span_mins
    FROM normalized n
  )
  SELECT
    c.session_id,
    c.venue_id,
    c.player_id,
    c.player_name,
    c.check_in_at,
    c.check_out_at,
    c.eff_start AS effective_start,
    c.eff_end AS effective_end,
    ROUND(
      CASE
        WHEN c.total_time_minutes IS NOT NULL
             AND c.total_time_minutes > 0
             AND c.raw_span_mins > 0
             AND c.total_time_minutes::numeric < c.raw_span_mins
        THEN ((EXTRACT(EPOCH FROM (c.eff_end - c.eff_start)) / 60.0) * (c.total_time_minutes::numeric / c.raw_span_mins))::numeric
        ELSE (EXTRACT(EPOCH FROM (c.eff_end - c.eff_start)) / 60.0)::numeric
      END,
      2
    ) AS clamped_minutes,
    ROUND(
      CASE
        WHEN c.raw_span_mins > 0
        THEN (c.raw_paused_minutes * ((EXTRACT(EPOCH FROM (c.eff_end - c.eff_start)) / 60.0)::numeric / c.raw_span_mins::numeric))
        ELSE 0::numeric
      END,
      2
    ) AS paused_minutes,
    c.is_open_session,
    c.auto_closed,
    c.table_number,
    c.is_private,
    c.stakes
  FROM clamped c
  WHERE c.eff_end > c.eff_start
  ORDER BY c.check_in_at ASC;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_aggregate_sessions(INTEGER[], TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_aggregate_sessions(INTEGER[], TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- 7. Atomic 1-Scan Podium Check-In -> Balanced Table & Seat Assignment RPC
CREATE OR REPLACE FUNCTION public.commander_freeroll_podium_autoseat(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_qualification_id UUID,
  p_tournament_id UUID,
  p_default_chips INTEGER DEFAULT 15000,
  p_max_seats_per_table INTEGER DEFAULT 9
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fr_status TEXT;
  v_tourney RECORD;
  v_qual RECORD;
  v_max_seats INTEGER := LEAST(10, GREATEST(2, COALESCE(p_max_seats_per_table, 9)));
  v_candidate_tables INTEGER[];
  v_table_count INTEGER;
  v_chosen_table INTEGER;
  v_chosen_seat INTEGER;
  v_entry_id UUID;
  v_existing_table INTEGER;
  v_existing_seat INTEGER;
  v_starting INTEGER;
  v_bonus INTEGER;
  v_total INTEGER;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN jsonb_build_object('status', 'invalid_chips');
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_fr_status = 'cancelled' THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  -- Lock tournament row first so concurrent podium scans serialize cleanly on seat draw.
  SELECT id, venue_id, status, max_entries, settings
  INTO v_tourney
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'tournament_not_found');
  END IF;

  SELECT id, player_id, player_name, starting_chips, bonus_chips, bagged_chips,
         tier_label, dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
  INTO v_qual
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'qualification_not_found');
  END IF;

  v_starting := GREATEST(
    0,
    COALESCE(NULLIF(v_qual.bagged_chips, 0), NULLIF(v_qual.starting_chips, 0), p_default_chips)
  );
  v_bonus := GREATEST(0, COALESCE(v_qual.bonus_chips, 0));
  v_total := v_starting + v_bonus;

  -- Check if already seeded with a valid table & seat.
  IF v_qual.seeded_entry_id IS NOT NULL THEN
    SELECT id, table_number, seat_number
    INTO v_entry_id, v_existing_table, v_existing_seat
    FROM public.commander_tournament_entries
    WHERE id = v_qual.seeded_entry_id
      AND tournament_id = p_tournament_id
    FOR UPDATE;

    IF FOUND AND v_existing_table IS NOT NULL AND v_existing_seat IS NOT NULL THEN
      UPDATE public.commander_freeroll_qualifications
      SET seat_draw_table = v_existing_table,
          seat_draw_seat = v_existing_seat,
          updated_at = NOW()
      WHERE id = v_qual.id;

      RETURN jsonb_build_object(
        'status', 'already_seated',
        'entry_id', v_entry_id,
        'table_number', v_existing_table,
        'seat_number', v_existing_seat,
        'total_chips', v_total
      );
    END IF;
  END IF;

  -- Resolve configured tournament table pool (settings.assigned_tables or active entry tables or balanced 1..N pool).
  IF v_tourney.settings IS NOT NULL AND jsonb_typeof(v_tourney.settings->'assigned_tables') = 'array' THEN
    SELECT ARRAY_AGG(DISTINCT tbl_num ORDER BY tbl_num)
    INTO v_candidate_tables
    FROM (
      SELECT CASE
        WHEN jsonb_typeof(elem) = 'number' THEN (elem #>> '{}')::integer
        WHEN jsonb_typeof(elem) = 'string' AND (elem #>> '{}') ~ '^[0-9]+$' THEN (elem #>> '{}')::integer
        WHEN jsonb_typeof(elem) = 'object' AND (elem->>'table_number') ~ '^[0-9]+$' THEN (elem->>'table_number')::integer
        ELSE NULL
      END AS tbl_num
      FROM jsonb_array_elements(v_tourney.settings->'assigned_tables') elem
    ) parsed
    WHERE tbl_num IS NOT NULL AND tbl_num > 0;
  END IF;

  IF v_candidate_tables IS NULL OR array_length(v_candidate_tables, 1) IS NULL THEN
    SELECT ARRAY_AGG(DISTINCT e.table_number ORDER BY e.table_number)
    INTO v_candidate_tables
    FROM public.commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.table_number IS NOT NULL
      AND e.table_number > 0
      AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled');
  END IF;

  IF v_candidate_tables IS NULL OR array_length(v_candidate_tables, 1) IS NULL THEN
    v_table_count := LEAST(20, GREATEST(2, CEIL(COALESCE(NULLIF(v_tourney.max_entries, 0), 27)::numeric / v_max_seats)::integer));
    SELECT ARRAY_AGG(gs ORDER BY gs)
    INTO v_candidate_tables
    FROM generate_series(1, v_table_count) gs;
  END IF;

  -- Pick the least-occupied active table that still has an open seat.
  SELECT t.tbl
  INTO v_chosen_table
  FROM unnest(v_candidate_tables) AS t(tbl)
  LEFT JOIN public.commander_tournament_entries e
    ON e.tournament_id = p_tournament_id
   AND e.table_number = t.tbl
   AND e.seat_number IS NOT NULL
   AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled')
  GROUP BY t.tbl
  HAVING COUNT(e.id) < v_max_seats
  ORDER BY COUNT(e.id) ASC, t.tbl ASC
  LIMIT 1;

  IF v_chosen_table IS NULL THEN
    RETURN jsonb_build_object('status', 'tables_full');
  END IF;

  -- Pick a balanced available seat on that table (deterministic hash order on qualification id).
  SELECT s.seat_num
  INTO v_chosen_seat
  FROM generate_series(1, v_max_seats) AS s(seat_num)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.table_number = v_chosen_table
      AND e.seat_number = s.seat_num
      AND COALESCE(e.status, 'seated') NOT IN ('eliminated', 'cancelled')
  )
  ORDER BY md5(v_qual.id::text || '-' || s.seat_num::text) ASC
  LIMIT 1;

  IF v_chosen_seat IS NULL THEN
    RETURN jsonb_build_object('status', 'tables_full');
  END IF;

  IF v_entry_id IS NOT NULL THEN
    UPDATE public.commander_tournament_entries
    SET table_number = v_chosen_table,
        seat_number = v_chosen_seat,
        current_chips = GREATEST(COALESCE(current_chips, 0), v_total),
        status = 'seated'
    WHERE id = v_entry_id;
  ELSE
    INSERT INTO public.commander_tournament_entries (
      tournament_id,
      player_id,
      player_name,
      current_chips,
      status,
      registration_method,
      registered_at,
      addon_taken,
      total_invested,
      table_number,
      seat_number,
      metadata
    ) VALUES (
      p_tournament_id,
      v_qual.player_id,
      COALESCE(NULLIF(BTRIM(v_qual.player_name), ''), 'Freeroll Qualifier'),
      v_total,
      'seated',
      'app',
      NOW(),
      COALESCE(v_qual.dealer_addon_paid, FALSE),
      0,
      v_chosen_table,
      v_chosen_seat,
      jsonb_build_object(
        'freeroll_id', p_freeroll_id,
        'qualification_id', v_qual.id,
        'registration_source', 'freeroll_podium_autoseat',
        'tier_label', v_qual.tier_label,
        'starting_chips', v_starting,
        'bonus_chips', v_bonus
      )
    )
    RETURNING id INTO v_entry_id;
  END IF;

  UPDATE public.commander_freeroll_qualifications
  SET seeded_entry_id = v_entry_id,
      seat_draw_table = v_chosen_table,
      seat_draw_seat = v_chosen_seat,
      updated_at = NOW()
  WHERE id = v_qual.id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'entry_id', v_entry_id,
    'table_number', v_chosen_table,
    'seat_number', v_chosen_seat,
    'total_chips', v_total
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_podium_autoseat(INTEGER, UUID, UUID, UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_podium_autoseat(INTEGER, UUID, UUID, UUID, INTEGER, INTEGER) TO service_role;

COMMIT;
