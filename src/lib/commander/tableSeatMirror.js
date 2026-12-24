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

import { closeDepartedPlayerSessions } from './playerSessionClose';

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

/**
 * Seats held without a time-billing session, shaped like session players but
 * with no clock (time_remaining null is how the tablets draw "no timer").
 * A seat that already has a session is left to the session row.
 */
export function seatOnlyPlayers(sessionPlayers, heldSeats, tableNum) {
  const taken = new Set((sessionPlayers || []).map((p) => Number(p.seat_number)));
  return (heldSeats || [])
    .filter((seat) => seat && seat.seat_number != null && !taken.has(Number(seat.seat_number)))
    .map((seat) => ({
      session_id: `seat-${tableNum}-${seat.seat_number}`,
      member_id: seat.member_id || null,
      occupancy_id: seat.occupancy_id || null,
      current_chips: seat.current_chips ?? null,
      last_chip_count_at: seat.last_chip_count_at || null,
      player_name: seat.player_name || 'Seated Player',
      table_number: tableNum,
      seat_number: seat.seat_number,
      status: seat.away_status || 'active',
      session_status: seat.away_status || 'active',
      paused_at: seat.away_status ? (seat.away_since || null) : null,
      total_paused_minutes: 0,
      missed_blinds: Number(seat.missed_blinds) || 0,
      membership_tier: null,
      member_number: null,
      started_at: seat.seated_at || null,
      time_remaining: null,
      is_low: false,
      is_critical: false,
      is_expired: false,
      is_untimed_seat: true,
    }));
}

/**
 * Players who hold a seat at a cash table without a time-billing session
 * (seated from the waitlist or the floor map). The dealer and player tablets
 * listed session players only, so a full table read "0/9" (2026-12-06).
 */
export async function fetchSeatOnlyPlayers(supabase, { venueId, tableNumber, sessionPlayers }) {
  if (venueId == null || tableNumber == null) return { players: [], error: null };
  const { data, error } = await supabase
    .from('commander_table_seats')
    .select('seat_number, player_name, member_id, seated_at, away_status, away_since, missed_blinds, occupancy_id, current_chips, last_chip_count_at')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .eq('status', 'occupied')
    .order('seat_number', { ascending: true })
    .limit(12);
  if (error) return { players: [], error };
  return { players: seatOnlyPlayers(sessionPlayers, data || [], tableNumber), error: null };
}

/**
 * The other direction: a table seat was emptied (dealer tablet, floor drawer),
 * so empty the seat of the game running on that table and recount the game.
 * Without this the floor still showed the player and the seat stayed taken.
 *
 * It also ends the player's visit (playerSessionClose.js), so call it after
 * the table seat is empty. memberId names a player who sat with no game seat.
 * A caller that is about to seat the same player elsewhere passes moving.
 */
export async function releaseGameSeatForTableSeat(supabase, { memberId = null, moving = false, ...seat }) {
  const released = await emptyGameSeat(supabase, seat);
  if (!moving) {
    await closeDepartedPlayerSessions(supabase, {
      venueId: seat.venueId,
      playerIds: (released.previous || []).map((p) => p.player_id),
      memberIds: [memberId],
    });
  }
  return released;
}

async function emptyGameSeat(supabase, { venueId, tableNumber, seatNumber }) {
  if (venueId == null || tableNumber == null || seatNumber == null) return { released: 0, error: null };

  const { data: tables, error: tableErr } = await supabase
    .from('commander_tables')
    .select('id')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .limit(1);
  if (tableErr) return { released: 0, error: tableErr };
  const tableId = tables?.[0]?.id;
  if (!tableId) return { released: 0, error: null };

  const { data: games, error: gamesErr } = await supabase
    .from('commander_games')
    .select('id')
    .eq('venue_id', venueId)
    .eq('table_id', tableId)
    .in('status', ['waiting', 'running', 'breaking'])
    .limit(5);
  if (gamesErr) return { released: 0, error: gamesErr };

  let released = 0;
  const previous = [];
  for (const game of games || []) {
    const { data: held, error: heldErr } = await supabase
      .from('commander_seats')
      .select('id, game_id, player_id, player_name, buyin_amount, seated_at')
      .eq('game_id', game.id)
      .eq('seat_number', seatNumber)
      .in('status', ['occupied', 'away'])
      .limit(2);
    if (heldErr) return { released, previous, error: heldErr };
    if (!held || held.length === 0) continue;

    const { error: seatErr } = await supabase
      .from('commander_seats')
      .update({ status: 'empty', player_id: null, player_name: null, buyin_amount: null, seated_at: null, away_since: null })
      .eq('game_id', game.id)
      .eq('seat_number', seatNumber);
    if (seatErr) return { released, previous, error: seatErr };
    released += held.length;
    previous.push(...held);

    const recount = await recountGamePlayers(supabase, game.id);
    if (recount.error) return { released, previous, error: recount.error };
  }
  return { released, previous, error: null };
}

async function findRunningGameForTable(supabase, venueId, tableNumber) {
  const { data: tables, error: tableErr } = await supabase
    .from('commander_tables')
    .select('id')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .limit(1);
  if (tableErr) return { game: null, error: tableErr };
  const tableId = tables?.[0]?.id;
  if (!tableId) return { game: null, error: null };
  const { data: games, error: gamesErr } = await supabase
    .from('commander_games')
    .select('id')
    .eq('venue_id', venueId)
    .eq('table_id', tableId)
    .in('status', ['waiting', 'running', 'breaking'])
    .limit(1);
  if (gamesErr) return { game: null, error: gamesErr };
  return { game: games?.[0] || null, error: null };
}

async function recountGamePlayers(supabase, gameId) {
  const { data: stillSeated, error: countErr } = await supabase
    .from('commander_seats')
    .select('id')
    .eq('game_id', gameId)
    .in('status', ['occupied', 'away'])
    .limit(30);
  if (countErr) return { error: countErr };
  return supabase
    .from('commander_games')
    .update({ current_players: (stillSeated || []).length })
    .eq('id', gameId);
}

/**
 * A player moved to another table seat: seat them in the game running there,
 * if its seat is empty. Used after releaseGameSeatForTableSeat on a move so
 * the floor follows the player instead of losing them.
 *
 * seatedAt: the time the player keeps on the new seat (movedSeatTime in
 * feederOrderServer decides it from the room's feeder order). Without it the
 * seat starts a new time, which is right for a player who has just sat down.
 */
export async function occupyGameSeatForTableSeat(supabase, { venueId, tableNumber, seatNumber, player, seatedAt }) {
  if (venueId == null || tableNumber == null || seatNumber == null || !player) return { occupied: 0, error: null };
  const { game, error } = await findRunningGameForTable(supabase, venueId, tableNumber);
  if (error) return { occupied: 0, error };
  if (!game) return { occupied: 0, error: null };

  const { data: taken, error: seatErr } = await supabase
    .from('commander_seats')
    .update({
      status: 'occupied',
      player_id: player.player_id || null,
      player_name: player.player_name || null,
      buyin_amount: player.buyin_amount ?? null,
      seated_at: seatedAt || new Date().toISOString(),
    })
    .eq('game_id', game.id)
    .eq('seat_number', seatNumber)
    .eq('status', 'empty')
    .select('id');
  if (seatErr) return { occupied: 0, error: seatErr };
  if (!taken || taken.length === 0) return { occupied: 0, error: null };

  const recount = await recountGamePlayers(supabase, game.id);
  if (recount.error) return { occupied: taken.length, error: recount.error };
  return { occupied: taken.length, error: null };
}
