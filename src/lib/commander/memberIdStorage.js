/**
 * Private club storage for member ID front/back photographs & signed waivers
 * (2026-12-12 migration 20261212214652_commander_member_id_images;
 *  2026-12-13 migration 20261213162825_commander_member_id_security_waiver_and_prefill).
 *
 * ID photographs and waiver signatures are written exclusively to the private
 * `commander-member-ids` bucket at
 * `<venue_id>/<member_id>/<front|back|waiver>-<uuid>.<jpg|png|webp>` using
 * the service role after staff authentication, role gating, and venue scoping.
 * A restrictive storage policy blocks anon and authenticated unconditionally,
 * and every read streams binary bytes through `/api/members/[id]/id-images`
 * ONLY to Owners & Supervisors holding a short-lived PIN-verified HMAC view
 * token (`X-Id-View-Token`), with `Cache-Control: private, no-store`,
 * `Content-Disposition: inline`, and `X-Content-Type-Options: nosniff`.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { deriveSessionSubkey } from './auth';

export const MEMBER_ID_BUCKET = 'commander-member-ids';
export const MAX_ID_IMAGE_BYTES = 5 * 1024 * 1024;
export const VALID_ID_SIDES = Object.freeze(['front', 'back', 'waiver']);
export const ALLOWED_ID_IMAGE_MIMES = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

const EXT_TO_MIME = Object.freeze({
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
});

const SAFE_MEMBER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const OBJECT_FILENAME_RE = /^(front|back|waiver)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;
const DATA_URL_RE = /^data:([^;,]+);base64,([\s\S]*)$/i;
const BASE64_BODY_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

const ID_VIEW_TOKEN_VERSION = 'v1';
const ID_VIEW_TOKEN_DOMAIN = 'commander-id-view-token-v1:';
const MAX_ID_VIEW_TOKEN_LENGTH = 1024;

/** True when `memberId` is a safe single-segment identifier (UUID or safe slug, no traversal). */
export function isSafeMemberId(memberId) {
  if (typeof memberId !== 'string' && typeof memberId !== 'number') return false;
  return SAFE_MEMBER_ID_RE.test(String(memberId).trim());
}

function resolveIdViewSigningSecret() {
  const dedicated = typeof process.env.COMMANDER_ID_VIEW_SECRET === 'string'
    ? process.env.COMMANDER_ID_VIEW_SECRET.trim()
    : '';
  if (dedicated) return dedicated;
  const internal = typeof process.env.COMMANDER_INTERNAL_SECRET === 'string'
    ? process.env.COMMANDER_INTERNAL_SECRET.trim()
    : '';
  if (internal) return internal;
  try {
    const subkey = deriveSessionSubkey('commander-id-view-token-v1');
    if (subkey && subkey.length > 0) return subkey;
  } catch {
    // Fall through to fail closed when session signing secret is unconfigured
  }
  return null;
}

/**
 * Mint a short-lived HMAC-SHA256 view token bound strictly to
 * `(venueId, staffId, memberId)` plus verifier attribution.
 * Uses `deriveSessionSubkey('commander-id-view-token-v1')` (powered by
 * `COMMANDER_STAFF_SESSION_SECRET`, matching `memberPassToken.js` and
 * `deviceCredential.js`) with optional dedicated secret override, and fails
 * closed (`SIGNING_UNCONFIGURED`) when unconfigured.
 */
export function signIdViewToken({
  venueId,
  staffId,
  verifierId,
  verifierName = '',
  memberId,
  ttlSeconds = 60,
} = {}) {
  const secret = resolveIdViewSigningSecret();
  if (!secret) {
    return { ok: false, code: 'SIGNING_UNCONFIGURED', error: 'ID View Token Signing Secret Is Not Configured' };
  }

  const venue = Number(venueId);
  const safeStaffId = String(staffId ?? '').trim();
  const safeVerifierId = String(verifierId ?? '').trim();
  const safeMemberId = String(memberId ?? '').trim();
  if (!Number.isInteger(venue) || venue <= 0 || !safeStaffId || !safeVerifierId || !isSafeMemberId(safeMemberId)) {
    return { ok: false, code: 'INVALID_INPUT', error: 'Valid Venue, Staff, Verifier, And Member IDs Are Required' };
  }

  const ttl = Math.max(10, Math.min(300, Math.round(Number(ttlSeconds) || 60)));
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + ttl;

  const payload = {
    v: venue,
    s: safeStaffId,
    vf: safeVerifierId,
    vn: String(verifierName || '').trim().slice(0, 120),
    m: safeMemberId,
    iat: nowSec,
    exp: expSec,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', secret)
    .update(`${ID_VIEW_TOKEN_DOMAIN}${payloadB64}`)
    .digest('base64url');

  return {
    ok: true,
    token: `${ID_VIEW_TOKEN_VERSION}.${payloadB64}.${sigB64}`,
    expiresInSeconds: ttl,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

/**
 * Verify a short-lived HMAC-SHA256 ID view token against expected
 * `(venueId, staffId, memberId)` using constant-time comparison.
 * Fails closed (`SIGNING_UNCONFIGURED`) if no signing secret is configured.
 */
export function verifyIdViewToken(token, { venueId, staffId, memberId } = {}) {
  const secret = resolveIdViewSigningSecret();
  if (!secret) {
    return { ok: false, code: 'SIGNING_UNCONFIGURED', error: 'ID View Token Signing Secret Is Not Configured' };
  }

  if (typeof token !== 'string') {
    return { ok: false, code: 'INVALID_TOKEN', error: 'Missing Or Invalid ID View Token' };
  }
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > MAX_ID_VIEW_TOKEN_LENGTH) {
    return { ok: false, code: 'INVALID_TOKEN', error: 'Missing Or Invalid ID View Token' };
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== ID_VIEW_TOKEN_VERSION) {
    return { ok: false, code: 'INVALID_TOKEN', error: 'Invalid ID View Token Format' };
  }
  const [, payloadB64, sigB64] = parts;
  if (!B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { ok: false, code: 'INVALID_TOKEN', error: 'Invalid ID View Token Encoding' };
  }

  const expectedSig = createHmac('sha256', secret)
    .update(`${ID_VIEW_TOKEN_DOMAIN}${payloadB64}`)
    .digest();

  let suppliedSig;
  try {
    suppliedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return { ok: false, code: 'INVALID_SIGNATURE', error: 'Invalid ID View Token Signature' };
  }
  if (suppliedSig.length !== expectedSig.length || !timingSafeEqual(suppliedSig, expectedSig)) {
    return { ok: false, code: 'INVALID_SIGNATURE', error: 'Invalid ID View Token Signature' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, code: 'INVALID_TOKEN', error: 'Malformed ID View Token Payload' };
  }

  const expectedVenue = Number(venueId);
  const expectedStaff = String(staffId ?? '').trim();
  const expectedMember = String(memberId ?? '').trim();

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Number.isInteger(expectedVenue) ||
    Number(parsed.v) !== expectedVenue ||
    !expectedStaff ||
    String(parsed.s || '') !== expectedStaff ||
    !expectedMember ||
    String(parsed.m || '') !== expectedMember ||
    !String(parsed.vf || '').trim()
  ) {
    return { ok: false, code: 'SCOPE_MISMATCH', error: 'ID View Token Does Not Match This Request' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(parsed.exp)) || Number(parsed.exp) <= nowSec) {
    return { ok: false, code: 'EXPIRED', error: 'ID View Token Has Expired' };
  }

  return {
    ok: true,
    venueId: Number(parsed.v),
    staffId: String(parsed.s),
    verifierId: String(parsed.vf),
    verifierName: String(parsed.vn || ''),
    memberId: String(parsed.m),
    exp: Number(parsed.exp),
  };
}

/** True when the buffer starts with the magic signature of the declared raster MIME type. */
export function idImageBytesMatchType(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return false;
  const normalizedMime = String(mime || '').trim().toLowerCase();
  switch (normalizedMime) {
    case 'image/jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return buffer.length >= 8 && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
        buffer.subarray(8, 12).toString('latin1') === 'WEBP'
      );
    default:
      return false;
  }
}

/** Validate and decode a single `{ data, contentType }` ID image input. */
export function normalizeIdImageInput(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Missing Member ID Image Payload' };
  }

  const rawData = typeof input.data === 'string' ? input.data.trim() : '';
  if (!rawData) {
    return { ok: false, error: 'Missing Member ID Image Data' };
  }

  const dataUrlMatch = rawData.match(DATA_URL_RE);
  const dataUrlMime = dataUrlMatch ? dataUrlMatch[1].trim().toLowerCase() : '';
  const declaredMime = String(input.contentType || dataUrlMime).trim().toLowerCase();

  if (!declaredMime) {
    return { ok: false, error: 'Missing Member ID Image Content Type' };
  }
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_ID_IMAGE_MIMES, declaredMime)) {
    return { ok: false, error: 'Invalid Image File Type. Use JPEG, PNG, Or WebP.' };
  }
  if (dataUrlMime && input.contentType && dataUrlMime !== declaredMime) {
    return { ok: false, error: 'Image Data URL Does Not Match Declared Content Type' };
  }

  const base64Body = (dataUrlMatch ? dataUrlMatch[2] : rawData).replace(/\s+/g, '');
  if (!base64Body || base64Body.length % 4 === 1 || !BASE64_BODY_RE.test(base64Body)) {
    return { ok: false, error: 'Invalid Base64 Image Data' };
  }

  const maxBase64Chars = Math.ceil((MAX_ID_IMAGE_BYTES * 4) / 3) + 8;
  if (base64Body.length > maxBase64Chars) {
    return { ok: false, error: 'Image File Too Large. Maximum 5MB Per Side.' };
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'Member ID Image Data Is Empty' };
  }
  if (buffer.length > MAX_ID_IMAGE_BYTES) {
    return { ok: false, error: 'Image File Too Large. Maximum 5MB Per Side.' };
  }
  if (!idImageBytesMatchType(buffer, declaredMime)) {
    return { ok: false, error: 'Image File Contents Do Not Match Declared Type' };
  }

  return {
    ok: true,
    buffer,
    contentType: declaredMime,
    ext: ALLOWED_ID_IMAGE_MIMES[declaredMime],
  };
}

/** Build `<venue_id>/<member_id>/<side>-<uuid>.<ext>` or throw on invalid segments. */
export function memberIdObjectPath(venueId, memberId, side, ext) {
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) {
    throw new Error('Member ID Storage Path Requires A Valid Venue ID');
  }
  const safeMemberId = String(memberId ?? '').trim();
  if (!SAFE_MEMBER_ID_RE.test(safeMemberId)) {
    throw new Error('Member ID Storage Path Requires A Valid Member ID');
  }
  const normalizedSide = String(side ?? '').trim().toLowerCase();
  if (!VALID_ID_SIDES.includes(normalizedSide)) {
    throw new Error('Member ID Storage Path Requires Side Front, Back, Or Waiver');
  }
  const normalizedExt = String(ext ?? '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(EXT_TO_MIME, normalizedExt)) {
    throw new Error('Member ID Storage Path Requires A Supported Image Extension');
  }
  return `${venue}/${safeMemberId}/${normalizedSide}-${randomUUID().toLowerCase()}.${normalizedExt}`;
}

/** True when `storagePath` sits strictly inside `<venueId>/<memberId>/(front|back|waiver)-<uuid>.<ext>`. */
export function isMemberIdObjectPathForVenue(storagePath, venueId, memberId) {
  if (typeof storagePath !== 'string' || !storagePath) return false;
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) return false;
  const safeMemberId = String(memberId ?? '').trim();
  if (!SAFE_MEMBER_ID_RE.test(safeMemberId)) return false;

  const parts = storagePath.split('/');
  if (parts.length !== 3) return false;
  if (parts[0] !== String(venue)) return false;
  if (parts[1] !== safeMemberId) return false;
  return OBJECT_FILENAME_RE.test(parts[2]);
}

/** Derive the exact MIME type from a validated member ID object path extension. */
export function idImageContentTypeForPath(storagePath) {
  if (typeof storagePath !== 'string') return null;
  const ext = storagePath.split('.').pop()?.toLowerCase() || '';
  return Object.prototype.hasOwnProperty.call(EXT_TO_MIME, ext) ? EXT_TO_MIME[ext] : null;
}

/** Upload one member ID side to the private bucket. Never overwrites existing objects. */
export async function uploadMemberIdImage(sb, { venueId, memberId, side, buffer, contentType, ext }) {
  const path = memberIdObjectPath(venueId, memberId, side, ext);
  const { error } = await sb.storage.from(MEMBER_ID_BUCKET).upload(path, buffer, {
    contentType,
    upsert: false,
  });
  if (error) {
    throw new Error(`Member ID Image Could Not Be Stored: ${error.message || error}`);
  }
  return path;
}

/** Download one member ID image object from the private bucket. */
export async function downloadMemberIdImage(sb, path) {
  const { data, error } = await sb.storage.from(MEMBER_ID_BUCKET).download(path);
  if (error || !data) {
    throw new Error(`Member ID Image Could Not Be Read: ${error?.message || 'No Data'}`);
  }
  return data;
}

/** Remove one or more unique non-empty object paths from the private bucket. */
export async function removeMemberIdImages(sb, paths) {
  const unique = [
    ...new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p.trim().length > 0)),
  ];
  if (unique.length === 0) return { removed: 0, error: null };
  if (!sb?.storage || typeof sb.storage.from !== 'function') return { removed: 0, error: null };
  const { error } = await sb.storage.from(MEMBER_ID_BUCKET).remove(unique);
  if (error) return { removed: 0, error };
  return { removed: unique.length, error: null };
}
