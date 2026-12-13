/**
 * RELAY TICKET - how Commander and the World Hub prove a server-to-server
 * request is the other one's, without either holding a copy of the other's
 * secrets. Same idea as src/lib/probe/ticket.js (signed with
 * SUPABASE_JWT_SECRET, the one secret both projects hold by construction),
 * with two additions: the PURPOSE is part of the signature, so a ticket
 * minted for one relay cannot be replayed at another, and so is a digest of
 * the BODY, so a captured ticket cannot carry a different message.
 *
 * Format: `r1.<unix ms>.<hex hmac-sha256(secret, "<purpose>|<ms>|<sha256(body)>")>`.
 * Valid for +-5 minutes. Pure functions. The SAME file lives in the World Hub
 * at src/lib/relayTicket.js and both repos pin one test vector.
 */
import crypto from 'crypto';

export const RELAY_TICKET_MAX_SKEW_MS = 5 * 60 * 1000;
export const RELAY_PURPOSE_EMAIL = 'commander-email';
export const RELAY_PURPOSE_SMS = 'commander-sms';
export const RELAY_PURPOSE_WEEKLY_REPORT = 'commander-weekly-owner-report';
export const RELAY_PURPOSE_BILLING = 'commander-billing';
export const RELAY_PURPOSE_BILLING_EVENT = 'commander-billing-event';

export function relayBodyDigest(body) {
  return crypto.createHash('sha256').update(String(body == null ? '' : body)).digest('hex');
}

function sign(secret, purpose, ts, body) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(`${purpose}|${ts}|${relayBodyDigest(body)}`)
    .digest('hex');
}

export function mintRelayTicket(secret, purpose, body = '', now = Date.now()) {
  if (!secret) throw new Error('mintRelayTicket: secret required');
  if (!purpose) throw new Error('mintRelayTicket: purpose required');
  const ts = Math.floor(Number(now));
  return `r1.${ts}.${sign(secret, purpose, ts, body)}`;
}

/** Returns { ok: true, ts } or { ok: false, reason }. Never throws on garbage. */
export function verifyRelayTicket(ticket, secret, purpose, body = '', now = Date.now(), maxSkewMs = RELAY_TICKET_MAX_SKEW_MS) {
  if (!secret) return { ok: false, reason: 'no_secret' };
  if (!purpose) return { ok: false, reason: 'no_purpose' };
  const m = /^r1\.(\d{1,16})\.([0-9a-f]{64})$/.exec(String(ticket || ''));
  if (!m) return { ok: false, reason: 'malformed' };
  const ts = Number(m[1]);
  if (Math.abs(Number(now) - ts) > maxSkewMs) return { ok: false, reason: 'expired' };
  const expected = Buffer.from(sign(secret, purpose, ts, body), 'hex');
  const presented = Buffer.from(m[2], 'hex');
  if (expected.length !== presented.length || !crypto.timingSafeEqual(expected, presented)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true, ts };
}
