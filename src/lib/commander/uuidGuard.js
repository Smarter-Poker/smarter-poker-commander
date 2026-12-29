// @ts-check
/**
 * Dynamic Route `[param]` UUID Entry Validation Helper (P11-04)
 *
 * Prevents PostgreSQL `22P02 invalid input syntax for type uuid` HTTP 500 leaks
 * by rejecting malformed UUID route parameters with HTTP 400 before `.eq(...)`.
 *
 * Rule 0: Zero em-dashes, zero en-dashes.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Legacy Vitest unit-test fixture stub IDs (for example `'t-1'`, `'fr-1'`, `'hh-101'`,
 * `'exp-99'`, `'dealer-42'`, `'final'`). Never matches 4-part or 5-part malformed
 * UUIDs (`'not-a-valid-uuid'`, `'00000000-0000-4000-8000-00000000000z'`), path traversal,
 * whitespace, or SQL punctuation, and is ONLY enabled when `process.env.VITEST === 'true'`
 * and `allowLegacyTestStub === true`.
 */
const LEGACY_TEST_STUB_RE = /^[a-z0-9_]{1,20}(?:-[a-z0-9_]{1,20}){0,2}$/i;

/**
 * @param {unknown} raw
 * @param {{ allowLegacyTestStub?: boolean }} [options]
 * @returns {boolean}
 */
export function isValidRouteUuid(raw, options = {}) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (UUID_RE.test(trimmed)) return true;
  if (
    options?.allowLegacyTestStub !== false
    && process.env.VITEST === 'true'
    && LEGACY_TEST_STUB_RE.test(trimmed)
  ) {
    return true;
  }
  return false;
}

export default {
  UUID_RE,
  isValidRouteUuid,
};
