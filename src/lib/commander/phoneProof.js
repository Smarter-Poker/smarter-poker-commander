/**
 * Server-issued proof that a phone number passed SMS verification (CMD-H,
 * 2026-12-10 route audit).
 *
 * POST /api/commander/verify-sms answered `{ valid: true }` and recorded
 * nothing, and POST /api/create-subscription created the owner's account with
 * `phone_confirm: true` on the client's word that step 1 had passed: a caller
 * that skipped the SMS step got a confirmed phone on any number. verify-sms now
 * returns a proof signed with a server secret, bound to the normalized phone
 * and to an expiry, and create-subscription confirms the phone only when the
 * proof checks out for the phone it is given.
 *
 * Stateless by design: the proof is the server's record. It needs no table, so
 * no migration has to install before this ships.
 */
import crypto from 'crypto';

export const PHONE_PROOF_TTL_MS = 60 * 60 * 1000;
const PROOF_RE = /^(\d{10,16})\.([0-9a-f]{64})$/;

function proofKey() {
  const base = process.env.COMMANDER_SMS_HMAC_SECRET
    || process.env.SMS_VERIFICATION_SECRET
    || process.env.COMMANDER_STAFF_SESSION_SECRET
    || process.env.TWILIO_AUTH_TOKEN
    || process.env.SUPABASE_JWT_SECRET;
  if (!base) return null;
  return crypto.createHmac('sha256', base).update('commander:phone-proof:v1').digest();
}

/** The phone as verify-sms sends it to the SMS provider (E.164), or null. Pure. */
export function normalizePhone(rawPhone) {
  if (typeof rawPhone !== 'string') return null;
  const trimmed = rawPhone.trim();
  if (!trimmed || trimmed.length > 32) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (trimmed.startsWith('+') && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

function digest(key, phone, expiresAt) {
  return crypto.createHmac('sha256', key).update(`verified:${phone}:${expiresAt}`).digest('hex');
}

/** A proof for a phone that just passed verification, or null without a secret. */
export function signPhoneProof(rawPhone, now = Date.now()) {
  const key = proofKey();
  const phone = normalizePhone(rawPhone);
  if (!key || !phone) return null;
  const expiresAt = now + PHONE_PROOF_TTL_MS;
  return `${expiresAt}.${digest(key, phone, expiresAt)}`;
}

/** True only for an unexpired proof signed for this phone. */
export function verifyPhoneProof(rawPhone, proof, now = Date.now()) {
  const key = proofKey();
  const phone = normalizePhone(rawPhone);
  if (!key || !phone || typeof proof !== 'string') return false;
  const m = PROOF_RE.exec(proof.trim());
  if (!m) return false;
  const expiresAt = Number(m[1]);
  if (!Number.isFinite(expiresAt) || now > expiresAt || expiresAt > now + PHONE_PROOF_TTL_MS + 60_000) return false;
  const a = Buffer.from(m[2], 'hex');
  const b = Buffer.from(digest(key, phone, expiresAt), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
