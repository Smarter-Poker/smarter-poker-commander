/**
 * Optimistic Concurrency (Compare-And-Swap on `updated_at`) Helper.
 *
 * Enforces optional `expected_updated_at` checks on manager config writes
 * (promotions, comp rates, TV schedules) so two managers editing the same
 * record simultaneously cannot silently overwrite one another.
 */

export const CONCURRENT_MODIFICATION_CODE = 'CONCURRENT_MODIFICATION';
export const CONCURRENT_MODIFICATION_ERROR =
  'Modified By Another Manager. Reload To Avoid Overwriting.';

/** Normalize an optional `expected_updated_at` value from request body/headers. */
export function readExpectedUpdatedAt(body, headers) {
  const raw =
    body && typeof body === 'object' && body.expected_updated_at !== undefined
      ? body.expected_updated_at
      : headers?.['x-expected-updated-at'];
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  return trimmed ? trimmed : null;
}

/** Compare stored `updated_at` against caller's `expected_updated_at`. */
export function timestampsMatch(actual, expected) {
  if (!expected) return true;
  if (!actual) return false;
  const aMs = Date.parse(String(actual));
  const eMs = Date.parse(String(expected));
  if (Number.isFinite(aMs) && Number.isFinite(eMs)) {
    return aMs === eMs;
  }
  return String(actual).trim() === String(expected).trim();
}

/** Produce an ISO timestamp strictly advancing past `previous` when present. */
export function nextUpdatedAt(previous) {
  let nowMs = Date.now();
  const prevMs = previous ? Date.parse(String(previous)) : NaN;
  if (Number.isFinite(prevMs) && nowMs <= prevMs) {
    nowMs = prevMs + 1;
  }
  return new Date(nowMs).toISOString();
}

/** Respond with HTTP 409 CONCURRENT_MODIFICATION. */
export function sendConcurrentModification(res, currentUpdatedAt = null) {
  return res.status(409).json({
    success: false,
    code: CONCURRENT_MODIFICATION_CODE,
    error: CONCURRENT_MODIFICATION_ERROR,
    current_updated_at: currentUpdatedAt || null,
  });
}

const optimisticConcurrency = {
  CONCURRENT_MODIFICATION_CODE,
  CONCURRENT_MODIFICATION_ERROR,
  readExpectedUpdatedAt,
  timestampsMatch,
  nextUpdatedAt,
  sendConcurrentModification,
};
export default optimisticConcurrency;
