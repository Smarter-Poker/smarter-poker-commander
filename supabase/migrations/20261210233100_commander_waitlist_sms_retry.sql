-- Recheck the exact call when the server claims a new SMS attempt. A seat,
-- recall or expiry winning the row lock first invalidates the stale receipt.
CREATE OR REPLACE FUNCTION public.commander_check_waitlist_sms_retry()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  current_call public.commander_waitlist%ROWTYPE;
BEGIN
  SELECT * INTO current_call FROM public.commander_waitlist
  WHERE id = (OLD.metadata->>'waitlist_id')::uuid AND venue_id = OLD.venue_id FOR SHARE;
  IF NOT FOUND OR current_call.status IS DISTINCT FROM 'called'
     OR current_call.last_called_at IS DISTINCT FROM (OLD.metadata->>'called_at')::timestamptz
     OR current_call.call_count IS DISTINCT FROM (OLD.metadata->>'call_count')::integer
     OR current_call.call_expires_at IS NULL OR current_call.call_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'STALE_SMS_CALL' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS commander_waitlist_sms_retry ON public.commander_notifications;
CREATE TRIGGER commander_waitlist_sms_retry BEFORE UPDATE OF metadata ON public.commander_notifications
FOR EACH ROW WHEN (OLD.notification_type = 'called_for_seat' AND OLD.channel = 'sms'
  AND OLD.metadata->>'attempt' IS NOT NULL AND OLD.metadata->>'attempt' IS DISTINCT FROM NEW.metadata->>'attempt')
EXECUTE FUNCTION public.commander_check_waitlist_sms_retry();
