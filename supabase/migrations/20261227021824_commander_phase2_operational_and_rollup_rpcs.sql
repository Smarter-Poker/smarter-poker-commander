-- @live-proof: (SELECT has_function_privilege('service_role', 'public.commander_verify_room_integrity(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.commander_verify_room_integrity(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.commander_read_released_stream_hands(integer, uuid, integer)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps()))
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. RPC: Ephemeral Telemetry Pruning & Cold Audit Archival (P2-07)
CREATE OR REPLACE FUNCTION public.commander_prune_ephemeral_telemetry(
  p_heartbeat_days integer DEFAULT 7,
  p_print_job_days integer DEFAULT 7,
  p_audit_hot_days integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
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
    'audit_logs_archived', v_audit_archived,
    'pruned_at', clock_timestamp()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer) TO service_role;

-- 2. RPC: Denomination Street-Float Counterfeit / Excess Check (P2-09)
CREATE OR REPLACE FUNCTION public.commander_check_chip_float_redemption(
  p_venue_id integer,
  p_denominations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_item jsonb;
  v_denom integer;
  v_presented integer;
  v_active_float bigint;
  v_anomalies jsonb := '[]'::jsonb;
BEGIN
  IF p_venue_id IS NULL OR p_denominations IS NULL OR jsonb_typeof(p_denominations) <> 'array' THEN
    RETURN jsonb_build_object('ok', true, 'counterfeit_or_excess_float', false, 'anomalies', '[]'::jsonb);
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_denominations)
  LOOP
    v_denom := COALESCE((v_item->>'denomination_cents')::integer, 0);
    v_presented := COALESCE((v_item->>'count')::integer, 0);
    IF v_denom > 0 AND v_presented > 0 THEN
      SELECT COALESCE(SUM(delta_count), 0)
        INTO v_active_float
        FROM public.commander_chip_inventory_ledger
       WHERE venue_id = p_venue_id
         AND location_type = 'street_float'
         AND denomination_cents = v_denom;

      IF v_presented > GREATEST(v_active_float, 0) THEN
        v_anomalies := v_anomalies || jsonb_build_array(
          jsonb_build_object(
            'denomination_cents', v_denom,
            'presented_count', v_presented,
            'active_street_float', GREATEST(v_active_float, 0),
            'excess_count', v_presented - GREATEST(v_active_float, 0)
          )
        );
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_anomalies) = 0,
    'counterfeit_or_excess_float', jsonb_array_length(v_anomalies) > 0,
    'anomalies', v_anomalies
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_check_chip_float_redemption(integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_check_chip_float_redemption(integer, jsonb) TO service_role;

-- 3. RPC: Read Only Time-Lock Released RFID Stream Hands (P2-11)
CREATE OR REPLACE FUNCTION public.commander_read_released_stream_hands(
  p_venue_id integer,
  p_table_id uuid,
  p_limit integer DEFAULT 25
)
RETURNS SETOF public.commander_stream_hand_buffer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT *
    FROM public.commander_stream_hand_buffer
   WHERE venue_id = p_venue_id
     AND table_id = p_table_id
     AND release_not_before <= clock_timestamp()
   ORDER BY hand_completed_at DESC, hand_number DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
$function$;

REVOKE ALL ON FUNCTION public.commander_read_released_stream_hands(integer, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_read_released_stream_hands(integer, uuid, integer) TO service_role;

-- 4. RPC: 1-Click Mid-Shift & Post-Outage Room Integrity Self-Audit (P2-17)
CREATE OR REPLACE FUNCTION public.commander_verify_room_integrity(
  p_venue_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_time_rate numeric := 0;
  v_unbilled jsonb := '[]'::jsonb;
  v_mtt_drift jsonb := '[]'::jsonb;
  v_drawer_drift jsonb := '[]'::jsonb;
  v_open_duress integer := 0;
  v_active_holds integer := 0;
BEGIN
  SELECT COALESCE(time_billing_rate, 0)
    INTO v_time_rate
    FROM public.commander_venue_settings
   WHERE venue_id = p_venue_id;

  IF v_time_rate > 0 THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
      INTO v_unbilled
      FROM (
        SELECT s.id AS seat_id, g.id AS game_id, t.table_number, s.seat_number, s.player_id, s.player_name, s.seated_at
          FROM public.commander_seats s
          JOIN public.commander_games g ON g.id = s.game_id
          LEFT JOIN public.commander_tables t ON t.id = g.table_id
         WHERE g.venue_id = p_venue_id
           AND g.status IN ('running', 'active')
           AND s.status = 'occupied'
           AND NOT EXISTS (
             SELECT 1
               FROM public.commander_time_sessions ts
              WHERE ts.venue_id = p_venue_id
                AND ts.status = 'active'
                AND (
                  (s.player_id IS NOT NULL AND ts.player_id = s.player_id)
                  OR (t.table_number IS NOT NULL AND ts.table_number = t.table_number AND ts.seat_number = s.seat_number)
                )
           )
         LIMIT 50
      ) u;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(m)), '[]'::jsonb)
    INTO v_mtt_drift
    FROM (
      SELECT
        t.id AS tournament_id,
        t.name,
        COALESCE(SUM(e.current_chips) FILTER (WHERE e.status = 'active'), 0) AS counted_active_chips,
        (
          COUNT(*) FILTER (WHERE e.status IN ('active', 'eliminated')) * COALESCE(t.starting_chips, 0)
          + COALESCE(SUM(COALESCE(e.rebuy_count, 0)), 0) * COALESCE(NULLIF(t.rebuy_chips, 0), COALESCE(t.starting_chips, 0))
          + COUNT(*) FILTER (WHERE e.addon_taken = true) * COALESCE(NULLIF(t.addon_chips, 0), COALESCE(t.starting_chips, 0))
        ) AS expected_issued_chips
      FROM public.commander_tournaments t
      JOIN public.commander_tournament_entries e ON e.tournament_id = t.id
     WHERE t.venue_id = p_venue_id
       AND t.status IN ('running', 'paused', 'final_table')
       AND e.cancelled_at IS NULL
     GROUP BY t.id, t.name, t.starting_chips, t.rebuy_chips, t.addon_chips
    HAVING COALESCE(SUM(e.current_chips) FILTER (WHERE e.status = 'active'), 0) > 0
       AND COALESCE(SUM(e.current_chips) FILTER (WHERE e.status = 'active'), 0) <> (
         COUNT(*) FILTER (WHERE e.status IN ('active', 'eliminated')) * COALESCE(t.starting_chips, 0)
         + COALESCE(SUM(COALESCE(e.rebuy_count, 0)), 0) * COALESCE(NULLIF(t.rebuy_chips, 0), COALESCE(t.starting_chips, 0))
         + COUNT(*) FILTER (WHERE e.addon_taken = true) * COALESCE(NULLIF(t.addon_chips, 0), COALESCE(t.starting_chips, 0))
       )
    ) m;

  SELECT COALESCE(jsonb_agg(to_jsonb(d)), '[]'::jsonb)
    INTO v_drawer_drift
    FROM (
      SELECT
        dr.id AS drawer_id,
        dr.staff_name,
        dr.opening_cash,
        dr.expected_cash,
        (
          COALESCE(dr.opening_cash, 0)
          + COALESCE((
            SELECT SUM(CASE WHEN ct.type IN ('buyin', 'time_purchase', 'membership', 'deposit') THEN ct.amount
                            WHEN ct.type IN ('cashout', 'payout', 'expense', 'withdrawal') THEN -ct.amount
                            ELSE 0 END)
              FROM public.commander_cash_transactions ct
             WHERE ct.drawer_id = dr.id
               AND ct.voided_at IS NULL
               AND ct.payment_method = 'cash'
          ), 0)
        ) AS computed_ledger_cash
      FROM public.commander_cashier_drawers dr
     WHERE dr.venue_id = p_venue_id
       AND dr.status = 'open'
       AND dr.expected_cash IS NOT NULL
    ) d
   WHERE ABS(COALESCE(d.expected_cash, 0) - COALESCE(d.computed_ledger_cash, 0)) >= 0.01;

  SELECT count(*) INTO v_open_duress
    FROM public.commander_duress_alerts
   WHERE venue_id = p_venue_id AND acknowledged_at IS NULL;

  SELECT count(*) INTO v_active_holds
    FROM public.commander_financial_holds
   WHERE venue_id = p_venue_id AND status = 'active';

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'checked_at', clock_timestamp(),
    'healthy', (
      jsonb_array_length(v_unbilled) = 0
      AND jsonb_array_length(v_mtt_drift) = 0
      AND jsonb_array_length(v_drawer_drift) = 0
      AND v_open_duress = 0
    ),
    'unbilled_seated_players', v_unbilled,
    'tournament_chip_drift', v_mtt_drift,
    'open_drawer_ledger_drift', v_drawer_drift,
    'open_duress_alerts_count', v_open_duress,
    'active_financial_holds_count', v_active_holds
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_verify_room_integrity(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_verify_room_integrity(integer) TO service_role;

-- 5. RPC: Single-Pass Venue Analytics Rollup (P2-06)
CREATE OR REPLACE FUNCTION public.commander_analytics_venue_rollup(
  p_venue_id integer,
  p_days integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_sessions jsonb;
  v_cash jsonb;
  v_waitlist jsonb;
  v_mtt_rollup jsonb;
BEGIN
  SELECT jsonb_build_object(
    'total_sessions', COUNT(*),
    'unique_players', COUNT(DISTINCT player_id),
    'total_hours', ROUND(COALESCE(SUM(total_time_minutes), 0)::numeric / 60.0, 2),
    'avg_session_hours', ROUND(COALESCE(AVG(total_time_minutes), 0)::numeric / 60.0, 2),
    'total_session_buyins', COALESCE(SUM(total_buyin), 0),
    'total_comps_earned', COALESCE(SUM(comps_earned), 0)
  )
    INTO v_sessions
    FROM public.commander_player_sessions
   WHERE venue_id = p_venue_id
     AND check_in_at >= v_since;

  SELECT jsonb_build_object(
    'gross_buyins', COALESCE(SUM(amount) FILTER (WHERE type = 'buyin' AND voided_at IS NULL), 0),
    'gross_cashouts', COALESCE(SUM(amount) FILTER (WHERE type = 'cashout' AND voided_at IS NULL), 0),
    'time_collections', COALESCE(SUM(amount) FILTER (WHERE type = 'time_purchase' AND voided_at IS NULL), 0),
    'void_count', COUNT(*) FILTER (WHERE voided_at IS NOT NULL)
  )
    INTO v_cash
    FROM public.commander_cash_transactions
   WHERE venue_id = p_venue_id
     AND created_at >= v_since;

  SELECT jsonb_build_object(
    'total_signups', COUNT(*),
    'seated_count', COUNT(*) FILTER (WHERE was_seated = true),
    'conversion_rate_pct', CASE WHEN COUNT(*) > 0 THEN ROUND((COUNT(*) FILTER (WHERE was_seated = true)::numeric * 100.0) / COUNT(*), 1) ELSE 0 END,
    'avg_wait_minutes', ROUND(COALESCE(AVG(wait_time_minutes) FILTER (WHERE was_seated = true), 0)::numeric, 1)
  )
    INTO v_waitlist
    FROM public.commander_waitlist_history
   WHERE venue_id = p_venue_id
     AND created_at >= v_since;

  SELECT jsonb_build_object(
    'completed_tournaments', COUNT(*) FILTER (WHERE status = 'completed'),
    'total_entries', COALESCE(SUM(current_entries), 0),
    'total_prizepool', COALESCE(SUM(COALESCE(actual_prizepool, 0)), 0)
  )
    INTO v_mtt_rollup
    FROM public.commander_tournaments
   WHERE venue_id = p_venue_id
     AND created_at >= v_since;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'window_days', v_days,
    'generated_at', clock_timestamp(),
    'sessions', v_sessions,
    'cash_ledger', v_cash,
    'waitlist', v_waitlist,
    'tournament_summary', v_mtt_rollup
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_analytics_venue_rollup(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_analytics_venue_rollup(integer, integer) TO service_role;

-- 6. RPC: Calibrated Hazard-Rate P50/P80 Wait-Time Estimator (P2-31)
CREATE OR REPLACE FUNCTION public.commander_estimate_wait_time_hazard(
  p_venue_id integer,
  p_game_type text,
  p_stakes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_game text := lower(btrim(COALESCE(p_game_type, 'nlhe')));
  v_stakes text := NULLIF(btrim(COALESCE(p_stakes, '')), '');
  v_queue_depth integer := 0;
  v_called_count integer := 0;
  v_running_games integer := 0;
  v_sample_size integer := 0;
  v_emp_p50 numeric := NULL;
  v_emp_p80 numeric := NULL;
  v_base_turn_mins numeric := 22.0;
  v_effective_games numeric;
  v_p50 integer;
  v_p80 integer;
BEGIN
  SELECT
    COUNT(*) FILTER (WHERE status = 'waiting'),
    COUNT(*) FILTER (WHERE status = 'called')
    INTO v_queue_depth, v_called_count
    FROM public.commander_waitlist
   WHERE venue_id = p_venue_id
     AND lower(COALESCE(game_type, '')) = v_game
     AND (v_stakes IS NULL OR stakes = v_stakes);

  SELECT COUNT(*)
    INTO v_running_games
    FROM public.commander_games
   WHERE venue_id = p_venue_id
     AND status IN ('running', 'active')
     AND lower(COALESCE(game_type, '')) = v_game
     AND (v_stakes IS NULL OR stakes = v_stakes);

  SELECT
    COUNT(*),
    percentile_cont(0.50) WITHIN GROUP (ORDER BY wait_time_minutes),
    percentile_cont(0.80) WITHIN GROUP (ORDER BY wait_time_minutes)
    INTO v_sample_size, v_emp_p50, v_emp_p80
    FROM public.commander_waitlist_history
   WHERE venue_id = p_venue_id
     AND was_seated = true
     AND wait_time_minutes IS NOT NULL
     AND wait_time_minutes >= 1
     AND wait_time_minutes <= 360
     AND lower(COALESCE(game_type, '')) = v_game
     AND (v_stakes IS NULL OR stakes = v_stakes)
     AND created_at >= clock_timestamp() - interval '30 days';

  v_effective_games := GREATEST(v_running_games, 1)::numeric;

  IF v_queue_depth = 0 AND v_called_count = 0 THEN
    v_p50 := CASE WHEN v_running_games > 0 THEN 5 ELSE 15 END;
    v_p80 := CASE WHEN v_running_games > 0 THEN 12 ELSE 30 END;
  ELSE
    v_p50 := GREATEST(5, ROUND(((v_queue_depth + 1)::numeric * v_base_turn_mins) / (v_effective_games * 1.35))::integer);
    v_p80 := GREATEST(v_p50 + 5, ROUND(v_p50 * 1.45)::integer);

    IF v_sample_size >= 5 AND v_emp_p50 IS NOT NULL THEN
      DECLARE
        v_weight numeric := LEAST(0.65, v_sample_size::numeric / 30.0);
        v_scaled_emp_p50 numeric := v_emp_p50 * GREATEST(0.5, LEAST(2.5, (v_queue_depth + 1)::numeric / 3.0));
        v_scaled_emp_p80 numeric := COALESCE(v_emp_p80, v_emp_p50 * 1.45) * GREATEST(0.5, LEAST(2.5, (v_queue_depth + 1)::numeric / 3.0));
      BEGIN
        v_p50 := GREATEST(5, ROUND((1.0 - v_weight) * v_p50 + v_weight * v_scaled_emp_p50)::integer);
        v_p80 := GREATEST(v_p50 + 4, ROUND((1.0 - v_weight) * v_p80 + v_weight * v_scaled_emp_p80)::integer);
      END;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'game_type', v_game,
    'stakes', v_stakes,
    'queue_depth', v_queue_depth,
    'called_ahead', v_called_count,
    'running_tables', v_running_games,
    'p50_minutes', LEAST(v_p50, 240),
    'p80_minutes', LEAST(v_p80, 300),
    'range_label', LEAST(v_p50, 240)::text || '-' || LEAST(v_p80, 300)::text || ' Min',
    'sample_size', v_sample_size,
    'confidence', CASE WHEN v_sample_size >= 20 THEN 'high' WHEN v_sample_size >= 5 THEN 'medium' ELSE 'baseline' END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_estimate_wait_time_hazard(integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_estimate_wait_time_hazard(integer, text, text) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps()) THEN
    RAISE EXCEPTION 'commander Phase-2 RPC migration detected RLS policy function grant gaps';
  END IF;
END $$;
COMMIT;
