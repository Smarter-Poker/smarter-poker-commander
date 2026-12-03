/**
 * Pure Algorithmic Cash Must-Move & Tournament Table-Balance Advisor
 *
 * Zero I/O, zero Node built-ins — safe for both API routes and client previews.
 * Identifies exact unbalanced tables, donor seat, and destination seat.
 */

function normalizeSeatNumber(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function findLowestOpenSeat(occupiedSet, maxSeats = 9) {
  const cap = Math.max(2, Math.min(10, Number(maxSeats) || 9));
  for (let s = 1; s <= cap; s += 1) {
    if (!occupiedSet.has(s)) return s;
  }
  return null;
}

/**
 * Select the donor seat from a table following TDA standard ("next big blind"
 * if button_seat is known, otherwise highest occupied seat number).
 */
function pickDonorPlayer(players = [], buttonSeat = null, maxSeats = 9) {
  if (!Array.isArray(players) || players.length === 0) return null;
  const sorted = [...players].sort((a, b) => (Number(a.seat_number) || 99) - (Number(b.seat_number) || 99));

  if (Number.isInteger(buttonSeat) && buttonSeat > 0) {
    // Next big blind = 2 seats clockwise from button (or closest occupied clockwise)
    const cap = Math.max(2, Number(maxSeats) || 9);
    const targetOrder = [];
    for (let offset = 2; offset <= cap + 1; offset += 1) {
      targetOrder.push(((buttonSeat - 1 + offset) % cap) + 1);
    }
    for (const targetSeat of targetOrder) {
      const hit = sorted.find((p) => Number(p.seat_number) === targetSeat);
      if (hit) return hit;
    }
  }

  return sorted[sorted.length - 1];
}

/**
 * Compute optimal tournament table-balance moves until maxTableCount - minTableCount <= 1.
 */
export function computeTournamentBalancePlan({ tables = [], entries = [] } = {}) {
  const tableMap = new Map();

  for (const t of Array.isArray(tables) ? tables : []) {
    const num = Number(t?.table_number);
    if (!Number.isInteger(num) || num <= 0) continue;
    tableMap.set(num, {
      table_number: num,
      table_name: t.table_name || `Table ${num}`,
      max_seats: Math.max(2, Math.min(10, Number(t.max_seats) || 9)),
      button_seat: normalizeSeatNumber(t.button_seat),
      players: [],
    });
  }

  for (const e of Array.isArray(entries) ? entries : []) {
    const status = String(e?.status || 'seated').toLowerCase();
    if (!['seated', 'active', 'registered'].includes(status)) continue;
    const tNum = Number(e?.table_number);
    if (!Number.isInteger(tNum) || tNum <= 0) continue;
    if (!tableMap.has(tNum)) {
      tableMap.set(tNum, {
        table_number: tNum,
        table_name: `Table ${tNum}`,
        max_seats: 9,
        button_seat: null,
        players: [],
      });
    }
    tableMap.get(tNum).players.push({
      entry_id: e.id || null,
      player_id: e.player_id || null,
      player_name: e.player_name || 'Player',
      seat_number: normalizeSeatNumber(e.seat_number),
    });
  }

  const activeTables = [...tableMap.values()].filter((t) => t.players.length > 0 || tables.some((raw) => Number(raw.table_number) === t.table_number));
  const summaries = activeTables
    .map((t) => ({
      table_number: t.table_number,
      table_name: t.table_name,
      player_count: t.players.length,
      max_seats: t.max_seats,
      open_seats: Math.max(0, t.max_seats - t.players.length),
    }))
    .sort((a, b) => a.table_number - b.table_number);

  const totalPlayers = summaries.reduce((s, t) => s + t.player_count, 0);
  if (activeTables.length < 2) {
    return {
      mode: 'tournament',
      balanced: true,
      spread: 0,
      total_players: totalPlayers,
      active_tables: activeTables.length,
      table_summaries: summaries,
      recommendations: [],
    };
  }

  // Deep-clone working state to iteratively plan moves without mutating inputs
  const working = activeTables.map((t) => ({
    ...t,
    players: t.players.map((p) => ({ ...p })),
  }));

  const countsBefore = working.map((t) => t.players.length);
  const initialSpread = Math.max(...countsBefore) - Math.min(...countsBefore);
  const recommendations = [];
  const MAX_ITERATIONS = 50;

  for (let step = 0; step < MAX_ITERATIONS; step += 1) {
    working.sort((a, b) => b.players.length - a.players.length || b.table_number - a.table_number);
    const donor = working[0];
    const receiver = [...working].sort((a, b) => a.players.length - b.players.length || a.table_number - b.table_number)[0];

    if (!donor || !receiver || donor.table_number === receiver.table_number) break;
    if (donor.players.length - receiver.players.length < 2) break;

    const receiverOccupied = new Set(receiver.players.map((p) => p.seat_number).filter(Boolean));
    const destSeat = findLowestOpenSeat(receiverOccupied, receiver.max_seats);
    if (!destSeat) break;

    const donorPlayer = pickDonorPlayer(donor.players, donor.button_seat, donor.max_seats);
    if (!donorPlayer) break;

    // Apply simulated move
    donor.players = donor.players.filter((p) => p !== donorPlayer);
    receiver.players.push({
      ...donorPlayer,
      seat_number: destSeat,
    });

    recommendations.push({
      step: recommendations.length + 1,
      type: 'tournament_balance',
      from_table: donor.table_number,
      from_seat: donorPlayer.seat_number,
      to_table: receiver.table_number,
      to_seat: destSeat,
      player_name: donorPlayer.player_name,
      entry_id: donorPlayer.entry_id,
      reason: `Balance Table ${donor.table_number} (${donor.players.length + 1} -> ${donor.players.length}) To Table ${receiver.table_number} (${receiver.players.length - 1} -> ${receiver.players.length})`,
    });
  }

  return {
    mode: 'tournament',
    balanced: initialSpread <= 1,
    spread: initialSpread,
    total_players: totalPlayers,
    active_tables: activeTables.length,
    table_summaries: summaries,
    recommendations,
  };
}

/**
 * Compute cash game must-move & multi-table balance recommendations.
 */
export function computeCashBalancePlan({ tables = [], games = [], seats = [] } = {}) {
  const tableById = new Map();
  const tableByNum = new Map();
  for (const t of Array.isArray(tables) ? tables : []) {
    if (t?.id != null) tableById.set(String(t.id), t);
    if (t?.table_number != null) tableByNum.set(Number(t.table_number), t);
  }

  const seatsByTable = new Map();
  for (const s of Array.isArray(seats) ? seats : []) {
    const status = String(s?.status || 'occupied').toLowerCase();
    if (!['occupied', 'seated', 'active'].includes(status)) continue;
    const tNum = Number(s?.table_number);
    if (!Number.isInteger(tNum) || tNum <= 0) continue;
    if (!seatsByTable.has(tNum)) seatsByTable.set(tNum, []);
    seatsByTable.get(tNum).push({
      seat_number: normalizeSeatNumber(s.seat_number),
      player_name: s.player_name || 'Player',
      seated_at: s.seated_at || null,
    });
  }

  const activeGames = (Array.isArray(games) ? games : []).filter((g) =>
    ['running', 'active', 'waiting'].includes(String(g?.status || 'running').toLowerCase())
  );

  // Build normalized table-game nodes
  const nodes = [];
  for (const g of activeGames) {
    const tbl = (g.table_id != null && tableById.get(String(g.table_id))) || null;
    const tableNum = Number(tbl?.table_number ?? g.table_number);
    if (!Number.isInteger(tableNum) || tableNum <= 0) continue;
    const seatedList = seatsByTable.get(tableNum) || [];
    const maxSeats = Math.max(2, Math.min(10, Number(g.max_players ?? tbl?.max_seats) || 9));
    const playerCount = seatedList.length > 0 ? seatedList.length : Math.max(0, Number(g.current_players) || 0);

    nodes.push({
      game_id: g.id || null,
      table_number: tableNum,
      game_type: String(g.game_type || tbl?.game_type || 'nlh').toLowerCase(),
      stakes: String(g.stakes || tbl?.stakes || '').trim(),
      is_must_move: Boolean(g.is_must_move),
      must_move_to: g.must_move_to || g.parent_game_id || null,
      max_seats: maxSeats,
      player_count: playerCount,
      seated: seatedList,
    });
  }

  // Group by stakes + game_type
  const groups = new Map();
  for (const n of nodes) {
    const key = `${n.game_type}::${n.stakes}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n);
  }

  const recommendations = [];
  let maxSpread = 0;

  for (const [, groupNodes] of groups.entries()) {
    if (groupNodes.length < 2) continue;

    // 1. Explicit must-move feeder -> main table transfers
    const feeders = groupNodes.filter((n) => n.is_must_move);
    const mains = groupNodes.filter((n) => !n.is_must_move);

    if (feeders.length > 0 && mains.length > 0) {
      for (const feeder of feeders) {
        const targetMain =
          mains.find((m) => feeder.must_move_to && String(m.game_id) === String(feeder.must_move_to)) ||
          [...mains].sort((a, b) => a.player_count - b.player_count || a.table_number - b.table_number)[0];

        if (!targetMain) continue;
        const openOnMain = Math.max(0, targetMain.max_seats - targetMain.player_count);
        if (openOnMain <= 0 || feeder.player_count <= 0) continue;

        const movesPossible = Math.min(openOnMain, feeder.player_count);
        const mainOccupied = new Set(targetMain.seated.map((s) => s.seat_number).filter(Boolean));
        const feederCandidates = [...feeder.seated].sort((a, b) => {
          const ta = a.seated_at ? Date.parse(a.seated_at) : 0;
          const tb = b.seated_at ? Date.parse(b.seated_at) : 0;
          return ta - tb || (a.seat_number || 99) - (b.seat_number || 99);
        });

        for (let i = 0; i < movesPossible; i += 1) {
          const destSeat = findLowestOpenSeat(mainOccupied, targetMain.max_seats);
          if (!destSeat) break;
          mainOccupied.add(destSeat);
          const candidate = feederCandidates[i] || { seat_number: i + 1, player_name: 'Longest-Seated Player' };
          recommendations.push({
            step: recommendations.length + 1,
            type: 'cash_must_move',
            game_label: `${feeder.stakes} ${feeder.game_type.toUpperCase()}`.trim(),
            from_table: feeder.table_number,
            from_seat: candidate.seat_number,
            to_table: targetMain.table_number,
            to_seat: destSeat,
            player_name: candidate.player_name,
            reason: `Must-Move Feeder Table ${feeder.table_number} -> Main Table ${targetMain.table_number} Seat ${destSeat}`,
          });
        }
      }
      continue;
    }

    // 2. General cash multi-table balance when spread >= 2
    const counts = groupNodes.map((n) => n.player_count);
    const spread = Math.max(...counts) - Math.min(...counts);
    if (spread > maxSpread) maxSpread = spread;
    if (spread < 2) continue;

    const sortedDesc = [...groupNodes].sort((a, b) => b.player_count - a.player_count || b.table_number - a.table_number);
    const donor = sortedDesc[0];
    const receiver = sortedDesc[sortedDesc.length - 1];
    const receiverOccupied = new Set(receiver.seated.map((s) => s.seat_number).filter(Boolean));
    const destSeat = findLowestOpenSeat(receiverOccupied, receiver.max_seats);
    const donorCandidate = donor.seated[donor.seated.length - 1] || { seat_number: donor.player_count, player_name: 'Volunteer / Next BB' };

    if (destSeat) {
      recommendations.push({
        step: recommendations.length + 1,
        type: 'cash_balance',
        game_label: `${donor.stakes} ${donor.game_type.toUpperCase()}`.trim(),
        from_table: donor.table_number,
        from_seat: donorCandidate.seat_number,
        to_table: receiver.table_number,
        to_seat: destSeat,
        player_name: donorCandidate.player_name,
        reason: `Balance ${donor.stakes} ${donor.game_type.toUpperCase()}: Table ${donor.table_number} (${donor.player_count}) -> Table ${receiver.table_number} (${receiver.player_count})`,
      });
    }
  }

  const summaries = nodes
    .map((n) => ({
      table_number: n.table_number,
      game_type: n.game_type,
      stakes: n.stakes,
      is_must_move: n.is_must_move,
      player_count: n.player_count,
      max_seats: n.max_seats,
      open_seats: Math.max(0, n.max_seats - n.player_count),
    }))
    .sort((a, b) => a.table_number - b.table_number);

  return {
    mode: 'cash',
    balanced: recommendations.length === 0,
    spread: maxSpread,
    total_players: summaries.reduce((s, t) => s + t.player_count, 0),
    active_tables: summaries.length,
    table_summaries: summaries,
    recommendations,
  };
}

export function computeTableBalancePlan({ mode = 'cash', tables = [], entries = [], games = [], seats = [] } = {}) {
  if (String(mode).toLowerCase() === 'tournament') {
    return computeTournamentBalancePlan({ tables, entries });
  }
  return computeCashBalancePlan({ tables, games, seats });
}

export default {
  computeTournamentBalancePlan,
  computeCashBalancePlan,
  computeTableBalancePlan,
};
