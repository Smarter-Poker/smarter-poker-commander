-- @live-proof: (SELECT bool_and(strpos(pg_get_functiondef(p.oid), 'commander_member_cash_tag') > 0) AND count(*) = 4 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('commander_txn_tournament_rebuy', 'commander_txn_tournament_addon', 'commander_convert_tournament_preregistration', 'fn_commander_promo_payout_atomic')) AND to_regprocedure('public.commander_member_cash_tag(integer,text,uuid)') IS NOT NULL
-- Cash rows written inside the database carry the member (2026-12-18).
--
-- The cage ledger links a cash row to a venue member by the note tag
-- [MEMBER:<uuid>]. Rows written by the API carry it; four functions that
-- write cash rows inside the database did not, so a member's tournament
-- rebuys, add-ons, converted pre-registrations and promotion payouts were
-- missing from that member's cage history and Title 31 totals, which then
-- had to fall back to matching the typed name.
--
-- commander_member_cash_tag is the one place that decides the tag. It
-- returns '[MEMBER:<uuid>]' only for a member of THIS venue: the given
-- member id when it is one, otherwise the single member of this venue linked
-- to the given player account. Anything else returns '' (never a guess, and
-- never a member of another venue). Every function below calls it; none
-- builds the tag itself. Placement follows the API's readers: tournament
-- notes put the tag FIRST, because directorDesk.originalBuyIn, the entry
-- receipt and the charge replay anchor on the closing "(ID: <entry>)"; the
-- promotion note keeps "[PROMO PAYOUT]" first (cashierUtils classifies by that
-- prefix) and puts the tag last.
--
-- The four function bodies are the live definitions of 2026-12-18 with only
-- the tag added: same signatures, same security, same grants.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_member_cash_tag(p_venue_id integer, p_member_id text, p_player_id uuid DEFAULT NULL)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT '[MEMBER:' || m.id::text || ']'
       FROM public.commander_members m
      WHERE p_venue_id IS NOT NULL
        AND m.venue_id = p_venue_id
        AND btrim(coalesce(p_member_id, '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND m.id = btrim(p_member_id)::uuid),
    (SELECT '[MEMBER:' || min(m.id::text) || ']'
       FROM public.commander_members m
      WHERE p_venue_id IS NOT NULL
        AND p_player_id IS NOT NULL
        AND btrim(coalesce(p_member_id, '')) = ''
        AND m.venue_id = p_venue_id
        AND m.user_id = p_player_id
     HAVING count(*) = 1),
    '')
$function$;

REVOKE ALL ON FUNCTION public.commander_member_cash_tag(integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_member_cash_tag(integer, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_txn_tournament_rebuy(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_max_rebuys integer, p_level integer DEFAULT 0, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_entry public.commander_tournament_entries;
  v_txn   public.commander_cash_transactions;
  v_member_tag text := '';
begin
  if p_entry_id is null or p_tournament_id is null then
    raise exception 'commander_txn_tournament_rebuy: p_entry_id and p_tournament_id are required' using errcode='22023';
  end if;
  if p_chips is null or p_chips <= 0 then
    raise exception 'commander_txn_tournament_rebuy: p_chips must be positive (got %)', p_chips using errcode='22023';
  end if;

  if coalesce(p_amount,0) > 0 then
    -- 2026-12-18: the row carries the entry's member as the ledger tag.
    select public.commander_member_cash_tag(p_venue_id, e.metadata->>'member_id', e.player_id)
      into v_member_tag
      from public.commander_tournament_entries e
     where e.id = p_entry_id and e.tournament_id = p_tournament_id;
    begin
      -- 2026-08-22: tournament_id added.
      insert into public.commander_cash_transactions
        (venue_id, tournament_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key)
      values
        (p_venue_id, p_tournament_id, coalesce(p_player_name,'Unknown'), 'buy_in', p_amount, 'cash', p_processed_by,
         CASE WHEN coalesce(v_member_tag,'') <> '' THEN v_member_tag || ' ' ELSE '' END || 'Tournament Rebuy: ' || coalesce(p_player_name,'Unknown') || ' (ID: ' || p_entry_id::text || ')',
         p_idempotency_key)
      returning * into v_txn;
    exception when unique_violation then
      select * into v_txn from public.commander_cash_transactions where idempotency_key = p_idempotency_key;
      if v_txn.id is null then raise; end if;
      select * into v_entry from public.commander_tournament_entries where id = p_entry_id;
      return jsonb_build_object('replayed', true, 'entry', to_jsonb(v_entry), 'transaction', to_jsonb(v_txn));
    end;
  end if;

  update public.commander_tournament_entries e
     set current_chips = coalesce(e.current_chips,0) + p_chips,
         rebuy_count   = coalesce(e.rebuy_count,0) + 1,
         status        = 'active',
         metadata      = coalesce(e.metadata,'{}'::jsonb)
                         || jsonb_build_object('last_rebuy_at', now(), 'last_rebuy_level', p_level)
   where e.id = p_entry_id
     and e.tournament_id = p_tournament_id
     and e.status is distinct from 'eliminated'
     and coalesce(e.rebuy_count,0) < coalesce(p_max_rebuys,999)
  returning e.* into v_entry;

  if v_entry.id is null then
    select * into v_entry from public.commander_tournament_entries
     where id = p_entry_id and tournament_id = p_tournament_id;
    if v_entry.id is null then
      raise exception 'commander_txn_tournament_rebuy: entry % not found in tournament %', p_entry_id, p_tournament_id using errcode='P0002';
    elsif v_entry.status = 'eliminated' then
      raise exception 'commander_txn_tournament_rebuy: entry % is eliminated', p_entry_id using errcode='P0001';
    else
      raise exception 'commander_txn_tournament_rebuy: entry % has reached the maximum of % rebuys', p_entry_id, coalesce(p_max_rebuys,999) using errcode='P0001';
    end if;
  end if;

  return jsonb_build_object('replayed', false, 'entry', to_jsonb(v_entry), 'transaction', to_jsonb(v_txn));
end
$function$;

CREATE OR REPLACE FUNCTION public.commander_txn_tournament_addon(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_entry public.commander_tournament_entries;
  v_txn   public.commander_cash_transactions;
  v_member_tag text := '';
begin
  if p_entry_id is null or p_tournament_id is null then
    raise exception 'commander_txn_tournament_addon: p_entry_id and p_tournament_id are required' using errcode='22023';
  end if;
  if p_chips is null or p_chips <= 0 then
    raise exception 'commander_txn_tournament_addon: p_chips must be positive (got %)', p_chips using errcode='22023';
  end if;

  if coalesce(p_amount,0) > 0 then
    -- 2026-12-18: the row carries the entry's member as the ledger tag.
    select public.commander_member_cash_tag(p_venue_id, e.metadata->>'member_id', e.player_id)
      into v_member_tag
      from public.commander_tournament_entries e
     where e.id = p_entry_id and e.tournament_id = p_tournament_id;
    begin
      -- 2026-08-22: tournament_id added, same reason as the rebuy RPC.
      insert into public.commander_cash_transactions
        (venue_id, tournament_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key)
      values
        (p_venue_id, p_tournament_id, coalesce(p_player_name,'Unknown'), 'buy_in', p_amount, 'cash', p_processed_by,
         CASE WHEN coalesce(v_member_tag,'') <> '' THEN v_member_tag || ' ' ELSE '' END || 'Tournament Add-on: ' || coalesce(p_player_name,'Unknown') || ' (ID: ' || p_entry_id::text || ')',
         p_idempotency_key)
      returning * into v_txn;
    exception when unique_violation then
      select * into v_txn from public.commander_cash_transactions where idempotency_key = p_idempotency_key;
      if v_txn.id is null then raise; end if;
      select * into v_entry from public.commander_tournament_entries where id = p_entry_id;
      return jsonb_build_object('replayed', true, 'entry', to_jsonb(v_entry), 'transaction', to_jsonb(v_txn));
    end;
  end if;

  update public.commander_tournament_entries e
     set current_chips = coalesce(e.current_chips,0) + p_chips,
         addon_taken   = true,
         metadata      = coalesce(e.metadata,'{}'::jsonb) || jsonb_build_object('addon_at', now())
   where e.id = p_entry_id
     and e.tournament_id = p_tournament_id
     and e.status in ('active','seated')
     and coalesce(e.addon_taken,false) = false
  returning e.* into v_entry;

  if v_entry.id is null then
    select * into v_entry from public.commander_tournament_entries
     where id = p_entry_id and tournament_id = p_tournament_id;
    if v_entry.id is null then
      raise exception 'commander_txn_tournament_addon: entry % not found in tournament %', p_entry_id, p_tournament_id using errcode='P0002';
    elsif coalesce(v_entry.addon_taken,false) then
      raise exception 'commander_txn_tournament_addon: entry % has already taken their add-on', p_entry_id using errcode='P0001';
    else
      raise exception 'commander_txn_tournament_addon: entry % must be active to take an add-on (status %)', p_entry_id, v_entry.status using errcode='P0001';
    end if;
  end if;

  return jsonb_build_object('replayed', false, 'entry', to_jsonb(v_entry), 'transaction', to_jsonb(v_txn));
end
$function$;

CREATE OR REPLACE FUNCTION public.commander_convert_tournament_preregistration(p_tournament_id uuid, p_online_entry_id uuid, p_player_id uuid, p_venue_id integer, p_entry jsonb, p_cash jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  tournament public.commander_tournaments%ROWTYPE;
  online_entry public.commander_tournament_entries%ROWTYPE;
  paid_entry public.commander_tournament_entries%ROWTYPE;
  cash_transaction public.commander_cash_transactions%ROWTYPE;
  paid_id uuid := coalesce(nullif(p_entry->>'id','')::uuid, gen_random_uuid());
  amount_due numeric;
  paid_metadata jsonb;
  converted_at timestamptz := now();
BEGIN
  IF current_user <> 'service_role' AND NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Verified staff server required' USING ERRCODE = '42501';
  END IF;
  IF p_player_id IS NULL OR p_venue_id IS NULL
     OR (p_entry->>'player_id')::uuid IS DISTINCT FROM p_player_id
     OR (p_entry->>'tournament_id')::uuid IS DISTINCT FROM p_tournament_id
     OR (p_cash->>'tournament_id')::uuid IS DISTINCT FROM p_tournament_id
     OR (p_cash->>'venue_id')::integer IS DISTINCT FROM p_venue_id
     OR coalesce(p_entry->>'status','') NOT IN ('registered','alternate')
     OR jsonb_typeof(p_entry->'metadata') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid pre-registration conversion' USING ERRCODE = '22023';
  END IF;

  -- Tournament first matches the lock order of its statistics trigger.
  SELECT * INTO tournament FROM public.commander_tournaments
    WHERE id = p_tournament_id AND venue_id = p_venue_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tournament not found in this venue' USING ERRCODE = 'P0002'; END IF;
  IF tournament.status NOT IN ('scheduled','registration','registering','running')
     OR (tournament.status = 'running' AND tournament.late_reg_open IS FALSE) THEN
    RAISE EXCEPTION 'REGISTRATION_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  amount_due := coalesce(tournament.buyin_amount,0) + coalesce(tournament.buyin_fee,0);
  IF amount_due < 0 OR (p_cash->>'amount')::numeric IS DISTINCT FROM amount_due THEN
    RAISE EXCEPTION 'TOURNAMENT_CHANGED' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO online_entry FROM public.commander_tournament_entries
    WHERE id = p_online_entry_id AND tournament_id = p_tournament_id AND player_id = p_player_id FOR UPDATE;
  IF NOT FOUND OR online_entry.status NOT IN ('registered','alternate')
     OR online_entry.payment_method IS NOT NULL OR online_entry.cashier_staff_id IS NOT NULL
     OR nullif(online_entry.metadata->>'self_registered_at','') IS NULL
     OR online_entry.metadata->>'cage_registered_at' IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM jsonb_each(coalesce(online_entry.metadata,'{}')) marker
       WHERE marker.key IN ('satellite_seat_awarded','satellite_voucher_code','voucher_code','source_satellite_id','satellite_source_tournament_id')
         AND marker.value NOT IN ('null'::jsonb,'false'::jsonb,'""'::jsonb)
     ) THEN
    RAISE EXCEPTION 'PREREGISTRATION_CHANGED' USING ERRCODE = 'P0001';
  END IF;

  paid_metadata := (p_entry->'metadata') - 'alerts_off' || jsonb_build_object(
    'cage_registered_at',converted_at,'converted_from_entry_id',online_entry.id);
  IF online_entry.metadata->'alerts_off' = 'true'::jsonb THEN
    paid_metadata := paid_metadata || '{"alerts_off":true}'::jsonb;
  END IF;
  UPDATE public.commander_tournament_entries SET
    status='cancelled', cancelled_at=converted_at, notes='Converted To A Paid Cage Registration',
    metadata=coalesce(online_entry.metadata,'{}') || jsonb_build_object('converted_to_cage_at',converted_at,'converted_to_entry_id',paid_id)
    WHERE id=online_entry.id;

  INSERT INTO public.commander_tournament_entries (
    id,tournament_id,player_id,player_name,player_phone,registration_method,status,
    cashier_staff_id,payment_method,current_chips,metadata
  ) VALUES (
    paid_id,p_tournament_id,p_player_id,p_entry->>'player_name',p_entry->>'player_phone','app',p_entry->>'status',
    nullif(p_entry->>'cashier_staff_id','')::uuid,nullif(p_entry->>'payment_method',''),
    (p_entry->>'current_chips')::integer,paid_metadata
  ) RETURNING * INTO paid_entry;

  IF amount_due > 0 THEN
    INSERT INTO public.commander_cash_transactions (
      venue_id,tournament_id,player_name,type,amount,payment_method,processed_by,notes,idempotency_key
    ) VALUES (
      p_venue_id,p_tournament_id,coalesce(nullif(p_cash->>'player_name',''),'Unknown Player'),'buy_in',amount_due,
      coalesce(nullif(p_entry->>'payment_method',''),'cash'),nullif(p_cash->>'processed_by','')::uuid,
      coalesce(nullif(public.commander_member_cash_tag(p_venue_id, paid_entry.metadata->>'member_id', paid_entry.player_id),'') || ' ','')
        || 'Tournament: ' || coalesce(tournament.name,'Tournament') || ' (Buy-In: $' || coalesce(tournament.buyin_amount,0)
        || ', Fee: $' || coalesce(tournament.buyin_fee,0) || ') (ID: ' || paid_entry.id || ')',
      'tournament_prereg:' || online_entry.id
    ) RETURNING * INTO cash_transaction;
  END IF;
  RETURN jsonb_build_object('entry',to_jsonb(paid_entry),'transaction',to_jsonb(cash_transaction));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_commander_promo_payout_atomic(p_venue_id integer, p_source_kind text, p_record_id uuid, p_action text, p_prize_amount numeric DEFAULT NULL::numeric, p_player_name text DEFAULT NULL::text, p_player_id uuid DEFAULT NULL::uuid, p_table_number integer DEFAULT NULL::integer, p_promotion_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid, p_staff_name text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_metadata jsonb DEFAULT NULL::jsonb, p_cage_idempotency_key text DEFAULT NULL::text, p_tax_event_type text DEFAULT NULL::text, p_tax_event_date date DEFAULT NULL::date, p_tax_threshold numeric DEFAULT 600, p_print_payload jsonb DEFAULT NULL::jsonb, p_now timestamp with time zone DEFAULT now(), p_linked_promotion_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '2s'
 SET statement_timeout TO '8s'
AS $function$
DECLARE
  c_no_tin_note CONSTANT text :=
    'Net Of Buy-In Under IRS W-2G Rules. Record At The Window Whether The Winner Furnished A Taxpayer ID. If It Is Refused, 24% Backup Withholding Applies To The Full Winnings. The W-2G Cannot Be Generated Until This Is Recorded.';
  v_source_kind text;
  v_action text;
  v_now timestamptz;
  v_now_iso text;
  v_cage_idem text;
  v_effective_cage_idem text;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_tax_type text;
  v_tax_notes text;
  v_record_tag text;
  v_source_tag text;
  v_linked_record_tag text := NULL;
  v_linked_source_tag text := NULL;
  v_amount numeric := 0;
  v_player_id uuid := NULL;
  v_player_name text := 'Winner';
  v_table_number integer := NULL;
  v_cage_label text := 'Promotion Payout';
  v_hh public.commander_high_hands;
  v_award public.commander_promotion_awards;
  v_linked_award public.commander_promotion_awards;
  v_linked_award_id uuid := NULL;
  v_linked_award_voided_count integer := 0;
  v_linked_hh_id uuid := NULL;
  v_linked_hh_text text := NULL;
  v_linked_hh_voided boolean := false;
  v_probe_award_type text := NULL;
  v_probe_meta jsonb := NULL;
  v_probe_notes text := NULL;
  v_record jsonb := NULL;
  v_member_tag text := '';
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_tax_event_id uuid := NULL;
  v_prior_tin_status text := NULL;
  v_tin_status text := NULL;
  v_tin_status_at timestamptz := NULL;
  v_withholding_required boolean := false;
  v_withholding_rate numeric := NULL;
  v_withholding_amount numeric := NULL;
  v_tax_deleted integer := 0;
  v_tax_annotated integer := 0;
  v_tax_voided_count integer := 0;
  v_print_job_id uuid := NULL;
  v_meta_patch jsonb;
  v_linked_promo_exists boolean := false;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL OR p_record_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_venue_id and p_record_id are required'
      USING ERRCODE = '22023';
  END IF;

  v_source_kind := lower(btrim(COALESCE(p_source_kind, '')));
  IF v_source_kind NOT IN ('high_hand', 'award') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_source_kind %',
      COALESCE(p_source_kind, '<null>')
      USING ERRCODE = '22023';
  END IF;

  v_action := lower(btrim(COALESCE(p_action, '')));
  IF v_action NOT IN ('pay', 'void') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_action %',
      COALESCE(p_action, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_prize_amount IS NOT NULL AND p_prize_amount < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_prize_amount must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_threshold := COALESCE(p_tax_threshold, 600);
  IF v_tax_threshold < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_tax_threshold must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_metadata IS NOT NULL AND jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_metadata must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  v_tax_type := lower(COALESCE(
    NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''),
    CASE WHEN v_source_kind = 'high_hand' THEN 'high_hand' ELSE 'promotion' END
  ));
  IF v_tax_type NOT IN ('high_hand', 'bad_beat_jackpot', 'cash_jackpot', 'promotion', 'tournament_win', 'other') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_tax_event_type %',
      COALESCE(p_tax_event_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_promotion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.commander_promotions p
     WHERE p.id = p_promotion_id
       AND p.venue_id = p_venue_id
  ) THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion_id % does not belong to venue %',
      p_promotion_id, p_venue_id
      USING ERRCODE = '22023';
  END IF;

  v_now := COALESCE(p_now, now());
  v_now_iso := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_record_tag := '[RECORD_ID:' || p_record_id::text || ']';
  v_source_tag := CASE
    WHEN v_source_kind = 'high_hand' THEN '[Source: high-hand:' || p_record_id::text || ']'
    ELSE '[Source: award:' || p_record_id::text || ']'
  END;

  IF v_source_kind = 'high_hand' THEN
    -- Canonical per-high-hand advisory lock shared with linked award void path
    -- so concurrent high-hand void and linked award void cannot AB-BA deadlock.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || p_record_id::text, 0)
    );

    SELECT *
      INTO v_hh
      FROM public.commander_high_hands h
     WHERE h.id = p_record_id
       AND h.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_action = 'pay' THEN
      IF v_hh.status = 'paid' OR COALESCE(v_hh.notes, '') LIKE '%[PAID%' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: rejected high hand % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.commander_promotions p
           WHERE p.id = p_linked_promotion_id
             AND p.venue_id = p_venue_id
        ) INTO v_linked_promo_exists;

        IF NOT v_linked_promo_exists THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_linked_promotion_id % not found for venue %',
            p_linked_promotion_id, p_venue_id
            USING ERRCODE = '22023';
        END IF;
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_hh.prize_amount, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''),
        'High Hand Winner'
      );
      v_table_number := COALESCE(p_table_number, v_hh.table_number);
      v_cage_label := 'High Hand' || CASE
        WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN ' Table ' || v_table_number::text
        ELSE ''
      END;

      UPDATE public.commander_high_hands h
         SET status       = 'paid',
             verified     = true,
             verified_by  = COALESCE(h.verified_by, p_staff_id),
             verified_at  = COALESCE(h.verified_at, v_now),
             prize_amount = v_amount,
             promotion_id = COALESCE(p_promotion_id, p_linked_promotion_id, h.promotion_id),
             player_name  = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), h.player_name),
             player_id    = COALESCE(p_player_id, h.player_id),
             table_number = v_table_number,
             notes        = COALESCE(p_notes, h.notes),
             updated_at   = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      v_player_id := v_hh.player_id;
      v_record := to_jsonb(v_hh);

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT a.*
          INTO v_linked_award
          FROM public.commander_promotion_awards a
         WHERE a.venue_id = p_venue_id
           AND a.promotion_id = p_linked_promotion_id
           AND a.status IS DISTINCT FROM 'void'
           AND (
             a.metadata->>'high_hand_id' = p_record_id::text
             OR a.notes = 'High Hand ID ' || p_record_id::text
           )
         ORDER BY a.created_at DESC
         LIMIT 1
         FOR UPDATE;

        IF FOUND THEN
          IF v_linked_award.status IS DISTINCT FROM 'paid' THEN
            UPDATE public.commander_promotion_awards a
               SET status      = 'paid',
                   prize_value = v_amount,
                   player_id   = COALESCE(v_player_id, a.player_id),
                   player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
                   approved_by = COALESCE(a.approved_by, p_staff_id),
                   approved_at = COALESCE(a.approved_at, v_now),
                   paid_at     = COALESCE(a.paid_at, v_now),
                   metadata    = COALESCE(a.metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id)
             WHERE a.id = v_linked_award.id
               AND a.venue_id = p_venue_id
            RETURNING a.* INTO v_linked_award;
          END IF;
        ELSE
          INSERT INTO public.commander_promotion_awards
            (venue_id, promotion_id, player_id, player_name, award_type, prize_value,
             prize_description, status, approved_by, approved_at, paid_at, notes, metadata)
          VALUES
            (p_venue_id,
             p_linked_promotion_id,
             v_player_id,
             COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''), 'Player'),
             'high_hand',
             v_amount,
             COALESCE(NULLIF(btrim(COALESCE(v_hh.hand_rank, '')), ''), 'High Hand Winner'),
             'paid',
             p_staff_id,
             v_now,
             v_now,
             'High Hand ID ' || p_record_id::text,
             COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id))
          RETURNING * INTO v_linked_award;
        END IF;

        v_linked_award_id := v_linked_award.id;
      END IF;
    ELSE
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already rejected',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             notes       = COALESCE(p_notes, h.notes),
             updated_at  = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      -- Symmetric cascade: void any venue-scoped linked high-hand promotion awards.
      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             metadata = COALESCE(a.metadata, '{}'::jsonb) || jsonb_build_object(
               'updated_by', p_staff_id,
               'updated_at', v_now_iso,
               'voided_via_high_hand', p_record_id
             )
       WHERE a.venue_id = p_venue_id
         AND a.award_type = 'high_hand'
         AND a.status IS DISTINCT FROM 'void'
         AND (
           a.metadata->>'high_hand_id' = p_record_id::text
           OR a.notes = 'High Hand ID ' || p_record_id::text
         );
      GET DIAGNOSTICS v_linked_award_voided_count = ROW_COUNT;

      v_record := to_jsonb(v_hh);
    END IF;
  ELSE
    -- Acquire canonical per-high-hand advisory lock BEFORE row-locking the
    -- award when voiding a high-hand award, matching the high_hand void lock order.
    IF v_action = 'void' THEN
      SELECT a.award_type, a.metadata, a.notes
        INTO v_probe_award_type, v_probe_meta, v_probe_notes
        FROM public.commander_promotion_awards a
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id;

      IF FOUND AND v_probe_award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_probe_meta->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_probe_notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || v_linked_hh_id::text, 0)
          );
        END IF;
      END IF;
      v_linked_hh_id := NULL;
      v_linked_hh_text := NULL;
    END IF;

    SELECT *
      INTO v_award
      FROM public.commander_promotion_awards a
     WHERE a.id = p_record_id
       AND a.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    v_meta_patch := COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'updated_by', p_staff_id,
      'updated_at', v_now_iso
    );
    IF NULLIF(btrim(COALESCE(p_staff_name, '')), '') IS NOT NULL THEN
      v_meta_patch := v_meta_patch || jsonb_build_object('updated_by_name', btrim(p_staff_name));
    END IF;

    IF v_action = 'pay' THEN
      IF v_award.status = 'paid' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: void promotion award % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_award.prize_value, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_award.player_name, '')), ''),
        'Promotion Winner'
      );
      v_table_number := p_table_number;
      v_cage_label := COALESCE(
        NULLIF(btrim(COALESCE(v_award.prize_description, '')), ''),
        'Promotion Payout'
      );

      UPDATE public.commander_promotion_awards a
         SET status      = 'paid',
             prize_value = CASE
               WHEN p_prize_amount IS NOT NULL THEN round(p_prize_amount, 2)
               ELSE a.prize_value
             END,
             approved_by = COALESCE(a.approved_by, p_staff_id),
             approved_at = COALESCE(a.approved_at, v_now),
             paid_at     = v_now,
             player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
             player_id   = COALESCE(p_player_id, a.player_id),
             notes       = COALESCE(p_notes, a.notes),
             metadata    = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      v_amount := round(v_award.prize_value, 2);
      v_player_id := v_award.player_id;
      v_record := to_jsonb(v_award);
    ELSE
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already void',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      -- Extract any linked high hand ID BEFORE updating a.notes so a staff void
      -- reason in p_notes never obscures a legacy notes-only High Hand ID link.
      IF v_award.award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_award.metadata->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_award.notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          v_linked_record_tag := '[RECORD_ID:' || v_linked_hh_id::text || ']';
          v_linked_source_tag := '[Source: high-hand:' || v_linked_hh_id::text || ']';
          v_meta_patch := v_meta_patch || jsonb_build_object('high_hand_id', v_linked_hh_id);
        END IF;
      END IF;

      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             notes    = COALESCE(p_notes, a.notes),
             metadata = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      v_record := to_jsonb(v_award);
    END IF;
  END IF;

  IF v_action = 'pay' THEN
    IF v_amount > 0 AND v_cage_idem IS NOT NULL THEN
      -- 2026-12-18: the payout row carries the winner's member as the ledger
      -- tag, kept clear of the 500-character note limit.
      v_member_tag := coalesce(public.commander_member_cash_tag(
        p_venue_id,
        coalesce(v_record->'metadata'->>'member_id', p_metadata->>'member_id'),
        coalesce(v_player_id, p_player_id)), '');
      INSERT INTO public.commander_cash_transactions
        (venue_id, player_name, table_number, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES
        (p_venue_id,
         left(v_player_name, 120),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         'cash_out',
         v_amount,
         'cash',
         p_staff_id,
         left('[PROMO PAYOUT] ' || v_cage_label, 500 - CASE WHEN v_member_tag <> '' THEN length(v_member_tag) + 1 ELSE 0 END) || CASE WHEN v_member_tag <> '' THEN ' ' || v_member_tag ELSE '' END,
         v_cage_idem,
         v_now)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id INTO v_cage_tx_id;

      IF v_cage_tx_id IS NULL THEN
        SELECT ct.id, ct.venue_id, ct.type, ct.amount
          INTO v_cage_tx_id, v_cage_existing_venue_id, v_cage_existing_type, v_cage_existing_amount
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
         LIMIT 1;

        IF v_cage_tx_id IS NULL
           OR v_cage_existing_venue_id IS DISTINCT FROM p_venue_id
           OR v_cage_existing_type IS DISTINCT FROM 'cash_out'
           OR round(COALESCE(v_cage_existing_amount, 0), 2) IS DISTINCT FROM v_amount THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;
      END IF;
    END IF;

    IF v_player_id IS NOT NULL AND v_amount >= v_tax_threshold THEN
      v_tax_event_date := COALESCE(p_tax_event_date, (v_now AT TIME ZONE 'UTC')::date);

      SELECT te.id
        INTO v_tax_event_id
        FROM public.commander_tax_events te
       WHERE te.venue_id = p_venue_id
         AND (
           position(v_record_tag IN COALESCE(te.notes, '')) > 0
           OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         )
       ORDER BY te.created_at DESC
       LIMIT 1;

      IF v_tax_event_id IS NULL THEN
        SELECT te.tin_status
          INTO v_prior_tin_status
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = v_player_id
           AND te.tin_status IS NOT NULL
         ORDER BY COALESCE(te.tin_status_at, te.created_at) DESC, te.created_at DESC, te.id DESC
         LIMIT 1;

        IF v_prior_tin_status = 'refused' THEN
          v_tin_status := 'refused';
          v_tin_status_at := v_now;
          v_withholding_required := true;
          v_withholding_rate := 0.24;
          v_withholding_amount := round(v_amount * 0.24, 2);
        ELSIF v_prior_tin_status = 'on_file' THEN
          v_tin_status := 'on_file';
          v_tin_status_at := v_now;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        ELSE
          v_tin_status := NULL;
          v_tin_status_at := NULL;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        END IF;

        v_tax_notes := btrim(
          concat_ws(
            ' ',
            CASE WHEN v_player_name <> '' THEN '[Player: ' || v_player_name || ']' ELSE NULL END,
            v_source_tag,
            v_record_tag,
            NULLIF(btrim(COALESCE(p_notes, '')), ''),
            CASE
              WHEN v_tin_status IS NULL AND position(c_no_tin_note IN COALESCE(p_notes, '')) = 0 THEN c_no_tin_note
              ELSE NULL
            END
          )
        );

        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount,
           w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, v_player_id, v_tax_type, v_tax_event_date, v_amount, 0, v_amount,
           v_tin_status, v_tin_status_at, v_withholding_required, v_withholding_rate, v_withholding_amount,
           false, v_tax_notes, v_now)
        RETURNING id INTO v_tax_event_id;
      END IF;
    END IF;

    IF p_print_payload IS NOT NULL THEN
      INSERT INTO public.commander_print_jobs
        (venue_id, job_type, status, title, payload, receipt_count, source, table_number, created_by, created_at)
      VALUES
        (p_venue_id,
         'payout',
         'queued',
         COALESCE(
           NULLIF(btrim(COALESCE(p_print_payload->>'title', '')), ''),
           CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Payout: ' ELSE 'Promotion Payout: ' END || v_player_name
         ),
         p_print_payload,
         CASE
           WHEN jsonb_typeof(p_print_payload->'receipts') = 'array' THEN
             GREATEST(1, jsonb_array_length(p_print_payload->'receipts'))
           ELSE 1
         END,
         COALESCE(NULLIF(btrim(COALESCE(p_print_payload->>'source', '')), ''), 'promotions_payout'),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         p_staff_id,
         v_now)
      RETURNING id INTO v_print_job_id;
    END IF;
  ELSE
    v_effective_cage_idem := COALESCE(
      v_cage_idem,
      CASE
        WHEN v_source_kind = 'high_hand' THEN 'promo-payout:high-hand:' || p_record_id::text
        ELSE 'promo-payout:award:' || p_record_id::text
      END
    );

    WITH voided_cage AS (
      UPDATE public.commander_cash_transactions ct
         SET voided_at   = v_now,
             voided_by   = p_staff_id,
             void_reason = COALESCE(
               NULLIF(btrim(COALESCE(p_notes, '')), ''),
               CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Voided' ELSE 'Promotion Award Voided' END
             )
       WHERE ct.venue_id = p_venue_id
         AND (
           ct.idempotency_key = v_effective_cage_idem
           OR (v_linked_hh_id IS NOT NULL AND ct.idempotency_key = 'promo-payout:high-hand:' || v_linked_hh_id::text)
         )
         AND ct.voided_at IS NULL
      RETURNING ct.id
    )
    SELECT vc.id
      INTO v_cage_tx_id
      FROM voided_cage vc
     ORDER BY vc.id ASC
     LIMIT 1;

    DELETE FROM public.commander_tax_events te
     WHERE te.venue_id = p_venue_id
       AND COALESCE(te.w2g_generated, false) = false
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       );
    GET DIAGNOSTICS v_tax_deleted = ROW_COUNT;

    UPDATE public.commander_tax_events te
       SET notes = btrim(COALESCE(te.notes, '')) || ' [VOIDED]'
     WHERE te.venue_id = p_venue_id
       AND te.w2g_generated = true
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       )
       AND position('[VOIDED]' IN COALESCE(te.notes, '')) = 0;
    GET DIAGNOSTICS v_tax_annotated = ROW_COUNT;

    v_tax_voided_count := v_tax_deleted + v_tax_annotated;

    IF v_linked_hh_id IS NOT NULL THEN
      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             updated_at  = v_now
       WHERE h.id = v_linked_hh_id
         AND h.venue_id = p_venue_id
         AND h.status IS DISTINCT FROM 'rejected';
      v_linked_hh_voided := FOUND;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'record', v_record,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'tax_voided_count', v_tax_voided_count,
    'print_job_id', v_print_job_id,
    'linked_award_id', v_linked_award_id,
    'linked_award', CASE WHEN v_linked_award_id IS NOT NULL THEN to_jsonb(v_linked_award) ELSE NULL END,
    'linked_award_voided_count', v_linked_award_voided_count,
    'linked_high_hand_id', v_linked_hh_id,
    'linked_high_hand_voided', v_linked_hh_voided
  );
END $function$;

-- CREATE OR REPLACE keeps each function's grants; restate them so a fresh
-- database ends in the same state as production.
REVOKE ALL ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.commander_convert_tournament_preregistration(uuid, uuid, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_convert_tournament_preregistration(uuid, uuid, uuid, integer, jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamp with time zone, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamp with time zone, uuid) TO service_role;

COMMIT;
