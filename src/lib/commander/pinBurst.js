/**
 * Fast typing is not a card scan (2026-12-18).
 *
 * Keys under 180 ms apart are treated as a hardware scan, and the PIN pad
 * dropped every digit of one, so a PIN typed at normal number-pad speed lost
 * its last digits. A scan is recognizable: it holds a letter or symbol, or more
 * digits than a PIN has. Until then the digits count; when it proves to be a
 * scan, what it typed is taken back. The burst is reported from the second key
 * on, so a first key that is not a digit (the M of M1010) is remembered.
 */
export function createPinBurst(length = 4) {
  let base = '';
  let scan = false;
  return {
    /** Returns the digits to show, or null to leave the key to the caller. */
    read(key, digits, burst) {
      const typed = key.length === 1;
      if (!burst && typed) { base = digits; scan = !/\d/.test(key); }
      if (burst && !scan && typed && (!/\d/.test(key) || digits.length >= length)) { scan = true; return base; }
      if (burst && scan) return digits;
      return typed && /\d/.test(key) && digits.length < length ? digits + key : null;
    },
  };
}
