/**
 * The desk's table view of one running game: its tables, who deals each, who
 * sits where, and where a player can be moved. Pure; the data is the same
 * GET /games/must-move-status answer the desk already holds.
 */
import { parseGameLabel, waitlistGameKey } from './waitlistGameChoices';

/** Every active game in the status answer, whether or not it is in a must-move group. */
export function liveGames(status) {
  const groups = Array.isArray(status?.must_move_groups) ? status.must_move_groups : [];
  const seen = new Set();
  const games = [];
  const add = game => {
    if (!game?.id || seen.has(String(game.id))) return;
    seen.add(String(game.id));
    games.push(game);
  };
  for (const group of groups) {
    (Array.isArray(group.chain) ? group.chain : []).forEach(add);
    (Array.isArray(group.unlinked) ? group.unlinked : []).forEach(add);
  }
  (Array.isArray(status?.single_games) ? status.single_games : []).forEach(add);
  return games;
}

/** The tables running the game of one desk column, main first, then by table number. */
export function gameTables(label, games) {
  const { gameType, stakes } = parseGameLabel(label);
  const key = waitlistGameKey(gameType, stakes);
  const mine = (games || []).filter(game => game.table_number != null && waitlistGameKey(game.game_type, game.stakes) === key);
  const byId = new Map(mine.map(game => [String(game.id), game]));
  const fedIds = new Set(mine.filter(game => game.is_must_move && game.parent_game_id && byId.has(String(game.parent_game_id)))
    .map(game => String(game.parent_game_id)));
  return mine.map(game => {
    const parent = game.is_must_move && game.parent_game_id ? byId.get(String(game.parent_game_id)) : null;
    const role = parent ? 'Feeder' : fedIds.has(String(game.id)) ? 'Main' : null;
    const seats = Array.isArray(game.all_seats) ? game.all_seats : (Array.isArray(game.seats) ? game.seats.map(seat => ({ ...seat, movable: true })) : []);
    return { ...game, role, feeds: parent ? parent.table_number : null, seats,
      open_seats: (Array.isArray(game.open_seats) ? game.open_seats : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b) };
  }).sort((a, b) => (a.role === 'Main' ? 0 : 1) - (b.role === 'Main' ? 0 : 1) || Number(a.table_number) - Number(b.table_number));
}

/** Tables a player at `sourceGameId` can be moved to: any other table of the game with an open seat. */
export function moveTargets(tables, sourceGameId) {
  return (tables || []).filter(table => String(table.id) !== String(sourceGameId) && table.open_seats.length > 0);
}

/** "42m" or "1h 05m" since a time, empty when unknown. */
export function sinceLabel(iso, nowMs) {
  const at = Date.parse(iso || '');
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return '';
  const minutes = Math.max(0, Math.floor((nowMs - at) / 60000));
  return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm';
}

/** Open seats per table number, for the card's "T4 · 2 Open". */
export function openSeatsByTable(games) {
  const open = new Map();
  for (const game of games || []) {
    if (game.table_number != null && Array.isArray(game.open_seats)) open.set(String(game.table_number), game.open_seats.length);
  }
  return open;
}

/** The request body of POST /waitlist/move-seat for one reviewed move. */
export function moveSeatIntent(source, seat, target, targetSeat) {
  return {
    source_game_id: source.id, target_game_id: target.id, seat_id: seat.id,
    source_seat_number: Number(seat.seat_number), target_seat_number: Number(targetSeat),
    expected: { player_name: seat.player_name ?? '', player_id: seat.player_id ?? null, seated_at: seat.seated_at ?? null },
  };
}
