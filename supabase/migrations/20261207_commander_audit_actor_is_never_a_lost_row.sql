-- 2026-12-07 Commander: an audit row is never lost to its actor
--
-- commander_audit_logs.user_id is a profile and staff_id is a commander_staff
-- row. A staff member who signs in by PIN has no profile, and an owner with no
-- staff row is given a synthetic staff object whose id is their user id. A route
-- that passed either id in the wrong column had the whole row refused (23503),
-- and because audit writes never block the action, nobody was told: the export
-- at 2026-12-07 08:11 UTC left no audit row.
--
-- log_audit_event() is the one door for the helper's writes, so it files each id
-- in the column it belongs to. An id that is neither is kept in
-- metadata.unresolved_actor_id and the row is still written.

DO $preflight$
BEGIN
  IF md5(pg_get_functiondef('public.log_audit_event(integer,uuid,uuid,text,text,text,text,text,jsonb,jsonb)'::regprocedure))
     <> 'd9a6215c312a80fde47201c3ad0ea4ec' THEN
    RAISE EXCEPTION 'log_audit_event changed since it was reviewed; re-read it before replacing it';
  END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION public.log_audit_event(
  p_venue_id integer, p_user_id uuid, p_staff_id uuid, p_actor_type text,
  p_action text, p_action_category text, p_target_type text, p_target_id text,
  p_changes jsonb, p_metadata jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_id uuid;
  v_ip inet;
  v_category text;
  v_meta jsonb;
  v_user uuid;
  v_staff uuid;
  v_actor uuid;
BEGIN
  -- ip arrives inside metadata (helper packs it there); tolerate garbage
  BEGIN
    v_ip := NULLIF(p_metadata->>'ip_address', '')::inet;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  v_meta := (COALESCE(p_metadata, '{}'::jsonb)) - 'ip_address' - 'user_agent' - 'request_id';
  v_category := lower(COALESCE(NULLIF(btrim(p_action_category), ''), 'admin'));
  IF v_category NOT IN ('auth','waitlist','game','table','tournament','player',
                        'promotion','comp','settings','staff','export','admin') THEN
    v_meta := v_meta || jsonb_build_object('category_detail', v_category);
    v_category := 'admin';
  END IF;

  -- Each id goes in the column whose table holds it; the column the caller
  -- named wins when both could hold one.
  SELECT s.id INTO v_staff FROM public.commander_staff s WHERE s.id = p_staff_id;
  SELECT p.id INTO v_user FROM public.profiles p WHERE p.id = p_user_id;
  IF v_staff IS NULL AND p_user_id IS NOT NULL AND v_user IS NULL THEN
    SELECT s.id INTO v_staff FROM public.commander_staff s WHERE s.id = p_user_id;
  END IF;
  IF v_user IS NULL AND p_staff_id IS NOT NULL AND v_staff IS DISTINCT FROM p_staff_id THEN
    SELECT p.id INTO v_user FROM public.profiles p WHERE p.id = p_staff_id;
  END IF;
  IF v_user IS NULL AND v_staff IS NULL THEN
    v_actor := COALESCE(p_staff_id, p_user_id);
    IF v_actor IS NOT NULL THEN
      v_meta := v_meta || jsonb_build_object('unresolved_actor_id', v_actor);
    END IF;
  END IF;

  INSERT INTO public.commander_audit_logs (
    venue_id, user_id, staff_id, actor_type, action, action_category,
    target_type, target_id, changes, metadata,
    ip_address, user_agent, request_id, status, created_at
  ) VALUES (
    p_venue_id, v_user, v_staff, COALESCE(p_actor_type, 'user'),
    p_action, v_category,
    p_target_type, p_target_id, p_changes,
    v_meta,
    v_ip,
    p_metadata->>'user_agent',
    p_metadata->>'request_id',
    'success',
    now()
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;
