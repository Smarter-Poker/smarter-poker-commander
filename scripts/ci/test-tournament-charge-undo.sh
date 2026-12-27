#!/usr/bin/env bash
# Real PostgreSQL proves a voided rebuy or add-on gives back the seat, the chips
# and the finishing place with the money, and that add-on cash is received once.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/undo.XXXXXX")"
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
q() { "${psql[@]}" -c "$1"; }
is() { local got; got="$(q "$1")"; [[ "$got" = "$2" ]] || { echo "FAILED: $3: expected [$2] got [$got]" >&2; exit 1; }; }
refused() { if q "$1" >/dev/null 2>"$data/err"; then echo "FAILED: accepted: $2" >&2; exit 1; fi; grep -q "$2" "$data/err" || { cat "$data/err" >&2; exit 1; }; }

q 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/cash-rows-carry-member.sql
"${psql[@]}" <<'SQL'
ALTER TABLE public.commander_tournaments ADD starting_chips integer DEFAULT 10000;
ALTER TABLE public.commander_tournament_entries ADD table_number integer, ADD seat_number integer, ADD finish_position integer,
  ADD eliminated_at timestamptz, ADD eliminated_by uuid, ADD payout_amount numeric, ADD payout_status text,
  ADD reentry_of uuid, ADD registered_at timestamptz DEFAULT now();
ALTER TABLE public.commander_cash_transactions ADD voided_at timestamptz, ADD voided_by uuid, ADD void_reason text, ADD drawer_id uuid;
CREATE TABLE public.commander_tables (venue_id integer, tournament_id uuid, table_number integer, max_seats integer, status text DEFAULT 'in_use');
CREATE TABLE public.commander_print_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, tournament_id uuid, table_number integer,
  job_type text, status text, title text, source text, receipt_count integer, payload jsonb, error text);
CREATE TABLE public.commander_cashier_drawers (id uuid PRIMARY KEY, venue_id integer, staff_id uuid, status text);
CREATE FUNCTION public.commander_open_drawer_of(p_venue integer, p_staff uuid) RETURNS uuid LANGUAGE sql AS
  $$ SELECT d.id FROM public.commander_cashier_drawers d WHERE d.venue_id = p_venue AND d.staff_id = p_staff AND d.status = 'open' $$;
CREATE UNIQUE INDEX uq_commander_entries_live_seat ON public.commander_tournament_entries (tournament_id, table_number, seat_number)
  WHERE status IN ('registered','seated','active') AND table_number IS NOT NULL AND seat_number IS NOT NULL;
CREATE UNIQUE INDEX uq_commander_entries_finish_position ON public.commander_tournament_entries (tournament_id, finish_position) WHERE finish_position IS NOT NULL;
SQL
"${psql[@]}" -f supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql
"${psql[@]}" -f supabase/migrations/20261224200813_commander_rebuy_paid_in_chips.sql
"${psql[@]}" -f supabase/migrations/20261224234749_commander_rebuy_takes_a_new_seat.sql
migration="$(ls supabase/migrations/*_commander_tournament_money_undo_and_room_printer.sql)"
"${psql[@]}" -f "$migration"
"${psql[@]}" -f "$migration"
is "select $(sed -n '1s/^-- @live-proof: //p' "$migration")" t 'live proof'

q 'ALTER TABLE commander_tournaments ADD rebuy_amount numeric DEFAULT 50, ADD addon_amount numeric DEFAULT 20; ALTER TABLE commander_tournament_entries ADD total_invested numeric'
fee=supabase/migrations/20261227022500_commander_rebuy_house_fee.sql
"${psql[@]}" -f "$fee"
is "select $(sed -n '1s/^-- @live-proof: //p' "$fee")" t 'fee proof'
q 'CREATE TRIGGER entry_investment_trigger BEFORE INSERT OR UPDATE ON commander_tournament_entries FOR EACH ROW EXECUTE FUNCTION public.calculate_entry_investment()'
T=22222222-0000-4000-8000-000000000001
S=99999999-0000-4000-8000-000000000001
e() { printf '33333333-0000-4000-8000-%012d' "$1"; }
bust() { q "select finish_position from public.commander_claim_finish_position('$1','$T')"; q "select pg_sleep(0.01)" >/dev/null; }
rebuy() { q "select r->'entry'->>'table_number' from public.commander_txn_tournament_rebuy('$1','$T',8000,5,1,1,70,'P','$S','$2','cash',true) r"; }
addon() { q "select r->'entry'->>'current_chips' from public.commander_txn_tournament_addon('$1','$T',3000,1,20,'P','$S','$2','${3:-cash}') r"; }
tx() { q "select id from commander_cash_transactions where idempotency_key='$1'"; }
void() { q "select (r->>'undone')||' '||(r->>'kind') from public.commander_void_tournament_charge(1,'$(tx "$1")','$S','Wrong Player') r"; }
at() { q "select status||' '||coalesce(finish_position,0)||' '||coalesce(table_number,0)||'/'||coalesce(seat_number,0)||' '||current_chips||' '||rebuy_count from commander_tournament_entries where id='$1'"; }
places() { q "select string_agg(right(id::text,2)||':'||finish_position, ' ' order by finish_position) from commander_tournament_entries where finish_position is not null"; }

q "delete from commander_tournament_entries; insert into commander_tables (venue_id,tournament_id,table_number,max_seats) values (1,'$T',1,9),(1,'$T',2,9)"
for n in 11 12 13 14 15 16; do q "insert into commander_tournament_entries (id,tournament_id,player_name,status,table_number,seat_number,current_chips,metadata) values ('$(e $n)','$T','P$n','active',1,$n-10,1000,'{\"verified_at\":\"x\"}')"; done

# Out 5th, back in, voided: out 5th again, the chair free, the money gone.
[[ "$(bust "$(e 11)")" = 6 && "$(bust "$(e 12)")" = 5 ]]
[[ "$(rebuy "$(e 12)" r1)" = 2 ]]
rebuy "$(e 12)" r1 >/dev/null
is "select amount=70 and rebuy_fee=20 from commander_cash_transactions where idempotency_key='r1'" t 'gross charge exactly once'
is "select total_invested=190 and rebuy_fees=20 and rebuy_count=1 from commander_tournament_entries where id='$(e 12)'" t 'investment on replay'
refused "select public.commander_txn_tournament_rebuy('$(e 12)','$T',8000,5,1,1,50,'P','$S','short','cash',true)" 'Rebuy price changed'
[[ "$(void r1)" = 'true rebuy' ]]
[[ "$(at "$(e 12)")" = 'eliminated 5 0/0 0 0' ]] || { at "$(e 12)"; exit 1; }
is "select (voided_at is not null)||' '||void_reason||' '||voided_by from commander_cash_transactions where idempotency_key='r1'" "true Wrong Player $S" 'voided once, with who and why'
is "select total_invested=120 and rebuy_fees=0 from commander_tournament_entries where id='$(e 12)'" t 'fee reversed'
refused "select public.commander_void_tournament_charge(1,'$(tx r1)','$S','again')" 'Already Voided'
is "select rebuy_count from commander_tournament_entries where id='$(e 12)'" 0 'a second void takes nothing more'
refused "select public.commander_void_tournament_charge(2,'$(tx r1)','$S','other room')" 'Not Found'

# Others go out while they are back in: undone, the order is the one that happened.
rebuy "$(e 12)" r2 >/dev/null
bust "$(e 13)" >/dev/null; bust "$(e 14)" >/dev/null
[[ "$(places)" = '14:4 13:5 11:6' ]] || { places; exit 1; }
void r2 >/dev/null
[[ "$(places)" = '14:3 13:4 12:5 11:6' ]] || { places; exit 1; }

# An add-on after the rebuy goes back first; then its chips, its flag and its waiting receipt go too.
rebuy "$(e 12)" r3 >/dev/null
[[ "$(addon "$(e 12)" a1)" = 11000 ]]
is "select amount=20 and rebuy_fee=0 from commander_cash_transactions where idempotency_key='a1'" t 'no fee on add-on'
is "select total_invested=210 and rebuy_fees=20 from commander_tournament_entries where id='$(e 12)'" t 'one fee after add-on'
q "insert into commander_print_jobs (venue_id,job_type,status,payload) values (1,'addon','queued',jsonb_build_object('transaction_id','$(tx a1)')),(1,'addon','queued','{\"transaction_id\":\"other\"}')"
refused "select public.commander_void_tournament_charge(1,'$(tx r3)','$S','x')" 'Void The Add-On First'
is "select voided_at is null from commander_cash_transactions where idempotency_key='r3'" t 'a refused void changes nothing'
[[ "$(void a1)" = 'true addon' ]]
is "select addon_taken||' '||current_chips||' '||(metadata ? 'addon_at') from commander_tournament_entries where id='$(e 12)'" 'false 8000 false' 'the add-on is gone'
is "select string_agg(status, ',' order by status) from commander_print_jobs" 'queued,voided' 'only its own receipt'
# And it can be sold again.
[[ "$(addon "$(e 12)" a2)" = 11000 ]]
void a2 >/dev/null; void r3 >/dev/null

# Pressed for a player still in their seat: their stack, their chair and the dealer's check come back.
q "update commander_tournament_entries set current_chips=4200 where id='$(e 15)'"
rebuy "$(e 15)" r4 >/dev/null
void r4 >/dev/null
[[ "$(at "$(e 15)")" = 'active 0 1/5 4200 0' ]] || { at "$(e 15)"; exit 1; }
is "select metadata->>'verified_at' from commander_tournament_entries where id='$(e 15)'" x 'still checked'
# Their chair was taken meanwhile: they keep the new one, never two in a seat.
rebuy "$(e 15)" r5 >/dev/null
q "insert into commander_tournament_entries (id,tournament_id,player_name,status,table_number,seat_number,current_chips) values ('$(e 20)','$T','P20','active',1,5,1000)"
void r5 >/dev/null
is "select table_number||' '||current_chips from commander_tournament_entries where id='$(e 15)'" '2 4200' 'keeps the new chair'
# Already played out: the money and the count go back, the result stands.
rebuy "$(e 12)" r6 >/dev/null; bust "$(e 12)" >/dev/null
before="$(places)"; [[ "$(void r6)" = 'false rebuy' && "$(places)" = "$before" ]]
is "select rebuy_count from commander_tournament_entries where id='$(e 12)'" 0 'count corrected'
# A place with a prize never moves; the player still gets one nobody holds.
rebuy "$(e 11)" r7 >/dev/null; bust "$(e 16)" >/dev/null
q "update commander_tournament_entries set payout_amount=10 where id='$(e 16)'"
was="$(q "select finish_position from commander_tournament_entries where id='$(e 16)'")"
void r7 >/dev/null
is "select finish_position from commander_tournament_entries where id='$(e 16)'" "$was" 'a prize stays'
is "select count(*) = count(distinct finish_position) from commander_tournament_entries where status='eliminated'" t 'no shared place'
refused "select public.commander_void_tournament_charge(1,(select id from commander_cash_transactions where idempotency_key='zz'),'$S','x')" 'Not Found'

# Add-on cash: chips never wait, cash is received once, into the open drawer.
q "insert into commander_cashier_drawers values ('88888888-0000-4000-8000-000000000001',1,'$S','open')"
q "update commander_tournament_entries set addon_taken=false"
addon "$(e 15)" b1 >/dev/null; addon "$(e 20)" b2 chips >/dev/null
is "select r::text from public.commander_receive_table_cash(1, array['$(tx b1)','$(tx b2)','$(tx r4)']::uuid[], '$S') r" '{"total": 20.00, "received": 1, "drawer_id": "88888888-0000-4000-8000-000000000001"}' 'one cash add-on'
is "select r->>'received' from public.commander_receive_table_cash(1, array['$(tx b1)']::uuid[], '$S') r" 0 'never twice'
is "select drawer_id from commander_cash_transactions where idempotency_key='b1'" 88888888-0000-4000-8000-000000000001 'in the drawer'
is "select r->>'received' from public.commander_receive_table_cash(2, array['$(tx b1)']::uuid[], '$S') r" 0 'not another room'
# Simulate an older fee-free row on an entry that also takes a new rebuy.
q "insert into commander_tournament_entries(id,tournament_id,player_name,status,current_chips,rebuy_count) values ('$(e 18)','$T','Mixed','active',1000,1);
insert into commander_cash_transactions(venue_id,tournament_id,player_name,type,amount,payment_method,idempotency_key,notes) values (1,'$T','Mixed','buy_in',50,'cash','old','Tournament Rebuy: Mixed (ID: $(e 18))')"
same="select public.commander_txn_tournament_rebuy('$(e 18)','$T',8000,5,1,1,70,'Mixed','$S','same','chips',false)"
q "$same" >/dev/null & first=$!
q "$same" >/dev/null & second=$!
wait "$first"; wait "$second"
is "select total_invested=240 and rebuy_fees=20 and rebuy_count=2 from commander_tournament_entries where id='$(e 18)'" t 'concurrent replay bills once'
void old >/dev/null
is "select total_invested=190 and rebuy_fees=20 and rebuy_count=1 from commander_tournament_entries where id='$(e 18)'" t 'legacy void preserves the new fee'
q "update commander_tournaments set buyin_fee=0 where id='$T'; insert into commander_tournament_entries(id,tournament_id,player_name,status,current_chips) values ('$(e 17)','$T','Free','active',1000)"
is "select (r->'transaction'->>'amount')::numeric=50 and (r->'entry'->>'rebuy_fees')::numeric=0 from public.commander_txn_tournament_rebuy('$(e 17)','$T',8000,5,1,1,50,'Free','$S','free','chips',false) r" t 'explicitly fee-free event'
echo 'Passed tournament undo: rebuy, add-on, places, prizes, chairs, receipts, and table cash received once.'
