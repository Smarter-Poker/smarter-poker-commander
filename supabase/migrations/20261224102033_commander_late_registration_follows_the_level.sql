-- @live-proof: (SELECT column_default IS NULL FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_tournaments' AND column_name = 'late_reg_open') AND strpos(pg_get_functiondef('public.commander_convert_tournament_preregistration(uuid,uuid,uuid,integer,jsonb,jsonb)'::regprocedure), 'IN (''running'',''paused'')') > 0 AND has_function_privilege('service_role','public.commander_convert_tournament_preregistration(uuid,uuid,uuid,integer,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_convert_tournament_preregistration(uuid,uuid,uuid,integer,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_convert_tournament_preregistration(uuid,uuid,uuid,integer,jsonb,jsonb)','EXECUTE')
-- Late registration follows the playing level (2026-12-24).
--
-- late_reg_open defaulted to false and no screen or route ever set it, so every
-- event said "closed by hand". The cage refused each buy-in once play began;
-- calendars and lobby screens said Closed. Blank now means "decided by the
-- level"; false still closes an event early. Every row held the untouched
-- default, so all of them become blank.
--
-- The conversion of an online sign-up to a paid entry also takes a paused event,
-- as the routes do. Nothing else in it changes: same signature and grants.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.commander_tournaments ALTER COLUMN late_reg_open DROP DEFAULT;
UPDATE public.commander_tournaments SET late_reg_open = NULL WHERE late_reg_open IS FALSE;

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
  legs jsonb := p_cash->'legs';
  leg jsonb;
  leg_no integer := 0;
  leg_row public.commander_cash_transactions%ROWTYPE;
  leg_rows jsonb := '[]'::jsonb;
  member_tag text;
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
  IF tournament.status NOT IN ('scheduled','registration','registering','running','paused')
     OR (tournament.status IN ('running','paused') AND tournament.late_reg_open IS FALSE) THEN
    RAISE EXCEPTION 'REGISTRATION_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  amount_due := coalesce(tournament.buyin_amount,0) + coalesce(tournament.buyin_fee,0);
  -- With legs the caller settled something other than one payment of the full
  -- price: "price" is the full price it saw, "amount" what the legs add up to.
  IF amount_due < 0 OR (CASE WHEN legs IS NULL THEN p_cash->>'amount' ELSE p_cash->>'price' END)::numeric IS DISTINCT FROM amount_due THEN
    RAISE EXCEPTION 'TOURNAMENT_CHANGED' USING ERRCODE = 'P0001';
  END IF;
  IF legs IS NOT NULL THEN
    IF jsonb_typeof(legs) IS DISTINCT FROM 'array' OR jsonb_array_length(legs) > 20 THEN
      RAISE EXCEPTION 'Invalid buy-in settlement' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
         SELECT FROM jsonb_array_elements(legs) AS x(l)
         WHERE coalesce(l->>'kind','') NOT IN ('entry','dealer_bonus')
            OR nullif(l->>'payment_method','') IS NULL
            OR coalesce((l->>'amount')::numeric,0) <= 0
            OR (l->>'kind' = 'entry' AND (coalesce((l->>'buyin')::numeric,-1) < 0 OR coalesce((l->>'fee')::numeric,-1) < 0
              OR (l->>'buyin')::numeric + (l->>'fee')::numeric IS DISTINCT FROM (l->>'amount')::numeric)))
       OR (SELECT coalesce(sum((l->>'amount')::numeric),0) FROM jsonb_array_elements(legs) AS x(l)) IS DISTINCT FROM (p_cash->>'amount')::numeric
       OR (SELECT coalesce(sum((l->>'amount')::numeric),0) FROM jsonb_array_elements(legs) AS x(l) WHERE l->>'kind' = 'entry') > amount_due THEN
      RAISE EXCEPTION 'Invalid buy-in settlement' USING ERRCODE = '22023';
    END IF;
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

  IF legs IS NOT NULL THEN
    member_tag := coalesce(nullif(public.commander_member_cash_tag(p_venue_id, paid_entry.metadata->>'member_id', paid_entry.player_id),'') || ' ','');
    FOR leg IN SELECT value FROM jsonb_array_elements(legs) WITH ORDINALITY ORDER BY ordinality LOOP
      leg_no := leg_no + 1;
      INSERT INTO public.commander_cash_transactions (
        venue_id,tournament_id,player_name,type,amount,payment_method,processed_by,notes,idempotency_key
      ) VALUES (
        p_venue_id,p_tournament_id,coalesce(nullif(p_cash->>'player_name',''),'Unknown Player'),
        CASE WHEN leg->>'kind' = 'dealer_bonus' THEN 'add_on' ELSE 'buy_in' END,
        (leg->>'amount')::numeric,leg->>'payment_method',nullif(p_cash->>'processed_by','')::uuid,
        member_tag || CASE WHEN leg->>'kind' = 'dealer_bonus'
          THEN 'Tournament Dealer Bonus: ' || coalesce(tournament.name,'Tournament')
          ELSE 'Tournament: ' || coalesce(tournament.name,'Tournament') || ' (Buy-In: $' || (leg->>'buyin') || ', Fee: $' || (leg->>'fee') || ')'
          END || ' (ID: ' || paid_entry.id || ')',
        'tournament_prereg:' || online_entry.id || CASE WHEN leg_no = 1 THEN '' ELSE ':' || leg_no END
      ) RETURNING * INTO leg_row;
      leg_rows := leg_rows || to_jsonb(leg_row);
      IF leg_no = 1 THEN cash_transaction := leg_row; END IF;
    END LOOP;
    RETURN jsonb_build_object('entry',to_jsonb(paid_entry),'transaction',to_jsonb(cash_transaction),'transactions',leg_rows);
  END IF;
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

REVOKE ALL ON FUNCTION public.commander_convert_tournament_preregistration(uuid, uuid, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_convert_tournament_preregistration(uuid, uuid, uuid, integer, jsonb, jsonb) TO service_role;
COMMIT;
