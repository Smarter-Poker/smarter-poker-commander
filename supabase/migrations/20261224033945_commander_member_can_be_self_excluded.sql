-- @live-proof: (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'chk_membership_status' AND conrelid = 'public.commander_members'::regclass) LIKE '%self_excluded%'
-- Setting a self-exclusion writes membership_status 'self_excluded', and every
-- guard reads it, but this check never allowed the value. So excluding an
-- active member was refused with an error and the member stayed active.
-- Additive: every value allowed before is still allowed.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
ALTER TABLE public.commander_members DROP CONSTRAINT IF EXISTS chk_membership_status;
ALTER TABLE public.commander_members ADD CONSTRAINT chk_membership_status
  CHECK (membership_status = ANY (ARRAY['active'::text, 'suspended'::text, 'expired'::text, 'banned'::text, 'self_excluded'::text]));
COMMIT;
