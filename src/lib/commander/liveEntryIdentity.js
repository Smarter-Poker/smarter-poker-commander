/**
 * One live tournament entry per person (2026-12-17).
 *
 * Two partial unique indexes on commander_tournament_entries
 * (supabase/migrations/20261217222000_commander_tournament_entry_live_identity.sql)
 * make the database refuse a second live entry for the same person in the
 * same tournament:
 *
 *   uq_commander_entries_live_player  (tournament_id, player_id)
 *   uq_commander_entries_live_member  (tournament_id, metadata->>'member_id')
 *                                     only when the entry has no player_id
 *
 * A person is identified the way every merge and standings path already
 * identifies them: by player_id when the entry has one, otherwise by the
 * venue member card. An entry with neither has no identity a constraint
 * could use.
 *
 * "Live" is the four statuses that are still in the event plus the paid
 * alternates list. Finished entries (eliminated, cashed, winner) and
 * cancelled entries are outside it, so a re-entry, a paid finish and an
 * unregister never meet the index.
 *
 * Entries seated by a qualifier seeding function carry one of the markers
 * below and are outside the index too: those functions insert one row per
 * qualifier inside one statement or one database function without looking for
 * the player's own registration, and a single collision would abort the whole
 * seeding. They keep today's behaviour until they adopt an existing entry.
 *
 * tests/unit/tournamentEntryLiveIdentity.law.test.js keeps these lists equal
 * to the migration.
 */
import { LIVE_ENTRY_STATUSES } from './tournamentEntryStatus';
import { isUniqueViolation } from './dbErrors';

export const LIVE_PLAYER_ENTRY_INDEX = 'uq_commander_entries_live_player';
export const LIVE_MEMBER_ENTRY_INDEX = 'uq_commander_entries_live_member';

export const LIVE_IDENTITY_STATUSES = Object.freeze([...LIVE_ENTRY_STATUSES, 'alternate']);

export const SEEDED_ENTRY_MARKERS = Object.freeze(['qualification_id', 'league_qualifier_of']);

function errorText(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  return [error.message, error.details, error.hint, error.constraint, error.constraint_name]
    .filter(Boolean)
    .join(' ');
}

/**
 * True when a write was refused because the person already holds a live
 * entry in that tournament. Matched on the index name, so a taken seat, a
 * taken finishing place and a repeated primary key are never mistaken for it.
 */
export function isLiveEntryIdentityConflict(error) {
  if (!isUniqueViolation(error)) return false;
  const text = errorText(error);
  return text.includes(LIVE_PLAYER_ENTRY_INDEX) || text.includes(LIVE_MEMBER_ENTRY_INDEX);
}

/**
 * The index entries one row occupies, as [index name, key] pairs, by the same
 * predicate as the migration. Tests use it to stand in for the constraint.
 */
export function liveIdentityKeys(row) {
  if (!row || !LIVE_IDENTITY_STATUSES.includes(String(row.status || ''))) return [];
  const meta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {};
  if (SEEDED_ENTRY_MARKERS.some((key) => Object.prototype.hasOwnProperty.call(meta, key))) return [];
  if (row.player_id) return [[LIVE_PLAYER_ENTRY_INDEX, `${row.tournament_id}|${row.player_id}`]];
  const member = meta.member_id;
  if (member !== null && member !== undefined && String(member) !== '') return [[LIVE_MEMBER_ENTRY_INDEX, `${row.tournament_id}|${member}`]];
  return [];
}
