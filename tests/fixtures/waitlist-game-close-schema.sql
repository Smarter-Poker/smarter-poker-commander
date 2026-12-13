ALTER TABLE commander_tables ADD COLUMN player_count integer DEFAULT 0, ADD COLUMN occupied_seats integer DEFAULT 0;
ALTER TABLE commander_waitlist ADD COLUMN hold_expires_at timestamptz, ADD COLUMN called_table_number integer, ADD COLUMN tournament_id uuid;
CREATE TABLE commander_staff(id uuid PRIMARY KEY, venue_id integer, display_name text, role text, is_active boolean);
CREATE TABLE commander_subscriptions(venue_id integer,owner_id uuid,status text);
CREATE TABLE commander_venue_settings(venue_id integer PRIMARY KEY, desk_customization jsonb DEFAULT '{}', updated_at timestamptz, updated_by uuid);
CREATE TABLE commander_audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer,
  staff_id uuid REFERENCES commander_staff, user_id uuid, actor_type text, actor_name text, action text,
  action_category text,target_type text,target_id text,target_name text,metadata jsonb,request_id text);
CREATE TABLE commander_waitlist_history(venue_id integer,player_id uuid,game_type text,stakes text,wait_time_minutes integer,was_seated boolean,signup_method text);
