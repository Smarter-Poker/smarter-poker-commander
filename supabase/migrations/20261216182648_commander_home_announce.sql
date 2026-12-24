-- @live-proof: to_regprocedure('public.commander_home_announce(uuid,uuid,text,text,boolean,boolean,text,text,boolean)') IS NOT NULL AND to_regclass('public.commander_home_announcement_receipts') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE public.commander_home_announcement_receipts (
  sender uuid NOT NULL,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  request_key text NOT NULL,
  fingerprint bytea NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(sender,group_id,request_key)
);
ALTER TABLE public.commander_home_announcement_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_home_announcement_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.commander_home_announce(
  p_group_id uuid, p_caller_user_id uuid, p_title text, p_body text,
  p_include_members boolean, p_include_followers boolean, p_link_path text,
  p_request_key text, p_push boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  g public.commander_home_groups%ROWTYPE;
  prior public.commander_home_announcement_receipts%ROWTYPE;
  fingerprint_input bytea;
  destination text;
  counts jsonb;
BEGIN
  IF p_caller_user_id IS NULL OR coalesce(length(btrim(p_title)),0) NOT BETWEEN 1 AND 200
     OR coalesce(length(btrim(p_body)),0) NOT BETWEEN 1 AND 2000
     OR coalesce(p_request_key,'') !~ '^[A-Za-z0-9_-]{8,128}$'
     OR p_push IS NULL OR p_include_members IS NULL OR p_include_followers IS NULL
     OR NOT (p_include_members OR p_include_followers)
  THEN RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST'); END IF;

  SELECT * INTO g FROM public.commander_home_groups WHERE id=p_group_id AND is_active FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','GROUP_NOT_FOUND'); END IF;
  IF g.owner_id IS DISTINCT FROM p_caller_user_id AND NOT EXISTS (
    SELECT 1 FROM public.commander_home_members WHERE group_id=p_group_id AND user_id=p_caller_user_id
      AND role='admin' AND status='approved' AND banned_at IS NULL
  ) THEN RETURN jsonb_build_object('success',false,'error','NOT_GROUP_STAFF'); END IF;

  fingerprint_input := sha256(convert_to(jsonb_build_array(p_title,p_body,p_include_members,p_include_followers,p_link_path,p_push)::text,'UTF8'));
  PERFORM pg_advisory_xact_lock(hashtextextended(p_group_id::text||p_caller_user_id::text||p_request_key,0));
  SELECT * INTO prior FROM public.commander_home_announcement_receipts
    WHERE sender=p_caller_user_id AND group_id=p_group_id AND request_key=p_request_key;
  IF FOUND THEN
    IF prior.fingerprint<>fingerprint_input THEN
      RETURN jsonb_build_object('success',false,'error','REQUEST_CONFLICT');
    END IF;
    RETURN prior.result;
  END IF;
  IF public.fn_try_consume_home_rate_limit(p_caller_user_id,'home_broadcast_group',5,60) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','RATE_LIMIT_EXCEEDED');
  END IF;

  IF to_regclass('public.social_pages') IS NOT NULL THEN
    SELECT '/hub/home-games/'||slug INTO destination FROM public.social_pages
      WHERE linked_entity_type='home_group' AND linked_entity_id=p_group_id::text LIMIT 1;
  END IF;
  destination := coalesce(p_link_path,destination,'/home-game/'||g.club_code);
  -- Honor both membership and global mutes even for people following the same group.
  WITH audience AS (
    SELECT m.user_id, true AS member FROM public.commander_home_members m
    WHERE p_include_members AND m.group_id=p_group_id AND m.status='approved'
      AND m.user_id<>p_caller_user_id AND m.banned_at IS NULL
      AND m.notifications_enabled IS NOT FALSE AND m.notify_announcements IS NOT FALSE
    UNION
    SELECT f.user_id,false FROM public.commander_home_group_follows f
    WHERE p_include_followers AND f.group_id=p_group_id AND f.notify_announcements
      AND f.user_id<>p_caller_user_id AND NOT EXISTS (
        SELECT 1 FROM public.commander_home_members m WHERE m.group_id=p_group_id AND m.user_id=f.user_id
          AND (m.banned_at IS NOT NULL OR m.status IN ('banned','declined','removed')
            OR m.notifications_enabled IS FALSE OR m.notify_announcements IS FALSE
            OR (p_include_members AND m.status='approved'))
      )
  ), inserted AS (
    INSERT INTO public.notifications(user_id,type,title,message,link,data,read)
    SELECT a.user_id, CASE WHEN a.member THEN 'home_group_announcement' ELSE 'home_group_announcement_followed' END,
      g.name||': '||p_title,p_body,destination,
      jsonb_build_object('group_id',p_group_id,'via',CASE WHEN a.member THEN 'announcement' ELSE 'follow' END)
        || CASE WHEN p_push THEN '{}'::jsonb ELSE '{"_push":"in_app_only"}'::jsonb END,false
    FROM audience a WHERE NOT EXISTS (
      SELECT 1 FROM public.user_notification_preferences p WHERE p.user_id=a.user_id AND p.home_game_announcements IS FALSE
    )
    RETURNING type
  )
  SELECT jsonb_build_object('success',true,'members_notified',count(*) FILTER (WHERE type='home_group_announcement'),
    'followers_notified',count(*) FILTER (WHERE type='home_group_announcement_followed'),'total',count(*))
    INTO counts FROM inserted;
  INSERT INTO public.commander_home_announcement_receipts(sender,group_id,request_key,fingerprint,result)
    VALUES(p_caller_user_id,p_group_id,p_request_key,fingerprint_input,counts);
  INSERT INTO public.commander_home_audit_log(group_id,actor_id,target_type,target_id,action,metadata)
    VALUES(p_group_id,p_caller_user_id,'group',p_group_id,'roster_broadcast',counts||jsonb_build_object('push_requested',p_push));
  RETURN counts;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_home_announce(uuid,uuid,text,text,boolean,boolean,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_home_announce(uuid,uuid,text,text,boolean,boolean,text,text,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
