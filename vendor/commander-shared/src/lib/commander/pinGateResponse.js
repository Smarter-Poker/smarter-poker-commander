/**
 * What the PIN gate does with a verify-pin answer (2026-12-08).
 *
 * The gate threw on every non-2xx answer, so a wrong PIN (401) and a rate
 * limit (429) both read "Verification Failed - Try Again": the attempts
 * counter never moved and staff were never told they were being throttled.
 * Its fallback also rendered `data.error` directly, which is an object
 * ({ code, message }) on every verify-pin error.
 *
 * outcome: 'granted' (body carries the staff row), 'wrong_pin' (counts as a
 * failed attempt), 'throttled' (the server's own lockout; not counted), or
 * 'error' (network or server fault; not counted). message is display text.
 */
export function pinGateOutcome(status, body) {
  const b = body && typeof body === 'object' ? body : {};
  const err = b.error;
  const serverMessage = typeof err === 'string' ? err : (err && typeof err.message === 'string' ? err.message : '');
  if (status >= 200 && status < 300 && b.data && b.data.staff) return { outcome: 'granted', message: '' };
  if (status === 429) return { outcome: 'throttled', message: serverMessage || 'Too Many Attempts. Try Again Shortly.' };
  if (status === 401 || status === 403 || status === 404 || (status >= 200 && status < 300)) {
    return { outcome: 'wrong_pin', message: serverMessage };
  }
  if (status === 400) return { outcome: 'error', message: serverMessage || 'Enter A 4-Digit PIN To Continue' };
  return { outcome: 'error', message: 'Verification Failed - Try Again' };
}
