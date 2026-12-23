/**
 * Renaming a desk game and splitting one of its tables out. Pure: the two API
 * routes, the Split Table dialog and the desk read the same rules from here.
 */
import { gameLabelFromParts, parseGameLabel, waitlistGameKey } from './waitlistGameChoices';

const MAX_NAME = 60;

/** A game name from a request body: { type, stakes } trimmed, type in capitals, or null when either part is missing. */
export function readGameName(gameType, stakes) {
  if (typeof gameType !== 'string' || typeof stakes !== 'string') return null;
  const type = gameType.trim().replace(/\s+/g, ' ').toUpperCase();
  const blinds = stakes.trim().replace(/\s+/g, ' ');
  if (!type || !blinds || type.length > MAX_NAME || blinds.length > MAX_NAME || type.includes('::') || blinds.includes('::')) return null;
  return { type, stakes: blinds };
}

/** A table number from a request body: a positive whole number, or null. */
export function readTableNumber(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 2147483647 ? value : null;
}

const labelKey = label => { const parsed = parseGameLabel(label); return waitlistGameKey(parsed.gameType, parsed.stakes); };

/**
 * What Edit Game should do with a typed name.
 * columns: every game on the desk, [{ label }] (the board plus running games).
 * Returns { action: 'none' } when nothing changed, { action: 'merge', label } when the typed
 * name is another game already on the desk (the desk offers Merge Game), otherwise
 * { action: 'rename', body } with the request body for POST /waitlist/rename-game
 * (add venue_id, staff_pin and request_id).
 */
export function renamePlan(oldLabel, gameType, stakes, columns) {
  const from = parseGameLabel(oldLabel);
  const to = readGameName(gameType, stakes);
  if (!from.gameType || !to) return { action: 'invalid' };
  if (to.type === from.gameType && to.stakes === from.stakes) return { action: 'none' };
  const oldKey = waitlistGameKey(from.gameType, from.stakes);
  const newKey = waitlistGameKey(to.type, to.stakes);
  const clash = newKey === oldKey ? null : (columns || []).find(column => labelKey(column.label) === newKey);
  if (clash) return { action: 'merge', label: clash.label };
  return {
    action: 'rename',
    label: gameLabelFromParts(to.type, to.stakes),
    body: { game_type: from.gameType, stakes: from.stakes, new_game_type: to.type, new_stakes: to.stakes },
  };
}

/**
 * The games a table can be split into: the room's active game list, less the
 * game the table is running and every game already on the desk.
 * Returns [{ label, title, gameType, stakes }] in the room's order.
 */
export function splitChoices(game, venueGameTypes, takenLabels = []) {
  const taken = new Set([game?.label, ...takenLabels].filter(Boolean).map(labelKey));
  const seen = new Set();
  const choices = [];
  for (const row of Array.isArray(venueGameTypes) ? venueGameTypes : []) {
    if (!row || row.is_active === false) continue;
    const name = readGameName(String(row.short_code || row.game_type || row.name || ''), String(row.stakes || ''));
    if (!name) continue;
    const key = waitlistGameKey(name.type, name.stakes);
    if (taken.has(key) || seen.has(key)) continue;
    seen.add(key);
    choices.push({ label: gameLabelFromParts(name.type, name.stakes), title: String(row.name || '').trim() || `${name.type} ${name.stakes}`,
      gameType: name.type, stakes: name.stakes });
  }
  return choices;
}

/** The request body for POST /waitlist/split-table (add venue_id, staff_pin and request_id). */
export function splitBody({ table, gameType, stakes }) {
  const name = readGameName(gameType, stakes);
  const number = readTableNumber(table);
  return name && number !== null ? { table_number: number, new_game_type: name.type, new_stakes: name.stakes } : null;
}
