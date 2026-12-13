-- @live-proof: to_regprocedure('public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)') IS NOT NULL AND has_function_privilege('service_role','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_waitlist_closed_games'::regclass) AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.commander_waitlist'::regclass AND tgname='aa_waitlist_closed_game_admission' AND tgenabled='O')
BEGIN;
SET LOCAL lock_timeout = '2s';

-- A closed interest list must stay closed when a disconnected kiosk or staff
-- desk replays a join. Reopening is an explicit game action.
CREATE TABLE public.commander_waitlist_closed_games (
  venue_id integer NOT NULL,
  game_key text[] NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id,game_key)
);
ALTER TABLE public.commander_waitlist_closed_games ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_waitlist_closed_games FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_waitlist_closed_games TO service_role;

CREATE FUNCTION public.commander_waitlist_game_key(p_type text,p_stakes text)
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT ARRAY[upper(regexp_replace(btrim(coalesce(p_type,'')),'[[:space:]_]+',' ','g')),lower(regexp_replace(coalesce(p_stakes,''),'[$[:space:]]','','g'))]
$$;

-- Same three forms as waitlistGameChoices.parseGameLabel (explicit separator,
-- slash stakes, then a trailing stakes token). Multi-word games stay intact.
CREATE FUNCTION public.commander_waitlist_label_key(p_label text)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path=public,pg_temp AS $$
DECLARE label text := btrim(p_label); split_at integer := strpos(label,'::'); parts text[];
BEGIN
  IF split_at > 0 THEN
    RETURN commander_waitlist_game_key(left(label,split_at-1),substr(label,split_at+2));
  END IF;
  parts := regexp_match(label,'^(.*?)[[:space:]]+([$]?[[:digit:]][[:digit:],]*([[:space:]]*/[[:space:]]*[$]?[[:digit:]][[:digit:],]*)+.*)$');
  IF parts IS NULL THEN
    parts := regexp_match(label,'^(.*)[[:space:]]+([^[:space:]]*[[:digit:]/$][^[:space:]]*)$');
  END IF;
  RETURN commander_waitlist_game_key(coalesce(parts[1],label),parts[2]);
END $$;

CREATE FUNCTION public.commander_waitlist_game_lock(p_venue integer,p_type text,p_stakes text)
RETURNS void LANGUAGE sql VOLATILE SET search_path=public,pg_temp AS $$
  SELECT pg_advisory_xact_lock(p_venue,hashtext('waitlist-game:'||commander_waitlist_game_key(p_type,p_stakes)::text))
$$;

-- Some room schemas also attach tournament_id directly to the queue row.
-- Legacy entries identify the tournament through their game or called table.
CREATE FUNCTION public.commander_cash_waitlist_row(w public.commander_waitlist)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT (to_jsonb(w)->>'tournament_id') IS NULL
    AND NOT EXISTS (SELECT FROM commander_tables t WHERE t.venue_id=w.venue_id
      AND (t.table_number=(to_jsonb(w)->>'called_table_number')::int OR (w.game_id IS NOT NULL AND
        (t.current_game_id=w.game_id OR EXISTS (SELECT FROM commander_games g WHERE g.venue_id=w.venue_id AND g.id=w.game_id AND g.table_id=t.id))))
      AND (t.tournament_id IS NOT NULL OR t.mode='tournament' OR t.table_purpose='tournament'))
    AND (w.game_id IS NULL OR EXISTS (SELECT FROM commander_games g WHERE g.venue_id=w.venue_id AND g.id=w.game_id
      AND (to_jsonb(g)->>'tournament_id') IS NULL))
$$;

CREATE FUNCTION public.commander_guard_closed_waitlist_game()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE k text[] := commander_waitlist_game_key(NEW.game_type,NEW.stakes);
BEGIN
  IF NEW.venue_id IS NULL OR NEW.status NOT IN ('waiting','called') OR NOT commander_cash_waitlist_row(NEW) THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.status IN ('waiting','called') AND NEW.venue_id=OLD.venue_id
     AND commander_cash_waitlist_row(OLD) AND k=commander_waitlist_game_key(OLD.game_type,OLD.stakes) THEN RETURN NEW; END IF;
  PERFORM commander_waitlist_game_lock(NEW.venue_id,NEW.game_type,NEW.stakes);
  IF EXISTS (SELECT FROM commander_waitlist_closed_games WHERE venue_id=NEW.venue_id AND game_key=k) THEN
    RAISE EXCEPTION USING ERRCODE='PWL04', MESSAGE='This waitlist is closed.', DETAIL='WAITLIST_GAME_CLOSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aa_waitlist_closed_game_admission BEFORE INSERT OR UPDATE ON public.commander_waitlist
  FOR EACH ROW EXECUTE FUNCTION public.commander_guard_closed_waitlist_game();

-- Other maintained floor entry points can open a game without visiting the
-- waitlist desk. Serialize the opening with close and reopen the same cash list.
CREATE FUNCTION public.commander_reopen_cash_game_waitlist()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.venue_id IS NULL OR to_jsonb(NEW)->>'tournament_id' IS NOT NULL OR NEW.status NOT IN ('waiting','running','breaking') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.status IN ('waiting','running','breaking') AND OLD.venue_id=NEW.venue_id
     AND commander_waitlist_game_key(OLD.game_type,OLD.stakes)=commander_waitlist_game_key(NEW.game_type,NEW.stakes) THEN RETURN NEW; END IF;
  IF NEW.table_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM commander_tables WHERE venue_id=NEW.venue_id AND id=NEW.table_id
      AND tournament_id IS NULL AND mode IS DISTINCT FROM 'tournament' AND table_purpose IS DISTINCT FROM 'tournament'
  ) THEN RETURN NEW; END IF;
  -- Generic floor opens already hold the physical table lock. Never wait
  -- on a concurrent close holding the game lock and waiting on that table.
  IF NOT pg_try_advisory_xact_lock(NEW.venue_id,hashtext('waitlist-game:'||commander_waitlist_game_key(NEW.game_type,NEW.stakes)::text)) THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='Game is being changed. Retry this operation.';
  END IF;
  DELETE FROM commander_waitlist_closed_games WHERE venue_id=NEW.venue_id AND game_key=commander_waitlist_game_key(NEW.game_type,NEW.stakes);
  RETURN NEW;
END $$;
CREATE TRIGGER aa_waitlist_cash_game_open BEFORE INSERT OR UPDATE OF venue_id,game_type,stakes,status ON public.commander_games
  FOR EACH ROW EXECUTE FUNCTION public.commander_reopen_cash_game_waitlist();

CREATE FUNCTION public.commander_close_waitlist_interest(
  p_venue integer,p_game_type text,p_stakes text,p_staff uuid,p_request_id uuid,p_keep_if_running boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  k text[] := commander_waitlist_game_key(p_game_type,p_stakes);
  answer jsonb; signer text; owner_id uuid; original jsonb; remaining jsonb; protected boolean;
  game_row record; table_row record; removed_count int := 0; games_closed int := 0; tables_cleared int := 0;
BEGIN
  IF p_request_id IS NULL OR k[1]='' THEN
    RAISE EXCEPTION USING ERRCODE='P0400', MESSAGE='Choose a waitlist game.';
  END IF;
  SELECT coalesce(nullif(display_name,''),role) INTO signer FROM commander_staff
    WHERE venue_id=p_venue AND id=p_staff AND is_active IS TRUE FOR SHARE;
  IF NOT FOUND AND p_keep_if_running THEN
    SELECT sub.owner_id INTO owner_id FROM commander_subscriptions sub WHERE sub.venue_id=p_venue AND sub.owner_id=p_staff
      AND sub.status IN ('active','trialing') FOR SHARE;
    IF FOUND THEN signer := 'Owner'; END IF;
  END IF;
  IF signer IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0403', MESSAGE='An active staff signer is required.'; END IF;
  answer := commander_floor_begin(p_venue,p_request_id,'waitlist_close',
    jsonb_build_object('game',k,'staff_id',p_staff,'keep_if_running',p_keep_if_running));
  IF answer IS NOT NULL THEN RETURN answer; END IF;
  PERFORM commander_waitlist_game_lock(p_venue,p_game_type,p_stakes);

  -- Lock tables before games, as in the floor RPCs. A matching linked game
  -- owns its table even if the denormalized table label is stale.
  FOR table_row IN SELECT t.* FROM commander_tables t WHERE t.venue_id=p_venue
        AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'
        AND (commander_waitlist_game_key(t.game_type,t.stakes)=k OR EXISTS (
          SELECT FROM commander_games g WHERE g.venue_id=p_venue AND (g.table_id=t.id OR g.id=t.current_game_id)
            AND g.status NOT IN ('closed','ended','cancelled') AND commander_waitlist_game_key(g.game_type,g.stakes)=k))
      ORDER BY t.id FOR UPDATE OF t
  LOOP
    protected := coalesce(table_row.occupied_seats,0)>0 OR coalesce(table_row.player_count,0)>0 OR
      EXISTS (SELECT FROM commander_table_seats s WHERE s.venue_id=p_venue AND s.table_number=table_row.table_number AND s.status<>'empty') OR
      EXISTS (SELECT FROM commander_table_sessions s WHERE s.venue_id=p_venue AND s.table_number=table_row.table_number AND s.status IN ('active','paused','meal_break')) OR
      (table_row.current_game_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM commander_games cg WHERE cg.venue_id=p_venue AND cg.id=table_row.current_game_id
          AND commander_waitlist_game_key(cg.game_type,cg.stakes)=k));
    EXIT WHEN protected;
  END LOOP;
  IF NOT coalesce(protected,false) THEN
    FOR game_row IN SELECT g.* FROM commander_games g LEFT JOIN commander_tables t ON t.id=g.table_id AND t.venue_id=p_venue
        WHERE g.venue_id=p_venue AND to_jsonb(g)->>'tournament_id' IS NULL AND commander_waitlist_game_key(g.game_type,g.stakes)=k
          AND g.status NOT IN ('closed','ended','cancelled') AND (g.table_id IS NULL OR (
            t.id IS NOT NULL AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'))
        ORDER BY g.id FOR UPDATE OF g
    LOOP
      protected := p_keep_if_running OR game_row.status<>'waiting' OR game_row.started_at IS NOT NULL OR coalesce(game_row.current_players,0)>0 OR
        EXISTS (SELECT FROM commander_seats s WHERE s.game_id=game_row.id AND s.status<>'empty');
      EXIT WHEN protected;
    END LOOP;
  END IF;
  SELECT coalesce(desk_customization->'gameTypes','[]') INTO original FROM commander_venue_settings WHERE venue_id=p_venue FOR UPDATE;
  original := coalesce(original,'[]');
  IF protected THEN
    IF NOT p_keep_if_running THEN
      RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='End the running game on the dealer tablet before closing this waitlist.', DETAIL='GAME_IN_PLAY';
    END IF;
    answer := jsonb_build_object('kept_running',true,'removed_count',0,'game_types',original);
  ELSE
    FOR game_row IN SELECT g.id FROM commander_games g LEFT JOIN commander_tables t ON t.id=g.table_id AND t.venue_id=p_venue
        WHERE g.venue_id=p_venue AND to_jsonb(g)->>'tournament_id' IS NULL AND commander_waitlist_game_key(g.game_type,g.stakes)=k AND g.status='waiting'
          AND (g.table_id IS NULL OR (t.id IS NOT NULL AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'))
        ORDER BY g.id
    LOOP
      PERFORM commander_floor_close_cash(p_venue,game_row.id,'{}');
      games_closed := games_closed+1;
    END LOOP;
    -- An idle legacy cash table can still carry a game label without an open
    -- game row. Clear only that stale label, leaving the table and its controls.
    UPDATE commander_tables SET game_type=NULL,stakes=NULL WHERE venue_id=p_venue AND current_game_id IS NULL
      AND tournament_id IS NULL AND mode IS DISTINCT FROM 'tournament' AND table_purpose IS DISTINCT FROM 'tournament'
      AND commander_waitlist_game_key(game_type,stakes)=k;
    GET DIAGNOSTICS tables_cleared = ROW_COUNT;

    SELECT coalesce(jsonb_agg(label ORDER BY n),'[]') INTO remaining FROM jsonb_array_elements_text(original) WITH ORDINALITY AS labels(label,n)
      WHERE commander_waitlist_label_key(label)<>k;
    IF remaining IS DISTINCT FROM original THEN
      UPDATE commander_venue_settings SET desk_customization=jsonb_set(desk_customization,'{gameTypes}',remaining),
        updated_at=clock_timestamp() WHERE venue_id=p_venue;
    END IF;
    WITH removed AS (
      UPDATE commander_waitlist w SET status='removed' WHERE w.venue_id=p_venue AND w.status IN ('waiting','called')
        AND commander_waitlist_game_key(w.game_type,w.stakes)=k AND commander_cash_waitlist_row(w)
      RETURNING w.*
    )
    INSERT INTO commander_waitlist_history(venue_id,player_id,game_type,stakes,wait_time_minutes,was_seated,signup_method)
      SELECT venue_id,player_id,game_type,stakes,greatest(0,round(extract(epoch FROM (now()-created_at))/60))::int,false,signup_method FROM removed;
    GET DIAGNOSTICS removed_count = ROW_COUNT;
    IF NOT p_keep_if_running AND remaining=original AND removed_count=0 AND games_closed=0 AND tables_cleared=0 THEN
      RAISE EXCEPTION USING ERRCODE='P0404', MESSAGE='This waitlist is already closed or unavailable.';
    END IF;
    INSERT INTO commander_waitlist_closed_games(venue_id,game_key) VALUES (p_venue,k)
      ON CONFLICT(venue_id,game_key) DO UPDATE SET closed_at=clock_timestamp();
    answer := jsonb_build_object('kept_running',false,'removed_count',removed_count,'game_types',remaining);
    INSERT INTO commander_audit_logs(venue_id,user_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_name,metadata)
      VALUES(p_venue,owner_id,CASE WHEN owner_id IS NULL THEN p_staff END,CASE WHEN owner_id IS NULL THEN 'staff' ELSE 'user' END,signer,'waitlist_game_closed','waitlist','waitlist_game',btrim(p_game_type)||' '||btrim(p_stakes),
        jsonb_build_object('game_type',p_game_type,'stakes',p_stakes,'removed_count',removed_count,'request_id',p_request_id));
  END IF;
  UPDATE commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_request_id;
  RETURN answer;
END $$;

REVOKE ALL ON FUNCTION public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean),
  public.commander_cash_waitlist_row(public.commander_waitlist), public.commander_guard_closed_waitlist_game(), public.commander_reopen_cash_game_waitlist(),
  public.commander_waitlist_game_lock(integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean),
  public.commander_cash_waitlist_row(public.commander_waitlist), public.commander_waitlist_game_lock(integer,text,text) TO service_role;
COMMIT;
