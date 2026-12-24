/**
 * Bounds for home-game groups and events (2026-12-10, security leftovers).
 * Group create, event create and event edit stored text, numbers and the
 * `settings` document from the body at any size and of any JSON type.
 */
import { fieldsError } from './inputBounds';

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
  frequency: { type: 'text', max: 40 },
  settings: SETTINGS,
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
  guest_limit: { type: 'number', integer: true, min: 0, max: 20 },
  food_drinks: { type: 'text', max: 500 },
  special_rules: { type: 'text', max: 2000 },
  settings: SETTINGS,
});

export function homeGroupInputError(body) {
  return fieldsError(body, HOME_GROUP_RULES);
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
  const bounds = fieldsError(input, HOME_GROUP_UPDATE_RULES);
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
  return fieldsError(body, HOME_EVENT_RULES);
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
