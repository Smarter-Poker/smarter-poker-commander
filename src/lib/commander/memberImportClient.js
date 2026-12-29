/**
 * Member Import client helpers (2026-12-28, wave 2).
 *
 * Shared by /commander/member-import, the Members export on /commander/members
 * and the import settings route, so the three cannot drift apart:
 *
 *  - MEMBER_IMPORT_FIELDS: every column the importer understands.
 *  - COMMANDER_EXPORT_COLUMNS: the Members export. Each export column names
 *    the import field it comes back as, so an exported roster re-imports into
 *    the same or a sister club with every column mapped on its own (tested in
 *    tests/unit/memberImportWave2.law.test.js).
 *  - buildErrorReportCsv: the error report keeps every original column of each
 *    failed row plus the reason, so the fixed file goes straight back in.
 *  - Resume support: a large import remembers which chunks finished, keyed by
 *    the file's SHA-256 and the column mapping, and re-sends the same
 *    Idempotency-Key for a chunk whose answer was lost.
 */

import { csvEscape } from './csvSafe';

export const IMPORT_FILE_WARN_BYTES = 15 * 1024 * 1024;
export const IMPORT_ROW_WARN_COUNT = 10000;

/** Realistic positive integer duration estimate (seconds) for chunked member import. */
export function estimateImportDurationSeconds(rowCount, batchSize = 500) {
  const count = Math.max(0, Math.floor(Number(rowCount) || 0));
  const size = Math.max(1, Math.floor(Number(batchSize) || 500));
  if (count === 0) return 2;
  const chunks = Math.ceil(count / size);
  const rateEstimate = Math.ceil(count / 220);
  return Math.max(2, rateEstimate, chunks);
}

export const MEMBER_IMPORT_FIELDS = Object.freeze([
  { key: 'first_name', label: 'First Name (Required)' },
  { key: 'last_name', label: 'Last Name (Required)' },
  { key: 'full_name', label: 'Full Name (Auto-Split)' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'member_number', label: 'Member Number' },
  { key: 'legacy_card_code', label: 'Legacy Card Barcode Or QR Code' },
  { key: 'membership_tier', label: 'Membership Tier' },
  { key: 'membership_expires', label: 'Membership Expires' },
  { key: 'membership_status', label: 'Account Status' },
  { key: 'member_type', label: 'Member Type (Player, Employee, Admin)' },
  { key: 'preferred_locale', label: 'Preferred Language' },
  { key: 'date_of_birth', label: 'Date Of Birth (DOB)' },
  { key: 'id_type', label: 'Government ID Type' },
  { key: 'id_number', label: 'Government ID Number' },
  { key: 'id_state', label: 'ID Issuing State' },
  { key: 'id_expiry', label: 'ID Expiration Date' },
  { key: 'time_balance_minutes', label: 'Time Balance (Minutes)' },
  { key: 'comp_balance', label: 'Comp Balance ($)' },
  { key: 'starting_reward_points', label: 'Starting Reward Points' },
  { key: 'total_visits', label: 'Total Visits' },
  { key: 'total_hours_played', label: 'Total Hours Played' },
  { key: 'last_visit', label: 'Last Visit Date' },
  { key: 'comp_lifetime_earned', label: 'Lifetime Comps Earned ($)' },
  { key: 'comp_lifetime_redeemed', label: 'Lifetime Comps Redeemed ($)' },
  { key: 'payment_hold', label: 'Cage Payment Hold' },
  { key: 'payment_hold_reason', label: 'Payment Hold Reason' },
  { key: 'waiver_signed_date', label: 'Waiver Signed Date' },
  { key: 'waiver_version', label: 'Waiver Version' },
  { key: 'household_primary', label: 'Household Primary (Number, Phone Or Email)' },
  { key: 'referred_by', label: 'Referred By (Number, Phone Or Email)' },
  { key: 'notes', label: 'Notes' },
  { key: 'address', label: 'Street Address' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'zip', label: 'ZIP Code' },
]);

export const MEMBER_IMPORT_FIELD_KEYS = Object.freeze(MEMBER_IMPORT_FIELDS.map((f) => f.key));

function addrPart(m, key) {
  const a = m && m.address && typeof m.address === 'object' ? m.address : {};
  return a[key] || '';
}

/**
 * The Members export. `field` is the import field the column returns as
 * (null for computed columns that are not imported).
 */
export const COMMANDER_EXPORT_COLUMNS = Object.freeze([
  { header: 'Member Number', field: 'member_number', value: (m) => m.member_number || '' },
  { header: 'First Name', field: 'first_name', value: (m) => m.first_name || '' },
  { header: 'Last Name', field: 'last_name', value: (m) => m.last_name || '' },
  { header: 'Phone', field: 'phone', value: (m) => m.phone || '' },
  { header: 'Email', field: 'email', value: (m) => m.email || '' },
  { header: 'Tier', field: 'membership_tier', value: (m) => m.membership_tier || '' },
  { header: 'Account Status', field: 'membership_status', value: (m) => m.membership_status || '' },
  { header: 'Membership Expires', field: 'membership_expires', value: (m) => m.membership_expires || '' },
  { header: 'Member Type', field: 'member_type', value: (m) => m.member_type || '' },
  { header: 'Preferred Language', field: 'preferred_locale', value: (m) => m.preferred_locale || '' },
  { header: 'Time Balance (Minutes)', field: 'time_balance_minutes', value: (m) => m.time_balance_minutes ?? 0 },
  { header: 'Comp Balance', field: 'comp_balance', value: (m) => Number(m.comp_balance || 0).toFixed(2) },
  { header: 'Total Visits', field: 'total_visits', value: (m) => m.total_visits ?? 0 },
  { header: 'Total Hours Played', field: 'total_hours_played', value: (m) => m.total_hours_played ?? 0 },
  { header: 'Last Visit', field: 'last_visit', value: (m) => (m.last_visit ? String(m.last_visit).slice(0, 10) : '') },
  { header: 'Lifetime Comps Earned', field: 'comp_lifetime_earned', value: (m) => Number(m.comp_lifetime_earned || 0).toFixed(2) },
  { header: 'Lifetime Comps Redeemed', field: 'comp_lifetime_redeemed', value: (m) => Number(m.comp_lifetime_redeemed || 0).toFixed(2) },
  { header: 'Payment Hold', field: 'payment_hold', value: (m) => (m.payment_hold ? 'Yes' : 'No') },
  { header: 'Payment Hold Reason', field: 'payment_hold_reason', value: (m) => m.payment_hold_reason || '' },
  { header: 'DOB', field: 'date_of_birth', value: (m) => m.date_of_birth || '' },
  { header: 'Household Primary', field: 'household_primary', value: (m, ctx) => ctx.numberById.get(String(m.household_primary_member_id || '')) || '' },
  { header: 'Referred By', field: 'referred_by', value: (m, ctx) => ctx.numberById.get(String(m.referred_by_member_id || '')) || '' },
  { header: 'Street Address', field: 'address', value: (m) => addrPart(m, 'street') },
  { header: 'City', field: 'city', value: (m) => addrPart(m, 'city') },
  { header: 'State', field: 'state', value: (m) => addrPart(m, 'state') },
  { header: 'ZIP', field: 'zip', value: (m) => addrPart(m, 'zip') },
  { header: 'Notes', field: 'notes', value: (m) => m.notes || '' },
]);

/** Optional reward columns appended when the room runs a rewards program. */
export const COMMANDER_EXPORT_REWARD_COLUMNS = Object.freeze([
  { header: 'Earned Tier', field: null },
  { header: 'Reward Points', field: 'starting_reward_points' },
]);

/** Rows for the Members export, header first. */
export function buildMemberExportRows(list, { rewardCells = null } = {}) {
  const members = Array.isArray(list) ? list : [];
  const numberById = new Map(members.filter((m) => m && m.id).map((m) => [String(m.id), m.member_number || '']));
  const ctx = { numberById };
  const headers = [
    ...COMMANDER_EXPORT_COLUMNS.map((c) => c.header),
    ...(rewardCells ? COMMANDER_EXPORT_REWARD_COLUMNS.map((c) => c.header) : []),
  ];
  const rows = members.map((m) => [
    ...COMMANDER_EXPORT_COLUMNS.map((c) => c.value(m, ctx)),
    ...(rewardCells ? rewardCells(m) : []),
  ]);
  return [headers, ...rows];
}

/** Normalized header key used by presets and saved mappings. */
export function headerKey(header) {
  return String(header || '').replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A stable signature of a file's header row, for saved mappings and resume. */
export function headerSignature(headers) {
  return (Array.isArray(headers) ? headers : []).map(headerKey).join('|');
}

/**
 * Apply a saved mapping ({ headerKey: field }) to a header row.
 * Returns { [columnIndex]: field } with each field used once.
 */
export function applySavedMapping(headers, savedMapping) {
  const out = {};
  const used = new Set();
  (Array.isArray(headers) ? headers : []).forEach((h, idx) => {
    const field = savedMapping ? savedMapping[headerKey(h)] : null;
    if (field && MEMBER_IMPORT_FIELD_KEYS.includes(field) && !used.has(field)) {
      out[idx] = field;
      used.add(field);
    }
  });
  return out;
}

/** Turn { columnIndex: field } into { headerKey: field } for saving. */
export function mappingToSaved(headers, mapping) {
  const out = {};
  for (const [idx, field] of Object.entries(mapping || {})) {
    const h = headerKey((headers || [])[Number(idx)]);
    if (h && field) out[h] = field;
  }
  return out;
}

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@]|^[\t\r]/;

function csvCell(value, escape) {
  const raw = value === undefined || value === null ? '' : value;
  const esc = typeof escape === 'function' ? escape : csvEscape;
  if (esc === csvEscape) return csvEscape(raw);
  const str = String(raw);
  const neutralized = FORMULA_TRIGGER_RE.test(str) ? `'${str}` : raw;
  return esc(neutralized);
}

/**
 * The error report: the original header row plus "Error Reason", then each
 * failed row exactly as it was in the file. `errors` carry `row`, the 1-based
 * data-row number in the file. Rows with no source (a whole batch that never
 * ran) still appear with their reason.
 */
export function buildErrorReportCsv(headers, rows, errors, escape = csvEscape) {
  const h = Array.isArray(headers) ? headers : [];
  const lines = [[...h, 'Error Reason'].map((c) => csvCell(c, escape)).join(',')];
  const seen = new Set();
  for (const err of Array.isArray(errors) ? errors : []) {
    const idx = Number(err?.row) - 1;
    const source = Number.isInteger(idx) && idx >= 0 && Array.isArray(rows) ? rows[idx] : null;
    const key = `${idx}|${err?.reason || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cells = h.map((_, i) => (source ? source[i] : ''));
    if (!source && h.length > 0) cells[0] = err?.name || '';
    lines.push([...cells, err?.reason || 'Not Imported'].map((c) => csvCell(c, escape)).join(','));
  }
  return lines.join('\r\n');
}

/** Rewrite unrecognized tier words to the tier the manager picked. */
export function applyTierRemap(rows, remap) {
  if (!remap || Object.keys(remap).length === 0) return rows;
  const keyOf = (v) => String(v || '').trim().toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ');
  return rows.map((r) => {
    if (!r || !r.membership_tier) return r;
    const target = remap[keyOf(r.membership_tier)];
    return target ? { ...r, membership_tier: target } : r;
  });
}

/** SHA-256 hex of text, or '' when Web Crypto is unavailable. */
export async function sha256Hex(text) {
  try {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) return '';
    const buf = await subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export const RESUME_STORAGE_PREFIX = 'commander_member_import_resume_v1:';
const RESUME_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/** Key for one file + mapping + duplicate mode at one club. */
export function resumeKey(venueId, fileHash, mappingSignature, dedupMode) {
  return `${RESUME_STORAGE_PREFIX}${venueId}:${fileHash}:${mappingSignature}:${dedupMode}`.slice(0, 400);
}

export function loadResumeState(storage, key) {
  try {
    const raw = storage && storage.getItem(key);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || typeof s !== 'object' || !s.sessionId || !Array.isArray(s.completedChunks)) return null;
    if (Date.now() - Number(s.updatedAt || 0) > RESUME_MAX_AGE_MS) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveResumeState(storage, key, state) {
  try {
    storage && storage.setItem(key, JSON.stringify({ ...state, updatedAt: Date.now() }));
  } catch {
    // Storage full or blocked: resume is a convenience, never required.
  }
}

export function clearResumeState(storage, key) {
  try { storage && storage.removeItem(key); } catch { /* ignore */ }
}

/** Idempotency key for one chunk of one import session (same on every retry). */
export function chunkIdempotencyKey(sessionId, chunkIndex) {
  return `${sessionId}-chunk-${chunkIndex}`;
}
