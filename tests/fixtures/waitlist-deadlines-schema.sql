CREATE ROLE anon;
CREATE TABLE commander_notifications(id uuid PRIMARY KEY,venue_id integer,notification_type text,channel text,metadata jsonb);
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE commander_venue_settings(venue_id bigint PRIMARY KEY, call_timeout_minutes integer, desk_customization jsonb, room_open boolean DEFAULT true, max_waitlist_size integer);
CREATE TABLE commander_waitlist(id uuid PRIMARY KEY, venue_id integer, player_id uuid, player_name text, player_phone text,
  status text, created_at timestamptz DEFAULT now(), last_called timestamptz, last_called_at timestamptz,
  call_count integer DEFAULT 0, checked_in_at timestamptz, notes text, signup_method text, seated_at timestamptz, game_type text, stakes text);
CREATE TABLE commander_tables(id uuid PRIMARY KEY, venue_id bigint, table_number integer,max_seats integer);
CREATE TABLE commander_games(id uuid PRIMARY KEY, venue_id bigint, table_id uuid, status text, max_players integer, current_players integer, started_at timestamptz);
CREATE TABLE commander_seats(game_id uuid,seat_number integer,status text,player_id uuid,player_name text,buyin_amount numeric,seated_at timestamptz,away_since timestamptz,PRIMARY KEY(game_id,seat_number));
CREATE TABLE commander_table_seats(venue_id bigint,table_number integer,seat_number integer,status text,player_name text,member_id uuid,seated_at timestamptz,PRIMARY KEY(venue_id,table_number,seat_number));
CREATE TABLE commander_table_sessions(venue_id bigint,table_number integer,seat_number integer,status text);
CREATE TABLE commander_waitlist_history(venue_id bigint,player_id uuid,game_type text,stakes text,wait_time_minutes integer,was_seated boolean,signup_method text);
INSERT INTO commander_venue_settings VALUES(7,8,'{"tc_config":{"call_in_hold_minutes":30}}');
INSERT INTO commander_tables VALUES('00000000-0000-0000-0000-000000000007',7,7,9);
INSERT INTO commander_games VALUES('00000000-0000-0000-0000-000000000020',7,'00000000-0000-0000-0000-000000000007','waiting',9,0,null);
INSERT INTO commander_waitlist(id,venue_id,player_name,status,created_at,last_called_at) VALUES
  ('00000000-0000-0000-0000-000000000001',7,'Called','called',now()-interval '30 minutes',now()-interval '9 minutes');
INSERT INTO commander_waitlist(id,venue_id,player_name,status,signup_method,notes)
VALUES ('00000000-0000-0000-0000-000000000005',7,'Legacy','waiting','web','[Extended +15m]');
INSERT INTO commander_waitlist(id,venue_id,player_name,player_phone,status,created_at)
VALUES ('00000000-0000-0000-0000-000000000008',7,'Unknown Clock','555010008','called',now()-interval '2 days');
