-- Run against a disposable, empty PostgreSQL database.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE commander_members(id uuid PRIMARY KEY,venue_id integer,first_name text,notes text,member_number text,membership_status text,membership_active boolean,time_balance_minutes integer);
CREATE TABLE commander_table_sessions(id uuid,venue_id integer,member_id uuid REFERENCES commander_members,ended_at timestamptz);
CREATE TABLE commander_games(id uuid PRIMARY KEY,venue_id integer,settings jsonb,game_type text,stakes text,status text,current_players integer);
CREATE TABLE commander_tournaments(id uuid PRIMARY KEY,venue_id integer,settings jsonb,name text,status text,buyin_amount numeric,buyin_fee numeric,updated_at timestamptz);
CREATE TABLE commander_tournament_entries(id uuid PRIMARY KEY,tournament_id uuid REFERENCES commander_tournaments,metadata jsonb,total_invested numeric,payout_amount numeric);
INSERT INTO commander_members VALUES(gen_random_uuid(),1996,'Test','commander-test-week-20261210','TEST-261210-1','active',true,60),
(gen_random_uuid(),1996,'Test','unrelated','TEST-261210-2','active',true,120);
\ir ../../supabase/migrations/20261211002000_commander_test_batch_retirement.sql
DO $$
DECLARE batch text := 'commander-test-week-20261210'; preview jsonb; t uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
BEGIN
  IF has_function_privilege('authenticated','commander_test_batch_review(integer,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'exposed'; END IF;
  INSERT INTO commander_tournaments VALUES(t,1996,jsonb_build_object('test_batch',batch),'Free','registration',0,0,now()),(other,3710,jsonb_build_object('test_batch',batch),'Other club','registration',0,0,now());
  INSERT INTO commander_tournament_entries VALUES(gen_random_uuid(),t,'{}',0,0);
  preview := commander_test_batch_review(1996,batch,'owner');
  IF NOT (preview->>'blocked')::boolean THEN RAISE EXCEPTION 'real registration unguarded'; END IF;
  UPDATE commander_tournament_entries SET metadata=jsonb_build_object('test_batch',batch);
  INSERT INTO commander_games VALUES(gen_random_uuid(),1996,jsonb_build_object('test_batch',batch),'NLH','1/2','running',0);
  preview := commander_test_batch_review(1996,batch,'owner');
  IF NOT (preview->>'blocked')::boolean THEN RAISE EXCEPTION 'open game unguarded'; END IF;
  UPDATE commander_games SET status='closed';
  BEGIN
    PERFORM commander_test_batch_review(1996,batch,'owner',preview->>'fingerprint');
    RAISE EXCEPTION USING ERRCODE='22000',MESSAGE='stale preview accepted';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  preview := commander_test_batch_review(1996,batch,'owner');
  IF (preview->>'blocked')::boolean THEN RAISE EXCEPTION 'ready batch blocked'; END IF;
  PERFORM commander_test_batch_review(1996,batch,'owner',preview->>'fingerprint');
  PERFORM commander_test_batch_review(1996,batch,'owner',preview->>'fingerprint');
  IF (SELECT count(*) FROM commander_test_batch_retirements)<>1 OR
    (SELECT status FROM commander_tournaments WHERE id=t)<>'cancelled' OR
    (SELECT status FROM commander_tournaments WHERE id=other)<>'registration' OR
    (SELECT count(*) FROM commander_tournament_entries)<>1 OR
    (SELECT count(*) FROM commander_members WHERE membership_status='active')<>1 OR
    (SELECT time_balance_minutes FROM commander_members WHERE membership_status='suspended')<>60 THEN RAISE EXCEPTION 'retirement integrity'; END IF;
END $$;
