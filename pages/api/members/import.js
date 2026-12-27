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
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { evaluateMemberSelfExclusionNotes } from '../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import { safeClientErrorMessage } from '../../../src/lib/commander/safeApiError';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { parseSwitcherMigrationInput } from '../../../src/lib/commander/migrationParsers';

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
const VALID_STATUSES = new Set(['active', 'suspended', 'expired', 'banned']);
// Competitor exports (PokerAtlas, Bravo, TableCaptain) word statuses their own
// way; the common words map onto ours, anything else is still refused below.
const STATUS_ALIASES = new Map([
  ['current', 'active'], ['good standing', 'active'], ['member', 'active'], ['enabled', 'active'], ['open', 'active'],
  ['inactive', 'expired'], ['lapsed', 'expired'], ['past due', 'expired'], ['cancelled', 'expired'], ['canceled', 'expired'], ['closed', 'expired'],
  ['on hold', 'suspended'], ['hold', 'suspended'], ['paused', 'suspended'], ['frozen', 'suspended'], ['disabled', 'suspended'],
  ['barred', 'banned'], ['trespassed', 'banned'], ['86d', 'banned'],
]);
export function normalizeImportStatus(raw) {
  const st = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  return STATUS_ALIASES.get(st) || st.replace(/ /g, '_');
}

/**
 * Normalize YYYY-MM-DD or MM/DD/YYYY into YYYY-MM-DD, or null when empty.
 */
export function normalizeImportDate(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const s = String(raw).trim();
  if (!s) return { ok: true, value: null };

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    if (isDateKey(s)) return { ok: true, value: s };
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

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const key = businessDateKey(parsed);
    if (key) return { ok: true, value: key };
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
        .select('name')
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
    for (const ex of existingRows || []) {
      const nk = buildNameKey(ex.first_name, ex.last_name);
      if (nk !== '::') indexIdentity(byName, nk, ex);
      if (ex.email) indexIdentity(byEmail, String(ex.email).trim().toLowerCase(), ex);
      if (ex.member_number) indexIdentity(byNumber, String(ex.member_number).trim().toLowerCase(), ex);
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
    const queuedUpdateMemberIds = new Set();

    for (let i = 0; i < rows.length; i++) {
      const rowNum = baseOffset + i + 1;
      const raw = rows[i] || {};
      const firstName = String(raw.first_name || '').trim();
      const lastName = String(raw.last_name || '').trim();
      const displayName = `${firstName} ${lastName}`.trim() || `Row ${rowNum}`;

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

      // Validate status
      let membershipStatus = 'active';
      if (raw.membership_status !== undefined && raw.membership_status !== null && String(raw.membership_status).trim() !== '') {
        const st = normalizeImportStatus(raw.membership_status);
        if (!VALID_STATUSES.has(st)) {
          errors.push({ row: rowNum, name: displayName, reason: `Invalid Status "${raw.membership_status}"`, raw });
          continue;
        }
        membershipStatus = st;
      }

      const email = raw.email ? String(raw.email).trim() : null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errors.push({ row: rowNum, name: displayName, reason: 'Invalid Email Address', raw });
        continue;
      }
      const phone = raw.phone ? String(raw.phone).trim() : null;
      const memberNumberRaw = raw.member_number ? String(raw.member_number).trim() : '';
      // A paid plan comes across only with its expiry date; otherwise the
      // member starts with no plan (O-8: imports were given open-ended plans).
      const tier = startingMembershipTier(raw.membership_tier, memExpiry.value);
      const rawNotesText = raw.notes ? String(raw.notes).trim() : null;
      if (rawNotesText && /\[LAWFUL-ERASURE-TOMBSTONE:/i.test(rawNotesText)) {
        errors.push({
          row: rowNum,
          name: displayName,
          reason: 'Cannot Import Lawful Erasure Tombstone Markers',
          raw,
        });
        continue;
      }
      const notes = mergeImportedNotesWithComplianceTags(rawNotesText, null);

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

      // Check existing DB match
      const matchedKeys = [byNumber.get(numKey), byEmail.get(emailKey), byName.get(nameKey)].filter(Boolean);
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
        const numberConfirmed = byNumber.get(numKey)?.has(existingMatch);
        const emailConfirmed = byEmail.get(emailKey)?.has(existingMatch);
        if ((numKey && !numberConfirmed && (existingMatch.member_number || !emailConfirmed))
          || (emailKey && !emailConfirmed && !numberConfirmed)) {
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
        || (numKey && seenBatchNumbers.has(numKey));

      if (matchedKeys.length || isIntraBatchDup) {
        const matchedBy = (numKey && (byNumber.has(numKey) || seenBatchNumbers.has(numKey)))
          ? 'Member Number'
          : (emailKey && (byEmail.has(emailKey) || seenBatchEmails.has(emailKey)))
            ? 'Email'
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
          if (raw.id_type && String(raw.id_type).trim()) patch.id_type = String(raw.id_type).trim();
          if (raw.id_number && String(raw.id_number).trim()) patch.id_number = String(raw.id_number).trim();
          if (raw.id_state && String(raw.id_state).trim()) patch.id_state = String(raw.id_state).trim();
          if (idExpiry.value) patch.id_expiry = idExpiry.value;
          if (memExpiry.value) patch.membership_expires = memExpiry.value;
          if (raw.membership_tier) patch.membership_tier = tier;
          if (raw.membership_status) patch.membership_status = membershipStatus;
          if (memberNumberRaw) patch.member_number = memberNumberRaw;
          if (rawNotesText !== null) {
            patch.notes = mergeImportedNotesWithComplianceTags(rawNotesText, existingMatch.notes);
          }
          if (Object.keys(addrObj).length > 0) patch.address = addrObj;
          if (timeBalance !== undefined) patch.time_balance_minutes = timeBalance;
          if (compBalance !== undefined) patch.comp_balance = compBalance;

          toUpdate.push({ id: existingMatch.id, rowNum, name: displayName, patch, startingRewardPoints, raw });
          duplicates.push({ row: rowNum, name: displayName, matched_by: matchedBy, action: 'update' });
        } else {
          skipped++;
          duplicates.push({ row: rowNum, name: displayName, matched_by: matchedBy, action: 'skip' });
        }
        continue;
      }

      seenBatchNames.add(nameKey);
      if (emailKey) seenBatchEmails.add(emailKey);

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
        id_type: raw.id_type ? String(raw.id_type).trim() : 'drivers_license',
        id_number: raw.id_number ? String(raw.id_number).trim() : null,
        id_state: raw.id_state ? String(raw.id_state).trim() : null,
        id_expiry: idExpiry.value,
        address: addrObj,
        membership_tier: tier,
        membership_status: membershipStatus,
        notes,
        created_by: staff.id || null,
      };
      if (memExpiry.value) insertPayload.membership_expires = memExpiry.value;
      if (timeBalance !== undefined) insertPayload.time_balance_minutes = timeBalance;
      if (compBalance !== undefined) insertPayload.comp_balance = compBalance;

      toInsert.push({ rowNum, name: displayName, payload: insertPayload, startingRewardPoints, raw });
    }

    if (isDryRun) {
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
          duplicates: duplicates.slice(0, 50),
          errors,
        },
      });
    }

    let openingBalanceRowCount = 0;
    let totalOpeningCompDollars = 0;
    let totalOpeningTimeMinutes = 0;
    for (const item of toInsert) {
      const cb = Number(item.payload.comp_balance || 0);
      const tb = Number(item.payload.time_balance_minutes || 0);
      if (cb > 0 || tb > 0) {
        openingBalanceRowCount += 1;
        totalOpeningCompDollars = Math.round((totalOpeningCompDollars + Math.max(0, cb)) * 100) / 100;
        totalOpeningTimeMinutes += Math.max(0, tb);
      }
    }
    for (const item of toUpdate) {
      const cb = Number(item.patch.comp_balance || 0);
      const tb = Number(item.patch.time_balance_minutes || 0);
      if (cb > 0 || tb > 0) {
        openingBalanceRowCount += 1;
        totalOpeningCompDollars = Math.round((totalOpeningCompDollars + Math.max(0, cb)) * 100) / 100;
        totalOpeningTimeMinutes += Math.max(0, tb);
      }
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
    const pendingPointAdjustments = [];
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
          const pts = item.startingRewardPoints;
          if (pts > 0 && insertedRows[idx]?.id) {
            pendingPointAdjustments.push({
              rowNum: item.rowNum,
              name: item.name,
              raw: item.raw,
              isUpdate: false,
              payload: {
                venue_id: venueId,
                member_id: insertedRows[idx].id,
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
        metadata: { imported, updated, skipped, failed: errors.length, reward_points_imported: rewardPointsImported },
      }).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      data: {
        dry_run: false,
        imported,
        updated,
        skipped,
        failed: errors.length,
        ...(rewardPointsImported > 0 ? { reward_points_imported: rewardPointsImported } : {}),
        duplicates: duplicates.slice(0, 50),
        errors,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/members/import.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
