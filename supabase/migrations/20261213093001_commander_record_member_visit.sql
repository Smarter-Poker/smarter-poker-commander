-- @live-proof: to_regprocedure('public.commander_record_member_visit(bigint,uuid,timestamptz,boolean)') IS NOT NULL AND has_function_privilege('service_role',to_regprocedure('public.commander_record_member_visit(bigint,uuid,timestamptz,boolean)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_record_member_visit(bigint,uuid,timestamptz,boolean)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_record_member_visit(bigint,uuid,timestamptz,boolean)'),'EXECUTE')
-- Increment against the locked row so simultaneous desk, kiosk and dealer visits
-- cannot overwrite one another. Keep the self-check-in polling window atomic too.
create or replace function public.commander_record_member_visit(
  p_venue_id bigint,
  p_member_id uuid,
  p_visited_at timestamptz,
  p_self_checkin boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $function$
declare
  prior timestamptz;
  visits integer;
  visited_at timestamptz;
begin
  if p_visited_at is null then
    raise exception 'Visit timestamp is required' using errcode = '22023';
  end if;
  select m.last_visit into prior
    from public.commander_members m
   where m.id = p_member_id and m.venue_id = p_venue_id
     for update;
  if not found then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;
  if p_self_checkin and prior >= p_visited_at - interval '6 hours' then
    return jsonb_build_object('recorded', false);
  end if;
  update public.commander_members m
     set total_visits = coalesce(m.total_visits, 0) + 1,
         last_visit = greatest(m.last_visit, p_visited_at),
         updated_at = greatest(m.updated_at, p_visited_at)
   where m.id = p_member_id and m.venue_id = p_venue_id
   returning m.total_visits, m.last_visit into visits, visited_at;
  return jsonb_build_object('recorded', true, 'total_visits', visits, 'last_visit', visited_at);
end;
$function$;

revoke all on function public.commander_record_member_visit(bigint,uuid,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.commander_record_member_visit(bigint,uuid,timestamptz,boolean) to service_role;
