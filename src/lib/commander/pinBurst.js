/**
 * Fast typing is not a card scan (2026-12-18).
 *
 * Keys under 180 ms apart are treated as a hardware scan, and the PIN pad
 * dropped every digit of one, so a PIN typed at normal number-pad speed lost
 * its last digits. A scan is recognizable: it holds a letter or symbol, or more
 * digits than a PIN has. Until then the digits count; when it proves to be a
 * scan, what it typed is taken back.
 */
export function createPinBurst(length = 4) {
  let base = '';
  let scan = false;
  return {
    /** Returns the digits to show, or null to leave the key to the caller. */
    read(key, digits, burst) {
      if (!burst) { base = digits; scan = false; }
      const typed = key.length === 1;
      if (burst && !scan && typed && (!/\d/.test(key) || digits.length >= length)) { scan = true; return base; }
      if (burst && scan) return digits;
      return typed && /\d/.test(key) && digits.length < length ? digits + key : null;
    },
  };
}
