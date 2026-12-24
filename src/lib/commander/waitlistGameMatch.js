/**
 * Is this the same game under another spelling?
 *
 * A desk column is keyed by game type plus stakes exactly as written, so
 * "PL 2/5/10" and the running "PLO2510 2/5" are two columns although they are
 * one game (2026-12-22, Club JAQK T4). Add Game takes free typing, which is
 * where the second spelling comes from. These helpers recognise the likely
 * match before it reaches the board, and name the pairs already on it.
 *
 * Pure. Two games are alike when their families agree (NL and NLH are one
 * family, PL and PLO are one family; PLO5 is five card and stays its own) and
 * their stakes agree: equal, or one is the opening blinds of the other
 * (2/5 and 2/5/10) while the shorter one is not already known in full from
 * the room's game list. NLH 1/2 and NLH 2/5 never match, nor do PLO 1/2 and
 * NLH 1/2. An entry that is the very same key as a column or a catalog game
 * is not "another spelling" and is never reported.
 */
import { parseGameLabel, waitlistGameKey } from './waitlistGameChoices';

const FAMILY_ALIASES = {
  NLH: ['NL', 'NLH', 'NLHE', 'HOLDEM', 'NLHOLDEM', 'NOLIMIT', 'NOLIMITHOLDEM', 'TEXASHOLDEM', 'NLTEXASHOLDEM', 'NOLIMITTEXASHOLDEM'],
  PLO: ['PL', 'PLO', 'PLO4', 'OMAHA', 'PLOMAHA', 'POTLIMIT', 'POTLIMITOMAHA', '4CARDPLO', 'FOURCARDPLO'],
  PLO5: ['PLO5', '5PLO', 'PLO5CARD', '5CARDPLO', 'FIVECARDPLO', '5CARDOMAHA', 'FIVECARDOMAHA', '5CARDPOTLIMITOMAHA'],
  PLO8: ['PLO8', 'O8', 'OMAHA8', 'OMAHAHILO', 'PLOHILO', 'OMAHAHIGHLOW'],
  LHE: ['LHE', 'FLH', 'LIMIT', 'LIMITHOLDEM', 'FIXEDLIMITHOLDEM'],
};
const FAMILY = new Map(Object.entries(FAMILY_ALIASES).flatMap(([family, names]) => names.map(name => [name, family])));

const squash = value => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** One name for every spelling of a game (NL, NLHE and NL Hold'em are NLH). */
export const gameFamily = value => { const name = squash(value); return name ? FAMILY.get(name) || name : ''; };
const titleOf = value => String(value || '').replace('::', ' ').trim();

/** "$2 / $5 / 10" -> ['2', '5', '10']; a piece that is not a number is kept as written. */
export function stakesParts(stakes) {
  return String(stakes || '').replace(/[$,\s]/g, '').toLowerCase().split('/').filter(Boolean)
    .map(part => (/^\d*\.?\d+$/.test(part) ? String(Number(part)) : part));
}

/**
 * A catalog code often carries its blinds ("PLO2510", "NLH12"). When the
 * digits start with the stakes they belong to the stakes, not the family, and
 * the whole run is the game's full blind structure ("2510" for stakes 2/5).
 * "PLO5" and "PLO8" keep their digit: it is the game, not a blind.
 */
function splitCode(gameType, parts) {
  const code = squash(gameType);
  const match = code.match(/^(.*?[A-Z])(\d+)$/);
  const joined = parts.join('');
  if (!match || parts.length < 2 || !/^\d+$/.test(joined)) return { name: code, signature: null };
  const [, letters, digits] = match;
  for (const keep of [0, 1]) {
    if (digits.length > keep && digits.slice(keep).startsWith(joined)) {
      return { name: letters + digits.slice(0, keep), signature: digits.slice(keep) };
    }
  }
  return { name: code, signature: null };
}

const activeCatalog = venueGameTypes => (Array.isArray(venueGameTypes) ? venueGameTypes : [])
  .filter(game => game && game.is_active !== false && (game.short_code || game.game_type || game.name));
const catalogCode = game => game.short_code || game.game_type || game.name;
const catalogKey = game => waitlistGameKey(catalogCode(game), game.stakes);

/** The room's own name for a catalog game, with its stakes when the name does not carry them. */
export function catalogTitle(game) {
  const name = String(game?.name || catalogCode(game || {}) || '').trim();
  return parseGameLabel(name).stakes || !game?.stakes ? name : name + ' ' + String(game.stakes).trim();
}

/** What is known about one game: its families, its stakes as written and, when known, in full. */
function identity(gameType, stakes, catalog) {
  const parts = stakesParts(stakes);
  const code = splitCode(gameType, parts);
  const families = new Set([gameFamily(code.name)].filter(Boolean));
  let full = null;
  const listed = catalog.find(game => catalogKey(game) === waitlistGameKey(gameType, stakes));
  if (listed?.name) {
    const named = parseGameLabel(listed.name);
    if (gameFamily(named.gameType)) families.add(gameFamily(named.gameType));
    const namedParts = stakesParts(named.stakes);
    if (namedParts.length) full = namedParts;
  }
  const signature = !full && code.signature && code.signature.length > parts.join('').length ? code.signature : null;
  return { families, parts, full, signature, listed: Boolean(listed) };
}

const startsWithParts = (long, short) => short.every((part, index) => long[index] === part);

/** 0 no, 1 one opens the other, 2 the same blinds. */
function stakesAlike(a, b) {
  const known = side => Boolean(side.full || side.signature);
  const shape = side => (side.full ? { parts: side.full } : side.signature ? { digits: side.signature } : { parts: side.parts });
  const x = shape(a);
  const y = shape(b);
  const digits = side => side.digits ?? side.parts.join('');
  if (!digits(x) || !digits(y)) return 0;
  if (x.parts && y.parts) {
    if (x.parts.length === y.parts.length) return startsWithParts(x.parts, y.parts) ? 2 : 0;
    const [short, long, shortSide] = x.parts.length < y.parts.length ? [x.parts, y.parts, a] : [y.parts, x.parts, b];
    return short.length >= 2 && !known(shortSide) && startsWithParts(long, short) ? 1 : 0;
  }
  // One side is known only by the digits of its code ("2510"): compare the digit runs.
  if (digits(x) === digits(y)) return 2;
  const [short, long, shortSide] = digits(x).length < digits(y).length ? [digits(x), digits(y), a] : [digits(y), digits(x), b];
  return short.length >= 2 && !known(shortSide) && long.startsWith(short) ? 1 : 0;
}

function alike(a, b) {
  if (![...a.families].some(name => b.families.has(name))) return 0;
  return stakesAlike(a, b);
}

const tablesOf = column => (Array.isArray(column?.tables) ? column.tables : []);
const tablePhrase = tables => (tables.length ? 'At ' + tables.map(number => 'T' + number).join(' And ') : 'As An Interest List');

/**
 * The game a typed entry probably is, when the board or the room's game list
 * already has it under another spelling. Null when nothing looks alike, when
 * the entry is incomplete, or when it is the same key as what it resembles.
 *
 * boardColumns: [{ label, title, tables, waiting }]
 * venueGameTypes: [{ short_code, name, stakes, is_active }]
 * Returns { where: 'board' | 'catalog', label, title, gameType, stakes, tables, sameStakes, message }.
 * A running column wins over an interest list, which wins over the catalog.
 */
export function likelySameGame(typedType, typedStakes, boardColumns, venueGameTypes) {
  const gameType = String(typedType || '').trim();
  const stakes = String(typedStakes || '').trim();
  if (!gameType || !stakes) return null;
  const catalog = activeCatalog(venueGameTypes);
  const ownKey = waitlistGameKey(gameType, stakes);
  const own = identity(gameType, stakes, catalog);
  const found = [];
  for (const column of Array.isArray(boardColumns) ? boardColumns : []) {
    const parsed = parseGameLabel(column?.label);
    if (!parsed.gameType || waitlistGameKey(parsed.gameType, parsed.stakes) === ownKey) continue;
    const score = alike(own, identity(parsed.gameType, parsed.stakes, catalog));
    if (!score) continue;
    const tables = tablesOf(column);
    const title = titleOf(column.title || column.label);
    found.push({ rank: (tables.length ? 20 : 10) + score, where: 'board', label: column.label, title,
      gameType: parsed.gameType, stakes: parsed.stakes, tables, sameStakes: score === 2,
      message: `This Looks Like ${title}, Already On The Board ${tablePhrase(tables)}` });
  }
  // A game picked from the room's list is already the room's spelling; only the board can contradict it.
  if (!own.listed) {
    for (const game of catalog) {
      const code = String(catalogCode(game)).trim().toUpperCase();
      const score = alike(own, identity(code, game.stakes, catalog));
      if (!score) continue;
      const title = catalogTitle(game);
      found.push({ rank: score, where: 'catalog', label: [code, String(game.stakes || '').trim()].filter(Boolean).join(' '), title,
        gameType: code, stakes: String(game.stakes || '').trim(), tables: [], sameStakes: score === 2,
        message: `This Looks Like ${title} In The Room's Game List` });
    }
  }
  if (!found.length) return null;
  const { rank: _rank, ...best } = found.reduce((top, next) => (next.rank > top.rank ? next : top));
  return best;
}

/**
 * Interest lists on the board that are probably a running game under another
 * spelling, each with the running column it should be merged into.
 * Returns [{ from, into, reason }]; `from` and `into` are the given columns.
 */
export function mergeSuggestions(boardColumns, venueGameTypes) {
  const columns = (Array.isArray(boardColumns) ? boardColumns : []).filter(column => parseGameLabel(column?.label).gameType);
  const catalog = activeCatalog(venueGameTypes);
  const known = new Map(columns.map(column => {
    const parsed = parseGameLabel(column.label);
    return [column, { key: waitlistGameKey(parsed.gameType, parsed.stakes), id: identity(parsed.gameType, parsed.stakes, catalog) }];
  }));
  const running = columns.filter(column => tablesOf(column).length > 0);
  const suggestions = [];
  for (const from of columns) {
    if (tablesOf(from).length > 0) continue;
    let best = null;
    for (const into of running) {
      if (known.get(into).key === known.get(from).key) continue;
      const score = alike(known.get(from).id, known.get(into).id);
      if (score && (!best || score > best.score)) best = { into, score };
    }
    if (best) {
      suggestions.push({ from, into: best.into,
        reason: `${titleOf(from.title || from.label)} Looks Like ${titleOf(best.into.title || best.into.label)}, Running ${tablePhrase(tablesOf(best.into))}` });
    }
  }
  return suggestions;
}
