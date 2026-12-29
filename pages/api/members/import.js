/**
 * Commander Members Batch Import API
 * POST /api/commander/members/import
 *
 * Manager/Owner-gated server-side batch import (up to 250 rows per request).
 * Eliminates HTTP 429 rate-limit failures from row 31+ when importing CSV rosters.
 * Supports:
 *   - dry_run: true  -> validates rows & detects duplicates without writing
 *   - on_duplicate: 'skip' | 'update'
 *   - Preserves mapped member_number, date_of_birth, membership_status,
 *     membership_tier, time_balance_minutes, comp_balance, address, notes.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey, businessDateKey } from '../../../src/lib/commander/businessDate';
import { startingMembershipTier } from '../../../src/lib/commander/memberDefaults';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { runInBatches } from '../../../src/lib/commander/batchAsync';
import { readIdSecurityFromSettings, computeAgeYears } from '../../../src/lib/commander/idSecurityConfig';
import { venueTodayKey } from '../../../src/lib/commander/memberIdExpiry';
import {
  resolveApprovingStaff,
  refuseWithoutDualCustody,
  checkSoloOwnerException,
} from '../../../src/lib/commander/dualCustody';
import {
  evaluateMemberSelfExclusionNotes,
  buildSelfExclusionNoteTag,
} from '../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import { safeClientErrorMessage } from '../../../src/lib/commander/safeApiError';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import {
  parseSwitcherMigrationInput,
  normalizeMigrationPhone,
  splitFullNamePair,
} from '../../../src/lib/commander/migrationParsers';
import {
  resolveImportTier,
  resolveImportLocale,
  resolveImportMemberType,
  resolveImportPaymentHold,
  resolveImportHistory,
  mergeHistoryForUpdate,
  resolveLegacyCardCode,
  resolveImportWaiver,
  resolveRelationshipRef,
  sanitizeImportResponseForLog,
  foldImportNameKey,
  normalizeInternationalPhone,
  phoneDuplicateKey,
  evaluateImportComplianceFlags,
  TRAINING_BATCH_RE,
} from '../../../src/lib/commander/memberImportFields';
import { findNearDuplicates } from '../../../src/lib/commander/memberNearDuplicates';
import { resolveCorporateGroupVenueIds, matchesCorporateBoloIncident } from '../../../src/lib/commander/corporateBoloGuard';
import { screenPayeeAgainstOfacWatchlist, OFAC_HIGH_PAYOUT_THRESHOLD_CENTS } from '../../../src/lib/commander/fincenSarAndOfac';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/import');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// 500 rows per request halves the roster reads a large casino migration needs
// (each request reads the whole roster once to find duplicates).
const MAX_BATCH_SIZE = 500;
const ROSTER_COLUMNS = 'id, user_id, first_name, last_name, email, phone, member_number, qr_code, membership_tier, membership_status, member_type, payment_hold, notes, comp_balance, time_balance_minutes, date_of_birth, total_visits, total_hours_played, comp_lifetime_earned, comp_lifetime_redeemed, last_visit, household_primary_member_id, referred_by_member_id, signed_waiver_at, waiver_signed_at';
const SAFE_SESSION_RE = /^[A-Za-z0-9._:-]{8,120}$/;
const SAFE_IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,160}$/;
const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set(['active', 'suspended', 'expired', 'banned', 'self_excluded']);
// Competitor exports (PokerAtlas, Bravo, TableCaptain, CasinoTrack) word statuses
// their own way; common words map onto ours, anything else is still refused below.
const STATUS_ALIASES = new Map([
  ['current', 'active'], ['good standing', 'active'], ['member', 'active'], ['enabled', 'active'], ['open', 'active'],
  ['inactive', 'expired'], ['lapsed', 'expired'], ['past due', 'expired'], ['cancelled', 'expired'], ['canceled', 'expired'], ['closed', 'expired'],
  ['on hold', 'suspended'], ['hold', 'suspended'], ['paused', 'suspended'], ['frozen', 'suspended'], ['disabled', 'suspended'],
  ['barred', 'banned'], ['trespassed', 'banned'], ['trespass', 'banned'], ['86d', 'banned'], ['86ed', 'banned'], ['86', 'banned'],
  ['permanently banned', 'banned'], ['house ban', 'banned'], ['venue ban', 'banned'], ['ejected', 'banned'], ['blacklisted', 'banned'], ['ban', 'banned'],
  ['self excluded', 'self_excluded'], ['self exclusion', 'self_excluded'], ['selfexclusion', 'self_excluded'],
  ['voluntary exclusion', 'self_excluded'], ['responsible gaming exclusion', 'self_excluded'], ['rg excluded', 'self_excluded'],
  ['excluded', 'self_excluded'], ['dnp', 'self_excluded'], ['do not play', 'self_excluded'],
]);

function sanitizeImportText(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
}

export function normalizeImportStatus(raw) {
  const st = sanitizeImportText(raw).toLowerCase().replace(/[\s_-]+/g, ' ').replace(/'/g, '');
  return STATUS_ALIASES.get(st) || st.replace(/ /g, '_');
}

const MONTH_NAME_MAP = Object.freeze({
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
});

function resolveTwoDigitYear(yyNum, referenceYear = new Date().getUTCFullYear()) {
  const pivot = (referenceYear % 100) + 10;
  return yyNum <= pivot ? 2000 + yyNum : 1900 + yyNum;
}

/**
 * Normalize YYYY-MM-DD, YYYY/MM/DD, MM/DD/YYYY, M/D/YY, ISO timestamp, or
 * named-month calendar date ("May 14, 1988" / "14 May 1988") into YYYY-MM-DD
 * using pure timezone-free calendar math (zero UTC-to-Chicago day shifts),
 * or null when empty.
 */
export function normalizeImportDate(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const s = sanitizeImportText(raw);
  if (!s) return { ok: true, value: null };

  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    const iso = `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    if (isDateKey(iso)) return { ok: true, value: iso };
    return { ok: false, value: null };
  }

  const mdy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (mdy) {
    const mm = mdy[1].padStart(2, '0');
    const dd = mdy[2].padStart(2, '0');
    const yyyy = mdy[3];
    const iso = `${yyyy}-${mm}-${dd}`;
    if (isDateKey(iso)) {
      return { ok: true, value: iso };
    }
    return { ok: false, value: null };
  }

  const mdy2 = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);
  if (mdy2) {
    const mm = mdy2[1].padStart(2, '0');
    const dd = mdy2[2].padStart(2, '0');
    const yyyy = String(resolveTwoDigitYear(Number(mdy2[3])));
    const iso = `${yyyy}-${mm}-${dd}`;
    if (isDateKey(iso)) return { ok: true, value: iso };
    return { ok: false, value: null };
  }

  const monthFirst = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (monthFirst) {
    const mm = MONTH_NAME_MAP[monthFirst[1].toLowerCase()];
    if (mm) {
      const iso = `${monthFirst[3]}-${mm}-${monthFirst[2].padStart(2, '0')}`;
      if (isDateKey(iso)) return { ok: true, value: iso };
    }
    return { ok: false, value: null };
  }

  const dayFirst = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{4})$/);
  if (dayFirst) {
    const mm = MONTH_NAME_MAP[dayFirst[2].toLowerCase()];
    if (mm) {
      const iso = `${dayFirst[3]}-${mm}-${dayFirst[1].padStart(2, '0')}`;
      if (isDateKey(iso)) return { ok: true, value: iso };
    }
    return { ok: false, value: null };
  }

  return { ok: false, value: null };
}

function normalizeMembershipExpiry(raw) {
  // Commander exports timestamptz values; keep the precise end of the paid
  // interval instead of converting it to a local date and losing the time.
  const value = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}T/i.test(value)) {
    const time = new Date(value);
    if (!isDateKey(value.slice(0, 10)) || !/(Z|[+-]\d{2}:?\d{2})$/i.test(value) || !Number.isFinite(time.getTime())) {
      return { ok: false, value: null };
    }
    return { ok: true, value: time.toISOString() };
  }
  return normalizeImportDate(raw);
}

function normalizeAddress(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    if (raw.street) out.street = String(raw.street).trim();
    if (raw.city) out.city = String(raw.city).trim();
    if (raw.state) out.state = String(raw.state).trim();
    if (raw.zip) out.zip = String(raw.zip).trim();
    return out;
  }
  const s = String(raw).trim();
  return s ? { street: s } : {};
}

function buildNameKey(first, last) {
  return foldImportNameKey(first, last);
}

function buildUpdateDiffs(existing, patch) {
  const diffs = [];
  const check = (field, label, beforeVal, afterVal) => {
    if (afterVal === undefined) return;
    const b = beforeVal === null || beforeVal === undefined ? '' : String(beforeVal);
    const a = afterVal === null || afterVal === undefined ? '' : String(afterVal);
    if (b !== a) diffs.push({ field, label, before: b || '(Blank)', after: a || '(Blank)' });
  };
  check('first_name', 'First Name', existing.first_name, patch.first_name);
  check('last_name', 'Last Name', existing.last_name, patch.last_name);
  check('phone', 'Phone', existing.phone, patch.phone);
  check('email', 'Email', existing.email, patch.email);
  check('membership_tier', 'Tier', existing.membership_tier, patch.membership_tier);
  check('membership_status', 'Status', existing.membership_status, patch.membership_status);
  if (patch.comp_balance !== undefined && Math.abs(Number(patch.comp_balance) - Number(existing.comp_balance || 0)) >= 0.01) {
    diffs.push({
      field: 'comp_balance',
      label: 'Comp Balance',
      before: `$${Number(existing.comp_balance || 0).toFixed(2)}`,
      after: `$${Number(patch.comp_balance).toFixed(2)}`,
    });
  }
  if (patch.time_balance_minutes !== undefined && Number(patch.time_balance_minutes) !== Number(existing.time_balance_minutes || 0)) {
    diffs.push({
      field: 'time_balance_minutes',
      label: 'Time Balance',
      before: `${Number(existing.time_balance_minutes || 0)} min`,
      after: `${Number(patch.time_balance_minutes)} min`,
    });
  }
  if (patch.total_visits !== undefined && Number(patch.total_visits) !== Number(existing.total_visits || 0)) {
    diffs.push({ field: 'total_visits', label: 'Visits', before: String(existing.total_visits || 0), after: String(patch.total_visits) });
  }
  if (patch.total_hours_played !== undefined && Number(patch.total_hours_played) !== Number(existing.total_hours_played || 0)) {
    diffs.push({ field: 'total_hours_played', label: 'Hours', before: String(existing.total_hours_played || 0), after: String(patch.total_hours_played) });
  }
  if (existing.payment_hold && patch.payment_hold !== true) {
    diffs.push({ field: 'payment_hold', label: 'Payment Hold', before: 'Active Hold', after: 'Preserved', preserved: true });
  } else if (!existing.payment_hold && patch.payment_hold === true) {
    diffs.push({ field: 'payment_hold', label: 'Payment Hold', before: 'None', after: 'Placed Hold' });
  }
  return diffs;
}

async function handleExpireMissing(req, res, { venueId, staff }) {
  const rawIds = Array.isArray(req.body?.member_ids) ? req.body.member_ids : [];
  const memberIds = [...new Set(rawIds.map((id) => String(id || '').trim()).filter((id) => UUID_VALUE_RE.test(id)))].slice(0, 2000);
  if (memberIds.length === 0) {
    return res.status(400).json({ success: false, error: 'At Least One Member ID Is Required To Expire Missing Members' });
  }
  const resolved = await resolveApprovingStaff(req, staff);
  if (resolved.error) {
    return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
  }
  const approvalOut = {};
  if (
    await refuseWithoutDualCustody(getSupabase(), res, {
      venueId,
      amount: 0,
      actorStaff: resolved.staff,
      terminalStaff: staff,
      req,
      what: `Expiring ${memberIds.length} Members Missing From Master Roster`,
      forceDualCustody: true,
      approvalOut,
    })
  ) {
    return;
  }
  const nowIso = new Date().toISOString();
  // FA-08: Pre-select candidate rows and strictly exclude staff/admin, lawfully erased,
  // and note-tagged self-excluded members before expiring active players.
  const eligibleIds = [];
  for (let i = 0; i < memberIds.length; i += 100) {
    const slice = memberIds.slice(i, i + 100);
    const { data: candidates, error: selErr } = await getSupabase()
      .from('commander_members')
      .select('id, membership_status, member_type, notes')
      .eq('venue_id', venueId)
      .in('id', slice);
    if (selErr) {
      console.warn('[members/import] expire_missing pre-select failed:', selErr.message || selErr);
      return res.status(500).json({ success: false, error: 'Could Not Verify Members For Roster Sync' });
    }
    for (const m of candidates || []) {
      const st = String(m.membership_status || '').toLowerCase();
      const mt = String(m.member_type || '').toLowerCase();
      if (st !== 'active') continue;
      if (mt && mt !== 'player') continue;
      if (isLawfullyErasedMember(m)) continue;
      if (evaluateMemberSelfExclusionNotes(m).excluded || /\[SELF_EXCLUSION:[^\]]*\]/i.test(String(m.notes || ''))) continue;
      eligibleIds.push(m.id);
    }
  }
  let expiredCount = 0;
  for (let i = 0; i < eligibleIds.length; i += 100) {
    const slice = eligibleIds.slice(i, i + 100);
    const { data: updatedRows, error: updErr } = await getSupabase()
      .from('commander_members')
      .update({
        membership_status: 'expired',
        membership_active: false,
        updated_at: nowIso,
        last_edited_by: staff.display_name || 'Roster Sync Import',
        last_edited_by_staff_id: staff.id || null,
        last_edited_at: nowIso,
      })
      .eq('venue_id', venueId)
      .eq('membership_status', 'active')
      .in('id', slice)
      .select('id');
    if (updErr) {
      console.warn('[members/import] expire_missing batch failed:', updErr.message || updErr);
      return res.status(500).json({ success: false, error: 'Could Not Expire Missing Members' });
    }
    expiredCount += Array.isArray(updatedRows) ? updatedRows.length : 0;
  }
  try {
    await logAudit({
      venueId,
      staffId: staff.id || null,
      actorType: 'staff',
      action: 'members_roster_sync_expired_missing',
      actionCategory: normalizeAuditCategory('members'),
      targetType: 'venue',
      targetId: String(venueId),
      metadata: {
        requested_count: memberIds.length,
        eligible_count: eligibleIds.length,
        expired_count: expiredCount,
        approver_id: approvalOut.approver_id || null,
        approver_role: approvalOut.approver_role || null,
      },
      req,
    });
  } catch { /* non-fatal */ }
  return res.status(200).json({
    success: true,
    data: { expired_count: expiredCount, requested_count: memberIds.length },
  });
}

function indexIdentity(index, key, member) {
  if (!key) return;
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(member);
}

// Accept plain decimals and correctly grouped thousands. Reject malformed input
// before stripping formatting so a typo cannot silently become a new balance.
function importBalance(raw, currency) {
  const text = String(raw).trim();
  const value = currency ? text.replace(/^\$\s*/, '') : text;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\.\d+$/.test(value)) return NaN;
  return Number(value.replace(/,/g, ''));
}

const COMPLIANCE_TAG_RE = /\[(?:SELF_EXCLUSION|REVOKED_QR):[^\]]*\]/gi;
const FORBIDDEN_IMPORT_TAG_RE = /\[(?:LAWFUL-ERASURE-TOMBSTONE|SELF_EXCLUSION|REVOKED_QR):[^\]]*\]/gi;

function extractPreservedComplianceTags(existingNotes) {
  const matches = String(existingNotes || '').match(COMPLIANCE_TAG_RE) || [];
  const seen = new Set();
  const out = [];
  for (const tag of matches) {
    const key = tag.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

function mergeImportedNotesWithComplianceTags(rawImportedNotes, existingNotes = null) {
  const preserved = extractPreservedComplianceTags(existingNotes);
  const cleanedImport = rawImportedNotes
    ? String(rawImportedNotes).replace(FORBIDDEN_IMPORT_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
    : '';
  if (!cleanedImport && preserved.length === 0) return null;
  if (!cleanedImport) return preserved.join(' ');
  if (preserved.length === 0) return cleanedImport;
  return `${cleanedImport} ${preserved.join(' ')}`.trim();
}

export function generateImportMemberQrCode(venueId) {
  return `CMD-${venueId}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

function readBatchIdempotencyKey(req) {
  const raw =
    req.headers?.['idempotency-key'] ||
    req.headers?.['x-idempotency-key'] ||
    req.body?.idempotency_key ||
    '';
  const clean = sanitizeImportText(Array.isArray(raw) ? raw[0] : raw);
  if (!clean) return null;
  return SAFE_IDEMPOTENCY_RE.test(clean) ? clean : '__INVALID__';
}

function isTruthyComplianceFlag(val) {
  const s = sanitizeImportText(val).toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'y' || s === 'active' || s === 'flagged';
}

/** desk_customization.member_import.safety, written by /api/commander/members/import-settings. */
export function readImportSafetySettings(desk) {
  const safety = desk && typeof desk === 'object' && desk.member_import && typeof desk.member_import === 'object'
    ? desk.member_import.safety
    : null;
  const threshold = Number(safety?.opening_comp_alert_threshold);
  return {
    owner_only_opening_balances: safety?.owner_only_opening_balances === true,
    opening_comp_alert_threshold: Number.isFinite(threshold) && threshold > 0 ? Math.round(threshold * 100) / 100 : 0,
  };
}

function relationshipIndexFrom(members) {
  const byNumber = new Map();
  const byEmail = new Map();
  const byPhone = new Map();
  for (const m of members) {
    if (!m || !m.id) continue;
    if (m.member_number) indexIdentity(byNumber, sanitizeImportText(m.member_number).toLowerCase(), m);
    if (m.email) indexIdentity(byEmail, sanitizeImportText(m.email).toLowerCase(), m);
    const ph = normalizeMigrationPhone(m.phone);
    if (ph) indexIdentity(byPhone, ph.slice(-10), m);
  }
  return { byNumber, byEmail, byPhone };
}

/**
 * Resolve household / referral references for members that now exist.
 * links: [{ row, member_id, household_primary, referred_by }]
 * Returns { patches: [{ id, patch, row }], pending: [{ row, member_id }], notices: [{ row, reason }] }
 */
export function planRelationshipLinks(links, roster) {
  const index = relationshipIndexFrom(roster);
  const byId = new Map(roster.filter((m) => m && m.id).map((m) => [String(m.id), m]));
  const patches = [];
  const pending = [];
  const notices = [];
  for (const link of links) {
    const member = byId.get(String(link.member_id));
    if (!member) continue;
    const patch = {};
    let unresolved = false;
    for (const [field, column, label] of [
      ['household_primary', 'household_primary_member_id', 'Household Primary'],
      ['referred_by', 'referred_by_member_id', 'Referred By'],
    ]) {
      const ref = sanitizeImportText(link[field]);
      if (!ref) continue;
      const hit = resolveRelationshipRef(ref, index);
      if (hit.ok && hit.member) {
        let target = hit.member;
        if (column === 'household_primary_member_id' && target.household_primary_member_id && byId.has(String(target.household_primary_member_id))) {
          target = byId.get(String(target.household_primary_member_id));
        }
        if (String(target.id) === String(member.id)) {
          notices.push({ row: link.row, reason: `${label} Points To The Member Itself` });
          continue;
        }
        if (String(member[column] || '') !== String(target.id)) patch[column] = target.id;
      } else if (hit.reason === 'ambiguous') {
        notices.push({ row: link.row, reason: `${label} "${ref}" Matches More Than One Member` });
      } else {
        unresolved = true;
      }
    }
    if (Object.keys(patch).length) patches.push({ id: member.id, patch, row: link.row });
    if (unresolved) pending.push({ row: link.row, member_id: member.id });
  }
  return { patches, pending, notices };
}

async function applyRelationshipPatches(patches, venueId, errors) {
  let linked = 0;
  await runInBatches(patches, 10, async (p) => {
    const { data: saved, error: linkErr } = await getSupabase()
      .from('commander_members')
      .update(p.patch)
      .eq('id', p.id)
      .eq('venue_id', venueId)
      .select('id')
      .maybeSingle();
    if (linkErr || !saved) {
      errors.push({ row: p.row ?? null, name: 'Member', reason: 'Member Saved, But Household Or Referral Link Could Not Be Recorded' });
    } else {
      linked += 1;
    }
  });
  return linked;
}

/**
 * Advisory compliance screen for incoming rows: same-owner sister-club group
 * BOLOs and the OFAC watchlist. Flags are shown in the preview and must be
 * acknowledged before the import commits; they never silently block or pass.
 */
async function screenIncomingRows(items, { venueId, staff }) {
  const flags = [];
  let unavailable = false;
  let incidents = [];
  try {
    const groupVenueIds = await resolveCorporateGroupVenueIds(getSupabase(), { venueId, staff });
    const { data, error } = await getSupabase()
      .from('commander_incidents')
      .select('*')
      .in('venue_id', groupVenueIds)
      .eq('is_group_bolo', true)
      .limit(250);
    if (error) {
      unavailable = true;
      console.warn('[members/import] group BOLO lookup warning:', error.message || error);
    } else {
      incidents = Array.isArray(data) ? data : [];
    }
  } catch (boloEx) {
    unavailable = true;
    console.warn('[members/import] group BOLO lookup warning:', boloEx?.message || boloEx);
  }
  for (const item of items) {
    const fullName = `${item.first_name} ${item.last_name}`.trim();
    for (const inc of incidents) {
      if (matchesCorporateBoloIncident(inc, { memberId: item.member_id || null, playerName: fullName })) {
        flags.push({ row: item.row, name: fullName, kind: 'group_bolo', detail: 'Matches An Active Sister-Club BOLO' });
        break;
      }
    }
    const ofac = screenPayeeAgainstOfacWatchlist({
      fullName,
      dateOfBirth: item.date_of_birth || null,
      amountCents: OFAC_HIGH_PAYOUT_THRESHOLD_CENTS,
    });
    if (ofac && (ofac.blocked || ofac.requires_compliance_review)) {
      flags.push({ row: item.row, name: fullName, kind: 'ofac', detail: 'Possible OFAC Watchlist Match. Review Before Activating' });
    }
  }
  return { flags, unavailable };
}

async function handleLinkRelationships(req, res, { venueId }) {
  const links = Array.isArray(req.body?.links) ? req.body.links.slice(0, MAX_BATCH_SIZE) : [];
  const clean = links
    .filter((l) => l && typeof l.member_id === 'string' && UUID_VALUE_RE.test(l.member_id))
    .map((l) => ({
      row: Number.isFinite(Number(l.row)) ? Number(l.row) : null,
      member_id: l.member_id,
      household_primary: sanitizeImportText(l.household_primary).slice(0, 120),
      referred_by: sanitizeImportText(l.referred_by).slice(0, 120),
    }));
  if (clean.length === 0) return res.status(400).json({ success: false, error: 'At Least One Relationship Link Is Required' });
  let roster;
  try {
    const { rows, truncated } = await readAllPages(
      () => getSupabase().from('commander_members').select(ROSTER_COLUMNS).eq('venue_id', venueId),
      { maxRows: 100000 }
    );
    if (truncated) return res.status(409).json({ success: false, error: 'Could Not Read The Entire Roster To Link Members' });
    roster = rows || [];
  } catch (rosterErr) {
    console.warn('[members/import] link roster read error:', rosterErr?.message || rosterErr);
    return res.status(503).json({ success: false, error: 'Could Not Read The Roster To Link Members' });
  }
  const plan = planRelationshipLinks(clean, roster);
  const errors = [];
  const linked = await applyRelationshipPatches(plan.patches, venueId, errors);
  const notices = [
    ...plan.notices,
    ...plan.pending.map((p) => ({ row: p.row, reason: 'Household Or Referral Member Was Not Found In The Roster' })),
  ];
  return res.status(200).json({ success: true, data: { relationships_linked: linked, notices, errors } });
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const {
      venue_id: bodyVenueId,
      rows: incomingRows,
      raw_content: rawContent = null,
      file_name: fileName = '',
      source_format: explicitFormat = null,
      on_duplicate = 'skip',
      dry_run = false,
      row_offset = 0,
    } = req.body || {};

    const staff = await guardManager(req, res, bodyVenueId || null);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (bodyVenueId && denyCrossVenue(res, staff, { venue_id: bodyVenueId }, 'Venue')) {
      return;
    }

    const venueId = staff.venue_id !== undefined && staff.venue_id !== null
      ? staff.venue_id
      : bodyVenueId;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (req.body?.action === 'link_relationships') {
      return handleLinkRelationships(req, res, { venueId });
    }
    if (req.body?.action === 'expire_missing') {
      return handleExpireMissing(req, res, { venueId, staff });
    }

    let migrationReport = null;
    if (typeof rawContent === 'string' && rawContent.trim()) {
      migrationReport = parseSwitcherMigrationInput(rawContent, {
        fileName,
        explicitFormat,
      });
      if (migrationReport.sourceFormat === 'tournament_director_tdt') {
        return res.status(200).json({
          success: true,
          data: {
            dry_run: true,
            source_format: migrationReport.sourceFormat,
            source_label: migrationReport.sourceLabel,
            tournament_name: migrationReport.tournamentName,
            starting_chips: migrationReport.startingChips,
            blind_structure: migrationReport.blindStructure,
            reconciliation: {
              totalRows: migrationReport.totalRows,
              validMembers: 0,
              duplicatePhones: 0,
              totalCompBalanceDollars: 0,
              parsedBlindLevels: migrationReport.parsedBlindLevels,
            },
          },
        });
      }
    }

    const rows = Array.isArray(incomingRows) && incomingRows.length > 0
      ? incomingRows
      : (migrationReport ? migrationReport.normalizedRows : null);

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ success: false, error: 'At Least One Member Row Is Required' });
    }

    if (!migrationReport) {
      migrationReport = parseSwitcherMigrationInput(rows, {
        fileName,
        explicitFormat,
      });
    }

    if (rows.length > MAX_BATCH_SIZE) {
      return res.status(400).json({
        success: false,
        error: `Batch Size Exceeds Maximum Of ${MAX_BATCH_SIZE} Rows`,
      });
    }

    const dedupMode = on_duplicate === 'update' ? 'update' : 'skip';
    const isDryRun = Boolean(dry_run);
    const baseOffset = Math.max(0, parseInt(row_offset, 10) || 0);
    const idemKey = readBatchIdempotencyKey(req);
    if (idemKey === '__INVALID__') {
      return res.status(400).json({
        success: false,
        error: 'Idempotency-Key Must Be 8 To 160 Safe Alphanumeric Characters',
      });
    }

    if (!isDryRun && idemKey) {
      try {
        const { data: priorLogs, error: priorErr } = await getSupabase()
          .from('commander_system_log')
          .select('id, action, details, created_at')
          .eq('venue_id', venueId)
          .eq('action', 'members_csv_import_batch')
          .order('created_at', { ascending: false })
          .limit(50);
        if (!priorErr && Array.isArray(priorLogs)) {
          const hit = priorLogs.find(
            (row) => row?.details && row.details.idempotency_key === idemKey && row.details.response_data
          );
          if (hit) {
            return res.status(200).json({
              success: true,
              replayed: true,
              data: hit.details.response_data,
            });
          }
        }
      } catch {
        // Non-fatal in minimal test mocks lacking commander_system_log
      }
    }

    // Fetch existing members for this venue once (eliminates N+1 queries)
    let existingRows;
    let truncated;
    try {
      ({ rows: existingRows, truncated } = await readAllPages(
        () => getSupabase()
          .from('commander_members')
          .select(ROSTER_COLUMNS)
          .eq('venue_id', venueId),
        { maxRows: 100000 }
      ));
    } catch (existingErr) {
      console.warn('[members/import] fetch existing error:', existingErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (truncated) return res.status(409).json({ success: false, error: 'Could Not Check The Entire Roster For Duplicates' });

    const [venueRes, settingsRes, todayKey] = await Promise.all([
      getSupabase()
        .from('poker_venues')
        .select('name, home_group_id')
        .eq('id', venueId)
        .maybeSingle(),
      getSupabase()
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      venueTodayKey(getSupabase(), venueId),
    ]);
    const { data: venue, error: venueErr } = venueRes;
    if (venueErr) console.error('[members/import] venue lookup failed:', venueErr.message || venueErr);
    if (settingsRes.error) console.warn('[members/import] venue settings lookup warning:', settingsRes.error.message || settingsRes.error);
    const idSecurity = readIdSecurityFromSettings(settingsRes.data || null);
    const minimumAge = idSecurity.minimum_age === 18 ? 18 : 21;
    const importSafety = readImportSafetySettings(settingsRes.data?.desk_customization || null);
    const requireFreshWaiver = req.body?.require_fresh_waiver === true;
    const rawTrainingBatch = sanitizeImportText(req.body?.training_batch || '');
    if (rawTrainingBatch && !TRAINING_BATCH_RE.test(rawTrainingBatch)) {
      return res.status(400).json({ success: false, error: 'Training Batch Name Must Be 1 To 100 Letters, Digits, Dashes Or Underscores' });
    }
    const trainingBatch = rawTrainingBatch || null;
    const rawSessionId = sanitizeImportText(req.body?.import_session_id || '');
    const importSessionId = SAFE_SESSION_RE.test(rawSessionId) ? rawSessionId : null;
    const notices = [];
    const unknownTiers = new Map();
    const relationshipRequests = [];
    const expiredIdFlags = [];
    const underageFlags = [];
    const updateDiffs = [];
    const matchedExistingIds = new Set();
    const suspendExpiredIds = req.body?.suspend_expired_ids === true;
    const syncMissingAction = req.body?.sync_missing_action === 'expire' ? 'expire' : null;

    const byId = new Map();
    const byName = new Map();
    const byEmail = new Map();
    const byNumber = new Map();
    const byPhone = new Map();
    const byQr = new Map();
    for (const ex of existingRows || []) {
      if (ex.id) byId.set(String(ex.id), ex);
      const nk = buildNameKey(ex.first_name, ex.last_name);
      if (nk && nk !== '|') indexIdentity(byName, nk, ex);
      if (ex.email) indexIdentity(byEmail, sanitizeImportText(ex.email).toLowerCase(), ex);
      if (ex.member_number) indexIdentity(byNumber, sanitizeImportText(ex.member_number).toLowerCase(), ex);
      const normExPhone = phoneDuplicateKey(ex.phone) || normalizeMigrationPhone(ex.phone);
      if (normExPhone) indexIdentity(byPhone, normExPhone, ex);
      if (ex.qr_code) indexIdentity(byQr, sanitizeImportText(ex.qr_code).toLowerCase(), ex);
    }
    const seenBatchQr = new Set();

    const prefix = (venue?.name || 'CLUB')
      .replace(/[^A-Za-z]/g, '')
      .substring(0, 4)
      .toUpperCase() || 'CLUB';

    let nextSeq = (existingRows?.length || 0) + 1;

    const toInsert = [];
    const toUpdate = [];
    const errors = [];
    const duplicates = [];
    let skipped = 0;

    // Track intra-batch keys and already-queued updates so duplicates within the same CSV don't double-update
    const seenBatchNames = new Set();
    const seenBatchEmails = new Set();
    const seenBatchNumbers = new Set();
    const seenBatchPhones = new Set();
    const queuedUpdateMemberIds = new Set();

    // Pre-seed cross-chunk keys seen in earlier chunks of a multi-chunk dry-run
    const priorSeen = req.body?.prior_seen && typeof req.body.prior_seen === 'object' ? req.body.prior_seen : null;
    if (isDryRun && priorSeen) {
      for (const k of Array.isArray(priorSeen.names) ? priorSeen.names : []) seenBatchNames.add(String(k));
      for (const k of Array.isArray(priorSeen.emails) ? priorSeen.emails : []) seenBatchEmails.add(String(k));
      for (const k of Array.isArray(priorSeen.numbers) ? priorSeen.numbers : []) seenBatchNumbers.add(String(k));
      for (const k of Array.isArray(priorSeen.phones) ? priorSeen.phones : []) seenBatchPhones.add(String(k));
      for (const k of Array.isArray(priorSeen.qr_codes) ? priorSeen.qr_codes : []) seenBatchQr.add(String(k));
      for (const id of Array.isArray(priorSeen.matched_existing_ids) ? priorSeen.matched_existing_ids : []) {
        matchedExistingIds.add(String(id));
      }
    }

    for (let i = 0; i < rows.length; i++) {
      const rowNum = baseOffset + i + 1;
      const raw = rows[i] || {};
      let firstName = sanitizeImportText(raw.first_name);
      let lastName = sanitizeImportText(raw.last_name);
      if ((!firstName || !lastName) && raw.full_name) {
        const split = splitFullNamePair(raw.full_name);
        if (!firstName && split.first_name) firstName = split.first_name;
        if (!lastName && split.last_name) lastName = split.last_name;
      }
      const displayName = `${firstName} ${lastName}`.trim() || sanitizeImportText(raw.full_name) || `Row ${rowNum}`;

      if (!firstName || !lastName) {
        errors.push({
          row: rowNum,
          name: displayName,
          reason: 'First Name And Last Name Are Required',
          raw,
        });
        continue;
      }

      // Validate dates & venue minimum age (18+ or 21+)
      const dob = normalizeImportDate(raw.date_of_birth);
      if (!dob.ok) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid Date Of Birth Format', raw });
        continue;
      }
      if (dob.value) {
        const ageYears = computeAgeYears(dob.value, todayKey);
        if (ageYears === null || ageYears < minimumAge) {
          underageFlags.push({
            row: rowNum,
            name: displayName,
            date_of_birth: dob.value,
            age_years: ageYears,
            min_age: minimumAge,
          });
          errors.push({
            row: rowNum,
            name: displayName,
            reason: `Member Must Be At Least ${minimumAge} Years Old For This Venue`,
            raw,
          });
          continue;
        }
      }
      const idExpiry = normalizeImportDate(raw.id_expiry);
      if (!idExpiry.ok) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid ID Expiry Date Format', raw });
        continue;
      }
      const complianceFlag = evaluateImportComplianceFlags({
        date_of_birth: dob.value,
        id_expiry: idExpiry.value,
        todayKey,
        minAge: minimumAge,
      });
      if (complianceFlag.expired_id) {
        expiredIdFlags.push({
          row: rowNum,
          name: displayName,
          id_expiry: idExpiry.value,
        });
      }
      const memExpiry = normalizeMembershipExpiry(raw.membership_expires);
      if (!memExpiry.ok) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid Membership Expiry Date Format', raw });
        continue;
      }

      // Validate numeric balances
      let timeBalance;
      if (raw.time_balance_minutes !== undefined && raw.time_balance_minutes !== null && String(raw.time_balance_minutes).trim() !== '') {
        const parsedTime = importBalance(raw.time_balance_minutes, false);
        if (!Number.isFinite(parsedTime) || parsedTime < 0) {
          errors.push({ row: rowNum, name: displayName, reason: 'Invalid Time Balance Value', raw });
          continue;
        }
        timeBalance = Math.round(parsedTime);
      }

      let compBalance;
      if (raw.comp_balance !== undefined && raw.comp_balance !== null && String(raw.comp_balance).trim() !== '') {
        const parsedComp = importBalance(raw.comp_balance, true);
        if (!Number.isFinite(parsedComp) || parsedComp < 0) {
          errors.push({ row: rowNum, name: displayName, reason: 'Invalid Comp Balance Value', raw });
          continue;
        }
        compBalance = Math.round(parsedComp * 100) / 100;
      }

      let startingRewardPoints;
      if (raw.starting_reward_points !== undefined && raw.starting_reward_points !== null && String(raw.starting_reward_points).trim() !== '') {
        const parsedPts = importBalance(raw.starting_reward_points, false);
        if (!Number.isFinite(parsedPts) || parsedPts < 0 || parsedPts > 1000000 || !Number.isInteger(parsedPts)) {
          errors.push({ row: rowNum, name: displayName, reason: 'Invalid Starting Reward Points Value', raw });
          continue;
        }
        startingRewardPoints = parsedPts;
      }

      // Validate status & responsible-gaming / ban flags
      let membershipStatus = 'active';
      const rawStatusStr = sanitizeImportText(raw.membership_status);
      if (rawStatusStr !== '') {
        const st = normalizeImportStatus(rawStatusStr);
        if (!VALID_STATUSES.has(st)) {
          errors.push({ row: rowNum, name: displayName, reason: `Invalid Status "${raw.membership_status}"`, raw });
          continue;
        }
        membershipStatus = st;
      }
      const rawSelfExclFlag = raw.self_excluded ?? raw.self_excl_flag ?? raw.exclusion_code;
      const rawBanFlag = raw.is_banned ?? raw.bar_flag ?? raw.ban_code;
      let autoSuspendedExpiredId = false;
      if (isTruthyComplianceFlag(rawSelfExclFlag) || (rawSelfExclFlag && normalizeImportStatus(rawSelfExclFlag) === 'self_excluded')) {
        membershipStatus = 'self_excluded';
      } else if (membershipStatus === 'active' && (isTruthyComplianceFlag(rawBanFlag) || (rawBanFlag && normalizeImportStatus(rawBanFlag) === 'banned'))) {
        membershipStatus = 'banned';
      } else if (complianceFlag.expired_id && suspendExpiredIds && membershipStatus === 'active') {
        membershipStatus = 'suspended';
        autoSuspendedExpiredId = true;
        notices.push({ row: rowNum, name: displayName, reason: `Auto-Suspended Due To Expired ID (${idExpiry.value})` });
      }

      const emailRaw = sanitizeImportText(raw.email);
      const email = emailRaw ? emailRaw : null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid Email Address', raw });
        continue;
      }
      const phoneRaw = sanitizeImportText(raw.phone);
      const intlPhone = normalizeInternationalPhone(phoneRaw);
      const phone = phoneRaw ? (intlPhone && phoneRaw.startsWith('+') ? intlPhone : phoneRaw) : null;
      const phoneKey = phoneDuplicateKey(phone) || normalizeMigrationPhone(phone) || '';
      const memberNumberRaw = sanitizeImportText(raw.member_number);
      // A paid plan comes across only with its expiry date; otherwise the
      // member starts with no plan (O-8: imports were given open-ended plans).
      // A tier word the room does not know is reported, never turned into
      // 'standard' without a word (wave 2, 2026-12-28).
      const tierRes = resolveImportTier(raw.membership_tier);
      if (!tierRes.ok) {
        const entry = unknownTiers.get(tierRes.key) || { label: sanitizeImportText(raw.membership_tier), count: 0 };
        entry.count += 1;
        unknownTiers.set(tierRes.key, entry);
        errors.push({ row: rowNum, name: displayName, reason: `${tierRes.reason}. Map It To A Commander Tier In The Preview`, raw });
        continue;
      }
      const tier = startingMembershipTier(tierRes.value, memExpiry.value);
      const historyRes = resolveImportHistory(raw, normalizeImportDate);
      if (!historyRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: historyRes.reason, raw });
        continue;
      }
      const memberTypeRes = resolveImportMemberType(raw.member_type);
      if (!memberTypeRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: memberTypeRes.reason, raw });
        continue;
      }
      const localeRes = resolveImportLocale(raw.preferred_locale);
      if (!localeRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: localeRes.reason, raw });
        continue;
      }
      const holdRes = resolveImportPaymentHold(raw.payment_hold, raw.payment_hold_reason);
      if (!holdRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: holdRes.reason, raw });
        continue;
      }
      const legacyRes = resolveLegacyCardCode(raw.legacy_card_code);
      if (!legacyRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: legacyRes.reason, raw });
        continue;
      }
      const legacyKey = legacyRes.value ? legacyRes.value.toLowerCase() : '';
      const waiverRes = requireFreshWaiver
        ? { ok: true, value: null }
        : resolveImportWaiver(raw.waiver_signed_date, raw.waiver_version, normalizeImportDate);
      if (!waiverRes.ok) {
        errors.push({ row: rowNum, name: displayName, reason: waiverRes.reason, raw });
        continue;
      }
      const householdRef = sanitizeImportText(raw.household_primary).slice(0, 120);
      const referredRef = sanitizeImportText(raw.referred_by).slice(0, 120);
      const rawNotesClean = sanitizeImportText(raw.notes);
      const rawNotesText = rawNotesClean ? rawNotesClean : null;
      if (rawNotesText && /\[LAWFUL-ERASURE-TOMBSTONE:/i.test(rawNotesText)) {
        errors.push({
          row: rowNum,
          name: displayName,
          reason: 'Cannot Import Lawful Erasure Tombstone Markers',
          raw,
        });
        continue;
      }
      if (rawNotesText && /\[SELF_EXCLUSION:[^\]]*\]/i.test(rawNotesText)) {
        membershipStatus = 'self_excluded';
      }
      let notes = mergeImportedNotesWithComplianceTags(rawNotesText, null);
      if (membershipStatus === 'self_excluded' && !/\[SELF_EXCLUSION:[^\]]*\]/i.test(String(notes || ''))) {
        const tag = buildSelfExclusionNoteTag({ exclusionType: 'self_exclusion', expiresAt: null });
        notes = notes ? `${notes} ${tag}`.trim() : tag;
      }

      // Address handling (either object or flat street/city/state/zip)
      const addrObj = raw.address && typeof raw.address === 'object'
        ? normalizeAddress(raw.address)
        : normalizeAddress({
          street: raw.address || raw.street || '',
          city: raw.city || '',
          state: raw.state || '',
          zip: raw.zip || '',
        });

      const nameKey = buildNameKey(firstName, lastName);
      const emailKey = email ? email.toLowerCase() : '';
      const numKey = memberNumberRaw ? memberNumberRaw.toLowerCase() : '';

      const explicitMergeId = sanitizeImportText(raw.merge_into_member_id);
      const explicitMergeTarget = explicitMergeId && UUID_VALUE_RE.test(explicitMergeId) ? byId.get(explicitMergeId) : null;
      if (explicitMergeId && !explicitMergeTarget) {
        errors.push({ row: rowNum, name: displayName, reason: 'Selected Merge Target Member Was Not Found In This Venue', raw });
        continue;
      }

      // Check existing DB match across Member Number, Email, Normalized Phone, and Full Name
      const matchedKeys = explicitMergeTarget
        ? [new Set([explicitMergeTarget])]
        : [
          numKey ? byNumber.get(numKey) : undefined,
          emailKey ? byEmail.get(emailKey) : undefined,
          phoneKey ? byPhone.get(phoneKey) : undefined,
          byName.get(nameKey),
        ].filter(Boolean);
      let existingMatch = explicitMergeTarget || undefined;
      if (matchedKeys.length) {
        const allMatchedMembers = new Set();
        for (const set of matchedKeys) {
          for (const m of set) {
            allMatchedMembers.add(m);
            if (m.id) matchedExistingIds.add(String(m.id));
          }
        }
        for (const m of allMatchedMembers) {
          if (isLawfullyErasedMember(m)) {
            existingMatch = m;
            break;
          }
        }
        if (existingMatch && isLawfullyErasedMember(existingMatch)) {
          errors.push({
            row: rowNum,
            name: displayName,
            reason: 'Cannot Import Over A Lawfully Erased Member Record',
            raw,
          });
          continue;
        }
      }
      const rowMergeOrUpdate = Boolean(explicitMergeTarget) || dedupMode === 'update';
      if (matchedKeys.length && rowMergeOrUpdate) {
        if (explicitMergeTarget) {
          // FA-06: Ensure explicit merge never hijacks or collides with another member's
          // member_number, email, or phone (or an earlier row in this same batch).
          const targetIdStr = String(explicitMergeTarget.id);
          const hasOtherOwner = (set) => Boolean(set && [...set].some((m) => String(m.id) !== targetIdStr));
          if ((numKey && (hasOtherOwner(byNumber.get(numKey)) || seenBatchNumbers.has(numKey)))
            || (emailKey && (hasOtherOwner(byEmail.get(emailKey)) || seenBatchEmails.has(emailKey)))
            || (phoneKey && (hasOtherOwner(byPhone.get(phoneKey)) || seenBatchPhones.has(phoneKey)))) {
            errors.push({
              row: rowNum,
              name: displayName,
              reason: 'Member Identifiers Conflict With Another Existing Record',
              raw,
            });
            continue;
          }
        } else {
          const candidates = [...matchedKeys[0]].filter(member => matchedKeys.every(matches => matches.has(member)));
          if (candidates.length !== 1) {
            errors.push({ row: rowNum, name: displayName, reason: 'Member Identifiers Match Multiple Records', raw });
            continue;
          }
          [existingMatch] = candidates;
          const numberConfirmed = Boolean(numKey && byNumber.get(numKey)?.has(existingMatch));
          const emailConfirmed = Boolean(emailKey && byEmail.get(emailKey)?.has(existingMatch));
          const phoneConfirmed = Boolean(phoneKey && byPhone.get(phoneKey)?.has(existingMatch));
          const existingNormPhone = phoneDuplicateKey(existingMatch.phone) || normalizeMigrationPhone(existingMatch.phone) || '';
          if (
            (numKey && !numberConfirmed && (existingMatch.member_number || (!emailConfirmed && !phoneConfirmed)))
            || (emailKey && !emailConfirmed && !numberConfirmed && (!phoneConfirmed || existingMatch.email))
            || (phoneKey && !phoneConfirmed && existingNormPhone && !numberConfirmed && !emailConfirmed)
          ) {
            errors.push({ row: rowNum, name: displayName, reason: 'Member Identifiers Conflict With Existing Record', raw });
            continue;
          }
        }
        const existingStatus = String(existingMatch.membership_status || '').trim().toLowerCase();
        const hasSelfExclNotes = evaluateMemberSelfExclusionNotes(existingMatch).excluded
          || /\[SELF_EXCLUSION:[^\]]*\]/i.test(String(existingMatch.notes || ''));
        if (existingStatus === 'banned' || existingStatus === 'self_excluded' || hasSelfExclNotes) {
          errors.push({
            row: rowNum,
            name: displayName,
            reason: 'Cannot Overwrite Or Reactivate A Banned Or Self-Excluded Member Via CSV Import',
            raw,
          });
          continue;
        }
      }

      // Check intra-batch duplicate
      const isIntraBatchDup = seenBatchNames.has(nameKey)
        || (emailKey && seenBatchEmails.has(emailKey))
        || (numKey && seenBatchNumbers.has(numKey))
        || (phoneKey && seenBatchPhones.has(phoneKey));

      if (matchedKeys.length || isIntraBatchDup) {
        const matchedBy = (numKey && (byNumber.has(numKey) || seenBatchNumbers.has(numKey)))
          ? 'Member Number'
          : (emailKey && (byEmail.has(emailKey) || seenBatchEmails.has(emailKey)))
            ? 'Email'
            : (phoneKey && (byPhone.has(phoneKey) || seenBatchPhones.has(phoneKey)))
              ? 'Phone'
              : 'Name';

        if (rowMergeOrUpdate && existingMatch && !queuedUpdateMemberIds.has(existingMatch.id)) {
          if (isLawfullyErasedMember(existingMatch)) {
            errors.push({
              row: rowNum,
              name: displayName,
              reason: 'Cannot Overwrite Lawfully Erased Privacy Tombstone',
              raw,
            });
            continue;
          }
          if (tierRes.value && tierRes.value !== 'standard' && tier === 'standard') {
            errors.push({ row: rowNum, name: displayName, reason: 'Invalid Membership Tier Or Missing Paid Plan Expiry', raw });
            continue;
          }
          if (legacyKey) {
            const owners = byQr.get(legacyKey);
            if ((owners && !owners.has(existingMatch)) || seenBatchQr.has(legacyKey)) {
              errors.push({ row: rowNum, name: displayName, reason: 'Legacy Card Code Already Belongs To Another Member', raw });
              continue;
            }
          }
          queuedUpdateMemberIds.add(existingMatch.id);
          if (numKey) seenBatchNumbers.add(numKey);
          if (emailKey) seenBatchEmails.add(emailKey);
          if (phoneKey) seenBatchPhones.add(phoneKey);
          const nowIso = new Date().toISOString();
          const hasExplicitStatusInput = Boolean(rawStatusStr || autoSuspendedExpiredId || rawSelfExclFlag !== undefined || rawBanFlag !== undefined || (rawNotesText && /\[SELF_EXCLUSION:[^\]]*\]/i.test(rawNotesText)));
          const patch = {
            updated_at: nowIso,
            last_edited_by: staff.display_name || 'CSV Import',
            last_edited_by_staff_id: staff.id || null,
            last_edited_at: nowIso,
          };
          if (firstName) patch.first_name = firstName;
          if (lastName) patch.last_name = lastName;
          if (phone) patch.phone = phone;
          if (email) patch.email = email;
          if (dob.value) patch.date_of_birth = dob.value;
          if (raw.id_type && sanitizeImportText(raw.id_type)) patch.id_type = sanitizeImportText(raw.id_type);
          if (raw.id_number && sanitizeImportText(raw.id_number)) patch.id_number = sanitizeImportText(raw.id_number);
          if (raw.id_state && sanitizeImportText(raw.id_state)) patch.id_state = sanitizeImportText(raw.id_state);
          if (idExpiry.value) patch.id_expiry = idExpiry.value;
          if (memExpiry.value) patch.membership_expires = memExpiry.value;
          if (tierRes.value) patch.membership_tier = tier;
          if (hasExplicitStatusInput) {
            patch.membership_status = membershipStatus;
            patch.membership_active = membershipStatus === 'active';
          }
          if (memberNumberRaw) patch.member_number = memberNumberRaw;
          if (rawNotesText !== null || membershipStatus === 'self_excluded') {
            let mergedNotes = mergeImportedNotesWithComplianceTags(rawNotesText, existingMatch.notes);
            if (membershipStatus === 'self_excluded' && !/\[SELF_EXCLUSION:[^\]]*\]/i.test(String(mergedNotes || ''))) {
              const tag = buildSelfExclusionNoteTag({ exclusionType: 'self_exclusion', expiresAt: null });
              mergedNotes = mergedNotes ? `${mergedNotes} ${tag}`.trim() : tag;
            }
            patch.notes = mergedNotes;
          }
          if (Object.keys(addrObj).length > 0) patch.address = addrObj;
          if (timeBalance !== undefined) patch.time_balance_minutes = timeBalance;
          if (compBalance !== undefined) patch.comp_balance = compBalance;
          Object.assign(patch, mergeHistoryForUpdate(existingMatch, historyRes.value));
          if (memberTypeRes.value) patch.member_type = memberTypeRes.value;
          if (localeRes.value) patch.preferred_locale = localeRes.value;
          // A CSV can place a cage hold but never release one the room placed.
          if (holdRes.hold === true) {
            patch.payment_hold = true;
            patch.payment_hold_reason = holdRes.reason || 'Imported Payment Hold';
          }
          if (waiverRes.value && !(existingMatch.signed_waiver_at || existingMatch.waiver_signed_at)) {
            patch.signed_waiver_at = waiverRes.value.signed_at;
            patch.waiver_signed_at = waiverRes.value.signed_at;
            if (waiverRes.value.version) {
              patch.signed_waiver_version = waiverRes.value.version;
              patch.waiver_version = waiverRes.value.version;
            }
          }
          if (legacyKey && String(existingMatch.qr_code || '').toLowerCase() !== legacyKey) {
            notices.push({ row: rowNum, name: displayName, reason: 'Legacy Card Code Not Applied: Member Already Has An Active Commander Card' });
          }
          if (householdRef || referredRef) {
            relationshipRequests.push({ row: rowNum, member_id: existingMatch.id, household_primary: householdRef, referred_by: referredRef });
          }

          const rowDiffs = buildUpdateDiffs(existingMatch, patch);
          if (rowDiffs.length > 0 && updateDiffs.length < 200) {
            updateDiffs.push({
              row: rowNum,
              member_id: existingMatch.id,
              member_number: existingMatch.member_number || null,
              name: `${existingMatch.first_name || ''} ${existingMatch.last_name || ''}`.trim() || displayName,
              matched_by: explicitMergeTarget ? 'Selected Merge' : matchedBy,
              diffs: rowDiffs,
            });
          }
          toUpdate.push({
            id: existingMatch.id,
            rowNum,
            name: displayName,
            patch,
            previousCompBalance: Number(existingMatch.comp_balance || 0),
            previousTimeBalance: Number(existingMatch.time_balance_minutes || 0),
            startingRewardPoints,
            isSelfExcluded: membershipStatus === 'self_excluded',
            raw,
          });
          duplicates.push({ row: rowNum, name: displayName, matched_by: explicitMergeTarget ? 'Selected Merge' : matchedBy, action: 'update' });
        } else {
          // Intra-batch safety escalation: if a later duplicate row in the same CSV marks
          // an already-queued new member as self_excluded or banned, never leave the kept row active.
          if (isIntraBatchDup && (membershipStatus === 'self_excluded' || membershipStatus === 'banned')) {
            const priorQueued = toInsert.find((queued) => {
              const qName = buildNameKey(queued.payload.first_name, queued.payload.last_name);
              const qEmail = queued.payload.email ? queued.payload.email.toLowerCase() : '';
              const qNum = queued.payload.member_number ? queued.payload.member_number.toLowerCase() : '';
              const qPhone = normalizeMigrationPhone(queued.payload.phone) || '';
              return (
                (numKey && qNum === numKey)
                || (emailKey && qEmail === emailKey)
                || (phoneKey && qPhone === phoneKey)
                || qName === nameKey
              );
            });
            if (priorQueued && priorQueued.payload.membership_status !== 'self_excluded') {
              if (membershipStatus === 'self_excluded' || priorQueued.payload.membership_status === 'active') {
                priorQueued.payload.membership_status = membershipStatus;
                priorQueued.payload.membership_active = false;
                if (membershipStatus === 'self_excluded') {
                  priorQueued.isSelfExcluded = true;
                  if (!/\[SELF_EXCLUSION:[^\]]*\]/i.test(String(priorQueued.payload.notes || ''))) {
                    const tag = buildSelfExclusionNoteTag({ exclusionType: 'self_exclusion', expiresAt: null });
                    priorQueued.payload.notes = priorQueued.payload.notes
                      ? `${priorQueued.payload.notes} ${tag}`.trim()
                      : tag;
                  }
                }
              }
            }
          }
          skipped++;
          duplicates.push({ row: rowNum, name: displayName, matched_by: matchedBy, action: 'skip' });
        }
        continue;
      }

      if (legacyKey && (byQr.has(legacyKey) || seenBatchQr.has(legacyKey))) {
        errors.push({ row: rowNum, name: displayName, reason: 'Legacy Card Code Already Belongs To Another Member', raw });
        continue;
      }

      seenBatchNames.add(nameKey);
      if (emailKey) seenBatchEmails.add(emailKey);
      if (phoneKey) seenBatchPhones.add(phoneKey);
      if (legacyKey) seenBatchQr.add(legacyKey);

      let finalMemberNumber = memberNumberRaw;
      if (!finalMemberNumber) {
        do {
          finalMemberNumber = `${prefix}-${String(nextSeq).padStart(5, '0')}`;
          nextSeq++;
        } while (byNumber.has(finalMemberNumber.toLowerCase()) || seenBatchNumbers.has(finalMemberNumber.toLowerCase()));
      }
      seenBatchNumbers.add(finalMemberNumber.toLowerCase());

      const insertPayload = {
        venue_id: venueId,
        member_number: finalMemberNumber,
        qr_code: legacyRes.value || generateImportMemberQrCode(venueId),
        first_name: firstName,
        last_name: lastName,
        email,
        phone,
        date_of_birth: dob.value,
        id_type: raw.id_type && sanitizeImportText(raw.id_type) ? sanitizeImportText(raw.id_type) : 'drivers_license',
        id_number: raw.id_number && sanitizeImportText(raw.id_number) ? sanitizeImportText(raw.id_number) : null,
        id_state: raw.id_state && sanitizeImportText(raw.id_state) ? sanitizeImportText(raw.id_state) : null,
        id_expiry: idExpiry.value,
        address: addrObj,
        membership_tier: tier,
        membership_status: membershipStatus,
        membership_active: membershipStatus === 'active',
        notes,
        created_by: staff.id || null,
      };
      if (memExpiry.value) insertPayload.membership_expires = memExpiry.value;
      if (timeBalance !== undefined) insertPayload.time_balance_minutes = timeBalance;
      if (compBalance !== undefined) insertPayload.comp_balance = compBalance;
      Object.assign(insertPayload, historyRes.value);
      if (memberTypeRes.value) insertPayload.member_type = memberTypeRes.value;
      if (localeRes.value) insertPayload.preferred_locale = localeRes.value;
      if (holdRes.hold === true) {
        insertPayload.payment_hold = true;
        insertPayload.payment_hold_reason = holdRes.reason || 'Imported Payment Hold';
      }
      if (waiverRes.value) {
        insertPayload.signed_waiver_at = waiverRes.value.signed_at;
        insertPayload.waiver_signed_at = waiverRes.value.signed_at;
        if (waiverRes.value.version) {
          insertPayload.signed_waiver_version = waiverRes.value.version;
          insertPayload.waiver_version = waiverRes.value.version;
        }
      }
      if (trainingBatch) insertPayload.test_batch = trainingBatch;

      toInsert.push({
        rowNum,
        name: displayName,
        payload: insertPayload,
        startingRewardPoints,
        isSelfExcluded: membershipStatus === 'self_excluded',
        numberGenerated: !memberNumberRaw,
        qrGenerated: !legacyRes.value,
        householdRef,
        referredRef,
        raw,
      });
    }

    let openingBalanceRowCount = 0;
    let totalOpeningCompDollars = 0;
    let totalOpeningTimeMinutes = 0;
    let selfExcludedCarryOverCount = 0;
    let bannedCarryOverCount = 0;
    for (const item of toInsert) {
      const cb = Number(item.payload.comp_balance || 0);
      const tb = Number(item.payload.time_balance_minutes || 0);
      if (cb > 0 || tb > 0) {
        openingBalanceRowCount += 1;
        totalOpeningCompDollars = Math.round((totalOpeningCompDollars + Math.max(0, cb)) * 100) / 100;
        totalOpeningTimeMinutes += Math.max(0, tb);
      }
      if (item.payload.membership_status === 'self_excluded') selfExcludedCarryOverCount += 1;
      if (item.payload.membership_status === 'banned') bannedCarryOverCount += 1;
    }
    for (const item of toUpdate) {
      const cb = Number(item.patch.comp_balance || 0);
      const tb = Number(item.patch.time_balance_minutes || 0);
      const compChanged = item.patch.comp_balance !== undefined
        && Math.abs(cb - Number(item.previousCompBalance || 0)) >= 0.01;
      const timeChanged = item.patch.time_balance_minutes !== undefined
        && tb !== Number(item.previousTimeBalance || 0);
      if (cb > 0 || tb > 0 || compChanged || timeChanged) {
        openingBalanceRowCount += 1;
        totalOpeningCompDollars = Math.round((totalOpeningCompDollars + Math.max(0, cb, compChanged ? Math.abs(cb - Number(item.previousCompBalance || 0)) : 0)) * 100) / 100;
        totalOpeningTimeMinutes += Math.max(0, tb, timeChanged ? Math.abs(tb - Number(item.previousTimeBalance || 0)) : 0);
      }
      if (item.patch.membership_status === 'self_excluded') selfExcludedCarryOverCount += 1;
      if (item.patch.membership_status === 'banned') bannedCarryOverCount += 1;
    }

    const screeningItems = [
      ...toInsert.map((item) => ({
        row: item.rowNum,
        first_name: item.payload.first_name,
        last_name: item.payload.last_name,
        date_of_birth: item.payload.date_of_birth,
      })),
      ...toUpdate.map((item) => ({
        row: item.rowNum,
        member_id: item.id,
        first_name: item.patch.first_name,
        last_name: item.patch.last_name,
        date_of_birth: item.patch.date_of_birth || null,
      })),
    ];
    const screening = screeningItems.length > 0
      ? await screenIncomingRows(screeningItems, { venueId, staff })
      : { flags: [], unavailable: false };
    const actorForSafety = await resolveApprovingStaff(req, staff);
    const actorRole = String(actorForSafety?.staff?.role || staff.role || '').toLowerCase();
    const ownerApprovalRequired = importSafety.owner_only_opening_balances
      && openingBalanceRowCount > 0
      && actorRole !== 'owner';

    if (isDryRun) {
      let requiresDualCustody = false;
      if (openingBalanceRowCount > 0) {
        const resolved = actorForSafety;
        if (resolved.error) {
          requiresDualCustody = true;
        } else {
          const solo = await checkSoloOwnerException(getSupabase(), venueId, resolved.staff);
          requiresDualCustody = !solo.allowed;
        }
      }
      if (ownerApprovalRequired) requiresDualCustody = true;
      let possibleDuplicates = [];
      try {
        possibleDuplicates = findNearDuplicates(
          toInsert.map((item) => ({
            row: item.rowNum,
            first_name: item.payload.first_name,
            last_name: item.payload.last_name,
            email: item.payload.email,
            phone: item.payload.phone,
            date_of_birth: item.payload.date_of_birth,
          })),
          (existingRows || []).filter((m) => !isLawfullyErasedMember(m)),
          { maxPerRow: 3, maxTotal: 200 }
        );
      } catch (nearErr) {
        console.warn('[members/import] near-duplicate scan warning:', nearErr?.message || nearErr);
      }
      let missingFromFile = null;
      if (syncMissingAction === 'expire') {
        const missingRows = (existingRows || []).filter((m) => (
          m.id
          && !matchedExistingIds.has(String(m.id))
          && String(m.membership_status || '').toLowerCase() === 'active'
          && (!m.member_type || String(m.member_type).toLowerCase() === 'player')
          && !isLawfullyErasedMember(m)
        ));
        missingFromFile = {
          count: missingRows.length,
          sample: missingRows.slice(0, 100).map((m) => ({
            id: m.id,
            name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member',
            member_number: m.member_number || null,
            membership_tier: m.membership_tier || 'standard',
            last_visit: m.last_visit ? String(m.last_visit).slice(0, 10) : null,
          })),
          member_ids: missingRows.slice(0, 2000).map((m) => m.id),
        };
      }
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          source_format: migrationReport.sourceFormat,
          source_label: migrationReport.sourceLabel,
          reconciliation: {
            totalRows: migrationReport.totalRows,
            validMembers: migrationReport.validMembers,
            duplicatePhones: migrationReport.duplicatePhones,
            totalCompBalanceDollars: migrationReport.totalCompBalanceDollars,
            parsedBlindLevels: migrationReport.parsedBlindLevels,
          },
          would_import: toInsert.length,
          would_update: toUpdate.length,
          would_skip: skipped,
          invalid: errors.length,
          opening_balance_rows: openingBalanceRowCount,
          total_opening_comp_dollars: totalOpeningCompDollars,
          total_opening_time_minutes: totalOpeningTimeMinutes,
          requires_dual_custody: requiresDualCustody,
          owner_approval_required: ownerApprovalRequired,
          opening_comp_alert_threshold: importSafety.opening_comp_alert_threshold,
          self_excluded_count: selfExcludedCarryOverCount,
          banned_count: bannedCarryOverCount,
          unknown_tiers: [...unknownTiers.entries()].map(([key, v]) => ({ key, label: v.label, count: v.count })),
          possible_duplicates: possibleDuplicates.map((d) => ({
            row: d.row,
            member_id: d.member_id,
            member_name: d.member_name,
            member_number: d.member_number || null,
            score: d.score,
            reasons: d.reasons,
          })),
          update_diffs: updateDiffs,
          compliance_flags: {
            min_age: minimumAge,
            expired_ids: expiredIdFlags.slice(0, 200),
            underage: underageFlags.slice(0, 200),
          },
          ...(missingFromFile ? { missing_from_file: missingFromFile } : {}),
          screening_flags: screening.flags,
          screening_unavailable: screening.unavailable,
          seen_keys: {
            names: [...seenBatchNames],
            emails: [...seenBatchEmails],
            numbers: [...seenBatchNumbers],
            phones: [...seenBatchPhones],
            qr_codes: [...seenBatchQr],
            matched_existing_ids: [...matchedExistingIds],
          },
          duplicates: duplicates.slice(0, 50),
          notices,
          errors,
        },
      });
    }

    if (screening.flags.length > 0 && req.body?.acknowledge_screening !== true) {
      return res.status(409).json({
        success: false,
        code: 'SCREENING_REVIEW_REQUIRED',
        error: 'Review The Compliance Screening Flags In The Preview Before Importing',
        screening_flags: screening.flags,
      });
    }

    const openingApprovalOut = {};
    if (openingBalanceRowCount > 0) {
      // Cross-device staged owner approval (Wave 3): if an owner already approved
      // this exact file SHA-256 and opening balance ceiling via /import-jobs,
      // honor that recorded approval without requiring a second live PIN at the desk.
      const stagedJobId = sanitizeImportText(req.body?.staged_job_id || '');
      const stagedFileSha = sanitizeImportText(req.body?.file_sha256 || '').toLowerCase();
      let satisfiedByStagedJob = false;
      if (stagedJobId && stagedFileSha) {
        const nowMs = Date.now();
        const stagedTtlMs = 24 * 60 * 60 * 1000;
        const stagedList = Array.isArray(settingsRes.data?.desk_customization?.member_import_jobs)
          ? settingsRes.data.desk_customization.member_import_jobs
          : [];
        const matchedJob = stagedList.find((j) => {
          if (!j || j.job_id !== stagedJobId || j.status !== 'approved') return false;
          const stagedTs = Date.parse(j.staged_at || '');
          const approvedTs = Date.parse(j.approved_at || '');
          if (!Number.isFinite(stagedTs) || !Number.isFinite(approvedTs)) return false;
          if ((nowMs - stagedTs) > stagedTtlMs) return false;
          if (String(j.file_sha256 || '').toLowerCase() !== stagedFileSha) return false;
          if (ownerApprovalRequired && String(j.approved_by_role || '').toLowerCase() !== 'owner') return false;
          return true;
        });
        if (matchedJob) {
          // FA-02: Sum any opening balances already committed under this staged_job_id
          // so a multi-chunk or replayed commit can never exceed the approved ceiling.
          let committedComps = 0;
          let committedTime = 0;
          let usageCheckOk = true;
          try {
            const { data: priorStagedLogs, error: usageErr } = await getSupabase()
              .from('commander_system_log')
              .select('details')
              .eq('venue_id', venueId)
              .eq('action', 'members_csv_import_batch')
              .order('created_at', { ascending: false })
              .limit(200);
            if (usageErr) {
              usageCheckOk = false;
            } else {
              for (const row of priorStagedLogs || []) {
                if (row?.details?.staged_job_id === matchedJob.job_id) {
                  committedComps += Number(row.details.opening_comp_dollars || 0);
                  committedTime += Number(row.details.opening_time_minutes || 0);
                }
              }
            }
          } catch {
            usageCheckOk = false;
          }
          const withinCompCeiling = (committedComps + totalOpeningCompDollars) <= (Number(matchedJob.opening_comp_dollars || 0) + 0.005);
          const withinTimeCeiling = (committedTime + totalOpeningTimeMinutes) <= Number(matchedJob.opening_time_minutes || 0);
          if (usageCheckOk && withinCompCeiling && withinTimeCeiling) {
            satisfiedByStagedJob = true;
            openingApprovalOut.dual_custody_verified = true;
            openingApprovalOut.approver_id = matchedJob.approved_by_id || null;
            openingApprovalOut.approver_name = matchedJob.approved_by_name || null;
            openingApprovalOut.approver_role = matchedJob.approved_by_role || 'owner';
            openingApprovalOut.staged_job_id = matchedJob.job_id;
          }
        }
      }
      if (!satisfiedByStagedJob) {
        const resolved = actorForSafety;
        if (resolved.error) {
          return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
        }
        if (
          await refuseWithoutDualCustody(getSupabase(), res, {
            venueId,
            amount: totalOpeningCompDollars,
            actorStaff: resolved.staff,
            terminalStaff: staff,
            req,
            what: 'Importing Non-Zero Opening Comp Or Time Balances',
            forceDualCustody: true,
            approvalOut: openingApprovalOut,
          })
        ) {
          return;
        }
        if (ownerApprovalRequired && String(openingApprovalOut.approver_role || '').toLowerCase() !== 'owner') {
          return res.status(403).json({
            success: false,
            code: 'OWNER_APPROVAL_REQUIRED',
            error: 'This Club Only Lets An Owner Approve Imported Opening Balances. Enter An Owner PIN.',
          });
        }
      }
    }

    let imported = 0;
    let updated = 0;
    let rewardPointsImported = 0;
    let compLogsCreated = 0;
    let selfExclusionsCreated = 0;
    let homeGroupSynced = 0;
    const pendingPointAdjustments = [];
    const pendingCompLogs = [];
    const pendingSelfExclusions = [];
    const committedRosterForHomeGroup = [];
    const staffUuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const createdByStaffId = staffUuidRe.test(String(staff.id || '')) ? staff.id : null;
    const createdByName = staff.display_name || staff.name || 'CSV Import';

    // Every new member, whether it came through the one bulk insert or the
    // row-by-row fallback, gets the same follow-up records (one function, so
    // the two paths cannot drift apart again).
    const createdMembers = [];
    const recordCreatedMember = (item, created) => {
      imported++;
      createdMembers.push({
        id: created.id,
        first_name: item.payload.first_name,
        last_name: item.payload.last_name,
        member_number: created.member_number || item.payload.member_number,
        qr_code: created.qr_code || item.payload.qr_code,
        membership_tier: item.payload.membership_tier,
        membership_status: item.payload.membership_status,
        has_email: Boolean(item.payload.email),
        has_phone: Boolean(item.payload.phone),
      });
      committedRosterForHomeGroup.push({
        first_name: item.payload.first_name,
        last_name: item.payload.last_name,
        phone: item.payload.phone,
        notes: item.payload.notes,
        membership_status: item.payload.membership_status,
      });
      if (item.householdRef || item.referredRef) {
        relationshipRequests.push({
          row: item.rowNum,
          member_id: created.id,
          household_primary: item.householdRef,
          referred_by: item.referredRef,
        });
      }
      if (item.isSelfExcluded) {
        pendingSelfExclusions.push({
          member_id: created.id,
          reason: sanitizeImportText(item.raw?.notes) || 'CSV Member Import Self-Exclusion Carry-Over',
        });
      }
      const openingComp = Math.round(((Number(item.payload.comp_balance) || 0) + Number.EPSILON) * 100) / 100;
      if (openingComp > 0) {
        pendingCompLogs.push({
          venue_id: venueId,
          member_id: created.id,
          amount: openingComp,
          balance_after: openingComp,
          type: 'award',
          comp_category: 'csv_import_opening_balance',
          reason: 'CSV Member Import Opening Comp Balance',
          authorized_by: createdByName,
          authorized_pin: Boolean(openingApprovalOut?.dual_custody_verified),
          processed_by: createdByStaffId,
          notes: `CSV Member Import Row #${item.rowNum}`,
          idempotency_key: idemKey
            ? `csv_import_comp:${venueId}:${idemKey}:${created.id}`
            : `csv_import_comp:${venueId}:${created.id}:row_${item.rowNum}`,
        });
      }
      if (item.startingRewardPoints > 0) {
        pendingPointAdjustments.push({
          rowNum: item.rowNum,
          name: item.name,
          raw: item.raw,
          isUpdate: false,
          payload: {
            venue_id: venueId,
            member_id: created.id,
            points_delta: item.startingRewardPoints,
            source: 'csv_import',
            reason: 'CSV Member Import Starting Points',
            created_by_staff_id: createdByStaffId,
            created_by_name: createdByName,
          },
        });
      }
    };

    // Next free generated member number: another import or a desk sign-up can
    // take a number between our roster read and our insert.
    const takenNumbers = new Set([...byNumber.keys()]);
    for (const item of toInsert) takenNumbers.add(String(item.payload.member_number).toLowerCase());
    const nextGeneratedNumber = () => {
      let candidate;
      do {
        candidate = `${prefix}-${String(nextSeq).padStart(5, '0')}`;
        nextSeq++;
      } while (takenNumbers.has(candidate.toLowerCase()));
      takenNumbers.add(candidate.toLowerCase());
      return candidate;
    };

    const insertOneMember = async (item) => {
      // Up to three tries when the only conflict is a number or card code we
      // generated ourselves; a conflict on a number or code from the file is a
      // real duplicate and is reported as one.
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: created, error: rowErr } = await getSupabase()
          .from('commander_members')
          .insert(item.payload)
          .select('id, member_number, qr_code')
          .maybeSingle();
        if (!rowErr) {
          if (!created?.id) throw new Error('Unconfirmed Member Insert');
          recordCreatedMember(item, created);
          return;
        }
        if (String(rowErr.code) !== '23505') {
          errors.push({
            row: item.rowNum,
            name: item.name,
            reason: safeClientErrorMessage(rowErr, 'Insert Failed'),
            raw: item.raw,
          });
          return;
        }
        const detail = `${rowErr.message || ''} ${rowErr.details || ''}`.toLowerCase();
        const numberConflict = detail.includes('member_number');
        const qrConflict = detail.includes('qr_code');
        if (numberConflict && item.numberGenerated) {
          item.payload.member_number = nextGeneratedNumber();
          continue;
        }
        if (qrConflict && item.qrGenerated) {
          item.payload.qr_code = generateImportMemberQrCode(venueId);
          continue;
        }
        if (!numberConflict && !qrConflict && (item.numberGenerated || item.qrGenerated) && attempt === 0) {
          if (item.numberGenerated) item.payload.member_number = nextGeneratedNumber();
          if (item.qrGenerated) item.payload.qr_code = generateImportMemberQrCode(venueId);
          continue;
        }
        skipped++;
        duplicates.push({
          row: item.rowNum,
          name: item.name,
          matched_by: qrConflict ? 'Legacy Card Code' : (numberConflict ? 'Member Number' : 'Existing Record'),
          action: 'skip',
        });
        return;
      }
      errors.push({ row: item.rowNum, name: item.name, reason: 'Could Not Assign A Free Member Number. Try Again.', raw: item.raw });
    };

    // Bulk insert new members (fallback to per-row insert only if bulk constraint fails)
    if (toInsert.length > 0) {
      const { data: insertedRows, error: bulkErr } = await getSupabase()
        .from('commander_members')
        .insert(toInsert.map((item) => item.payload))
        .select('id, member_number, qr_code');

      if (!bulkErr) {
        if (!Array.isArray(insertedRows) || insertedRows.length !== toInsert.length) throw new Error('Unconfirmed Bulk Insert');
        for (let idx = 0; idx < toInsert.length; idx++) {
          const created = insertedRows[idx];
          if (!created?.id) continue;
          recordCreatedMember(toInsert[idx], created);
        }
      } else if (/^(22|23)/.test(bulkErr.code)) {
        // Sub-batch in groups of 50 first so one colliding row out of 500 does not
        // degrade the other 450 clean rows to single-row inserts.
        console.warn('[members/import] bulk insert failed, retrying in 50-row sub-batches:', bulkErr.message);
        for (let off = 0; off < toInsert.length; off += 50) {
          const slice = toInsert.slice(off, off + 50);
          const { data: subRows, error: subErr } = await getSupabase()
            .from('commander_members')
            .insert(slice.map((item) => item.payload))
            .select('id, member_number, qr_code');
          if (!subErr && Array.isArray(subRows) && subRows.length === slice.length) {
            for (let idx = 0; idx < slice.length; idx++) {
              if (subRows[idx]?.id) recordCreatedMember(slice[idx], subRows[idx]);
            }
          } else if (!subErr || /^(22|23)/.test(subErr.code)) {
            await runInBatches(slice, 10, insertOneMember);
          } else {
            throw subErr;
          }
        }
      } else {
        throw bulkErr;
      }
    }

    // Apply updates for duplicate rows when on_duplicate === 'update' (batched concurrency of 10)
    await runInBatches(toUpdate, 10, async (item) => {
      const { data: saved, error: updErr } = await getSupabase()
        .from('commander_members')
        .update(item.patch)
        .eq('id', item.id)
        .eq('venue_id', venueId)
        .select('id')
        .maybeSingle();

      if (updErr || !saved) {
        errors.push({
          row: item.rowNum,
          name: item.name,
          reason: safeClientErrorMessage(updErr, 'Member Was No Longer Available To Update'),
          raw: item.raw,
        });
      } else {
        updated++;
        if (item.isSelfExcluded) {
          pendingSelfExclusions.push({
            member_id: item.id,
            reason: sanitizeImportText(item.raw?.notes) || 'CSV Member Import Self-Exclusion Carry-Over',
          });
        }
        if (item.patch.comp_balance !== undefined) {
          const nextComp = Math.round(((Number(item.patch.comp_balance) || 0) + Number.EPSILON) * 100) / 100;
          const prevComp = Math.round(((Number(item.previousCompBalance) || 0) + Number.EPSILON) * 100) / 100;
          const deltaComp = Math.round(((nextComp - prevComp) + Number.EPSILON) * 100) / 100;
          if (Math.abs(deltaComp) >= 0.01) {
            pendingCompLogs.push({
              venue_id: venueId,
              member_id: item.id,
              amount: deltaComp,
              balance_after: nextComp,
              type: deltaComp >= 0 ? 'award' : 'adjustment',
              comp_category: 'csv_import_opening_balance',
              reason: 'CSV Member Import Comp Balance Update',
              authorized_by: createdByName,
              authorized_pin: Boolean(openingApprovalOut?.dual_custody_verified),
              processed_by: createdByStaffId,
              notes: `CSV Member Import Row #${item.rowNum}`,
              idempotency_key: idemKey
                ? `csv_import_comp:${venueId}:${idemKey}:${item.id}`
                : `csv_import_comp:${venueId}:${item.id}:row_${item.rowNum}`,
            });
          }
        }
        if (item.startingRewardPoints > 0) {
          pendingPointAdjustments.push({
            rowNum: item.rowNum,
            name: item.name,
            raw: item.raw,
            isUpdate: true,
            payload: {
              venue_id: venueId,
              member_id: item.id,
              points_delta: item.startingRewardPoints,
              source: 'csv_import',
              reason: 'CSV Member Import Starting Points',
              created_by_staff_id: createdByStaffId,
              created_by_name: createdByName,
            },
          });
        }
      }
    });

    // Write starting reward points into the auditable adjustments ledger.
    // For updated duplicates, skip inserting a second csv_import row if one already exists.
    if (pendingPointAdjustments.length > 0) {
      await runInBatches(pendingPointAdjustments, 10, async (entry) => {
        const adj = entry.payload || entry;
        if (entry.isUpdate) {
          const { data: existingAdj, error: existingErr } = await getSupabase()
            .from('commander_reward_point_adjustments')
            .select('id')
            .eq('venue_id', venueId)
            .eq('member_id', adj.member_id)
            .eq('source', 'csv_import')
            .limit(1)
            .maybeSingle();
          if (existingErr) {
            console.warn('[members/import] existing csv_import check failed:', existingErr.message || existingErr);
            errors.push({
              row: entry.rowNum ?? null,
              name: entry.name || 'Member',
              reason: 'Could Not Verify Existing Imported Reward Points',
              raw: entry.raw,
            });
            return;
          }
          if (existingAdj) return;
        }
        const { error: adjErr } = await getSupabase()
          .from('commander_reward_point_adjustments')
          .insert(adj);
        if (adjErr) {
          console.warn('[members/import] starting reward points insert warning:', adjErr.message || adjErr);
          errors.push({
            row: entry.rowNum ?? null,
            name: entry.name || 'Member',
            reason: 'Member Saved, But Starting Reward Points Could Not Be Credited',
            raw: entry.raw,
          });
        } else {
          rewardPointsImported++;
        }
      });
    }

    // Persist opening comp balance entries into `commander_member_comp_log` so Member Profile,
    // Comps, Close-Day, and Live Arena Ledger reconcile every imported comp dollar.
    if (pendingCompLogs.length > 0) {
      try {
        for (let start = 0; start < pendingCompLogs.length; start += 200) {
          const slice = pendingCompLogs.slice(start, start + 200);
          const { data: insertedLogs, error: compLogErr } = await getSupabase()
            .from('commander_member_comp_log')
            .insert(slice)
            .select('id');
          if (compLogErr) {
            console.warn('[members/import] commander_member_comp_log insert warning:', compLogErr.message || compLogErr);
          } else {
            compLogsCreated += Array.isArray(insertedLogs) ? insertedLogs.length : slice.length;
          }
        }
      } catch (compLogEx) {
        console.warn('[members/import] commander_member_comp_log warning:', compLogEx?.message || compLogEx);
      }
    }

    // Persist mandatory Responsible Gaming self-exclusion carry-over rows into `commander_self_exclusions`
    if (pendingSelfExclusions.length > 0) {
      try {
        const targetMemberIds = [...new Set(pendingSelfExclusions.map((e) => e.member_id).filter(Boolean))];
        let existingExclSet = new Set();
        if (targetMemberIds.length > 0) {
          const { data: existingExcl, error: existingExclErr } = await getSupabase()
            .from('commander_self_exclusions')
            .select('member_id')
            .eq('venue_id', venueId)
            .in('member_id', targetMemberIds)
            .is('lifted_at', null);
          if (existingExclErr) {
            console.warn('[members/import] commander_self_exclusions read warning:', existingExclErr.message || existingExclErr);
          }
          existingExclSet = new Set((existingExcl || []).map((r) => String(r.member_id)));
        }
        const newExclRows = pendingSelfExclusions
          .filter((e) => e.member_id && !existingExclSet.has(String(e.member_id)))
          .map((e) => ({
            venue_id: venueId,
            member_id: e.member_id,
            exclusion_type: 'self_exclusion',
            exclusion_status: 'active',
            scope: 'venue',
            reason: String(e.reason || 'CSV Member Import Self-Exclusion Carry-Over').slice(0, 500),
            acknowledged: true,
          }));
        if (newExclRows.length > 0) {
          const { data: insExcl, error: exclErr } = await getSupabase()
            .from('commander_self_exclusions')
            .insert(newExclRows)
            .select('id');
          if (exclErr) {
            console.warn('[members/import] commander_self_exclusions insert warning:', exclErr.message || exclErr);
          } else {
            selfExclusionsCreated = Array.isArray(insExcl) ? insExcl.length : newExclRows.length;
          }
        }
      } catch (exclEx) {
        console.warn('[members/import] commander_self_exclusions warning:', exclEx?.message || exclEx);
      }
    }

    // Optional Home Game Group Roster Sync: when a Home Game venue has a linked `home_group_id`
    // (or the signed-in host explicitly supplies an owned/administered `home_group_id`), mirror
    // newly imported players into `commander_home_members` (`is_roster_only: true`) so both
    // the Home Game Group Roster and Commander Waitlist/Tournaments share the imported list.
    const requestedGroupId = sanitizeImportText(req.body?.home_group_id || venue?.home_group_id || '');
    if (
      req.body?.sync_home_group !== false
      && committedRosterForHomeGroup.length > 0
      && UUID_VALUE_RE.test(requestedGroupId)
    ) {
      try {
        const callerUid = staffUuidRe.test(String(staff.user_id || staff.linked_user_id || ''))
          ? String(staff.user_id || staff.linked_user_id)
          : null;
        const { data: groupRow, error: groupReadErr } = await getSupabase()
          .from('commander_home_groups')
          .select('id, owner_id')
          .eq('id', requestedGroupId)
          .maybeSingle();
        if (groupReadErr) {
          console.warn('[members/import] commander_home_groups read warning:', groupReadErr.message || groupReadErr);
        }
        let authorizedForGroup = Boolean(
          groupRow && (
            String(venue?.home_group_id || '') === String(groupRow.id)
            || (callerUid && String(groupRow.owner_id || '') === callerUid)
          )
        );
        if (groupRow && !authorizedForGroup && callerUid) {
          const { data: mgrMem, error: mgrMemErr } = await getSupabase()
            .from('commander_home_members')
            .select('role, status')
            .eq('group_id', requestedGroupId)
            .eq('user_id', callerUid)
            .in('role', ['owner', 'admin'])
            .eq('status', 'approved')
            .maybeSingle();
          if (mgrMemErr) {
            console.warn('[members/import] commander_home_members role read warning:', mgrMemErr.message || mgrMemErr);
          }
          authorizedForGroup = Boolean(mgrMem);
        }
        if (authorizedForGroup) {
          const { rows: existingHomeMembers } = await readAllPages(
            () => getSupabase()
              .from('commander_home_members')
              .select('id, display_name, phone')
              .eq('group_id', requestedGroupId),
            { maxRows: 20000 }
          );
          const seenHomeNames = new Set(
            (existingHomeMembers || [])
              .map((m) => sanitizeImportText(m?.display_name).toLowerCase())
              .filter(Boolean)
          );
          const seenHomePhones = new Set(
            (existingHomeMembers || [])
              .map((m) => normalizeMigrationPhone(m?.phone))
              .filter(Boolean)
          );
          const nowHomeIso = new Date().toISOString();
          const homeInserts = [];
          for (const item of committedRosterForHomeGroup) {
            const disp = `${item.first_name} ${item.last_name}`.trim();
            const dispKey = disp.toLowerCase();
            const phKey = normalizeMigrationPhone(item.phone);
            if ((dispKey && seenHomeNames.has(dispKey)) || (phKey && seenHomePhones.has(phKey))) {
              continue;
            }
            if (dispKey) seenHomeNames.add(dispKey);
            if (phKey) seenHomePhones.add(phKey);
            homeInserts.push({
              group_id: requestedGroupId,
              display_name: disp.slice(0, 120),
              phone: item.phone || null,
              host_private_note: item.notes ? String(item.notes).slice(0, 500) : null,
              role: 'member',
              status: item.membership_status === 'banned' || item.membership_status === 'self_excluded' ? 'banned' : 'approved',
              is_roster_only: true,
              added_by_user_id: callerUid,
              joined_at: nowHomeIso,
            });
          }
          if (homeInserts.length > 0) {
            const { data: insHome, error: homeErr } = await getSupabase()
              .from('commander_home_members')
              .insert(homeInserts)
              .select('id');
            if (!homeErr) {
              homeGroupSynced = Array.isArray(insHome) ? insHome.length : homeInserts.length;
            }
          }
        }
      } catch (homeSyncEx) {
        console.warn('[members/import] home group roster sync warning:', homeSyncEx?.message || homeSyncEx);
      }
    }

    // Household and referral links resolve against the roster as it now stands
    // (members created a moment ago included). A link to someone later in the
    // file comes back as pending_links and the page links it after the last chunk.
    let relationshipsLinked = 0;
    let pendingLinks = [];
    if (relationshipRequests.length > 0) {
      const roster = [
        ...(existingRows || []),
        ...createdMembers.map((m) => {
          const src = toInsert.find((t) => t.payload.member_number === m.member_number);
          return {
            id: m.id,
            member_number: m.member_number,
            email: src?.payload.email || null,
            phone: src?.payload.phone || null,
            household_primary_member_id: null,
          };
        }),
      ];
      const plan = planRelationshipLinks(relationshipRequests, roster);
      relationshipsLinked = await applyRelationshipPatches(plan.patches, venueId, errors);
      pendingLinks = plan.pending;
      for (const n of plan.notices) notices.push({ row: n.row, name: 'Member', reason: n.reason });
    }

    if (openingBalanceRowCount > 0 && (imported > 0 || updated > 0)) {
      await logAudit({
        venueId,
        staffId: createdByStaffId,
        userId: staffUuidRe.test(String(staff.user_id || '')) ? staff.user_id : null,
        actorType: 'staff',
        action: 'member_import_opening_balances',
        actionCategory: normalizeAuditCategory('cashier'),
        targetType: 'venue',
        targetId: String(venueId),
        targetName: venue?.name || `Venue #${venueId}`,
        changes: {
          opening_balance_rows: openingBalanceRowCount,
          total_comp_dollars: totalOpeningCompDollars,
          total_time_minutes: totalOpeningTimeMinutes,
          imported,
          updated,
        },
        metadata: {
          category_detail: 'cashier',
          actor_name: createdByName,
          ...(openingApprovalOut.approver_id ? { dual_custody_approver_id: openingApprovalOut.approver_id } : {}),
          ...(openingApprovalOut.approver_role ? { dual_custody_approver_role: openingApprovalOut.approver_role } : {}),
          ...(openingApprovalOut.staged_job_id ? { staged_job_id: openingApprovalOut.staged_job_id } : {}),
          ...(openingApprovalOut.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
        },
        req,
      }).catch((auditErr) => {
        console.warn('[members/import] opening balance audit log warning:', auditErr?.message || auditErr);
      });

      // Owner alert when one batch carries more opening comps than the owner's
      // chosen threshold (Settings on the Member Import page).
      if (importSafety.opening_comp_alert_threshold > 0 && totalOpeningCompDollars >= importSafety.opening_comp_alert_threshold) {
        const { error: alertErr } = await getSupabase().from('commander_notifications').insert({
          venue_id: venueId,
          channel: 'in_app',
          notification_type: 'custom',
          title: 'Owner Alert: Large Opening Comp Import',
          message: `${createdByName} Imported $${totalOpeningCompDollars.toFixed(2)} In Opening Comp Balances Across ${openingBalanceRowCount} Members (Alert Threshold $${importSafety.opening_comp_alert_threshold.toFixed(2)}).`,
          status: 'pending',
          metadata: {
            alert_kind: 'owner_member_import_opening_comps',
            restricted_to_roles: ['owner'],
            severity: 'high',
            alert_code: 'MEMBER_IMPORT_OPENING_COMPS_OVER_THRESHOLD',
            staff_id: createdByStaffId,
            staff_name: createdByName,
            total_opening_comp_dollars: totalOpeningCompDollars,
            opening_balance_rows: openingBalanceRowCount,
            threshold: importSafety.opening_comp_alert_threshold,
            approver_id: openingApprovalOut.approver_id || null,
          },
        });
        if (alertErr) console.warn('[members/import] owner opening comp alert warning:', alertErr.message || alertErr);
      }
    }

    if (imported > 0 || updated > 0) {
      recordStaffAction({
        staff,
        req,
        category: 'members',
        action: 'members_csv_imported',
        targetType: 'member_import',
        targetId: String(venueId),
        message: `CSV Member Import: ${imported} Imported, ${updated} Updated, ${skipped} Skipped`,
        metadata: {
          imported,
          updated,
          skipped,
          failed: errors.length,
          reward_points_imported: rewardPointsImported,
          comp_logs_created: compLogsCreated,
          self_exclusions_created: selfExclusionsCreated,
          home_group_synced: homeGroupSynced,
        },
      }).catch(() => {});
    }

    const responseData = {
      dry_run: false,
      imported,
      updated,
      skipped,
      failed: errors.length,
      ...(rewardPointsImported > 0 ? { reward_points_imported: rewardPointsImported } : {}),
      ...(compLogsCreated > 0 ? { comp_log_entries_created: compLogsCreated } : {}),
      ...(selfExclusionsCreated > 0 ? { self_exclusion_rows_created: selfExclusionsCreated } : {}),
      ...(homeGroupSynced > 0 ? { home_group_synced: homeGroupSynced } : {}),
      ...(relationshipsLinked > 0 ? { relationships_linked: relationshipsLinked } : {}),
      created_member_ids: createdMembers.map((m) => m.id),
      created_members: createdMembers,
      pending_links: pendingLinks,
      duplicates: duplicates.slice(0, 50),
      notices,
      errors,
    };

    // The history and replay record never holds player identity (names,
    // phones, emails, ID numbers, card codes): counts, row numbers and ids only.
    if (idemKey || imported > 0 || updated > 0) {
      try {
        const { error: idemWriteErr } = await getSupabase()
          .from('commander_system_log')
          .insert({
            venue_id: venueId,
            action: 'members_csv_import_batch',
            performed_by: createdByStaffId,
            performed_by_name: createdByName,
            details: {
              idempotency_key: idemKey || null,
              import_session_id: importSessionId,
              ...(openingApprovalOut.staged_job_id ? {
                staged_job_id: openingApprovalOut.staged_job_id,
                opening_comp_dollars: totalOpeningCompDollars,
                opening_time_minutes: totalOpeningTimeMinutes,
              } : {}),
              file_label: sanitizeImportText(fileName).replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 80) || null,
              training_batch: trainingBatch,
              chunk_row_offset: baseOffset,
              committed_at: new Date().toISOString(),
              response_data: sanitizeImportResponseForLog(responseData),
            },
          });
        if (idemWriteErr) {
          console.warn('[members/import] import history log write warning:', idemWriteErr.message || idemWriteErr);
        }
      } catch {
        // Non-fatal in minimal test mocks lacking commander_system_log
      }
    }

    return res.status(200).json({
      success: true,
      replayed: false,
      data: responseData,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/members/import.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
