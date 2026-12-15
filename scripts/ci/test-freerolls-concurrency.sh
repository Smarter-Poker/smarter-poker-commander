#!/usr/bin/env bash
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/freerolls.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")

"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls;'

"${psql[@]}" -c "
  grant usage on schema public to anon, authenticated, service_role;

  create table public.poker_venues (
    id integer primary key,
    name text not null
  );

  create table public.commander_player_sessions (
    id uuid primary key default gen_random_uuid(),
    venue_id integer not null references public.poker_venues(id) on delete cascade,
    check_in_at timestamptz not null default now()
  );

  create table public.commander_freerolls (
    id uuid primary key default gen_random_uuid(),
    venue_id integer not null references public.poker_venues(id) on delete cascade,
    name text not null,
    status text not null default 'qualifying',
    qualification_type text not null default 'cash_hours',
    qualification_period text default 'monthly',
    qualification_threshold numeric default 0,
    prize_pool numeric default 0,
    max_qualifiers integer,
    settings jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create table public.commander_freeroll_qualifications (
    id uuid primary key default gen_random_uuid(),
    freeroll_id uuid not null references public.commander_freerolls(id) on delete cascade,
    player_id uuid,
    player_name text,
    hours_logged numeric default 0,
    points_earned integer default 0,
    tier_label text,
    starting_chips integer default 0,
    bonus_chips integer default 0,
    is_qualified boolean default false,
    qualified_at timestamptz,
    is_alternate boolean not null default false,
    seat_priority integer,
    manually_added boolean default false,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (freeroll_id, player_id)
  );

  create table public.commander_freeroll_attendance (
    qualification_id uuid primary key references public.commander_freeroll_qualifications(id) on delete cascade,
    registered_at timestamptz not null default now(),
    checked_in_at timestamptz
  );

  create table public.commander_tournaments (
    id uuid primary key default gen_random_uuid(),
    venue_id integer not null references public.poker_venues(id) on delete cascade,
    name text,
    status text default 'scheduled'
  );

  create table public.commander_tournament_entries (
    id uuid primary key default gen_random_uuid(),
    tournament_id uuid not null references public.commander_tournaments(id) on delete cascade,
    player_id uuid,
    player_name text,
    current_chips integer,
    status text default 'registered',
    registration_method text,
    registered_at timestamptz,
    addon_taken boolean default false,
    total_invested numeric default 0,
    table_number integer,
    seat_number integer,
    metadata jsonb,
    created_at timestamptz not null default now()
  );

  create table public.commander_comp_balances (
    id uuid primary key default gen_random_uuid(),
    venue_id integer not null references public.poker_venues(id) on delete cascade,
    player_id uuid not null,
    current_balance numeric(12,2) not null default 0,
    lifetime_earned numeric(12,2) not null default 0,
    last_earned_at timestamptz,
    updated_at timestamptz not null default now(),
    unique (venue_id, player_id)
  );

  grant select, insert, update, delete on
    public.poker_venues,
    public.commander_player_sessions,
    public.commander_freerolls,
    public.commander_freeroll_qualifications,
    public.commander_freeroll_attendance,
    public.commander_tournaments,
    public.commander_tournament_entries,
    public.commander_comp_balances
  to service_role;
"

m_phase2='supabase/migrations/20261213210000_commander_freerolls_phase2_suite.sql'
m_rpcs='supabase/migrations/20261213220000_commander_freerolls_phase2_atomic_rpcs.sql'
m_phase3='supabase/migrations/20261213230000_commander_freerolls_phase3_master_suite.sql'

"${psql[@]}" -f "$m_phase2" -f "$m_rpcs" -f "$m_phase3"

for live_migration in "$m_phase2" "$m_phase3"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$live_migration")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done

"${psql[@]}" -f tests/fixtures/freerolls-concurrency-proof.sql

printf '%s\n' 'Passed freerolls batch seeding idempotency, atomic bonus chip awards, points redeem/refund invariants, seat deferral/voucher conversion, and role privilege boundaries.'
