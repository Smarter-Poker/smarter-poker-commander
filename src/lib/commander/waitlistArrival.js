/**
 * What an arrival writes to a waitlist entry (2026-12-23).
 *
 * The web "I'm Here" button and the text reply each kept a private copy of
 * this, and both changed signup_method to 'checked_in'. That is not one of the
 * values commander_waitlist_signup_method_check admits, so the database
 * refused every check-in from a web or app sign-up. How a player joined does
 * not change when they walk in: checked_in_at alone says they are here.
 */
import { waitlistDeadline } from './waitlistDeadline';

/** The values commander_waitlist_signup_method_check admits, and no others. */
export const WAITLIST_SIGNUP_METHODS = Object.freeze(['walk_in', 'app', 'phone', 'kiosk', 'web', 'staff']);

export const EXTENSION_MINUTES = 15;
export const EXTENDED_MARKER = '[Extended +15m]';

const notesOf = (entry) => (typeof entry?.notes === 'string' ? entry.notes.trim() : '');
const append = (notes, tag) => (notes ? `${notes} ${tag}` : tag);

export function isInRoom(entry) {
  if (entry?.checked_in_at) return true;
  const method = String(entry?.signup_method || '').toLowerCase();
  return method === 'walk_in' || method === 'kiosk';
}

/** The room's coordinates, or null when the room has none on file. */
export function venueCoordinates(venue) {
  const pair = [venue?.latitude ?? venue?.lat, venue?.longitude ?? venue?.lng];
  if (pair.some((v) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)))) return null;
  return { latitude: Number(pair[0]), longitude: Number(pair[1]) };
}

/** Columns a check-in writes. The first check-in time and tag are kept. */
export function checkInUpdate(entry, tag, nowIso) {
  const notes = notesOf(entry);
  return {
    checked_in_at: entry.checked_in_at || nowIso,
    notes: notes.includes('[Checked In:') ? notes : append(notes, `[Checked In: ${tag}]`),
  };
}

export function extensionUsed(entry) {
  return Boolean(entry?.arrival_extension_used) || notesOf(entry).includes(EXTENDED_MARKER);
}

/** Columns the one-time extension writes, or null when no clock is running. */
export function extensionUpdate(entry) {
  const deadline = waitlistDeadline(entry);
  if (!deadline || entry.checked_in_at) return null;
  return {
    notes: append(notesOf(entry), `[On My Way +15m] ${EXTENDED_MARKER}`),
    [entry.status === 'called' ? 'call_expires_at' : 'hold_expires_at']:
      new Date(Date.parse(deadline) + EXTENSION_MINUTES * 60000).toISOString(),
    arrival_extension_used: true,
  };
}
