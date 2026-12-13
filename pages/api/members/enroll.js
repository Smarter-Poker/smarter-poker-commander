/**
 * Atomic Paid Club Member Enrollment API
 * POST /api/commander/members/enroll
 *
 * Enforces the full front-desk paid enrollment contract:
 *   1. First Name, Last Name, valid Email, and complete Phone (10+ digits) required.
 *   2. Paid Membership Plan required (no "No Plan" / $0 enrollment).
 *   3. Payment collected (>= authoritative server plan price) + Employee PIN verified
 *      server-side via openPinGate + verifyPin (CASHIER_ROLES required) BEFORE any
 *      member row or cash transaction is written.
 *   4. Single ACID Postgres RPC (`commander_enroll_member_with_payment`) atomically
 *      creates the `commander_members` row + `commander_cash_transactions` membership
 *      receipt + `commander_cashier_memberships` link (with idempotency replay).
 *   5. Connects existing Smarter.Poker account to the club (and sends confirmation email),
 *      or creates a hashed single-use invite token and emails a Smarter.Poker signup link
 *      so new players auto-connect to the club and can update their profile photo.
 */
import { readCashierTenderDetails } from '../../../src/lib/commander/cashierReceiptDetails.server';
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, CASHIER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { isEnterableStaffPin } from '../../../src/lib/commander/staffPinRules';
import { isCashTxPaymentMethod } from '../../../src/lib/commander/paymentMethods';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { isEarnedRewardPlan } from '../../../src/lib/commander/venueRewards';
import { logAction } from '../../../src/lib/commander/audit';
import { coerceDateField, DUPLICATE_MEMBER_SELECT } from './index';
import {
  findExistingSmarterPokerUserByEmail,
  connectUserToClub,
  formatBirthMonthYear,
  resolveProfileFullName,
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
  validateMemberPhotoUrl,
} from '../../../src/lib/commander/clubAccountLink';
import {
  createMemberInviteToken,
  sendMemberClubEmail,
} from '../../../src/lib/commander/memberInviteEmail';
import { sendMemberInviteSms } from '../../../src/lib/commander/memberInviteSms';
import {
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '4mb',
    },
  },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HUB_BASE_URL = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');
const ALLOWED_ID_TYPES = new Set(['drivers_license', 'state_id', 'passport', 'military_id', 'tribal_id', 'other']);
const SAFE_EMAIL_REASONS = new Set([
  'missing_email',
  'email_unconfigured',
  'email_send_failed',
  'email_network_error',
  'email_rate_limited',
  'rate_limit_unavailable',
]);

function sanitizeEmailReason(reason) {
  if (!reason) return null;
  const normalized = String(reason).trim();
  return SAFE_EMAIL_REASONS.has(normalized) ? normalized : 'email_send_failed';
}

function buildLinkedProfileDto(prof, fallbackDob = null) {
  if (!prof?.id) return null;
  return {
    id: prof.id,
    username: prof.username || null,
    display_name: prof.display_name || null,
    full_name: prof.full_name || null,
    display_full_name: resolveProfileFullName(prof),
    avatar_url: normalizeHubAvatarUrl(prof.avatar_url),
    birth_month_year: formatBirthMonthYear(prof.birthday || fallbackDob, prof.birth_year),
  };
}

function sanitizeAddress(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, value: {} };
  }
  const limits = { street: 200, city: 100, state: 32, zip: 20 };
  const clean = {};
  for (const [key, maxLen] of Object.entries(limits)) {
    if (raw[key] === undefined || raw[key] === null) continue;
    if (typeof raw[key] !== 'string' && typeof raw[key] !== 'number') {
      return { ok: false, value: {} };
    }
    const val = String(raw[key]).trim();
    if (val.length > maxLen) return { ok: false, value: {} };
    if (val) clean[key] = val;
  }
  return { ok: true, value: clean };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/enroll');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

function roundMoney(v) {
  return Math.round(Number(v) * 100) / 100;
}

function phoneDigits(val) {
  return String(val || '').replace(/\D/g, '');
}

function parseBooleanFlag(raw, defaultValue = true) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (['false', '0', 'no', 'off'].includes(norm)) return false;
    if (['true', '1', 'yes', 'on'].includes(norm)) return true;
  }
  return defaultValue;
}

function resolveClubUrlFromConnection(clubConn) {
  if (clubConn?.socialPagePath) {
    return `${HUB_BASE_URL}${clubConn.socialPagePath}`;
  }
  if (clubConn?.socialPageSlug) {
    return `${HUB_BASE_URL}/hub/social-pages/${encodeURIComponent(clubConn.socialPageSlug)}`;
  }
  return `${HUB_BASE_URL}/hub/social-pages?tab=following`;
}

function resolveAuthoritativePlanPrice(plan) {
  if (!plan || !plan.is_active || isEarnedRewardPlan(plan)) return null;
  const tier = String(plan.tier || '').toLowerCase();
  const toNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  let price = null;
  if (tier === 'daily') price = toNum(plan.price_daily);
  else if (tier === 'weekly') price = toNum(plan.price_weekly);
  else if (tier === 'monthly') price = toNum(plan.price_monthly);
  else if (tier === 'yearly') price = toNum(plan.price_yearly);
  else {
    price = toNum(plan.price_monthly) ?? toNum(plan.price_yearly) ?? toNum(plan.price_weekly) ?? toNum(plan.price_daily);
  }
  if (price === null || price <= 0) return null;
  return roundMoney(price);
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (staff !== true && denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Enrolling Members')) {
      return;
    }

    // Cage money asks for the second factor when the role's policy row is ON.
    if (!(await guardCageSecondFactor(req, res, staff))) return;

    const body = req.body || {};
    const {
      venue_id: rawVenueId,
      first_name,
      last_name,
      email,
      phone,
      date_of_birth,
      id_type,
      id_number,
      id_state,
      id_expiry,
      photo_url,
      address,
      notes,
      user_id: rawUserId,
      plan_id,
      payment_method,
      amount_collected,
      staff_pin,
      operation_id,
      send_sms,
    } = body;
    const shouldSendSms = parseBooleanFlag(send_sms, true);

    const venueId = rawVenueId !== undefined && rawVenueId !== null && rawVenueId !== ''
      ? rawVenueId
      : staff?.venue_id;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const trimmedFirst = String(first_name || '').trim();
    const trimmedLast = String(last_name || '').trim();
    if (!trimmedFirst || !trimmedLast) {
      return res.status(400).json({ success: false, error: 'First Name And Last Name Are Required' });
    }
    if (trimmedFirst.length > 100 || trimmedLast.length > 100) {
      return res.status(400).json({ success: false, error: 'First Name And Last Name Must Be 100 Characters Or Fewer' });
    }

    const trimmedEmail = String(email || '').trim().toLowerCase();
    if (!trimmedEmail || trimmedEmail.length > 254 || !EMAIL_RE.test(trimmedEmail)) {
      return res.status(400).json({ success: false, error: 'A Valid Email Address Is Required' });
    }

    const trimmedPhone = String(phone || '').trim();
    const digits = phoneDigits(trimmedPhone);
    if (trimmedPhone.length > 32 || digits.length < 10 || digits.length > 15) {
      return res.status(400).json({ success: false, error: 'A Complete Phone Number (At Least 10 Digits) Is Required' });
    }

    const normalizedIdType = id_type ? String(id_type).trim().toLowerCase() : 'drivers_license';
    if (!ALLOWED_ID_TYPES.has(normalizedIdType)) {
      return res.status(400).json({ success: false, error: 'Invalid ID Type' });
    }

    const trimmedIdNumber = id_number ? String(id_number).trim() : '';
    if (trimmedIdNumber.length > 64) {
      return res.status(400).json({ success: false, error: 'ID Number Must Be 64 Characters Or Fewer' });
    }

    const trimmedIdState = id_state ? String(id_state).trim() : '';
    if (trimmedIdState.length > 16) {
      return res.status(400).json({ success: false, error: 'Issuing State Must Be 16 Characters Or Fewer' });
    }

    const trimmedNotes = notes ? String(notes).trim() : '';
    if (trimmedNotes.length > 2000) {
      return res.status(400).json({ success: false, error: 'Notes Must Be 2000 Characters Or Fewer' });
    }

    const photoCheck = validateMemberPhotoUrl(photo_url);
    if (!photoCheck.ok) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PHOTO_URL',
        error: 'Profile Photo Must Be A Valid HTTPS URL Or JPEG/PNG/WebP Image',
      });
    }

    const addressCheck = sanitizeAddress(address);
    if (!addressCheck.ok) {
      return res.status(400).json({ success: false, error: 'Invalid Address Format' });
    }

    const dobResult = coerceDateField(date_of_birth);
    const idExpiryResult = coerceDateField(id_expiry);
    if (!dobResult.ok || !idExpiryResult.ok) {
      return res.status(400).json({ success: false, error: 'Invalid Date Format' });
    }

    if (typeof plan_id !== 'string' || !UUID_RE.test(plan_id.trim())) {
      return res.status(400).json({ success: false, error: 'Please Select A Membership Plan To Continue' });
    }

    if (typeof operation_id !== 'string' || !UUID_RE.test(operation_id.trim())) {
      return res.status(400).json({ success: false, error: 'Valid Enrollment Operation ID Is Required' });
    }

    const normalizedMethod = String(payment_method || '').trim().toLowerCase();
    if (!isCashTxPaymentMethod(normalizedMethod)) {
      return res.status(400).json({ success: false, error: 'Please Select A Valid Payment Method' });
    }

    const parsedCollected = (typeof amount_collected === 'number' || typeof amount_collected === 'string')
      ? Number(amount_collected)
      : NaN;
    if (!Number.isFinite(parsedCollected) || parsedCollected <= 0 || parsedCollected > 1000000) {
      return res.status(400).json({ success: false, error: 'Enter The Payment Amount Collected' });
    }

    const cleanPin = String(staff_pin || '').trim();
    if (!isEnterableStaffPin(cleanPin)) {
      return res.status(400).json({ success: false, error: 'Enter A Valid 4 To 6 Digit Employee PIN To Confirm Payment' });
    }

    let explicitUserId = null;
    if (rawUserId !== undefined && rawUserId !== null && String(rawUserId).trim() !== '') {
      if (typeof rawUserId !== 'string' || !UUID_RE.test(rawUserId.trim())) {
        return res.status(400).json({ success: false, error: 'Invalid Player Account ID' });
      }
      explicitUserId = rawUserId.trim();
    }

    const sb = getSupabase();

    // 1. Verify employee PIN server-side BEFORE touching any member or ledger table.
    const pinGate = await openPinGate(sb, { staff, venueId, tag: 'member-enroll-pin' });
    if (pinGate.refusal) {
      return sendPinRefusal(res, pinGate.refusal);
    }

    const pinStaff = await verifyPin(venueId, cleanPin);
    if (!pinStaff || pinStaff.is_active === false || String(pinStaff.venue_id) !== String(venueId)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(401).json({
        success: false,
        code: 'INVALID_PIN',
        error: 'Invalid Employee PIN. Payment Was Not Confirmed And Account Was Not Created.',
      });
    }
    if (!hasRole(pinStaff, CASHIER_ROLES)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_PIN_ROLE',
        error: 'Only Cashier, Dual-Rate, Manager, Or Owner PINs Can Confirm Membership Payments.',
      });
    }
    if (String(pinStaff.id) !== String(staff?.id || '')) {
      if (!(await guardCageSecondFactor(req, res, pinStaff))) return;
    }

    // 2. Validate authoritative active paid plan price server-side.
    const { data: plan, error: planErr } = await sb
      .from('commander_membership_plans')
      .select('id, venue_id, tier, name, price_daily, price_weekly, price_monthly, price_yearly, is_active')
      .eq('id', plan_id.trim())
      .eq('venue_id', venueId)
      .maybeSingle();

    if (planErr) {
      console.warn('[members/enroll] plan lookup error:', planErr.message || planErr);
      return res.status(500).json({ success: false, error: 'Could Not Load Selected Membership Plan' });
    }
    const planPrice = resolveAuthoritativePlanPrice(plan);
    if (!plan || planPrice === null) {
      return res.status(400).json({
        success: false,
        error: 'Selected Membership Plan Is Inactive Or Has No Price Configured.',
      });
    }

    const roundedCollected = roundMoney(parsedCollected);
    if (roundedCollected < planPrice) {
      return res.status(400).json({
        success: false,
        error: `Amount Collected ($${roundedCollected.toFixed(2)}) Must Be At Least The Membership Price ($${planPrice.toFixed(2)}).`,
      });
    }
    const changeDue = normalizedMethod === 'cash'
      ? roundMoney(Math.max(0, roundedCollected - planPrice))
      : 0;

    // 3. Check whether this exact operation_id already committed so genuine
    //    retries after a dropped response reach the authoritative SQL replay
    //    check instead of failing with DUPLICATE_MEMBER / ALREADY_LINKED.
    const saleKey = `cashier:${venueId}:enroll_${operation_id.trim()}`;
    const { data: existingOpTx, error: existingOpErr } = await sb
      .from('commander_cash_transactions')
      .select('id')
      .eq('venue_id', venueId)
      .eq('idempotency_key', saleKey)
      .maybeSingle();

    if (existingOpErr) {
      console.warn('[members/enroll] operation replay lookup failed:', existingOpErr.message || existingOpErr);
      return res.status(500).json({ success: false, error: 'Could Not Verify Enrollment Operation Status' });
    }
    const isExistingOperationReplay = Boolean(existingOpTx?.id);

    // Check duplicate member (name or email in same venue) before atomic insert
    // for brand-new operations; replays are verified strictly inside the SQL RPC.
    if (!isExistingOperationReplay) {
      const { data: nameMatches, error: nameErr } = await sb
        .from('commander_members')
        .select(DUPLICATE_MEMBER_SELECT)
        .eq('venue_id', venueId)
        .ilike('first_name', escapeIlike(trimmedFirst))
        .ilike('last_name', escapeIlike(trimmedLast));

      if (nameErr) {
        console.warn('[members/enroll] duplicate name check failed:', nameErr.message || nameErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      if (Array.isArray(nameMatches) && nameMatches.length > 0) {
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_MEMBER',
          error: `Member "${trimmedFirst} ${trimmedLast}" Already Exists At This Club`,
          data: { member: nameMatches[0] },
        });
      }

      const { data: emailMatches, error: emailErr } = await sb
        .from('commander_members')
        .select(DUPLICATE_MEMBER_SELECT)
        .eq('venue_id', venueId)
        .ilike('email', escapeIlike(trimmedEmail));

      if (emailErr) {
        console.warn('[members/enroll] duplicate email check failed:', emailErr.message || emailErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      if (Array.isArray(emailMatches) && emailMatches.length > 0) {
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_MEMBER',
          error: `Member With Email "${trimmedEmail}" Already Exists At This Club`,
          data: { member: emailMatches[0] },
        });
      }
    }

    // 4. Resolve Smarter.Poker player account link:
    //    - Explicit selection from Step 2 search picker, OR
    //    - Automatic email match for an existing Smarter.Poker account.
    let targetUserId = explicitUserId;
    let existingUnlinkableUserId = null;
    let linkedProfile = null;
    if (targetUserId) {
      const { data: profData, error: profErr } = await sb
        .from('profiles')
        .select('id, username, display_name, full_name, first_name, last_name, avatar_url, birthday, birth_year')
        .eq('id', targetUserId)
        .maybeSingle();
      if (profErr) {
        console.warn('[members/enroll] profile verify error:', profErr.message || profErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account' });
      }
      if (!profData) {
        return res.status(404).json({ success: false, error: 'Selected Smarter.Poker Player Account Was Not Found' });
      }
      linkedProfile = buildLinkedProfileDto(profData, dobResult.value ?? null);
    } else {
      const foundByEmail = await findExistingSmarterPokerUserByEmail(sb, trimmedEmail);
      if (!isExistingOperationReplay && foundByEmail?.error) {
        console.warn('[members/enroll] email account lookup failed:', foundByEmail.error?.message || 'unknown');
        return res.status(503).json({
          success: false,
          code: 'ACCOUNT_LOOKUP_UNAVAILABLE',
          error: 'Could Not Verify Smarter.Poker Account Right Now. Please Try Again.',
        });
      }
      if (foundByEmail?.profile?.id) {
        targetUserId = foundByEmail.profile.id;
        linkedProfile = buildLinkedProfileDto(foundByEmail.profile, dobResult.value ?? null);
      }
    }

    let dupLinksForTarget = [];
    if (targetUserId) {
      const { data: dupLinks, error: dupLinkErr } = await sb
        .from('commander_members')
        .select('id')
        .eq('venue_id', venueId)
        .eq('user_id', targetUserId)
        .limit(5);

      if (dupLinkErr) {
        console.warn('[members/enroll] duplicate link check failed:', dupLinkErr.message || dupLinkErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Player Account Link' });
      }
      dupLinksForTarget = Array.isArray(dupLinks) ? dupLinks : [];
      if (!isExistingOperationReplay && dupLinksForTarget.length > 0) {
        if (explicitUserId) {
          return res.status(409).json({
            success: false,
            code: 'ALREADY_LINKED',
            error: 'That Smarter.Poker Account Is Already Linked To Another Member In This Room',
          });
        }
        // Email matched an existing Smarter.Poker user already linked to another
        // member card in this room: leave this card unlinked, but still connect
        // their existing account to the club & email confirmation (never mint a
        // bogus "Create Smarter.Poker Account" invite for an existing user).
        existingUnlinkableUserId = targetUserId;
        targetUserId = null;
        linkedProfile = null;
      }
    }

    // 4b. Responsible Gaming / self-exclusion enforcement BEFORE creating any
    //     paid member or cash ledger entry (fail closed 503 on DB lookup error).
    if (!isExistingOperationReplay) {
      const noteExcl = evaluateMemberExclusionRecord({ member: { notes: trimmedNotes } });
      if (noteExcl?.excluded) {
        return res.status(403).json({
          success: false,
          code: 'MEMBER_RESTRICTED',
          error: 'Cannot Enroll A Self-Excluded Player',
        });
      }
      const rgCheck = await checkPlayerSelfExclusion(sb, {
        venueId: Number(venueId),
        playerId: targetUserId || existingUnlinkableUserId || null,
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
    }

    // 5. Generate collision-safe member_number + qr_code and fetch venue details.
    const { data: venue, error: venueErr } = await sb
      .from('poker_venues')
      .select('id, name, city, state')
      .eq('id', venueId)
      .maybeSingle();
    if (venueErr) {
      console.warn('[members/enroll] venue lookup warning:', venueErr.message || venueErr);
    }

    const venueName = venue?.name || 'Club Commander';
    const prefix = venueName.replace(/[^A-Za-z]/g, '').substring(0, 4).toUpperCase() || 'CLUB';

    const { count: existingCount, error: countErr } = await sb
      .from('commander_members')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId);
    if (countErr) {
      console.warn('[members/enroll] member count error:', countErr.message || countErr);
      return res.status(500).json({ success: false, error: 'Could Not Generate Member Number' });
    }

    const baseSeq = (existingCount || 0) + 1;
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const bizDay = businessDateKey(new Date(), timeZone, rolloverHour);
    const cashierName = pinStaff.display_name || pinStaff.name || 'Staff';

    const memberPayloadBase = {
      first_name: trimmedFirst,
      last_name: trimmedLast,
      email: trimmedEmail,
      phone: trimmedPhone,
      date_of_birth: dobResult.value ?? null,
      id_type: normalizedIdType,
      id_number: trimmedIdNumber || null,
      id_state: trimmedIdState || null,
      id_expiry: idExpiryResult.value ?? null,
      photo_url: photoCheck.value,
      address: addressCheck.value,
      notes: trimmedNotes || null,
      member_type: 'player',
      user_id: targetUserId,
      created_by: pinStaff.id || staff?.id || null,
    };

    // 6. Execute ACID atomic enrollment + payment RPC (retries only on auto member_number 23505).
    let rpcResult = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const memberNumber = attempt < 3
        ? `${prefix}-${String(baseSeq + attempt).padStart(5, '0')}`
        : `${prefix}-${crypto.randomUUID().split('-')[0].slice(0, 6).toUpperCase()}`;
      const qrCode = `CMD-${venueId}-${crypto.randomUUID().split('-')[0]}`;

      rpcResult = await sb.rpc('commander_enroll_member_with_payment', {
        p_venue: Number(venueId),
        p_member: { ...memberPayloadBase, member_number: memberNumber, qr_code: qrCode },
        p_plan: plan.id,
        p_price: planPrice,
        p_method: normalizedMethod,
        p_actor: pinStaff.id,
        p_actor_name: cashierName,
        p_operation: operation_id.trim(),
        p_day: bizDay,
        p_timezone: timeZone,
      });

      if (!rpcResult.error) break;
      const errText = `${rpcResult.error.message || ''} ${rpcResult.error.details || ''} ${rpcResult.error.constraint || ''}`.toLowerCase();
      if (String(rpcResult.error.code) === '23505' && (errText.includes('member_number') || errText.includes('qr_code'))) {
        continue;
      }
      break;
    }

    if (rpcResult?.error) {
      const err = rpcResult.error;
      if (err.code === '22023') {
        return res.status(409).json({
          success: false,
          code: 'ENROLLMENT_NOT_POSTED',
          error: err.message || 'Membership Enrollment Could Not Be Completed',
        });
      }
      if (err.code === '23505') {
        const errText = `${err.message || ''} ${err.details || ''} ${err.constraint || ''}`.toLowerCase();
        if (errText.includes('uq_commander_members_venue_user_id') || errText.includes('venue_user_id') || errText.includes('user_id')) {
          return res.status(409).json({
            success: false,
            code: 'ALREADY_LINKED',
            error: 'That Smarter.Poker Account Is Already Linked To Another Member In This Room',
          });
        }
        const safeConflictMsg = err.message === 'The Purchase Key Belongs To Another Transaction'
          ? err.message
          : 'Duplicate Enrollment Or Receipt Key Conflict';
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_CONFLICT',
          error: safeConflictMsg,
        });
      }
      console.error('[members/enroll] atomic RPC failed:', err.code, err.message);
      return res.status(500).json({
        success: false,
        error: 'Enrollment Transaction Unconfirmed. Retry The Same Request.',
      });
    }

    const payload = rpcResult.data || {};
    const createdMember = payload.member;
    const transaction = payload.transaction;
    const replayed = Boolean(payload.replayed);

    if (!createdMember || !transaction) {
      return res.status(500).json({ success: false, error: 'Enrollment Returned Incomplete Result' });
    }

    // P1-6: On replay, verify dupLinks against createdMember.id so a replay of an
    // unlinkable existing user never exposes stale linked_profile or bogus invite_pending.
    if (replayed && targetUserId && String(createdMember.user_id || '') !== String(targetUserId)) {
      const linkedToAnother = dupLinksForTarget.some((row) => String(row.id) !== String(createdMember.id));
      if (linkedToAnother) {
        existingUnlinkableUserId = targetUserId;
      }
      targetUserId = null;
      linkedProfile = null;
    }

    // Best-effort read venue's saved member card sticker settings for instant enrollment printing
    let memberCardTheme = 'light';
    let memberCardDensity = 'crisp';
    let memberCardDefaultCopies = 1;
    let memberCardAutoPrintOnEnroll = true;
    try {
      const { data: venueSettingsRow, error: venueSettingsErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', Number(venueId))
        .maybeSingle();
      if (venueSettingsErr) {
        console.warn('[members/enroll] venue card theme lookup warning:', venueSettingsErr.message || 'unknown');
      } else {
        const tc = venueSettingsRow?.desk_customization?.tc_config || {};
        const rawCardTheme = String(tc.member_card_theme ?? venueSettingsRow?.desk_customization?.member_card_theme ?? '').trim().toLowerCase();
        if (rawCardTheme === 'dark' || rawCardTheme === 'by_tier') {
          memberCardTheme = rawCardTheme;
        }
        const rawDensity = String(tc.member_card_density ?? '').trim().toLowerCase();
        if (rawDensity === 'normal' || rawDensity === 'bold') {
          memberCardDensity = rawDensity;
        }
        if (Number(tc.member_card_default_copies) === 2) {
          memberCardDefaultCopies = 2;
        }
        if (tc.member_card_auto_print_on_enroll === false) {
          memberCardAutoPrintOnEnroll = false;
        }
      }
    } catch (_themeErr) {
      console.warn('[members/enroll] venue card theme lookup warning:', _themeErr?.message || 'unknown');
    }

    // 7. Post-commit audit + Smarter.Poker club auto-connect / signup invite email & SMS.
    //    All post-commit side effects run inside try/catch so a downstream outage
    //    NEVER turns a committed paid enrollment into HTTP 500.
    const connectUserId = createdMember.user_id || targetUserId || existingUnlinkableUserId;
    let accountLink = {
      status: connectUserId ? 'linked_existing' : 'invite_pending',
      email_sent: false,
      reason: null,
      sms_sent: false,
      sms_reason: null,
      sms_suppressed: false,
    };

    if (!replayed) {
      try {
        await logAction({ action: 'cashier_membership', category: 'cashier' }, {
          venueId: Number(venueId),
          staffId: pinStaff.id,
          targetId: transaction.id,
          targetType: 'commander_cash_transactions',
          targetName: `${createdMember.first_name} ${createdMember.last_name}`.trim(),
          metadata: {
            amount: planPrice,
            amountCollected: roundedCollected,
            changeDue,
            method: normalizedMethod,
            memberId: createdMember.id,
            planId: plan.id,
            enrollment: true,
          },
          req,
        });
      } catch (auditErr) {
        console.warn('[members/enroll] cashier audit log warning:', auditErr?.message || 'unknown');
      }

      if (connectUserId) {
        let clubConn = {
          venueFollower: false,
          pageFollower: false,
          socialPageFollower: false,
          nearMeFavorite: false,
          socialPageSlug: null,
          socialPagePath: null,
          warnings: [],
        };
        try {
          clubConn = await connectUserToClub(sb, {
            userId: connectUserId,
            venueId: Number(venueId),
            venueName,
            dateOfBirth: dobResult.value ?? null,
          });
        } catch (connErr) {
          console.warn('[members/enroll] connectUserToClub warning:', connErr?.message || 'unknown');
        }
        const clubUrl = resolveClubUrlFromConnection(clubConn);

        const [emailRes, smsRes] = await Promise.all([
          Promise.resolve()
            .then(() => sendMemberClubEmail({
              email: trimmedEmail,
              firstName: trimmedFirst,
              venueName,
              venueCity: venue?.city || '',
              venueState: venue?.state || '',
              mode: 'connected',
              clubUrl,
              profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
            }))
            .catch(() => ({ sent: false, reason: 'email_send_failed' })),
          shouldSendSms && trimmedPhone
            ? Promise.resolve()
                .then(() => sendMemberInviteSms({
                  supabase: sb,
                  venueId: Number(venueId),
                  phone: trimmedPhone,
                  userId: connectUserId,
                  venueName,
                  mode: 'connected',
                  clubUrl,
                }))
                .catch(() => ({ sent: false, reason: 'sms_send_failed' }))
            : Promise.resolve({
                sent: false,
                reason: shouldSendSms ? 'missing_phone' : 'skipped_by_staff',
              }),
        ]);

        accountLink = {
          status: 'linked_existing',
          email_sent: Boolean(emailRes.sent),
          reason: sanitizeEmailReason(emailRes.reason),
          sms_sent: Boolean(smsRes.sent),
          sms_reason: smsRes.reason || null,
          sms_suppressed: Boolean(smsRes.suppressed),
          club_connected: Boolean(
            clubConn.venueFollower || clubConn.pageFollower || clubConn.socialPageFollower || clubConn.nearMeFavorite
          ),
        };
      } else {
        let invite = { ok: false };
        try {
          invite = await createMemberInviteToken(sb, {
            venueId: Number(venueId),
            memberId: createdMember.id,
            email: trimmedEmail,
            invitedByStaffId: pinStaff.id || staff?.id || null,
          });
        } catch (invErr) {
          console.warn('[members/enroll] createMemberInviteToken warning:', invErr?.message || 'unknown');
          invite = { ok: false };
        }

        if (invite.ok) {
          const [emailRes, smsRes] = await Promise.all([
            Promise.resolve()
              .then(() => sendMemberClubEmail({
                email: trimmedEmail,
                firstName: trimmedFirst,
                venueName,
                venueCity: venue?.city || '',
                venueState: venue?.state || '',
                mode: 'invite',
                inviteUrl: invite.inviteUrl,
                profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
              }))
              .catch(() => ({ sent: false, reason: 'email_send_failed' })),
            shouldSendSms && trimmedPhone
              ? Promise.resolve()
                  .then(() => sendMemberInviteSms({
                    supabase: sb,
                    venueId: Number(venueId),
                    phone: trimmedPhone,
                    userId: null,
                    venueName,
                    mode: 'invite',
                    inviteUrl: invite.inviteUrl,
                  }))
                  .catch(() => ({ sent: false, reason: 'sms_send_failed' }))
              : Promise.resolve({
                  sent: false,
                  reason: shouldSendSms ? 'missing_phone' : 'skipped_by_staff',
                }),
          ]);
          const delivered = Boolean(emailRes.sent || smsRes.sent);
          if (!delivered && invite.inviteId) {
            try {
              const { error: expireErr } = await sb
                .from('commander_member_invites')
                .update({ expires_at: new Date().toISOString() })
                .eq('id', invite.inviteId);
              if (expireErr) {
                console.warn('[members/enroll] undelivered invite cleanup warning:', expireErr.message || 'unknown');
              }
            } catch (cleanupErr) {
              console.warn('[members/enroll] undelivered invite cleanup warning:', cleanupErr?.message || 'unknown');
            }
          }
          accountLink = {
            status: delivered ? 'invite_sent' : 'invite_created',
            email_sent: Boolean(emailRes.sent),
            reason: sanitizeEmailReason(emailRes.reason),
            sms_sent: Boolean(smsRes.sent),
            sms_reason: smsRes.reason || null,
            sms_suppressed: Boolean(smsRes.suppressed),
            invite_expires_at: delivered ? invite.expiresAt : null,
          };
        } else {
          accountLink = {
            status: 'invite_failed',
            email_sent: false,
            reason: 'invite_token_error',
            sms_sent: false,
            sms_reason: 'invite_token_error',
            sms_suppressed: false,
          };
        }
      }

      // P2-11: Audit invite / SMS delivery outcome with zero raw tokens or PII
      try {
        await logAction({ action: 'member_enrollment_invite', category: 'members' }, {
          venueId: Number(venueId),
          staffId: pinStaff.id || staff?.id || null,
          targetId: createdMember.id,
          targetType: 'commander_members',
          targetName: `${createdMember.first_name} ${createdMember.last_name}`.trim(),
          metadata: {
            status: accountLink.status,
            email_sent: Boolean(accountLink.email_sent),
            email_reason: accountLink.reason || null,
            sms_sent: Boolean(accountLink.sms_sent),
            sms_reason: accountLink.sms_reason || null,
            sms_suppressed: Boolean(accountLink.sms_suppressed),
            ...(accountLink.club_connected !== undefined ? { club_connected: Boolean(accountLink.club_connected) } : {}),
          },
          req,
        });
      } catch (inviteAuditErr) {
        console.warn('[members/enroll] invite audit log warning:', inviteAuditErr?.message || 'unknown');
      }
    } else if (createdMember.user_id || existingUnlinkableUserId) {
      const replayUserId = createdMember.user_id || existingUnlinkableUserId;
      let clubConnected = false;
      try {
        const clubConn = await connectUserToClub(sb, {
          userId: replayUserId,
          venueId: Number(venueId),
          venueName,
          dateOfBirth: dobResult.value ?? null,
        });
        clubConnected = Boolean(
          clubConn.venueFollower || clubConn.pageFollower || clubConn.socialPageFollower || clubConn.nearMeFavorite
        );
      } catch (connErr) {
        console.warn('[members/enroll] replay connectUserToClub warning:', connErr?.message || 'unknown');
      }
      accountLink = {
        status: 'linked_existing',
        email_sent: false,
        reason: null,
        sms_sent: false,
        sms_reason: null,
        sms_suppressed: false,
        club_connected: clubConnected,
        replayed: true,
      };
    } else {
      let latestInvite = null;
      try {
        const { data: existingInvites, error: invLookupErr } = await sb
          .from('commander_member_invites')
          .select('id, expires_at')
          .eq('member_id', createdMember.id)
          .order('created_at', { ascending: false })
          .limit(1);
        if (invLookupErr) {
          console.warn('[members/enroll] replay invite lookup warning:', invLookupErr.message || invLookupErr);
        }
        latestInvite = Array.isArray(existingInvites) ? existingInvites[0] : null;
      } catch (invErr) {
        console.warn('[members/enroll] replay invite lookup warning:', invErr?.message || 'unknown');
      }
      accountLink = latestInvite
        ? {
            status: 'invite_created',
            email_sent: false,
            reason: null,
            sms_sent: false,
            sms_reason: null,
            sms_suppressed: false,
            invite_expires_at: latestInvite.expires_at || null,
            replayed: true,
          }
        : {
            status: 'invite_pending',
            email_sent: false,
            reason: null,
            sms_sent: false,
            sms_reason: null,
            sms_suppressed: false,
            replayed: true,
          };
    }

    const effectivePhotoUrl = resolveEffectiveMemberPhoto(linkedProfile?.avatar_url, createdMember.photo_url);

    const tender = replayed
      ? (await readCashierTenderDetails(sb, Number(venueId), [transaction])).get(transaction.id)
      : { amount_collected: roundedCollected, change_due: changeDue };

    return res.status(replayed ? 200 : 201).json({
      success: true,
      replayed,
      data: {
        member: {
          ...createdMember,
          effective_photo_url: effectivePhotoUrl,
        },
        ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
        transaction,
        plan_name: payload.plan_name || plan.name || plan.tier,
        expires_at: payload.expires_at || createdMember.membership_expires,
        amount_due: planPrice,
        amount_collected: tender?.amount_collected ?? null,
        change_due: tender?.change_due ?? null,
        payment_method: normalizedMethod,
        cashier_name: cashierName,
        venue_name: venueName,
        member_card_theme: memberCardTheme,
        member_card_density: memberCardDensity,
        member_card_default_copies: memberCardDefaultCopies,
        member_card_auto_print_on_enroll: memberCardAutoPrintOnEnroll,
        account_link: accountLink,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[members/enroll] exception:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Enroll Member' });
    }
  }
}
