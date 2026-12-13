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
optin_migration='supabase/migrations/20261213064500_commander_rewards_opt_in_and_templates.sql'
monthly_migration='supabase/migrations/20261213064600_commander_monthly_plan_default_30.sql'
"${psql[@]}" -f tests/fixtures/venue-membership-rewards.sql -f "$migration" -f tests/fixtures/venue-membership-rewards-proof.sql
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f "$cap_migration" -f tests/fixtures/venue-membership-rewards-cap-proof.sql
"${psql[@]}" -f "$optin_migration" -f tests/fixtures/venue-membership-rewards-opt-in-proof.sql
"${psql[@]}" -c "alter table public.commander_membership_plans add column price_monthly numeric, add column created_at timestamptz;"
"${psql[@]}" -c "update public.commander_membership_plans set price_monthly = 25, created_at = '2026-02-25 00:00:00+00', updated_at = '2026-02-25 00:00:00+00' where venue_id = 1 and tier = 'monthly';"
"${psql[@]}" -c "insert into public.commander_membership_plans(venue_id, tier, name, is_active, price_monthly, created_at, updated_at) values (2, 'monthly', 'Monthly Membership', true, 25, '2026-02-25 00:00:00+00', '2026-03-01 00:00:00+00');"
"${psql[@]}" -f "$monthly_migration"
"${psql[@]}" -c "do \$\$ begin
  if (select price_monthly from public.commander_membership_plans where venue_id = 1 and tier = 'monthly') <> 30 then
    raise exception 'Untouched default monthly plan was not raised to 30';
  end if;
  if (select price_monthly from public.commander_membership_plans where venue_id = 2 and tier = 'monthly') <> 25 then
    raise exception 'Customized monthly plan was unexpectedly overwritten';
  end if;
end \$\$;"
for installed in "$migration" "$cap_migration" "$optin_migration" "$monthly_migration"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done
printf '%s\n' 'Passed venue membership sale separation, eligible play time, expired sessions, session caps, opt-in templates, $30 monthly default, tier thresholds and privileges.'
