/**
 * Player-Driven Interest List ("Request a Game" Crowd-Trigger) Evaluator
 *
 * Pure isomorphic helper grouping active waiting/interest waitlist entries by
 * `(game_type, stakes)` and flagging `ready_to_launch: count >= threshold`.
 */

export const DEFAULT_INTEREST_THRESHOLD = 5;

export function normalizeGameType(gameType) {
  return String(gameType || 'NLH').trim().toUpperCase() || 'NLH';
}

export function normalizeStakes(stakes) {
  const cleaned = String(stakes || '').replace(/\s+/g, '').trim();
  if (!cleaned) return '$1/$3';
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return parts.map((p) => (p.startsWith('$') ? p : `$${p}`)).join('/');
  }
  return cleaned.startsWith('$') ? cleaned : `$${cleaned}`;
}

function stakesMatchKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Evaluates active interest/waitlist rows and produces launch-ready crowd-trigger groups.
 *
 * @param {Array<object>} waitlistRows
 * @param {object} [options]
 * @param {Array<object>} [options.activeGames]
 * @param {number} [options.threshold=5]
 */
export function evaluateInterestTriggers(
  waitlistRows = [],
  { activeGames = [], threshold = DEFAULT_INTEREST_THRESHOLD } = {}
) {
  const list = Array.isArray(waitlistRows) ? waitlistRows : [];
  const games = Array.isArray(activeGames) ? activeGames : [];
  const minPlayers = Math.max(2, Math.min(10, Math.floor(Number(threshold) || DEFAULT_INTEREST_THRESHOLD)));

  // Count running tables per (game_type, stakes)
  const runningByKey = new Map();
  for (const g of games) {
    const status = String(g?.status || '').toLowerCase();
    if (!['running', 'active', 'waiting'].includes(status)) continue;
    const key = `${normalizeGameType(g.game_type)}::${stakesMatchKey(g.stakes)}`;
    runningByKey.set(key, (runningByKey.get(key) || 0) + 1);
  }

  const groupsMap = new Map();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const st = String(row.status || '').toLowerCase();
    if (st !== 'waiting' && st !== 'called') continue;

    const gameType = normalizeGameType(row.game_type);
    const stakes = normalizeStakes(row.stakes);
    const key = `${gameType}::${stakesMatchKey(stakes)}`;

    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        key,
        game_type: gameType,
        stakes,
        label: `${stakes} ${gameType}`,
        count: 0,
        checked_in_count: 0,
        running_tables: runningByKey.get(key) || 0,
        threshold: minPlayers,
        players_needed: minPlayers,
        ready_to_launch: false,
        entry_ids: [],
        earliest_created_at: row.created_at || null,
      });
    }

    const grp = groupsMap.get(key);
    grp.count += 1;
    const method = String(row.signup_method || '').toLowerCase();
    if (row.checked_in_at || method === 'walk_in' || method === 'checked_in' || method === 'kiosk') {
      grp.checked_in_count += 1;
    }
    if (row.id) grp.entry_ids.push(row.id);
    if (row.created_at && (!grp.earliest_created_at || row.created_at < grp.earliest_created_at)) {
      grp.earliest_created_at = row.created_at;
    }
  }

  const groups = Array.from(groupsMap.values()).map((g) => ({
    ...g,
    players_needed: Math.max(0, minPlayers - g.count),
    ready_to_launch: g.count >= minPlayers,
  }));

  groups.sort((a, b) => {
    if (a.ready_to_launch !== b.ready_to_launch) return a.ready_to_launch ? -1 : 1;
    if (b.count !== a.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });

  return groups;
}

export default {
  DEFAULT_INTEREST_THRESHOLD,
  normalizeGameType,
  normalizeStakes,
  evaluateInterestTriggers,
};
