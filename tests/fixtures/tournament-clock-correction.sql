DO $test$
DECLARE
  v_event uuid := '8d82488a-751b-4e90-801c-7b6b85a437aa';
  v_actor uuid := '6dacf829-b37e-4c10-b4e4-ccf163e98657';
  v_start jsonb := '{"clock_state":{"isRunning":true},"status":"running","current_level":0}';
  v_current jsonb := '{"clock_state":{"isRunning":true},"status":"running","current_level":1}';
  v_signature text := 'public.commander_record_clock_correction(uuid,jsonb,jsonb,jsonb,uuid,text,text)';
BEGIN
  IF has_function_privilege('anon', v_signature, 'EXECUTE')
     OR has_function_privilege('authenticated', v_signature, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_signature, 'EXECUTE') THEN
    RAISE EXCEPTION 'Incorrect clock correction grants';
  END IF;

  PERFORM public.commander_record_clock_correction(
    v_event, '{"isRunning":true}', '{"current_level":1}', v_start, v_actor, 'Floor Supervisor', 'next_level');
  IF NOT EXISTS (
    SELECT 1 FROM public.commander_audit_logs
    WHERE target_id = v_event::text AND staff_id = v_actor AND changes->'current_level' = '{"old":0,"new":1}'
  ) THEN RAISE EXCEPTION 'Saved change did not produce its audit receipt'; END IF;

  BEGIN
    PERFORM public.commander_record_clock_correction(
      v_event, '{"isRunning":true}', '{"current_level":2}', v_start, v_actor, 'Floor Supervisor', 'next_level');
    RAISE EXCEPTION 'Stale write unexpectedly succeeded';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;

  BEGIN
    PERFORM public.commander_record_clock_correction(
      v_event, '{"isRunning":true}', '{"current_level":2}', v_current, v_actor, 'Floor Supervisor', 'test_audit_refusal');
    RAISE EXCEPTION 'Audit failure unexpectedly allowed mutation';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.commander_tournaments WHERE id = v_event AND current_level = 1) THEN
    RAISE EXCEPTION 'Failed audit leaked clock mutation';
  END IF;
  IF (SELECT count(*) FROM public.commander_audit_logs WHERE target_id = v_event::text) <> 1 THEN
    RAISE EXCEPTION 'Rejected write recorded an audit receipt';
  END IF;
END;
$test$;
