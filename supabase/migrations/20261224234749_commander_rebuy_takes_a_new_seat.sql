-- @live-proof: (SELECT count(*) = 3 AND bool_and(p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) AND bool_or(p.proname = 'commander_txn_tournament_rebuy' AND 'p_reseat' = ANY(p.proargnames)) AND bool_or(p.proname = 'commander_claim_open_seat' AND 'p_avoid_table' = ANY(p.proargnames)) AND bool_or(p.proname = 'commander_claim_finish_position' AND strpos(p.prosrc, 'v_moves') > 0) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('commander_txn_tournament_rebuy','commander_claim_open_seat','commander_claim_finish_position'))
-- A rebuy puts the player back in the event, in another chair (2026-12-24).
--
-- commander_txn_tournament_rebuy only added chips to a player still in their
-- seat and refused anybody who had busted. With p_reseat it takes the money, gives
-- the finishing place back, claims an open chair (another table first) and clears
-- the dealer check, all in one transaction. Without it, it answers as before.
-- commander_claim_open_seat gains p_avoid_table: that table is used last.
-- commander_claim_finish_position moves places already given down when the field
-- has grown since. A new argument is a new signature, so those two are dropped and
-- made again in the same transaction. No row is touched.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DROP FUNCTION IF EXISTS public.commander_claim_open_seat(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text);

CREATE FUNCTION public.commander_claim_open_seat(p_entry_id uuid, p_tournament_id uuid, p_expected_status text DEFAULT NULL::text, p_avoid_table integer DEFAULT NULL::integer)
 RETURNS TABLE(table_number integer, seat_number integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_venue_id integer;
  v_starting_chips integer;
  v_seat record;
  v_current_status text;
BEGIN
  SELECT venue_id, starting_chips INTO v_venue_id, v_starting_chips
  FROM commander_tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  SELECT status INTO v_current_status
  FROM commander_tournament_entries
  WHERE id = p_entry_id AND tournament_id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF p_expected_status IS NOT NULL AND v_current_status IS DISTINCT FROM p_expected_status THEN
    RETURN;
  END IF;

  WITH pool AS (
    SELECT ct.table_number, COALESCE(ct.max_seats, 9) AS max_seats
    FROM commander_tables ct
    WHERE ct.venue_id = v_venue_id
      AND ct.tournament_id = p_tournament_id
      AND ct.status IS DISTINCT FROM 'maintenance'
    UNION
    SELECT e.table_number, 9
    FROM commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.status IN ('registered','seated','active')
      AND e.table_number IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM commander_tables ct2
        WHERE ct2.venue_id = v_venue_id AND ct2.tournament_id = p_tournament_id
      )
  ),
  occupancy AS (
    SELECT p.table_number, p.max_seats,
           (SELECT count(*) FROM commander_tournament_entries e
             WHERE e.tournament_id = p_tournament_id
               AND e.status IN ('registered','seated','active')
               AND e.seat_number IS NOT NULL
               AND e.table_number = p.table_number) AS seated_count
    FROM pool p
  ),
  candidates AS (
    SELECT o.table_number, s.seat_number, o.seated_count
    FROM occupancy o
    CROSS JOIN LATERAL generate_series(1, o.max_seats) AS s(seat_number)
    WHERE NOT EXISTS (
      SELECT 1 FROM commander_tournament_entries e
      WHERE e.tournament_id = p_tournament_id
        AND e.status IN ('registered','seated','active')
        AND e.table_number = o.table_number
        AND e.seat_number = s.seat_number
        AND e.id <> p_entry_id
    )
  )
  SELECT c.table_number, c.seat_number INTO v_seat
  FROM candidates c
  -- 2026-12-24: the table a player busted from comes last, never excluded.
  ORDER BY (c.table_number IS NOT DISTINCT FROM p_avoid_table) ASC, c.seated_count ASC, c.table_number ASC, c.seat_number ASC
  LIMIT 1;

  IF v_seat IS NULL THEN
    RETURN;
  END IF;

  UPDATE commander_tournament_entries e
  SET table_number = v_seat.table_number,
      seat_number  = v_seat.seat_number,
      status       = CASE WHEN e.status = 'active' THEN 'active' ELSE 'seated' END,
      current_chips = CASE
                        WHEN COALESCE(e.current_chips, 0) > 0 THEN e.current_chips
                        ELSE COALESCE(v_starting_chips, 0)
                      END
  WHERE e.id = p_entry_id AND e.tournament_id = p_tournament_id;

  table_number := v_seat.table_number;
  seat_number  := v_seat.seat_number;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.commander_claim_finish_position(p_entry_id uuid, p_tournament_id uuid, p_eliminated_by uuid DEFAULT NULL::uuid)
 RETURNS TABLE(finish_position integer, remaining_after integer, entry jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_remaining integer;
  v_pos integer;
  v_moves jsonb;
  v_move jsonb;
  v_row commander_tournament_entries%ROWTYPE;
BEGIN
  PERFORM 1 FROM commander_tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;
  UPDATE commander_tournament_entries old
     SET metadata = COALESCE(old.metadata, '{}'::jsonb)
                    || jsonb_build_object('released_finish_position', old.finish_position,
                                          'released_by', 'commander_claim_finish_position'),
         finish_position = NULL
   WHERE old.tournament_id = p_tournament_id
     AND old.status = 'eliminated'
     AND old.finish_position IS NOT NULL
     AND COALESCE(old.payout_amount, 0) <= 0
     AND EXISTS (
       SELECT 1 FROM commander_tournament_entries re
        WHERE re.tournament_id = p_tournament_id
          AND re.id <> old.id
          AND re.status <> 'cancelled'
          AND (re.reentry_of = old.id OR re.metadata->>'reentry_of' = old.id::text)
     );
  SELECT count(*) INTO v_remaining
  FROM commander_tournament_entries e
  WHERE e.tournament_id = p_tournament_id
    AND e.status IN ('registered', 'seated', 'active', 'bagged');
  IF v_remaining IS NULL OR v_remaining < 1 THEN
    v_remaining := 1;
  END IF;
  -- 2026-12-24: a rebuy, a re-entry or a late buy-in after somebody busted makes
  -- the field bigger than when their place was given. Everyone already out
  -- finished below everyone still in, so a place at or above the number still in
  -- moves down past it, in the same order. Walking up to a free place instead gave
  -- later busts places too good, and the runner-up 1st. When that would move a
  -- place with a prize recorded nothing moves, and the walk below decides.
  WITH RECURSIVE held AS (
    SELECT e.id, e.finish_position AS place, row_number() OVER (ORDER BY e.finish_position) AS n,
           (COALESCE(e.payout_amount, 0) > 0 OR e.payout_status = 'paid' OR e.status <> 'eliminated') AS fixed
    FROM commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id AND e.finish_position IS NOT NULL AND e.id <> p_entry_id
  ), moved AS (
    SELECT h.id, h.place, h.n, h.fixed, GREATEST(h.place, v_remaining + 1) AS new_place FROM held h WHERE h.n = 1
    UNION ALL
    SELECT h.id, h.place, h.n, h.fixed, GREATEST(h.place, m.new_place + 1) FROM held h JOIN moved m ON h.n = m.n + 1
  )
  SELECT CASE WHEN bool_or(m.fixed AND m.new_place <> m.place) THEN NULL
              ELSE jsonb_agg(jsonb_build_array(m.id, m.new_place) ORDER BY m.new_place DESC) FILTER (WHERE m.new_place <> m.place) END
    INTO v_moves FROM moved m;
  -- Lowest place first: each one moves into a place already free.
  FOR v_move IN SELECT value FROM jsonb_array_elements(COALESCE(v_moves, '[]'::jsonb)) WITH ORDINALITY ORDER BY ordinality LOOP
    UPDATE commander_tournament_entries e SET finish_position = (v_move->>1)::integer
     WHERE e.id = (v_move->>0)::uuid AND e.tournament_id = p_tournament_id;
  END LOOP;
  v_pos := v_remaining;
  WHILE v_pos > 1 AND EXISTS (
    SELECT 1 FROM commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.finish_position = v_pos
      AND e.id <> p_entry_id
      AND e.status <> 'cancelled'
      AND NOT EXISTS (
        SELECT 1 FROM commander_tournament_entries re
         WHERE re.tournament_id = p_tournament_id
           AND re.id <> e.id
           AND re.status <> 'cancelled'
           AND (re.reentry_of = e.id OR re.metadata->>'reentry_of' = e.id::text)
      )
  ) LOOP
    v_pos := v_pos - 1;
  END LOOP;
  UPDATE commander_tournament_entries e
  SET status = 'eliminated',
      eliminated_at = now(),
      eliminated_by = COALESCE(p_eliminated_by, e.eliminated_by),
      finish_position = v_pos,
      table_number = NULL,
      seat_number = NULL
  WHERE e.id = p_entry_id
    AND e.tournament_id = p_tournament_id
    AND e.status IN ('registered', 'seated', 'active', 'bagged')
  RETURNING e.* INTO v_row;
  IF v_row.id IS NULL THEN
    RETURN;
  END IF;
  finish_position := v_pos;
  remaining_after := GREATEST(v_remaining - 1, 0);
  entry := to_jsonb(v_row);
  RETURN NEXT;
END;
$function$;

CREATE FUNCTION public.commander_txn_tournament_rebuy(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_max_rebuys integer, p_level integer DEFAULT 0, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_payment_method text DEFAULT 'cash'::text, p_reseat boolean DEFAULT false)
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
                                'rebuy_from', jsonb_build_object('table', v_from_table, 'seat', v_from_seat,
                                  'finish_position', v_entry.finish_position))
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

REVOKE ALL ON FUNCTION public.commander_claim_open_seat(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_open_seat(uuid, uuid, text, integer) TO service_role;
REVOKE ALL ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.commander_claim_finish_position(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_finish_position(uuid, uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
