-- Proof for 20261214040446_commander_reward_loyalty_mechanics.sql (scripts/ci/test-reward-loyalty.sh).
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

insert into public.commander_members (id, venue_id, first_name, last_name, membership_status)
values ('40000000-0000-4000-8000-000000000001', 1, 'Mo', 'Lane', 'active'),
       ('40000000-0000-4000-8000-000000000002', 1, 'Ref', 'Erred', 'active'),
       ('40000000-0000-4000-8000-000000000003', 1, 'Bea', 'Day', 'active');
insert into public.commander_tables (id, venue_id, table_number, game_type, stakes)
values ('50000000-0000-4000-8000-000000000001', 1, 55, 'NLH', '5 / 10');

update public.commander_venue_reward_rules set enabled = true, points_per_hour = 10, promo_multiplier = 1,
  promo_schedule = '[{"days":[1],"start":"10:00","end":"11:00","multiplier":2,"label":"Monday Morning"}]',
  game_multipliers = '[{"stakes":"5/10","multiplier":1.5},{"game_type":"plo","multiplier":1.25}]',
  streak_days = 2, streak_bonus = 50, referral_bonus = 100, birthday_bonus = 25, store_enabled = true
 where venue_id = 1;
insert into public.commander_venue_reward_rules (venue_id, enabled, points_per_hour)
select 1, true, 10 where not exists (select 1 from public.commander_venue_reward_rules where venue_id = 1);

-- Monday 2026-12-14 10:00-12:00 Chicago (16:00-18:00 UTC) at the 5/10 table, Tuesday 12:00-15:00.
insert into public.commander_table_sessions (id, venue_id, member_id, started_at, ended_at, status, table_number, total_paused_minutes)
values ('60000000-0000-4000-8000-000000000001', 1, '40000000-0000-4000-8000-000000000001', '2026-12-14 16:00Z', '2026-12-14 18:00Z', 'ended', 55, 0),
       ('60000000-0000-4000-8000-000000000002', 1, '40000000-0000-4000-8000-000000000001', '2026-12-15 18:00Z', '2026-12-15 21:00Z', 'ended', 99, 0),
       ('60000000-0000-4000-8000-000000000003', 1, '40000000-0000-4000-8000-000000000001', '2026-12-16 18:00Z', '2026-12-16 21:00Z', 'active', 99, 0);

do $$
declare
  mo uuid := '40000000-0000-4000-8000-000000000001';
  ref uuid := '40000000-0000-4000-8000-000000000002';
  bea uuid := '40000000-0000-4000-8000-000000000003';
  r jsonb; item uuid; op uuid := gen_random_uuid(); before int; after int;
begin
  -- 1+2. One hour inside the 2x window (10 bonus) and 2 hours at 1.5x stakes (10 bonus).
  r := public.commander_reward_session_bonus(1, '60000000-0000-4000-8000-000000000001');
  perform pg_temp.check((select points_delta = 20 from public.commander_reward_point_adjustments where source = 'auto:session:60000000-0000-4000-8000-000000000001'), 'window and stakes bonus = 20');
  r := public.commander_reward_session_bonus(1, '60000000-0000-4000-8000-000000000001');
  perform pg_temp.check((select count(*) = 1 from public.commander_reward_point_adjustments where source like 'auto:session:%'), 'session bonus is paid once');
  perform pg_temp.check(r->'awarded' = '[]'::jsonb, 'replay awards nothing');
  -- An active session earns nothing yet.
  r := public.commander_reward_session_bonus(1, '60000000-0000-4000-8000-000000000003');
  perform pg_temp.check(r ? 'skipped', 'open session is skipped');

  -- 3. Second day this week completes the 2-day streak, once.
  r := public.commander_reward_session_bonus(1, '60000000-0000-4000-8000-000000000002');
  perform pg_temp.check((select count(*) = 1 and sum(points_delta) = 50 from public.commander_reward_point_adjustments where source like 'auto:streak:%'), 'streak paid once');
  perform public.commander_reward_session_bonus(1, '60000000-0000-4000-8000-000000000002');
  perform pg_temp.check((select count(*) = 1 from public.commander_reward_point_adjustments where source like 'auto:streak:%'), 'streak not paid twice');
  perform pg_temp.check((select count(*) = 0 from public.commander_reward_point_adjustments where source = 'auto:session:60000000-0000-4000-8000-000000000002'), 'no bonus outside windows and multipliers');

  -- 4. Referral pays only after the referred member's first membership, once.
  update public.commander_members set referred_by_member_id = mo where id = ref;
  r := public.commander_reward_award_referral(1, ref);
  perform pg_temp.check((r->>'awarded')::boolean = false, 'no referral before a membership');
  insert into public.commander_cash_transactions (id, venue_id) values ('70000000-0000-4000-8000-000000000001', 1);
  insert into public.commander_cashier_memberships (transaction_id, member_id) values ('70000000-0000-4000-8000-000000000001', ref);
  r := public.commander_reward_award_referral(1, ref);
  perform pg_temp.check((r->>'awarded')::boolean and (select points_delta = 100 from public.commander_reward_point_adjustments where source = 'auto:referral:'||ref and member_id = mo), 'referrer paid');
  r := public.commander_reward_award_referral(1, ref);
  perform pg_temp.check((r->>'awarded')::boolean = false, 'referral paid once');

  -- 5. Birthday inside three days, once a year; outside, nothing.
  update public.commander_members set date_of_birth = (timezone('America/Chicago', now()))::date - interval '1 day' - interval '30 years' where id = bea;
  r := public.commander_reward_award_birthday(1, bea);
  perform pg_temp.check((r->>'birthday_week')::boolean and (r->>'awarded')::boolean, 'birthday bonus');
  r := public.commander_reward_award_birthday(1, bea);
  perform pg_temp.check((r->>'awarded')::boolean = false, 'birthday bonus once');
  update public.commander_members set date_of_birth = (timezone('America/Chicago', now()))::date - interval '40 days' - interval '30 years' where id = bea;
  perform pg_temp.check((public.commander_reward_award_birthday(1, bea)->>'birthday_week')::boolean = false, 'not birthday week');

  -- 6. Store: spending lowers the spendable balance, never the season points.
  insert into public.commander_reward_store_items (venue_id, name, cost_points, stock) values (1, 'Free Hour', 15, 1) returning id into item;
  before := (public.commander_reward_spendable(1, mo)->>'spendable')::int;
  r := public.commander_reward_redeem(1, mo, item, '30000000-0000-4000-8000-000000000001', 'Desk', op);
  after := (public.commander_reward_spendable(1, mo)->>'spendable')::int;
  perform pg_temp.check(after = before - 15, 'redeem lowers spendable');
  perform pg_temp.check((public.commander_reward_spendable(1, mo)->>'season_points')::int = before, 'season points unchanged');
  perform pg_temp.check((public.commander_reward_redeem(1, mo, item, '30000000-0000-4000-8000-000000000001', 'Desk', op)->>'replayed')::boolean, 'redeem replay');
  begin
    perform public.commander_reward_redeem(1, mo, item, '30000000-0000-4000-8000-000000000001', 'Desk', gen_random_uuid());
    raise exception 'FAILED: out of stock accepted';
  exception when others then
    if position('Out Of Stock' in sqlerrm) = 0 then raise; end if;
  end;
  update public.commander_reward_store_items set stock = null, cost_points = 1000000 where id = item;
  begin
    perform public.commander_reward_redeem(1, mo, item, '30000000-0000-4000-8000-000000000001', 'Desk', gen_random_uuid());
    raise exception 'FAILED: overspend accepted';
  exception when others then
    if position('Not Enough Points' in sqlerrm) = 0 then raise; end if;
  end;
end $$;

do $$ begin
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid)', 'EXECUTE'), 'signed-in users cannot redeem directly');
  perform pg_temp.check(not has_table_privilege('anon', 'public.commander_reward_store_items', 'SELECT'), 'store items are server only');
  begin
    insert into public.commander_reward_point_adjustments (venue_id, member_id, points_delta, source) values (1, '40000000-0000-4000-8000-000000000001', 1, 'auto:other:x');
    raise exception 'FAILED: unknown auto source accepted';
  exception when check_violation then null;
  end;
end $$;
