/**
 * Full-Floor Training / Shift-Simulator Engine (Phase 5 - P5-21)
 *
 * 100% pure in-memory, ZERO database writes, ZERO network calls.
 * Covers:
 *  - Brush / Waitlist seating
 *  - Floor table balancing (open, balance, break)
 *  - Tournament Director clock ticks, blind level-ups, and player eliminations
 *  - 1-click full reset
 */

export const TRAINING_BANNER_TEXT = 'TRAINING MODE — NO REAL MONEY';

const DEFAULT_BLIND_LEVELS = Object.freeze([
  { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration_sec: 1200 },
  { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration_sec: 1200 },
  { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration_sec: 1200 },
  { level: 4, small_blind: 500, big_blind: 1000, ante: 1000, duration_sec: 1200 },
]);

export function createTrainingSimulatorState(seed = {}) {
  const tables = Array.isArray(seed.tables) ? seed.tables.map((t) => ({ ...t, players: [...(t.players || [])] })) : [
    {
      table_number: 1,
      game_type: 'NLH',
      stakes: '1/3',
      max_seats: 9,
      status: 'in_use',
      players: [
        { id: 'sim-p1', name: 'Alex Rivera', seat: 1 },
        { id: 'sim-p2', name: 'Jordan Lee', seat: 2 },
        { id: 'sim-p3', name: 'Taylor Brooks', seat: 3 },
        { id: 'sim-p4', name: 'Morgan Patel', seat: 4 },
        { id: 'sim-p5', name: 'Casey Kim', seat: 5 },
        { id: 'sim-p6', name: 'Sam Chen', seat: 6 },
        { id: 'sim-p7', name: 'Drew Ortiz', seat: 7 },
      ],
    },
    {
      table_number: 2,
      game_type: 'NLH',
      stakes: '1/3',
      max_seats: 9,
      status: 'in_use',
      players: [
        { id: 'sim-p8', name: 'Jamie Fox', seat: 1 },
        { id: 'sim-p9', name: 'Riley Vance', seat: 2 },
        { id: 'sim-p10', name: 'Avery Grant', seat: 3 },
      ],
    },
    {
      table_number: 3,
      game_type: 'PLO',
      stakes: '2/5',
      max_seats: 8,
      status: 'in_use',
      players: [
        { id: 'sim-p11', name: 'Quinn Diaz', seat: 1 },
        { id: 'sim-p12', name: 'Devon Ross', seat: 2 },
        { id: 'sim-p13', name: 'Parker Stone', seat: 3 },
        { id: 'sim-p14', name: 'Blake Hayes', seat: 4 },
      ],
    },
  ];

  const waitlist = Array.isArray(seed.waitlist) ? seed.waitlist.map((w) => ({ ...w })) : [
    { id: 'wl-1', player_name: 'Elena Morales', game_type: 'NLH', stakes: '1/3', status: 'waiting' },
    { id: 'wl-2', player_name: 'Marcus Cole', game_type: 'NLH', stakes: '1/3', status: 'waiting' },
    { id: 'wl-3', player_name: 'Sofia Reyes', game_type: 'PLO', stakes: '2/5', status: 'waiting' },
  ];

  const tournament = seed.tournament ? { ...seed.tournament } : {
    id: 'sim-tourney-1',
    name: 'Daily Deepstack Training Event',
    status: 'running',
    paused: false,
    current_level_index: 0,
    remaining_sec: DEFAULT_BLIND_LEVELS[0].duration_sec,
    levels: DEFAULT_BLIND_LEVELS.map((l) => ({ ...l })),
    players: [
      { id: 'tp-1', name: 'Chris Morgan', table_number: 10, seat: 1, chips: 25000, status: 'active' },
      { id: 'tp-2', name: 'Dana Sterling', table_number: 10, seat: 2, chips: 18500, status: 'active' },
      { id: 'tp-3', name: 'Luis Navarro', table_number: 10, seat: 3, chips: 31200, status: 'active' },
      { id: 'tp-4', name: 'Hannah Cho', table_number: 11, seat: 1, chips: 14000, status: 'active' },
      { id: 'tp-5', name: 'Victor Hale', table_number: 11, seat: 2, chips: 22800, status: 'active' },
    ],
    eliminations: [],
  };

  return {
    trainingMode: true,
    persistedToDatabase: false,
    bannerText: TRAINING_BANNER_TEXT,
    nextIdSeq: 100,
    tables,
    waitlist,
    tournament,
    actionLog: ['Training Simulator Initialized (In-Memory Only, Zero DB Writes).'],
  };
}

export function resetTrainingSimulator(seed = {}) {
  return createTrainingSimulatorState(seed);
}

export function addWaitlistPlayer(state, { playerName, gameType = 'NLH', stakes = '1/3' } = {}) {
  const cleanName = String(playerName || '').trim().slice(0, 80);
  if (!cleanName) return state;
  const nextSeq = (state.nextIdSeq || 100) + 1;
  const entry = {
    id: `wl-${nextSeq}`,
    player_name: cleanName,
    game_type: String(gameType || 'NLH').toUpperCase(),
    stakes: String(stakes || '1/3'),
    status: 'waiting',
  };
  return {
    ...state,
    nextIdSeq: nextSeq,
    waitlist: [...state.waitlist, entry],
    actionLog: [`Waitlist: Added ${cleanName} to ${entry.stakes} ${entry.game_type}`, ...state.actionLog].slice(0, 50),
  };
}

export function seatWaitlistPlayer(state, { entryId, tableNumber, seatNumber = null } = {}) {
  const entry = state.waitlist.find((w) => w.id === entryId && w.status !== 'seated');
  if (!entry) return state;
  const targetTable = state.tables.find((t) => t.table_number === Number(tableNumber) && t.status === 'in_use');
  if (!targetTable) return state;
  if (targetTable.players.length >= targetTable.max_seats) return state;

  const occupied = new Set(targetTable.players.map((p) => p.seat));
  let chosenSeat = seatNumber != null ? Number(seatNumber) : null;
  if (!chosenSeat || occupied.has(chosenSeat) || chosenSeat < 1 || chosenSeat > targetTable.max_seats) {
    for (let s = 1; s <= targetTable.max_seats; s += 1) {
      if (!occupied.has(s)) {
        chosenSeat = s;
        break;
      }
    }
  }
  if (!chosenSeat) return state;

  const nextSeq = (state.nextIdSeq || 100) + 1;
  const nextTables = state.tables.map((t) => (
    t.table_number === targetTable.table_number
      ? {
          ...t,
          players: [...t.players, { id: `sim-p${nextSeq}`, name: entry.player_name, seat: chosenSeat }],
        }
      : t
  ));
  const nextWaitlist = state.waitlist.filter((w) => w.id !== entryId);
  return {
    ...state,
    nextIdSeq: nextSeq,
    tables: nextTables,
    waitlist: nextWaitlist,
    actionLog: [`Brush: Seated ${entry.player_name} at Table ${targetTable.table_number} Seat ${chosenSeat}`, ...state.actionLog].slice(0, 50),
  };
}

export function openCashTable(state, { tableNumber, gameType = 'NLH', stakes = '1/3', maxSeats = 9 } = {}) {
  const num = Number(tableNumber);
  if (!Number.isInteger(num) || num <= 0) return state;
  if (state.tables.some((t) => t.table_number === num)) return state;
  const newTable = {
    table_number: num,
    game_type: String(gameType || 'NLH').toUpperCase(),
    stakes: String(stakes || '1/3'),
    max_seats: Math.max(2, Math.min(10, Number(maxSeats) || 9)),
    status: 'in_use',
    players: [],
  };
  return {
    ...state,
    tables: [...state.tables, newTable].sort((a, b) => a.table_number - b.table_number),
    actionLog: [`Floor: Opened Table ${num} (${newTable.stakes} ${newTable.game_type})`, ...state.actionLog].slice(0, 50),
  };
}

/**
 * Balances cash tables sharing the same game_type + stakes by moving a player
 * from the largest table to the smallest table whenever count difference >= 2.
 */
export function balanceTables(state) {
  const tables = state.tables.map((t) => ({ ...t, players: [...t.players] }));
  const groups = new Map();
  for (const t of tables) {
    if (t.status !== 'in_use') continue;
    const key = `${t.game_type}|${t.stakes}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }

  const moves = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    let safety = 0;
    while (safety < 20) {
      safety += 1;
      group.sort((a, b) => b.players.length - a.players.length);
      const largest = group[0];
      const smallest = group[group.length - 1];
      if (largest.players.length - smallest.players.length < 2) break;
      if (smallest.players.length >= smallest.max_seats) break;

      const moved = largest.players.pop();
      if (!moved) break;
      const occupied = new Set(smallest.players.map((p) => p.seat));
      let openSeat = 1;
      while (occupied.has(openSeat) && openSeat <= smallest.max_seats) openSeat += 1;
      smallest.players.push({ ...moved, seat: openSeat });
      moves.push(`Moved ${moved.name} From Table ${largest.table_number} To Table ${smallest.table_number} Seat ${openSeat}`);
    }
  }

  if (moves.length === 0) {
    return {
      ...state,
      actionLog: ['Floor: All same-game tables are already balanced.', ...state.actionLog].slice(0, 50),
    };
  }

  return {
    ...state,
    tables,
    actionLog: [...moves.map((m) => `Floor Balance: ${m}`), ...state.actionLog].slice(0, 50),
  };
}

export function tickTournamentClock(state, deltaSec = 60) {
  const t = state.tournament;
  if (!t || t.paused || t.status !== 'running') return state;
  const step = Math.max(1, Math.floor(Number(deltaSec) || 1));
  let remaining = t.remaining_sec - step;
  let levelIdx = t.current_level_index;
  const logs = [];

  if (remaining <= 0) {
    if (levelIdx + 1 < t.levels.length) {
      levelIdx += 1;
      remaining = t.levels[levelIdx].duration_sec;
      const lvl = t.levels[levelIdx];
      logs.push(`TD Clock: Advanced to Level ${lvl.level} (${lvl.small_blind}/${lvl.big_blind})`);
    } else {
      remaining = 0;
    }
  }

  return {
    ...state,
    tournament: {
      ...t,
      current_level_index: levelIdx,
      remaining_sec: remaining,
    },
    actionLog: [...logs, ...state.actionLog].slice(0, 50),
  };
}

export function toggleTournamentPause(state) {
  const t = state.tournament;
  if (!t) return state;
  const nextPaused = !t.paused;
  return {
    ...state,
    tournament: { ...t, paused: nextPaused },
    actionLog: [`TD Clock: ${nextPaused ? 'Paused' : 'Resumed'} tournament clock`, ...state.actionLog].slice(0, 50),
  };
}

export function advanceTournamentLevel(state) {
  const t = state.tournament;
  if (!t || t.current_level_index + 1 >= t.levels.length) return state;
  const nextIdx = t.current_level_index + 1;
  const nextLvl = t.levels[nextIdx];
  return {
    ...state,
    tournament: {
      ...t,
      current_level_index: nextIdx,
      remaining_sec: nextLvl.duration_sec,
    },
    actionLog: [`TD Clock: Manual level-up to Level ${nextLvl.level} (${nextLvl.small_blind}/${nextLvl.big_blind})`, ...state.actionLog].slice(0, 50),
  };
}

export function eliminateTournamentPlayer(state, { playerId } = {}) {
  const t = state.tournament;
  if (!t) return state;
  const target = t.players.find((p) => p.id === playerId && p.status === 'active');
  if (!target) return state;

  const activeCountBefore = t.players.filter((p) => p.status === 'active').length;
  const finishPlace = activeCountBefore;
  const nextPlayers = t.players.map((p) => (
    p.id === playerId ? { ...p, status: 'eliminated', chips: 0, finish_place: finishPlace } : p
  ));
  const remainingActive = nextPlayers.filter((p) => p.status === 'active').length;
  return {
    ...state,
    tournament: {
      ...t,
      status: remainingActive <= 1 ? 'completed' : t.status,
      players: nextPlayers,
      eliminations: [
        { player_id: target.id, name: target.name, finish_place: finishPlace },
        ...t.eliminations,
      ],
    },
    actionLog: [`TD: Eliminated ${target.name} in #${finishPlace} place`, ...state.actionLog].slice(0, 50),
  };
}
