-- @live-proof: (to_regprocedure('public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid)') IS NOT NULL AND has_function_privilege('service_role','public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid)','EXECUTE'))
begin;
set local lock_timeout = '2s';

create or replace function public.commander_waitlist_open_game(
  p_venue integer, p_key uuid, p_signer uuid, p_type text, p_stakes text, p_label text, p_table integer, p_floor_key uuid
) returns jsonb language plpgsql set search_path = public,pg_temp as $$
declare
  room commander_venue_settings%rowtype;
  physical commander_tables%rowtype;
  signer_name text;
  board jsonb;
  configured boolean;
  reopened integer;
  opened jsonb;
  answer jsonb;
  game_key text[] := commander_waitlist_game_key(p_type,p_stakes);
begin
  perform commander_waitlist_game_lock(p_venue,p_type,p_stakes);
  select coalesce(nullif(display_name,''),role) into signer_name from commander_staff
    where id=p_signer and venue_id=p_venue and is_active is true for share;
  if not found then raise exception using errcode='P0403',message='Staff Access Required'; end if;
  if not exists(select from poker_venues where id=p_venue and commander_enabled) then
    raise exception using errcode='P0403',message='Commander is unavailable at this venue.';
  end if;
  answer := commander_floor_begin(p_venue,p_key,'waitlist_open',
    jsonb_build_object('game',game_key,'label',p_label,'table',p_table,'signer',p_signer));
  if answer is not null then return answer || '{"replayed":true}'::jsonb; end if;

  insert into commander_venue_settings(venue_id) values(p_venue) on conflict(venue_id) do nothing;
  select * into strict room from commander_venue_settings where venue_id=p_venue for update;
  board := coalesce(room.desk_customization->'gameTypes','[]'::jsonb);
  select exists(select from jsonb_array_elements_text(board) row_label
    where commander_waitlist_label_key(row_label)=game_key) into configured;
  if not configured then
    if jsonb_array_length(board)>=60 then raise exception using errcode='P0409',message='The Interest List Supports Up To 60 Games'; end if;
    board := board || jsonb_build_array(p_label);
    update commander_venue_settings set desk_customization=jsonb_set(coalesce(desk_customization,'{}'::jsonb),'{gameTypes}',board),
      updated_at=clock_timestamp() where venue_id=p_venue;
  end if;
  delete from commander_waitlist_closed_games where venue_id=p_venue and commander_waitlist_closed_games.game_key=commander_waitlist_game_key(p_type,p_stakes);
  get diagnostics reopened = row_count;
  if p_table is not null then
    select * into physical from commander_tables where venue_id=p_venue and table_number=p_table for update;
    if not found then
      if room.max_tables>0 and (select count(*) from commander_tables where venue_id=p_venue)>=room.max_tables then
        raise exception using errcode='P0409',message='This Room Has Reached Its Table Limit';
      end if;
      insert into commander_tables(venue_id,table_number,table_name,max_seats,status,features)
        values(p_venue,p_table,'Table '||p_table,coalesce(room.default_seats_per_table,9),'available','{}')
        returning * into physical;
    end if;
    opened := commander_floor_open(p_venue,p_floor_key,jsonb_build_object('table_id',physical.id,
      'game_type',regexp_replace(lower(p_type),'[[:space:]]+','_','g'),'stakes',p_stakes,
      'max_players',least(10,coalesce(physical.max_seats,9))));
  end if;

  answer := jsonb_build_object('game_types',board,'already_open',configured and reopened=0 and p_table is null,
    'table_number',p_table,'game_id',opened->'game'->'id','signed_by',p_signer,'signed_by_name',signer_name);
  if not configured or reopened>0 or p_table is not null then
    insert into commander_audit_logs(venue_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,metadata)
      values(p_venue,p_signer,'staff',signer_name,'waitlist_game_opened','waitlist','waitlist_game',p_label,
        jsonb_build_object('game_type',p_type,'stakes',p_stakes,'table_number',p_table,'request_id',p_key));
  end if;
  update commander_floor_operation_receipts set result=answer
    where venue_id=p_venue and request_id=p_key;
  return answer;
end $$;
revoke all on function public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.commander_waitlist_open_game(integer,uuid,uuid,text,text,text,integer,uuid) to service_role;
commit;
