#!/usr/bin/env bash
# Transactions, permissions and recipient preferences in a disposable database.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/hg.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "-c listen_addresses='' -k '$data'" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
"$pg/psql" -h "$data" -XAtq -v ON_ERROR_STOP=1 -U postgres <<'SQL'
create role authenticated;
create role anon;
create role service_role;
create table commander_home_groups(id uuid primary key,owner_id uuid, name text,club_code text,is_active boolean);
create table commander_home_members(group_id uuid,user_id uuid, role text,status text,banned_at timestamptz,notifications_enabled boolean default true, notify_announcements boolean default true);
create table commander_home_group_follows(group_id uuid,user_id uuid,notify_announcements boolean);
create table commander_home_audit_log(group_id uuid, actor_id uuid,target_type text,target_id uuid, action text,metadata jsonb);
create table user_notification_preferences(user_id uuid,home_game_announcements boolean);
create table notifications(user_id uuid,type text,title text,message text,link text,data jsonb,read boolean);
create function fn_try_consume_home_rate_limit(uuid,text,int,int) returns boolean language sql as $$ select true $$;
\i supabase/migrations/20261216182648_commander_home_announce.sql
do $test$
declare g uuid:=gen_random_uuid(); host uuid:=gen_random_uuid(); member uuid:=gen_random_uuid(); follower uuid:=gen_random_uuid(); muted uuid:=gen_random_uuid(); global_mute uuid:=gen_random_uuid(); r jsonb;
begin
insert into commander_home_groups values (g,host,'Club','code',true);
insert into commander_home_members(group_id,user_id,status,notifications_enabled) values(g,host,'approved',true),(g,member,'approved',true),(g,muted,'approved',false),(g,global_mute,'approved',true);
insert into user_notification_preferences values(global_mute,false);
insert into commander_home_group_follows values(g,member,true),(g,muted,true),(g,follower,true);
assert (commander_home_announce(g,member,'title','hello',true,true,null,'key12345',false)->>'error')='NOT_GROUP_STAFF';
r:=commander_home_announce(g,host,'title','hello',true,true,null,'key12345',false);
assert r='{"success":true,"members_notified":1,"followers_notified":1,"total":2}'::jsonb;
assert commander_home_announce(g,host,'title','hello',true,true,null,'key12345',false)=r;
assert (commander_home_announce(g,host,'title','hello',true,true,null,'key12345',true)->>'error')='REQUEST_CONFLICT';
assert (select count(*) from notifications)=2;
assert (select count(*) from notifications where data->>'_push'='in_app_only')=2;
assert (commander_home_announce(g,host,'title','hello',true,false,null,'key12346',true)->>'total')='1';
assert (select count(*) from notifications where user_id=member and data->>'_push' is null)=1;
assert (select count(*) from commander_home_audit_log)=2;
end;$test$;
do $$ begin
assert not has_function_privilege('authenticated','public.commander_home_announce(uuid,uuid,text,text,boolean,boolean,text,text,boolean)','execute');
assert not has_table_privilege('anon','public.commander_home_announcement_receipts','select');
end $$;
SQL
