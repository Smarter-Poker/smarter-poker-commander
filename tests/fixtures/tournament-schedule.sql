-- Run with psql -X -v ON_ERROR_STOP=1 against an empty disposable database.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE commander_tournaments (id uuid primary key, venue_id integer, name text, status text,
  scheduled_start timestamptz, registration_opens timestamptz, resume_time timestamptz, settings jsonb);
CREATE TABLE commander_tournament_entries (id int primary key, tournament_id uuid, player_name text);
INSERT INTO commander_tournaments (id, venue_id, name, status, scheduled_start,settings) VALUES
 ('00000000-0000-0000-0000-000000000001',1996,'Test Freeroll - Early Flight','registration','2026-12-10 18:00-05','{"test_batch":"commander-test-week-20261210"}'),
 ('00000000-0000-0000-0000-000000000002',1996,'Test Freeroll - Early Flight','scheduled','2026-12-11 18:00-05','{"test_batch":"commander-test-week-20261210"}');
\ir ../../supabase/migrations/20261210234000_commander_tournament_schedule.sql
DO $test$
DECLARE
 first_id uuid:='00000000-0000-0000-0000-000000000001';
 second_id uuid:='00000000-0000-0000-0000-000000000002';
 other_id uuid:='00000000-0000-0000-0000-000000000003';
 changes jsonb;
 zone text:='America/New_York';
BEGIN
 ASSERT (SELECT count(*) FROM commander_tournaments WHERE schedule_group_id=first_id)=2;
 UPDATE commander_tournaments SET scheduled_start=CASE WHEN id=first_id THEN '2099-03-07 18:00-05'::timestamptz ELSE '2099-03-09 18:00-04'::timestamptz END;
 INSERT INTO commander_tournaments (id,venue_id,status,scheduled_start,schedule_group_id) VALUES (other_id,3710,'registration','2099-03-09 18:00-04',first_id);
 INSERT INTO commander_tournament_entries VALUES (1,second_id,'Test One');
 changes := commander_reschedule_tournaments(1996,first_id,'future','2099-03-08 19:00',zone);
 ASSERT jsonb_array_length(changes)=2;
 ASSERT (changes->0->>'after')::timestamptz='2099-03-08 19:00-04'::timestamptz;
 ASSERT (changes->1->>'after')::timestamptz='2099-03-10 19:00-04'::timestamptz;
 ASSERT (SELECT scheduled_start FROM commander_tournaments WHERE id=first_id)='2099-03-07 18:00-05'::timestamptz;
 PERFORM commander_reschedule_tournaments(1996,first_id,'future','2099-03-08 19:00',zone,changes);
 ASSERT (SELECT count(*) FROM commander_tournament_entries WHERE tournament_id=second_id)=1;
 ASSERT (SELECT scheduled_start FROM commander_tournaments WHERE id=other_id)='2099-03-09 18:00-04'::timestamptz;
 BEGIN
   PERFORM commander_reschedule_tournaments(1996,first_id,'future','2099-03-08 19:00',zone,changes);
   RAISE EXCEPTION 'Accepted stale confirmation';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 BEGIN
   PERFORM commander_reschedule_tournaments(1996,first_id,'one','2099-03-08 02:30',zone);
   RAISE EXCEPTION 'Accepted a DST gap';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
   PERFORM commander_reschedule_tournaments(1996,other_id,'future','2099-05-01 17:00',zone);
   RAISE EXCEPTION 'Accepted another venue';
 EXCEPTION WHEN no_data_found THEN NULL; END;
 ASSERT jsonb_array_length(commander_reschedule_tournaments(1996,first_id,'one','2099-04-01 12:00',zone))=1;
 UPDATE commander_tournaments SET status='running' WHERE id=second_id;
 ASSERT jsonb_array_length(commander_reschedule_tournaments(1996,first_id,'future','2099-04-01 12:00',zone))=1;
 ASSERT NOT has_function_privilege('authenticated','commander_reschedule_tournaments(bigint,uuid,text,timestamp,text,jsonb)','execute');
END;
$test$;
