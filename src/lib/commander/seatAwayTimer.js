/**
 * Whose away timer is it? (2026-12-23)
 *
 * The tablets keep Away / Meal Lock timers in the browser by seat number, so
 * the next player to take the seat inherited the last one's countdown and
 * could be called for pick-up on sitting down. Each timer now records who it
 * was started for and is shown only while that same sitting holds the seat.
 */

/** One sitting of one player, or '' when the seat is empty. */
export function seatOccupantKey(player) {
  if (!player) return '';
  // 'seat-3-5' names the chair, not the player, so it identifies nobody.
  const session = String(player.session_id || '');
  if (session && !/^seat-\d+-\d+$/.test(session)) return `session:${session}`;
  if (player.occupancy_id) return `occupancy:${player.occupancy_id}`;
  return `name:${player.player_name || ''}:${player.started_at || ''}`;
}

/** The stored timers that belong to the players seated now, by seat number. */
export function timersForSeated(stored, players) {
  const here = new Map((players || []).filter(Boolean).map((p) => [String(p.seat_number), seatOccupantKey(p)]));
  return Object.fromEntries(Object.entries(stored || {})
    .filter(([seat, timer]) => Boolean(timer?.occupant) && here.get(String(seat)) === timer.occupant));
}
