-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_member_prefills' AND column_name='waiver_signature') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname='commander-purge-expired-member-prefills' AND active) AND NOT has_table_privilege('anon','public.commander_member_prefills','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_prefills','SELECT') AND NOT has_function_privilege('anon','public.commander_purge_expired_member_prefills()','EXECUTE')
--
-- Lobby Pre-Fill v2: a player may pre-sign the Club Rules & Waiver on their
-- phone (2026-12-13).
--
-- The signature (a PNG data URL, at most 150,000 characters, the counter iPad's
-- cap), the waiver version the player read and the server time they signed are
-- kept on the 15-minute single-use pre-fill row. They are all set or all empty.
-- The table stays service-role only (RLS forced, no anon/authenticated grant).
--
-- Retention: the row, signature included, is deleted when the desk loads the
-- code, and expired or consumed rows were only swept when somebody else
-- submitted a pre-fill. A five-minute pg_cron sweep now deletes every expired
-- row (and consumed rows older than an hour) so a signature never outlives its
-- code by more than a few minutes even at a quiet club.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.commander_member_prefills
  ADD COLUMN IF NOT EXISTS waiver_version text,
  ADD COLUMN IF NOT EXISTS waiver_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS waiver_signature text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_waiver_complete_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_waiver_complete_chk
      CHECK (
        (waiver_signature IS NULL AND waiver_version IS NULL AND waiver_signed_at IS NULL)
        OR (waiver_signature IS NOT NULL AND waiver_version IS NOT NULL AND waiver_signed_at IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_waiver_shape_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_waiver_shape_chk
      CHECK (
        waiver_signature IS NULL
        OR (
          length(waiver_signature) <= 150000
          AND left(waiver_signature, 22) = 'data:image/png;base64,'
          AND length(trim(waiver_version)) BETWEEN 1 AND 32
        )
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.commander_purge_expired_member_prefills()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.commander_member_prefills
   WHERE expires_at < now()
      OR (consumed_at IS NOT NULL AND consumed_at < now() - interval '1 hour');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.commander_purge_expired_member_prefills() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_purge_expired_member_prefills() TO service_role;

-- Re-assert the service-role-only boundary on the table.
REVOKE ALL ON TABLE public.commander_member_prefills FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'commander-purge-expired-member-prefills';
SELECT cron.schedule(
  'commander-purge-expired-member-prefills',
  '*/5 * * * *',
  $cron$select public.commander_purge_expired_member_prefills()$cron$
);

COMMIT;
