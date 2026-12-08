-- 2026-12-07 QA wave 2 (agent I, tournaments): B-27 and B-28.
--
-- B-27. commander_leaderboard_entries (the Leaderboard Builder boards) keyed a
-- player on player_id, a FOREIGN KEY to profiles. Only platform accounts have a
-- profile. Tournament walk-ins have no id at all, and venue members are
-- commander_members ids (every commander_table_sessions.member_id is a member
-- id, 286 of 286 rows on 2026-12-07), so the FK refused them and the boards
-- never showed walk-ins or venue members. A board row now carries a
-- player_key, the one identity rule used everywhere a person is counted:
--   'p:<profile uuid>'  platform account
--   'm:<member uuid>'   venue member card (no account)
--   'n:<lower(name)>'   walk-in known only by name
-- player_id keeps its FK and is filled only for platform accounts; member_id
-- and player_name are the other two identities. Unique on
-- (leaderboard_id, player_key) so the recalculation upserts on it.
--
-- B-28. Finishing a tournament never touched league standings. Standings get
-- the same player_key, and a per-event results table records what each event
-- gave each player in each league. Standings are rebuilt from those rows, so
-- applying the same finished event twice changes nothing (idempotent).
--
-- Additive only: new nullable columns, backfill of the new key from the
-- existing player_id, one new table, unique indexes. Nothing is dropped.

BEGIN;

-- ---------------------------------------------------------------- B-27
ALTER TABLE public.commander_leaderboard_entries
  ADD COLUMN IF NOT EXISTS player_key text,
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS member_id uuid;

UPDATE public.commander_leaderboard_entries
   SET player_key = 'p:' || player_id::text
 WHERE player_key IS NULL AND player_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_leaderboard_entries_board_player_key
  ON public.commander_leaderboard_entries (leaderboard_id, player_key);

COMMENT ON COLUMN public.commander_leaderboard_entries.player_key IS
  'One identity per person: p:<profile id>, m:<commander_members id> or n:<lower(name)>. Walk-ins and venue members have no profile, so player_id (FK to profiles) cannot hold them.';

-- ---------------------------------------------------------------- B-28
ALTER TABLE public.commander_league_standings
  ADD COLUMN IF NOT EXISTS player_key text,
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS member_id uuid;

UPDATE public.commander_league_standings
   SET player_key = 'p:' || player_id::text
 WHERE player_key IS NULL AND player_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_league_standings_league_player_key
  ON public.commander_league_standings (league_id, player_key);

COMMENT ON COLUMN public.commander_league_standings.player_key IS
  'Same identity rule as commander_leaderboard_entries.player_key. Rows from finished tournaments are rebuilt from commander_league_event_results.';

CREATE TABLE IF NOT EXISTS public.commander_league_event_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  venue_id integer NOT NULL,
  player_key text NOT NULL,
  player_id uuid,
  member_id uuid,
  player_name text,
  finish_position integer,
  points integer NOT NULL DEFAULT 0,
  cashed boolean NOT NULL DEFAULT false,
  won boolean NOT NULL DEFAULT false,
  earnings numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_league_event_results_once
  ON public.commander_league_event_results (league_id, tournament_id, player_key);
CREATE INDEX IF NOT EXISTS idx_commander_league_event_results_league
  ON public.commander_league_event_results (league_id);

COMMENT ON TABLE public.commander_league_event_results IS
  'What one finished tournament gave one player in one league. Unique per (league, tournament, player_key) so re-applying an event is a no-op; league standings are the sum of these rows.';

-- Same access posture as the other commander_ tables: service role only.
ALTER TABLE public.commander_league_event_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_league_event_results FROM public, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_league_event_results TO service_role;

COMMIT;
