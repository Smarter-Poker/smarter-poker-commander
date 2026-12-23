/**
 * The name lock of a desk list. A list is one game: the name on a waiting
 * entry and the name on the table it waits for are the same name. Renaming
 * only the waiting entries of a game in play left its table on one column and
 * its players on another (Club JAQK, 2026-12-22).
 *
 * The database holds the same rule (trigger ab_waitlist_game_name_lock on
 * commander_waitlist); this is the answer the API gives before it writes.
 */
import { isCashGame } from './cashWaitlist';
import { waitlistGameKey } from './waitlistGameChoices';

export const GAME_IN_PLAY_MESSAGE = 'This Game Is Running. Its Name Cannot Change While It Is In Play';
export const WAITLIST_NAME_LOCK_CODES = new Set(['GAME_IN_PLAY', 'WAITLIST_GAME_MISMATCH']);

const IN_PLAY = new Set(['waiting', 'running', 'breaking']);
const LIVE = new Set(['waiting', 'called']);

/** Cash games in play, oldest first. context: { tables, games } as readCashWaitlistContext returns. */
export function cashGamesInPlay(context) {
  const byTable = new Map((context?.tables || []).map(table => [String(table.id), table]));
  return (context?.games || [])
    .filter(game => IN_PLAY.has(game.status) && isCashGame(game, game.table_id ? byTable.get(String(game.table_id)) : null));
}

/** The oldest cash game in play under one desk name, or null. */
export function gameInPlay(context, gameType, stakes) {
  const key = waitlistGameKey(gameType, stakes);
  return cashGamesInPlay(context).find(game => waitlistGameKey(game.game_type, game.stakes) === key) || null;
}

/**
 * What a change of game or stakes on one waitlist entry may do.
 *  - { changed: false }                       the name is the same game
 *  - { changed: true, refused: 'GAME_IN_PLAY' } the entry waits for a game in play
 *  - { changed: true, game_id }               the entry goes with the game in play
 *                                             under its new name, or with none
 */
export function planEntryGameChange(context, entry, next) {
  const gameType = next?.game_type ?? entry?.game_type;
  const stakes = next?.stakes ?? entry?.stakes;
  if (waitlistGameKey(gameType, stakes) === waitlistGameKey(entry?.game_type, entry?.stakes)) return { changed: false };
  if (!LIVE.has(next?.status ?? entry?.status)) return { changed: true, game_id: entry?.game_id ?? null, unguarded: true };
  if (LIVE.has(entry?.status) && gameInPlay(context, entry.game_type, entry.stakes)) return { changed: true, refused: 'GAME_IN_PLAY' };
  return { changed: true, game_id: gameInPlay(context, gameType, stakes)?.id ?? null };
}

/** True when a database error is the name lock refusing a write. */
export function isNameLockRefusal(error) {
  return error?.code === 'P0409' && WAITLIST_NAME_LOCK_CODES.has(String(error.details || ''));
}
