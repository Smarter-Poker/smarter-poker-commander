/**
 * Whole-chain must-move preview.
 *
 * Every game is a must-move game: when a main seat opens, the longest-seated
 * movable player of the feeders below it moves up for the very next hand, the
 * seat that player leaves is filled from the feeder below that, and so on
 * down the chain. planMustMoveChain() lays that out, in order, from one
 * must-move-status group so staff can review every move before confirming.
 * Each step still runs through the transactional move (commander_floor_move)
 * with the player snapshot the preview was built from.
 */

const seatOrder = (a, b) => a - b;

/** Every pending move in one must-move group, nearest the main game first. */
export function planMustMoveChain(group) {
  const chain = Array.isArray(group?.chain) ? group.chain : [];
  if (chain.length < 2) return [];
  const open = new Map(chain.map(game => [String(game.id),
    (Array.isArray(game.open_seats) ? game.open_seats : []).map(Number).filter(Number.isFinite).sort(seatOrder)]));
  const steps = [];
  const seatedTime = seat => {
    const at = Date.parse(seat?.seated_at || '');
    return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
  };
  // The chain is listed outward from the main game, so a table's own seats are settled before its feeders are read.
  // Feeders of one table share a single line: the player seated longest moves first, whichever feeder they sit at.
  for (const target of chain) {
    if (!target?.id) continue;
    const targetOpen = open.get(String(target.id));
    // Each feeder's own order is the server's (longest seated first); the lines are merged by whoever heads them.
    const lines = chain.slice(1)
      .filter(feeder => feeder?.is_must_move && feeder.parent_game_id && String(feeder.parent_game_id) === String(target.id))
      .map(feeder => ({ feeder, seats: (Array.isArray(feeder.seats) ? feeder.seats : []).filter(seat => seat?.id) }));
    while (targetOpen.length) {
      const line = lines.filter(entry => entry.seats.length)
        .reduce((first, entry) => (!first || seatedTime(entry.seats[0]) < seatedTime(first.seats[0]) ? entry : first), null);
      if (!line) break;
      const seat = line.seats.shift();
      const feeder = line.feeder;
      const feederOpen = open.get(String(feeder.id));
      const toSeat = targetOpen.shift();
      steps.push({
        order: steps.length + 1,
        source_game_id: feeder.id,
        target_game_id: target.id,
        seat_id: seat.id,
        player_name: seat.player_name || 'Player',
        from_table: feeder.table_number,
        from_seat: Number(seat.seat_number),
        to_table: target.table_number,
        to_seat: toSeat,
        expected: { seated_at: seat.seated_at ?? null, player_id: seat.player_id ?? null, player_name: seat.player_name ?? null },
      });
      feederOpen.push(Number(seat.seat_number));
      feederOpen.sort(seatOrder);
    }
  }
  return steps;
}

export function describeChainStep(step) {
  return `${step.player_name}: Table ${step.from_table} Seat ${step.from_seat} To Table ${step.to_table} Seat ${step.to_seat}`;
}

/** The request body for the whole chain, in the shape POST must-move-status { action: 'move_chain' } reads. */
export function chainRequestSteps(steps) {
  return (steps || []).map(step => ({
    source: step.source_game_id, target: step.target_game_id, seat_id: step.seat_id,
    target_seat_number: step.to_seat, expected: step.expected,
    player_name: step.player_name, from_table: step.from_table, from_seat: step.from_seat, to_table: step.to_table,
  }));
}

const sameSnapshot = (a, b) => JSON.stringify(a?.expected || null) === JSON.stringify(b?.expected || null);

/**
 * What changed between the preview staff reviewed and the chain as it is
 * now, one Title Case line per player or seat. Empty when nothing changed.
 */
export function diffChainPlans(before, after) {
  const changes = [];
  const next = new Map((after || []).map(step => [String(step.seat_id), step]));
  const prior = new Set();
  for (const step of before || []) {
    prior.add(String(step.seat_id));
    const now = next.get(String(step.seat_id));
    if (!now) {
      changes.push(`${step.player_name} No Longer Moves From Table ${step.from_table} Seat ${step.from_seat}`);
    } else if (!sameSnapshot(step, now)) {
      changes.push(`${now.player_name} At Table ${now.from_table} Seat ${now.from_seat} Changed`);
    } else if (now.to_table !== step.to_table || now.to_seat !== step.to_seat) {
      changes.push(`${now.player_name} Now Moves To Table ${now.to_table} Seat ${now.to_seat}`);
    }
  }
  for (const step of after || []) {
    if (!prior.has(String(step.seat_id))) {
      changes.push(`${step.player_name} Now Moves From Table ${step.from_table} Seat ${step.from_seat} To Table ${step.to_table} Seat ${step.to_seat}`);
    }
  }
  return changes;
}

/** The feeder player who moves next when a main game is short, per move alert. */
export function nextFeederLine(alert) {
  if (!alert) return '';
  const seat = alert.suggested_seat != null ? ` Seat ${alert.suggested_seat}` : '';
  return `Next To Move: ${alert.player_name || 'Player'}, Table ${alert.from_table} Seat ${alert.from_seat} To Table ${alert.to_table}${seat}`;
}
