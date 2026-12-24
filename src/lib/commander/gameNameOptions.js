/**
 * The two drop-downs that name a desk game: the game, and its stakes.
 *
 * A room stores a game under a code and opening blinds ("PLO125", "1/2") but
 * says "PLO 1/2/5". Typing that by hand is how one game became two lists
 * (2026-12-22, Club JAQK). Here the choices are what the room says, and
 * resolveGame turns them back into the room's own code whenever its game list
 * has that game, so picking PLO and 1/2/5 can never start a second spelling.
 *
 * Pure. A name that is on neither list is the room's own ("custom") and is
 * used exactly as typed.
 */
import { normalizeWaitStakes } from './waitEstimateClient';
import { gameFamily } from './waitlistGameMatch';

// Codes every room can deal (commander_validate_floor_game_type), under the names a floor uses.
export const STANDARD_GAMES = Object.freeze([
  ["NL Hold'em", 'NLH'], ['PLO', 'PLO'], ['PLO5', 'PLO5'], ['PLO6', 'PLO6'], ['PLO8', 'PLO8'], ['Big O', 'BIGO'],
  ["Limit Hold'em", 'LHE'], ['Stud', 'STUD'], ['Stud8', 'STUD8'], ['Razz', 'RAZZ'], ['HORSE', 'HORSE'],
  ['Mixed Game', 'MIXED'], ['Badugi', 'BADUGI'], ['Pineapple', 'PINEAPPLE'],
].map(([name, code]) => Object.freeze({ name, code })));

export const STANDARD_STAKES = Object.freeze(['1/1', '1/2', '1/3', '2/3', '2/5', '5/5', '5/10', '10/20', '10/25', '25/50',
  '1/2/5', '2/5/10', '5/10/25']);

const text = value => String(value ?? '').trim();
const stakesKey = value => normalizeWaitStakes(text(value));
const NAMED_STAKES = /^(.*?)\s+(\$?\d[\d.,]*(?:\s*\/\s*\$?\d[\d.,]*)+)$/;

/** The room's active games as { name, stakes, code, codeStakes }: the name without its stakes, and the stakes in full. */
function roomGames(venueGameTypes) {
  const games = [];
  for (const row of Array.isArray(venueGameTypes) ? venueGameTypes : []) {
    const code = text(row?.short_code).toUpperCase();
    const codeStakes = text(row?.stakes);
    if (!code || !codeStakes || row.is_active === false) continue;
    const named = text(row.name).match(NAMED_STAKES);
    games.push({ name: named ? named[1].trim() : text(row.name) || code, stakes: named ? named[2] : codeStakes, code, codeStakes });
  }
  return games;
}

/** How a stored game reads in the drop-downs. */
export function describeGame(gameType, stakes, venueGameTypes) {
  const code = text(gameType).toUpperCase();
  const listed = roomGames(venueGameTypes).find(game => game.code === code && stakesKey(game.codeStakes) === stakesKey(stakes));
  if (listed) return { name: listed.name, stakes: listed.stakes };
  const standard = STANDARD_GAMES.find(game => game.code === code);
  const room = standard && roomGames(venueGameTypes).find(game => gameFamily(game.name) === gameFamily(standard.name));
  return { name: room?.name || standard?.name || text(gameType), stakes: text(stakes) };
}

/** The stored game for a chosen name and stakes: the room's own code when its list has the game. */
export function resolveGame(name, stakes, venueGameTypes) {
  const wanted = gameFamily(name);
  const games = wanted ? roomGames(venueGameTypes).filter(game => gameFamily(game.name) === wanted) : [];
  const listed = text(stakes) && games.find(game => stakesKey(game.stakes) === stakesKey(stakes));
  if (listed) return { gameType: listed.code, stakes: listed.codeStakes };
  const standard = STANDARD_GAMES.find(game => gameFamily(game.name) === wanted);
  return { gameType: standard ? standard.code : text(name).toUpperCase(), stakes: text(stakes) };
}

function unique(values, keyOf) {
  const seen = new Set();
  return values.filter(value => {
    const key = keyOf(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Game names to offer: the current one's own spelling, the room's games, then the standard ones. */
export function gameNameOptions(venueGameTypes, current = '') {
  const offered = unique([...roomGames(venueGameTypes).map(game => game.name), ...STANDARD_GAMES.map(game => game.name)], gameFamily);
  return text(current) && !offered.includes(text(current)) ? [text(current), ...offered] : offered;
}

const blinds = value => stakesKey(value).split('/').map(Number);
function byBlinds(a, b) {
  const x = blinds(a); const y = blinds(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const step = (x[i] ?? 0) - (y[i] ?? 0);
    if (step) return Number.isFinite(step) ? step : 0;
  }
  return 0;
}

/** Stakes to offer: the current ones, the room's and the usual ones, smallest first. */
export function stakesOptions(venueGameTypes, current = '') {
  const all = unique([text(current), ...roomGames(venueGameTypes).map(game => game.stakes), ...STANDARD_STAKES], stakesKey);
  const numeric = all.filter(value => blinds(value).every(Number.isFinite)).sort(byBlinds);
  return [...all.filter(value => !numeric.includes(value)), ...numeric];
}
