-- @live-proof: (SELECT to_regclass('public.commander_print_stations') IS NOT NULL AND to_regclass('public.commander_table_cash_received') IS NOT NULL AND NOT has_table_privilege('anon','public.commander_print_stations','SELECT') AND NOT has_table_privilege('authenticated','public.commander_table_cash_received','SELECT') AND count(*) = 4 AND bool_and(p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND (p.proname IN ('commander_void_tournament_charge','commander_receive_table_cash') OR (p.proname = 'commander_txn_tournament_rebuy' AND strpos(p.prosrc, 'chips_at_bust'')') > 0) OR (p.proname = 'commander_txn_tournament_addon' AND strpos(p.prosrc, 'addon_table') > 0)))
-- Undo a rebuy or an add-on in one step, know whether the room printer is on,
-- and know which add-on cash is still at a table (2026-12-24).
--
-- Voiding the cash row of a rebuy or an add-on returned the money and left the
-- seat and the chips. commander_void_tournament_charge does both or neither. The
-- rebuy and the add-on now record what that undo needs; what they do is unchanged.
-- As installed, the two tables' REVOKE lines did not name service_role; 20261225015056
-- made production match what is written here.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- One row per print station, written by its own polling. Absent or old: not printing.
CREATE TABLE IF NOT EXISTS public.commander_print_stations (
  venue_id integer NOT NULL,
  station_key text NOT NULL CHECK (length(station_key) BETWEEN 1 AND 80),
  station_name text,
  job_types text[] NOT NULL DEFAULT '{}',
  auto_print boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, station_key)
);
ALTER TABLE public.commander_print_stations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_print_stations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_print_stations TO service_role;

-- Add-on cash the dealer took and a cashier has since received.
CREATE TABLE IF NOT EXISTS public.commander_table_cash_received (
  transaction_id uuid PRIMARY KEY,
  venue_id integer NOT NULL,
  received_by uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_table_cash_received_venue ON public.commander_table_cash_received (venue_id, received_at DESC);
ALTER TABLE public.commander_table_cash_received ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_table_cash_received FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_table_cash_received TO service_role;

CREATE OR REPLACE FUNCTION public.commander_txn_tournament_rebuy(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_max_rebuys integer, p_level integer DEFAULT 0, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_payment_method text DEFAULT 'cash'::text, p_reseat boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_entry public.commander_tournament_entries;
  v_txn   public.commander_cash_transactions;
  v_member_tag text := '';
  v_from_table integer;
  v_from_seat integer;
  v_seated boolean := false;
begin
  if p_entry_id is null or p_tournament_id is null then
    raise exception 'commander_txn_tournament_rebuy: p_entry_id and p_tournament_id are required' using errcode='22023';
  end if;
  if p_payment_method is null or p_payment_method not in ('cash','chips') then
    raise exception 'commander_txn_tournament_rebuy: p_payment_method must be cash or chips (got %)', p_payment_method using errcode='22023';
  end if;
  if p_chips is null or p_chips <= 0 then
    raise exception 'commander_txn_tournament_rebuy: p_chips must be positive (got %)', p_chips using errcode='22023';
  end if;

  if p_reseat then
    -- One chair at a time: the same lock every seat claim takes.
    perform 1 from public.commander_tournaments where id = p_tournament_id for update;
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
        (p_venue_id, p_tournament_id, coalesce(p_player_name,'Unknown'), 'buy_in', p_amount, p_payment_method, p_processed_by,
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

  if p_reseat then
    -- 2026-12-24: a rebuy puts a busted player back in the event, in another
    -- chair. The place they finished in is given back, and the dealer at the new
    -- table checks their receipt.
    select * into v_entry from public.commander_tournament_entries
     where id = p_entry_id and tournament_id = p_tournament_id for update;
    if v_entry.id is null then
      raise exception 'commander_txn_tournament_rebuy: entry % not found in tournament %', p_entry_id, p_tournament_id using errcode='P0002';
    elsif p_idempotency_key is not null and v_entry.metadata->>'last_rebuy_key' = p_idempotency_key then
      -- A free rebuy has no cash row to recognise a second press by.
      return jsonb_build_object('replayed', true, 'entry', to_jsonb(v_entry), 'transaction', null);
    elsif v_entry.status not in ('registered','seated','active','eliminated') then
      raise exception 'commander_txn_tournament_rebuy: entry % cannot rebuy (status %)', p_entry_id, v_entry.status using errcode='P0001';
    elsif coalesce(v_entry.payout_amount,0) > 0 or v_entry.payout_status = 'paid' then
      raise exception 'commander_txn_tournament_rebuy: entry % already has a prize recorded', p_entry_id using errcode='P0001';
    elsif coalesce(v_entry.rebuy_count,0) >= coalesce(p_max_rebuys,999) then
      raise exception 'commander_txn_tournament_rebuy: entry % has reached the maximum of % rebuys', p_entry_id, coalesce(p_max_rebuys,999) using errcode='P0001';
    end if;
    v_from_table := coalesce(v_entry.table_number, nullif(v_entry.metadata #>> '{seat_at_bust,table}','')::integer);
    v_from_seat  := coalesce(v_entry.seat_number,  nullif(v_entry.metadata #>> '{seat_at_bust,seat}','')::integer);

    update public.commander_tournament_entries e
       set current_chips = p_chips,
           rebuy_count   = coalesce(e.rebuy_count,0) + 1,
           status        = 'active',
           table_number  = null,
           seat_number   = null,
           finish_position = null,
           eliminated_at = null,
           eliminated_by = null,
           metadata      = (coalesce(e.metadata,'{}'::jsonb)
                             - array['verified_at','verified_by','verified_by_staff_id','verified_method',
                                     'absent_marked_at','absent_marked_by','blinded_off','incoming_move',
                                     'seat_at_bust','chips_at_bust'])
                           || jsonb_build_object('last_rebuy_at', now(), 'last_rebuy_level', p_level,
                                'last_rebuy_key', p_idempotency_key,
                                -- 2026-12-24: all an undo needs to put them back where they were.
                                'rebuy_from', jsonb_build_object('table', v_from_table, 'seat', v_from_seat,
                                  'finish_position', v_entry.finish_position, 'status', v_entry.status,
                                  'chips', coalesce(v_entry.current_chips,0), 'stack', p_chips, 'eliminated_at', v_entry.eliminated_at,
                                  'metadata', (select coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb) from jsonb_each(coalesce(v_entry.metadata,'{}'::jsonb)) k
                                    where k.key in ('verified_at','verified_by','verified_by_staff_id','verified_method','seat_at_bust','chips_at_bust'))))
     where e.id = p_entry_id;

    -- Anyone already waiting is ahead of a rebuy, as they are of a new buy-in.
    if not exists (select 1 from public.commander_tournament_entries w
                    where w.tournament_id = p_tournament_id and w.status = 'alternate') then
      v_seated := exists (select 1 from public.commander_claim_open_seat(p_entry_id, p_tournament_id, 'active', v_from_table));
    end if;
    if v_seated then
      update public.commander_tournament_entries set status = 'seated' where id = p_entry_id;
    elsif exists (select 1 from public.commander_tables ct
                   where ct.tournament_id = p_tournament_id and ct.venue_id = p_venue_id
                     and ct.status is distinct from 'maintenance') then
      -- Paid, with no chair open: next on the Director's alternates list.
      update public.commander_tournament_entries set status = 'alternate', registered_at = now() where id = p_entry_id;
    end if;
    select * into v_entry from public.commander_tournament_entries where id = p_entry_id;
    return jsonb_build_object('replayed', false, 'entry', to_jsonb(v_entry), 'transaction', to_jsonb(v_txn));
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

CREATE OR REPLACE FUNCTION public.commander_txn_tournament_addon(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_payment_method text DEFAULT 'cash'::text)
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
  if p_payment_method is null or p_payment_method not in ('cash','chips') then
    raise exception 'commander_txn_tournament_addon: p_payment_method must be cash or chips (got %)', p_payment_method using errcode='22023';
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
        (p_venue_id, p_tournament_id, coalesce(p_player_name,'Unknown'), 'buy_in', p_amount, p_payment_method, p_processed_by,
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
         metadata      = coalesce(e.metadata,'{}'::jsonb) || jsonb_build_object('addon_at', now(),
                         -- 2026-12-24: which table took it, for the cash and the undo.
                         'addon_chips', p_chips, 'addon_table', e.table_number, 'addon_seat', e.seat_number)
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

CREATE OR REPLACE FUNCTION public.commander_void_tournament_charge(p_venue integer, p_tx uuid, p_actor uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tx public.commander_cash_transactions;
  v_e public.commander_tournament_entries;
  v_tournament uuid;
  v_kind text;
  v_entry_id uuid;
  v_from jsonb;
  v_place integer;
  v_live integer;
  v_out timestamptz;
  v_ceiling integer;
  v_row record;
  v_moves jsonb := '[]'::jsonb;
  v_move jsonb;
  v_free boolean;
  v_undone boolean := false;
BEGIN
  SELECT tournament_id INTO v_tournament FROM public.commander_cash_transactions WHERE id = p_tx AND venue_id = p_venue;
  IF v_tournament IS NULL THEN
    RAISE EXCEPTION 'Transaction Not Found' USING errcode = 'P0002';
  END IF;
  -- The lock every seat claim, bust and rebuy takes, before the rows.
  PERFORM 1 FROM public.commander_tournaments WHERE id = v_tournament FOR UPDATE;
  SELECT * INTO v_tx FROM public.commander_cash_transactions WHERE id = p_tx FOR UPDATE;
  IF v_tx.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Transaction Already Voided' USING errcode = 'P0409';
  END IF;
  v_kind := CASE WHEN v_tx.notes ~* '(^|\] )Tournament Rebuy:' THEN 'rebuy' WHEN v_tx.notes ~* '(^|\] )Tournament Add-on:' THEN 'addon' END;
  v_entry_id := substring(v_tx.notes from '\(ID: ([0-9a-f]{8}-[0-9a-f-]{27})\)\s*$')::uuid;
  IF v_kind IS NULL OR v_entry_id IS NULL THEN
    RAISE EXCEPTION 'This Transaction Is Not A Tournament Rebuy Or Add-On' USING errcode = '22023';
  END IF;
  SELECT * INTO v_e FROM public.commander_tournament_entries WHERE id = v_entry_id AND tournament_id = v_tournament FOR UPDATE;

  IF v_e.id IS NOT NULL AND v_kind = 'addon' AND coalesce(v_e.addon_taken, false) THEN
    UPDATE public.commander_tournament_entries e
       SET addon_taken = false,
           current_chips = CASE WHEN e.status IN ('registered','seated','active','bagged')
             THEN greatest(coalesce(e.current_chips,0) - coalesce((e.metadata->>'addon_chips')::integer, 0), 0) ELSE e.current_chips END,
           metadata = coalesce(e.metadata,'{}'::jsonb) - array['addon_at','addon_chips','addon_table','addon_seat']
     WHERE e.id = v_entry_id;
    -- A receipt still waiting for the room printer is for a sale that is gone.
    UPDATE public.commander_print_jobs SET status = 'voided', error = 'The Add-On Was Voided'
     WHERE venue_id = p_venue AND job_type = 'addon' AND status = 'queued' AND payload->>'transaction_id' = p_tx::text;
    v_undone := true;
  ELSIF v_e.id IS NOT NULL AND v_kind = 'rebuy' THEN
    v_from := v_e.metadata->'rebuy_from';
    IF v_e.metadata->>'last_rebuy_key' IS NOT DISTINCT FROM v_tx.idempotency_key AND v_tx.idempotency_key IS NOT NULL
       AND v_from ? 'status' AND v_e.status IN ('registered','seated','active','alternate') THEN
      IF v_from->>'status' = 'eliminated' AND coalesce(v_e.addon_taken,false)
         AND (v_e.metadata->>'addon_at')::timestamptz >= (v_e.metadata->>'last_rebuy_at')::timestamptz THEN
        RAISE EXCEPTION 'Void The Add-On First. It Was Taken After This Rebuy' USING errcode = 'P0001';
      END IF;
      IF v_from->>'status' = 'eliminated' THEN
        v_out := (v_from->>'eliminated_at')::timestamptz;
        -- Out again, their chair free, before anybody's place is worked out.
        UPDATE public.commander_tournament_entries e
           SET status = 'active', current_chips = 0, table_number = NULL, seat_number = NULL,
               metadata = (coalesce(e.metadata,'{}'::jsonb) - array['rebuy_from','last_rebuy_at','last_rebuy_level','last_rebuy_key',
                 'verified_at','verified_by','verified_by_staff_id','verified_method','incoming_move']) || coalesce(v_from->'metadata','{}'::jsonb)
         WHERE e.id = v_entry_id;
        SELECT count(*) INTO v_live FROM public.commander_tournament_entries e
         WHERE e.tournament_id = v_tournament AND e.status IN ('registered','seated','active','bagged') AND e.id <> v_entry_id;
        -- Everyone out since then finished above them, so their place is the one below
        -- those; whoever took a place too low while they were back moves up.
        SELECT v_live + count(*) + 1 INTO v_place FROM public.commander_tournament_entries e
         WHERE e.tournament_id = v_tournament AND e.id <> v_entry_id AND e.finish_position IS NOT NULL AND e.status = 'eliminated' AND e.eliminated_at > v_out;
        v_ceiling := v_place;
        v_free := v_out IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.commander_tournament_entries e
          WHERE e.tournament_id = v_tournament AND e.id <> v_entry_id AND e.finish_position = v_place AND NOT coalesce(e.eliminated_at > v_out, false));
        FOR v_row IN SELECT e.id, e.finish_position AS place, (coalesce(e.payout_amount,0) > 0 OR coalesce(e.payout_status,'') = 'paid') AS fixed
          FROM public.commander_tournament_entries e
         WHERE e.tournament_id = v_tournament AND e.id <> v_entry_id AND e.finish_position IS NOT NULL AND e.status = 'eliminated' AND e.eliminated_at > v_out
         ORDER BY e.finish_position DESC LOOP
          v_ceiling := least(v_row.place, v_ceiling - 1);
          IF v_ceiling <> v_row.place THEN
            v_free := v_free AND NOT v_row.fixed;
            v_moves := jsonb_build_array(jsonb_build_array(v_row.id, v_ceiling)) || v_moves;
          END IF;
        END LOOP;
        IF v_free THEN
          -- Best place first: each one moves into a place already free.
          FOR v_move IN SELECT value FROM jsonb_array_elements(v_moves) WITH ORDINALITY ORDER BY ordinality LOOP
            UPDATE public.commander_tournament_entries SET finish_position = (v_move->>1)::integer WHERE id = (v_move->>0)::uuid;
          END LOOP;
          UPDATE public.commander_tournament_entries SET status = 'eliminated', finish_position = v_place, eliminated_at = v_out
           WHERE id = v_entry_id;
        ELSE
          PERFORM public.commander_claim_finish_position(v_entry_id, v_tournament, NULL);
        END IF;
      ELSE
        -- Still in play before the rebuy: their stack and, when nobody took it, their chair.
        v_free := (v_from->>'table') IS NOT NULL AND (v_from->>'seat') IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM public.commander_tournament_entries e WHERE e.tournament_id = v_tournament AND e.id <> v_entry_id
             AND e.status IN ('registered','seated','active') AND e.table_number = (v_from->>'table')::integer AND e.seat_number = (v_from->>'seat')::integer);
        UPDATE public.commander_tournament_entries e
           SET current_chips = greatest(coalesce(e.current_chips,0) - coalesce((v_from->>'stack')::integer,0) + coalesce((v_from->>'chips')::integer,0), 0),
               status = CASE WHEN v_free OR (v_from->>'table') IS NULL THEN v_from->>'status' ELSE e.status END,
               table_number = CASE WHEN v_free THEN (v_from->>'table')::integer WHEN (v_from->>'table') IS NULL THEN NULL ELSE e.table_number END,
               seat_number = CASE WHEN v_free THEN (v_from->>'seat')::integer WHEN (v_from->>'table') IS NULL THEN NULL ELSE e.seat_number END,
               metadata = (coalesce(e.metadata,'{}'::jsonb) - array['rebuy_from','last_rebuy_at','last_rebuy_level','last_rebuy_key'])
                 || CASE WHEN v_free THEN coalesce(v_from->'metadata','{}'::jsonb) ELSE '{}'::jsonb END
         WHERE e.id = v_entry_id;
      END IF;
      v_undone := true;
    END IF;
    -- An older rebuy, or one already played out: the count is corrected, the stack is not touched.
    UPDATE public.commander_tournament_entries SET rebuy_count = greatest(coalesce(rebuy_count,0) - 1, 0) WHERE id = v_entry_id;
  END IF;

  UPDATE public.commander_cash_transactions SET voided_at = now(), voided_by = p_actor, void_reason = p_reason
   WHERE id = p_tx RETURNING * INTO v_tx;
  SELECT * INTO v_e FROM public.commander_tournament_entries WHERE id = v_entry_id;
  RETURN jsonb_build_object('transaction', to_jsonb(v_tx), 'entry', to_jsonb(v_e), 'kind', v_kind, 'undone', v_undone);
END;
$function$;

CREATE OR REPLACE FUNCTION public.commander_receive_table_cash(p_venue integer, p_transactions uuid[], p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_drawer uuid := public.commander_open_drawer_of(p_venue, p_actor);
  v_count integer;
  v_total numeric;
BEGIN
  IF p_actor IS NULL OR coalesce(array_length(p_transactions, 1), 0) = 0 THEN
    RAISE EXCEPTION 'A cashier and at least one add-on are required' USING errcode = '22023';
  END IF;
  -- Received once, whoever presses first; a voided or foreign row never.
  WITH mine AS (
    SELECT t.id, t.amount FROM public.commander_cash_transactions t
     WHERE t.id = ANY(p_transactions) AND t.venue_id = p_venue AND t.voided_at IS NULL
       AND t.payment_method = 'cash' AND t.notes ~* '(^|\] )Tournament Add-on:'
     FOR UPDATE
  ), got AS (
    INSERT INTO public.commander_table_cash_received (transaction_id, venue_id, received_by)
    SELECT id, p_venue, p_actor FROM mine ON CONFLICT (transaction_id) DO NOTHING RETURNING transaction_id
  ), moved AS (
    -- It is in this cashier's drawer now, when they have one open.
    UPDATE public.commander_cash_transactions t SET drawer_id = v_drawer
      FROM got WHERE t.id = got.transaction_id AND t.drawer_id IS NULL AND v_drawer IS NOT NULL RETURNING t.id
  )
  SELECT count(*), coalesce(sum(m.amount), 0) INTO v_count, v_total FROM got JOIN mine m ON m.id = got.transaction_id;
  RETURN jsonb_build_object('received', v_count, 'total', v_total, 'drawer_id', v_drawer);
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.commander_void_tournament_charge(integer, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_void_tournament_charge(integer, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.commander_receive_table_cash(integer, uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_receive_table_cash(integer, uuid[], uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
