/**
 * Freeroll Qualifications API
 * GET    /api/commander/freerolls/[id]/qualifications - List qualifications
 * POST   /api/commander/freerolls/[id]/qualifications - Add / update a player (hours, points, tiers, chips, overrides)
 * PATCH  /api/commander/freerolls/[id]/qualifications - Register / Check In / Kiosk Check-In / RSVP / Dealer Add-On / Early Bird / Bulk Ops
 * DELETE /api/commander/freerolls/[id]/qualifications - Remove a player (pass ?player_id= or ?qualification_id=)
 */
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import {
  evaluateQualification,
  normalizeFreerollSettings,
} from '../../../../src/lib/commander/freerollTemplates';
import { generateSeatDrawAssignments } from '../../../../src/lib/commander/freerollOperations';
import * as freerollDelivery from '../../../../src/lib/commander/freerollDelivery';
import { enqueueFreerollCloudPrntSlip } from '../../../../src/lib/commander/freerollCloudPrnt';
import { isMissingTableError } from '../../../../src/lib/commander/dedicatedLedgerAdapter';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession, verifyPin, getUser } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import {
  checkPlayerSelfExclusion,
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { logAction } from '../../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { openPinGate, sendPinRefusal } from '../../../../src/lib/commander/pinGuessBudget';

const FREEROLL_QUAL_WRITE_ROLES = [...SUPERVISOR_ROLES, 'gm'];
const MANAGER_OVERRIDE_ROLES = ['owner', 'manager', 'gm', 'admin'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_RSVP_STATUSES = ['pending', 'confirmed', 'declined', 'no_show'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/qualifications');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ATTENDANCE_ERRORS = {
  not_found: [404, 'NOT_FOUND', 'Qualification Not Found'],
  unavailable: [409, 'ATTENDANCE_UNAVAILABLE', 'Attendance Cannot Be Recorded For This Player'],
  registration_required: [409, 'REGISTRATION_REQUIRED', 'Register The Player Before Check-In'],
  invalid_action: [400, 'INVALID_ACTION', 'Invalid Attendance Action'],
};

function sendError(res, status, code, message, extra = null) {
  return res.status(status).json({
    success: false,
    ...(extra && typeof extra === 'object' ? extra : {}),
    error: { code, message },
  });
}

// Highest stack the room's own rules can hand out. A typed starting or bagged
// stack above this (plus the PIN threshold) is a manual chip override.
function maxRuleStack(settings) {
  const sc = settings?.stack_config || {};
  const tierMax = Array.isArray(sc.tiers) ? Math.max(0, ...sc.tiers.map((t) => Number(t?.chips) || 0)) : 0;
  return Math.max(Number(sc.base_chips) || 15000, Number(sc.max_chips_cap) || 0, tierMax);
}

/**
 * Whether this write requires verified Manager PIN authorization.
 * Manual additions, explicit qualification overrides, override reasons, and
 * chip overrides above threshold ALWAYS require a verified manager PIN/role
 * regardless of whether `security_controls.require_manager_pin_for_overrides`
 * was toggled off in freeroll settings (H-33).
 */
function needsManagerPin(
  settings,
  {
    manuallyAdded = false,
    qualificationOverridden = false,
    hasOverrideReason = false,
    bonusChips,
    startingChips,
    baggedChips,
  }
) {
  const pinControls = settings?.security_controls || {};
  const threshold = Math.max(0, Number(pinControls.pin_chip_threshold) || 5000);
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const bonus = num(bonusChips);
  const stackCeiling = maxRuleStack(settings) + threshold;
  const starting = num(startingChips);
  const bagged = num(baggedChips);
  return (
    Boolean(manuallyAdded) ||
    Boolean(qualificationOverridden) ||
    Boolean(hasOverrideReason) ||
    (bonus !== null && bonus > threshold) ||
    (starting !== null && starting > stackCeiling) ||
    (bagged !== null && bagged > stackCeiling)
  );
}

// Returns { verified, staffId, staffName } or { refused: true } once the
// response has been sent (guess budget locked out or unavailable). Manager
// PIN tries draw on the same guess budget as every other staff PIN route
// (src/lib/commander/pinGuessBudget.js); the client can never assert it.
async function resolveManagerPinOverride(req, res, venueId, guard) {
  const callerRole = String(guard?.role || '').toLowerCase();
  if (MANAGER_OVERRIDE_ROLES.includes(callerRole)) {
    return {
      verified: true,
      staffId: guard?.id || null,
      staffName: guard?.display_name || guard?.role || 'Manager',
    };
  }

  const rawPin = req.body?.manager_pin;
  if (rawPin === undefined || rawPin === null || String(rawPin).trim() === '') {
    return { verified: false, staffId: null, staffName: null };
  }
  const cleanPin = String(rawPin).trim();
  const pinGate = await openPinGate(getSupabase(), { staff: guard, venueId, tag: 'freerolls/manager-override' });
  if (pinGate.refusal) {
    sendPinRefusal(res, pinGate.refusal);
    return { refused: true };
  }
  const pinStaff = /^\d{4,12}$/.test(cleanPin) ? await verifyPin(venueId, cleanPin) : null;
  if (pinStaff && MANAGER_OVERRIDE_ROLES.includes(String(pinStaff.role || '').toLowerCase())) {
    return {
      verified: true,
      staffId: pinStaff.id || null,
      staffName: pinStaff.display_name || pinStaff.role || 'Manager',
    };
  }
  const down = await pinGate.fail();
  if (down) {
    sendPinRefusal(res, down);
    return { refused: true };
  }
  return { verified: false, staffId: null, staffName: null };
}

async function safeAudit(actionName, params) {
  try {
    await logAction({ action: actionName, category: 'promotion' }, params);
  } catch {
    /* audit is best effort */
  }
}

async function recordMandatoryOverrideAudit(supabase, actionName, params) {
  const row = {
    venue_id: params.venueId ?? null,
    staff_id: params.staffId ?? null,
    actor_type: 'staff',
    actor_name: params.actorName || null,
    action: actionName,
    action_category: 'promotion',
    target_type: params.targetType || 'commander_freeroll_qualifications',
    target_id: params.targetId ? String(params.targetId) : null,
    target_name: params.targetName ? String(params.targetName) : null,
    metadata: params.metadata && typeof params.metadata === 'object' ? params.metadata : {},
    created_at: new Date().toISOString(),
  };
  let dbInserted = false;
  if (supabase && typeof supabase.from === 'function') {
    try {
      const insQuery = supabase.from('commander_audit_logs');
      if (insQuery && typeof insQuery.insert === 'function') {
        const { error: auditErr } = await insQuery.insert(row);
        if (!auditErr) {
          dbInserted = true;
        } else if (!isMissingTableError(auditErr)) {
          console.warn('[freerolls/qualifications] commander_audit_logs insert warning:', auditErr.message || auditErr);
        }
      }
    } catch (err) {
      if (!isMissingTableError(err)) {
        console.warn('[freerolls/qualifications] commander_audit_logs insert error:', err?.message || err);
      }
    }
  }
  await safeAudit(actionName, params);
  return dbInserted;
}

async function enforcePlayerNotExcluded(res, playerId, venueId) {
  if (!playerId) return false;
  const verdict = await checkPlayerSelfExclusion(getSupabase(), { playerId, venueId });
  if (verdict?.unavailable) {
    sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    return true;
  }
  if (verdict?.excluded) {
    sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
    return true;
  }
  return false;
}

function extractVerifiedTokenJti(rawToken, verifiedRsvp) {
  if (verifiedRsvp?.jti) return String(verifiedRsvp.jti);
  if (!rawToken || typeof rawToken !== 'string') return null;
  const body = rawToken.split('.')[0];
  if (!body) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const rawJti = parsed?.jti || parsed?.j;
    return rawJti ? String(rawJti) : null;
  } catch {
    return null;
  }
}

async function consumeSingleUseRsvpNonce(supabase, rawToken, verifiedRsvp, freerollRow, targetStatus, nowIso) {
  if (typeof freerollDelivery.consumeSignedRsvpNonce === 'function') {
    const res = await freerollDelivery.consumeSignedRsvpNonce(supabase, {
      ...verifiedRsvp,
      jti: extractVerifiedTokenJti(rawToken, verifiedRsvp),
      freerollId: freerollRow.id,
      venueId: freerollRow.venue_id,
      status: targetStatus,
      actionStatus: targetStatus,
    });
    if (
      res === false ||
      res?.alreadyConsumed === true ||
      res?.already_used === true ||
      res?.status === 'already_used' ||
      res?.code === 'TOKEN_ALREADY_USED' ||
      (res && typeof res === 'object' && res.ok === false && !res.skipped)
    ) {
      return { alreadyUsed: true };
    }
    return { alreadyUsed: false };
  }

  const jti = extractVerifiedTokenJti(rawToken, verifiedRsvp);
  if (!jti) return { alreadyUsed: false };

  const expMs = Number(verifiedRsvp?.exp);
  const expiresIso = Number.isFinite(expMs)
    ? new Date(expMs).toISOString()
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const { error: nonceErr } = await supabase.from('commander_freeroll_rsvp_nonces').insert({
      jti,
      freeroll_id: freerollRow.id,
      venue_id: Number(freerollRow.venue_id),
      player_id: verifiedRsvp.playerId,
      action_status: targetStatus,
      consumed_at: nowIso,
      expires_at: expiresIso,
    });
    if (nonceErr) {
      if (
        String(nonceErr.code || '') === '23505' ||
        /duplicate key|unique constraint|already exists/i.test(nonceErr.message || '')
      ) {
        return { alreadyUsed: true };
      }
      if (isMissingTableError(nonceErr)) {
        return { alreadyUsed: false };
      }
      throw nonceErr;
    }
  } catch (err) {
    if (isMissingTableError(err)) return { alreadyUsed: false };
    throw err;
  }

  return { alreadyUsed: false };
}

async function promoteNextWaitingAlternate(supabase, freerollRow, settings, nowIso) {
  if (settings?.registration_rules?.alternates_allowed === false) return null;

  const { data: candidates, error: altErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select(QUALIFICATION_COLUMNS)
    .eq('freeroll_id', freerollRow.id)
    .eq('is_alternate', true)
    .order('seat_priority', { ascending: true, nullsFirst: false })
    .order('points_earned', { ascending: false })
    .order('hours_logged', { ascending: false })
    .limit(25);

  if (altErr) throw altErr;
  const sorted = [...(candidates || [])]
    .filter((r) => r && r.is_alternate && r.rsvp_status !== 'declined' && r.rsvp_status !== 'no_show')
    .sort((a, b) => {
      const pa = a.seat_priority !== null && a.seat_priority !== undefined ? Number(a.seat_priority) : 999999;
      const pb = b.seat_priority !== null && b.seat_priority !== undefined ? Number(b.seat_priority) : 999999;
      if (pa !== pb) return pa - pb;
      const ptsDiff = (Number(b.points_earned) || 0) - (Number(a.points_earned) || 0);
      if (ptsDiff !== 0) return ptsDiff;
      return (Number(b.hours_logged) || 0) - (Number(a.hours_logged) || 0);
    });

  for (const alt of sorted) {
    if (alt.player_id) {
      const verdict = await checkPlayerSelfExclusion(supabase, {
        playerId: alt.player_id,
        venueId: freerollRow.venue_id,
      });
      if (verdict?.unavailable) return null;
      if (verdict?.excluded) continue;
    }

    const { data: promoted, error: promErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        is_alternate: false,
        is_qualified: true,
        qualified_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', alt.id)
      .eq('freeroll_id', freerollRow.id)
      .eq('is_alternate', true)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();

    if (promErr) throw promErr;
    if (!promoted) continue;

    if (promoted.player_id && typeof freerollDelivery.deliverFreerollNotifications === 'function') {
      try {
        const confirmToken =
          typeof freerollDelivery.createSignedRsvpToken === 'function'
            ? freerollDelivery.createSignedRsvpToken({
                freerollId: freerollRow.id,
                qualificationId: promoted.id,
                playerId: promoted.player_id,
                venueId: freerollRow.venue_id,
                status: 'confirmed',
              })
            : null;
        const actionUrl =
          typeof freerollDelivery.buildRsvpDeepLink === 'function'
            ? freerollDelivery.buildRsvpDeepLink(confirmToken)
            : '/commander/my-promos';

        await freerollDelivery.deliverFreerollNotifications(
          supabase,
          [
            {
              venue_id: freerollRow.venue_id,
              player_id: promoted.player_id,
              notification_type: 'promotion',
              channel: 'in_app',
              title: `Seat Opened: ${freerollRow.name || 'Club Free Roll'}`,
              message: `A Seat Opened Up In ${freerollRow.name || 'The Free Roll'} — You Have Been Promoted From Alternate To Qualified Seat!`,
              status: 'sent',
              sent_at: nowIso,
              metadata: {
                kind: 'freeroll_alternate_promoted',
                requested_type: 'freeroll_alternate_promoted',
                freeroll_id: freerollRow.id,
                qualification_id: promoted.id,
                action_url: actionUrl,
              },
            },
          ],
          { pushTag: 'freeroll-promoted' }
        );
      } catch (notifErr) {
        if (!isMissingTableError(notifErr)) {
          console.warn('[freerolls/qualifications] alternate promotion notification warning:', notifErr?.message || notifErr);
        }
      }
    }

    return promoted;
  }

  return null;
}

async function handleSignedRsvpTokenRequest(req, res, freerollId, rawRsvpToken) {
  if (!freerollId) {
    return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
  }
  if (typeof freerollDelivery.verifySignedRsvpToken !== 'function') {
    return sendError(res, 401, 'INVALID_TOKEN', 'Invalid Or Expired RSVP Link Token');
  }

  const verifiedRsvp = freerollDelivery.verifySignedRsvpToken(String(rawRsvpToken));
  if (!verifiedRsvp) {
    return sendError(res, 401, 'INVALID_TOKEN', 'Invalid Or Expired RSVP Link Token');
  }
  if (String(verifiedRsvp.freerollId) !== String(freerollId)) {
    return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Does Not Match This Freeroll');
  }

  const supabase = getSupabase();
  const { data: freerollRow, error: frErr } = await supabase
    .from('commander_freerolls')
    .select('id, name, venue_id, qualification_type, qualification_threshold, settings, status')
    .eq('id', freerollId)
    .maybeSingle();
  if (frErr) throw frErr;
  if (!freerollRow) {
    return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
  }
  if (verifiedRsvp.venueId && Number(freerollRow.venue_id) !== Number(verifiedRsvp.venueId)) {
    return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Venue Mismatch');
  }
  if (['completed', 'cancelled'].includes(freerollRow.status)) {
    return sendError(res, 409, 'UNAVAILABLE', 'Freeroll Is Already Completed Or Cancelled');
  }

  const requestedStatus = req.body?.rsvp_status || req.query?.rsvp_status;
  const targetStatus =
    requestedStatus === 'confirmed' || requestedStatus === 'declined'
      ? requestedStatus
      : verifiedRsvp.status === 'declined'
        ? 'declined'
        : 'confirmed';

  const { data: existingQual, error: readErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select(QUALIFICATION_COLUMNS)
    .eq('id', verifiedRsvp.qualificationId)
    .eq('freeroll_id', freerollRow.id)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!existingQual) {
    return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
  }
  if (existingQual.player_id && String(existingQual.player_id) !== String(verifiedRsvp.playerId)) {
    return sendError(res, 403, 'FORBIDDEN', 'RSVP Token Player Mismatch');
  }

  // L-07: Never mutate database state, consume single-use nonces, or promote
  // alternates on GET (safe against email/SMS link-scanner prefetching).
  if (req.method === 'GET') {
    if (req.query?.redirect === '1' && typeof res.redirect === 'function') {
      return res.redirect(
        302,
        `/commander/my-promos?rsvp_token=${encodeURIComponent(String(rawRsvpToken))}&rsvp_action=${encodeURIComponent(targetStatus)}&freeroll_id=${encodeURIComponent(freerollRow.id)}`
      );
    }
    return res.status(200).json({
      success: true,
      data: {
        confirmation_required: true,
        method_required: 'POST',
        freeroll_id: freerollRow.id,
        qualification_id: existingQual.id,
        current_rsvp_status: existingQual.rsvp_status || 'pending',
        proposed_rsvp_status: targetStatus,
      },
    });
  }

  if (await enforcePlayerNotExcluded(res, verifiedRsvp.playerId, freerollRow.venue_id)) return;

  const nowIso = new Date().toISOString();

  const nonceVerdict = await consumeSingleUseRsvpNonce(
    supabase,
    String(rawRsvpToken),
    verifiedRsvp,
    freerollRow,
    targetStatus,
    nowIso
  );
  if (nonceVerdict.alreadyUsed) {
    return sendError(res, 409, 'TOKEN_ALREADY_USED', 'This Single-Use RSVP Link Was Already Used');
  }

  const wasActiveQualified = Boolean(
    existingQual.is_qualified && !existingQual.is_alternate && existingQual.rsvp_status !== 'declined'
  );

  const { data: updated, error: updErr } = await supabase
    .from('commander_freeroll_qualifications')
    .update({
      rsvp_status: targetStatus,
      rsvp_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', existingQual.id)
    .eq('freeroll_id', freerollRow.id)
    .select(QUALIFICATION_COLUMNS)
    .maybeSingle();
  if (updErr) throw updErr;

  let promotedAlternate = null;
  if (targetStatus === 'declined' && wasActiveQualified) {
    const settings = normalizeFreerollSettings(freerollRow.settings);
    promotedAlternate = await promoteNextWaitingAlternate(supabase, freerollRow, settings, nowIso);
  }

  return res.status(200).json({
    success: true,
    data: {
      qualification: updated || { ...existingQual, rsvp_status: targetStatus, rsvp_at: nowIso },
      rsvp_status: targetStatus,
      promoted_alternate: promotedAlternate,
    },
  });
}

async function runPodiumCheckInAutomation(req, supabase, freerollId, freerollRow, settings, qualLookup, guard) {
  let seatAssignment = null;
  let printJobId = null;

  const shouldAutoSeat =
    (req.body?.auto_seat === true ||
      (req.body?.auto_seat !== false && settings.podium?.auto_seat_on_checkin !== false)) &&
    Boolean(settings.linked_tournament_id);

  if (shouldAutoSeat) {
    const baseChips = Math.max(0, Number(settings.stack_config?.base_chips) || 15000);
    const maxSeatsPerTable = Number(settings.podium?.max_seats_per_table) || 9;
    try {
      const { data: seatRes, error: seatErr } = await supabase.rpc('commander_freeroll_podium_autoseat', {
        p_venue_id: freerollRow.venue_id,
        p_freeroll_id: freerollId,
        p_qualification_id: qualLookup?.id || req.body?.qualification_id,
        p_tournament_id: settings.linked_tournament_id,
        p_default_chips: baseChips,
        p_max_seats_per_table: maxSeatsPerTable,
      });
      if (!seatErr && seatRes && (seatRes.status === 'ok' || seatRes.status === 'already_seated')) {
        seatAssignment = {
          table_number: seatRes.table_number,
          seat_number: seatRes.seat_number,
          entry_id: seatRes.entry_id,
          total_chips: seatRes.total_chips,
        };
      }
    } catch (err) {
      console.warn('[freerolls/qualifications] podium autoseat skipped:', err?.message || err);
    }
  }

  const shouldQueueCloudPrnt =
    req.body?.queue_cloudprnt === true ||
    (req.body?.queue_cloudprnt !== false && settings.podium?.silent_cloudprnt === true);

  if (shouldQueueCloudPrnt) {
    try {
      const printJob = await enqueueFreerollCloudPrntSlip(supabase, {
        freeroll: freerollRow,
        qualification: qualLookup || { id: req.body?.qualification_id },
        venueName: guard?.venue_name || '',
        tableNumber: seatAssignment?.table_number ?? qualLookup?.seat_draw_table,
        seatNumber: seatAssignment?.seat_number ?? qualLookup?.seat_draw_seat,
        totalChips: seatAssignment?.total_chips,
        staffId: guard?.id || null,
        staffName: guard?.display_name || guard?.role || 'Staff',
      });
      printJobId = printJob?.id || null;
    } catch (err) {
      console.warn('[freerolls/qualifications] silent cloudprnt skipped:', err?.message || err);
    }
  }

  return { seatAssignment, printJobId };
}

// Auth: STAFF_WRITE - requires staff session for writes, venue-scoped
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const rawRsvpToken = req.query?.rsvp_token || req.body?.rsvp_token || null;
    if (rawRsvpToken && ['GET', 'POST', 'PATCH'].includes(req.method)) {
      return handleSignedRsvpTokenRequest(req, res, req.query.id, rawRsvpToken);
    }

    const guard = await guardWriteStaff(req, res);
    if (!guard) return;

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (denyUnlessRole(res, guard, FREEROLL_QUAL_WRITE_ROLES, 'Managing Freeroll Qualifications')) return;
    }

    const freerollId = req.query.id;
    if (!freerollId) {
      return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
    }

    // Authenticate BEFORE loading commander_freerolls so GET never leaks a 404 vs 401 existence oracle.
    let getCaller = null;
    if (req.method === 'GET') {
      const sessionResult = await verifyStaffSession(req);
      if (sessionResult.staff) {
        getCaller = { staff: sessionResult.staff, playerScope: null };
      } else {
        const player = await getUser(req, res);
        if (!player) {
          return sendError(res, 401, 'AUTH_REQUIRED', 'Authentication Required');
        }
        getCaller = { staff: null, playerScope: player.id };
      }
    }

    const { data: freerollRow, error: frErr } = await getSupabase()
      .from('commander_freerolls')
      .select('id, name, venue_id, qualification_type, qualification_threshold, settings, status')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freerollRow) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }

    if (req.method !== 'GET') {
      if (denyCrossVenue(res, guard, freerollRow, 'Freeroll')) return;
    }

    if (req.method === 'GET') return listQualifications(req, res, freerollId, freerollRow, getCaller);
    if (req.method === 'PATCH') return handlePatch(req, res, freerollId, freerollRow, guard);
    if (req.method === 'POST') return upsertQualification(req, res, freerollId, freerollRow, guard);
    if (req.method === 'DELETE') return removeQualification(req, res, freerollId, freerollRow, guard);

    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET, POST, PATCH, DELETE allowed');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function handleBulkCheckIn(req, res, freerollId, freerollRow, guard) {
  const rawIds = req.body?.qualification_ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 500) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Provide Between 1 And 500 qualification_ids');
  }
  const uniqueIds = Array.from(new Set(rawIds.filter((id) => typeof id === 'string' && UUID_RE.test(id))));
  if (uniqueIds.length === 0) {
    return sendError(res, 400, 'INVALID_ID', 'Valid qualification_ids UUID Array Required');
  }

  let excludedIds;
  try {
    excludedIds = await getExcludedPlayerIdsForVenue(getSupabase(), freerollRow.venue_id);
  } catch (exErr) {
    console.warn('[freerolls/qualifications] self-exclusion lookup unavailable:', exErr?.message || exErr);
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }
  const excludedSet = new Set(excludedIds.map((id) => String(id)));

  const { data: rows, error: rowsErr } = await getSupabase()
    .from('commander_freeroll_qualifications')
    .select('id, player_id, is_qualified')
    .eq('freeroll_id', freerollId)
    .in('id', uniqueIds);
  if (rowsErr) throw rowsErr;

  let checkedInCount = 0;
  let skippedCount = 0;
  let excludedBlockedCount = 0;

  for (const row of rows || []) {
    if (!row.is_qualified) {
      skippedCount += 1;
      continue;
    }
    if (row.player_id && excludedSet.has(String(row.player_id))) {
      excludedBlockedCount += 1;
      continue;
    }
    const { data: regRes, error: regErr } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: row.id,
      p_action: 'register',
    });
    if (regErr) throw regErr;
    if (regRes !== 'ok') {
      skippedCount += 1;
      continue;
    }
    const { data: ciRes, error: ciErr } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: row.id,
      p_action: 'check_in',
    });
    if (ciErr) throw ciErr;
    if (ciRes === 'ok') checkedInCount += 1;
    else skippedCount += 1;
  }

  await safeAudit('freeroll_bulk_check_in', {
    venueId: freerollRow.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freerollId,
    metadata: {
      requested: uniqueIds.length,
      checked_in_count: checkedInCount,
      skipped_count: skippedCount,
      excluded_blocked_count: excludedBlockedCount,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      checked_in_count: checkedInCount,
      skipped_count: skippedCount,
      excluded_blocked_count: excludedBlockedCount,
    },
  });
}

async function handleBulkEarlyBird(req, res, freerollId, freerollRow, guard) {
  const settings = normalizeFreerollSettings(freerollRow.settings);
  const earlyBirdChips = Math.max(0, Number(settings.bonus_chips?.early_bird_chips) || 0);
  const nowIso = new Date().toISOString();

  const eligible = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    const { data: page, error: readErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select('id, bonus_chips, early_bird_awarded, attendance:commander_freeroll_attendance(checked_in_at)')
      .eq('freeroll_id', freerollId)
      .range(from, from + pageSize - 1);
    if (readErr) throw readErr;
    const list = page || [];
    for (const row of list) {
      const att = Array.isArray(row.attendance) ? row.attendance[0] : row.attendance;
      if (att?.checked_in_at && !row.early_bird_awarded) {
        eligible.push(row);
      }
    }
    if (list.length < pageSize) break;
  }

  let awardedCount = 0;
  for (const row of eligible) {
    const { data: rpcStatus, error: rpcErr } = await getSupabase().rpc('commander_freeroll_award_bonus', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: row.id,
      p_kind: 'early_bird',
      p_chips: earlyBirdChips,
      p_amount: 0,
    });
    if (rpcErr) throw rpcErr;
    if (rpcStatus === 'ok') awardedCount += 1;
  }

  await safeAudit('freeroll_bulk_early_bird', {
    venueId: freerollRow.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freerollId,
    metadata: { awarded_count: awardedCount, chips_per_player: earlyBirdChips },
    req,
  });

  return res.status(200).json({
    success: true,
    data: { awarded_count: awardedCount, chips_per_player: earlyBirdChips },
  });
}

async function handleBulkSeatDraw(req, res, freerollId, freerollRow, guard) {
  const settings = normalizeFreerollSettings(freerollRow.settings);
  const seatsPerTable = Number(req.body?.seats_per_table) || settings.rsvp?.seats_per_table || 9;
  const includeQualified = Boolean(req.body?.include_qualified);
  const nowIso = new Date().toISOString();

  const pool = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    const { data: page, error: readErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select('id, player_name, is_qualified, is_alternate, attendance:commander_freeroll_attendance(checked_in_at)')
      .eq('freeroll_id', freerollId)
      .range(from, from + pageSize - 1);
    if (readErr) throw readErr;
    const list = page || [];
    for (const row of list) {
      const att = Array.isArray(row.attendance) ? row.attendance[0] : row.attendance;
      if (att?.checked_in_at || (includeQualified && row.is_qualified && !row.is_alternate)) {
        pool.push(row);
      }
    }
    if (list.length < pageSize) break;
  }

  const assignments = generateSeatDrawAssignments(pool, seatsPerTable);
  for (const a of assignments) {
    const { error: updErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .update({
        seat_draw_table: a.seat_draw_table,
        seat_draw_seat: a.seat_draw_seat,
        updated_at: nowIso,
      })
      .eq('id', a.qualification_id)
      .eq('freeroll_id', freerollId);
    if (updErr) throw updErr;
  }

  await safeAudit('freeroll_bulk_seat_draw', {
    venueId: freerollRow.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freerollId,
    metadata: { assigned_count: assignments.length, seats_per_table: seatsPerTable },
    req,
  });

  return res.status(200).json({
    success: true,
    data: { assigned_count: assignments.length, assignments },
  });
}

async function handlePatch(req, res, freerollId, freerollRow, guard) {
  const {
    qualification_id,
    action,
    is_alternate,
    starting_chips,
    bonus_chips,
    bagged_chips,
    tier_label,
    notes,
    dealer_addon_amount,
    rsvp_status,
  } = req.body || {};

  if (action === 'bulk_check_in') return handleBulkCheckIn(req, res, freerollId, freerollRow, guard);
  if (action === 'bulk_early_bird') return handleBulkEarlyBird(req, res, freerollId, freerollRow, guard);
  if (action === 'bulk_seat_draw') return handleBulkSeatDraw(req, res, freerollId, freerollRow, guard);

  if (!qualification_id || typeof qualification_id !== 'string' || !UUID_RE.test(qualification_id)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid qualification_id UUID Required');
  }

  const settings = normalizeFreerollSettings(freerollRow.settings);

  if (action === 'register' || action === 'check_in' || action === 'kiosk_check_in') {
    const { data: qualLookup, error: lookupErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (lookupErr) throw lookupErr;

    if (qualLookup?.player_id) {
      if (await enforcePlayerNotExcluded(res, qualLookup.player_id, freerollRow.venue_id)) return;
    }

    if (action === 'kiosk_check_in') {
      const { data: regRes, error: regErr } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
        p_venue_id: freerollRow.venue_id,
        p_freeroll_id: freerollId,
        p_qualification_id: qualification_id,
        p_action: 'register',
      });
      if (regErr) throw regErr;
      if (regRes !== 'ok') {
        const [status, code, message] = ATTENDANCE_ERRORS[regRes] || ATTENDANCE_ERRORS.invalid_action;
        return sendError(res, status, code, message);
      }
      const { data: ciRes, error: ciErr } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
        p_venue_id: freerollRow.venue_id,
        p_freeroll_id: freerollId,
        p_qualification_id: qualification_id,
        p_action: 'check_in',
      });
      if (ciErr) throw ciErr;
      if (ciRes !== 'ok') {
        const [status, code, message] = ATTENDANCE_ERRORS[ciRes] || ATTENDANCE_ERRORS.invalid_action;
        return sendError(res, status, code, message);
      }
      const { seatAssignment, printJobId } = await runPodiumCheckInAutomation(
        req,
        getSupabase(),
        freerollId,
        freerollRow,
        settings,
        qualLookup,
        guard
      );
      return res.status(200).json({
        success: true,
        ...(seatAssignment ? { seat_assignment: seatAssignment } : {}),
        ...(printJobId ? { print_job_id: printJobId } : {}),
        data: {
          checked_in: true,
          qualification_id,
          seat_assignment: seatAssignment,
          print_job_id: printJobId,
        },
      });
    }

    const { data, error } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: qualification_id,
      p_action: action,
    });
    if (error) throw error;
    if (data !== 'ok') {
      const [status, code, message] = ATTENDANCE_ERRORS[data] || ATTENDANCE_ERRORS.invalid_action;
      return sendError(res, status, code, message);
    }

    if (action === 'check_in') {
      const { seatAssignment, printJobId } = await runPodiumCheckInAutomation(
        req,
        getSupabase(),
        freerollId,
        freerollRow,
        settings,
        qualLookup,
        guard
      );
      return res.status(200).json({
        success: true,
        ...(seatAssignment ? { seat_assignment: seatAssignment } : {}),
        ...(printJobId ? { print_job_id: printJobId } : {}),
        data: {
          checked_in: true,
          qualification_id,
          seat_assignment: seatAssignment,
          print_job_id: printJobId,
        },
      });
    }

    return res.status(200).json({ success: true });
  }

  if (action === 'toggle_alternate' || action === 'update_chips') {
    const patch = { updated_at: new Date().toISOString() };
    if (action === 'toggle_alternate') {
      patch.is_alternate = Boolean(is_alternate);
    }
    if (starting_chips !== undefined && starting_chips !== null) {
      const n = parseInt(starting_chips, 10);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Starting Chips');
      }
      patch.starting_chips = n;
    }
    if (bonus_chips !== undefined && bonus_chips !== null) {
      const n = parseInt(bonus_chips, 10);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Bonus Chips');
      }
      patch.bonus_chips = n;
    }
    if (bagged_chips !== undefined && bagged_chips !== null && bagged_chips !== '') {
      const n = parseInt(bagged_chips, 10);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Bagged Chips');
      }
      patch.bagged_chips = n;
    }
    if (tier_label !== undefined) patch.tier_label = tier_label ? String(tier_label).slice(0, 60) : null;
    if (notes !== undefined) patch.notes = notes ? String(notes).slice(0, 500) : null;

    const requiresPin = needsManagerPin(settings, {
      bonusChips: patch.bonus_chips,
      startingChips: patch.starting_chips,
      baggedChips: patch.bagged_chips,
    });

    let pinCheck = { verified: false, staffId: null, staffName: null };
    if (requiresPin) {
      pinCheck = await resolveManagerPinOverride(req, res, freerollRow.venue_id, guard);
      if (pinCheck.refused) return;
      if (!pinCheck.verified) {
        return sendError(
          res,
          403,
          'PIN_REQUIRED',
          'Manager Or Owner PIN Authorization Required For Bonus Chips Above Threshold',
          { require_pin: true }
        );
      }
    } else if (req.body?.manager_pin) {
      pinCheck = await resolveManagerPinOverride(req, res, freerollRow.venue_id, guard);
      if (pinCheck.refused) return;
    }

    const { data: updated, error } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .update(patch)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();

    if (error) throw error;
    if (!updated) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }

    if (requiresPin) {
      await recordMandatoryOverrideAudit(getSupabase(), 'freeroll_chip_override', {
        venueId: freerollRow.venue_id,
        staffId: pinCheck.staffId || guard?.id || null,
        actorName: pinCheck.staffName || guard?.display_name || guard?.role || 'Manager',
        targetType: 'commander_freeroll_qualifications',
        targetId: updated.id || qualification_id,
        targetName: updated.player_name || updated.player_id || 'Qualifier',
        metadata: {
          freeroll_id: freerollId,
          qualification_id,
          starting_chips: patch.starting_chips ?? null,
          bonus_chips: patch.bonus_chips ?? null,
          bagged_chips: patch.bagged_chips ?? null,
          override_pin_verified: Boolean(pinCheck.verified),
          override_pin_staff_id: pinCheck.staffId || null,
          override_pin_staff_name: pinCheck.staffName || null,
        },
        req,
      });
    }

    if (
      action === 'update_chips' ||
      patch.starting_chips !== undefined ||
      patch.bonus_chips !== undefined ||
      patch.bagged_chips !== undefined
    ) {
      await safeAudit('freeroll_adjust_chips', {
        venueId: freerollRow.venue_id,
        staffId: guard?.id || null,
        targetType: 'commander_freeroll_qualifications',
        targetId: updated.id,
        targetName: updated.player_name || updated.player_id || 'Qualifier',
        metadata: {
          freeroll_id: freerollId,
          starting_chips: updated.starting_chips,
          bonus_chips: updated.bonus_chips,
          bagged_chips: updated.bagged_chips ?? null,
          tier_label: updated.tier_label,
          override_pin_verified: Boolean(pinCheck.verified),
          override_pin_staff_name: pinCheck.staffName || null,
        },
        req,
      });
    }

    return res.status(200).json({ success: true, data: { qualification: updated } });
  }

  if (action === 'record_dealer_addon') {
    const { data: existingQual, error: readErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!existingQual) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }
    if (existingQual.dealer_addon_paid) {
      return res.status(200).json({
        success: true,
        already_paid: true,
        data: { qualification: existingQual, chips_added: 0 },
      });
    }

    const rawAmt =
      dealer_addon_amount !== undefined && dealer_addon_amount !== null && dealer_addon_amount !== ''
        ? Number(dealer_addon_amount)
        : Number(settings.bonus_chips?.dealer_addon_fee) || 0;
    if (!Number.isFinite(rawAmt) || rawAmt < 0 || rawAmt > 100000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Dealer Add-On Amount Is Out Of Range');
    }
    const addonChips = Math.max(0, Number(settings.bonus_chips?.dealer_addon_chips) || 0);
    const roundedAmt = Math.round(rawAmt * 100) / 100;

    const { data: rpcStatus, error: rpcErr } = await getSupabase().rpc('commander_freeroll_award_bonus', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: qualification_id,
      p_kind: 'dealer_addon',
      p_chips: addonChips,
      p_amount: roundedAmt,
    });
    if (rpcErr) throw rpcErr;

    if (rpcStatus === 'already_awarded') {
      return res.status(200).json({
        success: true,
        already_paid: true,
        data: { qualification: existingQual, chips_added: 0 },
      });
    }
    if (rpcStatus === 'unavailable') {
      return sendError(res, 409, 'UNAVAILABLE', 'Freeroll Is Closed Or Cancelled');
    }
    if (rpcStatus !== 'ok') {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }

    const { data: updated, error: rereadErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (rereadErr) throw rereadErr;

    await safeAudit('freeroll_dealer_addon', {
      venueId: freerollRow.venue_id,
      staffId: guard?.id || null,
      targetType: 'commander_freeroll_qualifications',
      targetId: qualification_id,
      targetName: existingQual.player_name || existingQual.player_id || 'Qualifier',
      metadata: {
        freeroll_id: freerollId,
        dealer_addon_amount: roundedAmt,
        chips_added: addonChips,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: { qualification: updated || existingQual, chips_added: addonChips },
    });
  }

  if (action === 'record_rsvp') {
    if (!rsvp_status || !VALID_RSVP_STATUSES.includes(rsvp_status)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid rsvp_status Required (pending, confirmed, declined, no_show)');
    }
    const { data: priorQual, error: priorErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select('id, is_qualified, is_alternate, rsvp_status')
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (priorErr) throw priorErr;
    if (!priorQual) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }
    const wasActiveQualified = Boolean(
      priorQual.is_qualified && !priorQual.is_alternate && priorQual.rsvp_status !== 'declined'
    );

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .update({
        rsvp_status,
        rsvp_at: rsvp_status === 'pending' ? null : nowIso,
        updated_at: nowIso,
      })
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }

    let promotedAlternate = null;
    if (rsvp_status === 'declined' && wasActiveQualified) {
      promotedAlternate = await promoteNextWaitingAlternate(getSupabase(), freerollRow, settings, nowIso);
    }

    return res.status(200).json({
      success: true,
      data: {
        qualification: updated,
        ...(promotedAlternate ? { promoted_alternate: promotedAlternate } : {}),
      },
    });
  }

  if (action === 'award_early_bird') {
    const { data: existingQual, error: readErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!existingQual) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }
    if (existingQual.early_bird_awarded) {
      return res.status(200).json({
        success: true,
        already_awarded: true,
        data: { qualification: existingQual, chips_added: 0 },
      });
    }

    const earlyBirdChips = Math.max(0, Number(settings.bonus_chips?.early_bird_chips) || 0);
    const { data: rpcStatus, error: rpcErr } = await getSupabase().rpc('commander_freeroll_award_bonus', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: qualification_id,
      p_kind: 'early_bird',
      p_chips: earlyBirdChips,
      p_amount: 0,
    });
    if (rpcErr) throw rpcErr;

    if (rpcStatus === 'already_awarded') {
      return res.status(200).json({
        success: true,
        already_awarded: true,
        data: { qualification: existingQual, chips_added: 0 },
      });
    }
    if (rpcStatus === 'unavailable') {
      return sendError(res, 409, 'UNAVAILABLE', 'Freeroll Is Closed Or Cancelled');
    }
    if (rpcStatus !== 'ok') {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }

    const { data: updated, error: rereadErr } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .maybeSingle();
    if (rereadErr) throw rereadErr;

    await safeAudit('freeroll_award_early_bird', {
      venueId: freerollRow.venue_id,
      staffId: guard?.id || null,
      targetType: 'commander_freeroll_qualifications',
      targetId: qualification_id,
      targetName: existingQual.player_name || existingQual.player_id || 'Qualifier',
      metadata: { freeroll_id: freerollId, chips_added: earlyBirdChips },
      req,
    });

    return res.status(200).json({
      success: true,
      data: { qualification: updated || existingQual, chips_added: earlyBirdChips },
    });
  }

  return sendError(res, 400, 'INVALID_ACTION', 'Invalid Attendance Action');
}

async function listQualifications(req, res, freerollId, freerollRow, caller) {
  try {
    let playerScope = caller?.playerScope || null;
    if (caller?.staff) {
      if (denyCrossVenue(res, caller.staff, freerollRow, 'Freeroll')) return;
    } else if (!playerScope) {
      return sendError(res, 401, 'AUTH_REQUIRED', 'Authentication Required');
    }

    const { qualified_only } = req.query;
    const pageSize = 500;
    const rows = [];
    const columns = playerScope
      ? QUALIFICATION_COLUMNS
      : QUALIFICATION_COLUMNS + ',attendance:commander_freeroll_attendance(registered_at,checked_in_at)';

    for (let from = 0; ; from += pageSize) {
      let query = getSupabase()
        .from('commander_freeroll_qualifications')
        .select(columns).neq('commander_unlisted', true)
        .eq('freeroll_id', freerollId)
        .order('is_qualified', { ascending: false })
        .order('points_earned', { ascending: false })
        .order('hours_logged', { ascending: false })
        .range(from, from + pageSize - 1);

      if (playerScope) query = query.eq('player_id', playerScope);
      if (qualified_only === 'true') query = query.eq('is_qualified', true);

      const { data: page, error } = await query;
      if (error) throw error;
      rows.push(...(page || []));
      if ((page || []).length < pageSize) break;
    }

    return res.status(200).json({
      success: true,
      data: { qualifications: rows },
    });
  } catch (error) {
    console.warn('List qualifications error:', error);
    return sendError(res, 500, 'SERVER_ERROR', 'Failed To Fetch Qualifications');
  }
}

async function upsertQualification(req, res, freerollId, freerollRow, guard) {
  const {
    player_id,
    player_name,
    hours_logged,
    points_earned,
    custom_value,
    tier_label,
    starting_chips,
    bonus_chips,
    bagged_chips,
    is_alternate,
    seat_priority,
    is_qualified,
    manually_added,
    notes,
    override_reason,
    double_qual_count,
    rsvp_status,
    dealer_addon_paid,
    dealer_addon_amount,
    early_bird_awarded,
  } = req.body || {};

  if (!player_id && !player_name) {
    return sendError(res, 400, 'MISSING_FIELDS', 'player_id or player_name required');
  }

  try {
    if (player_id) {
      if (await enforcePlayerNotExcluded(res, player_id, freerollRow.venue_id)) return;
    }

    const { data: freeroll, error: freerollError } = await getSupabase()
      .from('commander_freerolls')
      .select('qualification_type, qualification_threshold, settings')
      .eq('id', freerollId)
      .maybeSingle();

    if (freerollError) throw freerollError;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }

    const parsedHours = hours_logged !== undefined && hours_logged !== null && hours_logged !== '' ? Number(hours_logged) : 0;
    const parsedPoints = points_earned !== undefined && points_earned !== null && points_earned !== '' ? Math.round(Number(points_earned)) : 0;
    if (!Number.isFinite(parsedHours) || parsedHours < 0 || parsedHours > 100000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Hours Logged Is Out Of Range');
    }
    if (!Number.isFinite(parsedPoints) || parsedPoints < 0 || parsedPoints > 10000000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Points Earned Is Out Of Range');
    }
    if (starting_chips !== undefined && starting_chips !== null && starting_chips !== '') {
      const sc = Number(starting_chips);
      if (!Number.isFinite(sc) || sc < 0 || sc > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Starting Chips');
      }
    }
    if (bonus_chips !== undefined && bonus_chips !== null && bonus_chips !== '') {
      const bc = Number(bonus_chips);
      if (!Number.isFinite(bc) || bc < 0 || bc > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Bonus Chips');
      }
    }
    let parsedBaggedChips;
    if (bagged_chips !== undefined && bagged_chips !== null && bagged_chips !== '') {
      parsedBaggedChips = parseInt(bagged_chips, 10);
      if (!Number.isFinite(parsedBaggedChips) || parsedBaggedChips < 0 || parsedBaggedChips > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Bagged Chips');
      }
    }
    if (seat_priority !== undefined && seat_priority !== null && seat_priority !== '') {
      const sp = Number(seat_priority);
      if (!Number.isFinite(sp) || sp < 1 || sp > 100000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Seat Priority');
      }
    }
    const parsedDoubleQual =
      double_qual_count !== undefined && double_qual_count !== null && double_qual_count !== ''
        ? parseInt(double_qual_count, 10)
        : 1;
    if (!Number.isFinite(parsedDoubleQual) || parsedDoubleQual < 1 || parsedDoubleQual > 50) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Double Qualifier Count Must Be Between 1 And 50');
    }
    if (rsvp_status !== undefined && rsvp_status !== null && rsvp_status !== '' && !VALID_RSVP_STATUSES.includes(rsvp_status)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid RSVP Status');
    }
    let parsedAddonAmount;
    if (dealer_addon_amount !== undefined && dealer_addon_amount !== null && dealer_addon_amount !== '') {
      parsedAddonAmount = Number(dealer_addon_amount);
      if (!Number.isFinite(parsedAddonAmount) || parsedAddonAmount < 0 || parsedAddonAmount > 100000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Dealer Add-On Amount Is Out Of Range');
      }
    }
    if (player_name && String(player_name).length > 120) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Player Name Is Too Long');
    }
    if (custom_value && String(custom_value).length > 200) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Custom Value Is Too Long');
    }
    if (tier_label && String(tier_label).length > 60) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Tier Label Is Too Long');
    }
    if (notes && String(notes).length > 500) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Notes Are Too Long');
    }
    if (override_reason && String(override_reason).length > 500) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Override Reason Is Too Long');
    }

    const evaluated = evaluateQualification(freeroll, {
      hours_logged: parsedHours,
      points_earned: parsedPoints,
      custom_value: custom_value || null,
      tier_label: tier_label || null,
      starting_chips: starting_chips !== undefined && starting_chips !== '' ? Number(starting_chips) : undefined,
      bonus_chips: bonus_chips !== undefined && bonus_chips !== '' ? Number(bonus_chips) : undefined,
      seat_priority: seat_priority !== undefined && seat_priority !== '' ? Number(seat_priority) : null,
      is_qualified,
      manually_added: Boolean(manually_added),
    });

    const settings = normalizeFreerollSettings(freeroll.settings);
    let finalBonusChips = evaluated.bonusChips || 0;
    if (parsedDoubleQual > 1 && settings.double_qualifier_policy === 'bonus_chips') {
      const perExtra = Math.max(0, Number(settings.double_qualifier_bonus_chips) || 5000);
      finalBonusChips += (parsedDoubleQual - 1) * perExtra;
    }

    const naturalEval = evaluateQualification(freeroll, {
      hours_logged: parsedHours,
      points_earned: parsedPoints,
      custom_value: custom_value || null,
      manually_added: false,
    });
    const qualificationOverridden = Boolean(
      is_qualified === true && !naturalEval.isQualified
    );
    const hasOverrideReason = Boolean(override_reason && String(override_reason).trim());

    const requiresPin = needsManagerPin(settings, {
      manuallyAdded: manually_added,
      qualificationOverridden,
      hasOverrideReason,
      bonusChips: bonus_chips,
      startingChips: starting_chips,
      baggedChips: bagged_chips,
    });

    let pinCheck = { verified: false, staffId: null, staffName: null };
    if (requiresPin) {
      pinCheck = await resolveManagerPinOverride(req, res, freerollRow.venue_id, guard);
      if (pinCheck.refused) return;
      if (!pinCheck.verified) {
        return sendError(
          res,
          403,
          'PIN_REQUIRED',
          'Manager Or Owner PIN Authorization Required For Manual Override',
          { require_pin: true }
        );
      }
    } else if (req.body?.manager_pin) {
      pinCheck = await resolveManagerPinOverride(req, res, freerollRow.venue_id, guard);
      if (pinCheck.refused) return;
    }

    const nowIso = new Date().toISOString();
    const payload = {
      freeroll_id: freerollId,
      player_id: player_id || null,
      player_name: player_name || null,
      hours_logged: parsedHours,
      points_earned: parsedPoints,
      custom_value: custom_value || null,
      tier_label: evaluated.tierLabel || null,
      starting_chips: evaluated.startingChips || 0,
      bonus_chips: finalBonusChips,
      ...(parsedBaggedChips !== undefined ? { bagged_chips: parsedBaggedChips } : {}),
      is_alternate: Boolean(is_alternate),
      seat_priority: seat_priority !== undefined && seat_priority !== null && seat_priority !== '' ? parseInt(seat_priority, 10) : null,
      is_qualified: evaluated.isQualified,
      qualified_at: evaluated.isQualified ? nowIso : null,
      manually_added: Boolean(manually_added),
      notes: notes || null,
      override_reason: override_reason ? String(override_reason).trim() : null,
      double_qual_count: parsedDoubleQual,
      ...(rsvp_status ? { rsvp_status, rsvp_at: rsvp_status === 'pending' ? null : nowIso } : {}),
      ...(dealer_addon_paid !== undefined ? { dealer_addon_paid: Boolean(dealer_addon_paid) } : {}),
      ...(parsedAddonAmount !== undefined ? { dealer_addon_amount: Math.round(parsedAddonAmount * 100) / 100 } : {}),
      ...(early_bird_awarded !== undefined ? { early_bird_awarded: Boolean(early_bird_awarded) } : {}),
      updated_at: nowIso,
    };

    let qual;
    let error;

    if (player_id) {
      const result = await getSupabase()
        .from('commander_freeroll_qualifications')
        .upsert(payload, {
          onConflict: 'freeroll_id,player_id',
          ignoreDuplicates: false,
        })
        .select(QUALIFICATION_COLUMNS)
        .maybeSingle();
      qual = result.data;
      error = result.error;
    } else {
      const result = await getSupabase()
        .from('commander_freeroll_qualifications')
        .insert(payload)
        .select(QUALIFICATION_COLUMNS)
        .maybeSingle();
      qual = result.data;
      error = result.error;
    }

    if (error) throw error;

    if (Boolean(manually_added) || requiresPin) {
      await recordMandatoryOverrideAudit(getSupabase(), 'freeroll_manual_override', {
        venueId: freerollRow.venue_id,
        staffId: pinCheck.staffId || guard?.id || null,
        actorName: pinCheck.staffName || guard?.display_name || guard?.role || 'Manager',
        targetType: 'commander_freeroll_qualifications',
        targetId: qual?.id || null,
        targetName: player_name || player_id || 'Qualifier',
        metadata: {
          freeroll_id: freerollId,
          player_id: player_id || null,
          manually_added: Boolean(manually_added),
          qualification_overridden: qualificationOverridden,
          override_reason: payload.override_reason,
          is_qualified: payload.is_qualified,
          starting_chips: payload.starting_chips,
          bonus_chips: payload.bonus_chips,
          bagged_chips: payload.bagged_chips ?? null,
          double_qual_count: parsedDoubleQual,
          override_pin_verified: Boolean(pinCheck.verified),
          override_pin_staff_id: pinCheck.staffId || null,
          override_pin_staff_name: pinCheck.staffName || null,
        },
        req,
      });
    }

    return res.status(200).json({ success: true, data: { qualification: qual } });
  } catch (error) {
    console.warn('Upsert qualification error:', error);
    return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function removeQualification(req, res, freerollId, freerollRow, guard) {
  const playerId = req.query.player_id || req.body?.player_id || null;
  let qualId = req.query.qualification_id || req.query.qual_id || req.body?.qualification_id || req.body?.id || null;
  if (!qualId && req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const qsId = parsed.searchParams.get('id');
      if (qsId && String(qsId) !== String(freerollId)) {
        qualId = qsId;
      }
    } catch {
      /* ignore malformed URL */
    }
  }

  if (!playerId && !qualId) {
    return sendError(res, 400, 'MISSING_FIELDS', 'Player ID Or Qualification ID Required');
  }

  try {
    let query = getSupabase()
      .from('commander_freeroll_qualifications')
      .delete()
      .eq('freeroll_id', freerollId);

    if (qualId) {
      query = query.eq('id', qualId);
    } else {
      query = query.eq('player_id', playerId);
    }

    const { error } = await query;
    if (error) throw error;

    await safeAudit('freeroll_remove_qualifier', {
      venueId: freerollRow.venue_id,
      staffId: guard?.id || null,
      targetType: 'commander_freeroll_qualifications',
      targetId: qualId || playerId || null,
      targetName: String(qualId || playerId || 'qualifier'),
      metadata: {
        freeroll_id: freerollId,
        qualification_id: qualId,
        player_id: playerId,
      },
      req,
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    try {
      reportApiError(error, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('Remove qualification error:', error);
    return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
