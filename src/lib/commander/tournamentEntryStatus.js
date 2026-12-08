/**
 * Which tournament entries are still in the event (2026-12-08).
 *
 * Three definitions had drifted apart: the database counter
 * (update_tournament_stats) counted only 'seated' and 'active', the TD floor
 * view counted 'active', 'seated', 'bagged', and elimination, the clock and
 * registration counted all four below. A running event played without a seat
 * draw showed "Players: 0 / 6" on the lobby TV. This is the one list; the
 * database function uses the same four (migration
 * 20261208170200_commander_players_remaining_counts_every_live_entry.sql) and
 * tests/unit/tournamentLiveEntries.law.test.js keeps them equal.
 *
 * Seat occupancy is a different question (a bagged player holds no seat); use
 * SEATED_ENTRY_STATUSES for that.
 */
export const LIVE_ENTRY_STATUSES = Object.freeze(['registered', 'seated', 'active', 'bagged']);
export const SEATED_ENTRY_STATUSES = Object.freeze(['seated', 'active']);

export function isLiveEntry(entry) {
  return Boolean(entry) && LIVE_ENTRY_STATUSES.includes(String(entry.status || ''));
}
