// @ts-check
// Seat or membership approval never authorizes automatic disclosure.
// Hosts can read their own stored location. Guests contact them directly.
export const HOME_GAME_LOCATION_FIELDS = Object.freeze(['address', 'location_notes', 'notes_for_attendees']);

/**
 * @typedef {Record<string, any>} HomeGameEventRecord
 */

/**
 * @param {HomeGameEventRecord | null | undefined} event
 * @param {string | number | null | undefined} userId
 * @returns {boolean}
 */
export function mayReadHomeGameAddress(event, userId) {
  return Boolean(userId && event?.host_id && String(event.host_id) === String(userId));
}

/**
 * Match Poker Near Me's 0.005 degree cells. Legacy "approximate" values
 * may still contain the original point. Never publish half a point.
 *
 * @param {unknown} latitude
 * @param {unknown} longitude
 * @returns {{ lat: number | null, lng: number | null }}
 */
export function generalHomeGameArea(latitude, longitude) {
  /** @param {unknown} value */
  const coordinate = (value) => (typeof value === 'string' && value.trim() ? Number(value) : Number(value));
  if (latitude === null || latitude === undefined || latitude === '' || typeof latitude === 'boolean') {
    return { lat: null, lng: null };
  }
  if (longitude === null || longitude === undefined || longitude === '' || typeof longitude === 'boolean') {
    return { lat: null, lng: null };
  }
  const lat = coordinate(latitude);
  const lng = coordinate(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { lat: null, lng: null };
  }
  return { lat: Math.round(lat * 200) / 200, lng: Math.round(lng * 200) / 200 };
}

/**
 * @param {HomeGameEventRecord | null | undefined} event
 * @param {string | number | null | undefined} userId
 * @returns {HomeGameEventRecord | null | undefined}
 */
export function homeGameForViewer(event, userId) {
  if (!event || typeof event !== 'object' || mayReadHomeGameAddress(event, userId)) return event;
  const area = generalHomeGameArea(event.approximate_lat, event.approximate_lng);
  return {
    ...event,
    // A free-form JSON document may contain old arrival instructions. It is
    // for the host, never for the public calendar or an approved guest.
    ...(event.settings !== undefined ? { settings: {} } : {}),
    address: null, location_notes: null, notes_for_attendees: null,
    approximate_lat: area.lat, approximate_lng: area.lng,
  };
}

export default { HOME_GAME_LOCATION_FIELDS, mayReadHomeGameAddress, homeGameForViewer };
