/**
 * Canonical `public.poker_venues` schema contract shared across World Hub and
 * Club Commander.
 *
 * Pure ESM, zero dependencies (compatible with both Node and browser bundles
 * and compliant with the vendor drift guard).
 *
 * Why this lives in @smarter-poker/commander-shared:
 *   World Hub already fixed and documented that `hours_of_operation` and
 *   `is_24_hours` do not exist on `poker_venues`, yet Commander PR #192 later
 *   re-introduced `hours_of_operation` and `created_at`, causing HTTP 500s on
 *   `/api/commander/settings` and firing CRITICAL incident 62d6926b. Sharing
 *   one canonical column + validation contract prevents both repos from ever
 *   drifting on `poker_venues` fields again.
 */

export const POKER_VENUES_COLUMNS = Object.freeze([
  'about',
  'accepts_home_games',
  'address',
  'auto_text_enabled',
  'canonical_venue_id',
  'captain_activated_at',
  'captain_enabled',
  'captain_tier',
  'city',
  'claimed_at',
  'claimed_by',
  'commander_activated_at',
  'commander_enabled',
  'commander_home_table_id',
  'commander_tier',
  'commission_type',
  'country',
  'cover_photo_url',
  'data_quality',
  'email',
  'follower_count',
  'games_offered',
  'has_tournaments',
  'home_group_id',
  'hours',
  'hours_weekday',
  'hours_weekend',
  'id',
  'is_active',
  'is_claimed',
  'is_featured',
  'is_suppressed',
  'last_scraped',
  'last_scraped_at',
  'last_verified_at',
  'lat',
  'latitude',
  'lng',
  'location_integrity_revision',
  'logo_url',
  'longitude',
  'name',
  'onboarding_step',
  'phone',
  'pnm_basic_location_status',
  'pnm_sync_venue_integrity_state_from_row',
  'pnm_venue_missing_fields',
  'poker_atlas_url',
  'poker_tables',
  'pokeratlas_slug',
  'pokeratlas_url',
  'primary_contact_id',
  'profile_photo_url',
  'registration_completed_at',
  'retired_at',
  'retired_by',
  'retired_reason',
  'schedule_last_scraped_at',
  'schedule_scrape_url',
  'scrape_batch_id',
  'scrape_confidence',
  'scrape_html_hash',
  'scrape_source',
  'scrape_status',
  'scrape_timestamp',
  'scrape_url',
  'search_vector',
  'slug',
  'social_hub_page_id',
  'social_hub_page_url',
  'social_links',
  'source',
  'source_priority',
  'staff_pin_required',
  'stakes_cash',
  'state',
  'tagline',
  'timezone',
  'tournament_schedule',
  'tournament_settings',
  'trust_score',
  'venue_type',
  'waitlist_settings',
  'website',
  'zip',
]);

export const POKER_VENUES_COLUMN_SET = new Set(POKER_VENUES_COLUMNS);

// Historical phantom column names that MUST NEVER be queried or written.
export const KNOWN_PHANTOM_POKER_VENUES_COLUMNS = Object.freeze([
  'hours_of_operation',
  'created_at',
  'is_24_hours',
]);

export const VENUE_PROFILE_SELECT =
  'id, name, address, city, state, zip, phone, website, timezone, hours, hours_weekday, hours_weekend, about, tagline, games_offered, stakes_cash, poker_tables';

export const ALLOWED_VENUE_PROFILE_FIELDS = Object.freeze([
  'name',
  'address',
  'city',
  'state',
  'zip',
  'phone',
  'website',
  'timezone',
  'hours',
  'hours_weekday',
  'hours_weekend',
  'about',
  'tagline',
  'games_offered',
  'stakes_cash',
  'poker_tables',
]);

// Matches DB VARCHAR(50) limits on hours_weekday / hours_weekend and
// World Hub venueHours.mjs MAX_LENGTH = 80 on general hours.
export const VENUE_HOURS_LIMITS = Object.freeze({
  hours: 80,
  hours_weekday: 50,
  hours_weekend: 50,
});

/**
 * Validate venue profile hours fields (including legacy hours_of_operation).
 * Returns a Title Case user-facing error message or null when valid.
 */
export function validateVenueProfileHours(venueProfile) {
  if (!venueProfile || typeof venueProfile !== 'object') return null;

  const generalHours =
    venueProfile.hours !== undefined
      ? venueProfile.hours
      : venueProfile.hours_of_operation;

  if (generalHours !== undefined && generalHours !== null) {
    if (typeof generalHours !== 'string') {
      return 'Operating Hours Must Be Text';
    }
    if (generalHours.trim().length > VENUE_HOURS_LIMITS.hours) {
      return `Operating Hours Must Be ${VENUE_HOURS_LIMITS.hours} Characters Or Fewer`;
    }
  }

  for (const [field, label] of [
    ['hours_weekday', 'Weekday Hours'],
    ['hours_weekend', 'Weekend Hours'],
  ]) {
    const val = venueProfile[field];
    if (val === undefined || val === null) continue;
    if (typeof val !== 'string') {
      return `${label} Must Be Text`;
    }
    const max = VENUE_HOURS_LIMITS[field];
    if (val.trim().length > max) {
      return `${label} Must Be ${max} Characters Or Fewer`;
    }
  }

  return null;
}

/**
 * Build a strictly allowlisted `poker_venues` update patch from a client
 * `venue_profile` payload. Trims string fields and maps legacy
 * `hours_of_operation` onto the real `hours` column.
 */
export function normalizeVenueProfilePatch(venueProfile) {
  const patch = {};
  if (!venueProfile || typeof venueProfile !== 'object') return patch;

  for (const field of ALLOWED_VENUE_PROFILE_FIELDS) {
    if (venueProfile[field] === undefined) continue;
    const val = venueProfile[field];
    if (field === 'poker_tables') {
      if (val === null || val === '') {
        patch[field] = null;
      } else {
        const parsed = parseInt(String(val), 10);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 500) {
          patch[field] = parsed;
        }
      }
      continue;
    }
    if (field === 'games_offered' || field === 'stakes_cash') {
      if (Array.isArray(val)) {
        patch[field] = val.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 30);
      } else if (typeof val === 'string') {
        patch[field] = val.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 30);
      } else if (val === null) {
        patch[field] = [];
      }
      continue;
    }
    if (field === 'tagline') {
      patch[field] = typeof val === 'string' ? val.trim().slice(0, 160) : val;
      continue;
    }
    if (field === 'about') {
      patch[field] = typeof val === 'string' ? val.trim().slice(0, 2000) : val;
      continue;
    }
    patch[field] = typeof val === 'string' ? val.trim() : val;
  }

  if (patch.hours === undefined && venueProfile.hours_of_operation !== undefined) {
    const raw = venueProfile.hours_of_operation;
    patch.hours = typeof raw === 'string' ? raw.trim() : raw;
  }

  return patch;
}

/**
 * Format a `poker_venues` row for API responses while preserving backwards
 * compatibility for cached clients still reading `hours_of_operation`.
 */
export function formatVenueProfile(row, venueId) {
  if (!row || typeof row !== 'object') {
    return { id: venueId, hours: '', hours_of_operation: '' };
  }
  const effectiveHours =
    typeof row.hours === 'string' && row.hours.trim()
      ? row.hours
      : typeof row.hours_weekday === 'string'
        ? row.hours_weekday
        : '';
  return {
    ...row,
    hours: row.hours ?? effectiveHours,
    hours_of_operation: effectiveHours,
  };
}
