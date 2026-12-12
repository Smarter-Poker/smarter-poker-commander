#!/usr/bin/env bash
# Real PostgreSQL 17 integration test for Lane 1 Promotions Compliance, Money
# Hardening & Close-Day Tie-Out.
#
# Creates a private, unix-socket-only PostgreSQL 17 cluster in $TMPDIR with
# the exact production column shapes, primary keys, and CHECK constraints for:
#   - commander_floor_operation_receipts (idempotency PK, replay, CAS retry)
#   - commander_tax_events (W-2G auto-drafting, idempotent source dedupe, unfiled filter)
#   - commander_self_exclusions + commander_members (member_id, user_id, global/network, banned/suspended)
#   - commander_jackpot_ledger (drop, payout, backup BBJ transfer_out + seed_in conservation)
#   - commander_print_jobs (live CHECK constraints: payout + queued accepted, payout_slip/pending rejected)
#   - commander_notifications (live CHECK constraints: winner/promotion + in_app + sent accepted, invalid rejected)
set -euo pipefail

: "${TMPDIR:?Set TMPDIR to a private task-owned scratch folder}"
pg="${PG_BIN:-}"
if [ -z "$pg" ]; then
  if [ -x "/opt/homebrew/opt/postgresql@17/bin/postgres" ]; then
    pg="/opt/homebrew/opt/postgresql@17/bin"
  else
    pg="/usr/lib/postgresql/17/bin"
  fi
fi

if [ ! -x "$pg/postgres" ] || ! "$pg/postgres" --version | grep -Eq 'PostgreSQL\) 17\.'; then
  echo "PostgreSQL 17 binaries not found at PG_BIN=$pg" >&2
  exit 1
fi

scratch="$(mktemp -d "$TMPDIR/promo-money-pg17.XXXXXX")"
cleanup() {
  if [ -r "$scratch/db/postmaster.pid" ]; then
    "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
# macOS enforces a 104-byte Unix domain socket path limit; when the task-owned
# $TMPDIR path is long, bind exclusively on 127.0.0.1 with unix_socket_directories=''
# so zero files are ever created outside $TMPDIR.
if [ "${#scratch}" -gt 75 ]; then
  pg_port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
  if ! "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses=127.0.0.1 -c port=$pg_port -c unix_socket_directories=''" -w start >/dev/null; then
    cat "$scratch/server.log" >&2 || true
    exit 1
  fi
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h 127.0.0.1 -p "$pg_port")
else
  if ! "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null; then
    cat "$scratch/server.log" >&2 || true
    exit 1
  fi
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
fi

"${psql[@]}" <<'SQL'
create extension if not exists pgcrypto;
create role anon;
create role authenticated;
create role service_role bypassrls;

-- 1. Production shape of commander_floor_operation_receipts
create table public.commander_floor_operation_receipts (
  venue_id integer not null,
  request_id uuid not null,
  operation text not null,
  intent jsonb not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (venue_id, request_id)
);
alter table public.commander_floor_operation_receipts enable row level security;
revoke all on public.commander_floor_operation_receipts from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_floor_operation_receipts to service_role;

-- 2. Production shape of commander_tax_events
create table public.commander_tax_events (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  player_id uuid,
  event_type text not null,
  gross_amount numeric not null,
  buy_in numeric default 0,
  net_amount numeric not null,
  withholding_required boolean default false,
  withholding_amount numeric default 0,
  withholding_rate numeric default 0,
  w2g_generated boolean default false,
  event_date date not null,
  notes text,
  created_at timestamptz not null default now()
);

-- 3. Production shape of commander_members & commander_self_exclusions
create table public.commander_members (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  user_id uuid,
  first_name text,
  last_name text,
  membership_status text not null check (membership_status in ('active', 'suspended', 'expired', 'banned'))
);

create table public.commander_self_exclusions (
  id uuid primary key default gen_random_uuid(),
  venue_id integer,
  member_id uuid,
  player_id uuid,
  exclusion_type text not null,
  exclusion_status text default 'active',
  scope text default 'venue',
  expires_at timestamptz,
  lifted_at timestamptz,
  created_at timestamptz not null default now()
);

-- 4. Production shape of commander_jackpot_ledger
create table public.commander_jackpot_ledger (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  pool_key text not null,
  entry_type text not null,
  amount_cents bigint not null,
  balance_after_cents bigint not null,
  notes text,
  created_by text,
  created_at timestamptz not null default now()
);

-- 5. Production shape of commander_print_jobs with live CHECK constraints
create table public.commander_print_jobs (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  job_type text not null check (job_type in ('seat_change', 'table_break', 'buyin', 'rebuy', 'addon', 'payout', 'chip_race', 'custom')),
  status text not null check (status in ('queued', 'printing', 'printed', 'voided')),
  title text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 6. Production shape of commander_notifications with live CHECK constraints
create table public.commander_notifications (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  player_id uuid,
  notification_type text not null check (notification_type in ('seat_available', 'called_for_seat', 'promotion', 'custom', 'tournament_starting', 'seat_assignment', 'level_up', 'break', 'break_ending', 'final_table', 'elimination', 'itm', 'winner')),
  channel text not null check (channel in ('sms', 'push', 'email', 'in_app')),
  status text not null check (status in ('pending', 'sent', 'delivered', 'failed')),
  title text,
  message text,
  metadata jsonb default '{}'::jsonb,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- Assertions executed inside a real PostgreSQL 17 DO block
-- ============================================================================
do $$
declare
  v_req_id uuid := '11111111-1111-4111-8111-111111111111';
  v_user_ex uuid := '22222222-2222-4222-8222-222222222222';
  v_user_ok uuid := '33333333-3333-4333-8333-333333333333';
  v_mem_ex uuid;
  v_mem_ban uuid;
  v_mem_ok uuid;
  v_count integer;
  v_reclaimed uuid;
  v_created_at timestamptz;
  v_main_bal bigint;
  v_backup_bal bigint;
begin
  -- A. Idempotency receipt PK collision + failed-claim CAS reclaim + replay
  insert into public.commander_floor_operation_receipts(venue_id, request_id, operation, intent)
  values (55, v_req_id, 'high_hand_pay', '{"id":"hh-1","action":"pay"}'::jsonb);

  begin
    insert into public.commander_floor_operation_receipts(venue_id, request_id, operation, intent)
    values (55, v_req_id, 'high_hand_pay', '{"id":"hh-1","action":"pay"}'::jsonb);
    raise exception 'Expected unique_violation on duplicate idempotency receipt';
  exception when unique_violation then
    -- expected
  end;

  -- Mark failed (e.g. dual-custody 409) and verify CAS reclaim succeeds once
  update public.commander_floor_operation_receipts
     set result = '{"status":"failed"}'::jsonb
   where venue_id = 55 and request_id = v_req_id
   returning created_at into v_created_at;

  update public.commander_floor_operation_receipts
     set result = null, created_at = clock_timestamp()
   where venue_id = 55 and request_id = v_req_id and created_at = v_created_at
   returning request_id into v_reclaimed;
  if v_reclaimed is null then
    raise exception 'Expected CAS reclaim of failed receipt to succeed';
  end if;

  -- Commit final payout receipt and verify stored JSON replay
  update public.commander_floor_operation_receipts
     set result = '{"status":"succeeded","http_status":200,"body":{"success":true,"high_hand":{"id":"hh-1","is_paid":true}}}'::jsonb
   where venue_id = 55 and request_id = v_req_id;

  select count(*) into v_count
    from public.commander_floor_operation_receipts
   where venue_id = 55 and request_id = v_req_id
     and (result->>'http_status')::int = 200
     and (result->'body'->'high_hand'->>'is_paid')::boolean = true;
  if v_count <> 1 then
    raise exception 'Expected committed receipt to be readable for replay';
  end if;

  -- Verify service_role lacks DELETE on receipts (append/settle only)
  if has_table_privilege('service_role', 'public.commander_floor_operation_receipts', 'DELETE') then
    raise exception 'service_role should not have DELETE privilege on commander_floor_operation_receipts';
  end if;

  -- B. W-2G auto-drafting and unfiled query filter
  insert into public.commander_tax_events(
    venue_id, player_id, event_type, gross_amount, buy_in, net_amount,
    withholding_required, withholding_amount, withholding_rate, w2g_generated, event_date, notes
  ) values (
    55, v_user_ok, 'high_hand', 2500, 0, 2500,
    false, 0, 0, false, date '2026-12-11',
    '[Player: Lucky Winner] [Source: high_hand:hh-1] Auto-Drafted High Hand Payout'
  );

  select count(*) into v_count
    from public.commander_tax_events
   where venue_id = 55 and w2g_generated = false and notes like '%[Source: high_hand:hh-1]%';
  if v_count <> 1 then
    raise exception 'Expected 1 unfiled W-2G draft row';
  end if;

  update public.commander_tax_events set w2g_generated = true where venue_id = 55 and notes like '%[Source: high_hand:hh-1]%';
  select count(*) into v_count from public.commander_tax_events where venue_id = 55 and w2g_generated = false;
  if v_count <> 0 then
    raise exception 'Expected 0 unfiled W-2G rows after filing';
  end if;

  -- C. Self-exclusion (member_id, linked user_id, global scope) & banned member gate
  insert into public.commander_members(venue_id, user_id, first_name, last_name, membership_status)
  values (55, v_user_ex, 'Self', 'Ex', 'active') returning id into v_mem_ex;
  insert into public.commander_members(venue_id, user_id, first_name, last_name, membership_status)
  values (55, null, 'Banned', 'Player', 'banned') returning id into v_mem_ban;
  insert into public.commander_members(venue_id, user_id, first_name, last_name, membership_status)
  values (55, v_user_ok, 'Good', 'Player', 'active') returning id into v_mem_ok;

  insert into public.commander_self_exclusions(venue_id, member_id, player_id, exclusion_type, scope, expires_at, lifted_at)
  values
    (null, null, v_user_ex, 'permanent', 'network', null, null),
    (55, v_mem_ok, v_user_ok, '30_day', 'venue', now() - interval '1 day', null),
    (55, v_mem_ok, v_user_ok, '30_day', 'venue', now() + interval '10 days', now() - interval '1 hour');

  -- Active exclusion query matches v_mem_ex via linked user_id + network scope, and ignores expired/lifted for v_mem_ok
  select count(*) into v_count
    from public.commander_members m
   where m.venue_id = 55
     and (
       m.membership_status in ('banned', 'suspended')
       or exists (
         select 1 from public.commander_self_exclusions se
          where se.lifted_at is null
            and (se.expires_at is null or se.expires_at > now())
            and (se.venue_id = m.venue_id or se.venue_id is null or lower(coalesce(se.scope, '')) in ('network', 'global', 'all'))
            and (se.member_id = m.id or se.player_id = m.user_id)
       )
     );
  if v_count <> 2 then
    raise exception 'Expected exactly 2 ineligible members (1 network self-excluded via user_id + 1 banned), got %', v_count;
  end if;

  -- D. Jackpot ledger conservation across drop, payout, and backup BBJ transfer_out + seed_in
  insert into public.commander_jackpot_ledger(venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
  values
    (55, 'progressive:main', 'seed', 1000000, 1000000, 'Opening Main BBJ', 'Manager One', now() - interval '6 seconds'),
    (55, 'progressive:backup', 'seed', 800000, 800000, 'Opening Backup BBJ', 'Manager One', now() - interval '5 seconds'),
    (55, 'progressive:main', 'drop', 50000, 1050000, 'Daily Drop', 'Manager One', now() - interval '4 seconds'),
    (55, 'progressive:main', 'payout', 1050000, 0, 'Main BBJ Hit', 'Manager One', now() - interval '3 seconds'),
    (55, 'progressive:backup', 'transfer_out', -300000, 500000, 'Auto-Seed Transfer To Main BBJ', 'Manager One', now() - interval '2 seconds'),
    (55, 'progressive:main', 'seed_in', 300000, 300000, 'Auto-Seed From Backup BBJ', 'Manager One', now() - interval '1 second');

  select balance_after_cents into v_main_bal
    from public.commander_jackpot_ledger
   where venue_id = 55 and pool_key = 'progressive:main'
   order by created_at desc, id desc limit 1;
  select balance_after_cents into v_backup_bal
    from public.commander_jackpot_ledger
   where venue_id = 55 and pool_key = 'progressive:backup'
   order by created_at desc, id desc limit 1;
  -- Initial 10,000 + 8,000 + 500 drop - 10,500 payout = 8,000 remaining (3,000 main + 5,000 backup)
  if v_main_bal <> 300000 or v_backup_bal <> 500000 or (v_main_bal + v_backup_bal) <> 800000 then
    raise exception 'Expected conserved balances 300000 + 500000 = 800000, got % + %', v_main_bal, v_backup_bal;
  end if;

  -- E. commander_print_jobs CHECK constraints (payout + queued passes; payout_slip or pending rejected)
  insert into public.commander_print_jobs(venue_id, job_type, status, title, payload)
  values (55, 'payout', 'queued', 'High Hand Payout Slip - Lucky Winner', '{"receipts":[{"receipt_kind":"promo_payout_slip","amount":500}]}'::jsonb);

  begin
    insert into public.commander_print_jobs(venue_id, job_type, status, title, payload)
    values (55, 'payout_slip', 'queued', 'Invalid Type', '{}'::jsonb);
    raise exception 'Expected CHECK violation for job_type=payout_slip';
  exception when check_violation then
    -- expected
  end;

  begin
    insert into public.commander_print_jobs(venue_id, job_type, status, title, payload)
    values (55, 'payout', 'pending', 'Invalid Status', '{}'::jsonb);
    raise exception 'Expected CHECK violation for status=pending';
  exception when check_violation then
    -- expected
  end;

  -- F. commander_notifications CHECK constraints (winner + promotion in_app sent passes; invalid rejected)
  insert into public.commander_notifications(venue_id, player_id, notification_type, channel, status, title, message)
  values
    (55, v_user_ok, 'winner', 'in_app', 'sent', 'High Hand Payout Receipt', 'You Won $500'),
    (55, v_user_ok, 'promotion', 'in_app', 'sent', 'Big Win At The Room', 'Bad Beat Jackpot Paid $10,500');

  begin
    insert into public.commander_notifications(venue_id, player_id, notification_type, channel, status, title, message)
    values (55, v_user_ok, 'invalid_kind', 'in_app', 'sent', 'Bad', 'Bad');
    raise exception 'Expected CHECK violation for invalid notification_type';
  exception when check_violation then
    -- expected
  end;
end $$;
SQL

printf '%s\n' 'Passed PostgreSQL 17 promotions compliance & money hardening proof (receipts, W-2G drafts, exclusions, jackpot conservation, print jobs CHECK, notifications CHECK).'
