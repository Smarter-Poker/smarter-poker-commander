-- @live-proof: SELECT to_regclass('public.commander_shift_blind_counts') IS NOT NULL AND to_regclass('public.commander_tournament_express_reservations') IS NOT NULL;
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- P4-04: Hot-path composite B-tree and pg_trgm GIN member search indexes
CREATE INDEX IF NOT EXISTS idx_p4_cmd_home_games_discovery
  ON public.commander_home_games (status, address_visible_to, scheduled_date);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_home_games_status_date
  ON public.commander_home_games (status, scheduled_date DESC);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_home_rsvps_game_response
  ON public.commander_home_rsvps (game_id, response, is_confirmed);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_tourn_entries_tourn_created
  ON public.commander_tournament_entries (tournament_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_time_sessions_venue_created
  ON public.commander_time_sessions (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_time_sessions_venue_status_started
  ON public.commander_time_sessions (venue_id, status, started_at);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_comp_balances_venue_updated
  ON public.commander_comp_balances (venue_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_members_first_name_trgm
  ON public.commander_members USING gin (first_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_members_last_name_trgm
  ON public.commander_members USING gin (last_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_members_email_trgm
  ON public.commander_members USING gin (email gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_p4_cmd_members_member_number_trgm
  ON public.commander_members USING gin (member_number gin_trgm_ops);

-- P4-15, P4-19, P4-20, P4-24: Additive columns on existing operational tables
ALTER TABLE public.commander_service_requests
  ADD COLUMN IF NOT EXISTS table_number integer,
  ADD COLUMN IF NOT EXISTS seat_number integer,
  ADD COLUMN IF NOT EXISTS rerouted_at timestamptz,
  ADD COLUMN IF NOT EXISTS rerouted_from_table integer;

CREATE INDEX IF NOT EXISTS idx_p4_service_requests_venue_kds
  ON public.commander_service_requests (venue_id, kds_status, created_at DESC);

ALTER TABLE public.commander_dealer_toke_settlements
  ADD COLUMN IF NOT EXISTS dealer_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS dealer_acknowledged_by uuid,
  ADD COLUMN IF NOT EXISTS dealer_ack_method text;

ALTER TABLE public.commander_high_hands
  ADD COLUMN IF NOT EXISTS nvr_bookmark_url text,
  ADD COLUMN IF NOT EXISTS dual_verified_by uuid,
  ADD COLUMN IF NOT EXISTS dual_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS tv_celebration_until timestamptz,
  ADD COLUMN IF NOT EXISTS w2g_drafts jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.commander_incidents
  ADD COLUMN IF NOT EXISTS nvr_window_start timestamptz,
  ADD COLUMN IF NOT EXISTS nvr_window_end timestamptz,
  ADD COLUMN IF NOT EXISTS nvr_bookmark_url text,
  ADD COLUMN IF NOT EXISTS is_group_bolo boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bolo_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_p4_cmd_incidents_bolo
  ON public.commander_incidents (is_group_bolo, player_id)
  WHERE is_group_bolo = true;

-- P4-12: Blind Dual-Cashier Shift-Handoff Count and Variance Attestation Table
CREATE TABLE IF NOT EXISTS public.commander_shift_blind_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  drawer_id uuid REFERENCES public.commander_cashier_drawers(id) ON DELETE SET NULL,
  business_date date NOT NULL,
  outgoing_staff_id uuid NOT NULL,
  outgoing_staff_name text,
  incoming_staff_id uuid NOT NULL,
  incoming_staff_name text,
  manager_override_staff_id uuid,
  manager_override_name text,
  blind_cash_cents bigint NOT NULL CHECK (blind_cash_cents >= 0),
  blind_chips_cents bigint NOT NULL CHECK (blind_chips_cents >= 0),
  blind_total_cents bigint NOT NULL CHECK (blind_total_cents >= 0),
  expected_total_cents bigint NOT NULL,
  variance_cents bigint NOT NULL,
  chip_rack_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  attestation_hash text NOT NULL,
  status text NOT NULL DEFAULT 'attested' CHECK (status IN ('pending_manager', 'attested', 'flagged')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p4_shift_blind_counts_venue_created
  ON public.commander_shift_blind_counts (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p4_shift_blind_counts_drawer_id
  ON public.commander_shift_blind_counts (drawer_id);

ALTER TABLE public.commander_shift_blind_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_shift_blind_counts FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commander_shift_blind_counts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_shift_blind_counts TO service_role;

DROP POLICY IF EXISTS commander_shift_blind_counts_service_role_all ON public.commander_shift_blind_counts;
CREATE POLICY commander_shift_blind_counts_service_role_all
  ON public.commander_shift_blind_counts
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- P4-26: Fast-Lane Mobile Tournament Express Reservation and Cage Express Pay QR Table
CREATE TABLE IF NOT EXISTS public.commander_tournament_express_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  user_id uuid,
  player_name text NOT NULL,
  entry_type text NOT NULL DEFAULT 'initial' CHECK (entry_type IN ('initial', 'reentry')),
  buyin_cents bigint NOT NULL CHECK (buyin_cents >= 0),
  fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  express_qr_hmac text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'redeemed', 'expired', 'cancelled')),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  redeemed_by_staff_id uuid,
  tournament_entry_id uuid REFERENCES public.commander_tournament_entries(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p4_express_res_venue_created
  ON public.commander_tournament_express_reservations (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p4_express_res_tournament_status
  ON public.commander_tournament_express_reservations (tournament_id, status);

CREATE INDEX IF NOT EXISTS idx_p4_express_res_member_id
  ON public.commander_tournament_express_reservations (member_id);

CREATE INDEX IF NOT EXISTS idx_p4_express_res_entry_id
  ON public.commander_tournament_express_reservations (tournament_entry_id);

ALTER TABLE public.commander_tournament_express_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_tournament_express_reservations FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commander_tournament_express_reservations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_express_reservations TO service_role;

DROP POLICY IF EXISTS commander_tournament_express_reservations_service_role_all ON public.commander_tournament_express_reservations;
CREATE POLICY commander_tournament_express_reservations_service_role_all
  ON public.commander_tournament_express_reservations
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- P4-01: Tighten routine commander_system_log heartbeat pruning to p_heartbeat_days (7d) while keeping errors/alerts 30d
CREATE OR REPLACE FUNCTION public.commander_prune_ephemeral_telemetry(
  p_heartbeat_days integer DEFAULT 7,
  p_print_job_days integer DEFAULT 7,
  p_audit_hot_days integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_hb_days integer := GREATEST(COALESCE(p_heartbeat_days, 7), 1);
  v_pj_days integer := GREATEST(COALESCE(p_print_job_days, 7), 1);
  v_audit_days integer := GREATEST(COALESCE(p_audit_hot_days, 90), 30);
  v_health_deleted integer := 0;
  v_print_deleted integer := 0;
  v_ratelimit_deleted integer := 0;
  v_syslog_deleted integer := 0;
  v_receipts_deleted integer := 0;
  v_webhooks_deleted integer := 0;
  v_audit_archived integer := 0;
BEGIN
  WITH doomed_health AS (
    SELECT id FROM public.commander_system_health
     WHERE recorded_at < clock_timestamp() - make_interval(days => v_hb_days)
     LIMIT 5000
  ),
  del_h AS (
    DELETE FROM public.commander_system_health h
     USING doomed_health d
     WHERE h.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_health_deleted FROM del_h;

  WITH doomed_print AS (
    SELECT id FROM public.commander_print_jobs
     WHERE status IN ('printed', 'completed', 'cancelled', 'failed')
       AND created_at < clock_timestamp() - make_interval(days => v_pj_days)
     LIMIT 5000
  ),
  del_p AS (
    DELETE FROM public.commander_print_jobs p
     USING doomed_print d
     WHERE p.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_print_deleted FROM del_p;

  WITH doomed_rl AS (
    SELECT id FROM public.commander_rate_limits
     WHERE COALESCE(last_request_at, window_start) < clock_timestamp() - interval '2 days'
       AND (blocked_until IS NULL OR blocked_until < clock_timestamp())
     LIMIT 5000
  ),
  del_rl AS (
    DELETE FROM public.commander_rate_limits r
     USING doomed_rl d
     WHERE r.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_ratelimit_deleted FROM del_rl;

  WITH doomed_syslog AS (
    SELECT id FROM public.commander_system_log
     WHERE created_at < clock_timestamp() - interval '30 days'
        OR (
          created_at < clock_timestamp() - make_interval(days => v_hb_days)
          AND lower(COALESCE(action, '')) NOT LIKE '%error%'
          AND lower(COALESCE(action, '')) NOT LIKE '%fail%'
          AND lower(COALESCE(action, '')) NOT LIKE '%alert%'
          AND lower(COALESCE(action, '')) NOT LIKE '%critical%'
        )
     ORDER BY created_at ASC
     LIMIT 15000
  ),
  del_sl AS (
    DELETE FROM public.commander_system_log s
     USING doomed_syslog d
     WHERE s.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_syslog_deleted FROM del_sl;

  WITH doomed_receipts AS (
    SELECT venue_id, request_id FROM public.commander_floor_operation_receipts
     WHERE created_at < clock_timestamp() - interval '30 days'
     ORDER BY created_at ASC
     LIMIT 5000
  ),
  del_fr AS (
    DELETE FROM public.commander_floor_operation_receipts f
     USING doomed_receipts d
     WHERE f.venue_id = d.venue_id AND f.request_id = d.request_id
    RETURNING 1
  )
  SELECT count(*) INTO v_receipts_deleted FROM del_fr;

  WITH doomed_wh AS (
    SELECT event_key FROM public.commander_webhook_claims
     WHERE created_at < clock_timestamp() - interval '7 days'
     LIMIT 5000
  ),
  del_wh AS (
    DELETE FROM public.commander_webhook_claims w
     USING doomed_wh d
     WHERE w.event_key = d.event_key
    RETURNING 1
  )
  SELECT count(*) INTO v_webhooks_deleted FROM del_wh;

  WITH cold_audit AS (
    DELETE FROM public.commander_audit_logs a
     WHERE a.id IN (
       SELECT id FROM public.commander_audit_logs
        WHERE created_at < clock_timestamp() - make_interval(days => v_audit_days)
        ORDER BY created_at ASC
        LIMIT 2500
     )
    RETURNING a.*
  ),
  ins_arch AS (
    INSERT INTO public.commander_audit_logs_archive (
      id, venue_id, user_id, staff_id, actor_type, actor_name, action, action_category,
      target_type, target_id, target_name, changes, metadata, ip_address, user_agent,
      request_id, status, error_message, created_at, chain_seq, prev_hash, entry_hash, archived_at
    )
    SELECT
      id, venue_id, user_id, staff_id, actor_type, actor_name, action, action_category,
      target_type, target_id, target_name, changes, metadata, ip_address, user_agent,
      request_id, status, error_message, created_at, chain_seq, prev_hash, entry_hash, clock_timestamp()
      FROM cold_audit
    ON CONFLICT (id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_audit_archived FROM ins_arch;

  RETURN jsonb_build_object(
    'system_health_deleted', v_health_deleted,
    'print_jobs_deleted', v_print_deleted,
    'rate_limits_deleted', v_ratelimit_deleted,
    'system_log_deleted', v_syslog_deleted,
    'floor_receipts_deleted', v_receipts_deleted,
    'webhook_claims_deleted', v_webhooks_deleted,
    'audit_logs_archived', v_audit_archived,
    'pruned_at', clock_timestamp()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer) TO service_role;

-- P4-06: Overnight Ghost-Seat and Stale Time-Session (>18h) Auto-Quarantine RPC
CREATE OR REPLACE FUNCTION public.commander_quarantine_stale_sessions(
  p_venue_id integer,
  p_max_hours integer DEFAULT 18,
  p_dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_hours integer := GREATEST(COALESCE(p_max_hours, 18), 6);
  v_cutoff timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_stale_seats jsonb := '[]'::jsonb;
  v_stale_sessions jsonb := '[]'::jsonb;
  v_seats_count integer := 0;
  v_sessions_count integer := 0;
BEGIN
  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'valid venue_id is required' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'table_number', table_number,
    'seat_number', seat_number,
    'player_name', player_name,
    'member_id', member_id,
    'seated_at', seated_at
  )), '[]'::jsonb), count(*)::integer
  INTO v_stale_seats, v_seats_count
  FROM public.commander_table_seats
  WHERE venue_id = p_venue_id
    AND lower(COALESCE(status, '')) IN ('occupied', 'seated')
    AND seated_at IS NOT NULL
    AND seated_at < v_cutoff;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id,
    'player_name', player_name,
    'table_number', table_number,
    'seat_number', seat_number,
    'started_at', started_at
  )), '[]'::jsonb), count(*)::integer
  INTO v_stale_sessions, v_sessions_count
  FROM public.commander_time_sessions
  WHERE venue_id = p_venue_id
    AND lower(COALESCE(status, '')) = 'active'
    AND started_at IS NOT NULL
    AND started_at < v_cutoff;

  IF NOT COALESCE(p_dry_run, false) THEN
    IF v_seats_count > 0 THEN
      UPDATE public.commander_table_seats
         SET status = 'empty',
             player_name = NULL,
             member_id = NULL,
             seated_at = NULL,
             away_status = NULL,
             away_since = NULL,
             occupancy_id = NULL
       WHERE venue_id = p_venue_id
         AND lower(COALESCE(status, '')) IN ('occupied', 'seated')
         AND seated_at IS NOT NULL
         AND seated_at < v_cutoff;
    END IF;

    IF v_sessions_count > 0 THEN
      UPDATE public.commander_time_sessions
         SET status = 'quarantined_stale',
             ended_at = v_cutoff,
             duration_minutes = GREATEST(
               EXTRACT(EPOCH FROM (v_cutoff - started_at))::integer / 60,
               0
             )
       WHERE venue_id = p_venue_id
         AND lower(COALESCE(status, '')) = 'active'
         AND started_at IS NOT NULL
         AND started_at < v_cutoff;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'max_hours', v_hours,
    'cutoff_at', v_cutoff,
    'dry_run', COALESCE(p_dry_run, false),
    'stale_seats_count', v_seats_count,
    'stale_time_sessions_count', v_sessions_count,
    'stale_seats', v_stale_seats,
    'stale_time_sessions', v_stale_sessions
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_quarantine_stale_sessions(integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_quarantine_stale_sessions(integer, integer, boolean) TO service_role;

COMMIT;
