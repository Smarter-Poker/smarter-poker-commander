#!/usr/bin/env bash
# Proof for 20261224033946_commander_session_time_and_payment_settlement.sql:
# +1 Hr lands once per press and a voided Time Billing payment gives back what
# it took, with privileges and the live-proof predicate, on a clean PostgreSQL.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/settle.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
migration=supabase/migrations/20261224033946_commander_session_time_and_payment_settlement.sql
"${psql[@]}" -f tests/fixtures/session-settlement-schema.sql \
  -f supabase/migrations/20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql >/dev/null
"${psql[@]}" -f "$migration" -f "$migration" -f tests/fixtures/session-settlement-proof.sql >/dev/null
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
printf '%s\n' 'Passed session time adds, payment voids, privileges and replays.'
