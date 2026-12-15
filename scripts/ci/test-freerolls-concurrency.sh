#!/usr/bin/env bash
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
if [[ -n "${PG_BIN:-}" ]]; then
  pg="$PG_BIN"
elif [[ -x "/usr/lib/postgresql/17/bin/initdb" ]]; then
  pg="/usr/lib/postgresql/17/bin"
elif [[ -x "/opt/homebrew/opt/postgresql@17/bin/initdb" ]]; then
  pg="/opt/homebrew/opt/postgresql@17/bin"
else
  pg="/usr/lib/postgresql/17/bin"
fi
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
    player_id uuid,
    player_name text,
    check_in_at timestamptz not null default now(),
    check_out_at timestamptz,
    total_time_minutes integer,
    status text default 'active',
    metadata jsonb not null default '{}'::jsonb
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
    status text default 'scheduled',
    max_entries integer,
    settings jsonb not null default '{}'::jsonb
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
m_phase4='supabase/migrations/20261214183836_commander_freerolls_phase4_master_suite.sql'

"${psql[@]}" -f "$m_phase2" -f "$m_rpcs" -f "$m_phase3" -f "$m_phase4"

for live_migration in "$m_phase2" "$m_phase3" "$m_phase4"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$live_migration")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done

"${psql[@]}" -f tests/fixtures/freerolls-concurrency-proof.sql

# Phase 4 Multi-Process Concurrency Proof:
# Launch 12 parallel psql client transactions simultaneously calling commander_freeroll_podium_autoseat
# against a 3-table (assigned_tables: [1, 2, 3], max 6 seats/table) tournament.
pids=()
for idx in 01 02 03 04 05 06 07 08 09 10 11 12; do
  qid="31000000-0000-4000-8000-0000000000${idx}"
  (
    status_out=$("${psql[@]}" -c "SET ROLE service_role; SELECT (public.commander_freeroll_podium_autoseat(101, '10000000-0000-4000-8000-000000000001', '${qid}', '20000000-0000-4000-8000-000000000002', 15000, 6))->>'status';")
    [[ "$status_out" = "ok" ]]
  ) &
  pids+=("$!")
done

for pid in "${pids[@]}"; do
  wait "$pid"
done

# Verify zero duplicate (table_number, seat_number) collisions, balanced 4-4-4 seating across tables 1..3,
# and idempotent 'already_seated' response on re-scan.
"${psql[@]}" -c "
  SET ROLE service_role;
  DO \$\$
  DECLARE
    v_t2 CONSTANT uuid := '20000000-0000-4000-8000-000000000002';
    v_fr1 CONSTANT uuid := '10000000-0000-4000-8000-000000000001';
    v_q_first CONSTANT uuid := '31000000-0000-4000-8000-000000000001';
    v_total integer;
    v_distinct_seats integer;
    v_min_per_table integer;
    v_max_per_table integer;
    v_rescan jsonb;
  BEGIN
    SELECT COUNT(*), COUNT(DISTINCT (table_number, seat_number))
    INTO v_total, v_distinct_seats
    FROM public.commander_tournament_entries
    WHERE tournament_id = v_t2;

    IF v_total <> 12 OR v_distinct_seats <> 12 THEN
      RAISE EXCEPTION 'Expected 12 entries with 12 distinct (table, seat) pairs, got total=%, distinct=%', v_total, v_distinct_seats;
    END IF;

    SELECT MIN(cnt), MAX(cnt)
    INTO v_min_per_table, v_max_per_table
    FROM (
      SELECT table_number, COUNT(*) AS cnt
      FROM public.commander_tournament_entries
      WHERE tournament_id = v_t2
      GROUP BY table_number
    ) t;

    IF v_min_per_table <> 4 OR v_max_per_table <> 4 THEN
      RAISE EXCEPTION 'Expected balanced 4 players per table across 3 tables, got min=%, max=%', v_min_per_table, v_max_per_table;
    END IF;

    v_rescan := public.commander_freeroll_podium_autoseat(101, v_fr1, v_q_first, v_t2, 15000, 6);
    IF v_rescan->>'status' <> 'already_seated' THEN
      RAISE EXCEPTION 'Expected already_seated on repeat podium scan, got %', v_rescan;
    END IF;
  END
  \$\$;
"

printf '%s\n' 'Passed freerolls Phase 2/3/4 batch seeding idempotency, atomic bonus chip awards, points redeem/refund invariants, seat deferral/voucher conversion, session window clamping + open-session accrual, 12-worker parallel podium autoseat zero-collision balance, and role privilege boundaries.'
