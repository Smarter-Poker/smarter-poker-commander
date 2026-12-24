#!/usr/bin/env bash
# Real PostgreSQL proves a converted pre-registration files one ledger row per
# payment, all or nothing, and that a caller which sends no legs is unchanged.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/preregleg.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
connection=(-h "$data")
server_options="-c listen_addresses='' -k '$data'"
if [[ -n "${PG_TEST_TCP_PORT:-}" ]]; then
  connection=(-h 127.0.0.1 -p "$PG_TEST_TCP_PORT")
  server_options="-c listen_addresses='127.0.0.1' -k '' -p '$PG_TEST_TCP_PORT'"
fi
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "$server_options" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres "${connection[@]}")
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/cash-rows-carry-member.sql
"${psql[@]}" -f supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql
migration='supabase/migrations/20261223133345_commander_prereg_records_buyin_legs.sql'
"${psql[@]}" -f "$migration"
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]

B=aaaaaaaa-0000-4000-8000-000000000002
P=11111111-0000-4000-8000-000000000001
T=22222222-0000-4000-8000-000000000001
"${psql[@]}" -c "delete from commander_tournament_entries where player_id='$P'"
online() { "${psql[@]}" -c "insert into commander_tournament_entries (id,tournament_id,player_id,player_name,status,metadata) values ('$1','$T','$P','Bob','registered','{\"self_registered_at\":\"2026-12-18T00:00:00Z\"}')"; }
convert() { # online id, paid id, cash json
  "${psql[@]}" -c "set role service_role; select public.commander_convert_tournament_preregistration('$T','$1','$P',1,
    jsonb_build_object('id','$2','player_id','$P','tournament_id','$T','status','registered','player_name','Bob','payment_method','cash','current_chips',10000,'metadata','{}'::jsonb),
    jsonb_build_object('tournament_id','$T','venue_id',1,'player_name','Bob') || '$3'::jsonb)"
}
rows() { "${psql[@]}" -c "select string_agg(concat_ws('|',type,payment_method,trim_scale(amount),notes,idempotency_key), E'\n' order by idempotency_key) from commander_cash_transactions where idempotency_key like 'tournament_prereg:$1%'"; }

# A discounted buy-in paid two ways, and a dealer bonus.
O1=44444444-0000-4000-8000-000000000001; E1=55555555-0000-4000-8000-000000000001
online $O1
legs='[{"kind":"entry","payment_method":"cash","amount":60,"buyin":60,"fee":0},{"kind":"entry","payment_method":"transfer","amount":20,"buyin":0,"fee":20},{"kind":"dealer_bonus","payment_method":"transfer","amount":10}]'
# Refused whole: the listed price moved, the legs do not add up, or they exceed the price.
for bad in "{\"price\":130,\"amount\":90,\"legs\":$legs}" "{\"price\":120,\"amount\":95,\"legs\":$legs}" "{\"amount\":90,\"legs\":$legs}" \
  '{"price":120,"amount":150,"legs":[{"kind":"entry","payment_method":"cash","amount":150,"buyin":130,"fee":20}]}' \
  '{"price":120,"amount":60,"legs":[{"kind":"entry","payment_method":"cash","amount":60,"buyin":50,"fee":20}]}' \
  '{"price":120,"amount":60,"legs":[{"kind":"tip","payment_method":"cash","amount":60}]}'; do
  if convert $O1 $E1 "$bad" >/dev/null 2>&1; then echo "accepted: $bad"; exit 1; fi
done
[[ "$("${psql[@]}" -c "select status from commander_tournament_entries where id='$O1'")" = registered ]]
[[ "$("${psql[@]}" -c "select count(*) from commander_cash_transactions")" = 0 ]]
convert $O1 $E1 "{\"price\":120,\"amount\":90,\"legs\":$legs}" >/dev/null
[[ "$(rows $O1)" = "buy_in|cash|60|[MEMBER:$B] Tournament: Nightly (Buy-In: \$60, Fee: \$0) (ID: $E1)|tournament_prereg:$O1
buy_in|transfer|20|[MEMBER:$B] Tournament: Nightly (Buy-In: \$0, Fee: \$20) (ID: $E1)|tournament_prereg:$O1:2
add_on|transfer|10|[MEMBER:$B] Tournament Dealer Bonus: Nightly (ID: $E1)|tournament_prereg:$O1:3" ]]

# A voucher that covers the whole price: a paid entry and no cash row.
"${psql[@]}" -c "delete from commander_tournament_entries where player_id='$P'"
O2=44444444-0000-4000-8000-000000000002; E2=55555555-0000-4000-8000-000000000002
online $O2
convert $O2 $E2 '{"price":120,"amount":0,"legs":[]}' >/dev/null
[[ "$("${psql[@]}" -c "select status from commander_tournament_entries where id='$E2'")" = registered ]]
[[ -z "$(rows $O2)" ]]

# No legs: exactly the old call and the old row.
"${psql[@]}" -c "delete from commander_tournament_entries where player_id='$P'"
O3=44444444-0000-4000-8000-000000000003; E3=55555555-0000-4000-8000-000000000003
online $O3
convert $O3 $E3 '{"amount":120}' >/dev/null
[[ "$(rows $O3)" = "buy_in|cash|120|[MEMBER:$B] Tournament: Nightly (Buy-In: \$100, Fee: \$20) (ID: $E3)|tournament_prereg:$O3" ]]
# Late registration follows the level: the untouched default stops closing events, and a paused event takes a buy-in.
set_event() { "${psql[@]}" -c "update commander_tournaments set $1 where id='$T'"; }
"${psql[@]}" -c "alter table commander_tournaments alter column late_reg_open set default false"
"${psql[@]}" -c "delete from commander_tournament_entries where player_id='$P'"
O4=44444444-0000-4000-8000-000000000004; E4=55555555-0000-4000-8000-000000000004
online $O4
set_event "status='running', late_reg_open=false"
if convert $O4 $E4 '{"amount":120}' >/dev/null 2>&1; then echo 'Expected the default to refuse a running event' >&2; exit 1; fi
migration='supabase/migrations/20261224102033_commander_late_registration_follows_the_level.sql'
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]
set_event "status='paused', late_reg_open=false"
if convert $O4 $E4 '{"amount":120}' >/dev/null 2>&1; then echo 'An event closed by hand took a buy-in' >&2; exit 1; fi
set_event "late_reg_open=null"
convert $O4 $E4 '{"amount":120}' >/dev/null
[[ "$("${psql[@]}" -c "select status from commander_tournament_entries where id='$E4'")" = registered ]]

echo 'Passed settlement legs, refusal without a partial write, a fully covered entry, and the unchanged call without legs.'
