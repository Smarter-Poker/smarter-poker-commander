-- @live-proof: (to_regprocedure('public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer)') IS NOT NULL AND to_regprocedure('public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer)') IS NOT NULL AND has_function_privilege('service_role','public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer)','EXECUTE') AND has_function_privilege('service_role','public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_set_main_table(integer,text[],integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_set_main_table(integer,text[],integer)','EXECUTE'))
-- Two columns on the waitlist desk can be the same game under two names (a
-- running table listed by its catalog code beside an interest list typed by
-- hand). The running one cannot be closed while it is in play and nothing
-- could move it onto the other list, so the room was left with both.
--
-- commander_waitlist_merge_games folds one game into the other in a single
-- transaction: running games, their tables and everyone waiting come under
-- one name, the merged line is ordered by the time each player joined, and a
-- player who was on both lists keeps the earlier place.
-- commander_waitlist_assign_main_game names the main table of a game; every
-- other table running that game becomes a feeder of it (or, with no table,
-- the links are cleared). The feeder list itself is read, never stored: it
-- is the feeder tables' players in the order they sat down.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace function public.commander_waitlist_set_main_table(p_venue integer, p_game text[], p_main_table integer)
returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  main_id uuid;
  feeders jsonb;
begin
  perform 1 from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=p_game
    order by g.id for update;
  if p_main_table is null then
    update commander_games g set is_must_move=false, parent_game_id=null
      where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
        and commander_waitlist_game_key(g.game_type,g.stakes)=p_game
        and (g.is_must_move is true or g.parent_game_id is not null);
    return jsonb_build_object('main_table',null,'main_game_id',null,'feeder_tables','[]'::jsonb);
  end if;
  select g.id into main_id from commander_games g
    join commander_tables t on t.id=g.table_id and t.venue_id=p_venue
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=p_game and t.table_number=p_main_table
      and t.tournament_id is null and t.mode is distinct from 'tournament' and t.table_purpose is distinct from 'tournament'
    order by g.created_at, g.id limit 1;
  if main_id is null then
    raise exception using errcode='P0409',message='That table is no longer running this game. Refresh and choose the main game again.',detail='MAIN_TABLE_CHANGED';
  end if;
  update commander_games set is_must_move=false, parent_game_id=null
    where id=main_id and (is_must_move is true or parent_game_id is not null);
  update commander_games g set is_must_move=(g.table_id is not null), parent_game_id=case when g.table_id is not null then main_id end
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=p_game and g.id<>main_id;
  select coalesce(jsonb_agg(t.table_number order by t.table_number),'[]'::jsonb) into feeders
    from commander_games g join commander_tables t on t.id=g.table_id and t.venue_id=p_venue
    where g.venue_id=p_venue and g.parent_game_id=main_id and g.is_must_move is true
      and g.status in ('waiting','running','breaking');
  return jsonb_build_object('main_table',p_main_table,'main_game_id',main_id,'feeder_tables',feeders);
end $$;

create or replace function public.commander_waitlist_merge_games(
  p_venue integer, p_key uuid, p_signer uuid,
  p_from_type text, p_from_stakes text, p_from_label text,
  p_into_type text, p_into_stakes text, p_into_label text,
  p_main_table integer
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  from_key text[] := commander_waitlist_game_key(p_from_type,p_from_stakes);
  into_key text[] := commander_waitlist_game_key(p_into_type,p_into_stakes);
  keep_key text[];
  drop_key text[];
  keep_type text;
  keep_stakes text;
  keep_label text;
  drop_label text;
  signer_name text;
  board jsonb;
  merged_board jsonb;
  keep_listed boolean;
  drop_listed boolean;
  from_games integer;
  into_games integer;
  moved_games integer := 0;
  moved_tables integer := 0;
  moved_ids uuid[];
  moved_waiting integer := 0;
  duplicates integer := 0;
  links jsonb := '{}'::jsonb;
  live_game record;
  answer jsonb;
begin
  if p_key is null or from_key[1]='' or into_key[1]='' then
    raise exception using errcode='P0400',message='Choose two waitlist games.';
  end if;
  if from_key=into_key then
    raise exception using errcode='P0400',message='Choose a different game to merge into.';
  end if;
  -- Both game locks, always in the same order, so two merges cannot wait on each other.
  if from_key::text < into_key::text then
    perform commander_waitlist_game_lock(p_venue,p_from_type,p_from_stakes);
    perform commander_waitlist_game_lock(p_venue,p_into_type,p_into_stakes);
  else
    perform commander_waitlist_game_lock(p_venue,p_into_type,p_into_stakes);
    perform commander_waitlist_game_lock(p_venue,p_from_type,p_from_stakes);
  end if;
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_merge',
    jsonb_build_object('from',from_key,'into',into_key,'main_table',p_main_table,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;

  insert into commander_venue_settings(venue_id) values(p_venue) on conflict(venue_id) do nothing;
  select coalesce(desk_customization->'gameTypes','[]'::jsonb) into board
    from commander_venue_settings where venue_id=p_venue for update;
  board := coalesce(board,'[]'::jsonb);

  select count(*) into from_games from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=from_key;
  select count(*) into into_games from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=into_key;

  -- A game in play keeps its own name: its type is one this room can deal, and
  -- its sessions and tablet already carry it. An interest list has no such tie.
  if into_games=0 and from_games>0 then
    keep_key := from_key; drop_key := into_key; keep_label := p_from_label; drop_label := p_into_label;
    keep_type := lower(btrim(p_from_type)); keep_stakes := btrim(p_from_stakes);
  else
    keep_key := into_key; drop_key := from_key; keep_label := p_into_label; drop_label := p_from_label;
    keep_type := lower(btrim(p_into_type)); keep_stakes := btrim(p_into_stakes);
  end if;
  -- Where the kept game is in play, its tables' own spelling is the one every row takes.
  select g.game_type, g.stakes into live_game from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=keep_key
    order by g.created_at, g.id limit 1;
  if found then keep_type := live_game.game_type; keep_stakes := live_game.stakes; end if;

  select exists(select from jsonb_array_elements_text(board) label where commander_waitlist_label_key(label)=keep_key),
         exists(select from jsonb_array_elements_text(board) label where commander_waitlist_label_key(label)=drop_key)
    into keep_listed, drop_listed;

  -- The merged game is open: neither name may stay on the closed list.
  delete from commander_waitlist_closed_games where venue_id=p_venue and game_key in (keep_key,drop_key);

  update commander_games g set game_type=keep_type, stakes=keep_stakes
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=drop_key;
  get diagnostics moved_games = row_count;
  update commander_tables t set game_type=keep_type, stakes=keep_stakes
    where t.venue_id=p_venue and t.tournament_id is null and t.mode is distinct from 'tournament'
      and t.table_purpose is distinct from 'tournament'
      and commander_waitlist_game_key(t.game_type,t.stakes)=drop_key;
  get diagnostics moved_tables = row_count;

  with moved as (
    update commander_waitlist w set game_type=lower(keep_type), stakes=keep_stakes
      where w.venue_id=p_venue and w.status in ('waiting','called')
        and commander_waitlist_game_key(w.game_type,w.stakes)=drop_key
        and commander_cash_waitlist_row(w)
      returning w.id
  )
  select coalesce(array_agg(id),'{}'::uuid[]) into moved_ids from moved;
  moved_waiting := cardinality(moved_ids);

  if moved_games=0 and moved_tables=0 and moved_waiting=0 and not drop_listed then
    raise exception using errcode='P0404',message='That game is no longer on the board. Refresh and try again.';
  end if;

  -- A player who was on both lists keeps one place: a called entry first, then the earlier one.
  with pairs as (
    select m.id moved_id, k.id kept_id,
      case when (m.status='called') <> (k.status='called') then (case when m.status='called' then k.id else m.id end)
           when m.created_at < k.created_at then k.id else m.id end as loser
    from commander_waitlist m
    join commander_waitlist k on k.venue_id=p_venue and k.status in ('waiting','called') and k.id <> all(moved_ids)
      and commander_waitlist_game_key(k.game_type,k.stakes)=keep_key
      and ((m.player_id is not null and k.player_id=m.player_id)
        or (m.player_id is null and k.player_id is null
          and regexp_replace(coalesce(m.player_phone,''),'[^0-9]','','g')<>''
          and regexp_replace(coalesce(k.player_phone,''),'[^0-9]','','g')=regexp_replace(coalesce(m.player_phone,''),'[^0-9]','','g')
          and lower(btrim(coalesce(k.player_name,'')))=lower(btrim(coalesce(m.player_name,'')))))
    where m.id = any(moved_ids)
  )
  update commander_waitlist w set status='removed' from (select distinct loser from pairs) gone where w.id=gone.loser;
  get diagnostics duplicates = row_count;

  -- One line for the merged game, in the order the players joined.
  if moved_waiting>0 then
    with ranked as (
      select w.id, row_number() over (order by w.created_at, w.id) as place
      from commander_waitlist w
      where w.venue_id=p_venue and w.status='waiting'
        and commander_waitlist_game_key(w.game_type,w.stakes)=keep_key
        and commander_cash_waitlist_row(w)
    )
    update commander_waitlist w set position=ranked.place from ranked
      where w.id=ranked.id and w.position is distinct from ranked.place;
  end if;

  if drop_listed then
    select coalesce(jsonb_agg(case when commander_waitlist_label_key(label)=drop_key then keep_label else label end order by n),'[]'::jsonb)
      into merged_board
      from jsonb_array_elements_text(board) with ordinality as labels(label,n)
      where not (keep_listed and commander_waitlist_label_key(label)=drop_key);
    update commander_venue_settings
      set desk_customization=jsonb_set(coalesce(desk_customization,'{}'::jsonb),'{gameTypes}',merged_board), updated_at=clock_timestamp()
      where venue_id=p_venue;
  else
    merged_board := board;
  end if;

  if p_main_table is not null then
    links := commander_waitlist_set_main_table(p_venue,keep_key,p_main_table);
  end if;

  answer := jsonb_build_object('game_types',merged_board,'game_type',keep_type,'stakes',keep_stakes,
    'label',keep_label,'merged_label',drop_label,'moved_waiting',moved_waiting,'duplicates_removed',duplicates,
    'moved_tables',greatest(moved_games,moved_tables),'main_table',links->'main_table','feeder_tables',coalesce(links->'feeder_tables','[]'::jsonb),
    'signed_by',p_signer,'signed_by_name',signer_name);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_games_merged','waitlist','waitlist_game',keep_label,
      jsonb_build_object('merged_label',drop_label,'game_type',keep_type,'stakes',keep_stakes,'moved_waiting',moved_waiting,
        'duplicates_removed',duplicates,'moved_tables',greatest(moved_games,moved_tables),'main_table',p_main_table,'request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

create or replace function public.commander_waitlist_assign_main_game(
  p_venue integer, p_key uuid, p_signer uuid, p_type text, p_stakes text, p_main_table integer
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  game_key text[] := commander_waitlist_game_key(p_type,p_stakes);
  signer_name text;
  answer jsonb;
begin
  if p_key is null or game_key[1]='' then
    raise exception using errcode='P0400',message='Choose a waitlist game.';
  end if;
  perform commander_waitlist_game_lock(p_venue,p_type,p_stakes);
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_main_game',
    jsonb_build_object('game',game_key,'main_table',p_main_table,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;
  answer := commander_waitlist_set_main_table(p_venue,game_key,p_main_table)
    || jsonb_build_object('signed_by',p_signer,'signed_by_name',signer_name);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_main_game_set','waitlist','waitlist_game',btrim(p_type)||' '||btrim(p_stakes),
      jsonb_build_object('game_type',p_type,'stakes',p_stakes,'main_table',p_main_table,
        'feeder_tables',answer->'feeder_tables','request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

revoke all on function public.commander_waitlist_set_main_table(integer,text[],integer) from public,anon,authenticated;
revoke all on function public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer) from public,anon,authenticated;
revoke all on function public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.commander_waitlist_set_main_table(integer,text[],integer) to service_role;
grant execute on function public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer) to service_role;
grant execute on function public.commander_waitlist_assign_main_game(integer,uuid,uuid,text,text,integer) to service_role;
commit;
