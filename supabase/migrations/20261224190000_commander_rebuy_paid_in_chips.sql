-- @live-proof: (SELECT count(*) = 2 AND bool_and(strpos(pg_get_functiondef(p.oid), 'p_amount, p_payment_method, p_processed_by') > 0 AND strpos(pg_get_functiondef(p.oid), 'commander_member_cash_tag') > 0 AND p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('commander_txn_tournament_rebuy','commander_txn_tournament_addon'))
-- A rebuy or add-on paid in chips is recorded as chips (2026-12-24).
--
-- Both functions wrote payment_method 'cash' whatever the player handed over, so
-- a rebuy paid in chips raised the drawer's expected cash and it came up short.
-- They now take p_payment_method, cash or chips, and refuse anything else. The
-- default is cash, so a caller that does not send it is answered as before.
-- A new argument is a new signature, so the old one is dropped in the same
-- transaction: two overloads would make the call ambiguous. Nothing else in the
-- bodies changed. No row is touched.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DROP FUNCTION IF EXISTS public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text);
DROP FUNCTION IF EXISTS public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text);

CREATE FUNCTION public.commander_txn_tournament_rebuy(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_max_rebuys integer, p_level integer DEFAULT 0, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_payment_method text DEFAULT 'cash'::text)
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
  if p_payment_method is null or p_payment_method not in ('cash','chips') then
    raise exception 'commander_txn_tournament_rebuy: p_payment_method must be cash or chips (got %)', p_payment_method using errcode='22023';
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

CREATE FUNCTION public.commander_txn_tournament_addon(p_entry_id uuid, p_tournament_id uuid, p_chips integer, p_venue_id integer DEFAULT NULL::integer, p_amount numeric DEFAULT 0, p_player_name text DEFAULT NULL::text, p_processed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_payment_method text DEFAULT 'cash'::text)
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

REVOKE ALL ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_rebuy(uuid, uuid, integer, integer, integer, integer, numeric, text, uuid, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_tournament_addon(uuid, uuid, integer, integer, numeric, text, uuid, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
