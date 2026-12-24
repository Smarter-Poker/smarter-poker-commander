/**
 * Home Game trust and safety refusals from the database, as client errors
 * (2026-12-17).
 *
 * Migration 20261217152914_home_game_trust_safety.sql (World Hub) makes the
 * database refuse four things with RAISE EXCEPTION '<CODE>' USING ERRCODE
 * 'P0001', DETAIL and HINT:
 *   HOST_TERMS_REQUIRED       creating a group before accepting the host terms
 *   LISTING_TEXT_NOT_ALLOWED  a name, tagline or description offering a rake,
 *                             house cut or fee (DETAIL names the problem)
 *   AGE_CONFIRMATION_REQUIRED joining or requesting a seat before confirming age
 *   RATE_LIMITED              the daily allowance is spent (DETAIL is the kind)
 * and the older onboarding gate (fn_hg_require_onboarded_on_write) refuses with
 *   ONBOARDING_REQUIRED       a write by an account with neither onboarding nor a
 *                             current terms or age acceptance (2026-12-18: the
 *                             join route answered it with HTTP 500)
 * PostgREST hands these to the route as { code: 'P0001', message: '<CODE>',
 * details, hint }. The routes threw them, so the player saw HTTP 500 and
 * "Internal Server Error" for a refusal they could act on. Every Home Games
 * route maps them here, so the same refusal reads the same everywhere:
 *   { success: false, error: '<CODE>', details: <DETAIL or null>, message: <HINT or null> }
 * Pinned by tests/unit/homeGamesTrustDbError.test.js and the error_codes
 * section of tests/contracts/home-games-hub-contract.json.
 */
export const TRUST_DB_ERRORS = Object.freeze({
  HOST_TERMS_REQUIRED: 403,
  LISTING_TEXT_NOT_ALLOWED: 400,
  AGE_CONFIRMATION_REQUIRED: 403,
  RATE_LIMITED: 429,
  ONBOARDING_REQUIRED: 403,
});

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null);

/** The client response for a trust refusal, or null when `error` is not one. */
export function mapTrustDbError(error) {
  if (!error || typeof error !== 'object') return null;
  // The code is the whole RAISE text; a message that merely mentions a code
  // (a wrapped or translated error) is not trusted as one.
  const code = String(error.message || '').trim();
  const status = Object.prototype.hasOwnProperty.call(TRUST_DB_ERRORS, code) ? TRUST_DB_ERRORS[code] : null;
  if (!status) return null;
  return { status, body: { success: false, error: code, details: text(error.details), message: text(error.hint) } };
}

/** Answer `res` and return true when `error` is a trust refusal; otherwise false. */
export function respondToTrustDbError(res, error) {
  const mapped = mapTrustDbError(error);
  if (!mapped) return false;
  res.status(mapped.status).json(mapped.body);
  return true;
}
