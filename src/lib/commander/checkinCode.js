/**
 * Tournament check-in codes (2026-12-14, Phase 6).
 *
 * A player who pre-registers online (an entry with registration_method 'app'
 * and no payment yet) shows this code as a QR at the cage. The cashier scans it,
 * the registration form fills in, and taking the buy-in converts that unpaid
 * online entry into a paid one.
 *
 * The code names one entry and is signed, so it cannot be forged or edited to
 * point at another player, and nothing needs to be stored to check it:
 *   pc1.<entry uuid>.<first 32 hex of HMAC-SHA256(secret, "commander-checkin:" + entry uuid)>
 * It carries no personal data. It is only useful to staff of the event's own
 * room, who could find the same entry by name anyway.
 */
import crypto from 'crypto';

const PREFIX = 'pc1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^pc1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{32})$/i;

function sig(secret, entryId) {
  return crypto.createHmac('sha256', secret).update(`commander-checkin:${String(entryId).toLowerCase()}`).digest('hex').slice(0, 32);
}

export function checkinSecret() {
  return process.env.SUPABASE_JWT_SECRET || null;
}

export function mintCheckinCode(entryId, secret = checkinSecret()) {
  if (!secret || !UUID_RE.test(String(entryId || ''))) return null;
  return `${PREFIX}.${String(entryId).toLowerCase()}.${sig(secret, entryId)}`;
}

/** The entry id the code names, or null when it is not a valid code. */
export function verifyCheckinCode(code, secret = checkinSecret()) {
  if (!secret) return null;
  const m = CODE_RE.exec(String(code || '').trim());
  if (!m) return null;
  const expected = Buffer.from(sig(secret, m[1]));
  const given = Buffer.from(m[2].toLowerCase());
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  return m[1].toLowerCase();
}

/** Metadata keys that mean the seat is already covered without cash at the cage. */
export const COVERED_SEAT_MARKERS = Object.freeze([
  'satellite_seat_awarded', 'satellite_voucher_code', 'voucher_code', 'source_satellite_id', 'satellite_source_tournament_id',
]);

export function hasCoveredSeatMarker(entry) {
  const m = entry?.metadata || {};
  return COVERED_SEAT_MARKERS.some((k) => m[k] !== undefined && m[k] !== null && m[k] !== false && m[k] !== '');
}

/** Paid at the cage, or the seat was won / vouchered (a satellite seat is never charged again). */
export function isEntryPaid(entry) {
  return Boolean(entry?.payment_method || entry?.cashier_staff_id || entry?.metadata?.cage_registered_at || hasCoveredSeatMarker(entry));
}

/**
 * A player's OWN online sign-up the cage has not taken money for yet: the only
 * kind of entry the cage converts when it takes the buy-in. It must carry the
 * stamp the online sign-up writes (metadata.self_registered_at); anything else
 * that merely looks unpaid (a satellite seat, a voucher, an older entry) is
 * left alone and the cage answers Already Registered, as before.
 */
export function isUnpaidSelfRegistration(entry) {
  return Boolean(entry && entry.player_id && entry.metadata?.self_registered_at && !isEntryPaid(entry)
    && ['registered', 'alternate'].includes(entry.status));
}
