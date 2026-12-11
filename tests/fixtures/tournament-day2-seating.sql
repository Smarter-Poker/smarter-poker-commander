-- The old stack fixture verifies the original service role contract.
ALTER TABLE public.commander_tournaments
  ADD COLUMN is_multi_day boolean,
  ADD COLUMN parent_tournament_id uuid;
ALTER TABLE public.commander_tournament_entries
  ADD COLUMN player_id uuid,
  ADD COLUMN player_name text,
  ADD COLUMN player_phone text,
  ADD COLUMN registration_method text;
CREATE UNIQUE INDEX uq_commander_entries_live_seat
  ON public.commander_tournament_entries (tournament_id, table_number, seat_number)
  WHERE status IN ('registered', 'seated', 'active');
CREATE TABLE public.commander_tables(
  id uuid PRIMARY KEY, venue_id integer, table_number integer, max_seats integer,
  status text, mode text, table_purpose text, tournament_id uuid,
  game_type text, stakes text, current_game_id uuid, assigned_at timestamptz, assigned_by uuid,
  UNIQUE (venue_id, table_number)
);
CREATE TABLE public.commander_games(id uuid PRIMARY KEY, table_id uuid, venue_id integer, status text,
  closed_at timestamptz, current_players integer);
CREATE TABLE public.commander_seats(game_id uuid, status text, player_id uuid, player_name text,
  buyin_amount numeric, seated_at timestamptz);
CREATE TABLE public.commander_table_sessions(venue_id integer, table_number integer, status text, ended_at timestamptz);
CREATE TABLE public.commander_table_seats(venue_id integer, table_number integer, status text,
  player_name text, member_id uuid, seated_at timestamptz);
\ir ../../supabase/migrations/20261211023500_commander_commit_day2_seating.sql

INSERT INTO public.commander_tournaments(id, venue_id, status, is_multi_day, parent_tournament_id)
VALUES ('00000000-0000-4000-8000-000000000002', 118, 'registration', true, NULL),
       ('00000000-0000-4000-8000-000000000003', 118, 'completed', true, '00000000-0000-4000-8000-000000000001');
INSERT INTO public.commander_tables(id, venue_id, table_number, max_seats, status, mode, tournament_id)
VALUES ('00000000-0000-4000-8000-000000000081', 118, 5, 9, 'available', 'inactive', NULL),
       ('00000000-0000-4000-8000-000000000082', 118, 6, 9, 'in_use', 'cash', NULL),
       ('00000000-0000-4000-8000-000000000083', 118, 4, 9, 'in_use', 'tournament', '00000000-0000-4000-8000-000000000001'),
       ('00000000-0000-4000-8000-000000000084', 118, 7, 9, 'available', 'inactive', NULL);
CREATE FUNCTION public.test_day2_entry(n integer, tbl integer, chair integer)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', '00000000-0000-4000-8000-' || lpad(n::text,12,'0'),
    'table_number', tbl, 'seat_number', chair, 'player_name', 'Fixture', 'current_chips', 15000,
    'metadata', '{}'::jsonb)
$$;

DO $$
DECLARE
  target uuid := '00000000-0000-4000-8000-000000000001';
  flight uuid := '00000000-0000-4000-8000-000000000003';
  adjustment jsonb := '[{"id":"00000000-0000-4000-8000-000000000010","chips":21000,"previous_chips":20000,"previous_metadata":{"bags":2},"metadata":{"bags":3}}]';
  saved jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)','EXECUTE');
  ASSERT has_function_privilege('service_role','public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)','EXECUTE');

  -- Table 5 sorts before blocked table 6. The first claim must roll back.
  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],'[]',
      jsonb_build_array(public.test_day2_entry(41,5,1),public.test_day2_entry(42,6,1)),adjustment,NULL);
    RAISE EXCEPTION 'claimed a busy cash table';
  EXCEPTION WHEN serialization_failure THEN
    ASSERT SQLERRM = 'TABLE_CHANGED';
  END;
  ASSERT (SELECT tournament_id IS NULL FROM public.commander_tables WHERE table_number=5);
  ASSERT (SELECT current_chips=20000 FROM public.commander_tournament_entries WHERE id=(adjustment->0->>'id')::uuid);

  -- The occupied-seat index fails *after* a free table claim and a stack CAS.
  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],'[]',
      jsonb_build_array(public.test_day2_entry(41,5,1),public.test_day2_entry(42,4,8)),adjustment,NULL);
    RAISE EXCEPTION 'wrote an occupied chair';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ASSERT (SELECT tournament_id IS NULL FROM public.commander_tables WHERE table_number=5);
  ASSERT (SELECT current_chips=20000 AND metadata='{"bags":2}' FROM public.commander_tournament_entries
    WHERE id=(adjustment->0->>'id')::uuid);

  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'scheduled',ARRAY[flight],'[]',
      jsonb_build_array(public.test_day2_entry(41,5,1)), adjustment, NULL);
    RAISE EXCEPTION 'accepted a stale event status';
  EXCEPTION WHEN serialization_failure THEN
    ASSERT SQLERRM = 'DAY2_CHANGED';
  END;

  INSERT INTO public.commander_tournament_entries(id,tournament_id,status,current_chips,metadata)
  VALUES ('00000000-0000-4000-8000-000000000091',flight,'bagged',20000,'{}');
  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],'[]',
      jsonb_build_array(public.test_day2_entry(41,5,1)), adjustment, NULL);
    RAISE EXCEPTION 'accepted a source bag omitted from the plan';
  EXCEPTION WHEN serialization_failure THEN
    ASSERT SQLERRM = 'FLIGHT_CHANGED';
  END;
  ASSERT (SELECT tournament_id IS NULL FROM public.commander_tables WHERE table_number=5);

  -- Even a correctly reread source roster cannot take a physical table that
  -- still holds an active source chair.
  UPDATE public.commander_tournaments SET status='running' WHERE id=flight;
  UPDATE public.commander_tables SET tournament_id=flight, mode='tournament', status='in_use' WHERE table_number=5;
  UPDATE public.commander_tournament_entries SET status='active', table_number=5, seat_number=1 WHERE tournament_id=flight;
  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],
      jsonb_build_array(jsonb_build_object('id','00000000-0000-4000-8000-000000000091',
        'tournament_id',flight,'status','active','current_chips',20000,'member_id',NULL,
        'player_id',NULL,'player_name',NULL,'player_phone',NULL)),
      jsonb_build_array(public.test_day2_entry(41,5,1)), adjustment, NULL);
    RAISE EXCEPTION 'transferred an occupied source table';
  EXCEPTION WHEN serialization_failure THEN
    ASSERT SQLERRM = 'TABLE_CHANGED';
  END;
  ASSERT (SELECT tournament_id=flight FROM public.commander_tables WHERE table_number=5);
  UPDATE public.commander_tournaments SET status='completed' WHERE id=flight;
  UPDATE public.commander_tables SET tournament_id=NULL, mode='inactive', status='available' WHERE table_number=5;
  DELETE FROM public.commander_tournament_entries WHERE tournament_id = flight;

  saved := public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],'[]',
    jsonb_build_array(public.test_day2_entry(41,5,1)), adjustment, NULL);
  ASSERT saved->'claimed' = '[5]';
  ASSERT saved->>'updated_stacks' = '1';
  ASSERT saved->'entries'->0->>'id'=public.test_day2_entry(41,5,1)->>'id';
  ASSERT (SELECT tournament_id = target FROM public.commander_tables WHERE table_number=5);
  ASSERT (SELECT current_chips=21000 AND table_number=4 AND seat_number=8 FROM public.commander_tournament_entries
    WHERE id=(adjustment->0->>'id')::uuid);
  BEGIN
    PERFORM public.commander_commit_day2_seating(target,118,'registration',ARRAY[flight],'[]',
      jsonb_build_array(public.test_day2_entry(41,5,1)), adjustment, NULL);
    RAISE EXCEPTION 'replayed the receipt';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  ASSERT (SELECT count(*) = 3 FROM public.commander_tournament_entries WHERE tournament_id=target);
END
$$;

-- A stale cash close may now name a physical table controlled by Day 2.
DO $$
DECLARE
  tournament_table uuid := '00000000-0000-4000-8000-000000000081';
  cash_table uuid := '00000000-0000-4000-8000-000000000082';
  old_game uuid := '00000000-0000-4000-8000-000000000086';
  cash_game uuid := '00000000-0000-4000-8000-000000000087';
BEGIN
  ASSERT NOT has_function_privilege('authenticated','public.commander_clear_owned_cash_table(integer,uuid,uuid,timestamptz)','EXECUTE');
  ASSERT has_function_privilege('service_role','public.commander_clear_owned_cash_table(integer,uuid,uuid,timestamptz)','EXECUTE');
  INSERT INTO public.commander_games(id,table_id,venue_id,status,current_players)
    VALUES(old_game,tournament_table,118,'closed',0),(cash_game,cash_table,118,'closed',0);
  UPDATE public.commander_tables SET current_game_id=cash_game WHERE id=cash_table;
  INSERT INTO public.commander_table_sessions VALUES(118,5,'active',NULL),(118,6,'active',NULL);
  INSERT INTO public.commander_table_seats VALUES(118,5,'occupied','Day 2',NULL,NULL),(118,6,'occupied','Cash',NULL,NULL);
  ASSERT NOT public.commander_clear_owned_cash_table(118,tournament_table,old_game,now());
  ASSERT (SELECT status='occupied' AND player_name='Day 2' FROM public.commander_table_seats WHERE table_number=5);
  ASSERT (SELECT status='active' FROM public.commander_table_sessions WHERE table_number=5);
  ASSERT public.commander_clear_owned_cash_table(118,cash_table,cash_game,now());
  ASSERT (SELECT status='empty' FROM public.commander_table_seats WHERE table_number=6);
  ASSERT (SELECT status='ended' FROM public.commander_table_sessions WHERE table_number=6);
  ASSERT (SELECT status='closed' FROM public.commander_games WHERE id=cash_game);
  ASSERT (SELECT status='available' AND current_game_id IS NULL FROM public.commander_tables WHERE id=cash_table);
END
$$;
