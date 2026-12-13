\ir floor-operations-schema.sql
ALTER TABLE commander_games ADD COLUMN must_move_to uuid;
ALTER TABLE commander_waitlist ADD COLUMN hold_expires_at timestamptz, ADD COLUMN call_expires_at timestamptz,
  ADD COLUMN checked_in_at timestamptz, ADD COLUMN group_id uuid, ADD COLUMN prefer_same_table boolean, ADD COLUMN accept_split boolean;
CREATE TABLE commander_venue_settings(venue_id integer PRIMARY KEY,call_timeout_minutes integer,desk_customization jsonb);
CREATE FUNCTION seat_call_deadline() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.status='called' THEN NEW.call_expires_at:=NEW.last_called_at+interval '5 minutes'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER call_deadline BEFORE UPDATE ON commander_waitlist FOR EACH ROW EXECUTE FUNCTION seat_call_deadline();
INSERT INTO commander_tables(id,venue_id,table_number,status,mode,max_seats) VALUES('00000000-0000-0000-0000-000000000001',7,1,'in_use','cash',9);
INSERT INTO commander_games(id,venue_id,table_id,game_type,stakes,status,max_players) VALUES('00000000-0000-0000-0000-000000000002',7,'00000000-0000-0000-0000-000000000001','nlh','1/2','running',9);
INSERT INTO commander_seats(game_id,seat_number,status) SELECT '00000000-0000-0000-0000-000000000002',n,'empty' FROM generate_series(1,2) n;

CREATE FUNCTION commander_end_table_session(p_session_id uuid,p_ended_by text) RETURNS commander_table_sessions LANGUAGE plpgsql AS $$
DECLARE ended commander_table_sessions%rowtype;
BEGIN UPDATE commander_table_sessions SET status='ended' WHERE id=p_session_id AND status<>'ended' RETURNING * INTO ended; RETURN ended; END $$;

CREATE TABLE commander_notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),venue_id integer,player_id uuid,notification_type text,title text,channel text,status text,message text,metadata jsonb,sent_at timestamptz,created_at timestamptz DEFAULT now());

ALTER TABLE poker_venues ADD COLUMN auto_text_enabled boolean DEFAULT true;
ALTER TABLE commander_venue_settings ADD COLUMN sms_notifications_enabled boolean DEFAULT true;
