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

/** Paid at the cage: the same test the entries route uses for comp minting. */
export function isEntryPaid(entry) {
  return Boolean(entry?.payment_method || entry?.cashier_staff_id || entry?.metadata?.cage_registered_at);
}

/** An online self-registration the cage has not taken money for yet. */
export function isUnpaidSelfRegistration(entry) {
  return Boolean(entry && entry.player_id && !isEntryPaid(entry)
    && ['registered', 'alternate'].includes(entry.status));
}
