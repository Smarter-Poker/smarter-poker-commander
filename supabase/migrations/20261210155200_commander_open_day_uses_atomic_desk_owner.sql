-- Install before the Commander API switches to this RPC. Existing writers
-- remain compatible until the subsequent invariant migration is installed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE FUNCTION public.fn_commander_open_day(
  p_venue_id bigint,
  p_opening_record jsonb,
  p_updated_by uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_saved jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_commander_open_day is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'Venue is required' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(
    jsonb_typeof(p_opening_record) = 'object'
    AND jsonb_typeof(p_opening_record->'business_date') = 'string'
    AND p_opening_record->>'business_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(p_opening_record->>'business_date', 'date')
    AND jsonb_typeof(p_opening_record->'opened_at') = 'string'
    AND p_opening_record->>'opened_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$'
    AND pg_input_is_valid(p_opening_record->>'opened_at', 'timestamp with time zone')
    AND CASE WHEN jsonb_typeof(p_opening_record->'opening_bank') = 'number'
      THEN (p_opening_record->>'opening_bank')::numeric >= 0 ELSE false END,
    false
  ) THEN
    RAISE EXCEPTION 'A valid recorded room opening is required' USING ERRCODE = '23514';
  END IF;
  IF (p_opening_record->>'opened_at')::timestamptz > clock_timestamp() THEN
    RAISE EXCEPTION 'Room opening cannot be in the future' USING ERRCODE = '23514';
  END IF;

  -- Reuse the existing row-locking owner. Its locks stay held until this entire
  -- RPC commits, and any exception rolls back both patches and the open flag.
  v_saved := public.fn_commander_desk_patch(p_venue_id,
    ARRAY['tc_config','last_open_day'], p_opening_record, NULL, p_updated_by);
  IF v_saved->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Opening record was not saved' USING ERRCODE = '40001';
  END IF;
  v_saved := public.fn_commander_desk_patch(p_venue_id,
    ARRAY['tc_config','room_status'], '"open"'::jsonb, NULL, p_updated_by);
  IF v_saved->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Room status was not saved' USING ERRCODE = '40001';
  END IF;
  -- Keep the desk owner's monotonic version instead of overwriting it with
  -- the earlier application timestamp.
  UPDATE public.commander_venue_settings SET room_open = true WHERE venue_id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room settings disappeared during opening' USING ERRCODE = '40001';
  END IF;
  RETURN jsonb_build_object('ok', true, 'updated_at', v_saved->'updated_at');
END;
$$;
REVOKE ALL ON FUNCTION public.fn_commander_open_day(bigint,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_open_day(bigint,jsonb,uuid) TO service_role;
COMMIT;
