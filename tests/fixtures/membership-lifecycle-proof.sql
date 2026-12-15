-- Proof for 20261214033649_commander_membership_lifecycle.sql
-- (scripts/ci/test-membership-lifecycle.sh).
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

insert into public.commander_membership_plans (id, venue_id, name, tier, is_active, price_monthly, guest_passes_per_month)
values ('20000000-0000-4000-8000-000000000005', 1, 'Monthly', 'monthly', true, 30, 2);
insert into public.commander_members (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status, membership_expires)
values ('10000000-0000-4000-8000-000000000004', 1, 'CARD-1004', 'Jordan', 'Lee', 'weekly', 'active', now() - interval '3 days'),
       ('10000000-0000-4000-8000-000000000005', 1, 'CARD-1005', 'Sam', 'Ortiz', 'weekly', 'active', now() - interval '3 days');

do $$
declare
  alex uuid := '10000000-0000-4000-8000-000000000001';
  casey uuid := '10000000-0000-4000-8000-000000000003';
  jordan uuid := '10000000-0000-4000-8000-000000000004';
  sam uuid := '10000000-0000-4000-8000-000000000005';
  wk uuid := '20000000-0000-4000-8000-000000000001';
  mo uuid := '20000000-0000-4000-8000-000000000005';
  actor uuid := '30000000-0000-4000-8000-000000000001';
  tz text := 'America/Chicago';
  q jsonb; r jsonb; r2 jsonb; exp1 timestamptz; exp2 timestamptz; jordan_tx uuid; h jsonb;
  op_hold uuid := gen_random_uuid();
  op_gp1 uuid := gen_random_uuid();
begin
  -- 1. A lapsed member buys fresh at list price.
  q := public.commander_membership_quote(1, alex, wk, null, tz);
  perform pg_temp.check(q->>'kind' = 'new' and (q->>'final_price')::numeric = 25, 'lapsed member quotes new at list');
  r := public.commander_purchase_membership(1, alex, wk, 25, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz);
  exp1 := (r->>'expires_at')::timestamptz;
  perform pg_temp.check(exp1 between now() + interval '6 days 23 hours' and now() + interval '7 days 1 hour', 'fresh term is 7 days from now');

  -- 2. Renewing the same plan early keeps the days left.
  q := public.commander_membership_quote(1, alex, wk, null, tz);
  perform pg_temp.check(q->>'kind' = 'renewal' and (q->>'starts_at')::timestamptz = exp1, 'early renewal starts at current expiry');
  r := public.commander_purchase_membership(1, alex, wk, 25, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz);
  exp2 := (r->>'expires_at')::timestamptz;
  perform pg_temp.check(exp2 between exp1 + interval '6 days 23 hours' and exp1 + interval '7 days 1 hour', 'early renewal stacks 7 more days');
  perform pg_temp.check(r->>'sale_kind' = 'renewal', 'sale records renewal kind');

  -- 3. Changing plans credits the unused part of the sale that set the expiry.
  q := public.commander_membership_quote(1, alex, mo, null, tz);
  perform pg_temp.check(q->>'kind' = 'upgrade', 'plan change is an upgrade');
  perform pg_temp.check((q->>'upgrade_credit')::numeric = 25 and (q->>'final_price')::numeric = 5,
    'credit covers the unused paid week only (never older stacked days twice)');
  perform pg_temp.refused(format($s$select public.commander_purchase_membership(1, %L, %L, 30, 'cash', %L, 'Cashier', gen_random_uuid(), current_date, %L, null, true)$s$, alex, mo, actor, tz),
    'Membership Price Changed');
  -- An old desk (no credit flag) still sells the change at list price, inside a rolled-back block.
  begin
    r := public.commander_purchase_membership(1, alex, mo, 30, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz);
    perform pg_temp.check(r->>'sale_kind' = 'new' and (r->>'upgrade_credit')::numeric = 0, 'old desk path is unchanged');
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then raise; end if;
  end;
  r := public.commander_purchase_membership(1, alex, mo, 5, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz, null, true);
  perform pg_temp.check((r->>'upgrade_credit')::numeric = 25 and r#>>'{membership,membership_tier}' = 'monthly', 'upgrade sale records its credit');
  perform pg_temp.check((select upgrade_credit = 25 and list_price = 30 and sale_kind = 'upgrade' from public.commander_cashier_memberships
    where transaction_id = (r#>>'{transaction,id}')::uuid), 'receipt link keeps list price, credit and kind');

  -- 4. Promo codes.
  insert into public.commander_membership_promo_codes (venue_id, code, label, kind, value, plan_id, max_redemptions)
    values (1, 'SAVE10', 'Grand Opening', 'percent', 10, mo, 1);
  insert into public.commander_membership_promo_codes (venue_id, code, kind, value, first_purchase_only)
    values (1, 'FIRST5', 'amount', 5, true);
  insert into public.commander_membership_promo_codes (venue_id, code, kind, value, ends_at)
    values (1, 'OLDDEAL', 'price', 10, now() - interval '1 day');
  perform pg_temp.refused(format($s$select public.commander_membership_quote(1, %L, %L, 'save10', %L)$s$, jordan, wk, tz), 'Does Not Apply To This Plan');
  q := public.commander_membership_quote(1, jordan, mo, ' save10 ', tz);
  perform pg_temp.check((q->>'promo_discount')::numeric = 3 and (q->>'final_price')::numeric = 27 and q->>'promo_code' = 'SAVE10', 'percent promo prices 27');
  r := public.commander_purchase_membership(1, jordan, mo, 27, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz, 'SAVE10');
  jordan_tx := (r#>>'{transaction,id}')::uuid;
  perform pg_temp.check((select count(*) = 1 from public.commander_membership_promo_redemptions where transaction_id = jordan_tx and voided_at is null), 'redemption tied to receipt');
  perform pg_temp.refused(format($s$select public.commander_membership_quote(1, %L, %L, 'SAVE10', %L)$s$, sam, mo, tz), 'Fully Redeemed');
  perform public.commander_void_membership_purchase(1, jordan_tx, actor, 'Cashier', 'test', current_date, current_date);
  perform pg_temp.check((select voided_at is not null from public.commander_membership_promo_redemptions where transaction_id = jordan_tx), 'void releases the redemption');
  q := public.commander_membership_quote(1, sam, mo, 'SAVE10', tz);
  perform pg_temp.check((q->>'final_price')::numeric = 27, 'released code is usable again');
  perform pg_temp.refused(format($s$select public.commander_membership_quote(1, %L, %L, 'FIRST5', %L)$s$, alex, mo, tz), 'First Membership Only');
  q := public.commander_membership_quote(1, sam, wk, 'FIRST5', tz);
  perform pg_temp.check((q->>'final_price')::numeric = 20, 'first purchase amount promo');
  perform pg_temp.refused(format($s$select public.commander_membership_quote(1, %L, %L, 'OLDDEAL', %L)$s$, sam, wk, tz), 'Not Active Right Now');
  perform pg_temp.refused(format($s$select public.commander_membership_quote(1, %L, %L, 'NOPE', %L)$s$, sam, wk, tz), 'Promo Code Not Found');

  -- 5. Holds.
  exp1 := (select membership_expires from public.commander_members where id = alex);
  h := public.commander_membership_hold_start(1, alex, 10, 'Vegas trip', actor, 'Manager', op_hold);
  perform pg_temp.check((h->>'membership_expires')::timestamptz = exp1 + interval '10 days', 'hold pushes expiry out');
  r2 := public.commander_membership_hold_start(1, alex, 10, 'Vegas trip', actor, 'Manager', op_hold);
  perform pg_temp.check((r2->>'replayed')::boolean and (select count(*) = 1 from public.commander_membership_holds where member_id = alex), 'hold replay writes once');
  perform pg_temp.refused(format($s$select public.commander_membership_hold_start(1, %L, 5, '', %L, 'M', gen_random_uuid())$s$, alex, actor), 'Already On Hold');
  perform pg_temp.refused(format($s$select public.commander_membership_hold_start(1, %L, 91, '', %L, 'M', gen_random_uuid())$s$, alex, actor), '1 To 90');
  perform pg_temp.refused(format($s$select public.commander_membership_hold_start(1, %L, 5, '', %L, 'M', gen_random_uuid())$s$, casey, actor), 'Only An Active Membership');
  h := public.commander_membership_hold_end(1, alex, actor, 'Manager');
  -- now() is fixed inside this transaction, so all ten unused days come back.
  perform pg_temp.check((h->>'days_returned')::int = 10, 'ending early returns the whole unused days');
  perform pg_temp.check((select membership_expires from public.commander_members where id = alex) = exp1, 'expiry returns to where it was');
  insert into public.commander_membership_holds (venue_id, member_id, starts_at, ends_at, days, expires_before, expires_after, created_by, operation_id, created_at)
    values (1, alex, now() - interval '200 days', now() - interval '115 days', 85, now(), now(), actor, gen_random_uuid(), now() - interval '200 days');
  perform pg_temp.refused(format($s$select public.commander_membership_hold_start(1, %L, 10, '', %L, 'M', gen_random_uuid())$s$, alex, actor), 'Hold Limit Reached');

  -- 6. Guest passes: monthly plan allows two a month.
  r := public.commander_guest_pass_redeem(1, alex, '  Pat   Kim ', actor, 'Desk', op_gp1, tz);
  perform pg_temp.check((r->>'remaining')::int = 1 and r#>>'{use,guest_name}' = 'Pat Kim', 'first guest pass');
  r := public.commander_guest_pass_redeem(1, alex, 'Pat Kim', actor, 'Desk', op_gp1, tz);
  perform pg_temp.check((r->>'replayed')::boolean, 'guest pass replay');
  perform public.commander_guest_pass_redeem(1, alex, 'Lee Park', actor, 'Desk', gen_random_uuid(), tz);
  perform pg_temp.refused(format($s$select public.commander_guest_pass_redeem(1, %L, 'Third', %L, 'Desk', gen_random_uuid(), %L)$s$, alex, actor, tz), 'All Guest Passes');
  perform pg_temp.refused(format($s$select public.commander_guest_pass_redeem(1, %L, 'X', %L, 'Desk', gen_random_uuid(), %L)$s$, jordan, actor, tz), 'Active Membership');
end $$;

-- 7. Privileges.
do $$ begin
  perform pg_temp.check(not has_function_privilege('anon', 'public.commander_membership_quote(bigint,uuid,uuid,text,text)', 'EXECUTE'), 'anon cannot quote');
  perform pg_temp.check(not has_function_privilege('service_role', 'public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean)', 'EXECUTE'), 'internal pricing is not callable');
  perform pg_temp.check(not has_table_privilege('authenticated', 'public.commander_membership_promo_codes', 'SELECT'), 'promo codes are server only');
end $$;

-- 8. Review finding (2026-12-14): the credit follows the sale's own term, not
--    the plan's current settings. A manager edit after the sale changes nothing.
insert into public.commander_membership_plans (id, venue_id, name, tier, is_active, price_yearly)
values ('20000000-0000-4000-8000-000000000006', 1, 'Gold Year', 'gold', true, 1200),
       ('20000000-0000-4000-8000-000000000007', 1, 'Platinum Year', 'platinum', true, 1200);
insert into public.commander_members (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status, membership_expires)
values ('10000000-0000-4000-8000-000000000006', 1, 'CARD-1006', 'Riley', 'Chen', 'weekly', 'active', now() - interval '3 days');

do $$
declare
  riley uuid := '10000000-0000-4000-8000-000000000006';
  gold uuid := '20000000-0000-4000-8000-000000000006';
  plat uuid := '20000000-0000-4000-8000-000000000007';
  actor uuid := '30000000-0000-4000-8000-000000000001';
  tz text := 'America/Chicago';
  r jsonb; q jsonb; tx uuid;
begin
  r := public.commander_purchase_membership(1, riley, gold, 1200, 'cash', actor, 'Cashier', gen_random_uuid(), current_date, tz);
  tx := (r#>>'{transaction,id}')::uuid;
  perform pg_temp.check((select term_days = 365 and term_start is not null from public.commander_cashier_memberships where transaction_id = tx), 'sale records its own term');
  -- 335 days used, 30 left.
  update public.commander_cashier_memberships set term_start = now() - interval '335 days', sold_expires = now() + interval '30 days' where transaction_id = tx;
  update public.commander_members set membership_expires = now() + interval '30 days' where id = riley;
  q := public.commander_membership_quote(1, riley, plat, null, tz);
  perform pg_temp.check((q->>'upgrade_credit')::numeric = 98.63, 'thirty unused days of a 1200 year credit 98.63');
  -- A manager adds a monthly price to the old plan: the credit must not move.
  update public.commander_membership_plans set price_monthly = 120 where id = gold;
  q := public.commander_membership_quote(1, riley, plat, null, tz);
  perform pg_temp.check((q->>'upgrade_credit')::numeric = 98.63 and (q->>'final_price')::numeric = 1101.37, 'plan edit after the sale changes nothing');
  -- A receipt from before terms were recorded uses its own sale time.
  update public.commander_cashier_memberships set term_start = null, term_days = null where transaction_id = tx;
  update public.commander_cash_transactions set created_at = now() - interval '335 days' where id = tx;
  q := public.commander_membership_quote(1, riley, plat, null, tz);
  perform pg_temp.check((q->>'upgrade_credit')::numeric = 98.63, 'legacy receipt credits from its own sale time');
end $$;
