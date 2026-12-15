-- @live-proof: to_regprocedure('public.commander_league_summaries(uuid[])') IS NOT NULL AND to_regprocedure('public.commander_anonymize_league_member(integer,uuid,uuid,text)') IS NOT NULL AND has_function_privilege('service_role','public.commander_league_summaries(uuid[])','EXECUTE') AND NOT has_function_privilege('anon','public.commander_league_summaries(uuid[])','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commander_league_summaries(
  p_league_ids uuid[]
) RETURNS TABLE (
  league_id uuid,
  player_count bigint,
  events_count bigint,
  withheld_total numeric,
  dues_total numeric,
  accrued_prize_pool numeric,
  last_updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF current_user <> 'service_role' AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Verified staff server required' USING ERRCODE = '42501';
  END IF;

  IF p_league_ids IS NULL OR pg_catalog.cardinality(p_league_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH target_ids AS (
    SELECT DISTINCT u.id
    FROM pg_catalog.unnest(p_league_ids) AS u(id)
    WHERE u.id IS NOT NULL
  ),
  st AS (
    SELECT
      s.league_id,
      count(*)::bigint AS p_cnt,
      max(s.updated_at) AS max_upd
    FROM public.commander_league_standings s
    JOIN target_ids t ON t.id = s.league_id
    GROUP BY s.league_id
  ),
  ev AS (
    SELECT
      r.league_id,
      count(DISTINCT r.tournament_id)::bigint AS e_cnt,
      coalesce(sum(r.withheld_amount), 0)::numeric AS w_sum,
      max(r.updated_at) AS max_upd
    FROM public.commander_league_event_results r
    JOIN target_ids t ON t.id = r.league_id
    GROUP BY r.league_id
  ),
  du AS (
    SELECT
      m.league_id,
      coalesce(sum(CASE WHEN m.dues_paid THEN m.dues_amount ELSE 0 END), 0)::numeric AS d_sum,
      max(m.updated_at) AS max_upd
    FROM public.commander_league_memberships m
    JOIN target_ids t ON t.id = m.league_id
    GROUP BY m.league_id
  )
  SELECT
    t.id AS league_id,
    coalesce(st.p_cnt, 0)::bigint AS player_count,
    coalesce(ev.e_cnt, 0)::bigint AS events_count,
    round(coalesce(ev.w_sum, 0), 2) AS withheld_total,
    round(coalesce(du.d_sum, 0), 2) AS dues_total,
    round(coalesce(ev.w_sum, 0) + coalesce(du.d_sum, 0), 2) AS accrued_prize_pool,
    greatest(st.max_upd, ev.max_upd, du.max_upd) AS last_updated_at
  FROM target_ids t
  LEFT JOIN st ON st.league_id = t.id
  LEFT JOIN ev ON ev.league_id = t.id
  LEFT JOIN du ON du.league_id = t.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_league_summaries(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_league_summaries(uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_anonymize_league_member(
  p_venue_id integer,
  p_member_id uuid,
  p_user_id uuid DEFAULT NULL,
  p_full_name text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_league_ids uuid[];
  v_member_key text := 'm:' || p_member_id::text;
  v_user_key text := CASE WHEN p_user_id IS NOT NULL THEN 'p:' || p_user_id::text ELSE NULL END;
  v_clean_name text := pg_catalog.btrim(coalesce(p_full_name, ''));
  v_st_cnt integer := 0;
  v_ev_cnt integer := 0;
  v_adj_cnt integer := 0;
  v_mem_cnt integer := 0;
  v_aud_cnt integer := 0;
BEGIN
  IF current_user <> 'service_role' AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Verified staff server required' USING ERRCODE = '42501';
  END IF;

  IF p_venue_id IS NULL OR p_member_id IS NULL THEN
    RAISE EXCEPTION 'Venue ID and Member ID are required' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(l.id)
  INTO v_league_ids
  FROM public.commander_leagues l
  WHERE l.venue_id = p_venue_id
     OR (pg_catalog.jsonb_typeof(l.venues) = 'array' AND l.venues @> pg_catalog.to_jsonb(ARRAY[p_venue_id]));

  IF v_league_ids IS NULL OR pg_catalog.cardinality(v_league_ids) = 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'standings_redacted', 0,
      'results_redacted', 0,
      'adjustments_redacted', 0,
      'memberships_redacted', 0,
      'audit_redacted', 0
    );
  END IF;

  UPDATE public.commander_league_standings
  SET player_name = 'Redacted Player',
      updated_at = now()
  WHERE league_id = ANY(v_league_ids)
    AND (
      member_id = p_member_id
      OR player_key = v_member_key
      OR (p_user_id IS NOT NULL AND (player_id = p_user_id OR player_key = v_user_key))
    );
  GET DIAGNOSTICS v_st_cnt = ROW_COUNT;

  UPDATE public.commander_league_event_results
  SET player_name = 'Redacted Player',
      updated_at = now()
  WHERE league_id = ANY(v_league_ids)
    AND (
      member_id = p_member_id
      OR player_key = v_member_key
      OR (p_user_id IS NOT NULL AND (player_id = p_user_id OR player_key = v_user_key))
    );
  GET DIAGNOSTICS v_ev_cnt = ROW_COUNT;

  UPDATE public.commander_league_adjustments
  SET player_name = 'Redacted Player'
  WHERE league_id = ANY(v_league_ids)
    AND (
      member_id = p_member_id
      OR player_key = v_member_key
      OR (p_user_id IS NOT NULL AND (player_id = p_user_id OR player_key = v_user_key))
    );
  GET DIAGNOSTICS v_adj_cnt = ROW_COUNT;

  UPDATE public.commander_league_memberships
  SET player_name = 'Redacted Player',
      dues_receipt_ref = NULL,
      updated_at = now()
  WHERE league_id = ANY(v_league_ids)
    AND (
      member_id = p_member_id
      OR player_key = v_member_key
      OR (p_user_id IS NOT NULL AND (player_id = p_user_id OR player_key = v_user_key))
    );
  GET DIAGNOSTICS v_mem_cnt = ROW_COUNT;

  IF pg_catalog.length(v_clean_name) >= 3 THEN
    UPDATE public.commander_league_audit_log
    SET summary = pg_catalog.replace(summary, v_clean_name, 'Redacted Player')
    WHERE league_id = ANY(v_league_ids)
      AND pg_catalog.strpos(summary, v_clean_name) > 0;
    GET DIAGNOSTICS v_aud_cnt = ROW_COUNT;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'standings_redacted', v_st_cnt,
    'results_redacted', v_ev_cnt,
    'adjustments_redacted', v_adj_cnt,
    'memberships_redacted', v_mem_cnt,
    'audit_redacted', v_aud_cnt
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_anonymize_league_member(integer, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_anonymize_league_member(integer, uuid, uuid, text) TO service_role;

COMMIT;
