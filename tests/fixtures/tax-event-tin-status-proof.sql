-- Fixture and assertions for scripts/ci/test-tax-event-tin-status.sh (2026-12-11).
\set ON_ERROR_STOP 1
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; end $$;

select pg_temp.check((select count(*) = 1 from public.commander_tax_events where tin_status is null), 'the existing event is untouched and unrecorded');
update public.commander_tax_events set tin_status = 'refused', tin_status_at = now() where id = '30000000-0000-0000-0000-000000000001';
select pg_temp.check((select tin_status = 'refused' from public.commander_tax_events), 'refused is accepted');
do $$ begin
  update public.commander_tax_events set tin_status = 'maybe';
  raise exception 'FAILED: an unknown status was stored';
exception when check_violation then null; end $$;
select pg_temp.check(not has_table_privilege('anon', 'public.commander_tax_events', 'select'), 'anon has no select grant');
select pg_temp.check(not has_table_privilege('authenticated', 'public.commander_tax_events', 'select'), 'authenticated has no select grant');
select pg_temp.check(has_table_privilege('service_role', 'public.commander_tax_events', 'update'), 'service role still writes');
