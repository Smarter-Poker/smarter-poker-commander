/**
 * Player Self-Service & Kiosk Freerolls API
 * GET  /api/commander/freerolls/my - Personal freeroll progress, stack tier, session breakdown, RSVP, Early Bird, defer/voucher options & attendance
 * POST /api/commander/freerolls/my - Player or Kiosk actions:
 *   - action: 'rsvp'          -> confirm or decline RSVP (fail-closed self-exclusion check)
 *   - action: 'rsvp_token'    -> 1-tap HMAC-signed RSVP link confirmation/decline (fail-closed self-exclusion)
 *   - action: 'kiosk_check_in'-> self-register & check in + auto Early Bird bonus chips (fail-closed self-exclusion)
 *   - action: 'defer_seat'    -> atomic seat deferral to another upcoming/qualifying venue freeroll
 *   - action: 'claim_voucher' -> atomic club voucher conversion for double-qualifier/voucher policy
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import {
  normalizeFreerollSettings,
  evaluateQualification,
} from '../../../src/lib/commander/freerollTemplates';
import { sanitizeSafeLogoUrl } from '../../../src/lib/commander/freerollSecurity';
import {
  verifySignedRsvpToken,
  consumeSignedRsvpNonce,
} from '../../../src/lib/commander/freerollDelivery';
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIOSK_FREEROLL_WRITE_ROLES = [...SUPERVISOR_ROLES, 'gm', 'brush', 'desk'];

const ATTENDANCE_ERRORS = {
  not_found: [404, 'NOT_FOUND', 'Qualification Not Found'],
  unavailable: [409, 'ATTENDANCE_UNAVAILABLE', 'Attendance Cannot Be Recorded For This Event'],
  registration_required: [409, 'REGISTRATION_REQUIRED', 'Registration Required Before Check-In'],
  invalid_action: [400, 'INVALID_ACTION', 'Invalid Attendance Action'],
};

const DEFER_VOUCHER_ERRORS = {
  invalid_mode: [400, 'INVALID_ACTION', 'Invalid Conversion Mode'],
  not_found: [404, 'NOT_FOUND', 'Qualification Or Freeroll Not Found'],
  unavailable: [409, 'UNAVAILABLE', 'Freeroll Is Already Running, Completed, Or Cancelled'],
  not_qualified: [409, 'NOT_QUALIFIED', 'Only Qualified Players Can Defer Or Claim A Voucher'],
  already_converted: [409, 'ALREADY_CONVERTED', 'Seat Was Already Deferred Or Converted To A Voucher'],
  already_checked_in: [409, 'ALREADY_CHECKED_IN', 'Cannot Defer Or Convert After Check-In'],
  invalid_target: [400, 'VALIDATION_ERROR', 'Valid Target Freeroll Required For Deferral'],
  target_not_found: [404, 'NOT_FOUND', 'Target Freeroll Not Found Or Closed For Qualification'],
  invalid_amount: [400, 'VALIDATION_ERROR', 'Voucher Value Must Be Positive And Within Limits'],
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/my');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

async function resolveCallerIdentity(req, res, supabase) {
  const staffSessionHeader = req.headers?.['x-staff-session'];
  if (staffSessionHeader) {
    const staffRes = await verifyStaffSession(req);
    if (staffRes.error) {
      sendError(res, staffRes.error.status || 401, staffRes.error.code || 'AUTH_REQUIRED', staffRes.error.message || 'Staff Authentication Required');
      return null;
    }
    const staff = staffRes.staff;
    const rawPlayerId = req.query?.player_id || req.body?.player_id || null;
    const rawMemberId = req.query?.member_id || req.body?.member_id || null;

    if (rawPlayerId) {
      if (typeof rawPlayerId !== 'string' || !UUID_RE.test(rawPlayerId)) {
        sendError(res, 400, 'INVALID_ID', 'Valid player_id UUID Required');
        return null;
      }
      return { playerId: rawPlayerId, staff, isKiosk: true };
    }

    if (rawMemberId) {
      if (typeof rawMemberId !== 'string' || !UUID_RE.test(rawMemberId)) {
        sendError(res, 400, 'INVALID_ID', 'Valid member_id UUID Required');
        return null;
      }
      const { data: member, error: memErr } = await supabase
        .from('commander_members')
        .select('id, user_id, venue_id')
        .eq('id', rawMemberId)
        .eq('venue_id', staff.venue_id)
        .maybeSingle();
      if (memErr) throw memErr;
      if (!member || !member.user_id) {
        sendError(res, 404, 'MEMBER_NOT_LINKED', 'Member Not Found Or Not Linked To A Player Profile');
        return null;
      }
      return { playerId: member.user_id, staff, isKiosk: true };
    }

    sendError(res, 400, 'MISSING_PLAYER', 'player_id Or member_id Required For Kiosk Lookup');
    return null;
  }

  const user = await getUser(req, res);
  if (!user) {
    sendError(res, 401, 'AUTH_REQUIRED', 'Authentication Required');
    return null;
  }
  return { playerId: user.id, staff: null, isKiosk: false };
}

function findNextStackTier(freeroll, settings, qual) {
  const sc = settings.stack_config;
  if (sc?.mode !== 'tiered' || !Array.isArray(sc.tiers) || sc.tiers.length === 0) return null;
  const qType = freeroll.qualification_type || 'cash_hours';
  const metricValue =
    qType === 'tournament_points'
      ? Number(qual?.points_earned) || 0
      : qType === 'high_hand'
        ? Number(qual?.points_earned) || 0
        : Number(qual?.hours_logged) || 0;

  const metricTiers = sc.tiers
    .filter((t) => Number(t.min_value) > 0)
    .sort((a, b) => Number(a.min_value) - Number(b.min_value));

  const next = metricTiers.find((t) => Number(t.min_value) > metricValue);
  if (!next) return null;
  const remaining = Math.round((Number(next.min_value) - metricValue) * 10) / 10;
  const unit = qType === 'tournament_points' ? 'Pts' : qType === 'high_hand' ? 'Hits' : 'Hrs';
  return {
    label: next.label || 'Next Tier',
    min_value: Number(next.min_value),
    chips: Number(next.chips) || 0,
    remaining,
    needed: remaining,
    unit,
  };
}

function isWithinEarlyBirdWindow(freeroll, settings, nowMs = Date.now()) {
  if (!settings.bonus_chips?.early_bird_enabled) return false;
  if (!freeroll?.scheduled_date) return false;
  const startMs = new Date(freeroll.scheduled_date).getTime();
  if (Number.isNaN(startMs)) return false;
  const minutesBefore = Math.max(0, Number(settings.bonus_chips.early_bird_minutes_before) || 15);
  const cutoffMs = startMs - minutesBefore * 60000;
  return nowMs <= cutoffMs;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const supabase = getSupabase();

    // Support 1-tap signed RSVP token POST links (still verifies authenticated caller if present).
    if (req.method === 'POST' && req.body?.action === 'rsvp_token') {
      return handlePostRsvpToken(req, res, supabase);
    }

    const identity = await resolveCallerIdentity(req, res, supabase);
    if (!identity) return;

    if (req.method === 'GET') {
      return handleGetMyFreerolls(req, res, supabase, identity);
    }
    if (req.method === 'POST') {
      return handlePostMyAction(req, res, supabase, identity);
    }

    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET and POST allowed');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/my] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function handleGetMyFreerolls(req, res, supabase, { playerId, staff }) {
  const venueIds = new Set();

  if (staff?.venue_id) {
    venueIds.add(parseInt(staff.venue_id, 10));
  } else {
    const requestedVenue = req.query?.venue_id ? parseInt(String(req.query.venue_id), 10) : null;
    if (requestedVenue && Number.isInteger(requestedVenue) && requestedVenue > 0) {
      venueIds.add(requestedVenue);
    } else {
      const [memRes, statsRes] = await Promise.all([
        supabase
          .from('commander_members')
          .select('venue_id')
          .eq('user_id', playerId)
          .limit(50),
        supabase
          .from('commander_player_stats')
          .select('venue_id')
          .eq('player_id', playerId)
          .limit(50),
      ]);
      if (memRes.error) throw memRes.error;
      if (statsRes.error) throw statsRes.error;
      for (const m of memRes.data || []) {
        if (m.venue_id) venueIds.add(parseInt(m.venue_id, 10));
      }
      for (const s of statsRes.data || []) {
        if (s.venue_id) venueIds.add(parseInt(s.venue_id, 10));
      }
    }
  }

  // Always load player's own qualifications so any active freeroll they are tracked in appears.
  const { data: myQuals, error: qualsErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select(`${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`)
    .eq('player_id', playerId)
    .limit(200);
  if (qualsErr) throw qualsErr;

  const qualByFreerollId = new Map();
  const trackedFreerollIds = [];
  for (const q of myQuals || []) {
    const att = Array.isArray(q.attendance) ? q.attendance[0] : q.attendance;
    qualByFreerollId.set(q.freeroll_id, { ...q, attendance: att || null });
    trackedFreerollIds.push(q.freeroll_id);
  }

  const freerollMap = new Map();
  const venueList = Array.from(venueIds).filter((id) => Number.isInteger(id) && id > 0);

  if (venueList.length > 0) {
    let vfQuery = supabase
      .from('commander_freerolls')
      .select('*')
      .in('venue_id', venueList)
      .in('status', ['upcoming', 'qualifying', 'closed', 'running']);
    if (!staff) {
      vfQuery = vfQuery.eq('is_public', true);
    }
    const { data: venueFreerolls, error: vfErr } = await vfQuery
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(100);
    if (vfErr) throw vfErr;
    for (const f of venueFreerolls || []) {
      if (!staff && (f.is_public === false || f.settings?.is_public === false) && !qualByFreerollId.has(f.id)) {
        continue;
      }
      freerollMap.set(f.id, f);
    }
  }

  if (!staff && trackedFreerollIds.length > 0) {
    const missingIds = trackedFreerollIds.filter((id) => !freerollMap.has(id));
    if (missingIds.length > 0) {
      const { data: extraFreerolls, error: efErr } = await supabase
        .from('commander_freerolls')
        .select('*')
        .in('id', missingIds)
        .in('status', ['upcoming', 'qualifying', 'closed', 'running'])
        .limit(100);
      if (efErr) throw efErr;
      for (const f of extraFreerolls || []) {
        freerollMap.set(f.id, f);
      }
    }
  }

  const nowMs = Date.now();
  const allFreerolls = Array.from(freerollMap.values());
  const freerollVenueIds = Array.from(
    new Set(
      allFreerolls
        .map((fr) => Number(fr?.venue_id))
        .filter((vid) => Number.isInteger(vid) && vid > 0)
    )
  );
  const venueNameById = new Map();
  if (freerollVenueIds.length > 0) {
    try {
      const { data: venueRows, error: venueRowsErr } = await supabase
        .from('poker_venues')
        .select('id, name')
        .in('id', freerollVenueIds.slice(0, 200))
        .limit(200);
      if (venueRowsErr) {
        console.warn('[freerolls/my] poker_venues lookup warning:', venueRowsErr.message || venueRowsErr);
      }
      for (const vr of Array.isArray(venueRows) ? venueRows : []) {
        if (vr?.id != null && vr.name) {
          venueNameById.set(Number(vr.id), String(vr.name));
        }
      }
    } catch {
      /* graceful fallback when poker_venues is unmocked in isolated tests */
    }
  }

  const items = allFreerolls.map((fr) => {
    const settings = normalizeFreerollSettings(fr.settings);
    const qual = qualByFreerollId.get(fr.id) || null;
    const evaluated = evaluateQualification(fr, qual || {});
    const threshold = Math.max(0, Number(fr.qualification_threshold) || 0);
    const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);
    const hoursLogged = Number(qual?.hours_logged) || 0;
    const pointsEarned = Number(qual?.points_earned) || 0;
    const hoursNeeded = Math.max(0, Math.round((threshold - hoursLogged) * 10) / 10);
    const pointsNeeded = Math.max(0, Math.round(pointsThreshold - pointsEarned));
    const earlyBirdAwarded = Boolean(qual?.early_bird_awarded);
    const earlyBirdEligible = !earlyBirdAwarded && isWithinEarlyBirdWindow(fr, settings, nowMs);

    const sponsor = settings.sponsor?.enabled && settings.sponsor?.name
      ? {
          enabled: true,
          name: settings.sponsor.name,
          logo_url: sanitizeSafeLogoUrl(settings.sponsor.logo_url),
          tagline: settings.sponsor.tagline || '',
        }
      : null;

    const deferTargets = allFreerolls
      .filter(
        (other) =>
          other.id !== fr.id &&
          Number(other.venue_id) === Number(fr.venue_id) &&
          (other.status === 'upcoming' || other.status === 'qualifying')
      )
      .map((other) => ({
        id: other.id,
        name: other.name,
        scheduled_date: other.scheduled_date || null,
        status: other.status,
        prize_pool: Number(other.prize_pool) || 0,
      }));

    return {
      id: fr.id,
      freeroll_id: fr.id,
      venue_id: fr.venue_id,
      venue_name: fr.venue_name || fr.poker_venues?.name || venueNameById.get(Number(fr.venue_id)) || null,
      name: fr.name,
      description: fr.description,
      status: fr.status,
      qualification_type: fr.qualification_type,
      qualification_threshold: threshold,
      points_threshold: pointsThreshold,
      qualification_period: fr.qualification_period,
      qualification_start: fr.qualification_start,
      qualification_end: fr.qualification_end,
      scheduled_date: fr.scheduled_date,
      prize_pool: fr.prize_pool,
      progressive_pool_accrued: Math.max(0, Number(fr.progressive_pool_accrued) || 0),
      prize_description: fr.prize_description,
      is_qualified: Boolean(qual?.is_qualified),
      is_alternate: Boolean(qual?.is_alternate),
      seat_priority: qual?.seat_priority || null,
      progress_percent: qual ? evaluated.progressPercent : 0,
      hours_logged: hoursLogged,
      points_earned: pointsEarned,
      hours_needed: hoursNeeded,
      points_needed: pointsNeeded,
      tier_label: qual?.tier_label || (qual ? evaluated.tierLabel : null),
      starting_chips: Number(qual?.starting_chips) || evaluated.startingChips || 0,
      bonus_chips: Number(qual?.bonus_chips) || 0,
      next_stack_tier: findNextStackTier(fr, settings, qual),
      rsvp_status: qual?.rsvp_status || 'pending',
      rsvp_at: qual?.rsvp_at || null,
      early_bird_enabled: Boolean(settings.bonus_chips?.early_bird_enabled),
      early_bird_eligible: earlyBirdEligible,
      early_bird_awarded: earlyBirdAwarded,
      early_bird_chips: Number(settings.bonus_chips?.early_bird_chips) || 0,
      dealer_addon_paid: Boolean(qual?.dealer_addon_paid),
      seat_draw_table: qual?.seat_draw_table || null,
      seat_draw_seat: qual?.seat_draw_seat || null,
      raffle_tickets: Number(qual?.raffle_tickets) || 0,
      session_breakdown: Array.isArray(qual?.session_breakdown) ? qual.session_breakdown : [],
      deferred_to_freeroll_id: qual?.deferred_to_freeroll_id || null,
      voucher_claimed_amount: Number(qual?.voucher_claimed_amount) || 0,
      double_qualifier_policy: settings.double_qualifier_policy || 'bonus_chips',
      defer_allowed:
        settings.double_qualifier_policy === 'defer_next' ||
        settings.registration_rules?.no_show_policy === 'defer_allowed',
      double_qualifier_voucher_value: Number(settings.double_qualifier_voucher_value) || 0,
      double_qual_count: Math.max(1, Number(qual?.double_qual_count) || 1),
      defer_targets: deferTargets,
      sponsor,
      settings: {
        points_threshold: settings.points_threshold,
        stack_config: settings.stack_config,
        bonus_chips: settings.bonus_chips,
        sponsor: sponsor || { enabled: false, name: '', logo_url: '', tagline: '' },
      },
      attendance: {
        registered_at: qual?.attendance?.registered_at || null,
        checked_in_at: qual?.attendance?.checked_in_at || null,
      },
      qualification_id: qual?.id || null,
    };
  });

  return res.status(200).json({
    success: true,
    data: { freerolls: items },
  });
}

async function handlePostRsvpToken(req, res, supabase) {
  const rawToken = req.body?.rsvp_token;
  const verified = verifySignedRsvpToken(rawToken);
  if (!verified) {
    return sendError(res, 401, 'INVALID_TOKEN', 'Invalid Or Expired RSVP Link Token');
  }

  // If the caller is logged in, ensure the signed token matches the authenticated player (or venue staff).
  if (req.headers?.['x-staff-session']) {
    const staffRes = await verifyStaffSession(req);
    if (staffRes?.staff) {
      if (denyUnlessRole(res, staffRes.staff, KIOSK_FREEROLL_WRITE_ROLES, 'Updating Player Freeroll RSVP')) return;
      if (Number(staffRes.staff.venue_id) !== Number(verified.venueId)) {
        return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Does Not Belong To This Venue');
      }
    }
  } else {
    const user = await getUser(req, res);
    if (user && String(user.id) !== String(verified.playerId)) {
      return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Does Not Match Authenticated Player');
    }
  }

  const { data: freeroll, error: frErr } = await supabase
    .from('commander_freerolls')
    .select('id, venue_id, status')
    .eq('id', verified.freerollId)
    .maybeSingle();
  if (frErr) throw frErr;
  if (!freeroll) {
    return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
  }
  if (verified.venueId && Number(freeroll.venue_id) !== Number(verified.venueId)) {
    return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Venue Mismatch');
  }
  if (freeroll.status === 'completed' || freeroll.status === 'cancelled') {
    return sendError(res, 409, 'FREEROLL_CLOSED', 'RSVP Is Closed For Completed Or Cancelled Freerolls');
  }

  // Fail-closed self-exclusion check before updating RSVP status.
  const verdict = await checkPlayerSelfExclusion(supabase, {
    playerId: verified.playerId,
    venueId: freeroll.venue_id,
  });
  if (verdict?.unavailable) {
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }
  if (verdict?.excluded) {
    return sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
  }

  // Enforce single-use replay protection on the signed RSVP token nonce (fail-closed on DB error).
  const nonceRes = await consumeSignedRsvpNonce(supabase, verified);
  if (!nonceRes?.ok) {
    if (nonceRes?.code === 'TOKEN_ALREADY_USED') {
      return sendError(res, 409, 'TOKEN_ALREADY_USED', nonceRes.message || 'This One-Tap RSVP Link Was Already Used');
    }
    return sendError(
      res,
      503,
      nonceRes?.code || 'NONCE_CHECK_UNAVAILABLE',
      nonceRes?.message || 'RSVP Token Verification Temporarily Unavailable'
    );
  }

  // Bind targetStatus strictly to the signed token's action (never allow req.body.rsvp_status to flip it).
  const targetStatus = verified.status === 'declined' ? 'declined' : 'confirmed';
  const nowIso = new Date().toISOString();

  const { data: updated, error: updErr } = await supabase
    .from('commander_freeroll_qualifications')
    .update({
      rsvp_status: targetStatus,
      rsvp_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', verified.qualificationId)
    .eq('freeroll_id', freeroll.id)
    .eq('player_id', verified.playerId)
    .select(QUALIFICATION_COLUMNS)
    .maybeSingle();
  if (updErr) throw updErr;
  if (!updated) {
    return sendError(res, 404, 'NOT_FOUND', 'Qualification Record Not Found');
  }

  return res.status(200).json({
    success: true,
    data: { qualification: updated, rsvp_status: targetStatus },
  });
}

async function handlePostMyAction(req, res, supabase, { playerId, staff }) {
  if (staff) {
    if (denyUnlessRole(res, staff, KIOSK_FREEROLL_WRITE_ROLES, 'Updating Player Freeroll Check-In Or RSVP')) return;
  }

  const { action, freeroll_id, rsvp_status, target_freeroll_id } = req.body || {};

  const supportedActions = ['rsvp', 'kiosk_check_in', 'defer_seat', 'claim_voucher'];
  if (!supportedActions.includes(action)) {
    return sendError(res, 400, 'INVALID_ACTION', 'Supported Actions: rsvp, rsvp_token, kiosk_check_in, defer_seat, claim_voucher');
  }
  if (!freeroll_id || typeof freeroll_id !== 'string' || !UUID_RE.test(freeroll_id)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid freeroll_id UUID Required');
  }

  const { data: freeroll, error: frErr } = await supabase
    .from('commander_freerolls')
    .select('*')
    .eq('id', freeroll_id)
    .maybeSingle();
  if (frErr) throw frErr;
  if (!freeroll) {
    return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
  }
  if (staff && denyCrossVenue(res, staff, freeroll, 'Freeroll')) return;

  // Fail-closed self-exclusion check before any RSVP, check-in, deferral, or voucher mutation.
  const verdict = await checkPlayerSelfExclusion(supabase, {
    playerId,
    venueId: freeroll.venue_id,
  });
  if (verdict?.unavailable) {
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }
  if (verdict?.excluded) {
    return sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
  }

  const { data: qual, error: qErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select(QUALIFICATION_COLUMNS)
    .eq('freeroll_id', freeroll.id)
    .eq('player_id', playerId)
    .maybeSingle();
  if (qErr) throw qErr;
  if (!qual) {
    return sendError(res, 404, 'NOT_FOUND', 'Qualification Record Not Found For This Freeroll');
  }

  const nowIso = new Date().toISOString();
  const settings = normalizeFreerollSettings(freeroll.settings);

  if (action === 'rsvp') {
    if (rsvp_status !== 'confirmed' && rsvp_status !== 'declined') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'rsvp_status Must Be confirmed Or declined');
    }
    const { data: updated, error: updErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        rsvp_status,
        rsvp_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', qual.id)
      .eq('freeroll_id', freeroll.id)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();
    if (updErr) throw updErr;

    return res.status(200).json({
      success: true,
      data: { qualification: updated },
    });
  }

  if (action === 'defer_seat') {
    if (!target_freeroll_id || typeof target_freeroll_id !== 'string' || !UUID_RE.test(target_freeroll_id)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid target_freeroll_id UUID Required');
    }
    if (target_freeroll_id === freeroll.id) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Target Freeroll Must Be Different From Current Freeroll');
    }

    const { data: targetFr, error: targetErr } = await supabase
      .from('commander_freerolls')
      .select('id, venue_id, status')
      .eq('id', target_freeroll_id)
      .maybeSingle();
    if (targetErr) throw targetErr;
    if (!targetFr) {
      return sendError(res, 404, 'NOT_FOUND', 'Target Freeroll Not Found');
    }
    const targetInSameVenue = Number(targetFr.venue_id) === Number(freeroll.venue_id);
    if (!targetInSameVenue) {
      return sendError(res, 403, 'FORBIDDEN', 'Target Freeroll Must Belong To The Same Venue');
    }

    const deferPolicyEnabled =
      settings.double_qualifier_policy === 'defer_next' ||
      settings.registration_rules?.no_show_policy === 'defer_allowed';
    if (!deferPolicyEnabled) {
      return sendError(res, 403, 'DEFERRAL_NOT_ALLOWED', 'Seat Deferral Is Not Enabled For This Freeroll');
    }

    const { data: rpcStatus, error: rpcErr } = await supabase.rpc('commander_freeroll_defer_or_voucher', {
      p_venue_id: freeroll.venue_id,
      p_freeroll_id: freeroll.id,
      p_qualification_id: qual.id,
      p_mode: 'defer',
      p_target_freeroll_id: target_freeroll_id,
      p_voucher_amount: 0,
    });
    if (rpcErr) throw rpcErr;
    if (rpcStatus !== 'ok') {
      const [status, code, message] = DEFER_VOUCHER_ERRORS[rpcStatus] || [400, 'INVALID_ACTION', 'Seat Deferral Failed'];
      return sendError(res, status, code, message);
    }

    return res.status(200).json({
      success: true,
      data: {
        status: 'ok',
        qualification_id: qual.id,
        deferred_to_freeroll_id: target_freeroll_id,
      },
    });
  }

  if (action === 'claim_voucher') {
    const voucherValue = Number(settings.double_qualifier_voucher_value) || 0;
    if (settings.double_qualifier_policy !== 'club_voucher' || voucherValue <= 0) {
      return sendError(
        res,
        400,
        'VOUCHER_NOT_ENABLED',
        'Club Voucher Conversion Is Not Enabled For This Freeroll'
      );
    }
    // The voucher policy covers EXTRA qualifications only; a single-seat qualifier cannot cash out their seat.
    if ((Number(qual.double_qual_count) || 1) < 2) {
      return sendError(
        res,
        403,
        'VOUCHER_NOT_ELIGIBLE',
        'Club Vouchers Are Only For Players Who Qualified More Than Once'
      );
    }

    const { data: rpcStatus, error: rpcErr } = await supabase.rpc('commander_freeroll_defer_or_voucher', {
      p_venue_id: freeroll.venue_id,
      p_freeroll_id: freeroll.id,
      p_qualification_id: qual.id,
      p_mode: 'voucher',
      p_target_freeroll_id: null,
      p_voucher_amount: voucherValue,
    });
    if (rpcErr) throw rpcErr;
    if (rpcStatus !== 'ok') {
      const [status, code, message] = DEFER_VOUCHER_ERRORS[rpcStatus] || [400, 'INVALID_ACTION', 'Voucher Claim Failed'];
      return sendError(res, status, code, message);
    }

    return res.status(200).json({
      success: true,
      data: {
        status: 'ok',
        qualification_id: qual.id,
        voucher_claimed_amount: voucherValue,
      },
    });
  }

  // action === 'kiosk_check_in' — require verified physical venue presence
  // (active venue staff session OR valid paired kiosk/floor x-device-credential at freeroll.venue_id).
  let hasVerifiedVenuePresence = Boolean(staff);
  if (!hasVerifiedVenuePresence) {
    let floorCaller = null;
    try {
      floorCaller = await resolveFloorCaller(req, supabase);
    } catch {
      floorCaller = null;
    }
    if (
      floorCaller
      && (floorCaller.kind === 'device' || floorCaller.kind === 'staff')
      && floorCaller.venue_id !== undefined
      && floorCaller.venue_id !== null
      && String(floorCaller.venue_id) === String(freeroll.venue_id)
    ) {
      hasVerifiedVenuePresence = true;
    }
  }
  if (!hasVerifiedVenuePresence) {
    return sendError(
      res,
      403,
      'KIOSK_PRESENCE_REQUIRED',
      'Physical Venue Kiosk Or Staff Presence Is Required To Check In For A Freeroll'
    );
  }

  if (!qual.is_qualified) {
    return sendError(res, 409, 'NOT_QUALIFIED', 'Player Has Not Qualified For This Freeroll Yet');
  }

  const { data: regRes, error: regErr } = await supabase.rpc('commander_freeroll_mark_attendance', {
    p_venue_id: freeroll.venue_id,
    p_freeroll_id: freeroll.id,
    p_qualification_id: qual.id,
    p_action: 'register',
  });
  if (regErr) throw regErr;
  if (regRes !== 'ok') {
    const [status, code, message] = ATTENDANCE_ERRORS[regRes] || ATTENDANCE_ERRORS.invalid_action;
    return sendError(res, status, code, message);
  }

  const { data: ciRes, error: ciErr } = await supabase.rpc('commander_freeroll_mark_attendance', {
    p_venue_id: freeroll.venue_id,
    p_freeroll_id: freeroll.id,
    p_qualification_id: qual.id,
    p_action: 'check_in',
  });
  if (ciErr) throw ciErr;
  if (ciRes !== 'ok') {
    const [status, code, message] = ATTENDANCE_ERRORS[ciRes] || ATTENDANCE_ERRORS.invalid_action;
    return sendError(res, status, code, message);
  }

  const earlyBirdChips = Math.max(0, Number(settings.bonus_chips?.early_bird_chips) || 0);
  let awardedEarlyBird = false;

  if (!qual.early_bird_awarded && earlyBirdChips > 0 && isWithinEarlyBirdWindow(freeroll, settings)) {
    const { data: ebStatus, error: ebErr } = await supabase.rpc('commander_freeroll_award_bonus', {
      p_venue_id: freeroll.venue_id,
      p_freeroll_id: freeroll.id,
      p_qualification_id: qual.id,
      p_kind: 'early_bird',
      p_chips: earlyBirdChips,
      p_amount: 0,
    });
    if (ebErr) throw ebErr;
    if (ebStatus === 'ok') awardedEarlyBird = true;
  }

  let finalBonusChips = Number(qual.bonus_chips) || 0;
  if (awardedEarlyBird) {
    const { data: freshQual, error: freshErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('bonus_chips')
      .eq('id', qual.id)
      .eq('freeroll_id', freeroll.id)
      .maybeSingle();
    if (freshErr) throw freshErr;
    if (freshQual && Number.isFinite(Number(freshQual.bonus_chips))) {
      finalBonusChips = Number(freshQual.bonus_chips);
    } else {
      finalBonusChips += earlyBirdChips;
    }
  }

  return res.status(200).json({
    success: true,
    data: {
      qualification_id: qual.id,
      checked_in: true,
      checked_in_at: nowIso,
      starting_chips: Number(qual.starting_chips) || 0,
      bonus_chips: finalBonusChips,
      seat_draw_table: qual.seat_draw_table || null,
      seat_draw_seat: qual.seat_draw_seat || null,
      early_bird_awarded: awardedEarlyBird || Boolean(qual.early_bird_awarded),
      early_bird_chips: awardedEarlyBird ? earlyBirdChips : 0,
    },
  });
}
