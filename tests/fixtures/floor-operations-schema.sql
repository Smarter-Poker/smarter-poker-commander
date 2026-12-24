do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create table commander_game_types(venue_id int,short_code text,is_active boolean);
create table poker_venues(id int,commander_enabled boolean);
insert into poker_venues values(7,true),(8,true);
create table commander_tables(id uuid primary key, venue_id int, table_number int, max_seats int default 9,
  current_game_id uuid, status text default 'available', mode text default 'inactive', table_purpose text,
  tournament_id uuid,game_type text,stakes text,assigned_at timestamptz,assigned_by uuid);
create table commander_games(id uuid primary key default gen_random_uuid(),venue_id int, table_id uuid,game_type text,stakes text,
  max_players int,min_buyin int,max_buyin int,parent_game_id uuid,is_must_move boolean,settings jsonb,current_players int,
  status text,created_at timestamptz default now(),started_at timestamptz,closed_at timestamptz,
  constraint commander_games_game_type_check check (game_type in ('nlh','plo','plo5','mixed','limit','stud','razz','other')));
create table commander_seats(id uuid primary key default gen_random_uuid(),game_id uuid,seat_number int check(seat_number between 1 and 10),
  player_id uuid,player_name text,status text,buyin_amount int,seated_at timestamptz,session_id uuid,created_at timestamptz default now(),away_since timestamptz,
  unique(game_id,seat_number));
create table commander_table_seats(venue_id bigint,table_number int,seat_number int,status text,member_id uuid,player_name text,
  seated_at timestamptz,away_since timestamptz,away_status text,missed_blinds int,primary key(venue_id,table_number,seat_number));
create table commander_table_sessions(venue_id bigint,table_number int,seat_number int,status text,time_allocated_minutes integer,amount_paid numeric,updated_at timestamptz,id uuid primary key default gen_random_uuid(),member_id uuid,player_name text,started_at timestamptz);
create table commander_dealers(id uuid primary key,venue_id int,is_active boolean,current_status text,name text,break_started_at timestamptz);
create table commander_dealer_rotations(id uuid primary key default gen_random_uuid(),venue_id int,dealer_id uuid,dealer_name text,
  table_id uuid,table_number int,started_at timestamptz,ended_at timestamptz);
create unique index one_open_dealer on commander_dealer_rotations(dealer_id) where ended_at is null;
create table commander_activity_log(venue_id int,event_type text,message text,metadata jsonb,actor_id uuid);
create table commander_tournaments(id uuid,venue_id int,status text);
create table commander_tournament_entries(tournament_id uuid,table_number int,status text);
create table commander_waitlist(id uuid primary key default gen_random_uuid(),position int,player_id uuid,game_id uuid,signup_method text,seated_at timestamptz,venue_id int,status text,game_type text,stakes text,notes text,created_at timestamptz default now(),last_called_at timestamptz,call_count int,player_name text,player_phone text);
