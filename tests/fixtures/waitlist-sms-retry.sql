-- Isolated data inside the disposable application fixture. This covers DB
-- enforcement even if a stale caller has already passed its API checks.
BEGIN;
INSERT INTO public.commander_waitlist (id,venue_id,status,player_name,game_type,stakes,call_count,last_called_at)
VALUES ('37aa495d-49cd-4686-bc84-e7be9db2ffe4',12,'called','SMS Test','nlh','1/2',1,now());
INSERT INTO public.commander_notifications(id,venue_id,notification_type,channel,metadata)
SELECT 'fa6f51aa-db26-425e-9051-337c9aca719b',venue_id,'called_for_seat','sms',
  jsonb_build_object('attempt','first','waitlist_id',id,'called_at',last_called_at,'call_count',call_count)
FROM public.commander_waitlist WHERE id='37aa495d-49cd-4686-bc84-e7be9db2ffe4';
UPDATE public.commander_notifications SET metadata=metadata || '{"attempt":"second"}'
WHERE id='fa6f51aa-db26-425e-9051-337c9aca719b';
UPDATE public.commander_waitlist SET status='seated' WHERE id='37aa495d-49cd-4686-bc84-e7be9db2ffe4';
DO $$
BEGIN
  UPDATE public.commander_notifications SET metadata=metadata || '{"attempt":"third"}'
    WHERE id='fa6f51aa-db26-425e-9051-337c9aca719b';
  RAISE EXCEPTION 'Incorrectly Allowed Stale SMS';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'STALE_SMS_CALL' THEN RAISE; END IF;
END $$;
ROLLBACK;
