-- @live-proof: to_regclass('public.commander_member_events') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_member_events'::regclass) AND NOT has_table_privilege('anon','public.commander_member_events','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_events','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_events','INSERT') AND has_table_privilege('service_role','public.commander_member_events','INSERT') AND has_table_privilege('service_role','public.commander_member_events','SELECT') AND NOT has_table_privilege('service_role','public.commander_member_events','UPDATE') AND NOT has_table_privilege('service_role','public.commander_member_events','DELETE') AND has_function_privilege('service_role',to_regprocedure('public.commander_membership_economics(bigint,timestamptz,timestamptz)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_membership_economics(bigint,timestamptz,timestamptz)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_membership_economics(bigint,timestamptz,timestamptz)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_points_outstanding(bigint)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_points_outstanding(bigint)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_reward_points_outstanding(bigint)'),'EXECUTE')
-- Phase 5 (2026-12-14): Rewards Economics & Membership reporting and the
-- first-party member event stream.
--
-- 1. commander_member_events: a venue-scoped outbox. The API routes that sell,
--    hold, adjust and redeem write one row per action (best effort, never
--    blocking the action) and nudge a Realtime broadcast that carries only the
--    event type and its sequence number. Subscribers read the rows through the
--    staff API (pages/api/memberships/events.js) after the sequence they last
--    saw. RLS on; only service_role may select and insert; nobody may update or
--    delete, so the stream is append-only. dedupe_key makes a replayed action
--    write nothing twice.
-- 2. commander_membership_economics(venue, from, to): sales in the period by
--    plan (paid, list price, unused-term credit, promo discount, kind),
--    active members by plan with monthly-equivalent recurring revenue split
--    into grandfathered (their standing sale was at a lower list price than the
--    plan charges now) and current-price members, lapses in the period, promo
--    redemptions by code and the outstanding comp balance. It reads
--    commander_cashier_memberships, which no API role can read directly.
-- 3. commander_reward_points_outstanding(venue): the season points, store
--    spend and spendable points of every member with reward activity, by tier,
--    with the tier's comp multiplier and seat-fee discount, from the same
--    evaluation the desk uses (commander_member_play_rewards_eval).
begin;
set local lock_timeout = '5s';

create table if not exists public.commander_member_events (
  id bigint generated always as identity primary key,
  venue_id bigint not null,
  event_type text not null check (event_type in (
    'member.tier_upgraded', 'membership.renewed', 'membership.expired', 'membership.held',
    'reward.adjustment_created', 'reward.redeemed')),
  member_id uuid,
  subject_id text check (subject_id is null or length(subject_id) <= 120),
  dedupe_key text check (dedupe_key is null or length(dedupe_key) <= 200),
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 4096),
  created_at timestamptz not null default now(),
  constraint commander_member_events_dedupe unique (venue_id, dedupe_key)
);
create index if not exists idx_commander_member_events_venue_seq
  on public.commander_member_events (venue_id, id);
create index if not exists idx_commander_member_events_venue_type
  on public.commander_member_events (venue_id, event_type, id);

alter table public.commander_member_events enable row level security;
revoke all on table public.commander_member_events from public, anon, authenticated, service_role;
grant select, insert on table public.commander_member_events to service_role;

create or replace function public.commander_membership_economics(p_venue bigint, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_plans jsonb;
  v_unmatched jsonb;
  v_promos jsonb;
  v_lapses integer;
  v_comp numeric;
  v_now timestamptz := now();
begin
  if p_venue is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > interval '400 days' then
    raise exception using errcode = '22023', message = 'Invalid Report Period';
  end if;

  with plans as (
    select p.id, coalesce(nullif(p.name, ''), initcap(p.tier)) as name, p.tier, p.is_active,
           coalesce(p.price_change_policy, 'apply_at_next_renewal') as policy,
           t.price as current_price, t.days as term_days
      from public.commander_membership_plans p
      cross join lateral public.commander_membership_plan_term(p) t
     where p.venue_id = p_venue
  ),
  sales as (
    select l.plan_id, coalesce(l.sale_kind, 'new') as kind, tx.amount,
           coalesce(l.list_price, tx.amount) as list_price,
           coalesce(l.upgrade_credit, 0) as credit, coalesce(l.promo_discount, 0) as discount
      from public.commander_cashier_memberships l
      join public.commander_cash_transactions tx on tx.id = l.transaction_id
     where tx.venue_id = p_venue and tx.created_at >= p_from and tx.created_at <= p_to
       and tx.voided_at is null and l.void_transaction_id is null
  ),
  active as (
    select m.id, lower(coalesce(m.membership_tier, '')) as tier
      from public.commander_members m
     where m.venue_id = p_venue and m.membership_status = 'active'
       and m.membership_expires is not null and m.membership_expires > v_now
  ),
  standing as (
    -- The newest standing sale for each active member decides the plan and
    -- the price that member pays.
    select a.id as member_id, a.tier, ls.plan_id, ls.paid, ls.list_price, ls.term_days
      from active a
      left join lateral (
        select l.plan_id, tx.amount as paid, coalesce(l.list_price, tx.amount) as list_price, l.term_days
          from public.commander_cashier_memberships l
          join public.commander_cash_transactions tx on tx.id = l.transaction_id
         where l.member_id = a.id and tx.venue_id = p_venue and tx.voided_at is null and l.void_transaction_id is null
         order by tx.created_at desc
         limit 1
      ) ls on true
  ),
  placed as (
    -- A member with no recorded sale is placed on the active plan of their tier.
    select s.member_id, s.paid, s.list_price,
           coalesce(s.plan_id, (select p.id from plans p where lower(p.tier) = s.tier
                                 order by p.is_active desc, p.current_price nulls last, p.id limit 1)) as plan_id,
           s.term_days, s.plan_id is not null and s.paid is not null as has_sale
      from standing s
  ),
  active_by_plan as (
    select pl.plan_id,
           count(*) as members,
           count(*) filter (where pl.has_sale and pl.list_price < p.current_price) as grandfathered,
           count(*) filter (where pl.has_sale and pl.list_price >= p.current_price) as at_current,
           count(*) filter (where not pl.has_sale) as unrecorded,
           sum(case when pl.has_sale then pl.paid else coalesce(p.current_price, 0) end * 30.0
               / greatest(1, coalesce(pl.term_days, p.term_days, 30))) as mrr,
           sum(case when pl.has_sale and pl.list_price < p.current_price
                    then pl.paid * 30.0 / greatest(1, coalesce(pl.term_days, p.term_days, 30)) else 0 end) as grandfathered_mrr,
           sum(case when pl.has_sale and pl.list_price < p.current_price
                    then (p.current_price - pl.list_price) * 30.0 / greatest(1, coalesce(pl.term_days, p.term_days, 30)) else 0 end) as grandfathered_gap_mrr
      from placed pl join plans p on p.id = pl.plan_id
     group by pl.plan_id
  ),
  sales_by_plan as (
    select plan_id, count(*) as sales, sum(amount) as paid, sum(list_price) as list_total,
           sum(credit) as credit, sum(discount) as discount,
           count(*) filter (where kind = 'new') as new_sales,
           count(*) filter (where kind = 'renewal') as renewals,
           count(*) filter (where kind = 'upgrade') as upgrades,
           count(*) filter (where kind = 'change') as changes
      from sales group by plan_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'plan_id', p.id, 'name', p.name, 'tier', p.tier, 'is_active', p.is_active, 'price_change_policy', p.policy,
           'current_price', p.current_price, 'term_days', p.term_days,
           'active_members', coalesce(a.members, 0), 'grandfathered_members', coalesce(a.grandfathered, 0),
           'current_price_members', coalesce(a.at_current, 0), 'unrecorded_members', coalesce(a.unrecorded, 0),
           'monthly_recurring', round(coalesce(a.mrr, 0), 2),
           'grandfathered_monthly_recurring', round(coalesce(a.grandfathered_mrr, 0), 2),
           'grandfathered_monthly_gap', round(coalesce(a.grandfathered_gap_mrr, 0), 2),
           'sales', coalesce(s.sales, 0), 'sales_paid', round(coalesce(s.paid, 0), 2),
           'sales_list_total', round(coalesce(s.list_total, 0), 2),
           'upgrade_credit', round(coalesce(s.credit, 0), 2), 'promo_discount', round(coalesce(s.discount, 0), 2),
           'new_sales', coalesce(s.new_sales, 0), 'renewals', coalesce(s.renewals, 0),
           'upgrades', coalesce(s.upgrades, 0), 'changes', coalesce(s.changes, 0)
         ) order by p.is_active desc, p.name), '[]'::jsonb)
    into v_plans
    from plans p
    left join active_by_plan a on a.plan_id = p.id
    left join sales_by_plan s on s.plan_id = p.id
   where p.is_active or a.members is not null or s.sales is not null;

  -- Active members whose tier matches no plan at all.
  select jsonb_build_object('members', count(*))
    into v_unmatched
    from public.commander_members m
   where m.venue_id = p_venue and m.membership_status = 'active'
     and m.membership_expires is not null and m.membership_expires > v_now
     and not exists (select 1 from public.commander_cashier_memberships l
                       join public.commander_cash_transactions tx on tx.id = l.transaction_id
                      where l.member_id = m.id and tx.venue_id = p_venue and tx.voided_at is null and l.void_transaction_id is null)
     and not exists (select 1 from public.commander_membership_plans p
                      where p.venue_id = p_venue and lower(p.tier) = lower(coalesce(m.membership_tier, '')));

  -- A lapse: the membership ran out inside the period and has not been renewed since.
  select count(*)::integer into v_lapses
    from public.commander_members m
   where m.venue_id = p_venue and m.membership_expires >= p_from
     and m.membership_expires <= least(p_to, v_now)
     and coalesce(m.membership_status, 'active') not in ('banned', 'suspended');

  select coalesce(jsonb_agg(x order by x->>'code'), '[]'::jsonb) into v_promos
    from (
      select jsonb_build_object('promo_code_id', c.id, 'code', c.code, 'label', c.label,
               'redemptions', count(r.id), 'discount', round(coalesce(sum(r.discount), 0), 2)) as x
        from public.commander_membership_promo_redemptions r
        join public.commander_membership_promo_codes c on c.id = r.promo_code_id
       where r.venue_id = p_venue and r.voided_at is null and r.created_at >= p_from and r.created_at <= p_to
       group by c.id, c.code, c.label
    ) q;

  select round(coalesce(sum(greatest(coalesce(m.comp_balance, 0), 0)), 0), 2) into v_comp
    from public.commander_members m where m.venue_id = p_venue;

  return jsonb_build_object(
    'from', p_from, 'to', p_to, 'as_of', v_now,
    'plans', v_plans,
    'unmatched_active_members', coalesce((v_unmatched->>'members')::integer, 0),
    'lapses', v_lapses,
    'promo_codes', v_promos,
    'comp_balance_outstanding', v_comp);
end $function$;

create or replace function public.commander_reward_points_outstanding(p_venue bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  r record;
  ev jsonb;
  spent integer;
  pts integer;
  tier text;
  t jsonb;
  by_tier jsonb := '{}'::jsonb;
  total_points bigint := 0;
  total_spent bigint := 0;
  total_spendable bigint := 0;
  members integer := 0;
  enabled boolean := false;
begin
  if p_venue is null then raise exception using errcode = '22023', message = 'Venue Is Required'; end if;
  select coalesce(rr.enabled, false) into enabled from public.commander_venue_reward_rules rr where rr.venue_id = p_venue;
  if not coalesce(enabled, false) then
    return jsonb_build_object('enabled', false, 'members', 0, 'season_points', 0, 'spent', 0, 'outstanding', 0, 'by_tier', '[]'::jsonb);
  end if;
  for r in
    select m.id
      from public.commander_members m
     where m.venue_id = p_venue
       and coalesce(m.membership_status, 'active') not in ('banned', 'self_excluded')
       and (exists (select 1 from public.commander_table_sessions s where s.venue_id = p_venue and s.member_id = m.id)
         or exists (select 1 from public.commander_reward_seat_intervals i where i.venue_id = p_venue and i.member_id = m.id)
         or exists (select 1 from public.commander_reward_point_adjustments a where a.venue_id = p_venue and a.member_id = m.id))
  loop
    ev := public.commander_member_play_rewards_eval(p_venue, r.id, null);
    continue when ev is null or not coalesce((ev->>'enabled')::boolean, false);
    pts := greatest(0, coalesce((ev->>'points')::integer, 0));
    select coalesce(sum(cost_points), 0)::integer into spent from public.commander_reward_redemptions
     where venue_id = p_venue and member_id = r.id and cadence_bucket = ev->>'cadence_bucket' and voided_at is null;
    tier := coalesce(ev->>'tier', 'Standard');
    t := coalesce(by_tier->tier, jsonb_build_object('tier', tier, 'tier_label', coalesce(ev->>'tier_label', tier),
      'comp_multiplier', coalesce((ev->>'comp_multiplier')::numeric, 1),
      'seat_fee_discount_pct', coalesce((ev->>'seat_fee_discount_pct')::numeric, 0),
      'members', 0, 'season_points', 0, 'spent', 0, 'outstanding', 0));
    by_tier := by_tier || jsonb_build_object(tier, t || jsonb_build_object(
      'members', (t->>'members')::integer + 1,
      'season_points', (t->>'season_points')::bigint + pts,
      'spent', (t->>'spent')::bigint + spent,
      'outstanding', (t->>'outstanding')::bigint + greatest(0, pts - spent)));
    members := members + 1;
    total_points := total_points + pts;
    total_spent := total_spent + spent;
    total_spendable := total_spendable + greatest(0, pts - spent);
  end loop;
  return jsonb_build_object('enabled', true, 'members', members, 'season_points', total_points, 'spent', total_spent,
    'outstanding', total_spendable,
    'by_tier', coalesce((select jsonb_agg(v order by case v->>'tier' when 'Tier5' then 5 when 'VIP' then 4
                          when 'Platinum' then 3 when 'Gold' then 2 else 1 end desc)
                         from jsonb_each(by_tier) e(k, v)), '[]'::jsonb));
end $function$;

revoke all on function public.commander_membership_economics(bigint, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.commander_reward_points_outstanding(bigint) from public, anon, authenticated;
grant execute on function public.commander_membership_economics(bigint, timestamptz, timestamptz) to service_role;
grant execute on function public.commander_reward_points_outstanding(bigint) to service_role;

commit;
