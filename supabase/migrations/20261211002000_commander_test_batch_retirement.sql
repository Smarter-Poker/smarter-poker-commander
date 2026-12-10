-- @live-proof: Both December 10 test clubs have 14 explicitly batch-tagged
-- events, three tagged games and six synthetic cards. Never infer membership
-- from a display name or sweep historical transactions.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.commander_members ADD COLUMN IF NOT EXISTS test_batch text;
UPDATE public.commander_members SET test_batch = 'commander-test-week-20261210'
WHERE venue_id IN (1996,3710) AND notes = 'commander-test-week-20261210'
  AND member_number ~ '^TEST-261210-[1-6]$' AND first_name = 'Test' AND test_batch IS NULL;

CREATE TABLE public.commander_test_batch_retirements (
  venue_id integer NOT NULL, batch text NOT NULL, operator_id text NOT NULL,
  retired_at timestamptz NOT NULL DEFAULT now(), preview jsonb NOT NULL,
  PRIMARY KEY (venue_id, batch)
);
ALTER TABLE public.commander_test_batch_retirements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_test_batch_retirements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,INSERT ON public.commander_test_batch_retirements TO service_role;

CREATE FUNCTION public.commander_test_batch_review(p_venue integer, p_batch text, p_operator text, p_confirm text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  snapshot jsonb;
  previous jsonb;
  fingerprint text;
  blocked boolean;
BEGIN
  IF nullif(p_operator,'') IS NULL OR nullif(p_batch,'') IS NULL THEN RAISE EXCEPTION 'Missing batch context'; END IF;
  IF p_confirm IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(p_venue,hashtext(p_batch));
    -- Parent locks serialize registrations, plus lock existing entry changes.
    PERFORM id FROM commander_tournaments WHERE venue_id=p_venue AND settings->>'test_batch'=p_batch ORDER BY id FOR UPDATE;
    PERFORM e.id FROM commander_tournament_entries e JOIN commander_tournaments t ON t.id=e.tournament_id
      WHERE t.venue_id=p_venue AND t.settings->>'test_batch'=p_batch ORDER BY e.id FOR UPDATE OF e;
    PERFORM id FROM commander_games WHERE venue_id=p_venue AND settings->>'test_batch'=p_batch ORDER BY id FOR UPDATE;
    PERFORM id FROM commander_members WHERE venue_id=p_venue AND test_batch=p_batch ORDER BY id FOR UPDATE;
  END IF;
  SELECT preview INTO previous FROM commander_test_batch_retirements WHERE venue_id=p_venue AND batch=p_batch;
  IF FOUND THEN RETURN previous || jsonb_build_object('retired',true); END IF;

  WITH records AS (
    SELECT 'Tournament' kind,t.id::text id,t.name label,t.status state,
      (t.status NOT IN ('registered','scheduled','registration','completed','cancelled') OR
        (t.status IN ('scheduled','registration') AND
          (coalesce(t.buyin_amount,0)<>0 OR coalesce(t.buyin_fee,0)<>0 OR EXISTS (
            SELECT 1 FROM commander_tournament_entries e WHERE e.tournament_id=t.id
              AND (e.metadata->>'test_batch' IS DISTINCT FROM p_batch OR coalesce(e.total_invested,0)<>0
                OR coalesce(e.payout_amount,0)<>0))))) unsafe,
      (SELECT count(*) FROM commander_tournament_entries e WHERE e.tournament_id=t.id) quantity
    FROM commander_tournaments t WHERE t.venue_id=p_venue AND t.settings->>'test_batch'=p_batch
    UNION ALL
    SELECT 'Cash game',g.id::text,concat(g.game_type,' ',g.stakes),g.status,g.status<>'closed',g.current_players
    FROM commander_games g WHERE g.venue_id=p_venue AND g.settings->>'test_batch'=p_batch
    UNION ALL
    SELECT 'Member card',m.id::text,m.member_number,m.membership_status,EXISTS (
      SELECT 1 FROM commander_table_sessions s WHERE s.venue_id=p_venue AND s.member_id=m.id AND s.ended_at IS NULL
    ),m.time_balance_minutes
    FROM commander_members m WHERE m.venue_id=p_venue AND m.test_batch=p_batch
  )
  SELECT jsonb_agg(to_jsonb(r) ORDER BY kind,id),bool_or(unsafe) INTO snapshot,blocked FROM records r;
  IF snapshot IS NULL THEN RETURN jsonb_build_object('records','[]'::jsonb,'blocked',true); END IF;
  fingerprint := md5(snapshot::text);
  snapshot := jsonb_build_object('records',snapshot,'fingerprint',fingerprint,'blocked',blocked);
  IF p_confirm IS NULL THEN RETURN snapshot; END IF;
  IF p_confirm <> fingerprint OR blocked THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='Refresh preview and resolve active or paid records first'; END IF;

  UPDATE commander_tournaments SET status='cancelled',updated_at=now()
    WHERE venue_id=p_venue AND settings->>'test_batch'=p_batch AND status IN ('scheduled','registration');
  UPDATE commander_members SET membership_status='suspended',membership_active=false
    WHERE venue_id=p_venue AND test_batch=p_batch AND membership_status='active';
  INSERT INTO commander_test_batch_retirements(venue_id,batch,operator_id,preview) VALUES (p_venue,p_batch,p_operator,snapshot);
  RETURN snapshot || jsonb_build_object('retired',true);
END $$;
REVOKE ALL ON FUNCTION public.commander_test_batch_review(integer,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_test_batch_review(integer,text,text,text) TO service_role;
COMMIT;
