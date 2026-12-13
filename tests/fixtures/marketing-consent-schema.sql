CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE supabase_admin BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated,service_role;
CREATE TABLE public.commander_player_preferences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid NOT NULL,
 venue_id integer, notification_preferences jsonb DEFAULT '{}'::jsonb,
 preferred_games jsonb, notes text, updated_at timestamptz DEFAULT now(),
 CONSTRAINT commander_player_preferences_player_id_venue_id_key UNIQUE(player_id,venue_id)
);
ALTER TABLE public.commander_player_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY captain_prefs_select ON public.commander_player_preferences FOR SELECT USING(player_id=(SELECT auth.uid()));
CREATE POLICY captain_prefs_insert ON public.commander_player_preferences FOR INSERT WITH CHECK(player_id=(SELECT auth.uid()));
CREATE POLICY captain_prefs_update ON public.commander_player_preferences FOR UPDATE USING(player_id=(SELECT auth.uid()));
CREATE POLICY captain_prefs_delete ON public.commander_player_preferences FOR DELETE USING(player_id=(SELECT auth.uid()));
GRANT SELECT,INSERT,UPDATE ON public.commander_player_preferences TO anon,authenticated,service_role;
GRANT REFERENCES ON public.commander_player_preferences TO service_role;
