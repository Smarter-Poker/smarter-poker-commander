-- @live-proof: to_regprocedure('public.commander_member_cashier_history(bigint,uuid,integer)') IS NOT NULL AND has_function_privilege('service_role','public.commander_member_cashier_history(bigint,uuid,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_cashier_history(bigint,uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_cashier_history(bigint,uuid,integer)','EXECUTE')
-- Membership and prepaid settlement links are private. Let the guarded staff
-- API read only the receipt fields required for a single member at one venue.
create function public.commander_member_cashier_history(p_venue bigint, p_member uuid, p_limit integer)
returns table(id uuid, type text, amount numeric, notes text, created_at timestamptz, voided_at timestamptz, payment_method text)
language sql stable security definer set search_path = pg_catalog, public as $$
  with card_sales as (
    select sale.id, sale.prepaid_void_receipt_id
    from public.commander_card_time_receipts r
    join public.commander_cash_transactions sale
      on sale.venue_id = r.venue_id and r.id in (sale.prepaid_receipt_id, sale.prepaid_void_receipt_id)
    where r.venue_id = p_venue and r.member_id = p_member
  ), linked_ids as (
    select t.id from public.commander_cash_transactions t
    join public.commander_table_sessions s on s.id = t.session_id and s.venue_id = t.venue_id
    where s.venue_id = p_venue and s.member_id = p_member
    union all
    select l.transaction_id from public.commander_cashier_memberships l where l.member_id = p_member
    union all
    select l.void_transaction_id from public.commander_cashier_memberships l where l.member_id = p_member
    union all
    select sale.id from card_sales sale
    union all
    select v.id from card_sales sale
    join public.commander_cash_transactions v on v.venue_id = p_venue and v.type = 'void'
      and v.idempotency_key = 'cashier:' || p_venue || ':void_audit_' || sale.id
    where sale.prepaid_void_receipt_id is not null
  )
  select t.id, t.type::text, t.amount::numeric, t.notes, t.created_at, t.voided_at, t.payment_method::text
  from public.commander_cash_transactions t
  where t.venue_id = p_venue and t.id in (select l.id from linked_ids l)
    and exists (select from public.commander_members m where m.id = p_member and m.venue_id = p_venue)
  order by t.created_at desc nulls last, t.id
  limit greatest(1, least(coalesce(p_limit, 50), 500))
$$;
revoke all on function public.commander_member_cashier_history(bigint,uuid,integer) from public, anon, authenticated;
grant execute on function public.commander_member_cashier_history(bigint,uuid,integer) to service_role;
