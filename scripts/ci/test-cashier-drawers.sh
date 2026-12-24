#!/usr/bin/env bash
# Real PostgreSQL proves the per-cashier drawers: every writer's row lands in the
# right drawer, voids come back out of the right one, and closing waits for sales
# in flight (supabase/migrations/20261218191243_commander_cashier_drawers.sql).
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/drawers.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
connection=(-h "$data")
server_options="-c listen_addresses='' -k '$data'"
if [[ -n "${PG_TEST_TCP_PORT:-}" ]]; then
  connection=(-h 127.0.0.1 -p "$PG_TEST_TCP_PORT")
  server_options="-c listen_addresses='127.0.0.1' -k '' -p '$PG_TEST_TCP_PORT'"
fi
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "$server_options" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres "${connection[@]}")
q() { "${psql[@]}" -c "$1"; }
# A `! command` never trips set -e; this does.
refused() { if "$@" >/dev/null 2>&1; then echo "accepted, but must be refused: $*"; exit 1; fi; }
q 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
# Supabase gives every new public table to these roles; a migration must take it back.
q 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role'
q "CREATE TABLE commander_cash_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer NOT NULL, player_name text NOT NULL DEFAULT 'P', type text NOT NULL, amount numeric NOT NULL, payment_method text, processed_by uuid, notes text, created_at timestamptz DEFAULT now(), voided_at timestamptz, voided_by uuid, idempotency_key text); GRANT ALL ON commander_cash_transactions TO service_role; INSERT INTO commander_cash_transactions (venue_id,type,amount) VALUES (1,'buy_in',5)"
migration=supabase/migrations/20261218191243_commander_cashier_drawers.sql
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$(q "select $proof")" = t ]]

A=a0000000-0000-4000-8000-000000000001; B=a0000000-0000-4000-8000-000000000002; M=a0000000-0000-4000-8000-000000000003
as_service() { "${psql[@]}" -c "SET ROLE service_role" -c "$1"; }
open_drawer() { as_service "insert into commander_cashier_drawers (venue_id,business_date,staff_id,staff_name,opening_cash,opened_by,idempotency_key) values ($1,'2026-12-18','$2','S',500,'$2','$3') returning id"; }
row() { as_service "insert into commander_cash_transactions (venue_id,type,amount,processed_by,drawer_id) values ($1,'buy_in',100,'$2','$M') returning id"; }
home_of() { q "select coalesce(drawer_id::text,'bank')||'|'||coalesce(void_drawer_id::text,'bank') from commander_cash_transactions where id='$1'"; }
void_row() { as_service "update commander_cash_transactions set voided_at=now(), voided_by='$2' where id='$1'"; }
close_to() { as_service "update commander_cashier_drawers set status='$2' where id='$1'"; }

# Rows written before the migration, or by someone with no drawer, are the main bank's.
[[ "$(q "select count(*) from commander_cash_transactions where drawer_id is null")" = 1 ]]
DA="$(open_drawer 1 $A k1)"; DB="$(open_drawer 1 $B k2)"
r1="$(row 1 $A)"; r2="$(row 1 $B)"; r3="$(row 1 $M)"; r4="$(row 2 $A)"
[[ "$(home_of "$r1")" = "$DA|bank" && "$(home_of "$r2")" = "$DB|bank" ]]
# No drawer (and the drawer a writer tried to name is ignored); another room's drawer does not count.
[[ "$(home_of "$r3")" = "bank|bank" && "$(home_of "$r4")" = "bank|bank" ]]
# One drawer per person; the same press twice is one drawer.
refused open_drawer 1 $A k3
refused open_drawer 1 $M k1

# A manager voids A's sale while A is open: it comes back out of A's drawer.
void_row "$r1" $M; [[ "$(home_of "$r1")" = "$DA|$DA" ]]
# After A closes, B's refund of A's sale comes out of B's drawer; a manager with none, out of the bank.
r5="$(row 1 $A)"; r6="$(row 1 $A)"
close_to "$DA" counting
void_row "$r5" $B; [[ "$(home_of "$r5")" = "$DA|$DB" ]]
void_row "$r6" $M; [[ "$(home_of "$r6")" = "$DA|bank" ]]
# No sale lands in a drawer that is being counted; undoing a void clears its drawer.
[[ "$(home_of "$(row 1 $A)")" = "bank|bank" ]]
as_service "update commander_cash_transactions set voided_at=null, voided_by=null where id='$r5'"; [[ "$(home_of "$r5")" = "$DA|bank" ]]

# Bank moves need an open drawer of the same room, and are never edited.
move() { as_service "insert into commander_cashier_drawer_moves (drawer_id,venue_id,amount,staff_id,idempotency_key) values ('$1',$2,$3,'$M','$4')"; }
move "$DB" 1 200 m1
refused move "$DB" 2 200 m2
refused move "$DA" 1 200 m3
refused move "$DB" 1 200 m1
refused as_service "update commander_cashier_drawer_moves set amount=1"
refused as_service "delete from commander_cashier_drawer_moves"
refused as_service "delete from commander_cashier_drawers"

# A closed drawer must carry a count whose variance is arithmetic.
refused as_service "update commander_cashier_drawers set status='closed' where id='$DA'"
refused as_service "update commander_cashier_drawers set status='closed',expected_cash=600,counted_cash=590,variance=0,closed_by='$A',closed_at=now() where id='$DA'"
as_service "update commander_cashier_drawers set status='closed',expected_cash=600,counted_cash=590,variance=-10,closed_by='$A',closed_at=now() where id='$DA'"
open_drawer 1 $A k4 >/dev/null

# Closing waits for a sale in flight, so the sale is in the count.
("${psql[@]}" >/dev/null <<SQL
begin; insert into commander_cash_transactions (venue_id,type,amount,processed_by) values (1,'buy_in',77,'$B'); select pg_sleep(2); commit;
SQL
) & sale=$!
sleep 0.7
[[ "$("${psql[@]}" -c "update commander_cashier_drawers set status='counting' where id='$DB'" -c "select count(*) from commander_cash_transactions where drawer_id='$DB' and amount=77")" = 1 ]]
wait $sale

# Nobody but the service role reads or writes a drawer.
for role in anon authenticated; do
  for t in commander_cashier_drawers commander_cashier_drawer_moves; do
    refused "${psql[@]}" -c "SET ROLE $role" -c "select 1 from $t"
  done
  refused "${psql[@]}" -c "SET ROLE $role" -c "select commander_open_drawer_of(1,'$A')"
done
echo 'Passed cashier drawers: assignment by the database, one per person, voids in and out of a closed drawer, moves, count arithmetic, close waits for a sale, grants.'
