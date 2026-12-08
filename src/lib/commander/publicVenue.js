/**
 * What an unauthenticated caller may read about a room (2026-12-08, wave 2).
 *
 * GET /api/venues and GET /api/venues/[id] are public (the World Hub renders
 * its venue directory from them, for players and for crawlers) and both
 * answered with `select('*')` of poker_venues. That row also holds the owner's
 * account id (claimed_by), the primary contact's account id, who retired a
 * listing and why, scraper bookkeeping, onboarding state and the room's
 * internal waitlist and tournament settings.
 *
 * ALLOWLIST, not a blacklist: a column added to poker_venues later is not
 * published until it is named here. The list is every column a directory
 * page shows; nothing a page renders today was removed.
 */
export const PUBLIC_VENUE_COLUMNS = Object.freeze([
  'id', 'name', 'slug', 'tagline', 'about', 'venue_type',
  'address', 'city', 'state', 'zip', 'country',
  'lat', 'lng', 'latitude', 'longitude', 'timezone',
  'phone', 'email', 'website', 'social_links', 'social_hub_page_id', 'social_hub_page_url',
  'hours', 'hours_weekday', 'hours_weekend',
  'logo_url', 'cover_photo_url', 'profile_photo_url',
  'games_offered', 'stakes_cash', 'poker_tables', 'has_tournaments', 'tournament_schedule',
  'accepts_home_games', 'home_group_id',
  'trust_score', 'follower_count', 'is_featured', 'is_active', 'is_claimed', 'is_suppressed',
  'canonical_venue_id', 'last_verified_at',
  'commander_enabled', 'commander_tier', 'captain_enabled', 'captain_tier',
  'poker_atlas_url', 'pokeratlas_url', 'pokeratlas_slug',
]);

/** The public projection of a poker_venues row. Unknown columns are dropped. */
export function publicVenueRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const key of PUBLIC_VENUE_COLUMNS) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/**
 * The public projection of a commander_games row: what a "games running now"
 * list shows. Leaves out the dealer's staff id and the game's settings blob.
 */
export const PUBLIC_GAME_COLUMNS = Object.freeze([
  'id', 'venue_id', 'table_id', 'game_type', 'stakes', 'status',
  'current_players', 'max_players', 'min_buyin', 'max_buyin',
  'is_must_move', 'started_at', 'created_at',
]);

export function publicGameRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const key of PUBLIC_GAME_COLUMNS) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

export default { PUBLIC_VENUE_COLUMNS, publicVenueRow, PUBLIC_GAME_COLUMNS, publicGameRow };
