/**
 * Staff PIN rules - single source of truth for every screen and route.
 *
 * Strictly 4 digits ONLY across all PIN creation, reset, and entry surfaces:
 *   - Format: exact 4 numeric digits (/^\d{4}$/). Zero 5- or 6-digit acceptance.
 *   - Weak-PIN guard (validateNewStaffPin / isWeakStaffPin): applied when
 *     creating, changing, or resetting a PIN to block trivial repeated,
 *     sequential, keypad-column, and common default 4-digit codes.
 *   - Entry validation (isEnterableStaffPin): enforces strict 4-digit format
 *     only so an already-saved legacy weak PIN is never locked out at entry.
 * Pure, client-safe.
 */
export const STAFF_PIN_SET_RE = /^\d{4}$/;
export const STAFF_PIN_ENTRY_RE = /^\d{4}$/;
export const STAFF_PIN_ENTRY_MAX = 4;
export const STAFF_PIN_SET_MESSAGE = 'PIN Must Be Exactly 4 Digits';
export const STAFF_PIN_ENTRY_MESSAGE = 'Enter Your 4-Digit Staff PIN';
export const STAFF_PIN_WEAK_MESSAGE = 'Choose A Stronger 4-Digit PIN (Avoid Repeated Or Sequential Digits)';

const REPEATED_DIGIT_RE = /^(\d)\1{3}$/;

export const WEAK_STAFF_PINS = new Set([
  // All identical digits
  '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  // Ascending 4-digit runs
  '0123', '1234', '2345', '3456', '4567', '5678', '6789',
  // Descending 4-digit runs
  '9876', '8765', '7654', '6543', '5432', '4321', '3210',
  // Classic keypad column and common defaults
  '2580', '0852', '1122', '1212', '0001', '1004', '2020', '2024', '2025', '2026',
]);

export function isSettableStaffPin(pin) {
  return STAFF_PIN_SET_RE.test(String(pin ?? '').trim());
}

export function isEnterableStaffPin(pin) {
  return STAFF_PIN_ENTRY_RE.test(String(pin ?? '').trim());
}

export function isWeakStaffPin(pin) {
  const clean = String(pin ?? '').trim();
  if (!STAFF_PIN_SET_RE.test(clean)) return false;
  return REPEATED_DIGIT_RE.test(clean) || WEAK_STAFF_PINS.has(clean);
}

export function validateNewStaffPin(pin) {
  const clean = String(pin ?? '').trim();
  if (!STAFF_PIN_SET_RE.test(clean)) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      error: STAFF_PIN_SET_MESSAGE,
    };
  }
  if (isWeakStaffPin(clean)) {
    return {
      ok: false,
      code: 'WEAK_PIN',
      error: STAFF_PIN_WEAK_MESSAGE,
    };
  }
  return { ok: true };
}
