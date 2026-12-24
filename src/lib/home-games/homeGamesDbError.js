/**
 * EVERY HOME GAMES DATABASE REFUSAL IS A CLIENT ANSWER, NEVER A 500 (2026-12-18).
 *
 * The Home Games database refuses with RAISE EXCEPTION '<UPPER_CODE>' (about
 * 300 codes across the Home Games migrations). Routes mapped only the codes
 * someone had listed, and threw the rest, so an unlisted refusal reached the
 * player as HTTP 500. On 2026-12-17 that hid ONBOARDING_REQUIRED from every
 * new account's join for eight months. This is the one mapper every Home
 * Games route calls before it answers 500:
 *   1. the trust refusals (trustDbError.js), with the contract body;
 *   2. the membership refusals (membershipRpcError.js), with their own words;
 *   3. a second open game on a group's date (the partial unique index
 *      uq_commander_home_games_one_active_per_group_per_date), by name;
 *   4. any other refusal whose whole message is an UPPER_CODE and whose
 *      SQLSTATE is a raised one (P0001, P0002, 42501, 22023, 23514), answered
 *      with the contract body { success, error, details, message } and a
 *      status read from the code's shape.
 * A genuine server fault (a lost connection, a syntax error, a missing
 * relation) has neither, so it still answers 500.
 * Pinned by tests/unit/homeGamesDbError.law.test.js, which runs every code the
 * Home Games migrations raise through this mapper and requires every route's
 * 500 to be preceded by it.
 */
import { mapTrustDbError } from './trustDbError';
import { mapMembershipRpcError } from './membershipRpcError';

// One open game per group and date. A 23505 says only "duplicate key", so the
// constraint name is what tells a taken date from a membership race: until
// 2026-12-22 every 23505 was answered as a membership conflict, and a host
// adding a second game that night was told their membership had changed.
export const ONE_GAME_PER_DATE = 'uq_commander_home_games_one_active_per_group_per_date';
export const DATE_CONFLICT_MESSAGE = 'This Group Already Has A Game On That Date. Choose Another Date Or Open The Existing Game.';
export function isGameDateConflict(error) {
  return error?.code === '23505'
    && [error.message, error.details, error.constraint].some((part) => typeof part === 'string' && part.includes(ONE_GAME_PER_DATE));
}

const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const RAISED = new Set(['P0001', 'P0002', '42501', '22023', '23514']);
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null);

/** The client status a refusal code reads as. */
export function statusForRefusal(code, sqlstate) {
  if (/^(UNAUTHORIZED|UNAUTHENTICATED|AUTH_REQUIRED|SIGN_IN_REQUIRED|AUTH_MISMATCH)$/.test(code)) return 401;
  if (/^RATE_LIMIT|_QUOTA_EXCEEDED$|^LIMIT_REACHED$|^INVITATION_LIMIT$|^WAIT_A_MINUTE$/.test(code)) return 429;
  if (sqlstate === 'P0002' || /(_NOT_FOUND|_UNAVAILABLE)$|^UNAVAILABLE$/.test(code)) return 404;
  if (sqlstate === '42501' || /^(NOT_|FORBIDDEN$|BANNED$)|_ONLY(_[A-Z]+)?$|_REQUIRED$|_FORBIDDEN$|^MEMBERS_ONLY$|^PRIVATE_GROUP$|_PAUSED$|_PENDING$/.test(code)) return 403;
  if (sqlstate === '22023' || sqlstate === '23514' || /^(INVALID_|EMPTY_|MISSING_)|_TOO_(LONG|LARGE)$|_OUT_OF_BOUNDS$/.test(code)) return 400;
  return 409;
}

/** { status, body } for a Home Games database refusal, or null for a server fault. */
export function mapHomeGamesDbError(error) {
  if (!error || typeof error !== 'object') return null;
  const trust = mapTrustDbError(error);
  if (trust) return trust;
  if (isGameDateConflict(error)) {
    return { status: 409, body: { success: false, code: 'DATE_CONFLICT', error: DATE_CONFLICT_MESSAGE } };
  }
  // A duplicate on any other named, non-membership constraint is a conflict,
  // but it is not about membership and must not say so.
  const named = error.code === '23505' && /unique constraint "([^"]+)"/.exec(text(error.message) || '')?.[1];
  if (named && !/member|rsvp/i.test(named)) {
    return { status: 409, body: { success: false, code: 'ALREADY_EXISTS', error: 'This Was Already Saved. Refresh And Check Before Trying Again.' } };
  }
  const member = mapMembershipRpcError(error);
  if (member) return { status: member.status, body: { success: false, code: member.code, error: member.error } };
  const code = String(error.message || '').trim();
  if (!CODE.test(code) || !RAISED.has(String(error.code || ''))) return null;
  return {
    status: statusForRefusal(code, String(error.code)),
    body: { success: false, error: code, details: text(error.details), message: text(error.hint) },
  };
}

/** Answer `res` and return true when `error` is a refusal; otherwise false. */
export function respondToHomeGamesDbError(res, error) {
  if (!res || res.headersSent) return false;
  const mapped = mapHomeGamesDbError(error);
  if (!mapped) return false;
  res.status(mapped.status).json(mapped.body);
  return true;
}
