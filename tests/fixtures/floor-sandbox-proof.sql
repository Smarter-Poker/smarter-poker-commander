-- Run after floor-sandbox-schema.sql, the floor migrations, the sandbox flag
-- migration and scripts/sandbox/provision-floor-sandbox.sql (twice) on an
-- empty disposable PostgreSQL database. Runs the probe's whole floor workflow
-- through the production floor functions inside the sandbox, then proves the
-- room is back at its baseline and that every refusal holds.
do $$
declare
  v integer;
  t1 uuid; t2 uuid; d1 uuid; d2 uuid;
  game_a uuid; game_b uuid; rot uuid; call_id uuid; seat uuid;
  audit jsonb; moved jsonb; pushed jsonb; k text;
  live_keys text[] := array['open_games','tables_not_available','open_rotations','dealers_not_available',
    'open_floor_calls','active_waitlist','occupied_table_seats','occupied_game_seats'];
  clean_keys text[] := array['tables_not_sandbox','dealers_not_sandbox','members_not_sandbox','members_with_balance',
    'cash_transactions','comp_transactions','time_purchases','card_time_receipts','jackpot_ledger','subscriptions',
    'tournaments','timed_sessions','seats_with_buyin'];
begin
  -- Provisioning ran twice and created each record once.
  select id into strict v from poker_venues where source = 'floor_sandbox_probe' and is_sandbox;
  assert (select count(*) from poker_venues where source = 'floor_sandbox_probe') = 1, 'venue duplicated';
  assert (select count(*) from commander_tables where venue_id = v) = 2, 'tables duplicated';
  assert (select count(*) from commander_dealers where venue_id = v) = 2, 'dealers duplicated';
  assert (select count(*) from commander_members where venue_id = v) = 2, 'members duplicated';
  assert (select count(*) from commander_staff where venue_id = v) = 1, 'staff grant duplicated';
  assert (select role from commander_staff where venue_id = v) = 'manager', 'probe is not a manager';
  assert (select user_id from commander_staff where venue_id = v) = (select id from auth.users where email = 'probe@example.invalid'), 'grant went to the wrong account';
  assert not exists (select from poker_venues where id = v and (is_active or is_claimed or not is_suppressed)), 'sandbox venue is listed publicly';
  assert not exists (select from commander_subscriptions), 'provisioning created a billing record';

  audit := commander_floor_sandbox_audit(v);
  assert (audit->>'venue_is_sandbox')::boolean and (audit->>'commander_enabled')::boolean, 'sandbox not flagged';
  assert (audit->>'tables_total')::int = 2 and (audit->>'dealers_total')::int = 2 and (audit->>'members_total')::int = 2, audit::text;
  foreach k in array clean_keys || live_keys loop
    assert audit->>k = '0', format('baseline %s = %s', k, audit->>k);
  end loop;

  select id into strict t1 from commander_tables where venue_id = v and table_number = 1;
  select id into strict t2 from commander_tables where venue_id = v and table_number = 2;
  select id into strict d1 from commander_dealers where venue_id = v and name = 'Sandbox Dealer One';
  select id into strict d2 from commander_dealers where venue_id = v and name = 'Sandbox Dealer Two';

  -- Open a cash game on a sandbox table (the table is assigned with it), and a feeder.
  game_a := (commander_floor_open(v, gen_random_uuid(), jsonb_build_object('table_id', t1, 'game_type', 'nlh', 'stakes', '1/2', 'max_players', 9))->'game'->>'id')::uuid;
  game_b := (commander_floor_open(v, gen_random_uuid(), jsonb_build_object('table_id', t2, 'game_type', 'nlh', 'stakes', '1/2', 'max_players', 9, 'parent_game_id', game_a))->'game'->>'id')::uuid;
  assert (select current_game_id from commander_tables where id = t1) = game_a, 'table 1 not assigned';
  assert (select is_must_move from commander_games where id = game_b), 'feeder is not a must-move';

  -- Dealer: assign, then advance the rotation (incoming Two takes table 1, One moves to table 2).
  perform commander_floor_dealer(v, gen_random_uuid(), jsonb_build_object('dealer_id', d1, 'table_id', t1, 'action', 'assign'));
  select id into strict rot from commander_dealer_rotations where venue_id = v and ended_at is null and dealer_id = d1;
  pushed := commander_floor_push(v, gen_random_uuid(), jsonb_build_object('all_tables', true, 'incoming_id', d2,
    'slots', jsonb_build_array(jsonb_build_object('table_id', t1, 'rotation_id', rot, 'dealer_id', d1),
                               jsonb_build_object('table_id', t2, 'rotation_id', null, 'dealer_id', null))));
  assert (pushed->>'rotated_count')::int = 2, pushed::text;
  assert (select dealer_id from commander_dealer_rotations where venue_id = v and ended_at is null and table_id = t1) = d2, 'incoming dealer not on table 1';
  assert (select dealer_id from commander_dealer_rotations where venue_id = v and ended_at is null and table_id = t2) = d1, 'dealer one did not advance';

  -- Floor call: create, claim, resolve (the route's own column writes).
  insert into commander_floor_calls(venue_id, table_number, reason, description, priority, called_by)
    values (v, 1, 'floor_assistance', 'Floor Sandbox Probe', 'normal', 'Floor Sandbox Probe') returning id into call_id;
  update commander_floor_calls set status = 'acknowledged', responded_at = now(), responded_by = 'probe' where id = call_id;
  update commander_floor_calls set status = 'resolved', resolution = 'Issue Resolved' where id = call_id;

  -- Must-move: a sandbox card seated (no buy-in) on the feeder moves to the main game.
  update commander_seats set status = 'occupied', player_name = 'Sandbox Seat One', seated_at = now()
    where game_id = game_b and seat_number = 3 returning id into seat;
  insert into commander_table_seats(venue_id, table_number, seat_number, status, player_name, seated_at)
    values (v, 2, 3, 'occupied', 'Sandbox Seat One', now());
  update commander_games set current_players = 1 where id = game_b;
  moved := commander_floor_move(v, gen_random_uuid(), jsonb_build_object('source', game_b, 'target', game_a, 'seat_id', seat));
  assert (moved->>'to_table')::int = 1 and (moved->>'target_players')::int = 1 and (moved->>'source_players')::int = 0, moved::text;
  assert (select player_name from commander_seats where game_id = game_a and seat_number = (moved->>'to_seat')::int) = 'Sandbox Seat One', 'card not on the main game';

  -- Unseat the card the way the unseat route does for an untimed seat.
  update commander_table_seats set status = 'empty', player_name = null, member_id = null, seated_at = null
    where venue_id = v and table_number = 1 and seat_number = (moved->>'to_seat')::int;
  update commander_seats set status = 'empty', player_name = null, seated_at = null
    where game_id = game_a and seat_number = (moved->>'to_seat')::int;
  update commander_games set current_players = 0 where id = game_a;

  -- Close both games (feeder first) and release the tables; dealers off the tables.
  perform commander_floor_close_cash(v, game_b, '{}'::jsonb);
  perform commander_floor_close_cash(v, game_a, '{}'::jsonb);
  perform commander_floor_dealer(v, gen_random_uuid(), jsonb_build_object('dealer_id', d1, 'action', 'push'));
  perform commander_floor_dealer(v, gen_random_uuid(), jsonb_build_object('dealer_id', d2, 'action', 'push'));

  audit := commander_floor_sandbox_audit(v);
  foreach k in array clean_keys || live_keys loop
    assert audit->>k = '0', format('after the run %s = %s', k, audit->>k);
  end loop;
  assert (audit->>'tables_total')::int = 2 and (audit->>'dealers_total')::int = 2 and (audit->>'members_total')::int = 2, audit::text;

  -- Refusals the guard reads: a real room, a missing room, real activity, an unreadable ledger.
  audit := commander_floor_sandbox_audit(7);
  assert audit->>'venue_is_sandbox' = 'false', 'real room reported as sandbox';
  audit := commander_floor_sandbox_audit(987654);
  assert audit->>'venue_found' = 'false', 'missing room reported';
  begin
    insert into commander_cash_transactions(venue_id, amount, player_name, type) values (v, 100, 'x', 'buyin');
    insert into commander_members(venue_id, member_number, qr_code, first_name, last_name, membership_tier, membership_status)
      values (v, 'REAL-1', 'REAL-QR-1', 'Real', 'Person', 'standard', 'active');
    update commander_tables set is_sandbox = false where id = t2;
    update commander_dealers set current_status = 'dealing' where id = d1;
    audit := commander_floor_sandbox_audit(v);
    assert audit->>'cash_transactions' = '1' and audit->>'members_not_sandbox' = '1' and audit->>'tables_not_sandbox' = '1'
      and audit->>'dealers_not_available' = '1', audit::text;
    raise exception using errcode = 'P0001', message = 'rollback-activity';
  exception when raise_exception then
    if sqlerrm <> 'rollback-activity' then raise; end if;
  end;
  begin
    alter table commander_jackpot_ledger rename to commander_jackpot_ledger_hidden;
    audit := commander_floor_sandbox_audit(v);
    assert audit ? 'jackpot_ledger' and audit->'jackpot_ledger' = 'null'::jsonb, 'unreadable ledger was not reported as unknown';
    raise exception using errcode = 'P0001', message = 'rollback-rename';
  exception when raise_exception then
    if sqlerrm <> 'rollback-rename' then raise; end if;
  end;
  assert (commander_floor_sandbox_audit(v)->>'jackpot_ledger') = '0', 'ledger rename leaked';

  -- Structural refusals: a sandbox row outside a sandbox venue, a real room turned sandbox, a flag cleared under sandbox rows.
  begin
    insert into commander_tables(id, venue_id, table_number, is_sandbox) values (gen_random_uuid(), 7, 99, true);
    raise exception 'sandbox table accepted in a real room';
  exception when sqlstate 'P0409' then null; end;
  begin
    insert into commander_dealers(venue_id, name, is_active, is_sandbox) values (7, 'x', true, true);
    raise exception 'sandbox dealer accepted in a real room';
  exception when sqlstate 'P0409' then null; end;
  begin
    update commander_tables set venue_id = 7 where id = t1;
    raise exception 'sandbox table moved into a real room';
  exception when sqlstate 'P0409' then null; end;
  insert into commander_games(venue_id, game_type, stakes, status, closed_at) values (7, 'nlh', '1/2', 'closed', now());
  begin
    update poker_venues set is_sandbox = true where id = 7;
    raise exception 'real room became a sandbox';
  exception when sqlstate 'P0409' then null; end;
  begin
    update poker_venues set is_sandbox = false where id = v;
    raise exception 'sandbox flag cleared under sandbox tables';
  exception when sqlstate 'P0409' then null; end;
  assert not has_function_privilege('anon', 'commander_floor_sandbox_audit(integer)', 'EXECUTE');
  assert not has_function_privilege('authenticated', 'commander_floor_sandbox_audit(integer)', 'EXECUTE');
end $$;
