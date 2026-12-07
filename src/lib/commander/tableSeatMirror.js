/**
 * The floor keeps two records of who is sitting where: commander_seats (one
 * row per seat of a GAME) and commander_table_seats (one row per seat of a
 * physical TABLE, keyed by venue and table number). Seating a player checks
 * both and refuses the seat if either says "occupied".
 *
 * Every path that empties a game seat must therefore empty the table seat too,
 * or the seat stays taken forever: found 2026-12-06 when Close Day emptied the
 * game seats and the next morning four seats on the reopened tables answered
 * 409 SEAT_TAKEN for players who had gone home the night before.
 *
 * These helpers are the one place that release lives.
 */

const EMPTY_TABLE_SEAT = { status: 'empty', player_name: null, member_id: null, seated_at: null };

/** Release every table seat of a venue (the room is closed for the day). */
export async function releaseAllTableSeatsForVenue(supabase, venueId) {
  if (venueId === null || venueId === undefined || venueId === '') return { error: null };
  return supabase
    .from('commander_table_seats')
    .update(EMPTY_TABLE_SEAT)
    .eq('venue_id', venueId)
    .neq('status', 'empty');
}

/** Release one table seat, addressed the way commander_table_seats is keyed. */
export async function releaseTableSeat(supabase, { venueId, tableNumber, seatNumber }) {
  if (venueId == null || tableNumber == null || seatNumber == null) return { error: null };
  return supabase
    .from('commander_table_seats')
    .update(EMPTY_TABLE_SEAT)
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .eq('seat_number', seatNumber);
}

/**
 * Release the table seats that mirror the given game seats.
 * gameSeats: [{ game_id, seat_number }]. Resolves game -> table -> number.
 * Returns { released, error } and never throws on a lookup miss.
 */
export async function releaseTableSeatsForGameSeats(supabase, gameSeats) {
  const wanted = (gameSeats || []).filter((s) => s && s.game_id && s.seat_number != null);
  if (wanted.length === 0) return { released: 0, error: null };

  const gameIds = [...new Set(wanted.map((s) => s.game_id))];
  const { data: games, error: gamesErr } = await supabase
    .from('commander_games')
    .select('id, venue_id, table_id')
    .in('id', gameIds);
  if (gamesErr) return { released: 0, error: gamesErr };

  const tableIds = [...new Set((games || []).map((g) => g.table_id).filter(Boolean))];
  if (tableIds.length === 0) return { released: 0, error: null };
  const { data: tables, error: tablesErr } = await supabase
    .from('commander_tables')
    .select('id, table_number')
    .in('id', tableIds);
  if (tablesErr) return { released: 0, error: tablesErr };

  const numberByTable = new Map((tables || []).map((t) => [t.id, t.table_number]));
  const gameById = new Map((games || []).map((g) => [g.id, g]));

  let released = 0;
  for (const seat of wanted) {
    const game = gameById.get(seat.game_id);
    const tableNumber = game ? numberByTable.get(game.table_id) : null;
    if (!game || tableNumber == null) continue;
    const { error } = await releaseTableSeat(supabase, {
      venueId: game.venue_id,
      tableNumber,
      seatNumber: seat.seat_number,
    });
    if (error) return { released, error };
    released++;
  }
  return { released, error: null };
}
