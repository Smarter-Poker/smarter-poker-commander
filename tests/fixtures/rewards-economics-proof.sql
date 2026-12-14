-- Proof for 20261214051500_commander_rewards_economics_and_member_events.sql
-- (scripts/ci/test-rewards-economics.sh). Venue 3 is this proof's own room.
\set ON_ERROR_STOP 1

create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

create or replace function pg_temp.refused(sql text, needle text) returns void language plpgsql as $$
begin
  execute sql;
  raise exception 'FAILED: expected refusal containing "%"', needle;
exception when others then
  if sqlerrm like 'FAILED:%' then raise; end if;
  if position(needle in sqlerrm) = 0 then raise exception 'FAILED: wrong refusal "%" (wanted "%")', sqlerrm, needle; end if;
end $$;

-- Plans: Monthly now 40 (was 30), Yearly 300.
insert into public.commander_membership_plans (id, venue_id, name, tier, is_active, price_monthly, price_yearly, price_change_policy)
values ('23000000-0000-4000-8000-000000000001', 3, 'Monthly', 'monthly', true, 40, null, 'grandfather_existing'),
       ('23000000-0000-4000-8000-000000000002', 3, 'Yearly', 'yearly', true, null, 300, 'apply_at_next_renewal');

-- Members: Ann (monthly at old 30), Ben (monthly at 40 renewal), Cal (yearly 300),
-- Dee (monthly, no recorded sale), Eve (lapsed 2 days ago), Fay (voided sale only, expired).
insert into public.commander_members (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status, membership_expires, comp_balance)
values ('13000000-0000-4000-8000-000000000001', 3, 'C3-1', 'Ann', 'A', 'monthly', 'active', now() + interval '20 days', 12.50),
       ('13000000-0000-4000-8000-000000000002', 3, 'C3-2', 'Ben', 'B', 'monthly', 'active', now() + interval '25 days', 0),
       ('13000000-0000-4000-8000-000000000003', 3, 'C3-3', 'Cal', 'C', 'yearly', 'active', now() + interval '300 days', -5),
       ('13000000-0000-4000-8000-000000000004', 3, 'C3-4', 'Dee', 'D', 'monthly', 'active', now() + interval '5 days', 7.25),
       ('13000000-0000-4000-8000-000000000005', 3, 'C3-5', 'Eve', 'E', 'monthly', 'active', now() - interval '2 days', 0),
       ('13000000-0000-4000-8000-000000000006', 3, 'C3-6', 'Fay', 'F', 'monthly', 'active', now() - interval '40 days', 0);

insert into public.commander_cash_transactions (id, venue_id, player_name, type, amount, created_at, voided_at)
values ('33000000-0000-4000-8000-000000000001', 3, 'Ann A', 'membership', 30, now() - interval '50 days', null),
       ('33000000-0000-4000-8000-000000000002', 3, 'Ben B', 'membership', 36, now() - interval '5 days', null),
       ('33000000-0000-4000-8000-000000000003', 3, 'Cal C', 'membership', 280, now() - interval '65 days', null),
       ('33000000-0000-4000-8000-000000000004', 3, 'Fay F', 'membership', 40, now() - interval '3 days', now() - interval '2 days'),
       ('33000000-0000-4000-8000-000000000005', 3, 'Eve E', 'membership', 30, now() - interval '32 days', null);
insert into public.commander_cashier_memberships
  (transaction_id, member_id, plan_id, plan_name, sold_expires, list_price, upgrade_credit, promo_discount, sale_kind, term_days)
values ('33000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000001', '23000000-0000-4000-8000-000000000001', 'Monthly', now() + interval '20 days', 30, 0, 0, 'new', 30),
       ('33000000-0000-4000-8000-000000000002', '13000000-0000-4000-8000-000000000002', '23000000-0000-4000-8000-000000000001', 'Monthly', now() + interval '25 days', 40, 0, 4, 'renewal', 30),
       ('33000000-0000-4000-8000-000000000003', '13000000-0000-4000-8000-000000000003', '23000000-0000-4000-8000-000000000002', 'Yearly', now() + interval '300 days', 300, 20, 0, 'upgrade', 365),
       ('33000000-0000-4000-8000-000000000004', '13000000-0000-4000-8000-000000000006', '23000000-0000-4000-8000-000000000001', 'Monthly', now() + interval '27 days', 40, 0, 0, 'new', 30),
       ('33000000-0000-4000-8000-000000000005', '13000000-0000-4000-8000-000000000005', '23000000-0000-4000-8000-000000000001', 'Monthly', now() - interval '2 days', 30, 0, 0, 'new', 30);
insert into public.commander_membership_promo_codes (id, venue_id, code, label, kind, value)
values ('43000000-0000-4000-8000-000000000001', 3, 'SAVE10', 'Ten Off', 'percent', 10);
insert into public.commander_membership_promo_redemptions (promo_code_id, venue_id, member_id, transaction_id, discount, created_at)
values ('43000000-0000-4000-8000-000000000001', 3, '13000000-0000-4000-8000-000000000002', '33000000-0000-4000-8000-000000000002', 4, now() - interval '5 days');

do $$
declare
  r jsonb;
  mo jsonb;
  yr jsonb;
begin
  r := public.commander_membership_economics(3, now() - interval '30 days', now());
  mo := (select p from jsonb_array_elements(r->'plans') p where p->>'name' = 'Monthly');
  yr := (select p from jsonb_array_elements(r->'plans') p where p->>'name' = 'Yearly');
  -- Active: Ann, Ben, Dee on Monthly; Cal on Yearly. Eve and Fay lapsed.
  perform pg_temp.check((mo->>'active_members')::int = 3, 'three active monthly members');
  perform pg_temp.check((mo->>'grandfathered_members')::int = 1, 'Ann pays the older 30 list price');
  perform pg_temp.check((mo->>'current_price_members')::int = 1, 'Ben pays the current 40 list price');
  perform pg_temp.check((mo->>'unrecorded_members')::int = 1, 'Dee has no recorded sale');
  -- Monthly-equivalent: Ann 30 + Ben 36 + Dee 40 (current price) = 106.
  perform pg_temp.check((mo->>'monthly_recurring')::numeric = 106, 'monthly recurring = 106, got ' || (mo->>'monthly_recurring'));
  perform pg_temp.check((mo->>'grandfathered_monthly_recurring')::numeric = 30, 'grandfathered recurring = 30');
  perform pg_temp.check((mo->>'grandfathered_monthly_gap')::numeric = 10, 'grandfathered gap = 10 a month');
  -- Yearly 280 paid over 365 days = 23.01 a month.
  perform pg_temp.check((yr->>'monthly_recurring')::numeric = 23.01, 'yearly monthly-equivalent = 23.01, got ' || (yr->>'monthly_recurring'));
  -- Sales in the last 30 days: Ben's renewal only (Fay's sale is voided, the rest are older).
  perform pg_temp.check((mo->>'sales')::int = 1 and (mo->>'renewals')::int = 1, 'one renewal sale in the period');
  perform pg_temp.check((mo->>'sales_paid')::numeric = 36 and (mo->>'promo_discount')::numeric = 4, 'paid 36 with 4 promo');
  perform pg_temp.check((yr->>'sales')::int = 0, 'the yearly upgrade is outside the period');
  -- Lapses in the period: Eve (2 days ago). Fay lapsed 40 days ago.
  perform pg_temp.check((r->>'lapses')::int = 1, 'one lapse in the period, got ' || (r->>'lapses'));
  perform pg_temp.check(jsonb_array_length(r->'promo_codes') = 1 and (r->'promo_codes'->0->>'discount')::numeric = 4, 'promo by code');
  perform pg_temp.check((r->>'comp_balance_outstanding')::numeric = 19.75, 'comp balance ignores negatives = 19.75');

  -- Wider period picks up the yearly upgrade credit.
  r := public.commander_membership_economics(3, now() - interval '90 days', now());
  yr := (select p from jsonb_array_elements(r->'plans') p where p->>'name' = 'Yearly');
  perform pg_temp.check((yr->>'upgrade_credit')::numeric = 20 and (yr->>'upgrades')::int = 1, 'upgrade credit 20');

  -- Another venue sees nothing of venue 3.
  r := public.commander_membership_economics(2, now() - interval '90 days', now());
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(r->'plans') p where p->>'name' in ('Monthly', 'Yearly')), 'venue scoped');

  perform pg_temp.refused('select public.commander_membership_economics(3, now(), now() - interval ''1 day'')', 'Invalid Report Period');
  perform pg_temp.refused('select public.commander_membership_economics(3, now() - interval ''500 days'', now())', 'Invalid Report Period');
end $$;

-- Points outstanding: the evaluation is stubbed (its own proof is
-- scripts/ci/test-venue-membership-rewards.sh); this proves the sum.
insert into public.commander_venue_reward_rules (venue_id, enabled) values (3, true), (2, false);
insert into public.commander_reward_point_adjustments (venue_id, member_id, points_delta, source)
values (3, '13000000-0000-4000-8000-000000000001', 100, 'manager_bonus'),
       (3, '13000000-0000-4000-8000-000000000002', 50, 'manager_bonus');
insert into public.commander_reward_redemptions (venue_id, member_id, cost_points, cadence_bucket, voided_at)
values (3, '13000000-0000-4000-8000-000000000001', 40, '2026', null),
       (3, '13000000-0000-4000-8000-000000000001', 30, '2026', now()),
       (3, '13000000-0000-4000-8000-000000000001', 99, '2025', null),
       (3, '13000000-0000-4000-8000-000000000002', 70, '2026', null);

do $$
declare r jsonb; g jsonb;
begin
  r := public.commander_reward_points_outstanding(3);
  -- Ann 300 points (Gold) - 40 spent = 260; Ben 50 (Standard) - 70 = 0 floor.
  perform pg_temp.check((r->>'members')::int = 2, 'two members with reward activity');
  perform pg_temp.check((r->>'season_points')::int = 350, 'season points 350');
  perform pg_temp.check((r->>'spent')::int = 110, 'spent 110 (voided and old season excluded)');
  perform pg_temp.check((r->>'outstanding')::int = 260, 'outstanding 260, got ' || (r->>'outstanding'));
  g := (select t from jsonb_array_elements(r->'by_tier') t where t->>'tier' = 'Gold');
  perform pg_temp.check((g->>'comp_multiplier')::numeric = 1.5 and (g->>'seat_fee_discount_pct')::numeric = 10, 'gold perks carried');
  perform pg_temp.check((r->'by_tier'->0->>'tier') = 'Gold', 'highest tier first');
  r := public.commander_reward_points_outstanding(2);
  perform pg_temp.check((r->>'enabled')::boolean = false and (r->>'outstanding')::int = 0, 'disabled program has no liability');
end $$;

-- The outbox: append-only, venue-scoped, deduplicated.
set role service_role;
insert into public.commander_member_events (venue_id, event_type, member_id, subject_id, dedupe_key, payload)
values (3, 'membership.renewed', '13000000-0000-4000-8000-000000000002', '33000000-0000-4000-8000-000000000002',
        'membership.renewed:33000000-0000-4000-8000-000000000002', '{"plan":"Monthly"}');
do $$ begin
  perform pg_temp.refused($q$insert into public.commander_member_events (venue_id, event_type, dedupe_key)
    values (3, 'membership.renewed', 'membership.renewed:33000000-0000-4000-8000-000000000002')$q$, 'commander_member_events_dedupe');
  perform pg_temp.refused($q$insert into public.commander_member_events (venue_id, event_type) values (3, 'member.deleted')$q$, 'check');
  perform pg_temp.refused($q$update public.commander_member_events set payload = '{}'$q$, 'permission denied');
  perform pg_temp.refused($q$delete from public.commander_member_events$q$, 'permission denied');
  perform pg_temp.check((select count(*) = 1 from public.commander_member_events where venue_id = 3), 'one event row');
end $$;
-- The same dedupe key in another venue is a different event.
insert into public.commander_member_events (venue_id, event_type, dedupe_key)
values (2, 'membership.renewed', 'membership.renewed:33000000-0000-4000-8000-000000000002');
reset role;

set role authenticated;
do $$ begin
  perform pg_temp.refused('select * from public.commander_member_events', 'permission denied');
  perform pg_temp.refused('select public.commander_membership_economics(3, now() - interval ''1 day'', now())', 'permission denied');
  perform pg_temp.refused('select public.commander_reward_points_outstanding(3)', 'permission denied');
end $$;
reset role;
set role anon;
do $$ begin
  perform pg_temp.refused('insert into public.commander_member_events (venue_id, event_type) values (3, ''reward.redeemed'')', 'permission denied');
end $$;
reset role;
