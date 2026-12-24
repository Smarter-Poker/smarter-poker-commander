-- @live-proof: ((SELECT count(*) = 5 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_member_prefills' AND column_name IN ('waiver_accepted','waiver_version','waiver_signer_name','waiver_signed_at','waiver_signature_data')) AND (SELECT count(*) = 2 FROM pg_constraint WHERE conrelid='public.commander_member_prefills'::regclass AND convalidated AND conname IN ('commander_member_prefills_waiver_complete_chk','commander_member_prefills_waiver_shape_chk')) AND EXISTS (SELECT 1 FROM cron.job WHERE jobname='commander-purge-expired-member-prefills' AND active) AND NOT has_table_privilege('anon','public.commander_member_prefills','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_prefills','SELECT') AND NOT has_function_privilege('anon','public.commander_purge_expired_member_prefills()','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_purge_expired_member_prefills()','EXECUTE'))
--
-- A player may sign the Club Rules and Waiver on their phone (2026-12-24).
--
-- Production already has the five waiver columns, but no migration in this
-- repository created them, so a rebuilt database would lack them. They are named
-- here exactly as production names them, and each ADD does nothing where the
-- column exists. New here: a row holds a whole signed waiver or none of it, the
-- signature is a bounded PNG, and expired rows are deleted every five minutes.
-- Until now a row was deleted only when the desk used the code or somebody else
-- sent a pre-fill, so a signature could stay for days at a quiet club.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.commander_member_prefills
  ADD COLUMN IF NOT EXISTS waiver_accepted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS waiver_version text,
  ADD COLUMN IF NOT EXISTS waiver_signer_name text,
  ADD COLUMN IF NOT EXISTS waiver_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS waiver_signature_data text;

-- These rows are dead already: no code can be used after its 15 minutes.
DELETE FROM public.commander_member_prefills WHERE expires_at < now();

ALTER TABLE public.commander_member_prefills
  DROP CONSTRAINT IF EXISTS commander_member_prefills_waiver_complete_chk,
  DROP CONSTRAINT IF EXISTS commander_member_prefills_waiver_shape_chk;

ALTER TABLE public.commander_member_prefills
  ADD CONSTRAINT commander_member_prefills_waiver_complete_chk CHECK (
    (waiver_accepted IS NOT TRUE AND waiver_version IS NULL AND waiver_signer_name IS NULL
      AND waiver_signed_at IS NULL AND waiver_signature_data IS NULL)
    OR (waiver_accepted IS TRUE AND waiver_version IS NOT NULL AND waiver_signer_name IS NOT NULL
      AND waiver_signed_at IS NOT NULL AND waiver_signature_data IS NOT NULL)
  ),
  ADD CONSTRAINT commander_member_prefills_waiver_shape_chk CHECK (
    waiver_signature_data IS NULL
    OR (
      length(waiver_signature_data) <= 150000
      AND left(waiver_signature_data, 22) = 'data:image/png;base64,'
      AND length(trim(waiver_version)) BETWEEN 1 AND 32
      AND length(trim(waiver_signer_name)) BETWEEN 1 AND 161
    )
  );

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
      OR consumed_at < now() - interval '5 minutes';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.commander_purge_expired_member_prefills() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_purge_expired_member_prefills() TO service_role;

-- The table stays service-role only.
REVOKE ALL ON TABLE public.commander_member_prefills FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'commander-purge-expired-member-prefills';
SELECT cron.schedule(
  'commander-purge-expired-member-prefills',
  '*/5 * * * *',
  $cron$select public.commander_purge_expired_member_prefills()$cron$
);

COMMIT;
