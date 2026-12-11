#!/usr/bin/env bash
# Prove the floor sandbox migration, the provisioning script and the probe's
# floor workflow on a private PostgreSQL instance with no TCP listener.
set -euo pipefail
: "${PG_BIN:?Set PG_BIN to the PostgreSQL 17 binaries}"
: "${TMPDIR:?Set TMPDIR to private scratch}"
export PATH="$PG_BIN:$PATH"
scratch=$(mktemp -d "$TMPDIR/floor-sandbox.XXXXXX")
export PGHOST="$scratch" PGUSER=postgres PGDATABASE=floorsandbox
cleanup() {
  if [[ -f "$scratch/data/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/data" -m immediate -w stop >/dev/null
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
initdb -D "$scratch/data" -U postgres -A trust --no-locale --encoding=UTF8 --no-sync >/dev/null
pg_ctl -D "$scratch/data" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null || { cat "$scratch/server.log" >&2; exit 1; }
createdb "$PGDATABASE"
migration=supabase/migrations/20261211203500_commander_floor_sandbox_flag.sql
psql -Xq -v ON_ERROR_STOP=1 \
  -f tests/fixtures/floor-operations-schema.sql \
  -f tests/fixtures/floor-sandbox-schema.sql \
  -f supabase/migrations/20261211000100_commander_floor_operations.sql \
  -f supabase/migrations/20261211022000_commander_floor_staff_transitions.sql \
  -f supabase/migrations/20261208170100_commander_closed_game_frees_its_table.sql \
  -f supabase/migrations/20261211022100_commander_safe_cash_close.sql \
  -f "$migration"
proof=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]] || { echo 'live proof predicate failed' >&2; exit 1; }
# Without the probe account variable the script stops before writing anything.
psql -XAtq -v ON_ERROR_STOP=1 -f scripts/sandbox/provision-floor-sandbox.sql >/dev/null
[[ $(psql -XAtq -c "select count(*) from poker_venues where source='floor_sandbox_probe'") == 0 ]] || { echo 'provisioning wrote without a probe account' >&2; exit 1; }
# An unknown account is refused and nothing is written.
if psql -XAtq -v ON_ERROR_STOP=1 -v probe_email=nobody@example.invalid -f scripts/sandbox/provision-floor-sandbox.sql >/dev/null 2>&1; then
  echo 'provisioning accepted an unknown account' >&2; exit 1
fi
[[ $(psql -XAtq -c "select count(*) from poker_venues where source='floor_sandbox_probe'") == 0 ]] || { echo 'failed provisioning left rows' >&2; exit 1; }
for run in 1 2; do
  psql -XAtq -v ON_ERROR_STOP=1 -v probe_email=PROBE@example.invalid -f scripts/sandbox/provision-floor-sandbox.sql >/dev/null
done
psql -Xq -v ON_ERROR_STOP=1 -f tests/fixtures/floor-sandbox-proof.sql
# The probe's JavaScript guard agrees with the database: it accepts the
# provisioned sandbox and refuses the real room and a mismatched id.
venue=$(psql -XAtq -c "select id from poker_venues where source='floor_sandbox_probe'")
sandbox_audit=$(psql -XAtq -c "select commander_floor_sandbox_audit($venue)")
real_audit=$(psql -XAtq -c "select commander_floor_sandbox_audit(7)")
VENUE="$venue" SANDBOX_AUDIT="$sandbox_audit" REAL_AUDIT="$real_audit" node --input-type=module -e '
  import { evaluateFloorSandboxGuard } from "./src/lib/probe/floorSandboxGuard.mjs";
  const id = process.env.VENUE;
  const sandbox = JSON.parse(process.env.SANDBOX_AUDIT);
  const real = JSON.parse(process.env.REAL_AUDIT);
  const ok = evaluateFloorSandboxGuard({ configuredVenueId: id, sessionVenueId: id, audit: sandbox });
  if (!ok.ok) throw new Error("guard refused the provisioned sandbox: " + ok.reasons.join("; "));
  const realRoom = evaluateFloorSandboxGuard({ configuredVenueId: "7", sessionVenueId: "7", audit: real });
  if (realRoom.ok) throw new Error("guard accepted a real room");
  const wrong = evaluateFloorSandboxGuard({ configuredVenueId: "7", sessionVenueId: id, audit: sandbox });
  if (wrong.ok) throw new Error("guard accepted a mismatched venue id");
'
printf '%s\n' 'Passed floor sandbox flags, provisioning idempotency, the full floor workflow back to baseline, and every refusal.'
