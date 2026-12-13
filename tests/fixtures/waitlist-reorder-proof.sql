DO $$
DECLARE
  room int := 8041; signer uuid := gen_random_uuid(); first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid(); transfer uuid := gen_random_uuid(); expired uuid := gen_random_uuid();
  op uuid := gen_random_uuid(); original_time timestamptz := now()-interval '2 hours'; result jsonb;
BEGIN
  INSERT INTO commander_staff VALUES (signer,room,'Host','brush',true);
  INSERT INTO commander_waitlist(id,venue_id,game_type,stakes,status,position,created_at,notes,hold_expires_at)
    VALUES (first_id,room,'Big O','1/2','waiting',1,original_time,NULL,NULL),
      (second_id,room,'BIG_O','$1/$2','waiting',3,now(),NULL,NULL),
      (transfer,room,'BIG O','1/2','waiting',2,now(),'[TC:2]',NULL),
      (expired,room,'BIG O','1/2','waiting',4,now(),NULL,now()-interval '1 minute');
  result := commander_waitlist_reorder(room,signer,op,second_id,'BIG O','1/2',ARRAY[first_id,second_id],'up','Correct Queue Position');
  ASSERT (result->>'to_rank')::int=1;
  ASSERT (SELECT position=3 AND created_at=original_time FROM commander_waitlist WHERE id=first_id);
  ASSERT (SELECT position=1 AND created_at=now() FROM commander_waitlist WHERE id=second_id);
  ASSERT (SELECT position=2 FROM commander_waitlist WHERE id=transfer);
  ASSERT (SELECT position=4 FROM commander_waitlist WHERE id=expired);
  ASSERT commander_waitlist_reorder(room,signer,op,second_id,'BIG O','1/2',ARRAY[first_id,second_id],'up','Correct Queue Position')=result;
  BEGIN
    PERFORM commander_waitlist_reorder(room,signer,gen_random_uuid(),first_id,'BIG O','1/2',ARRAY[first_id,second_id],'down','Manager Direction');
    RAISE EXCEPTION 'stale desk applied';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  BEGIN
    PERFORM commander_waitlist_reorder(room,signer,gen_random_uuid(),transfer,'BIG O','1/2',ARRAY[second_id,transfer],'up','Manager Direction');
    RAISE EXCEPTION 'cross-tier desk applied';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  ASSERT (SELECT count(*)=1 FROM commander_audit_logs WHERE venue_id=room AND staff_id=signer AND metadata->>'reason'='Correct Queue Position');
END $$;
