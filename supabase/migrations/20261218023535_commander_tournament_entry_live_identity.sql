-- @live-proof: to_regclass('public.commander_tournament_entries') IS NOT NULL AND (SELECT count(*) = 2 AND bool_and(i.indisunique AND i.indisvalid AND i.indisready AND pg_get_expr(i.indpred, i.indrelid) LIKE '%alternate%' AND pg_get_expr(i.indpred, i.indrelid) LIKE '%league_qualifier_of%') FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = to_regclass('public.commander_tournament_entries') AND c.relname IN ('uq_commander_entries_live_player', 'uq_commander_entries_live_member'))
-- One live tournament entry per person (2026-12-17).
--
-- Registration checked for an existing entry and then inserted. Two cashiers
-- registering the same player at the same moment both passed the check, and
-- the player got two live entries and two buy-in rows. Only the database can
-- refuse the second row.
--
-- Additive: two partial unique indexes, no column, no function, no data change.
--
-- Identity. A person is the entry's player_id when it has one, otherwise the
-- venue member card in metadata->>'member_id'. The member index therefore
-- covers only entries with no player_id: the same member can legitimately
-- appear once with a linked account and once without in the Day 2 flight
-- merge and in league seeding, and those paths group by exactly this rule.
-- An entry with neither has no identity to constrain.
--
-- Live. registered, seated, active, bagged (LIVE_ENTRY_STATUSES) and
-- alternate (a paid place on the waiting list). eliminated, cashed, winner and
-- cancelled are outside, so a re-entry after a bust, a paid finish recorded
-- on a busted entry that was later re-entered, and the online to cage
-- conversion (cancel, then insert, in one transaction) never meet the index.
--
-- Seeded entries are outside. The freeroll seeding functions
-- (commander_freeroll_seed_entry, _seed_batch, _podium_autoseat) stamp
-- metadata.qualification_id and the league final seeding stamps
-- metadata.league_qualifier_of. They insert one row per qualifier without
-- looking for the player's own registration, and one collision would abort
-- the whole seeding. They keep today's behaviour until they adopt an existing
-- entry; the two keys can then be removed from these predicates.
--
-- Fails closed: if a duplicate live pair exists when this runs, index creation
-- raises 23505 and the transaction leaves nothing behind.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_entries_live_player
  ON public.commander_tournament_entries (tournament_id, player_id)
  WHERE player_id IS NOT NULL
    AND status IN ('registered', 'seated', 'active', 'bagged', 'alternate')
    AND NOT (coalesce(metadata, '{}'::jsonb) ?| ARRAY['qualification_id', 'league_qualifier_of']);

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_entries_live_member
  ON public.commander_tournament_entries (tournament_id, (metadata->>'member_id'))
  WHERE player_id IS NULL
    AND metadata->>'member_id' IS NOT NULL
    AND metadata->>'member_id' <> ''
    AND status IN ('registered', 'seated', 'active', 'bagged', 'alternate')
    AND NOT (coalesce(metadata, '{}'::jsonb) ?| ARRAY['qualification_id', 'league_qualifier_of']);

COMMENT ON INDEX public.uq_commander_entries_live_player
  IS 'One live entry per linked player per tournament. Seeded qualifier entries are outside.';
COMMENT ON INDEX public.uq_commander_entries_live_member
  IS 'One live entry per member card per tournament, for entries with no linked player. Seeded qualifier entries are outside.';

COMMIT;
