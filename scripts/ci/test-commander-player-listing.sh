#!/usr/bin/env bash
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/listed.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE poker_venues(id int, name text, is_sandbox boolean);
CREATE TABLE commander_home_members(user_id uuid,display_name text);
CREATE TABLE commander_members(id uuid,user_id uuid,venue_id int,test_batch text,member_number text,membership_status text,notes text,first_name text,last_name text);
CREATE TABLE commander_staff(venue_id int,display_name text,member_id uuid,user_id uuid,linked_user_id uuid);
CREATE TABLE commander_waitlist(venue_id int, player_id uuid, player_name text);
CREATE TABLE commander_high_hands(LIKE commander_waitlist);
CREATE TABLE commander_league_audit_log(venue_id int, payload jsonb);
CREATE TABLE commander_leagues(id uuid,venue_id int);
CREATE TABLE commander_leaderboards(id uuid,venue_id int,settings jsonb);
CREATE TABLE commander_tournaments(LIKE commander_leaderboards);
CREATE TABLE commander_freerolls(LIKE commander_leaderboards);
CREATE TABLE commander_leaderboard_entries(leaderboard_id uuid,player_id uuid,member_id uuid,player_key text,player_name text);
CREATE TABLE commander_league_standings(league_id uuid,player_id uuid,member_id uuid,player_key text,player_name text);
ALTER TABLE commander_league_standings ADD COLUMN updated_at timestamptz;
CREATE TABLE commander_league_event_results(LIKE commander_league_standings,tournament_id uuid,withheld_amount numeric);
CREATE TABLE commander_league_memberships(LIKE commander_league_standings,dues_paid boolean,dues_amount numeric);
CREATE TABLE commander_tournament_points(tournament_id uuid,player_id uuid,player_name text);
CREATE TABLE commander_tournament_entries(LIKE commander_tournament_points,metadata jsonb);
CREATE TABLE commander_freeroll_qualifications(freeroll_id uuid,player_id uuid,player_name text);
CREATE FUNCTION fn_ca_listed_player(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1 = '00000000-0000-0000-0000-000000000001'::uuid$$;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
\i supabase/migrations/20261230173900_commander_player_listing.sql
INSERT INTO poker_venues VALUES (1,'Club',false),(2,'Other Club',false),(3,'ZZ Internal QA Room 3',false),(4,'Sandbox',true);
INSERT INTO commander_members VALUES
  (gen_random_uuid(),null,1,null,'1','active',null,'Guest','Smith'),
  (gen_random_uuid(),null,1,null,'2','active','[GDPR_TOMBSTONE]','Old','Name'),
  (gen_random_uuid(),null,1,null,'3','deleted',null,'Old','Name'),
  (gen_random_uuid(),null,1,null,'4','active',null,'Deleted-123abc99',null),
  (gen_random_uuid(),null,3,null,'5','active',null,'QA','Room'),
  (gen_random_uuid(),null,4,null,'6','active',null,'Fake','Player'),
  (gen_random_uuid(),gen_random_uuid(),1,null,'7','active',null,'Retired','Player'),
  (gen_random_uuid(),'00000000-0000-0000-0000-000000000001',1,'QA','8','active',null,'Old','Name'),
  (gen_random_uuid(),'00000000-0000-0000-0000-000000000001',2,null,'9','active',null,'Valid','Elsewhere');
INSERT INTO commander_leaderboards VALUES(gen_random_uuid(),1,'{}');
INSERT INTO commander_leaderboard_entries SELECT b.id,null,null,'m:'||m.id,'Old Alias' FROM commander_leaderboards b,commander_members m WHERE m.venue_id=1;
INSERT INTO commander_tournaments VALUES(gen_random_uuid(),1,'{"test_batch":"test"}');
INSERT INTO commander_tournament_entries SELECT id,null,'Guest',null FROM commander_tournaments;
INSERT INTO commander_league_audit_log VALUES(1,'{"podium":[{"player_name":"Deleted-4d560b5092b9"}]}');
INSERT INTO commander_home_members VALUES (null,'Real guest'),(gen_random_uuid(),'Older alias'),(null,'Deleted-860ce91de9ab');
INSERT INTO commander_leagues VALUES(gen_random_uuid(),1);
INSERT INTO commander_league_standings SELECT l.id,null,m.id,'m:'||m.id,'Alias',now() FROM commander_leagues l,commander_members m WHERE m.member_number IN ('1','8');
INSERT INTO commander_league_event_results SELECT s.*,gen_random_uuid(),10 FROM commander_league_standings s;
INSERT INTO commander_league_memberships SELECT s.*,true,20 FROM commander_league_standings s;
SET ROLE service_role;
DO $proof$ BEGIN
  IF (SELECT array_agg(member_number ORDER BY member_number) FROM commander_members m WHERE m.commander_unlisted <> true) IS DISTINCT FROM ARRAY['1','9'] THEN RAISE EXCEPTION 'members'; END IF;
  IF (SELECT count(*) FROM commander_leaderboard_entries e WHERE e.commander_unlisted <> true) <> 1 THEN RAISE EXCEPTION 'aliased board'; END IF;
  IF EXISTS (SELECT FROM commander_tournament_entries e WHERE e.commander_unlisted <> true) THEN RAISE EXCEPTION 'test events'; END IF;
  IF EXISTS (SELECT FROM commander_league_audit_log e WHERE e.commander_unlisted <> true) THEN RAISE EXCEPTION 'podium'; END IF;
  IF (SELECT count(*) FROM commander_home_members m WHERE m.commander_unlisted <> true) <> 1 THEN RAISE EXCEPTION 'home roster'; END IF;
  IF NOT EXISTS (SELECT FROM commander_league_summaries(ARRAY(SELECT id FROM commander_leagues))
    WHERE player_count=1 AND events_count=1 AND withheld_total=20 AND dues_total=40 AND accrued_prize_pool=60) THEN RAISE EXCEPTION 'rollup or payments'; END IF;
  IF EXISTS (SELECT FROM pg_proc WHERE proname IN ('commander_unlisted','commander_unlisted_identity') AND
    (has_function_privilege('anon',oid,'EXECUTE') OR has_function_privilege('authenticated',oid,'EXECUTE') OR NOT has_function_privilege('service_role',oid,'EXECUTE'))) THEN RAISE EXCEPTION 'role grants'; END IF;
END $proof$;
SQL
