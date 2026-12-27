// Seat or membership approval never authorizes automatic disclosure.
// Hosts can read their own stored location. Guests contact them directly.
export const HOME_GAME_LOCATION_FIELDS = Object.freeze(['address', 'location_notes', 'notes_for_attendees']);

export function mayReadHomeGameAddress(event, userId) {
  return Boolean(userId && event?.host_id && String(event.host_id) === String(userId));
}

export function homeGameForViewer(event, userId) {
  if (!event || typeof event !== 'object' || mayReadHomeGameAddress(event, userId)) return event;
  return { ...event, address: null, location_notes: null, notes_for_attendees: null };
}

export default { HOME_GAME_LOCATION_FIELDS, mayReadHomeGameAddress, homeGameForViewer };
