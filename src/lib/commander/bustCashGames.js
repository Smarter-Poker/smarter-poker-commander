/**
 * Live cash games in the shape buildBustToCashConversionOffer reads. The games
 * endpoint reports seats as max_players and current_players; the offer wants
 * open_seats, and read every game as full without it.
 * @param {Array<Record<string, any>> | null | undefined} games
 */
export function cashGamesForBustOffer(games) {
  return (Array.isArray(games) ? games : []).filter(Boolean).map((game) => ({
    ...game,
    open_seats: game.open_seats !== undefined
      ? Number(game.open_seats) || 0
      : Math.max(0, (Number(game.max_players) || 9) - (Number(game.current_players) || 0)),
    waitlist_count: Number(game.waitlist_count ?? game.waiting_count ?? 0) || 0,
  }));
}

/** @param {string | number} venueId */
export const liveCashGamesUrl = (venueId) => `/api/commander/games/live?venue_id=${encodeURIComponent(venueId)}`;
