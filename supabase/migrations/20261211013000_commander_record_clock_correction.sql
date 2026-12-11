-- Record a staff or automatic clock change in the same transaction as its
-- clock state. Compare against the snapshot under the event row lock.
CREATE OR REPLACE FUNCTION public.commander_record_clock_correction(
  p_tournament_id uuid,
  p_clock_state jsonb,
  p_updates jsonb,
  p_expected jsonb,
  p_actor_id uuid,
  p_actor_name text,
  p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_previous public.commander_tournaments%ROWTYPE;
  v_previous_clock jsonb;
  v_saved jsonb;
  v_next_clock jsonb;
  v_receipt uuid;
BEGIN
  SELECT * INTO STRICT v_previous
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;

  v_previous_clock := coalesce(v_previous.settings->'clock_state', 'null'::jsonb);
  IF v_previous_clock IS DISTINCT FROM coalesce(p_expected->'clock_state', 'null'::jsonb)
    OR v_previous.status::text IS DISTINCT FROM p_expected->>'status'
    OR v_previous.current_level IS DISTINCT FROM (p_expected->>'current_level')::int
  THEN
    RAISE EXCEPTION 'Clock changed since reading the tournament' USING ERRCODE = '40001';
  END IF;

  v_saved := public.commander_clock_write(p_tournament_id, p_clock_state, p_updates);
  v_next_clock := v_saved#>'{settings,clock_state}';

  v_receipt := public.log_audit_event(
    v_previous.venue_id, NULL::uuid, p_actor_id,
    CASE WHEN p_actor_id IS NULL THEN 'system' ELSE 'staff' END,
    'clock_' || p_action, 'tournament', 'commander_tournaments', p_tournament_id::text,
    jsonb_build_object(
      'current_level', jsonb_build_object('old', v_previous.current_level, 'new', v_saved->'current_level'),
      'status', jsonb_build_object('old', v_previous.status, 'new', v_saved->'status'),
      'level_started_at', jsonb_build_object('old', v_previous_clock->'levelStartedAt', 'new', v_next_clock->'levelStartedAt'),
      'paused_at', jsonb_build_object('old', v_previous_clock->'pausedAt', 'new', v_next_clock->'pausedAt'),
      'running', jsonb_build_object('old', coalesce(v_previous_clock->'isRunning', 'false'::jsonb), 'new', coalesce(v_next_clock->'isRunning', 'false'::jsonb))
    ),
    jsonb_build_object('tournament_id', p_tournament_id, 'staff_name', p_actor_name, 'action', p_action)
  );

  IF v_receipt IS NULL THEN RAISE EXCEPTION 'Missing clock correction receipt'; END IF;
  RETURN v_saved;
END;
$function$;

REVOKE ALL ON FUNCTION public.commander_record_clock_correction(uuid, jsonb, jsonb, jsonb, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_record_clock_correction(uuid, jsonb, jsonb, jsonb, uuid, text, text)
  TO service_role;
