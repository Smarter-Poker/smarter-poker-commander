-- @live-proof: to_regclass('public.commander_host_alerts') IS NOT NULL AND to_regclass('public.commander_host_alerts_once_per_day') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.commander_host_alerts')) AND NOT has_table_privilege('anon','public.commander_host_alerts','SELECT') AND NOT has_table_privilege('authenticated','public.commander_host_alerts','SELECT') AND has_table_privilege('service_role','public.commander_host_alerts','INSERT') AND to_regprocedure('public.commander_member_earned_tiers(bigint,uuid[])') IS NOT NULL AND has_function_privilege('service_role','public.commander_member_earned_tiers(bigint,uuid[])','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_earned_tiers(bigint,uuid[])','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_earned_tiers(bigint,uuid[])','EXECUTE')
-- Club Commander Phase 4 (2026-12-14): floor host alerts and earned-tier badges.
--
-- 1. commander_host_alerts: one row per member, per business day, per kind
--    ('arrival' at the front desk, 'tier_up' when a tier milestone is first
--    recorded) for members at or above the room's host alert tier. The unique
--    index is the deduplication: a second check-in or a replayed milestone the
--    same business day inserts nothing, so Floor / Brush / Host staff are
--    alerted once. Rows are read and acknowledged only through the staff API
--    (service role); anon and authenticated have no privileges.
-- 2. commander_member_earned_tiers(p_venue, p_members): the tier, label and
--    colour of up to 200 members in one call, so the Waitlist Desk and the
--    table tablets ask once per refresh instead of once per row. It calls the
--    existing commander_member_play_rewards for each member and changes
--    nothing about how a tier is evaluated.

begin;
set local lock_timeout = '5s';

create table if not exists public.commander_host_alerts (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  member_id uuid not null references public.commander_members(id) on delete cascade,
  business_date date not null,
  kind text not null check (kind in ('arrival', 'tier_up')),
  tier text not null check (tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  tier_label text not null default '' check (char_length(tier_label) <= 60),
  tier_color text check (tier_color is null or tier_color ~ '^#[0-9A-Fa-f]{6}$'),
  member_name text not null default '' check (char_length(member_name) <= 120),
  perks jsonb not null default '[]'::jsonb check (jsonb_typeof(perks) = 'array'),
  sister_venue_id bigint,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid
);

create unique index if not exists commander_host_alerts_once_per_day
  on public.commander_host_alerts (venue_id, member_id, business_date, kind);
create index if not exists commander_host_alerts_open_by_day
  on public.commander_host_alerts (venue_id, business_date, created_at desc)
  where acknowledged_at is null;

alter table public.commander_host_alerts enable row level security;
revoke all on public.commander_host_alerts from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_host_alerts to service_role;

create or replace function public.commander_member_earned_tiers(p_venue bigint, p_members uuid[])
returns jsonb
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  with ids as (
    select distinct u.id
    from unnest(coalesce(p_members, array[]::uuid[])) with ordinality as u(id, n)
    where u.id is not null and u.n <= 200
  )
  select coalesce(jsonb_object_agg(m.id::text, jsonb_build_object(
    'tier', coalesce(r->>'tier', 'Standard'),
    'tier_label', coalesce(r->>'tier_label', r->>'tier', 'Standard'),
    'tier_color', r->>'tier_color',
    'points', coalesce((r->>'points')::numeric, 0),
    'enabled', coalesce((r->>'enabled')::boolean, false),
    'configured', coalesce((r->>'configured')::boolean, false)
  )), '{}'::jsonb)
  from ids
  join public.commander_members m on m.id = ids.id and m.venue_id = p_venue
  cross join lateral (select public.commander_member_play_rewards(p_venue, m.id) as r) ev
  where ev.r is not null;
$function$;

revoke all on function public.commander_member_earned_tiers(bigint, uuid[]) from public, anon, authenticated;
grant execute on function public.commander_member_earned_tiers(bigint, uuid[]) to service_role;

commit;
