/**
 * Records who was sent a home game's exact location.
 *
 * 2026-12-18. Hosts read "Who Has Seen The Address" from hg_address_views. The
 * database's own planner writes a row for every admitted reader, but these
 * routes read commander_home_games with the service role, so an address they
 * sent left no row and the host's list was missing that person. Every route
 * that sends one of HOME_GAME_LOCATION_FIELDS calls this first
 * (tests/unit/homeGameAddressViews.law.test.js).
 *
 * The viewer is the account the response or message goes to. Hosts and staff
 * are recorded like anyone else, as the planner records them.
 *
 * The database keeps one row per game, viewer and day, so a repeat is a no-op.
 * Await it: a serverless function can be frozen once it has responded. It
 * never throws and never waits longer than NOTE_TIMEOUT_MS, so a failed record
 * can neither hide the address from the player nor fail the request.
 */
import { HOME_GAME_LOCATION_FIELDS } from './homeGameLocation';

export const ADDRESS_VIEW_SOURCES = Object.freeze(['event', 'calendar', 'route']);
export const NOTE_TIMEOUT_MS = 2500;

/** True when this game, as it is being sent, carries any location detail. Pure. */
export function carriesHomeGameLocation(game) {
  return Boolean(game) && HOME_GAME_LOCATION_FIELDS.some((field) => {
    const value = game[field];
    return value !== null && value !== undefined && String(value).trim() !== '';
  });
}

async function recordView(supabase, args) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: { code: 'TIMEOUT' } }), NOTE_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([supabase.rpc('hg_note_address_view', args), timeout]);
    return result?.error || null;
  } catch (error) {
    return error || { code: 'UNKNOWN' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {object} supabase service-role client
 * @param {{ viewerId: string|null|undefined, games: object|object[]|null, source: 'event'|'calendar'|'route' }} view
 *   `games` is the game (or games) exactly as the viewer is sent them, after
 *   redaction. A reader with no account has no id and is not recorded.
 */
export async function noteHomeGameAddressViews(supabase, { viewerId, games, source }) {
  if (!viewerId) return;
  const gameIds = [...new Set([games].flat().filter(carriesHomeGameLocation).map((game) => game.id))];
  const errors = await Promise.all(gameIds.map((gameId) => recordView(supabase, {
    p_game: gameId, p_viewer: viewerId, p_source: source,
  })));
  errors.forEach((error, i) => {
    if (error) console.error('[home-games/address-views] view not recorded:', source, gameIds[i], error.code || error.message || 'UNKNOWN');
  });
}

export default noteHomeGameAddressViews;
