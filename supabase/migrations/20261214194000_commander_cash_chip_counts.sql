-- @live-proof: (SELECT count(*)=5 FROM information_schema.columns WHERE table_schema='public' AND ((table_name='commander_table_seats' AND column_name IN ('current_chips','last_chip_count_at','occupancy_id')) OR (table_name='commander_table_sessions' AND column_name IN ('current_chips','last_chip_count_at')))) AND to_regprocedure('public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)') IS NOT NULL AND has_function_privilege('service_role','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE') AND (SELECT count(*)=2 FROM pg_trigger WHERE tgname IN ('commander_cash_seat_chip_identity','commander_cash_session_chip_identity') AND NOT tgisinternal AND tgenabled='O')
-- Informational stack counts. These never change prepaid time, buy-ins,
-- cash transactions, member balances, or money owed by a player.
BEGIN;
SET LOCAL lock_timeout='2s';

ALTER TABLE public.commander_table_sessions
  ADD COLUMN IF NOT EXISTS current_chips integer CHECK (current_chips BETWEEN 0 AND 2000000000),
  ADD COLUMN IF NOT EXISTS last_chip_count_at timestamptz;
ALTER TABLE public.commander_table_seats
  ADD COLUMN IF NOT EXISTS current_chips integer CHECK (current_chips BETWEEN 0 AND 2000000000),
  ADD COLUMN IF NOT EXISTS last_chip_count_at timestamptz,
  ADD COLUMN IF NOT EXISTS occupancy_id uuid NOT NULL DEFAULT gen_random_uuid();

-- A physical seat is reused. A new occupant must never inherit its previous
-- count or its stale editor token. Explicit server moves carry the occupancy
-- token and count together; all other reseating paths start with no count.
CREATE OR REPLACE FUNCTION public.commander_cash_seat_chip_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'occupied' THEN
      NEW.current_chips := NULL;
      NEW.last_chip_count_at := NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM 'occupied'
     OR OLD.status IS DISTINCT FROM 'occupied'
     OR NEW.member_id IS DISTINCT FROM OLD.member_id
     OR NEW.player_name IS DISTINCT FROM OLD.player_name
     OR NEW.seated_at IS DISTINCT FROM OLD.seated_at THEN
    IF NEW.status IS DISTINCT FROM 'occupied' OR NEW.occupancy_id IS NOT DISTINCT FROM OLD.occupancy_id THEN
      NEW.current_chips := NULL;
      NEW.last_chip_count_at := NULL;
      NEW.occupancy_id := gen_random_uuid();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS commander_cash_seat_chip_identity ON public.commander_table_seats;
CREATE TRIGGER commander_cash_seat_chip_identity
  BEFORE INSERT OR UPDATE ON public.commander_table_seats
  FOR EACH ROW EXECUTE FUNCTION public.commander_cash_seat_chip_identity();

-- Sessions move with their player, so table/seat changes retain the count.
-- Reusing a session for a different member or a new sitting resets it.
CREATE OR REPLACE FUNCTION public.commander_cash_session_chip_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.member_id IS DISTINCT FROM OLD.member_id
     OR NEW.player_name IS DISTINCT FROM OLD.player_name
     OR NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    NEW.current_chips := NULL;
    NEW.last_chip_count_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS commander_cash_session_chip_identity ON public.commander_table_sessions;
CREATE TRIGGER commander_cash_session_chip_identity
  BEFORE UPDATE ON public.commander_table_sessions
  FOR EACH ROW EXECUTE FUNCTION public.commander_cash_session_chip_identity();

CREATE OR REPLACE FUNCTION public.commander_set_cash_chip_count(
  p_venue_id integer,
  p_table_number integer,
  p_seat_number integer,
  p_chip_count integer,
  p_expected_session_id uuid,
  p_expected_occupancy_id uuid,
  p_expected_chip_count integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  target_table public.commander_tables%ROWTYPE;
  target_session public.commander_table_sessions%ROWTYPE;
  target_seat public.commander_table_seats%ROWTYPE;
  previous_count integer;
  counted_at timestamptz := clock_timestamp();
  result_player_name text;
BEGIN
  IF p_chip_count IS NULL OR p_chip_count < 0 OR p_chip_count > 2000000000
     OR p_table_number < 1 OR p_seat_number < 1
     OR (p_expected_session_id IS NULL) = (p_expected_occupancy_id IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_CHIP_UPDATE');
  END IF;
  SELECT * INTO target_table FROM public.commander_tables
    WHERE venue_id = p_venue_id AND table_number = p_table_number FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND'); END IF;
  IF target_table.mode = 'tournament' OR target_table.table_purpose = 'tournament' OR target_table.tournament_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TABLE_MODE_CHANGED');
  END IF;
  IF target_table.max_seats IS NOT NULL AND p_seat_number > target_table.max_seats THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_CHIP_UPDATE');
  END IF;

  -- Match the floor's lock order: table, physical seat, then session. Taking
  -- the session first could deadlock an in-flight seat transfer.
  SELECT * INTO target_seat FROM public.commander_table_seats
    WHERE venue_id = p_venue_id AND table_number = p_table_number AND seat_number = p_seat_number FOR UPDATE;

  IF p_expected_session_id IS NOT NULL THEN
    SELECT * INTO target_session FROM public.commander_table_sessions
      WHERE id = p_expected_session_id AND venue_id = p_venue_id
        AND table_number = p_table_number AND seat_number = p_seat_number
        AND status IN ('active','paused','meal_break') FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'STALE_PLAYER'); END IF;
    previous_count := target_session.current_chips;
    result_player_name := target_session.player_name;
  ELSE
    PERFORM id FROM public.commander_table_sessions
      WHERE venue_id = p_venue_id AND table_number = p_table_number AND seat_number = p_seat_number
        AND status IN ('active','paused','meal_break') FOR UPDATE;
    IF FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'STALE_PLAYER'); END IF;
    IF target_seat.status IS DISTINCT FROM 'occupied' OR target_seat.occupancy_id IS DISTINCT FROM p_expected_occupancy_id THEN
      RETURN jsonb_build_object('ok', false, 'code', 'STALE_PLAYER');
    END IF;
    previous_count := target_seat.current_chips;
    result_player_name := target_seat.player_name;
  END IF;
  IF previous_count IS DISTINCT FROM p_expected_chip_count THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CHIP_COUNT_CHANGED');
  END IF;

  IF p_expected_session_id IS NOT NULL THEN
    UPDATE public.commander_table_sessions SET current_chips = p_chip_count, last_chip_count_at = counted_at
      WHERE id = target_session.id AND venue_id = p_venue_id;
    -- Mirror only this occupant, never a different desk-seated player.
    UPDATE public.commander_table_seats SET current_chips = p_chip_count, last_chip_count_at = counted_at
      WHERE venue_id = p_venue_id AND table_number = p_table_number AND seat_number = p_seat_number
        AND status = 'occupied' AND member_id IS NOT DISTINCT FROM target_session.member_id
        AND player_name IS NOT DISTINCT FROM target_session.player_name;
  ELSE
    UPDATE public.commander_table_seats SET current_chips = p_chip_count, last_chip_count_at = counted_at
      WHERE venue_id = p_venue_id AND table_number = p_table_number AND seat_number = p_seat_number
        AND occupancy_id = p_expected_occupancy_id AND status = 'occupied';
  END IF;
  RETURN jsonb_build_object(
    'ok', true, 'session_id', p_expected_session_id, 'occupancy_id', p_expected_occupancy_id,
    'player_name', result_player_name, 'previous_chips', previous_count, 'chip_count', p_chip_count,
    'delta', CASE WHEN previous_count IS NULL THEN NULL ELSE p_chip_count - previous_count END,
    'last_chip_count_at', counted_at
  );
END;
$$;
REVOKE ALL ON FUNCTION public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer) TO service_role;
REVOKE ALL ON FUNCTION public.commander_cash_seat_chip_identity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_cash_session_chip_identity() FROM PUBLIC, anon, authenticated;

COMMIT;
