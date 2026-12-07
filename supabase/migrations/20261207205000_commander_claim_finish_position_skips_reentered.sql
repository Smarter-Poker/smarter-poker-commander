-- 2026-12-07 QA wave 2 (agent I, tournaments): hardening of
-- commander_claim_finish_position against places held by re-entered entries.
--
-- The function numbers a bust by walking DOWN from the live field count to the
-- first place no other entry holds. A player's finish is the finish of their
-- LAST entry, so a busted entry that has since been re-entered must not hold a
-- place. Wave 1 released that place in register.js, but only there: any other
-- path that creates the re-entry (kiosk, a restore, a retried request, a
-- release whose UPDATE failed) left the place held, and every later bust was
-- then recorded one place too high (venue 3707, QA-B Main Event: 6th was paid
-- 5th-place money).
--
-- Now, under the same tournament row lock, the function first releases the
-- place of every busted entry that a live (not cancelled) entry re-entered -
-- linked by the reentry_of column or metadata->>'reentry_of' - keeping the old
-- place in metadata.released_finish_position. An entry that was paid is never
-- touched (nothing is taken back from a player), and the walk-down also ignores
-- superseded entries so a paid superseded entry cannot push a bust up a place.
--
-- Same signature, same return shape, same callers. CREATE OR REPLACE only.

BEGIN;

CREATE OR REPLACE FUNCTION public.commander_claim_finish_position(
  p_entry_id uuid,
  p_tournament_id uuid,
  p_eliminated_by uuid DEFAULT NULL::uuid
)
RETURNS TABLE(finish_position integer, remaining_after integer, entry jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_remaining integer;
  v_pos integer;
  v_row commander_tournament_entries%ROWTYPE;
BEGIN
  PERFORM 1 FROM commander_tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament % not found', p_tournament_id;
  END IF;

  -- Release places held by busted entries that were re-entered. A paid entry
  -- keeps its row untouched.
  UPDATE commander_tournament_entries old
     SET metadata = COALESCE(old.metadata, '{}'::jsonb)
                    || jsonb_build_object('released_finish_position', old.finish_position,
                                          'released_by', 'commander_claim_finish_position'),
         finish_position = NULL
   WHERE old.tournament_id = p_tournament_id
     AND old.status = 'eliminated'
     AND old.finish_position IS NOT NULL
     AND COALESCE(old.payout_amount, 0) <= 0
     AND EXISTS (
       SELECT 1 FROM commander_tournament_entries re
        WHERE re.tournament_id = p_tournament_id
          AND re.id <> old.id
          AND re.status <> 'cancelled'
          AND (re.reentry_of = old.id OR re.metadata->>'reentry_of' = old.id::text)
     );

  -- FIELD COUNT, not seat occupancy. Must match the status set the UPDATE
  -- below is willing to eliminate.
  --   'registered' - paid and in the event.
  --   'bagged'     - multi-day, chips in a bag, still alive.
  --   'alternate'  - NOT in the field yet. Correctly excluded.
  SELECT count(*) INTO v_remaining
  FROM commander_tournament_entries e
  WHERE e.tournament_id = p_tournament_id
    AND e.status IN ('registered', 'seated', 'active', 'bagged');

  IF v_remaining IS NULL OR v_remaining < 1 THEN
    v_remaining := 1;
  END IF;

  v_pos := v_remaining;
  WHILE v_pos > 1 AND EXISTS (
    SELECT 1 FROM commander_tournament_entries e
    WHERE e.tournament_id = p_tournament_id
      AND e.finish_position = v_pos
      AND e.id <> p_entry_id
      AND e.status <> 'cancelled'
      AND NOT EXISTS (
        SELECT 1 FROM commander_tournament_entries re
         WHERE re.tournament_id = p_tournament_id
           AND re.id <> e.id
           AND re.status <> 'cancelled'
           AND (re.reentry_of = e.id OR re.metadata->>'reentry_of' = e.id::text)
      )
  ) LOOP
    v_pos := v_pos - 1;
  END LOOP;

  UPDATE commander_tournament_entries e
  SET status = 'eliminated',
      eliminated_at = now(),
      eliminated_by = COALESCE(p_eliminated_by, e.eliminated_by),
      finish_position = v_pos,
      table_number = NULL,
      seat_number = NULL
  WHERE e.id = p_entry_id
    AND e.tournament_id = p_tournament_id
    AND e.status IN ('registered', 'seated', 'active', 'bagged')
  RETURNING e.* INTO v_row;

  IF v_row.id IS NULL THEN
    RETURN;
  END IF;

  finish_position := v_pos;
  remaining_after := GREATEST(v_remaining - 1, 0);
  entry := to_jsonb(v_row);
  RETURN NEXT;
END;
$function$;

COMMENT ON FUNCTION public.commander_claim_finish_position(uuid, uuid, uuid) IS
  'Numbers a bust. Places held by busted entries that were re-entered are released first (unpaid ones) and ignored (all), so a re-entry never pushes later busts up a place. 2026-12-07.';

COMMIT;
