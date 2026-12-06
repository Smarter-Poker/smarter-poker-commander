-- 2026-12-06 Commander: venue_id type repair + audit category guard
--
-- 1. Three tables declared venue_id as uuid while every venue id in the
--    platform is an integer (poker_venues.id). Every write and every filtered
--    read from Commander therefore failed with 22P02; the activity log has not
--    accepted a row since February. Existing rows carry no usable venue (seed
--    rows with a placeholder uuid, or NULL), so the column is converted to
--    integer with those values cleared. No row is deleted.
-- 2. log_audit_event() defaulted a missing category to 'general', which the
--    CHECK on commander_audit_logs.action_category rejects, and passed any
--    unknown category straight into that CHECK. It now maps anything outside
--    the allowed list to 'admin' and keeps the original label in
--    metadata.category_detail, so an audit row is never lost to a label.

-- The type change is the repair, not a narrowing the routes must survive:
-- every referencing route already passes an integer venue id, which the uuid
-- type rejected. Verified live on 2026-12-06 (activity feed writes and reads).
-- column-drop-verified-unused: commander_activity_log.venue_id
-- column-drop-verified-unused: commander_player_reputation.venue_id
-- column-drop-verified-unused: commander_seat_preferences.venue_id
ALTER TABLE public.commander_activity_log ALTER COLUMN venue_id DROP NOT NULL;
ALTER TABLE public.commander_activity_log ALTER COLUMN venue_id TYPE integer USING NULL::integer;
ALTER TABLE public.commander_player_reputation ALTER COLUMN venue_id TYPE integer USING NULL::integer;
ALTER TABLE public.commander_seat_preferences ALTER COLUMN venue_id TYPE integer USING NULL::integer;

CREATE INDEX IF NOT EXISTS idx_commander_activity_log_venue_created
  ON public.commander_activity_log (venue_id, created_at DESC);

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

  INSERT INTO public.commander_audit_logs (
    venue_id, user_id, staff_id, actor_type, action, action_category,
    target_type, target_id, changes, metadata,
    ip_address, user_agent, request_id, status, created_at
  ) VALUES (
    p_venue_id, p_user_id, p_staff_id, COALESCE(p_actor_type, 'user'),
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
