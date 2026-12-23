-- @live-proof: (to_regprocedure('public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text)') IS NOT NULL AND to_regprocedure('public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text)') IS NOT NULL AND to_regprocedure('public.commander_waitlist_game_spelling(integer,text)') IS NOT NULL AND has_function_privilege('service_role','public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text)','EXECUTE') AND has_function_privilege('service_role','public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_game_spelling(integer,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_game_spelling(integer,text)','EXECUTE'))
-- The desk could only rename the waiting players of a column. Doing that to a
-- game in play left its table behind under the old name (Club JAQK,
-- 2026-12-22), so the desk now locks a running game's name. That lock is a
-- guard, not a rename.
--
-- commander_waitlist_rename_game renames a game everywhere in one
-- transaction: every active cash game of the name, their tables, everyone
-- waiting or called and the board label, and neither name stays on the closed
-- list. A name that is already on the board or in play is refused: that is a
-- merge.
--
-- commander_waitlist_split_table is the reverse of a merge: one table of a
-- game that runs on several becomes its own game under a new name. Its feeder
-- links are removed and the tables that fed it attach to the table it fed.
-- Everyone waiting stays with the original game.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- The spelling a game in play is stored under. A code from the room's own
-- game list is kept as the room wrote it (a code of two words would otherwise
-- be refused by the catalog trigger); any other name takes the form the desk
-- has always stored when it opens a game.
create or replace function public.commander_waitlist_game_spelling(p_venue integer, p_type text)
returns text language sql stable set search_path = public,pg_temp as $$
  select coalesce(
    (select lower(btrim(c.short_code)) from commander_game_types c
      where c.venue_id=p_venue and c.is_active is not false
        and (commander_waitlist_game_key(c.short_code,''))[1]=(commander_waitlist_game_key(p_type,''))[1]
      order by lower(btrim(c.short_code)) limit 1),
    regexp_replace(lower(btrim(p_type)),'[[:space:]]+','_','g'))
$$;

create or replace function public.commander_waitlist_rename_game(
  p_venue integer, p_key uuid, p_signer uuid,
  p_type text, p_stakes text, p_new_type text, p_new_stakes text, p_new_label text
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  old_key text[] := commander_waitlist_game_key(p_type,p_stakes);
  new_key text[] := commander_waitlist_game_key(p_new_type,p_new_stakes);
  same_game boolean;
  new_type text;
  new_stakes text := btrim(coalesce(p_new_stakes,''));
  new_label text := btrim(coalesce(p_new_label,''));
  signer_name text;
  board jsonb;
  renamed_board jsonb;
  listed boolean;
  game_ids uuid[];
  renamed_games integer := 0;
  renamed_tables integer := 0;
  renamed_waiting integer := 0;
  answer jsonb;
begin
  if p_key is null or old_key[1]='' then
    raise exception using errcode='P0400',message='Choose a waitlist game.';
  end if;
  if new_key[1]='' or new_label='' then
    raise exception using errcode='P0400',message='Enter a name for the game.';
  end if;
  same_game := old_key=new_key;
  -- Both game locks, always in the same order, so a rename and a merge cannot wait on each other.
  if old_key::text <= new_key::text then
    perform commander_waitlist_game_lock(p_venue,p_type,p_stakes);
    perform commander_waitlist_game_lock(p_venue,p_new_type,p_new_stakes);
  else
    perform commander_waitlist_game_lock(p_venue,p_new_type,p_new_stakes);
    perform commander_waitlist_game_lock(p_venue,p_type,p_stakes);
  end if;
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_rename',
    jsonb_build_object('from',old_key,'to',new_key,'label',new_label,'stakes',new_stakes,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;

  insert into commander_venue_settings(venue_id) values(p_venue) on conflict(venue_id) do nothing;
  select coalesce(desk_customization->'gameTypes','[]'::jsonb) into board
    from commander_venue_settings where venue_id=p_venue for update;
  board := coalesce(board,'[]'::jsonb);

  -- Tables before games, as in the floor transactions.
  perform t.id from commander_tables t
    where t.venue_id=p_venue and t.tournament_id is null and t.mode is distinct from 'tournament'
      and t.table_purpose is distinct from 'tournament'
      and (commander_waitlist_game_key(t.game_type,t.stakes) in (old_key,new_key) or exists(
        select from commander_games g where g.venue_id=p_venue and (g.table_id=t.id or g.id=t.current_game_id)
          and g.status in ('waiting','running','breaking') and commander_waitlist_game_key(g.game_type,g.stakes) in (old_key,new_key)))
    order by t.id for update of t;
  perform g.id from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes) in (old_key,new_key)
    order by g.id for update of g;

  -- A name that already has a list or a table is another game: joining the two is a merge.
  if not same_game and (
    exists(select from jsonb_array_elements_text(board) label where commander_waitlist_label_key(label)=new_key)
    or exists(select from commander_games g where g.venue_id=p_venue and g.status in ('waiting','running','breaking')
      and (to_jsonb(g)->>'tournament_id') is null and commander_waitlist_game_key(g.game_type,g.stakes)=new_key)
    or exists(select from commander_tables t where t.venue_id=p_venue and t.current_game_id is not null
      and t.tournament_id is null and t.mode is distinct from 'tournament' and t.table_purpose is distinct from 'tournament'
      and commander_waitlist_game_key(t.game_type,t.stakes)=new_key)
    or exists(select from commander_waitlist w where w.venue_id=p_venue and w.status in ('waiting','called')
      and commander_waitlist_game_key(w.game_type,w.stakes)=new_key and commander_cash_waitlist_row(w))
  ) then
    raise exception using errcode='P0409',message='That game is already on the board. Merge the two games instead.',detail='GAME_NAME_IN_USE';
  end if;

  select coalesce(array_agg(g.id),'{}'::uuid[]) into game_ids from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=old_key
      and not exists(select from commander_tables t where t.venue_id=p_venue and t.id=g.table_id
        and (t.tournament_id is not null or t.mode='tournament' or t.table_purpose='tournament'));
  -- A game in play is stored under a spelling the room can deal; an interest list keeps what was typed.
  new_type := case when cardinality(game_ids)>0 then commander_waitlist_game_spelling(p_venue,p_new_type)
    else lower(regexp_replace(btrim(p_new_type),'[[:space:]]+',' ','g')) end;

  -- The renamed game is open: neither name may stay on the closed list (a marker
  -- under the new name would refuse every waiting player the rename brings over).
  delete from commander_waitlist_closed_games where venue_id=p_venue and game_key in (old_key,new_key);

  -- The catalog trigger on commander_games refuses a type this room cannot deal (23514).
  update commander_games g set game_type=new_type, stakes=new_stakes where g.id=any(game_ids);
  get diagnostics renamed_games = row_count;
  update commander_tables t set game_type=new_type, stakes=new_stakes
    where t.venue_id=p_venue and t.tournament_id is null and t.mode is distinct from 'tournament'
      and t.table_purpose is distinct from 'tournament'
      and (commander_waitlist_game_key(t.game_type,t.stakes)=old_key or t.current_game_id=any(game_ids)
        or exists(select from commander_games g where g.id=any(game_ids) and g.table_id=t.id));
  get diagnostics renamed_tables = row_count;
  update commander_waitlist w set game_type=new_type, stakes=new_stakes
    where w.venue_id=p_venue and w.status in ('waiting','called')
      and commander_waitlist_game_key(w.game_type,w.stakes)=old_key
      and commander_cash_waitlist_row(w);
  get diagnostics renamed_waiting = row_count;

  select exists(select from jsonb_array_elements_text(board) label where commander_waitlist_label_key(label)=old_key) into listed;
  if renamed_games=0 and renamed_tables=0 and renamed_waiting=0 and not listed then
    raise exception using errcode='P0404',message='That game is no longer on the board. Refresh and try again.';
  end if;

  if listed then
    -- The new label takes the place of the first old one; a second spelling of the old name leaves the board.
    select coalesce(jsonb_agg(case when is_old then new_label else label end order by n),'[]'::jsonb) into renamed_board
      from (select label, n, commander_waitlist_label_key(label)=old_key as is_old,
              row_number() over (partition by commander_waitlist_label_key(label)=old_key order by n) as nth
            from jsonb_array_elements_text(board) with ordinality as labels(label,n)) rows
      where not (is_old and nth>1);
    update commander_venue_settings
      set desk_customization=jsonb_set(coalesce(desk_customization,'{}'::jsonb),'{gameTypes}',renamed_board), updated_at=clock_timestamp()
      where venue_id=p_venue;
  else
    renamed_board := board;
  end if;

  answer := jsonb_build_object('game_types',renamed_board,'game_type',new_type,'stakes',new_stakes,'label',new_label,
    'renamed_waiting',renamed_waiting,'renamed_tables',greatest(renamed_games,renamed_tables),
    'signed_by',p_signer,'signed_by_name',signer_name);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_game_renamed','waitlist','waitlist_game',new_label,
      jsonb_build_object('previous_game_type',btrim(p_type),'previous_stakes',btrim(p_stakes),'game_type',new_type,'stakes',new_stakes,
        'renamed_waiting',renamed_waiting,'renamed_tables',greatest(renamed_games,renamed_tables),'request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

create or replace function public.commander_waitlist_split_table(
  p_venue integer, p_key uuid, p_signer uuid, p_table integer, p_new_type text, p_new_stakes text, p_new_label text
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  new_key text[] := commander_waitlist_game_key(p_new_type,p_new_stakes);
  new_type text;
  new_stakes text := btrim(coalesce(p_new_stakes,''));
  new_label text := btrim(coalesce(p_new_label,''));
  old_key text[];
  seen record;
  physical commander_tables%rowtype;
  game commander_games%rowtype;
  active_games integer;
  signer_name text;
  board jsonb;
  remaining jsonb;
  relinked jsonb;
  main_table integer;
  feeders jsonb;
  waiting_kept integer := 0;
  home_game uuid;
  answer jsonb;
begin
  if p_key is null or p_table is null or p_table<1 then
    raise exception using errcode='P0400',message='Choose a table to split out.';
  end if;
  if new_key[1]='' or new_label='' then
    raise exception using errcode='P0400',message='Enter a name for the game.';
  end if;
  -- The table's game names the lock to take; it is read again under the lock.
  select g.game_type, g.stakes into seen from commander_tables t
    join commander_games g on g.venue_id=p_venue and g.table_id=t.id and g.status in ('waiting','running','breaking')
    where t.venue_id=p_venue and t.table_number=p_table order by g.created_at, g.id limit 1;
  if not found then
    -- A retry after the split game has since ended still gets its first answer.
    select r.result into answer from commander_floor_operation_receipts r
      where r.venue_id=p_venue and r.request_id=p_key and r.operation='waitlist_split' and r.result is not null
        and (r.intent->>'table')::integer=p_table and r.intent->'to'=to_jsonb(new_key) and r.intent->>'signer'=p_signer::text;
    if found then return answer || '{"replayed":true}'::jsonb; end if;
    if not exists(select from commander_tables where venue_id=p_venue and table_number=p_table) then
      raise exception using errcode='P0404',message='Table not found in this room.';
    end if;
    raise exception using errcode='P0409',message='That table is no longer running a game. Refresh and try again.',detail='SPLIT_TABLE_CHANGED';
  end if;
  old_key := commander_waitlist_game_key(seen.game_type,seen.stakes);
  if old_key::text <= new_key::text then
    perform commander_waitlist_game_lock(p_venue,seen.game_type,seen.stakes);
    perform commander_waitlist_game_lock(p_venue,p_new_type,p_new_stakes);
  else
    perform commander_waitlist_game_lock(p_venue,p_new_type,p_new_stakes);
    perform commander_waitlist_game_lock(p_venue,seen.game_type,seen.stakes);
  end if;
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_split',
    jsonb_build_object('table',p_table,'to',new_key,'label',new_label,'stakes',new_stakes,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;
  -- After the receipt: a retry of a finished split finds the table already under its new name.
  if old_key=new_key then
    raise exception using errcode='P0400',message='Enter a different name for the split table.';
  end if;

  insert into commander_venue_settings(venue_id) values(p_venue) on conflict(venue_id) do nothing;
  select coalesce(desk_customization->'gameTypes','[]'::jsonb) into board
    from commander_venue_settings where venue_id=p_venue for update;
  board := coalesce(board,'[]'::jsonb);

  -- Tables before games, as in the floor transactions.
  select * into physical from commander_tables where venue_id=p_venue and table_number=p_table for update;
  perform g.id from commander_games g
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and (g.table_id=physical.id or commander_waitlist_game_key(g.game_type,g.stakes) in (old_key,new_key))
    order by g.id for update of g;
  select count(*) into active_games from commander_games g
    where g.venue_id=p_venue and g.table_id=physical.id and g.status in ('waiting','running','breaking');
  select * into game from commander_games g
    where g.venue_id=p_venue and g.table_id=physical.id and g.status in ('waiting','running') and (to_jsonb(g)->>'tournament_id') is null;
  if active_games<>1 or game.id is null or physical.tournament_id is not null or physical.mode='tournament'
    or physical.table_purpose='tournament' or (physical.current_game_id is not null and physical.current_game_id<>game.id)
    or commander_waitlist_game_key(game.game_type,game.stakes)<>old_key then
    raise exception using errcode='P0409',message='That table is no longer running a game. Refresh and try again.',detail='SPLIT_TABLE_CHANGED';
  end if;
  if not exists(select from commander_games g where g.venue_id=p_venue and g.id<>game.id and g.table_id is not null
      and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=old_key) then
    raise exception using errcode='P0409',message='This game runs on one table. Rename the game instead.',detail='SPLIT_NEEDS_TWO_TABLES';
  end if;
  if exists(select from jsonb_array_elements_text(board) label where commander_waitlist_label_key(label)=new_key)
    or exists(select from commander_games g where g.venue_id=p_venue and g.status in ('waiting','running','breaking')
      and (to_jsonb(g)->>'tournament_id') is null and commander_waitlist_game_key(g.game_type,g.stakes)=new_key)
    or exists(select from commander_tables t where t.venue_id=p_venue and t.current_game_id is not null
      and t.tournament_id is null and t.mode is distinct from 'tournament' and t.table_purpose is distinct from 'tournament'
      and commander_waitlist_game_key(t.game_type,t.stakes)=new_key)
    or exists(select from commander_waitlist w where w.venue_id=p_venue and w.status in ('waiting','called')
      and commander_waitlist_game_key(w.game_type,w.stakes)=new_key and commander_cash_waitlist_row(w)) then
    raise exception using errcode='P0409',message='That game is already on the board. Merge the two games instead.',detail='GAME_NAME_IN_USE';
  end if;
  -- A called player holds a seat at this table for the game they asked for.
  if exists(select from commander_waitlist w where w.venue_id=p_venue and w.status='called' and commander_cash_waitlist_row(w)
      and commander_waitlist_game_key(w.game_type,w.stakes)=old_key
      and (w.game_id=game.id or (to_jsonb(w)->>'called_table_number')::integer=p_table)) then
    raise exception using errcode='P0409',message='Seat or release the players called to this table before splitting it.',detail='SPLIT_TABLE_HAS_CALLS';
  end if;

  -- The feeder links of the split table: the tables that fed it attach to the table it fed.
  with moved as (
    update commander_games c set parent_game_id=game.parent_game_id, is_must_move=(game.parent_game_id is not null)
      where c.venue_id=p_venue and c.parent_game_id=game.id and c.status in ('waiting','running','breaking')
      returning c.table_id
  )
  select coalesce(jsonb_agg(t.table_number order by t.table_number),'[]'::jsonb) into relinked
    from moved join commander_tables t on t.id=moved.table_id and t.venue_id=p_venue;

  new_type := commander_waitlist_game_spelling(p_venue,p_new_type);
  delete from commander_waitlist_closed_games where venue_id=p_venue and game_key=new_key;
  -- The catalog trigger on commander_games refuses a type this room cannot deal (23514).
  update commander_games set game_type=new_type, stakes=new_stakes, is_must_move=false, parent_game_id=null where id=game.id;
  update commander_tables set game_type=new_type, stakes=new_stakes where id=physical.id;

  -- Everyone waiting stays with the original game; an entry tied to this table follows that game's oldest table.
  select g.id into home_game from commander_games g
    where g.venue_id=p_venue and g.id<>game.id and g.table_id is not null and g.status in ('waiting','running','breaking')
      and (to_jsonb(g)->>'tournament_id') is null and commander_waitlist_game_key(g.game_type,g.stakes)=old_key
    order by (g.parent_game_id is not null), g.created_at, g.id limit 1;
  update commander_waitlist w set game_id=home_game
    where w.venue_id=p_venue and w.status='waiting' and w.game_id=game.id
      and commander_waitlist_game_key(w.game_type,w.stakes)=old_key;
  select count(*) into waiting_kept from commander_waitlist w
    where w.venue_id=p_venue and w.status in ('waiting','called')
      and commander_waitlist_game_key(w.game_type,w.stakes)=old_key and commander_cash_waitlist_row(w);

  if jsonb_array_length(board)<60 then
    board := board || jsonb_build_array(new_label);
    update commander_venue_settings
      set desk_customization=jsonb_set(coalesce(desk_customization,'{}'::jsonb),'{gameTypes}',board), updated_at=clock_timestamp()
      where venue_id=p_venue;
  end if;

  select coalesce(jsonb_agg(t.table_number order by t.table_number),'[]'::jsonb) into remaining
    from commander_games g join commander_tables t on t.id=g.table_id and t.venue_id=p_venue
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and (to_jsonb(g)->>'tournament_id') is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=old_key;
  select coalesce(jsonb_agg(t.table_number order by t.table_number),'[]'::jsonb) into feeders
    from commander_games g join commander_tables t on t.id=g.table_id and t.venue_id=p_venue
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and g.is_must_move is true and g.parent_game_id is not null
      and commander_waitlist_game_key(g.game_type,g.stakes)=old_key;
  select t.table_number into main_table from commander_games g join commander_tables t on t.id=g.table_id and t.venue_id=p_venue
    where g.venue_id=p_venue and g.status in ('waiting','running','breaking') and g.parent_game_id is null
      and commander_waitlist_game_key(g.game_type,g.stakes)=old_key
      and exists(select from commander_games c where c.venue_id=p_venue and c.parent_game_id=g.id and c.is_must_move is true
        and c.status in ('waiting','running','breaking'))
    order by g.created_at, g.id limit 1;

  answer := jsonb_build_object('game_types',board,'game_type',new_type,'stakes',new_stakes,'label',new_label,
    'table_number',p_table,'game_id',game.id,'from_game_type',game.game_type,'from_stakes',game.stakes,
    'remaining_tables',remaining,'relinked_tables',relinked,'main_table',main_table,'feeder_tables',feeders,
    'waiting_kept',waiting_kept,'signed_by',p_signer,'signed_by_name',signer_name);
  insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
    values(p_venue,p_signer,'staff',signer_name,'waitlist_table_split','waitlist','waitlist_game',new_label,
      jsonb_build_object('table_number',p_table,'game_id',game.id,'previous_game_type',game.game_type,'previous_stakes',game.stakes,
        'game_type',new_type,'stakes',new_stakes,'relinked_tables',relinked,'request_id',p_key));
  update commander_floor_operation_receipts set result=answer where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;

revoke all on function public.commander_waitlist_game_spelling(integer,text) from public,anon,authenticated;
revoke all on function public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.commander_waitlist_game_spelling(integer,text) to service_role;
grant execute on function public.commander_waitlist_rename_game(integer,uuid,uuid,text,text,text,text,text) to service_role;
grant execute on function public.commander_waitlist_split_table(integer,uuid,uuid,integer,text,text,text) to service_role;
commit;
