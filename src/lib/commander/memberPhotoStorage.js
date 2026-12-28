/**
 * Member Photo Privacy Storage Guard (Phase 5 - P5-15)
 *
 * Enforces that ALL club member ID, enrollment, and check-in photographs are
 * stored exclusively in the private `commander-member-ids` bucket (NEVER in the
 * public `player-photos` bucket) and are served only via short-lived signed URLs
 * (`<= 300` seconds) scoped strictly to the owning venue prefix.
 */
import { randomUUID } from 'node:crypto';

export const PRIVATE_MEMBER_PHOTO_BUCKET = 'commander-member-ids';
export const FORBIDDEN_PUBLIC_BUCKETS = Object.freeze([
  'player-photos',
  'public',
  'avatars',
  'club-logos',
]);
export const MAX_SIGNED_URL_TTL_SECONDS = 300;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 120;
export const MAX_MEMBER_PHOTO_BYTES = 5 * 1024 * 1024;

export const ALLOWED_MEMBER_PHOTO_CATEGORIES = Object.freeze([
  'enrollment',
  'checkin',
  'id_front',
  'id_back',
  'waiver',
]);

export const ALLOWED_MEMBER_PHOTO_MIMES = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export class MemberPhotoStorageError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'MemberPhotoStorageError';
    this.code = code;
  }
}

/**
 * Throws MemberPhotoStorageError if `bucket` is not the private
 * `commander-member-ids` bucket.
 */
export function assertPrivateMemberBucket(bucket) {
  const normalized = String(bucket || '').trim().toLowerCase();
  if (!normalized || FORBIDDEN_PUBLIC_BUCKETS.includes(normalized) || normalized !== PRIVATE_MEMBER_PHOTO_BUCKET) {
    throw new MemberPhotoStorageError(
      'FORBIDDEN_PUBLIC_BUCKET',
      `Member photos must use private bucket "${PRIVATE_MEMBER_PHOTO_BUCKET}", never "${normalized || 'empty'}"`,
    );
  }
  return PRIVATE_MEMBER_PHOTO_BUCKET;
}

/**
 * Validates that raw bytes match the claimed raster image MIME type.
 */
export function photoBytesMatchMime(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const hex = buffer.subarray(0, 12).toString('hex');
  if (mime === 'image/jpeg') return hex.startsWith('ffd8ff');
  if (mime === 'image/png') return hex.startsWith('89504e470d0a1a0a');
  if (mime === 'image/webp') {
    return buffer.subarray(0, 4).toString('latin1') === 'RIFF'
      && buffer.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  return false;
}

/**
 * Builds a traversal-safe venue-scoped private storage path:
 * `<venueId>/<memberId>/<category>-<uuid>.<ext>`
 */
export function buildPrivateMemberPhotoPath({
  venueId,
  memberId,
  category = 'enrollment',
  ext = 'jpg',
  fileId = null,
} = {}) {
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) {
    throw new MemberPhotoStorageError('INVALID_VENUE_ID', 'Valid positive venueId is required');
  }
  const safeMember = String(memberId ?? '').trim();
  if (!SAFE_SEGMENT_RE.test(safeMember)) {
    throw new MemberPhotoStorageError('INVALID_MEMBER_ID', 'Invalid memberId path segment');
  }
  const safeCategory = String(category || '').trim().toLowerCase();
  if (!ALLOWED_MEMBER_PHOTO_CATEGORIES.includes(safeCategory)) {
    throw new MemberPhotoStorageError('INVALID_PHOTO_CATEGORY', 'Unsupported member photo category');
  }
  const safeExt = String(ext || '').trim().toLowerCase();
  if (!Object.values(ALLOWED_MEMBER_PHOTO_MIMES).includes(safeExt)) {
    throw new MemberPhotoStorageError('INVALID_PHOTO_EXT', 'Unsupported member photo extension');
  }
  const safeId = fileId ? String(fileId).trim() : randomUUID();
  if (!SAFE_SEGMENT_RE.test(safeId)) {
    throw new MemberPhotoStorageError('INVALID_FILE_ID', 'Invalid file identifier');
  }
  return `${venue}/${safeMember}/${safeCategory}-${safeId}.${safeExt}`;
}

/**
 * Validates that a storage path belongs strictly to `venueId` with zero traversal.
 */
export function isPrivateMemberPhotoPathForVenue(storagePath, venueId) {
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) return false;
  const raw = String(storagePath || '').trim();
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.startsWith('/')) return false;
  const parts = raw.split('/');
  if (parts.length !== 3) return false;
  if (parts[0] !== String(venue)) return false;
  if (!SAFE_SEGMENT_RE.test(parts[1])) return false;
  return /^(enrollment|checkin|id_front|id_back|waiver)-[A-Za-z0-9_-]{1,64}\.(jpg|png|webp)$/i.test(parts[2]);
}

/**
 * Uploads a club member enrollment / check-in / ID photo exclusively to
 * the private `commander-member-ids` bucket.
 */
export async function uploadPrivateMemberPhoto(
  supabase,
  {
    venueId,
    memberId,
    category = 'enrollment',
    buffer,
    contentType = 'image/jpeg',
    bucket = PRIVATE_MEMBER_PHOTO_BUCKET,
  } = {},
) {
  const targetBucket = assertPrivateMemberBucket(bucket);
  const mime = String(contentType || '').trim().toLowerCase();
  const ext = ALLOWED_MEMBER_PHOTO_MIMES[mime];
  if (!ext) {
    throw new MemberPhotoStorageError('UNSUPPORTED_MIME', 'Only JPEG, PNG, and WebP member photos are allowed');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_MEMBER_PHOTO_BYTES) {
    throw new MemberPhotoStorageError('INVALID_PHOTO_SIZE', 'Member photo must be between 1 byte and 5 MB');
  }
  if (!photoBytesMatchMime(buffer, mime)) {
    throw new MemberPhotoStorageError('MAGIC_BYTES_MISMATCH', 'Photo bytes do not match declared MIME type');
  }

  const storagePath = buildPrivateMemberPhotoPath({ venueId, memberId, category, ext });
  const { error } = await supabase.storage.from(targetBucket).upload(storagePath, buffer, {
    contentType: mime,
    upsert: false,
    cacheControl: '0',
  });
  if (error) {
    throw new MemberPhotoStorageError('UPLOAD_FAILED', 'Could not store member photo in private bucket');
  }
  return {
    bucket: targetBucket,
    storagePath,
    contentType: mime,
    sizeBytes: buffer.length,
  };
}

/**
 * Generates a short-lived signed URL (`<= 300s`) for a venue-owned object in
 * `commander-member-ids`. Rejects public buckets, cross-venue paths, and TTLs > 300s.
 */
export async function createShortLivedMemberPhotoUrl(
  supabase,
  {
    venueId,
    storagePath,
    ttlSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
    bucket = PRIVATE_MEMBER_PHOTO_BUCKET,
  } = {},
) {
  const targetBucket = assertPrivateMemberBucket(bucket);
  if (!isPrivateMemberPhotoPathForVenue(storagePath, venueId)) {
    throw new MemberPhotoStorageError('CROSS_VENUE_OR_INVALID_PATH', 'Storage path is outside the authorized venue scope');
  }
  const ttl = Number(ttlSeconds);
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_SIGNED_URL_TTL_SECONDS) {
    throw new MemberPhotoStorageError(
      'INVALID_SIGNED_URL_TTL',
      `Signed URL TTL must be between 1 and ${MAX_SIGNED_URL_TTL_SECONDS} seconds`,
    );
  }
  const safeTtl = Math.floor(ttl);
  const { data, error } = await supabase.storage
    .from(targetBucket)
    .createSignedUrl(storagePath, safeTtl);
  if (error || !data?.signedUrl) {
    throw new MemberPhotoStorageError('SIGNED_URL_FAILED', 'Could not mint short-lived signed URL');
  }
  return {
    bucket: targetBucket,
    storagePath,
    signedUrl: data.signedUrl,
    expiresInSeconds: safeTtl,
    expiresAt: new Date(Date.now() + safeTtl * 1000).toISOString(),
  };
}
