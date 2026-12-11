#!/usr/bin/env bash
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/rewards.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration='supabase/migrations/20261211152000_commander_venue_membership_rewards.sql'
cap_migration='supabase/migrations/20261211190000_commander_rewards_session_cap_and_expired_play.sql'
"${psql[@]}" -f tests/fixtures/venue-membership-rewards.sql -f "$migration" -f tests/fixtures/venue-membership-rewards-proof.sql
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f "$cap_migration" -f tests/fixtures/venue-membership-rewards-cap-proof.sql
for installed in "$migration" "$cap_migration"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done
printf '%s\n' 'Passed venue membership sale separation, eligible play time, expired sessions, session caps, tier thresholds and privileges.'
