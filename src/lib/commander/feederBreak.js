/**
 * Breaking a short feeder into the game it feeds, in one step.
 *
 * The break itself is the atomic table break (POST /games/:id/break with
 * "order":"feeder", commander_floor_break): the database decides and applies
 * the plan in one transaction. planFeederBreak is the same rule, pure, so the
 * desk can show who would move where before it asks the server, and so the
 * rule is pinned by a unit test beside the SQL proof
 * (tests/fixtures/feeder-order-proof.sql):
 *
 *   - the feeder's players are taken longest seated first (seated_at, then seat number);
 *   - each takes the lowest open seat of the table the feeder feeds, and when that
 *     table is full, of the next table up the chain; never a lower or sibling feeder;
 *   - the players left without a seat are the ones who sat down last. The break puts
 *     them at the head of the game's waitlist in that order (and refuses while one of
 *     them has a timed session or a recorded buy-in, which the tablet must settle);
 *   - the tables that fed the broken feeder then feed the table it fed.
 *
 * The status read lists only players who can move now (occupied, no hold or
 * conflict), so the server's reviewed plan is the one the dialog confirms.
 */

const idOf = value => (value === undefined || value === null ? '' : String(value));
const targetOf = game => idOf(game?.move_target_game_id ?? game?.parent_game_id);

const seatedTime = seat => {
  const at = Date.parse(seat?.seated_at || '');
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
};

/** The feeder's players in the order they are offered a seat. */
export function feederBreakOrder(seats) {
  return [...(Array.isArray(seats) ? seats : [])].sort((a, b) => seatedTime(a) - seatedTime(b)
    || Number(a.seat_number) - Number(b.seat_number) || idOf(a.id).localeCompare(idOf(b.id)));
}

export const feederBreakPath = feederGameId => `/api/commander/games/${encodeURIComponent(idOf(feederGameId))}/break`;
/** Body of the review call: the server answers with its plan and a `preview` hash. */
export const feederBreakPreviewBody = () => ({ dry_run: true, order: 'feeder' });
/** Body of the confirming call: the hash of the reviewed plan and one stable request ID. */
export const feederBreakConfirmBody = (expected, requestId) => ({ expected, request_id: requestId, order: 'feeder' });

/**
 * group: one must-move group from GET /games/must-move-status ({ chain: [...] }), or the chain itself.
 * Returns { ok, reason?, feeder, target, chain, moves, unplaced, relinked_tables, request }.
 */
export function planFeederBreak(group, feederGameId) {
  const games = Array.isArray(group) ? group : Array.isArray(group?.chain) ? group.chain : [];
  const byId = new Map(games.map(game => [idOf(game.id), game]));
  const feeder = byId.get(idOf(feederGameId)) || null;
  const empty = { feeder, target: null, chain: [], moves: [], unplaced: [], relinked_tables: [], request: null };
  if (!feeder) return { ok: false, reason: 'FEEDER_NOT_FOUND', ...empty };
  if (!feeder.is_must_move || !targetOf(feeder)) return { ok: false, reason: 'NOT_A_FEEDER', ...empty };

  // Up the chain only: the table this feeder feeds, then the table that one feeds.
  const chain = [];
  const visited = new Set([idOf(feeder.id)]);
  let next = byId.get(targetOf(feeder));
  while (next && !visited.has(idOf(next.id))) {
    chain.push(next);
    visited.add(idOf(next.id));
    next = next.is_must_move && targetOf(next) ? byId.get(targetOf(next)) : null;
  }
  if (chain.length === 0) return { ok: false, reason: 'TARGET_NOT_FOUND', ...empty };

  const open = chain.map(game => [...(Array.isArray(game.open_seats) ? game.open_seats : [])]
    .map(Number).filter(Number.isInteger).sort((a, b) => a - b));
  const moves = [];
  const unplaced = [];
  for (const seat of feederBreakOrder(feeder.seats)) {
    const row = { seat_id: seat.id, player_name: seat.player_name || 'Unknown', player_id: seat.player_id ?? null,
      seated_at: seat.seated_at ?? null, from_table: feeder.table_number, from_seat: seat.seat_number };
    const at = open.findIndex(seats => seats.length > 0);
    if (at < 0) { unplaced.push(row); continue; }
    moves.push({ ...row, to_game_id: chain[at].id, to_table: chain[at].table_number, to_seat: open[at].shift() });
  }
  const relinked = games.filter(game => game.is_must_move && targetOf(game) === idOf(feeder.id))
    .map(game => game.table_number).filter(number => number != null).sort((a, b) => a - b);
  return {
    ok: true, feeder, target: chain[0], chain, moves, unplaced, relinked_tables: relinked,
    request: { path: feederBreakPath(feeder.id), preview_body: feederBreakPreviewBody() },
  };
}

/**
 * The rows the dialog shows, from the server's reviewed plan (the answer of the
 * review call) or, until it arrives, from planFeederBreak.
 * Returns { moves: [{ player_name, from_seat, to_table, to_seat, seated_at }], unplaced: [{ player_name, from_seat, seated_at }] }.
 */
export function feederBreakRows(plan) {
  const moves = (plan?.moves || []).map(move => ({ player_name: move.player_name || 'Unknown', from_seat: move.from_seat,
    to_table: move.to_table, to_seat: move.to_seat, seated_at: move.seated_at ?? null }));
  const unplaced = (plan?.waitlist || plan?.unplaced || []).map(row => ({ player_name: row.player_name || 'Unknown',
    from_seat: row.from_seat, seated_at: row.seated_at ?? null }));
  return { moves, unplaced };
}

/** Whole minutes a player has been seated, for the "Seated 1h 20m" line; null when the time is unknown. */
export function seatedFor(seatedAt, now = Date.now()) {
  const at = Date.parse(seatedAt || '');
  if (!Number.isFinite(at) || at > now) return null;
  const minutes = Math.floor((now - at) / 60000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
