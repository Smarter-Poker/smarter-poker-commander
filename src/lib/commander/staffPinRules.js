/**
 * Staff PIN length - one rule for every screen and route (wave-2 QA D-17).
 *
 * Quick-PIN login said 4-6 digits while Add Staff, Edit Staff and the time
 * clock took exactly 4, so a staff member could sign in with a PIN the time
 * clock then refused. The rule now:
 *   - a PIN is SET (add staff, edit staff, reset PIN) as exactly 4 digits,
 *     like Table Captain;
 *   - a PIN is ENTERED (Quick-PIN login, PIN unlock, time clock) as 4 to 6
 *     digits, so a PIN set before this rule still works everywhere. Staff PINs
 *     are stored as bcrypt hashes, so their lengths cannot be read back to
 *     prove none are longer than 4.
 * Pure, client-safe.
 */
export const STAFF_PIN_SET_RE = /^\d{4}$/;
export const STAFF_PIN_ENTRY_RE = /^\d{4,6}$/;
export const STAFF_PIN_SET_MESSAGE = 'PIN Must Be Exactly 4 Digits';
export const STAFF_PIN_ENTRY_MESSAGE = 'Enter Your 4-Digit Staff PIN';
export const STAFF_PIN_ENTRY_MAX = 6;

export function isSettableStaffPin(pin) {
  return STAFF_PIN_SET_RE.test(String(pin ?? '').trim());
}

export function isEnterableStaffPin(pin) {
  return STAFF_PIN_ENTRY_RE.test(String(pin ?? '').trim());
}
