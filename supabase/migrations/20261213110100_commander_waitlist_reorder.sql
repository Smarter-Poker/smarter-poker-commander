-- @live-proof: to_regprocedure('public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text)') IS NOT NULL AND has_function_privilege('service_role','public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE FUNCTION public.commander_waitlist_reorder(
  p_venue integer, p_actor uuid, p_request uuid, p_entry uuid, p_type text, p_stakes text,
  p_expected uuid[], p_direction text, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  answer jsonb; actor text; owner_profile uuid; queue_ids uuid[]; transfers uuid[];
  regular uuid[]; tier uuid[]; previous_rank int; next_rank int; original_slots int[];
BEGIN
  IF p_request IS NULL OR p_expected IS NULL OR p_entry IS NULL OR
     coalesce(p_direction,'') NOT IN ('up','down','top') OR
     coalesce(p_reason,'') NOT IN ('Correct Queue Position','Player Requested Change','Manager Direction') THEN
    RAISE EXCEPTION USING ERRCODE='P0400', MESSAGE='Invalid queue adjustment.';
  END IF;
  SELECT coalesce(nullif(display_name,''),role) INTO actor FROM commander_staff
    WHERE id=p_actor AND venue_id=p_venue AND is_active IS TRUE FOR SHARE;
  IF NOT FOUND THEN
    SELECT owner_id INTO owner_profile FROM commander_subscriptions WHERE venue_id=p_venue
      AND owner_id=p_actor AND status IN ('active','trialing') FOR SHARE;
    IF FOUND THEN actor := 'Owner'; END IF;
  END IF;
  IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0403', MESSAGE='An active staff signer is required.'; END IF;
  answer := commander_floor_begin(p_venue,p_request,'waitlist_reorder',jsonb_build_object(
    'actor',p_actor,'entry',p_entry,'game',commander_waitlist_game_key(p_type,p_stakes),
    'direction',p_direction,'reason',p_reason,'expected',p_expected));
  IF answer IS NOT NULL THEN RETURN answer; END IF;
  PERFORM commander_waitlist_game_lock(p_venue,p_type,p_stakes);

  -- Serialize with signups and closure. Lock in ID order before comparing the
  -- same source priority and queue order reviewed by the host.
  WITH locked AS MATERIALIZED (
    SELECT w.id, w.position, w.created_at, coalesce(
      lower(substring(w.notes FROM '(?i)\[SOURCE:([a-z_]+)\]')),
      CASE WHEN w.notes ~* '\[TC:' THEN 'table_change' ELSE lower(coalesce(w.signup_method,'')) END
    )='table_change' AS transfer
    FROM commander_waitlist w
    WHERE w.venue_id=p_venue AND w.status='waiting'
      AND commander_waitlist_game_key(w.game_type,w.stakes)=commander_waitlist_game_key(p_type,p_stakes)
      AND (w.hold_expires_at IS NULL OR w.hold_expires_at>clock_timestamp())
      AND commander_cash_waitlist_row(w)
    ORDER BY w.id FOR UPDATE OF w
  )
  SELECT array_agg(id ORDER BY position NULLS LAST,created_at,id),
    array_agg(id ORDER BY position NULLS LAST,created_at,id) FILTER (WHERE transfer),
    array_agg(id ORDER BY position NULLS LAST,created_at,id) FILTER (WHERE NOT transfer)
    INTO queue_ids,transfers,regular FROM locked;
  tier := CASE WHEN p_entry=ANY(transfers) THEN transfers ELSE regular END;
  previous_rank := array_position(tier,p_entry);
  next_rank := CASE p_direction WHEN 'top' THEN 1 WHEN 'up' THEN previous_rank-1 ELSE previous_rank+1 END;
  IF previous_rank IS NULL OR tier IS DISTINCT FROM p_expected OR next_rank=previous_rank OR next_rank NOT BETWEEN 1 AND cardinality(tier) THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='Queue changed.', DETAIL='QUEUE_CHANGED';
  END IF;
  -- Keep other priority groups in their existing slots. Dense ranks repair
  -- equal or missing positions without changing any player's original arrival.
  SELECT array_agg(array_position(queue_ids,id) ORDER BY ordinal) INTO original_slots
    FROM unnest(tier) WITH ORDINALITY AS items(id,ordinal);
  tier := array_remove(tier,p_entry);
  tier := tier[1:next_rank-1] || ARRAY[p_entry] || tier[next_rank:cardinality(tier)];
  FOR i IN 1..cardinality(tier) LOOP
    queue_ids[original_slots[i]] := tier[i];
  END LOOP;
  UPDATE commander_waitlist w SET position=ordered.ordinal
    FROM unnest(queue_ids) WITH ORDINALITY AS ordered(id,ordinal)
    WHERE w.id=ordered.id AND w.venue_id=p_venue AND w.position IS DISTINCT FROM ordered.ordinal;
  answer := jsonb_build_object('entry_id',p_entry,'direction',p_direction,'reordered',true,
    'from_rank',previous_rank,'to_rank',next_rank,'reason',p_reason);
  INSERT INTO commander_audit_logs(venue_id,user_id,staff_id,actor_type,actor_name,action,action_category,target_type,target_id,target_name,metadata)
    SELECT p_venue,owner_profile,CASE WHEN owner_profile IS NULL THEN p_actor END,
      CASE WHEN owner_profile IS NULL THEN 'staff' ELSE 'user' END,actor,'reorder','waitlist','commander_waitlist',w.id,w.player_name,
      answer || jsonb_build_object('game_type',w.game_type,'stakes',w.stakes,'request_id',p_request)
    FROM commander_waitlist w WHERE w.id=p_entry AND w.venue_id=p_venue;
  UPDATE commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_request;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_waitlist_reorder(integer,uuid,uuid,uuid,text,text,uuid[],text,text) TO service_role;
COMMIT;
