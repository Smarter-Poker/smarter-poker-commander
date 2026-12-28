-- @live-proof: SELECT public.commander_release_rpc_ready('{"commander_rolling_24h_cash_aggregation":["p_venue_id","p_patron_key","p_additional_cents"]}'::jsonb) = true;
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

DROP FUNCTION IF EXISTS public.commander_rolling_24h_cash_aggregation(integer, text, integer);

CREATE OR REPLACE FUNCTION public.commander_rolling_24h_cash_aggregation(
  p_venue_id integer,
  p_patron_key text DEFAULT NULL,
  p_additional_cents bigint DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_since timestamptz := clock_timestamp() - interval '24 hours';
  v_key text := lower(btrim(COALESCE(p_patron_key, '')));
  v_member_id text := NULL;
  v_name_key text := NULL;
  v_add_cents bigint := GREATEST(COALESCE(p_additional_cents, 0), 0);
  v_player_in numeric := 0;
  v_player_out numeric := 0;
  v_player_tx_count integer := 0;
  v_in_cents bigint := 0;
  v_out_cents bigint := 0;
  v_watched jsonb := '[]'::jsonb;
BEGIN
  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'valid venue_id is required' USING ERRCODE = '22023';
  END IF;

  IF v_key LIKE 'member:%' THEN
    v_member_id := NULLIF(btrim(substr(v_key, 8)), '');
  ELSIF v_key LIKE 'name:%' THEN
    v_name_key := NULLIF(regexp_replace(btrim(substr(v_key, 6)), '\s+', ' ', 'g'), '');
  ELSIF v_key <> '' THEN
    v_name_key := regexp_replace(v_key, '\s+', ' ', 'g');
  END IF;

  IF v_member_id IS NOT NULL AND v_member_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0),
      COUNT(*)
    INTO v_player_in, v_player_out, v_player_tx_count
    FROM public.commander_cash_transactions
    WHERE venue_id = p_venue_id
      AND voided_at IS NULL
      AND created_at >= v_since
      AND lower(COALESCE(payment_method, 'cash')) IN ('cash', 'currency', 'bills')
      AND position(chr(91) || 'member:' || v_member_id || chr(93) IN lower(COALESCE(notes, ''))) > 0;
  ELSIF v_name_key IS NOT NULL THEN
    SELECT
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0),
      COUNT(*)
    INTO v_player_in, v_player_out, v_player_tx_count
    FROM public.commander_cash_transactions
    WHERE venue_id = p_venue_id
      AND voided_at IS NULL
      AND created_at >= v_since
      AND lower(COALESCE(payment_method, 'cash')) IN ('cash', 'currency', 'bills')
      AND position(chr(91) || 'member:' IN lower(COALESCE(notes, ''))) = 0
      AND lower(regexp_replace(btrim(COALESCE(player_name, '')), '\s+', ' ', 'g')) = v_name_key;
  END IF;

  v_in_cents := ROUND(v_player_in * 100)::bigint;
  v_out_cents := ROUND(v_player_out * 100)::bigint;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    INTO v_watched
    FROM (
      SELECT
        btrim(player_name) AS player_name,
        ROUND(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END), 2) AS cash_in_total,
        ROUND(SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 2) AS cash_out_total,
        COUNT(*)::integer AS cash_tx_count,
        MAX(created_at) AS latest_tx_at,
        (GREATEST(
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END),
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
        ) > 10000) AS ctr_10k_stop_required,
        (GREATEST(
          SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END),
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
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END),
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
      ) >= 5000
      ORDER BY GREATEST(
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('buy_in', 'buyin', 'chip_purchase', 'deposit', 'marker_payment', 'time_purchase') THEN COALESCE(amount, 0) ELSE 0 END),
        SUM(CASE WHEN lower(COALESCE(type, '')) IN ('cash_out', 'cashout', 'redemption', 'payout') THEN ABS(COALESCE(amount, 0)) ELSE 0 END)
      ) DESC
      LIMIT 50
    ) t;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'window_hours', 24,
    'window_start', v_since,
    'patron_key', NULLIF(v_key, ''),
    'cash_in_24h_cents', v_in_cents,
    'cash_out_24h_cents', v_out_cents,
    'additional_cents', v_add_cents,
    'projected_cash_in_24h_cents', (v_in_cents + v_add_cents),
    'projected_requires_ctr', ((v_in_cents + v_add_cents) > 1000000 OR v_out_cents > 1000000),
    'pre_threshold_alert', ((v_in_cents + v_add_cents) >= 800000 OR v_out_cents >= 800000),
    'transaction_count_24h', v_player_tx_count,
    'player_cash_in_total', ROUND(v_player_in, 2),
    'player_cash_out_total', ROUND(v_player_out, 2),
    'player_tx_count', v_player_tx_count,
    'watched_patrons', v_watched
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_rolling_24h_cash_aggregation(integer, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_rolling_24h_cash_aggregation(integer, text, bigint) TO service_role;

COMMIT;
