/**
 * Pre-Event Missing-Hours Dispute Queue API
 * GET  /api/commander/freerolls/disputes - Venue dispute queue (staff) or personal claims (player Bearer token)
 * POST /api/commander/freerolls/disputes - Submit missing-hours claim (`action: 'submit'`) or supervisor review (`action: 'review'`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { isDateKey } from '../../../src/lib/commander/businessDate';
import { evaluateQualification } from '../../../src/lib/commander/freerollTemplates';
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_DISPUTE_STATUSES = ['pending', 'approved', 'rejected'];
const KIOSK_SUBMIT_ROLES = [...SUPERVISOR_ROLES, 'gm', 'brush', 'desk'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/disputes');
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

async function resolveDisputeCaller(req, res) {
  if (req.headers?.['x-staff-session']) {
    const staffRes = await verifyStaffSession(req);
    if (staffRes.error) {
      sendError(
        res,
        staffRes.error.status || 401,
        staffRes.error.code || 'AUTH_REQUIRED',
        staffRes.error.message || 'Staff Authentication Required'
      );
      return null;
    }
    return { staff: staffRes.staff, user: null };
  }

  const user = await getUser(req, res);
  if (!user) {
    sendError(res, 401, 'AUTH_REQUIRED', 'Authentication Required');
    return null;
  }
  return { staff: null, user };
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

    if (req.method === 'GET') {
      const caller = await resolveDisputeCaller(req, res);
      if (!caller) return;
      return handleListDisputes(req, res, supabase, caller);
    }

    if (req.method === 'POST') {
      const action = req.body?.action;
      if (action === 'review') {
        return handleReviewDispute(req, res, supabase);
      }
      if (action === 'submit') {
        const caller = await resolveDisputeCaller(req, res);
        if (!caller) return;
        return handleSubmitDispute(req, res, supabase, caller);
      }
      return sendError(res, 400, 'INVALID_ACTION', "Supported Actions: 'submit' Or 'review'");
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET and POST allowed');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/disputes] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function handleListDisputes(req, res, supabase, { staff, user }) {
  const { freeroll_id, status, player_id } = req.query || {};

  if (freeroll_id !== undefined && freeroll_id !== '') {
    if (typeof freeroll_id !== 'string' || !UUID_RE.test(freeroll_id)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid freeroll_id UUID Required');
    }
  }
  if (status !== undefined && status !== '') {
    if (!VALID_DISPUTE_STATUSES.includes(String(status))) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'status Must Be pending, approved, Or rejected');
    }
  }

  let query = supabase
    .from('commander_freeroll_hour_disputes')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);

  if (staff) {
    const venueId = parseInt(staff.venue_id, 10);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return sendError(res, 403, 'NO_VENUE', 'Venue Required');
    }
    query = query.eq('venue_id', venueId);
    if (player_id !== undefined && player_id !== '') {
      if (typeof player_id !== 'string' || !UUID_RE.test(player_id)) {
        return sendError(res, 400, 'INVALID_ID', 'Valid player_id UUID Required');
      }
      query = query.eq('player_id', player_id);
    }
  } else {
    query = query.eq('player_id', user.id);
  }

  if (freeroll_id) query = query.eq('freeroll_id', freeroll_id);
  if (status) query = query.eq('status', String(status));

  const { data, error } = await query;
  if (error) throw error;

  return res.status(200).json({
    success: true,
    data: { disputes: data || [] },
  });
}

async function handleSubmitDispute(req, res, supabase, { staff, user }) {
  const {
    freeroll_id,
    player_id: bodyPlayerId,
    player_name: bodyPlayerName,
    session_date,
    table_number,
    claimed_minutes,
    player_notes,
  } = req.body || {};

  if (!freeroll_id || typeof freeroll_id !== 'string' || !UUID_RE.test(freeroll_id)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid freeroll_id UUID Required');
  }

  let targetPlayerId = null;
  if (staff) {
    if (denyUnlessRole(res, staff, KIOSK_SUBMIT_ROLES, 'Submitting Missing-Hours Dispute On Behalf Of Player')) {
      return;
    }
    if (!bodyPlayerId || typeof bodyPlayerId !== 'string' || !UUID_RE.test(bodyPlayerId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid player_id UUID Required When Staff Submits A Claim');
    }
    targetPlayerId = bodyPlayerId;
  } else {
    if (bodyPlayerId && String(bodyPlayerId) !== String(user.id)) {
      return sendError(res, 403, 'FORBIDDEN', 'Players May Only Submit Missing-Hours Claims For Their Own Account');
    }
    targetPlayerId = user.id;
  }

  const cleanDate = session_date ? String(session_date).trim() : '';
  if (!isDateKey(cleanDate)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Valid session_date (YYYY-MM-DD) Required');
  }

  const parsedMinutes = Number(claimed_minutes);
  if (!Number.isInteger(parsedMinutes) || parsedMinutes < 1 || parsedMinutes > 1440) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'claimed_minutes Must Be An Integer Between 1 And 1440');
  }

  let parsedTable = null;
  if (table_number !== undefined && table_number !== null && table_number !== '') {
    const t = Number(table_number);
    if (!Number.isInteger(t) || t < 1 || t > 500) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'table_number Must Be An Integer Between 1 And 500');
    }
    parsedTable = t;
  }

  if (player_notes !== undefined && player_notes !== null && String(player_notes).length > 1000) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'player_notes Must Be 1000 Characters Or Fewer');
  }
  if (bodyPlayerName !== undefined && bodyPlayerName !== null && String(bodyPlayerName).length > 120) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'player_name Must Be 120 Characters Or Fewer');
  }

  const { data: freeroll, error: frErr } = await supabase
    .from('commander_freerolls')
    .select('id, venue_id, name, status')
    .eq('id', freeroll_id)
    .maybeSingle();
  if (frErr) throw frErr;
  if (!freeroll) {
    return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
  }
  if (staff && denyCrossVenue(res, staff, freeroll, 'Freeroll')) return;

  if (['completed', 'cancelled'].includes(freeroll.status)) {
    return sendError(
      res,
      409,
      'FREEROLL_CLOSED',
      'Missing-Hours Claims Cannot Be Submitted For A Completed Or Cancelled Freeroll'
    );
  }

  const verdict = await checkPlayerSelfExclusion(supabase, {
    playerId: targetPlayerId,
    venueId: freeroll.venue_id,
  });
  if (verdict?.unavailable) {
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }
  if (verdict?.excluded) {
    return sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
  }

  let resolvedPlayerName = bodyPlayerName ? String(bodyPlayerName).trim() : '';
  if (!resolvedPlayerName) {
    try {
      const { data: existingQual, error: existingQualErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select('player_name')
        .eq('freeroll_id', freeroll.id)
        .eq('player_id', targetPlayerId)
        .maybeSingle();
      if (existingQualErr) {
        console.warn('[freerolls/disputes] optional player name lookup failed:', existingQualErr?.message || existingQualErr);
      }
      if (existingQual?.player_name) resolvedPlayerName = String(existingQual.player_name).trim();
    } catch {
      /* optional player name lookup */
    }
  }

  const nowIso = new Date().toISOString();
  const insertRow = {
    venue_id: Number(freeroll.venue_id),
    freeroll_id: freeroll.id,
    player_id: targetPlayerId,
    player_name: resolvedPlayerName || null,
    session_date: cleanDate,
    table_number: parsedTable,
    claimed_minutes: parsedMinutes,
    player_notes: player_notes ? String(player_notes).trim() : null,
    status: 'pending',
    created_at: nowIso,
    updated_at: nowIso,
  };

  const { data: created, error: insErr } = await supabase
    .from('commander_freeroll_hour_disputes')
    .insert(insertRow)
    .select('*')
    .maybeSingle();
  if (insErr) throw insErr;

  return res.status(201).json({
    success: true,
    data: { dispute: created || insertRow },
  });
}

async function handleReviewDispute(req, res, supabase) {
  const guard = await guardStaff(req, res);
  if (!guard) return;
  if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Reviewing Freeroll Missing-Hours Disputes')) return;

  const { dispute_id, decision, approved_minutes, reviewer_notes } = req.body || {};
  if (!dispute_id || typeof dispute_id !== 'string' || !UUID_RE.test(dispute_id)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid dispute_id UUID Required');
  }
  if (decision !== 'approved' && decision !== 'rejected') {
    return sendError(res, 400, 'VALIDATION_ERROR', "decision Must Be 'approved' Or 'rejected'");
  }
  if (reviewer_notes !== undefined && reviewer_notes !== null && String(reviewer_notes).length > 1000) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'reviewer_notes Must Be 1000 Characters Or Fewer');
  }

  const { data: dispute, error: dErr } = await supabase
    .from('commander_freeroll_hour_disputes')
    .select('*')
    .eq('id', dispute_id)
    .maybeSingle();
  if (dErr) throw dErr;
  if (!dispute) {
    return sendError(res, 404, 'NOT_FOUND', 'Dispute Not Found');
  }
  if (denyCrossVenue(res, guard, dispute, 'Freeroll Dispute')) return;

  const { data: freeroll, error: frErr } = await supabase
    .from('commander_freerolls')
    .select('*')
    .eq('id', dispute.freeroll_id)
    .maybeSingle();
  if (frErr) throw frErr;
  if (!freeroll) {
    return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
  }
  if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

  let resolvedApprovedMinutes = 0;
  if (decision === 'approved') {
    const rawMins =
      approved_minutes !== undefined && approved_minutes !== null && approved_minutes !== ''
        ? Number(approved_minutes)
        : Number(dispute.claimed_minutes);
    if (!Number.isInteger(rawMins) || rawMins < 0 || rawMins > 1440) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'approved_minutes Must Be An Integer Between 0 And 1440');
    }
    resolvedApprovedMinutes = rawMins;

    const verdict = await checkPlayerSelfExclusion(supabase, {
      playerId: dispute.player_id,
      venueId: freeroll.venue_id,
    });
    if (verdict?.unavailable) {
      return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    }
    if (verdict?.excluded) {
      return sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
    }
  }

  const nowIso = new Date().toISOString();
  const reviewedByUuid =
    guard?.id && UUID_RE.test(String(guard.id))
      ? guard.id
      : guard?.user_id && UUID_RE.test(String(guard.user_id))
        ? guard.user_id
        : null;

  const { data: updatedDisputeRow, error: updErr } = await supabase
    .from('commander_freeroll_hour_disputes')
    .update({
      status: decision,
      approved_minutes: resolvedApprovedMinutes,
      reviewed_by: reviewedByUuid,
      reviewed_at: nowIso,
      reviewer_notes: reviewer_notes ? String(reviewer_notes).trim() : null,
      updated_at: nowIso,
    })
    .eq('id', dispute.id)
    .eq('venue_id', freeroll.venue_id)
    .select('*')
    .maybeSingle();
  if (updErr) throw updErr;

  const updatedDispute = updatedDisputeRow || {
    ...dispute,
    status: decision,
    approved_minutes: resolvedApprovedMinutes,
    reviewed_by: reviewedByUuid,
    reviewed_at: nowIso,
    reviewer_notes: reviewer_notes ? String(reviewer_notes).trim() : null,
    updated_at: nowIso,
  };

  // Recalculate total approved dispute minutes for this player on this freeroll
  const { data: playerDisputes, error: listErr } = await supabase
    .from('commander_freeroll_hour_disputes')
    .select('id, status, approved_minutes, claimed_minutes')
    .eq('freeroll_id', freeroll.id)
    .eq('player_id', dispute.player_id);
  if (listErr) throw listErr;

  const disputeMap = new Map();
  for (const row of playerDisputes || []) {
    if (row?.id) disputeMap.set(String(row.id), row);
  }
  disputeMap.set(String(updatedDispute.id), updatedDispute);

  let totalApprovedMinutes = 0;
  for (const row of disputeMap.values()) {
    if (row.status === 'approved') {
      const mins =
        row.approved_minutes !== null && row.approved_minutes !== undefined
          ? Number(row.approved_minutes)
          : Number(row.claimed_minutes);
      totalApprovedMinutes += Math.max(0, mins || 0);
    }
  }

  const { data: existingQual, error: qReadErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select(QUALIFICATION_COLUMNS)
    .eq('freeroll_id', freeroll.id)
    .eq('player_id', dispute.player_id)
    .maybeSingle();
  if (qReadErr) throw qReadErr;

  const prevHours = Math.max(0, Number(existingQual?.hours_logged) || 0);
  const prevAdjustedMins = Math.max(0, Number(existingQual?.dispute_adjusted_minutes) || 0);
  const baseSessionHours = Math.max(0, prevHours - prevAdjustedMins / 60);
  const nextHoursLogged = Math.round((baseSessionHours + totalApprovedMinutes / 60) * 100) / 100;
  const isManual = Boolean(existingQual?.manually_added);

  const evaluated = evaluateQualification(freeroll, {
    ...(existingQual || {}),
    hours_logged: nextHoursLogged,
    points_earned: Number(existingQual?.points_earned) || 0,
    manually_added: isManual,
    is_qualified: isManual ? existingQual?.is_qualified : false,
    starting_chips: isManual ? existingQual?.starting_chips : undefined,
  });

  const qualPayload = {
    freeroll_id: freeroll.id,
    player_id: dispute.player_id,
    player_name: existingQual?.player_name || dispute.player_name || 'Club Player',
    hours_logged: nextHoursLogged,
    points_earned: Number(existingQual?.points_earned) || 0,
    dispute_adjusted_minutes: totalApprovedMinutes,
    tier_label: evaluated.tierLabel || null,
    starting_chips: evaluated.startingChips || 0,
    bonus_chips:
      existingQual && existingQual.bonus_chips !== undefined && existingQual.bonus_chips !== null
        ? Number(existingQual.bonus_chips) || 0
        : evaluated.bonusChips || 0,
    is_qualified: evaluated.isQualified,
    qualified_at: evaluated.isQualified ? existingQual?.qualified_at || nowIso : null,
    updated_at: nowIso,
  };

  let updatedQualification = null;
  if (existingQual?.id) {
    const { data: qUpd, error: qUpdErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update(qualPayload)
      .eq('id', existingQual.id)
      .eq('freeroll_id', freeroll.id)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();
    if (qUpdErr) throw qUpdErr;
    updatedQualification = qUpd || { ...existingQual, ...qualPayload };
  } else {
    const { data: qIns, error: qInsErr } = await supabase
      .from('commander_freeroll_qualifications')
      .upsert(qualPayload, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false })
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();
    if (qInsErr) throw qInsErr;
    updatedQualification = qIns || qualPayload;
  }

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: decision === 'approved' ? 'freeroll_dispute_approved' : 'freeroll_dispute_rejected',
      targetType: 'commander_freeroll_hour_disputes',
      targetId: dispute.id,
      targetName: qualPayload.player_name,
      message: `${decision === 'approved' ? 'Approved' : 'Rejected'} Missing-Hours Claim (${resolvedApprovedMinutes}m) For ${qualPayload.player_name}`,
      metadata: {
        freeroll_id: freeroll.id,
        dispute_id: dispute.id,
        player_id: dispute.player_id,
        decision,
        claimed_minutes: dispute.claimed_minutes,
        approved_minutes: resolvedApprovedMinutes,
        total_approved_minutes: totalApprovedMinutes,
        hours_logged: nextHoursLogged,
        is_qualified: evaluated.isQualified,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      dispute: updatedDispute,
      qualification: updatedQualification,
      total_approved_minutes: totalApprovedMinutes,
    },
  });
}
