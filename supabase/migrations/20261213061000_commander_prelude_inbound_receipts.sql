-- Original Prelude message ownership spans both command callback protocols.
-- Contains no phone, message body, API credential or private reply text.
CREATE TABLE public.commander_sms_inbound_receipts (
  message_id text PRIMARY KEY CHECK (message_id ~ '^im_[A-Za-z0-9_-]{1,120}$'),
  event_id text NOT NULL,
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  state text NOT NULL CHECK (state IN ('processing','action_complete','reply_started','replied','reply_unknown','reply_rejected','action_unknown')),
  reply_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.commander_sms_inbound_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_sms_inbound_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.commander_sms_inbound_receipts TO service_role;
COMMENT ON TABLE public.commander_sms_inbound_receipts IS 'At-most-once inbound command/reply ownership. Processing and unknown outcomes require explicit review, never automated replay.';
-- @live-proof: SELECT count(*) = 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_sms_inbound_receipts';

-- Only the bounded JOIN transaction holds this room lock. No player or room lockout persists.
CREATE FUNCTION public.commander_sms_join_waitlist(p_venue integer, p_game uuid, p_phone text, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '2s' AS $$
DECLARE g public.commander_games%rowtype; t public.commander_tables%rowtype; v_max integer; v_id uuid; v_open boolean; v_now timestamptz;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{9,14}$' THEN
    RETURN jsonb_build_object('joined',false,'reason','invalid_phone');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(82950231, p_venue);
  SELECT room_open,max_waitlist_size INTO v_open,v_max FROM public.commander_venue_settings WHERE venue_id=p_venue FOR SHARE;
  IF v_open IS DISTINCT FROM TRUE THEN RETURN jsonb_build_object('joined',false,'reason','room_closed'); END IF;
  v_now := pg_catalog.clock_timestamp();
  PERFORM 1 FROM public.poker_venues WHERE id=p_venue FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('joined',false,'reason','room_unavailable'); END IF;
  SELECT * INTO g FROM public.commander_games WHERE id=p_game AND venue_id=p_venue AND status IN ('waiting','running') FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('joined',false,'reason','game_unavailable'); END IF;
  IF g.table_id IS NOT NULL THEN
    SELECT * INTO t FROM public.commander_tables WHERE id=g.table_id AND venue_id=p_venue FOR SHARE;
    IF NOT FOUND OR t.tournament_id IS NOT NULL OR t.table_purpose='tournament' OR (t.mode IS NOT NULL AND t.mode<>'cash') THEN
      RETURN jsonb_build_object('joined',false,'reason','game_unavailable');
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM public.commander_waitlist w WHERE w.venue_id=p_venue AND ((w.status='waiting' AND (w.hold_expires_at IS NULL OR w.hold_expires_at>v_now)) OR (w.status='called' AND (w.call_expires_at IS NULL OR w.call_expires_at>v_now)))
    AND lower(w.game_type)=lower(g.game_type)
    AND regexp_replace(lower(w.stakes),'[$[:space:]]','','g')=regexp_replace(lower(g.stakes),'[$[:space:]]','','g')
    AND (CASE WHEN length(regexp_replace(w.player_phone,'[^0-9]','','g'))=10 THEN '+1' ELSE '+' END || regexp_replace(w.player_phone,'[^0-9]','','g'))=p_phone) THEN
    RETURN jsonb_build_object('joined',false,'reason','already_waiting');
  END IF;
  IF v_max>0 AND (SELECT count(*) FROM public.commander_waitlist WHERE venue_id=p_venue AND ((status='waiting' AND (hold_expires_at IS NULL OR hold_expires_at>v_now)) OR (status='called' AND (call_expires_at IS NULL OR call_expires_at>v_now))))>=v_max THEN
    RETURN jsonb_build_object('joined',false,'reason','full');
  END IF;
  INSERT INTO public.commander_waitlist(venue_id,game_type,stakes,player_name,player_phone,status,signup_method,notes)
    VALUES(p_venue,lower(g.game_type),trim(g.stakes),coalesce(nullif(trim(p_name),''),'SMS Player'),p_phone,'waiting','phone','[SMS JOIN]') RETURNING id INTO v_id;
  RETURN jsonb_build_object('joined',true,'entry_id',v_id);
END $$;
REVOKE ALL ON FUNCTION public.commander_sms_join_waitlist(integer,uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_sms_join_waitlist(integer,uuid,text,text) TO service_role;
