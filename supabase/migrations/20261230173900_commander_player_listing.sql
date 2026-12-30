-- @live-proof: has_function_privilege('service_role','public.commander_unlisted(public.commander_members)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_unlisted(public.commander_members)','EXECUTE') AND position('commander_unlisted' in pg_get_functiondef('public.commander_league_summaries(uuid[])'::regprocedure)) > 0
-- PostgREST computed columns are predicates, never mutations. Applying them in
-- the original query keeps count, rank, limits and staff pagination consistent.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

CREATE FUNCTION public.commander_unlisted_identity(
  venue bigint, account uuid, card uuid, label text
) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT
    btrim(coalesce(label,'')) ~* '^(deleted([ _-]account|[-_][a-f0-9]{8,}|$)|redacted (erasure|erased|deleted|member)$|cashier probe$|(test|qa|qai)([ _-]|$))'
    OR EXISTS (SELECT FROM public.poker_venues v WHERE v.id=venue
      AND (v.is_sandbox OR v.name ILIKE 'ZZ Internal QA Room%'))
    OR (account IS NOT NULL AND NOT public.fn_ca_listed_player(account)
      AND NOT EXISTS (SELECT FROM public.commander_members c WHERE c.id=account AND c.venue_id=venue))
    OR EXISTS (
      SELECT FROM public.commander_members m
       WHERE ((account IS NOT NULL AND m.venue_id=venue AND (m.user_id=account OR m.id=account))
             OR m.id=card)
         AND (m.test_batch IS NOT NULL OR lower(m.membership_status) IN ('deleted','erased','gdpr_erased')
           OR m.notes ~* '\[(LAWFUL-ERASURE-TOMBSTONE:|GDPR_TOMBSTONE\])'
           OR m.member_number ~* '^(TEST|ZZIN|SBX|CSBX)-'
           OR btrim(concat_ws(' ',m.first_name,m.last_name)) ~* '^(deleted([ _-]account|[-_][a-f0-9]{8,}|$)|redacted (erasure|erased|deleted|member)$|(test|qa|qai)([ _-]|$))'
           OR (m.user_id IS NOT NULL AND NOT public.fn_ca_listed_player(m.user_id)))
    );
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted_identity(bigint,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted_identity(bigint,uuid,uuid,text) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_home_members) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT public.commander_unlisted_identity(NULL,($1).user_id,NULL,($1).display_name);
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_home_members) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_home_members) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_members) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT public.commander_unlisted_identity(($1).venue_id,($1).user_id,($1).id,concat_ws(' ',($1).first_name,($1).last_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_members) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_members) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_staff) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT public.commander_unlisted_identity(($1).venue_id,coalesce(($1).user_id,($1).linked_user_id),($1).member_id,($1).display_name) OR (($1).linked_user_id IS NOT NULL AND NOT public.fn_ca_listed_player(($1).linked_user_id));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_staff) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_staff) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_waitlist) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT public.commander_unlisted_identity(($1).venue_id,($1).player_id,NULL,($1).player_name);
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_waitlist) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_waitlist) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_high_hands) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT public.commander_unlisted_identity(($1).venue_id,($1).player_id,NULL,($1).player_name);
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_high_hands) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_high_hands) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_leaderboard_entries) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_leaderboards p WHERE p.id=($1).leaderboard_id
    AND p.settings->>'test_batch' IS NULL AND coalesce(p.settings->>'is_test_data','false') <> 'true'
    AND NOT public.commander_unlisted_identity(p.venue_id,coalesce(($1).player_id,CASE WHEN ($1).player_key ~* '^p:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),coalesce(($1).member_id,CASE WHEN ($1).player_key ~* '^m:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_leaderboard_entries) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_leaderboard_entries) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_league_standings) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_leagues p WHERE p.id=($1).league_id
    AND NOT public.commander_unlisted_identity(p.venue_id,coalesce(($1).player_id,CASE WHEN ($1).player_key ~* '^p:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),coalesce(($1).member_id,CASE WHEN ($1).player_key ~* '^m:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_league_standings) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_league_standings) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_league_event_results) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_leagues p WHERE p.id=($1).league_id
    AND NOT public.commander_unlisted_identity(p.venue_id,coalesce(($1).player_id,CASE WHEN ($1).player_key ~* '^p:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),coalesce(($1).member_id,CASE WHEN ($1).player_key ~* '^m:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_league_event_results) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_league_event_results) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_league_memberships) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_leagues p WHERE p.id=($1).league_id
    AND NOT public.commander_unlisted_identity(p.venue_id,coalesce(($1).player_id,CASE WHEN ($1).player_key ~* '^p:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),coalesce(($1).member_id,CASE WHEN ($1).player_key ~* '^m:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(($1).player_key,3)::uuid END),($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_league_memberships) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_league_memberships) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_tournament_entries) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_tournaments p WHERE p.id=($1).tournament_id
    AND p.settings->>'test_batch' IS NULL AND coalesce(p.settings->>'is_test_data','false') <> 'true'
    AND NOT public.commander_unlisted_identity(p.venue_id,($1).player_id,CASE WHEN ($1).metadata->>'member_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (($1).metadata->>'member_id')::uuid END,($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_tournament_entries) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_tournament_entries) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_tournament_points) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_tournaments p WHERE p.id=($1).tournament_id
    AND p.settings->>'test_batch' IS NULL AND coalesce(p.settings->>'is_test_data','false') <> 'true'
    AND NOT public.commander_unlisted_identity(p.venue_id,($1).player_id,NULL,($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_tournament_points) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_tournament_points) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_freeroll_qualifications) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT EXISTS (SELECT FROM public.commander_freerolls p WHERE p.id=($1).freeroll_id
    AND p.settings->>'test_batch' IS NULL AND coalesce(p.settings->>'is_test_data','false') <> 'true'
    AND NOT public.commander_unlisted_identity(p.venue_id,($1).player_id,NULL,($1).player_name));
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_freeroll_qualifications) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_freeroll_qualifications) TO service_role;

CREATE FUNCTION public.commander_unlisted(public.commander_league_audit_log) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM jsonb_array_elements(
      jsonb_build_array(($1).payload->'champion') ||
      CASE WHEN jsonb_typeof(($1).payload->'podium')='array' THEN ($1).payload->'podium' ELSE '[]'::jsonb END
    ) AS archived(row_data)
    WHERE public.commander_unlisted_identity(($1).venue_id,
      CASE WHEN row_data->>'player_key' ~* '^p:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(row_data->>'player_key',3)::uuid END,
      CASE WHEN row_data->>'player_key' ~* '^m:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(row_data->>'player_key',3)::uuid END,
      row_data->>'player_name')
  );
$$;
REVOKE ALL ON FUNCTION public.commander_unlisted(public.commander_league_audit_log) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_unlisted(public.commander_league_audit_log) TO service_role;

-- Count only listed participation. Funding remains on the complete financial ledger.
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
      count(*) FILTER (WHERE NOT public.commander_unlisted(s))::bigint AS p_cnt,
      max(s.updated_at) AS max_upd
    FROM public.commander_league_standings s
    JOIN target_ids t ON t.id = s.league_id
    GROUP BY s.league_id
  ),
  ev AS (
    SELECT
      r.league_id,
      count(DISTINCT r.tournament_id) FILTER (WHERE NOT public.commander_unlisted(r))::bigint AS e_cnt,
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

NOTIFY pgrst, 'reload schema';
COMMIT;
