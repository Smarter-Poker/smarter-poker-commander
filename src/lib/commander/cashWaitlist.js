/** Cash waiting-list provenance. Stakes and display names never determine game kind. */
import { waitlistGameKey, parseGameLabel } from './waitlistGameChoices';

export function isTournamentTable(table) {
  return Boolean(table?.tournament_id) || table?.mode === 'tournament' || table?.table_purpose === 'tournament';
}
export function isCashTable(table) {
  return Boolean(table) && !isTournamentTable(table) && (!table.mode || table.mode === 'cash');
}
export function isCashGame(game, table = null) {
  return Boolean(game) && !game.tournament_id && (!game.table_id || Boolean(table)) && (!table || isCashTable(table));
}
const tableGames = table => Array.isArray(table?.commander_games) ? table.commander_games : [];
const labelKey = label => { const { gameType, stakes } = parseGameLabel(label); return waitlistGameKey(gameType, stakes); };

export function cashWaitlistProjection({ tables = [], games = [], waitlist = [], gameTypes = [], excludedGameKeys = [] } = {}) {
  const byTable = new Map(tables.map(t => [String(t.id), t]));
  const byNumber = new Map(tables.map(t => [String(t.table_number), t]));
  const allGames = [...games, ...tables.flatMap(t => tableGames(t).map(g => ({ ...g, table_id: g.table_id || t.id })))];
  const byGame = new Map(allGames.filter(g => g.id).map(g => [String(g.id), g]));
  const openGame = game => !['closed', 'ended', 'cancelled'].includes(game.status);
  const cashTable = table => isCashTable(table) && (!table.current_game_id || !byGame.has(String(table.current_game_id)) || isCashGame(byGame.get(String(table.current_game_id)), table));
  const blocked = new Set(excludedGameKeys), cash = new Set();
  for (const table of tables) {
    const target = isTournamentTable(table) ? blocked : cashTable(table) ? cash : null;
    if (target && table.game_type) target.add(waitlistGameKey(table.game_type, table.stakes));
    for (const game of tableGames(table)) {
      if (!isCashGame(game, table)) blocked.add(waitlistGameKey(game.game_type, game.stakes));
      else if (openGame(game)) cash.add(waitlistGameKey(game.game_type, game.stakes));
    }
  }
  for (const game of allGames) {
    if (!isCashGame(game, byTable.get(String(game.table_id)))) blocked.add(waitlistGameKey(game.game_type, game.stakes));
    else if (openGame(game)) cash.add(waitlistGameKey(game.game_type, game.stakes));
  }
  for (const key of cash) blocked.delete(key);
  return {
    tables: tables.filter(cashTable).map(table => ({ ...table, commander_games: tableGames(table).filter(game => isCashGame(game, table) && openGame(game)) })),
    waitlist: waitlist.filter(row => {
      if (row.tournament_id) return false;
      const game = row.game_id ? byGame.get(String(row.game_id)) : null;
      if (row.game_id && !game && !tables.some(table => String(table.current_game_id || '') === String(row.game_id) && isCashTable(table))) return false;
      if (game && !isCashGame(game, byTable.get(String(game.table_id)))) return false;
      const calledTable = row.called_table_number != null ? byNumber.get(String(row.called_table_number)) : null;
      if (calledTable && !isCashTable(calledTable)) return false;
      return !blocked.has(waitlistGameKey(row.game_type || (row.stakes ? 'NLH' : 'Open'), row.stakes));
    }),
    gameTypes: (Array.isArray(gameTypes) ? gameTypes : []).filter(label => !blocked.has(labelKey(label))),
    excludedGameKeys: [...blocked],
  };
}
