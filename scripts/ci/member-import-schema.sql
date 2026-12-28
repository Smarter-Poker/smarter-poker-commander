-- Minimal schema for scripts/ci/test-member-import-database.sh.
-- Reproduces the production catalog facts read on 2026-12-28 that the Member
-- Import depends on: the membership_status and member_type CHECK lists, the
-- three per-venue unique indexes on commander_members, the partial unique
-- idempotency index on commander_member_comp_log and the ON DELETE CASCADE
-- foreign keys from comp log, self exclusions and reward point adjustments.
-- Columns not involved in those facts are reduced to what the proof writes.
-- CHECK constraint names are local to this fixture; the proof asserts the
-- SQLSTATE (23514), not the name.

CREATE TABLE public.poker_venues (
  id integer PRIMARY KEY,
  name text NOT NULL DEFAULT ''
);

CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  user_id uuid,
  member_number text,
  qr_code text,
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL DEFAULT '',
  email text,
  phone text,
  member_type text NOT NULL DEFAULT 'player',
  membership_status text NOT NULL DEFAULT 'active',
  membership_active boolean,
  comp_balance numeric(12,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_members_membership_status_check CHECK (
    membership_status IN ('active', 'suspended', 'expired', 'banned', 'self_excluded')
  ),
  CONSTRAINT commander_members_member_type_check CHECK (
    member_type IN ('player', 'employee', 'admin')
  )
);

CREATE UNIQUE INDEX uq_venue_member_number
  ON public.commander_members (venue_id, member_number);
CREATE UNIQUE INDEX uq_venue_qr_code
  ON public.commander_members (venue_id, qr_code);
CREATE UNIQUE INDEX uq_commander_members_venue_user_id
  ON public.commander_members (venue_id, user_id);

CREATE TABLE public.commander_member_comp_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  amount numeric(12,2) NOT NULL DEFAULT 0,
  type text NOT NULL DEFAULT 'award',
  reason text,
  balance_after numeric(12,2) NOT NULL DEFAULT 0,
  comp_category text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX commander_member_comp_log_idempotency_key_uidx
  ON public.commander_member_comp_log (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE public.commander_self_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.commander_reward_point_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  member_id uuid NOT NULL REFERENCES public.commander_members(id) ON DELETE CASCADE,
  points integer NOT NULL DEFAULT 0,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Proof helpers (not production objects).
-- proof_sqlstate runs one statement in a subtransaction and returns 'ok' or
-- the SQLSTATE it raised; a failed statement leaves no rows behind.
CREATE FUNCTION public.proof_sqlstate(stmt text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END;
$$;

CREATE TABLE public.proof_outcomes (
  label text PRIMARY KEY,
  outcome text NOT NULL
);

INSERT INTO public.poker_venues (id, name) VALUES (1, 'Venue One'), (2, 'Venue Two');
