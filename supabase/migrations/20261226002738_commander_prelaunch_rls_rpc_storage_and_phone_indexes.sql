-- @live-proof: (SELECT NOT has_table_privilege('anon', 'public.commander_admin_pins', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_admin_pins', 'SELECT') AND NOT has_table_privilege('anon', 'public.commander_print_jobs', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_print_jobs', 'SELECT') AND NOT has_function_privilege('authenticated', 'public.commander_clock_write(uuid, jsonb, jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_bump_home_group_activity(uuid)', 'EXECUTE') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_commander_members_phone_last10') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_commander_waitlist_active_phone_last10') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'commander_public_buckets_no_client_insert'))
-- Pre-launch database security, RLS, SECURITY DEFINER, storage-bucket, Responsible Gaming,
-- and phone_last10 index hardening across Club Commander.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Explicit table privilege lockdown (C-02, L-12, H-07)
DROP POLICY IF EXISTS "users see own pin" ON public.commander_admin_pins;
REVOKE ALL ON TABLE public.commander_admin_pins FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_admin_pins TO service_role;

REVOKE ALL ON TABLE public.commander_print_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_print_jobs TO service_role;

REVOKE ALL ON TABLE public.commander_freeroll_qualifications FROM PUBLIC, anon;

-- 2. Tighten over-permissive USING (true) and WITH CHECK policies (H-07, M-28)
DROP POLICY IF EXISTS commander_freerolls_read ON public.commander_freerolls;
CREATE POLICY commander_freerolls_read
  ON public.commander_freerolls
  FOR SELECT
  TO authenticated
  USING (
    is_public = true
    OR public.fn_user_is_active_staff_at_venue(venue_id)
  );

DROP POLICY IF EXISTS commander_freerolls_public_read ON public.commander_freerolls;
CREATE POLICY commander_freerolls_public_read
  ON public.commander_freerolls
  FOR SELECT
  TO anon
  USING (is_public = true);

DROP POLICY IF EXISTS commander_freeroll_qualifications_read ON public.commander_freeroll_qualifications;
CREATE POLICY commander_freeroll_qualifications_read
  ON public.commander_freeroll_qualifications
  FOR SELECT
  TO authenticated
  USING (
    player_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1
        FROM public.commander_members cm
       WHERE cm.id = commander_freeroll_qualifications.player_id
         AND cm.user_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
        FROM public.commander_freerolls f
       WHERE f.id = commander_freeroll_qualifications.freeroll_id
         AND public.fn_user_is_active_staff_at_venue(f.venue_id)
    )
  );

DROP POLICY IF EXISTS commander_high_hands_read ON public.commander_high_hands;
CREATE POLICY commander_high_hands_read
  ON public.commander_high_hands
  FOR SELECT
  TO authenticated
  USING (
    verified = true
    OR status IN ('verified', 'approved', 'paid', 'active')
    OR public.fn_user_is_active_staff_at_venue(venue_id)
  );

DROP POLICY IF EXISTS join_attempts_insert_authenticated ON public.commander_home_join_attempts;
CREATE POLICY join_attempts_insert_authenticated
  ON public.commander_home_join_attempts
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.fn_policy_function_grant_gaps() g
     WHERE g.table_name IN (
       'commander_freerolls',
       'commander_freeroll_qualifications',
       'commander_high_hands',
       'commander_home_join_attempts'
     )
  ) THEN
    RAISE EXCEPTION 'commander RLS policy references a function one of its roles may not execute';
  END IF;
END $$;

-- 3. Public storage bucket MIME/size bounds + AS RESTRICTIVE client write blocks (H-08)
UPDATE storage.buckets
   SET file_size_limit = 2097152,
       allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
 WHERE id = 'club-logos';

UPDATE storage.buckets
   SET file_size_limit = 3145728,
       allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
 WHERE id = 'commander-assets';

DROP POLICY IF EXISTS commander_public_buckets_no_client_insert ON storage.objects;
CREATE POLICY commander_public_buckets_no_client_insert
  ON storage.objects
  AS RESTRICTIVE
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (bucket_id NOT IN ('club-logos', 'commander-assets'));

DROP POLICY IF EXISTS commander_public_buckets_no_client_update ON storage.objects;
CREATE POLICY commander_public_buckets_no_client_update
  ON storage.objects
  AS RESTRICTIVE
  FOR UPDATE
  TO anon, authenticated
  USING (bucket_id NOT IN ('club-logos', 'commander-assets'))
  WITH CHECK (bucket_id NOT IN ('club-logos', 'commander-assets'));

DROP POLICY IF EXISTS commander_public_buckets_no_client_delete ON storage.objects;
CREATE POLICY commander_public_buckets_no_client_delete
  ON storage.objects
  AS RESTRICTIVE
  FOR DELETE
  TO anon, authenticated
  USING (bucket_id NOT IN ('club-logos', 'commander-assets'));

-- 4. Pin search_path on existing SECURITY DEFINER routines & revoke client execute (H-06, M-28, L-11)
ALTER FUNCTION public.set_commander_admin_pin(uuid, text) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.verify_commander_admin_pin(uuid, text) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.fn_user_is_active_staff_at_venue(integer) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.commander_claim_open_seat(uuid, uuid, text, integer) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.commander_claim_finish_position(uuid, uuid, uuid) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.commander_tournament_entries_record_chips() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.verify_home_games_health() SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.fn_bump_home_group_activity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bump_home_group_activity(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_clock_write(
  p_tournament_id uuid,
  p_clock_state jsonb,
  p_updates jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  result jsonb;
  v_venue integer;
  v_is_engine boolean;
BEGIN
  v_is_engine := COALESCE(auth.role(), 'service_role') = 'service_role';

  SELECT venue_id INTO v_venue FROM public.commander_tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  IF NOT v_is_engine THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commander_staff s
       WHERE s.venue_id = v_venue
         AND s.user_id = (SELECT auth.uid())
         AND s.is_active
         AND s.role IN ('owner', 'manager', 'floor', 'dualrate')
    ) THEN
      RAISE EXCEPTION
        'commander_clock_write refused: not authorized director staff at venue %', v_venue
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.commander_tournaments SET
    settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{clock_state}', COALESCE(p_clock_state, 'null'::jsonb)),
    status = COALESCE(p_updates->>'status', status),
    current_level = COALESCE((p_updates->>'current_level')::integer, current_level),
    actual_start = COALESCE((p_updates->>'actual_start')::timestamptz, actual_start),
    ended_at = COALESCE((p_updates->>'ended_at')::timestamptz, ended_at),
    updated_at = now()
  WHERE id = p_tournament_id
  RETURNING to_jsonb(commander_tournaments.*) INTO result;

  IF result IS NULL THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_clock_write(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_clock_write(uuid, jsonb, jsonb) TO service_role;

-- 5. Responsible Gaming self-exclusion helper + enforcement in gift-pass, purchase & merge RPCs (H-17, H-20, H-21)
CREATE OR REPLACE FUNCTION public.fn_commander_member_is_self_excluded(
  p_venue_id integer,
  p_member_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.commander_self_exclusions se
     WHERE se.lifted_at IS NULL
       AND COALESCE(se.exclusion_status, 'active') = 'active'
       AND (se.expires_at IS NULL OR se.expires_at > now())
       AND (
         se.scope IN ('network', 'global', 'all_venues')
         OR se.venue_id IS NULL
         OR se.venue_id = p_venue_id
       )
       AND (
         (p_member_id IS NOT NULL AND (se.member_id = p_member_id OR se.player_id = p_member_id))
         OR (p_user_id IS NOT NULL AND se.player_id = p_user_id)
       )
  );
$function$;

REVOKE ALL ON FUNCTION public.fn_commander_member_is_self_excluded(integer, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_member_is_self_excluded(integer, uuid, uuid) TO service_role;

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
SET search_path = pg_catalog, public, pg_temp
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
  if coalesce(m.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%' then
    raise exception using errcode = '22023', message = 'Lawfully Erased Member Records Cannot Redeem Passes';
  end if;
  if lower(coalesce(m.membership_status, '')) in ('suspended', 'banned', 'self_excluded')
     or coalesce(m.notes, '') ilike '%[SELF_EXCLUSION:%'
     or public.fn_commander_member_is_self_excluded(p_venue::integer, p_member, m.user_id) then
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

REVOKE ALL ON FUNCTION public.commander_redeem_membership_gift_pass(bigint, text, uuid, uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_redeem_membership_gift_pass(bigint, text, uuid, uuid, text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_purchase_membership(
  p_venue bigint,
  p_member uuid,
  p_plan uuid,
  p_price numeric,
  p_method text,
  p_actor uuid,
  p_actor_name text,
  p_operation uuid,
  p_day date,
  p_timezone text,
  p_promo_code text DEFAULT NULL::text,
  p_apply_credit boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'cashier:' || p_venue || ':membership_' || p_operation;
  q jsonb;
  expires timestamptz;
  plan_name text;
  room_open boolean;
  revision uuid;
  note text;
begin
  if p_member is null or p_plan is null or p_actor is null or p_operation is null or p_day is null or
     p_price is null or p_price < 0 or p_price > 1000000 or p_price <> round(p_price,2) or
     nullif(trim(p_method),'') is null or nullif(trim(p_timezone),'') is null then
    raise exception using errcode='22023',message='Invalid Membership Purchase';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_key,0));
  select * into tx from public.commander_cash_transactions where venue_id=p_venue and idempotency_key=sale_key;
  if found then
    select * into link from public.commander_cashier_memberships where transaction_id=tx.id;
    if link.member_id is distinct from p_member or link.plan_id is distinct from p_plan
       or tx.amount is distinct from p_price or tx.payment_method is distinct from p_method
       or tx.processed_by is distinct from p_actor then
      raise exception using errcode='23505',message='The Purchase Key Belongs To Another Transaction';
    end if;
    select * into m from public.commander_members where id=p_member and venue_id=p_venue;
    return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',link.plan_name,'expires_at',link.sold_expires,
      'membership',jsonb_build_object('membership_tier',m.membership_tier,'membership_status',m.membership_status,
      'membership_expires',m.membership_expires),
      'list_price',link.list_price,'upgrade_credit',link.upgrade_credit,'promo_discount',link.promo_discount,
      'sale_kind',link.sale_kind,'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if coalesce(m.notes, '') ilike '%[LAWFUL-ERASURE-TOMBSTONE:%' then
    raise exception using errcode='22023',message='Lawfully Erased Member Records Cannot Purchase Memberships';
  end if;
  if lower(coalesce(m.membership_status, '')) in ('suspended','banned','self_excluded')
     or coalesce(m.notes, '') ilike '%[SELF_EXCLUSION:%'
     or public.fn_commander_member_is_self_excluded(p_venue::integer, p_member, m.user_id) then
    raise exception using errcode='22023',message='This Member Card Is Restricted Or Self-Excluded';
  end if;
  select * into plan from public.commander_membership_plans where venue_id=p_venue and id=p_plan and is_active for share;
  if not found then raise exception using errcode='22023',message='Membership Plan Is Unavailable At This Club'; end if;
  select s.room_open into room_open from public.commander_venue_settings s where s.venue_id=p_venue for share;
  if not found then raise exception using errcode='22023',message='Cage Settings Unavailable'; end if;
  if room_open is not true and exists(select from public.commander_day_closes where venue_id=p_venue and close_date=p_day) then
    raise exception using errcode='22023',message='Business Day Is Closed';
  end if;

  q := public.commander_membership_price(p_venue, p_member, p_plan, p_promo_code, p_timezone, true, coalesce(p_apply_credit,false));
  if (q->>'final_price')::numeric is distinct from p_price then
    raise exception using errcode='22023',message='Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;
  expires := (q->>'expires_at')::timestamptz;
  plan_name := q->>'plan_name';
  note := format('Membership: %s (Expires %s)', plan_name, timezone(p_timezone,expires)::date);
  if q->>'kind' = 'renewal' then note := note || ' Early Renewal'; end if;
  if (q->>'upgrade_credit')::numeric > 0 then note := note || format(' Credit %s', q->>'upgrade_credit'); end if;
  if q->>'promo_code' is not null then note := note || format(' Promo %s -%s', q->>'promo_code', q->>'promo_discount'); end if;

  update public.commander_members set membership_tier=plan.tier,membership_status='active',membership_expires=expires,
    updated_at=now(),last_edited_at=now(),last_edited_by=p_actor_name,last_edited_by_staff_id=p_actor
    where id=p_member and venue_id=p_venue returning cashier_membership_revision into revision;
  insert into public.commander_cash_transactions
    (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
  values (p_venue,trim(concat_ws(' ',m.first_name,m.last_name)),'membership',p_price,p_price,p_method,p_actor,
    note || format(' [MEMBER:%s]',p_member),sale_key)
  returning * into tx;
  insert into public.commander_cashier_memberships
    (transaction_id,member_id,plan_id,plan_name,before_tier,before_status,before_expires,sold_expires,revision,
     list_price,upgrade_credit,promo_code_id,promo_discount,sale_kind,term_start,term_days)
  values (tx.id,p_member,p_plan,plan_name,m.membership_tier,m.membership_status,m.membership_expires,expires,revision,
     (q->>'list_price')::numeric,(q->>'upgrade_credit')::numeric,(q->>'promo_code_id')::uuid,(q->>'promo_discount')::numeric,q->>'kind',
     (q->>'starts_at')::timestamptz,(q->>'term_days')::integer);
  if q->>'promo_code_id' is not null then
    insert into public.commander_membership_promo_redemptions(promo_code_id,venue_id,member_id,transaction_id,discount)
      values ((q->>'promo_code_id')::uuid,p_venue,p_member,tx.id,(q->>'promo_discount')::numeric);
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',plan_name,'expires_at',expires,
    'membership',jsonb_build_object('membership_tier',plan.tier,'membership_status','active','membership_expires',expires),
    'list_price',(q->>'list_price')::numeric,'upgrade_credit',(q->>'upgrade_credit')::numeric,
    'promo_discount',(q->>'promo_discount')::numeric,'sale_kind',q->>'kind','replayed',false);
end
$function$;

REVOKE ALL ON FUNCTION public.commander_purchase_membership(bigint, uuid, uuid, numeric, text, uuid, text, uuid, date, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_purchase_membership(bigint, uuid, uuid, numeric, text, uuid, text, uuid, date, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_merge_duplicate_members(
  p_venue_id integer,
  p_source_id uuid,
  p_target_id uuid,
  p_actor_staff_id uuid,
  p_actor_name text,
  p_merge_reason text,
  p_target_patch jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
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

  if exists (
    select 1
      from public.commander_tournament_entries es
      join public.commander_tournaments ts on ts.id = es.tournament_id and ts.venue_id = p_venue_id
      join public.commander_tournament_entries et on et.tournament_id = es.tournament_id and et.id <> es.id
     where es.status in ('registered', 'seated', 'active', 'bagged', 'alternate')
       and et.status in ('registered', 'seated', 'active', 'bagged', 'alternate')
       and ((es.player_id is null and es.metadata->>'member_id' = p_source_id::text)
            or (v_src.user_id is not null and es.player_id = v_src.user_id))
       and ((et.player_id is null and et.metadata->>'member_id' = p_target_id::text)
            or (v_tgt.user_id is not null and et.player_id = v_tgt.user_id))
  ) then
    raise exception using errcode = '23505', message = 'Both Members Are Entered In The Same Live Tournament. Settle One Entry Before Merging.';
  end if;

  if lower(coalesce(v_src.membership_status, '')) = 'banned' or lower(coalesce(v_tgt.membership_status, '')) = 'banned' then
    v_merged_status := 'banned';
    v_merged_active := false;
  elsif lower(coalesce(v_src.membership_status, '')) = 'self_excluded'
     or lower(coalesce(v_tgt.membership_status, '')) = 'self_excluded'
     or coalesce(v_src.notes, '') ilike '%[SELF_EXCLUSION:%'
     or coalesce(v_tgt.notes, '') ilike '%[SELF_EXCLUSION:%'
     or public.fn_commander_member_is_self_excluded(p_venue_id, p_source_id, v_src.user_id)
     or public.fn_commander_member_is_self_excluded(p_venue_id, p_target_id, v_tgt.user_id) then
    v_merged_status := 'self_excluded';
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

  update public.commander_members
     set referred_by_member_id = p_target_id
   where venue_id = p_venue_id and referred_by_member_id = p_source_id and id <> p_target_id;
  update public.commander_members
     set household_primary_member_id = p_target_id
   where venue_id = p_venue_id and household_primary_member_id = p_source_id and id <> p_target_id;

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

  update public.commander_tournament_entries e
     set metadata = jsonb_set(coalesce(e.metadata, '{}'::jsonb), '{member_id}', to_jsonb(p_target_id::text))
    from public.commander_tournaments t
   where t.id = e.tournament_id and t.venue_id = p_venue_id
     and e.metadata->>'member_id' = p_source_id::text;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('tournament_entries', v_row_count);

  update public.commander_incidents set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('incidents', v_row_count);

  update public.commander_notifications set player_id = p_target_id where venue_id = p_venue_id and player_id = p_source_id;
  get diagnostics v_row_count = row_count;
  v_moved := v_moved || jsonb_build_object('notifications', v_row_count);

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
end
$function$;

REVOKE ALL ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) TO service_role;

-- 6. Functional B-tree phone_last10 indexes + service_role indexed phone lookup RPC (B2, M-03)
CREATE INDEX IF NOT EXISTS idx_commander_members_phone_last10
  ON public.commander_members (
    right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10),
    venue_id
  )
  WHERE phone IS NOT NULL AND phone <> '';

CREATE INDEX IF NOT EXISTS idx_commander_waitlist_active_phone_last10
  ON public.commander_waitlist (
    right(regexp_replace(coalesce(player_phone, ''), '[^0-9]', '', 'g'), 10),
    venue_id,
    created_at DESC
  )
  WHERE status IN ('waiting', 'called')
    AND player_phone IS NOT NULL
    AND player_phone <> '';

CREATE OR REPLACE FUNCTION public.commander_lookup_phone_last10(
  p_phone_last10 text,
  p_venue_id integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_digits text := right(regexp_replace(coalesce(p_phone_last10, ''), '[^0-9]', '', 'g'), 10);
  v_waitlist jsonb := '[]'::jsonb;
  v_members jsonb := '[]'::jsonb;
BEGIN
  IF length(v_digits) <> 10 THEN
    RETURN jsonb_build_object('waitlist', '[]'::jsonb, 'members', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.created_at DESC), '[]'::jsonb)
    INTO v_waitlist
    FROM (
      SELECT id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, call_count, created_at
        FROM public.commander_waitlist
       WHERE status IN ('waiting', 'called')
         AND player_phone IS NOT NULL
         AND player_phone <> ''
         AND right(regexp_replace(coalesce(player_phone, ''), '[^0-9]', '', 'g'), 10) = v_digits
         AND (p_venue_id IS NULL OR venue_id = p_venue_id)
       ORDER BY created_at DESC
       LIMIT 25
    ) w;

  SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.last_visit DESC NULLS LAST, m.created_at DESC), '[]'::jsonb)
    INTO v_members
    FROM (
      SELECT id, venue_id, user_id, first_name, last_name, phone, email, membership_status, membership_tier, notes, last_visit, created_at
        FROM public.commander_members
       WHERE phone IS NOT NULL
         AND phone <> ''
         AND right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = v_digits
         AND coalesce(notes, '') NOT ILIKE '%[LAWFUL-ERASURE-TOMBSTONE:%'
         AND (p_venue_id IS NULL OR venue_id = p_venue_id)
       ORDER BY last_visit DESC NULLS LAST, created_at DESC
       LIMIT 25
    ) m;

  RETURN jsonb_build_object('waitlist', v_waitlist, 'members', v_members);
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_lookup_phone_last10(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_lookup_phone_last10(text, integer) TO service_role;

COMMIT;
