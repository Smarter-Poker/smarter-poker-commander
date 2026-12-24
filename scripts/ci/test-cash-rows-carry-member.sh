#!/usr/bin/env bash
# Real PostgreSQL proves cash rows written inside the database carry the
# venue member as the ledger tag, in the place the API's readers expect.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/cashtag.XXXXXX")"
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
migration='supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql'
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]
# The rebuy and add-on as they are now installed: cash or chips (2026-12-24).
paid='supabase/migrations/20261224190000_commander_rebuy_paid_in_chips.sql'
"${psql[@]}" -f "$paid"
paid_proof="$(sed -n '1s/^-- @live-proof: //p' "$paid")"
[[ "$("${psql[@]}" -c "select $paid_proof")" = t ]]

A=aaaaaaaa-0000-4000-8000-000000000001
B=aaaaaaaa-0000-4000-8000-000000000002
tag() { "${psql[@]}" -c "select public.commander_member_cash_tag($1)"; }
# The helper: a member of this venue, the single member on an account, else nothing.
[[ "$(tag "1, '$A', NULL")" = "[MEMBER:$A]" ]]
[[ "$(tag "1, ' ${A^^} ', NULL")" = "[MEMBER:$A]" ]]
[[ "$(tag "2, '$A', NULL")" = "" ]]
[[ "$(tag "1, 'cccccccc-0000-4000-8000-000000000001', NULL")" = "" ]]
[[ "$(tag "1, 'not-a-uuid', NULL")" = "" ]]
[[ "$(tag "1, NULL, '11111111-0000-4000-8000-000000000001'")" = "[MEMBER:$B]" ]]
[[ "$(tag "1, NULL, '11111111-0000-4000-8000-000000000002'")" = "" ]]
[[ "$(tag "NULL, '$A', NULL")" = "" ]]
# A member id that is not this venue's never falls back to the account.
[[ "$(tag "1, 'cccccccc-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001'")" = "" ]]

T=22222222-0000-4000-8000-000000000001
rebuy() { "${psql[@]}" -c "select public.commander_txn_tournament_rebuy('$1','$T',1000,5,1,1,50,'$2',NULL,'$3')" >/dev/null; }
addon() { "${psql[@]}" -c "select public.commander_txn_tournament_addon('$1','$T',2000,1,25,'$2',NULL,'$3')" >/dev/null; }
note() { "${psql[@]}" -c "select notes from commander_cash_transactions where idempotency_key='$1'"; }
rebuy 33333333-0000-4000-8000-000000000001 Ann r1
addon 33333333-0000-4000-8000-000000000002 Bob a2
rebuy 33333333-0000-4000-8000-000000000003 Cy r3
addon 33333333-0000-4000-8000-000000000004 'Walk Up' a4
# Tag first; the note still ends with "(ID: <entry>)" for the receipt readers.
[[ "$(note r1)" = "[MEMBER:$A] Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)" ]]
[[ "$(note a2)" = "[MEMBER:$B] Tournament Add-on: Bob (ID: 33333333-0000-4000-8000-000000000002)" ]]
[[ "$(note r3)" = "Tournament Rebuy: Cy (ID: 33333333-0000-4000-8000-000000000003)" ]]
[[ "$(note a4)" = "Tournament Add-on: Walk Up (ID: 33333333-0000-4000-8000-000000000004)" ]]
# A replay returns the first row and writes nothing new.
rebuy 33333333-0000-4000-8000-000000000001 Ann r1
[[ "$("${psql[@]}" -c "select count(*) from commander_cash_transactions")" = 4 ]]

# Chips are recorded as chips, cash stays the default, and a card moves nothing.
E3=33333333-0000-4000-8000-000000000003
"${psql[@]}" -c "select public.commander_txn_tournament_rebuy('$E3','$T',1000,5,1,1,50,'Cy',NULL,'chips1','chips')" >/dev/null
"${psql[@]}" -c "select public.commander_txn_tournament_addon('$E3','$T',2000,1,25,'Cy',NULL,'chips2','chips')" >/dev/null
[[ "$("${psql[@]}" -c "select string_agg(idempotency_key || '=' || payment_method, ',' order by idempotency_key) from commander_cash_transactions where idempotency_key in ('r1','a2','chips1','chips2')")" = 'a2=cash,chips1=chips,chips2=chips,r1=cash' ]]
before="$("${psql[@]}" -c "select count(*) from commander_cash_transactions")"
for bad in "'card'" "NULL"; do
  if "${psql[@]}" -c "select public.commander_txn_tournament_rebuy('$E3','$T',1000,5,1,1,50,'Cy',NULL,'bad1',$bad)" >/dev/null 2>&1; then echo "rebuy accepted $bad" >&2; exit 1; fi
  if "${psql[@]}" -c "select public.commander_txn_tournament_addon('33333333-0000-4000-8000-000000000001','$T',2000,1,25,'Ann',NULL,'bad2',$bad)" >/dev/null 2>&1; then echo "add-on accepted $bad" >&2; exit 1; fi
done
[[ "$("${psql[@]}" -c "select count(*) from commander_cash_transactions")" = "$before" ]]
[[ "$("${psql[@]}" -c "select count(*) from pg_proc where proname in ('commander_txn_tournament_rebuy','commander_txn_tournament_addon')")" = 2 ]]

# Pre-registration conversion: the paid buy-in carries the entry's member.
"${psql[@]}" -c "insert into commander_tournament_entries (id,tournament_id,player_id,player_name,status,metadata) values ('44444444-0000-4000-8000-000000000001','$T','11111111-0000-4000-8000-000000000001','Bob','registered','{\"self_registered_at\":\"2026-12-18T00:00:00Z\"}')"
"${psql[@]}" -c "delete from commander_tournament_entries where id='33333333-0000-4000-8000-000000000002'"
"${psql[@]}" <<SQL >/dev/null
SET ROLE service_role;
SELECT public.commander_convert_tournament_preregistration(
  '$T','44444444-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000001',1,
  jsonb_build_object('id','55555555-0000-4000-8000-000000000001','player_id','11111111-0000-4000-8000-000000000001',
    'tournament_id','$T','status','registered','player_name','Bob','payment_method','cash','current_chips',10000,'metadata','{}'::jsonb),
  jsonb_build_object('tournament_id','$T','venue_id',1,'amount',120,'player_name','Bob'));
SQL
[[ "$(note tournament_prereg:44444444-0000-4000-8000-000000000001)" = "[MEMBER:$B] Tournament: Nightly (Buy-In: \$100, Fee: \$20) (ID: 55555555-0000-4000-8000-000000000001)" ]]

# Grants: the helper and the four functions stay server-only.
[[ "$("${psql[@]}" -c "select has_function_privilege('anon','public.commander_member_cash_tag(integer,text,uuid)','execute') or has_function_privilege('authenticated','public.commander_member_cash_tag(integer,text,uuid)','execute') or has_function_privilege('authenticated','public.fn_commander_promo_payout_atomic(integer,text,uuid,text,numeric,text,uuid,integer,uuid,uuid,text,text,jsonb,text,text,date,numeric,jsonb,timestamp with time zone,uuid)','execute')")" = f ]]
[[ "$("${psql[@]}" -c "select has_function_privilege('service_role','public.commander_member_cash_tag(integer,text,uuid)','execute')")" = t ]]
# Backfill of older rows (20261218034319): only rows whose entry resolves to one
# member of the row's venue are tagged, the tag leads, the old note is audited,
# and a second run changes nothing.
"${psql[@]}" <<'SQL'
CREATE TABLE public.backfill_audit (venue_id integer, action text, target_id text, changes jsonb, metadata jsonb);
CREATE FUNCTION public.log_audit_event(p_venue_id integer, p_user_id uuid, p_staff_id uuid, p_actor_type text,
  p_action text, p_action_category text, p_target_type text, p_target_id text, p_changes jsonb, p_metadata jsonb)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.backfill_audit VALUES (p_venue_id, p_action, p_target_id, p_changes, p_metadata); SELECT gen_random_uuid();
$$;
INSERT INTO public.commander_cash_transactions (id, venue_id, notes) VALUES
  ('66666666-0000-4000-8000-000000000001', 1, 'Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)'),
  ('66666666-0000-4000-8000-000000000002', 1, 'Tournament Rebuy: Walk Up (ID: 33333333-0000-4000-8000-000000000004)'),
  ('66666666-0000-4000-8000-000000000003', 2, 'Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)'),
  ('66666666-0000-4000-8000-000000000004', 1, 'Tournament: Nightly (Buy-In: $100, Fee: $20)');
SQL
backfill='supabase/migrations/20261218034319_commander_cash_member_tag_backfill.sql'
"${psql[@]}" -f "$backfill" 2>/dev/null
row() { "${psql[@]}" -c "select notes from commander_cash_transactions where id='66666666-0000-4000-8000-00000000000$1'"; }
[[ "$(row 1)" = "[MEMBER:$A] Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)" ]]
[[ "$(row 2)" = "Tournament Rebuy: Walk Up (ID: 33333333-0000-4000-8000-000000000004)" ]]
[[ "$(row 3)" = "Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)" ]]
[[ "$(row 4)" = "Tournament: Nightly (Buy-In: \$100, Fee: \$20)" ]]
[[ "$("${psql[@]}" -c "select count(*) || ':' || min(changes->'notes'->>'old') from backfill_audit where target_id='66666666-0000-4000-8000-000000000001'")" = "1:Tournament Rebuy: Ann (ID: 33333333-0000-4000-8000-000000000001)" ]]
"${psql[@]}" -f "$backfill" 2>/dev/null
[[ "$("${psql[@]}" -c "select count(*) from backfill_audit")" = 1 ]]
proof="$(sed -n '1s/^-- @live-proof: //p' "$backfill")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]

echo 'Passed member tags on database-written cash rows: venue isolation, account fallback, ambiguity, tag placement, replay, grants and the audited, idempotent backfill.'
