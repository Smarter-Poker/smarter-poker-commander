/**
 * Member Import field rules (2026-12-28, wave 2).
 *
 * Pure helpers shared by POST /api/commander/members/import and its tests.
 * Every helper answers { ok, value } or { ok: false, reason } so a bad cell is
 * reported on its own row instead of being silently dropped or defaulted.
 *
 *  - Membership tiers: the column only holds the room's fixed tiers. A word the
 *    room did not recognize used to become 'standard' without a word to the
 *    manager. Common aliases now map, and anything else is reported so the
 *    preview can map it before the import.
 *  - Legacy card codes become the member's active card code (qr_code), so the
 *    plastic card a switching player already carries scans on day one. They
 *    are never written to previous_qr_codes: that column lists retired cards,
 *    and a code in it is refused at the desk as "Card Replaced".
 *  - Play history (visits, hours, last visit, lifetime comps) carries over and
 *    an update never lowers a counter the room has already grown.
 *  - The record kept in commander_system_log for replays holds counts, row
 *    numbers and member ids only, never names, phones, emails or ID numbers.
 */

import { isDateKey } from './businessDate';

export const VALID_MEMBERSHIP_TIERS = Object.freeze([
  'standard', 'gold', 'platinum', 'vip', 'daily', 'weekly', 'monthly', 'yearly',
]);

const TIER_ALIASES = new Map([
  ['standard', 'standard'], ['no plan', 'standard'], ['none', 'standard'], ['basic', 'standard'],
  ['regular', 'standard'], ['member', 'standard'], ['free', 'standard'], ['general', 'standard'],
  ['gold', 'gold'], ['platinum', 'platinum'], ['plat', 'platinum'],
  ['vip', 'vip'], ['v i p', 'vip'],
  ['daily', 'daily'], ['day', 'daily'], ['day pass', 'daily'], ['1 day', 'daily'],
  ['weekly', 'weekly'], ['week', 'weekly'], ['week pass', 'weekly'], ['7 day', 'weekly'],
  ['monthly', 'monthly'], ['month', 'monthly'], ['monthly membership', 'monthly'], ['30 day', 'monthly'],
  ['yearly', 'yearly'], ['year', 'yearly'], ['annual', 'yearly'], ['annually', 'yearly'],
  ['annual membership', 'yearly'], ['yearly membership', 'yearly'], ['12 month', 'yearly'], ['365 day', 'yearly'],
]);

function cleanText(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').trim();
}

function foldNamePart(raw) {
  return cleanText(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Diacritic-folded, lowercase, whitespace-collapsed name key (`first|last`)
 * for exact duplicate detection across accented and unaccented spellings.
 */
export function foldImportNameKey(first, last) {
  return `${foldNamePart(first)}|${foldNamePart(last)}`;
}

/**
 * Normalize a US or international phone number.
 * - US numbers (`+1` + 10 digits, `1` + 10 digits, or 10 digits) return 10 digits.
 * - International E.164 numbers (`+` followed by 7-15 digits, excluding `+1` + 10)
 *   return `+<digits>`.
 * - Empty or invalid values return null.
 */
export function normalizeInternationalPhone(raw) {
  const text = cleanText(raw);
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) {
    if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
    if (digits.length >= 7 && digits.length <= 15) return `+${digits}`;
    return null;
  }
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return null;
}

/**
 * Canonical phone lookup key for exact duplicate detection:
 * 10-digit US string, E.164 `+<digits>`, or null when invalid/empty.
 */
export function phoneDuplicateKey(raw) {
  return normalizeInternationalPhone(raw);
}

/**
 * Evaluate ID expiration and minimum age compliance flags against a YYYY-MM-DD date.
 * Returns { expired_id, underage, age_years }.
 */
export function evaluateImportComplianceFlags({ date_of_birth, id_expiry, todayKey, minAge = 18 } = {}) {
  const today = isDateKey(todayKey) ? todayKey : new Date().toISOString().slice(0, 10);
  const expiry = cleanText(id_expiry);
  const expired_id = Boolean(isDateKey(expiry) && expiry < today);

  const dob = cleanText(date_of_birth);
  let age_years = null;
  if (isDateKey(dob)) {
    const [ty, tm, td] = today.split('-').map(Number);
    const [by, bm, bd] = dob.split('-').map(Number);
    let age = ty - by;
    if (tm < bm || (tm === bm && td < bd)) age -= 1;
    age_years = age;
  }
  const threshold = Number(minAge || 18);
  const underage = age_years !== null && age_years < threshold;
  return { expired_id, underage, age_years };
}

function tierKey(raw) {
  return cleanText(raw).toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Resolve an imported tier word. Empty input is { ok: true, value: null }.
 * An unknown word is { ok: false, unknown: true, key } so callers can report it.
 */
export function resolveImportTier(raw) {
  const key = tierKey(raw);
  if (!key) return { ok: true, value: null };
  const hit = TIER_ALIASES.get(key);
  if (hit) return { ok: true, value: hit };
  return { ok: false, unknown: true, key, reason: `Unrecognized Membership Tier "${cleanText(raw)}"` };
}

const LOCALE_ALIASES = new Map([
  ['en', 'en'], ['english', 'en'], ['ingles', 'en'], ['inglés', 'en'],
  ['es', 'es'], ['spanish', 'es'], ['espanol', 'es'], ['español', 'es'], ['castellano', 'es'],
  ['vi', 'vi'], ['vietnamese', 'vi'], ['tieng viet', 'vi'], ['tiếng việt', 'vi'],
  ['zh', 'zh'], ['chinese', 'zh'], ['mandarin', 'zh'], ['cantonese', 'zh'],
  ['ko', 'ko'], ['korean', 'ko'],
]);

/** Map a language column ('Spanish', 'es-MX', 'Español') to en/es/vi/zh/ko. */
export function resolveImportLocale(raw) {
  const text = cleanText(raw).toLowerCase();
  if (!text) return { ok: true, value: null };
  const direct = LOCALE_ALIASES.get(text);
  if (direct) return { ok: true, value: direct };
  const base = text.split(/[-_\s]/)[0];
  const byBase = LOCALE_ALIASES.get(base);
  if (byBase) return { ok: true, value: byBase };
  return { ok: false, reason: `Unsupported Preferred Language "${cleanText(raw)}"` };
}

const MEMBER_TYPE_ALIASES = new Map([
  ['player', 'player'], ['patron', 'player'], ['guest', 'player'], ['customer', 'player'], ['member', 'player'],
  ['employee', 'employee'], ['staff', 'employee'], ['dealer', 'employee'], ['team member', 'employee'],
  ['admin', 'admin'], ['administrator', 'admin'],
]);

/** member_type is CHECKed to player, employee or admin in production. */
export function resolveImportMemberType(raw) {
  const text = cleanText(raw).toLowerCase().replace(/[_-]+/g, ' ');
  if (!text) return { ok: true, value: null };
  const hit = MEMBER_TYPE_ALIASES.get(text);
  if (hit) return { ok: true, value: hit };
  return { ok: false, reason: `Invalid Member Type "${cleanText(raw)}" (Use Player, Employee Or Admin)` };
}

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'hold', 'on hold', 'nsf', 'bounced', 'marker', 'unpaid', 'restricted', 'x']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'none', 'clear', 'cleared', 'ok', 'paid']);

/**
 * Cage payment hold. A reason with no explicit flag means a hold.
 * Returns { ok, hold: boolean|null, reason: string|null }.
 */
export function resolveImportPaymentHold(rawFlag, rawReason) {
  const reason = cleanText(rawReason).slice(0, 200) || null;
  const flag = cleanText(rawFlag).toLowerCase();
  if (!flag) return { ok: true, hold: reason ? true : null, reason };
  if (TRUE_WORDS.has(flag)) return { ok: true, hold: true, reason };
  if (FALSE_WORDS.has(flag)) return { ok: true, hold: false, reason: null };
  return { ok: false, reason: `Invalid Payment Hold Value "${cleanText(rawFlag)}"` };
}

function parseNumberCell(raw, { currency = false } = {}) {
  let text = cleanText(raw);
  if (currency) text = text.replace(/^\$\s*/, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\.\d+$/.test(text)) return NaN;
  return Number(text.replace(/,/g, ''));
}

/**
 * Play history columns. Returns { ok, value: { total_visits?, total_hours_played?,
 * comp_lifetime_earned?, comp_lifetime_redeemed?, last_visit? } } or the first problem.
 */
export function resolveImportHistory(raw, normalizeDate) {
  const out = {};
  const present = (v) => v !== undefined && v !== null && cleanText(v) !== '';
  if (present(raw.total_visits)) {
    const n = parseNumberCell(raw.total_visits);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 1000000) return { ok: false, reason: 'Invalid Total Visits Value' };
    out.total_visits = n;
  }
  if (present(raw.total_hours_played)) {
    const n = parseNumberCell(raw.total_hours_played);
    if (!Number.isFinite(n) || n < 0 || n > 500000) return { ok: false, reason: 'Invalid Total Hours Played Value' };
    out.total_hours_played = Math.round(n * 100) / 100;
  }
  if (present(raw.comp_lifetime_earned)) {
    const n = parseNumberCell(raw.comp_lifetime_earned, { currency: true });
    if (!Number.isFinite(n) || n < 0 || n > 100000000) return { ok: false, reason: 'Invalid Lifetime Comps Earned Value' };
    out.comp_lifetime_earned = Math.round(n * 100) / 100;
  }
  if (present(raw.comp_lifetime_redeemed)) {
    const n = parseNumberCell(raw.comp_lifetime_redeemed, { currency: true });
    if (!Number.isFinite(n) || n < 0 || n > 100000000) return { ok: false, reason: 'Invalid Lifetime Comps Redeemed Value' };
    out.comp_lifetime_redeemed = Math.round(n * 100) / 100;
  }
  if (present(raw.last_visit)) {
    const d = normalizeDate(raw.last_visit);
    if (!d.ok || !d.value || !isDateKey(d.value)) return { ok: false, reason: 'Invalid Last Visit Date Format' };
    out.last_visit = `${d.value}T12:00:00.000Z`;
  }
  return { ok: true, value: out };
}

/**
 * History never moves backwards on an update: the room may have grown a
 * counter since the old system exported it.
 */
export function mergeHistoryForUpdate(existing, imported) {
  const patch = {};
  for (const key of ['total_visits', 'total_hours_played', 'comp_lifetime_earned', 'comp_lifetime_redeemed']) {
    if (imported[key] === undefined) continue;
    const prev = Number(existing?.[key] || 0);
    if (imported[key] > prev) patch[key] = imported[key];
  }
  if (imported.last_visit) {
    const prevMs = Date.parse(String(existing?.last_visit || ''));
    const nextMs = Date.parse(imported.last_visit);
    if (!Number.isFinite(prevMs) || nextMs > prevMs) patch.last_visit = imported.last_visit;
  }
  return patch;
}

export const LEGACY_CARD_CODE_RE = /^[A-Za-z0-9._@+-]{3,64}$/;

/** A legacy card barcode / QR value that becomes the active qr_code. */
export function resolveLegacyCardCode(raw) {
  const text = cleanText(raw);
  if (!text) return { ok: true, value: null };
  if (!LEGACY_CARD_CODE_RE.test(text)) {
    return { ok: false, reason: 'Legacy Card Code Must Be 3 To 64 Letters, Digits Or . _ @ + -' };
  }
  return { ok: true, value: text };
}

/** Waiver carry-over: a signed date (and optional version) from the old system. */
export function resolveImportWaiver(rawDate, rawVersion, normalizeDate) {
  const dateText = cleanText(rawDate);
  const version = cleanText(rawVersion).slice(0, 32) || null;
  if (!dateText) return { ok: true, value: null };
  const d = normalizeDate(dateText);
  if (!d.ok || !d.value) return { ok: false, reason: 'Invalid Waiver Signed Date Format' };
  return { ok: true, value: { signed_at: `${d.value}T12:00:00.000Z`, version } };
}

export const TRAINING_BATCH_RE = /^[a-zA-Z0-9_-]{1,100}$/;

/** How a household or referral column points at another member. */
export function relationshipRefKey(raw) {
  const text = cleanText(raw);
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (/@/.test(text)) return { kind: 'email', key: text.toLowerCase() };
  if (/^[+()\d .-]+$/.test(text) && digits.length >= 10 && digits.length <= 15) {
    return { kind: 'phone', key: digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits.slice(-10) };
  }
  return { kind: 'member_number', key: text.toLowerCase() };
}

/**
 * Resolve a relationship reference against an index of members.
 * index: { byNumber: Map<lowerNumber, Set<member>>, byEmail, byPhone } (phone keys are 10 digits).
 * Returns { ok: true, member } | { ok: false, reason }.
 */
export function resolveRelationshipRef(raw, index) {
  const ref = relationshipRefKey(raw);
  if (!ref) return { ok: true, member: null };
  const map = ref.kind === 'email' ? index.byEmail : ref.kind === 'phone' ? index.byPhone : index.byNumber;
  const set = map?.get(ref.key);
  const list = set ? [...set] : [];
  if (list.length === 0) return { ok: false, reason: 'not_found' };
  if (list.length > 1) return { ok: false, reason: 'ambiguous' };
  return { ok: true, member: list[0] };
}

/**
 * The copy of an import answer stored in commander_system_log for replays and
 * the import history. Player identity never goes into the log.
 */
export function sanitizeImportResponseForLog(data) {
  const src = data && typeof data === 'object' ? data : {};
  const pickRow = (e) => ({
    row: e && Number.isFinite(Number(e.row)) ? Number(e.row) : null,
    reason: e && typeof e.reason === 'string' ? e.reason.slice(0, 200) : null,
  });
  return {
    dry_run: false,
    imported: Number(src.imported || 0),
    updated: Number(src.updated || 0),
    skipped: Number(src.skipped || 0),
    failed: Number(src.failed || 0),
    ...(src.reward_points_imported ? { reward_points_imported: Number(src.reward_points_imported) } : {}),
    ...(src.comp_log_entries_created ? { comp_log_entries_created: Number(src.comp_log_entries_created) } : {}),
    ...(src.self_exclusion_rows_created ? { self_exclusion_rows_created: Number(src.self_exclusion_rows_created) } : {}),
    ...(src.home_group_synced ? { home_group_synced: Number(src.home_group_synced) } : {}),
    ...(src.relationships_linked ? { relationships_linked: Number(src.relationships_linked) } : {}),
    created_member_ids: Array.isArray(src.created_member_ids) ? src.created_member_ids.filter((id) => typeof id === 'string').slice(0, 1000) : [],
    pending_links: Array.isArray(src.pending_links)
      ? src.pending_links.map((l) => ({ row: Number(l.row) || null, member_id: typeof l.member_id === 'string' ? l.member_id : null, unresolved: true }))
      : [],
    duplicates: Array.isArray(src.duplicates) ? src.duplicates.map((d) => ({ row: Number(d.row) || null, matched_by: d.matched_by || null, action: d.action || null })) : [],
    errors: Array.isArray(src.errors) ? src.errors.map(pickRow) : [],
    notices: Array.isArray(src.notices) ? src.notices.map(pickRow) : [],
  };
}
