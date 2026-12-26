-- @live-proof: SELECT to_regclass('public.commander_sms_opt_outs') IS NOT NULL AND to_regclass('public.commander_tournament_chop_agreements') IS NOT NULL
-- Club Commander Pre-Launch Seal-Up & Operational Shields (2026-12-26)
-- Covers:
--   C-10: Harden commander_fulfill_mobile_membership_checkout against self_excluded,
--         active commander_self_exclusions rows, and lawful-erasure tombstones.
--   C-11: Harden commander_issue_membership_gift_pass (server plan-rate floor + RG check),
--         harden commander_redeem_membership_gift_pass (RG + tombstone check), and add
--         atomic commander_void_membership_gift_pass reversing commander_cash_transactions.
--   C-08: Add atomic commander_apply_knockout_bounty & commander_reverse_knockout_bounty
--         with deterministic UUID lock ordering so simultaneous multi-way knockouts never
--         lose cash bounties or PKO head increments.
--   H-09: Add atomic commander_kiosk_register_tournament enforcing max_entries, RG
--         self-exclusion, duplicate guard, self_registered_at, and buyin_settlement.
--   C-02 / C-09 / Operational Shields:
--         - Additive columns on commander_venue_settings (twilio_phone_number, club_code,
--           required_waiver_version, club_bylaws_text, production_sealed_at, production_sealed_by)
--         - Additive voucher_code / player_id / metadata columns on commander_satellite_tickets
--         - Fast 10-digit normalized-phone expression indexes on commander_members & commander_waitlist
--         - Carrier A2P 10DLC opt-out ledger (commander_sms_opt_outs)
--         - Signed ICM / Chip-Chop deal consent table (commander_tournament_chop_agreements)
--         - Observation-only penny-exact Close-Day invariant verifier RPC
--           (commander_verify_venue_ledger_invariants)

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Additive columns & fast phone/voucher indexes
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS twilio_phone_number text,
  ADD COLUMN IF NOT EXISTS club_code text,
  ADD COLUMN IF NOT EXISTS required_waiver_version text,
  ADD COLUMN IF NOT EXISTS club_bylaws_text text,
  ADD COLUMN IF NOT EXISTS stream_likeness_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS production_sealed_at timestamptz,
  ADD COLUMN IF NOT EXISTS production_sealed_by uuid;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_venue_settings_club_code_unique
  ON public.commander_venue_settings (upper(trim(club_code)))
  WHERE club_code IS NOT NULL AND trim(club_code) <> '';

CREATE INDEX IF NOT EXISTS idx_commander_venue_settings_twilio_phone
  ON public.commander_venue_settings (right(regexp_replace(coalesce(twilio_phone_number, ''), '[^0-9]', '', 'g'), 10))
  WHERE twilio_phone_number IS NOT NULL AND trim(twilio_phone_number) <> '';

ALTER TABLE public.commander_satellite_tickets
  ADD COLUMN IF NOT EXISTS voucher_code text,
  ADD COLUMN IF NOT EXISTS player_id uuid,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_satellite_tickets_venue_voucher_code
  ON public.commander_satellite_tickets (venue_id, upper(trim(voucher_code)))
  WHERE voucher_code IS NOT NULL AND trim(voucher_code) <> '';

CREATE INDEX IF NOT EXISTS idx_commander_members_venue_digits10
  ON public.commander_members (venue_id, right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10))
  WHERE phone IS NOT NULL AND trim(phone) <> '';

CREATE INDEX IF NOT EXISTS idx_commander_waitlist_active_digits10
  ON public.commander_waitlist (right(regexp_replace(coalesce(player_phone, ''), '[^0-9]', '', 'g'), 10), venue_id, created_at DESC)
  WHERE status IN ('waiting', 'called') AND player_phone IS NOT NULL;

-- 2. Carrier A2P 10DLC SMS Opt-Out Ledger (STOP / START / HELP state machine)
CREATE TABLE IF NOT EXISTS public.commander_sms_opt_outs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_digits10 text NOT NULL CHECK (phone_digits10 ~ '^[0-9]{10,15}$'),
  venue_id bigint,
  opted_out boolean NOT NULL DEFAULT true,
  last_keyword text NOT NULL DEFAULT 'STOP',
  source text NOT NULL DEFAULT 'twilio_inbound',
  opted_out_at timestamptz DEFAULT now(),
  opted_in_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_sms_opt_outs_scope
  ON public.commander_sms_opt_outs (phone_digits10, coalesce(venue_id, 0));

ALTER TABLE public.commander_sms_opt_outs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_sms_opt_outs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_sms_opt_outs TO service_role;

-- 3. Cryptographically Signed Final-Table ICM / Chop Consent Ledger
CREATE TABLE IF NOT EXISTS public.commander_tournament_chop_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  deal_method text NOT NULL CHECK (deal_method IN ('icm', 'chip_chop', 'hybrid', 'custom')),
  distributable_pool numeric NOT NULL CHECK (distributable_pool >= 0),
  left_to_play_amount numeric NOT NULL DEFAULT 0 CHECK (left_to_play_amount >= 0),
  payout_vector jsonb NOT NULL DEFAULT '[]'::jsonb,
  player_consents jsonb NOT NULL DEFAULT '[]'::jsonb,
  agreement_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'locked', 'voided')),
  approved_by_staff_id uuid,
  approved_by_name text,
  locked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_chop_agreements_tournament
  ON public.commander_tournament_chop_agreements (tournament_id, status, created_at DESC);

ALTER TABLE public.commander_tournament_chop_agreements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_tournament_chop_agreements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_chop_agreements TO service_role;

-- 4. Shared Responsible-Gaming & Lawful-Erasure SQL Predicate
CREATE OR REPLACE FUNCTION public.commander_is_member_excluded_or_erased(
  p_venue bigint,
  p_member uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  m public.commander_members%rowtype;
begin
  if p_member is null then
    return false;
  end if;

  select * into m
    from public.commander_members
   where id = p_member
     and (p_venue is null or venue_id = p_venue);

  if not found then
    return false;
  end if;

  if lower(coalesce(m.membership_status, '')) in ('suspended', 'banned', 'self_excluded', 'erased') then
    return true;
  end if;

  if coalesce(m.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE]%'
     or coalesce(m.notes, '') ilike '%[SELF_EXCLUSION]%' then
    return true;
  end if;

  if exists (
    select 1
      from public.commander_self_exclusions se
     where (se.member_id = m.id or (m.user_id is not null and se.player_id = m.user_id))
       and se.lifted_at is null
       and lower(coalesce(se.exclusion_status, 'active')) <> 'lifted'
       and (se.expires_at is null or se.expires_at > now())
       and (
         lower(coalesce(se.scope, 'global')) in ('global', 'platform', 'all')
         or se.venue_id is null
         or se.venue_id = m.venue_id
       )
  ) then
    return true;
  end if;

  return false;
end
$function$;

REVOKE ALL ON FUNCTION public.commander_is_member_excluded_or_erased(bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_is_member_excluded_or_erased(bigint, uuid) TO service_role;

-- 5. C-10: Harden commander_fulfill_mobile_membership_checkout
CREATE OR REPLACE FUNCTION public.commander_fulfill_mobile_membership_checkout(
  p_venue bigint,
  p_member uuid,
  p_plan uuid,
  p_paid_cents integer,
  p_session_id text,
  p_operation uuid,
  p_timezone text,
  p_promo_code text DEFAULT NULL::text,
  p_apply_credit boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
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
  if public.commander_is_member_excluded_or_erased(p_venue, p_member) then
    raise exception using errcode = '22023', message = 'This Member Card Is Restricted Or Self-Excluded';
  end if;

  select * into plan from public.commander_membership_plans where venue_id = p_venue and id = p_plan for share;
  if not found then raise exception using errcode = '22023', message = 'Membership Plan Not Found At This Club'; end if;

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
end
$function$;

REVOKE ALL ON FUNCTION public.commander_fulfill_mobile_membership_checkout(bigint, uuid, uuid, integer, text, uuid, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_fulfill_mobile_membership_checkout(bigint, uuid, uuid, integer, text, uuid, text, text, boolean) TO service_role;

-- 6. C-11: Harden gift-pass issue, redeem, and add atomic void RPC
CREATE OR REPLACE FUNCTION public.commander_issue_membership_gift_pass(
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
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  plan public.commander_membership_plans%rowtype;
  gp public.commander_membership_gift_passes%rowtype;
  tx public.commander_cash_transactions%rowtype;
  v_code text := upper(trim(coalesce(p_gift_code, '')));
  v_days integer := greatest(1, least(coalesce(p_expires_days, 365), 1825));
  v_plan_name text;
  v_term_price numeric;
  v_term_days integer;
  v_authoritative_price numeric;
  sale_key text := 'giftpass:' || p_venue || ':' || p_operation;
begin
  if p_venue is null or p_plan is null or p_operation is null or p_actor is null
     or p_price is null or p_price < 0 or p_price > 1000000 or p_price <> round(p_price, 2)
     or v_code !~ '^[A-Z0-9-]{6,32}$' or nullif(trim(coalesce(p_method, '')), '') is null then
    raise exception using errcode = '22023', message = 'Invalid Gift Membership Request';
  end if;

  if p_purchaser_member is not null and public.commander_is_member_excluded_or_erased(p_venue, p_purchaser_member) then
    raise exception using errcode = '22023', message = 'Purchaser Member Card Is Restricted Or Self-Excluded';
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

  select t.price, t.days into v_term_price, v_term_days from public.commander_membership_plan_term(plan) t;
  v_authoritative_price := round(greatest(0, coalesce(v_term_price, 0)), 2);
  if v_authoritative_price > 0 and p_price < v_authoritative_price then
    raise exception using errcode = '22023', message = 'Gift Membership Price Cannot Be Below The Plan Rate';
  end if;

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
end
$function$;

REVOKE ALL ON FUNCTION public.commander_issue_membership_gift_pass(bigint, uuid, numeric, text, uuid, text, text, text, integer, uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_issue_membership_gift_pass(bigint, uuid, numeric, text, uuid, text, text, text, integer, uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_redeem_membership_gift_pass(
  p_venue bigint,
  p_gift_code text,
  p_member uuid,
  p_actor uuid,
  p_actor_name text,
  p_timezone text,
  p_operation uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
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
  if public.commander_is_member_excluded_or_erased(p_venue, p_member) then
    raise exception using errcode = '22023', message = 'This Member Card Is Restricted Or Self-Excluded';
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
end
$function$;

REVOKE ALL ON FUNCTION public.commander_redeem_membership_gift_pass(bigint, text, uuid, uuid, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_redeem_membership_gift_pass(bigint, text, uuid, uuid, text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_void_membership_gift_pass(
  p_venue bigint,
  p_pass_id uuid,
  p_actor uuid,
  p_actor_name text,
  p_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  gp public.commander_membership_gift_passes%rowtype;
  tx public.commander_cash_transactions%rowtype;
  v_reason text := left(coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Gift Membership Pass Voided'), 240);
begin
  if p_venue is null or p_pass_id is null or p_actor is null then
    raise exception using errcode = '22023', message = 'Venue, Gift Pass ID, And Staff Actor Are Required';
  end if;

  select * into gp
    from public.commander_membership_gift_passes
   where id = p_pass_id and venue_id = p_venue
   for update;

  if not found then
    raise exception using errcode = '22023', message = 'Active Unredeemed Gift Pass Not Found';
  end if;

  if gp.status = 'voided' then
    return jsonb_build_object('gift_pass', to_jsonb(gp), 'replayed', true);
  end if;

  if gp.status <> 'issued' then
    raise exception using errcode = '22023', message = 'Cannot Void An Already Redeemed Gift Membership Pass';
  end if;

  update public.commander_membership_gift_passes
     set status = 'voided',
         voided_at = now()
   where id = gp.id
   returning * into gp;

  if gp.transaction_id is not null then
    update public.commander_cash_transactions
       set voided_at = coalesce(voided_at, now()),
           voided_by = coalesce(voided_by, p_actor),
           void_reason = coalesce(void_reason, v_reason)
     where id = gp.transaction_id
       and venue_id = p_venue
     returning * into tx;
  end if;

  insert into public.commander_member_events(venue_id, event_type, member_id, subject_id, dedupe_key, payload)
    values (p_venue, 'membership.gift_voided', gp.purchaser_member_id, gp.id::text, 'membership.gift_voided:' || gp.id::text,
            jsonb_build_object('gift_code', gp.gift_code, 'amount_paid', gp.amount_paid, 'reason', v_reason, 'actor_name', coalesce(p_actor_name, 'Manager')))
    on conflict (venue_id, dedupe_key) do nothing;

  return jsonb_build_object(
    'gift_pass', to_jsonb(gp),
    'transaction', case when tx.id is not null then to_jsonb(tx) else null end,
    'replayed', false
  );
end
$function$;

REVOKE ALL ON FUNCTION public.commander_void_membership_gift_pass(bigint, uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_void_membership_gift_pass(bigint, uuid, uuid, text, text) TO service_role;

-- 7. C-08: Atomic Knockout Bounty Award & Reversal RPCs
CREATE OR REPLACE FUNCTION public.commander_apply_knockout_bounty(
  p_tournament_id uuid,
  p_busted_entry_id uuid,
  p_eliminator_entry_id uuid,
  p_cash numeric,
  p_to_head numeric,
  p_busted_head numeric,
  p_default_eliminator_head numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  busted public.commander_tournament_entries%rowtype;
  elim public.commander_tournament_entries%rowtype;
  v_elim_head numeric;
  v_next_head numeric;
  v_next_winnings numeric;
  v_next_count integer;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if p_tournament_id is null or p_busted_entry_id is null or p_eliminator_entry_id is null then
    raise exception using errcode = '22023', message = 'Tournament, Busted Entry, And Eliminator Entry Are Required';
  end if;
  if p_busted_entry_id = p_eliminator_entry_id then
    raise exception using errcode = '22023', message = 'A Player Cannot Claim Their Own Knockout Bounty';
  end if;

  -- Lock both rows in deterministic UUID order so concurrent knockouts never deadlock.
  perform 1
    from public.commander_tournament_entries
   where tournament_id = p_tournament_id
     and id in (p_busted_entry_id, p_eliminator_entry_id)
   order by id
   for update;

  select * into busted
    from public.commander_tournament_entries
   where id = p_busted_entry_id and tournament_id = p_tournament_id;

  select * into elim
    from public.commander_tournament_entries
   where id = p_eliminator_entry_id and tournament_id = p_tournament_id;

  if busted.id is null or elim.id is null then
    return jsonb_build_object('awarded', false, 'reason', 'ENTRY_NOT_FOUND');
  end if;

  if coalesce(busted.metadata, '{}'::jsonb)->>'bounty_claimed_at' is not null then
    return jsonb_build_object(
      'awarded', false,
      'already_claimed', true,
      'eliminator_bounty_value', elim.bounty_value,
      'eliminator_bounty_winnings', elim.bounty_winnings,
      'bounties_collected', coalesce(elim.bounties_collected, 0)
    );
  end if;

  if coalesce(elim.bounty_value, 0) > 0 or (coalesce(elim.metadata, '{}'::jsonb)->>'bounty_claimed_at') is not null then
    v_elim_head := coalesce(elim.bounty_value, 0);
  else
    v_elim_head := coalesce(
      nullif(coalesce(elim.metadata, '{}'::jsonb)->>'bounty_value', '')::numeric,
      coalesce(p_default_eliminator_head, 0)
    );
  end if;

  v_next_head := round(greatest(0, v_elim_head + coalesce(p_to_head, 0)), 2);
  v_next_winnings := round(greatest(0, coalesce(elim.bounty_winnings, 0) + coalesce(p_cash, 0)), 2);
  v_next_count := greatest(0, coalesce(elim.bounties_collected, 0)) + 1;

  update public.commander_tournament_entries
     set bounties_collected = v_next_count,
         bounty_value = v_next_head,
         bounty_winnings = v_next_winnings,
         metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('last_bounty_at', v_now)
   where id = elim.id and tournament_id = p_tournament_id;

  update public.commander_tournament_entries
     set bounty_value = 0,
         metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
           'bounty_claimed_value', round(greatest(0, coalesce(p_busted_head, 0)), 2),
           'bounty_claimed_by', elim.id::text,
           'bounty_claimed_at', v_now
         )
   where id = busted.id and tournament_id = p_tournament_id;

  return jsonb_build_object(
    'awarded', true,
    'eliminator_bounty_value', v_next_head,
    'eliminator_bounty_winnings', v_next_winnings,
    'bounties_collected', v_next_count
  );
end
$function$;

REVOKE ALL ON FUNCTION public.commander_apply_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_apply_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_reverse_knockout_bounty(
  p_tournament_id uuid,
  p_restored_entry_id uuid,
  p_eliminator_entry_id uuid,
  p_cash numeric,
  p_to_head numeric,
  p_restored_head numeric,
  p_default_eliminator_head numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  restored public.commander_tournament_entries%rowtype;
  elim public.commander_tournament_entries%rowtype;
  v_elim_head numeric;
  v_next_head numeric := 0;
  v_next_winnings numeric := 0;
  v_next_count integer := 0;
  v_reversed boolean := false;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if p_tournament_id is null or p_restored_entry_id is null then
    raise exception using errcode = '22023', message = 'Tournament And Restored Entry Are Required';
  end if;

  if p_eliminator_entry_id is not null then
    perform 1
      from public.commander_tournament_entries
     where tournament_id = p_tournament_id
       and id in (p_restored_entry_id, p_eliminator_entry_id)
     order by id
     for update;
  else
    perform 1
      from public.commander_tournament_entries
     where tournament_id = p_tournament_id
       and id = p_restored_entry_id
     for update;
  end if;

  select * into restored
    from public.commander_tournament_entries
   where id = p_restored_entry_id and tournament_id = p_tournament_id;

  if restored.id is null then
    return jsonb_build_object('reversed', false, 'reason', 'RESTORED_ENTRY_NOT_FOUND');
  end if;

  if p_eliminator_entry_id is not null then
    select * into elim
      from public.commander_tournament_entries
     where id = p_eliminator_entry_id and tournament_id = p_tournament_id;

    if elim.id is not null then
      if coalesce(elim.bounty_value, 0) > 0 or (coalesce(elim.metadata, '{}'::jsonb)->>'bounty_claimed_at') is not null then
        v_elim_head := coalesce(elim.bounty_value, 0);
      else
        v_elim_head := coalesce(
          nullif(coalesce(elim.metadata, '{}'::jsonb)->>'bounty_value', '')::numeric,
          coalesce(p_default_eliminator_head, 0)
        );
      end if;

      v_next_head := round(greatest(0, v_elim_head - coalesce(p_to_head, 0)), 2);
      v_next_winnings := round(greatest(0, coalesce(elim.bounty_winnings, 0) - coalesce(p_cash, 0)), 2);
      v_next_count := greatest(0, coalesce(elim.bounties_collected, 0) - 1);

      update public.commander_tournament_entries
         set bounties_collected = v_next_count,
             bounty_value = v_next_head,
             bounty_winnings = v_next_winnings,
             metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('last_bounty_reversed_at', v_now)
       where id = elim.id and tournament_id = p_tournament_id;
      v_reversed := true;
    end if;
  end if;

  update public.commander_tournament_entries
     set bounty_value = round(greatest(0, coalesce(p_restored_head, 0)), 2),
         metadata = ((coalesce(metadata, '{}'::jsonb) - 'bounty_claimed_value') - 'bounty_claimed_by') - 'bounty_claimed_at'
   where id = restored.id and tournament_id = p_tournament_id;

  return jsonb_build_object(
    'reversed', v_reversed,
    'head_restored', round(greatest(0, coalesce(p_restored_head, 0)), 2)
  );
end
$function$;

REVOKE ALL ON FUNCTION public.commander_reverse_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_reverse_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) TO service_role;

-- 8. H-09: Atomic Kiosk Tournament Self-Registration RPC
CREATE OR REPLACE FUNCTION public.commander_kiosk_register_tournament(
  p_tournament_id uuid,
  p_venue_id bigint,
  p_member_id uuid,
  p_player_id uuid,
  p_player_name text,
  p_player_phone text,
  p_receipt_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  t public.commander_tournaments%rowtype;
  e public.commander_tournament_entries%rowtype;
  v_live_count integer;
  v_name text := left(trim(coalesce(p_player_name, '')), 100);
  v_phone text := nullif(left(trim(coalesce(p_player_phone, '')), 32), '');
  v_total_due integer;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if p_tournament_id is null or p_venue_id is null or v_name = '' then
    raise exception using errcode = '22023', message = 'Tournament, Venue, And Player Name Are Required';
  end if;

  select * into t
    from public.commander_tournaments
   where id = p_tournament_id and venue_id = p_venue_id
   for update;

  if not found then
    raise exception using errcode = '22023', message = 'Tournament Not Found';
  end if;

  if lower(coalesce(t.status, '')) not in ('scheduled', 'registration', 'registering', 'running', 'paused') then
    raise exception using errcode = '22023', message = 'Tournament Registration Is Closed';
  end if;

  if t.late_reg_open is false then
    raise exception using errcode = '22023', message = 'Late Registration Has Closed';
  end if;

  if p_member_id is not null and public.commander_is_member_excluded_or_erased(p_venue_id, p_member_id) then
    raise exception using errcode = '22023', message = 'Member Account Is Restricted Or Self-Excluded';
  end if;

  if p_player_id is not null and exists (
    select 1
      from public.commander_self_exclusions se
     where se.player_id = p_player_id
       and se.lifted_at is null
       and lower(coalesce(se.exclusion_status, 'active')) <> 'lifted'
       and (se.expires_at is null or se.expires_at > now())
       and (
         lower(coalesce(se.scope, 'global')) in ('global', 'platform', 'all')
         or se.venue_id is null
         or se.venue_id = p_venue_id
       )
  ) then
    raise exception using errcode = '22023', message = 'Player Is Currently Self-Excluded';
  end if;

  select count(*) into v_live_count
    from public.commander_tournament_entries
   where tournament_id = t.id
     and coalesce(status, '') <> 'cancelled';

  if coalesce(t.max_entries, 0) > 0 and v_live_count >= t.max_entries then
    raise exception using errcode = '22023', message = 'Tournament Is At Full Capacity';
  end if;

  if exists (
    select 1
      from public.commander_tournament_entries ce
     where ce.tournament_id = t.id
       and ce.status in ('registered', 'seated', 'active', 'bagged', 'alternate')
       and (
         (p_player_id is not null and ce.player_id = p_player_id)
         or (p_member_id is not null and coalesce(ce.metadata, '{}'::jsonb)->>'member_id' = p_member_id::text)
         or lower(trim(coalesce(ce.player_name, ''))) = lower(v_name)
       )
  ) then
    raise exception using errcode = '23505', message = 'Player Is Already Registered For This Tournament';
  end if;

  v_total_due := greatest(0, coalesce(t.buyin_amount, 0) + coalesce(t.buyin_fee, 0));

  -- Note: tournament_stats_trigger maintains current_entries atomically on insert.
  insert into public.commander_tournament_entries (
    tournament_id,
    player_id,
    player_name,
    player_phone,
    status,
    registration_method,
    registered_at,
    current_chips,
    payout_status,
    metadata
  ) values (
    t.id,
    p_player_id,
    v_name,
    v_phone,
    'registered',
    'walk_in',
    now(),
    coalesce(t.starting_chips, 0),
    null,
    jsonb_build_object(
      'registration_channel', 'kiosk',
      'kiosk_receipt_code', coalesce(nullif(trim(coalesce(p_receipt_code, '')), ''), 'K-KIOSK'),
      'member_id', p_member_id,
      'self_registered_at', v_now,
      'payment_pending_at_cage', true,
      'buyin_settlement', jsonb_build_object(
        'source', 'kiosk_self_register',
        'paid', false,
        'amount_due_at_cage', v_total_due,
        'cash_collected', 0
      )
    )
  )
  returning * into e;

  return jsonb_build_object(
    'entry', to_jsonb(e),
    'total_due_at_cage', v_total_due
  );
end
$function$;

REVOKE ALL ON FUNCTION public.commander_kiosk_register_tournament(uuid, bigint, uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_kiosk_register_tournament(uuid, bigint, uuid, uuid, text, text, text) TO service_role;

-- 9. Observation-Only Penny-Exact Close-Day & System-Info Invariant Verifier RPC
CREATE OR REPLACE FUNCTION public.commander_verify_venue_ledger_invariants(
  p_venue bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_active_cash_in numeric := 0;
  v_active_cash_out numeric := 0;
  v_voided_count integer := 0;
  v_member_comp_sum numeric := 0;
  v_open_drawers integer := 0;
  v_negative_comp_members integer := 0;
  v_negative_time_members integer := 0;
  v_excluded_active_members integer := 0;
begin
  if p_venue is null then
    raise exception using errcode = '22023', message = 'Venue ID Is Required';
  end if;

  select
    coalesce(sum(case when voided_at is null and type in ('buy_in', 'add_on', 'time_purchase', 'membership') then amount else 0 end), 0),
    coalesce(sum(case when voided_at is null and type = 'cash_out' then amount else 0 end), 0),
    count(*) filter (where voided_at is not null)
    into v_active_cash_in, v_active_cash_out, v_voided_count
    from public.commander_cash_transactions
   where venue_id = p_venue
     and created_at >= now() - interval '24 hours';

  select
    coalesce(sum(coalesce(comp_balance, 0)), 0),
    count(*) filter (where coalesce(comp_balance, 0) < 0),
    count(*) filter (where coalesce(time_balance_minutes, 0) < 0)
    into v_member_comp_sum, v_negative_comp_members, v_negative_time_members
    from public.commander_members
   where venue_id = p_venue;

  select count(*)
    into v_excluded_active_members
    from public.commander_members m
   where m.venue_id = p_venue
     and m.membership_status = 'active'
     and exists (
       select 1
         from public.commander_self_exclusions se
        where (se.member_id = m.id or (m.user_id is not null and se.player_id = m.user_id))
          and se.lifted_at is null
          and lower(coalesce(se.exclusion_status, 'active')) <> 'lifted'
          and (se.expires_at is null or se.expires_at > now())
          and (
            lower(coalesce(se.scope, 'global')) in ('global', 'platform', 'all')
            or se.venue_id is null
            or se.venue_id = p_venue
          )
     );

  select count(*)
    into v_open_drawers
    from public.commander_cashier_drawers
   where venue_id = p_venue
     and status = 'open';

  return jsonb_build_object(
    'venue_id', p_venue,
    'checked_at', now(),
    'healthy', (v_negative_comp_members = 0 and v_negative_time_members = 0 and v_excluded_active_members = 0),
    'rolling_24h_cash_in', round(v_active_cash_in, 2),
    'rolling_24h_cash_out', round(v_active_cash_out, 2),
    'rolling_24h_net_drop', round(v_active_cash_in - v_active_cash_out, 2),
    'rolling_24h_voided_count', v_voided_count,
    'total_member_comp_liability', round(v_member_comp_sum, 2),
    'open_cashier_drawers', v_open_drawers,
    'anomalies', jsonb_build_object(
      'negative_comp_members', v_negative_comp_members,
      'negative_time_members', v_negative_time_members,
      'excluded_but_active_members', v_excluded_active_members
    )
  );
end
$function$;

REVOKE ALL ON FUNCTION public.commander_verify_venue_ledger_invariants(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.commander_verify_venue_ledger_invariants(bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
