/**
 * Unified Live Floor Source Helper
 *
 * Bridges the active live-floor truth (`commander_tables` with status = 'in_use'
 * and `mode !== 'tournament'` + active `commander_table_sessions`) with any
 * legacy `commander_games` rows so public room snapshots, embeds, and social
 * feeds NEVER report 0 tables running when cash tables are active on the floor.
 */

const ACTIVE_SESSION_STATUSES = new Set(['active', 'paused', 'meal_break']);

export function mergeLiveTablesWithGames(tables = [], sessions = [], legacyGames = []) {
  const sessionCountsByTable = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || (s.status && !ACTIVE_SESSION_STATUSES.has(String(s.status).toLowerCase()))) continue;
    const tNum = s.table_number;
    if (tNum === undefined || tNum === null) continue;
    const key = String(tNum);
    sessionCountsByTable.set(key, (sessionCountsByTable.get(key) || 0) + 1);
  }

  // Seats filled from the waitlist desk (commander_seats) are counted on the
  // table's commander_games row (current_players), not as time-billing
  // sessions. A table must report whichever is larger, or a room that seats
  // from the desk publishes every seat as open on the public feeds.
  const gamePlayersByTable = new Map();
  for (const g of Array.isArray(legacyGames) ? legacyGames : []) {
    if (!g || g.table_id == null) continue;
    const n = Number(g.current_players) || 0;
    const key = String(g.table_id);
    gamePlayersByTable.set(key, Math.max(gamePlayersByTable.get(key) || 0, n));
  }

  const merged = [];
  const seenTableIds = new Set();

  for (const tbl of Array.isArray(tables) ? tables : []) {
    if (!tbl || tbl.status !== 'in_use') continue;
    const mode = String(tbl.mode || 'cash').toLowerCase();
    if (mode === 'tournament') continue;
    seenTableIds.add(String(tbl.id));
    const seatedCount = Math.max(
      sessionCountsByTable.get(String(tbl.table_number)) ?? 0,
      gamePlayersByTable.get(String(tbl.id)) ?? 0
    );
    const maxPlayers = Number(tbl.max_seats) || 9;
    merged.push({
      id: tbl.id,
      table_id: tbl.id,
      table_number: tbl.table_number,
      game_type: tbl.game_type || 'NLH',
      stakes: tbl.stakes || '',
      status: 'running',
      current_players: Math.min(maxPlayers, seatedCount),
      max_players: maxPlayers,
      is_must_move: Boolean(tbl.is_must_move),
    });
  }

  // Append any legacy commander_games rows not already represented by an in_use table
  for (const g of Array.isArray(legacyGames) ? legacyGames : []) {
    if (!g) continue;
    if (g.table_id && seenTableIds.has(String(g.table_id))) continue;
    merged.push(g);
  }

  return merged;
}

export default {
  mergeLiveTablesWithGames,
};
