/**
 * Who may hold a tournament seat at the table (owner ruling 2026-12-22).
 *
 * A table tablet shows a player only once the entry is paid, and a dealer never
 * adds anyone: the cage registers, the dealer checks the receipt or the ID.
 */
import { isEntryPaid } from './checkinCode';

/** Money already taken on another entry: a flight carried to Day 2, a league seat, a drill. */
const CARRIED_MARKERS = ['source_flight_id', 'merged_from_flights', 'combined_into_day2', 'league_rank', 'is_sandbox_drill'];
/** Qualified in an online flight, bought in there (merge-flights.js import). */
const ONLINE_FLIGHT = 'club_arena_online_flight';

function isFreeEvent(tournament) {
  if (!tournament || tournament.buyin_amount === undefined) return false;
  return ['buyin_amount', 'buyin_fee', 'bounty_amount'].every((key) => Number(tournament[key] || 0) === 0);
}

export function isTableSeatPaid(entry, tournament) {
  const meta = entry?.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
  if (isFreeEvent(tournament)) return true;
  // An older tablet scan stamped the dealer as cashier on an entry nobody had paid for.
  if (meta.cage_settlement_pending === true && !entry.payment_method && !meta.cage_registered_at) return false;
  if (meta.source === ONLINE_FLIGHT) return true;
  return isEntryPaid(entry) || CARRIED_MARKERS.some((key) => (Array.isArray(meta[key]) ? meta[key].length > 0 : Boolean(meta[key])));
}

export const ENTRY_UNPAID = 'ENTRY_UNPAID';
export const NOT_IN_TOURNAMENT = 'NOT_IN_TOURNAMENT';

export function unpaidSeatError(playerName) {
  return { code: ENTRY_UNPAID, message: `${playerName || 'This Player'} Has Not Paid For This Tournament. Send Them To The Cage.` };
}

export function notInTournamentError(playerName) {
  return { code: NOT_IN_TOURNAMENT, message: `${playerName || 'This Player'} Has No Seat In This Tournament. They Buy In At The Cage.` };
}
