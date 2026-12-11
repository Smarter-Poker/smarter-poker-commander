#!/usr/bin/env bash
# Installs the TIN status migration on a scratch PostgreSQL 17 with the
# production commander_tax_events shape and proves the column, its check, the
# revoked browser grants and the migration's own @live-proof predicate.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/tin.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration=$(ls supabase/migrations/*_commander_tax_event_tin_status.sql)
"${psql[@]}" -f tests/fixtures/tax-event-tin-status-schema.sql -f "$migration"
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f tests/fixtures/tax-event-tin-status-proof.sql >/dev/null
printf '%s\n' 'Passed TIN status column, check, revoked browser grants and live proof.'
