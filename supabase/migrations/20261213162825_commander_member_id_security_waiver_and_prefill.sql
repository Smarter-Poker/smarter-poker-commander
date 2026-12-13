-- Additive member onboarding ID security, digital waiver, and lobby pre-fill schema.
-- Zero FK locks on hot tables; strictly service-role-only RLS boundary on pre-fills.

ALTER TABLE public.commander_members
  ADD COLUMN IF NOT EXISTS waiver_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS waiver_version text,
  ADD COLUMN IF NOT EXISTS waiver_signer_name text,
  ADD COLUMN IF NOT EXISTS waiver_signature_storage_path text,
  ADD COLUMN IF NOT EXISTS id_exception_reason text,
  ADD COLUMN IF NOT EXISTS id_exception_approved_by uuid;

CREATE TABLE IF NOT EXISTS public.commander_member_prefills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  code text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  first_name text,
  last_name text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_member_prefills_active_code
  ON public.commander_member_prefills (venue_id, code)
  WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_commander_member_prefills_expires_at
  ON public.commander_member_prefills (expires_at);

ALTER TABLE public.commander_member_prefills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_member_prefills FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commander_member_prefills FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_member_prefills TO service_role;
