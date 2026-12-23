/**
 * The club's ID rules on an edit to an existing member. Server only.
 *
 * The Scan Or Enter ID window refused an expired ID and an under-age date of
 * birth, but only in the browser: the save itself accepted both, so any other
 * form, or an old tab, could put them on file. New members were already checked
 * on the server (`members/enroll`, `POST /members`). Now an edit is too.
 *
 * Only a value this edit changes is checked, so saving a phone number for a
 * member whose ID lapsed last month still works.
 */
import { businessDateKey } from './businessDate';
import { computeAgeYears, isIsoDateInPast, normalizeIdSecurityConfig } from './idSecurityConfig';
import { fetchVenueBusinessContext } from './venueTimeZone';

const day = (value) => String(value || '').slice(0, 10);

/** `{ status, body }` to refuse with, or null when the edit may be saved. */
export async function memberIdEditRefusal(db, { venueId, existing, updates, mayRecordExpiredId = false }) {
  const changed = (field) => Boolean(updates[field]) && day(updates[field]) !== day(existing?.[field]);
  const dobChanged = changed('date_of_birth');
  const expiryChanged = changed('id_expiry') && !mayRecordExpiredId;
  if (!dobChanged && !expiryChanged) return null;

  const { timeZone } = await fetchVenueBusinessContext(db, venueId);
  const today = businessDateKey(new Date(), timeZone, 0);

  if (expiryChanged && isIsoDateInPast(day(updates.id_expiry), today)) {
    return {
      status: 403,
      body: { success: false, code: 'ID_EXPIRED_OVERRIDE_REQUIRED', error: 'This ID Is Expired. An Owner Or Supervisor Must Save It.' },
    };
  }
  if (!dobChanged) return null;

  const { data, error } = await db
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.warn('[memberIdRules] venue settings lookup failed:', error.message || error);
    return {
      status: 503,
      body: { success: false, code: 'VENUE_SETTINGS_UNAVAILABLE', error: 'Could Not Load Club ID Security Policy. Please Try Again.' },
    };
  }
  const minimumAge = normalizeIdSecurityConfig(data?.desk_customization?.id_security || null).minimum_age;
  const age = computeAgeYears(day(updates.date_of_birth), today);
  if (age !== null && age < minimumAge) {
    return {
      status: 400,
      body: { success: false, code: 'UNDER_MINIMUM_AGE', error: `Players Must Be At Least ${minimumAge} At This Club` },
    };
  }
  return null;
}
