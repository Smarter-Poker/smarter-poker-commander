-- @live-proof: has_function_privilege('service_role','public.commander_record_prelude_receipt(jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_record_prelude_receipt(jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_record_prelude_receipt(jsonb)','EXECUTE') AND EXISTS(SELECT FROM information_schema.columns WHERE table_schema='smarter_private' AND table_name='sms_suppressed_numbers' AND column_name='provider_reason') AND has_function_privilege('service_role','public.commander_record_prelude_suppression(text,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_record_prelude_suppression(text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_record_prelude_suppression(text,text,text)','EXECUTE') AND position('provider_reason IS NULL' in pg_get_functiondef('public.fn_sms_receipt_suppresses_refused_number()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
-- Keep real legacy numeric refusals. Prelude uses its own reasons, never
-- fabricated numeric codes. The canonical hash lookups remain unchanged.
ALTER TABLE smarter_private.sms_suppressed_numbers
  ADD COLUMN source text NOT NULL DEFAULT 'legacy',
  ADD COLUMN provider_reason text,
  ADD COLUMN provider_message text;
ALTER TABLE smarter_private.sms_suppressed_numbers ALTER COLUMN error_code DROP NOT NULL;
ALTER TABLE smarter_private.sms_suppressed_numbers
  ADD CONSTRAINT sms_suppressed_source_check CHECK(source IN ('legacy','prelude')),
  ADD CONSTRAINT sms_suppressed_provider_reason_check CHECK(provider_reason IS NULL OR provider_reason IN ('opt_out','unknown_recipient','carrier_disconnect')),
  ADD CONSTRAINT sms_suppressed_error_source_check CHECK(error_code IS NOT NULL OR (source='prelude' AND provider_reason IN ('opt_out','unknown_recipient','carrier_disconnect')) IS TRUE);

CREATE FUNCTION public.commander_record_prelude_suppression(p_phone text,p_reason text,p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE h text; changed text; scrubbed integer := 0;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{9,14}$' THEN RETURN '{"success":false,"reason":"invalid_phone"}'::jsonb; END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('opt_out','unknown_recipient','carrier_disconnect') THEN RETURN '{"success":false,"reason":"invalid_reason"}'::jsonb; END IF;
  IF p_message IS NOT NULL AND p_message !~ '^[A-Za-z0-9:_-]{1,200}$' THEN RETURN '{"success":false,"reason":"invalid_message_id"}'::jsonb; END IF;
  h := public.fn_sms_number_hash(p_phone);
  IF h IS NULL THEN RETURN '{"success":false,"reason":"invalid_phone"}'::jsonb; END IF;
  INSERT INTO smarter_private.sms_suppressed_numbers AS s(number_hash,error_code,source,provider_reason,provider_message)
    VALUES(h,NULL,'prelude',p_reason,p_message)
    ON CONFLICT(number_hash) DO UPDATE SET provider_reason=EXCLUDED.provider_reason,
      provider_message=EXCLUDED.provider_message,last_failed_at=now()
    WHERE s.provider_reason IS NULL OR array_position(ARRAY['opt_out','unknown_recipient','carrier_disconnect'],EXCLUDED.provider_reason)
      > array_position(ARRAY['opt_out','unknown_recipient','carrier_disconnect'],s.provider_reason)
    RETURNING number_hash INTO changed;
  -- A repeated signed event cannot increment failures, replay scrubbing, or
  -- replace a permanent refusal with a weaker opt-out reason.
  IF changed IS NOT NULL THEN scrubbed := public.fn_sms_scrub_number(p_phone,NULL); END IF;
  RETURN jsonb_build_object('success',true,'changed',changed IS NOT NULL,'scrubbed',scrubbed);
END $$;
REVOKE ALL ON FUNCTION public.commander_record_prelude_suppression(text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commander_record_prelude_suppression(text,text,text) TO service_role;

-- Only the delivered branch changes: a late legacy delivery cannot erase an
-- independent Prelude refusal. Existing numeric insert/update behavior stays.
CREATE OR REPLACE FUNCTION public.fn_sms_receipt_suppresses_refused_number()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h text;
BEGIN
  IF NEW.to_number IS NULL THEN RETURN NEW; END IF;
  h := public.fn_sms_number_hash(NEW.to_number);
  IF h IS NULL THEN RETURN NEW; END IF;
  IF NEW.status IN ('undelivered','failed') AND public.fn_sms_permanent_refusal(NEW.error_code) THEN
    INSERT INTO smarter_private.sms_suppressed_numbers AS s(number_hash,error_code)
    VALUES(h,NEW.error_code)
    ON CONFLICT(number_hash) DO UPDATE SET failures=s.failures+1,error_code=EXCLUDED.error_code,last_failed_at=now();
    PERFORM public.fn_sms_scrub_number(NEW.to_number,NEW.sid);
    NEW.to_number := NULL;
  ELSIF NEW.status='delivered' THEN
    DELETE FROM smarter_private.sms_suppressed_numbers WHERE number_hash=h AND provider_reason IS NULL;
  END IF;
  RETURN NEW;
END $$;
-- The existing receipt store carries the real provider message identifier and
-- destination. No parallel dispatch registry or fabricated legacy code exists.
ALTER TABLE public.sms_delivery_receipts
  ADD COLUMN provider text NOT NULL DEFAULT 'legacy',
  ADD COLUMN provider_reason text,
  ADD COLUMN provider_event_id text,
  ADD COLUMN provider_event_at timestamptz,
  ADD COLUMN provider_next_retry_at timestamptz,
  ADD COLUMN provider_created_event_id text;

CREATE FUNCTION public.commander_record_prelude_receipt(p_event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE r sms_delivery_receipts%rowtype; kind text; message_id text; event_id text;
  event_at timestamptz; retry_at timestamptz; recipient text; reason text; outcome text;
  created_id text; change_state boolean := false; recorded jsonb;
BEGIN
  kind := replace(p_event->>'type','transactional.message.','');
  event_id := p_event->>'id';
  IF p_event->>'type' NOT LIKE 'transactional.message.%' OR kind IS NULL OR kind NOT IN ('created','submitted','pending_delivery','failed','unknown','delivered')
    OR event_id IS NULL OR event_id !~ '^[A-Za-z0-9:_-]{1,200}$' THEN
    RETURN '{"success":false,"recorded":false,"reason":"invalid_event"}'::jsonb;
  END IF;
  message_id := CASE WHEN kind='created' THEN p_event->'payload'->>'id' ELSE p_event->'payload'->>'message_id' END;
  IF message_id IS NULL OR message_id !~ '^[A-Za-z0-9:_-]{1,200}$' THEN RETURN '{"success":false,"recorded":false,"reason":"invalid_message_id"}'::jsonb; END IF;
  IF kind='created' AND (p_event->'payload'->>'to' IS NULL OR p_event->'payload'->>'to' !~ '^\+[1-9][0-9]{9,14}$') THEN RETURN '{"success":false,"recorded":false,"reason":"invalid_recipient"}'::jsonb; END IF;
  BEGIN
    event_at := (p_event->>'created_at')::timestamptz;
    retry_at := (p_event->'payload'->>'next_retry_at')::timestamptz;
  EXCEPTION WHEN OTHERS THEN RETURN '{"success":false,"recorded":false,"reason":"invalid_event_time"}'::jsonb;
  END;
  IF event_at IS NULL THEN RETURN '{"success":false,"recorded":false,"reason":"invalid_event_time"}'::jsonb; END IF;
  INSERT INTO public.sms_delivery_receipts(sid,status,provider) VALUES(message_id,'pending','prelude') ON CONFLICT(sid) DO NOTHING;
  SELECT * INTO r FROM public.sms_delivery_receipts WHERE sid=message_id FOR UPDATE;
  IF r.provider<>'prelude' THEN RETURN '{"success":false,"recorded":false,"reason":"provider_conflict"}'::jsonb; END IF;
  IF r.provider_event_id=event_id OR r.provider_created_event_id=event_id THEN RETURN '{"success":true,"recorded":true,"changed":false}'::jsonb; END IF;
  recipient := r.to_number;
  created_id := r.provider_created_event_id;
  IF kind='created' AND created_id IS NULL THEN
    recipient := p_event->'payload'->>'to';
    IF recipient IS NULL OR recipient !~ '^\+[1-9][0-9]{9,14}$' THEN RETURN '{"success":false,"recorded":false,"reason":"invalid_recipient"}'::jsonb; END IF;
    created_id := event_id;
  END IF;
  reason := r.provider_reason;
  outcome := r.status;
  -- A definitive failure cannot become submitted again; a genuine delivery
  -- still wins. Equal/older accepted events cannot undo terminal evidence.
  change_state := kind='delivered' AND r.status<>'delivered' OR
    r.status<>'delivered' AND r.status<>'failed' AND (r.provider_event_at IS NULL OR event_at>=r.provider_event_at) OR
    r.status='failed' AND kind='failed' AND retry_at IS NULL AND (r.provider_event_at IS NULL OR event_at>=r.provider_event_at);
  IF NOT change_state AND created_id IS NOT DISTINCT FROM r.provider_created_event_id THEN RETURN '{"success":true,"recorded":true,"changed":false}'::jsonb; END IF;
  IF change_state THEN
    reason := p_event->'payload'->>'reason';
    outcome := CASE WHEN kind='delivered' THEN 'delivered' WHEN kind='unknown' OR kind='failed' AND reason='unknown' THEN 'unknown'
      WHEN kind='failed' AND retry_at IS NULL THEN 'failed' ELSE 'sent' END;
  END IF;
  UPDATE public.sms_delivery_receipts SET status=outcome,
    to_number=CASE WHEN recipient IS NOT NULL AND public.fn_sms_number_is_suppressed(recipient) THEN NULL ELSE recipient END,
    provider_created_event_id=created_id,provider_reason=reason,
    provider_event_id=CASE WHEN change_state THEN event_id ELSE r.provider_event_id END,
    provider_event_at=CASE WHEN change_state THEN event_at ELSE r.provider_event_at END,
    provider_next_retry_at=CASE WHEN change_state THEN retry_at ELSE r.provider_next_retry_at END,updated_at=now()
    WHERE sid=message_id;
  IF outcome='failed' AND reason='unknown_recipient' AND
      (CASE WHEN change_state THEN retry_at ELSE r.provider_next_retry_at END) IS NULL AND recipient IS NOT NULL THEN
    recorded := public.commander_record_prelude_suppression(recipient,'unknown_recipient',message_id);
    IF recorded->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Prelude refusal persistence failed'; END IF;
  END IF;
  RETURN jsonb_build_object('success',true,'recorded',true,'changed',change_state OR created_id IS DISTINCT FROM r.provider_created_event_id);
END $$;
REVOKE ALL ON FUNCTION public.commander_record_prelude_receipt(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commander_record_prelude_receipt(jsonb) TO service_role;
-- Prove the non-mutating refusal paths before installation commits. Each
-- subtransaction always unwinds; behavioral writes are qualified in isolated PG.
-- @probe-for: public.commander_record_prelude_suppression
DO $probe$
BEGIN
  IF public.commander_record_prelude_suppression(NULL,'opt_out',NULL)
     IS DISTINCT FROM '{"success":false,"reason":"invalid_phone"}'::jsonb THEN
    RAISE EXCEPTION 'Prelude suppression refusal probe failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.commander_record_prelude_receipt
DO $probe$
BEGIN
  IF public.commander_record_prelude_receipt('{}'::jsonb)
     IS DISTINCT FROM '{"success":false,"recorded":false,"reason":"invalid_event"}'::jsonb THEN
    RAISE EXCEPTION 'Prelude receipt refusal probe failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
