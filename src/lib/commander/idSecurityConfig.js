/**
 * Venue Member ID Security, Age Gate, Waiver & Retention Policy Config
 *
 * Stored inside `commander_venue_settings.desk_customization.id_security`.
 * Shared by `/api/settings`, `/api/members/pre-check`, `/api/members/enroll`,
 * and `/api/compliance/id-retention-purge`.
 */

import { MAX_WAIVER_TEXT } from './membershipAgreement';
import { businessDateKey, browserTimeZone, isDateKey } from './businessDate';

/** Where a new member signs: the printed form, a screen, or whichever the player prefers. */
export const WAIVER_METHODS = Object.freeze(['both', 'paper', 'screen']);

export const DEFAULT_ID_SECURITY = Object.freeze({
  minimum_age: 21,
  require_front_and_back: true,
  require_waiver_on_enroll: true,
  waiver_method: 'both',
  waiver_version: 'v1',
  waiver_text: '',
  id_retention_days: null,
});

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function validateIdSecurityConfig(raw) {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'ID Security Settings Must Be An Object';
  }

  if (raw.minimum_age !== undefined) {
    const val = raw.minimum_age;
    const n = Number(val);
    if (typeof val === 'boolean' || val === null || val === '' || !Number.isInteger(n) || (n !== 18 && n !== 21)) {
      return 'Minimum Age Must Be 18 Or 21';
    }
  }

  const boolFields = [
    ['require_front_and_back', 'Require Front And Back ID Photos'],
    ['require_waiver_on_enroll', 'Require Signed Waiver On Enrollment'],
  ];
  for (const [field, label] of boolFields) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
      return `${label} Must Be True Or False`;
    }
  }

  if (raw.waiver_method !== undefined && !WAIVER_METHODS.includes(raw.waiver_method)) {
    return 'Signature Method Must Be Paper, Screen, Or Both';
  }

  if (raw.waiver_version !== undefined && raw.waiver_version !== null) {
    if (typeof raw.waiver_version !== 'string') {
      return 'Waiver Version Must Be A String';
    }
    if (raw.waiver_version.trim().length > 32) {
      return 'Waiver Version Must Be 32 Characters Or Fewer';
    }
  }

  if (raw.waiver_text !== undefined && raw.waiver_text !== null) {
    if (typeof raw.waiver_text !== 'string') {
      return 'Waiver Text Must Be A String';
    }
    if (raw.waiver_text.length > MAX_WAIVER_TEXT) {
      return 'Waiver Text Must Be 12,000 Characters Or Fewer';
    }
  }

  if (raw.id_retention_days !== undefined && raw.id_retention_days !== null && raw.id_retention_days !== '') {
    const val = raw.id_retention_days;
    const n = Number(val);
    if (typeof val === 'boolean' || !Number.isInteger(n) || n < 30 || n > 3650) {
      return 'ID Retention Days Must Be Null Or An Integer Between 30 And 3650';
    }
  }

  return null;
}

export function normalizeIdSecurityConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  const parsedAge = Number(src.minimum_age);
  const minimum_age = parsedAge === 18 ? 18 : 21;

  const require_front_and_back = src.require_front_and_back !== false;
  const require_waiver_on_enroll = src.require_waiver_on_enroll !== false;

  const waiver_method = WAIVER_METHODS.includes(src.waiver_method) ? src.waiver_method : 'both';

  const rawVersion = typeof src.waiver_version === 'string' ? src.waiver_version.trim().slice(0, 32) : '';
  const waiver_version = rawVersion || DEFAULT_ID_SECURITY.waiver_version;

  const waiver_text = typeof src.waiver_text === 'string' ? src.waiver_text.slice(0, MAX_WAIVER_TEXT) : '';

  let id_retention_days = null;
  if (src.id_retention_days !== undefined && src.id_retention_days !== null && src.id_retention_days !== '') {
    const parsedDays = Number(src.id_retention_days);
    if (typeof src.id_retention_days !== 'boolean' && Number.isInteger(parsedDays) && parsedDays >= 30 && parsedDays <= 3650) {
      id_retention_days = parsedDays;
    }
  }

  return {
    minimum_age,
    require_front_and_back,
    require_waiver_on_enroll,
    waiver_method,
    waiver_version,
    waiver_text,
    id_retention_days,
  };
}

export function readIdSecurityFromSettings(settingsRow) {
  if (!settingsRow || typeof settingsRow !== 'object') return normalizeIdSecurityConfig(null);
  const nested = settingsRow.desk_customization && typeof settingsRow.desk_customization === 'object'
    ? settingsRow.desk_customization.id_security
    : null;
  return normalizeIdSecurityConfig(nested || settingsRow.id_security);
}

function defaultTodayDateKey() {
  return businessDateKey(new Date(), browserTimeZone()) || businessDateKey();
}

/**
 * Compute exact integer age in years from a `YYYY-MM-DD` date of birth
 * compared against `todayDateKey` (`YYYY-MM-DD`, defaults to local/venue today).
 * Validates real calendar dates via `isDateKey` (rejects e.g. `2005-02-31`).
 * Returns null if `dobStr` or `todayDateKey` is missing or not a valid calendar date.
 */
export function computeAgeYears(dobStr, todayDateKey = defaultTodayDateKey()) {
  if (typeof dobStr !== 'string') return null;
  const cleanDob = dobStr.trim();
  const cleanToday = String(todayDateKey || '').trim();
  if (!isDateKey(cleanDob) || !isDateKey(cleanToday)) return null;
  const dm = ISO_DATE_RE.exec(cleanDob);
  const tm = ISO_DATE_RE.exec(cleanToday);
  if (!dm || !tm) return null;

  const bY = Number(dm[1]);
  const bM = Number(dm[2]);
  const bD = Number(dm[3]);
  const tY = Number(tm[1]);
  const tM = Number(tm[2]);
  const tD = Number(tm[3]);

  let age = tY - bY;
  if (tM < bM || (tM === bM && tD < bD)) {
    age -= 1;
  }
  return age;
}

/** True strictly when a valid `YYYY-MM-DD` calendar date is before `todayDateKey`. */
export function isIsoDateInPast(dateStr, todayDateKey = defaultTodayDateKey()) {
  if (typeof dateStr !== 'string') return false;
  const clean = dateStr.trim();
  const today = String(todayDateKey || '').trim();
  if (!isDateKey(clean) || !isDateKey(today)) return false;
  return clean < today;
}

/** Normalize an ID number for punctuation/whitespace-insensitive matching. */
export function normalizeIdNumberToken(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/[\s-]+/g, '').toUpperCase();
}

/**
 * Build an anchored PostgreSQL case-insensitive regex matching an ID number
 * regardless of spaces or dashes (matching `pages/api/members/identify.js`).
 */
export function buildNormalizedIdNumberPattern(raw) {
  const token = normalizeIdNumberToken(raw);
  if (!token) return null;
  const ignored = '[[:space:]-]*';
  const chars = Array.from(token, (ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return '^' + ignored + chars.join(ignored) + ignored + '$';
}
