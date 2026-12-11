-- Preserve an existing Day 2 chair while merging a later qualifying bag.
-- Lock the event against a concurrent start and compare the observed stack
-- and provenance against the entry. One stale row rolls back the whole batch.
CREATE FUNCTION public.commander_merge_day2_stacks(p_tournament_id uuid, p_venue_id integer, p_updates jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  receipt record;
  event_status text;
  applied integer := 0;
BEGIN
  SELECT status INTO event_status FROM public.commander_tournaments
  WHERE id = p_tournament_id AND venue_id = p_venue_id FOR UPDATE;
  IF NOT FOUND OR event_status NOT IN ('registration','registering','scheduled') THEN
    RAISE EXCEPTION 'Day 2 has changed' USING ERRCODE = '40001';
  END IF;
  FOR receipt IN SELECT * FROM jsonb_to_recordset(p_updates) AS changes(
    id uuid, previous_chips integer, previous_metadata jsonb, chips integer, metadata jsonb
  ) ORDER BY id LOOP
    UPDATE public.commander_tournament_entries SET current_chips = receipt.chips, metadata = receipt.metadata
    WHERE id = receipt.id AND tournament_id = p_tournament_id AND status = 'seated'
      AND current_chips = receipt.previous_chips AND metadata = receipt.previous_metadata
      AND receipt.chips >= receipt.previous_chips;
    IF NOT FOUND THEN RAISE EXCEPTION 'Day 2 stack changed' USING ERRCODE = '40001'; END IF;
    applied := applied + 1;
  END LOOP;
  RETURN applied;
END
$$;
REVOKE ALL ON FUNCTION public.commander_merge_day2_stacks(uuid,integer,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_merge_day2_stacks(uuid,integer,jsonb) TO service_role;
