-- Assertions for scripts/ci/test-audit-chain-and-export-purge.sh, run after
-- both migrations are installed on the fixture schema.
\set ON_ERROR_STOP 1

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;

-- Backfill: every row chained, per venue, in written order, ids as tie-break.
select pg_temp.check((select count(*) = 0 from commander_audit_logs where chain_seq is null), 'every existing row is chained');
select pg_temp.check((select array_agg(chain_seq order by chain_seq) = '{1,2,3}' from commander_audit_logs where venue_id = 7), 'venue 7 chain is 1..3');
select pg_temp.check((select chain_seq = 1 and prev_hash = 'GENESIS' from commander_audit_logs where id = '10000000-0000-0000-0000-000000000001'), 'first row starts at GENESIS');
select pg_temp.check((select b.prev_hash = a.entry_hash from commander_audit_logs a, commander_audit_logs b
  where a.id = '10000000-0000-0000-0000-000000000001' and b.id = '10000000-0000-0000-0000-000000000002'), 'second row links to the first');
select pg_temp.check((select chain_seq = 1 from commander_audit_logs where venue_id is null), 'rows with no venue form their own chain');
select pg_temp.check((select bool_and(valid) from (select (commander_verify_audit_chain(v)).valid from unnest(array[7, 9, null]) v) x), 'all backfilled chains verify');

-- The backfill wrote only the chain columns and left the guard on.
select pg_temp.check((select actor_name = 'Dana Floor' and changes = '{"amount": 250}' from commander_audit_logs where id = '10000000-0000-0000-0000-000000000001'), 'recorded fields unchanged');
select pg_temp.check((select tgenabled = 'O' from pg_trigger where tgname = 'zz_ca_audit_append_only'), 'append-only guard re-enabled');
do $$ begin
  update commander_audit_logs set action = 'x' where id = '10000000-0000-0000-0000-000000000003';
  raise exception 'FAILED: an update got past the append-only guard';
exception when sqlstate 'P0403' then null; end $$;

-- New rows chain on insert, after the actor is filled in, whatever they claim.
insert into commander_audit_logs (id, venue_id, staff_id, action, changes, chain_seq, prev_hash, entry_hash)
values ('10000000-0000-0000-0000-000000000006', 7, '00000000-0000-0000-0000-0000000000a1', 'cash_in', '{"amount": 100}', 99, 'forged', 'forged');
select pg_temp.check((select chain_seq = 4 and prev_hash <> 'forged' and actor_name = 'Dana Floor'
  from commander_audit_logs where id = '10000000-0000-0000-0000-000000000006'), 'insert takes the next link and ignores supplied chain values');
select pg_temp.check((select prev_hash = (select entry_hash from commander_audit_logs where venue_id = 7 and chain_seq = 3)
  from commander_audit_logs where id = '10000000-0000-0000-0000-000000000006'), 'new row links to the head');
select pg_temp.check((select valid and checked = 4 and head_seq = 4 from commander_verify_audit_chain(7)), 'venue 7 verifies with 4 links');

-- The hash does not depend on the session time zone.
set timezone = 'America/Chicago';
select pg_temp.check((select valid from commander_verify_audit_chain(7)), 'verifies in another session time zone');
reset timezone;

-- A change that gets past the guard (a recorded erasure) is named.
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"amount": 4000}' where id = '10000000-0000-0000-0000-000000000002';
reset app.audit_erasure;
select pg_temp.check((select not valid and broken_seq = 2 and broken_id = '10000000-0000-0000-0000-000000000002'
  and reason = 'A Row Was Changed After It Was Written' from commander_verify_audit_chain(7)), 'an altered row is named');
select pg_temp.check((select valid from commander_verify_audit_chain(9)), 'another venue is unaffected');

-- A removed link is named.
set app.audit_erasure = 'ci-proof';
delete from commander_audit_logs where venue_id = 9;
insert into commander_audit_logs (venue_id, action) values (9, 'a'), (9, 'b'), (9, 'c');
delete from commander_audit_logs where venue_id = 9 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'A Link Is Missing' and broken_seq = 2 from commander_verify_audit_chain(9)), 'a missing link is named');

-- Grants: only the service role verifies or hashes.
select pg_temp.check(has_function_privilege('service_role', 'commander_verify_audit_chain(integer)', 'execute')
  and not has_function_privilege('authenticated', 'commander_verify_audit_chain(integer)', 'execute')
  and not has_function_privilege('anon', 'commander_verify_audit_chain(integer)', 'execute'), 'verify is service-role only');

-- Export purge.
select pg_temp.check((select expires_at is not null from commander_export_jobs where id = '20000000-0000-0000-0000-000000000003'), 'a job without an expiry got one');
select pg_temp.check((select commander_purge_expired_exports() = 2), 'two expired files purged');
select pg_temp.check((select file_url is null and row_count is not distinct from row_count from commander_export_jobs where id = '20000000-0000-0000-0000-000000000001'), 'expired payload cleared, row kept');
select pg_temp.check((select file_url = 'bGVkZ2Vy' from commander_export_jobs where id = '20000000-0000-0000-0000-000000000002'), 'unexpired file kept');
select pg_temp.check((select commander_purge_expired_exports() = 0), 'purge is idempotent');
select pg_temp.check((select count(*) = 1 and min(schedule) = '23 * * * *' from cron.job where jobname = 'commander-purge-expired-exports'), 'purge is scheduled hourly once');
select pg_temp.check(not has_function_privilege('authenticated', 'commander_purge_expired_exports()', 'execute'), 'purge is not callable by staff sessions');
