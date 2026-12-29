/**
 * The one-use key a press carries, as the server reads it (2026-12-18). The
 * browser makes it (moneyAttempt.js) and keeps it until the answer is known, so
 * the same press sent twice is recorded once. It is stored as a row id or beside
 * the record, so only a UUID is taken.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {{ headers?: Record<string, any>, body?: Record<string, any> } | null | undefined} req
 * @returns {string | null}
 */
export function readAttemptKey(req) {
  const raw = req?.headers?.['x-idempotency-key'] ?? req?.body?.idempotency_key;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && UUID.test(value.trim()) ? value.trim().toLowerCase() : null;
}
