#!/usr/bin/env bash
# Proves atomic prepaid card-time, membership cash settlement, paid member
# enrollment, profile email lookup, and R7 invite/constraint hardening against
# a real scratch PostgreSQL 17 instance:
#   - Installs 20261211001000_commander_card_time_receipts.sql
#   - Installs 20261211004000_commander_prepaid_cash_settlement.sql
#   - Installs 20261211010000_commander_membership_cash_settlement.sql
#   - Installs 20261213092100_commander_member_cashier_history.sql
#   - Installs 20261213013913_commander_member_enrollment_and_invites.sql
#   - Installs 20261213021029_commander_enroll_member_idempotency_hardening.sql
#   - Installs 20261213031334_commander_enrollment_hardening_v2.sql
#   - Installs 20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql
#   - Verifies prepaid purchase/replay/void, membership purchase/replay/void,
#     paid enrollment + replay + 23505 key reuse + suppressed-phone/signup replay,
#     commander_find_profile_by_email (profiles + auth.users fallback + horse
#     exclusion), updated commander_void_membership_purchase resetting
#     membership_active/membership_expires_at, commander_member_invites RLS/grants
#     (including service_role DELETE), hot index + CHECK constraints, and
#     @live-proof predicates.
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

# Extend clean-room schema for member enrollment, profile lookup, member invites,
# and Round 7 migration 20261213170000.
"${psql[@]}" >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY,
  email text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY,
  email text,
  username text,
  display_name text,
  full_name text,
  first_name text,
  last_name text,
  avatar_url text,
  birthday date,
  birth_year integer,
  is_horse boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.poker_venues (
  id integer PRIMARY KEY,
  name text,
  commander_enabled boolean DEFAULT true
);
INSERT INTO public.poker_venues (id, name, commander_enabled)
VALUES (1, 'Club One', true), (2, 'Club Two', true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.commander_members
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS qr_code text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS date_of_birth date,
  ADD COLUMN IF NOT EXISTS id_type text,
  ADD COLUMN IF NOT EXISTS id_number text,
  ADD COLUMN IF NOT EXISTS id_state text,
  ADD COLUMN IF NOT EXISTS id_expiry date,
  ADD COLUMN IF NOT EXISTS photo_url text,
  ADD COLUMN IF NOT EXISTS address jsonb,
  ADD COLUMN IF NOT EXISTS membership_active boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS membership_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS member_type text DEFAULT 'player',
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS created_by uuid;

ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS desk_customization jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

ALTER TABLE public.commander_table_sessions
  ADD COLUMN IF NOT EXISTS table_number integer,
  ADD COLUMN IF NOT EXISTS seat_number integer,
  ADD COLUMN IF NOT EXISTS status text,
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

CREATE TABLE IF NOT EXISTS public.commander_tables (
  id uuid PRIMARY KEY,
  venue_id integer,
  table_number integer,
  max_seats integer DEFAULT 9,
  current_game_id uuid,
  status text DEFAULT 'available',
  mode text DEFAULT 'inactive',
  table_purpose text,
  tournament_id uuid,
  game_type text,
  stakes text,
  player_count integer DEFAULT 0,
  occupied_seats integer DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.commander_games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  table_id uuid,
  game_type text,
  stakes text,
  max_players integer,
  current_players integer,
  status text,
  started_at timestamptz,
  closed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.commander_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid,
  seat_number integer,
  player_id uuid,
  player_name text,
  status text,
  buyin_amount integer,
  seated_at timestamptz,
  session_id uuid,
  created_at timestamptz DEFAULT now(),
  away_since timestamptz,
  UNIQUE (game_id, seat_number)
);

CREATE TABLE IF NOT EXISTS public.commander_table_seats (
  venue_id bigint,
  table_number integer,
  seat_number integer,
  status text,
  member_id uuid,
  player_name text,
  seated_at timestamptz,
  away_since timestamptz,
  away_status text,
  missed_blinds integer,
  PRIMARY KEY (venue_id, table_number, seat_number)
);

CREATE TABLE IF NOT EXISTS public.commander_waitlist_closed_games (
  venue_id integer NOT NULL,
  game_key text[] NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, game_key)
);

CREATE OR REPLACE FUNCTION public.fn_sms_number_is_suppressed(p_phone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(trim(p_phone), '') = '+15550009999'
$$;

INSERT INTO public.commander_membership_plans (
  id, venue_id, name, tier, is_active, price_daily, price_weekly, price_monthly, price_yearly
)
VALUES
  ('20000000-0000-4000-8000-000000000005', 1, 'Annual Pass', 'YEARLY', true, NULL, NULL, NULL, 120),
  ('20000000-0000-4000-8000-000000000006', 1, 'Earned Gold', 'gold', true, NULL, NULL, 50, NULL);

GRANT ALL ON public.poker_venues TO service_role;
SQL

"${psql[@]}" \
  -f supabase/migrations/20261213013913_commander_member_enrollment_and_invites.sql \
  -f supabase/migrations/20261213021029_commander_enroll_member_idempotency_hardening.sql \
  -f supabase/migrations/20261213031334_commander_enrollment_hardening_v2.sql >/dev/null

# Pre-R7 check: service_role lacks DELETE on commander_member_invites and R7 @live-proof is false.
r7_migration='supabase/migrations/20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql'
r7_proof=$(sed -n '1s/^-- @live-proof: //p' "$r7_migration")
[[ -n "$r7_proof" ]] || { echo "Missing @live-proof header in $r7_migration" >&2; exit 1; }
[[ "$("${psql[@]}" -c "SELECT has_table_privilege('service_role','public.commander_member_invites','DELETE')")" = f ]] || {
  echo "Expected service_role DELETE privilege to be false before R7 migration" >&2; exit 1;
}
[[ "$("${psql[@]}" -c "SELECT $r7_proof")" = f ]] || {
  echo "Expected R7 @live-proof to be false before installing $r7_migration" >&2; exit 1;
}

# Install R7 migration TWICE to prove strict idempotency.
"${psql[@]}" -f "$r7_migration" >/dev/null
"${psql[@]}" -f "$r7_migration" >/dev/null

# Verify @live-proof for all four overnight + R7 migrations.
for m in \
  supabase/migrations/20261213013913_commander_member_enrollment_and_invites.sql \
  supabase/migrations/20261213021029_commander_enroll_member_idempotency_hardening.sql \
  supabase/migrations/20261213031334_commander_enrollment_hardening_v2.sql \
  "$r7_migration"; do
  pred=$(sed -n '1s/^-- @live-proof: //p' "$m")
  [[ -n "$pred" && "$("${psql[@]}" -c "SELECT $pred")" = t ]] || {
    echo "@live-proof failed for $m" >&2; exit 1;
  }
done

# Prove paid member enrollment, idempotent replay, 23505 key reuse,
# commander_find_profile_by_email, updated commander_void_membership_purchase,
# commander_member_invites RLS/grants/DELETE, and validated constraints.
"${psql[@]}" >/dev/null <<'SQL'
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'FAILED: %', what;
  END IF;
END $$;

-- Seed profiles and auth.users for commander_find_profile_by_email tests.
INSERT INTO public.profiles (id, email, username, display_name, full_name, first_name, last_name, is_horse, created_at)
VALUES
  ('aaaa0001-0000-4000-8000-000000000001', 'Alice@Example.com', 'alice', 'Alice', 'Alice Player', 'Alice', 'Player', false, now() - interval '2 days'),
  ('aaaa0002-0000-4000-8000-000000000002', NULL, 'authonly', 'AuthOnly', 'Auth Only', 'Auth', 'Only', false, now() - interval '1 day'),
  ('aaaa0003-0000-4000-8000-000000000003', 'horse1@example.com', 'horse1', 'Horse One', 'Horse One', 'Horse', 'One', true, now() - interval '3 days'),
  ('aaaa0004-0000-4000-8000-000000000004', NULL, 'horse2', 'Horse Two', 'Horse Two', 'Horse', 'Two', true, now() - interval '3 days'),
  ('aaaa0005-0000-4000-8000-000000000005', 'shared@example.com', 'sharedhorse', 'Shared Horse', 'Shared Horse', 'Shared', 'Horse', true, now() - interval '5 days'),
  ('aaaa0006-0000-4000-8000-000000000006', 'shared@example.com', 'sharedhuman', 'Shared Human', 'Shared Human', 'Shared', 'Human', false, now() - interval '1 day');

INSERT INTO auth.users (id, email, created_at)
VALUES
  ('aaaa0002-0000-4000-8000-000000000002', 'AuthOnly@Example.com', now() - interval '1 day'),
  ('aaaa0004-0000-4000-8000-000000000004', 'horse2@example.com', now() - interval '3 days');

SET ROLE service_role;

-- 1. commander_find_profile_by_email: profiles match, auth.users fallback, horse exclusion.
DO $$
DECLARE
  v_id uuid;
  v_cnt integer;
BEGIN
  SELECT id INTO v_id FROM public.commander_find_profile_by_email('  alice@example.com  ');
  PERFORM pg_temp.check(v_id = 'aaaa0001-0000-4000-8000-000000000001'::uuid, 'finds human profile by profiles.email case-insensitively');

  SELECT id INTO v_id FROM public.commander_find_profile_by_email('authonly@example.com');
  PERFORM pg_temp.check(v_id = 'aaaa0002-0000-4000-8000-000000000002'::uuid, 'falls back to auth.users.email when profiles.email is NULL');

  SELECT count(*) INTO v_cnt FROM public.commander_find_profile_by_email('horse1@example.com');
  PERFORM pg_temp.check(v_cnt = 0, 'excludes AI horse in profiles.email lookup');

  SELECT count(*) INTO v_cnt FROM public.commander_find_profile_by_email('horse2@example.com');
  PERFORM pg_temp.check(v_cnt = 0, 'excludes AI horse in auth.users.email fallback');

  SELECT id INTO v_id FROM public.commander_find_profile_by_email('shared@example.com');
  PERFORM pg_temp.check(v_id = 'aaaa0006-0000-4000-8000-000000000006'::uuid, 'skips horse and returns human when email overlaps');

  SELECT count(*) INTO v_cnt FROM public.commander_find_profile_by_email('   ');
  PERFORM pg_temp.check(v_cnt = 0, 'returns 0 rows for blank email');
END $$;

-- 2. commander_enroll_member_with_payment + replay + 23505 + updated void resetting membership_active/membership_expires_at.
DO $$
DECLARE
  v_plan_week   uuid := '20000000-0000-4000-8000-000000000001';
  v_plan_yearly uuid := '20000000-0000-4000-8000-000000000005';
  v_plan_gold   uuid := '20000000-0000-4000-8000-000000000006';
  v_actor       uuid := '90000000-0000-4000-8000-000000000001';
  v_op1         uuid := '60000000-0000-4000-8000-000000000001';
  v_op2         uuid := '60000000-0000-4000-8000-000000000002';
  v_op3         uuid := '60000000-0000-4000-8000-000000000003';
  v_op_renew    uuid := '60000000-0000-4000-8000-000000000004';
  v_member_json jsonb;
  v_res1        jsonb;
  v_rep1        jsonb;
  v_rep_user    jsonb;
  v_void1       jsonb;
  v_void2       jsonb;
  v_res2        jsonb;
  v_res3        jsonb;
  v_rep3        jsonb;
  v_renew       jsonb;
  v_renew_void  jsonb;
  v_m1          uuid;
  v_tx1         uuid;
  v_m3          uuid;
  v_renew_mem   uuid := '10000000-0000-4000-8000-000000000099';
  v_future_exp  timestamptz := now() + interval '10 days';
  v_invite_id   uuid;
  v_valid_hash  text := repeat('a', 64);
BEGIN
  v_member_json := jsonb_build_object(
    'first_name', 'Taylor',
    'last_name', 'Enroll',
    'member_number', 'ENR-1001',
    'qr_code', 'QR-ENR-1001',
    'email', 'taylor.enroll@example.com',
    'phone', '+15551234567'
  );

  -- Earned tier ('gold') cannot be purchased.
  BEGIN
    PERFORM public.commander_enroll_member_with_payment(
      1, v_member_json, v_plan_gold, 50, 'cash', v_actor, 'Cashier', gen_random_uuid(), DATE '2026-12-13', 'America/Chicago'
    );
    RAISE EXCEPTION 'FAILED: earned status tier was accepted for paid enrollment';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Missing email rejected.
  BEGIN
    PERFORM public.commander_enroll_member_with_payment(
      1, v_member_json - 'email', v_plan_week, 25, 'cash', v_actor, 'Cashier', gen_random_uuid(), DATE '2026-12-13', 'America/Chicago'
    );
    RAISE EXCEPTION 'FAILED: enrollment without email was accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Paid enrollment creates member, cash tx (:enroll_ key), and link row atomically.
  v_res1 := public.commander_enroll_member_with_payment(
    1, v_member_json, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-13', 'America/Chicago'
  );
  v_m1 := (v_res1->>'member_id')::uuid;
  v_tx1 := (v_res1#>>'{transaction,id}')::uuid;
  PERFORM pg_temp.check((v_res1->>'replayed')::boolean = false, 'initial enrollment sets replayed=false');
  PERFORM pg_temp.check(v_res1#>>'{transaction,idempotency_key}' = 'cashier:1:enroll_' || v_op1, 'enrollment uses :enroll_ idempotency namespace');
  PERFORM pg_temp.check(
    (SELECT membership_tier = 'weekly' AND membership_status = 'active' AND membership_active IS TRUE
            AND membership_expires IS NOT NULL AND membership_expires_at = membership_expires
     FROM public.commander_members WHERE id = v_m1),
    'enrolled member has active tier, membership_active=true, and matching membership_expires_at'
  );

  -- Exact idempotent replay returns same member and tx without duplicating rows.
  v_rep1 := public.commander_enroll_member_with_payment(
    1, v_member_json, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-13', 'America/Chicago'
  );
  PERFORM pg_temp.check((v_rep1->>'replayed')::boolean = true, 'enrollment replay returns replayed=true');
  PERFORM pg_temp.check((v_rep1->>'member_id')::uuid = v_m1, 'enrollment replay returns identical member_id');
  PERFORM pg_temp.check((v_rep1#>>'{transaction,id}')::uuid = v_tx1, 'enrollment replay returns identical transaction id');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_members WHERE member_number = 'ENR-1001'), 'enrollment replay creates zero duplicate members');

  -- Replay after user signed up between attempt 1 (user_id=NULL) and retry (user_id!=NULL) still succeeds.
  v_rep_user := public.commander_enroll_member_with_payment(
    1, v_member_json || jsonb_build_object('user_id', 'aaaa0001-0000-4000-8000-000000000001'),
    v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-13', 'America/Chicago'
  );
  PERFORM pg_temp.check((v_rep_user->>'replayed')::boolean = true AND (v_rep_user->>'member_id')::uuid = v_m1, 'replay tolerates post-attempt-1 user signup');

  -- Key reuse with different member identity fails with SQLSTATE 23505.
  BEGIN
    PERFORM public.commander_enroll_member_with_payment(
      1, v_member_json || jsonb_build_object('email', 'other@example.com'),
      v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-13', 'America/Chicago'
    );
    RAISE EXCEPTION 'FAILED: enrollment key reuse with different email succeeded';
  EXCEPTION WHEN sqlstate '23505' THEN NULL; END;

  -- Key reuse with different plan/price fails with SQLSTATE 23505.
  BEGIN
    PERFORM public.commander_enroll_member_with_payment(
      1, v_member_json, v_plan_yearly, 120, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-13', 'America/Chicago'
    );
    RAISE EXCEPTION 'FAILED: enrollment key reuse with different plan succeeded';
  EXCEPTION WHEN sqlstate '23505' THEN NULL; END;

  -- Mixed-case tier ('YEARLY') is normalized to 'yearly' cleanly.
  v_res2 := public.commander_enroll_member_with_payment(
    1,
    jsonb_build_object(
      'first_name', 'Jordan', 'last_name', 'Yearly',
      'member_number', 'ENR-1002', 'qr_code', 'QR-ENR-1002',
      'email', 'jordan.yearly@example.com', 'phone', '+15551234568'
    ),
    v_plan_yearly, 120, 'card', v_actor, 'Cashier', v_op2, DATE '2026-12-13', 'America/Chicago'
  );
  PERFORM pg_temp.check(v_res2#>>'{membership,membership_tier}' = 'yearly', 'mixed-case YEARLY plan tier normalized to yearly');

  -- Suppressed-phone replay tolerance: if phone was nulled by SMS opt-out trigger, replay still matches.
  v_res3 := public.commander_enroll_member_with_payment(
    1,
    jsonb_build_object(
      'first_name', 'Sam', 'last_name', 'Suppressed',
      'member_number', 'ENR-1003', 'qr_code', 'QR-ENR-1003',
      'email', 'sam.suppressed@example.com', 'phone', '+15550009999'
    ),
    v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op3, DATE '2026-12-13', 'America/Chicago'
  );
  v_m3 := (v_res3->>'member_id')::uuid;
  UPDATE public.commander_members SET phone = NULL WHERE id = v_m3;
  v_rep3 := public.commander_enroll_member_with_payment(
    1,
    jsonb_build_object(
      'first_name', 'Sam', 'last_name', 'Suppressed',
      'member_number', 'ENR-1003', 'qr_code', 'QR-ENR-1003',
      'email', 'sam.suppressed@example.com', 'phone', '+15550009999'
    ),
    v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op3, DATE '2026-12-13', 'America/Chicago'
  );
  PERFORM pg_temp.check((v_rep3->>'replayed')::boolean = true AND (v_rep3->>'member_id')::uuid = v_m3, 'replay matches suppressed-phone member whose phone column is NULL');

  -- Updated commander_void_membership_purchase resets membership_active=false and membership_expires_at=NULL!
  v_void1 := public.commander_void_membership_purchase(1, v_tx1, v_actor, 'Cashier', 'Enrollment void', DATE '2026-12-13', DATE '2026-12-13');
  PERFORM pg_temp.check((v_void1->>'replayed')::boolean = false, 'enrollment void returns replayed=false');
  PERFORM pg_temp.check(
    (SELECT membership_tier = 'standard' AND membership_status = 'expired'
            AND membership_expires IS NULL AND membership_active IS FALSE
            AND membership_expires_at IS NULL
     FROM public.commander_members WHERE id = v_m1),
    'voiding paid enrollment resets membership_active=false and membership_expires_at=NULL'
  );

  v_void2 := public.commander_void_membership_purchase(1, v_tx1, v_actor, 'Cashier', 'Duplicate void', DATE '2026-12-13', DATE '2026-12-13');
  PERFORM pg_temp.check((v_void2->>'replayed')::boolean = true, 'repeat enrollment void returns replayed=true');

  -- Voiding a renewal on an active member with future prior expiry restores membership_active=true & prior membership_expires_at!
  INSERT INTO public.commander_members (
    id, venue_id, member_number, first_name, last_name,
    membership_tier, membership_status, membership_expires, membership_active, membership_expires_at
  ) VALUES (
    v_renew_mem, 1, 'REN-1099', 'Active', 'Prior',
    'daily', 'active', v_future_exp, true, v_future_exp
  );
  v_renew := public.commander_purchase_membership(
    1, v_renew_mem, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_op_renew, DATE '2026-12-13', 'America/Chicago'
  );
  v_renew_void := public.commander_void_membership_purchase(
    1, (v_renew#>>'{transaction,id}')::uuid, v_actor, 'Cashier', 'Renewal void', DATE '2026-12-13', DATE '2026-12-13'
  );
  PERFORM pg_temp.check(
    (SELECT membership_tier = 'daily' AND membership_status = 'active'
            AND membership_expires = v_future_exp AND membership_active IS TRUE
            AND membership_expires_at = v_future_exp
     FROM public.commander_members WHERE id = v_renew_mem),
    'voiding renewal restores active membership_active=true and prior membership_expires_at'
  );

  -- 3. commander_member_invites: service_role SELECT/INSERT/UPDATE/DELETE + CHECK constraints.
  INSERT INTO public.commander_member_invites (venue_id, member_id, email, token_hash)
  VALUES (1, v_m1, 'taylor.enroll@example.com', v_valid_hash)
  RETURNING id INTO v_invite_id;

  PERFORM pg_temp.check(
    (SELECT count(*) = 1 FROM public.commander_member_invites WHERE id = v_invite_id),
    'service_role can INSERT and SELECT commander_member_invites'
  );

  UPDATE public.commander_member_invites
  SET expires_at = created_at + interval '7 days'
  WHERE id = v_invite_id;
  PERFORM pg_temp.check(
    (SELECT expires_at > created_at FROM public.commander_member_invites WHERE id = v_invite_id),
    'service_role can UPDATE commander_member_invites'
  );

  -- CHECK: blank email rejected.
  BEGIN
    INSERT INTO public.commander_member_invites (venue_id, member_id, email, token_hash)
    VALUES (1, v_m1, '   ', repeat('b', 64));
    RAISE EXCEPTION 'FAILED: blank email accepted in commander_member_invites';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- CHECK: short token_hash rejected.
  BEGIN
    INSERT INTO public.commander_member_invites (venue_id, member_id, email, token_hash)
    VALUES (1, v_m1, 'short@example.com', 'too-short');
    RAISE EXCEPTION 'FAILED: short token_hash accepted in commander_member_invites';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- CHECK: 65-char token_hash rejected.
  BEGIN
    INSERT INTO public.commander_member_invites (venue_id, member_id, email, token_hash)
    VALUES (1, v_m1, 'long@example.com', repeat('c', 65));
    RAISE EXCEPTION 'FAILED: 65-char token_hash accepted in commander_member_invites';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- Immediate post-insert revocation (e.g. enroll.js / resend-invite.js writing
  -- JS new Date().toISOString() millisecond-truncated timestamp against Postgres
  -- microsecond created_at, or slight NTP skew) MUST SUCCEED cleanly.
  UPDATE public.commander_member_invites
  SET expires_at = created_at - interval '1 millisecond'
  WHERE id = v_invite_id;
  PERFORM pg_temp.check(
    (SELECT expires_at < created_at FROM public.commander_member_invites WHERE id = v_invite_id),
    'immediate revocation with expires_at < created_at (ms truncation / NTP skew) succeeds'
  );

  UPDATE public.commander_member_invites
  SET expires_at = created_at
  WHERE id = v_invite_id;
  PERFORM pg_temp.check(
    (SELECT expires_at = created_at FROM public.commander_member_invites WHERE id = v_invite_id),
    'immediate revocation with expires_at = created_at succeeds'
  );

  -- service_role DELETE succeeds!
  DELETE FROM public.commander_member_invites WHERE id = v_invite_id;
  PERFORM pg_temp.check(
    (SELECT count(*) = 0 FROM public.commander_member_invites WHERE id = v_invite_id),
    'service_role can DELETE from commander_member_invites'
  );
END $$;

RESET ROLE;

-- 4. commander_waitlist_closed_games CHECK constraint (cardinality = 2).
DO $$
BEGIN
  INSERT INTO public.commander_waitlist_closed_games (venue_id, game_key) VALUES (1, ARRAY['NLH', '1/2']);
  DELETE FROM public.commander_waitlist_closed_games WHERE venue_id = 1 AND game_key = ARRAY['NLH', '1/2'];

  BEGIN
    INSERT INTO public.commander_waitlist_closed_games (venue_id, game_key) VALUES (1, ARRAY['NLH']);
    RAISE EXCEPTION 'FAILED: 1-element game_key accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;

  BEGIN
    INSERT INTO public.commander_waitlist_closed_games (venue_id, game_key) VALUES (1, ARRAY['NLH', '1/2', 'extra']);
    RAISE EXCEPTION 'FAILED: 3-element game_key accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;

-- 5. Strict privilege verification for anon & authenticated across enrollment RPCs & commander_member_invites.
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.commander_enroll_member_with_payment(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text)',
    'public.commander_find_profile_by_email(text)',
    'public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date)'
  ] LOOP
    PERFORM pg_temp.check(has_function_privilege('service_role', sig, 'EXECUTE'), 'service_role executes ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('authenticated', sig, 'EXECUTE'), 'authenticated denied ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('anon', sig, 'EXECUTE'), 'anon denied ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('public', sig, 'EXECUTE'), 'public denied ' || sig);
  END LOOP;

  PERFORM pg_temp.check(has_table_privilege('service_role', 'public.commander_member_invites', 'SELECT'), 'service_role SELECT invites');
  PERFORM pg_temp.check(has_table_privilege('service_role', 'public.commander_member_invites', 'INSERT'), 'service_role INSERT invites');
  PERFORM pg_temp.check(has_table_privilege('service_role', 'public.commander_member_invites', 'UPDATE'), 'service_role UPDATE invites');
  PERFORM pg_temp.check(has_table_privilege('service_role', 'public.commander_member_invites', 'DELETE'), 'service_role DELETE invites');
  PERFORM pg_temp.check(NOT has_table_privilege('anon', 'public.commander_member_invites', 'SELECT'), 'anon denied SELECT invites');
  PERFORM pg_temp.check(NOT has_table_privilege('anon', 'public.commander_member_invites', 'DELETE'), 'anon denied DELETE invites');
  PERFORM pg_temp.check(NOT has_table_privilege('authenticated', 'public.commander_member_invites', 'SELECT'), 'authenticated denied SELECT invites');
  PERFORM pg_temp.check(NOT has_table_privilege('authenticated', 'public.commander_member_invites', 'DELETE'), 'authenticated denied DELETE invites');
  PERFORM pg_temp.check(
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'commander_member_invites' AND indexname = 'idx_commander_member_invites_venue_created'),
    'hot index idx_commander_member_invites_venue_created exists'
  );
END $$;

-- Active invocation refusal checks for anon and authenticated.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', r);

    BEGIN
      PERFORM * FROM public.commander_find_profile_by_email('alice@example.com');
      RAISE EXCEPTION 'FAILED: % executed commander_find_profile_by_email', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    BEGIN
      PERFORM public.commander_enroll_member_with_payment(
        1, '{}'::jsonb, '20000000-0000-4000-8000-000000000001', 25, 'cash',
        '90000000-0000-4000-8000-000000000001', r, gen_random_uuid(), DATE '2026-12-13', 'America/Chicago'
      );
      RAISE EXCEPTION 'FAILED: % executed commander_enroll_member_with_payment', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    BEGIN
      PERFORM count(*) FROM public.commander_member_invites;
      RAISE EXCEPTION 'FAILED: % read commander_member_invites', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    BEGIN
      DELETE FROM public.commander_member_invites;
      RAISE EXCEPTION 'FAILED: % deleted commander_member_invites', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    RESET ROLE;
  END LOOP;
END $$;
SQL

printf '%s\n' 'Passed cashier settlement, paid enrollment, profile email lookup, invite DELETE/RLS/constraints, and R7 @live-proof checks.'

# The release guard must detect the missing visit function before any API can use it.
"${psql[@]}" -f supabase/migrations/20261213183500_commander_release_rpc_ready.sql
contracts='{"commander_member_cashier_history":["p_venue","p_member","p_limit"],"commander_record_member_visit":["p_venue_id","p_member_id","p_visited_at","p_self_checkin"]}'
ready() {
  "${psql[@]}" -q -c "set role service_role; select public.commander_release_rpc_ready('$contracts')"
}
[[ $(ready) == f ]]
"${psql[@]}" -f supabase/migrations/20261213093001_commander_record_member_visit.sql
[[ $(ready) == t ]]
# Same input names but different types make the JSON request ambiguous.
"${psql[@]}" -c 'create function public.commander_record_member_visit(p_venue_id text,p_member_id uuid,p_visited_at timestamptz,p_self_checkin boolean) returns boolean language sql as $$ select false $$; grant execute on function public.commander_record_member_visit(text,uuid,timestamptz,boolean) to service_role'
[[ $(ready) == f ]]
"${psql[@]}" -c 'drop function public.commander_record_member_visit(text,uuid,timestamptz,boolean)'
[[ $(ready) == t ]]
"${psql[@]}" -c 'revoke execute on function public.commander_record_member_visit(bigint,uuid,timestamptz,boolean) from service_role'
[[ $(ready) == f ]]
[[ $("${psql[@]}" -c "select $(sed -n '1s/^-- @live-proof: //p' supabase/migrations/20261213183500_commander_release_rpc_ready.sql)") == t ]]

# Chain private member-ID storage & card-lifecycle PG17 proofs so CI executes
# them on every PR via the existing postgres job without overlapping ci.yml.
if [[ "${SKIP_MEMBER_STORAGE_CHAIN:-0}" != "1" ]]; then
  cleanup
  script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  PG_BIN="$pg" TMPDIR="$TMPDIR" bash "$script_dir/test-member-storage-and-cards.sh"
fi
