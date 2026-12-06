-- 2026-12-06 Commander: seat rows are not readable by every signed-in user
--
-- commander_seats_read was `USING (true)` for `authenticated`, and `anon` held
-- table SELECT. Seat rows carry the seated player's full name and buy-in
-- amount, so any smarter.poker account could read every room's seating through
-- the public API key. No browser code reads this table directly (every reader
-- is a server route using the service role), so access is narrowed to the
-- seated player and that venue's active staff.

DROP POLICY IF EXISTS commander_seats_read ON public.commander_seats;
CREATE POLICY commander_seats_read ON public.commander_seats
  FOR SELECT TO authenticated
  USING (
    player_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.commander_games g
      WHERE g.id = commander_seats.game_id
        AND public.fn_user_is_active_staff_at_venue(g.venue_id)
    )
  );

REVOKE SELECT ON TABLE public.commander_seats FROM anon;
