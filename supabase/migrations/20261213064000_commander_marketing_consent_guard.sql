-- @live-proof: EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.commander_player_preferences'::regclass AND tgname='commander_marketing_consent_guard' AND tgenabled='O' AND NOT tgisinternal) AND (SELECT NOT prosecdef FROM pg_proc WHERE oid='public.commander_guard_marketing_consent()'::regprocedure) AND NOT has_function_privilege('authenticated','public.commander_guard_marketing_consent()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_guard_marketing_consent()','EXECUTE') AND NOT has_function_privilege('service_role','public.commander_guard_marketing_consent()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
-- Until this boundary exists, neither JSON key is trusted, regardless of its
-- shape. This new feature has not been activated. Preserve all legacy choices.
LOCK TABLE public.commander_player_preferences IN SHARE ROW EXCLUSIVE MODE;
UPDATE public.commander_player_preferences
SET notification_preferences = notification_preferences - 'marketing_sms' - 'marketing_sms_consent'
WHERE notification_preferences ?| ARRAY['marketing_sms','marketing_sms_consent'];

CREATE OR REPLACE FUNCTION public.commander_guard_marketing_consent()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  previous jsonb := '{}'::jsonb;
  proposed jsonb := COALESCE(NEW.notification_preferences, '{}'::jsonb);
  receipt jsonb;
  withdrawal boolean;
BEGIN
  -- Actual database identity, never caller-editable request/JWT settings.
  IF current_user IN ('service_role','postgres','supabase_admin') THEN
    -- The canonical service can record affirmative consent, but an ordinary
    -- service-role global opt-out is still a withdrawal, not a latent opt-in.
    IF (proposed->'sms' = 'false'::jsonb OR proposed->'sms_enabled' = 'false'::jsonb
        OR proposed->'promotions' = 'false'::jsonb OR proposed->'promotions_enabled' = 'false'::jsonb OR proposed->'promotional' = 'false'::jsonb
        OR proposed->'marketing_sms' = 'false'::jsonb)
       AND proposed ?| ARRAY['marketing_sms','marketing_sms_consent'] THEN
      receipt := CASE WHEN jsonb_typeof(proposed->'marketing_sms_consent')='object' THEN proposed->'marketing_sms_consent' ELSE '{}'::jsonb END;
      NEW.notification_preferences := proposed || jsonb_build_object('marketing_sms',false,'marketing_sms_consent',
        receipt || jsonb_build_object('accepted',false,'withdrawn_at',clock_timestamp()));
    END IF;
    RETURN NEW;
  END IF;
  IF jsonb_typeof(proposed) <> 'object' THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Notification preferences must be an object'; END IF;
  IF TG_OP = 'UPDATE' THEN previous := COALESCE(OLD.notification_preferences, '{}'::jsonb); END IF;

  IF proposed ? 'marketing_sms_consent'
     AND (TG_OP = 'INSERT' OR proposed->'marketing_sms_consent' IS DISTINCT FROM previous->'marketing_sms_consent') THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Marketing consent receipts can only be recorded by the authenticated consent service';
  END IF;
  IF proposed ? 'marketing_sms' AND proposed->'marketing_sms' NOT IN ('true'::jsonb,'false'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invalid marketing consent choice';
  END IF;
  IF proposed->'marketing_sms' = 'true'::jsonb AND previous->'marketing_sms' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Marketing opt-in requires the authenticated consent service';
  END IF;

  withdrawal := proposed->'marketing_sms' = 'false'::jsonb
    OR proposed->'sms' = 'false'::jsonb OR proposed->'sms_enabled' = 'false'::jsonb
    OR proposed->'promotions' = 'false'::jsonb OR proposed->'promotions_enabled' = 'false'::jsonb OR proposed->'promotional' = 'false'::jsonb;
  IF TG_OP = 'UPDATE' AND (NEW.player_id IS DISTINCT FROM OLD.player_id OR NEW.venue_id IS DISTINCT FROM OLD.venue_id) THEN
    withdrawal := true;
  END IF;

  -- Profile's whole-document writer and raw PostgREST updates must not erase
  -- reserved facts merely because the ordinary preferences omit those keys.
  proposed := proposed - 'marketing_sms' - 'marketing_sms_consent';
  IF previous ? 'marketing_sms' THEN proposed := proposed || jsonb_build_object('marketing_sms',previous->'marketing_sms'); END IF;
  IF previous ? 'marketing_sms_consent' THEN proposed := proposed || jsonb_build_object('marketing_sms_consent',previous->'marketing_sms_consent'); END IF;
  IF COALESCE(withdrawal,false) AND (previous ? 'marketing_sms_consent' OR previous ? 'marketing_sms' OR NEW.notification_preferences ? 'marketing_sms') THEN
    receipt := CASE WHEN jsonb_typeof(previous->'marketing_sms_consent')='object' THEN previous->'marketing_sms_consent' ELSE '{}'::jsonb END;
    proposed := proposed || jsonb_build_object('marketing_sms',false,'marketing_sms_consent',
      receipt || jsonb_build_object('accepted',false,'withdrawn_at',clock_timestamp()));
  END IF;
  NEW.notification_preferences := proposed;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_guard_marketing_consent() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commander_marketing_consent_guard BEFORE INSERT OR UPDATE
ON public.commander_player_preferences FOR EACH ROW EXECUTE FUNCTION public.commander_guard_marketing_consent();
COMMIT;
