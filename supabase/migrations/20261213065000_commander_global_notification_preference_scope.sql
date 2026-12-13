-- @live-proof: EXISTS(SELECT FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.oid=to_regclass('public.commander_player_preferences_scope_uidx') AND i.indrelid='public.commander_player_preferences'::regclass AND i.indisunique AND i.indisvalid AND i.indnullsnotdistinct AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=2 AND pg_get_indexdef(i.indexrelid,1,true)='player_id' AND pg_get_indexdef(i.indexrelid,2,true)='venue_id')
BEGIN;
SET LOCAL lock_timeout = '2s';
-- A NULL venue is the player's global preference scope, not an absent key.
-- Keep the existing composite constraint and its dependencies. This additional
-- index also participates in existing ON CONFLICT(player_id,venue_id) inference.
-- Existing duplicate scopes fail atomically; no preference rows are discarded.
CREATE UNIQUE INDEX commander_player_preferences_scope_uidx
ON public.commander_player_preferences(player_id, venue_id) NULLS NOT DISTINCT;
COMMIT;
