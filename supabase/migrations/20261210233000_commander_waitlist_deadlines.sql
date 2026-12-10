-- Snapshot the room's actual window once per call or remote arrival.
ALTER TABLE public.commander_waitlist
  ADD COLUMN IF NOT EXISTS call_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS arrival_extension_used boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.commander_set_waitlist_deadlines()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  stamp timestamptz := clock_timestamp();
  minutes integer;
  setting text;
  source text;
BEGIN
  -- Postgres rechecks OLD after taking the row lock. A client-side read, even
  -- on the same request, cannot establish eligibility for a later write.
  IF TG_OP = 'UPDATE' AND NEW.status IN ('seated','called','waiting') AND
    ((OLD.status = 'called' AND OLD.call_expires_at <= stamp) OR
     (OLD.status = 'waiting' AND OLD.hold_expires_at <= stamp)) AND
    (NEW.status IS DISTINCT FROM OLD.status OR NEW.last_called_at IS DISTINCT FROM OLD.last_called_at
      OR NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at OR NEW.call_expires_at IS DISTINCT FROM OLD.call_expires_at
      OR NEW.hold_expires_at IS DISTINCT FROM OLD.hold_expires_at) THEN
    RAISE EXCEPTION 'WAITLIST_DEADLINE_ELAPSED' USING ERRCODE='P0001';
  END IF;

  IF NEW.status = 'called' THEN
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'called' OR
      NEW.last_called_at IS DISTINCT FROM OLD.last_called_at OR NEW.call_expires_at IS NULL THEN
      SELECT call_timeout_minutes INTO minutes FROM public.commander_venue_settings WHERE venue_id = NEW.venue_id;
      -- A called legacy row can lack both timestamps. Leave it actionable
      -- at the desk without inventing a call or opening a timeout window.
      NEW.last_called_at := coalesce(NEW.last_called_at, NEW.last_called,
        CASE WHEN TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'called' THEN stamp END);
      NEW.call_expires_at := NEW.last_called_at + make_interval(mins => CASE WHEN minutes > 0 THEN minutes ELSE 5 END);
    END IF;
  ELSE
    NEW.call_expires_at := NULL;
  END IF;

  source := lower(coalesce(substring(NEW.notes FROM '(?i)\[SOURCE:([a-z_]+)\]'), NEW.signup_method, 'walk_in'));
  IF NEW.status = 'waiting' AND NEW.checked_in_at IS NULL AND source IN ('call_in','phone','web') THEN
    IF TG_OP = 'INSERT' OR NEW.hold_expires_at IS NULL THEN
      SELECT desk_customization #>> '{tc_config,call_in_hold_minutes}' INTO setting
        FROM public.commander_venue_settings WHERE venue_id = NEW.venue_id;
      minutes := CASE WHEN setting ~ '^[0-9]{1,3}([.][0-9]+)?$'
                      THEN CASE WHEN setting::numeric BETWEEN 5 AND 240 THEN round(setting::numeric)::integer ELSE 60 END ELSE 60 END;
      NEW.hold_expires_at := coalesce(NEW.created_at, stamp) + make_interval(mins => minutes);
    END IF;
  ELSE
    NEW.hold_expires_at := NULL;
  END IF;
  -- Older phones persisted only this one-use marker. Honor the extension on
  -- the original stored entry without inventing a new arrival timestamp.
  IF TG_OP = 'UPDATE' AND NOT OLD.arrival_extension_used AND NEW.arrival_extension_used
    AND OLD.call_expires_at IS NULL AND OLD.hold_expires_at IS NULL
    AND coalesce(OLD.notes LIKE '%[Extended +15m]%', false) THEN
    NEW.call_expires_at := NEW.call_expires_at + interval '15 minutes';
    NEW.hold_expires_at := NEW.hold_expires_at + interval '15 minutes';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS commander_waitlist_deadlines ON public.commander_waitlist;
CREATE TRIGGER commander_waitlist_deadlines BEFORE INSERT OR UPDATE ON public.commander_waitlist
FOR EACH ROW EXECUTE FUNCTION public.commander_set_waitlist_deadlines();

-- Convert the current queue and recognize the old one-use extension marker.
UPDATE public.commander_waitlist
SET arrival_extension_used = arrival_extension_used OR coalesce(notes LIKE '%[Extended +15m]%',false)
WHERE (status='called' OR (status='waiting' AND checked_in_at IS NULL AND
  lower(coalesce(substring(notes FROM '(?i)\[SOURCE:([a-z_]+)\]'), signup_method, 'walk_in')) IN ('call_in','phone','web'))
  OR (status='waiting' AND notes LIKE '%[Extended +15m]%'))
  AND call_expires_at IS NULL AND hold_expires_at IS NULL;

CREATE INDEX IF NOT EXISTS commander_waitlist_called_deadline_idx ON public.commander_waitlist(venue_id,call_expires_at)
WHERE status='called' AND call_expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS commander_waitlist_arrival_deadline_idx ON public.commander_waitlist(venue_id,hold_expires_at)
WHERE status='waiting' AND checked_in_at IS NULL AND hold_expires_at IS NOT NULL;

-- Serialize the short seat mutation for this room. All seat mirrors and the
-- waitlist transition commit together, including moves of an existing player.
CREATE OR REPLACE FUNCTION public.commander_seat_waitlist_atomic(
  p_venue bigint, p_entry uuid, p_game uuid, p_table uuid, p_seat integer, p_buyin numeric,
  p_move_table integer, p_move_seat integer, p_seen_status text, p_seen_called_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  w public.commander_waitlist%ROWTYPE;
  g public.commander_games%ROWTYPE;
  t public.commander_tables%ROWTYPE;
  old_seat public.commander_table_seats%ROWTYPE;
  stamp timestamptz;
  occupied integer;
  name_key text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('commander-waitlist-seat/' || p_venue::text, 0));
  SELECT * INTO w FROM public.commander_waitlist WHERE id=p_entry AND venue_id=p_venue FOR UPDATE;
  stamp := clock_timestamp();
  IF NOT FOUND OR w.status IS DISTINCT FROM p_seen_status OR w.last_called_at IS DISTINCT FROM p_seen_called_at OR w.status IS NULL OR w.status NOT IN ('waiting','called') OR
     coalesce(w.call_expires_at,w.hold_expires_at) <= stamp THEN RAISE EXCEPTION 'WAITLIST_CHANGED'; END IF;
  SELECT * INTO g FROM public.commander_games WHERE id=p_game AND venue_id=p_venue FOR UPDATE;
  IF NOT FOUND OR g.status NOT IN ('waiting','running') OR g.table_id IS DISTINCT FROM p_table THEN
    RAISE EXCEPTION 'GAME_CHANGED';
  END IF;
  IF p_table IS NOT NULL THEN
    SELECT * INTO t FROM public.commander_tables WHERE id=p_table AND venue_id=p_venue FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'GAME_CHANGED'; END IF;
  END IF;
  IF p_seat IS NULL OR p_seat < 1 OR p_seat > coalesce(t.max_seats,g.max_players,9) THEN RAISE EXCEPTION 'INVALID_SEAT'; END IF;
  name_key := lower(regexp_replace(trim(w.player_name),'[[:space:]]+',' ','g'));
  -- Preserve the floor's existing walk-in identity rule. When both accounts or
  -- both phones are known, equal names alone do not identify the same player.
  SELECT s.* INTO old_seat FROM public.commander_table_seats s
  WHERE s.venue_id=p_venue AND s.status='occupied'
    AND lower(regexp_replace(trim(s.player_name),'[[:space:]]+',' ','g'))=name_key
    AND (NOT EXISTS (SELECT FROM public.commander_waitlist k WHERE k.venue_id=p_venue AND k.status='seated'
             AND k.seated_at >= stamp - interval '24 hours' AND lower(regexp_replace(trim(k.player_name),'[[:space:]]+',' ','g'))=name_key)
      OR EXISTS (SELECT FROM public.commander_waitlist k WHERE k.venue_id=p_venue AND k.status='seated'
             AND k.seated_at >= stamp - interval '24 hours' AND lower(regexp_replace(trim(k.player_name),'[[:space:]]+',' ','g'))=name_key
             AND CASE WHEN k.player_id IS NOT NULL AND w.player_id IS NOT NULL THEN k.player_id=w.player_id
                 ELSE nullif(k.player_phone,'') IS NULL OR nullif(w.player_phone,'') IS NULL OR
                   regexp_replace(regexp_replace(k.player_phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1') =
                   regexp_replace(regexp_replace(w.player_phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1') END))
  ORDER BY s.table_number,s.seat_number LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF old_seat.table_number IS DISTINCT FROM p_move_table OR old_seat.seat_number IS DISTINCT FROM p_move_seat THEN
      RAISE EXCEPTION 'PLAYER_ALREADY_SEATED' USING DETAIL=jsonb_build_object('table_number',old_seat.table_number,'seat_number',old_seat.seat_number)::text;
    END IF;
    IF EXISTS (SELECT FROM public.commander_table_sessions WHERE venue_id=p_venue AND table_number=p_move_table
        AND seat_number=p_move_seat AND status IN ('active','paused','meal_break')) THEN RAISE EXCEPTION 'TIMED_SEAT'; END IF;
    UPDATE public.commander_table_seats SET status='empty', player_name=NULL, member_id=NULL, seated_at=NULL
      WHERE venue_id=p_venue AND table_number=p_move_table AND seat_number=p_move_seat;
    WITH released AS (
      UPDATE public.commander_seats s SET status='empty',player_name=NULL,player_id=NULL,buyin_amount=NULL,seated_at=NULL,away_since=NULL
        FROM public.commander_games cg JOIN public.commander_tables ct ON ct.id=cg.table_id
        WHERE ct.venue_id=p_venue AND ct.table_number=p_move_table AND cg.venue_id=p_venue AND cg.status IN ('running','breaking','waiting')
        AND s.game_id=cg.id AND s.seat_number=p_move_seat AND s.status IN ('occupied','away')
        RETURNING s.game_id
    ) UPDATE public.commander_games cg SET current_players=(
      SELECT count(*) FROM public.commander_seats cs WHERE cs.game_id=cg.id AND cs.seat_number<>p_move_seat AND cs.status IN ('occupied','away')
    ) WHERE cg.id IN (SELECT game_id FROM released);
  ELSIF p_move_table IS NOT NULL THEN
    RAISE EXCEPTION 'WAITLIST_CHANGED';
  END IF;

  INSERT INTO public.commander_seats(game_id,seat_number,status,player_name,player_id,buyin_amount,seated_at)
  VALUES (p_game,p_seat,'occupied',coalesce(w.player_name,'Player'),w.player_id,p_buyin,stamp)
  ON CONFLICT (game_id,seat_number) DO UPDATE SET status='occupied',player_name=excluded.player_name,player_id=excluded.player_id,
      buyin_amount=excluded.buyin_amount,seated_at=excluded.seated_at
  WHERE commander_seats.status='empty';
  IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_TAKEN'; END IF;
  IF t.id IS NOT NULL THEN
    INSERT INTO public.commander_table_seats(venue_id,table_number,seat_number,status,player_name,member_id,seated_at)
    VALUES (p_venue,t.table_number,p_seat,'occupied',coalesce(w.player_name,'Player'),NULL,stamp)
    ON CONFLICT (venue_id,table_number,seat_number) DO UPDATE SET status='occupied',player_name=excluded.player_name,
        member_id=excluded.member_id,seated_at=excluded.seated_at
    WHERE commander_table_seats.status='empty';
    IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_TAKEN'; END IF;
  END IF;

  UPDATE public.commander_waitlist SET status='seated',seated_at=stamp WHERE id=w.id RETURNING * INTO w;
  SELECT count(*) INTO occupied FROM public.commander_seats WHERE game_id=p_game AND status IN ('occupied','away');
  UPDATE public.commander_games SET current_players=occupied,status='running',
      started_at=CASE WHEN status='waiting' THEN stamp ELSE started_at END WHERE id=p_game;
  INSERT INTO public.commander_waitlist_history(venue_id,player_id,game_type,stakes,wait_time_minutes,was_seated,signup_method)
  VALUES (p_venue,w.player_id,w.game_type,w.stakes,greatest(0,round(extract(epoch FROM (stamp-w.created_at))/60)),true,w.signup_method);
  RETURN jsonb_build_object('entry',to_jsonb(w),'current_players',occupied,'seated_at',stamp);
END $$;
REVOKE ALL ON FUNCTION public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamptz) TO service_role;
