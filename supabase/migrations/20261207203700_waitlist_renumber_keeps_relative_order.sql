-- Waitlist renumbering keeps the desk's order (QA wave 2, item A12, 2026-12-07).
--
-- recalculate_waitlist_positions() runs AFTER every UPDATE/DELETE on
-- commander_waitlist. When a waiting player leaves the list (seated, removed,
-- passed, deleted) it renumbered the rest of that game's list
-- ROW_NUMBER() OVER (ORDER BY created_at), i.e. by JOIN TIME. Move Up, Move
-- Down, drag reorder and Pass all work by changing `position`, so the next time
-- anybody left the list every one of those decisions was silently undone and
-- the list snapped back to join order.
--
-- The fix: renumber by the CURRENT position (join time and id only break ties
-- and place rows that have no position yet), so the numbers close the gap left
-- by the departed player while the relative order the floor set is kept.
-- Rows whose number does not change are not rewritten.
--
-- No table or trigger change: the existing trigger waitlist_position_trigger
-- keeps calling this function. CREATE OR REPLACE is idempotent.

CREATE OR REPLACE FUNCTION public.recalculate_waitlist_positions()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF (TG_OP = 'UPDATE' AND NEW.status IN ('seated', 'removed', 'passed') AND OLD.status = 'waiting') OR
     (TG_OP = 'DELETE' AND OLD.status = 'waiting') THEN
    WITH ranked AS (
      SELECT id,
             ROW_NUMBER() OVER (ORDER BY position ASC NULLS LAST, created_at ASC, id ASC) AS new_position
      FROM commander_waitlist
      WHERE venue_id = COALESCE(NEW.venue_id, OLD.venue_id)
        AND game_type = COALESCE(NEW.game_type, OLD.game_type)
        AND stakes = COALESCE(NEW.stakes, OLD.stakes)
        AND status = 'waiting'
    )
    UPDATE commander_waitlist w
    SET position = r.new_position
    FROM ranked r
    WHERE w.id = r.id
      AND w.position IS DISTINCT FROM r.new_position;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

COMMENT ON FUNCTION public.recalculate_waitlist_positions() IS
  'Closes the gap when a waiting player leaves a list. Orders by current position (then join time, id) so Move Up / Pass / reorder survive. QA wave 2 A12, 2026-12-07.';
