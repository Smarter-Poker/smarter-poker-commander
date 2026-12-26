/**
 * Automated TDA Minimum-Move Table-Break & Positional Seat-Balance Engine (#21)
 *
 * Implements Poker TDA Rules 11 & 12:
 *  - Positional Table Balancing (Halting / Moving Players):
 *    Selects the unlocked active player at or closest clockwise to the upcoming
 *    Big Blind position on the over-full source table and assigns them to the open
 *    seat at or closest clockwise to the upcoming Big Blind position on the short
 *    destination table ("assuming the worst position / paying the Big Blind soonest").
 *  - Minimum-Move Table Breaking:
 *    When `activeTables.length > Math.ceil(totalPlayers / minCapacity)` and open seats
 *    across remaining tables can absorb the smallest / next-in-break-order table,
 *    generates a complete minimum-move break plan filling the shortest tables first
 *    at their upcoming Big Blind open seats.
 *  - Deterministic Tie-Breaking:
 *    Uses SHA-256 over `(seed, tableNumber, seatNumber, entryId)` so repeated previews
 *    are 100% reproducible while avoiding systematic seat-number bias on ties.
 */
import crypto from 'node:crypto';

/**
 * Clockwise seat distance on a `1..maxSeats` poker table (`0` means exact match,
 * `1` means 1 seat clockwise after `anchorSeat`, etc.).
 */
export function clockwiseSeatDistance(anchorSeat, candidateSeat, maxSeats = 9) {
  const cap = Math.max(2, Math.floor(Number(maxSeats) || 9));
  const anchor = (((Math.floor(Number(anchorSeat) || 1) - 1) % cap) + cap) % cap;
  const target = (((Math.floor(Number(candidateSeat) || 1) - 1) % cap) + cap) % cap;
  return (target - anchor + cap) % cap;
}

/**
 * Derive the upcoming Big Blind seat number (`1..maxSeats`) on a table from
 * `explicitUpcomingBb`, `buttonSeat`, and currently occupied seats.
 *
 * Standard clockwise deal from `buttonSeat`:
 *  - 1st occupied clockwise after Button = Small Blind
 *  - 2nd occupied clockwise after Button = Current Big Blind
 *  - Next hand's Button moves to Small Blind, SB moves to Current BB, and
 *    **Upcoming Big Blind** is the 3rd occupied seat clockwise after Button
 *    (or `(currentBb % maxSeats) + 1` for open-seat targeting).
 */
export function resolveUpcomingBigBlindSeat({
  maxSeats = 9,
  occupiedSeats = [],
  buttonSeat = 1,
  upcomingBbSeat = null,
} = {}) {
  const cap = Math.max(2, Math.floor(Number(maxSeats) || 9));
  if (upcomingBbSeat !== null && upcomingBbSeat !== undefined && Number.isInteger(Number(upcomingBbSeat))) {
    const u = Number(upcomingBbSeat);
    if (u >= 1 && u <= cap) return u;
  }

  const btn = Math.min(cap, Math.max(1, Math.floor(Number(buttonSeat) || 1)));
  const uniqueOccupied = [...new Set(
    (Array.isArray(occupiedSeats) ? occupiedSeats : [])
      .map((s) => Number(s))
      .filter((s) => Number.isInteger(s) && s >= 1 && s <= cap),
  )];

  if (uniqueOccupied.length === 0) {
    return ((btn + 2 - 1) % cap) + 1;
  }

  // Order occupied seats strictly clockwise after buttonSeat (distance > 0 first, button itself last)
  const orderedAfterBtn = uniqueOccupied
    .map((seat) => {
      const dist = clockwiseSeatDistance(btn, seat, cap);
      return { seat, step: dist === 0 ? cap : dist };
    })
    .sort((a, b) => a.step - b.step);

  if (orderedAfterBtn.length === 1) {
    return orderedAfterBtn[0].seat;
  }
  if (orderedAfterBtn.length === 2) {
    // Heads-up: Button is SB, other player is current BB -> next hand Button becomes BB!
    return orderedAfterBtn[1].seat === btn ? orderedAfterBtn[0].seat : btn;
  }
  // 3+ players: index 0 = SB, index 1 = current BB, index 2 = upcoming BB!
  return orderedAfterBtn[2].seat;
}

function deterministicTieHash(seed, ...parts) {
  return crypto
    .createHash('sha256')
    .update([String(seed || 'tda-v1'), ...parts.map((p) => String(p ?? ''))].join('|'), 'utf8')
    .digest('hex');
}

/**
 * Pick the player on `sourceTable` closest clockwise to `upcomingBbSeat`.
 * Skips `locked_seat` players unless every seated player on the table is locked.
 */
export function selectTdaSourcePlayerToMove(players, { maxSeats = 9, upcomingBbSeat = 1, movedEntryIds = new Set(), seed = '' } = {}) {
  const eligible = (Array.isArray(players) ? players : []).filter(
    (p) => p && !movedEntryIds.has(String(p.id ?? p.entry_id)),
  );
  if (eligible.length === 0) return null;

  const unlocked = eligible.filter((p) => !p.metadata?.locked_seat && !p.locked_seat);
  const pool = unlocked.length > 0 ? unlocked : eligible;

  const scored = pool.map((player) => {
    const seat = Number(player.seat_number) || 1;
    const dist = clockwiseSeatDistance(upcomingBbSeat, seat, maxSeats);
    const tie = deterministicTieHash(seed, player.table_number, seat, player.id ?? player.entry_id);
    return { player, dist, tie };
  });

  scored.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.tie.localeCompare(b.tie)));
  return {
    player: scored[0].player,
    distance_from_upcoming_bb: scored[0].dist,
  };
}

/**
 * Pick the open seat (`1..maxSeats`) on `destTable` closest clockwise to `upcomingBbSeat`.
 */
export function selectTdaDestinationOpenSeat({
  maxSeats = 9,
  occupiedSeats = [],
  upcomingBbSeat = 1,
  tableNumber = 0,
  seed = '',
} = {}) {
  const cap = Math.max(2, Math.floor(Number(maxSeats) || 9));
  const taken = new Set((Array.isArray(occupiedSeats) ? occupiedSeats : []).map((s) => Number(s)));
  const open = [];
  for (let s = 1; s <= cap; s += 1) {
    if (!taken.has(s)) {
      open.push({
        seat: s,
        dist: clockwiseSeatDistance(upcomingBbSeat, s, cap),
        tie: deterministicTieHash(seed, 'dest', tableNumber, s),
      });
    }
  }
  if (open.length === 0) return null;
  open.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.tie.localeCompare(b.tie)));
  return {
    seat: open[0].seat,
    distance_from_upcoming_bb: open[0].dist,
  };
}

/**
 * Compute full TDA-compliant minimum-move table-break OR positional seat-balance plan.
 */
export function computeTdaTableBalancePlan({
  tables = [],
  entries = [],
  maxSeatsDefault = 9,
  tableMax = null,
  breakOrder = [],
  protectedTables = [],
  buttonByTable = {},
  upcomingBbByTable = {},
  forceBreakTable = null,
  seed = 'tda',
} = {}) {
  const cappedTemplateMax = Number.isFinite(Number(tableMax)) && Number(tableMax) >= 2 && Number(tableMax) <= 10
    ? Math.floor(Number(tableMax))
    : null;

  const activeEntries = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && Number.isInteger(Number(e.table_number)) && Number(e.table_number) > 0,
  );

  if (activeEntries.length === 0) {
    return {
      type: 'balanced',
      break_table: null,
      moves: [],
      table_summary: [],
      total_players: 0,
      message: 'No Seated Players To Balance',
    };
  }

  const tableCapByNumber = new Map();
  const tableBtnByNumber = new Map();
  const tableUbbByNumber = new Map();
  for (const t of Array.isArray(tables) ? tables : []) {
    const tn = Number(t?.table_number);
    if (!Number.isInteger(tn) || tn <= 0) continue;
    const phys = Math.max(2, Math.floor(Number(t?.max_seats) || maxSeatsDefault));
    tableCapByNumber.set(tn, cappedTemplateMax ? Math.min(phys, cappedTemplateMax) : phys);
    if (t?.button_seat != null) tableBtnByNumber.set(tn, Number(t.button_seat));
    if (t?.upcoming_bb_seat != null) tableUbbByNumber.set(tn, Number(t.upcoming_bb_seat));
  }

  const playersByTable = new Map();
  for (const raw of activeEntries) {
    const tn = Number(raw.table_number);
    if (!playersByTable.has(tn)) playersByTable.set(tn, []);
    playersByTable.get(tn).push({
      ...raw,
      id: raw.id ?? raw.entry_id,
      entry_id: raw.entry_id ?? raw.id,
      table_number: tn,
      seat_number: Number(raw.seat_number) || 1,
    });
    if (!tableCapByNumber.has(tn)) {
      tableCapByNumber.set(tn, cappedTemplateMax || maxSeatsDefault);
    }
  }

  const activeTableNums = [...playersByTable.keys()].sort((a, b) => a - b);
  const maxSeatsFor = (tn) => tableCapByNumber.get(tn) || cappedTemplateMax || maxSeatsDefault;

  const getUpcomingBb = (tn, tablePlayers) => {
    const occ = tablePlayers.map((p) => p.seat_number);
    const explicitUbb = upcomingBbByTable?.[tn] ?? upcomingBbByTable?.[String(tn)] ?? tableUbbByNumber.get(tn) ?? null;
    const btn = buttonByTable?.[tn] ?? buttonByTable?.[String(tn)] ?? tableBtnByNumber.get(tn) ?? 1;
    return resolveUpcomingBigBlindSeat({
      maxSeats: maxSeatsFor(tn),
      occupiedSeats: occ,
      buttonSeat: btn,
      upcomingBbSeat: explicitUbb,
    });
  };

  if (activeTableNums.length < 2) {
    return {
      type: 'balanced',
      break_table: null,
      moves: [],
      table_summary: activeTableNums.map((tn) => ({
        table_number: tn,
        player_count: (playersByTable.get(tn) || []).length,
        max_seats: maxSeatsFor(tn),
      })),
      total_players: activeEntries.length,
      message: 'Single Active Table (Final Table)',
    };
  }

  const protectedSet = new Set((Array.isArray(protectedTables) ? protectedTables : []).map(Number));
  const cleanBreakOrder = (Array.isArray(breakOrder) ? breakOrder : []).map(Number).filter(Number.isFinite);
  const breakRank = (tn) => {
    const idx = cleanBreakOrder.indexOf(Number(tn));
    return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
  };

  const capacities = activeTableNums.map((tn) => maxSeatsFor(tn));
  const minCapacity = Math.min(...capacities);
  const minTablesNeeded = Math.ceil(activeEntries.length / minCapacity);

  // ── 1. CHECK FOR MINIMUM-MOVE TABLE BREAK ──
  const shouldAttemptBreak = forceBreakTable != null || activeTableNums.length > minTablesNeeded;
  if (shouldAttemptBreak) {
    let breakCandidate = null;
    if (forceBreakTable != null && playersByTable.has(Number(forceBreakTable))) {
      breakCandidate = Number(forceBreakTable);
    } else {
      const breakable = activeTableNums.filter((tn) => !protectedSet.has(tn));
      const pool = breakable.length > 0 ? breakable : activeTableNums;
      pool.sort((a, b) => {
        const rankDiff = breakRank(a) - breakRank(b);
        if (rankDiff !== 0) return rankDiff;
        const countDiff = (playersByTable.get(a)?.length || 0) - (playersByTable.get(b)?.length || 0);
        if (countDiff !== 0) return countDiff;
        return b - a; // higher table number breaks first on exact tie
      });
      breakCandidate = pool[0];
    }

    if (breakCandidate != null) {
      const movingPlayers = [...(playersByTable.get(breakCandidate) || [])];
      const srcUpcomingBb = getUpcomingBb(breakCandidate, movingPlayers);
      // Order breaking players clockwise starting from upcoming BB on the broken table
      movingPlayers.sort((a, b) => {
        const da = clockwiseSeatDistance(srcUpcomingBb, a.seat_number, maxSeatsFor(breakCandidate));
        const db = clockwiseSeatDistance(srcUpcomingBb, b.seat_number, maxSeatsFor(breakCandidate));
        if (da !== db) return da - db;
        return deterministicTieHash(seed, a.id).localeCompare(deterministicTieHash(seed, b.id));
      });

      const remainingTables = activeTableNums.filter((tn) => tn !== breakCandidate);
      const openSeatsAvailable = remainingTables.reduce(
        (sum, tn) => sum + Math.max(0, maxSeatsFor(tn) - (playersByTable.get(tn)?.length || 0)),
        0,
      );

      if (openSeatsAvailable >= movingPlayers.length) {
        // Clone occupancy state for remaining tables
        const simPlayersByTable = new Map(
          remainingTables.map((tn) => [tn, [...(playersByTable.get(tn) || [])]]),
        );
        const breakMoves = [];

        for (const player of movingPlayers) {
          // Always pick the shortest remaining table with capacity (minimizing post-break variance)
          const candidates = remainingTables
            .filter((tn) => (simPlayersByTable.get(tn)?.length || 0) < maxSeatsFor(tn))
            .sort((a, b) => {
              const ca = simPlayersByTable.get(a)?.length || 0;
              const cb = simPlayersByTable.get(b)?.length || 0;
              if (ca !== cb) return ca - cb;
              // Prefer filling non-next-to-break tables first
              const ra = breakRank(a);
              const rb = breakRank(b);
              if (ra !== rb) return rb - ra;
              return a - b;
            });

          const destTable = candidates[0];
          const destPlayers = simPlayersByTable.get(destTable) || [];
          const destUpcomingBb = getUpcomingBb(destTable, destPlayers);
          const seatPick = selectTdaDestinationOpenSeat({
            maxSeats: maxSeatsFor(destTable),
            occupiedSeats: destPlayers.map((p) => p.seat_number),
            upcomingBbSeat: destUpcomingBb,
            tableNumber: destTable,
            seed: `${seed}:${player.id}`,
          });

          if (seatPick) {
            breakMoves.push({
              entry_id: player.entry_id,
              player_id: player.player_id || null,
              player_name: player.player_name || 'Player',
              chips: player.current_chips ?? null,
              from_table: breakCandidate,
              from_seat: player.seat_number,
              to_table: destTable,
              to_seat: seatPick.seat,
              reason: 'table_break',
              source_upcoming_bb_seat: srcUpcomingBb,
              dest_upcoming_bb_seat: destUpcomingBb,
              dest_bb_clockwise_distance: seatPick.distance_from_upcoming_bb,
              tda_rule: 'TDA Rule 11 (Broken Table Player Assumes Seat Closest To Upcoming Big Blind)',
            });
            destPlayers.push({ ...player, table_number: destTable, seat_number: seatPick.seat });
          }
        }

        if (breakMoves.length === movingPlayers.length) {
          return {
            type: 'table_break',
            break_table: breakCandidate,
            moves: breakMoves,
            table_summary: remainingTables.map((tn) => ({
              table_number: tn,
              player_count: (simPlayersByTable.get(tn) || []).length,
              max_seats: maxSeatsFor(tn),
            })),
            total_players: activeEntries.length,
            message: `Break Table ${breakCandidate}: Move ${breakMoves.length} Player${breakMoves.length === 1 ? '' : 's'} To Positional Upcoming-BB Seats`,
          };
        }
      }
    }
  }

  // ── 2. MINIMUM-MOVE TDA POSITIONAL SEAT BALANCING ──
  const simMap = new Map(
    activeTableNums.map((tn) => [tn, [...(playersByTable.get(tn) || [])]]),
  );
  const movedEntryIds = new Set();
  const balanceMoves = [];
  const maxIterations = activeEntries.length;

  for (let step = 0; step < maxIterations; step += 1) {
    const counts = activeTableNums.map((tn) => ({
      tn,
      count: (simMap.get(tn) || []).length,
      cap: maxSeatsFor(tn),
    }));
    const sortedDesc = [...counts].sort((a, b) => (b.count !== a.count ? b.count - a.count : breakRank(a.tn) - breakRank(b.tn) || b.tn - a.tn));
    const sortedAsc = [...counts]
      .filter((t) => t.count < t.cap)
      .sort((a, b) => (a.count !== b.count ? a.count - b.count : breakRank(b.tn) - breakRank(a.tn) || a.tn - b.tn));

    if (sortedDesc.length === 0 || sortedAsc.length === 0) break;
    const fullest = sortedDesc[0];
    const shortest = sortedAsc[0];
    if (fullest.count - shortest.count < 2 || fullest.tn === shortest.tn) {
      break;
    }

    const srcPlayers = simMap.get(fullest.tn) || [];
    const srcUpcomingBb = getUpcomingBb(fullest.tn, srcPlayers);
    const pickedSource = selectTdaSourcePlayerToMove(srcPlayers, {
      maxSeats: fullest.cap,
      upcomingBbSeat: srcUpcomingBb,
      movedEntryIds,
      seed: `${seed}:step${step}`,
    });
    if (!pickedSource) break;

    const destPlayers = simMap.get(shortest.tn) || [];
    const destUpcomingBb = getUpcomingBb(shortest.tn, destPlayers);
    const pickedDestSeat = selectTdaDestinationOpenSeat({
      maxSeats: shortest.cap,
      occupiedSeats: destPlayers.map((p) => p.seat_number),
      upcomingBbSeat: destUpcomingBb,
      tableNumber: shortest.tn,
      seed: `${seed}:step${step}:${pickedSource.player.entry_id}`,
    });
    if (!pickedDestSeat) break;

    const movingPlayer = pickedSource.player;
    movedEntryIds.add(String(movingPlayer.entry_id));

    balanceMoves.push({
      entry_id: movingPlayer.entry_id,
      player_id: movingPlayer.player_id || null,
      player_name: movingPlayer.player_name || 'Player',
      chips: movingPlayer.current_chips ?? null,
      from_table: fullest.tn,
      from_seat: movingPlayer.seat_number,
      to_table: shortest.tn,
      to_seat: pickedDestSeat.seat,
      reason: 'tda_positional_balance',
      source_upcoming_bb_seat: srcUpcomingBb,
      source_bb_clockwise_distance: pickedSource.distance_from_upcoming_bb,
      dest_upcoming_bb_seat: destUpcomingBb,
      dest_bb_clockwise_distance: pickedDestSeat.distance_from_upcoming_bb,
      tda_rule: 'TDA Rule 11 (Next-Big-Blind Player Moves To Open Seat Closest To Upcoming Big Blind)',
    });

    simMap.set(
      fullest.tn,
      srcPlayers.filter((p) => String(p.entry_id) !== String(movingPlayer.entry_id)),
    );
    destPlayers.push({
      ...movingPlayer,
      table_number: shortest.tn,
      seat_number: pickedDestSeat.seat,
    });
  }

  return {
    type: balanceMoves.length > 0 ? 'positional_balance' : 'balanced',
    break_table: null,
    moves: balanceMoves,
    table_summary: activeTableNums.map((tn) => ({
      table_number: tn,
      player_count: (simMap.get(tn) || []).length,
      max_seats: maxSeatsFor(tn),
    })),
    total_players: activeEntries.length,
    message: balanceMoves.length > 0
      ? `TDA Positional Balance: ${balanceMoves.length} Minimum Move${balanceMoves.length === 1 ? '' : 's'} Computed`
      : 'All Tables Balanced Within 1 Player (TDA Compliant)',
  };
}

export default {
  clockwiseSeatDistance,
  resolveUpcomingBigBlindSeat,
  selectTdaSourcePlayerToMove,
  selectTdaDestinationOpenSeat,
  computeTdaTableBalancePlan,
};
