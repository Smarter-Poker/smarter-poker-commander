-- Assertions for scripts/ci/test-audit-chain-and-export-purge.sh, run after
-- both migrations are installed on the fixture schema.
\set ON_ERROR_STOP 1

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;

-- History is untouched: no existing row was updated, and none got a link.
select pg_temp.check((select count(*) = 5 from commander_audit_logs where chain_seq is null), 'the five historical rows stay unchained');
select pg_temp.check((select count(*) = 0 from ca_audit_erasure_log), 'the migration recorded no erasure: it changed no audit row');
select pg_temp.check((select actor_name = 'Dana Floor' and changes = '{"amount": 250}' from commander_audit_logs where id = '10000000-0000-0000-0000-000000000001'), 'recorded fields unchanged');
select pg_temp.check((select tgenabled = 'O' from pg_trigger where tgname = 'zz_ca_audit_append_only'), 'append-only guard enabled');
do $$ begin
  update commander_audit_logs set action = 'x' where id = '10000000-0000-0000-0000-000000000003';
  raise exception 'FAILED: an update got past the append-only guard';
exception when sqlstate 'P0403' then null; end $$;

-- One genesis row per venue with history, link 1, sealing that history.
select pg_temp.check((select count(*) = 3 from commander_audit_logs where action = 'audit_chain_genesis'), 'three genesis rows (venues 7, 9 and no venue)');
select pg_temp.check((select chain_seq = 1 and prev_hash = 'GENESIS' and (metadata->>'historical_rows')::int = 3
  from commander_audit_logs where action = 'audit_chain_genesis' and venue_id = 7), 'venue 7 genesis seals its three rows');
select pg_temp.check((select (metadata->>'historical_rows')::int = 1 from commander_audit_logs where action = 'audit_chain_genesis' and venue_id is null), 'rows with no venue have their own seal');
select pg_temp.check((select bool_and(valid and historical_sealed) from (select (commander_verify_audit_chain(v)).* from unnest(array[7, 9, null]) v) x), 'every sealed chain verifies');

-- New rows chain on insert, after the actor is filled in, whatever they claim.
insert into commander_audit_logs (id, venue_id, staff_id, action, changes, chain_seq, prev_hash, entry_hash)
values ('10000000-0000-0000-0000-000000000006', 7, '00000000-0000-0000-0000-0000000000a1', 'cash_in', '{"amount": 100}', 99, 'forged', 'forged');
select pg_temp.check((select chain_seq = 2 and prev_hash <> 'forged' and actor_name = 'Dana Floor'
  from commander_audit_logs where id = '10000000-0000-0000-0000-000000000006'), 'insert takes the next link and ignores supplied chain values');
select pg_temp.check((select prev_hash = (select entry_hash from commander_audit_logs where venue_id = 7 and chain_seq = 1)
  from commander_audit_logs where id = '10000000-0000-0000-0000-000000000006'), 'new row links to the genesis row');
select pg_temp.check((select valid and checked = 2 and head_seq = 2 and historical_rows = 3 from commander_verify_audit_chain(7)), 'venue 7 verifies: 3 sealed, 2 links');
-- A brand-new venue starts its chain with no genesis row.
insert into commander_audit_logs (venue_id, action) values (11, 'first');
select pg_temp.check((select valid and checked = 1 and historical_rows = 0 and not historical_sealed from commander_verify_audit_chain(11)), 'a new venue chain needs no seal');

-- The hash does not depend on the session time zone.
set timezone = 'America/Chicago';
select pg_temp.check((select valid from commander_verify_audit_chain(7)), 'verifies in another session time zone');
reset timezone;

-- Removing a staff record (FK SET NULL, a cascade the guard allows) is not tampering.
delete from commander_staff where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.check((select staff_id is null from commander_audit_logs where id = '10000000-0000-0000-0000-000000000006'), 'staff link cleared by the foreign key');
select pg_temp.check((select valid from commander_verify_audit_chain(7)), 'clearing a staff link does not break the chain or the seal');

-- A change to a chained row that gets past the guard (a recorded erasure) is named.
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"amount": 4000}' where id = '10000000-0000-0000-0000-000000000006';
reset app.audit_erasure;
select pg_temp.check((select not valid and broken_seq = 2 and broken_id = '10000000-0000-0000-0000-000000000006'
  and reason = 'A Row Was Changed After It Was Written' from commander_verify_audit_chain(7)), 'an altered chained row is named');

-- A change to sealed history is named.
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"room_open": true}' where id = '10000000-0000-0000-0000-000000000004';
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'History Before The Chain Was Changed' from commander_verify_audit_chain(9)), 'altered history is named');

-- A removed link is named.
insert into commander_audit_logs (venue_id, action) values (11, 'second'), (11, 'third');
set app.audit_erasure = 'ci-proof';
delete from commander_audit_logs where venue_id = 11 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'A Link Is Missing' and broken_seq = 2 from commander_verify_audit_chain(11)), 'a missing link is named');

-- A row slipped in with the chain trigger off is named.
alter table commander_audit_logs disable trigger commander_audit_logs_zchain;
insert into commander_audit_logs (venue_id, action) values (12, 'off the books');
alter table commander_audit_logs enable trigger commander_audit_logs_zchain;
select pg_temp.check((select not valid and reason = 'Rows Were Written Outside The Chain' from commander_verify_audit_chain(12)), 'an unchained row with no seal is named');

-- Grants: only the service role verifies, hashes or seals.
select pg_temp.check(has_function_privilege('service_role', 'commander_verify_audit_chain(integer)', 'execute')
  and not has_function_privilege('authenticated', 'commander_verify_audit_chain(integer)', 'execute')
  and not has_function_privilege('anon', 'commander_verify_audit_chain(integer)', 'execute')
  and not has_function_privilege('authenticated', 'commander_audit_history_seal(integer)', 'execute'), 'verify and seal are service-role only');

-- Export purge.
select pg_temp.check((select expires_at is not null from commander_export_jobs where id = '20000000-0000-0000-0000-000000000003'), 'a job without an expiry got one');
select pg_temp.check((select commander_purge_expired_exports() = 2), 'two expired files purged');
select pg_temp.check((select file_url is null and export_type = 'players' from commander_export_jobs where id = '20000000-0000-0000-0000-000000000001'), 'expired payload cleared, row kept');
select pg_temp.check((select file_url = 'bGVkZ2Vy' from commander_export_jobs where id = '20000000-0000-0000-0000-000000000002'), 'unexpired file kept');
select pg_temp.check((select commander_purge_expired_exports() = 0), 'purge is idempotent');
select pg_temp.check((select count(*) = 1 and min(schedule) = '23 * * * *' from cron.job where jobname = 'commander-purge-expired-exports'), 'purge is scheduled hourly once');
select pg_temp.check(not has_function_privilege('authenticated', 'commander_purge_expired_exports()', 'execute'), 'purge is not callable by staff sessions');
