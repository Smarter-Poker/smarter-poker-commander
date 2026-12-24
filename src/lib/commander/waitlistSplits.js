/**
 * Split lists: live cash waitlist entries that are tied to a game in play but
 * carry another name, so the desk shows the table on one column and its
 * players on another. Pure; GET /api/commander/waitlist/split-lists reads the
 * rows and answers with this grouping.
 */
import { isCashGame } from './cashWaitlist';
import { gameLabelFromParts, waitlistGameKey } from './waitlistGameChoices';

const IN_PLAY = new Set(['waiting', 'running', 'breaking']);
const LIVE = new Set(['waiting', 'called']);

/**
 * waitlist: [{ id, game_id, game_type, stakes, status }]
 * games:    [{ id, table_id, game_type, stakes, status, created_at? }]
 * tables:   [{ id, table_number, mode, table_purpose, tournament_id }]
 * Returns [{ from: { game_type, stakes, label, waiting }, into: { game_type, stakes, label, game_id, table_numbers } }],
 * the largest split first.
 */
export function splitLists({ waitlist = [], games = [], tables = [] } = {}) {
  const byTable = new Map((tables || []).map(table => [String(table.id), table]));
  const inPlay = (games || []).filter(game => game && IN_PLAY.has(game.status)
    && isCashGame(game, game.table_id ? byTable.get(String(game.table_id)) : null));
  const byId = new Map(inPlay.map(game => [String(game.id), game]));
  const groups = new Map();
  for (const entry of waitlist || []) {
    if (!entry || !LIVE.has(entry.status) || !entry.game_id) continue;
    const game = byId.get(String(entry.game_id));
    if (!game) continue;
    const fromKey = waitlistGameKey(entry.game_type, entry.stakes);
    const intoKey = waitlistGameKey(game.game_type, game.stakes);
    if (fromKey === intoKey) continue;
    const key = fromKey + '>' + intoKey;
    if (!groups.has(key)) {
      groups.set(key, {
        from: { game_type: entry.game_type, stakes: entry.stakes || '', label: gameLabelFromParts(entry.game_type, entry.stakes), waiting: 0 },
        into: { game_type: game.game_type, stakes: game.stakes || '', label: gameLabelFromParts(game.game_type, game.stakes), game_id: game.id, table_numbers: [] },
        intoKey,
      });
    }
    groups.get(key).from.waiting += 1;
  }
  const splits = [];
  for (const group of groups.values()) {
    const sameGame = inPlay.filter(game => waitlistGameKey(game.game_type, game.stakes) === group.intoKey);
    const numbers = sameGame.map(game => byTable.get(String(game.table_id))?.table_number)
      .filter(number => Number.isFinite(Number(number))).map(Number);
    group.into.table_numbers = [...new Set(numbers)].sort((a, b) => a - b);
    splits.push({ from: group.from, into: group.into });
  }
  return splits.sort((a, b) => b.from.waiting - a.from.waiting || a.from.label.localeCompare(b.from.label));
}
