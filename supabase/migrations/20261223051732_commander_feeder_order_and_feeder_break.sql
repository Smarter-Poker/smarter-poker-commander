-- @live-proof: (to_regprocedure('public.commander_seat_time_after_move(integer,uuid,uuid,timestamp with time zone,timestamp with time zone)') IS NOT NULL AND has_function_privilege('service_role','public.commander_seat_time_after_move(integer,uuid,uuid,timestamp with time zone,timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_seat_time_after_move(integer,uuid,uuid,timestamp with time zone,timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_seat_time_after_move(integer,uuid,uuid,timestamp with time zone,timestamp with time zone)','EXECUTE') AND (SELECT prosrc LIKE '%commander_seat_time_after_move%' AND NOT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.commander_floor_move(integer,uuid,jsonb)')) AND has_function_privilege('service_role','public.commander_floor_move(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_move(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_move(integer,uuid,jsonb)','EXECUTE') AND (SELECT prosrc LIKE '%commander_seat_time_after_move%' AND NOT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.commander_floor_table_change_seat(integer,uuid,jsonb)')) AND has_function_privilege('service_role','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND (SELECT prosrc LIKE '%commander_seat_time_after_move%' AND NOT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)')) AND has_function_privilege('service_role','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND (SELECT prosrc LIKE '%commander_seat_time_after_move%' AND NOT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamp with time zone)')) AND has_function_privilege('service_role','public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamp with time zone)','EXECUTE') AND (SELECT prosrc LIKE '%array_position(chain,g.id)%' FROM pg_proc WHERE oid=to_regprocedure('public.commander_floor_break(integer,uuid,jsonb)')) AND has_function_privilege('service_role','public.commander_floor_break(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_break(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_break(integer,uuid,jsonb)','EXECUTE'))
-- The feeder list of a must-move game orders its players by
-- commander_seats.seated_at. Four transactions restarted that time whenever
-- a player changed seats or tables inside one game, so a player who changed
-- seats, was moved up from a lower feeder or took a table change dropped to
-- the back of the feeder list:
--   commander_floor_move                (must-move transfer, feeder to the table it feeds)
--   commander_floor_table_change_seat   (table change from the floor)
--   commander_tablet_move_untimed_seat  (tablet seat move, same table or another)
--   commander_seat_waitlist_atomic      (a seated player seated from a waitlist entry)
--
-- commander_seat_time_after_move is the one rule the four now share. A seat change
-- at the same table keeps the time. A move to another table of the same game
-- keeps it too, unless the room chose desk_customization.feederOrder
-- 'reseat', where the time restarts on a table change. A move to a different
-- game always restarts it. A table break already kept the time and still does.
--
-- commander_floor_break also takes plan "order":"feeder": a feeder broken
-- into the game it feeds. Players are placed longest seated first, into the
-- table the feeder feeds and then up the chain only, the players without a
-- seat are the ones who sat down last, and the tables that fed the broken
-- feeder attach to the table it fed. Without "order" the break is unchanged,
-- preview hash included.
--
-- The five function bodies are production's (pg_get_functiondef, read
-- 2026-12-22, identical to this repository's latest definitions) with only
-- those changes.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace function public.commander_seat_time_after_move(
  p_venue integer, p_from_game uuid, p_to_game uuid, p_seated_at timestamptz, p_now timestamptz
) returns timestamptz language sql stable set search_path = public,pg_temp as $$
  select case
    when p_seated_at is null or p_seated_at > p_now then p_now
    when p_from_game is null or p_to_game is null then p_now
    when p_from_game = p_to_game then p_seated_at
    when coalesce((select s.desk_customization->>'feederOrder' from commander_venue_settings s where s.venue_id=p_venue),'original')='reseat' then p_now
    when exists(select from commander_games a join commander_games b on b.venue_id=a.venue_id
        and commander_waitlist_game_key(b.game_type,b.stakes)=commander_waitlist_game_key(a.game_type,a.stakes)
      where a.venue_id=p_venue and a.id=p_from_game and b.id=p_to_game) then p_seated_at
    else p_now end
$$;

CREATE OR REPLACE FUNCTION public.commander_floor_move(p_venue integer, p_key uuid, p_move jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  answer jsonb;
  src commander_games%rowtype;
  dst commander_games%rowtype;
  player commander_seats%rowtype;
  physical commander_table_seats%rowtype;
  source_session commander_table_sessions%rowtype;
  session_count integer;
  src_num integer;
  dst_num integer;
  cap integer;
  dest integer := (p_move->>'target_seat_number')::integer;
  tick timestamptz := clock_timestamp();
  src_count integer;
  dst_count integer;
  seat_time timestamptz;
begin
  answer := commander_floor_begin(p_venue,p_key,'move',p_move);
  if answer is not null then return answer; end if;
  perform id from commander_games where venue_id=p_venue and id in ((p_move->>'source')::uuid,(p_move->>'target')::uuid) order by id for update;
  select * into src from commander_games where venue_id=p_venue and id=(p_move->>'source')::uuid;
  select * into dst from commander_games where venue_id=p_venue and id=(p_move->>'target')::uuid;
  if src.id is null or dst.id is null then raise exception using errcode='P0403',message='Game is outside this room.'; end if;
  if src.parent_game_id is distinct from dst.id or src.is_must_move is not true or src.status not in ('waiting','running') or dst.status not in ('waiting','running') then
    raise exception using errcode='P0409',message='The feeder chain changed. Review the tables again.';
  end if;
  select table_number into strict src_num from commander_tables where venue_id=p_venue and id=src.table_id;
  select table_number,least(coalesce(max_seats,10),coalesce(dst.max_players,9),10) into strict dst_num,cap from commander_tables where venue_id=p_venue and id=dst.table_id;
  select * into player from commander_seats where game_id=src.id and status='occupied'
    and (p_move->>'seat_id' is null or id=(p_move->>'seat_id')::uuid)
    and (p_move->>'source_seat_number' is null or seat_number=(p_move->>'source_seat_number')::integer)
    order by seated_at nulls last,created_at,id limit 1 for update;
  if not found or (p_move ? 'expected' and (
      (p_move->'expected'->>'seated_at')::timestamptz is distinct from player.seated_at
      or p_move->'expected'->>'player_id' is distinct from player.player_id::text
      or p_move->'expected'->>'player_name' is distinct from player.player_name)) then
    raise exception using errcode='P0409',message='The selected player changed. Refresh and review the move.';
  end if;
  seat_time := commander_seat_time_after_move(p_venue,src.id,dst.id,player.seated_at,tick);
  select * into physical from commander_table_seats where venue_id=p_venue and table_number=src_num and seat_number=player.seat_number for update;
  if physical.status is not null and physical.status not in ('empty','occupied') then
    raise exception using errcode='P0409',message='The source seat is held. Review the physical table.';
  end if;
  if physical.status='occupied' and physical.player_name is not null and lower(trim(physical.player_name)) is distinct from lower(trim(player.player_name)) then
    raise exception using errcode='P0409',message='The physical seat occupant changed.';
  end if;
  perform id from commander_table_sessions where venue_id=p_venue and table_number=src_num and seat_number=player.seat_number
    and status in ('active','paused','meal_break') order by id for update;
  select count(*) into session_count from commander_table_sessions where venue_id=p_venue and table_number=src_num and seat_number=player.seat_number
    and status in ('active','paused','meal_break');
  if session_count > 1 then raise exception using errcode='P0409',message='Multiple sessions are assigned to the source seat.'; end if;
  select * into source_session from commander_table_sessions where venue_id=p_venue and table_number=src_num and seat_number=player.seat_number
    and status in ('active','paused','meal_break');
  if (player.session_id is not null and player.session_id is distinct from source_session.id) or
     (source_session.id is not null and (
       (physical.member_id is not null and source_session.member_id is not null and physical.member_id<>source_session.member_id) or
       (source_session.player_name is not null and lower(trim(source_session.player_name)) is distinct from lower(trim(player.player_name))) or
       (source_session.player_name is null and player.session_id is null and
         (physical.member_id is null or physical.member_id is distinct from source_session.member_id)))) then
    raise exception using errcode='P0409',message='The source session belongs to a different or unverified player.';
  end if;
  if dest is null then
    select n into dest from generate_series(1,cap) n where not exists(
      select from commander_seats where game_id=dst.id and seat_number=n and status <> 'empty')
      and not exists(select from commander_table_seats where venue_id=p_venue and table_number=dst_num and seat_number=n and status <> 'empty')
      order by n limit 1;
  end if;
  if dest is null or dest not between 1 and cap then raise exception using errcode='P0409',message='Choose an open target seat.'; end if;
  insert into commander_seats(game_id,seat_number,status,player_id,player_name,seated_at,buyin_amount,session_id)
    values(dst.id,dest,'occupied',player.player_id,player.player_name,seat_time,player.buyin_amount,coalesce(player.session_id,source_session.id))
    on conflict(game_id,seat_number) do update set status='occupied',player_id=excluded.player_id,player_name=excluded.player_name,
      seated_at=seat_time,buyin_amount=excluded.buyin_amount,session_id=excluded.session_id,away_since=null where commander_seats.status='empty';
  if not found then raise exception using errcode='P0409',message='The target seat is no longer open.'; end if;
  insert into commander_table_seats(venue_id,table_number,seat_number,status,member_id,player_name,seated_at,away_status,away_since,missed_blinds,occupancy_id,current_chips,last_chip_count_at)
    values(p_venue,dst_num,dest,'occupied',coalesce(physical.member_id,source_session.member_id),player.player_name,seat_time,physical.away_status,physical.away_since,coalesce(physical.missed_blinds,0),
      coalesce(CASE WHEN physical.status='occupied' THEN physical.occupancy_id END,gen_random_uuid()),
      CASE WHEN source_session.id IS NOT NULL THEN source_session.current_chips WHEN physical.status='occupied' THEN physical.current_chips END,
      CASE WHEN source_session.id IS NOT NULL THEN source_session.last_chip_count_at WHEN physical.status='occupied' THEN physical.last_chip_count_at END)
    on conflict(venue_id,table_number,seat_number) do update set status='occupied',member_id=excluded.member_id,
      player_name=excluded.player_name,seated_at=seat_time,away_since=excluded.away_since,away_status=excluded.away_status,missed_blinds=excluded.missed_blinds,
      occupancy_id=excluded.occupancy_id,current_chips=excluded.current_chips,last_chip_count_at=excluded.last_chip_count_at where commander_table_seats.status='empty';
  if not found then raise exception using errcode='P0409',message='The physical target seat is no longer open.'; end if;
  update commander_seats set status='empty',player_id=null,player_name=null,seated_at=null,buyin_amount=null,session_id=null,away_since=null where id=player.id;
  update commander_table_seats set status='empty',player_name=null,member_id=null,seated_at=null,away_since=null,away_status=null,missed_blinds=0
    where venue_id=p_venue and table_number=src_num and seat_number=player.seat_number;
  if exists(select from commander_table_sessions where venue_id=p_venue and table_number=dst_num and seat_number=dest and status in ('active','paused','meal_break')) then
    raise exception using errcode='P0409',message='The target seat already has a live session.';
  end if;
  update commander_table_sessions set table_number=dst_num,seat_number=dest,updated_at=tick where venue_id=p_venue and id=source_session.id;
  -- Some tablet seats have a physical seat or active time session before their game-seat mirror arrives.
  -- Count each seat number once across the three producers, including away players.
  with occupied as (
    select g.table_id,s.seat_number from commander_games g join commander_seats s on s.game_id=g.id
      where g.id in (src.id,dst.id) and s.status in ('occupied','away')
    union select t.id,s.seat_number from commander_tables t join commander_table_seats s using(venue_id,table_number)
      where t.id in (src.table_id,dst.table_id) and s.status in ('occupied','away')
    union select t.id,s.seat_number from commander_tables t join commander_table_sessions s using(venue_id,table_number)
      where t.id in (src.table_id,dst.table_id) and s.status in ('active','paused','meal_break')
  ) select count(*) filter(where table_id=src.table_id),count(*) filter(where table_id=dst.table_id)
      into src_count,dst_count from occupied where seat_number is not null;
  if coalesce(src.current_players,0)-1>src_count or coalesce(dst.current_players,0)+1>dst_count then
    raise exception using errcode='P0409',message='The player count does not match the seat records. Review the tables before moving.';
  end if;
  update commander_games set current_players=src_count where id=src.id;
  update commander_games set current_players=dst_count,status='running',started_at=case when status='waiting' then tick else started_at end where id=dst.id;
  answer := jsonb_build_object('from_table',src_num,'from_seat',player.seat_number,'to_table',dst_num,'to_seat',dest,
    'player_name',player.player_name,'source_players',src_count,'target_players',dst_count,
    'message',format('%s moved from Table %s to Table %s seat %s',player.player_name,src_num,dst_num,dest));
  insert into commander_activity_log(venue_id,event_type,message,metadata,actor_id) values
    (p_venue,'must_move_transfer',answer->>'message',answer,(p_move->>'actor')::uuid);
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $function$;

CREATE OR REPLACE FUNCTION public.commander_floor_table_change_seat(p_venue integer, p_key uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  answer jsonb;
  src_id uuid;
  dst_id uuid;
  orig_src_table_id uuid;
  orig_dst_table_id uuid;
  src_tbl public.commander_tables%rowtype;
  dst_tbl public.commander_tables%rowtype;
  src public.commander_games%rowtype;
  dst public.commander_games%rowtype;
  player public.commander_seats%rowtype;
  physical public.commander_table_seats%rowtype;
  physical_active boolean := false;
  source_session public.commander_table_sessions%rowtype;
  session_count integer;
  src_num integer;
  dst_num integer;
  cap integer;
  dest integer := (p_change->>'target_seat_number')::integer;
  actor_id uuid;
  tick timestamptz := clock_timestamp();
  src_count integer;
  dst_count integer;
  seat_time timestamptz;
BEGIN
  answer := public.commander_floor_begin(p_venue, p_key, 'table_change', p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  IF NULLIF(trim(coalesce(p_change->>'source_game_id', '')), '') IS NULL
     OR NULLIF(trim(coalesce(p_change->>'target_game_id', '')), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Source and target games are required.';
  END IF;

  src_id := (p_change->>'source_game_id')::uuid;
  dst_id := (p_change->>'target_game_id')::uuid;
  IF src_id = dst_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose a different destination table.';
  END IF;
  IF NULLIF(trim(coalesce(p_change->>'actor', '')), '') IS NOT NULL THEN
    actor_id := (p_change->>'actor')::uuid;
  END IF;

  SELECT table_id INTO orig_src_table_id FROM public.commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT table_id INTO orig_dst_table_id FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF orig_src_table_id IS NULL OR orig_dst_table_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.commander_games WHERE venue_id = p_venue AND id = src_id)
       OR NOT EXISTS (SELECT 1 FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id) THEN
      RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
    END IF;
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are not assigned to an active table.';
  END IF;
  IF orig_src_table_id = orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose a different destination table.';
  END IF;

  PERFORM id FROM public.commander_tables
    WHERE venue_id = p_venue AND id IN (orig_src_table_id, orig_dst_table_id)
    ORDER BY id FOR UPDATE;

  PERFORM id FROM public.commander_games
    WHERE venue_id = p_venue AND id IN (src_id, dst_id)
    ORDER BY id FOR UPDATE;

  SELECT * INTO src FROM public.commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT * INTO dst FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF src.id IS NULL OR dst.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
  END IF;
  IF src.status NOT IN ('waiting', 'running') OR dst.status NOT IN ('waiting', 'running') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are no longer active.';
  END IF;
  IF src.table_id IS DISTINCT FROM orig_src_table_id OR dst.table_id IS DISTINCT FROM orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Table assignment changed. Refresh and review the transfer.';
  END IF;

  SELECT * INTO src_tbl FROM public.commander_tables WHERE venue_id = p_venue AND id = src.table_id;
  SELECT * INTO dst_tbl FROM public.commander_tables WHERE venue_id = p_venue AND id = dst.table_id;
  IF src_tbl.id IS NULL OR dst_tbl.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0404', message = 'Table not found in this room.';
  END IF;
  IF dst_tbl.status IN ('maintenance', 'reserved', 'closed')
     OR dst_tbl.mode = 'tournament'
     OR dst_tbl.tournament_id IS NOT NULL
     OR dst_tbl.table_purpose = 'tournament'
     OR src_tbl.mode = 'tournament'
     OR src_tbl.tournament_id IS NOT NULL
     OR src_tbl.table_purpose = 'tournament'
     OR (dst_tbl.current_game_id IS NOT NULL AND dst_tbl.current_game_id IS DISTINCT FROM dst.id)
     OR (src_tbl.current_game_id IS NOT NULL AND src_tbl.current_game_id IS DISTINCT FROM src.id) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both tables are unavailable for a table change.';
  END IF;

  src_num := src_tbl.table_number;
  dst_num := dst_tbl.table_number;
  cap := least(coalesce(dst_tbl.max_seats, 10), coalesce(dst.max_players, 9), 10);

  SELECT * INTO player FROM public.commander_seats
    WHERE game_id = src.id AND status IN ('occupied', 'away')
      AND (NULLIF(trim(coalesce(p_change->>'seat_id', '')), '') IS NULL OR id = (p_change->>'seat_id')::uuid)
      AND (p_change->>'source_seat_number' IS NULL OR seat_number = (p_change->>'source_seat_number')::integer)
    ORDER BY seated_at NULLS LAST, created_at, id LIMIT 1 FOR UPDATE;

  IF NOT FOUND OR (p_change ? 'expected' AND (
      (p_change->'expected'->>'seated_at' IS NOT NULL AND (p_change->'expected'->>'seated_at')::timestamptz IS DISTINCT FROM player.seated_at)
      OR (p_change->'expected'->>'player_id' IS NOT NULL AND p_change->'expected'->>'player_id' IS DISTINCT FROM player.player_id::text)
      OR (p_change->'expected'->>'player_name' IS NOT NULL AND lower(trim(p_change->'expected'->>'player_name')) IS DISTINCT FROM lower(trim(player.player_name)))
  )) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The selected player changed. Refresh and review the transfer.';
  END IF;

  seat_time := public.commander_seat_time_after_move(p_venue, src.id, dst.id, player.seated_at, tick);

  SELECT * INTO physical FROM public.commander_table_seats
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number FOR UPDATE;
  IF physical.status IS NOT NULL AND physical.status NOT IN ('empty', 'occupied', 'away') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The source seat is held. Review the physical table.';
  END IF;
  physical_active := (physical.status IN ('occupied', 'away'));
  IF physical_active AND physical.player_name IS NOT NULL
     AND lower(trim(physical.player_name)) IS DISTINCT FROM lower(trim(player.player_name)) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The physical seat occupant changed.';
  END IF;

  PERFORM id FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break')
    ORDER BY id FOR UPDATE;

  SELECT count(*) INTO session_count FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break');
  IF session_count > 1 THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Multiple sessions are assigned to the source seat.';
  END IF;

  SELECT * INTO source_session FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break');
  IF (player.session_id IS NOT NULL AND player.session_id IS DISTINCT FROM source_session.id) OR
     (source_session.id IS NOT NULL AND (
       (physical_active AND physical.member_id IS NOT NULL AND source_session.member_id IS NOT NULL AND physical.member_id <> source_session.member_id) OR
       (source_session.player_name IS NOT NULL AND lower(trim(source_session.player_name)) IS DISTINCT FROM lower(trim(player.player_name))) OR
       (source_session.player_name IS NULL AND player.session_id IS NULL AND
         (NOT physical_active OR physical.member_id IS NULL OR physical.member_id IS DISTINCT FROM source_session.member_id))
     )) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The source session belongs to a different or unverified player.';
  END IF;

  IF dest IS NULL THEN
    SELECT n INTO dest FROM generate_series(1, cap) n
      WHERE NOT EXISTS (SELECT FROM public.commander_seats WHERE game_id = dst.id AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM public.commander_table_seats WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM public.commander_table_sessions WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status IN ('active', 'paused', 'meal_break'))
      ORDER BY n LIMIT 1;
  END IF;
  IF dest IS NULL OR dest NOT BETWEEN 1 AND cap THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Choose an open destination seat.';
  END IF;

  INSERT INTO public.commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id, away_since)
    VALUES (dst.id, dest, player.status, player.player_id, player.player_name, seat_time, player.buyin_amount, coalesce(player.session_id, source_session.id), player.away_since)
    ON CONFLICT (game_id, seat_number) DO UPDATE SET
      status = excluded.status,
      player_id = excluded.player_id,
      player_name = excluded.player_name,
      seated_at = seat_time,
      buyin_amount = excluded.buyin_amount,
      session_id = excluded.session_id,
      away_since = excluded.away_since
    WHERE commander_seats.status = 'empty';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The destination seat is no longer open.';
  END IF;

  INSERT INTO public.commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at, away_status, away_since, missed_blinds, occupancy_id, current_chips, last_chip_count_at)
    VALUES (
      p_venue,
      dst_num,
      dest,
      'occupied',
      coalesce(CASE WHEN physical_active THEN physical.member_id END, source_session.member_id),
      player.player_name,
      seat_time,
      CASE WHEN physical_active THEN physical.away_status ELSE NULL END,
      CASE WHEN physical_active THEN physical.away_since ELSE player.away_since END,
      CASE WHEN physical_active THEN coalesce(physical.missed_blinds, 0) ELSE 0 END,
      coalesce(CASE WHEN physical_active THEN physical.occupancy_id END,gen_random_uuid()),
      CASE WHEN source_session.id IS NOT NULL THEN source_session.current_chips WHEN physical_active THEN physical.current_chips END,
      CASE WHEN source_session.id IS NOT NULL THEN source_session.last_chip_count_at WHEN physical_active THEN physical.last_chip_count_at END
    )
    ON CONFLICT (venue_id, table_number, seat_number) DO UPDATE SET
      status = 'occupied',
      member_id = excluded.member_id,
      player_name = excluded.player_name,
      seated_at = seat_time,
      away_since = excluded.away_since,
      away_status = excluded.away_status,
      missed_blinds = excluded.missed_blinds,
      occupancy_id = excluded.occupancy_id,
      current_chips = excluded.current_chips,
      last_chip_count_at = excluded.last_chip_count_at
    WHERE commander_table_seats.status = 'empty';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The physical destination seat is no longer open.';
  END IF;

  IF EXISTS (
    SELECT FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = dest
      AND status IN ('active', 'paused', 'meal_break')
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The destination seat already has a live session.';
  END IF;

  UPDATE public.commander_seats
    SET status = 'empty', player_id = NULL, player_name = NULL, seated_at = NULL,
        buyin_amount = NULL, session_id = NULL, away_since = NULL
    WHERE id = player.id;

  UPDATE public.commander_table_seats
    SET status = 'empty', player_name = NULL, member_id = NULL, seated_at = NULL,
        away_since = NULL, away_status = NULL, missed_blinds = 0
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number;

  IF source_session.id IS NOT NULL THEN
    UPDATE public.commander_table_sessions
      SET table_number = dst_num, seat_number = dest, updated_at = tick
      WHERE venue_id = p_venue AND id = source_session.id;
  END IF;

  WITH occupied AS (
    SELECT g.table_id, s.seat_number FROM public.commander_games g JOIN public.commander_seats s ON s.game_id = g.id
      WHERE g.id IN (src.id, dst.id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM public.commander_tables t JOIN public.commander_table_seats s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM public.commander_tables t JOIN public.commander_table_sessions s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('active', 'paused', 'meal_break')
  )
  SELECT count(*) FILTER (WHERE table_id = src.table_id),
         count(*) FILTER (WHERE table_id = dst.table_id)
    INTO src_count, dst_count
    FROM occupied WHERE seat_number IS NOT NULL;

  IF coalesce(src.current_players, 0) - 1 > src_count OR coalesce(dst.current_players, 0) + 1 > dst_count THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The player count does not match the seat records. Review the tables before moving.';
  END IF;

  UPDATE public.commander_games SET current_players = src_count WHERE id = src.id;
  UPDATE public.commander_games
    SET current_players = dst_count,
        status = 'running',
        started_at = CASE WHEN status = 'waiting' THEN tick ELSE started_at END
    WHERE id = dst.id;

  answer := jsonb_build_object(
    'from_table', src_num,
    'from_seat', player.seat_number,
    'to_table', dst_num,
    'to_seat', dest,
    'player_name', player.player_name,
    'player_id', player.player_id,
    'source_players', src_count,
    'target_players', dst_count,
    'session_moved', (source_session.id IS NOT NULL),
    'message', format('%s Moved From Table %s Seat %s To Table %s Seat %s', player.player_name, src_num, player.seat_number, dst_num, dest)
  );

  INSERT INTO public.commander_activity_log(venue_id, event_type, message, metadata, actor_id)
    VALUES (p_venue, 'table_change_transfer', answer->>'message', answer, actor_id);

  UPDATE public.commander_floor_operation_receipts
    SET result = answer
    WHERE venue_id = p_venue AND request_id = p_key;

  RETURN answer;
END $function$;

CREATE OR REPLACE FUNCTION public.commander_tablet_move_untimed_seat(p_venue integer, p_key uuid, p_move jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  answer jsonb;
  intent jsonb := p_move - 'source_occupancy_id';
  src_num integer := (p_move->>'source_table_number')::integer;
  src_seat integer := (p_move->>'source_seat_number')::integer;
  dst_num integer := (p_move->>'target_table_number')::integer;
  dst_seat integer := (p_move->>'target_seat_number')::integer;
  src_table public.commander_tables%ROWTYPE;
  dst_table public.commander_tables%ROWTYPE;
  source_seat public.commander_table_seats%ROWTYPE;
  target_seat public.commander_table_seats%ROWTYPE;
  src_game public.commander_games%ROWTYPE;
  dst_game public.commander_games%ROWTYPE;
  source_game_seat public.commander_seats%ROWTYPE;
  expected_identity uuid := nullif(p_move->>'expected_occupancy_id','')::uuid;
  snapshot_identity uuid := nullif(p_move->>'source_occupancy_id','')::uuid;
  actor_id uuid := nullif(p_move->>'actor','')::uuid;
  stamp timestamptz := clock_timestamp();
  affected record;
  occupied_count integer;
  seat_time timestamptz;
BEGIN
  IF p_venue IS NULL OR p_venue<1 OR p_key IS NULL OR src_num IS NULL OR src_num<1 OR src_seat IS NULL OR src_seat<1
    OR dst_num IS NULL OR dst_num<1 OR dst_seat IS NULL OR dst_seat<1 OR (src_num=dst_num AND src_seat=dst_seat) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a different valid target seat.';
  END IF;
  -- The server's fresh seat snapshot is a precondition, not caller intent.
  -- An exact request retry can therefore replay after its source seat emptied.
  answer := public.commander_floor_begin(p_venue,p_key,'tablet_untimed_move',intent);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  PERFORM id FROM public.commander_tables WHERE venue_id=p_venue AND table_number IN (src_num,dst_num) ORDER BY id FOR UPDATE;
  SELECT * INTO src_table FROM public.commander_tables WHERE venue_id=p_venue AND table_number=src_num;
  SELECT * INTO dst_table FROM public.commander_tables WHERE venue_id=p_venue AND table_number=dst_num;
  IF src_table.id IS NULL OR dst_table.id IS NULL THEN
    RAISE EXCEPTION USING errcode='P0404',message='Table not found at this venue.';
  END IF;
  IF src_table.mode='tournament' OR src_table.table_purpose='tournament' OR src_table.tournament_id IS NOT NULL
    OR dst_table.mode='tournament' OR dst_table.table_purpose='tournament' OR dst_table.tournament_id IS NOT NULL
    OR dst_table.status IN ('closed','maintenance','reserved') THEN
    RAISE EXCEPTION USING errcode='P0409',message='Table mode changed. Refresh before moving this cash player.';
  END IF;
  IF src_seat>coalesce(src_table.max_seats,10) OR dst_seat>coalesce(dst_table.max_seats,10) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a valid seat at this table.';
  END IF;

  PERFORM id FROM public.commander_games WHERE venue_id=p_venue AND table_id IN (src_table.id,dst_table.id)
    AND status IN ('waiting','running','breaking') ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT table_id FROM public.commander_games WHERE venue_id=p_venue AND table_id IN (src_table.id,dst_table.id)
    AND status IN ('waiting','running','breaking') GROUP BY table_id HAVING count(*)>1) THEN
    RAISE EXCEPTION USING errcode='P0409',message='More than one active game uses this table. Review the table first.';
  END IF;
  SELECT * INTO src_game FROM public.commander_games WHERE venue_id=p_venue AND table_id=src_table.id AND status IN ('waiting','running','breaking');
  SELECT * INTO dst_game FROM public.commander_games WHERE venue_id=p_venue AND table_id=dst_table.id AND status IN ('waiting','running','breaking');
  IF dst_game.id IS NOT NULL AND dst_seat>coalesce(dst_game.max_players,10) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a valid seat in this game.';
  END IF;
  PERFORM id FROM public.commander_seats WHERE (game_id=src_game.id AND seat_number=src_seat)
    OR (game_id=dst_game.id AND seat_number=dst_seat) ORDER BY game_id,seat_number FOR UPDATE;
  SELECT * INTO source_game_seat FROM public.commander_seats WHERE game_id=src_game.id AND seat_number=src_seat AND status IN ('occupied','away');

  -- Same table -> physical seat -> session ordering as cash count edits.
  PERFORM seat_number FROM public.commander_table_seats WHERE venue_id=p_venue
    AND ((table_number=src_num AND seat_number=src_seat) OR (table_number=dst_num AND seat_number=dst_seat))
    ORDER BY table_number,seat_number FOR UPDATE;
  SELECT * INTO source_seat FROM public.commander_table_seats WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat;
  IF source_seat.status IS DISTINCT FROM 'occupied' THEN
    RAISE EXCEPTION USING errcode='P0404',message='No player is seated at this seat.';
  END IF;
  IF coalesce(expected_identity,snapshot_identity) IS NULL
    OR source_seat.occupancy_id IS DISTINCT FROM coalesce(expected_identity,snapshot_identity)
    OR (expected_identity IS NOT NULL AND snapshot_identity IS NOT NULL AND expected_identity IS DISTINCT FROM snapshot_identity) THEN
    RAISE EXCEPTION USING errcode='P0409',message='The selected player changed. Refresh before moving.';
  END IF;
  IF p_move ? 'expected_chip_count' AND source_seat.current_chips IS DISTINCT FROM (p_move->>'expected_chip_count')::integer THEN
    RAISE EXCEPTION USING errcode='P0409',message='The chip count changed. Refresh before moving.';
  END IF;
  IF source_game_seat.id IS NOT NULL AND lower(trim(source_game_seat.player_name)) IS DISTINCT FROM lower(trim(source_seat.player_name)) THEN
    RAISE EXCEPTION USING errcode='P0409',message='The game seat and physical seat identify different players.';
  END IF;

  PERFORM id FROM public.commander_table_sessions WHERE venue_id=p_venue AND status IN ('active','paused','meal_break')
    AND ((table_number=src_num AND seat_number=src_seat) OR (table_number=dst_num AND seat_number=dst_seat)) ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT FROM public.commander_table_sessions WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat AND status IN ('active','paused','meal_break')) THEN
    RAISE EXCEPTION USING errcode='P0409',message='This player now has a timed session. Refresh before moving.';
  END IF;
  SELECT * INTO target_seat FROM public.commander_table_seats WHERE venue_id=p_venue AND table_number=dst_num AND seat_number=dst_seat;
  IF (target_seat.status IS NOT NULL AND target_seat.status<>'empty')
    OR EXISTS(SELECT FROM public.commander_seats WHERE game_id=dst_game.id AND seat_number=dst_seat AND status<>'empty')
    OR EXISTS(SELECT FROM public.commander_table_sessions WHERE venue_id=p_venue AND table_number=dst_num AND seat_number=dst_seat AND status IN ('active','paused','meal_break')) THEN
    RAISE EXCEPTION USING errcode='P0400',message='The target seat is occupied. Choose an open seat.';
  END IF;
  IF dst_game.id IS NULL AND coalesce(source_game_seat.buyin_amount,0)>0 THEN
    RAISE EXCEPTION USING errcode='P0409',message='This player has a recorded buy-in. Choose a destination with an active cash game.';
  END IF;

  -- A seat change at one table keeps the player's time; a move to another table follows the room's feeder order.
  seat_time := CASE WHEN src_num=dst_num THEN coalesce(source_game_seat.seated_at,source_seat.seated_at,stamp)
    ELSE public.commander_seat_time_after_move(p_venue,src_game.id,dst_game.id,coalesce(source_game_seat.seated_at,source_seat.seated_at),stamp) END;
  IF dst_game.id IS NOT NULL THEN
    INSERT INTO public.commander_seats(game_id,seat_number,status,player_id,player_name,buyin_amount,session_id,seated_at,away_since)
      VALUES(dst_game.id,dst_seat,coalesce(source_game_seat.status,CASE WHEN source_seat.away_status IS NOT NULL THEN 'away' ELSE 'occupied' END),
        source_game_seat.player_id,source_seat.player_name,source_game_seat.buyin_amount,NULL,seat_time,source_game_seat.away_since)
      ON CONFLICT(game_id,seat_number) DO UPDATE SET status=excluded.status,player_id=excluded.player_id,player_name=excluded.player_name,
        buyin_amount=excluded.buyin_amount,session_id=NULL,seated_at=excluded.seated_at,away_since=excluded.away_since WHERE commander_seats.status='empty';
    IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='The target game seat changed. Review the move.'; END IF;
  END IF;
  INSERT INTO public.commander_table_seats(venue_id,table_number,seat_number,status,member_id,player_name,seated_at,away_status,away_since,missed_blinds,occupancy_id,current_chips,last_chip_count_at)
    VALUES(p_venue,dst_num,dst_seat,'occupied',source_seat.member_id,source_seat.player_name,seat_time,source_seat.away_status,source_seat.away_since,source_seat.missed_blinds,
      source_seat.occupancy_id,source_seat.current_chips,source_seat.last_chip_count_at)
    ON CONFLICT(venue_id,table_number,seat_number) DO UPDATE SET status='occupied',member_id=excluded.member_id,player_name=excluded.player_name,
      seated_at=excluded.seated_at,away_status=excluded.away_status,away_since=excluded.away_since,missed_blinds=excluded.missed_blinds,
      occupancy_id=excluded.occupancy_id,current_chips=excluded.current_chips,last_chip_count_at=excluded.last_chip_count_at WHERE commander_table_seats.status='empty';
  IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='The target physical seat changed. Review the move.'; END IF;

  UPDATE public.commander_table_seats SET status='empty',member_id=NULL,player_name=NULL,seated_at=NULL,away_status=NULL,away_since=NULL,missed_blinds=0
    WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat AND occupancy_id=source_seat.occupancy_id;
  UPDATE public.commander_seats SET status='empty',player_id=NULL,player_name=NULL,buyin_amount=NULL,session_id=NULL,seated_at=NULL,away_since=NULL
    WHERE id=source_game_seat.id;
  FOR affected IN SELECT id,table_id FROM public.commander_games WHERE id IN (src_game.id,dst_game.id) LOOP
    SELECT count(*) INTO occupied_count FROM (
      SELECT s.seat_number FROM public.commander_seats s WHERE s.game_id=affected.id AND s.status IN ('occupied','away')
      UNION SELECT s.seat_number FROM public.commander_table_seats s JOIN public.commander_tables t USING(venue_id,table_number)
        WHERE t.id=affected.table_id AND s.status IN ('occupied','away')
      UNION SELECT s.seat_number FROM public.commander_table_sessions s JOIN public.commander_tables t USING(venue_id,table_number)
        WHERE t.id=affected.table_id AND s.status IN ('active','paused','meal_break')
    ) occupied WHERE seat_number IS NOT NULL;
    UPDATE public.commander_games SET current_players=occupied_count WHERE id=affected.id;
  END LOOP;
  answer := jsonb_build_object('action','move','player_name',source_seat.player_name,'from_table',src_num,'from_seat',src_seat,
    'to_table',dst_num,'to_seat',dst_seat,'session_id',NULL,'occupancy_id',source_seat.occupancy_id,'current_chips',source_seat.current_chips);
  INSERT INTO public.commander_activity_log(venue_id,event_type,message,metadata,actor_id)
    VALUES(p_venue,'seat_move',format('%s moved from Table %s Seat %s to Table %s Seat %s',source_seat.player_name,src_num,src_seat,dst_num,dst_seat),answer,actor_id);
  UPDATE public.commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_key;
  RETURN answer;
END;
$function$;

CREATE OR REPLACE FUNCTION public.commander_seat_waitlist_atomic(p_venue bigint, p_entry uuid, p_game uuid, p_table uuid, p_seat integer, p_buyin numeric, p_move_table integer, p_move_seat integer, p_seen_status text, p_seen_called_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  w public.commander_waitlist%ROWTYPE;
  g public.commander_games%ROWTYPE;
  t public.commander_tables%ROWTYPE;
  old_seat public.commander_table_seats%ROWTYPE;
  stamp timestamptz;
  occupied integer;
  name_key text;
  old_game uuid; old_time timestamptz; seat_time timestamptz;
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
    -- The game seat the player leaves, read before it is released: its time may go with them.
    SELECT s.game_id,s.seated_at INTO old_game,old_time FROM public.commander_seats s
      JOIN public.commander_games cg ON cg.id=s.game_id JOIN public.commander_tables ct ON ct.id=cg.table_id
      WHERE ct.venue_id=p_venue AND ct.table_number=p_move_table AND cg.venue_id=p_venue AND cg.status IN ('running','breaking','waiting')
        AND s.seat_number=p_move_seat AND s.status IN ('occupied','away') ORDER BY cg.id LIMIT 1;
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

  -- A player who was not seated starts now; one moved from another seat follows the room's feeder order.
  seat_time := public.commander_seat_time_after_move(p_venue::integer,old_game,p_game,old_time,stamp);
  INSERT INTO public.commander_seats(game_id,seat_number,status,player_name,player_id,buyin_amount,seated_at)
  VALUES (p_game,p_seat,'occupied',coalesce(w.player_name,'Player'),w.player_id,p_buyin,seat_time)
  ON CONFLICT (game_id,seat_number) DO UPDATE SET status='occupied',player_name=excluded.player_name,player_id=excluded.player_id,
      buyin_amount=excluded.buyin_amount,seated_at=excluded.seated_at
  WHERE commander_seats.status='empty';
  IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_TAKEN'; END IF;
  IF t.id IS NOT NULL THEN
    INSERT INTO public.commander_table_seats(venue_id,table_number,seat_number,status,player_name,member_id,seated_at)
    VALUES (p_venue,t.table_number,p_seat,'occupied',coalesce(w.player_name,'Player'),NULL,seat_time)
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
END $function$;

CREATE OR REPLACE FUNCTION public.commander_floor_break(p_venue integer, p_key uuid, p_plan jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  dry boolean := coalesce((p_plan->>'dry_run')::boolean,false);
  src commander_games%rowtype;
  original_table uuid;
  tbl commander_tables%rowtype;
  destination record;
  seat record;
  gs jsonb; ps jsonb; sess jsonb; person jsonb; pool jsonb; item jsonb;
  inventory jsonb := '[]'; pools jsonb := '[]'; moves jsonb := '[]'; overflow jsonb := '[]';
  blocked jsonb := '[]'; plan_hash text; answer jsonb; tick timestamptz := clock_timestamp();
  names text[]; pname text; game_ids uuid[]; table_ids uuid[]; table_nums integer[];
  free integer[]; dest_seat integer; dest_game uuid; dest_num integer; source_seat integer;
  seat_count integer; list_count integer := 0; position_on_list integer := 0;
  active_statuses text[] := array['active','paused','meal_break']; known commander_waitlist%rowtype;
  known_id uuid; historical_phones text[]; prior_entries uuid[];
  feeder boolean := coalesce(p_plan->>'order','')='feeder'; chain uuid[] := '{}'; hop uuid;
BEGIN
  IF dry AND p_key IS NOT NULL THEN
    SELECT r.result INTO answer FROM commander_floor_operation_receipts r JOIN commander_games g ON g.id=(p_plan->>'game_id')::uuid
      AND g.venue_id=r.venue_id AND g.status='closed' WHERE r.venue_id=p_venue AND r.request_id=p_key AND r.operation='break'
      AND r.intent->>'game_id'=p_plan->>'game_id';
    IF answer IS NOT NULL THEN RETURN answer; END IF;
  END IF;
  IF NOT dry THEN
    IF p_key IS NULL OR nullif(p_plan->>'expected','') IS NULL THEN
      RAISE EXCEPTION USING errcode='P0400',message='Review the table break before confirming.';
    END IF;
    answer := commander_floor_begin(p_venue,p_key,'break',p_plan);
    IF answer IS NOT NULL THEN RETURN answer; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('commander-waitlist-seat/' || p_venue::text,0));
  END IF;
  SELECT * INTO src FROM commander_games WHERE id=(p_plan->>'game_id')::uuid AND venue_id=p_venue;
  IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0404',message='Game not found in this room.'; END IF;
  original_table:=src.table_id;
  SELECT array_agg(g.id ORDER BY g.id),array_agg(DISTINCT g.table_id) INTO game_ids,table_ids FROM commander_games g
    WHERE g.venue_id=p_venue AND (g.id=src.id OR (g.status IN ('waiting','running') AND g.table_id IS NOT NULL
      AND lower(trim(g.game_type))=lower(trim(src.game_type))
      AND regexp_replace(g.stakes,'[$[:space:]]','','g')=regexp_replace(src.stakes,'[$[:space:]]','','g')));
  IF NOT dry THEN
    PERFORM id FROM commander_tables WHERE venue_id=p_venue AND id=ANY(table_ids) ORDER BY id FOR UPDATE;
    PERFORM id FROM commander_games WHERE venue_id=p_venue AND id=ANY(game_ids) ORDER BY id FOR UPDATE;
    SELECT array_agg(table_number) INTO table_nums FROM commander_tables WHERE venue_id=p_venue AND id=ANY(table_ids);
    PERFORM id FROM commander_seats WHERE game_id=ANY(game_ids) ORDER BY game_id,seat_number FOR UPDATE;
    PERFORM seat_number FROM commander_table_seats WHERE venue_id=p_venue AND table_number=ANY(table_nums) ORDER BY table_number,seat_number FOR UPDATE;
    PERFORM id FROM commander_table_sessions WHERE venue_id=p_venue AND table_number=ANY(table_nums) AND status=ANY(active_statuses) ORDER BY id FOR UPDATE;
    SELECT * INTO src FROM commander_games WHERE id=src.id AND venue_id=p_venue;
  END IF;
  SELECT * INTO tbl FROM commander_tables WHERE id=src.table_id AND venue_id=p_venue;
  IF src.table_id IS DISTINCT FROM original_table OR src.status NOT IN ('waiting','running','breaking') OR tbl.id IS NULL OR tbl.tournament_id IS NOT NULL
    OR tbl.mode='tournament' OR tbl.table_purpose='tournament' OR tbl.status IN ('maintenance','reserved','closed')
    OR (tbl.current_game_id IS NOT NULL AND tbl.current_game_id<>src.id)
    OR EXISTS(SELECT FROM commander_games WHERE table_id=tbl.id AND venue_id=p_venue AND id<>src.id AND status<>'closed') THEN
    RAISE EXCEPTION USING errcode='P0409',message='The source table changed. Refresh before breaking it.';
  END IF;
  -- A feeder broken into its main game: seats are offered up the chain only, the table it feeds first.
  IF feeder THEN
    hop:=CASE WHEN src.is_must_move IS TRUE THEN src.parent_game_id END;
    WHILE hop IS NOT NULL AND NOT hop=ANY(chain) AND cardinality(chain)<20 LOOP
      chain:=chain||hop;
      SELECT CASE WHEN g.is_must_move IS TRUE THEN g.parent_game_id END INTO hop FROM commander_games g
        WHERE g.id=hop AND g.venue_id=p_venue AND g.status IN ('waiting','running');
      IF NOT FOUND THEN chain:=chain[1:cardinality(chain)-1]; hop:=NULL; END IF;
    END LOOP;
    IF cardinality(chain)=0 OR NOT chain[1]=ANY(game_ids) THEN
      RAISE EXCEPTION USING errcode='P0409',message='The feeder chain changed. Review the tables again.';
    END IF;
  END IF;
  FOR seat IN SELECT * FROM commander_floor_break_seats(p_venue,src.id,tbl.table_number) LOOP
    gs:=seat.game_seat; ps:=seat.physical; sess:=seat.live_session;
    IF seat.seat_no IS NULL OR seat.session_count>1 OR (gs IS NOT NULL AND coalesce(gs->>'status','') NOT IN ('occupied','away'))
      OR (ps IS NOT NULL AND coalesce(ps->>'status','') NOT IN ('occupied','away'))
      OR (gs->>'session_id' IS NOT NULL AND gs->>'session_id' IS DISTINCT FROM sess->>'id')
      OR (ps->>'member_id' IS NOT NULL AND sess->>'member_id' IS NOT NULL AND ps->>'member_id'<>sess->>'member_id') THEN
      RAISE EXCEPTION USING errcode='P0409',message=format('Review the held seat or conflicting session at Table %s seat %s.',tbl.table_number,seat.seat_no);
    END IF;
    SELECT array_agg(DISTINCT lower(trim(n))) INTO names FROM unnest(array[gs->>'player_name',ps->>'player_name',sess->>'player_name']) n WHERE nullif(trim(n),'') IS NOT NULL;
    pname:=coalesce(nullif(trim(gs->>'player_name'),''),nullif(trim(ps->>'player_name'),''),nullif(trim(sess->>'player_name'),''));
    IF pname IS NULL OR cardinality(names)>1 OR (sess IS NOT NULL AND (gs IS NOT NULL OR ps IS NOT NULL)
      AND gs->>'session_id' IS NULL AND
      (ps->>'member_id' IS NULL OR ps->>'member_id' IS DISTINCT FROM sess->>'member_id')) THEN
      RAISE EXCEPTION USING errcode='P0409',message=format('Confirm the occupant of Table %s seat %s before breaking.',tbl.table_number,seat.seat_no);
    END IF;
    inventory:=inventory||jsonb_build_array(jsonb_build_object('from_seat',seat.seat_no,'player_name',pname,'gs',gs,'ps',ps,'session',sess));
  END LOOP;
  -- Longest seated first: when seats run short, the players who sat down last are the ones listed.
  IF feeder THEN
    SELECT coalesce(jsonb_agg(value ORDER BY coalesce((value->'gs'->>'seated_at')::timestamptz,(value->'ps'->>'seated_at')::timestamptz) NULLS LAST,
      (value->>'from_seat')::integer),'[]') INTO inventory FROM jsonb_array_elements(inventory);
  END IF;
  IF coalesce(src.current_players,0)>jsonb_array_length(inventory) THEN
    RAISE EXCEPTION USING errcode='P0409',message='The source count exceeds its seat records. Review the table.';
  END IF;
  FOR destination IN SELECT t.table_number,g.id,g.current_players,least(coalesce(t.max_seats,9),coalesce(g.max_players,9),10) cap
    FROM commander_games g JOIN commander_tables t ON t.id=g.table_id AND t.venue_id=g.venue_id
    WHERE g.id=ANY(game_ids) AND g.id<>src.id AND g.status IN ('waiting','running') AND g.venue_id=p_venue
      AND (NOT feeder OR g.id=ANY(chain))
      AND t.id=ANY(table_ids) AND t.id<>tbl.id AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'
      AND coalesce(t.status,'available') NOT IN ('reserved','maintenance','closed')
      AND (t.current_game_id IS NULL OR t.current_game_id=g.id)
      AND lower(trim(g.game_type))=lower(trim(src.game_type)) AND regexp_replace(g.stakes,'[$[:space:]]','','g')=regexp_replace(src.stakes,'[$[:space:]]','','g')
      AND NOT EXISTS(SELECT FROM commander_games other WHERE other.table_id=t.id AND other.venue_id=p_venue AND other.id<>g.id AND other.status<>'closed')
    ORDER BY CASE WHEN feeder THEN array_position(chain,g.id) END,t.table_number LOOP
    WITH taken AS MATERIALIZED (SELECT * FROM commander_floor_break_seats(p_venue,destination.id,destination.table_number))
    SELECT array(SELECT n FROM generate_series(1,destination.cap) n WHERE NOT EXISTS(SELECT FROM taken WHERE seat_no=n) ORDER BY n),
      (SELECT count(*) FROM taken WHERE game_seat->>'status' IN ('occupied','away') OR physical->>'status' IN ('occupied','away') OR live_session IS NOT NULL)
      INTO free,seat_count;
    IF coalesce(destination.current_players,0)<=seat_count THEN
      pools:=pools||jsonb_build_array(jsonb_build_object('game_id',destination.id,'to_table',destination.table_number,'free',free,'count',seat_count,'rank',array_position(chain,destination.id)));
    END IF;
  END LOOP;
  FOR person IN SELECT value FROM jsonb_array_elements(inventory) LOOP
    SELECT value INTO pool FROM jsonb_array_elements(pools) WHERE jsonb_array_length(value->'free')>0
      ORDER BY CASE WHEN feeder THEN (value->>'rank')::integer END,jsonb_array_length(value->'free') DESC,(value->>'to_table')::integer LIMIT 1;
    item:=jsonb_build_object('from_seat',person->'from_seat','player_name',person->'player_name');
    IF feeder THEN item:=item||jsonb_build_object('seated_at',coalesce(person->'gs'->'seated_at',person->'ps'->'seated_at')); END IF;
    IF pool IS NULL THEN
      overflow:=overflow||jsonb_build_array(item);
      IF person->'session'<>'null'::jsonb THEN blocked:=blocked||jsonb_build_array(item); END IF;
    ELSE
      moves:=moves||jsonb_build_array(item||jsonb_build_object('to_table',pool->'to_table','to_seat',pool->'free'->0,'game_id',pool->'game_id'));
      SELECT jsonb_agg(CASE WHEN value->'game_id'=pool->'game_id' THEN jsonb_set(value,'{free}',(value->'free')-0) ELSE value END ORDER BY ord)
        INTO pools FROM jsonb_array_elements(pools) WITH ORDINALITY p(value,ord);
    END IF;
  END LOOP;
  IF jsonb_array_length(blocked)>0 THEN
    RAISE EXCEPTION USING errcode='P0409',detail='TIMED_PLAYERS_NEED_UNSEAT',message='No open seat for timed player(s) '||
      (SELECT string_agg(value->>'player_name',', ') FROM jsonb_array_elements(blocked))||'. Settle unused time on the tablet first.';
  END IF;
  -- A waitlist entry has no seat buy-in field. Keep that seat in place until its chips are reconciled.
  SELECT string_agg(format('%s (seat %s)',w->>'player_name',w->>'from_seat'),', ' ORDER BY (w->>'from_seat')::integer)
    INTO pname FROM jsonb_array_elements(overflow) w JOIN jsonb_array_elements(inventory) i
      ON w->'from_seat'=i->'from_seat' WHERE coalesce((i->'gs'->>'buyin_amount')::numeric,0)>0;
  IF pname IS NOT NULL THEN
    RAISE EXCEPTION USING errcode='P0409',message=format('%s has a recorded buy-in and no destination. Open a %s %s table with available seats, then review this break again.',pname,src.game_type,src.stakes);
  END IF;
  plan_hash:=md5(jsonb_build_array(src.id,src.stakes,src.game_type,tbl.id,tbl.table_number,inventory,moves,overflow)::text||CASE WHEN feeder THEN ':feeder:'||chain::text ELSE '' END);
  answer:=jsonb_build_object('table_number',tbl.table_number,'game_type',src.game_type,'stakes',src.stakes,'moves',moves,'waitlist',overflow,'blocked',blocked,'preview',plan_hash);
  IF feeder THEN answer:=answer||jsonb_build_object('order','feeder','target_game_id',chain[1]); END IF;
  IF dry THEN RETURN answer||'{"dry_run":true}'; END IF;
  IF p_plan->>'expected' IS DISTINCT FROM plan_hash THEN RAISE EXCEPTION USING errcode='P0409',message='The reviewed players or open seats changed. Review the break again.'; END IF;
  list_count:=jsonb_array_length(overflow);
  IF list_count>0 THEN
    UPDATE commander_waitlist SET position=position+list_count WHERE venue_id=p_venue AND status IN ('waiting','called')
      AND lower(trim(game_type))=lower(trim(src.game_type)) AND regexp_replace(stakes,'[$[:space:]]','','g')=regexp_replace(src.stakes,'[$[:space:]]','','g');
  END IF;
  FOR person IN SELECT value FROM jsonb_array_elements(inventory) LOOP
    gs:=nullif(person->'gs','null'); ps:=nullif(person->'ps','null'); sess:=nullif(person->'session','null');
    source_seat:=(person->>'from_seat')::integer; pname:=person->>'player_name';
    SELECT value INTO item FROM jsonb_array_elements(moves) WHERE (value->>'from_seat')::integer=source_seat;
    IF item IS NOT NULL THEN
      dest_game:=(item->>'game_id')::uuid; dest_seat:=(item->>'to_seat')::integer; dest_num:=(item->>'to_table')::integer;
      IF EXISTS(SELECT FROM commander_table_sessions WHERE venue_id=p_venue AND table_number=dest_num AND seat_number=dest_seat AND status=ANY(active_statuses)) THEN
        RAISE EXCEPTION USING errcode='P0409',message='A destination has a live session. Review the break again.';
      END IF;
      INSERT INTO commander_seats(game_id,seat_number,status,player_id,player_name,session_id,buyin_amount,seated_at,away_since)
        VALUES(dest_game,dest_seat,coalesce(gs->>'status',CASE WHEN sess->>'status' IN ('paused','meal_break') OR ps->>'away_status' IS NOT NULL OR ps->>'status'='away' THEN 'away' ELSE 'occupied' END),
          (gs->>'player_id')::uuid,pname,(sess->>'id')::uuid,(gs->>'buyin_amount')::numeric,
          coalesce((gs->>'seated_at')::timestamptz,(ps->>'seated_at')::timestamptz,tick),(gs->>'away_since')::timestamptz)
        ON CONFLICT(game_id,seat_number) DO UPDATE SET status=excluded.status,player_id=excluded.player_id,player_name=excluded.player_name,
          session_id=excluded.session_id,buyin_amount=excluded.buyin_amount,seated_at=excluded.seated_at,away_since=excluded.away_since WHERE commander_seats.status='empty';
      IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='A target game seat changed.'; END IF;
      INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,member_id,seated_at,away_status,away_since,missed_blinds,occupancy_id,current_chips,last_chip_count_at)
        VALUES(p_venue,dest_num,dest_seat,coalesce(ps->>'status','occupied'),pname,coalesce(ps->>'member_id',sess->>'member_id')::uuid,
          coalesce((ps->>'seated_at')::timestamptz,(gs->>'seated_at')::timestamptz,tick),ps->>'away_status',(ps->>'away_since')::timestamptz,coalesce((ps->>'missed_blinds')::integer,0),coalesce((ps->>'occupancy_id')::uuid,gen_random_uuid()),
          (CASE WHEN sess IS NOT NULL THEN sess->>'current_chips' ELSE ps->>'current_chips' END)::integer,
          (CASE WHEN sess IS NOT NULL THEN sess->>'last_chip_count_at' ELSE ps->>'last_chip_count_at' END)::timestamptz)
        ON CONFLICT(venue_id,table_number,seat_number) DO UPDATE SET status=excluded.status,player_name=excluded.player_name,member_id=excluded.member_id,
          seated_at=excluded.seated_at,away_status=excluded.away_status,away_since=excluded.away_since,missed_blinds=excluded.missed_blinds,
          occupancy_id=excluded.occupancy_id,current_chips=excluded.current_chips,last_chip_count_at=excluded.last_chip_count_at WHERE commander_table_seats.status='empty';
      IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='A target physical seat changed.'; END IF;
      IF sess IS NOT NULL THEN
        UPDATE commander_table_sessions SET table_number=dest_num,seat_number=dest_seat,updated_at=tick
          WHERE id=(sess->>'id')::uuid AND venue_id=p_venue AND table_number=tbl.table_number AND seat_number=source_seat AND status=ANY(active_statuses);
        IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='The timed player changed. Review the break again.'; END IF;
      END IF;
    ELSE
      -- No session is ever signed out or converted to a waiting player here.
      IF sess IS NOT NULL THEN RAISE EXCEPTION USING errcode='P0409',message='Settle unused time on the tablet first.'; END IF;
      position_on_list:=position_on_list+1;
      known_id:=(gs->>'player_id')::uuid;
      -- Only recover contact details from the same confirmed account in this venue.
      SELECT array_agg(DISTINCT w.player_phone) FILTER (WHERE w.player_phone IS NOT NULL) INTO historical_phones
        FROM commander_waitlist w WHERE known_id IS NOT NULL AND w.player_id=known_id AND w.venue_id=p_venue
        AND w.status='seated' AND w.seated_at>=tick-interval '24 hours';
      IF cardinality(historical_phones) IS DISTINCT FROM 1 THEN historical_phones:=NULL; END IF;
      SELECT array_agg(w.id) INTO prior_entries FROM commander_waitlist w WHERE w.venue_id=p_venue AND w.status IN ('waiting','called')
        AND lower(trim(w.game_type))=lower(trim(src.game_type)) AND regexp_replace(w.stakes,'[$[:space:]]','','g')=regexp_replace(src.stakes,'[$[:space:]]','','g')
        AND ((known_id IS NOT NULL AND w.player_id=known_id) OR (known_id IS NULL AND lower(trim(w.player_name))=lower(trim(pname))));
      IF cardinality(prior_entries)>0 THEN
        SELECT * INTO known FROM commander_waitlist WHERE id=prior_entries[1] FOR UPDATE;
        IF cardinality(prior_entries)<>1 OR known_id IS NULL OR known.status<>'waiting' THEN
          RAISE EXCEPTION USING errcode='P0409',message=format('Review the existing waitlist entry for %s before breaking.',pname);
        END IF;
        UPDATE commander_waitlist SET position=position_on_list,game_id=(pools->0->>'game_id')::uuid WHERE id=known.id;
      ELSE
        INSERT INTO commander_waitlist(venue_id,game_id,game_type,stakes,player_name,player_id,player_phone,position,signup_method,status,notes)
          VALUES(p_venue,(pools->0->>'game_id')::uuid,src.game_type,src.stakes,pname,known_id,historical_phones[1],position_on_list,'staff','waiting',
            format('[Table Break] From Table %s Seat %s',tbl.table_number,source_seat));
      END IF;
    END IF;
    UPDATE commander_seats SET status='empty',player_name=NULL,player_id=NULL,session_id=NULL,buyin_amount=NULL,seated_at=NULL,away_since=NULL
      WHERE game_id=src.id AND seat_number=source_seat;
    UPDATE commander_table_seats SET status='empty',member_id=NULL,player_name=NULL,seated_at=NULL,away_status=NULL,away_since=NULL,missed_blinds=0
      WHERE venue_id=p_venue AND table_number=tbl.table_number AND seat_number=source_seat;
  END LOOP;
  FOR destination IN SELECT DISTINCT (value->>'game_id')::uuid id,(value->>'to_table')::integer table_number FROM jsonb_array_elements(moves) LOOP
    SELECT count(*) INTO seat_count FROM commander_floor_break_seats(p_venue,destination.id,destination.table_number)
      WHERE game_seat->>'status' IN ('occupied','away') OR physical->>'status' IN ('occupied','away') OR live_session IS NOT NULL;
    UPDATE commander_games SET current_players=seat_count,status='running',started_at=coalesce(started_at,tick) WHERE id=destination.id AND venue_id=p_venue;
  END LOOP;
  -- The tables that fed the broken feeder now feed the table it fed.
  IF feeder THEN
    UPDATE commander_games SET parent_game_id=src.parent_game_id WHERE venue_id=p_venue AND parent_game_id=src.id AND id<>src.id AND status IN ('waiting','running','breaking');
  END IF;
  PERFORM commander_floor_close_cash(p_venue,src.id,'{}');
  answer:=answer||jsonb_build_object('closed',true,'game_id',src.id,'moved',jsonb_array_length(moves),'listed',list_count);
  UPDATE commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_key;
  RETURN answer;
END $function$;

revoke all on function public.commander_seat_time_after_move(integer,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.commander_seat_time_after_move(integer,uuid,uuid,timestamptz,timestamptz) to service_role;
revoke all on function public.commander_floor_move(integer,uuid,jsonb),public.commander_floor_table_change_seat(integer,uuid,jsonb),
  public.commander_tablet_move_untimed_seat(integer,uuid,jsonb),public.commander_floor_break(integer,uuid,jsonb),
  public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamptz) from public,anon,authenticated;
grant execute on function public.commander_floor_move(integer,uuid,jsonb),public.commander_floor_table_change_seat(integer,uuid,jsonb),
  public.commander_tablet_move_untimed_seat(integer,uuid,jsonb),public.commander_floor_break(integer,uuid,jsonb),
  public.commander_seat_waitlist_atomic(bigint,uuid,uuid,uuid,integer,numeric,integer,integer,text,timestamptz) to service_role;
commit;
