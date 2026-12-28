/**
 * Bounds for home-game groups and events (2026-12-10, security leftovers).
 * Group create, event create and event edit stored text, numbers and the
 * `settings` document from the body at any size and of any JSON type.
 */
import { fieldsError } from './inputBounds';
import { businessDateKey, isDateKey, isValidTimeZone, venueTimeZone, zonedParts, zonedTimeToDate } from './businessDate';

const SETTINGS = { type: 'json', maxBytes: 8000 };
const MONEY = { type: 'number', integer: true, min: 0, max: 1000000 };
const SEATS = { type: 'number', integer: true, min: 2, max: 100 };

export const HOME_GROUP_RULES = Object.freeze({
  name: { type: 'text', max: 100, required: true, label: 'Group Name' },
  description: { type: 'text', max: 2000 },
  city: { type: 'text', max: 80 },
  state: { type: 'text', max: 40 },
  zip_code: { type: 'text', max: 20 },
  latitude: { type: 'number', min: -90, max: 90 },
  longitude: { type: 'number', min: -180, max: 180 },
  default_game_type: { type: 'text', max: 40 },
  default_stakes: { type: 'text', max: 40 },
  typical_buyin_min: MONEY,
  typical_buyin_max: MONEY,
  max_players: SEATS,
  // Several nights are stored as full names joined by commas; all seven days
  // are 56 characters. The old cap of 20 refused most three-night groups.
  typical_day: { type: 'text', max: 60 },
  typical_time: { type: 'text', max: 20 },
  settings: SETTINGS,
  timezone: { type: 'text', max: 80 },
  tagline: { type: 'text', max: 200 },
  contact_phone: { type: 'text', max: 30 },
  website_url: { type: 'url' },
  frequency: { type: 'oneOf', values: ['weekly', 'biweekly', 'monthly', 'irregular'] },
  auto_generate_weeks_ahead: { type: 'number', integer: true, min: 1, max: 12 },
  auto_ban_after_flakes: { type: 'number', integer: true, min: 1, max: 20 },
  smoking_policy: { type: 'oneOf', values: ['smoking_ok', 'outside_only', 'non_smoking'] },
  charity_beneficiary: { type: 'text', max: 200 },
  profile_photo_url: { type: 'url', label: 'Logo' },
});

export const HOME_EVENT_RULES = Object.freeze({
  title: { type: 'text', max: 120 },
  description: { type: 'text', max: 4000 },
  game_type: { type: 'text', max: 40 },
  stakes: { type: 'text', max: 40 },
  buyin_min: MONEY,
  buyin_max: MONEY,
  scheduled_date: { type: 'date' },
  // Postgres `time` accepts several spellings (19:00, 7:00 PM); bound the size only.
  start_time: { type: 'text', max: 20 },
  end_time: { type: 'text', max: 20 },
  address: { type: 'text', max: 300 },
  location_notes: { type: 'text', max: 1000 },
  max_players: SEATS,
  min_players: SEATS,
  allow_guests: { type: 'bool' },
  guest_limit: { type: 'number', integer: true, min: 0, max: 10 },
  starting_stack: { type: 'number', integer: true, min: 1, max: 10000000 },
  structure: { type: 'oneOf', values: ['turbo', 'standard', 'deep', 'bounty', 'rebuy'] },
  food_drinks: { type: 'text', max: 500 },
  special_rules: { type: 'text', max: 2000 },
  settings: SETTINGS,
});

export function homeGroupInputError(body) {
  return fieldsError(body, HOME_GROUP_RULES) || groupConflict(body);
}

// An edit carries only the fields it changes, so nothing is required, but a
// name that is sent cannot be blank. `changed` is the normalised update the
// route is about to write and `stored` the group's current row.
const HOME_GROUP_UPDATE_RULES = Object.freeze(Object.fromEntries(
  Object.entries(HOME_GROUP_RULES).map(([key, rule]) => [key, { ...rule, required: false }])
));
export function homeGroupUpdateError(changed, stored, editorIds, origin) {
  const input = changed && typeof changed === 'object' ? changed : {};
  if (Object.prototype.hasOwnProperty.call(input, 'name') &&
    (typeof input.name !== 'string' || !input.name.trim())) return 'Group Name Is Required';
  const bounds = fieldsError(input, HOME_GROUP_UPDATE_RULES) || groupConflict(input, stored);
  if (bounds) return bounds;
  // A cover that is already stored may be sent back unchanged; a new one must
  // be an image the editor or the owner uploaded, exactly as on create.
  if (Object.prototype.hasOwnProperty.call(input, 'cover_photo_url') &&
    (input.cover_photo_url || null) !== (stored?.cover_photo_url || null) &&
    !editorIds.filter(Boolean).some((id) => validHomeCover(input.cover_photo_url, id, origin))) {
    return 'Upload Your Own Cover Image';
  }
  return null;
}

export function homeEventInputError(body) {
  const bounds = fieldsError(body, HOME_EVENT_RULES);
  if (bounds) return bounds;
  const listing = homeListingError(body?.title, body?.description, body?.game_type, body?.stakes, body?.food_drinks, body?.special_rules);
  if (listing) return listing;
  if (body?.format !== undefined && !['cash', 'tournament'].includes(String(body.format).trim().toLowerCase()))
    return 'Choose Cash Or Tournament';
  if (body?.end_time && !wallClock(body.end_time)) return 'Choose A Valid End Time';
  return null;
}

// This catches common accidental disclosures in public copy. Exact fields
// stay separate and are independently excluded from every player projection.
const streetOrMap = /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){1,5}(?:street|st|avenue|ave|lane|ln|road|rd|drive|dr|blvd|boulevard|court|ct|way|terrace|place|pl)\b|(?:maps\.app\.goo\.gl|maps\.google\.|google\.com\/maps|maps\.apple\.com|goo\.gl\/maps|waze\.com\/|openstreetmap\.org\/)|\bgeo:\s*-?\d|(?<![A-Za-z0-9])-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b/i;
export function homeListingError(...values) {
  return values.some(value => typeof value === 'string' && streetOrMap.test(value))
    ? 'Keep Addresses And Map Links Private. Share Directions Directly With Players.'
    : null;
}

const has = (row, key) => Object.prototype.hasOwnProperty.call(row, key);
const present = value => value !== undefined && value !== null && value !== '';
const invalidBuyins = (min, max) => present(min) && present(max) && Number(min) > Number(max);

// Validate dependent fields on the actual resulting record. Unrelated edits
// to a legacy listing do not force its host to recreate their schedule.
function groupConflict(input, stored = {}) {
  const next = { ...stored, ...input };
  const listing = homeListingError(input.name, input.description, input.tagline, input.website_url, input.default_game_type, input.default_stakes);
  if (listing) return listing;
  if (/\d/.test(input.city || '') || /\d/.test(input.state || '')) return 'Enter Only The City And State';
  for (const key of ['is_private', 'requires_approval', 'auto_generate_games', 'is_21_plus', 'is_charity']) {
    if (has(input, key) && typeof input[key] !== 'boolean') return 'Choose Yes Or No For Each Switch';
  }
  if (has(input, 'max_players') && !present(input.max_players)) return 'Choose A Player Limit';
  if (has(input, 'timezone') && (!isValidTimeZone(input.timezone) || !/^(?:UTC|GMT|[A-Z][A-Za-z]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/.test(input.timezone)))
    return 'Choose A Valid Time Zone';
  if (has(input, 'latitude') !== has(input, 'longitude') || present(input.latitude) !== present(input.longitude))
    return 'Provide Both Coordinates Or Neither';
  if (input.website_url?.length > 255) return 'Website Must Be At Most 255 Characters';
  if ((has(input, 'typical_buyin_min') || has(input, 'typical_buyin_max')) &&
      invalidBuyins(next.typical_buyin_min, next.typical_buyin_max)) return 'Minimum Buy-In Exceeds Maximum';
  if (['frequency', 'typical_day', 'typical_time', 'auto_generate_games'].some(key => has(input, key))) {
    const weekly = ['weekly', 'biweekly'].includes(next.frequency);
    if (next.auto_generate_games && !weekly && next.frequency !== 'monthly') return 'Choose A Recurring Schedule';
    if (weekly || next.auto_generate_games) {
      const days = String(next.typical_day || '').toLowerCase().split(',').map(day => day.trim());
      if (!days.every(day => /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.test(day)))
        return 'Choose A Game Day';
      if (!wallClock(next.typical_time)) return 'Choose A Valid Game Time';
    }
  }
  return null;
}

// Preserve the two time formats supported by Commander and PostgreSQL.
function wallClock(raw) {
  const m = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*(am|pm)?$/i.exec(String(raw || '').trim());
  if (!m) return null;
  let hour = Number(m[1]);
  if (m[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (m[4].toLowerCase() === 'pm' ? 12 : 0);
  } else if (hour > 23) return null;
  return { hour, minute: Number(m[2]), second: Number(m[3] || 0) };
}

export function homeScheduleError(input, stored = {}, now = Date.now()) {
  const next = { ...stored, ...input };
  const changes = (...keys) => keys.some(key => has(input, key));
  if (changes('min_players', 'max_players') && (!present(next.max_players) ||
      (has(input, 'min_players') && !present(next.min_players)) || Number(next.min_players) > Number(next.max_players)))
    return 'Choose A Minimum Within The Player Limit';
  if (changes('buyin_min', 'buyin_max') && invalidBuyins(next.buyin_min, next.buyin_max))
    return 'Minimum Buy-In Exceeds Maximum';
  if (changes('allow_guests', 'guest_limit', 'max_players') && next.allow_guests &&
      !(Number(next.guest_limit) >= 1 && Number(next.guest_limit) < Number(next.max_players)))
    return 'Choose A Guest Limit Below The Player Limit';
  const starting = changes('scheduled_date', 'start_time');
  if (!starting && !(changes('rsvp_closes_at') && next.rsvp_closes_at != null)) return null;
  if (!isDateKey(next.scheduled_date)) return 'Choose A Valid Game Date';
  const clock = wallClock(next.start_time);
  if (!clock) return 'Choose A Valid Start Time';
  const zone = venueTimeZone({ timezone: next.timezone || next.commander_home_groups?.timezone, state: next.commander_home_groups?.state });
  const instant = zonedTimeToDate(next.scheduled_date, zone, clock.hour, clock.minute);
  const local = zonedParts(instant, zone);
  if (!local || local.hour !== clock.hour || local.minute !== clock.minute || businessDateKey(instant, zone) !== next.scheduled_date)
    return 'Choose A Time Outside The Daylight Saving Gap';
  const start = instant.valueOf() + clock.second * 1000;
  if (starting && start <= now) return 'Choose A Future Start Time';
  if (next.rsvp_closes_at != null) {
    const close = Date.parse(next.rsvp_closes_at);
    if (typeof next.rsvp_closes_at !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(next.rsvp_closes_at) || !Number.isFinite(close))
      return 'RSVP Close Time Must Include A Time Zone';
    if (close > start) return 'Close Registration By Game Time';
  }
  return null;
}

// Shared public image uploader places each object under its authenticated owner.
export function validHomeCover(value, ownerId, origin) {
  if (value == null || value === '') return true;
  if (typeof value !== 'string' || value.length>1024 || !ownerId) return false;
  try {
    const url=new URL(value);
    const prefix='/storage/v1/object/public/social-media/social-pages/'+ownerId+'/';
    return url.protocol==='https:' && url.origin===new URL(origin).origin && !url.username && !url.password &&
      !url.search && !url.hash && url.pathname.startsWith(prefix) &&
      /^[a-z0-9_.-]+\.(jpe?g|webp|gif|png)$/i.test(url.pathname.slice(prefix.length));
  } catch { return false; }
}
