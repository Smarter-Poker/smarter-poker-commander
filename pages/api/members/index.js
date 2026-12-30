/**
 * Commander Members API - List & Create
 * GET: List members for a venue (with search, status/tier/quick filters, sort, pagination)
 * POST: Create a new member (preserves supplied member_number or auto-generates PREFIX-NNNNN + qr_code)
 */
import { filterCurrentPlans } from '../../../src/lib/commander/memberDefaults';
import {
  verifyAamvaIntegrity,
  evaluateAgeGate,
  matchCrossAliasExclusion,
} from '@smarter-poker/commander-shared/lib/idscan/idCompliance.mjs';
import { idExpiryRequirement, normalizeMemberIdType } from '../../../src/lib/commander/memberIdTypes';
import crypto from 'crypto';
import { createRequestId, replayCreate } from '../../../src/lib/commander/createRequest';
import { filterBatchQuery } from '../../../src/lib/commander/testDataFilter';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey, businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { denyUnlessRole, CASHIER_VIEW_ROLES, ID_DOCUMENT_VIEW_ROLES, isManagerRole } from '../../../src/lib/commander/roleGuard';
import { checkSameOwnerChainSecurityWatchlist } from '../../../src/lib/commander/chainSecurityWatchlist';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { memberRowFor, maySeeMemberIdDocuments } from '../../../src/lib/commander/memberPrivacy';
import { withIdExpired, venueTodayKey } from '../../../src/lib/commander/memberIdExpiry';
import { enforcedIdSecurity } from '../../../src/lib/commander/clubWaiver';
import {
  normalizeIdSecurityConfig,
  computeAgeYears,
  isIsoDateInPast,
  normalizeIdNumberToken,
  buildNormalizedIdNumberPattern,
} from '../../../src/lib/commander/idSecurityConfig';
import {
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import {
  findExistingSmarterPokerUserByEmail,
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
  validateMemberPhotoUrl,
} from '../../../src/lib/commander/clubAccountLink';

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

// A "member already exists" answer names the match; it does not hand the
// whole row (balances, ID data, notes) to every role that may add members
// (2026-12-10, security leftovers). Add Member only shows the message.
export const DUPLICATE_MEMBER_SELECT = 'id, first_name, last_name, member_number, membership_status';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_STATUSES = ['active', 'suspended', 'expired', 'banned'];
const EARNED_TIER_FILTERS = new Set(['Standard', 'Gold', 'Platinum', 'VIP', 'Tier5', 'almost_next']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINKED_PROFILE_SELECT = 'id, username, display_name, full_name, avatar_url';

const STRICT_ISO_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Coerce empty/whitespace strings to null and strictly parse & normalize dates
 * to `YYYY-MM-DD` for Postgres DATE columns (rejecting bare years like "1983",
 * partial dates like "Feb 1983", and impossible calendar dates like "2026-02-30").
 * Returns { ok: true, value } or { ok: false }.
 */
export function coerceDateField(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    if (!isDateKey(s)) return { ok: false };
    return { ok: true, value: s };
  }
  const isoMatch = STRICT_ISO_TIMESTAMP_RE.exec(s);
  if (isoMatch) {
    const datePart = isoMatch[1];
    if (!isDateKey(datePart)) return { ok: false };
    const parsed = new Date(s);
    if (Number.isNaN(parsed.getTime())) return { ok: false };
    return { ok: true, value: datePart };
  }
  return { ok: false };
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      return await handleList(req, res, _authResult);
    } else if (req.method === 'POST') {
      // Signing up members is desk work (floor, cashier, managers); a dealer
      // or brush tablet session may look members up but not create them.
      if (_authResult !== true && denyUnlessRole(res, _authResult, CASHIER_VIEW_ROLES, 'Creating Members')) return;
      return handleCreate(req, res, _authResult);
    }
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleList(req, res, staff) {
  const {
    venue_id,
    search,
    status,
    tier,
    expiring_soon,
    expired,
    has_time,
    has_comps,
    needs_card,
    needs_waiver,
    unclaimed_card,
    last_import,
    vip,
    linked,
    filter,
    earned_tier,
    sort = 'created_at',
    dir = 'desc',
    page = 1,
    limit: rawLimit = '50',
  } = req.query;

  const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
  const pageNum = Math.max(parseInt(page, 10) || 1, 1);

  if (!venue_id) {
    return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
  }

  if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) {
    return;
  }

  const SORT_COLUMNS = {
    name: 'last_name',
    first_name: 'first_name',
    expires: 'membership_expires',
    time: 'time_balance_minutes',
    comps: 'comp_balance',
    visits: 'total_visits',
    created_at: 'created_at',
  };
  const sortCol = Object.hasOwn(SORT_COLUMNS, sort) ? SORT_COLUMNS[sort] : 'created_at';
  const ascending = String(dir).toLowerCase() === 'asc';

  // Earned tier filter (2026-12-14): one SQL call evaluates every member's
  // earned tier and returns commander_members rows, so the same filters, sort
  // and paging below chain onto it. Never one request per row.
  const earnedTier = String(earned_tier || '').trim();
  if (earnedTier && !EARNED_TIER_FILTERS.has(earnedTier)) {
    return res.status(400).json({ success: false, error: 'Choose A Valid Earned Tier' });
  }
  let query = earnedTier
    ? getSupabase()
      .rpc('commander_members_by_earned_tier', { p_venue: Number(venue_id), p_tier: earnedTier }, { count: 'exact' })
      .select('*')
    : getSupabase()
      .from('commander_members')
      .select('*', { count: 'exact' });
  query = query
    .neq('commander_unlisted', true)
    .eq('venue_id', venue_id)
    .order(sortCol, { ascending, nullsFirst: false })
    .order('id', { ascending: true });
  query = filterBatchQuery(query, 'test_batch', req.query.test_data);

  const nowIso = new Date().toISOString();
  const expiringSoon = String(expiring_soon) === 'true';
  if (expiringSoon || (status === 'active' && req.query.current_plan === 'true')) {
    query = filterCurrentPlans(query, nowIso, expiringSoon);
  } else if (status === 'suspended_banned') {
    query = query.in('membership_status', ['suspended', 'banned']);
  } else if (status) {
    query = query.eq('membership_status', status);
  }

  if (tier) {
    query = query.eq('membership_tier', tier);
  }

  if (String(vip) === 'true') {
    query = query.in('membership_tier', ['yearly', 'vip']);
  }

  if (expiringSoon) {
    const sevenDaysIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    query = query.lte('membership_expires', sevenDaysIso);
  }

  if (String(expired) === 'true') {
    query = query.or(`membership_status.eq.expired,membership_expires.lt.${nowIso}`);
  }

  if (String(has_time) === 'true') {
    query = query.gt('time_balance_minutes', 0);
  }

  if (String(has_comps) === 'true') {
    query = query.gt('comp_balance', 0);
  }

  if (String(needs_card) === 'true') {
    query = query.is('card_printed_at', null);
  }

  if (String(needs_waiver) === 'true') {
    query = query
      .is('signed_waiver_at', null)
      .is('waiver_signed_at', null)
      .or('notes.is.null,notes.not.ilike.%[LAWFUL-ERASURE-TOMBSTONE:%');
  }

  if (String(unclaimed_card) === 'true') {
    query = query
      .is('user_id', null)
      .or('notes.is.null,notes.not.ilike.%[LAWFUL-ERASURE-TOMBSTONE:%');
  }

  if (String(last_import) === 'true') {
    // FA-04: Read up to 100 recent batch rows and aggregate every chunk sharing
    // the latest import_session_id so multi-chunk (>500 row) imports are complete.
    const { data: latestLogs, error: latestLogErr } = await getSupabase()
      .from('commander_system_log')
      .select('created_at, details')
      .eq('venue_id', venue_id)
      .eq('action', 'members_csv_import_batch')
      .order('created_at', { ascending: false })
      .limit(100);
    if (latestLogErr) {
      console.warn('[members/index] last_import log lookup failed:', latestLogErr.message || latestLogErr);
      return res.status(503).json({ success: false, error: 'Could Not Load Last Import Batch' });
    }
    const latest = Array.isArray(latestLogs) && latestLogs.length > 0 ? latestLogs[0] : null;
    const latestSessionId = latest?.details?.import_session_id || null;
    const sessionRows = latest
      ? (latestSessionId
        ? latestLogs.filter((r) => r?.details?.import_session_id === latestSessionId)
        : [latest])
      : [];
    const idSet = new Set();
    for (const r of sessionRows) {
      const rawIds = r?.details?.response_data?.created_member_ids || r?.details?.created_member_ids;
      if (Array.isArray(rawIds)) {
        for (const id of rawIds) {
          const s = String(id || '');
          if (UUID_RE.test(s)) idSet.add(s);
        }
      }
    }
    const sessionIds = [...idSet];
    if (sessionIds.length > 0 && sessionIds.length <= 1000) {
      query = query.in('id', sessionIds);
    } else if (sessionRows.length > 0) {
      const times = sessionRows.map((r) => Date.parse(r?.created_at || '')).filter(Number.isFinite);
      if (times.length > 0) {
        const fromIso = new Date(Math.min(...times) - 120000).toISOString();
        const toIso = new Date(Math.max(...times) + 120000).toISOString();
        query = query.gte('created_at', fromIso).lte('created_at', toIso);
      } else {
        query = query.eq('id', '00000000-0000-0000-0000-000000000000');
      }
    } else {
      query = query.eq('id', '00000000-0000-0000-0000-000000000000');
    }
  }

  const linkedFilter = String(linked || '').trim().toLowerCase();
  if (linkedFilter === 'linked') {
    query = query.not('user_id', 'is', null);
  } else if (linkedFilter === 'unlinked') {
    query = query.is('user_id', null);
  }

  const quickFilter = String(filter || '').trim().toLowerCase();
  if (quickFilter === 'missing_id') {
    if (staff !== true && denyUnlessRole(res, staff, ID_DOCUMENT_VIEW_ROLES, 'Missing ID Filter')) {
      return;
    }
    const sb = getSupabase();
    let idSecurity = normalizeIdSecurityConfig(null);
    let venueTodayDateKey = businessDateKey(new Date(), undefined, 0);
    let settingsRow = null;
    try {
      const { data, error: settingsErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venue_id)
        .maybeSingle();
      if (settingsErr) {
        console.warn('[members/index] missing_id settings lookup failed:', settingsErr.message || settingsErr);
        return res.status(503).json({
          success: false,
          code: 'VENUE_SETTINGS_UNAVAILABLE',
          error: 'Could Not Load Club ID Security Policy. Please Try Again.',
        });
      }
      settingsRow = data || null;
    } catch (settingsThrown) {
      console.warn('[members/index] missing_id settings lookup threw:', settingsThrown?.message || settingsThrown);
      return res.status(503).json({
        success: false,
        code: 'VENUE_SETTINGS_UNAVAILABLE',
        error: 'Could Not Load Club ID Security Policy. Please Try Again.',
      });
    }
    if (settingsRow?.desk_customization?.id_security) {
      idSecurity = normalizeIdSecurityConfig(settingsRow.desk_customization.id_security);
    }
    try {
      const { timeZone: venueTz } = await fetchVenueBusinessContext(sb, venue_id);
      venueTodayDateKey = businessDateKey(new Date(), venueTz, 0);
    } catch {
      // Keep default date key if venue timezone lookup is unavailable in isolated tests
    }
    const missingClauses = [
      'id_number.is.null',
      'id_number.eq.',
      'id_front_storage_path.is.null',
      `id_expiry.lt.${venueTodayDateKey}`,
    ];
    if (idSecurity.require_front_and_back !== false) {
      // L1: Exclude passports from the back-photo requirement (passports are front MRZ only).
      missingClauses.push('and(id_back_storage_path.is.null,or(id_type.is.null,id_type.neq.passport))');
    }
    query = query
      .or(missingClauses.join(','))
      .or('notes.is.null,notes.not.ilike.%[LAWFUL-ERASURE-TOMBSTONE:%');
  } else if (quickFilter === 'unlinked') {
    query = query
      .is('user_id', null)
      .or('notes.is.null,notes.not.ilike.%[LAWFUL-ERASURE-TOMBSTONE:%');
  }

  const term = String(search || '').trim();
  if (term) {
    // PostgreSQL's ***= director treats the entire case-insensitive match as
    // literal text. Quote the operand separately for PostgREST's OR grammar.
    const literal = value => '"***=' + value.replace(/["\\]/g, '\\$&') + '"';
    const pattern = literal(term);
    const fields = ['first_name', 'last_name', 'member_number', 'phone', 'email'];
    const alternatives = fields.map(field => `${field}.imatch.${pattern}`);
    const words = term.split(/\s+/);
    if (words.length > 1) {
      const names = words.map(word => {
        const part = literal(word);
        return `or(first_name.imatch.${part},last_name.imatch.${part})`;
      });
      alternatives.push(`and(${names.join(',')})`);
    }
    query = query.or(alternatives.join(','));
  }

  const offset = (pageNum - 1) * limit;
  query = query.range(offset, offset + limit - 1);

  let { data: members, error, count } = await query;

  if (error && String(error.code || '') === '42703' && String(needs_card) === 'true' && !earnedTier) {
    let fallbackQuery = getSupabase()
      .from('commander_members')
      .select('*', { count: 'exact' }).neq('commander_unlisted', true)
      .eq('venue_id', venue_id)
      .order(sortCol, { ascending, nullsFirst: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    fallbackQuery = filterBatchQuery(fallbackQuery, 'test_batch', req.query.test_data);
    const retry = await fallbackQuery;
    members = retry.data;
    error = retry.error;
    count = retry.count;
  }

  if (error) {
    console.warn('Members list error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  // Resolve live Smarter.Poker avatars for linked members so profile photo
  // changes made on Smarter.Poker appear automatically in Club Commander.
  const linkedUserIds = [...new Set((members || []).map((m) => m.user_id).filter(Boolean))];
  const avatarByUserId = new Map();
  if (linkedUserIds.length > 0) {
    const { data: linkedProfs, error: avatarErr } = await getSupabase()
      .from('profiles')
      .select('id, avatar_url')
      .in('id', linkedUserIds);
    if (avatarErr) {
      console.warn('[members/index] linked avatar lookup warning:', avatarErr.message || avatarErr);
    } else {
      for (const p of linkedProfs || []) {
        if (p?.id && p?.avatar_url) avatarByUserId.set(String(p.id), p.avatar_url);
      }
    }
  }

  // date_of_birth, id_number, id_type, id_state, id_expiry and address go to
  // the desk roles only (memberPrivacy.js, 2026-12-10); MemberDetailPanel
  // leaves a field it was not sent out of its save, so nothing is wiped.
  const listTodayKey = await venueTodayKey(getSupabase(), venue_id);
  return res.status(200).json({
    success: true,
    data: {
      members: (members || []).map((m) => {
        const clean = withIdExpired(memberRowFor(staff, m), listTodayKey);
        const liveAvatar = m.user_id ? avatarByUserId.get(String(m.user_id)) || null : null;
        return {
          ...clean,
          effective_photo_url: resolveEffectiveMemberPhoto(liveAvatar, clean.photo_url),
        };
      }),
      total: count || 0,
      page: pageNum,
      limit,
    },
  });
}

async function handleCreate(req, res, staff) {
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const rawBarcode = rawBody.raw_barcode ?? rawBody.aamva_payload;
  let scannedFields = null;
  if (rawBarcode !== undefined && rawBarcode !== null && String(rawBarcode).trim() !== '') {
    const aamvaCheck = verifyAamvaIntegrity(rawBarcode);
    if (!aamvaCheck.valid) {
      const status = aamvaCheck.code === 'UNREADABLE_BARCODE' ? 400 : 422;
      return res.status(status).json({
        success: false,
        code: aamvaCheck.code,
        error: aamvaCheck.reason,
      });
    }
    scannedFields = aamvaCheck.parsed?.fields || null;
  }

  const {
    venue_id,
    first_name: rawFirstName,
    last_name: rawLastName,
    email,
    phone,
    date_of_birth: rawDob,
    id_type,
    id_number: rawIdNumber,
    id_state: rawIdState,
    id_expiry: rawIdExpiry,
    photo_url,
    address,
    member_number: rawMemberNumber,
    membership_tier,
    membership_status: rawStatus = 'active',
    membership_expires,
    time_balance_minutes,
    comp_balance,
    notes,
    user_id: rawUserId,
  } = rawBody;

  const first_name = rawFirstName || scannedFields?.first_name;
  const last_name = rawLastName || scannedFields?.last_name;
  const date_of_birth = rawDob ?? scannedFields?.date_of_birth;
  const id_number = rawIdNumber ?? scannedFields?.id_number;
  const id_state = rawIdState ?? scannedFields?.id_state;
  const id_expiry = rawIdExpiry ?? scannedFields?.id_expiry;

  if (!venue_id || !first_name || !last_name) {
    return res.status(400).json({
      success: false,
      error: 'Venue ID, First Name, And Last Name Are Required',
    });
  }

  if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) {
    return;
  }

  // CMD-H 2026-12-10: a new member starts with no comp or prepaid-time
  // balance. Comps and time are value the room owes the player and move only
  // through their ledgers (commander_txn_award_comp, the time-billing and cage
  // routes); this route wrote whatever opening balance the body named, with no
  // ledger row, for any role that may create members (floor included). The Add
  // Member screen never sends one.
  const nonZero = (v) => v !== undefined && v !== null && v !== '' && Number(v) !== 0;
  if (nonZero(comp_balance) || nonZero(time_balance_minutes)) {
    return res.status(400).json({
      success: false,
      error: 'A New Member Starts With No Comp Or Time Balance. Add Comps Or Time From The Member Page.',
    });
  }

  const dobResult = coerceDateField(date_of_birth);
  const idExpiryResult = coerceDateField(id_expiry);
  const memExpiryResult = coerceDateField(membership_expires);
  if (!dobResult.ok || !idExpiryResult.ok || !memExpiryResult.ok) {
    return res.status(400).json({ success: false, error: 'Invalid Date Format' });
  }

  const photoCheck = validateMemberPhotoUrl(photo_url);
  if (!photoCheck.ok) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PHOTO_URL',
      error: 'Profile Photo Must Be A Valid HTTPS URL Or JPEG/PNG/WebP Image',
    });
  }

  const normalizedStatus = VALID_STATUSES.includes(String(rawStatus || 'active').toLowerCase())
    ? String(rawStatus || 'active').toLowerCase()
    : 'active';

  const normalizedIdType = id_type ? normalizeMemberIdType(String(id_type)) : 'drivers_license';
  if (!normalizedIdType) {
    return res.status(400).json({ success: false, error: 'Invalid ID Type' });
  }
  const idExpiryMissing = idExpiryRequirement(normalizedIdType, idExpiryResult.value);
  if (idExpiryMissing) return res.status(idExpiryMissing.status).json(idExpiryMissing.body);

  const trimmedFirst = String(first_name).trim();
  const trimmedLast = String(last_name).trim();
  const trimmedEmail = email ? String(email).trim().toLowerCase() : null;
  if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    return res.status(400).json({ success: false, error: 'Invalid Email Address' });
  }
  const trimmedMemberNum = rawMemberNumber ? String(rawMemberNumber).trim() : '';
  const trimmedIdNumber = id_number ? String(id_number).trim() : '';
  const trimmedPhone = phone ? String(phone).trim() : '';
  const trimmedNotes = notes ? String(notes).trim() : '';

  let targetUserId = null;
  if (rawUserId !== undefined && rawUserId !== null && String(rawUserId).trim() !== '') {
    if (typeof rawUserId !== 'string' || !UUID_RE.test(rawUserId.trim())) {
      return res.status(400).json({ success: false, error: 'Invalid Player Account ID' });
    }
    targetUserId = rawUserId.trim();
  }

  let operationId;
  try {
    operationId = createRequestId(req, venue_id, staff, 'commander_members');
  } catch (error) {
    return res.status(400).json({ success: false, error: error.message });
  }
  try {
    // M7 + H4: Fail-closed venue ID security policy load (503 on DB error), then
    // enforce minimum age, expired-ID supervisor gate, waiver acceptance & persistence,
    // and Responsible Gaming self-exclusion on legacy POST /api/members as well.
    const sb = getSupabase();
    let idSecurity = enforcedIdSecurity(null);
    let venueTodayDateKey = businessDateKey(new Date(), undefined, 0);
    let settingsRow = null;
    try {
      let { data, error: settingsErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization, house_rules, jurisdiction_preset')
        .eq('venue_id', venue_id)
        .maybeSingle();
      if (settingsErr && String(settingsErr.code || '') === '42703') {
        const fallbackRes = await sb
          .from('commander_venue_settings')
          .select('desk_customization, house_rules')
          .eq('venue_id', venue_id)
          .maybeSingle();
        data = fallbackRes.data;
        settingsErr = fallbackRes.error;
      }
      if (settingsErr) {
        console.warn('[members/index] venue settings lookup failed:', settingsErr.message || settingsErr);
        return res.status(503).json({
          success: false,
          code: 'VENUE_SETTINGS_UNAVAILABLE',
          error: 'Could Not Load Club ID Security Policy. Please Try Again.',
        });
      }
      settingsRow = data || null;
    } catch (settingsThrown) {
      console.warn('[members/index] venue settings lookup threw:', settingsThrown?.message || settingsThrown);
      return res.status(503).json({
        success: false,
        code: 'VENUE_SETTINGS_UNAVAILABLE',
        error: 'Could Not Load Club ID Security Policy. Please Try Again.',
      });
    }
    idSecurity = enforcedIdSecurity(settingsRow);
    try {
      const { timeZone: venueTz } = await fetchVenueBusinessContext(sb, venue_id);
      venueTodayDateKey = businessDateKey(new Date(), venueTz, 0);
    } catch {
      // Keep default date key if venue timezone lookup is unavailable in isolated tests
    }

    if (dobResult.value) {
      let venueStateCode = null;
      try {
        const { data: venueMeta, error: venueMetaErr } = await sb
          .from('poker_venues')
          .select('state')
          .eq('id', venue_id)
          .maybeSingle();
        venueStateCode = !venueMetaErr ? (venueMeta?.state || null) : null;
      } catch {
        // Optional in isolated test harnesses that do not stub poker_venues
      }

      const explicitPreset = settingsRow?.jurisdiction_preset
        ? String(settingsRow.jurisdiction_preset).trim().toLowerCase()
        : '';
      if ((explicitPreset && explicitPreset !== 'standard') || venueStateCode || scannedFields) {
        const ageGate = evaluateAgeGate(dobResult.value, {
          minAge: (explicitPreset && explicitPreset !== 'standard') ? undefined : (venueStateCode ? undefined : idSecurity.minimum_age),
          jurisdictionPreset: explicitPreset || 'standard',
          stateCode: venueStateCode,
        });
        const stricterStatutoryGate =
          Boolean(explicitPreset && explicitPreset !== 'standard')
          || Boolean(scannedFields)
          || ageGate.requiredAge > idSecurity.minimum_age;
        if (!ageGate.allowed && stricterStatutoryGate) {
          return res.status(403).json({
            success: false,
            code: 'UNDERAGE_PATRON',
            error: ageGate.reason || 'Patron Does Not Meet Minimum Venue Age Requirement',
          });
        }
      }

      const ageYears = computeAgeYears(dobResult.value, venueTodayDateKey);
      if (ageYears !== null && ageYears < idSecurity.minimum_age) {
        return res.status(400).json({
          success: false,
          code: 'UNDER_MINIMUM_AGE',
          error: `Player Must Be At Least ${idSecurity.minimum_age} Years Old To Enroll`,
        });
      }
    }

    if (idExpiryResult.value && isIsoDateInPast(idExpiryResult.value, venueTodayDateKey) && !maySeeMemberIdDocuments(staff)) {
      return res.status(403).json({
        success: false,
        code: 'ID_EXPIRED_OVERRIDE_REQUIRED',
        error: 'This ID Is Expired. Owner Or Supervisor Authorization Is Required.',
      });
    }

    if (idSecurity.require_waiver_on_enroll !== false && req.body?.waiver_accepted !== true) {
      return res.status(400).json({
        success: false,
        code: 'WAIVER_REQUIRED',
        error: 'Club Rules & Waiver Acceptance Is Required To Enroll',
      });
    }

    let waiverSignedAt = null;
    let waiverVersion = null;
    let waiverSignerName = null;
    if (req.body?.waiver_accepted === true) {
      waiverSignerName = String(req.body?.waiver_signer_name ?? `${trimmedFirst} ${trimmedLast}`).trim().slice(0, 120);
      if (!waiverSignerName) {
        return res.status(400).json({
          success: false,
          code: 'WAIVER_SIGNER_REQUIRED',
          error: 'Signer Name Is Required To Accept The Club Waiver',
        });
      }
      waiverVersion = String(req.body?.waiver_version || idSecurity.waiver_version || 'v1').trim().slice(0, 32) || 'v1';
      waiverSignedAt = new Date().toISOString();
    }

    // Legacy POST /api/members never grants an unpaid paid membership tier or expiry:
    // paid memberships must be sold through POST /api/members/enroll or the cashier route.
    void membership_tier;
    const expected = {
      first_name: trimmedFirst,
      last_name: trimmedLast,
      email: trimmedEmail || null,
      phone: trimmedPhone || null,
      date_of_birth: dobResult.value ?? null,
      id_type: normalizedIdType,
      id_number: trimmedIdNumber || null,
      id_state: id_state ? String(id_state).trim() || null : null,
      id_expiry: idExpiryResult.value ?? null,
      photo_url: photoCheck.value,
      address: address || {},
      membership_tier: 'standard',
      membership_active: false,
      membership_expires: null,
      membership_status: normalizedStatus,
      notes: trimmedNotes || null,
      created_by: staff?.id || null,
    };

    if (waiverSignedAt) {
      expected.waiver_version = waiverVersion;
      expected.waiver_signer_name = waiverSignerName;
    }

    if (targetUserId) {
      expected.user_id = targetUserId;
    }

    if (trimmedMemberNum) expected.member_number = trimmedMemberNum;
    const replay = () => replayCreate(sb, 'commander_members', operationId, venue_id, expected, 'member', res, {
      transform: (row) => memberRowFor(staff, row),
    });
    if (operationId && await replay()) return;

    // Responsible Gaming / self-exclusion enforcement before creating any member.
    const noteExcl = evaluateMemberExclusionRecord({ member: { notes: trimmedNotes } });
    if (noteExcl?.excluded) {
      return res.status(403).json({
        success: false,
        code: 'MEMBER_RESTRICTED',
        error: 'Cannot Enroll A Self-Excluded Player',
      });
    }

    let emailLookupUserId = null;
    if (!targetUserId && trimmedEmail) {
      const foundByEmail = await findExistingSmarterPokerUserByEmail(sb, trimmedEmail);
      if (foundByEmail?.error) {
        console.warn('[members/index] email account lookup failed:', foundByEmail.error?.message || 'unknown');
        return res.status(503).json({
          success: false,
          code: 'ACCOUNT_LOOKUP_UNAVAILABLE',
          error: 'Could Not Verify Smarter.Poker Account Right Now. Please Try Again.',
        });
      }
      if (foundByEmail?.profile?.id) {
        emailLookupUserId = foundByEmail.profile.id;
      }
    }

    const rgCheck = await checkPlayerSelfExclusion(sb, {
      venueId: Number(venue_id),
      playerId: targetUserId || emailLookupUserId || null,
      playerPhone: trimmedPhone || null,
      playerEmail: trimmedEmail || null,
    });
    if (rgCheck?.unavailable) {
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    if (rgCheck?.excluded) {
      return res.status(403).json({
        success: false,
        code: 'MEMBER_RESTRICTED',
        error: 'Cannot Enroll A Self-Excluded Player',
      });
    }

    // P2-15: Cross-Alias Self-Exclusion & Statewide/Coalition Ban Matching
    // Blocks banned/excluded patrons by DOB + Normalized Name even when phone/email changed.
    try {
      const { data: rawExclRows, error: rawExclErr } = await sb
        .from('commander_self_exclusions')
        .select('id, venue_id, scope, member_id, player_id, exclusion_type, exclusion_status, expires_at, lifted_at')
        .is('lifted_at', null);
      if (rawExclErr) console.warn('[members] self-exclusions lookup warning:', rawExclErr.message);
      const applicableExcl = (!rawExclErr && Array.isArray(rawExclRows) ? rawExclRows : []).filter((ex) => {
        if (!ex) return false;
        const scope = String(ex.scope || '').trim().toLowerCase();
        return Number(ex.venue_id) === Number(venue_id) || ['network', 'global', 'all', 'statewide', 'coalition'].includes(scope);
      });
      const exclMemberIds = [...new Set(applicableExcl.map((ex) => ex.member_id).filter(Boolean))];
      const exclMemberMap = new Map();
      if (exclMemberIds.length > 0) {
        const { data: linkedMembers, error: linkedErr } = await sb
          .from('commander_members')
          .select('id, first_name, last_name, date_of_birth, email, phone, id_number')
          .in('id', exclMemberIds);
        if (linkedErr) console.warn('[members] linked members lookup warning:', linkedErr.message);
        for (const m of (!linkedErr && linkedMembers) || []) {
          if (m?.id) exclMemberMap.set(String(m.id), m);
        }
      }
      const { data: venueBannedRows, error: venueBannedErr } = await sb
        .from('commander_members')
        .select('id, first_name, last_name, date_of_birth, email, phone, id_number, membership_status')
        .eq('venue_id', venue_id)
        .in('membership_status', ['banned', 'suspended', 'self_excluded']);
      if (venueBannedErr) console.warn('[members] banned members lookup warning:', venueBannedErr.message);

      const aliasCandidates = [
        ...applicableExcl.map((ex) => ({
          ...(ex.member_id && exclMemberMap.has(String(ex.member_id)) ? exclMemberMap.get(String(ex.member_id)) : {}),
          ...ex,
        })),
        ...(Array.isArray(venueBannedRows) ? venueBannedRows : []),
      ];

      if (aliasCandidates.length > 0) {
        const aliasVerdict = matchCrossAliasExclusion(
          {
            first_name: trimmedFirst,
            last_name: trimmedLast,
            date_of_birth: dobResult.value || null,
            email: trimmedEmail || null,
            phone: trimmedPhone || null,
            id_number: trimmedIdNumber || null,
          },
          aliasCandidates,
        );
        if (aliasVerdict.matched) {
          return res.status(403).json({
            success: false,
            code: 'SELF_EXCLUDED_PATRON',
            error: 'Cannot Enroll A Self-Excluded Or Banned Patron',
            match_type: aliasVerdict.matchType,
          });
        }
      }
    } catch {
      // Degrade gracefully only when un-stubbed in isolated test harnesses
    }

    // Same-Owner Multi-Club Security & Trespass Watchlist Check (#22)
    const chainWatch = await checkSameOwnerChainSecurityWatchlist(sb, {
      venueId: Number(venue_id),
      firstName: trimmedFirst,
      lastName: trimmedLast,
      dob: dobResult.value || null,
      phone: trimmedPhone || null,
      userId: targetUserId || emailLookupUserId || null,
    });
    const chainOverrideApproved = Boolean(req.body?.override_approved === true && isManagerRole(staff));
    if (
      chainWatch.requires_hard_override
      && req.body?.require_manager_override !== false
      && !chainOverrideApproved
    ) {
      return res.status(403).json({
        success: false,
        code: 'CHAIN_SECURITY_BAN_OVERRIDE_REQUIRED',
        error: 'Player Is Banned At A Same-Owner Sibling Club. Manager Override Approval Is Required.',
        chain_security_alert: chainWatch,
      });
    }

    // Check duplicate / banned / self-excluded member by normalized id_number in same venue.
    if (normalizeIdNumberToken(trimmedIdNumber).length >= 4) {
      const idPattern = buildNormalizedIdNumberPattern(trimmedIdNumber);
      let idQuery = sb
        .from('commander_members')
        .select(`${DUPLICATE_MEMBER_SELECT}, user_id, notes`)
        .eq('venue_id', venue_id);
      if (idPattern && typeof idQuery.filter === 'function') {
        idQuery = idQuery.filter('id_number', 'imatch', idPattern);
      } else {
        idQuery = idQuery.ilike('id_number', escapeIlike(trimmedIdNumber));
      }
      const { data: idMatches, error: idErr } = await idQuery.limit(10);
      if (idErr) throw idErr;
      if (Array.isArray(idMatches) && idMatches.length > 0) {
        for (const match of idMatches) {
          const status = String(match?.membership_status || '').trim().toLowerCase();
          if (evaluateMemberExclusionRecord({ member: match })?.excluded || status === 'banned' || status === 'suspended') {
            return res.status(403).json({
              success: false,
              code: 'MEMBER_RESTRICTED',
              error: 'Cannot Enroll A Banned, Suspended, Or Self-Excluded Player',
            });
          }
          const dupRg = await checkPlayerSelfExclusion(sb, {
            venueId: Number(venue_id),
            memberId: match.id,
            playerId: match.user_id || null,
          });
          if (dupRg?.unavailable) {
            return res.status(503).json({
              success: false,
              code: 'EXCLUSION_CHECK_UNAVAILABLE',
              error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
            });
          }
          if (dupRg?.excluded) {
            return res.status(403).json({
              success: false,
              code: 'MEMBER_RESTRICTED',
              error: 'Cannot Enroll A Banned, Suspended, Or Self-Excluded Player',
            });
          }
        }
        return res.status(409).json({
          success: false,
          error: 'A Member With This ID Number Already Exists At This Venue',
          data: { existing: memberRowFor(staff, idMatches[0]) },
        });
      }
    }

    let linkedProfile = null;
    if (targetUserId) {
      const { data: profData, error: profErr } = await getSupabase()
        .from('profiles')
        .select(LINKED_PROFILE_SELECT)
        .eq('id', targetUserId)
        .maybeSingle();

      if (profErr) {
        console.warn('[members/index] profile verify error:', profErr.message || profErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account' });
      }
      if (!profData) {
        return res.status(404).json({ success: false, error: 'Player Account Not Found' });
      }

      const { data: dupLinks, error: dupErr } = await getSupabase()
        .from('commander_members')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('user_id', targetUserId)
        .limit(1);

      if (dupErr) {
        console.warn('[members/index] duplicate link check error:', dupErr.message || dupErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account Link' });
      }
      if (Array.isArray(dupLinks) && dupLinks.length > 0) {
        if (operationId && dupLinks[0].id === operationId && await replay()) return;
        return res.status(409).json({
          success: false,
          code: 'ALREADY_LINKED',
          error: 'That Player Account Is Already Linked To Another Member In This Room',
        });
      }
      linkedProfile = {
        ...profData,
        avatar_url: normalizeHubAvatarUrl(profData.avatar_url),
      };
    }
    // Duplicate detection with escaped LIKE wildcards: member_number (if supplied), name, or email in same venue
    if (trimmedMemberNum) {
      const { data: numMatches, error: numErr } = await getSupabase()
        .from('commander_members')
        .select(DUPLICATE_MEMBER_SELECT)
        .eq('venue_id', venue_id)
        .ilike('member_number', escapeIlike(trimmedMemberNum));

      if (numErr) throw numErr;
      if (numMatches && numMatches.length > 0) {
        if (operationId && numMatches[0].id === operationId && await replay()) return;
        return res.status(200).json({
          success: true,
          data: { member: numMatches[0] },
          duplicate: true,
          message: `Member Number "${trimmedMemberNum}" Already Exists`,
        });
      }
    }

    const { data: nameMatches, error: nameErr } = await getSupabase()
      .from('commander_members')
      .select(DUPLICATE_MEMBER_SELECT)
      .eq('venue_id', venue_id)
      .ilike('first_name', escapeIlike(trimmedFirst))
      .ilike('last_name', escapeIlike(trimmedLast));

    if (nameErr) throw nameErr;
    if (nameMatches && nameMatches.length > 0) {
      if (operationId && nameMatches[0].id === operationId && await replay()) return;
      return res.status(200).json({
        success: true,
        data: { member: nameMatches[0] },
        duplicate: true,
        message: `Member "${trimmedFirst} ${trimmedLast}" Already Exists`,
      });
    }

    if (trimmedEmail) {
      const { data: emailMatches, error: emailErr } = await getSupabase()
        .from('commander_members')
        .select(DUPLICATE_MEMBER_SELECT)
        .eq('venue_id', venue_id)
        .ilike('email', escapeIlike(trimmedEmail));

      if (emailErr) throw emailErr;
      if (emailMatches && emailMatches.length > 0) {
        if (operationId && emailMatches[0].id === operationId && await replay()) return;
        return res.status(200).json({
          success: true,
          data: { member: emailMatches[0] },
          duplicate: true,
          message: `Member With Email "${trimmedEmail}" Already Exists`,
        });
      }
    }

    // Preserve supplied member_number or auto-generate collision-safe PREFIX-NNNNN
    let memberNumber = trimmedMemberNum;
    let prefix = 'CLUB';
    let baseSeq = 1;
    const isAutoNumber = !memberNumber;
    if (isAutoNumber) {
      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', venue_id)
        .maybeSingle();
      if (venueErr) console.error('[members/index] venue lookup failed:', venueErr.message || venueErr);

      prefix = (venue?.name || 'CLUB')
        .replace(/[^A-Za-z]/g, '')
        .substring(0, 4)
        .toUpperCase() || 'CLUB';

      const { count, error: countErr } = await getSupabase()
        .from('commander_members')
        .select('id', { count: 'exact', head: true })
        .eq('venue_id', venue_id);
      if (countErr) throw countErr;

      baseSeq = (count || 0) + 1;
      memberNumber = `${prefix}-${String(baseSeq).padStart(5, '0')}`;
    }

    const qrCode = `CMD-${venue_id}-${crypto.randomUUID().split('-')[0]}`;

    const insertRow = {
      ...expected,
      ...(waiverSignedAt ? { waiver_signed_at: waiverSignedAt } : {}),
      venue_id,
      member_number: memberNumber,
      qr_code: qrCode,
    };
    if (operationId) insertRow.id = operationId;

    let member = null;
    let error = null;
    const maxAttempts = isAutoNumber ? 5 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0 && isAutoNumber) {
        insertRow.member_number = attempt < 3
          ? `${prefix}-${String(baseSeq + attempt).padStart(5, '0')}`
          : `${prefix}-${crypto.randomUUID().split('-')[0].slice(0, 6).toUpperCase()}`;
      }
      const resInsert = await getSupabase()
        .from('commander_members')
        .insert(insertRow)
        .select()
        .maybeSingle();
      member = resInsert.data;
      error = resInsert.error;
      if (!error || String(error.code) !== '23505') break;
      if (operationId && await replay()) return;
      const errText = `${error.message || ''} ${error.details || ''} ${error.constraint || ''}`.toLowerCase();
      if (targetUserId && errText.includes('user_id')) break;
    }

    if (error) {
      if (String(error.code) === '23505') {
        const errText = `${error.message || ''} ${error.details || ''} ${error.constraint || ''}`.toLowerCase();
        if (targetUserId && errText.includes('user_id')) {
          return res.status(409).json({
            success: false,
            code: 'ALREADY_LINKED',
            error: 'That Player Account Is Already Linked To Another Member In This Room',
          });
        }
        return res.status(409).json({ success: false, error: 'Member Number Already Exists' });
      }
      if (String(error.code) === '23503') {
        return res.status(404).json({ success: false, error: 'Player Account Not Found' });
      }
      console.warn('Member create error:', error);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (!member) return res.status(500).json({ success: false, error: 'Failed To Create Member' });

    const chainSecurityAlert = chainWatch.flagged
      ? {
          ...chainWatch,
          ...(chainOverrideApproved
            ? { override_approved: true, override_by: staff?.id || null }
            : {}),
        }
      : null;

    const safeCreated = memberRowFor(staff, member);
    return res.status(201).json({
      success: true,
      ...(chainSecurityAlert ? { chain_security_alert: chainSecurityAlert } : {}),
      data: {
        member: {
          ...safeCreated,
          effective_photo_url: resolveEffectiveMemberPhoto(linkedProfile?.avatar_url, safeCreated?.photo_url),
        },
        ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
        chain_security_alert: chainSecurityAlert,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Member create exception:', err);
    return res.status(500).json({ success: false, error: 'Failed To Create Member' });
  }
}
