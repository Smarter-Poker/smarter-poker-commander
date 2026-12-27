/**
 * Cryptographic Physical-Presence & Day-2 Chip-Bag Tamper-Seal Contracts (P3-27, P3-28).
 *
 * 1. Rotating 5-Minute Table-Presence HMAC QR (`TBLPRES1.<venueId>.<tableNumber>.<bucket>.<hmac24>`):
 *    Displayed on `/commander/tablet/[tableNumber]` and verified server-side on
 *    in-seat mobile requests (table transfer, chip runner, meal order) so off-premise
 *    patrons holding old photos of static table stickers cannot spoof table calls.
 *
 * 2. Day-2 Chip-Bag Tamper-Seal QR (`BAG1.<entryId>.<chips>.<serial>.<day>.<hmac24>`):
 *    Printed on end-of-flight thermal bag slips (`bag-and-tag.js`) and scanned on
 *    Day-2 unbagging (`resume-day.js`) so altered chip counts or swapped bags fail closed.
 */
import crypto from 'node:crypto';

export const TABLE_PRESENCE_PREFIX = 'TBLPRES1';
export const TABLE_PRESENCE_WINDOW_MS = 300_000; // 5 minutes
export const BAG_SEAL_PREFIX = 'BAG1';

function computeHmac24(secret, canonical) {
  const key = String(secret || '').trim();
  if (key.length < 16) {
    throw new Error('Cryptographic Signing Secret (>= 16 Chars) Is Required');
  }
  return crypto
    .createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(canonical, 'utf8')
    .digest('hex')
    .slice(0, 24);
}

function timingSafeHexMatch(expectedHex, candidateHex) {
  const a = String(expectedHex || '').toLowerCase();
  const b = String(candidateHex || '').toLowerCase();
  if (!a || a.length !== b.length || !/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function computePresenceBucket(nowMs = Date.now(), windowMs = TABLE_PRESENCE_WINDOW_MS) {
  const safeWindow = Math.max(30_000, Math.trunc(Number(windowMs) || TABLE_PRESENCE_WINDOW_MS));
  return Math.floor(Math.max(0, Math.trunc(Number(nowMs) || Date.now())) / safeWindow);
}

export function mintTablePresenceToken({
  venueId,
  tableNumber,
  secret,
  nowMs = Date.now(),
  windowMs = TABLE_PRESENCE_WINDOW_MS,
} = {}) {
  const vId = Number(venueId);
  const tNum = Number(tableNumber);
  if (!Number.isInteger(vId) || vId <= 0) {
    throw new Error('Valid Positive Integer venueId Is Required');
  }
  if (!Number.isInteger(tNum) || tNum <= 0) {
    throw new Error('Valid Positive Integer tableNumber Is Required');
  }
  const safeWindow = Math.max(30_000, Math.trunc(Number(windowMs) || TABLE_PRESENCE_WINDOW_MS));
  const bucket = computePresenceBucket(nowMs, safeWindow);
  const canonical = `${TABLE_PRESENCE_PREFIX}|${vId}|${tNum}|${bucket}`;
  const sig = computeHmac24(secret, canonical);
  return {
    token: `${TABLE_PRESENCE_PREFIX}.${vId}.${tNum}.${bucket}.${sig}`,
    bucket,
    venueId: vId,
    tableNumber: tNum,
    expiresAtMs: (bucket + 1) * safeWindow,
  };
}

export function verifyTablePresenceToken(
  token,
  {
    venueId,
    tableNumber = null,
    secret,
    nowMs = Date.now(),
    windowMs = TABLE_PRESENCE_WINDOW_MS,
    toleranceWindows = 1,
  } = {}
) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 5 || parts[0] !== TABLE_PRESENCE_PREFIX) {
    return { valid: false, reason: 'invalid_format' };
  }
  const parsedVenue = Number(parts[1]);
  const parsedTable = Number(parts[2]);
  const parsedBucket = Number(parts[3]);
  const candidateSig = parts[4];

  if (
    !Number.isInteger(parsedVenue) ||
    parsedVenue <= 0 ||
    !Number.isInteger(parsedTable) ||
    parsedTable <= 0 ||
    !Number.isInteger(parsedBucket) ||
    parsedBucket < 0
  ) {
    return { valid: false, reason: 'invalid_claims' };
  }

  if (venueId != null && Number(venueId) !== parsedVenue) {
    return { valid: false, reason: 'venue_mismatch' };
  }
  if (tableNumber != null && Number(tableNumber) !== parsedTable) {
    return { valid: false, reason: 'table_mismatch' };
  }

  const currentBucket = computePresenceBucket(nowMs, windowMs);
  const tol = Math.max(0, Math.min(3, Math.trunc(Number(toleranceWindows) ?? 1)));
  if (Math.abs(currentBucket - parsedBucket) > tol) {
    return { valid: false, reason: 'token_expired' };
  }

  let expectedSig;
  try {
    expectedSig = computeHmac24(
      secret,
      `${TABLE_PRESENCE_PREFIX}|${parsedVenue}|${parsedTable}|${parsedBucket}`
    );
  } catch {
    return { valid: false, reason: 'secret_unavailable' };
  }

  if (!timingSafeHexMatch(expectedSig, candidateSig)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return {
    valid: true,
    venueId: parsedVenue,
    tableNumber: parsedTable,
    bucket: parsedBucket,
  };
}

function sanitizeBagSerial(serial) {
  const clean = String(serial || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  return clean || 'UNNUMBERED';
}

export function mintDay2BagSealToken({
  tournamentId,
  entryId,
  chipCount,
  bagSerial = 'UNNUMBERED',
  dayNumber = 1,
  secret,
} = {}) {
  const tId = String(tournamentId || '').trim();
  const eId = String(entryId || '').trim();
  const chips = Math.trunc(Number(chipCount));
  const day = Math.max(1, Math.trunc(Number(dayNumber) || 1));
  if (!tId || !eId) {
    throw new Error('tournamentId and entryId are required for Day-2 bag seal');
  }
  if (!Number.isFinite(chips) || chips <= 0) {
    throw new Error('Positive Integer chipCount Is Required For Day-2 Bag Seal');
  }
  const cleanSerial = sanitizeBagSerial(bagSerial);
  const canonical = `${BAG_SEAL_PREFIX}|${tId}|${eId}|${chips}|${cleanSerial}|${day}`;
  const hmac = computeHmac24(secret, canonical);
  return {
    token: `${BAG_SEAL_PREFIX}.${eId}.${chips}.${cleanSerial}.${day}.${hmac}`,
    hmac,
    bagSerial: cleanSerial,
    chipCount: chips,
    dayNumber: day,
  };
}

export function verifyDay2BagSealToken(
  token,
  {
    tournamentId,
    expectedEntryId = null,
    expectedChips = null,
    expectedBagSerial = null,
    secret,
  } = {}
) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 6 || parts[0] !== BAG_SEAL_PREFIX) {
    return { valid: false, reason: 'invalid_format' };
  }
  const [, entryId, chipsStr, serialRaw, dayStr, candidateSig] = parts;
  const chips = Number(chipsStr);
  const dayNumber = Number(dayStr);
  const tId = String(tournamentId || '').trim();

  if (!tId || !entryId || !Number.isInteger(chips) || chips <= 0 || !Number.isInteger(dayNumber) || dayNumber < 1) {
    return { valid: false, reason: 'invalid_claims' };
  }
  if (expectedEntryId && String(expectedEntryId).trim() !== entryId) {
    return { valid: false, reason: 'entry_mismatch' };
  }
  if (expectedChips != null && Number(expectedChips) !== chips) {
    return { valid: false, reason: 'chip_count_tampered' };
  }
  const cleanSerial = sanitizeBagSerial(serialRaw);
  if (expectedBagSerial && sanitizeBagSerial(expectedBagSerial) !== cleanSerial) {
    return { valid: false, reason: 'bag_serial_mismatch' };
  }

  let expectedSig;
  try {
    expectedSig = computeHmac24(
      secret,
      `${BAG_SEAL_PREFIX}|${tId}|${entryId}|${chips}|${cleanSerial}|${dayNumber}`
    );
  } catch {
    return { valid: false, reason: 'secret_unavailable' };
  }

  if (!timingSafeHexMatch(expectedSig, candidateSig)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return {
    valid: true,
    entryId,
    chipCount: chips,
    bagSerial: cleanSerial,
    dayNumber,
    hmac: expectedSig,
  };
}
