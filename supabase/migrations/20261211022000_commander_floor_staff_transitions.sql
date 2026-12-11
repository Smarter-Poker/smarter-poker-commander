-- @live-proof: (SELECT count(*)=2 AND bool_and(has_function_privilege('service_role',oid,'EXECUTE') AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE')) FROM pg_proc WHERE oid IN (to_regprocedure('public.commander_floor_dealer(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_promote(integer,uuid,jsonb)')))
BEGIN;
SET LOCAL lock_timeout = '2s';

-- Close the prior rotation, release displaced dealers and start the next down in one transaction.
CREATE OR REPLACE FUNCTION public.commander_floor_dealer(p_venue integer, p_key uuid, p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  answer jsonb;
  dealer commander_dealers%rowtype;
  target commander_tables%rowtype;
  rotation commander_dealer_rotations%rowtype;
  action text := coalesce(p_change->>'action','assign');
  target_rotation uuid;
  next_status text;
  label text;
  tick timestamptz := clock_timestamp();
BEGIN
  answer := commander_floor_begin(p_venue,p_key,'dealer',p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;
  IF action NOT IN ('assign','push','break','return','clock_off') THEN
    RAISE EXCEPTION USING errcode='P0400',message='Unknown dealer action.';
  END IF;
  IF action='assign' AND p_change->>'table_id' IS NULL THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a table for the assignment.';
  END IF;
  -- Same lock order as commander_floor_push: table, roster, rotations.
  IF p_change->>'table_id' IS NOT NULL THEN
    SELECT * INTO target FROM commander_tables WHERE venue_id=p_venue AND id=(p_change->>'table_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0404',message='Table not found in this room.'; END IF;
  END IF;
  PERFORM id FROM commander_dealers WHERE venue_id=p_venue ORDER BY id FOR UPDATE;
  SELECT * INTO dealer FROM commander_dealers WHERE venue_id=p_venue AND id=(p_change->>'dealer_id')::uuid AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0404',message='Dealer not found in this room.'; END IF;
  SELECT * INTO rotation FROM commander_dealer_rotations WHERE venue_id=p_venue AND dealer_id=dealer.id AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1 FOR UPDATE;
  IF (p_change ? 'expected_rotation' AND rotation.id IS DISTINCT FROM (p_change->>'expected_rotation')::uuid)
    OR (p_change ? 'expected_status' AND dealer.current_status IS DISTINCT FROM p_change->>'expected_status') THEN
    RAISE EXCEPTION USING errcode='P0409',message='The dealer assignment changed. Refresh the roster.';
  END IF;
  IF action='return' AND rotation.id IS NOT NULL THEN
    RAISE EXCEPTION USING errcode='P0409',message='The dealer is at a table. Refresh the roster.';
  END IF;

  IF action IN ('push','assign') AND target.id IS NOT NULL THEN
    IF p_change ? 'expected_target_rotation' THEN
      SELECT id INTO target_rotation FROM commander_dealer_rotations WHERE venue_id=p_venue AND ended_at IS NULL
        AND (table_id=target.id OR table_number=target.table_number) ORDER BY started_at DESC LIMIT 1 FOR UPDATE;
      IF target_rotation IS DISTINCT FROM (p_change->>'expected_target_rotation')::uuid THEN
        RAISE EXCEPTION USING errcode='P0409',message='The destination dealer changed. Review the table.';
      END IF;
    END IF;
    next_status := 'dealing';
    label := concat(dealer.name, CASE WHEN action='push' THEN ' Pushed To Table ' ELSE ' Assigned To Table ' END,target.table_number);
    IF rotation.id IS NULL OR (rotation.table_id IS DISTINCT FROM target.id AND rotation.table_number IS DISTINCT FROM target.table_number) THEN
      WITH ended AS (
        UPDATE commander_dealer_rotations SET ended_at=tick WHERE venue_id=p_venue AND ended_at IS NULL
          AND (dealer_id=dealer.id OR table_id=target.id OR table_number=target.table_number) RETURNING dealer_id
      )
      UPDATE commander_dealers SET current_status='available',break_started_at=NULL
        WHERE venue_id=p_venue AND id<>dealer.id AND id IN (SELECT dealer_id FROM ended);
      INSERT INTO commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number,started_at)
        VALUES(p_venue,dealer.id,dealer.name,target.id,target.table_number,tick) RETURNING * INTO rotation;
    END IF;
    answer := jsonb_build_object('assignment',to_jsonb(rotation),'message',label);
  ELSE
    UPDATE commander_dealer_rotations SET ended_at=tick WHERE venue_id=p_venue AND dealer_id=dealer.id AND ended_at IS NULL;
    next_status := CASE action WHEN 'break' THEN 'on_break' WHEN 'clock_off' THEN 'off_duty' ELSE 'available' END;
    label := concat(dealer.name,CASE action WHEN 'break' THEN ' Is Now On Break' WHEN 'clock_off' THEN ' Clocked Off'
      WHEN 'return' THEN ' Returned To Available' ELSE ' Pushed Off Table' END);
    answer := jsonb_build_object('message',label);
  END IF;
  UPDATE commander_dealers SET current_status=next_status,break_started_at=CASE WHEN next_status='on_break' THEN coalesce(break_started_at,tick) END
    WHERE venue_id=p_venue AND id=dealer.id;
  UPDATE commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_key;
  RETURN answer;
END $$;

-- Re-root the selected feeder and all direct siblings in one update. Descendants retain their links.
CREATE OR REPLACE FUNCTION public.commander_floor_promote(p_venue integer, p_key uuid, p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  answer jsonb;
  prior commander_games%rowtype;
  chosen commander_games%rowtype;
  ancestor uuid;
BEGIN
  answer := commander_floor_begin(p_venue,p_key,'promote',p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;
  PERFORM id FROM commander_games WHERE venue_id=p_venue AND status IN ('waiting','running') ORDER BY id FOR UPDATE;
  SELECT * INTO prior FROM commander_games WHERE venue_id=p_venue AND id=(p_change->>'old_main_game_id')::uuid;
  SELECT * INTO chosen FROM commander_games WHERE venue_id=p_venue AND id=(p_change->>'new_main_game_id')::uuid;
  IF prior.id IS NULL OR chosen.id IS NULL THEN RAISE EXCEPTION USING errcode='P0403',message='Game is outside this room.'; END IF;
  IF prior.id=chosen.id OR prior.status NOT IN ('waiting','running') OR chosen.status NOT IN ('waiting','running') OR
     prior.is_must_move IS TRUE OR prior.parent_game_id IS NOT NULL OR chosen.is_must_move IS NOT TRUE OR
     lower(prior.game_type) IS DISTINCT FROM lower(chosen.game_type) OR
     regexp_replace(prior.stakes,'[$[:space:]]','','g') IS DISTINCT FROM regexp_replace(chosen.stakes,'[$[:space:]]','','g') THEN
    RAISE EXCEPTION USING errcode='P0409',message='The feeder chain changed. Refresh before promoting.';
  END IF;
  WITH RECURSIVE parents(id,parent_game_id) AS (
    SELECT chosen.id,chosen.parent_game_id UNION
    SELECT g.id,g.parent_game_id FROM commander_games g JOIN parents p ON g.id=p.parent_game_id
      WHERE g.venue_id=p_venue AND g.status IN ('waiting','running')
  ) SELECT id INTO ancestor FROM parents WHERE id=prior.id;
  IF ancestor IS NULL THEN RAISE EXCEPTION USING errcode='P0409',message='Choose a feeder from this chain.'; END IF;
  UPDATE commander_games SET is_must_move=(id<>chosen.id),parent_game_id=CASE WHEN id<>chosen.id THEN chosen.id END
    WHERE venue_id=p_venue AND status IN ('waiting','running') AND (id IN (prior.id,chosen.id) OR parent_game_id=prior.id);
  answer := jsonb_build_object('new_main_game_id',chosen.id,'old_main_game_id',prior.id,'message','Main Table Promoted Successfully');
  UPDATE commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_key;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.commander_floor_dealer(integer,uuid,jsonb), public.commander_floor_promote(integer,uuid,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_floor_dealer(integer,uuid,jsonb), public.commander_floor_promote(integer,uuid,jsonb) TO service_role;
COMMIT;
