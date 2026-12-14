-- TOURNAMENT PRACTICE ROOM PROVISIONING (2026-12-14, Phase 3)
--
-- NOT a migration, and never run by CI. Run once against production only with
-- the owner's approval, after migration 20261211203500_commander_floor_sandbox_flag:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v staff_email="$TRAINER_EMAIL" \
--     -f scripts/sandbox/provision-tournament-practice-room.sql
--
-- Creates a SECOND hidden practice room where staff can run a whole practice
-- tournament on the real screens (register, seat, clock, bust, pay) without
-- touching a real room or the floor probe's sandbox (which refuses all
-- tournament activity on purpose). Everything is idempotent: a re-run finds the
-- room by its marker and adds only what is missing.
--   - one venue: is_sandbox, hidden from every directory (is_active false,
--     is_suppressed true, unclaimed), Commander on the subscription-free path:
--     no subscription, Stripe, billing or ledger rows;
--   - three sandbox tables (1-3, nine seats);
--   - one commander_staff row giving the named account the manager role in this
--     room only. More trainees are added from the Staff screen.
-- Practice tournaments created there are never broadcast to the player hub
-- (the hub lists only broadcast_to_smarter events) and the room is suppressed
-- from every public directory. Practice cash entries are play money in this
-- room's own drawer; they never reach a real room's reports.
\if :{?staff_email}
\else
\echo 'Pass the trainer account: -v staff_email=...'
\quit
\endif

BEGIN;
set local lock_timeout = '2s';
select set_config('tournament_practice.staff_email', :'staff_email', true) is not null as staff_email_set;

DO $$
declare
  v_id integer;
  trainer uuid;
  i integer;
begin
  if to_regprocedure('public.commander_floor_sandbox_audit(integer)') is null then
    raise exception 'Install migration 20261211203500_commander_floor_sandbox_flag first.';
  end if;
  select id into trainer from auth.users
    where lower(email) = lower(current_setting('tournament_practice.staff_email')) order by id limit 1;
  if trainer is null then
    raise exception 'The trainer account does not exist.';
  end if;

  select id into v_id from public.poker_venues
    where source = 'tournament_practice_room' and is_sandbox order by id limit 1;
  if v_id is null then
    insert into public.poker_venues(name, city, state, country, venue_type, is_active, is_claimed, is_suppressed,
        commander_enabled, commander_tier, commander_activated_at, source, is_sandbox)
      values ('Tournament Practice Room (Never A Real Room)', '', '', 'US', 'poker_room', false, false, true,
        true, 'club', now(), 'tournament_practice_room', true)
      returning id into v_id;
  end if;

  for i in 1..3 loop
    if not exists (select from public.commander_tables where venue_id = v_id and table_number = i) then
      insert into public.commander_tables(venue_id, table_number, table_name, max_seats, status, mode, is_sandbox)
        values (v_id, i, format('Practice Table %s', i), 9, 'available', 'inactive', true);
    end if;
  end loop;

  if exists (select from public.commander_staff where venue_id = v_id and (user_id = trainer or linked_user_id = trainer)) then
    update public.commander_staff set is_active = true, role = 'manager'
      where venue_id = v_id and (user_id = trainer or linked_user_id = trainer);
  else
    insert into public.commander_staff(venue_id, user_id, role, display_name, is_active, permissions)
      values (v_id, trainer, 'manager', 'Tournament Practice Trainer', true,
        '{"manage_games": true, "manage_tables": true, "manage_tournaments": true}'::jsonb);
  end if;

  raise notice 'TOURNAMENT_PRACTICE_VENUE_ID=%', v_id;
end $$;
COMMIT;
