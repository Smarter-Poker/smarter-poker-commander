-- The roster belongs to a qualification. An attendance record is staff-managed
-- and is never inferred from a player's name or a different tournament.
CREATE TABLE public.commander_freeroll_attendance (
  qualification_id uuid PRIMARY KEY REFERENCES public.commander_freeroll_qualifications(id) ON DELETE CASCADE,
  registered_at timestamptz NOT NULL DEFAULT now(),
  checked_in_at timestamptz,
  CONSTRAINT check_in_after_registration CHECK (checked_in_at IS NULL OR checked_in_at >= registered_at)
);
ALTER TABLE public.commander_freeroll_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_freeroll_attendance FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_freeroll_attendance TO service_role;

CREATE FUNCTION public.commander_freeroll_mark_attendance(
  p_venue_id integer, p_freeroll_id uuid, p_qualification_id uuid, p_action text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  event_row public.commander_freerolls%ROWTYPE;
  qualified boolean;
BEGIN
  SELECT * INTO event_row FROM public.commander_freerolls
  WHERE id = p_freeroll_id AND venue_id = p_venue_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  SELECT is_qualified INTO qualified FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id AND freeroll_id = p_freeroll_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF event_row.qualification_type = 'tournament_points' OR event_row.status IN ('cancelled','completed')
     OR qualified IS NOT TRUE THEN RETURN 'unavailable'; END IF;
  IF p_action = 'register' THEN
    INSERT INTO public.commander_freeroll_attendance (qualification_id) VALUES (p_qualification_id)
    ON CONFLICT (qualification_id) DO NOTHING;
  ELSIF p_action = 'check_in' THEN
    UPDATE public.commander_freeroll_attendance
    SET checked_in_at = COALESCE(checked_in_at, clock_timestamp()) WHERE qualification_id = p_qualification_id;
    IF NOT FOUND THEN RETURN 'registration_required'; END IF;
  ELSE
    RETURN 'invalid_action';
  END IF;
  RETURN 'ok';
END
$$;
REVOKE ALL ON FUNCTION public.commander_freeroll_mark_attendance(integer,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_mark_attendance(integer,uuid,uuid,text) TO service_role;
