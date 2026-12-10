-- @live-proof: On 2026-12-10 each of venues 1996 and 3710 had seven Early and seven Late Flight fixtures in the tagged test batch, without recurrence identity.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.commander_tournaments ADD COLUMN IF NOT EXISTS schedule_group_id uuid;
WITH fixtures AS (
  SELECT id, first_value(id) OVER (PARTITION BY venue_id, name ORDER BY scheduled_start, id) AS group_id
  FROM public.commander_tournaments
  WHERE venue_id IN (1996,3710)
    AND settings->>'test_batch' = 'commander-test-week-20261210'
    AND name IN ('Test Freeroll - Early Flight','Test Freeroll - Late Flight')
    AND scheduled_start >= '2026-12-10 00:00-06' AND scheduled_start < '2026-12-17 00:00-06'
)
UPDATE public.commander_tournaments t SET schedule_group_id = f.group_id
FROM fixtures f WHERE t.id = f.id AND t.schedule_group_id IS NULL;

CREATE OR REPLACE FUNCTION public.commander_reschedule_tournaments(
  p_venue_id bigint, p_id uuid, p_scope text, p_local_start timestamp, p_zone text,
  p_expected jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public SET timezone = 'UTC' AS $$
DECLARE
  source public.commander_tournaments%ROWTYPE;
  item public.commander_tournaments%ROWTYPE;
  wall timestamp;
  instant timestamptz;
  changes jsonb := '[]';
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('one','future') OR p_local_start IS NULL OR p_zone IS NULL THEN
    RAISE EXCEPTION 'Invalid schedule request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO source FROM public.commander_tournaments WHERE venue_id=p_venue_id AND id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tournament not found' USING ERRCODE = 'P0002'; END IF;
  IF source.status NOT IN ('scheduled','registration','registering') OR source.scheduled_start IS NULL OR source.scheduled_start <= now() THEN
    RAISE EXCEPTION 'Only upcoming events can be rescheduled' USING ERRCODE = '40001';
  END IF;
  FOR item IN SELECT t.* FROM public.commander_tournaments t
    WHERE t.venue_id=p_venue_id AND (t.id=p_id OR (
      p_scope='future' AND coalesce(t.schedule_group_id,t.id)=coalesce(source.schedule_group_id,source.id)
      AND t.scheduled_start>=source.scheduled_start))
      AND t.status IN ('scheduled','registration','registering') AND t.scheduled_start>now()
    ORDER BY t.scheduled_start,t.id FOR UPDATE
  LOOP
    IF item.id=p_id AND item.scheduled_start<>source.scheduled_start THEN
      RAISE EXCEPTION 'Schedule changed. Preview again.' USING ERRCODE = '40001';
    END IF;
    wall := (item.scheduled_start AT TIME ZONE p_zone) + (p_local_start - (source.scheduled_start AT TIME ZONE p_zone));
    instant := wall AT TIME ZONE p_zone;
    IF instant<=now() OR (instant AT TIME ZONE p_zone)<>wall THEN
      RAISE EXCEPTION 'Choose a future time that exists at the venue' USING ERRCODE = '22023';
    END IF;
    changes := changes || jsonb_build_array(jsonb_build_object('id',item.id,'name',item.name,
      'before',item.scheduled_start,'after',instant));
  END LOOP;
  IF NOT changes @> jsonb_build_array(jsonb_build_object('id',p_id)) THEN
    RAISE EXCEPTION 'Schedule changed. Preview again.' USING ERRCODE = '40001';
  END IF;
  IF p_expected IS NOT NULL THEN
    IF changes<>p_expected THEN RAISE EXCEPTION 'Schedule changed. Preview again.' USING ERRCODE = '40001'; END IF;
    UPDATE public.commander_tournaments t SET scheduled_start=c.after,
      registration_opens=CASE WHEN t.registration_opens>now() THEN t.registration_opens+(c.after-c.before) ELSE t.registration_opens END,
      resume_time=t.resume_time+(c.after-c.before)
    FROM jsonb_to_recordset(changes) AS c(id uuid,before timestamptz,after timestamptz)
    WHERE t.id=c.id AND t.venue_id=p_venue_id;
  END IF;
  RETURN changes;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_reschedule_tournaments(bigint,uuid,text,timestamp,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_reschedule_tournaments(bigint,uuid,text,timestamp,text,jsonb) TO service_role;
COMMIT;
