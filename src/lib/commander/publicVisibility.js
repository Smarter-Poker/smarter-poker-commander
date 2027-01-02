/**
 * Single source of truth for public Poker Near Me / embed visibility and
 * 24-hour live-floor freshness rules across Club Commander public APIs.
 *
 * Centralizing these checks prevents drift between list, detail, clock,
 * entries, promotion, snapshot, and embed endpoints.
 */

export const LIVE_FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * ISO timestamp for the 24-hour live-floor freshness cutoff.
 */
export function liveFreshCutoffIso(nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(safeNow - LIVE_FRESH_WINDOW_MS).toISOString();
}

/**
 * Returns true iff a `poker_venues` row is publicly listable:
 * - active (`is_active !== false`)
 * - not suppressed (`is_suppressed !== true`)
 * - not a merged alias (`canonical_venue_id == null`)
 */
export function isPublicVenueRow(venue) {
  if (!venue || typeof venue !== 'object') return false;
  if (venue.is_active === false) return false;
  if (venue.is_suppressed === true) return false;
  if (venue.canonical_venue_id != null) return false;
  return true;
}

export const CLUB_JAQK_SAMPLE_VENUE_ID = 1996;

/**
 * Returns true iff `venueId` explicitly targets the Club JAQK 24/7 sample room
 * (`venue_id = 1996`), allowing venue-scoped Kiosk, Lobby, Wall TV, and Public
 * Clock surfaces to display Club JAQK's 24/7 live sample tournaments while
 * cross-venue Smarter.Poker player directories continue to exclude
 * `broadcast_to_smarter === false`.
 */
export function isClubJaqkSampleVenueId(venueId) {
  return Number(venueId) === CLUB_JAQK_SAMPLE_VENUE_ID;
}

/**
 * Returns true iff a `commander_tournaments` row is publicly visible to
 * unauthenticated / non-staff callers:
 * - broadcast enabled (`broadcast_to_smarter !== false`, treating `null` as enabled),
 *   UNLESS `allowClubJaqkSampleVenue === true` on a venue-scoped Club JAQK (`1996`) read
 * - not a test/QA row (`settings.test_batch == null && settings.is_test_data !== true`)
 * - if joined with `poker_venues`, the venue itself passes `isPublicVenueRow`
 */
export function isPublicTournamentRow(tournament, options = undefined) {
  if (!tournament || typeof tournament !== 'object') return false;
  const allowJaqkVenueRead =
    Boolean(options?.allowClubJaqkSampleVenue)
    && isClubJaqkSampleVenueId(tournament.venue_id ?? tournament.poker_venues?.id);
  if (tournament.broadcast_to_smarter === false && !allowJaqkVenueRead) return false;
  if (tournament.settings && typeof tournament.settings === 'object') {
    if (tournament.settings.test_batch != null) return false;
    if (tournament.settings.is_test_data === true) return false;
  }
  if (tournament.poker_venues && !isPublicVenueRow(tournament.poker_venues)) {
    return false;
  }
  return true;
}

/**
 * Strip internal JSONB `settings` from a tournament row before returning it
 * on an unauthenticated/public response.
 */
export function stripTournamentInternalFields(tournament) {
  if (!tournament || typeof tournament !== 'object') return tournament;
  const { settings: _settings, ...pub } = tournament;
  return pub;
}
