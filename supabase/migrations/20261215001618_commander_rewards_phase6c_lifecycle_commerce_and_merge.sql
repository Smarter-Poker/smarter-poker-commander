-- @live-proof: has_function_privilege('service_role',to_regprocedure('public.commander_archive_previous_season(bigint)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_award_anniversary(bigint,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_refund_expired_kiosk_vouchers(bigint,integer)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_fulfill_mobile_membership_checkout(bigint,uuid,uuid,integer,text,uuid,text,text,boolean)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_issue_membership_gift_pass(bigint,uuid,numeric,text,uuid,text,text,text,integer,uuid,text,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_redeem_membership_gift_pass(bigint,text,uuid,uuid,text,text,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb)'),'EXECUTE')
-- Club Commander Phase 6c: Season Archives, Anniversary Bonus, Kiosk Auto-Refund, Duo Pricing, Mobile Checkout, Gift Passes & Hardened Duplicate-Member Merge.

begin;
set local lock_timeout = '5s';

-- =============================================================================
-- 8. Season Rollover Archive RPC, Club Anniversary Bonus RPC, and Unhonored
--    Kiosk Voucher Auto-Refund RPC
-- =============================================================================

create or replace function public.commander_archive_previous_season(p_venue bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  rr public.commander_venue_reward_rules%rowtype;
  v_tz text;
  v_cur_start timestamptz;
  v_prev_start timestamptz;
  v_prev_bucket text;
  v_archived integer := 0;
begin
  if p_venue is null then return jsonb_build_object('archived', 0, 'skipped', 'venue_required'); end if;
  select * into rr from public.commander_venue_reward_rules where venue_id = p_venue;
  if not found or not coalesce(rr.enabled, false) or coalesce(rr.reset_cadence, 'lifetime') = 'lifetime' then
    return jsonb_build_object('archived', 0, 'skipped', 'lifetime_or_off');
  end if;
  v_tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''), 'America/Chicago');
  v_prev_bucket := public.commander_prev_cadence_bucket(rr.reset_cadence, v_tz, now());
  if v_prev_bucket is null then
    return jsonb_build_object('archived', 0, 'skipped', 'no_previous_bucket');
  end if;

  if rr.reset_cadence = 'annual' then
    v_cur_start := date_trunc('year', timezone(v_tz, now())) at time zone v_tz;
    v_prev_start := (date_trunc('year', timezone(v_tz, now())) - interval '1 year') at time zone v_tz;
  elsif rr.reset_cadence = 'quarterly' then
    v_cur_start := date_trunc('quarter', timezone(v_tz, now())) at time zone v_tz;
    v_prev_start := (date_trunc('quarter', timezone(v_tz, now())) - interval '3 months') at time zone v_tz;
  else
    v_cur_start := date_trunc('month', timezone(v_tz, now())) at time zone v_tz;
    v_prev_start := (date_trunc('month', timezone(v_tz, now())) - interval '1 month') at time zone v_tz;
  end if;

  with cap as (select 3600.0 * coalesce(rr.max_session_hours, 24) as sec),
  ts as (
    select
      s.member_id,
      range_agg(tstzrange(greatest(s.started_at, v_prev_start), least(s.ended_at, v_cur_start), '[)')) as timed_mr,
      coalesce(range_agg(
        tstzrange(greatest(s.started_at, v_prev_start), greatest(s.started_at, v_prev_start) + calc.active_sec * interval '1 second', '[)')
      ) filter (where calc.active_sec > 0), '{}'::tstzmultirange) as active_mr
    from public.commander_table_sessions s
    cross join cap
    cross join lateral (
      select least(
        extract(epoch from least(s.ended_at, v_cur_start) - greatest(s.started_at, v_prev_start)),
        greatest(0, extract(epoch from least(s.ended_at, v_cur_start) - greatest(s.started_at, v_prev_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        cap.sec
      ) as active_sec
    ) calc
    where s.venue_id = p_venue and s.member_id is not null
      and s.status in ('ended', 'expired')
      and s.ended_at > v_prev_start and s.started_at < v_cur_start
      and least(s.ended_at, v_cur_start) > greatest(s.started_at, v_prev_start)
    group by s.member_id
  ), occ as (
    select
      s.member_id,
      range_agg(tstzrange(
        greatest(s.started_at, v_prev_start),
        least(s.ended_at, v_cur_start, greatest(s.started_at, v_prev_start) + cap.sec * interval '1 second'),
        '[)'
      )) as occ_mr
    from public.commander_reward_seat_intervals s
    cross join cap
    where s.venue_id = p_venue and s.member_id is not null
      and s.ended_at > v_prev_start and s.started_at < v_cur_start
      and least(s.ended_at, v_cur_start) > greatest(s.started_at, v_prev_start)
    group by s.member_id
  ), tr as (
    select m.id as member_id, count(*)::integer as entry_count
      from public.commander_tournament_entries e
      join public.commander_tournaments t on t.id = e.tournament_id
      join public.commander_members m on m.venue_id = p_venue and (
        (m.user_id is not null and e.player_id = m.user_id)
        or e.player_id = m.id
        or (e.metadata is not null and e.metadata->>'member_id' = m.id::text))
     where t.venue_id = p_venue and coalesce(t.status, 'scheduled') <> 'cancelled'
       and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
       and e.cancelled_at is null
       and coalesce(e.registered_at, e.created_at) >= v_prev_start
       and coalesce(e.registered_at, e.created_at) < v_cur_start
     group by m.id
  ), adj as (
    select a.member_id, coalesce(sum(a.points_delta), 0)::integer as bonus_points
      from public.commander_reward_point_adjustments a
     where a.venue_id = p_venue and a.created_at >= v_prev_start and a.created_at < v_cur_start
     group by a.member_id
  ), active_prev as (
    select member_id from ts union select member_id from occ union select member_id from tr union select member_id from adj
  ), scored as (
    select
      ap.member_id,
      pts.final_pts,
      rnk.final_rank,
      case rnk.final_rank when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard' end as final_tier,
      case rnk.final_rank
        when 5 then coalesce(nullif(trim(rr.tier5_label), ''), 'Elite')
        when 4 then coalesce(nullif(trim(rr.vip_label), ''), 'VIP')
        when 3 then coalesce(nullif(trim(rr.platinum_label), ''), 'Platinum')
        when 2 then coalesce(nullif(trim(rr.gold_label), ''), 'Gold')
        else coalesce(nullif(trim(rr.standard_label), ''), 'Standard')
      end as final_label
    from active_prev ap
    join public.commander_members m on m.id = ap.member_id and m.venue_id = p_venue
    left join ts on ts.member_id = ap.member_id
    left join occ on occ.member_id = ap.member_id
    left join tr on tr.member_id = ap.member_id
    left join adj on adj.member_id = ap.member_id
    cross join lateral (
      select greatest(0,
        floor((public.commander_multirange_seconds(
          (coalesce(occ.occ_mr, '{}'::tstzmultirange) - coalesce(ts.timed_mr, '{}'::tstzmultirange))
          + coalesce(ts.active_mr, '{}'::tstzmultirange)
        ) * coalesce(rr.points_per_hour, 10) / 3600.0) * coalesce(rr.promo_multiplier, 1.00))::integer
        + coalesce(tr.entry_count, 0) * coalesce(rr.points_per_tournament, 0)
        + coalesce(adj.bonus_points, 0)
      ) as final_pts
    ) pts
    cross join lateral (
      select case
        when coalesce(rr.tier_count, 4) >= 5 and pts.final_pts >= coalesce(rr.tier5_points, 1000) then 5
        when coalesce(rr.tier_count, 4) >= 4 and pts.final_pts >= coalesce(rr.vip_points, 500) then 4
        when pts.final_pts >= coalesce(rr.platinum_points, 250) then 3
        when pts.final_pts >= coalesce(rr.gold_points, 100) then 2
        else 1
      end as final_rank
    ) rnk
    where pts.final_pts > 0
  )
  insert into public.commander_reward_season_archives (
    venue_id, member_id, cadence_bucket, final_points, final_tier, final_tier_label, carryover_points, soft_landing_tier
  )
  select
    p_venue,
    sc.member_id,
    v_prev_bucket,
    sc.final_pts,
    sc.final_tier,
    sc.final_label,
    case when rr.soft_landing_mode = 'carryover_pct' and coalesce(rr.carryover_pct, 0) > 0
         then floor(sc.final_pts * rr.carryover_pct / 100.0)::integer else 0 end,
    case when rr.soft_landing_mode = 'drop_one_tier' and sc.final_rank >= 3 then
      case sc.final_rank - 1 when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard' end
    else null end
  from scored sc
  on conflict (venue_id, member_id, cadence_bucket) do nothing;

  get diagnostics v_archived = row_count;
  return jsonb_build_object('archived', v_archived, 'cadence_bucket', v_prev_bucket);
end $function$;
revoke all on function public.commander_archive_previous_season(bigint) from public, anon, authenticated;
grant execute on function public.commander_archive_previous_season(bigint) to service_role;

create or replace function public.commander_reward_award_anniversary(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  tz text;
  today date;
  enrolled date;
  anniv date;
  years_active integer;
begin
  select * into m from public.commander_members where id = p_member and venue_id = p_venue;
  if not found or m.created_at is null then
    return jsonb_build_object('anniversary_week', false, 'awarded', false);
  end if;
  tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''), 'America/Chicago');
  today := (timezone(tz, now()))::date;
  enrolled := (timezone(tz, m.created_at))::date;

  anniv := make_date(
    extract(year from today)::int,
    extract(month from enrolled)::int,
    least(
      extract(day from enrolled)::int,
      extract(day from (make_date(extract(year from today)::int, extract(month from enrolled)::int, 1) + interval '1 month - 1 day'))::int
    )
  );
  if abs(today - anniv) > 3 then
    if abs(today - (anniv + interval '1 year')::date) <= 3 then anniv := (anniv + interval '1 year')::date;
    elsif abs(today - (anniv - interval '1 year')::date) <= 3 then anniv := (anniv - interval '1 year')::date;
    else return jsonb_build_object('anniversary_week', false, 'awarded', false);
    end if;
  end if;

  years_active := extract(year from anniv)::int - extract(year from enrolled)::int;
  if years_active < 1 then
    return jsonb_build_object('anniversary_week', false, 'awarded', false);
  end if;

  select * into r from public.commander_venue_reward_rules where venue_id = p_venue;
  if not found or not r.enabled or coalesce(r.anniversary_bonus, 0) <= 0 then
    return jsonb_build_object('anniversary_week', true, 'awarded', false, 'anniversary', anniv, 'years', years_active);
  end if;

  insert into public.commander_reward_point_adjustments(venue_id, member_id, points_delta, source, reason, created_by_name)
    values (p_venue, p_member, r.anniversary_bonus,
            'auto:anniversary:' || p_member || ':' || extract(year from anniv)::int,
            format('Club Anniversary: Year %s', years_active), 'Rewards')
    on conflict (venue_id, source) where source like 'auto:%' do nothing;

  if found then
    perform public.commander_refresh_member_earned_snapshot(p_venue, p_member);
    return jsonb_build_object('anniversary_week', true, 'awarded', true, 'points', r.anniversary_bonus, 'anniversary', anniv, 'years', years_active);
  end if;
  return jsonb_build_object('anniversary_week', true, 'awarded', false, 'points', r.anniversary_bonus, 'anniversary', anniv, 'years', years_active);
end $function$;
revoke all on function public.commander_reward_award_anniversary(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_award_anniversary(bigint, uuid) to service_role;

create or replace function public.commander_refund_expired_kiosk_vouchers(p_venue bigint, p_max_age_hours integer default 24)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_hours integer := greatest(1, least(coalesce(p_max_age_hours, 24), 720));
  v_count integer := 0;
  v_points bigint := 0;
  v_rec record;
begin
  if p_venue is null then raise exception using errcode = '22023', message = 'Venue Is Required'; end if;

  for v_rec in
    update public.commander_reward_redemptions
       set voided_at = now(),
           void_reason = 'expired_unhonored_voucher'
     where venue_id = p_venue
       and channel = 'kiosk'
       and fulfilled_at is null
       and voided_at is null
       and created_at < now() - make_interval(hours => v_hours)
    returning id, member_id, item_id, cost_points
  loop
    v_count := v_count + 1;
    v_points := v_points + coalesce(v_rec.cost_points, 0);
    update public.commander_reward_store_items
       set stock = stock + 1, updated_at = now()
     where id = v_rec.item_id and venue_id = p_venue and stock is not null;
    perform public.commander_refresh_member_earned_snapshot(p_venue, v_rec.member_id);
  end loop;

  return jsonb_build_object('refunded_count', v_count, 'refunded_points', v_points);
end $function$;
revoke all on function public.commander_refund_expired_kiosk_vouchers(bigint, integer) from public, anon, authenticated;
grant execute on function public.commander_refund_expired_kiosk_vouchers(bigint, integer) to service_role;

-- =============================================================================
-- 9. Grandfathering & Household/Duo Pricing in commander_membership_price,
--    Mobile Self-Serve Stripe Fulfillment RPC, and Gift Pass Issue/Redeem RPCs
-- =============================================================================

create or replace function public.commander_membership_price(
  p_venue bigint, p_member uuid, p_plan uuid, p_promo_code text, p_timezone text, p_lock boolean, p_with_credit boolean)
returns jsonb
language plpgsql
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  promo public.commander_membership_promo_codes%rowtype;
  list_price numeric;
  standing_list numeric;
  grandfathered boolean := false;
  term_days integer;
  last_days integer;
  kind text := 'new';
  starts timestamptz := now();
  expires timestamptz;
  credit numeric := 0;
  discount numeric := 0;
  duo_discount numeric := 0;
  final numeric;
  paid numeric;
  term_start timestamptz;
  term_s numeric;
  remaining_s numeric;
  v_code text := upper(nullif(trim(coalesce(p_promo_code,'')),''));
  used integer;
  used_by_member integer;
  v_active boolean;
begin
  if p_member is null or p_plan is null or nullif(trim(coalesce(p_timezone,'')),'') is null then
    raise exception using errcode='22023',message='Invalid Membership Quote';
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  select * into plan from public.commander_membership_plans where venue_id=p_venue and id=p_plan and is_active;
  if not found then raise exception using errcode='22023',message='Membership Plan Is Unavailable At This Club'; end if;
  select t.price, t.days into list_price, term_days from public.commander_membership_plan_term(plan) t;
  if list_price is null or nullif(trim(plan.tier),'') is null then
    raise exception using errcode='22023',message='Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;

  v_active := m.membership_status='active' and m.membership_expires is not null and m.membership_expires > now()
    and nullif(trim(coalesce(m.membership_tier,'')),'') is not null;

  if v_active and lower(m.membership_tier)=lower(plan.tier) then
    kind := 'renewal';
    starts := m.membership_expires;
    if coalesce(plan.price_change_policy, 'apply_at_next_renewal') = 'grandfather_existing' then
      select coalesce(l.list_price, tx.amount) into standing_list
        from public.commander_cashier_memberships l
        join public.commander_cash_transactions tx on tx.id = l.transaction_id
       where l.member_id = p_member and tx.venue_id = p_venue
         and tx.voided_at is null and l.void_transaction_id is null
         and (l.plan_id = p_plan or lower(coalesce(l.plan_name, '')) = lower(coalesce(plan.name, '')))
       order by tx.created_at desc limit 1;
      if found and standing_list is not null and standing_list >= 0 and standing_list < list_price then
        list_price := standing_list;
        grandfathered := true;
      end if;
    end if;
  elsif v_active and p_with_credit then
    kind := 'change';
    select tx.amount, coalesce(l.term_start, tx.created_at), l.term_days into paid, term_start, last_days
      from public.commander_cashier_memberships l
      join public.commander_cash_transactions tx on tx.id=l.transaction_id
     where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null
       and l.void_transaction_id is null and l.sold_expires=m.membership_expires
     order by tx.created_at desc limit 1;
    if found and paid > 0 then
      term_s := coalesce(last_days*86400.0, extract(epoch from (m.membership_expires - term_start)));
      if term_s > 0 then
        remaining_s := least(term_s, extract(epoch from (m.membership_expires - greatest(now(), term_start))));
        credit := round(paid * greatest(0, remaining_s) / term_s, 2);
        credit := least(credit, paid, list_price);
        kind := 'upgrade';
      end if;
    end if;
  end if;
  expires := (timezone(p_timezone, starts) + make_interval(days=>term_days)) at time zone p_timezone;

  -- Household / Spouse / Duo linked primary active member discount (non-stacking max with promo code)
  if coalesce(plan.duo_discount_pct, 0) > 0
     and m.household_primary_member_id is not null
     and m.household_primary_member_id <> m.id
     and exists (
       select 1 from public.commander_members pm
        where pm.id = m.household_primary_member_id
          and pm.venue_id = p_venue
          and pm.membership_status = 'active'
          and pm.membership_expires is not null
          and pm.membership_expires > now()
     ) then
    duo_discount := round(list_price * plan.duo_discount_pct / 100.0, 2);
  end if;

  if v_code is not null then
    if p_lock then
      select * into promo from public.commander_membership_promo_codes
        where venue_id=p_venue and commander_membership_promo_codes.code=v_code for update;
    else
      select * into promo from public.commander_membership_promo_codes
        where venue_id=p_venue and commander_membership_promo_codes.code=v_code;
    end if;
    if not found or not promo.is_active then
      raise exception using errcode='22023',message='Promo Code Not Found';
    end if;
    if (promo.starts_at is not null and now() < promo.starts_at) or (promo.ends_at is not null and now() >= promo.ends_at) then
      raise exception using errcode='22023',message='Promo Code Is Not Active Right Now';
    end if;
    if promo.plan_id is not null and promo.plan_id <> p_plan then
      raise exception using errcode='22023',message='Promo Code Does Not Apply To This Plan';
    end if;
    if promo.first_purchase_only and exists(
      select 1 from public.commander_cashier_memberships l
        join public.commander_cash_transactions tx on tx.id=l.transaction_id
       where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null) then
      raise exception using errcode='22023',message='Promo Code Is For A First Membership Only';
    end if;
    select count(*), count(*) filter (where member_id=p_member) into used, used_by_member
      from public.commander_membership_promo_redemptions where promo_code_id=promo.id and voided_at is null;
    if promo.max_redemptions is not null and used >= promo.max_redemptions then
      raise exception using errcode='22023',message='Promo Code Has Been Fully Redeemed';
    end if;
    if used_by_member >= promo.per_member_limit then
      raise exception using errcode='22023',message='This Member Already Used This Promo Code';
    end if;
    discount := case promo.kind
      when 'percent' then round(list_price * promo.value / 100, 2)
      when 'amount' then least(promo.value, list_price)
      else greatest(0, list_price - promo.value) end;
  end if;

  if duo_discount > discount then
    discount := duo_discount;
    v_code := null;
  else
    duo_discount := 0;
  end if;

  final := greatest(0, round(list_price - discount - credit, 2));
  credit := least(credit, greatest(0, list_price - discount));

  return jsonb_build_object(
    'kind', kind, 'plan_id', plan.id, 'plan_name', coalesce(nullif(plan.name,''), initcap(plan.tier)),
    'tier', plan.tier, 'term_days', term_days, 'list_price', list_price, 'grandfathered', grandfathered,
    'upgrade_credit', credit, 'promo_discount', discount, 'duo_discount', duo_discount, 'final_price', final,
    'promo_code_id', case when v_code is null then null else promo.id end,
    'promo_code', case when v_code is null then null else promo.code end,
    'promo_label', case when v_code is null then null else nullif(promo.label,'') end,
    'starts_at', starts, 'expires_at', expires,
    'current_tier', m.membership_tier, 'current_expires', m.membership_expires);
end $function$;
revoke all on function public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean) from public, anon, authenticated, service_role;

create or replace function public.commander_fulfill_mobile_membership_checkout(
  p_venue bigint,
  p_member uuid,
  p_plan uuid,
  p_paid_cents integer,
  p_session_id text,
  p_operation uuid,
  p_timezone text,
  p_promo_code text default null,
  p_apply_credit boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'stripe:' || p_venue || ':membership_' || p_operation;
  v_price numeric := round(coalesce(p_paid_cents, -1) / 100.0, 2);
  v_tz text := coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'America/Chicago');
  q jsonb;
  v_list numeric;
  v_credit numeric;
  v_disc numeric;
  expires timestamptz;
  plan_name text;
  revision uuid;
  note text;
begin
  if p_venue is null or p_member is null or p_plan is null or p_operation is null
     or p_paid_cents is null or p_paid_cents < 50 or p_paid_cents > 5000000
     or nullif(trim(coalesce(p_session_id, '')), '') is null then
    raise exception using errcode = '22023', message = 'Invalid Mobile Membership Checkout';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(sale_key, 0));
  select * into tx from public.commander_cash_transactions where venue_id = p_venue and idempotency_key = sale_key;
  if found then
    select * into link from public.commander_cashier_memberships where transaction_id = tx.id;
    if link.member_id is distinct from p_member or link.plan_id is distinct from p_plan then
      raise exception using errcode = '23505', message = 'The Checkout Key Belongs To Another Member Plan';
    end if;
    select * into m from public.commander_members where id = p_member and venue_id = p_venue;
    return jsonb_build_object(
      'transaction', to_jsonb(tx), 'member_id', p_member, 'plan_name', link.plan_name,
      'expires_at', link.sold_expires,
      'membership', jsonb_build_object('membership_tier', m.membership_tier, 'membership_status', m.membership_status, 'membership_expires', m.membership_expires),
      'sale_kind', link.sale_kind, 'replayed', true
    );
  end if;

  select * into m from public.commander_members where id = p_member and venue_id = p_venue for update;
  if not found then raise exception using errcode = '22023', message = 'Member Card Not Found At This Club'; end if;
  if m.membership_status in ('suspended', 'banned') then
    raise exception using errcode = '22023', message = 'This Member Card Is Restricted';
  end if;

  select * into plan from public.commander_membership_plans where venue_id = p_venue and id = p_plan for share;
  if not found then raise exception using errcode = '22023', message = 'Membership Plan Not Found At This Club'; end if;

  -- Try exact quote first; if time elapsed slightly shifted prorated cents after Stripe
  -- settled, honor the verified Stripe payment amount and exact plan term days safely.
  begin
    q := public.commander_membership_price(p_venue, p_member, p_plan, p_promo_code, v_tz, true, coalesce(p_apply_credit, false));
    v_list := (q->>'list_price')::numeric;
    v_credit := (q->>'upgrade_credit')::numeric;
    v_disc := (q->>'promo_discount')::numeric;
    expires := (q->>'expires_at')::timestamptz;
    plan_name := q->>'plan_name';
  exception when others then
    declare
      t_price numeric;
      t_days integer;
      v_starts timestamptz := case
        when m.membership_status = 'active' and m.membership_expires is not null and m.membership_expires > now()
             and lower(coalesce(m.membership_tier, '')) = lower(plan.tier)
        then m.membership_expires else now() end;
    begin
      select t.price, t.days into t_price, t_days from public.commander_membership_plan_term(plan) t;
      v_list := coalesce(t_price, v_price);
      v_credit := greatest(0, v_list - v_price);
      v_disc := 0;
      expires := (timezone(v_tz, v_starts) + make_interval(days => coalesce(t_days, 30))) at time zone v_tz;
      plan_name := coalesce(nullif(plan.name, ''), initcap(plan.tier));
      q := jsonb_build_object('kind', 'renewal', 'starts_at', v_starts, 'term_days', coalesce(t_days, 30), 'promo_code_id', null);
    end;
  end;

  note := format('Mobile Stripe Membership: %s (Expires %s) [STRIPE:%s] [MEMBER:%s]',
                 plan_name, timezone(v_tz, expires)::date, left(trim(p_session_id), 80), p_member);

  update public.commander_members
     set membership_tier = plan.tier,
         membership_status = 'active',
         membership_expires = expires,
         membership_active = true,
         updated_at = now(),
         last_edited_at = now(),
         last_edited_by = 'Mobile Self-Renewal'
   where id = p_member and venue_id = p_venue
   returning cashier_membership_revision into revision;

  insert into public.commander_cash_transactions
    (venue_id, player_name, type, amount, chip_count, payment_method, processed_by, notes, idempotency_key)
  values
    (p_venue, trim(concat_ws(' ', m.first_name, m.last_name)), 'membership', v_price, v_price, 'online_card', null, note, sale_key)
  returning * into tx;

  insert into public.commander_cashier_memberships
    (transaction_id, member_id, plan_id, plan_name, before_tier, before_status, before_expires, sold_expires, revision,
     list_price, upgrade_credit, promo_code_id, promo_discount, sale_kind, term_start, term_days)
  values
    (tx.id, p_member, p_plan, plan_name, m.membership_tier, m.membership_status, m.membership_expires, expires, revision,
     v_list, v_credit, (q->>'promo_code_id')::uuid, v_disc, coalesce(q->>'kind', 'renewal'),
     (q->>'starts_at')::timestamptz, (q->>'term_days')::integer);

  if q->>'promo_code_id' is not null then
    insert into public.commander_membership_promo_redemptions(promo_code_id, venue_id, member_id, transaction_id, discount)
      values ((q->>'promo_code_id')::uuid, p_venue, p_member, tx.id, v_disc);
  end if;

  perform public.commander_reward_award_referral(p_venue, p_member);
  perform public.commander_refresh_member_earned_snapshot(p_venue, p_member);

  insert into public.commander_member_events(venue_id, event_type, member_id, subject_id, dedupe_key, payload)
    values (p_venue, 'membership.renewed', p_member, tx.id::text, 'membership.renewed:' || tx.id::text,
            jsonb_build_object('plan_name', plan_name, 'tier', plan.tier, 'amount', v_price, 'channel', 'mobile_stripe'))
    on conflict (venue_id, dedupe_key) do nothing;

  return jsonb_build_object(
    'transaction', to_jsonb(tx), 'member_id', p_member, 'plan_name', plan_name, 'expires_at', expires,
    'membership', jsonb_build_object('membership_tier', plan.tier, 'membership_status', 'active', 'membership_expires', expires),
    'sale_kind', coalesce(q->>'kind', 'renewal'), 'replayed', false
  );
end $function$;
revoke all on function public.commander_fulfill_mobile_membership_checkout(bigint,uuid,uuid,integer,text,uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.commander_fulfill_mobile_membership_checkout(bigint,uuid,uuid,integer,text,uuid,text,text,boolean) to service_role;

create or replace function public.commander_issue_membership_gift_pass(
  p_venue bigint,
  p_plan uuid,
  p_price numeric,
  p_method text,
  p_purchaser_member uuid,
  p_purchaser_name text,
  p_recipient_name text,
  p_gift_code text,
  p_expires_days integer,
  p_actor uuid,
  p_actor_name text,
  p_operation uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  plan public.commander_membership_plans%rowtype;
  gp public.commander_membership_gift_passes%rowtype;
  tx public.commander_cash_transactions%rowtype;
  v_code text := upper(trim(coalesce(p_gift_code, '')));
  v_days integer := greatest(1, least(coalesce(p_expires_days, 365), 1825));
  v_plan_name text;
  sale_key text := 'giftpass:' || p_venue || ':' || p_operation;
begin
  if p_venue is null or p_plan is null or p_operation is null or p_actor is null
     or p_price is null or p_price < 0 or p_price > 1000000 or p_price <> round(p_price, 2)
     or v_code !~ '^[A-Z0-9-]{6,32}$' or nullif(trim(coalesce(p_method, '')), '') is null then
    raise exception using errcode = '22023', message = 'Invalid Gift Membership Request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(sale_key, 0));
  select * into gp from public.commander_membership_gift_passes where operation_id = p_operation;
  if found then
    if gp.venue_id <> p_venue or gp.plan_id <> p_plan then
      raise exception using errcode = '23505', message = 'The Gift Pass Key Belongs To Another Request';
    end if;
    return jsonb_build_object('gift_pass', to_jsonb(gp), 'replayed', true);
  end if;

  select * into plan from public.commander_membership_plans where id = p_plan and venue_id = p_venue and is_active;
  if not found then raise exception using errcode = '22023', message = 'Membership Plan Is Unavailable At This Club'; end if;
  v_plan_name := coalesce(nullif(trim(plan.name), ''), initcap(plan.tier));

  if p_price > 0 then
    insert into public.commander_cash_transactions
      (venue_id, player_name, type, amount, chip_count, payment_method, processed_by, notes, idempotency_key)
    values
      (p_venue, coalesce(nullif(trim(coalesce(p_purchaser_name, '')), ''), 'Gift Purchaser'),
       'membership', p_price, p_price, trim(p_method), p_actor,
       format('Gift Membership Issued: %s [%s]', v_plan_name, v_code)
       || case when p_purchaser_member is not null then format(' [MEMBER:%s]', p_purchaser_member) else '' end,
       sale_key)
    returning * into tx;
  end if;

  insert into public.commander_membership_gift_passes (
    venue_id, plan_id, plan_name, plan_tier, gift_code, amount_paid, payment_method,
    purchaser_member_id, purchaser_name, recipient_name, status, operation_id, transaction_id,
    expires_at, issued_by_staff_id, issued_by_name
  ) values (
    p_venue, plan.id, v_plan_name, plan.tier, v_code, p_price, trim(p_method),
    p_purchaser_member, left(trim(coalesce(p_purchaser_name, '')), 120),
    left(trim(coalesce(p_recipient_name, '')), 120), 'issued', p_operation, tx.id,
    now() + make_interval(days => v_days), p_actor, left(trim(coalesce(p_actor_name, '')), 120)
  ) returning * into gp;

  insert into public.commander_member_events(venue_id, event_type, member_id, subject_id, dedupe_key, payload)
    values (p_venue, 'membership.gift_issued', p_purchaser_member, gp.id::text, 'membership.gift_issued:' || gp.id::text,
            jsonb_build_object('gift_code', gp.gift_code, 'plan_name', gp.plan_name, 'amount_paid', gp.amount_paid))
    on conflict (venue_id, dedupe_key) do nothing;

  return jsonb_build_object('gift_pass', to_jsonb(gp), 'transaction', case when tx.id is not null then to_jsonb(tx) else null end, 'replayed', false);
end $function$;
revoke all on function public.commander_issue_membership_gift_pass(bigint,uuid,numeric,text,uuid,text,text,text,integer,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.commander_issue_membership_gift_pass(bigint,uuid,numeric,text,uuid,text,text,text,integer,uuid,text,uuid) to service_role;

create or replace function public.commander_redeem_membership_gift_pass(
  p_venue bigint,
  p_gift_code text,
  p_member uuid,
  p_actor uuid,
  p_actor_name text,
  p_timezone text,
  p_operation uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  gp public.commander_membership_gift_passes%rowtype;
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  v_code text := upper(trim(coalesce(p_gift_code, '')));
  v_tz text := coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'America/Chicago');
  term_days integer;
  term_price numeric;
  starts timestamptz;
  expires timestamptz;
begin
  if p_venue is null or p_member is null or p_operation is null or v_code = '' then
    raise exception using errcode = '22023', message = 'Gift Code And Member Card Are Required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('giftpass_redeem:' || p_venue || ':' || v_code, 0));
  select * into gp from public.commander_membership_gift_passes where venue_id = p_venue and gift_code = v_code for update;
  if not found then raise exception using errcode = '22023', message = 'Gift Membership Code Not Found At This Club'; end if;

  if gp.status = 'redeemed' then
    if gp.redeemed_by_member_id = p_member then
      select * into m from public.commander_members where id = p_member and venue_id = p_venue;
      return jsonb_build_object('gift_pass', to_jsonb(gp), 'member_id', p_member, 'expires_at', m.membership_expires, 'replayed', true);
    end if;
    raise exception using errcode = '22023', message = 'This Gift Membership Pass Has Already Been Redeemed';
  end if;
  if gp.status = 'voided' or gp.voided_at is not null then
    raise exception using errcode = '22023', message = 'This Gift Membership Pass Was Voided';
  end if;
  if gp.expires_at is not null and gp.expires_at <= now() then
    raise exception using errcode = '22023', message = 'This Gift Membership Pass Has Expired';
  end if;

  select * into m from public.commander_members where id = p_member and venue_id = p_venue for update;
  if not found then raise exception using errcode = '22023', message = 'Member Card Not Found At This Club'; end if;
  if m.membership_status in ('suspended', 'banned') then
    raise exception using errcode = '22023', message = 'This Member Card Is Restricted';
  end if;

  select * into plan from public.commander_membership_plans where id = gp.plan_id and venue_id = p_venue;
  if found then
    select t.price, t.days into term_price, term_days from public.commander_membership_plan_term(plan) t;
  end if;
  term_days := coalesce(term_days, case lower(gp.plan_tier) when 'daily' then 1 when 'weekly' then 7 when 'yearly' then 365 else 30 end);

  starts := case
    when m.membership_status = 'active' and m.membership_expires is not null and m.membership_expires > now()
         and lower(coalesce(m.membership_tier, '')) = lower(gp.plan_tier)
    then m.membership_expires else now() end;
  expires := (timezone(v_tz, starts) + make_interval(days => term_days)) at time zone v_tz;

  update public.commander_members
     set membership_tier = gp.plan_tier,
         membership_status = 'active',
         membership_active = true,
         membership_expires = expires,
         updated_at = now(),
         last_edited_at = now(),
         last_edited_by = coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Gift Pass Redemption'),
         last_edited_by_staff_id = p_actor
   where id = p_member and venue_id = p_venue;

  update public.commander_membership_gift_passes
     set status = 'redeemed',
         redeemed_by_member_id = p_member,
         redeemed_at = now()
   where id = gp.id
   returning * into gp;

  insert into public.commander_member_events(venue_id, event_type, member_id, subject_id, dedupe_key, payload)
    values (p_venue, 'membership.gift_redeemed', p_member, gp.id::text, 'membership.gift_redeemed:' || gp.id::text,
            jsonb_build_object('gift_code', gp.gift_code, 'plan_name', gp.plan_name, 'expires_at', expires))
    on conflict (venue_id, dedupe_key) do nothing;

  return jsonb_build_object('gift_pass', to_jsonb(gp), 'member_id', p_member, 'expires_at', expires, 'replayed', false);
end $function$;
revoke all on function public.commander_redeem_membership_gift_pass(bigint,text,uuid,uuid,text,text,uuid) from public, anon, authenticated;
grant execute on function public.commander_redeem_membership_gift_pass(bigint,text,uuid,uuid,text,text,uuid) to service_role;

-- =============================================================================
-- 10. Hardened commander_merge_duplicate_members — Re-parents ALL Phase 2–6
--     Member-Linked Tables Safely (Preventing ON DELETE CASCADE Data Loss &
--     Unique Constraint Collisions) and Refreshes Surviving Earned Snapshot
-- =============================================================================

create or replace function public.commander_merge_duplicate_members(
  p_venue_id integer,
  p_source_id uuid,
  p_target_id uuid,
  p_actor_staff_id uuid,
  p_actor_name text,
  p_merge_reason text,
  p_target_patch jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_src public.commander_members%rowtype;
  v_tgt public.commander_members%rowtype;
  v_updated public.commander_members%rowtype;
  v_clean_reason text := nullif(trim(coalesce(p_merge_reason, '')), '');
  v_patch jsonb := coalesce(p_target_patch, '{}'::jsonb);
  v_src_active_sessions integer := 0;
  v_tgt_active_sessions integer := 0;
  v_merged_status text;
  v_merged_active boolean;
  v_merged_expires timestamptz;
  v_merged_expires_at timestamptz;
  v_merged_last_visit timestamptz;
  v_merged_user_id uuid;
  v_merged_referred_by uuid;
  v_merged_household_primary uuid;
  v_merged_prev_qrs text[];
  v_merged_notes text;
  v_row_count integer;
  v_moved jsonb := '{}'::jsonb;
  v_src_comp public.commander_comp_balances%rowtype;
  v_tgt_comp public.commander_comp_balances%rowtype;
begin
  if p_venue_id is null or p_source_id is null or p_target_id is null or p_actor_staff_id is null then
    raise exception using errcode = '22023', message = 'Venue, Source Member, Target Member, And Staff Actor Are Required';
  end if;
  if p_source_id = p_target_id then
    raise exception using errcode = '22023', message = 'Cannot Merge A Member Record Into Itself';
  end if;
  if v_clean_reason is null or length(v_clean_reason) < 3 then
    raise exception using errcode = '22023', message = 'A Merge Reason Of At Least 3 Characters Is Required';
  end if;

  perform 1
  from public.commander_members
  where venue_id = p_venue_id and id in (p_source_id, p_target_id)
  order by id asc
  for update;

  select * into v_src from public.commander_members where id = p_source_id and venue_id = p_venue_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'Source Member Record Not Found At This Venue';
  end if;

  select * into v_tgt from public.commander_members where id = p_target_id and venue_id = p_venue_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'Target Member Record Not Found At This Venue';
  end if;

  if coalesce(v_src.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%'
     or coalesce(v_tgt.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%' then
    raise exception using errcode = '22023', message = 'Lawfully Erased Member Records Cannot Be Merged';
  end if;

  if v_src.user_id is not null and v_tgt.user_id is not null and v_src.user_id <> v_tgt.user_id then
    raise exception using errcode = '23505', message = 'Both Members Are Linked To Different Smarter.Poker Accounts. Unlink One Before Merging.';
  end if;

  select count(*) into v_src_active_sessions
  from public.commander_table_sessions
  where venue_id = p_venue_id and member_id = p_source_id and status in ('active', 'paused', 'meal_break');

  select count(*) into v_tgt_active_sessions
  from public.commander_table_sessions
  where venue_id = p_venue_id and member_id = p_target_id and status in ('active', 'paused', 'meal_break');

  if v_src_active_sessions > 0 and v_tgt_active_sessions > 0 then
    raise exception using errcode = '22023', message = 'Both Members Have Active Table Sessions. Close One Session Before Merging.';
  end if;

  if lower(coalesce(v_src.membership_status, '')) = 'banned' or lower(coalesce(v_tgt.membership_status, '')) = 'banned' then
    v_merged_status := 'banned';
    v_merged_active := false;
  elsif lower(coalesce(v_src.membership_status, '')) = 'suspended' or lower(coalesce(v_tgt.membership_status, '')) = 'suspended' then
    v_merged_status := 'suspended';
    v_merged_active := false;
  elsif lower(coalesce(v_tgt.membership_status, '')) = 'active' or lower(coalesce(v_src.membership_status, '')) = 'active' then
    v_merged_status := 'active';
    v_merged_active := true;
  else
    v_merged_status := coalesce(nullif(v_tgt.membership_status, ''), nullif(v_src.membership_status, ''), 'expired');
    v_merged_active := coalesce(v_tgt.membership_active, false) or coalesce(v_src.membership_active, false);
  end if;

  v_merged_expires := greatest(v_tgt.membership_expires, v_src.membership_expires);
  v_merged_expires_at := greatest(v_tgt.membership_expires_at, v_src.membership_expires_at, v_merged_expires);
  v_merged_last_visit := greatest(v_tgt.last_visit, v_src.last_visit);
  v_merged_user_id := coalesce(v_tgt.user_id, v_src.user_id);
  v_merged_referred_by := coalesce(
    case when v_tgt.referred_by_member_id is distinct from p_source_id then v_tgt.referred_by_member_id end,
    case when v_src.referred_by_member_id is distinct from p_target_id then v_src.referred_by_member_id end
  );
  v_merged_household_primary := coalesce(
    case when v_tgt.household_primary_member_id is distinct from p_source_id then v_tgt.household_primary_member_id end,
    case when v_src.household_primary_member_id is distinct from p_target_id then v_src.household_primary_member_id end
  );

  select coalesce(array_agg(distinct q) filter (where q is not null and length(trim(q)) > 0), array[]::text[])
  into v_merged_prev_qrs
  from unnest(
    coalesce(v_tgt.previous_qr_codes, array[]::text[])
    || coalesce(v_src.previous_qr_codes, array[]::text[])
    || case when v_src.qr_code is not null and v_src.qr_code <> coalesce(v_tgt.qr_code, '') then array[v_src.qr_code] else array[]::text[] end
  ) as q;

  v_merged_notes := trim(concat_ws(E'\n',
    nullif(trim(coalesce(v_tgt.notes, '')), ''),
    case when nullif(trim(coalesce(v_src.notes, '')), '') is not null
         then format('[MERGED_FROM:%s] %s', coalesce(v_src.member_number, v_src.id::text), trim(v_src.notes))
         else null end
  ));

  -- Core member-linked operational & financial tables
  update public.commander_member_comp_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('comp_log', v_row_count);

  update public.commander_member_invites set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('invites', v_row_count);

  update public.commander_player_reputation set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_player_reputation set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;

  update public.commander_reward_point_adjustments set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('reward_adjustments', v_row_count);

  -- commander_reward_tier_events has UNIQUE (venue_id, member_id, new_tier, cadence_bucket)
  delete from public.commander_reward_tier_events s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_reward_tier_events t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.new_tier = s.new_tier and t.cadence_bucket = s.cadence_bucket
     );
  update public.commander_reward_tier_events set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('tier_events', v_row_count);

  -- Phase 2–6 Rewards, Lifecycle, Alerts, Messages, Archives & Gift Passes (MUST move BEFORE deleting p_source_id!)
  update public.commander_reward_redemptions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('reward_redemptions', v_row_count);

  update public.commander_membership_holds set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('membership_holds', v_row_count);

  update public.commander_membership_promo_redemptions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('promo_redemptions', v_row_count);

  update public.commander_guest_pass_uses set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('guest_pass_uses', v_row_count);

  -- commander_host_alerts has UNIQUE (venue_id, member_id, business_date, kind) and ON DELETE CASCADE
  delete from public.commander_host_alerts s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_host_alerts t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.business_date = s.business_date and t.kind = s.kind
     );
  update public.commander_host_alerts set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('host_alerts', v_row_count);

  -- commander_member_message_log has UNIQUE (venue_id, member_id, dedupe_key)
  delete from public.commander_member_message_log s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_member_message_log t
        where t.venue_id = p_venue_id and t.member_id = p_target_id
          and t.dedupe_key = s.dedupe_key
     );
  update public.commander_member_message_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('member_message_log', v_row_count);

  -- commander_reward_season_archives has UNIQUE (venue_id, member_id, cadence_bucket)
  update public.commander_reward_season_archives t
     set final_points = t.final_points + s.final_points,
         carryover_points = t.carryover_points + s.carryover_points
    from public.commander_reward_season_archives s
   where t.venue_id = p_venue_id and t.member_id = p_target_id
     and s.venue_id = p_venue_id and s.member_id = p_source_id
     and t.cadence_bucket = s.cadence_bucket;
  delete from public.commander_reward_season_archives s
   where s.venue_id = p_venue_id and s.member_id = p_source_id
     and exists (
       select 1 from public.commander_reward_season_archives t
        where t.venue_id = p_venue_id and t.member_id = p_target_id and t.cadence_bucket = s.cadence_bucket
     );
  update public.commander_reward_season_archives set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('season_archives', v_row_count);

  update public.commander_membership_gift_passes set purchaser_member_id = p_target_id where venue_id = p_venue_id and purchaser_member_id = p_source_id;
  update public.commander_membership_gift_passes set redeemed_by_member_id = p_target_id where venue_id = p_venue_id and redeemed_by_member_id = p_source_id;

  -- Referral & Household self-references on other members
  update public.commander_members
     set referred_by_member_id = p_target_id
   where venue_id = p_venue_id and referred_by_member_id = p_source_id and id <> p_target_id;
  update public.commander_members
     set household_primary_member_id = p_target_id
   where venue_id = p_venue_id and household_primary_member_id = p_source_id and id <> p_target_id;

  -- Responsible gaming & cashier tables
  update public.commander_self_exclusions set member_id = p_target_id where member_id = p_source_id;
  update public.commander_self_exclusions set player_id = p_target_id where player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('self_exclusions', v_row_count);

  update public.commander_spending_limits set member_id = p_target_id where member_id = p_source_id;
  update public.commander_spending_limits set player_id = p_target_id where player_id = p_source_id;

  update public.commander_cashier_memberships set member_id = p_target_id where member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('cashier_memberships', v_row_count);

  update public.commander_card_time_receipts set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('card_time_receipts', v_row_count);

  update public.commander_table_sessions set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('table_sessions', v_row_count);

  update public.commander_table_seats set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;

  update public.commander_checkins set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('checkins', v_row_count);

  update public.commander_time_purchases set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_player_boxes set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_satellite_tickets set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_reward_seat_intervals set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_activity_log set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;
  update public.commander_staff set member_id = p_target_id where venue_id = p_venue_id and member_id = p_source_id;

  update public.commander_cash_transactions
     set notes = replace(notes, '[MEMBER:' || p_source_id::text || ']', '[MEMBER:' || p_target_id::text || ']')
   where venue_id = p_venue_id and notes like '%[MEMBER:' || p_source_id::text || ']%';
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('cash_transactions_retagged', v_row_count);

  if to_regclass('public.commander_club_announcements') is not null then
    update public.commander_club_announcements
       set target_member_ids = (
         select array_agg(distinct elem) from unnest(array_replace(target_member_ids, p_source_id, p_target_id)) as elem
       )
     where venue_id = p_venue_id and target_member_ids @> array[p_source_id];
  end if;

  if to_regclass('public.commander_comp_balances') is not null then
    select * into v_src_comp from public.commander_comp_balances where venue_id = p_venue_id and player_id = p_source_id for update;
    if found then
      select * into v_tgt_comp from public.commander_comp_balances where venue_id = p_venue_id and player_id = p_target_id for update;
      if found then
        update public.commander_comp_balances
           set current_balance = coalesce(v_tgt_comp.current_balance, 0) + coalesce(v_src_comp.current_balance, 0),
               lifetime_earned = coalesce(v_tgt_comp.lifetime_earned, 0) + coalesce(v_src_comp.lifetime_earned, 0),
               lifetime_redeemed = coalesce(v_tgt_comp.lifetime_redeemed, 0) + coalesce(v_src_comp.lifetime_redeemed, 0),
               lifetime_expired = coalesce(v_tgt_comp.lifetime_expired, 0) + coalesce(v_src_comp.lifetime_expired, 0),
               lifetime_adjusted = coalesce(v_tgt_comp.lifetime_adjusted, 0) + coalesce(v_src_comp.lifetime_adjusted, 0),
               last_earned_at = greatest(v_tgt_comp.last_earned_at, v_src_comp.last_earned_at),
               last_redeemed_at = greatest(v_tgt_comp.last_redeemed_at, v_src_comp.last_redeemed_at),
               is_frozen = coalesce(v_tgt_comp.is_frozen, false) or coalesce(v_src_comp.is_frozen, false),
               updated_at = now()
         where id = v_tgt_comp.id;
        delete from public.commander_comp_balances where id = v_src_comp.id;
      else
        update public.commander_comp_balances set player_id = p_target_id, updated_at = now() where id = v_src_comp.id;
      end if;
    end if;
  end if;

  -- Leaderboards & Leagues (handle player_key = 'm:<uuid>' unique indexes cleanly)
  if to_regclass('public.commander_leaderboard_entries') is not null then
    delete from public.commander_leaderboard_entries s
     where (s.player_id = p_source_id or s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_leaderboard_entries t
          where t.leaderboard_id = s.leaderboard_id
            and (t.player_id = p_target_id or t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_leaderboard_entries set player_id = p_target_id where player_id = p_source_id;
    update public.commander_leaderboard_entries set member_id = p_target_id where member_id = p_source_id;
    update public.commander_leaderboard_entries set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_standings') is not null then
    delete from public.commander_league_standings s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_standings t
          where t.league_id = s.league_id and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_standings set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_standings set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_event_results') is not null then
    delete from public.commander_league_event_results s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_event_results t
          where t.league_id = s.league_id and t.tournament_id = s.tournament_id
            and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_event_results set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_event_results set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_memberships') is not null then
    delete from public.commander_league_memberships s
     where (s.member_id = p_source_id or s.player_key = 'm:' || p_source_id::text)
       and exists (
         select 1 from public.commander_league_memberships t
          where t.league_id = s.league_id and (t.member_id = p_target_id or t.player_key = 'm:' || p_target_id::text)
       );
    update public.commander_league_memberships set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_memberships set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_league_adjustments') is not null then
    update public.commander_league_adjustments set member_id = p_target_id where member_id = p_source_id;
    update public.commander_league_adjustments set player_key = 'm:' || p_target_id::text where player_key = 'm:' || p_source_id::text;
  end if;

  if to_regclass('public.commander_freeroll_qualifications') is not null then
    delete from public.commander_freeroll_qualifications s
     where s.player_id = p_source_id
       and exists (select 1 from public.commander_freeroll_qualifications t where t.freeroll_id = s.freeroll_id and t.player_id = p_target_id);
    update public.commander_freeroll_qualifications set player_id = p_target_id where player_id = p_source_id;
  end if;

  if to_regclass('public.commander_player_stats') is not null then
    delete from public.commander_player_stats s
     where s.venue_id = p_venue_id and s.player_id = p_source_id
       and exists (select 1 from public.commander_player_stats t where t.venue_id = p_venue_id and t.player_id = p_target_id);
    update public.commander_player_stats set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  end if;

  if to_regclass('public.commander_player_preferences') is not null then
    delete from public.commander_player_preferences s
     where s.venue_id = p_venue_id and s.player_id = p_source_id
       and exists (select 1 from public.commander_player_preferences t where t.venue_id = p_venue_id and t.player_id = p_target_id);
    update public.commander_player_preferences set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  end if;

  if to_regclass('public.commander_sister_exclusion_hashes') is not null then
    update public.commander_sister_exclusion_hashes set member_id = p_target_id where source_venue_id = p_venue_id and member_id = p_source_id;
  end if;

  delete from public.commander_members where id = p_source_id and venue_id = p_venue_id;

  update public.commander_members
     set email = coalesce(nullif(trim(v_tgt.email), ''), nullif(trim(v_src.email), '')),
         phone = coalesce(nullif(trim(v_tgt.phone), ''), nullif(trim(v_src.phone), '')),
         date_of_birth = coalesce(v_tgt.date_of_birth, v_src.date_of_birth),
         id_type = coalesce(nullif(trim(v_tgt.id_type), ''), nullif(trim(v_src.id_type), '')),
         id_number = coalesce(nullif(trim(v_tgt.id_number), ''), nullif(trim(v_src.id_number), '')),
         id_state = coalesce(nullif(trim(v_tgt.id_state), ''), nullif(trim(v_src.id_state), '')),
         id_expiry = greatest(v_tgt.id_expiry, v_src.id_expiry),
         photo_url = coalesce(nullif(trim(v_tgt.photo_url), ''), nullif(trim(v_src.photo_url), '')),
         address = coalesce(v_tgt.address, v_src.address),
         user_id = v_merged_user_id,
         referred_by_member_id = v_merged_referred_by,
         household_primary_member_id = v_merged_household_primary,
         membership_status = v_merged_status,
         membership_active = v_merged_active,
         membership_tier = case
           when lower(coalesce(v_tgt.membership_tier, '')) in ('', 'standard') and lower(coalesce(v_src.membership_tier, '')) not in ('', 'standard')
           then v_src.membership_tier
           else v_tgt.membership_tier
         end,
         membership_expires = v_merged_expires,
         membership_expires_at = v_merged_expires_at,
         time_balance_minutes = coalesce(v_tgt.time_balance_minutes, 0) + coalesce(v_src.time_balance_minutes, 0),
         comp_balance = coalesce(v_tgt.comp_balance, 0) + coalesce(v_src.comp_balance, 0),
         comp_lifetime_earned = coalesce(v_tgt.comp_lifetime_earned, 0) + coalesce(v_src.comp_lifetime_earned, 0),
         comp_lifetime_redeemed = coalesce(v_tgt.comp_lifetime_redeemed, 0) + coalesce(v_src.comp_lifetime_redeemed, 0),
         total_visits = coalesce(v_tgt.total_visits, 0) + coalesce(v_src.total_visits, 0),
         total_hours_played = coalesce(v_tgt.total_hours_played, 0) + coalesce(v_src.total_hours_played, 0),
         last_visit = v_merged_last_visit,
         previous_qr_codes = v_merged_prev_qrs,
         notes = nullif(v_merged_notes, ''),
         waiver_signed_at = coalesce(v_tgt.waiver_signed_at, v_src.waiver_signed_at),
         waiver_version = coalesce(nullif(trim(v_tgt.waiver_version), ''), nullif(trim(v_src.waiver_version), '')),
         waiver_signer_name = coalesce(nullif(trim(v_tgt.waiver_signer_name), ''), nullif(trim(v_src.waiver_signer_name), '')),
         id_front_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_front_storage_path', '')), ''), v_tgt.id_front_storage_path),
         id_back_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_back_storage_path', '')), ''), v_tgt.id_back_storage_path),
         waiver_signature_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'waiver_signature_storage_path', '')), ''), v_tgt.waiver_signature_storage_path),
         id_images_captured_at = greatest(v_tgt.id_images_captured_at, v_src.id_images_captured_at),
         last_edited_by = nullif(trim(coalesce(p_actor_name, '')), ''),
         last_edited_by_staff_id = p_actor_staff_id,
         last_edited_at = now(),
         updated_at = now()
   where id = p_target_id and venue_id = p_venue_id;

  perform public.commander_refresh_member_earned_snapshot(p_venue_id, p_target_id);
  select * into v_updated from public.commander_members where id = p_target_id and venue_id = p_venue_id;

  insert into public.commander_audit_logs (
    venue_id, staff_id, actor_type, actor_name, action, action_category,
    target_type, target_id, target_name, changes, metadata, status
  ) values (
    p_venue_id, p_actor_staff_id, 'staff',
    coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
    'member_merged', 'admin', 'member', p_target_id::text,
    trim(concat_ws(' ', v_updated.first_name, v_updated.last_name)),
    jsonb_build_object(
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'target_member_id', p_target_id,
      'target_member_number', v_updated.member_number,
      'reason', v_clean_reason,
      'added_time_minutes', coalesce(v_src.time_balance_minutes, 0),
      'added_comp_balance', coalesce(v_src.comp_balance, 0),
      'added_visits', coalesce(v_src.total_visits, 0),
      'merged_status', v_merged_status,
      'moved', v_moved
    ),
    jsonb_build_object(
      'actor_name', coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
      'category_detail', 'compliance',
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'reason', v_clean_reason
    ),
    'success'
  );

  return jsonb_build_object(
    'merged', true,
    'target_member', to_jsonb(v_updated),
    'deleted_source_id', p_source_id,
    'source_member_number', v_src.member_number,
    'moved', v_moved
  );
end $function$;
revoke all on function public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.commander_merge_duplicate_members(integer,uuid,uuid,uuid,text,text,jsonb) to service_role;

commit;
