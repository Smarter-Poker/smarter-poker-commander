-- @live-proof: (to_regclass('public.commander_floor_operation_receipts') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.commander_floor_operation_receipts')) AND (SELECT count(*)=5 AND bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.oid IN (to_regprocedure('public.commander_floor_begin(integer,uuid,text,jsonb)'),to_regprocedure('public.commander_floor_open(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_push(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_move(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_allocate(integer,uuid,jsonb)'))) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.commander_games'::regclass AND tgname='commander_validate_floor_game_type' AND tgfoid=to_regprocedure('public.commander_validate_floor_game_type()') AND tgenabled='O') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_games'::regclass AND conname='commander_games_game_type_check'))
BEGIN;
SET LOCAL lock_timeout = '2s';

-- Floor operations return the original result after an uncertain response.
-- All writes and the receipt commit together under the calling service role.
create table if not exists public.commander_floor_operation_receipts (
  venue_id integer not null,
  request_id uuid not null,
  operation text not null,
  intent jsonb not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (venue_id, request_id)
);
alter table public.commander_floor_operation_receipts enable row level security;
revoke all on public.commander_floor_operation_receipts from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_floor_operation_receipts to service_role;

create or replace function public.commander_floor_begin(p_venue integer, p_key uuid, p_operation text, p_intent jsonb)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare receipt commander_floor_operation_receipts%rowtype;
begin
  insert into commander_floor_operation_receipts(venue_id,request_id,operation,intent)
    values(p_venue,p_key,p_operation,p_intent) on conflict do nothing;
  select * into strict receipt from commander_floor_operation_receipts
    where venue_id=p_venue and request_id=p_key for update;
  if receipt.operation <> p_operation or receipt.intent <> p_intent then
    raise exception using errcode='P0409',message='Request changed. Review the operation again.';
  end if;
  return receipt.result;
end $$;

-- A venue's catalog code (for example NLH12) is what the register, waitlist,
-- and game desk store. The old eight-value CHECK rejected every custom catalog.
create or replace function public.commander_validate_floor_game_type()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' and new.game_type is not distinct from old.game_type and new.venue_id is not distinct from old.venue_id then
    return new;
  end if;
  if lower(new.game_type) = any(array['nlh','nlhe','plo','plo4','plo5','plo6','plo8','omaha','omaha8','o8','omaha_hi_lo','bigo','big_o',
    'limit','lhe','stud','stud8','razz','horse','mixed','sd','short_deck','draw','2-7','badugi','pineapple','other'])
    or exists(select from commander_game_types where venue_id=new.venue_id and is_active is not false and lower(short_code)=lower(new.game_type)) then
    return new;
  end if;
  raise exception using errcode='23514',constraint='commander_games_game_type_check',message='Choose a game from this room’s catalog.';
end $$;
revoke all on function public.commander_validate_floor_game_type() from public, anon, authenticated;
create trigger commander_validate_floor_game_type before insert or update of game_type,venue_id on public.commander_games
  for each row execute function public.commander_validate_floor_game_type();
alter table public.commander_games drop constraint if exists commander_games_game_type_check;

create or replace function public.commander_floor_open(p_venue integer,p_key uuid,p_game jsonb)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  g commander_games%rowtype := jsonb_populate_record(null::commander_games,p_game);
  t commander_tables%rowtype;
  parent commander_games%rowtype;
  answer jsonb;
  called jsonb;
  interest boolean := coalesce((p_game->>'launch_interest')::boolean,false);
begin
  answer := commander_floor_begin(p_venue,p_key,'open',p_game);
  if answer is not null then
    return case when interest then answer || '{"replayed":true}'::jsonb else answer end;
  end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  if g.table_id is not null then
    select * into t from commander_tables where id=g.table_id and venue_id=p_venue for update;
    if not found then raise exception using errcode='P0404',message='Table not found in this room.'; end if;
    g.max_players := least(g.max_players,coalesce(t.max_seats,9),10);
    if t.mode='tournament' or t.table_purpose='tournament' or t.tournament_id is not null then
      raise exception using errcode='P0409',message='This table is assigned to a tournament.',detail='TABLE_TOURNAMENT_CONFLICT';
    end if;
    if coalesce(t.status,'available') <> 'available' or t.current_game_id is not null
      or exists (select from commander_games where table_id=t.id and venue_id=p_venue and status in ('running','waiting','breaking')) then
      raise exception using errcode='P0409',message='This table is already in use. Refresh and choose another table.';
    end if;
  end if;
  if g.parent_game_id is not null then
    select * into parent from commander_games where id=g.parent_game_id and venue_id=p_venue for share;
    if not found or parent.status not in ('running','waiting') or lower(parent.game_type)<>lower(g.game_type)
        or regexp_replace(parent.stakes,'[$[:space:]]','','g')<>regexp_replace(g.stakes,'[$[:space:]]','','g') then
      raise exception using errcode='P0409',message='The feeder needs a live parent with matching game and stakes.';
    end if;
  end if;
  insert into commander_games(venue_id,table_id,game_type,stakes,max_players,min_buyin,max_buyin,
    is_must_move,parent_game_id,settings,current_players,status,started_at)
    values(p_venue,g.table_id,g.game_type,g.stakes,g.max_players,g.min_buyin,g.max_buyin,
      g.parent_game_id is not null,g.parent_game_id,coalesce(g.settings,'{}'),0,case when interest then 'running' else 'waiting' end,case when interest then now() end) returning * into g;
  update commander_tables set current_game_id=g.id,status='in_use',mode='cash',table_purpose='cash_game',
    game_type=g.game_type,stakes=g.stakes where id=g.table_id and venue_id=p_venue;
  insert into commander_seats(game_id,seat_number,status) select g.id,n,'empty' from generate_series(1,g.max_players) n;
  answer := jsonb_build_object('game',to_jsonb(g));
  if interest then
    with waiting as (
      select id,last_called_at as previous_called_at from commander_waitlist where venue_id=p_venue and status='waiting'
        and lower(game_type)=lower(g.game_type) and regexp_replace(stakes,'[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g')
        and coalesce(notes,'') !~* '\[TC:'
        and (not (p_game ? 'waitlist_ids') or id::text in (select jsonb_array_elements_text(p_game->'waitlist_ids')))
        order by created_at,id limit g.max_players for update
    ), changed as (
      update commander_waitlist w set status='called',last_called_at=clock_timestamp(),call_count=coalesce(call_count,0)+1
        from waiting where w.id=waiting.id and w.status='waiting' returning w.id,w.player_name,w.player_phone is not null as has_phone,w.call_count,w.last_called_at,waiting.previous_called_at
    ) select coalesce(jsonb_agg(to_jsonb(changed)),'[]') into called from changed;
    answer := answer || jsonb_build_object('table_number',t.table_number,'called_count',jsonb_array_length(called),'called_players',called);
  end if;
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

create or replace function public.commander_floor_push(p_venue integer,p_key uuid,p_plan jsonb)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare
  answer jsonb;
  slot jsonb;
  tbl commander_tables%rowtype;
  rotation commander_dealer_rotations%rowtype;
  incoming commander_dealers%rowtype;
  next_dealer commander_dealers%rowtype;
  leaving commander_dealers%rowtype;
  opened jsonb;
  moves jsonb := '[]';
  previous_num integer;
  count_rotated integer := 0;
  tick timestamptz := clock_timestamp();
begin
  answer := commander_floor_begin(p_venue,p_key,'push',p_plan);
  if answer is not null then return answer; end if;
  if jsonb_array_length(p_plan->'slots')=0 then
    raise exception using errcode='P0409',message='Open a table before advancing the string.';
  end if;
  if (select count(distinct value->>'table_id') from jsonb_array_elements(p_plan->'slots')) <> jsonb_array_length(p_plan->'slots') then
    raise exception using errcode='P0409',message='Each table must appear once in the rotation.';
  end if;
  perform id from commander_tables where venue_id=p_venue and status='in_use' order by id for update;
  perform id from commander_dealers where venue_id=p_venue and is_active order by id for update;
  perform id from commander_dealer_rotations where venue_id=p_venue and ended_at is null order by id for update;
  if (p_plan->>'all_tables')::boolean and (select count(*) from commander_tables where venue_id=p_venue and status='in_use') <> jsonb_array_length(p_plan->'slots') then
    raise exception using errcode='P0409',message='The active tables changed. Review the rotation again.';
  end if;
  if p_plan->>'incoming_id' is not null then
    select * into incoming from commander_dealers where id=(p_plan->>'incoming_id')::uuid and venue_id=p_venue and is_active
      and current_status is distinct from 'off_duty'
      and not exists (select from commander_dealer_rotations where venue_id=p_venue and dealer_id=commander_dealers.id and ended_at is null);
    if not found then raise exception using errcode='P0409',message='The incoming dealer changed. Review the rotation again.'; end if;
  end if;
  next_dealer := incoming;
  -- Close every original rotation before creating replacements (one open row per dealer/table).
  for slot in select value from jsonb_array_elements(p_plan->'slots') loop
    select * into tbl from commander_tables where venue_id=p_venue and id=(slot->>'table_id')::uuid and status='in_use';
    if not found then raise exception using errcode='P0409',message='A table changed. Review the rotation again.'; end if;
    select * into rotation from commander_dealer_rotations where venue_id=p_venue and ended_at is null
      and (table_id=tbl.id or table_number=tbl.table_number) order by started_at desc limit 1;
    if rotation.id is distinct from (slot->>'rotation_id')::uuid
      or rotation.dealer_id is distinct from (slot->>'dealer_id')::uuid then
      raise exception using errcode='P0409',message='A dealer assignment changed. Review the rotation again.';
    end if;
    update commander_dealer_rotations set ended_at=tick where id=rotation.id;
  end loop;
  for slot in select value from jsonb_array_elements(p_plan->'slots') loop
    select * into strict tbl from commander_tables where venue_id=p_venue and id=(slot->>'table_id')::uuid;
    if next_dealer.id is not null then
      insert into commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number,started_at)
        values(p_venue,next_dealer.id,next_dealer.name,tbl.id,tbl.table_number,tick);
      update commander_dealers set current_status='dealing',break_started_at=null where id=next_dealer.id and venue_id=p_venue;
      count_rotated := count_rotated+1;
      moves := moves || jsonb_build_array(jsonb_build_object('dealer_id',next_dealer.id,'dealer_name',next_dealer.name,
        'from_table',previous_num,'to_table',tbl.table_number));
      if next_dealer.id=incoming.id then
        opened := jsonb_build_object('id',incoming.id,'name',incoming.name,'table_number',tbl.table_number);
      end if;
    end if;
    previous_num := tbl.table_number;
    select * into next_dealer from commander_dealers where venue_id=p_venue and id=(slot->>'dealer_id')::uuid;
  end loop;
  leaving := next_dealer;
  if count_rotated=0 and leaving.id is null then
    raise exception using errcode='P0409',message='An available or seated dealer is required.';
  end if;
  update commander_dealers set current_status='on_break',break_started_at=tick where venue_id=p_venue and id=leaving.id;
  answer := jsonb_build_object('rotated_count',count_rotated,'entered_table_1',opened,'pushed_at',tick,'moved_to_break',
    case when leaving.id is not null then jsonb_build_object('id',leaving.id,'name',leaving.name) end);
  answer := answer || jsonb_build_object('moves',moves,'to_break',answer->'moved_to_break',
    'incoming_dealer',case when opened is not null then opened - 'table_number' end,'message','Dealer push string advanced');
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  insert into commander_activity_log(venue_id,event_type,message,metadata,actor_id) values
    (p_venue,'dealer_push_string','Dealer push string advanced',answer || jsonb_build_object('slots',p_plan->'slots'),(p_plan->>'actor')::uuid);
  return answer;
end $$;

create or replace function public.commander_floor_move(p_venue integer,p_key uuid,p_move jsonb)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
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
    values(dst.id,dest,'occupied',player.player_id,player.player_name,tick,player.buyin_amount,coalesce(player.session_id,source_session.id))
    on conflict(game_id,seat_number) do update set status='occupied',player_id=excluded.player_id,player_name=excluded.player_name,
      seated_at=tick,buyin_amount=excluded.buyin_amount,session_id=excluded.session_id,away_since=null where commander_seats.status='empty';
  if not found then raise exception using errcode='P0409',message='The target seat is no longer open.'; end if;
  insert into commander_table_seats(venue_id,table_number,seat_number,status,member_id,player_name,seated_at,away_status,away_since,missed_blinds)
    values(p_venue,dst_num,dest,'occupied',coalesce(physical.member_id,source_session.member_id),player.player_name,tick,physical.away_status,physical.away_since,coalesce(physical.missed_blinds,0))
    on conflict(venue_id,table_number,seat_number) do update set status='occupied',member_id=excluded.member_id,
      player_name=excluded.player_name,seated_at=tick,away_since=excluded.away_since,away_status=excluded.away_status,missed_blinds=excluded.missed_blinds where commander_table_seats.status='empty';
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
end $$;

create or replace function public.commander_floor_allocate(p_venue integer,p_key uuid,p_allocation jsonb)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare
  answer jsonb;
  destination uuid := (p_allocation->>'tournament_id')::uuid;
  plan jsonb;
  t commander_tables%rowtype;
  updated jsonb := '[]';
  active_games uuid[];
  next_mode text := p_allocation->>'mode';
begin
  answer := commander_floor_begin(p_venue,p_key,'allocate',p_allocation);
  if answer is not null then return answer; end if;
  if next_mode not in ('tournament','inactive') then raise exception using errcode='P0400',message='Unknown assignment.'; end if;
  if destination is not null and not exists (select from commander_tournaments where venue_id=p_venue and id=destination
      and status in ('scheduled','registration','running','paused','final_table') for share) then
    raise exception using errcode='P0409',message='The tournament is no longer available in this room.';
  end if;
  for plan in select value from jsonb_array_elements(p_allocation->'tables') order by value->>'id' loop
    select * into t from commander_tables where venue_id=p_venue and id=(plan->>'id')::uuid for update;
    if not found then raise exception using errcode='P0404',message='Table not found in this room.'; end if;
    if plan ? 'expected' and plan->'expected' <> jsonb_build_object('status',t.status,'mode',t.mode,
        'game',t.current_game_id,'tournament',t.tournament_id,'game_type',t.game_type,'stakes',t.stakes) then
      raise exception using errcode='P0409',message=format('Table %s changed. Review the assignment again.',t.table_number);
    end if;
    if t.tournament_id is not null and t.tournament_id is distinct from destination and exists
      (select from commander_tournament_entries where tournament_id=t.tournament_id and table_number=t.table_number and status in ('registered','seated','active')) then
      raise exception using errcode='P0409',message=format('Table %s still has tournament players. Break it from the tournament console.',t.table_number);
    end if;
    if t.status in ('maintenance','reserved','closed') or exists (select from commander_games where venue_id=p_venue and table_id=t.id and status not in ('closed','waiting','running')) then
      raise exception using errcode='P0409',message=format('Table %s is unavailable for reassignment.',t.table_number);
    end if;
    perform id from commander_games where venue_id=p_venue and table_id=t.id and status in ('waiting','running') order by id for update;
    select array_agg(id) into active_games from commander_games where venue_id=p_venue and table_id=t.id and status in ('waiting','running');
    if exists(select from commander_seats where game_id=any(active_games) and status <> 'empty')
        or exists(select from commander_table_seats where venue_id=p_venue and table_number=t.table_number and status <> 'empty')
        or exists(select from commander_table_sessions where venue_id=p_venue and table_number=t.table_number and status in ('active','paused','meal_break')) then
      raise exception using errcode='P0409',message=format('Table %s has players or live sessions. Close them before bulk allocation.',t.table_number);
    end if;
    update commander_games set status='closed',closed_at=now(),current_players=0 where id=any(active_games);
    update commander_tables set status=case when next_mode='inactive' then 'available' else 'in_use' end,mode=next_mode,
      table_purpose=case when next_mode='tournament' then 'tournament' end,current_game_id=null,tournament_id=destination,
      game_type=null,stakes=null,assigned_at=now(),assigned_by=(p_allocation->>'actor')::uuid where id=t.id returning * into t;
    updated := updated || jsonb_build_array(to_jsonb(t));
  end loop;
  answer := jsonb_build_object('updated',updated,'conflicts','[]'::jsonb);
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

revoke all on function public.commander_floor_begin(integer,uuid,text,jsonb),
  public.commander_floor_push(integer,uuid,jsonb),public.commander_floor_open(integer,uuid,jsonb),
  public.commander_floor_allocate(integer,uuid,jsonb),public.commander_floor_move(integer,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.commander_floor_begin(integer,uuid,text,jsonb),
  public.commander_floor_push(integer,uuid,jsonb),public.commander_floor_open(integer,uuid,jsonb),
  public.commander_floor_allocate(integer,uuid,jsonb),public.commander_floor_move(integer,uuid,jsonb) to service_role;

COMMIT;
