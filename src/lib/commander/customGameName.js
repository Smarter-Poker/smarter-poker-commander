/**
 * A game name the room made up, on a game in play.
 *
 * A table can only deal a game the room's list knows
 * (commander_validate_floor_game_type), so a new name for a running game joins
 * that list first. The list carries buy-ins and rake and is owner and manager
 * work everywhere else, so it is here too: the PIN that signs must be one.
 * The new row takes the terms of the game being renamed when there is one.
 */
import { gameLabelFromParts, waitlistGameKey } from './waitlistGameChoices';

const LIST_ROLES = ['owner', 'manager'];
export const CUSTOM_GAME_NAME_MAX = 12;
const TERMS = ['min_buyin', 'max_buyin', 'max_players', 'rake_type', 'rake_percent', 'rake_cap', 'time_rate', 'color'];

const refusal = message => ({ data: null, error: { code: 'P0403', details: 'CUSTOM_GAME_NAME', message } });
const notOnList = error => error?.code === '23514' && /game from this room/i.test(String(error.message || ''));

/**
 * run(): the game transaction, as { data, error }. It is run again, with the
 * same request ID, once the name is on the list; a refused transaction left
 * nothing behind. If the second run fails the new row is taken off again.
 */
export async function withCustomGameName(run, { db, venueId, signer, gameType, stakes, from = null }) {
  const first = await run();
  if (!notOnList(first.error)) return first;
  const code = String(gameType).trim().toUpperCase();
  if (!LIST_ROLES.includes(signer?.role)) {
    return refusal('A New Name For A Running Game Needs A Manager PIN.');
  }
  if (code.length > CUSTOM_GAME_NAME_MAX) {
    return refusal('Keep A New Name For A Running Game To 12 Characters.');
  }
  const terms = {};
  if (from) {
    const { data: rows, error } = await db.from('commander_game_types')
      .select(['short_code', 'stakes', ...TERMS].join(', ')).eq('venue_id', venueId).eq('is_active', true).limit(200);
    if (error) throw error;
    const like = (rows || []).find(row => waitlistGameKey(row.short_code, row.stakes) === waitlistGameKey(from.type, from.stakes));
    for (const key of TERMS) if (like && like[key] !== null && like[key] !== undefined) terms[key] = like[key];
  }
  const { data: added, error: addError } = await db.from('commander_game_types').insert({
    color: '#1054AE', ...terms, venue_id: Number(venueId), name: gameLabelFromParts(code, stakes).replace('::', ' '), short_code: code, stakes, is_active: true,
  }).select('id').maybeSingle();
  if (addError || !added) throw addError || new Error('Custom Game Name Not Saved');
  const second = await run();
  if (second.error) {
    const { error } = await db.from('commander_game_types').delete().eq('venue_id', venueId).eq('id', added.id);
    if (error) console.warn('[Waitlist] Unused custom game name kept', error.code || 'UNAVAILABLE');
  }
  return second;
}
