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
import { idExpiryRequirement, normalizeMemberIdType } from '../../../src/lib/commander/memberIdTypes';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, CASHIER_ROLES, CASHIER_VIEW_ROLES, ID_DOCUMENT_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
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
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { dispatchPartnerWebhook } from '../../../src/lib/commander/partnerWebhookDispatch';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import { buildMemberDigitalPassUrl } from '../../../src/lib/commander/memberPassToken';
import { enforcedIdSecurity, clubWaiver } from '../../../src/lib/commander/clubWaiver';
import {
  computeAgeYears,
  isIsoDateInPast,
  normalizeIdNumberToken,
  buildNormalizedIdNumberPattern,
} from '../../../src/lib/commander/idSecurityConfig';
import { prefillSignerMatches } from '../../../src/lib/commander/prefillWaiver';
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
  sendMemberWelcomeEmail,
  sendMemberAccountConnectedEmail,
} from '../../../src/lib/commander/memberInviteEmail';
import { sendMemberInviteSms } from '../../../src/lib/commander/memberInviteSms';
import { parseBundleAddon, bundleAmountDue } from '../../../src/lib/commander/memberBundle';
import { registerPlayerForTournament } from '../tournaments/[id]/register';
import { countsTowardTitle31 } from '../../../src/lib/commander/expiredIdStop';
import { isIdExpired } from '../../../src/lib/commander/memberIdExpiry';
import { isLiveEntryIdentityConflict } from '../../../src/lib/commander/liveEntryIdentity';
import { checkCashierMemberInflowEligibility } from '../../../src/lib/commander/cashier/cashierInflowGuards';
import { issueTournamentTicket } from '../../../src/lib/commander/tournamentTicketToken';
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
      expired_id_override_pin,
      id_exception_reason,
      id_exception_pin,
      waiver_accepted,
      waiver_version,
      waiver_signer_name,
      bundle_addon,
      waiver_presigned,
      waiver_method,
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

    const normalizedIdType = id_type ? normalizeMemberIdType(String(id_type)) : 'drivers_license';
    if (!normalizedIdType) {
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
    const idExpiryMissing = idExpiryRequirement(normalizedIdType, idExpiryResult.value);
    if (idExpiryMissing) return res.status(idExpiryMissing.status).json(idExpiryMissing.body);
    if (!dobResult.value) {
      return res.status(400).json({
        success: false,
        code: 'DATE_OF_BIRTH_REQUIRED',
        error: 'Date Of Birth Is Required To Verify Minimum Age Eligibility',
      });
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

    // Optional bundle (2026-12-13): Membership + First Seat Time or + Open
    // Tournament Entry, one payment, written by commander_enroll_member_bundle.
    const bundleCheck = parseBundleAddon(bundle_addon);
    if (!bundleCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_BUNDLE', error: bundleCheck.error });
    }
    const bundleAddon = bundleCheck.value;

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

    // 0. Load venue ID security policy & saved member card sticker settings before any DB writes (fail closed 503).
    let idSecurity = enforcedIdSecurity(null);
    let memberCardTheme = 'light';
    let memberCardDensity = 'crisp';
    let memberCardDefaultCopies = 1;
    let memberCardAutoPrintOnEnroll = true;
    let venueSettingsRow = null;
    try {
      const { data, error: venueSettingsErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization, house_rules')
        .eq('venue_id', Number(venueId))
        .maybeSingle();
      if (venueSettingsErr) {
        console.warn('[members/enroll] venue settings lookup failed:', venueSettingsErr.message || 'unknown');
        return res.status(503).json({
          success: false,
          code: 'VENUE_SETTINGS_UNAVAILABLE',
          error: 'Could Not Load Club ID Security Policy. Please Try Again.',
        });
      }
      venueSettingsRow = data || null;
    } catch (_settingsErr) {
      console.warn('[members/enroll] venue settings lookup threw:', _settingsErr?.message || 'unknown');
      return res.status(503).json({
        success: false,
        code: 'VENUE_SETTINGS_UNAVAILABLE',
        error: 'Could Not Load Club ID Security Policy. Please Try Again.',
      });
    }
    idSecurity = enforcedIdSecurity(venueSettingsRow);
    if (venueSettingsRow?.desk_customization) {
      const tc = venueSettingsRow.desk_customization?.tc_config || {};
      const rawCardTheme = String(
        tc.member_card_theme ?? venueSettingsRow.desk_customization?.member_card_theme ?? ''
      ).trim().toLowerCase();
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

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const venueTodayDateKey = businessDateKey(new Date(), timeZone, 0);

    // 0a. Minimum age gate (enforced unconditionally server-side in venue local time).
    const ageYears = computeAgeYears(dobResult.value, venueTodayDateKey);
    if (ageYears === null || ageYears < idSecurity.minimum_age) {
      return res.status(400).json({
        success: false,
        code: 'UNDER_MINIMUM_AGE',
        error: `Player Must Be At Least ${idSecurity.minimum_age} Years Old To Enroll`,
      });
    }

    // 0b. Club waiver validation (strictly require waiver_accepted === true when enabled).
    if (idSecurity.require_waiver_on_enroll !== false && waiver_accepted !== true) {
      return res.status(400).json({
        success: false,
        code: 'WAIVER_REQUIRED',
        error: 'Club Rules & Waiver Acceptance Is Required To Enroll',
      });
    }
    // On the printed form or on a screen, whichever the club allows. Only a new
    // sale is refused: a retry of a posted one must still get its answer.
    const waiverMethod = waiver_method === 'paper' ? 'paper' : 'screen';
    let waiverSignedAt = null;
    let waiverVersion = null;
    let waiverSignerName = null;
    if (waiver_accepted === true) {
      waiverSignerName = String(waiver_signer_name ?? `${trimmedFirst} ${trimmedLast}`).trim().slice(0, 120);
      if (!waiverSignerName) {
        return res.status(400).json({
          success: false,
          code: 'WAIVER_SIGNER_REQUIRED',
          error: 'Signer Name Is Required To Accept The Club Waiver',
        });
      }
      waiverVersion = String(waiver_version || idSecurity.waiver_version || 'v1').trim().slice(0, 32) || 'v1';
      waiverSignedAt = new Date().toISOString();
    }

    // 0c. Expired ID requires Owner or Supervisor PIN override (checked in venue local date).
    let expiredOverrideStaff = null;
    if (idExpiryResult.value && isIsoDateInPast(idExpiryResult.value, venueTodayDateKey)) {
      const cleanOverridePin = String(expired_id_override_pin || '').trim();
      if (!cleanOverridePin) {
        return res.status(400).json({
          success: false,
          code: 'ID_EXPIRED_OVERRIDE_REQUIRED',
          error: 'This ID Is Expired. Owner Or Supervisor PIN Override Is Required To Enroll.',
        });
      }
      if (!isEnterableStaffPin(cleanOverridePin)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_OVERRIDE_PIN',
          error: 'Valid Owner Or Supervisor PIN Is Required To Override An Expired ID',
        });
      }
      const overrideGate = await openPinGate(sb, {
        staff,
        venueId,
        tag: 'member-enroll-expired-id-override',
      });
      if (overrideGate.refusal) return sendPinRefusal(res, overrideGate.refusal);
      const overrideStaff = await verifyPin(venueId, cleanOverridePin);
      if (
        !overrideStaff ||
        overrideStaff.is_active === false ||
        String(overrideStaff.venue_id) !== String(venueId) ||
        !hasRole(overrideStaff, ID_DOCUMENT_VIEW_ROLES)
      ) {
        const down = await overrideGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_OVERRIDE_PIN',
          error: 'Valid Owner Or Supervisor PIN Is Required To Override An Expired ID',
        });
      }
      expiredOverrideStaff = overrideStaff;
    }

    // 0d. Missing-ID / single-side exception requires Owner or Supervisor PIN approval.
    let idExceptionReason = null;
    let idExceptionApprovedBy = null;
    let idExceptionApprovedAt = null;
    let idExceptionStaff = null;
    const trimmedExceptionReason = typeof id_exception_reason === 'string' ? id_exception_reason.trim() : '';
    if (trimmedExceptionReason) {
      if (trimmedExceptionReason.length > 500) {
        return res.status(400).json({
          success: false,
          error: 'ID Exception Reason Must Be 500 Characters Or Fewer',
        });
      }
      const cleanExceptionPin = String(id_exception_pin || '').trim();
      if (!isEnterableStaffPin(cleanExceptionPin)) {
        return res.status(403).json({
          success: false,
          code: 'ID_EXCEPTION_PIN_REQUIRED',
          error: 'Valid Owner Or Supervisor PIN Is Required To Approve An ID Capture Exception',
        });
      }
      const excGate = await openPinGate(sb, {
        staff,
        venueId,
        tag: 'member-enroll-id-exception',
      });
      if (excGate.refusal) return sendPinRefusal(res, excGate.refusal);
      const excStaff = await verifyPin(venueId, cleanExceptionPin);
      if (
        !excStaff ||
        excStaff.is_active === false ||
        String(excStaff.venue_id) !== String(venueId) ||
        !hasRole(excStaff, ID_DOCUMENT_VIEW_ROLES)
      ) {
        const down = await excGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(403).json({
          success: false,
          code: 'ID_EXCEPTION_PIN_REQUIRED',
          error: 'Valid Owner Or Supervisor PIN Is Required To Approve An ID Capture Exception',
        });
      }
      idExceptionReason = trimmedExceptionReason;
      idExceptionApprovedBy = excStaff.id || null;
      idExceptionApprovedAt = new Date().toISOString();
      idExceptionStaff = excStaff;
    }

    // 0e. Require valid government ID number (>= 4 normalized chars) unless Supervisor PIN exception was verified.
    if (
      idSecurity.require_front_and_back !== false &&
      normalizeIdNumberToken(trimmedIdNumber).length < 4 &&
      !idExceptionStaff
    ) {
      return res.status(400).json({
        success: false,
        code: 'ID_REQUIRED_OR_EXCEPTION',
        error: 'A Valid Government ID Number (At Least 4 Characters) Or Supervisor-Approved ID Exception Is Required To Enroll',
      });
    }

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
    const amountDue = bundleAmountDue(planPrice, bundleAddon);
    if (roundedCollected < amountDue) {
      return res.status(400).json({
        success: false,
        error: bundleAddon
          ? `Amount Collected ($${roundedCollected.toFixed(2)}) Must Be At Least The Amount Due ($${amountDue.toFixed(2)}).`
          : `Amount Collected ($${roundedCollected.toFixed(2)}) Must Be At Least The Membership Price ($${planPrice.toFixed(2)}).`,
      });
    }
    const changeDue = normalizedMethod === 'cash'
      ? roundMoney(Math.max(0, roundedCollected - amountDue))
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

    // The enrollment PIN approved the member, not Title 31 cash on an expired ID.
    // That cash is the Cashier's, under its recorded manager override.
    if (bundleAddon && !isExistingOperationReplay && isIdExpired(idExpiryResult.value, venueTodayDateKey)
      && countsTowardTitle31({ type: bundleAddon.kind === 'seat_time' ? 'time_purchase' : 'buy_in', paymentMethods: normalizedMethod })) {
      return res.status(409).json({
        success: false,
        code: 'BUNDLE_ID_EXPIRED',
        error: 'This ID Is Expired. Sell The Membership Alone, Then Take The Rest At The Cashier.',
      });
    }

    // A signature counts only for the club's current waiver, and one made on the
    // player's own phone only for that player. Never asked of a replay: that sale
    // already exists, and a refusal would read as "not enrolled".
    if (!isExistingOperationReplay && waiverSignedAt) {
      if (waiverVersion !== idSecurity.waiver_version) {
        return res.status(409).json({
          success: false,
          code: 'WAIVER_VERSION_CHANGED',
          error: 'The Club Waiver Changed Since The Player Signed It. A Fresh Signature Is Required.',
          waiver: { current_version: idSecurity.waiver_version, current_text: clubWaiver(venueSettingsRow).text },
        });
      }
      if (idSecurity.waiver_method !== 'both' && idSecurity.waiver_method !== waiverMethod) {
        return res.status(409).json({
          success: false,
          code: 'WAIVER_METHOD_CHANGED',
          error: idSecurity.waiver_method === 'paper'
            ? 'This Club Signs Members On The Printed Form. Print It And Have The Player Sign.'
            : 'This Club Signs Members On Screen. Have The Player Sign On Screen.',
          waiver: { method: idSecurity.waiver_method },
        });
      }
      if (waiver_presigned === true && !prefillSignerMatches(waiver_signer_name, trimmedFirst, trimmedLast)) {
        return res.status(409).json({
          success: false,
          code: 'WAIVER_SIGNER_MISMATCH',
          error: 'The Waiver Was Signed Under A Different Name. A Fresh Signature Is Required.',
        });
      }
    }

    // Check duplicate member & banned/excluded status by normalized id_number,
    // name, or email in same venue before atomic insert for brand-new operations;
    // replays are verified strictly inside the SQL RPC.
    if (!isExistingOperationReplay) {
      const duplicateCandidates = [];
      const seenDupIds = new Set();
      let firstDuplicate = null;
      const collectDuplicates = (rows, message) => {
        if (!Array.isArray(rows) || rows.length === 0) return;
        if (!firstDuplicate) {
          firstDuplicate = { match: rows[0], message };
        }
        for (const row of rows) {
          if (!row?.id) continue;
          const key = String(row.id);
          if (!seenDupIds.has(key)) {
            seenDupIds.add(key);
            duplicateCandidates.push(row);
          }
        }
      };

      if (normalizeIdNumberToken(trimmedIdNumber).length >= 4) {
        const idPattern = buildNormalizedIdNumberPattern(trimmedIdNumber);
        let idQuery = sb
          .from('commander_members')
          .select(`${DUPLICATE_MEMBER_SELECT}, user_id, notes`)
          .eq('venue_id', venueId);
        if (idPattern && typeof idQuery.filter === 'function') {
          idQuery = idQuery.filter('id_number', 'imatch', idPattern);
        } else {
          idQuery = idQuery.ilike('id_number', escapeIlike(trimmedIdNumber));
        }
        const { data: idMatches, error: idErr } = await idQuery.limit(10);
        if (idErr) {
          console.warn('[members/enroll] duplicate id_number check failed:', idErr.message || idErr);
          return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
        }
        collectDuplicates(idMatches, 'A Member With This ID Number Already Exists At This Club');
      }

      const { data: nameMatches, error: nameErr } = await sb
        .from('commander_members')
        .select(`${DUPLICATE_MEMBER_SELECT}, user_id, notes`)
        .eq('venue_id', venueId)
        .ilike('first_name', escapeIlike(trimmedFirst))
        .ilike('last_name', escapeIlike(trimmedLast));

      if (nameErr) {
        console.warn('[members/enroll] duplicate name check failed:', nameErr.message || nameErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      collectDuplicates(nameMatches, `Member "${trimmedFirst} ${trimmedLast}" Already Exists At This Club`);

      const { data: emailMatches, error: emailErr } = await sb
        .from('commander_members')
        .select(`${DUPLICATE_MEMBER_SELECT}, user_id, notes`)
        .eq('venue_id', venueId)
        .ilike('email', escapeIlike(trimmedEmail));

      if (emailErr) {
        console.warn('[members/enroll] duplicate email check failed:', emailErr.message || emailErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      collectDuplicates(emailMatches, `Member With Email "${trimmedEmail}" Already Exists At This Club`);

      if (duplicateCandidates.length > 0) {
        // Evaluate ALL matched duplicate rows against BOTH member-level status/notes
        // AND commander_self_exclusions (DB-only exclusions) BEFORE returning 409.
        for (const match of duplicateCandidates) {
          const status = String(match?.membership_status || '').trim().toLowerCase();
          const excl = evaluateMemberExclusionRecord({ member: match });
          if (excl?.excluded || status === 'banned' || status === 'suspended') {
            return res.status(403).json({
              success: false,
              code: 'MEMBER_RESTRICTED',
              error: 'Cannot Enroll A Banned, Suspended, Or Self-Excluded Player',
            });
          }
          const dupRg = await checkPlayerSelfExclusion(sb, {
            venueId: Number(venueId),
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
          code: 'DUPLICATE_MEMBER',
          error: firstDuplicate.message,
          data: { member: memberRowFor(staff, firstDuplicate.match) },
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

    // 4c. A linked player's daily limit covers the whole bundle, as at the Cashier.
    if (bundleAddon && !isExistingOperationReplay) {
      const limit = await checkCashierMemberInflowEligibility(sb, {
        venueId: Number(venueId), userId: targetUserId || existingUnlinkableUserId || null, amount: amountDue,
      });
      if (!limit.ok) return res.status(limit.status).json(limit.body);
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
      waiver_signed_at: waiverSignedAt,
      waiver_version: waiverVersion,
      waiver_signer_name: waiverSignerName,
      id_exception_reason: idExceptionReason,
      id_exception_approved_by: idExceptionApprovedBy,
      id_exception_approved_at: idExceptionApprovedAt,
    };

    // 6. Execute ACID atomic enrollment + payment RPC (retries only on auto member_number 23505).
    //    A bundle runs commander_enroll_member_bundle: the membership and the
    //    seat-time sale or tournament buy-in commit together or not at all.
    const runEnrollRpc = async (addon = bundleAddon) => {
      let result = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const memberNumber = attempt < 3
          ? `${prefix}-${String(baseSeq + attempt).padStart(5, '0')}`
          : `${prefix}-${crypto.randomUUID().split('-')[0].slice(0, 6).toUpperCase()}`;
        const qrCode = `CMD-${venueId}-${crypto.randomUUID().split('-')[0]}`;
        const sale = {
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
        };

        if (addon) result = await sb.rpc('commander_enroll_member_bundle', { ...sale, p_addon: addon });
        else result = await sb.rpc('commander_enroll_member_with_payment', sale);

        if (!result.error) break;
        const errText = `${result.error.message || ''} ${result.error.details || ''} ${result.error.constraint || ''}`.toLowerCase();
        if (String(result.error.code) === '23505' && (errText.includes('member_number') || errText.includes('qr_code'))) {
          continue;
        }
        break;
      }
      return result;
    };

    let rpcResult = null;
    let bundleRegistration = null;
    if (bundleAddon?.kind === 'tournament' && !isExistingOperationReplay) {
      // Every cage registration gate (open registration, late-reg cutoff,
      // venue, duplicate entry, field size, self-exclusion, spending limits)
      // runs first; the membership + entry + buy-in are then written by one
      // database call. A retry of a committed sale skips straight to the
      // database replay below.
      let committed = null;
      const registration = await registerPlayerForTournament({
        tournamentId: bundleAddon.tournament_id,
        body: {
          player_name: `${trimmedFirst} ${trimmedLast}`.trim(),
          player_phone: trimmedPhone,
          payment_method: normalizedMethod,
          as_alternate: false,
          ...(targetUserId ? { player_id: targetUserId } : {}),
        },
        staff: pinStaff,
        req,
        atomicWrite: async ({ tournament }) => {
          committed = await runEnrollRpc({
            ...bundleAddon,
            // The clock late registration was judged on; the database refuses if it moved.
            judged: {
              status: tournament.status ?? null,
              current_level: tournament.current_level ?? null,
              late_registration_levels: tournament.late_registration_levels ?? null,
              late_reg_open: tournament.late_reg_open ?? null,
            },
          });
          // Refused, or a second copy of this request already sold it: no seat,
          // comp or push follows from here. The answer is built below.
          if (committed?.error || committed?.data?.replayed || !committed?.data?.addon?.entry) {
            return { data: null, error: Object.assign(new Error('Bundle Not Posted'), { bundleResult: { status: 409, body: null } }) };
          }
          return { data: committed.data.addon.entry, error: null };
        },
      });
      if (!committed) {
        const refusal = registration?.body?.error || {};
        return res.status(registration?.status >= 400 ? registration.status : 409).json({
          success: false,
          code: refusal.code || 'TOURNAMENT_REGISTRATION_REFUSED',
          error: refusal.message || 'Tournament Registration Was Refused. Nothing Was Charged.',
        });
      }
      rpcResult = committed;
      if (!committed.error && !committed.data?.replayed) bundleRegistration = registration;
    } else {
      rpcResult = await runEnrollRpc();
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
      if (isLiveEntryIdentityConflict(err)) {
        return res.status(409).json({ success: false, code: 'ALREADY_REGISTERED', error: 'Already Registered' });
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
    let createdMember = payload.member;
    const transaction = payload.transaction;
    const replayed = Boolean(payload.replayed);

    if (!createdMember || !transaction) {
      return res.status(500).json({ success: false, error: 'Enrollment Returned Incomplete Result' });
    }

    // Waiver & ID-exception compliance columns are persisted atomically inside
    // `commander_enroll_member_with_payment` on every new enrollment. Only run a
    // safe idempotent backfill on replay if a pre-migration row is missing them.
    let compliancePatchWarning = false;
    if (
      replayed &&
      ((waiverSignedAt && createdMember.waiver_signed_at == null) ||
        (idExceptionReason && createdMember.id_exception_reason == null))
    ) {
      const compliancePatch = {};
      if (waiverSignedAt && createdMember.waiver_signed_at == null) {
        compliancePatch.waiver_signed_at = waiverSignedAt;
        compliancePatch.waiver_version = waiverVersion;
        compliancePatch.waiver_signer_name = waiverSignerName;
      }
      if (idExceptionReason && createdMember.id_exception_reason == null) {
        compliancePatch.id_exception_reason = idExceptionReason;
        compliancePatch.id_exception_approved_by = idExceptionApprovedBy;
        compliancePatch.id_exception_approved_at = idExceptionApprovedAt;
      }
      try {
        const { data: patchedRow, error: patchErr } = await sb
          .from('commander_members')
          .update(compliancePatch)
          .eq('id', createdMember.id)
          .eq('venue_id', Number(venueId))
          .select('waiver_signed_at, waiver_version, waiver_signer_name, id_exception_reason, id_exception_approved_by, id_exception_approved_at')
          .maybeSingle();
        if (patchErr || !patchedRow) {
          compliancePatchWarning = true;
          console.warn('[members/enroll] replay compliance backfill warning:', patchErr?.message || 'No Row Updated');
        } else {
          createdMember = { ...createdMember, ...patchedRow };
        }
      } catch (patchThrown) {
        compliancePatchWarning = true;
        console.warn('[members/enroll] replay compliance backfill warning:', patchThrown?.message || patchThrown);
      }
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

    const digitalPassUrl = buildMemberDigitalPassUrl(createdMember);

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
            // A bundle records the membership's share of the tender, so the
            // receipt reader's amountCollected >= amount rule still holds.
            amountCollected: roundMoney(roundedCollected - (bundleAddon ? bundleAddon.price : 0)),
            changeDue,
            method: normalizedMethod,
            memberId: createdMember.id,
            planId: plan.id,
            enrollment: true,
            ...(waiverSignedAt ? { waiverMethod, waiverVersion } : {}),
            ...(bundleAddon ? { bundle: bundleAddon.kind, bundleAmount: bundleAddon.price } : {}),
          },
          req,
        });
      } catch (auditErr) {
        console.warn('[members/enroll] cashier audit log warning:', auditErr?.message || 'unknown');
      }

      // The seat-time half is recorded exactly as the Cashier records a time
      // purchase (the tournament half is logged by the registration itself).
      const addonTx = payload.addon?.transaction;
      if (bundleAddon?.kind === 'seat_time' && addonTx?.id) {
        try {
          await logAction({ action: 'cashier_time_purchase', category: 'cashier' }, {
            venueId: Number(venueId),
            staffId: pinStaff.id,
            targetId: addonTx.id,
            targetType: 'commander_cash_transactions',
            targetName: addonTx.player_name || `${createdMember.first_name} ${createdMember.last_name}`.trim(),
            metadata: { amount: addonTx.amount, method: addonTx.payment_method, bundle: 'membership' },
            req,
          });
        } catch (auditErr) {
          console.warn('[members/enroll] time purchase audit log warning:', auditErr?.message || 'unknown');
        }
      }

      if (expiredOverrideStaff) {
        try {
          const overrideName = expiredOverrideStaff.display_name || expiredOverrideStaff.name || 'Supervisor';
          await recordStaffAction({
            staff: staff === true ? pinStaff : staff,
            req,
            category: 'compliance',
            action: 'expired_id_override',
            targetType: 'member',
            targetId: createdMember.id,
            targetName: `${createdMember.first_name} ${createdMember.last_name}`.trim(),
            changes: {
              id_expiry: idExpiryResult.value,
              verifier_id: expiredOverrideStaff.id,
              verifier_name: overrideName,
            },
            metadata: {
              id_expiry: idExpiryResult.value,
              verifier_id: expiredOverrideStaff.id,
              verifier_name: overrideName,
            },
            message: 'Expired ID Enrollment Override Approved',
            detail: `Expired ID (${idExpiryResult.value}) overridden by ${overrideName}`,
          });
        } catch (ovErr) {
          console.warn('[members/enroll] expired override audit warning:', ovErr?.message || 'unknown');
        }
      }

      if (idExceptionStaff && idExceptionReason) {
        try {
          const excName = idExceptionStaff.display_name || idExceptionStaff.name || 'Supervisor';
          await recordStaffAction({
            staff: staff === true ? pinStaff : staff,
            req,
            category: 'compliance',
            action: 'id_capture_exception',
            targetType: 'member',
            targetId: createdMember.id,
            targetName: `${createdMember.first_name} ${createdMember.last_name}`.trim(),
            changes: {
              reason: idExceptionReason,
              approved_by: idExceptionStaff.id,
              verifier_id: idExceptionStaff.id,
              verifier_name: excName,
            },
            metadata: {
              reason: idExceptionReason,
              approved_by: idExceptionStaff.id,
              verifier_id: idExceptionStaff.id,
              verifier_name: excName,
            },
            message: 'ID Capture Exception Approved',
            detail: `ID capture exception approved by ${excName}: ${idExceptionReason.slice(0, 200)}`,
          });
        } catch (exErr) {
          console.warn('[members/enroll] id exception audit warning:', exErr?.message || 'unknown');
        }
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
            .then(() => sendMemberAccountConnectedEmail({
              email: trimmedEmail,
              firstName: trimmedFirst,
              venueName,
              venueCity: venue?.city || '',
              venueState: venue?.state || '',
              clubUrl,
              digitalPassUrl: digitalPassUrl || '',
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
                  digitalPassUrl: digitalPassUrl || '',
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
              .then(() => sendMemberWelcomeEmail({
                email: trimmedEmail,
                firstName: trimmedFirst,
                venueName,
                venueCity: venue?.city || '',
                venueState: venue?.state || '',
                inviteUrl: invite.inviteUrl,
                digitalPassUrl: digitalPassUrl || '',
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
                    digitalPassUrl: digitalPassUrl || '',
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

    const safeCreatedMember = memberRowFor(staff, createdMember);
    const effectivePhotoUrl = resolveEffectiveMemberPhoto(linkedProfile?.avatar_url, safeCreatedMember?.photo_url);

    const recordedTender = replayed
      ? (await readCashierTenderDetails(sb, Number(venueId), [transaction])).get(transaction.id)
      : { amount_collected: roundedCollected, change_due: changeDue };
    const tender = replayed && recordedTender && bundleAddon
      ? { ...recordedTender, amount_collected: roundMoney(recordedTender.amount_collected + bundleAddon.price) }
      : recordedTender;
    // The registration's copy knows the seat; a replay reads the saved row.
    const bundleEntry = bundleRegistration?.body?.data?.entry || payload.addon?.entry || null;
    const bundleResponse = bundleAddon ? {
      kind: bundleAddon.kind,
      amount: bundleAddon.price,
      membership_amount: planPrice,
      transaction: payload.addon?.transaction || null,
      ...(bundleAddon.kind === 'seat_time' ? {
        minutes: bundleAddon.minutes,
        balance_minutes: Number.isFinite(Number(payload.addon?.balance)) ? Number(payload.addon.balance) : null,
      } : {
        entry: bundleEntry,
        is_alternate: bundleEntry?.status === 'alternate',
        seat_ticket: bundleEntry?.id
          ? issueTournamentTicket({ venueId: Number(venueId), tournamentId: bundleAddon.tournament_id, entryId: bundleEntry.id }) || null
          : null,
        tournament: payload.addon?.tournament || null,
        seat_assignment: bundleEntry?.table_number != null && bundleEntry?.seat_number != null
          ? { table_number: bundleEntry.table_number, seat_number: bundleEntry.seat_number } : null,
        registration_message: bundleRegistration?.body?.data?.message || null,
        ...(bundleRegistration && bundleRegistration.status >= 400 ? {
          warning: 'Entry And Payment Were Recorded, But Seating Did Not Finish. Ask The Floor To Seat This Player.',
        } : {}),
      }),
    } : null;

    if (!replayed && createdMember?.id) {
      await dispatchPartnerWebhook(sb, {
        venueId: Number(venueId),
        eventType: 'member.enrolled',
        payload: {
          member_id: createdMember.id,
          member_number: createdMember.member_number || null,
          plan_name: payload.plan_name || plan.name || plan.tier || null,
          expires_at: payload.expires_at || createdMember.membership_expires || null,
          amount_due: amountDue,
        },
      });
    }

    return res.status(replayed ? 200 : 201).json({
      success: true,
      replayed,
      data: {
        member: {
          ...safeCreatedMember,
          effective_photo_url: effectivePhotoUrl,
        },
        ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
        transaction,
        plan_name: payload.plan_name || plan.name || plan.tier,
        expires_at: payload.expires_at || createdMember.membership_expires,
        amount_due: amountDue,
        amount_collected: tender?.amount_collected ?? null,
        change_due: tender?.change_due ?? null,
        payment_method: normalizedMethod,
        cashier_name: cashierName,
        venue_name: venueName,
        member_card_theme: memberCardTheme,
        member_card_density: memberCardDensity,
        member_card_default_copies: memberCardDefaultCopies,
        member_card_auto_print_on_enroll: memberCardAutoPrintOnEnroll,
        digital_pass_url: digitalPassUrl,
        account_link: accountLink,
        ...(bundleResponse ? { bundle: bundleResponse } : {}),
        ...(compliancePatchWarning ? { compliance_patch_warning: true } : {}),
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
