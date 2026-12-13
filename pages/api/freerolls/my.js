/**
 * Player Self-Service & Kiosk Freerolls API
 * GET  /api/commander/freerolls/my - Personal freeroll progress, stack tier, RSVP, Early Bird & attendance
 * POST /api/commander/freerolls/my - Player or Kiosk actions:
 *   - action: 'rsvp'          -> confirm or decline RSVP (fail-closed self-exclusion check)
 *   - action: 'kiosk_check_in'-> self-register & check in + auto Early Bird bonus chips (fail-closed self-exclusion)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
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
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIOSK_FREEROLL_WRITE_ROLES = [...SUPERVISOR_ROLES, 'gm', 'brush', 'desk'];

const ATTENDANCE_ERRORS = {
  not_found: [404, 'NOT_FOUND', 'Qualification Not Found'],
  unavailable: [409, 'ATTENDANCE_UNAVAILABLE', 'Attendance Cannot Be Recorded For This Event'],
  registration_required: [409, 'REGISTRATION_REQUIRED', 'Registration Required Before Check-In'],
  invalid_action: [400, 'INVALID_ACTION', 'Invalid Attendance Action'],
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
    const { data: venueFreerolls, error: vfErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .in('venue_id', venueList)
      .in('status', ['upcoming', 'qualifying', 'closed', 'running'])
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(100);
    if (vfErr) throw vfErr;
    for (const f of venueFreerolls || []) {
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
  const items = Array.from(freerollMap.values()).map((fr) => {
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

    return {
      id: fr.id,
      freeroll_id: fr.id,
      venue_id: fr.venue_id,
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

async function handlePostMyAction(req, res, supabase, { playerId, staff }) {
  if (staff) {
    if (denyUnlessRole(res, staff, KIOSK_FREEROLL_WRITE_ROLES, 'Updating Player Freeroll Check-In Or RSVP')) return;
  }

  const { action, freeroll_id, rsvp_status } = req.body || {};

  if (action !== 'rsvp' && action !== 'kiosk_check_in') {
    return sendError(res, 400, 'INVALID_ACTION', 'Supported Actions: rsvp, kiosk_check_in');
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

  // Fail-closed self-exclusion check before any RSVP or kiosk check-in mutation.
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

  // action === 'kiosk_check_in'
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

  const settings = normalizeFreerollSettings(freeroll.settings);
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
