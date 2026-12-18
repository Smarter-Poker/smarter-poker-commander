/**
 * Expired member ID, decided on the server by the venue's calendar day
 * (2026-12-18).
 *
 * WHY: the member page decided "ID Expired" with the browser's own date
 * (isIsoDateInPast in idSecurityConfig.js), and the cashier carried
 * `id_expiry` into its selected player but never compared it with anything,
 * so the cage had no expired-ID warning at all. A device in another time zone
 * (or with a wrong clock) also disagreed with the room near midnight. The
 * member payloads now carry `id_expired`, computed here from the venue's
 * time zone, the same calendar day pages/api/members/index.js uses for its
 * missing-ID filter (businessDateKey(now, venueTz, 0)).
 *
 * `id_expired` is added only to a row that still carries `id_expiry` after
 * the role filter (memberPrivacy.js): a role that may not see the expiry
 * date does not learn it through the flag either.
 */
import { businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True when idExpiry (YYYY-MM-DD or an ISO timestamp) is before todayKey (YYYY-MM-DD). */
export function isIdExpired(idExpiry, todayKey) {
  if (idExpiry === null || idExpiry === undefined || idExpiry === '') return false;
  const exp = String(idExpiry).trim().slice(0, 10);
  const today = String(todayKey || '').trim();
  if (!DATE_KEY_RE.test(exp) || !DATE_KEY_RE.test(today)) return false;
  return exp < today;
}

/**
 * The row with `id_expired` set, when the row carries `id_expiry` (even null).
 * Returns the input unchanged otherwise. Never mutates.
 */
export function withIdExpired(row, todayKey) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  if (!Object.prototype.hasOwnProperty.call(row, 'id_expiry')) return row;
  return { ...row, id_expired: isIdExpired(row.id_expiry, todayKey) };
}

/**
 * The venue's calendar day (YYYY-MM-DD). An ID document expires on a calendar
 * date, so the business-day rollover hour is deliberately not applied (a 4 AM
 * rollover must not keep an ID valid for four hours after it expired); this
 * is the same day pages/api/members/index.js uses. The lookup never throws:
 * it falls back to the default zone.
 */
export async function venueTodayKey(client, venueId, now = new Date()) {
  const { timeZone } = await fetchVenueBusinessContext(client, venueId);
  return businessDateKey(now, timeZone, 0);
}

export default { isIdExpired, withIdExpired, venueTodayKey };
