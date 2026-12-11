BEGIN;
SET LOCAL lock_timeout = '3s';

-- Mobile requests share a venue lock through commit. A second request checks
-- the committed queue again before it inserts. Existing entries stay intact.
CREATE FUNCTION public.commander_guard_public_waitlist_admission()
RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = ''
AS $$
DECLARE
  v_open boolean;
  v_cap integer;
  v_live bigint;
  v_duplicate boolean;
  v_now timestamptz;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(82950231, NEW.venue_id);
  SELECT s.room_open, s.max_waitlist_size INTO v_open, v_cap
  FROM public.commander_venue_settings AS s
  WHERE s.venue_id = NEW.venue_id FOR SHARE;

  IF v_open IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'PWL03', MESSAGE = 'GAME_UNAVAILABLE';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  SELECT count(*), bool_or(
    w.player_id = NEW.player_id
    AND lower(btrim(w.game_type)) = lower(btrim(NEW.game_type))
    AND lower(regexp_replace(coalesce(w.stakes, ''), '[[:space:]$]', '', 'g'))
      = lower(regexp_replace(coalesce(NEW.stakes, ''), '[[:space:]$]', '', 'g'))
  ) INTO v_live, v_duplicate
  FROM public.commander_waitlist AS w
  WHERE w.venue_id = NEW.venue_id AND (
    (w.status = 'waiting' AND (w.hold_expires_at IS NULL OR w.hold_expires_at > v_now))
    OR (w.status = 'called' AND (w.call_expires_at IS NULL OR w.call_expires_at > v_now))
  );

  IF v_duplicate THEN
    RAISE EXCEPTION USING ERRCODE = 'PWL01', MESSAGE = 'ALREADY_ON_WAITLIST';
  END IF;
  IF v_cap > 0 AND v_live >= v_cap THEN
    RAISE EXCEPTION USING ERRCODE = 'PWL02', MESSAGE = 'WAITLIST_FULL';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.commander_guard_public_waitlist_admission() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER commander_guard_public_waitlist_admission
BEFORE INSERT ON public.commander_waitlist FOR EACH ROW
WHEN (NEW.signup_method = 'web' AND NEW.status = 'waiting' AND NEW.player_id IS NOT NULL AND NEW.venue_id IS NOT NULL)
EXECUTE FUNCTION public.commander_guard_public_waitlist_admission();

COMMIT;
