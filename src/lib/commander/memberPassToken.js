/**
 * Tamper-Evident Signed Digital Member Pass Tokens (Server-Only)
 *
 * Mints and verifies compact HMAC-SHA256 Digital Member Pass tokens:
 *   mp1.<payload_b64url>.<sig_b64url>
 * (Also verifies legacy `v1.<payload_b64url>.<sig_b64url>` tokens so previously
 * shared phone pass links stay valid until the member's card is rotated, while
 * new tokens never collide with `SIGNED_RECEIPT_TOKEN_RE` `^v1\.`.)
 *
 * Payload schema:
 *   { m: member_id, v: venue_id, cv: card_version }
 *
 * Binding `cv` (card_version) into the signed token ensures that rotating a
 * lost card immediately invalidates any previously shared digital pass link.
 */
import crypto from 'node:crypto';
import { deriveSessionSubkey } from './auth';

export const MEMBER_PASS_VERSION = 'mp1';
export const ACCEPTED_MEMBER_PASS_VERSIONS = Object.freeze(['mp1', 'v1']);
export const MEMBER_PASS_SUBKEY_LABEL = 'member-digital-pass-v1';
export const MEMBER_PASS_ROUTE = '/commander/pass';

const MAX_TOKEN_LENGTH = 512;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function signingKey() {
  try {
    return deriveSessionSubkey(MEMBER_PASS_SUBKEY_LABEL) || null;
  } catch (err) {
    console.warn('[memberPassToken] signing key unavailable:', err?.message || err);
    return null;
  }
}

function normalizeVenueId(venueId) {
  if (venueId === null || venueId === undefined) return null;
  if (typeof venueId === 'number') {
    return Number.isInteger(venueId) && venueId > 0 ? venueId : null;
  }
  const str = String(venueId).trim();
  if (!str || str.length > 64) return null;
  if (/^\d+$/.test(str)) {
    const n = Number(str);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return str;
}

export function createMemberPassToken({ memberId, venueId, cardVersion = 1 } = {}) {
  const m = String(memberId || '').trim();
  const v = normalizeVenueId(venueId);
  const cv = Math.max(1, Math.round(Number(cardVersion) || 1));
  if (!m || m.length > 128 || v === null) return null;

  const key = signingKey();
  if (!key) return null;

  const payloadB64 = Buffer.from(JSON.stringify({ m, v, cv }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(`${MEMBER_PASS_VERSION}.${payloadB64}`).digest('base64url');
  return `${MEMBER_PASS_VERSION}.${payloadB64}.${sig}`;
}

export function verifyMemberPassToken(rawToken) {
  if (typeof rawToken !== 'string') {
    return { valid: false, error: 'Invalid Pass Token' };
  }
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH) {
    return { valid: false, error: 'Invalid Pass Token' };
  }
  const parts = trimmed.split('.');
  const tokenVersion = parts[0];
  if (parts.length !== 3 || !ACCEPTED_MEMBER_PASS_VERSIONS.includes(tokenVersion)) {
    return { valid: false, error: 'Invalid Pass Token Format' };
  }
  const [, payloadB64, sigB64] = parts;
  if (!B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, error: 'Invalid Pass Token Encoding' };
  }

  const key = signingKey();
  if (!key) {
    return { valid: false, reason: 'signing_unavailable', error: 'Pass Verification Unavailable' };
  }

  const expectedSig = crypto
    .createHmac('sha256', key)
    .update(`${tokenVersion}.${payloadB64}`)
    .digest();
  let suppliedSig;
  try {
    suppliedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return { valid: false, error: 'Invalid Pass Signature' };
  }
  if (suppliedSig.length !== expectedSig.length || !crypto.timingSafeEqual(suppliedSig, expectedSig)) {
    return { valid: false, error: 'Invalid Pass Signature' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, error: 'Malformed Pass Payload' };
  }

  const m = String(parsed?.m || '').trim();
  const v = normalizeVenueId(parsed?.v);
  const cv = Math.max(1, Math.round(Number(parsed?.cv) || 1));
  if (!m || v === null) {
    return { valid: false, error: 'Incomplete Pass Payload' };
  }

  return { valid: true, memberId: m, venueId: v, cardVersion: cv };
}

export function buildMemberPassUrl(token, origin = '') {
  if (!token) return '';
  const path = `${MEMBER_PASS_ROUTE}/${encodeURIComponent(token)}`;
  const cleanOrigin = String(origin || '').trim().replace(/\/+$/, '');
  return cleanOrigin ? `${cleanOrigin}${path}` : path;
}

/**
 * Shared helper that mints a card_version-bound signed Digital Member Pass URL
 * matching `/api/members/wallet-pass`. Returns null if signing is unavailable
 * or required member fields are missing.
 */
export function buildMemberDigitalPassUrl(member, origin) {
  if (!member || typeof member !== 'object') return null;
  const cardVersion = Math.max(1, Number(member.card_version) || 1);
  const token = createMemberPassToken({
    memberId: member.id,
    venueId: member.venue_id,
    cardVersion,
  });
  if (!token) return null;
  const resolvedOrigin = origin !== undefined
    ? origin
    : (process.env.NEXT_PUBLIC_COMMANDER_URL || 'https://commander.smarter.poker');
  const url = buildMemberPassUrl(token, resolvedOrigin);
  return url || null;
}
