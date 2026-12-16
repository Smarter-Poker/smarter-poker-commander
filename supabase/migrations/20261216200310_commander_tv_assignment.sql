-- @live-proof: to_regprocedure('public.commander_swap_tv_screens(integer,uuid,uuid,integer,integer)') IS NOT NULL AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.commander_table_displays'::regclass AND tgname='commander_guard_tv_assignment' AND tgenabled='O') AND NOT has_function_privilege('authenticated','public.commander_swap_tv_screens(integer,uuid,uuid,integer,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.commander_table_displays
  ADD COLUMN IF NOT EXISTS assignment_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assignment_version integer NOT NULL DEFAULT 0;

-- Applies to every writer, including zone presets, cloning and restore.
-- A heartbeat is not an assignment change. Manager unlock must be separate.
CREATE OR REPLACE FUNCTION public.commander_guard_tv_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.assignment_version := 0;
    IF NEW.assignment_locked AND current_user IN ('authenticated','anon') THEN
      RAISE EXCEPTION 'Manager required' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  changed := ROW(OLD.display_mode, OLD.rotation_screens, OLD.rotation_interval,
                 OLD.config->'tv_schedule', OLD.config->'stream_overlay', OLD.device_id, OLD.venue_id)
    IS DISTINCT FROM ROW(NEW.display_mode, NEW.rotation_screens, NEW.rotation_interval,
                 NEW.config->'tv_schedule', NEW.config->'stream_overlay', NEW.device_id, NEW.venue_id);
  IF OLD.assignment_locked AND changed THEN
    RAISE EXCEPTION 'Unlock TV before changing its assignment' USING ERRCODE='PT409';
  END IF;
  -- Preserve ON DELETE SET NULL when a tournament is removed by the FK.
  IF NEW.clock_tournament_id IS DISTINCT FROM OLD.clock_tournament_id THEN
    IF OLD.assignment_locked AND NOT (pg_trigger_depth()>1 AND NEW.clock_tournament_id IS NULL) THEN
      RAISE EXCEPTION 'Unlock TV before changing its assignment' USING ERRCODE='PT409';
    END IF;
    changed := true;
  END IF;
  IF NEW.assignment_locked IS DISTINCT FROM OLD.assignment_locked THEN
    IF current_user IN ('authenticated','anon') THEN
      RAISE EXCEPTION 'Manager required' USING ERRCODE='42501';
    END IF;
    changed := true;
  END IF;
  NEW.assignment_version := OLD.assignment_version + changed::integer;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.commander_guard_tv_assignment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS commander_guard_tv_assignment ON public.commander_table_displays;
CREATE TRIGGER commander_guard_tv_assignment BEFORE INSERT OR UPDATE ON public.commander_table_displays
FOR EACH ROW EXECUTE FUNCTION public.commander_guard_tv_assignment();

CREATE OR REPLACE FUNCTION public.commander_swap_tv_screens(
  p_venue_id integer, p_first uuid, p_second uuid, p_first_version integer, p_second_version integer
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  n integer;
BEGIN
  IF p_first = p_second THEN RETURN false; END IF;
  -- Deterministic lock order and expected assignment revisions prevent a
  -- concurrent/replayed swap from silently reversing the first operator.
  PERFORM id FROM public.commander_table_displays
    WHERE venue_id = p_venue_id AND id IN (p_first,p_second)
    AND device_type IN ('tv','monitor','projector') AND NOT assignment_locked
    AND assignment_version = CASE WHEN id=p_first THEN p_first_version ELSE p_second_version END
    AND display_mode IS NOT NULL AND display_mode <> 'stream_overlay'
    AND (config->'tv_schedule' IS NULL OR config->'tv_schedule'->>'enabled'='false')
    ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 2 THEN RETURN false; END IF;

  UPDATE public.commander_table_displays AS dest
    SET display_mode=src.display_mode, rotation_interval=src.rotation_interval,
        rotation_screens=src.rotation_screens, clock_tournament_id=src.clock_tournament_id
    FROM public.commander_table_displays AS src
    WHERE dest.id IN (p_first,p_second) AND src.id IN (p_first,p_second)
      AND dest.id <> src.id AND dest.venue_id=p_venue_id AND src.venue_id=p_venue_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 2 THEN RAISE EXCEPTION 'TV swap interrupted'; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.commander_swap_tv_screens(integer,uuid,uuid,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_swap_tv_screens(integer,uuid,uuid,integer,integer) TO service_role;
-- Partial receiver observations must never replace newer manager settings.
CREATE OR REPLACE FUNCTION public.commander_update_tv_observations(
  p_venue_id integer, p_device_id text, p_expected jsonb, p_next jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF p_next IS NULL OR jsonb_typeof(p_next) <> 'object' OR p_next = '{}'::jsonb THEN RETURN false; END IF;
  IF p_next - ARRAY['audio_blocked','drift_ms','last_pa_played_at','slide_impressions',
                     'slide_impressions_daily','impression_receipts'] <> '{}'::jsonb THEN RETURN false; END IF;
  UPDATE public.commander_table_displays
    SET config=coalesce(config,'{}'::jsonb) || p_next
    WHERE venue_id=p_venue_id AND device_id=p_device_id AND config IS NOT DISTINCT FROM p_expected;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.commander_update_tv_observations(integer,text,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_update_tv_observations(integer,text,jsonb,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
