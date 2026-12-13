-- Assertions for scripts/ci/test-audit-chain-ops.sh, run after the audit
-- chain, export purge and audit chain checkpoint migrations are installed on
-- audit-chain-schema.sql + audit-chain-ops-schema.sql.
\set ON_ERROR_STOP 1

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;

-- Grants: the new tables and functions belong to the service role alone.
select pg_temp.check(not has_table_privilege('anon', 'commander_audit_chain_checkpoints', 'select')
  and not has_table_privilege('authenticated', 'commander_audit_chain_checkpoints', 'select')
  and not has_table_privilege('authenticated', 'commander_audit_chain_anchors', 'select')
  and not has_table_privilege('authenticated', 'commander_audit_chain_anchors', 'insert')
  and has_table_privilege('service_role', 'commander_audit_chain_anchors', 'select')
  and not has_table_privilege('service_role', 'commander_audit_chain_anchors', 'insert'), 'checkpoints and anchors: service role reads, nobody else');
select pg_temp.check(has_function_privilege('service_role', 'commander_verify_audit_chain_since_checkpoint(integer)', 'execute')
  and not has_function_privilege('authenticated', 'commander_verify_audit_chain_since_checkpoint(integer)', 'execute')
  and not has_function_privilege('anon', 'commander_verify_audit_chain_since_checkpoint(integer)', 'execute')
  and has_function_privilege('service_role', 'commander_audit_chain_nightly()', 'execute')
  and not has_function_privilege('authenticated', 'commander_audit_chain_nightly()', 'execute')
  and not has_function_privilege('anon', 'commander_audit_chain_nightly()', 'execute')
  and not has_function_privilege('authenticated', 'commander_purge_expired_exports()', 'execute'), 'verify, nightly and purge are service-role only');
select pg_temp.check((select relrowsecurity from pg_class where oid = 'commander_audit_chain_anchors'::regclass)
  and (select relrowsecurity from pg_class where oid = 'commander_audit_chain_checkpoints'::regclass), 'row level security on');
set role authenticated;
do $$ begin
  perform * from commander_verify_audit_chain_since_checkpoint(7);
  raise exception 'FAILED: a staff session ran the checkpointed verify';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform * from commander_audit_chain_anchors;
  raise exception 'FAILED: a staff session read the anchors';
exception when insufficient_privilege then null; end $$;
reset role;

-- Checkpoint advance. Venue 7: genesis (link 1) plus two new rows.
insert into commander_audit_logs (venue_id, action) values (7, 'seat'), (7, 'unseat');
select pg_temp.check((select valid and from_seq = 1 and checked = 3 and head_seq = 3 and checkpoint_seq = 3 and checkpoint_recorded
  from commander_verify_audit_chain_since_checkpoint(7)), 'first run walks from link 1 and records a checkpoint at the head');
select pg_temp.check((select entry_hash = (select entry_hash from commander_audit_logs where venue_id = 7 and chain_seq = 3)
  from commander_audit_chain_checkpoints where venue_key = 7 and chain_seq = 3), 'the checkpoint holds the head row hash');
insert into commander_audit_logs (venue_id, action) values (7, 'cash_in'), (7, 'cash_out');
select pg_temp.check((select valid and from_seq = 4 and checked = 2 and head_seq = 5 and checkpoint_seq = 5 and checkpoint_recorded
  from commander_verify_audit_chain_since_checkpoint(7)), 'second run walks only the two new links and advances the checkpoint');
select pg_temp.check((select valid and checked = 0 and head_seq = 5 and checkpoint_seq = 5 and not checkpoint_recorded
  from commander_verify_audit_chain_since_checkpoint(7)), 'nothing new: nothing walked, no duplicate checkpoint');
select pg_temp.check((select count(*) = 2 from commander_audit_chain_checkpoints where venue_key = 7), 'two checkpoints for venue 7');
select pg_temp.check((select valid and head_seq = 5 from commander_verify_audit_chain(7)), 'the full walk agrees');
-- Venues with no venue (key 0) and a brand new venue work the same way.
select pg_temp.check((select valid and checkpoint_recorded from commander_verify_audit_chain_since_checkpoint(null)), 'rows with no venue verify under key 0');
select pg_temp.check((select count(*) = 1 from commander_audit_chain_checkpoints where venue_key = 0), 'key 0 checkpoint');

-- Checkpoints are append-only.
do $$ begin
  update commander_audit_chain_checkpoints set entry_hash = 'forged' where venue_key = 7;
  raise exception 'FAILED: a checkpoint was rewritten';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  delete from commander_audit_chain_checkpoints where venue_key = 7;
  raise exception 'FAILED: a checkpoint was deleted';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  truncate commander_audit_chain_checkpoints;
  raise exception 'FAILED: checkpoints were truncated';
exception when sqlstate 'P0403' then null; end $$;

-- Venue 21: a checkpointed row changed (a recorded erasure got past the guard).
insert into commander_audit_logs (venue_id, action, changes) values (21, 'a', '{"n": 1}'), (21, 'b', '{"n": 2}');
select pg_temp.check((select valid and checkpoint_seq = 2 from commander_verify_audit_chain_since_checkpoint(21)), 'venue 21 checkpointed at link 2');
insert into commander_audit_logs (venue_id, action) values (21, 'c');
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"n": 200}' where venue_id = 21 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and broken_seq = 2 and reason = 'A Checkpointed Link Was Changed' and not checkpoint_recorded
  from commander_verify_audit_chain_since_checkpoint(21)), 'a tampered checkpointed row is detected and never walked from');
-- Its stored hash rewritten to match the change is caught too: the checkpoint remembers the original.
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set entry_hash = commander_audit_chain_hash(prev_hash, commander_audit_logs) where venue_id = 21 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and broken_seq = 2 and reason = 'A Checkpointed Link Was Changed'
  from commander_verify_audit_chain_since_checkpoint(21)), 'a rehashed checkpointed row no longer matches its checkpoint');
select pg_temp.check((select count(*) = 1 from commander_audit_chain_checkpoints where venue_key = 21), 'no checkpoint recorded on a broken chain');

-- Venue 22: the checkpointed head removed.
insert into commander_audit_logs (venue_id, action) values (22, 'a'), (22, 'b');
select pg_temp.check((select valid from commander_verify_audit_chain_since_checkpoint(22)), 'venue 22 checkpointed');
set app.audit_erasure = 'ci-proof';
delete from commander_audit_logs where venue_id = 22 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'A Checkpointed Link Is Missing' and broken_seq = 2
  from commander_verify_audit_chain_since_checkpoint(22)), 'a removed checkpointed row is named');

-- Venue 23: a row after the checkpoint changed.
insert into commander_audit_logs (venue_id, action) values (23, 'a');
select pg_temp.check((select valid from commander_verify_audit_chain_since_checkpoint(23)), 'venue 23 checkpointed');
insert into commander_audit_logs (venue_id, action, changes) values (23, 'b', '{"amount": 5}');
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"amount": 500}' where venue_id = 23 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'A Row Was Changed After It Was Written' and broken_seq = 2 and from_seq = 2
  from commander_verify_audit_chain_since_checkpoint(23)), 'a changed link after the checkpoint is named');

-- Venue 24: a row between two checkpoints changed. The checkpointed walk does
-- not re-read it; the full walk (Sundays, or on request) does.
insert into commander_audit_logs (venue_id, action) values (24, 'a');
select pg_temp.check((select valid from commander_verify_audit_chain_since_checkpoint(24)), 'venue 24 checkpoint 1');
insert into commander_audit_logs (venue_id, action, changes) values (24, 'b', '{"x": 1}'), (24, 'c', null);
select pg_temp.check((select valid and checkpoint_seq = 3 from commander_verify_audit_chain_since_checkpoint(24)), 'venue 24 checkpoint 3');
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"x": 9}' where venue_id = 24 and chain_seq = 2;
reset app.audit_erasure;
select pg_temp.check((select not valid and broken_seq = 2 from commander_verify_audit_chain(24)), 'the full walk names the change between checkpoints');

-- Sealed history is still checked by the checkpointed walk.
set app.audit_erasure = 'ci-proof';
update commander_audit_logs set changes = '{"room_open": true}' where id = '10000000-0000-0000-0000-000000000004';
reset app.audit_erasure;
select pg_temp.check((select not valid and reason = 'History Before The Chain Was Changed'
  from commander_verify_audit_chain_since_checkpoint(9)), 'altered sealed history is named by the checkpointed walk');

-- The nightly check: an alert through fn_ca_raise_drift_incident per broken
-- venue, an anchor per venue key, a detector run.
select pg_temp.check((select count(*) = 1 and min(schedule) = '35 4 * * *' and min(command) = 'select public.commander_audit_chain_nightly()'
  from cron.job where jobname = 'commander-audit-chain-nightly'), 'nightly scheduled once at 04:35 UTC');
create temp table nightly1 as select commander_audit_chain_nightly() as out;
select pg_temp.check((select (out->>'venues')::int = 7 from nightly1), 'every venue key checked (0, 7, 9, 21, 22, 23, 24)');
-- Venue 24's change is found only by a full walk; on a Sunday (UTC) the nightly makes one.
select pg_temp.check((select (out->>'failed')::int = case when extract(isodow from now() at time zone 'UTC') = 7 then 5 else 4 end from nightly1),
  'broken venues failed: 9, 21, 22, 23 (and 24 on a Sunday)');
-- On Sunday (UTC), commander_audit_chain_nightly() runs the full walk first;
-- for venue 21 (whose tampered seq 2 was rehashed), the full walk catches the
-- broken link at seq 3 ('A Link Does Not Follow The Row Before It'), while
-- Mon-Sat checkpointed walks catch seq 2 ('A Checkpointed Link Was Changed').
select pg_temp.check((select count(*) = 1 from ca_drift_incidents where source = 'commander_audit_chain_nightly'
  and severity = 'critical' and classification = 'unauthorized_adjustment' and layer = 'reporting'
  and dedupe_key = case when extract(isodow from now() at time zone 'UTC') = 7
                        then 'commander-audit-chain:venue-21:seq-3'
                        else 'commander-audit-chain:venue-21:seq-2' end
  and (metadata->>'venue_key')::int = 21
  and metadata->>'reason' = case when extract(isodow from now() at time zone 'UTC') = 7
                                 then 'A Link Does Not Follow The Row Before It'
                                 else 'A Checkpointed Link Was Changed' end
  and suspected_cause like 'Commander audit chain for venue key 21 failed%'), 'the tampered checkpointed row raised a critical alert');
select pg_temp.check((select count(*) = 1 from ca_drift_incidents where dedupe_key = 'commander-audit-chain:venue-23:seq-2'
  and entity_id = (select id from commander_audit_logs where venue_id = 23 and chain_seq = 2)), 'the alert names the changed row');
select pg_temp.check((select count(*) = 0 from ca_drift_incidents where metadata->>'venue_key' in ('0', '7')), 'healthy venues raise nothing');
select pg_temp.check((select count(*) = 7 from commander_audit_chain_anchors where anchor_date = (now() at time zone 'UTC')::date), 'one anchor per venue key');
select pg_temp.check((select a.head_seq = 5 and a.head_hash = l.entry_hash and a.verified and a.reason is null
  from commander_audit_chain_anchors a join commander_audit_logs l on l.venue_id = 7 and l.chain_seq = 5 where a.venue_key = 7), 'venue 7 anchor is its verified head');
select pg_temp.check((select not verified and head_seq = 3
  and reason = case when extract(isodow from now() at time zone 'UTC') = 7
                    then 'A Link Does Not Follow The Row Before It'
                    else 'A Checkpointed Link Was Changed' end
  from commander_audit_chain_anchors where venue_key = 21), 'a broken venue is anchored as it stands, marked unverified');
select pg_temp.check((select detail->>'pass' = 'false' and (detail->>'failed')::int >= 4 from ca_detector_runs
  where detector = 'commander_audit_chain_nightly' order by id desc limit 1), 'the run is recorded for the detector watch');

-- A second run the same day folds into the open alerts and appends no anchors.
create temp table nightly2 as select commander_audit_chain_nightly() as out;
select pg_temp.check((select count(*) = 7 from commander_audit_chain_anchors), 'no second anchor on the same day');
select pg_temp.check((select occurrences = 2 from ca_drift_incidents
  where dedupe_key = case when extract(isodow from now() at time zone 'UTC') = 7
                          then 'commander-audit-chain:venue-21:seq-3'
                          else 'commander-audit-chain:venue-21:seq-2' end), 'the same break is one alert seen twice');

-- The full walk on request (what Sundays do) raises venue 24.
set commander.audit_chain_full_walk = 'on';
create temp table nightly3 as select commander_audit_chain_nightly() as out;
reset commander.audit_chain_full_walk;
select pg_temp.check((select (out->>'full_walk')::boolean and (out->>'failed')::int = 5 from nightly3), 'the full walk fails venue 24 too');
select pg_temp.check((select count(*) = 1 from ca_drift_incidents where dedupe_key = 'commander-audit-chain:venue-24:seq-2'
  and metadata->>'mode' = 'full_walk'), 'the change between checkpoints raised an alert from the full walk');

-- Anchors are append-only.
do $$ begin
  update commander_audit_chain_anchors set head_hash = 'forged';
  raise exception 'FAILED: an anchor was rewritten';
exception when sqlstate 'P0403' then null; end $$;
do $$ begin
  delete from commander_audit_chain_anchors;
  raise exception 'FAILED: an anchor was deleted';
exception when sqlstate 'P0403' then null; end $$;

-- A check that throws is itself an alert, and the rest still run.
alter function commander_audit_chain_hash(text, commander_audit_logs) rename to commander_audit_chain_hash_hidden;
create temp table nightly4 as select commander_audit_chain_nightly() as out;
alter function commander_audit_chain_hash_hidden(text, commander_audit_logs) rename to commander_audit_chain_hash;
select pg_temp.check((select (out->>'venues')::int = 7 and (out->>'failed')::int = 7 from nightly4), 'a check that cannot run fails its venue and the loop goes on');
select pg_temp.check((select count(*) = 1 from ca_drift_incidents where dedupe_key = 'commander-audit-chain:venue-7:check-failed'
  and metadata->>'mode' = 'check_failed'), 'a check that could not run is alerted');

-- Purge run logging.
select pg_temp.check((select commander_purge_expired_exports() = 2), 'two expired files purged');
select pg_temp.check((select count(*) = 1 from cron_execution_log where job_name = '/commander/db/purge-expired-exports'
  and status = 'success' and result = '{"purged": 2}' and started_at is not null and completed_at >= started_at
  and duration_ms >= 0 and error is null), 'the run wrote one success row with {purged: 2}');
select pg_temp.check((select commander_purge_expired_exports() = 0), 'purge is idempotent');
select pg_temp.check((select count(*) = 2 from cron_execution_log where job_name = '/commander/db/purge-expired-exports')
  and (select result = '{"purged": 0}' from cron_execution_log where job_name = '/commander/db/purge-expired-exports' order by started_at desc, completed_at desc limit 1),
  'an empty run is still recorded, with {purged: 0}');
create function pg_temp.refuse() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$;
create trigger ci_refuse before update on commander_export_jobs for each row execute function pg_temp.refuse();
alter table commander_export_jobs disable trigger ci_refuse;
insert into commander_export_jobs (venue_id, export_type, format, status, file_url, expires_at) values (7, 'x', 'csv', 'completed', 'eA==', now() - interval '1 hour');
alter table commander_export_jobs enable trigger ci_refuse;
select pg_temp.check((select commander_purge_expired_exports() is null), 'a failed purge returns no count');
select pg_temp.check((select count(*) = 1 from cron_execution_log where job_name = '/commander/db/purge-expired-exports'
  and status = 'error' and error like '%disk full%'), 'a failed purge is recorded as an error with its message');
drop trigger ci_refuse on commander_export_jobs;
select pg_temp.check((select count(*) = 1 and bool_and(active) and min(schedule) = '23 * * * *' from cron.job where jobname = 'commander-purge-expired-exports'), 'purge still scheduled hourly once');
