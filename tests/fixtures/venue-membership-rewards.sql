SET TIME ZONE 'UTC';

create table public.poker_venues (id bigint primary key);
create table public.commander_membership_plans (
  venue_id bigint, tier text not null, name text not null, is_active boolean, updated_at timestamptz
);
create table public.commander_members (id uuid primary key, venue_id bigint not null);
create table public.commander_table_sessions (
  id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid,
  started_at timestamptz, ended_at timestamptz, duration_minutes integer,
  total_paused_minutes integer, paused_at timestamptz, status text
);
create table public.commander_tables (id uuid primary key, venue_id bigint, table_number integer);
create table public.commander_games (id uuid primary key, venue_id bigint, table_id uuid, status text);
create table public.commander_seats (game_id uuid, player_id uuid, seat_number integer, seated_at timestamptz, status text);
create table public.commander_table_seats (
  venue_id bigint, table_number integer, seat_number integer, member_id uuid, seated_at timestamptz,
  status text, away_status text, missed_blinds integer default 0, primary key(venue_id,table_number,seat_number)
);
grant select on public.commander_tables, public.commander_games, public.commander_seats to service_role;
grant select,insert,update,delete on public.commander_table_seats to service_role, authenticated;
insert into public.poker_venues values (1), (2);
insert into public.commander_membership_plans values
  (1, 'vip', 'VIP', true, null), (1, 'monthly', 'Monthly', true, null),
  (1, 'legacy', 'Gold Membership', true, null), (1, 'daily', 'Daily', false, null);
insert into public.commander_members values
  ('10000000-0000-4000-8000-000000000001', 1),
  ('10000000-0000-4000-8000-000000000002', 2),
  ('10000000-0000-4000-8000-000000000003', 1);

insert into public.commander_table_sessions
  (venue_id, member_id, started_at, ended_at, status, duration_minutes, total_paused_minutes, paused_at)
select x.venue, '10000000-0000-4000-8000-000000000001'::uuid,
  '2026-01-01'::timestamptz + start_hours * interval '1 hour',
  '2026-01-01'::timestamptz + end_hours * interval '1 hour',
  x.status, x.duration, x.paused, null::timestamptz
from (values
  (1,0,2,'ended',120,0),
  (1,0,2,'ended',120,0),
  (1,1,3,'ended',120,0),
  (1,4,6,'ended',120,30),
  (1,7,8,'ended',30,0),
  (1,9,10,'paused',60,0),
  (1,10,11,'cancelled',60,0),
  (2,0,100,'ended',6000,0)
) as x(venue,start_hours,end_hours,status,duration,paused);

grant select on public.commander_members, public.commander_table_sessions to service_role;
