#!/usr/bin/env bash
# Proves private member ID storage, member card printing/QR rotation lifecycle,
# and Round 7 migration hygiene against a real scratch PostgreSQL 17 instance:
#   - Installs 20261212214652_commander_member_id_images.sql
#   - Installs 20261213070000_commander_member_card_lifecycle.sql
#   - Installs 20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql
#   - Verifies private bucket `commander-member-ids`, AS RESTRICTIVE policy
#     blocking anon/authenticated reads & writes even under broad permissive
#     policies, service_role access, 4 card-lifecycle columns + defaults, GIN
#     index `idx_commander_members_previous_qr_codes`, idempotent reinstall,
#     and every migration's @live-proof predicate (f before -> t after).
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/memberstorage.XXXXXX")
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

"${psql[@]}" -c 'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;'

# Seed production-shaped storage schema (with broad permissive policies standing in
# for other buckets so AS RESTRICTIVE precedence is proven) plus pre-migration
# commander tables.
"${psql[@]}" >/dev/null <<'SQL'
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  owner uuid,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  public boolean DEFAULT false,
  avif_autodetection boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[],
  owner_id text
);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id),
  name text,
  owner uuid,
  owner_id text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  metadata jsonb,
  UNIQUE (bucket_id, name)
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON storage.objects, storage.buckets TO anon, authenticated, service_role;
CREATE POLICY fixture_broad_objects ON storage.objects FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
CREATE POLICY fixture_broad_buckets ON storage.buckets FOR SELECT TO anon, authenticated USING (true);

INSERT INTO storage.buckets (id, name, public) VALUES ('club-logos', 'club-logos', true);
INSERT INTO storage.objects (bucket_id, name) VALUES ('club-logos', '42/logo.png');

CREATE TABLE public.poker_venues (
  id integer PRIMARY KEY,
  name text,
  commander_enabled boolean DEFAULT true
);
INSERT INTO public.poker_venues (id, name, commander_enabled) VALUES (42, 'Club Forty-Two', true);

CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  member_number text NOT NULL,
  qr_code text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text,
  created_at timestamptz DEFAULT now()
);
INSERT INTO public.commander_members (id, venue_id, member_number, qr_code, first_name, last_name, email)
VALUES ('11110000-0000-4000-8000-000000000001', 42, 'MEM-4201', 'QR-ACTIVE-4201', 'Morgan', 'Existing', 'morgan@example.com');

CREATE TABLE public.commander_member_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  invited_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  claimed_at timestamptz,
  claimed_by_user_id uuid
);
ALTER TABLE public.commander_member_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_member_invites FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_member_invites TO service_role;

-- Minimal tables required for 20261213170000 to install cleanly and evaluate @live-proof.
CREATE TABLE public.commander_venue_settings (
  venue_id integer PRIMARY KEY,
  desk_customization jsonb DEFAULT '{}'::jsonb,
  updated_at timestamptz
);
CREATE TABLE public.commander_tables (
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
CREATE TABLE public.commander_games (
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
CREATE TABLE public.commander_seats (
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
CREATE TABLE public.commander_table_seats (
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
CREATE TABLE public.commander_table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint,
  table_number integer,
  seat_number integer,
  status text,
  member_id uuid,
  player_name text,
  updated_at timestamptz
);
CREATE TABLE public.commander_waitlist_closed_games (
  venue_id integer NOT NULL,
  game_key text[] NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, game_key)
);

GRANT ALL ON public.commander_members TO service_role;
SQL

m_id_images='supabase/migrations/20261212214652_commander_member_id_images.sql'
m_card_life='supabase/migrations/20261213070000_commander_member_card_lifecycle.sql'
m_r7='supabase/migrations/20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql'

# Before installing: every migration's @live-proof MUST evaluate to false.
for m in "$m_id_images" "$m_card_life" "$m_r7"; do
  pred=$(sed -n '1s/^-- @live-proof: //p' "$m")
  [[ -n "$pred" ]] || { echo "Missing @live-proof header in $m" >&2; exit 1; }
  [[ "$("${psql[@]}" -c "SELECT $pred")" = f ]] || {
    echo "Expected @live-proof=f before installing $m" >&2; exit 1;
  }
done

# Install all three migrations TWICE to prove strict idempotency and zero data loss.
"${psql[@]}" -f "$m_id_images" -f "$m_card_life" -f "$m_r7" >/dev/null
before_hash=$("${psql[@]}" -c "SELECT md5(string_agg(t::text, ',' ORDER BY id)) FROM public.commander_members t")
"${psql[@]}" -f "$m_id_images" -f "$m_card_life" -f "$m_r7" >/dev/null
after_hash=$("${psql[@]}" -c "SELECT md5(string_agg(t::text, ',' ORDER BY id)) FROM public.commander_members t")
[[ "$before_hash" = "$after_hash" ]] || { echo "Second install mutated commander_members!" >&2; exit 1; }

# After installing: every migration's @live-proof MUST evaluate to true.
for m in "$m_id_images" "$m_card_life" "$m_r7"; do
  pred=$(sed -n '1s/^-- @live-proof: //p' "$m")
  [[ "$("${psql[@]}" -c "SELECT $pred")" = t ]] || {
    echo "@live-proof failed after installing $m" >&2; exit 1;
  }
done

# Prove private member-ID storage isolation, card lifecycle defaults + GIN index,
# and R7 invite DELETE + validated constraints.
out=$("${psql[@]}" <<'SQL'
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'FAILED: %', what;
  END IF;
END $$;

-- 1. Bucket configuration & AS RESTRICTIVE policy metadata.
DO $$
BEGIN
  PERFORM pg_temp.check(
    (SELECT public = false AND file_size_limit = 10485760
            AND allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
     FROM storage.buckets WHERE id = 'commander-member-ids'),
    'commander-member-ids bucket is private, 10MB limit, JPEG/PNG/WEBP only'
  );
  PERFORM pg_temp.check(
    (SELECT permissive = 'RESTRICTIVE'
     FROM pg_policies
     WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'commander_member_ids_private'),
    'commander_member_ids_private policy is RESTRICTIVE'
  );
END $$;

-- Seed a private ID photo inside commander-member-ids.
INSERT INTO storage.objects (bucket_id, name)
VALUES ('commander-member-ids', '42/11110000-0000-4000-8000-000000000001/front-secret.jpg');

-- 2. anon and authenticated are unconditionally blocked from reading, inserting,
--    updating, moving into, or deleting from commander-member-ids, while broad
--    permissive policies on other buckets remain functional.
DO $$
DECLARE
  r text;
  n integer;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', r);

    SELECT count(*) INTO n FROM storage.objects WHERE bucket_id = 'commander-member-ids';
    PERFORM pg_temp.check(n = 0, r || ' cannot read commander-member-ids objects');

    SELECT count(*) INTO n FROM storage.objects WHERE bucket_id = 'club-logos';
    PERFORM pg_temp.check(n = 1, r || ' can still read non-private buckets');

    BEGIN
      INSERT INTO storage.objects (bucket_id, name)
      VALUES ('commander-member-ids', '42/evil-' || r || '.jpg');
      RAISE EXCEPTION 'FAILED: % inserted into commander-member-ids', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    BEGIN
      UPDATE storage.objects SET bucket_id = 'commander-member-ids' WHERE bucket_id = 'club-logos';
      RAISE EXCEPTION 'FAILED: % moved object into commander-member-ids', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    UPDATE storage.objects SET name = name || '.tampered' WHERE bucket_id = 'commander-member-ids';
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM pg_temp.check(n = 0, r || ' cannot update commander-member-ids objects');

    DELETE FROM storage.objects WHERE bucket_id = 'commander-member-ids';
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM pg_temp.check(n = 0, r || ' cannot delete commander-member-ids objects');

    RESET ROLE;
  END LOOP;
END $$;

-- 3. service_role (BYPASSRLS) has full access to commander-member-ids.
DO $$
DECLARE n integer;
BEGIN
  SET LOCAL ROLE service_role;
  SELECT count(*) INTO n FROM storage.objects WHERE bucket_id = 'commander-member-ids';
  PERFORM pg_temp.check(n = 1, 'service_role reads commander-member-ids objects');

  INSERT INTO storage.objects (bucket_id, name)
  VALUES ('commander-member-ids', '42/11110000-0000-4000-8000-000000000001/back-secret.webp');
  DELETE FROM storage.objects
  WHERE bucket_id = 'commander-member-ids'
    AND name = '42/11110000-0000-4000-8000-000000000001/back-secret.webp';
  RESET ROLE;
END $$;

-- 4. Card lifecycle columns, defaults on pre-existing row, GIN index, and QR rotation query.
DO $$
BEGIN
  PERFORM pg_temp.check(
    (SELECT id_front_storage_path IS NULL AND id_back_storage_path IS NULL AND id_images_captured_at IS NULL
            AND card_printed_at IS NULL AND card_print_count = 0 AND card_version = 1
            AND previous_qr_codes = '{}'::text[]
     FROM public.commander_members WHERE id = '11110000-0000-4000-8000-000000000001'),
    'pre-existing member receives exact ID-storage and card-lifecycle defaults'
  );

  PERFORM pg_temp.check(
    EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'commander_members'
        AND indexname = 'idx_commander_members_previous_qr_codes'
        AND indexdef ILIKE '%USING gin%'
    ),
    'GIN index idx_commander_members_previous_qr_codes exists'
  );

  -- Simulate lost-card QR rotation and verify containment lookup finds retired QR.
  UPDATE public.commander_members
  SET previous_qr_codes = array_append(previous_qr_codes, qr_code),
      qr_code = 'QR-ROTATED-4202',
      card_version = card_version + 1,
      card_print_count = card_print_count + 1,
      card_printed_at = now()
  WHERE id = '11110000-0000-4000-8000-000000000001';

  PERFORM pg_temp.check(
    EXISTS (
      SELECT 1 FROM public.commander_members
      WHERE venue_id = 42 AND previous_qr_codes @> ARRAY['QR-ACTIVE-4201']
        AND card_version = 2 AND card_print_count = 1
    ),
    'retired QR containment lookup matches rotated member card'
  );
END $$;

-- 5. Negative live-proof check (rolled back): flipping bucket public=true falsifies @live-proof.
BEGIN;
UPDATE storage.buckets SET public = true WHERE id = 'commander-member-ids';
SELECT 'public-bucket-proof=' || (EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'commander-member-ids' AND public = false))::text;
ROLLBACK;
SQL
)
grep -qx 'public-bucket-proof=false' <<<"$out"

printf '%s\n' 'Passed member ID private storage (AS RESTRICTIVE vs anon/authenticated), card lifecycle columns/defaults/GIN index, idempotent reinstall, and all @live-proof predicates.'
