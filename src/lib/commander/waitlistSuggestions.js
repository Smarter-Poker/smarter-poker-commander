/**
 * Waitlist-driven floor suggestions (read-only; staff confirm every action).
 *
 * When one game and stakes has OPEN_TABLE_WAITLIST_MIN or more players
 * waiting, Tables and Open Cash Game suggest "Open Another 1/2 NLH Table:
 * 9 Waiting". The threshold is the Demand Advisor's Launch New Table point
 * (tableDemandEngine DEFAULT_DEMAND_THRESHOLDS.newTableWaitlistMin), so both
 * screens agree.
 * Table-change requests ([TC:...]) are seated players, not new demand.
 */
import { DEFAULT_DEMAND_THRESHOLDS } from './tableDemandEngine';

// One threshold for the whole room: the Demand Advisor's own Launch New Table
// point, so the banner and the advisor never disagree about when to open a table.
export const OPEN_TABLE_WAITLIST_MIN = DEFAULT_DEMAND_THRESHOLDS.newTableWaitlistMin;

const ACTIVE_GAME = new Set(['waiting', 'running', 'active']);

export function isTableChangeEntry(entry) {
  return /\[TC:/i.test(String(entry?.notes || ''));
}

export function demandKey(gameType, stakes) {
  return `${String(gameType || '').trim().toLowerCase()}|${String(stakes || '').replace(/[$\s]/g, '').toLowerCase()}`;
}

export function openTableLabel({ game_type: gameType, stakes, waiting, running }) {
  const game = String(gameType || '').trim().toUpperCase() || 'Cash';
  const level = String(stakes || '').replace(/[$\s]/g, '');
  return `Open ${running > 0 ? 'Another' : 'A'} ${level ? `${level} ` : ''}${game} Table: ${waiting} Waiting`;
}

/** One suggestion per game and stakes whose waiting list reached the threshold, longest list first. */
export function openTableSuggestions({ waitlist = [], games = [], threshold = OPEN_TABLE_WAITLIST_MIN } = {}) {
  const min = Number(threshold) > 0 ? Number(threshold) : OPEN_TABLE_WAITLIST_MIN;
  const rows = new Map();
  for (const entry of Array.isArray(waitlist) ? waitlist : []) {
    if (!entry || entry.status !== 'waiting' || isTableChangeEntry(entry) || !entry.game_type) continue;
    const key = demandKey(entry.game_type, entry.stakes);
    if (!rows.has(key)) rows.set(key, { key, game_type: entry.game_type, stakes: entry.stakes || '', waiting: 0, running: 0 });
    rows.get(key).waiting += 1;
  }
  for (const game of Array.isArray(games) ? games : []) {
    const row = rows.get(demandKey(game?.game_type, game?.stakes));
    if (row && ACTIVE_GAME.has(String(game.status || '').toLowerCase())) row.running += 1;
  }
  return [...rows.values()]
    .filter(row => row.waiting >= min)
    .sort((a, b) => b.waiting - a.waiting || a.key.localeCompare(b.key))
    .map(row => ({ ...row, label: openTableLabel(row) }));
}
