/**
 * Rehearsal Mode (2026-12-13, Tournament Clock Builder): a whole sample
 * tournament the Tournament Clocks page can play against any preset at 1x,
 * 10x or 60x, entirely in the browser. Deterministic: the same simulated
 * second always gives the same moment. Clearly sample data, never a real
 * event, and nothing here reads or writes the database or plays a sound.
 *
 * The sample event: 120 entries at most, 14 levels of 20 minutes, a 15 minute
 * break after Level 4 and a 15 minute color up break after Level 8, late
 * registration through Level 6, 15 places paid, final table at 9 players.
 */
import { clockSampleFacts, buildClockFacts } from './clockLayout';

const MIN = 60;
const LEVEL = 20 * MIN;
const BREAK = 15 * MIN;
const ROWS = [
  [100, 200], [200, 300], [200, 400], [300, 600], 'break',
  [400, 800], [500, 1000], [600, 1200], [800, 1600], 'color_up',
  [1000, 2000], [1500, 3000], [2000, 4000], [3000, 6000], [4000, 8000], [5000, 10000],
];
export const REHEARSAL_STRUCTURE = Object.freeze(ROWS.map(row => (typeof row === 'string'
  ? Object.freeze({ is_break: true, duration: BREAK / MIN, label: row === 'color_up' ? 'Color Up Break' : 'Break', ...(row === 'color_up' ? { color_up: 100 } : {}) })
  : Object.freeze({ small_blind: row[0], big_blind: row[1], ante: row[1], duration: LEVEL / MIN }))));

const ROW_START = [];
{ let at = 0; for (const row of REHEARSAL_STRUCTURE) { ROW_START.push(at); at += row.duration * MIN; } }
export const REHEARSAL_TOTAL_SECONDS = ROW_START[ROW_START.length - 1] + REHEARSAL_STRUCTURE[REHEARSAL_STRUCTURE.length - 1].duration * MIN;

export const REHEARSAL_SPEEDS = Object.freeze([1, 10, 60]);
export const REHEARSAL_LATE_REG_LEVELS = 6;
export const REHEARSAL_PLACES_PAID = 15;
export const REHEARSAL_STARTING_STACK = 20000;
const BUY_IN = 200, FEE = 40, GUARANTEE = 20000, MAX_ENTRIES = 120, OPENING_ENTRIES = 60;
const LATE_REG_CLOSE = ROW_START[7];

// Players remaining after late registration closes, minute by minute (piecewise linear).
const FIELD = [[LATE_REG_CLOSE, 96], [200 * MIN, 17], [205 * MIN, 16], [212 * MIN, 15], [245 * MIN, 9], [REHEARSAL_TOTAL_SECONDS, 2]];

/** Moments the room can jump to. `at` is simulated seconds from the start. */
export const REHEARSAL_MOMENTS = Object.freeze([
  Object.freeze({ id: 'start', label: 'Start', at: 0 }),
  Object.freeze({ id: 'break', label: 'First Break', at: ROW_START[4] }),
  Object.freeze({ id: 'late_reg_closes', label: 'Late Registration Closes', at: LATE_REG_CLOSE - 30 }),
  Object.freeze({ id: 'color_up', label: 'Color Up', at: ROW_START[8] + 10 * MIN }),
  Object.freeze({ id: 'bubble', label: 'Bubble', at: 205 * MIN }),
  Object.freeze({ id: 'in_money', label: 'In The Money', at: 212 * MIN }),
  Object.freeze({ id: 'final_table', label: 'Final Table', at: 245 * MIN }),
]);

// Payout share by place for 15 paid, adding to 100.
const SHARES = [26, 17, 12, 9, 7, 5.6, 4.6, 3.8, 3.2, 2.6, 2.2, 2, 1.8, 1.7, 1.5];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function rowAt(t) {
  let index = 0;
  while (index + 1 < ROW_START.length && ROW_START[index + 1] <= t) index++;
  return index;
}

function entriesAt(t) {
  if (t >= LATE_REG_CLOSE) return MAX_ENTRIES;
  return Math.floor(OPENING_ENTRIES + (MAX_ENTRIES - OPENING_ENTRIES) * (t / LATE_REG_CLOSE));
}

function remainingAt(t) {
  if (t < LATE_REG_CLOSE) {
    // Busts begin in Level 2 and reach 24 by the close of late registration.
    const busted = t < LEVEL ? 0 : Math.floor(24 * (t - LEVEL) / (LATE_REG_CLOSE - LEVEL));
    return entriesAt(t) - busted;
  }
  for (let i = 1; i < FIELD.length; i++) {
    const [t1, p1] = FIELD[i], [t0, p0] = FIELD[i - 1];
    if (t <= t1) return Math.round(p0 + (p1 - p0) * ((t - t0) / (t1 - t0)));
  }
  return 2;
}

/**
 * The sample tournament at `elapsed` simulated seconds.
 * Pure: same input, same output.
 */
export function simulateRehearsal(elapsed) {
  const t = clamp(Math.floor(Number(elapsed) || 0), 0, REHEARSAL_TOTAL_SECONDS);
  const index = rowAt(t);
  const row = REHEARSAL_STRUCTURE[index];
  const levelSeconds = row.duration * MIN;
  const remainingSeconds = Math.max(0, ROW_START[index] + levelSeconds - t);
  const levelNumber = REHEARSAL_STRUCTURE.slice(0, index + 1).filter(r => !r.is_break).length;
  const entries = entriesAt(t);
  const players = clamp(remainingAt(t), 2, entries);
  const reEntries = Math.floor(entries * 0.1);
  const addOns = t >= ROW_START[4] ? 40 : 0;
  const prizePool = Math.max(GUARANTEE, (entries + reEntries) * BUY_IN);
  const payouts = SHARES.map((share, i) => ({ place: i + 1, amount: Math.round(prizePool * share / 100) }));
  const totalChips = (entries + reEntries + addOns) * REHEARSAL_STARTING_STACK;
  const lateRegOpen = levelNumber <= REHEARSAL_LATE_REG_LEVELS && t < LATE_REG_CLOSE;
  const bubble = players === REHEARSAL_PLACES_PAID + 1;
  return {
    elapsed: t, finished: t >= REHEARSAL_TOTAL_SECONDS,
    levelIndex: index, levelNumber, onBreak: Boolean(row.is_break), row,
    nextRow: REHEARSAL_STRUCTURE[index + 1] || null,
    remainingSeconds, levelSeconds,
    entries, players, eliminated: entries - players, reEntries, addOns,
    prizePool, payouts, placesPaid: REHEARSAL_PLACES_PAID,
    totalChips, averageStack: Math.round(totalChips / players),
    lateRegOpen, inMoney: players <= REHEARSAL_PLACES_PAID,
    handForHand: bubble, finalTable: players <= 9,
    tablesRemaining: Math.ceil(players / 9),
  };
}

const chips = v => Number(v || 0).toLocaleString('en-US');
const blindsOf = row => `${chips(row.small_blind)} / ${chips(row.big_blind)}`;
const clockText = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Sample chip leaders, clearly named as sample players. */
function sampleLeaders(state) {
  const count = Math.min(10, state.players);
  return Array.from({ length: count }, (_, i) => ({
    name: `Sample Player ${String.fromCharCode(65 + i)}`,
    chips: Math.round(state.averageStack * (2.6 - i * 0.17)),
  }));
}

/**
 * Everything TournamentClockBoard needs to draw the sample tournament at this
 * moment, through the same facts builder and Show When rules a live clock uses.
 * `nowMs` only labels the Current Time tile.
 */
export function rehearsalBoardProps(state, displayOptions = {}, nowMs = 0) {
  const row = state.row, next = state.nextRow;
  const tournament = {
    name: 'Sample Tournament', status: state.finalTable ? 'final_table' : 'running',
    starting_chips: REHEARSAL_STARTING_STACK, late_registration_levels: REHEARSAL_LATE_REG_LEVELS,
    buyin_amount: BUY_IN, buyin_fee: FEE, guaranteed_pool: GUARANTEE, bounty_amount: 0,
    allows_rebuys: false, allows_addon: true, actual_start: new Date(nowMs - state.elapsed * 1000).toISOString(),
  };
  const remainingPaid = state.payouts.filter(p => p.place <= state.players);
  const lateReport = { open: state.lateRegOpen, counting: true, at_ms: nowMs,
    seconds_left: state.lateRegOpen ? Math.max(0, (LATE_REG_CLOSE - state.elapsed)) : null };
  const built = buildClockFacts({
    tournament,
    stats: { players_eliminated: state.eliminated, total_addons: state.addOns, tables_active: state.tablesRemaining, overlay_amount: Math.max(0, GUARANTEE - state.prizePool) },
    blindStructure: REHEARSAL_STRUCTURE, levelIndex: state.levelIndex, levelNumber: state.levelNumber,
    levelSeconds: state.remainingSeconds, nowMs, payouts: state.payouts, playersRemaining: state.players,
    bigBlind: row.big_blind || null, gameType: 'No Limit Hold’em', started: true, lateRegistration: lateReport,
    alerts: { on_break: state.onBreak, final_table: state.finalTable, hand_for_hand: state.handForHand },
    extras: {
      reentries: state.reEntries,
      last_eliminated: state.eliminated > 0 ? { name: `Sample Player ${state.eliminated}` } : null,
      seating: { tables: state.tablesRemaining, seated: state.players, open_seats: state.tablesRemaining * 9 - state.players },
    },
  });
  // Room records (sponsors, announcements, league, mystery bounties, next event, image) keep their samples.
  const facts = { ...clockSampleFacts('level'), ...built, sampleMode: true, level: state.levelNumber,
    blindsText: row.is_break ? undefined : blindsOf(row), registrationOpen: state.lateRegOpen, playersRemaining: state.players };
  const nextBreakRow = REHEARSAL_STRUCTURE.findIndex((r, i) => i > state.levelIndex && r.is_break);
  const nextBreakSeconds = nextBreakRow > 0 ? ROW_START[nextBreakRow] - state.elapsed : null;
  const status = state.onBreak ? (row.color_up ? 'COLOR UP BREAK' : 'BREAK')
    : state.handForHand ? 'HAND FOR HAND' : state.finalTable ? 'FINAL TABLE' : null;
  return {
    facts,
    board: {
      countdown: clockText(state.remainingSeconds), level: state.levelNumber, status,
      registration: state.lateRegOpen ? 'Late Reg Open' : 'Late Reg Closed',
      totalEntries: state.entries + state.reEntries, playersRemaining: state.players,
      averageStack: chips(state.averageStack), totalChips: chips(state.totalChips),
      blinds: row.is_break ? row.label : blindsOf(row), ante: row.is_break ? '' : `BBA ${chips(row.ante)}`,
      nextRoundTitle: next?.is_break ? 'Next Round' : 'Next Level',
      nextRound: displayOptions.show_next_round === false || !next ? null
        : next.is_break ? `Break (${next.duration} Min)` : `${blindsOf(next)} · BBA ${chips(next.ante)}`,
      progress: 100 * (1 - state.remainingSeconds / state.levelSeconds),
      prizePool: state.prizePool, showPrizePool: displayOptions.show_prize_pool !== false, showPayouts: displayOptions.show_payouts !== false,
      payouts: remainingPaid.length ? remainingPaid : state.payouts,
      nextBreak: nextBreakSeconds ? clockText(nextBreakSeconds) : '--:--',
      colorUp: row.color_up ? 'Color Up 100s' : undefined,
      leaders: sampleLeaders(state),
      layout: displayOptions.layout,
    },
  };
}

/** Advance simulated time by real milliseconds at a speed; stops at the end. */
export function advanceRehearsal(elapsed, realMs, speed) {
  const s = REHEARSAL_SPEEDS.includes(Number(speed)) ? Number(speed) : 1;
  return clamp((Number(elapsed) || 0) + (Math.max(0, Number(realMs) || 0) / 1000) * s, 0, REHEARSAL_TOTAL_SECONDS);
}
