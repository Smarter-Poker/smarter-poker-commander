#!/usr/bin/env bash
# Proves all Comps & Promotions RPCs and live CHECK constraints against a real
# scratch PostgreSQL 17 instance:
#   - 4 hardened comp RPCs (issue_manual_comp, redeem_comps,
#     commander_adjust_member_balances, commander_txn_award_comp)
#   - fn_commander_comp_totals
#   - 3 Phase 4 atomic RPCs (fn_commander_comp_liability_aging,
#     fn_commander_jackpot_ledger_mutate, fn_commander_promo_payout_atomic)
#   - Live CHECK constraints and entry_investment_trigger
#   - Strict Law 10.5 service_role-only EXECUTE authorization (42501 refusal
#     for anon and authenticated)
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/comps-promos.XXXXXX")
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
"${psql[@]}" -f tests/fixtures/comps-and-promotions-schema.sql >/dev/null
"${psql[@]}" -f tests/fixtures/comps-and-promotions-proof.sql >/dev/null
# 2026-12-18: the current promotion payout body (member tag on the cage row).
"${psql[@]}" -f supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql >/dev/null
"${psql[@]}" -f tests/fixtures/promo-payout-member-tag-proof.sql >/dev/null

printf '%s\n' 'Passed comps and promotions PostgreSQL 17 proofs: all 8 RPCs, CHECK constraints, 23505 idempotency conflicts, lifetime clamping vs P0001 refusals, 42501 anon/authenticated refusals, atomic jackpot backup auto-seed + cage + W-2G, atomic high-hand/award pay/void + W-2G cleanup, 1-query aging parity, entry_investment_trigger, and the member tag on promotion payout cage rows.'
