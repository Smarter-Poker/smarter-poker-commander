-- @live-proof: to_regprocedure('public.commander_release_rpc_ready(jsonb)') is not null and has_function_privilege('service_role',to_regprocedure('public.commander_release_rpc_ready(jsonb)'),'EXECUTE') and not has_function_privilege('authenticated',to_regprocedure('public.commander_release_rpc_ready(jsonb)'),'EXECUTE') and not has_function_privilege('anon',to_regprocedure('public.commander_release_rpc_ready(jsonb)'),'EXECUTE')
-- Read the catalog as the API caller. Never execute a business operation as a probe.
begin;
set local lock_timeout = '2s';
create function public.commander_release_rpc_ready(contracts jsonb)
returns boolean language sql stable security invoker set search_path = pg_catalog as $$
  with required as (
    select key as name, array(select jsonb_array_elements_text(value)) as params
    from jsonb_each(contracts)
  )
  select coalesce(bool_and(1 = (
    select count(*) from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname = r.name
      and p.prokind = 'f' and has_function_privilege(current_user, p.oid, 'EXECUTE')
      and coalesce(p.proargnames[1:p.pronargs], array[]::text[]) @> r.params
      and r.params @> coalesce(p.proargnames[1:p.pronargs-p.pronargdefaults], array[]::text[])
  )), false) from required r;
$$;
revoke all on function public.commander_release_rpc_ready(jsonb) from public, anon, authenticated;
grant execute on function public.commander_release_rpc_ready(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
