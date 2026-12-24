/**
 * The room's own name for a game, everywhere a player looks.
 *
 * The desk shows a game by the name the room gave it in its game list
 * ("PLO 2/5/10"), not by its catalog code and blind pair ("PLO2510 2/5").
 * The TV waiting-list board, the public waiting list, the player's status
 * page and seat-call texts read the name from here, and here is only the
 * desk's rule (gameChoiceTitles). There is no second naming rule.
 */
import { gameChoiceTitles, gameLabelFromParts, parseGameLabel, waitlistGameKey } from './waitlistGameChoices';

const CATALOG_KEYS = ['short_code', 'name', 'stakes'];

/** The three catalog fields a name needs. Buy-ins, rake and notes never leave the staff API. */
export function publicGameCatalog(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row && row.is_active !== false && row.name && row.short_code)
    .map(row => Object.fromEntries(CATALOG_KEYS.map(key => [key, row[key] ?? ''])));
}

/**
 * The room's active game list. A failed read names games by their code, as
 * before; it never fails the board, page or text that asked.
 */
export async function readRoomGameCatalog(db, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return [];
  try {
    const { data, error } = await db.from('commander_game_types')
      .select('short_code, name, stakes, is_active')
      .eq('venue_id', venueId).eq('is_active', true).limit(200);
    if (error) throw error;
    return publicGameCatalog(data);
  } catch (error) {
    console.warn('[roomGameNames] Game List Read Failed:', error?.message || error);
    return [];
  }
}

// A table tablet reads its feed every few seconds; the room's game list changes a few times a year.
const CATALOG_TTL_MS = 60 * 1000;
const catalogCache = new Map();
export function clearRoomGameCatalogCache() { catalogCache.clear(); }

/** readRoomGameCatalog for a frequently polled feed: one read per room per minute. An empty or failed read is not kept. */
export async function cachedRoomGameCatalog(db, venueId, now = Date.now()) {
  const key = String(venueId ?? '');
  const hit = catalogCache.get(key);
  if (hit && now - hit.at < CATALOG_TTL_MS) return hit.rows;
  const rows = await readRoomGameCatalog(db, venueId);
  if (rows.length) {
    if (catalogCache.size > 500) catalogCache.clear();
    catalogCache.set(key, { at: now, rows });
  }
  return rows;
}

const rowType = row => String(row?.game_type || (row?.stakes ? 'NLH' : 'Open')).trim().toUpperCase();
const rowStakes = row => String(row?.stakes || '').trim();

/** One key per desk column: the same game under two spellings is one game. */
export function roomGameKey(row) {
  return waitlistGameKey(rowType(row), rowStakes(row));
}

/**
 * Titles for a set of games shown together, keyed by roomGameKey. Two catalog
 * games that share a name are told apart exactly as the desk tells them apart.
 */
export function roomGameTitles(rows, catalog) {
  const labels = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = roomGameKey(row);
    if (!labels.has(key)) labels.set(key, gameLabelFromParts(rowType(row), rowStakes(row)));
  }
  const titles = gameChoiceTitles([...labels.values()], Array.isArray(catalog) ? catalog : []);
  return new Map([...labels].map(([key, label]) => [key, titles.get(label) || label.replace('::', ' ')]));
}

/** The title of one game on its own (a text message, a status page). */
export function roomGameTitle(catalog, gameType, stakes) {
  const row = { game_type: gameType, stakes };
  return roomGameTitles([row], catalog).get(roomGameKey(row)) || '';
}

/** Each row with `game_title`, named together so shared names stay distinct. */
export function withRoomGameTitles(rows, catalog) {
  const list = Array.isArray(rows) ? rows : [];
  const titles = roomGameTitles(list, catalog);
  return list.map(row => ({ ...row, game_title: titles.get(roomGameKey(row)) || '' }));
}

/**
 * The waiting-list board's columns: one per game, from the configured board
 * list, the tables in play and everyone waiting. Keyed the way the desk keys
 * its columns, so "BIG_O $1/$3" and "BIG O 1/3" are one list, never two.
 * Returns [{ key, label, title, entries, tableNumbers }] in first-seen order;
 * `label` is the code and stakes (stable React and paging key), `title` is
 * what the board prints.
 */
export function boardGameColumns({ gameTypes = [], tables = [], waitlist = [], catalog = [] } = {}) {
  const columns = new Map();
  const column = (gameType, stakes) => {
    const row = { game_type: gameType, stakes };
    const key = roomGameKey(row);
    if (!columns.has(key)) {
      columns.set(key, { key, label: gameLabelFromParts(rowType(row), rowStakes(row)).replace('::', ' '), row, entries: [], tableNumbers: [] });
    }
    return columns.get(key);
  };
  for (const label of Array.isArray(gameTypes) ? gameTypes : []) {
    const parsed = parseGameLabel(label);
    if (parsed.gameType) column(parsed.gameType, parsed.stakes);
  }
  for (const table of Array.isArray(tables) ? tables : []) {
    if (!table || table.is_active === false || table.status === 'maintenance') continue;
    const games = Array.isArray(table.commander_games) ? table.commander_games : [];
    const active = games.find(game => game && game.status !== 'closed') || games[0];
    const gameType = String(table.game_type || active?.game_type || '').trim();
    if (!gameType) continue;
    const target = column(gameType, table.stakes || active?.stakes || '');
    if (table.table_number != null) target.tableNumbers.push(table.table_number);
  }
  for (const entry of Array.isArray(waitlist) ? waitlist : []) {
    if (!entry || !['waiting', 'called'].includes(entry.status)) continue;
    column(rowType(entry), rowStakes(entry)).entries.push(entry);
  }
  const list = [...columns.values()];
  const titles = roomGameTitles(list.map(item => item.row), catalog);
  return list.map(({ row, ...item }) => ({
    ...item,
    title: titles.get(item.key) || item.label,
    game_type: rowType(row),
    stakes: rowStakes(row),
    tableNumbers: [...new Set(item.tableNumbers)].sort((a, b) => a - b),
    entries: item.entries.sort((a, b) => {
      if (a.status === 'called' && b.status !== 'called') return -1;
      if (b.status === 'called' && a.status !== 'called') return 1;
      const posA = a.position ?? 9999;
      const posB = b.position ?? 9999;
      if (posA !== posB) return posA - posB;
      return new Date(a.created_at) - new Date(b.created_at);
    }),
  }));
}

/**
 * A plain waiting-list panel (the combined room display): { title: entries }.
 * One list per game, keyed and named the way the desk keys and names its
 * columns ("$1/$3" and "1/3" used to be two lists there).
 */
export function waitlistByRoomTitle(entries, catalog = []) {
  const byGame = {};
  const waitlist = (Array.isArray(entries) ? entries : []).filter(Boolean).map(entry => ({ ...entry, game_type: entry.game_type || 'NLH' }));
  for (const column of boardGameColumns({ waitlist, catalog })) {
    byGame[column.title] = [...(byGame[column.title] || []), ...column.entries];
  }
  return byGame;
}
