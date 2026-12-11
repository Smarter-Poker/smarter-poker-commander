#!/usr/bin/env bash
# Installs the CTR filing tracker migration on a scratch PostgreSQL 17 and
# proves: only a side over $10,000 is recorded, recording is idempotent per
# venue + day + player, the 15-day due date, filing once and only once, the
# frozen filed row, no deletes, venue scoping, the grants, and the
# migration's own @live-proof predicate.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/ctrfilings.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration='supabase/migrations/20261211222000_commander_ctr_filings.sql'
"${psql[@]}" -f "$migration"
# Installing twice changes nothing and does not fail.
"${psql[@]}" -f "$migration"
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f tests/fixtures/ctr-filings-proof.sql
printf '%s\n' 'Passed CTR tracking: thresholds, idempotent recording, due dates, one filing per record, frozen filed rows, no deletes, venue scope and grants.'
