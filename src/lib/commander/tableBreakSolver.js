/**
 * Algorithmic Table-Break & Big-Blind-Fair Seat-Balancing Solver (P4-17)
 *
 * Computes deterministic minimum-move seat assignments that minimize relative
 * Big-Blind distance penalty (`relativeSeatDistanceFromButton`) so moved
 * tournament or cash players do not pay double blinds, and formats ESC/POS
 * 80mm thermal move-slip text payloads.
 */

const DEFAULT_MAX_SEATS = 9;

/**
 * Clockwise seat distance from the Dealer Button in range `1..maxSeats`:
 *  - `1` = Small Blind (1 seat clockwise of Button)
 *  - `2` = Big Blind (2 seats clockwise of Button)
 *  - `3` = Under The Gun (just paid Big Blind, furthest from paying BB again)
 *  - `maxSeats` = Dealer Button
 */
export function relativeSeatDistanceFromButton(seatNumber, buttonSeat = 1, maxSeats = DEFAULT_MAX_SEATS) {
  const cap = Math.max(2, Math.trunc(Number(maxSeats) || DEFAULT_MAX_SEATS));
  const seat = Math.max(1, Math.min(cap, Math.trunc(Number(seatNumber) || 1)));
  const btn = Math.max(1, Math.min(cap, Math.trunc(Number(buttonSeat) || 1)));
  const raw = (seat - btn + cap) % cap;
  return raw === 0 ? cap : raw;
}

/**
 * Number of hands until a seat posts the Big Blind (`0` = currently in Big Blind,
 * `1` = next hand in UTG->BB clockwise deal? Wait: the button moves clockwise by 1
 * each hand! So if button is at seat 1:
 *  - Hand 0: BTN=1, SB=2, BB=3 (offset 2 -> 0 hands until BB)
 *  - Hand 1: BTN=2, SB=3, BB=4 (offset 3 -> 1 hand until BB)
 *  - ...
 *  - Seat 2 (SB, offset 1): already passed BB; waits `cap - 1` hands until BB!
 *  - Seat 1 (BTN, offset cap): waits `cap - 2` hands until BB!)
 */
export function handsUntilBigBlind(seatNumber, buttonSeat = 1, maxSeats = DEFAULT_MAX_SEATS) {
  const cap = Math.max(2, Math.trunc(Number(maxSeats) || DEFAULT_MAX_SEATS));
  const offset = relativeSeatDistanceFromButton(seatNumber, buttonSeat, cap);
  // BB is at offset === 2 (when cap >= 3) or offset === 1 (heads-up cap === 2)
  const bbOffset = cap === 2 ? 1 : 2;
  return (offset - bbOffset + cap) % cap;
}

/**
 * Compute Big-Blind fairness penalty for moving a player from `(sourceSeat, sourceBtn)`
 * to `(destSeat, destBtn)`:
 *  - Zero penalty when normalized `handsUntilBigBlind` matches.
 *  - Heavy penalty (`+25`) when a player who just paid the Big Blind (`sourceHandsToBb >= cap - 2`)
 *    is dropped directly into the immediate Big Blind or UTG-next-BB (`destHandsToBb <= 1`),
 *    preventing double-blind unfairness (TDA Rule 11).
 */
export function computeBlindMovePenalty({
  sourceSeat,
  sourceButtonSeat = 1,
  sourceMaxSeats = DEFAULT_MAX_SEATS,
  destSeat,
  destButtonSeat = 1,
  destMaxSeats = DEFAULT_MAX_SEATS,
} = {}) {
  const sCap = Math.max(2, Math.trunc(Number(sourceMaxSeats) || DEFAULT_MAX_SEATS));
  const dCap = Math.max(2, Math.trunc(Number(destMaxSeats) || DEFAULT_MAX_SEATS));
  const sHands = handsUntilBigBlind(sourceSeat, sourceButtonSeat, sCap);
  const dHands = handsUntilBigBlind(destSeat, destButtonSeat, dCap);

  const sNorm = sHands / sCap;
  const dNorm = dHands / dCap;
  const baseDiff = Math.abs(sNorm - dNorm) * 100;

  // Double-blind guard: player just paid BB/SB at source, moved right into imminent BB at destination
  const justPaidBlind = sHands >= Math.max(2, sCap - 2);
  const imminentDestBlind = dHands <= 1;
  const doubleBlindPenalty = justPaidBlind && imminentDestBlind ? 250 : 0;

  // Free-ride guard: player was due for BB immediately at source (`sHands <= 1`) and skips to BTN/SB (`dHands >= dCap - 2`)
  const skippingDueBlind = sHands <= 1 && dHands >= Math.max(2, dCap - 2) ? 120 : 0;

  return Math.round((baseDiff + doubleBlindPenalty + skippingDueBlind) * 1000) / 1000;
}

/**
 * Format a deterministic 42-column ESC/POS 80mm thermal move slip (ASCII-clean, zero emojis, zero em/en-dashes).
 */
export function formatThermalMoveSlipText(move, {
  venueName = 'Club Commander',
  tournamentName = '',
  issuedAt = new Date().toISOString(),
} = {}) {
  const divider = '------------------------------------------';
  const headerTitle = tournamentName
    ? `${String(venueName).toUpperCase()} - TOURNAMENT MOVE`
    : `${String(venueName).toUpperCase()} - TABLE MOVE SLIP`;
  const chipsLine = move.current_chips !== undefined && move.current_chips !== null
    ? `CHIP STACK : ${Number(move.current_chips).toLocaleString()}`
    : null;
  const lines = [
    divider,
    headerTitle.slice(0, 42),
    ...(tournamentName ? [`EVENT      : ${String(tournamentName).slice(0, 29)}`] : []),
    divider,
    `PLAYER     : ${String(move.player_name || 'Player').slice(0, 29)}`,
    `FROM       : TABLE ${move.from_table} / SEAT ${move.from_seat}`,
    `MOVE TO    : TABLE ${move.to_table} / SEAT ${move.to_seat}`,
    ...(chipsLine ? [chipsLine] : []),
    `BB OFFSET  : ${move.source_hands_to_bb} -> ${move.dest_hands_to_bb} HANDS TO BB`,
    `ISSUED AT  : ${String(issuedAt).slice(0, 19).replace('T', ' ')}Z`,
    divider,
    'PRESENT THIS SLIP TO NEW TABLE DEALER',
    divider,
  ];
  return lines.join('\n');
}

/**
 * Deterministic minimum-cost bipartite solver (exact subset-DP for <= 12 seats,
 * deterministic greedy-augmenting fallback for larger batches).
 */
function solveMinimumCostAssignment(costMatrix) {
  const n = costMatrix.length;
  const m = n > 0 ? costMatrix[0].length : 0;
  if (n === 0 || m === 0 || m < n) return null;

  if (m <= 14) {
    const totalMasks = 1 << m;
    const dp = new Float64Array(totalMasks).fill(Number.POSITIVE_INFINITY);
    const parentSeat = new Int16Array(totalMasks).fill(-1);
    const prevMaskArr = new Int32Array(totalMasks).fill(-1);
    dp[0] = 0;

    // Group masks by popcount so row `i` transitions from popcount `i` to `i + 1`
    const masksByCount = Array.from({ length: n + 1 }, () => []);
    for (let mask = 0; mask < totalMasks; mask += 1) {
      let bits = 0;
      let tmp = mask;
      while (tmp > 0) {
        tmp &= (tmp - 1);
        bits += 1;
      }
      if (bits <= n) masksByCount[bits].push(mask);
    }

    for (let row = 0; row < n; row += 1) {
      for (const mask of masksByCount[row]) {
        const curCost = dp[mask];
        if (!Number.isFinite(curCost)) continue;
        for (let col = 0; col < m; col += 1) {
          if ((mask & (1 << col)) !== 0) continue;
          const nextMask = mask | (1 << col);
          // Micro deterministic tie-breaker favoring lower destination index
          const stepCost = costMatrix[row][col] + (col * 1e-7);
          const candidate = curCost + stepCost;
          if (candidate < dp[nextMask]) {
            dp[nextMask] = candidate;
            parentSeat[nextMask] = col;
            prevMaskArr[nextMask] = mask;
          }
        }
      }
    }

    let bestMask = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const mask of masksByCount[n]) {
      if (dp[mask] < bestCost) {
        bestCost = dp[mask];
        bestMask = mask;
      }
    }
    if (bestMask < 0) return null;

    const assignment = new Array(n);
    let cur = bestMask;
    for (let row = n - 1; row >= 0; row -= 1) {
      assignment[row] = parentSeat[cur];
      cur = prevMaskArr[cur];
    }
    return assignment;
  }

  // Deterministic greedy assignment for large multi-table batches (> 14 open seats)
  const usedCols = new Set();
  const assignment = new Array(n);
  for (let row = 0; row < n; row += 1) {
    let bestCol = -1;
    let bestVal = Number.POSITIVE_INFINITY;
    for (let col = 0; col < m; col += 1) {
      if (usedCols.has(col)) continue;
      if (costMatrix[row][col] < bestVal) {
        bestVal = costMatrix[row][col];
        bestCol = col;
      }
    }
    if (bestCol < 0) return null;
    usedCols.add(bestCol);
    assignment[row] = bestCol;
  }
  return assignment;
}

/**
 * Solve an entire table break minimizing total Big-Blind distance unfairness across all moved players.
 */
export function solveBigBlindFairTableBreak({
  sourceTableNumber = null,
  sourceSeats = [],
  destinationOpenSeats = [],
  sourceButtonSeat = 1,
  destButtonSeats = {},
  maxSeats = DEFAULT_MAX_SEATS,
  venueName = 'Club Commander',
  tournamentName = '',
  issuedAt = new Date().toISOString(),
} = {}) {
  const orderedSource = [...(Array.isArray(sourceSeats) ? sourceSeats : [])]
    .filter((s) => s && Number(s.seat_number ?? s.seat) > 0)
    .map((s) => ({
      entry_id: s.entry_id || s.id || null,
      seat_id: s.seat_id || null,
      player_id: s.player_id || s.member_id || null,
      player_name: s.player_name || 'Player',
      from_table: Number(s.table_number ?? sourceTableNumber ?? 0),
      from_seat: Number(s.seat_number ?? s.seat),
      current_chips: s.current_chips ?? null,
      max_seats: Number(s.max_seats || maxSeats) || DEFAULT_MAX_SEATS,
    }))
    .sort((a, b) => a.from_seat - b.from_seat);

  const orderedDest = [...(Array.isArray(destinationOpenSeats) ? destinationOpenSeats : [])]
    .filter((d) => d && Number(d.table_number ?? d.table) > 0 && Number(d.seat_number ?? d.seat) > 0)
    .map((d) => ({
      to_table: Number(d.table_number ?? d.table),
      to_seat: Number(d.seat_number ?? d.seat),
      max_seats: Number(d.max_seats || maxSeats) || DEFAULT_MAX_SEATS,
      button_seat: Number(
        d.button_seat
        ?? destButtonSeats?.[d.table_number ?? d.table]
        ?? destButtonSeats?.[String(d.table_number ?? d.table)]
        ?? 1
      ) || 1,
    }))
    .sort((a, b) => (a.to_table - b.to_table) || (a.to_seat - b.to_seat));

  if (orderedSource.length === 0) {
    return {
      ok: true,
      moves: [],
      unassigned_players: [],
      total_penalty: 0,
      move_slips: [],
    };
  }

  const assignableCount = Math.min(orderedSource.length, orderedDest.length);
  const activeSource = orderedSource.slice(0, assignableCount);
  const unassigned = orderedSource.slice(assignableCount);

  const costMatrix = activeSource.map((src) =>
    orderedDest.map((dst) =>
      computeBlindMovePenalty({
        sourceSeat: src.from_seat,
        sourceButtonSeat,
        sourceMaxSeats: src.max_seats,
        destSeat: dst.to_seat,
        destButtonSeat: dst.button_seat,
        destMaxSeats: dst.max_seats,
      })
    )
  );

  const assignment = solveMinimumCostAssignment(costMatrix) || [];
  let totalPenalty = 0;
  const moves = activeSource.map((src, idx) => {
    const dst = orderedDest[assignment[idx]];
    const penalty = costMatrix[idx][assignment[idx]];
    totalPenalty += penalty;
    const srcRelOffset = relativeSeatDistanceFromButton(src.from_seat, sourceButtonSeat, src.max_seats);
    const dstRelOffset = relativeSeatDistanceFromButton(dst.to_seat, dst.button_seat, dst.max_seats);
    const srcHandsBb = handsUntilBigBlind(src.from_seat, sourceButtonSeat, src.max_seats);
    const dstHandsBb = handsUntilBigBlind(dst.to_seat, dst.button_seat, dst.max_seats);
    const moveRecord = {
      entry_id: src.entry_id,
      seat_id: src.seat_id,
      player_id: src.player_id,
      player_name: src.player_name,
      from_table: src.from_table,
      from_seat: src.from_seat,
      to_table: dst.to_table,
      to_seat: dst.to_seat,
      current_chips: src.current_chips,
      source_button_offset: srcRelOffset,
      dest_button_offset: dstRelOffset,
      source_hands_to_bb: srcHandsBb,
      dest_hands_to_bb: dstHandsBb,
      bb_penalty: Math.round(penalty * 100) / 100,
    };
    return {
      ...moveRecord,
      escpos_slip: formatThermalMoveSlipText(moveRecord, { venueName, tournamentName, issuedAt }),
    };
  });

  return {
    ok: unassigned.length === 0,
    moves,
    unassigned_players: unassigned,
    total_penalty: Math.round(totalPenalty * 100) / 100,
    move_slips: moves.map((m) => ({
      entry_id: m.entry_id,
      player_name: m.player_name,
      from_table: m.from_table,
      from_seat: m.from_seat,
      to_table: m.to_table,
      to_seat: m.to_seat,
      escpos_text: m.escpos_slip,
    })),
  };
}

/**
 * Compute minimum-move seat-balancing plan across live tables (`max(count) - min(count) <= maxImbalance`).
 * Follows TDA Rule 11: selects player from fullest table closest to posting next Big Blind and places
 * them into the open seat on the shortest table closest to the Big Blind.
 */
export function solveTableBalanceMove({
  tables = [],
  maxImbalance = 1,
  venueName = 'Club Commander',
  tournamentName = '',
  issuedAt = new Date().toISOString(),
} = {}) {
  const workingTables = (Array.isArray(tables) ? tables : [])
    .filter((t) => t && Number(t.table_number) > 0)
    .map((t) => {
      const cap = Math.max(2, Math.trunc(Number(t.max_seats) || DEFAULT_MAX_SEATS));
      const btn = Math.max(1, Math.min(cap, Math.trunc(Number(t.button_seat) || 1)));
      const players = [...(Array.isArray(t.players) ? t.players : [])]
        .filter((p) => p && Number(p.seat_number ?? p.seat) > 0)
        .map((p) => ({
          entry_id: p.entry_id || p.id || null,
          seat_id: p.seat_id || null,
          player_id: p.player_id || p.member_id || null,
          player_name: p.player_name || 'Player',
          seat_number: Number(p.seat_number ?? p.seat),
          current_chips: p.current_chips ?? null,
        }))
        .sort((a, b) => a.seat_number - b.seat_number);
      const occupiedSet = new Set(players.map((p) => p.seat_number));
      const explicitOpen = Array.isArray(t.open_seats)
        ? t.open_seats.map(Number).filter((s) => s >= 1 && s <= cap && !occupiedSet.has(s))
        : null;
      const openSeats = explicitOpen || Array.from({ length: cap }, (_, i) => i + 1).filter((s) => !occupiedSet.has(s));
      return {
        table_number: Number(t.table_number),
        max_seats: cap,
        button_seat: btn,
        players,
        open_seats: openSeats.sort((a, b) => a - b),
      };
    })
    .sort((a, b) => a.table_number - b.table_number);

  if (workingTables.length < 2) {
    return { balanced: true, moves: [], total_penalty: 0, move_slips: [] };
  }

  const moves = [];
  let totalPenalty = 0;
  const maxSteps = 32;

  for (let step = 0; step < maxSteps; step += 1) {
    const sortedByCount = [...workingTables].sort(
      (a, b) => (b.players.length - a.players.length) || (b.table_number - a.table_number)
    );
    const fullest = sortedByCount[0];
    const shortestCandidates = [...workingTables]
      .filter((t) => t.table_number !== fullest.table_number && t.open_seats.length > 0)
      .sort((a, b) => (a.players.length - b.players.length) || (a.table_number - b.table_number));
    const shortest = shortestCandidates[0];

    if (!fullest || !shortest || (fullest.players.length - shortest.players.length) <= maxImbalance) {
      break;
    }

    let bestCandidate = null;
    for (const player of fullest.players) {
      const sHands = handsUntilBigBlind(player.seat_number, fullest.button_seat, fullest.max_seats);
      for (const openSeat of shortest.open_seats) {
        const penalty = computeBlindMovePenalty({
          sourceSeat: player.seat_number,
          sourceButtonSeat: fullest.button_seat,
          sourceMaxSeats: fullest.max_seats,
          destSeat: openSeat,
          destButtonSeat: shortest.button_seat,
          destMaxSeats: shortest.max_seats,
        });
        // TDA Rule 11 tie-break preference: move player due soonest for BB at source
        const score = penalty + (sHands * 0.5);
        if (
          !bestCandidate
          || score < bestCandidate.score
          || (score === bestCandidate.score && player.seat_number < bestCandidate.player.seat_number)
        ) {
          bestCandidate = { player, openSeat, penalty, score, sHands };
        }
      }
    }

    if (!bestCandidate) break;

    const { player, openSeat, penalty, sHands } = bestCandidate;
    const dHands = handsUntilBigBlind(openSeat, shortest.button_seat, shortest.max_seats);
    const moveRecord = {
      entry_id: player.entry_id,
      seat_id: player.seat_id,
      player_id: player.player_id,
      player_name: player.player_name,
      from_table: fullest.table_number,
      from_seat: player.seat_number,
      to_table: shortest.table_number,
      to_seat: openSeat,
      current_chips: player.current_chips,
      source_button_offset: relativeSeatDistanceFromButton(player.seat_number, fullest.button_seat, fullest.max_seats),
      dest_button_offset: relativeSeatDistanceFromButton(openSeat, shortest.button_seat, shortest.max_seats),
      source_hands_to_bb: sHands,
      dest_hands_to_bb: dHands,
      bb_penalty: Math.round(penalty * 100) / 100,
    };

    const slipText = formatThermalMoveSlipText(moveRecord, { venueName, tournamentName, issuedAt });
    moves.push({ ...moveRecord, escpos_slip: slipText });
    totalPenalty += penalty;

    fullest.players = fullest.players.filter((p) => p.seat_number !== player.seat_number);
    fullest.open_seats.push(player.seat_number);
    fullest.open_seats.sort((a, b) => a - b);

    shortest.players.push({ ...player, seat_number: openSeat });
    shortest.open_seats = shortest.open_seats.filter((s) => s !== openSeat);
  }

  return {
    balanced: true,
    moves,
    total_penalty: Math.round(totalPenalty * 100) / 100,
    move_slips: moves.map((m) => ({
      entry_id: m.entry_id,
      player_name: m.player_name,
      from_table: m.from_table,
      from_seat: m.from_seat,
      to_table: m.to_table,
      to_seat: m.to_seat,
      escpos_text: m.escpos_slip,
    })),
  };
}
