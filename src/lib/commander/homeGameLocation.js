/**
 * Who is sent a home game's exact location.
 *
 * 2026-12-10 route audit. The event detail route hid `address` until the
 * host's own rule was met (`address_visible_to`: everyone in the group, a yes
 * RSVP, or a confirmed RSVP), but it still sent `location_notes` (gate codes,
 * which door) and `notes_for_attendees` to every member, and the event list
 * route sent all three fields for every game in the member's groups with no
 * check at all. So a member who had not replied, or whom the host had not
 * confirmed, read the street address from the list. One rule now covers the
 * three fields in both routes. Pure.
 */
export const HOME_GAME_LOCATION_FIELDS = Object.freeze(['address', 'location_notes', 'notes_for_attendees']);

/**
 * The host's address rule (H-34):
 *  - Defaults `address_visible_to` to `'approved'` whenever unset/empty.
 *  - Even under `'rsvp'`, requires `myRsvp.response === 'yes' && myRsvp.is_confirmed === true`
 *    before revealing the host's private physical street address / gate code.
 */
export function mayReadHomeGameAddress(event, userId, myRsvp) {
  if (!event || !userId) return false;
  if (event.host_id && String(event.host_id) === String(userId)) return true;
  const visibility = String(event.address_visible_to || '').trim().toLowerCase() || 'approved';
  if (visibility === 'all') return true;
  if (
    (visibility === 'rsvp' || visibility === 'approved') &&
    myRsvp?.response === 'yes' &&
    myRsvp?.is_confirmed === true
  ) {
    return true;
  }
  return false;
}

/**
 * The event as this member may see it. `mayEdit` is true for the group's owner
 * and admins: they can already write the two notes fields through the edit
 * route, so they keep reading them; the address itself follows the host's
 * rule for everyone, as it did before. Never mutates the input.
 */
export function homeGameForViewer(event, userId, myRsvp, { mayEdit = false } = {}) {
  if (!event || typeof event !== 'object') return event;
  const addressAllowed = mayReadHomeGameAddress(event, userId, myRsvp);
  if (addressAllowed) return event;
  const out = { ...event, address: null };
  if (!mayEdit) {
    out.location_notes = null;
    out.notes_for_attendees = null;
  }
  return out;
}

export default { HOME_GAME_LOCATION_FIELDS, mayReadHomeGameAddress, homeGameForViewer };
