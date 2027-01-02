/**
 * Commander Member Detail API - Get, Update, Delete
 * GET: Fetch single member by ID
 * PUT: Update member fields (coerces empty DATE strings to null, validates status & dates)
 * DELETE: Deactivate member (soft delete -> suspended)
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { idExpiryRequirement, normalizeMemberIdType } from '../../../src/lib/commander/memberIdTypes';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import {
  memberRowFor,
  maySeeMemberIdDocuments,
  mayCaptureMemberIdDocuments,
  MEMBER_ID_DOCUMENT_FIELDS,
} from '../../../src/lib/commander/memberPrivacy';
import { withIdExpired, venueTodayKey } from '../../../src/lib/commander/memberIdExpiry';
import { memberIdEditRefusal } from '../../../src/lib/commander/memberIdRules';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { formatHoursMinutes } from '../../../src/lib/commander/cardTimeSlip';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import {
  formatBirthMonthYear,
  resolveProfileFullName,
  connectUserToClub,
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
  validateMemberPhotoUrl,
} from '../../../src/lib/commander/clubAccountLink';
import {
  dispatchWalletPassLiveNotifications,
  loadWalletRegistrationsForPush,
} from '../../../src/lib/commander/walletLivePush';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

const { guardStaff } = commanderAuth;
const PROTECTED_STATUSES = new Set(['banned', 'self_excluded']);
const COMPLIANCE_NOTE_TAG_RE = /\[(?:SELF_EXCLUSION|LAWFUL-ERASURE-TOMBSTONE|REVOKED_QR):[^\]]+\]/gi;

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

function preserveComplianceNoteTags(existingNotes, incomingNotes) {
  const existingTags = String(existingNotes || '').match(COMPLIANCE_NOTE_TAG_RE) || [];
  const cleanedIncoming = incomingNotes === null
    ? ''
    : String(incomingNotes).replace(COMPLIANCE_NOTE_TAG_RE, '').replace(/\s+/g, ' ').trim();
  const combined = [cleanedIncoming, ...existingTags].filter(Boolean).join(' ').trim();
  return combined === '' ? null : combined;
}
// 2026-12-10 route audit: prepaid time and the membership end date are things
// a member pays for. Setting the balance outright already needed a manager,
// but `time_balance_delta` (up to 100,000 minutes) and `membership_expires`
// were open to every staff session, a dealer's or a brush's included. The
// screens that send them (cashier, member page) already limit them to these
// roles, so the route now does too. The role checked is the person who
// approved (PIN override) when there is one, as for the cage.
const PAID_FIELD_ROLES = CASHIER_VIEW_ROLES;
const BALANCE_FIELDS = new Set([
  'time_balance_minutes',
  'comp_balance',
  'comp_lifetime_earned',
  'comp_lifetime_redeemed',
]);
const MAX_BALANCE_VALUE = 1000000;
const DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 240;
const MIN_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 15;
const MAX_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 14400;

async function lookupManualTimeThresholdMinutes(venueId) {
  if (!venueId) return DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
  try {
    const { data, error } = await getSupabase()
      .from('commander_venue_settings')
      .select('*')
      .eq('venue_id', venueId)
      .maybeSingle()
      .then((r) => r, () => ({ data: null, error: null }));
    if (error) {
      console.warn('[members/[id]] venue threshold lookup warning:', error.message || error);
      return DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
    }
    const raw = data?.manual_time_manager_threshold_minutes
      ?? data?.desk_customization?.tc_config?.manual_time_manager_threshold_minutes;
    if (raw === undefined || raw === null || raw === '') {
      return DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
    }
    const parsed = Number(raw);
    if (
      typeof raw !== 'boolean'
      && Number.isInteger(parsed)
      && parsed >= MIN_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES
      && parsed <= MAX_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES
    ) {
      return parsed;
    }
    return DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
  } catch (err) {
    console.warn('[members/[id]] venue threshold lookup error:', err?.message || err);
    return DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
  }
}

async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const DATE_FIELDS = new Set(['date_of_birth', 'id_expiry', 'membership_expires']);
const NULLABLE_TEXT_FIELDS = new Set(['email', 'phone', 'id_number', 'id_state', 'notes', 'photo_url']);
const VALID_STATUSES = new Set(['active', 'suspended', 'expired', 'banned']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINKED_PROFILE_SELECT = 'id, username, display_name, full_name, first_name, last_name, avatar_url, birthday, birth_year';

const STRICT_ISO_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

async function fetchLinkedProfile(userId, fallbackDob = null) {
  if (!userId) return { profile: null, error: null };
  const { data, error } = await getSupabase()
    .from('profiles')
    .select(LINKED_PROFILE_SELECT)
    .eq('id', userId)
    .maybeSingle();
  if (error) return { profile: null, error };
  if (!data) return { profile: null, error: null };

  let dobSource = data.birthday || fallbackDob || null;
  if (!dobSource && !data.birth_year) {
    const { data: memberRows, error: dobErr } = await getSupabase()
      .from('commander_members')
      .select('date_of_birth')
      .eq('user_id', userId)
      .limit(5);
    if (dobErr) {
      console.warn('[members/[id]] fallback dob lookup warning:', dobErr.message || dobErr);
    } else if (Array.isArray(memberRows)) {
      const hit = memberRows.find((r) => r?.date_of_birth);
      if (hit?.date_of_birth) dobSource = hit.date_of_birth;
    }
  }

  return {
    profile: {
      id: data.id,
      username: data.username || null,
      display_name: data.display_name || null,
      full_name: data.full_name || null,
      display_full_name: resolveProfileFullName(data),
      avatar_url: normalizeHubAvatarUrl(data.avatar_url),
      birth_month_year: formatBirthMonthYear(dobSource, data.birth_year),
    },
    error: null,
  };
}

async function lookupVenueName(venueId) {
  if (!venueId) return null;
  const { data, error } = await getSupabase()
    .from('poker_venues')
    .select('name')
    .eq('id', venueId)
    .maybeSingle();
  if (error) {
    console.warn('[members/[id]] venue name lookup warning:', error.message || error);
    return null;
  }
  return data?.name || null;
}

function coerceDateValue(raw, { allowTimestamp = false } = {}) {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isDateKey(s) ? { ok: true, value: s } : { ok: false };
  }
  const isoMatch = STRICT_ISO_TIMESTAMP_RE.exec(s);
  if (isoMatch) {
    const datePart = isoMatch[1];
    if (!isDateKey(datePart)) return { ok: false };
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return { ok: false };
    return { ok: true, value: allowTimestamp ? s : datePart };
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

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }

    // Venue ownership: the member must belong to the caller's venue.
    const { data: owner, error: ownerErr } = await getSupabase()
      .from('commander_members')
      .select('id, venue_id, member_number, user_id, time_balance_minutes, date_of_birth, id_number, id_type, id_expiry, membership_status, membership_tier, notes, first_name, last_name')
      .eq('id', id)
      .maybeSingle();

    if (ownerErr) {
      console.warn('Member lookup error:', ownerErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (!owner) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, _authResult, owner, 'Member')) {
      return;
    }

    if (req.method === 'GET') {
      return handleGet(req, res, id, _authResult);
    } else if (req.method === 'PUT' || req.method === 'PATCH') {
      return handleUpdate(req, res, id, owner, _authResult);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, id, owner, _authResult);
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, id, staff) {
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !member) {
    return res.status(404).json({ success: false, error: 'Member Not Found' });
  }

  let receipts;
  if (req.query.card_time_receipts === '1' && hasRole(staff, PAID_FIELD_ROLES)) {
    const history = await getSupabase().from('commander_card_time_receipts')
      .select('id,member_number,before_minutes,after_minutes,actor_name,reason,kind,reverses_id,created_at')
      .eq('venue_id', member.venue_id).eq('member_id', id).order('created_at', { ascending: false }).limit(50);
    if (history.error) return res.status(500).json({ success: false, error: 'Card Time History Unavailable' });
    receipts = history.data;
  }

  let linked_profile = null;
  if (member.user_id) {
    const profRes = await fetchLinkedProfile(member.user_id, member.date_of_birth || null);
    if (profRes.error) {
      console.warn('[members/[id]] linked profile lookup warning:', profRes.error.message || profRes.error);
    } else {
      linked_profile = profRes.profile;
    }
  }

  // id_expired by the venue's calendar day (memberIdExpiry.js): the member
  // page and the cashier both read it instead of the device's own date.
  const safeMember = withIdExpired(memberRowFor(staff, member), await venueTodayKey(getSupabase(), member.venue_id));
  const effectivePhotoUrl = resolveEffectiveMemberPhoto(linked_profile?.avatar_url, safeMember?.photo_url);
  const managerThresholdMinutes = await lookupManualTimeThresholdMinutes(member.venue_id);

  // Best-effort earned rewards badge (only surfaced when configured & enabled).
  let earned_rewards = null;
  if (typeof getSupabase().rpc === 'function' && member.venue_id && member.id) {
    try {
      const { data: rewardRow, error: rewardErr } = await readMemberPlayRewards(getSupabase(), Number(member.venue_id), member.id, { userId: member.user_id || null });
      if (!rewardErr && rewardRow) {
        const earned = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
        if (earned && typeof earned === 'object' && earned.configured === true && earned.enabled === true) {
          earned_rewards = {
            configured: true,
            enabled: true,
            program_name: earned.program_name || 'Earned Venue Rewards',
            tier: earned.tier || 'Standard',
            tier_label: earned.tier_label || earned.tier || 'Standard',
            tier_color: earned.tier_color || '#1054AE',
            points: Number(earned.points || 0),
            ...(earned.sister_floor ? { sister_floor: earned.sister_floor } : {}),
          };
        }
      }
    } catch { /* non-fatal */ }
  }

  return res.status(200).json({
    success: true,
    data: {
      member: {
        ...safeMember,
        effective_photo_url: effectivePhotoUrl,
        ...(earned_rewards ? { earned_tier_label: earned_rewards.tier_label, earned_tier_color: earned_rewards.tier_color } : {}),
      },
      ...(earned_rewards ? { earned_rewards } : {}),
      linked_profile,
      receipts,
      manager_threshold_minutes: managerThresholdMinutes,
    },
  });
}

async function handleUpdate(req, res, id, existingMember, terminalStaff) {
  const resolvedActor = await resolveVerifiedActor(req, terminalStaff);
  if (resolvedActor.error) {
    return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
  }
  const actorStaff = resolvedActor.staff;

  // 2026-12-12 (R6-2): gate PUT /api/members/[id] overall behind CASHIER_VIEW_ROLES
  // (matching the Members / Cashier screens and DELETE). Dealer, brush, and security
  // terminals must not mutate member records directly without an authorized PIN override.
  if (!hasRole(actorStaff, CASHIER_VIEW_ROLES)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      error: 'Updating Member Records Is Not Available For Your Role',
    });
  }

  // Refuse any mutation on a lawfully erased member tombstone.
  if (isLawfullyErasedMember(existingMember)) {
    return res.status(409).json({
      success: false,
      code: 'ALREADY_ERASED',
      error: 'Cannot Modify A Lawfully Erased Member Record',
    });
  }

  const isManagerActor = hasRole(actorStaff, MANAGER_ROLES);
  const actorStaffId = actorStaff?.id && UUID_RE.test(String(actorStaff.id)) ? String(actorStaff.id) : null;

  const allowedFields = [
    'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
    'id_type', 'id_number', 'id_state', 'id_expiry',
    'photo_url', 'address', 'membership_tier', 'membership_status',
    'membership_expires', 'notes', 'time_balance_minutes',
    'comp_balance', 'comp_lifetime_earned', 'comp_lifetime_redeemed',
  ];

  const body = req.body || {};
  const updates = {};

  if (
    (isClubJaqkProtectedDemoMutation(req, actorStaff, existingMember.venue_id)
      || isClubJaqkProtectedDemoMutation(req, terminalStaff, existingMember.venue_id))
    && /^JAQK-000/i.test(String(existingMember.member_number || '').trim())
    && (
      (body.membership_status !== undefined
        && String(body.membership_status || '').trim().toLowerCase() !== 'active')
      || body.membership_active === false
      || /\[(?:SELF_EXCLUSION|REVOKED_QR):/i.test(String(body.notes || ''))
    )
  ) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: 'Canonical Club JAQK Sample Members Cannot Be Banned, Suspended, Or Deactivated In Shared 24/7 Demo Mode.',
    });
  }

  if ((body.time_balance_delta !== undefined || body.membership_expires !== undefined)
    && !hasRole(actorStaff, PAID_FIELD_ROLES)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      error: 'Changing Prepaid Time Or The Membership End Date Is Not Available For Your Role',
    });
  }

  let resolvedLinkedProfile;
  if (body.user_id !== undefined) {
    if (!hasRole(actorStaff, PAID_FIELD_ROLES)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Linking Or Unlinking A Player Account Is Not Available For Your Role',
      });
    }
    if (body.user_id === null || (typeof body.user_id === 'string' && body.user_id.trim() === '')) {
      updates.user_id = null;
      resolvedLinkedProfile = null;
    } else if (typeof body.user_id === 'string' && UUID_RE.test(body.user_id.trim())) {
      const targetUserId = body.user_id.trim();
      const profRes = await fetchLinkedProfile(targetUserId, existingMember.date_of_birth || null);
      if (profRes.error) {
        console.warn('[members/[id]] profile verify error:', profRes.error.message || profRes.error);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account' });
      }
      if (!profRes.profile) {
        return res.status(404).json({ success: false, error: 'Player Account Not Found' });
      }
      const { data: dupLinks, error: dupErr } = await getSupabase()
        .from('commander_members')
        .select('id')
        .eq('venue_id', existingMember.venue_id)
        .eq('user_id', targetUserId)
        .neq('id', id)
        .limit(1);
      if (dupErr) {
        console.warn('[members/[id]] duplicate link check error:', dupErr.message || dupErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account Link' });
      }
      if (Array.isArray(dupLinks) && dupLinks.length > 0) {
        return res.status(409).json({
          success: false,
          code: 'ALREADY_LINKED',
          error: 'That Player Account Is Already Linked To Another Member In This Room',
        });
      }
      updates.user_id = targetUserId;
      resolvedLinkedProfile = profRes.profile;
    } else {
      return res.status(400).json({ success: false, error: 'Invalid Player Account ID' });
    }
  }

  // A terminal that is not sent ID-document fields (brush/dealer/security) may
  // not write them either: its form holds blanks for them, and saving a blank
  // would erase what the desk recorded. A cashier terminal may populate missing
  // ID fields (including a missing id_number) during Scan / Update ID, but only
  // Owners & Supervisors may clear or overwrite an already-saved id_number.
  const terminalCanCaptureIdDocs = mayCaptureMemberIdDocuments(terminalStaff);
  const terminalCanSeeFullIdDocs = maySeeMemberIdDocuments(terminalStaff);
  const actorCanSeeFullIdDocs = maySeeMemberIdDocuments(actorStaff);
  const existingIdNumber = String(existingMember.id_number || '').trim();
  let attemptedBlankExistingIdNumber = false;

  for (const field of allowedFields) {
    if (body[field] === undefined) continue;
    if (!terminalCanCaptureIdDocs && MEMBER_ID_DOCUMENT_FIELDS.includes(field)) continue;

    if (field === 'id_number') {
      const incomingIdNum = body[field] === null ? '' : String(body[field]).trim();
      if (!terminalCanSeeFullIdDocs && incomingIdNum === '' && existingIdNumber !== '') {
        // Cashier/lower terminals never receive raw id_number; preserve existing
        // id_number even under a manager x-staff-override so saving other fields
        // from a blank form can never erase it.
        attemptedBlankExistingIdNumber = true;
        continue;
      }
      if (!actorCanSeeFullIdDocs) {
        if (existingIdNumber !== '') {
          // M2: Always refuse any non-empty incoming id_number when one is already
          // stored (never branch on exact equality, eliminating any guessing oracle).
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN',
            error: 'Only Owners And Supervisors May Overwrite Or Clear An Existing ID Number',
          });
        }
        if (incomingIdNum === '') {
          continue;
        }
      }
    }

    if (BALANCE_FIELDS.has(field)) {
      if (!isManagerActor) {
        return res.status(403).json({
          success: false,
          error: 'Manager Role Required To Modify Member Balances Directly',
        });
      }
      const numVal = Number(body[field]);
      if (!Number.isFinite(numVal) || numVal < 0 || numVal > MAX_BALANCE_VALUE) {
        return res.status(400).json({ success: false, error: 'Invalid Balance Value' });
      }
      updates[field] = field === 'time_balance_minutes'
        ? Math.round(numVal)
        : Math.round(numVal * 100) / 100;
      continue;
    }

    if (DATE_FIELDS.has(field)) {
      const coerced = coerceDateValue(body[field], { allowTimestamp: field === 'membership_expires' });
      if (!coerced.ok) {
        return res.status(400).json({ success: false, error: 'Invalid Date Format' });
      }
      updates[field] = coerced.value;
    } else if (field === 'id_type') {
      if (body[field] === null || (typeof body[field] === 'string' && body[field].trim() === '')) {
        updates[field] = null;
      } else {
        const normalizedIdType = normalizeMemberIdType(body[field]);
        if (!normalizedIdType) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_ID_TYPE',
            error: 'Invalid ID Type',
          });
        }
        updates[field] = normalizedIdType;
      }
    } else if (field === 'photo_url') {
      const photoCheck = validateMemberPhotoUrl(body[field]);
      if (!photoCheck.ok) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_PHOTO_URL',
          error: 'Profile Photo Must Be A Valid HTTPS URL Or JPEG/PNG/WebP Image',
        });
      }
      updates[field] = photoCheck.value;
    } else if (field === 'membership_status') {
      const statusVal = String(body[field] || '').trim().toLowerCase();
      const existingStatus = String(existingMember.membership_status || '').trim().toLowerCase();
      if (statusVal !== existingStatus && (PROTECTED_STATUSES.has(statusVal) || PROTECTED_STATUSES.has(existingStatus)) && !isManagerActor) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Manager Role Required To Change Banned Or Self-Excluded Membership Status',
        });
      }
      if (!VALID_STATUSES.has(statusVal)) {
        return res.status(400).json({ success: false, error: 'Invalid Membership Status' });
      }
      updates[field] = statusVal;
    } else if (field === 'membership_tier') {
      const existingTier = String(existingMember.membership_tier ?? '').trim().toLowerCase();
      const nextTier = body[field] === null ? '' : String(body[field]).trim().toLowerCase();
      if (nextTier !== existingTier && !isManagerActor) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Manager Role Required To Change Membership Tier',
        });
      }
      updates[field] = body[field];
    } else if (NULLABLE_TEXT_FIELDS.has(field)) {
      if (field === 'notes') {
        updates[field] = preserveComplianceNoteTags(existingMember.notes, body[field]);
      } else if (body[field] === null) {
        updates[field] = null;
      } else {
        const trimmed = String(body[field]).trim();
        if (field === 'email' && trimmed !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
          return res.status(400).json({ success: false, error: 'Invalid Email Address' });
        }
        updates[field] = trimmed === '' ? null : (field === 'email' ? trimmed.toLowerCase() : trimmed);
      }
    } else if (field === 'first_name' || field === 'last_name') {
      const trimmed = String(body[field] || '').trim();
      if (!trimmed) {
        return res.status(400).json({ success: false, error: 'First Name And Last Name Cannot Be Empty' });
      }
      updates[field] = trimmed;
    } else {
      updates[field] = body[field];
    }
  }

  // A temporary paper ID needs its expiry: checked on the values the member
  // will have after this edit, whenever the edit touches either one.
  if ('id_type' in updates || 'id_expiry' in updates) {
    const idExpiryMissing = idExpiryRequirement(
      'id_type' in updates ? updates.id_type : existingMember?.id_type,
      'id_expiry' in updates ? updates.id_expiry : existingMember?.id_expiry,
    );
    if (idExpiryMissing) return res.status(idExpiryMissing.status).json(idExpiryMissing.body);
  }

  const idRefusal = await memberIdEditRefusal(getSupabase(), {
    venueId: existingMember.venue_id,
    existing: existingMember,
    updates,
    mayRecordExpiredId: actorCanSeeFullIdDocs,
  });
  if (idRefusal) return res.status(idRefusal.status).json(idRefusal.body);

  if (body.time_balance_delta !== undefined || body.reverse_receipt_id !== undefined) {
    const reverse = body.reverse_receipt_id !== undefined;
    const hasCardAction = body.card_action !== undefined && body.card_action !== null;
    if (
      hasCardAction
      && body.card_action !== 'manual'
      && body.card_action !== 'manual_add'
      && body.card_action !== 'manual_deduct'
    ) {
      return res.status(400).json({ success: false, error: 'Invalid Time Balance Adjustment' });
    }
    const manualAdd = body.card_action === 'manual' || body.card_action === 'manual_add';
    const manualDeduct = body.card_action === 'manual_deduct';
    const manual = manualAdd || manualDeduct;
    const delta = Number(body.time_balance_delta);
    const uuid = UUID_RE;
    if (reverse && !isManagerActor) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Manager Role Required To Reverse Card Time',
      });
    }
    if ((manualDeduct || (!reverse && Number.isFinite(delta) && delta < 0)) && !isManagerActor) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Manager Role Required To Deduct Card Time',
      });
    }
    const hasNonStringReason = body.card_reason !== undefined && body.card_reason !== null && typeof body.card_reason !== 'string';
    const reason = typeof body.card_reason === 'string' ? body.card_reason.trim() : '';
    const op = body.card_operation_id;
    if ((reverse && (!uuid.test(body.reverse_receipt_id) || body.time_balance_delta !== undefined || manual)) ||
        (!reverse && (!Number.isInteger(delta) || Math.abs(delta) > 100000)) ||
        (manualAdd && delta <= 0) ||
        (manualDeduct && delta >= 0) ||
        ((manual || reverse) && (!op || Object.keys(updates).length)) ||
        (op !== undefined && !uuid.test(op)) || hasNonStringReason || reason.length > 240 || updates.time_balance_minutes !== undefined) {
      return res.status(400).json({ success: false, error: 'Invalid Time Balance Adjustment' });
    }
    const thresholdMinutes = await lookupManualTimeThresholdMinutes(existingMember.venue_id);
    if (!reverse && delta > 0 && Math.abs(delta) >= thresholdMinutes && !isManagerActor) {
      return res.status(403).json({
        success: false,
        code: 'MANAGER_REQUIRED',
        error: `Adjustments Of ${thresholdMinutes} Minutes Or More Require Manager PIN`,
        manager_threshold_minutes: thresholdMinutes,
      });
    }
    const defaultReason = reverse
      ? 'Card adjustment reversal'
      : manualDeduct
        ? 'Manual time deduction'
        : manualAdd
          ? 'Manual time addition'
          : 'Card time adjustment';
    const priorMinutes = Number(existingMember.time_balance_minutes ?? 0);
    const { data, error } = await getSupabase().rpc('commander_adjust_card_minutes', {
      p_member: id, p_venue: existingMember.venue_id, p_delta: reverse ? null : delta,
      p_actor: actorStaffId, p_actor_name: actorStaff?.display_name || 'Staff',
      p_kind: reverse ? 'reversal' : manual ? 'manual' : 'adjustment', p_reason: reason || defaultReason,
      p_operation: op || randomUUID(), p_reverses: reverse ? body.reverse_receipt_id : null, p_updates: updates,
    });
    if (error) {
      if (['22023', '23505'].includes(error.code)) return res.status(409).json({ success: false, error: error.code === '23505' ? 'Card Operation Already Recorded' : error.message });
      console.warn('Card adjustment failed:', error.code);
      return res.status(500).json({ success: false, error: 'Card Time Adjustment Failed' });
    }
    const adjustedMember = data?.member || null;
    const returnedReceipt = data?.receipt || null;
    const hasReceiptBounds = returnedReceipt
      && typeof returnedReceipt.before_minutes === 'number'
      && typeof returnedReceipt.after_minutes === 'number';
    const nextMinutes = typeof adjustedMember?.time_balance_minutes === 'number'
      ? adjustedMember.time_balance_minutes
      : null;
    const replayed = typeof data?.replayed === 'boolean'
      ? data.replayed
      : Boolean(
        hasReceiptBounds
          ? (
            returnedReceipt.before_minutes !== returnedReceipt.after_minutes
            && returnedReceipt.after_minutes === priorMinutes
            && returnedReceipt.before_minutes !== priorMinutes
            && (nextMinutes === null || nextMinutes === priorMinutes)
          )
          : (!reverse && delta !== 0 && nextMinutes !== null && nextMinutes === priorMinutes)
      );
    const beforeMinutes = hasReceiptBounds ? returnedReceipt.before_minutes : priorMinutes;
    const afterMinutes = hasReceiptBounds
      ? returnedReceipt.after_minutes
      : (nextMinutes !== null ? nextMinutes : (priorMinutes + (reverse ? 0 : delta)));
    const appliedDeltaMinutes = afterMinutes - beforeMinutes;
    const effectiveKind = returnedReceipt?.kind || (reverse ? 'reversal' : manual ? 'manual' : 'adjustment');
    const highValue = Math.abs(reverse ? appliedDeltaMinutes : delta) >= thresholdMinutes;
    if (!replayed) {
      try {
        const { data: activeSessions, error: sessErr } = await getSupabase()
          .from('commander_table_sessions')
          .select('table_number')
          .eq('venue_id', existingMember.venue_id)
          .eq('member_id', id)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(3);
        if (sessErr) {
          console.warn('[members/[id]] active table session lookup warning:', sessErr.message || sessErr);
        } else if (Array.isArray(activeSessions) && activeSessions.length > 0) {
          const notifiedTables = new Set();
          const broadcastPromises = [];
          for (const s of activeSessions) {
            if (s?.table_number !== null && s?.table_number !== undefined && !notifiedTables.has(String(s.table_number))) {
              notifiedTables.add(String(s.table_number));
              broadcastPromises.push(
                Promise.resolve(
                  broadcastTableSync({
                    venueId: existingMember.venue_id,
                    tableNumber: s.table_number,
                    reason: 'member_card_time_updated',
                  }),
                ),
              );
            }
          }
          if (broadcastPromises.length > 0) {
            let syncTimer;
            try {
              await Promise.race([
                Promise.allSettled(broadcastPromises),
                new Promise((resolve) => {
                  syncTimer = setTimeout(resolve, 800);
                  if (syncTimer && typeof syncTimer.unref === 'function') syncTimer.unref();
                }),
              ]);
            } finally {
              if (syncTimer) clearTimeout(syncTimer);
            }
          }
        }
      } catch (syncErr) {
        console.warn('[members/[id]] table sync notification warning:', syncErr?.message || syncErr);
      }

      if (adjustedMember?.user_id) {
        try {
          const changeLabel = appliedDeltaMinutes > 0
            ? `+${appliedDeltaMinutes}m`
            : `${appliedDeltaMinutes}m`;
          const notifTitle = reverse ? 'Card Time Adjustment Reversed' : 'Card Time Balance Updated';
          const notifMessage = `Your Card Time Changed By ${changeLabel} (${formatHoursMinutes(beforeMinutes)} -> ${formatHoursMinutes(afterMinutes)}).`;
          const { error: notifErr } = await getSupabase()
            .from('commander_notifications')
            .insert({
              venue_id: existingMember.venue_id,
              player_id: adjustedMember.user_id,
              notification_type: 'custom',
              channel: 'in_app',
              title: notifTitle,
              message: notifMessage,
              status: 'sent',
              sent_at: new Date().toISOString(),
              metadata: {
                sub_type: 'card_time_adjusted',
                event_type: 'card_time_adjusted',
                receipt_id: returnedReceipt?.id || null,
                member_id: id,
                delta_minutes: appliedDeltaMinutes,
                before_minutes: beforeMinutes,
                after_minutes: afterMinutes,
                kind: effectiveKind,
              },
            })
            .then((r) => r, () => ({ error: null }));
          if (notifErr) {
            console.warn('[members/[id]] linked player notification warning:', notifErr.message || notifErr);
          }
        } catch (notifEx) {
          console.warn('[members/[id]] linked player notification error:', notifEx?.message || notifEx);
        }
      }
    }
    if (updates.user_id && String(updates.user_id) !== String(existingMember.user_id || '')) {
      const venueName = await lookupVenueName(existingMember.venue_id);
      await connectUserToClub(getSupabase(), {
        userId: updates.user_id,
        venueId: existingMember.venue_id,
        venueName,
        dateOfBirth: adjustedMember?.date_of_birth || existingMember.date_of_birth || null,
      });
    }
    let adjustedLinkedProfile = resolvedLinkedProfile;
    if (adjustedLinkedProfile === undefined && adjustedMember?.user_id) {
      const profRes = await fetchLinkedProfile(
        adjustedMember.user_id,
        adjustedMember?.date_of_birth || existingMember.date_of_birth || null,
      );
      if (!profRes.error) adjustedLinkedProfile = profRes.profile;
    }
    const safeAdjusted = withIdExpired(memberRowFor(terminalStaff, adjustedMember), await venueTodayKey(getSupabase(), existingMember.venue_id));
    const adjustedPhotoUrl = resolveEffectiveMemberPhoto(adjustedLinkedProfile?.avatar_url, safeAdjusted?.photo_url);
    if (!replayed) {
      try {
        const walletTarget = await loadWalletRegistrationsForPush(getSupabase(), {
          venueId: existingMember.venue_id,
          member: adjustedMember || { ...existingMember, time_balance_minutes: afterMinutes },
          memberId: id,
        });
        if (walletTarget.member) {
          await dispatchWalletPassLiveNotifications({
            registrations: walletTarget.registrations,
            member: walletTarget.member,
            venueId: existingMember.venue_id,
            reason: 'member_tier_or_balance_updated',
          });
        }
      } catch (_walletErr) { /* non-blocking wallet pass push */ }
    }
    return res.status(200).json({
      success: true,
      data: {
        member: safeAdjusted ? { ...safeAdjusted, effective_photo_url: adjustedPhotoUrl } : safeAdjusted,
        ...(adjustedLinkedProfile !== undefined ? { linked_profile: adjustedLinkedProfile } : {}),
        receipt: data.receipt,
        replayed,
        high_value: highValue,
        manager_threshold_minutes: thresholdMinutes,
      },
    });
  }

  if (Object.keys(updates).length === 0) {
    if (attemptedBlankExistingIdNumber) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Only Owners And Supervisors May Overwrite Or Clear An Existing ID Number',
      });
    }
    return res.status(400).json({ success: false, error: 'No Fields To Update' });
  }

  const nowIso = new Date().toISOString();
  updates.updated_at = nowIso;
  // Derive editor attribution strictly from verified staff/override session (never raw req.body)
  updates.last_edited_by = actorStaff?.display_name || 'Staff';
  updates.last_edited_by_staff_id = actorStaffId;
  updates.last_edited_at = nowIso;

  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update(updates)
    .eq('id', id)
    .eq('venue_id', existingMember.venue_id)
    .select()
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_LINKED',
        error: 'That Player Account Is Already Linked To Another Member In This Room',
      });
    }
    if (error.code === '23503') {
      return res.status(404).json({ success: false, error: 'Player Account Not Found' });
    }
    console.warn('Member update error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  if (updates.user_id && String(updates.user_id) !== String(existingMember.user_id || '')) {
    const venueName = await lookupVenueName(existingMember.venue_id);
    await connectUserToClub(getSupabase(), {
      userId: updates.user_id,
      venueId: existingMember.venue_id,
      venueName,
      dateOfBirth: member?.date_of_birth || existingMember.date_of_birth || null,
    });
  }

  let linked_profile = resolvedLinkedProfile;
  if (linked_profile === undefined && member?.user_id) {
    const profRes = await fetchLinkedProfile(member.user_id, member?.date_of_birth || existingMember.date_of_birth || null);
    if (!profRes.error) linked_profile = profRes.profile;
  }

  const safeUpdated = withIdExpired(memberRowFor(terminalStaff, member), await venueTodayKey(getSupabase(), existingMember.venue_id));
  const effectivePhotoUrl = resolveEffectiveMemberPhoto(linked_profile?.avatar_url, safeUpdated?.photo_url);

  const touchesWalletPassFields = Boolean(
    'membership_tier' in updates
    || 'membership_status' in updates
    || 'membership_expires' in updates
    || 'time_balance_minutes' in updates
    || 'comp_balance' in updates
  );
  if (touchesWalletPassFields && member?.id) {
    try {
      const walletTarget = await loadWalletRegistrationsForPush(getSupabase(), {
        venueId: existingMember.venue_id,
        member,
        memberId: member.id,
      });
      if (walletTarget.member) {
        await dispatchWalletPassLiveNotifications({
          registrations: walletTarget.registrations,
          member: walletTarget.member,
          venueId: existingMember.venue_id,
          reason: 'member_tier_or_balance_updated',
        });
      }
    } catch (_walletErr) { /* non-blocking wallet pass push */ }
  }

  return res.status(200).json({
    success: true,
    data: {
      member: {
        ...safeUpdated,
        effective_photo_url: effectivePhotoUrl,
      },
      ...(linked_profile !== undefined ? { linked_profile } : {}),
    },
  });
}

async function handleDelete(req, res, id, existingMember, staff) {
  if (isClubJaqkProtectedDemoMutation(req, staff, existingMember.venue_id)) {
    return res.status(403).json({
      success: false,
      demo_protected: true,
      error: 'Canonical Club JAQK Sample Members Cannot Be Deleted In Shared 24/7 Demo Mode.',
    });
  }
  // 2026-12-10 route audit (CMD-B): this suspends the member (they can no
  // longer check in, buy time or be issued comps) and answered any staff
  // session. No screen sends it today; the Members pages are open to owner,
  // manager, dual rate, floor and cashier, so those are the roles it answers.
  if (!hasRole(staff, CASHIER_VIEW_ROLES)) {
    return res.status(403).json({ success: false, error: 'Suspending A Member Is Not Available For Your Role' });
  }
  if (isLawfullyErasedMember(existingMember)) {
    return res.status(409).json({
      success: false,
      code: 'ALREADY_ERASED',
      error: 'Cannot Modify A Lawfully Erased Member Record',
    });
  }
  const existingStatus = String(existingMember.membership_status || '').trim().toLowerCase();
  if (PROTECTED_STATUSES.has(existingStatus) && !hasRole(staff, MANAGER_ROLES)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      error: 'Manager Role Required To Change Banned Or Self-Excluded Membership Status',
    });
  }
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update({
      membership_status: 'suspended',
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('venue_id', existingMember.venue_id)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Member delete error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  return res.status(200).json({ success: true, data: { member: memberRowFor(staff, member) } });
}
