-- 2026-12-07 Commander: responsible-gaming rows can belong to a room member
--
-- QA wave 2, item O-1. commander_self_exclusions.player_id and
-- commander_spending_limits.player_id were foreign keys to public.profiles.
-- A room member (commander_members) has no platform profile, so every staff
-- exclusion and every spending limit written for a member was refused with
-- 23503 and the screen answered 500. Every reader of these two tables already
-- matches player_id against the member id as well as the profile id
-- (members/search, members/scan, members/checkin, waitlist, time-billing,
-- tournaments/register, responsible-gaming/check), so player_id is now "the
-- platform profile id OR the room member id".
--
-- member_id is added beside it so a member-owned row is tied to its member:
-- the API writes member_id = player_id for a member, and the row goes with
-- the member if the member row is ever deleted. Platform-player rows keep
-- member_id NULL.
--
-- No data is changed. Idempotent: guarded DROP CONSTRAINT, ADD COLUMN IF NOT EXISTS.

ALTER TABLE public.commander_self_exclusions
  DROP CONSTRAINT IF EXISTS fk_commander_self_exclusions_player_id_profiles;
ALTER TABLE public.commander_spending_limits
  DROP CONSTRAINT IF EXISTS fk_commander_spending_limits_player_id_profiles;

ALTER TABLE public.commander_self_exclusions
  ADD COLUMN IF NOT EXISTS member_id uuid;
ALTER TABLE public.commander_spending_limits
  ADD COLUMN IF NOT EXISTS member_id uuid;

DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_self_exclusions_member_id_fkey') THEN
    ALTER TABLE public.commander_self_exclusions
      ADD CONSTRAINT commander_self_exclusions_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_spending_limits_member_id_fkey') THEN
    ALTER TABLE public.commander_spending_limits
      ADD CONSTRAINT commander_spending_limits_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE;
  END IF;
END $fk$;

CREATE INDEX IF NOT EXISTS commander_self_exclusions_member_id_idx
  ON public.commander_self_exclusions (member_id) WHERE member_id IS NOT NULL;

COMMENT ON COLUMN public.commander_self_exclusions.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';
COMMENT ON COLUMN public.commander_spending_limits.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';
