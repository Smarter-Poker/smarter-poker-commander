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

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/import');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MAX_BATCH_SIZE = 250;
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
  return `${String(first || '').trim().toLowerCase()}::${String(last || '').trim().toLowerCase()}`;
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
          .select('id, user_id, first_name, last_name, email, phone, member_number, membership_status, notes, comp_balance, time_balance_minutes')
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

    const byName = new Map();
    const byEmail = new Map();
    const byNumber = new Map();
    const byPhone = new Map();
    for (const ex of existingRows || []) {
      const nk = buildNameKey(ex.first_name, ex.last_name);
      if (nk !== '::') indexIdentity(byName, nk, ex);
      if (ex.email) indexIdentity(byEmail, sanitizeImportText(ex.email).toLowerCase(), ex);
      if (ex.member_number) indexIdentity(byNumber, sanitizeImportText(ex.member_number).toLowerCase(), ex);
      const normExPhone = normalizeMigrationPhone(ex.phone);
      if (normExPhone) indexIdentity(byPhone, normExPhone, ex);
    }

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
      if (isTruthyComplianceFlag(rawSelfExclFlag) || (rawSelfExclFlag && normalizeImportStatus(rawSelfExclFlag) === 'self_excluded')) {
        membershipStatus = 'self_excluded';
      } else if (membershipStatus === 'active' && (isTruthyComplianceFlag(rawBanFlag) || (rawBanFlag && normalizeImportStatus(rawBanFlag) === 'banned'))) {
        membershipStatus = 'banned';
      }

      const emailRaw = sanitizeImportText(raw.email);
      const email = emailRaw ? emailRaw : null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid Email Address', raw });
        continue;
      }
      const phoneRaw = sanitizeImportText(raw.phone);
      const phone = phoneRaw ? phoneRaw : null;
      const phoneKey = normalizeMigrationPhone(phone) || '';
      const memberNumberRaw = sanitizeImportText(raw.member_number);
      // A paid plan comes across only with its expiry date; otherwise the
      // member starts with no plan (O-8: imports were given open-ended plans).
      const tier = startingMembershipTier(raw.membership_tier, memExpiry.value);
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

      // Check existing DB match across Member Number, Email, Normalized Phone, and Full Name
      const matchedKeys = [
        numKey ? byNumber.get(numKey) : undefined,
        emailKey ? byEmail.get(emailKey) : undefined,
        phoneKey ? byPhone.get(phoneKey) : undefined,
        byName.get(nameKey),
      ].filter(Boolean);
      let existingMatch;
      if (matchedKeys.length) {
        const allMatchedMembers = new Set();
        for (const set of matchedKeys) {
          for (const m of set) allMatchedMembers.add(m);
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
      if (matchedKeys.length && dedupMode === 'update') {
        const candidates = [...matchedKeys[0]].filter(member => matchedKeys.every(matches => matches.has(member)));
        if (candidates.length !== 1) {
          errors.push({ row: rowNum, name: displayName, reason: 'Member Identifiers Match Multiple Records', raw });
          continue;
        }
        [existingMatch] = candidates;
        const numberConfirmed = Boolean(numKey && byNumber.get(numKey)?.has(existingMatch));
        const emailConfirmed = Boolean(emailKey && byEmail.get(emailKey)?.has(existingMatch));
        const phoneConfirmed = Boolean(phoneKey && byPhone.get(phoneKey)?.has(existingMatch));
        const existingNormPhone = normalizeMigrationPhone(existingMatch.phone) || '';
        if (
          (numKey && !numberConfirmed && (existingMatch.member_number || (!emailConfirmed && !phoneConfirmed)))
          || (emailKey && !emailConfirmed && !numberConfirmed && (!phoneConfirmed || existingMatch.email))
          || (phoneKey && !phoneConfirmed && existingNormPhone && !numberConfirmed && !emailConfirmed)
        ) {
          errors.push({ row: rowNum, name: displayName, reason: 'Member Identifiers Conflict With Existing Record', raw });
          continue;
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

        if (dedupMode === 'update' && existingMatch && !queuedUpdateMemberIds.has(existingMatch.id)) {
          if (isLawfullyErasedMember(existingMatch)) {
            errors.push({
              row: rowNum,
              name: displayName,
              reason: 'Cannot Overwrite Lawfully Erased Privacy Tombstone',
              raw,
            });
            continue;
          }
          if (raw.membership_tier && tier === 'standard' && String(raw.membership_tier).trim().toLowerCase() !== 'standard') {
            errors.push({ row: rowNum, name: displayName, reason: 'Invalid Membership Tier Or Missing Paid Plan Expiry', raw });
            continue;
          }
          queuedUpdateMemberIds.add(existingMatch.id);
          const nowIso = new Date().toISOString();
          const hasExplicitStatusInput = Boolean(rawStatusStr || rawSelfExclFlag !== undefined || rawBanFlag !== undefined || (rawNotesText && /\[SELF_EXCLUSION:[^\]]*\]/i.test(rawNotesText)));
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
          if (raw.membership_tier) patch.membership_tier = tier;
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
          duplicates.push({ row: rowNum, name: displayName, matched_by: matchedBy, action: 'update' });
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

      seenBatchNames.add(nameKey);
      if (emailKey) seenBatchEmails.add(emailKey);
      if (phoneKey) seenBatchPhones.add(phoneKey);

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
        qr_code: generateImportMemberQrCode(venueId),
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

      toInsert.push({
        rowNum,
        name: displayName,
        payload: insertPayload,
        startingRewardPoints,
        isSelfExcluded: membershipStatus === 'self_excluded',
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

    if (isDryRun) {
      let requiresDualCustody = false;
      if (openingBalanceRowCount > 0) {
        const resolved = await resolveApprovingStaff(req, staff);
        if (resolved.error) {
          requiresDualCustody = true;
        } else {
          const solo = await checkSoloOwnerException(getSupabase(), venueId, resolved.staff);
          requiresDualCustody = !solo.allowed;
        }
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
          self_excluded_count: selfExcludedCarryOverCount,
          banned_count: bannedCarryOverCount,
          seen_keys: {
            names: [...seenBatchNames],
            emails: [...seenBatchEmails],
            numbers: [...seenBatchNumbers],
            phones: [...seenBatchPhones],
          },
          duplicates: duplicates.slice(0, 50),
          errors,
        },
      });
    }

    const openingApprovalOut = {};
    if (openingBalanceRowCount > 0) {
      const resolved = await resolveApprovingStaff(req, staff);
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

    // Bulk insert new members (fallback to per-row insert only if bulk constraint fails)
    if (toInsert.length > 0) {
      const { data: insertedRows, error: bulkErr } = await getSupabase()
        .from('commander_members')
        .insert(toInsert.map((item) => item.payload))
        .select('id');

      if (!bulkErr) {
        if (!Array.isArray(insertedRows) || insertedRows.length !== toInsert.length) throw new Error('Unconfirmed Bulk Insert');
        imported = insertedRows.length;
        for (let idx = 0; idx < toInsert.length; idx++) {
          const item = toInsert[idx];
          const newMemberId = insertedRows[idx]?.id;
          if (!newMemberId) continue;
          committedRosterForHomeGroup.push({
            first_name: item.payload.first_name,
            last_name: item.payload.last_name,
            phone: item.payload.phone,
            notes: item.payload.notes,
            membership_status: item.payload.membership_status,
          });
          if (item.isSelfExcluded) {
            pendingSelfExclusions.push({
              member_id: newMemberId,
              reason: sanitizeImportText(item.raw?.notes) || 'CSV Member Import Self-Exclusion Carry-Over',
            });
          }
          const openingComp = Math.round(((Number(item.payload.comp_balance) || 0) + Number.EPSILON) * 100) / 100;
          if (openingComp > 0) {
            pendingCompLogs.push({
              venue_id: venueId,
              member_id: newMemberId,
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
                ? `csv_import_comp:${venueId}:${idemKey}:${newMemberId}`
                : `csv_import_comp:${venueId}:${newMemberId}:row_${item.rowNum}`,
            });
          }
          const pts = item.startingRewardPoints;
          if (pts > 0) {
            pendingPointAdjustments.push({
              rowNum: item.rowNum,
              name: item.name,
              raw: item.raw,
              isUpdate: false,
              payload: {
                venue_id: venueId,
                member_id: newMemberId,
                points_delta: pts,
                source: 'csv_import',
                reason: 'CSV Member Import Starting Points',
                created_by_staff_id: createdByStaffId,
                created_by_name: createdByName,
              },
            });
          }
        }
      } else if (/^(22|23)/.test(bulkErr.code)) {
        console.warn('[members/import] bulk insert failed, falling back to batched row-level:', bulkErr.message);
        await runInBatches(toInsert, 10, async (item) => {
          const { data: created, error: rowErr } = await getSupabase()
            .from('commander_members')
            .insert(item.payload)
            .select('id')
            .maybeSingle();
          if (rowErr) {
            if (rowErr.code === '23505') {
              skipped++;
            } else {
              errors.push({
                row: item.rowNum,
                name: item.name,
                reason: safeClientErrorMessage(rowErr, 'Insert Failed'),
                raw: item.raw,
              });
            }
          } else if (!created?.id) {
            throw new Error('Unconfirmed Member Insert');
          } else {
            imported++;
            committedRosterForHomeGroup.push({
              first_name: item.payload.first_name,
              last_name: item.payload.last_name,
              phone: item.payload.phone,
              notes: item.payload.notes,
              membership_status: item.payload.membership_status,
            });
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
          }
        });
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
              .select('display_name, phone')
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
          ...(openingApprovalOut.approver?.id ? { dual_custody_approver_id: openingApprovalOut.approver.id } : {}),
          ...(openingApprovalOut.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
        },
        req,
      }).catch((auditErr) => {
        console.warn('[members/import] opening balance audit log warning:', auditErr?.message || auditErr);
      });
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
      duplicates: duplicates.slice(0, 50),
      errors,
    };

    if (idemKey) {
      try {
        const { error: idemWriteErr } = await getSupabase()
          .from('commander_system_log')
          .insert({
            venue_id: venueId,
            action: 'members_csv_import_batch',
            performed_by: createdByStaffId,
            performed_by_name: createdByName,
            details: {
              idempotency_key: idemKey,
              response_data: responseData,
            },
          });
        if (idemWriteErr) {
          console.warn('[members/import] idempotency log write warning:', idemWriteErr.message || idemWriteErr);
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
