#!/usr/bin/env bash
# Installs the audit hash chain and export purge migrations on a scratch
# PostgreSQL 17 with the production table shapes, proves backfill, insert,
# tamper and missing-link detection, concurrent writers, grants and the purge,
# then checks each migration's own @live-proof predicate.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/auditchain.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
chain='supabase/migrations/20261211210000_commander_audit_hash_chain.sql'
purge='supabase/migrations/20261211211000_commander_purge_expired_exports.sql'
"${psql[@]}" -f tests/fixtures/audit-chain-schema.sql -f "$chain" -f "$purge"
for installed in "$chain" "$purge"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done
"${psql[@]}" -f tests/fixtures/audit-chain-proof.sql
PG_BIN="$pg" PSQL_SOCKET="$scratch" node tests/fixtures/audit-chain-races.mjs
printf '%s\n' 'Passed sealed history with no audit row changed, inserts, tamper and gap detection, time zones, grants, concurrent writers and the expired export purge.'
