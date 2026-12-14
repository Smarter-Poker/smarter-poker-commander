-- @live-proof: to_regclass('public.commander_chest_draws') is not null and to_regprocedure('public.commander_chest_action(uuid,integer,uuid,text,text,integer,jsonb,timestamp with time zone)') is not null and to_regprocedure('public.commander_consolidate_tables(uuid,integer,integer)') is not null and to_regprocedure('public.commander_league_no_show(uuid,integer,uuid,uuid,jsonb)') is not null
SET LOCAL lock_timeout = '2s';
-- The TD may present a recorded knockout. Only the database knows the sealed choices.
create table public.commander_chest_draws (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.commander_tournaments(id) on delete cascade,
  loser uuid not null, winner uuid not null, table_number integer not null, seat_number integer not null,
  created_at timestamptz not null default clock_timestamp(),
  opened_at timestamptz, opened_by text, choices jsonb, picked integer check (picked between 1 and 3),
  revealed_at timestamptz, job_id uuid, unique(tournament_id, loser), check(winner <> loser)
);
alter table public.commander_chest_draws enable row level security;
revoke all on public.commander_chest_draws from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.commander_chest_draws to service_role;
create index commander_chest_winners on public.commander_chest_draws(tournament_id,winner) where picked is null;

create function public.commander_chest_knockout() returns trigger language plpgsql
set search_path = pg_catalog, public as $$
declare t public.commander_tournaments%rowtype; w public.commander_tournament_entries%rowtype; lvl integer; available bigint; gate text;
begin
  if tg_op='INSERT' then
    -- The linked event can be repriced between the eligibility check and the seeding RPC.
    if new.metadata->>'registration_source'='freeroll_qualifier' or new.metadata ? 'league_qualifier_of' then
      perform 1 from public.commander_tournaments where id=new.tournament_id
        and buyin_amount=0 and buyin_fee=0
        and (not (new.metadata ? 'league_qualifier_of') or status in ('scheduled','registration','registering')) for share;
      if not found then raise exception 'Paid tournament entries require the cage'; end if;
    end if;
    if new.metadata ? 'source_satellite_id' and new.metadata->>'satellite_seat_awarded'='true' then
      perform 1 from public.commander_tournaments target
        join public.commander_tournaments source on source.id=(new.metadata->>'source_satellite_id')::uuid
          and source.venue_id=target.venue_id and source.tournament_type='satellite'
        where target.id=new.tournament_id and target.id<>source.id and target.buyin_amount=0 and target.buyin_fee=0
          and target.status in ('scheduled','registration','registering') and target.tournament_type<>'mystery_bounty'
        for share of target,source;
      if not found then raise exception 'Redeem the satellite voucher at the cage'; end if;
    end if;
    if new.metadata->>'payment_pending_at_cage'='true' and new.status not in ('registered','alternate')
      then raise exception 'Complete payment at the cage before play'; end if;
    return new;
  end if;
  -- An intervening cage payment or cancellation wins over a stale prize edit.
  if (new.payout_amount is distinct from old.payout_amount or new.payout_position is distinct from old.payout_position)
      and (old.paid_at is not null or old.payout_status='paid' or
           (old.status in ('cashed','cancelled') and new.status=old.status) or
           exists(select 1 from public.commander_cash_transactions c where c.tournament_id=old.tournament_id
             and c.type='cash_out' and c.voided_at is null and split_part(c.idempotency_key,':',1)='tournament-payout' and split_part(c.idempotency_key,':',2)=old.id::text))
    then raise exception 'Reconcile the settled payout with the cage first'; end if;
  -- A kiosk reservation has an entry ID and a starting stack before any payment.
  -- Check the original flag too, including concurrent verification with stale metadata.
  if (old.metadata->>'payment_pending_at_cage'='true' or new.metadata->>'payment_pending_at_cage'='true')
     and (new.status in ('active','seated','eliminated','winner','cashed') or new.paid_at is not null or new.payout_status='paid')
    then raise exception 'Complete payment at the cage before play'; end if;
  if new.status is not distinct from old.status and new.paid_at is not distinct from old.paid_at
     and new.payout_status is not distinct from old.payout_status then return new; end if;
  select * into t from public.commander_tournaments where id=new.tournament_id;
  if t.tournament_type is distinct from 'mystery_bounty' then return new; end if;
  if (new.paid_at is not null or new.payout_status='paid' or new.status in ('cashed','cancelled')) and
      exists(select 1 from public.commander_chest_draws where tournament_id=t.id and winner=new.id and picked is null)
    then raise exception 'Finish pending mystery draws before payment'; end if;
  if old.status='eliminated' and new.status not in ('eliminated','cashed') then
    if exists(select 1 from public.commander_chest_draws where tournament_id=t.id and loser=new.id and picked is not null)
      then raise exception 'An awarded mystery bounty requires cage reconciliation'; end if;
    delete from public.commander_chest_draws where tournament_id=t.id and loser=new.id and picked is null;
  end if;
  if new.status='eliminated' and old.status in ('registered','active','seated') then
    -- Serialize reservations with configuration, the reveal and other knockouts.
    select * into t from public.commander_tournaments where id=new.tournament_id for update;
    if t.tournament_type is distinct from 'mystery_bounty' or
       t.status not in ('running','paused','final_table','break','hand_for_hand') or
       (t.settings#>>'{mystery_bounty,enabled}') is distinct from 'true' then return new; end if;
    lvl := coalesce(t.current_level,0)+1;
    if jsonb_typeof(t.blind_structure)='array' then
      select greatest(1,count(*)) into lvl from jsonb_array_elements(t.blind_structure) with ordinality s(v,n)
       where n<=coalesce(t.current_level,0)+1 and coalesce(v->>'is_break','false')<>'true';
    end if;
    -- Evaluate before this elimination. The bubble bust itself is not in the money.
    gate:=coalesce(t.settings->>'mystery_bounty_activation_mode',t.settings->>'mystery_bounty_activation_gate',
      t.settings->>'mystery_bounty_activation',t.settings#>>'{mystery_bounty,activation_mode}','level');
    if gate='day2' then
      if coalesce(t.current_day,1)<2 then return new; end if;
    elsif gate='itm' then
      if coalesce(t.players_remaining,0)<1 or t.players_remaining>coalesce(t.paying_places,0) then return new; end if;
    elsif gate='level' then
      if lvl<coalesce((t.settings->>'mystery_bounty_activation_level')::int,
                       (t.settings#>>'{mystery_bounty,active_from_level}')::int,1) then return new; end if;
    elsif gate<>'immediate' then raise exception 'Check the mystery bounty activation setting';
    end if;
    select coalesce(sum((tier->>'total_count')::integer-coalesce((tier->>'drawn_count')::integer,0)),0)
      into available from jsonb_array_elements(t.settings#>'{mystery_bounty,tiers}') tier;
    if available <= (select count(*) from public.commander_chest_draws where tournament_id=t.id and picked is null)
      then return new; end if;
    select * into w from public.commander_tournament_entries where id=new.eliminated_by
      and id<>old.id and tournament_id=t.id and table_number=old.table_number and seat_number is not null
      and status in ('active','seated') and (metadata->>'payment_pending_at_cage') is distinct from 'true' for update;
    if not found then raise exception 'Select the winning player at the same table'; end if;
    insert into public.commander_chest_draws(tournament_id,loser,winner,table_number,seat_number)
      values(t.id,old.id,w.id,old.table_number,w.seat_number);
  end if;
  return new;
end $$;
revoke all on function public.commander_chest_knockout() from public,anon,authenticated;
create trigger commander_chest_knockout before insert or update of status,paid_at,payout_status,payout_amount,payout_position on public.commander_tournament_entries
for each row execute function public.commander_chest_knockout();

-- Only the dedicated manager configuration and draw transaction own this
-- part of settings, including before any knockout has occurred.
create function public.commander_preserve_chests() returns trigger language plpgsql
set search_path = pg_catalog, public as $$
begin
  if tg_op='INSERT' then
    if new.settings ? 'mystery_bounty' then new.settings:=new.settings-'mystery_bounty'; end if;
    return new;
  end if;
  if new.tournament_type='mystery_bounty' and old.tournament_type is distinct from new.tournament_type and
     exists(select 1 from public.commander_tournament_entries where tournament_id=old.id)
    then raise exception 'Choose mystery bounty before registration'; end if;
  if old.tournament_type='mystery_bounty' and new.tournament_type is distinct from old.tournament_type and
     exists(select 1 from public.commander_chest_draws where tournament_id=old.id)
    then raise exception 'Resolve mystery bounty awards first'; end if;
  if new.settings->'mystery_bounty' is distinct from old.settings->'mystery_bounty' and
    coalesce(current_setting('commander.chest_write',true),'')<>old.id::text then
    if old.settings ? 'mystery_bounty' then
      if jsonb_typeof(new.settings) is distinct from 'object' then new.settings:='{}'; end if;
      new.settings:=jsonb_set(new.settings,'{mystery_bounty}',old.settings->'mystery_bounty');
    elsif new.settings ? 'mystery_bounty' then new.settings:=new.settings-'mystery_bounty'; end if;
  end if;
  return new;
end $$;
revoke all on function public.commander_preserve_chests() from public,anon,authenticated;
create trigger commander_preserve_chests before insert or update of settings,tournament_type on public.commander_tournaments
for each row execute function public.commander_preserve_chests();

create function public.commander_chest_action(p_event uuid, p_venue integer, p_draw uuid, p_action text,
  p_actor text, p_pick integer default null, p_config jsonb default null, p_version timestamptz default null)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare t public.commander_tournaments%rowtype; d public.commander_chest_draws%rowtype;
  w public.commander_tournament_entries%rowtype; pool jsonb; tiers jsonb; prize jsonb; record_data jsonb;
  inventory bigint; funded numeric; cost numeric; slice numeric; job uuid; stamp timestamptz:=clock_timestamp();
  club text; logo text; loss text; slot int; paid_participants integer;
begin
  select * into t from public.commander_tournaments where id=p_event and venue_id=p_venue
    and tournament_type='mystery_bounty' and status<>'cancelled' for update;
  if not found then raise exception 'Mystery bounty tournament required'; end if;
  pool:=coalesce(t.settings->'mystery_bounty','{}');
  if p_action='configure' then
    if t.updated_at is distinct from p_version then raise exception 'Refresh before saving'; end if;
    if jsonb_array_length(coalesce(pool->'draws','[]'))>0 or
       exists(select 1 from jsonb_array_elements(pool->'tiers') x where (x->>'drawn_count')::int>0) or
       exists(select 1 from public.commander_chest_draws where tournament_id=t.id and opened_at is not null)
      then raise exception 'The prize pool is locked after the first draw'; end if;
    pool:=case when pool->>'vault_locked'='true' then p_config || '{"vault_locked":true}'::jsonb else p_config end;
  elsif p_action in ('lock_vault','unlock_vault') then
    if t.updated_at is distinct from p_version then raise exception 'Refresh before changing the vault'; end if;
    if pool->>'enabled' is distinct from 'true' then raise exception 'Configure mystery bounty prizes in Payouts'; end if;
    -- Pausing presentation never cancels earned tickets or changes level eligibility.
    if p_action='lock_vault' and exists(select 1 from public.commander_chest_draws
        where tournament_id=t.id and picked is null and opened_at>clock_timestamp()-interval '3 minutes')
      then raise exception 'Finish the live draw before locking the vault'; end if;
    pool:=jsonb_set(pool,'{vault_locked}',to_jsonb(p_action='lock_vault'));
    perform set_config('commander.chest_write',t.id::text,true);
    update public.commander_tournaments set settings=jsonb_set(settings,'{mystery_bounty}',pool),updated_at=stamp where id=t.id;
    perform set_config('commander.chest_write','',true);
    return jsonb_build_object('locked',p_action='lock_vault','updated_at',stamp);
  elsif p_action in ('open','pick') then
    select * into d from public.commander_chest_draws where tournament_id=t.id and id=p_draw for update;
    if not found then raise exception 'Verified knockout required'; end if;
    if d.picked is not null then
      if p_action='pick' and d.picked=p_pick then return jsonb_build_object('id',d.id,'job_id',d.job_id,'replayed',true); end if;
      raise exception 'Prize already awarded';
    end if;
    if pool->>'vault_locked'='true' then raise exception 'Unlock the vault in Clock Controls'; end if;
    if exists(select 1 from public.commander_chest_draws where tournament_id=t.id and id<>d.id and
       ((picked is null and opened_at>stamp-interval '3 minutes') or revealed_at>stamp-interval '12 seconds'))
      then raise exception 'A draw is already on screen'; end if;
    select player_name into loss from public.commander_tournament_entries
      where id=d.loser and tournament_id=t.id and eliminated_by=d.winner and status in ('eliminated','cashed') for update;
    if not found then raise exception 'Knockout has changed'; end if;
    select * into w from public.commander_tournament_entries where tournament_id=t.id and id=d.winner for update;
    if not found or w.paid_at is not null or w.payout_status='paid' or w.status in ('cancelled','cashed')
      then raise exception 'Check winner with the cage'; end if;
  else raise exception 'Invalid draw action'; end if;
  tiers:=pool->'tiers';
  if coalesce(pool->>'enabled','false')<>'true' or coalesce(jsonb_array_length(tiers),0)=0
    then raise exception 'Configure mystery bounty prizes in Payouts'; end if;
  select sum((v->>'total_count')::bigint),sum((v->>'total_count')::numeric*(v->>'amount')::numeric)
    into inventory,cost from jsonb_array_elements(tiers) v;
  if inventory not between 1 and 10000 or cost<=0 or exists(
    select 1 from jsonb_array_elements(tiers) x where (x->>'amount')::numeric<=0 or (x->>'total_count')::int<1 or
    coalesce((x->>'drawn_count')::int,0) not between 0 and (x->>'total_count')::int)
    then raise exception 'Invalid envelope counts'; end if;
  if p_action='configure' then
    if inventory < (select count(*) from public.commander_chest_draws where tournament_id=t.id and picked is null)
      then raise exception 'Keep enough prizes for pending draws'; end if;
    perform set_config('commander.chest_write',t.id::text,true);
    update public.commander_tournaments set settings=jsonb_set(coalesce(settings,'{}'),'{mystery_bounty}',pool),updated_at=stamp where id=t.id;
    perform set_config('commander.chest_write','',true);
    return jsonb_build_object('updated_at',stamp);
  end if;
  slice:=least(coalesce(t.bounty_amount,0),coalesce(t.buyin_amount,0));
  -- total_invested is filled even on unpaid reservations. Count only
  -- linked, non-voided buy-ins and rebuys from this tournament and venue.
  with paid as (
    select right(notes,42) as entry_ref,
      bool_or(notes like 'Tournament:%' and amount>=t.buyin_amount+coalesce(t.buyin_fee,0)) as bought_in,
      count(*) filter(where notes like 'Tournament Rebuy:%' and amount>=t.rebuy_amount) as rebuys
    from public.commander_cash_transactions
    where tournament_id=t.id and venue_id=t.venue_id and type='buy_in' and voided_at is null
    group by right(notes,42)
  )
  select coalesce(sum(slice+least(coalesce(e.rebuy_count,0),p.rebuys)*least(slice,coalesce(t.rebuy_amount,0))),0),
    count(*) filter (where e.id in (d.loser,d.winner))
    into funded,paid_participants from public.commander_tournament_entries e
    join paid p on p.entry_ref='(ID: '||e.id::text||')' and p.bought_in
    where e.tournament_id=t.id and e.status<>'cancelled'
      and (e.metadata->>'payment_pending_at_cage') is distinct from 'true';
  -- The pool can be fully funded by other players even when a participant's receipt was voided.
  if paid_participants<>2 then raise exception 'Confirm both buy-ins with the cage'; end if;
  if cost>funded or t.settings#>>'{bounty,on_top}'='true' then raise exception 'Prize pool exceeds collected bounty funds'; end if;
  if p_action='open' then
    if d.choices is null then
      -- Each remaining physical envelope has an independent cryptographic sort key.
      select jsonb_agg(idx order by r) into d.choices from (
        select (n-1)::int idx,gen_random_uuid() r from jsonb_array_elements(tiers) with ordinality a(v,n)
        cross join lateral generate_series(1,(v->>'total_count')::int-coalesce((v->>'drawn_count')::int,0))
        order by r limit 3
      ) sealed;
      if d.choices is null then raise exception 'No remaining prizes'; end if;
    end if;
    -- A timed-out sealed round stays first. Reopening never rerolls its choices.
    if pool->>'vault_locked'='true' then raise exception 'Unlock the vault in Clock Controls'; end if;
    if exists(select 1 from public.commander_chest_draws where tournament_id=t.id and id<>d.id and picked is null and choices is not null)
      then raise exception 'Resume the unfinished draw first'; end if;
    update public.commander_chest_draws set choices=d.choices,opened_at=stamp,opened_by=p_actor where id=d.id;
    return jsonb_build_object('id',d.id);
  end if;
  if p_pick is null or p_pick not between 1 and 3 or d.choices is null or d.opened_at<=stamp-interval '3 minutes'
    then raise exception 'Reopen this draw before choosing'; end if;
  -- With only one or two envelopes, all three buttons still win. A missing alternative stays empty.
  slot:=case when jsonb_array_length(d.choices)<3 then 0 else p_pick-1 end;
  prize:=tiers->((d.choices->>slot)::int);
  if coalesce((prize->>'drawn_count')::int,0)>=(prize->>'total_count')::int then raise exception 'Prize no longer available'; end if;
  record_data:=jsonb_build_object('id',d.id,'winner_entry_id',w.id,'winner_name',w.player_name,'eliminated_player_name',loss,
    'tier_id',prize->>'id','amount_usd',(prize->>'amount')::numeric,'label',prize->>'label','table_number',d.table_number,
    'drawn_at',stamp,'drawn_by',p_actor,'chest',p_pick);
  prize:=prize||jsonb_build_object('drawn_count',coalesce((prize->>'drawn_count')::int,0)+1,
    'remaining_count',(prize->>'total_count')::int-coalesce((prize->>'drawn_count')::int,0)-1);
  tiers:=jsonb_set(tiers,array[d.choices->>slot],prize);
  pool:=pool||jsonb_build_object('tiers',tiers,'updated_at',stamp,'draws',jsonb_build_array(record_data)||coalesce(pool->'draws','[]'));
  update public.commander_tournament_entries set bounty_winnings=coalesce(bounty_winnings,0)+(prize->>'amount')::numeric,
    metadata=jsonb_set(coalesce(metadata,'{}'),'{mystery_bounty_draw_ids}',coalesce(metadata->'mystery_bounty_draw_ids','[]')||jsonb_build_array(d.id))
    where id=w.id and tournament_id=t.id;
  perform set_config('commander.chest_write',t.id::text,true);
  update public.commander_tournaments set settings=jsonb_set(coalesce(settings,'{}'),'{mystery_bounty}',pool),updated_at=stamp where id=t.id;
  perform set_config('commander.chest_write','',true);
  select name,logo_url into club,logo from public.poker_venues where id=t.venue_id;
  insert into public.commander_print_jobs(venue_id,tournament_id,job_type,status,title,payload,receipt_count,source,table_number)
    values(t.venue_id,t.id,'custom','queued','Mystery Bounty Claim',jsonb_build_object('receipts',jsonb_build_array(jsonb_build_object(
      'receipt_kind','cashier_receipt','venue_name',club,'venue_logo_url',logo,'title','MYSTERY BOUNTY','copyLabel','PLAYER COPY',
      'lines',jsonb_build_array(jsonb_build_object('label','Tournament','value',t.name),jsonb_build_object('label','Player','value',w.player_name),
      jsonb_build_object('label','Table / Seat','value',d.table_number||' / '||d.seat_number),jsonb_build_object('label','Bounty','value','$'||(prize->>'amount')),
      jsonb_build_object('label','Reference','value',d.id),jsonb_build_object('label','Awarded','value',stamp)),
      'footer',jsonb_build_array('Credited to tournament winnings. Verify at cage.')))),1,'mystery_bounty',d.table_number)
    returning id into job;
  update public.commander_chest_draws set picked=p_pick,revealed_at=stamp,job_id=job,
    choices=(select jsonb_agg((tiers->(v::int)->>'amount')::numeric order by n) from jsonb_array_elements_text(d.choices) with ordinality a(v,n))
    where id=d.id;
  return jsonb_build_object('id',d.id,'job_id',job,'draw',record_data);
end $$;
revoke all on function public.commander_chest_action(uuid,integer,uuid,text,text,integer,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.commander_chest_action(uuid,integer,uuid,text,text,integer,jsonb,timestamptz) to service_role;

-- Only occupied tables are destinations. Empty tables held for future intake
-- remain assigned. Never split a table across multiple independent HTTP writes.
create function public.commander_consolidate_tables(p_event uuid,p_venue integer,p_vacated integer default null)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare t public.commander_tournaments%rowtype; player public.commander_tournament_entries%rowtype;
  source_no int; dest int; target int; moves jsonb:='[]'; receipts jsonb:='[]'; job uuid;
  club text; logo text; change jsonb; stamp timestamptz:=clock_timestamp();
begin
  select * into t from public.commander_tournaments where id=p_event and venue_id=p_venue for update;
  if not found or t.status not in ('running','paused','break') or t.settings#>>'{clock_state,hand_for_hand}'='true'
    then return null; end if;
  perform 1 from public.commander_tables where venue_id=p_venue and tournament_id=p_event and mode='tournament'
    order by table_number for update;
  perform 1 from public.commander_tournament_entries where tournament_id=p_event and status in ('seated','active','registered')
    order by id for update;
  if exists(select 1 from public.commander_tournament_entries e left join public.commander_tables b
      on b.tournament_id=p_event and b.venue_id=p_venue and b.table_number=e.table_number and b.mode='tournament'
      where e.tournament_id=p_event and e.status in ('active','seated','registered')
      and (e.seat_number is null or b.max_seats is null or e.seat_number not between 1 and b.max_seats))
    then return null; end if;
  with counts as (
    select b.table_number,b.max_seats,count(e.id) as seated from public.commander_tables b
      left join public.commander_tournament_entries e on e.tournament_id=p_event and e.table_number=b.table_number
        and e.status in ('active','seated','registered')
      where b.tournament_id=p_event and b.venue_id=p_venue and b.mode='tournament'
      group by b.table_number,b.max_seats having count(e.id)>0 or b.table_number=p_vacated
  )
  select c.table_number into source_no from counts c
    where (select sum(o.max_seats-o.seated) from counts o where o.table_number<>c.table_number and o.seated>0)>=c.seated
    order by c.seated,gen_random_uuid() limit 1;
  if source_no is null then return null; end if;
  select name,logo_url into club,logo from public.poker_venues where id=p_venue;
  for player in select * from public.commander_tournament_entries
    where tournament_id=p_event and table_number=source_no and status in ('active','seated','registered')
    order by gen_random_uuid()
  loop
    with targets as (
      select b.table_number,b.max_seats,array_agg(e.seat_number) as seats from public.commander_tables b
        join public.commander_tournament_entries e on e.tournament_id=p_event and e.table_number=b.table_number
          and e.status in ('active','seated','registered')
        where b.tournament_id=p_event and b.venue_id=p_venue and b.mode='tournament' and b.table_number<>source_no
        group by b.table_number,b.max_seats
    )
    select r.table_number,s into strict dest,target from targets r cross join lateral generate_series(1,r.max_seats) s
      where not(s=any(r.seats)) order by cardinality(r.seats),gen_random_uuid() limit 1;
    update public.commander_tournament_entries set table_number=dest,seat_number=target,
      metadata=coalesce(metadata,'{}')||jsonb_build_object('last_moved_at',stamp,'move_reason','auto_table_break',
        'last_moved_from',jsonb_build_object('table',source_no,'seat',player.seat_number))
      where tournament_id=p_event and id=player.id and table_number=source_no and seat_number=player.seat_number;
    if not found then raise exception 'Seat changed'; end if;
    change:=jsonb_build_object('entry_id',player.id,'player_name',player.player_name,'from_table',source_no,
      'from_seat',player.seat_number,'to_table',dest,'to_seat',target,'chips',player.current_chips);
    moves:=moves||jsonb_build_array(change);
    receipts:=receipts||jsonb_build_array(change||jsonb_build_object('venue_name',club,'venue_logo_url',logo,
       'tournament_name',t.name,'buyin_amount',t.buyin_amount,'timestamp',stamp));
  end loop;
  if exists(select 1 from public.commander_tournament_entries where tournament_id=p_event and table_number=source_no
    and status in ('active','seated','registered')) then raise exception 'Table is occupied'; end if;
  update public.commander_tables set mode='inactive',table_purpose=null,tournament_id=null,game_type=null,
    stakes=null,status='available',assigned_at=null,assigned_by=null
    where tournament_id=p_event and venue_id=p_venue and table_number=source_no and mode='tournament';
  if not found then raise exception 'Table changed'; end if;
  if jsonb_array_length(receipts)>0 then
    insert into public.commander_print_jobs(venue_id,tournament_id,job_type,status,title,payload,receipt_count,source,table_number)
      values(p_venue,p_event,'table_break','queued','Table '||source_no||' Seat Changes',
        jsonb_build_object('receipts',receipts,'broken_table',source_no),jsonb_array_length(receipts),'auto_break',source_no)
      returning id into job;
  end if;
  return jsonb_build_object('executed',true,'table_closed',true,'break_table',source_no,'players_moved',jsonb_array_length(moves),
      'moves',moves,'receipts',receipts,'print_job_id',job,'players_failed',0,'seat_collisions',0);
end $$;
revoke all on function public.commander_consolidate_tables(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.commander_consolidate_tables(uuid,integer,integer) to service_role;

-- A league alternate must never leave a half-completed seat change. The server
-- chooses the next eligible player. Recheck the event and original seat under lock.
create function public.commander_league_no_show(p_event uuid,p_venue integer,p_league uuid,p_entry uuid,p_alternate jsonb)
returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare
  gone public.commander_tournament_entries%rowtype;
  replacement jsonb;
  player uuid := (p_alternate->>'player_id')::uuid;
  member text := p_alternate->>'member_id';
  label text := btrim(p_alternate->>'player_name');
begin
  perform 1 from public.commander_tournaments
    where id=p_event and venue_id=p_venue and settings->>'league_championship_of'=p_league::text
      and buyin_amount=0 and buyin_fee=0 and status in ('scheduled','registration','registering') for update;
  if not found then return null; end if;
  select * into gone from public.commander_tournament_entries
    where id=p_entry and tournament_id=p_event and metadata->>'league_qualifier_of'=p_league::text
      and payment_method='comp' and status='seated' and paid_at is null and payout_status is distinct from 'paid'
      and table_number>0 and seat_number>0 for update;
  if not found then return null; end if;
  if p_alternate is not null then
    if nullif(label,'') is null or coalesce((p_alternate->>'chips')::integer,0)<1 or exists (
      select 1 from public.commander_tournament_entries e where e.tournament_id=p_event
        and (e.status<>'cancelled' or e.metadata->>'league_qualifier_of'=p_league::text)
        and (e.player_id=player or e.metadata->>'member_id'=member
          or (player is null and member is null and lower(btrim(e.player_name))=lower(label)))
    ) then return null; end if;
  end if;
  update public.commander_tournament_entries set status='cancelled', cancelled_at=clock_timestamp(),
    notes='League Final no-show' where id=gone.id;
  if not found then return null; end if;
  if p_alternate is not null then
    insert into public.commander_tournament_entries(tournament_id,player_id,player_name,registration_method,payment_method,
      status,table_number,seat_number,current_chips,metadata)
    values(p_event,player,label,'walk_in','comp','seated',gone.table_number,gone.seat_number,
      (p_alternate->>'chips')::integer,jsonb_strip_nulls(jsonb_build_object(
        'member_id',p_alternate->'member_id','league_qualifier_of',p_league,'league_rank',p_alternate->'rank',
        'league_points',p_alternate->'points','alternate_for',gone.id)))
    returning jsonb_build_object('id',id,'player_name',player_name,'table_number',table_number,
      'seat_number',seat_number,'current_chips',current_chips) into strict replacement;
  end if;
  return jsonb_build_object('cancelled',gone.id,'alternate',replacement);
end $$;
revoke all on function public.commander_league_no_show(uuid,integer,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.commander_league_no_show(uuid,integer,uuid,uuid,jsonb) to service_role;
