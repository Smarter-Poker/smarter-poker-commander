-- @live-proof: (SELECT has_function_privilege('service_role', 'public.commander_claim_webhook_event(text, text, integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.commander_claim_webhook_event(text, text, integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.commander_rolling_24h_cash_aggregation(integer, text, integer)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps()))
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Upgrade commander_prune_ephemeral_telemetry (preserving exact 3-arg signature) to also prune commander_system_log (>30d), commander_floor_operation_receipts (>30d), and commander_webhook_claims (>7d) (P3-01)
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
     ORDER BY created_at ASC
     LIMIT 10000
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

-- 2. Atomic Webhook Replay Claim & Complete RPCs (P3-26)
CREATE OR REPLACE FUNCTION public.commander_claim_webhook_event(
  p_event_key text,
  p_provider text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_key text := btrim(COALESCE(p_event_key, ''));
  v_provider text := btrim(COALESCE(p_provider, 'unknown'));
  v_lease integer := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_now timestamptz := clock_timestamp();
  v_row public.commander_webhook_claims%ROWTYPE;
  v_claimed boolean := false;
BEGIN
  IF v_key = '' THEN
    RAISE EXCEPTION 'event_key is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.commander_webhook_claims (event_key, provider, status, lease_expires_at, created_at)
  VALUES (v_key, v_provider, 'processing', v_now + make_interval(secs => v_lease), v_now)
  ON CONFLICT (event_key) DO UPDATE
    SET lease_expires_at = v_now + make_interval(secs => v_lease),
        provider = EXCLUDED.provider
  WHERE public.commander_webhook_claims.status = 'processing'
    AND public.commander_webhook_claims.lease_expires_at < v_now
  RETURNING * INTO v_row;

  IF FOUND THEN
    v_claimed := true;
    RETURN jsonb_build_object(
      'claimed', true,
      'state', 'processing',
      'event_key', v_row.event_key
    );
  END IF;

  SELECT * INTO v_row
    FROM public.commander_webhook_claims
   WHERE event_key = v_key;

  RETURN jsonb_build_object(
    'claimed', false,
    'state', COALESCE(v_row.status, 'unknown'),
    'event_key', v_key
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_claim_webhook_event(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_webhook_event(text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_complete_webhook_event(
  p_event_key text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_key text := btrim(COALESCE(p_event_key, ''));
BEGIN
  IF v_key = '' THEN
    RETURN false;
  END IF;
  UPDATE public.commander_webhook_claims
     SET status = 'done',
         completed_at = clock_timestamp()
   WHERE event_key = v_key;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_complete_webhook_event(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_complete_webhook_event(text) TO service_role;

-- 3. Rolling 24-Hour Title 31 / Form 8300 Cash Aggregation RPC (P3-20)
CREATE OR REPLACE FUNCTION public.commander_rolling_24h_cash_aggregation(
  p_venue_id integer,
  p_player_name text DEFAULT NULL,
  p_window_hours integer DEFAULT 24
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_hours integer := LEAST(GREATEST(COALESCE(p_window_hours, 24), 1), 168);
  v_since timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_norm_player text := lower(btrim(COALESCE(p_player_name, '')));
  v_player_in numeric := 0;
  v_player_out numeric := 0;
  v_player_tx_count integer := 0;
  v_watched jsonb := '[]'::jsonb;
BEGIN
  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'valid venue_id is required' USING ERRCODE = '22023';
  END IF;

  IF v_norm_player <> '' THEN
    SELECT
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0),
      COUNT(*)
    INTO v_player_in, v_player_out, v_player_tx_count
    FROM public.commander_cash_transactions
    WHERE venue_id = p_venue_id
      AND voided_at IS NULL
      AND created_at >= v_since
      AND lower(btrim(COALESCE(player_name, ''))) = v_norm_player
      AND lower(COALESCE(payment_method, 'cash')) IN ('cash', 'currency', 'bills');
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    INTO v_watched
    FROM (
      SELECT
        btrim(player_name) AS player_name,
        ROUND(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END), 2) AS cash_in_total,
        ROUND(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 2) AS cash_out_total,
        COUNT(*)::integer AS cash_tx_count,
        MAX(created_at) AS latest_tx_at,
        (GREATEST(
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END),
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
        ) > 10000) AS ctr_10k_stop_required,
        (GREATEST(
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END),
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
        ) >= 8000) AS pre_threshold_8k_alert
      FROM public.commander_cash_transactions
      WHERE venue_id = p_venue_id
        AND voided_at IS NULL
        AND created_at >= v_since
        AND btrim(COALESCE(player_name, '')) <> ''
        AND lower(COALESCE(payment_method, 'cash')) IN ('cash', 'currency', 'bills')
      GROUP BY btrim(player_name)
      HAVING GREATEST(
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END),
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
      ) >= 5000
      ORDER BY GREATEST(
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment') THEN COALESCE(amount, 0) ELSE 0 END),
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
      ) DESC
      LIMIT 50
    ) t;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'window_hours', v_hours,
    'window_start', v_since,
    'player_name', NULLIF(btrim(COALESCE(p_player_name, '')), ''),
    'player_cash_in_total', ROUND(v_player_in, 2),
    'player_cash_out_total', ROUND(v_player_out, 2),
    'player_tx_count', v_player_tx_count,
    'player_pre_threshold_8k_alert', (GREATEST(v_player_in, v_player_out) >= 8000),
    'player_ctr_10k_stop_required', (GREATEST(v_player_in, v_player_out) > 10000),
    'watched_patrons', v_watched
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_rolling_24h_cash_aggregation(integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_rolling_24h_cash_aggregation(integer, text, integer) TO service_role;

COMMIT;
