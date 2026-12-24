/**
 * The seat time a player carries when the API itself moves them between two
 * table seats (a timed session moved from a tablet, a member who scans in at a
 * new seat). The transactional moves decide the same thing in the database
 * (commander_seat_time_after_move); the rule is src/lib/commander/feederOrder.
 *
 * Never throws and never blocks a move: when the room cannot be read the seat
 * starts a new time, which is what every move did before 2026-12-22.
 */
import { readFeederOrder, seatTimeAfterMove } from './feederOrder';

async function runningGameAt(supabase, venueId, tableNumber) {
  const { data: tables, error: tableErr } = await supabase.from('commander_tables')
    .select('id').eq('venue_id', venueId).eq('table_number', tableNumber).limit(1);
  if (tableErr || !tables?.[0]?.id) return null;
  const { data: games, error: gamesErr } = await supabase.from('commander_games')
    .select('id, game_type, stakes').eq('venue_id', venueId).eq('table_id', tables[0].id)
    .in('status', ['waiting', 'running', 'breaking']).limit(1);
  if (gamesErr) return null;
  return games?.[0] || null;
}

/**
 * seatedAt: commander_seats.seated_at of the seat the player leaves (from
 * releaseGameSeatForTableSeat's `previous`). Returns an ISO time for both the
 * game seat and the table seat the player moves to.
 */
export async function movedSeatTime(supabase, { venueId, fromTableNumber, toTableNumber, seatedAt, now }) {
  const moveTime = now || new Date().toISOString();
  if (!seatedAt || venueId == null || fromTableNumber == null || toTableNumber == null) return moveTime;
  try {
    const sameTable = Number(fromTableNumber) === Number(toTableNumber);
    const fromGame = await runningGameAt(supabase, venueId, fromTableNumber);
    const toGame = sameTable ? fromGame : await runningGameAt(supabase, venueId, toTableNumber);
    if (!fromGame || !toGame) return moveTime;
    let feederOrder = readFeederOrder(null);
    if (!sameTable) {
      const { data: room, error } = await supabase.from('commander_venue_settings')
        .select('desk_customization').eq('venue_id', venueId).maybeSingle();
      if (error) return moveTime;
      feederOrder = readFeederOrder(room?.desk_customization);
    }
    return seatTimeAfterMove({ feederOrder, fromGame, toGame, seatedAt, now: moveTime }) || moveTime;
  } catch {
    return moveTime;
  }
}
