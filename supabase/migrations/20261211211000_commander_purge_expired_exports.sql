-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname='commander-purge-expired-exports' AND active) AND has_function_privilege('service_role','public.commander_purge_expired_exports()','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_purge_expired_exports()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_purge_expired_exports()','EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.commander_export_jobs WHERE expires_at IS NULL)
--
-- Expired export files are removed (2026-12-11).
--
-- The Exports page tells staff a finished file is "Kept For 7 Days", and the
-- download route has answered 410 for an expired job since it was written,
-- but the file itself (a base64 payload in commander_export_jobs.file_url,
-- player names and cash figures included) stayed in the database for good.
--
-- Every hour the payload of a job past its expiry is cleared. The job row is
-- kept, so Recent Exports still lists it as Expired with Export Again, and
-- row_count, file_size and the dates remain as the record of what was made.
-- A job written without an expiry gets the 7 days every new job gets.
BEGIN;
set local lock_timeout = '2s';

update public.commander_export_jobs
   set expires_at = coalesce(completed_at, created_at, now()) + interval '7 days'
 where expires_at is null;

create or replace function public.commander_purge_expired_exports()
returns integer language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_count integer;
begin
  update public.commander_export_jobs
     set file_url = null
   where file_url is not null
     and expires_at is not null
     and expires_at < now();
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke all on function public.commander_purge_expired_exports() from public, anon, authenticated;
grant execute on function public.commander_purge_expired_exports() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'commander-purge-expired-exports';
select cron.schedule('commander-purge-expired-exports', '23 * * * *', $cron$select public.commander_purge_expired_exports()$cron$);

COMMIT;
