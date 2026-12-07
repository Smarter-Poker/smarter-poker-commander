-- 2026-12-07 Commander: player reputation reviews can be about a room member
--
-- QA wave 2 (agent E). Reputation > New Review answered 500 "Failed To Submit
-- Review" for every room member: pages/api/reputation.js requires the player
-- to be on this room's member roster and writes the member id as player_id,
-- but commander_player_reputation.player_id and
-- commander_player_reputation_scores.player_id were foreign keys to
-- public.profiles, and a room member has no platform profile (23503). Same
-- defect and same fix as 20261207210000_commander_rg_rows_for_room_members.sql:
-- player_id is "the platform profile id OR the room member id", and a review
-- row is tied to its member through member_id. No data is changed. Idempotent.

ALTER TABLE public.commander_player_reputation
  DROP CONSTRAINT IF EXISTS fk_commander_player_reputation_player_id_profiles;
ALTER TABLE public.commander_player_reputation_scores
  DROP CONSTRAINT IF EXISTS fk_commander_player_reputation_scores_player_id_profiles;

ALTER TABLE public.commander_player_reputation
  ADD COLUMN IF NOT EXISTS member_id uuid;

DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_player_reputation_member_id_fkey') THEN
    ALTER TABLE public.commander_player_reputation
      ADD CONSTRAINT commander_player_reputation_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE;
  END IF;
END $fk$;

COMMENT ON COLUMN public.commander_player_reputation.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';
