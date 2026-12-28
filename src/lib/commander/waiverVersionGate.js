/**
 * Venue SMS, Club Code & Kiosk Waiver Version Gate Helpers (Phase 2 — Item #3)
 *
 * Pure validation, sanitization, and version comparison utilities for:
 *  - `club_code`: uppercase alphanumeric 2–16 chars
 *  - `twilio_phone_number`: E.164 / 10–15 digit phone number
 *  - `required_waiver_version`: trimmed <= 32 chars
 *  - `club_bylaws_text`: <= 20,000 chars
 *  - `compareWaiverVersions` / `requiresWaiverResign`: semantic & lexicographic
 *    waiver version comparison so bumping `required_waiver_version` (e.g. v1 -> v2,
 *    1.0 -> 1.1, 2026.01 -> 2026.12) prompts patrons to review bylaws and re-sign.
 */

export const CLUB_CODE_RE = /^[A-Z0-9]{2,16}$/;
export const MAX_WAIVER_VERSION_LENGTH = 32;
export const MAX_CLUB_BYLAWS_LENGTH = 20000;

/** @param {unknown} raw */
export function sanitizeClubCode(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Club Code Must Be Uppercase Alphanumeric (2 To 16 Characters)' };
  }
  const normalized = raw.trim().toUpperCase();
  if (!normalized) return { ok: true, value: null };
  if (!CLUB_CODE_RE.test(normalized)) {
    return { ok: false, error: 'Club Code Must Be Uppercase Alphanumeric (2 To 16 Characters)' };
  }
  return { ok: true, value: normalized };
}

/** @param {unknown} raw */
export function sanitizeTwilioPhoneNumber(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { ok: false, error: 'Twilio Phone Number Must Be A Valid E.164 Or 10-15 Digit Number' };
  }
  const str = String(raw).trim();
  if (!str) return { ok: true, value: null };
  if (/[^0-9+\s().-]/.test(str)) {
    return { ok: false, error: 'Twilio Phone Number Must Be A Valid E.164 Or 10-15 Digit Number' };
  }
  const digits = str.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    return { ok: false, error: 'Twilio Phone Number Must Contain 10 To 15 Digits' };
  }
  const normalized = str.startsWith('+')
    ? `+${digits}`
    : digits.length === 10
      ? `+1${digits}`
      : `+${digits}`;
  return { ok: true, value: normalized };
}

/** @param {unknown} raw */
export function sanitizeRequiredWaiverVersion(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Required Waiver Version Must Be A String Up To 32 Characters' };
  }
  const trimmed = raw.replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_WAIVER_VERSION_LENGTH) {
    return { ok: false, error: 'Required Waiver Version Must Be 32 Characters Or Fewer' };
  }
  return { ok: true, value: trimmed };
}

/** @param {unknown} raw */
export function sanitizeClubBylawsText(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Club Bylaws Text Must Be A String Up To 20,000 Characters' };
  }
  const normalized = raw.replace(/\r\n/g, '\n');
  if (normalized.length > MAX_CLUB_BYLAWS_LENGTH) {
    return { ok: false, error: 'Club Bylaws Text Must Be 20,000 Characters Or Fewer' };
  }
  return { ok: true, value: normalized.trim() ? normalized : null };
}

/** @param {unknown} raw */
function parseVersionTokens(raw) {
  const clean = String(raw || '').trim().replace(/^[vV](?=\d)/, '');
  if (!clean) return [];
  return clean.split(/[._-]+/).filter(Boolean).map((seg) => {
    if (/^\d+$/.test(seg)) return { num: Number(seg), raw: seg };
    return { num: null, raw: seg.toLowerCase() };
  });
}

/**
 * Compare two waiver version strings.
 * Returns:
 *   > 0 when `a` exceeds `b`
 *   < 0 when `a` is older than `b`
 *   0 when equivalent
 * @param {unknown} a
 * @param {unknown} b
 */
export function compareWaiverVersions(a, b) {
  const leftRaw = String(a || '').trim();
  const rightRaw = String(b || '').trim();
  if (!leftRaw && !rightRaw) return 0;
  if (leftRaw && !rightRaw) return 1;
  if (!leftRaw && rightRaw) return -1;
  if (leftRaw.toLowerCase() === rightRaw.toLowerCase()) return 0;

  const left = parseVersionTokens(leftRaw);
  const right = parseVersionTokens(rightRaw);
  const len = Math.max(left.length, right.length);

  for (let i = 0; i < len; i += 1) {
    const lt = left[i] || { num: 0, raw: '0' };
    const rt = right[i] || { num: 0, raw: '0' };
    if (lt.num !== null && rt.num !== null) {
      if (lt.num !== rt.num) return lt.num > rt.num ? 1 : -1;
    } else if (lt.raw !== rt.raw) {
      return lt.raw > rt.raw ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Returns true whenever `requiredVersion` is configured and exceeds `signedVersion`.
 * @param {unknown} requiredVersion
 * @param {unknown} signedVersion
 */
export function requiresWaiverResign(requiredVersion, signedVersion) {
  const reqClean = String(requiredVersion || '').trim();
  if (!reqClean) return false;
  const signedClean = String(signedVersion || '').trim();
  if (!signedClean) return true;
  return compareWaiverVersions(reqClean, signedClean) > 0;
}
