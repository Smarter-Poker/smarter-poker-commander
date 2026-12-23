-- @live-proof: (to_regprocedure('public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid)') IS NOT NULL AND to_regprocedure('public.commander_waitlist_active_game(integer,text[])') IS NOT NULL AND has_function_privilege('service_role','public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_active_game(integer,text[])','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_active_game(integer,text[])','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_guard_waitlist_game_name()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_guard_waitlist_game_name()','EXECUTE') AND to_regclass('public.commander_waitlist_merge_undo') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.commander_waitlist_merge_undo')) AND has_table_privilege('service_role','public.commander_waitlist_merge_undo','SELECT,INSERT,UPDATE') AND NOT has_table_privilege('authenticated','public.commander_waitlist_merge_undo','SELECT') AND NOT has_table_privilege('anon','public.commander_waitlist_merge_undo','SELECT') AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.commander_waitlist'::regclass AND tgname='ab_waitlist_game_name_lock' AND tgenabled='O') AND (SELECT prosrc LIKE '%commander_waitlist_merge_undo%' FROM pg_proc WHERE oid=to_regprocedure('public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer)')))
-- A desk list is one game: the name on a waiting entry and the name on the
-- table it waits for are the same name. Edit Game used to rename only the
-- waiting entries of a game in play, which left the table on one column and
-- its players on another (four lists at one room on 2026-12-22).
--
-- 1. ab_waitlist_game_name_lock (commander_waitlist): a live cash entry keeps
--    the name of a game that is in play, and an entry tied to a game in play
--    carries that game's name. No writer can split a list again.
-- 2. commander_waitlist_merge_games records what it changed, so
-- 3. commander_waitlist_undo_merge can put everything back within ten
--    minutes, and only while every row it touched is still as the merge left it.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table if not exists public.commander_waitlist_merge_undo (
  venue_id integer not null,
  request_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  undone_at timestamptz,
  snapshot jsonb not null,
  primary key (venue_id, request_id)
);
alter table public.commander_waitlist_merge_undo enable row level security;
revoke all on public.commander_waitlist_merge_undo from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_waitlist_merge_undo to service_role;

-- The earliest cash game in play under one desk name, or none.
create or replace function public.commander_waitlist_active_game(p_venue integer, p_game text[])
returns uuid language sql stable set search_path = public,pg_temp as $$
  select g.id from commander_games g
    left join commander_tables t on t.id=g.table_id and t.venue_id=g.venue_id
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=p_game
      and (g.table_id is null or (t.id is not null and t.tournament_id is null
        and t.mode is distinct from 'tournament' and t.table_purpose is distinct from 'tournament'))
    order by g.created_at, g.id limit 1
$$;

-- Runs after aa_waitlist_closed_game_admission. Rows that were already split
-- before this guard existed keep working: a write that leaves the name and
-- the game alone is never refused. The merge undo restores an earlier state
-- exactly and says so with commander.waitlist_relabel for its own statement.
create or replace function public.commander_guard_waitlist_game_name()
returns trigger language plpgsql security definer set search_path = public,pg_temp as $$
declare
  new_key text[];
  old_key text[];
  was_live boolean := false;
  linked record;
begin
  if new.venue_id is null or new.status is null or new.status not in ('waiting','called') then return new; end if;
  if coalesce(current_setting('commander.waitlist_relabel', true),'')='on' then return new; end if;
  new_key := commander_waitlist_game_key(new.game_type,new.stakes);
  if tg_op='UPDATE' then
    was_live := old.status in ('waiting','called') and old.venue_id is not distinct from new.venue_id;
  end if;
  if was_live then
    old_key := commander_waitlist_game_key(old.game_type,old.stakes);
    if new_key=old_key and new.game_id is not distinct from old.game_id then return new; end if;
    -- A game in play keeps its name, and so does everyone waiting for it.
    if new_key<>old_key and commander_cash_waitlist_row(old)
       and commander_waitlist_active_game(old.venue_id,old_key) is not null then
      raise exception using errcode='P0409',message='This game is running. Its name cannot change while it is in play.',detail='GAME_IN_PLAY';
    end if;
  end if;
  if new.game_id is null then return new; end if;
  select g.game_type, g.stakes into linked from commander_games g
    left join commander_tables t on t.id=g.table_id and t.venue_id=g.venue_id
    where g.id=new.game_id and g.venue_id=new.venue_id and g.status in ('waiting','running','breaking')
      and (to_jsonb(g)->>'tournament_id') is null
      and (g.table_id is null or (t.id is not null and t.tournament_id is null
        and t.mode is distinct from 'tournament' and t.table_purpose is distinct from 'tournament'));
  if not found or commander_waitlist_game_key(linked.game_type,linked.stakes)=new_key then return new; end if;
  if was_live then
    raise exception using errcode='P0409',message='This player is waiting for a running game with a different name. Refresh and try again.',detail='WAITLIST_GAME_MISMATCH';
  end if;
  -- A new or restored entry tied to a game in play joins that game's own list
  -- (the game may have been merged under another name a moment ago).
  new.game_type := lower(linked.game_type);
  new.stakes := linked.stakes;
  return new;
end $$;

drop trigger if exists ab_waitlist_game_name_lock on public.commander_waitlist;
create trigger ab_waitlist_game_name_lock before insert or update of game_type, stakes, game_id, status, venue_id
  on public.commander_waitlist for each row execute function public.commander_guard_waitlist_game_name();

-- Same signature and behaviour as 20261223023747. It now also keeps a record
-- of every row it changed (for the undo), moves an entry that was tied to a
-- game under a third name onto the merged game, and answers with request_id
-- and undo_until.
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
  drop_type text;
  drop_stakes text;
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
  keep_game uuid;
  list_ids uuid[];
  game_ids uuid[];
  waitlist_was jsonb;
  waitlist_now jsonb;
  games_was jsonb;
  tables_was jsonb;
  links_was jsonb;
  links_now jsonb;
  closed_was jsonb;
  undo_until timestamptz;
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
    drop_type := lower(btrim(p_into_type)); drop_stakes := btrim(p_into_stakes);
  else
    keep_key := into_key; drop_key := from_key; keep_label := p_into_label; drop_label := p_from_label;
    keep_type := lower(btrim(p_into_type)); keep_stakes := btrim(p_into_stakes);
    drop_type := lower(btrim(p_from_type)); drop_stakes := btrim(p_from_stakes);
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

  -- What the room looks like before anything moves (the undo restores exactly this).
  select coalesce(array_agg(w.id),'{}'::uuid[]) into list_ids from commander_waitlist w
    where w.venue_id=p_venue and w.status in ('waiting','called')
      and commander_waitlist_game_key(w.game_type,w.stakes) in (keep_key,drop_key) and commander_cash_waitlist_row(w);
  select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'game_type',w.game_type,'stakes',w.stakes,'position',w.position,
      'status',w.status,'game_id',w.game_id) order by w.id),'[]'::jsonb) into waitlist_was
    from commander_waitlist w where w.id = any(list_ids);
  select coalesce(array_agg(g.id),'{}'::uuid[]) into game_ids from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes) in (keep_key,drop_key);
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'game_type',g.game_type,'stakes',g.stakes) order by g.id),'[]'::jsonb) into games_was
    from commander_games g where g.id = any(game_ids) and commander_waitlist_game_key(g.game_type,g.stakes)=drop_key;
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'is_must_move',g.is_must_move,'parent_game_id',g.parent_game_id) order by g.id),'[]'::jsonb) into links_was
    from commander_games g where g.id = any(game_ids);
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'game_type',t.game_type,'stakes',t.stakes) order by t.id),'[]'::jsonb) into tables_was
    from commander_tables t
    where t.venue_id=p_venue and t.tournament_id is null and t.mode is distinct from 'tournament'
      and t.table_purpose is distinct from 'tournament'
      and commander_waitlist_game_key(t.game_type,t.stakes)=drop_key;

  -- The merged game is open: neither name may stay on the closed list.
  with gone as (
    delete from commander_waitlist_closed_games where venue_id=p_venue and game_key in (keep_key,drop_key)
      returning game_key, closed_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('game_key',to_jsonb(game_key),'closed_at',closed_at)),'[]'::jsonb) into closed_was from gone;

  update commander_games g set game_type=keep_type, stakes=keep_stakes
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=drop_key;
  get diagnostics moved_games = row_count;
  update commander_tables t set game_type=keep_type, stakes=keep_stakes
    where t.venue_id=p_venue and t.tournament_id is null and t.mode is distinct from 'tournament'
      and t.table_purpose is distinct from 'tournament'
      and commander_waitlist_game_key(t.game_type,t.stakes)=drop_key;
  get diagnostics moved_tables = row_count;

  -- An entry tied to a game in play under a third name follows the merged game.
  keep_game := commander_waitlist_active_game(p_venue,keep_key);
  with moved as (
    update commander_waitlist w set game_type=lower(keep_type), stakes=keep_stakes,
        game_id=case when w.game_id is not null and exists(
            select from commander_games g where g.id=w.game_id and g.venue_id=p_venue
              and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
              and commander_waitlist_game_key(g.game_type,g.stakes)<>keep_key)
          then keep_game else w.game_id end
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

  -- Only the rows this merge changed are kept, each as it was and as it is now.
  select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'game_type',w.game_type,'stakes',w.stakes,'position',w.position,
      'status',w.status,'game_id',w.game_id) order by w.id),'[]'::jsonb) into waitlist_now
    from commander_waitlist w where w.id = any(list_ids);
  select coalesce(jsonb_agg(was.value order by was.value->>'id'),'[]'::jsonb), coalesce(jsonb_agg(now_.value order by now_.value->>'id'),'[]'::jsonb)
    into waitlist_was, waitlist_now
    from jsonb_array_elements(waitlist_was) was
    join jsonb_array_elements(waitlist_now) now_ on now_.value->>'id'=was.value->>'id'
    where now_.value<>was.value;
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'is_must_move',g.is_must_move,'parent_game_id',g.parent_game_id) order by g.id),'[]'::jsonb) into links_now
    from commander_games g where g.id = any(game_ids);
  select coalesce(jsonb_agg(was.value order by was.value->>'id'),'[]'::jsonb), coalesce(jsonb_agg(now_.value order by now_.value->>'id'),'[]'::jsonb)
    into links_was, links_now
    from jsonb_array_elements(links_was) was
    join jsonb_array_elements(links_now) now_ on now_.value->>'id'=was.value->>'id'
    where now_.value<>was.value;

  insert into commander_waitlist_merge_undo(venue_id,request_id,snapshot)
    values(p_venue,p_key,jsonb_build_object(
      'keep',jsonb_build_object('game_type',keep_type,'stakes',keep_stakes,'label',keep_label),
      'drop',jsonb_build_object('game_type',drop_type,'stakes',drop_stakes,'label',drop_label),
      'signer',p_signer,'main_table',p_main_table,
      'waitlist_before',waitlist_was,'waitlist_after',waitlist_now,
      'games_before',games_was,'game_name_after',jsonb_build_object('game_type',keep_type,'stakes',keep_stakes),
      'tables_before',tables_was,
      'links_before',links_was,'links_after',links_now,
      'board_changed',drop_listed,'board_before',board,'board_after',merged_board,
      'closed_before',closed_was))
    returning created_at + interval '10 minutes' into undo_until;

  answer := jsonb_build_object('game_types',merged_board,'game_type',keep_type,'stakes',keep_stakes,
    'label',keep_label,'merged_label',drop_label,'moved_waiting',moved_waiting,'duplicates_removed',duplicates,
    'moved_tables',greatest(moved_games,moved_tables),'main_table',links->'main_table','feeder_tables',coalesce(links->'feeder_tables','[]'::jsonb),
    'signed_by',p_signer,'signed_by_name',signer_name,'request_id',p_key,'undo_until',undo_until);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_games_merged','waitlist','waitlist_game',keep_label,
      jsonb_build_object('merged_label',drop_label,'game_type',keep_type,'stakes',keep_stakes,'moved_waiting',moved_waiting,
        'duplicates_removed',duplicates,'moved_tables',greatest(moved_games,moved_tables),'main_table',p_main_table,
        'feeder_tables',coalesce(links->'feeder_tables','[]'::jsonb),'undo_until',undo_until,'request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

-- Puts a merge back: the names of the games, their tables and the waiting
-- players, each player's place in line, the entries removed as duplicates,
-- the board and the main game links. Ten minutes, once, and only while every
-- row the merge changed is still exactly as the merge left it.
create or replace function public.commander_waitlist_undo_merge(
  p_venue integer, p_key uuid, p_signer uuid, p_merge_request uuid
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  rec commander_waitlist_merge_undo%rowtype;
  snap jsonb;
  keep_key text[];
  drop_key text[];
  signer_name text;
  answer jsonb;
  board jsonb;
  seen jsonb;
  ids uuid[];
  restored_waiting integer := 0;
  restored_duplicates integer := 0;
  restored_tables integer := 0;
  restored_games integer := 0;
  changed constant text := 'The lists changed after the merge. It can no longer be undone.';
begin
  if p_key is null or p_merge_request is null then
    raise exception using errcode='P0400',message='Choose the merge to undo.';
  end if;
  select * into rec from commander_waitlist_merge_undo where venue_id=p_venue and request_id=p_merge_request;
  if not found then
    raise exception using errcode='P0404',message='That merge was not found. Refresh and try again.';
  end if;
  snap := rec.snapshot;
  keep_key := commander_waitlist_game_key(snap#>>'{keep,game_type}',snap#>>'{keep,stakes}');
  drop_key := commander_waitlist_game_key(snap#>>'{drop,game_type}',snap#>>'{drop,stakes}');
  -- The same two game locks as the merge, in the same order.
  if keep_key::text < drop_key::text then
    perform commander_waitlist_game_lock(p_venue,snap#>>'{keep,game_type}',snap#>>'{keep,stakes}');
    perform commander_waitlist_game_lock(p_venue,snap#>>'{drop,game_type}',snap#>>'{drop,stakes}');
  else
    perform commander_waitlist_game_lock(p_venue,snap#>>'{drop,game_type}',snap#>>'{drop,stakes}');
    perform commander_waitlist_game_lock(p_venue,snap#>>'{keep,game_type}',snap#>>'{keep,stakes}');
  end if;
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_merge_undo',
    jsonb_build_object('merge',p_merge_request,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;

  select * into rec from commander_waitlist_merge_undo
    where venue_id=p_venue and request_id=p_merge_request for update;
  snap := rec.snapshot;
  if rec.undone_at is not null then
    raise exception using errcode='P0409',message='This merge was already undone.',detail='MERGE_ALREADY_UNDONE';
  end if;
  if clock_timestamp() > rec.created_at + interval '10 minutes' then
    raise exception using errcode='P0409',message='The time to undo this merge has passed.',detail='MERGE_UNDO_EXPIRED';
  end if;

  select coalesce(desk_customization->'gameTypes','[]'::jsonb) into board
    from commander_venue_settings where venue_id=p_venue for update;
  board := coalesce(board,'[]'::jsonb);
  if (snap->>'board_changed')::boolean and board is distinct from snap->'board_after' then
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end if;

  -- Games the merge renamed: still in play, still under the merged name.
  select coalesce(array_agg((g.value->>'id')::uuid),'{}'::uuid[]) into ids from jsonb_array_elements(snap->'games_before') g;
  perform 1 from commander_games g where g.id = any(ids) and g.venue_id=p_venue order by g.id for update;
  if (select count(*) from commander_games g where g.id = any(ids) and g.venue_id=p_venue
        and g.status in ('waiting','running','breaking')
        and g.game_type is not distinct from snap#>>'{game_name_after,game_type}'
        and g.stakes is not distinct from snap#>>'{game_name_after,stakes}') <> cardinality(ids) then
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end if;
  select coalesce(array_agg((t.value->>'id')::uuid),'{}'::uuid[]) into ids from jsonb_array_elements(snap->'tables_before') t;
  perform 1 from commander_tables t where t.id = any(ids) and t.venue_id=p_venue order by t.id for update;
  if (select count(*) from commander_tables t where t.id = any(ids) and t.venue_id=p_venue
        and t.game_type is not distinct from snap#>>'{game_name_after,game_type}'
        and t.stakes is not distinct from snap#>>'{game_name_after,stakes}') <> cardinality(ids) then
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end if;
  -- Main game links the merge set.
  select coalesce(array_agg((g.value->>'id')::uuid),'{}'::uuid[]) into ids from jsonb_array_elements(snap->'links_after') g;
  perform 1 from commander_games g where g.id = any(ids) and g.venue_id=p_venue order by g.id for update;
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'is_must_move',g.is_must_move,'parent_game_id',g.parent_game_id) order by g.id),'[]'::jsonb) into seen
    from commander_games g where g.id = any(ids) and g.venue_id=p_venue and g.status in ('waiting','running','breaking');
  if seen is distinct from snap->'links_after' then
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end if;
  -- Everyone the merge moved, removed as a duplicate or gave a new place in line.
  select coalesce(array_agg((w.value->>'id')::uuid),'{}'::uuid[]) into ids from jsonb_array_elements(snap->'waitlist_after') w;
  perform 1 from commander_waitlist w where w.id = any(ids) and w.venue_id=p_venue order by w.id for update;
  select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'game_type',w.game_type,'stakes',w.stakes,'position',w.position,
      'status',w.status,'game_id',w.game_id) order by w.id),'[]'::jsonb) into seen
    from commander_waitlist w where w.id = any(ids) and w.venue_id=p_venue;
  if seen is distinct from snap->'waitlist_after' then
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end if;

  update commander_games g set game_type=was.value->>'game_type', stakes=was.value->>'stakes'
    from jsonb_array_elements(snap->'games_before') was where g.id=(was.value->>'id')::uuid and g.venue_id=p_venue;
  get diagnostics restored_games = row_count;
  update commander_tables t set game_type=was.value->>'game_type', stakes=was.value->>'stakes'
    from jsonb_array_elements(snap->'tables_before') was where t.id=(was.value->>'id')::uuid and t.venue_id=p_venue;
  get diagnostics restored_tables = row_count;
  update commander_games g set is_must_move=(was.value->>'is_must_move')::boolean, parent_game_id=(was.value->>'parent_game_id')::uuid
    from jsonb_array_elements(snap->'links_before') was where g.id=(was.value->>'id')::uuid and g.venue_id=p_venue;

  select count(*) filter (where was.value->>'game_type' is distinct from now_.value->>'game_type'
                             or was.value->>'stakes' is distinct from now_.value->>'stakes'),
         count(*) filter (where was.value->>'status' is distinct from now_.value->>'status')
    into restored_waiting, restored_duplicates
    from jsonb_array_elements(snap->'waitlist_before') was
    join jsonb_array_elements(snap->'waitlist_after') now_ on now_.value->>'id'=was.value->>'id';
  -- The earlier state is restored exactly, including a list that was split before the merge.
  perform set_config('commander.waitlist_relabel','on',true);
  begin
    update commander_waitlist w set game_type=was.value->>'game_type', stakes=was.value->>'stakes',
        position=(was.value->>'position')::integer, status=was.value->>'status', game_id=(was.value->>'game_id')::uuid
      from jsonb_array_elements(snap->'waitlist_before') was where w.id=(was.value->>'id')::uuid and w.venue_id=p_venue;
  exception when sqlstate 'PWL04' then
    perform set_config('commander.waitlist_relabel','',true);
    raise exception using errcode='P0409',message=changed,detail='MERGE_CHANGED';
  end;
  perform set_config('commander.waitlist_relabel','',true);

  if (snap->>'board_changed')::boolean then
    update commander_venue_settings
      set desk_customization=jsonb_set(coalesce(desk_customization,'{}'::jsonb),'{gameTypes}',snap->'board_before'), updated_at=clock_timestamp()
      where venue_id=p_venue;
    board := snap->'board_before';
  end if;
  insert into commander_waitlist_closed_games(venue_id,game_key,closed_at)
    select p_venue, array(select jsonb_array_elements_text(was.value->'game_key')), (was.value->>'closed_at')::timestamptz
      from jsonb_array_elements(snap->'closed_before') was
    on conflict(venue_id,game_key) do nothing;
  update commander_waitlist_merge_undo set undone_at=clock_timestamp() where venue_id=p_venue and request_id=p_merge_request;

  answer := jsonb_build_object('undone',true,'merge_request_id',p_merge_request,'game_types',board,
    'label',snap#>>'{keep,label}','merged_label',snap#>>'{drop,label}',
    'restored_waiting',restored_waiting,'restored_duplicates',restored_duplicates,
    'restored_tables',greatest(restored_games,restored_tables),
    'signed_by',p_signer,'signed_by_name',signer_name);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_merge_undone','waitlist','waitlist_game',snap#>>'{keep,label}',
      jsonb_build_object('merged_label',snap#>>'{drop,label}','restored_waiting',restored_waiting,
        'restored_duplicates',restored_duplicates,'restored_tables',greatest(restored_games,restored_tables),
        'main_table',snap->'main_table','merge_request_id',p_merge_request,'request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

revoke all on function public.commander_waitlist_active_game(integer,text[]) from public,anon,authenticated;
revoke all on function public.commander_guard_waitlist_game_name() from public,anon,authenticated;
revoke all on function public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer) from public,anon,authenticated;
revoke all on function public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.commander_waitlist_active_game(integer,text[]) to service_role;
grant execute on function public.commander_waitlist_merge_games(integer,uuid,uuid,text,text,text,text,text,text,integer) to service_role;
grant execute on function public.commander_waitlist_undo_merge(integer,uuid,uuid,uuid) to service_role;
commit;
