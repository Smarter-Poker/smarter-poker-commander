#!/usr/bin/env bash
# Installs the export storage migration on a scratch PostgreSQL 17 with the
# production shapes (storage.buckets / storage.objects with RLS and a broad
# permissive policy, commander_export_jobs), proves the private bucket, the
# restrictive policy against anon and authenticated, service_role access, the
# added columns with the old job untouched, that a second install changes
# nothing, and the migration's own @live-proof predicate.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/exportstorage.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls'
migration='supabase/migrations/20261211226000_commander_export_storage.sql'
"${psql[@]}" -f tests/fixtures/export-storage-schema.sql -f "$migration"
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" ]]
[[ "$("${psql[@]}" -c "select $predicate")" = t ]]
before=$("${psql[@]}" -c "select md5(string_agg(t::text, ',' order by id)) from public.commander_export_jobs t")
"${psql[@]}" -f "$migration"
after=$("${psql[@]}" -c "select md5(string_agg(t::text, ',' order by id)) from public.commander_export_jobs t")
[[ "$before" = "$after" ]]
[[ "$("${psql[@]}" -c "select count(*) from storage.buckets where id = 'commander-exports'")" = 1 ]]
[[ "$("${psql[@]}" -c "select $predicate")" = t ]]
out=$("${psql[@]}" -f tests/fixtures/export-storage-proof.sql)
grep -qx 'public-bucket-proof=false' <<<"$out"
printf '%s\n' 'Passed private bucket, restrictive policy against anon and authenticated, service_role access, added columns with the old job untouched, a second install changing nothing, and the @live-proof predicate.'
