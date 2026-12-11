-- Real row-level trigger tests. The production audit function and its table
-- constraints run in the same PostgreSQL transaction as the entry update.
ALTER TABLE commander_tournaments ADD COLUMN venue_id integer;
CREATE TABLE commander_tournament_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES commander_tournaments, player_name text, status text, table_number int, seat_number int, metadata jsonb);
CREATE TABLE commander_staff(id uuid PRIMARY KEY);
CREATE TABLE profiles(id uuid PRIMARY KEY);
CREATE TABLE commander_audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, user_id uuid REFERENCES profiles, staff_id uuid REFERENCES commander_staff, actor_type text, action text, action_category text, target_type text, target_id text, changes jsonb, metadata jsonb, ip_address inet, user_agent text, request_id text, status text, created_at timestamptz);
GRANT ALL ON commander_tournament_entries, commander_tournaments, commander_audit_logs, profiles, commander_staff TO service_role;
GRANT SELECT, UPDATE ON commander_tournament_entries TO authenticated;
INSERT INTO commander_tournaments VALUES ('00000000-0000-4000-8000-000000000001',7);
INSERT INTO commander_tournament_entries(tournament_id,player_name,status,table_number,seat_number,metadata)
VALUES ('00000000-0000-4000-8000-000000000001','Joe','active',1,1,NULL);
INSERT INTO commander_staff VALUES ('00000000-0000-4000-8000-000000000002');
\ir ../../supabase/migrations/20261211015000_commander_tournament_entry_correction_history.sql

SET ROLE service_role;
DO $$
DECLARE
  staff uuid := '00000000-0000-4000-8000-000000000002';
  move uuid := gen_random_uuid();
  ticket uuid := gen_random_uuid();
  marker jsonb := jsonb_build_object('action','seat_correction','id',move,'staff_id',staff);
  saved jsonb;
BEGIN
  UPDATE commander_tournament_entries SET seat_number=2,metadata=jsonb_build_object('correction_audit',marker)
  RETURNING metadata INTO saved;
  ASSERT saved->>'last_move_id' = move::text AND NOT saved ? 'correction_audit';
  ASSERT (SELECT count(*) = 1 FROM commander_audit_logs WHERE action='seat_correction' AND venue_id=7 AND staff_id=staff AND changes #>> '{seat_number,old}'='1' AND changes #>> '{seat_number,new}'='2');
  UPDATE commander_tournament_entries SET seat_number=3;
  UPDATE commander_tournament_entries SET seat_number=2,metadata=saved;
  UPDATE commander_tournament_entries SET metadata=saved;
  ASSERT (SELECT NOT metadata ? 'last_move_id' FROM commander_tournament_entries);
  UPDATE commander_tournament_entries SET metadata=metadata || jsonb_build_object('ticket_name','Jo','last_ticket_correction',jsonb_build_object('id',ticket),'correction_audit',jsonb_build_object('action','ticket_correction','id',ticket,'staff_id',staff));
  ASSERT (SELECT count(*) = 1 FROM commander_audit_logs WHERE action='ticket_correction' AND metadata->>'correction_id'=ticket::text AND changes #>> '{ticket_name,old}'='Joe' AND changes #>> '{ticket_name,new}'='Jo');
  UPDATE commander_tournament_entries SET metadata=metadata || jsonb_build_object('correction_audit',marker);
  UPDATE commander_tournament_entries SET status='eliminated';
  UPDATE commander_tournament_entries SET status='active';
  ASSERT (SELECT NOT metadata ? 'last_move_id' AND metadata #>> '{last_ticket_correction,id}'=ticket::text FROM commander_tournament_entries);
  UPDATE commander_tournament_entries SET metadata=metadata || jsonb_build_object('ticket_name','Joey','last_ticket_correction',jsonb_build_object('from','Jo','to','Joey','by',staff,'at',now()));
  ASSERT (SELECT metadata #>> '{last_ticket_correction,to}'='Joey' AND metadata #>> '{last_ticket_correction,id}' IS NULL FROM commander_tournament_entries);
  UPDATE commander_tournament_entries SET metadata=metadata || jsonb_build_object('ticket_name','Joseph');
  ASSERT (SELECT NOT metadata ? 'last_ticket_correction' FROM commander_tournament_entries);
END $$;
RESET ROLE;

-- Inject a real receipt failure and verify that PostgreSQL rolls back the move.
ALTER TABLE commander_audit_logs ADD CONSTRAINT reject_new_audit CHECK (false) NOT VALID;
SET ROLE service_role;
DO $$
BEGIN
  BEGIN
    UPDATE commander_tournament_entries SET seat_number=5,metadata=metadata || jsonb_build_object('correction_audit',jsonb_build_object('action','seat_correction','id',gen_random_uuid(),'staff_id',gen_random_uuid()));
    RAISE EXCEPTION 'Missing audit failure';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  ASSERT (SELECT seat_number=2 AND NOT metadata ? 'last_move_id' FROM commander_tournament_entries);
END $$;
RESET ROLE;
SET ROLE authenticated;
DO $$
BEGIN
  BEGIN
    UPDATE commander_tournament_entries SET metadata=metadata || jsonb_build_object('correction_audit',jsonb_build_object('action','seat_correction','id',gen_random_uuid(),'staff_id',gen_random_uuid()));
    RAISE EXCEPTION 'Untrusted correction marker accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
