-- FLOOR SANDBOX PROVISIONING (2026-12-11)
--
-- NOT a migration, and never run by CI or by an agent. The owner's authorized
-- operator runs it once against production, after the migration
-- supabase/migrations/20261211203500_commander_floor_sandbox_flag.sql is
-- installed:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v probe_email="$PROBE_EMAIL" \
--     -f scripts/sandbox/provision-floor-sandbox.sql
--
-- PROBE_EMAIL is the same account as the PROBE_EMAIL GitHub secret; it is
-- passed as a variable and never written into this file or printed. The run
-- ends with a NOTICE "SANDBOX_VENUE_ID=<id>" and the sandbox audit; set that id
-- as the repository variable SANDBOX_VENUE_ID (Settings > Variables > Actions).
--
-- What it creates, all inside one transaction and all idempotent (a re-run
-- finds the venue by its marker and adds only what is missing):
--   - one venue: is_sandbox, hidden from every directory (is_active false,
--     is_suppressed true, unclaimed), Commander enabled on the legacy
--     subscription-free path (no commander_subscriptions row, no Stripe ids);
--   - two sandbox tables (1 and 2), two sandbox dealers;
--   - two sandbox member cards tagged test_batch 'floor-sandbox', type
--     employee, zero time, zero comps; no Club Arena player, no chips;
--   - one commander_staff row giving the probe account the manager role in
--     this venue only.
-- It creates no billing, subscription, payment, ledger, chip, tournament or
-- Club Arena record. The migration's triggers refuse a sandbox table or dealer
-- in any venue that is not a sandbox, and refuse turning a real room into one.
\if :{?probe_email}
\else
\echo 'Pass the probe account: -v probe_email=...'
\quit
\endif

BEGIN;
set local lock_timeout = '2s';
select set_config('floor_sandbox.probe_email', :'probe_email', true) is not null as probe_email_set;

DO $$
declare
  v_id integer;
  probe uuid;
  i integer;
begin
  if to_regprocedure('public.commander_floor_sandbox_audit(integer)') is null then
    raise exception 'Install migration 20261211203500_commander_floor_sandbox_flag first.';
  end if;
  select id into probe from auth.users
    where lower(email) = lower(current_setting('floor_sandbox.probe_email')) order by id limit 1;
  if probe is null then
    raise exception 'The probe account does not exist.';
  end if;

  select id into v_id from public.poker_venues
    where source = 'floor_sandbox_probe' and is_sandbox order by id limit 1;
  if v_id is null then
    insert into public.poker_venues(name, city, state, country, venue_type, is_active, is_claimed, is_suppressed,
        commander_enabled, commander_tier, commander_activated_at, source, is_sandbox)
      values ('Commander Floor Sandbox (Never A Real Room)', '', '', 'US', 'poker_room', false, false, true,
        true, 'club', now(), 'floor_sandbox_probe', true)
      returning id into v_id;
  end if;

  for i in 1..2 loop
    if not exists (select from public.commander_tables where venue_id = v_id and table_number = i) then
      insert into public.commander_tables(venue_id, table_number, table_name, max_seats, status, mode, is_sandbox)
        values (v_id, i, format('Sandbox Table %s', i), 9, 'available', 'inactive', true);
    end if;
  end loop;

  insert into public.commander_dealers(venue_id, name, employee_id, is_active, current_status, is_sandbox)
    select v_id, d.name, d.employee_id, true, 'available', true
    from (values ('Sandbox Dealer One', 'SBX-D1'), ('Sandbox Dealer Two', 'SBX-D2')) as d(name, employee_id)
    where not exists (select from public.commander_dealers x where x.venue_id = v_id and x.name = d.name);

  insert into public.commander_members(venue_id, member_number, qr_code, first_name, last_name, member_type,
      membership_tier, membership_status, membership_active, time_balance_minutes, comp_balance, test_batch, notes)
    select v_id, format('SBX-%s-%s', v_id, m.k), format('SANDBOX-FLOOR-%s-%s', v_id, m.k), 'Sandbox', m.last_name,
      'employee', 'standard', 'active', true, 0, 0, 'floor-sandbox',
      'Floor sandbox probe card. Not a real person; holds no time or comps.'
    from (values (1, 'Seat One'), (2, 'Seat Two')) as m(k, last_name)
    where not exists (select from public.commander_members x
      where x.venue_id = v_id and x.member_number = format('SBX-%s-%s', v_id, m.k));

  if exists (select from public.commander_staff where venue_id = v_id and (user_id = probe or linked_user_id = probe)) then
    update public.commander_staff set is_active = true, role = 'manager'
      where venue_id = v_id and (user_id = probe or linked_user_id = probe);
  else
    insert into public.commander_staff(venue_id, user_id, role, display_name, is_active, permissions)
      values (v_id, probe, 'manager', 'Floor Sandbox Probe', true,
        '{"manage_games": true, "manage_waitlist": true, "manage_tables": true}'::jsonb);
  end if;

  raise notice 'SANDBOX_VENUE_ID=%', v_id;
end $$;

-- Read back the same facts the probe's guard checks (all composition and
-- ledger counts must be 0; tables_total, dealers_total, members_total 2).
select public.commander_floor_sandbox_audit(id) as sandbox_audit
  from public.poker_venues where source = 'floor_sandbox_probe' and is_sandbox;
COMMIT;
