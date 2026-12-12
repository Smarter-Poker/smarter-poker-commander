#!/usr/bin/env bash
# Installs the accounting connections migration on a scratch PostgreSQL 17
# with Supabase's default privileges, proves the grants (service_role only),
# RLS, the ciphertext-only token columns, one open post per venue/provider/day,
# retry after failure, a posted record being final, then the migration's own
# @live-proof predicate, and that the migration installs twice.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/accounting.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
export PGOPTIONS="-c client_min_messages=warning"
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration='supabase/migrations/20261211228000_commander_accounting_connections.sql'
"${psql[@]}" -f tests/fixtures/accounting-connections-schema.sql -f "$migration"
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f tests/fixtures/accounting-connections-proof.sql
# Installing again changes nothing and still proves.
"${psql[@]}" -f "$migration"
[[ "$("${psql[@]}" -c "select $predicate")" = t ]]
[[ "$("${psql[@]}" -c "select count(*) from commander_accounting_posts")" = 4 ]]
printf '%s\n' 'Passed accounting grants, RLS, ciphertext-only tokens, one open post per day, retry after failure, final posted records and a repeat install.'
