// Seat or membership approval never authorizes automatic disclosure.
// Hosts can read their own stored location. Guests contact them directly.
export const HOME_GAME_LOCATION_FIELDS = Object.freeze(['address', 'location_notes', 'notes_for_attendees']);

export function mayReadHomeGameAddress(event, userId) {
  if (!userId || !event) return false;
  const uid = String(userId);
  return Boolean(
    (event.host_id && String(event.host_id) === uid) ||
    (event.commander_home_groups?.owner_id && String(event.commander_home_groups.owner_id) === uid)
  );
}

// Match Poker Near Me's 0.005 degree cells. Legacy "approximate" values
// may still contain the original point. Never publish half a point.
export function generalHomeGameArea(latitude, longitude) {
  const coordinate = (value) => typeof value === 'string' && value.trim() ? Number(value) : value;
  const lat = coordinate(latitude);
  const lng = coordinate(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { lat: null, lng: null };
  }
  return { lat: Math.round(lat * 200) / 200, lng: Math.round(lng * 200) / 200 };
}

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
