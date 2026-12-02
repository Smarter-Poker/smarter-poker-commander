/**
 * Smart Table-Starter Demand Advisor & Wait-Time Forecaster Engine
 *
 * Pure deterministic room-demand engine that analyzes live cash games,
 * waitlist depth, and available floor tables to compute per-game occupancy,
 * wait-time forecasts, and prioritized floor actions.
 */

export const DEFAULT_DEMAND_THRESHOLDS = Object.freeze({
  newTableWaitlistMin: 7,
  mustMoveTriggerMin: 5,
  shortHandedMaxPlayers: 4,
  defaultMaxSeats: 9,
  avgMinutesPerSeatTurn: 18,
});

const ACTIVE_GAME_STATUSES = new Set(['running', 'waiting', 'active']);
const ACTIVE_WAITLIST_STATUSES = new Set(['waiting', 'called']);
const PRIORITY_RANK = Object.freeze({ high: 0, medium: 1, low: 2 });

function normalizeGameType(raw) {
  const cleaned = String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  return cleaned || 'NLH';
}

function normalizeStakesKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/\$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function formatDisplayStakes(raw) {
  const trimmed = String(raw || '').trim().replace(/\s+/g, '');
  if (!trimmed) return '';
  return trimmed;
}

function makeDemandKey(gameType, stakes) {
  const gt = normalizeGameType(gameType);
  const stKey = normalizeStakesKey(stakes);
  return stKey ? `${gt}|${stKey}` : gt;
}

function resolveThresholds(thresholds) {
  const src = thresholds && typeof thresholds === 'object' ? thresholds : {};
  const toPositiveInt = (val, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };
  return {
    newTableWaitlistMin: toPositiveInt(src.newTableWaitlistMin, DEFAULT_DEMAND_THRESHOLDS.newTableWaitlistMin),
    mustMoveTriggerMin: toPositiveInt(src.mustMoveTriggerMin, DEFAULT_DEMAND_THRESHOLDS.mustMoveTriggerMin),
    shortHandedMaxPlayers: toPositiveInt(src.shortHandedMaxPlayers, DEFAULT_DEMAND_THRESHOLDS.shortHandedMaxPlayers),
    defaultMaxSeats: Math.max(2, toPositiveInt(src.defaultMaxSeats, DEFAULT_DEMAND_THRESHOLDS.defaultMaxSeats)),
    avgMinutesPerSeatTurn: toPositiveInt(src.avgMinutesPerSeatTurn, DEFAULT_DEMAND_THRESHOLDS.avgMinutesPerSeatTurn),
  };
}

/**
 * Estimate expected wait time in minutes for the next player joining a waitlist.
 * Returns 0 when waitlistCount <= 0; otherwise bounded cleanly to [3, 240].
 */
export function estimateWaitTimeMinutes({
  waitlistCount = 0,
  runningTables = 0,
  avgMinutesPerSeatTurn = DEFAULT_DEMAND_THRESHOLDS.avgMinutesPerSeatTurn,
} = {}) {
  const count = Number(waitlistCount);
  if (!Number.isFinite(count) || count <= 0) return 0;

  const tables = Number(runningTables);
  const safeTables = Number.isFinite(tables) && tables > 0 ? tables : 0;

  const turnMinutes = Number(avgMinutesPerSeatTurn);
  const safeTurn =
    Number.isFinite(turnMinutes) && turnMinutes > 0
      ? turnMinutes
      : DEFAULT_DEMAND_THRESHOLDS.avgMinutesPerSeatTurn;

  const divisor = Math.max(1, safeTables * 2);
  const raw = Math.round((count * safeTurn) / divisor);
  if (!Number.isFinite(raw)) return 3;
  return Math.min(240, Math.max(3, raw));
}

function computeEstimatedFillMinutes(waitlistCount) {
  const count = Math.max(0, Number(waitlistCount) || 0);
  return Math.max(2, Math.min(15, Math.round(12 - Math.min(10, count - 5))));
}

function isIdleCashTable(table, activeTableIds) {
  if (!table || typeof table !== 'object') return false;
  const mode = String(table.mode || '').toLowerCase();
  const purpose = String(table.table_purpose || '').toLowerCase();
  if (mode === 'tournament' || purpose === 'tournament' || table.tournament_id) {
    return false;
  }
  if (table.id && activeTableIds.has(table.id)) {
    return false;
  }
  const status = String(table.status || '').toLowerCase();
  if (status === 'maintenance' || status === 'breaking' || status === 'reserved' || status === 'in_use' || status === 'occupied') {
    return false;
  }
  if (status === 'available' || status === 'idle') {
    return !table.current_game_id;
  }
  return !table.current_game_id;
}

/**
 * Analyze current poker room supply & demand across running cash games,
 * waitlist entries, and physical tables.
 */
export function analyzeRoomDemand({
  games = [],
  waitlist = [],
  tables = [],
  thresholds = DEFAULT_DEMAND_THRESHOLDS,
} = {}) {
  const cfg = resolveThresholds(thresholds);
  const safeGames = Array.isArray(games) ? games.filter((g) => g && typeof g === 'object') : [];
  const safeWaitlist = Array.isArray(waitlist) ? waitlist.filter((w) => w && typeof w === 'object') : [];
  const safeTables = Array.isArray(tables) ? tables.filter((t) => t && typeof t === 'object') : [];

  const tableById = new Map();
  for (const t of safeTables) {
    if (t.id != null) tableById.set(t.id, t);
  }

  const activeGames = safeGames.filter((g) =>
    ACTIVE_GAME_STATUSES.has(String(g.status || '').toLowerCase())
  );
  const activeWaitlist = safeWaitlist.filter((w) =>
    ACTIVE_WAITLIST_STATUSES.has(String(w.status || '').toLowerCase())
  );

  const activeTableIds = new Set();
  for (const g of activeGames) {
    if (g.table_id != null) activeTableIds.add(g.table_id);
  }

  const idleTables = safeTables
    .filter((t) => isIdleCashTable(t, activeTableIds))
    .sort((a, b) => (Number(a.table_number) || 9999) - (Number(b.table_number) || 9999));

  const groups = new Map();

  const ensureGroup = (rawGameType, rawStakes) => {
    const gt = normalizeGameType(rawGameType);
    const displayStakes = formatDisplayStakes(rawStakes);
    const key = makeDemandKey(gt, displayStakes);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        game_type: gt,
        stakes: displayStakes,
        games: [],
        running_tables: 0,
        seated_players: 0,
        total_seats: 0,
        waitlist_count: 0,
      });
    }
    const grp = groups.get(key);
    // Prefer stakes label containing '$' when merging "$1/$3" and "1/3"
    if (displayStakes && (!grp.stakes || (!grp.stakes.includes('$') && displayStakes.includes('$')))) {
      grp.stakes = displayStakes;
    }
    return grp;
  };

  for (const g of activeGames) {
    const linkedTable = g.table_id != null ? tableById.get(g.table_id) : null;
    const grp = ensureGroup(g.game_type || linkedTable?.game_type, g.stakes || linkedTable?.stakes);
    const maxSeats = Math.max(
      2,
      Number(g.max_players ?? linkedTable?.max_seats ?? cfg.defaultMaxSeats) || cfg.defaultMaxSeats
    );
    const rawSeated = Number(
      g.current_players ?? g.seated_players ?? linkedTable?.occupied_seats ?? linkedTable?.player_count ?? 0
    );
    const seated = Number.isFinite(rawSeated) && rawSeated > 0 ? Math.round(rawSeated) : 0;

    grp.running_tables += 1;
    grp.seated_players += seated;
    grp.total_seats += maxSeats;
    grp.games.push({
      id: g.id ?? null,
      table_id: g.table_id ?? null,
      table_number: linkedTable?.table_number ?? g.table_number ?? null,
      seated,
      maxSeats,
      is_must_move: Boolean(g.is_must_move),
    });
  }

  for (const w of activeWaitlist) {
    const grp = ensureGroup(w.game_type, w.stakes);
    grp.waitlist_count += 1;
  }

  const demand_by_game = [];
  for (const grp of groups.values()) {
    const open_seats = Math.max(0, grp.total_seats - grp.seated_players);
    const occupancy_pct =
      grp.total_seats > 0
        ? Math.min(100, Math.round((grp.seated_players / grp.total_seats) * 100))
        : 0;
    const estimated_wait_minutes = estimateWaitTimeMinutes({
      waitlistCount: grp.waitlist_count,
      runningTables: grp.running_tables,
      avgMinutesPerSeatTurn: cfg.avgMinutesPerSeatTurn,
    });

    demand_by_game.push({
      key: grp.key,
      game_type: grp.game_type,
      stakes: grp.stakes,
      running_tables: grp.running_tables,
      seated_players: grp.seated_players,
      total_seats: grp.total_seats,
      open_seats,
      occupancy_pct,
      waitlist_count: grp.waitlist_count,
      estimated_wait_minutes,
    });
  }

  demand_by_game.sort((a, b) => {
    if (b.waitlist_count !== a.waitlist_count) return b.waitlist_count - a.waitlist_count;
    if (b.running_tables !== a.running_tables) return b.running_tables - a.running_tables;
    return a.key.localeCompare(b.key);
  });

  const recommendations = [];
  let idleCursor = 0;

  const claimIdleTable = () => {
    if (idleCursor < idleTables.length) {
      const tbl = idleTables[idleCursor];
      idleCursor += 1;
      return tbl;
    }
    return null;
  };

  for (const row of demand_by_game) {
    const grp = groups.get(row.key);
    const gameLabel = row.stakes ? `${row.game_type} ${row.stakes}` : row.game_type;

    // 1. Launch New Table (High Priority)
    if (row.waitlist_count >= cfg.newTableWaitlistMin) {
      const candidate = claimIdleTable();
      const recTableNum = candidate?.table_number ?? null;
      const estimatedFill = computeEstimatedFillMinutes(row.waitlist_count);
      const hasIdle = recTableNum !== null;

      recommendations.push({
        id: `launch_new_table:${row.key}`,
        type: 'launch_new_table',
        priority: 'high',
        title: 'Launch New Table',
        key: row.key,
        game_type: row.game_type,
        stakes: row.stakes,
        game_label: gameLabel,
        waitlist_count: row.waitlist_count,
        running_tables: row.running_tables,
        open_seats: row.open_seats,
        occupancy_pct: row.occupancy_pct,
        estimated_fill_minutes: estimatedFill,
        recommended_table_number: recTableNum,
        recommended_table_id: candidate?.id ?? null,
        has_idle_table: hasIdle,
        reason: hasIdle
          ? `${row.waitlist_count} Players Waiting For ${gameLabel}. Open Table ${recTableNum} To Seat Immediately.`
          : `${row.waitlist_count} Players Waiting For ${gameLabel}. No Idle Table Available.`,
        action_label: hasIdle ? `Launch On Table ${recTableNum}` : 'No Idle Table Available',
      });
    }

    // 2. Open Must-Move Feeder (Medium Priority)
    if (
      row.running_tables === 1 &&
      row.waitlist_count >= cfg.mustMoveTriggerMin &&
      row.occupancy_pct >= 85
    ) {
      const candidate = idleTables[idleCursor] || idleTables[0] || null;
      const recTableNum = candidate?.table_number ?? null;
      const estimatedFill = computeEstimatedFillMinutes(row.waitlist_count);
      const parentGame = grp?.games?.[0] || null;

      recommendations.push({
        id: `open_must_move_feeder:${row.key}`,
        type: 'open_must_move_feeder',
        priority: 'medium',
        title: 'Open Must-Move Feeder',
        key: row.key,
        game_type: row.game_type,
        stakes: row.stakes,
        game_label: gameLabel,
        waitlist_count: row.waitlist_count,
        running_tables: row.running_tables,
        open_seats: row.open_seats,
        occupancy_pct: row.occupancy_pct,
        estimated_fill_minutes: estimatedFill,
        recommended_table_number: recTableNum,
        recommended_table_id: candidate?.id ?? null,
        has_idle_table: recTableNum !== null,
        parent_game_id: parentGame?.id ?? null,
        reason:
          recTableNum !== null
            ? `Main ${gameLabel} Table At ${row.occupancy_pct}% With ${row.waitlist_count} Waiting. Start Must-Move Feeder On Table ${recTableNum}.`
            : `Main ${gameLabel} Table At ${row.occupancy_pct}% With ${row.waitlist_count} Waiting. No Idle Table Available.`,
        action_label: recTableNum !== null ? `Open Feeder On Table ${recTableNum}` : 'Open Must-Move Feeder',
      });
    }

    // 3. Consolidate Short-Handed (Medium Priority)
    if (row.running_tables >= 2 && grp && grp.games.length >= 2) {
      const sortedGames = [...grp.games].sort((a, b) => a.seated - b.seated);
      const lowestTwoSeated = sortedGames[0].seated + sortedGames[1].seated;
      const targetMaxSeats = Math.max(sortedGames[0].maxSeats, sortedGames[1].maxSeats);
      const remainingCapacity = grp.total_seats - Math.min(sortedGames[0].maxSeats, sortedGames[1].maxSeats);

      if (lowestTwoSeated <= targetMaxSeats && grp.seated_players <= remainingCapacity) {
        const tableNums = sortedGames
          .slice(0, 2)
          .map((g) => g.table_number)
          .filter((n) => n !== null && n !== undefined);
        const tableText =
          tableNums.length === 2
            ? `Tables ${tableNums[0]} And ${tableNums[1]}`
            : `${row.running_tables} Running Tables`;

        recommendations.push({
          id: `consolidate_short_handed:${row.key}`,
          type: 'consolidate_short_handed',
          priority: 'medium',
          title: 'Consolidate Short-Handed',
          key: row.key,
          game_type: row.game_type,
          stakes: row.stakes,
          game_label: gameLabel,
          waitlist_count: row.waitlist_count,
          running_tables: row.running_tables,
          open_seats: row.open_seats,
          occupancy_pct: row.occupancy_pct,
          estimated_fill_minutes: null,
          recommended_table_number: tableNums[0] ?? null,
          recommended_table_id: sortedGames[0].table_id ?? null,
          has_idle_table: idleTables.length > 0,
          source_table_numbers: tableNums,
          combined_seated: lowestTwoSeated,
          target_capacity: targetMaxSeats,
          reason: `${gameLabel} ${tableText} Hold ${lowestTwoSeated} Combined Players And Fit Into ${row.running_tables - 1} Table${row.running_tables - 1 === 1 ? '' : 's'}.`,
          action_label: 'Consolidate Tables',
        });
      }
    }

    // 4. Call Waitlist Burst (Low Priority)
    if (row.open_seats >= 2 && row.waitlist_count >= 1) {
      const seatsToFill = Math.min(row.open_seats, row.waitlist_count);
      recommendations.push({
        id: `call_waitlist_burst:${row.key}`,
        type: 'call_waitlist_burst',
        priority: 'low',
        title: 'Call Waitlist Burst',
        key: row.key,
        game_type: row.game_type,
        stakes: row.stakes,
        game_label: gameLabel,
        waitlist_count: row.waitlist_count,
        running_tables: row.running_tables,
        open_seats: row.open_seats,
        occupancy_pct: row.occupancy_pct,
        estimated_fill_minutes: Math.max(2, Math.min(10, seatsToFill * 2)),
        recommended_table_number: null,
        recommended_table_id: null,
        has_idle_table: idleTables.length > 0,
        seats_to_fill: seatsToFill,
        reason: `${row.open_seats} Open Seats In ${gameLabel} With ${row.waitlist_count} Waiting. Call Top ${seatsToFill} Player${seatsToFill === 1 ? '' : 's'} Now.`,
        action_label: `Call Top ${seatsToFill} From Waitlist`,
      });
    }
  }

  recommendations.sort((a, b) => {
    const pDiff = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
    if (pDiff !== 0) return pDiff;
    if (b.waitlist_count !== a.waitlist_count) return b.waitlist_count - a.waitlist_count;
    return a.key.localeCompare(b.key);
  });

  const totalSeated = demand_by_game.reduce((sum, r) => sum + r.seated_players, 0);
  const totalSeats = demand_by_game.reduce((sum, r) => sum + r.total_seats, 0);
  const totalWaiting = demand_by_game.reduce((sum, r) => sum + r.waitlist_count, 0);
  const inUseTableCount = safeTables.filter(
    (t) => String(t.status || '').toLowerCase() === 'in_use'
  ).length;
  const activeTablesCount = Math.max(activeGames.length, inUseTableCount);
  const overallOccupancyPct =
    totalSeats > 0 ? Math.min(100, Math.round((totalSeated / totalSeats) * 100)) : 0;
  const highPriorityCount = recommendations.filter((r) => r.priority === 'high').length;

  return {
    summary: {
      active_tables: activeTablesCount,
      idle_tables: idleTables.length,
      total_seated: totalSeated,
      total_waiting: totalWaiting,
      overall_occupancy_pct: overallOccupancyPct,
      recommendation_count: recommendations.length,
      high_priority_count: highPriorityCount,
    },
    demand_by_game,
    recommendations,
  };
}
