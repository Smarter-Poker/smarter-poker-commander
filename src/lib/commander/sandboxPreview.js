/**
 * Zero-Leak "60-Second Guided Sandbox" Pure In-Memory Floor Simulator
 *
 * STRICT INVARIANT:
 *  - ZERO `fetch` calls, ZERO Supabase imports, ZERO network I/O
 *  - ZERO writes to production DB, Social Feeds, or Poker Near Me
 *  - Pure immutable state transitions for interactive operator demos & training
 */

export const SANDBOX_TOUR_STEPS = Object.freeze([
  {
    id: 'open_table',
    step: 1,
    title: 'Open A Live Cash Table',
    description: 'Launch A New Poker Table Into The Simulated Room Floor Instantly.',
  },
  {
    id: 'call_waitlist',
    step: 2,
    title: 'Call Waitlist Players',
    description: 'Add Or Call Waiting Players With Zero Live SMS Or Push Alerts Sent.',
  },
  {
    id: 'post_high_hand',
    step: 3,
    title: 'Post A Qualifying High Hand',
    description: 'Update The Simulated High Hand Leaderboard And Prize Banner.',
  },
  {
    id: 'preview_tv',
    step: 4,
    title: 'Preview The Wall-TV Board',
    description: 'Inspect The Live Wall-TV Display Feed Generated From Your Simulated Floor.',
  },
]);

export function createSandboxState(venueName = 'Demo Poker Room') {
  return {
    sandbox: true,
    zero_leak: true,
    venueName: String(venueName || 'Demo Poker Room'),
    tables: [
      { id: 'sb-t1', table_number: 1, game_type: 'NLH', stakes: '$1/$3', seated: 8, max_seats: 9, status: 'in_use' },
      { id: 'sb-t2', table_number: 2, game_type: 'NLH', stakes: '$2/$5', seated: 9, max_seats: 9, status: 'in_use' },
      { id: 'sb-t3', table_number: 3, game_type: 'PLO', stakes: '$1/$2', seated: 6, max_seats: 9, status: 'in_use' },
    ],
    waitlist: [
      { id: 'sb-w1', player_name: 'Alex R.', game_type: 'NLH', stakes: '$1/$3', status: 'waiting', signup_method: 'web', checked_in_at: '2026-12-01T18:00:00.000Z' },
      { id: 'sb-w2', player_name: 'Jordan M.', game_type: 'NLH', stakes: '$1/$3', status: 'waiting', signup_method: 'walk_in' },
      { id: 'sb-w3', player_name: 'Casey T.', game_type: 'NLH', stakes: '$2/$5', status: 'waiting', signup_method: 'web' },
      { id: 'sb-w4', player_name: 'Morgan K.', game_type: 'PLO', stakes: '$1/$2', status: 'waiting', signup_method: 'web', checked_in_at: '2026-12-01T18:00:00.000Z' },
    ],
    highHand: {
      player_name: 'Taylor S.',
      hand_rank: 'Aces Full Of Kings',
      prize_amount: 500,
      table_number: 2,
      posted_at: 'Live Demo',
    },
    completedSteps: [],
    actionLog: ['Sandbox Floor Initialized (100% Local In-Memory Mode)'],
  };
}

function markStep(completedSteps, stepId) {
  return completedSteps.includes(stepId) ? completedSteps : [...completedSteps, stepId];
}

export function sandboxOpenTable(state, { gameType = 'NLH', stakes = '$1/$3', tableNumber = null, maxSeats = 9 } = {}) {
  const nextNum =
    Number.isInteger(Number(tableNumber)) && Number(tableNumber) > 0
      ? Number(tableNumber)
      : state.tables.reduce((max, t) => Math.max(max, Number(t.table_number) || 0), 0) + 1;

  const newTable = {
    id: `sb-t${nextNum}`,
    table_number: nextNum,
    game_type: String(gameType || 'NLH').toUpperCase(),
    stakes: String(stakes || '$1/$3'),
    seated: 0,
    max_seats: Math.max(2, Math.min(10, Number(maxSeats) || 9)),
    status: 'in_use',
  };

  return {
    ...state,
    tables: [...state.tables, newTable],
    completedSteps: markStep(state.completedSteps, 'open_table'),
    actionLog: [`Opened Table ${nextNum} (${newTable.stakes} ${newTable.game_type})`, ...state.actionLog].slice(0, 12),
  };
}

export function sandboxAddWaitlist(state, { playerName = 'Guest P.', gameType = 'NLH', stakes = '$1/$3' } = {}) {
  const nextId = `sb-w${state.waitlist.length + 1}`;
  const entry = {
    id: nextId,
    player_name: String(playerName || 'Guest P.').trim() || 'Guest P.',
    game_type: String(gameType || 'NLH').toUpperCase(),
    stakes: String(stakes || '$1/$3'),
    status: 'waiting',
    signup_method: 'walk_in',
  };
  return {
    ...state,
    waitlist: [...state.waitlist, entry],
    actionLog: [`Added ${entry.player_name} To ${entry.stakes} ${entry.game_type} Waitlist`, ...state.actionLog].slice(0, 12),
  };
}

export function sandboxCallNextPlayer(state, entryId = null) {
  const target = entryId
    ? state.waitlist.find((w) => w.id === entryId)
    : state.waitlist.find((w) => w.status === 'waiting');

  if (!target) {
    return {
      ...state,
      completedSteps: markStep(state.completedSteps, 'call_waitlist'),
      actionLog: ['No Waiting Players Left To Call In Sandbox', ...state.actionLog].slice(0, 12),
    };
  }

  const nextStatus = target.status === 'waiting' ? 'called' : 'seated';
  const nextWaitlist = state.waitlist.map((w) =>
    w.id === target.id ? { ...w, status: nextStatus } : w
  );

  return {
    ...state,
    waitlist: nextWaitlist,
    completedSteps: markStep(state.completedSteps, 'call_waitlist'),
    actionLog: [
      nextStatus === 'called'
        ? `Called ${target.player_name} For ${target.stakes} ${target.game_type}`
        : `Seated ${target.player_name} In ${target.stakes} ${target.game_type}`,
      ...state.actionLog,
    ].slice(0, 12),
  };
}

export function sandboxPostHighHand(
  state,
  { playerName = 'Chris V.', handRank = 'Quad Queens', prizeAmount = 750, tableNumber = 1 } = {}
) {
  const updatedHighHand = {
    player_name: String(playerName || 'Chris V.').trim() || 'Chris V.',
    hand_rank: String(handRank || 'Quad Queens').trim() || 'Quad Queens',
    prize_amount: Math.max(50, Number(prizeAmount) || 500),
    table_number: Math.max(1, Number(tableNumber) || 1),
    posted_at: 'Just Now (Sandbox)',
  };

  return {
    ...state,
    highHand: updatedHighHand,
    completedSteps: markStep(state.completedSteps, 'post_high_hand'),
    actionLog: [
      `Posted High Hand: ${updatedHighHand.hand_rank} ($${updatedHighHand.prize_amount}) At Table ${updatedHighHand.table_number}`,
      ...state.actionLog,
    ].slice(0, 12),
  };
}

export function sandboxBuildTvBoard(state) {
  const gamesMap = new Map();
  for (const t of state.tables) {
    if (t.status !== 'in_use') continue;
    const key = `${t.stakes} ${t.game_type}`;
    if (!gamesMap.has(key)) {
      gamesMap.set(key, { label: key, tables: 0, openSeats: 0, waiting: 0, called: 0 });
    }
    const row = gamesMap.get(key);
    row.tables += 1;
    row.openSeats += Math.max(0, (t.max_seats || 9) - (t.seated || 0));
  }

  for (const w of state.waitlist) {
    if (w.status !== 'waiting' && w.status !== 'called') continue;
    const key = `${w.stakes} ${w.game_type}`;
    if (!gamesMap.has(key)) {
      gamesMap.set(key, { label: key, tables: 0, openSeats: 0, waiting: 0, called: 0 });
    }
    const row = gamesMap.get(key);
    if (w.status === 'waiting') row.waiting += 1;
    else row.called += 1;
  }

  return {
    venueName: state.venueName,
    sandbox: true,
    totalOpenTables: state.tables.filter((t) => t.status === 'in_use').length,
    totalWaiting: state.waitlist.filter((w) => w.status === 'waiting' || w.status === 'called').length,
    games: Array.from(gamesMap.values()),
    highHand: state.highHand,
  };
}

export default {
  SANDBOX_TOUR_STEPS,
  createSandboxState,
  sandboxOpenTable,
  sandboxAddWaitlist,
  sandboxCallNextPlayer,
  sandboxPostHighHand,
  sandboxBuildTvBoard,
};
