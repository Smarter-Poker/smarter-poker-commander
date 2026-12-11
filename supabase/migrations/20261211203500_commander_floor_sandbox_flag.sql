-- @live-proof: (SELECT count(*)=3 FROM information_schema.columns WHERE table_schema='public' AND column_name='is_sandbox' AND is_nullable='NO' AND column_default='false' AND table_name IN ('poker_venues','commander_tables','commander_dealers')) AND to_regprocedure('public.commander_floor_sandbox_audit(integer)') IS NOT NULL AND has_function_privilege('service_role','public.commander_floor_sandbox_audit(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_sandbox_audit(integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_sandbox_audit(integer)','EXECUTE') AND (SELECT count(*)=3 FROM pg_trigger WHERE tgname IN ('commander_sandbox_venue_flag_guard','commander_tables_stay_in_sandbox','commander_dealers_stay_in_sandbox') AND tgenabled='O')
BEGIN;
set local lock_timeout = '2s';

-- A sandbox venue is a room that can never be a real one. The scheduled floor
-- probe (.github/workflows/floor-sandbox-probe.yml) runs the real floor
-- workflow against production only inside such a venue, on tables and with
-- dealers that carry the same flag. Members of the sandbox are tagged with
-- the existing test_batch column ('floor-sandbox'); they need no new column.
-- Constant defaults: no table rewrite.
alter table public.poker_venues add column if not exists is_sandbox boolean not null default false;
alter table public.commander_tables add column if not exists is_sandbox boolean not null default false;
alter table public.commander_dealers add column if not exists is_sandbox boolean not null default false;

-- A real room never becomes a sandbox, and a sandbox never quietly becomes real.
create or replace function public.commander_sandbox_venue_flag_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.is_sandbox and not old.is_sandbox and (
       exists (select from commander_games where venue_id = new.id)
       or exists (select from commander_members where venue_id = new.id)
       or exists (select from commander_cash_transactions where venue_id = new.id)
       or exists (select from commander_subscriptions where venue_id = new.id)) then
    raise exception using errcode = 'P0409', message = 'A venue with real history cannot become a sandbox.';
  end if;
  if old.is_sandbox and not new.is_sandbox and (
       exists (select from commander_tables where venue_id = new.id and is_sandbox)
       or exists (select from commander_dealers where venue_id = new.id and is_sandbox)) then
    raise exception using errcode = 'P0409', message = 'Remove the sandbox tables and dealers before clearing the sandbox flag.';
  end if;
  return new;
end $$;

-- A sandbox table or dealer only ever belongs to a sandbox venue.
create or replace function public.commander_sandbox_rows_stay_in_sandbox()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.is_sandbox and not exists (select from poker_venues where id = new.venue_id and is_sandbox) then
    raise exception using errcode = 'P0409', message = 'Sandbox tables and dealers belong to a sandbox venue only.';
  end if;
  return new;
end $$;

revoke all on function public.commander_sandbox_venue_flag_guard(), public.commander_sandbox_rows_stay_in_sandbox() from public, anon, authenticated;

create trigger commander_sandbox_venue_flag_guard before update of is_sandbox on public.poker_venues
  for each row execute function public.commander_sandbox_venue_flag_guard();
create trigger commander_tables_stay_in_sandbox before insert or update of is_sandbox, venue_id on public.commander_tables
  for each row execute function public.commander_sandbox_rows_stay_in_sandbox();
create trigger commander_dealers_stay_in_sandbox before insert or update of is_sandbox, venue_id on public.commander_dealers
  for each row execute function public.commander_sandbox_rows_stay_in_sandbox();

-- Read-only facts the probe's guard decides on. A count is NULL when it
-- cannot be read, and the guard treats NULL as a refusal (fail closed).
create or replace function public.commander_floor_sandbox_audit(p_venue integer)
returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  facts jsonb;
  item record;
  n bigint;
begin
  select jsonb_build_object('venue_id', p_venue, 'venue_found', true, 'venue_is_sandbox', v.is_sandbox,
      'commander_enabled', coalesce(v.commander_enabled, false), 'venue_name', v.name)
    into facts from poker_venues v where v.id = p_venue;
  if facts is null then
    return jsonb_build_object('venue_id', p_venue, 'venue_found', false, 'venue_is_sandbox', false);
  end if;
  for item in select * from (values
    -- Composition: everything in the room must be sandbox.
    ('tables_total', 'select count(*) from commander_tables where venue_id = $1'),
    ('tables_not_sandbox', 'select count(*) from commander_tables where venue_id = $1 and is_sandbox is not true'),
    ('dealers_total', 'select count(*) from commander_dealers where venue_id = $1'),
    ('dealers_not_sandbox', 'select count(*) from commander_dealers where venue_id = $1 and is_sandbox is not true'),
    ('members_total', 'select count(*) from commander_members where venue_id = $1'),
    ('members_not_sandbox', 'select count(*) from commander_members where venue_id = $1 and test_batch is distinct from ''floor-sandbox'''),
    ('members_with_balance', 'select count(*) from commander_members where venue_id = $1 and (coalesce(time_balance_minutes, 0) <> 0 or coalesce(comp_balance, 0) <> 0 or coalesce(comp_lifetime_earned, 0) <> 0 or coalesce(comp_lifetime_redeemed, 0) <> 0)'),
    -- Money, chips, time and billing: none, ever.
    ('cash_transactions', 'select count(*) from commander_cash_transactions where venue_id = $1'),
    ('comp_transactions', 'select count(*) from commander_comp_transactions where venue_id = $1'),
    ('time_purchases', 'select count(*) from commander_time_purchases where venue_id = $1'),
    ('card_time_receipts', 'select count(*) from commander_card_time_receipts where venue_id = $1'),
    ('jackpot_ledger', 'select count(*) from commander_jackpot_ledger where venue_id = $1'),
    ('subscriptions', 'select count(*) from commander_subscriptions where venue_id = $1'),
    ('tournaments', 'select count(*) from commander_tournaments where venue_id = $1'),
    ('timed_sessions', 'select count(*) from commander_table_sessions where venue_id = $1'),
    ('seats_with_buyin', 'select count(*) from commander_seats s join commander_games g on g.id = s.game_id where g.venue_id = $1 and coalesce(s.buyin_amount, 0) <> 0'),
    -- Live floor state: the baseline is all zero.
    ('open_games', 'select count(*) from commander_games where venue_id = $1 and status is distinct from ''closed'''),
    ('tables_not_available', 'select count(*) from commander_tables where venue_id = $1 and (coalesce(status, ''available'') <> ''available'' or current_game_id is not null or tournament_id is not null)'),
    ('open_rotations', 'select count(*) from commander_dealer_rotations where venue_id = $1 and ended_at is null'),
    ('dealers_not_available', 'select count(*) from commander_dealers where venue_id = $1 and (is_active is not true or coalesce(current_status, ''available'') <> ''available'')'),
    ('open_floor_calls', 'select count(*) from commander_floor_calls where venue_id = $1 and status in (''pending'', ''acknowledged'', ''en_route'')'),
    ('active_waitlist', 'select count(*) from commander_waitlist where venue_id = $1 and status in (''waiting'', ''called'')'),
    ('occupied_table_seats', 'select count(*) from commander_table_seats where venue_id = $1 and status is distinct from ''empty'''),
    ('occupied_game_seats', 'select count(*) from commander_seats s join commander_games g on g.id = s.game_id where g.venue_id = $1 and g.status is distinct from ''closed'' and s.status is distinct from ''empty''')
  ) as q(key, query) loop
    begin
      execute item.query into n using p_venue;
    exception when undefined_table or undefined_column or insufficient_privilege then
      n := null;
    end;
    facts := facts || jsonb_build_object(item.key, n);
  end loop;
  return facts;
end $$;

revoke all on function public.commander_floor_sandbox_audit(integer) from public, anon, authenticated;
grant execute on function public.commander_floor_sandbox_audit(integer) to service_role;
COMMIT;
