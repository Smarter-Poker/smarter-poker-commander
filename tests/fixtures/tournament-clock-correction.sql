-- Standalone test database schema and deployed clock-write routine.
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY, venue_id integer NOT NULL, settings jsonb, status text, current_level integer,
  actual_start timestamptz, ended_at timestamptz, updated_at timestamptz
);
CREATE TABLE public.commander_staff (id uuid PRIMARY KEY, venue_id integer, user_id uuid, is_active boolean);
CREATE TABLE public.profiles (id uuid PRIMARY KEY);
CREATE TABLE public.commander_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, user_id uuid REFERENCES profiles,
  staff_id uuid REFERENCES commander_staff, actor_type text, action text CHECK (action <> 'clock_test_audit_refusal'),
  action_category text, target_type text, target_id text, changes jsonb, metadata jsonb,
  ip_address inet, user_agent text, request_id text, status text, created_at timestamptz
);
INSERT INTO public.commander_tournaments VALUES (
  '8d82488a-751b-4e90-801c-7b6b85a437aa', 21, '{"clock_state":{"isRunning":true}}', 'running', 0, now(), NULL, now()
);
INSERT INTO public.commander_staff VALUES ('6dacf829-b37e-4c10-b4e4-ccf163e98657',21,NULL,true);
CREATE OR REPLACE FUNCTION public.commander_clock_write(p_tournament_id uuid, p_clock_state jsonb, p_updates jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
  v_venue integer;
  v_is_engine boolean;
BEGIN
  v_is_engine := COALESCE(auth.role(), 'service_role') = 'service_role';

  SELECT venue_id INTO v_venue FROM commander_tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  -- The clock is the room's authority. Only the floor may move it.
  IF NOT v_is_engine THEN
    IF NOT EXISTS (
      SELECT 1 FROM commander_staff s
       WHERE s.venue_id = v_venue
         AND s.user_id = (SELECT auth.uid())
         AND s.is_active
    ) THEN
      RAISE EXCEPTION
        'commander_clock_write refused: not active staff at venue %', v_venue
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE commander_tournaments SET
    settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{clock_state}', COALESCE(p_clock_state, 'null'::jsonb)),
    status = COALESCE(p_updates->>'status', status),
    current_level = COALESCE((p_updates->>'current_level')::integer, current_level),
    actual_start = COALESCE((p_updates->>'actual_start')::timestamptz, actual_start),
    ended_at = COALESCE((p_updates->>'ended_at')::timestamptz, ended_at),
    updated_at = now()
  WHERE id = p_tournament_id
  RETURNING to_jsonb(commander_tournaments.*) INTO result;

  IF result IS NULL THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  RETURN result;
END;
$function$;

\ir ../../supabase/migrations/20261211013000_commander_record_clock_correction.sql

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
