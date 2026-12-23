/**
 * Feeder order: the time a player is ranked by on a feeder list.
 *
 * The feeder list of a must-move game is every movable player on its feeder
 * tables in the order of commander_seats.seated_at. A room chooses what that
 * time means when a player changes tables inside one game
 * (commander_venue_settings.desk_customization.feederOrder):
 *
 *   original (default)  the time the player first sat in this game today. A
 *                       seat change, a break away from the table, a table
 *                       change or a move between feeder tables keeps it.
 *   reseat              the time restarts when the player changes tables. A
 *                       seat change at the same table still keeps it.
 *
 * A player who moves to a different game always starts a new time. The same
 * rule is installed in the database as commander_seat_time_after_move
 * (20261223051732); seatTimeAfterMove is its mirror for the two moves the API
 * still writes itself (a timed session moved from a tablet).
 */
import { waitlistGameKey } from './waitlistGameChoices';

export const FEEDER_ORDER_ORIGINAL = 'original';
export const FEEDER_ORDER_RESEAT = 'reseat';
export const FEEDER_ORDERS = Object.freeze([FEEDER_ORDER_ORIGINAL, FEEDER_ORDER_RESEAT]);

export const FEEDER_ORDER_CHOICES = Object.freeze([
  { value: FEEDER_ORDER_ORIGINAL, label: 'Original Time', detail: 'A Player Keeps The Time They First Sat In This Game Today Across Seat Changes, Breaks And Table Moves' },
  { value: FEEDER_ORDER_RESEAT, label: 'Time At This Table', detail: 'A Player Starts A New Time When They Change Tables' },
]);

/** The room's feeder order from its desk customization; anything unknown is the default. */
export function readFeederOrder(custom) {
  return custom && custom.feederOrder === FEEDER_ORDER_RESEAT ? FEEDER_ORDER_RESEAT : FEEDER_ORDER_ORIGINAL;
}

/** A settings value is valid when it is absent or one of the two orders. */
export function isFeederOrder(value) {
  return value === undefined || value === null || FEEDER_ORDERS.includes(value);
}

const sameGame = (from, to) => Boolean(from && to && from.id != null && String(from.id) === String(to.id));
const sameGameGroup = (from, to) => Boolean(from && to && from.game_type && to.game_type
  && waitlistGameKey(from.game_type, from.stakes) === waitlistGameKey(to.game_type, to.stakes));

/**
 * The seated_at a player carries to the seat they move to.
 * fromGame / toGame: { id, game_type, stakes } of the games at the two seats (null when a table has none).
 * seatedAt: the time on the seat they leave. now: the time of the move. Both ISO strings.
 */
export function seatTimeAfterMove({ feederOrder, fromGame, toGame, seatedAt, now }) {
  const kept = Date.parse(seatedAt || '');
  const at = Date.parse(now || '');
  if (!Number.isFinite(kept) || (Number.isFinite(at) && kept > at)) return now;
  if (!fromGame || !toGame) return now;
  if (sameGame(fromGame, toGame)) return seatedAt;
  if (feederOrder === FEEDER_ORDER_RESEAT) return now;
  return sameGameGroup(fromGame, toGame) ? seatedAt : now;
}
