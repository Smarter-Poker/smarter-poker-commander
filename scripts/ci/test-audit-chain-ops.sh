#!/usr/bin/env bash
# Installs the audit hash chain, the export purge and the audit chain
# checkpoint migrations on a scratch PostgreSQL 17 with the production table
# shapes, then proves checkpoint advance, tampered and removed checkpointed
# rows, the nightly alert through fn_ca_raise_drift_incident, the appended
# anchors, the Sunday full walk, grants, and the purge run log. Finishes with
# each migration's own @live-proof predicate.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/auditops.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
export PGOPTIONS="-c client_min_messages=warning"
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
chain='supabase/migrations/20261211203040_commander_audit_hash_chain.sql'
purge='supabase/migrations/20261211203049_commander_purge_expired_exports.sql'
ops='supabase/migrations/20261211221000_commander_audit_chain_checkpoints.sql'
"${psql[@]}" -f tests/fixtures/audit-chain-schema.sql -f tests/fixtures/audit-chain-ops-schema.sql -f "$chain" -f "$purge" -f "$ops" >/dev/null
for installed in "$chain" "$purge" "$ops"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]] || { echo "live-proof false before the proof: $installed" >&2; exit 1; }
done
# Installing the checkpoint migration twice changes nothing.
"${psql[@]}" -f "$ops" >/dev/null
"${psql[@]}" -f tests/fixtures/audit-chain-ops-proof.sql
predicate=$(sed -n '1s/^-- @live-proof: //p' "$ops")
[[ "$("${psql[@]}" -c "select $predicate")" = t ]]
printf '%s\n' 'Passed checkpoint advance, tampered and removed checkpointed rows, sealed history, the nightly alert, anchors, the full walk, grants and the purge run log.'
