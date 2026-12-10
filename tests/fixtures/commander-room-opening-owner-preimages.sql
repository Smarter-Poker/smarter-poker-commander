-- Exact existing production owner dependencies, read-only snapshot 2026-12-10.
-- Test fixture only. The new migration reuses, and does not replace, these.

-- auth.role()
CREATE OR REPLACE FUNCTION auth.role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$function$;

-- fn_caller_is_engine()
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;

-- fn_commander_desk_patch(bigint,text[],jsonb,timestamp with time zone,uuid)
CREATE OR REPLACE FUNCTION public.fn_commander_desk_patch(p_venue_id bigint, p_path text[], p_value jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_updated_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_depth integer := COALESCE(array_length(p_path, 1), 0);
  v_found boolean;
  v_desk jsonb;
  v_was timestamptz;
  v_parent jsonb;
  v_stamp timestamptz;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_commander_desk_patch is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_venue_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'venue_required');
  END IF;
  IF v_depth NOT BETWEEN 1 AND 2 OR array_ndims(p_path) <> 1
     OR EXISTS (SELECT 1 FROM unnest(p_path) k WHERE k IS NULL OR k = '') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'path_must_name_one_or_two_keys');
  END IF;

  -- A room with no settings row gets one, so the lock below always has a row.
  INSERT INTO public.commander_venue_settings (venue_id, desk_customization, updated_at)
  VALUES (p_venue_id, '{}'::jsonb, NULL)
  ON CONFLICT (venue_id) DO NOTHING;
  v_found := NOT FOUND;

  SELECT desk_customization, updated_at INTO v_desk, v_was
    FROM public.commander_venue_settings WHERE venue_id = p_venue_id FOR UPDATE;

  IF p_expected_updated_at IS NOT NULL
     AND (NOT v_found OR v_was IS DISTINCT FROM p_expected_updated_at) THEN
    IF NOT v_found THEN
      -- The row this call created is not the version the caller read.
      DELETE FROM public.commander_venue_settings WHERE venue_id = p_venue_id AND updated_at IS NULL;
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'desk_changed', 'updated_at', v_was);
  END IF;

  IF v_desk IS NULL OR jsonb_typeof(v_desk) <> 'object' THEN
    v_desk := '{}'::jsonb;
  END IF;

  IF v_depth = 1 THEN
    v_desk := CASE WHEN p_value IS NULL THEN v_desk - p_path[1]
                   ELSE v_desk || jsonb_build_object(p_path[1], p_value) END;
  ELSE
    v_parent := v_desk -> p_path[1];
    IF v_parent IS NULL OR jsonb_typeof(v_parent) <> 'object' THEN
      v_parent := '{}'::jsonb;
    END IF;
    v_parent := CASE WHEN p_value IS NULL THEN v_parent - p_path[2]
                     ELSE v_parent || jsonb_build_object(p_path[2], p_value) END;
    v_desk := v_desk || jsonb_build_object(p_path[1], v_parent);
  END IF;

  -- updated_at is the version every writer of this value stamps, so it moves
  -- on every patch. Millisecond precision: Commander reads and compares it as
  -- a JavaScript date.
  v_stamp := date_trunc('milliseconds', clock_timestamp());
  IF v_was IS NOT NULL AND v_stamp <= v_was THEN
    v_stamp := date_trunc('milliseconds', v_was) + interval '1 millisecond';
  END IF;

  UPDATE public.commander_venue_settings
     SET desk_customization = v_desk,
         updated_at = v_stamp,
         updated_by = COALESCE(p_updated_by, updated_by)
   WHERE venue_id = p_venue_id;

  RETURN jsonb_build_object('ok', true, 'updated_at', v_stamp, 'created', NOT v_found);
END;
$function$;
