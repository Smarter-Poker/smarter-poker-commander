#!/usr/bin/env bash
# Proves atomic prepaid card-time and membership cash settlement against a real
# scratch PostgreSQL 17 instance:
#   - Installs 20261211001000_commander_card_time_receipts.sql
#   - Installs 20261211004000_commander_prepaid_cash_settlement.sql
#   - Installs 20261211010000_commander_membership_cash_settlement.sql
#   - Verifies prepaid purchase, idempotent replay, atomic void, double-void
#     and insufficient-balance refusal, membership purchase, idempotent replay,
#     atomic void restoring prior state, post-mutation void refusal, and
#     strict service_role-only EXECUTE authorization across all settlement RPCs.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/cashier.XXXXXX")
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
"${psql[@]}" \
  -f tests/fixtures/cashier-settlement-schema.sql \
  -f supabase/migrations/20261211001000_commander_card_time_receipts.sql \
  -f supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql \
  -f supabase/migrations/20261211010000_commander_membership_cash_settlement.sql \
  -f supabase/migrations/20261213092100_commander_member_cashier_history.sql >/dev/null

"${psql[@]}" -f tests/fixtures/cashier-settlement-proof.sql >/dev/null

printf '%s\n' 'Passed cashier settlement proofs: atomic prepaid purchase/replay/void, insufficient-balance and double-void refusal, atomic membership purchase/replay/void with prior-state restoration, and service_role-only RPC grants.'
