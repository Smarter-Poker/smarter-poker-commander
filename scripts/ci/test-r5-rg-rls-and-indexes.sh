#!/usr/bin/env bash
# Proves 20261212060000_commander_r5_rls_and_perf_indexes.sql against a real
# scratch PostgreSQL 17 instance:
#   1. Demonstrates BEFORE migration that an authenticated player can DELETE
#      their own self-exclusion and UPDATE their own spending limit, and that
#      the migration's @live-proof predicate is false.
#   2. Installs the migration TWICE (proving idempotency).
#   3. Proves AFTER migration:
#      - authenticated can SELECT only own rows on both RG tables,
#      - authenticated is denied INSERT/UPDATE/DELETE on both RG tables,
#      - anon is denied SELECT/INSERT/UPDATE/DELETE on both RG tables,
#      - PUBLIC/anon/authenticated lack EXECUTE on commander_bump_membership_revision(),
#      - service_role retains full audited write access and trigger execution,
#      - all 23 composite/partial indexes exist in pg_indexes,
#      - the migration's @live-proof predicate evaluates to true.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/r5rls.XXXXXX")
cleanup() {
  if test -r "$scratch/db/postmaster.pid"; then
    "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
export PGOPTIONS="-c client_min_messages=warning"

# Use a private Unix socket when the path fits macOS/Linux sun_path (<= 103 bytes);
# otherwise bind loopback 127.0.0.1 with unix_socket_directories='' so long SSD2
# worktree TMPDIR paths work without touching /tmp.
if (( ${#scratch} + 15 <= 103 )); then
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
else
  port=$(node -e "const n=require('net').createServer();n.listen(0,'127.0.0.1',()=>{console.log(n.address().port);n.close();});")
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='127.0.0.1' -c port=$port -c unix_socket_directories=''" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h 127.0.0.1 -p "$port")
fi

"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;'
"${psql[@]}" -f tests/fixtures/r5-rg-rls-indexes-schema.sql >/dev/null

migration='supabase/migrations/20261212060000_commander_r5_rls_and_perf_indexes.sql'
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" ]] || { echo "Missing @live-proof header in $migration" >&2; exit 1; }

# Before migration: @live-proof MUST be false, and authenticated player CAN bypass RG controls.
before_proof=$("${psql[@]}" -c "SELECT $predicate")
[[ "$before_proof" = f ]] || { echo "Expected @live-proof to be false before migration, got: $before_proof" >&2; exit 1; }

deleted_before=$("${psql[@]}" -c "
  SET ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
  WITH d AS (
    DELETE FROM public.commander_self_exclusions
    WHERE id = 'aaaa0009-0000-4000-8000-000000000009'
    RETURNING id
  )
  SELECT count(*) FROM d;
" | tail -n 1)
[[ "$deleted_before" = 1 ]] || { echo "Pre-migration exploit fixture failed: expected authenticated DELETE=1, got $deleted_before" >&2; exit 1; }

updated_before=$("${psql[@]}" -c "
  SET ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
  WITH u AS (
    UPDATE public.commander_spending_limits
    SET daily_limit = 999999
    WHERE id = 'bbbb0001-0000-4000-8000-000000000001'
    RETURNING id
  )
  SELECT count(*) FROM u;
" | tail -n 1)
[[ "$updated_before" = 1 ]] || { echo "Pre-migration exploit fixture failed: expected authenticated UPDATE=1, got $updated_before" >&2; exit 1; }

# Restore Player A's baseline spending limit before applying the migration.
"${psql[@]}" -c "UPDATE public.commander_spending_limits SET daily_limit = 500 WHERE id = 'bbbb0001-0000-4000-8000-000000000001';"

# Install migration twice to prove strict idempotency.
"${psql[@]}" -f "$migration" >/dev/null
"${psql[@]}" -f "$migration" >/dev/null

# Verify @live-proof is true after installation.
after_proof=$("${psql[@]}" -c "SELECT $predicate")
[[ "$after_proof" = t ]] || { echo "@live-proof false after installing $migration" >&2; exit 1; }

# Run full post-migration invariant proof suite.
"${psql[@]}" -f tests/fixtures/r5-rg-rls-indexes-proof.sql >/dev/null

# Re-confirm @live-proof still evaluates to true after all assertions.
final_proof=$("${psql[@]}" -c "SELECT $predicate")
[[ "$final_proof" = t ]] || { echo "@live-proof false after proof assertions" >&2; exit 1; }

printf '%s\n' 'Passed R5 RG RLS hardening, commander_bump_membership_revision EXECUTE revocation, 23 composite indexes, idempotent reinstall, and @live-proof.'
