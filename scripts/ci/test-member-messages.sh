#!/usr/bin/env bash
# Proof for 20261214052317_commander_member_message_log.sql: dedupe, cooldown,
# retry limit, privileges and the live-proof predicate on a clean PostgreSQL.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/member-messages.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration=supabase/migrations/20261214052317_commander_member_message_log.sql
"${psql[@]}" -f "$migration" -f tests/fixtures/member-messages-proof.sql >/dev/null
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
printf '%s\n' 'Passed member text dedupe, cooldown, retry limit and privileges.'
