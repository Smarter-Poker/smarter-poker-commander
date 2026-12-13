/**
 * Freeroll Operations & Compliance API
 * GET  /api/commander/freerolls/[id]/operations - Snapshots, pre-flight readiness, and promo ROI
 * POST /api/commander/freerolls/[id]/operations - Supervisor operations dispatcher:
 *   - freeze_snapshot    : Immutable qualification snapshot + frozen_at stamp
 *   - send_rsvp_blast    : Fail-closed RSVP notification blast to qualified players
 *   - send_bubble_nudges : Fail-closed nudge notifications to near-qualifying players
 *   - release_unclaimed  : Mark unclaimed qualified seats no_show & promote alternates
 *   - redeem_points      : Atomic FOR UPDATE points redemption RPC
 *   - refund_points      : Atomic FOR UPDATE points refund RPC
 *   - rollover_next      : Clone next series freeroll + carry over excess hours
 *   - record_tax_event   : Record validated 1099-MISC / W-2G promotional tax event
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  checkPlayerSelfExclusion,
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { verifyVenueOwnedFreerollRefs } from '../../../../src/lib/commander/freerollSecurity';
import { logAction } from '../../../../src/lib/commander/audit';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { businessDateKey, isDateKey } from '../../../../src/lib/commander/businessDate';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import {
  normalizeFreerollSettings,
  computeNextScheduledLocal,
  evaluateQualification,
} from '../../../../src/lib/commander/freerollTemplates';
import {
  computePreFlightReadiness,
  computeFreerollRoi,
  computeRolloverHours,
} from '../../../../src/lib/commander/freerollOperations';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const W2G_WRITE_ROLES = ['owner', 'manager', 'admin', 'gm'];

const REDEEM_ERRORS = {
  not_found: [404, 'NOT_FOUND', 'Qualification Not Found'],
  invalid_cost: [400, 'INVALID_COST', 'Point Cost Must Be A Non-Negative Integer'],
  invalid_mode: [400, 'INVALID_MODE', 'Invalid Redemption Mode'],
  unavailable: [409, 'UNAVAILABLE', 'Freeroll Is Closed Or Cancelled'],
  already_redeemed: [409, 'ALREADY_REDEEMED', 'Points Were Already Redeemed For This Qualifier'],
  insufficient_points: [409, 'INSUFFICIENT_POINTS', 'Player Does Not Have Enough Points To Redeem'],
  nothing_to_refund: [409, 'NOTHING_TO_REFUND', 'No Active Redeemed Points Found To Refund'],
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/operations');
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

async function safeAudit(actionName, params) {
  try {
    await logAction({ action: actionName, category: 'promotion' }, params);
  } catch {
    /* audit is best effort */
  }
}

async function loadAllQualificationsWithAttendance(supabase, freerollId) {
  const rows = [];
  const pageSize = 500;
  const cols = `${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`;
  for (let from = 0; ; from += pageSize) {
    const { data: page, error } = await supabase
      .from('commander_freeroll_qualifications')
      .select(cols)
      .eq('freeroll_id', freerollId)
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const list = page || [];
    for (const r of list) {
      const att = Array.isArray(r.attendance) ? r.attendance[0] : r.attendance;
      rows.push({ ...r, attendance: att || null });
    }
    if (list.length < pageSize) break;
  }
  return rows;
}

async function insertNotifications(supabase, notifications) {
  if (!notifications.length) return 0;
  const chunkSize = 200;
  let inserted = 0;
  for (let i = 0; i < notifications.length; i += chunkSize) {
    const chunk = notifications.slice(i, i + chunkSize);
    const { error } = await supabase.from('commander_notifications').insert(chunk);
    if (error) throw error;
    inserted += chunk.length;
  }
  return inserted;
}

function scheduleRuleForCadence(cadence) {
  if (cadence === 'monthly') return { kind: 'first_saturday_next_month', hour: 13, minute: 0 };
  if (cadence === 'quarterly') return { kind: 'next_quarter_finale', hour: 12, minute: 0 };
  if (cadence === 'biweekly') return { kind: 'default', hour: 14, minute: 0 };
  return { kind: 'next_weekday', weekday: 0, hour: 14, minute: 0 };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const freerollId = req.query.id;
    if (!freerollId) {
      return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    if (req.method === 'GET') {
      return handleGetOperations(res, supabase, freeroll);
    }

    if (req.method !== 'POST') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET and POST allowed');
    }

    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Running Freeroll Operations')) return;

    const action = req.body?.action;
    if (action === 'freeze_snapshot') return handleFreezeSnapshot(req, res, supabase, freeroll, guard);
    if (action === 'send_rsvp_blast') return handleSendRsvpBlast(req, res, supabase, freeroll, guard);
    if (action === 'send_bubble_nudges') return handleSendBubbleNudges(req, res, supabase, freeroll, guard);
    if (action === 'release_unclaimed') return handleReleaseUnclaimed(req, res, supabase, freeroll, guard);
    if (action === 'redeem_points' || action === 'refund_points') {
      return handleRedeemOrRefund(req, res, supabase, freeroll, guard, action);
    }
    if (action === 'rollover_next') return handleRolloverNext(req, res, supabase, freeroll, guard);
    if (action === 'record_tax_event') return handleRecordTaxEvent(req, res, supabase, freeroll, guard);

    return sendError(res, 400, 'INVALID_ACTION', 'Unknown Freeroll Operation Action');
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/operations] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}

async function handleGetOperations(res, supabase, freeroll) {
  const { data: snapshots, error: snapErr } = await supabase
    .from('commander_freeroll_snapshots')
    .select('*')
    .eq('freeroll_id', freeroll.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (snapErr) throw snapErr;

  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const readiness = computePreFlightReadiness(freeroll, qualifications);
  const roi = computeFreerollRoi(freeroll, qualifications);

  return res.status(200).json({
    success: true,
    data: {
      snapshots: snapshots || [],
      readiness,
      roi,
    },
  });
}

async function handleFreezeSnapshot(req, res, supabase, freeroll, guard) {
  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const qualifiedCount = qualifications.filter((r) => r.is_qualified && !r.is_alternate).length;
  const alternateCount = qualifications.filter((r) => r.is_alternate).length;
  const nowIso = new Date().toISOString();
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 300) : 'Manual Supervisor Freeze';

  const { data: snapshot, error: snapErr } = await supabase
    .from('commander_freeroll_snapshots')
    .insert({
      freeroll_id: freeroll.id,
      venue_id: freeroll.venue_id,
      frozen_by: guard?.id || null,
      frozen_by_name: guard?.display_name || guard?.role || 'Staff',
      reason,
      qualified_count: qualifiedCount,
      alternate_count: alternateCount,
      total_tracked: qualifications.length,
      roster_snapshot: qualifications,
      rules_snapshot: {
        qualification_type: freeroll.qualification_type,
        qualification_threshold: freeroll.qualification_threshold,
        qualification_period: freeroll.qualification_period,
        qualification_start: freeroll.qualification_start,
        qualification_end: freeroll.qualification_end,
        prize_pool: freeroll.prize_pool,
        max_qualifiers: freeroll.max_qualifiers,
        settings: normalizeFreerollSettings(freeroll.settings),
      },
    })
    .select('*')
    .maybeSingle();
  if (snapErr) throw snapErr;

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({ frozen_at: nowIso, updated_at: nowIso })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  await safeAudit('freeroll_freeze_snapshot', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freeroll_snapshots',
    targetId: snapshot?.id || freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      freeroll_id: freeroll.id,
      qualified_count: qualifiedCount,
      alternate_count: alternateCount,
      total_tracked: qualifications.length,
      reason,
    },
    req,
  });

  return res.status(201).json({
    success: true,
    data: { snapshot, frozen_at: nowIso },
  });
}

async function handleSendRsvpBlast(req, res, supabase, freeroll, guard) {
  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set(excludedIds.map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] self-exclusion lookup unavailable:', exErr?.message || exErr);
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }

  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const qualified = qualifications.filter((r) => r.is_qualified && !r.is_alternate);
  const nowIso = new Date().toISOString();

  let excludedBlockedCount = 0;
  const notifications = [];
  const customMessage = req.body?.message ? String(req.body.message).trim().slice(0, 600) : '';

  for (const q of qualified) {
    if (!q.player_id) continue;
    if (excludedSet.has(String(q.player_id))) {
      excludedBlockedCount += 1;
      continue;
    }
    notifications.push({
      venue_id: freeroll.venue_id,
      player_id: q.player_id,
      notification_type: 'promotion',
      channel: 'in_app',
      title: `RSVP Required: ${freeroll.name}`,
      message:
        customMessage ||
        `You Have Qualified For ${freeroll.name}! Confirm Your RSVP To Lock In Your Seat And Starting Stack.`,
      status: 'sent',
      sent_at: nowIso,
      metadata: {
        kind: 'freeroll_rsvp',
        requested_type: 'freeroll_rsvp',
        freeroll_id: freeroll.id,
        qualification_id: q.id,
        freeroll_name: freeroll.name,
      },
    });
  }

  const sentCount = await insertNotifications(supabase, notifications);

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({ rsvp_sent_at: nowIso, updated_at: nowIso })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  await safeAudit('freeroll_rsvp_blast', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: { sent_count: sentCount, excluded_blocked_count: excludedBlockedCount },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      sent_count: sentCount,
      excluded_blocked_count: excludedBlockedCount,
      rsvp_sent_at: nowIso,
    },
  });
}

async function handleSendBubbleNudges(req, res, supabase, freeroll, guard) {
  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set(excludedIds.map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] self-exclusion lookup unavailable:', exErr?.message || exErr);
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const threshold = Math.max(0, Number(freeroll.qualification_threshold) || 0);
  const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);
  const bubbleHours = Math.max(
    0.5,
    Number(settings.rsvp?.bubble_nudge_hours) || (threshold > 0 ? threshold * 0.15 : 3)
  );
  const qType = freeroll.qualification_type || 'cash_hours';
  const nowIso = new Date().toISOString();

  let excludedBlockedCount = 0;
  const notifications = [];

  for (const q of qualifications) {
    if (q.is_qualified || !q.player_id) continue;

    let isOnBubble = false;
    let remainingText = '';
    if (qType === 'tournament_points') {
      const pts = Number(q.points_earned) || 0;
      if (pointsThreshold > 0 && pts > 0 && pts < pointsThreshold) {
        const remaining = pointsThreshold - pts;
        if (remaining <= pointsThreshold * 0.15) {
          isOnBubble = true;
          remainingText = `${Math.ceil(remaining)} More Points`;
        }
      }
    } else {
      const hrs = Number(q.hours_logged) || 0;
      if (threshold > 0 && hrs > 0 && hrs < threshold) {
        const remaining = Math.round((threshold - hrs) * 10) / 10;
        if (remaining <= bubbleHours || remaining <= threshold * 0.15) {
          isOnBubble = true;
          remainingText = `${remaining} More Hours`;
        }
      }
    }

    if (!isOnBubble) continue;
    if (excludedSet.has(String(q.player_id))) {
      excludedBlockedCount += 1;
      continue;
    }

    notifications.push({
      venue_id: freeroll.venue_id,
      player_id: q.player_id,
      notification_type: 'promotion',
      channel: 'in_app',
      title: `Almost Qualified: ${freeroll.name}`,
      message: `You Are Only ${remainingText} Away From Qualifying For ${freeroll.name}!`,
      status: 'sent',
      sent_at: nowIso,
      metadata: {
        kind: 'freeroll_bubble_nudge',
        requested_type: 'freeroll_bubble_nudge',
        freeroll_id: freeroll.id,
        qualification_id: q.id,
        remaining: remainingText,
      },
    });
  }

  const sentCount = await insertNotifications(supabase, notifications);

  await safeAudit('freeroll_bubble_nudges', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: { sent_count: sentCount, excluded_blocked_count: excludedBlockedCount },
    req,
  });

  return res.status(200).json({
    success: true,
    data: { sent_count: sentCount, excluded_blocked_count: excludedBlockedCount },
  });
}

async function handleReleaseUnclaimed(req, res, supabase, freeroll, guard) {
  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set(excludedIds.map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] self-exclusion lookup unavailable:', exErr?.message || exErr);
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }

  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const nowIso = new Date().toISOString();

  const unclaimed = qualifications.filter(
    (r) => r.is_qualified && !r.is_alternate && !r.attendance?.checked_in_at && r.rsvp_status !== 'no_show'
  );

  for (const row of unclaimed) {
    const { error: relErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        rsvp_status: 'no_show',
        rsvp_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', row.id)
      .eq('freeroll_id', freeroll.id);
    if (relErr) throw relErr;
  }

  const eligibleAlternates = qualifications
    .filter((r) => r.is_alternate && !(r.player_id && excludedSet.has(String(r.player_id))))
    .sort((a, b) => (Number(a.seat_priority) || 999999) - (Number(b.seat_priority) || 999999));

  const toPromote = eligibleAlternates.slice(0, unclaimed.length);
  const promoteNotifs = [];

  for (const alt of toPromote) {
    const { error: promErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        is_alternate: false,
        is_qualified: true,
        updated_at: nowIso,
      })
      .eq('id', alt.id)
      .eq('freeroll_id', freeroll.id);
    if (promErr) throw promErr;

    if (alt.player_id) {
      promoteNotifs.push({
        venue_id: freeroll.venue_id,
        player_id: alt.player_id,
        notification_type: 'promotion',
        channel: 'in_app',
        title: `Seat Promoted: ${freeroll.name}`,
        message: `An Unclaimed Seat Opened Up In ${freeroll.name} - You Have Been Promoted From Alternate To Active Seat!`,
        status: 'sent',
        sent_at: nowIso,
        metadata: {
          kind: 'freeroll_alternate_promoted',
          requested_type: 'freeroll_alternate_promoted',
          freeroll_id: freeroll.id,
          qualification_id: alt.id,
        },
      });
    }
  }

  if (promoteNotifs.length > 0) {
    await insertNotifications(supabase, promoteNotifs);
  }

  await safeAudit('freeroll_release_unclaimed', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      released_count: unclaimed.length,
      promoted_count: toPromote.length,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      released_count: unclaimed.length,
      promoted_count: toPromote.length,
    },
  });
}

async function handleRedeemOrRefund(req, res, supabase, freeroll, guard, action) {
  const { qualification_id, cost } = req.body || {};
  if (!qualification_id || typeof qualification_id !== 'string' || !UUID_RE.test(qualification_id)) {
    return sendError(res, 400, 'INVALID_ID', 'Valid qualification_id UUID Required');
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  const mode = action === 'refund_points' ? 'refund' : 'redeem';
  const rawCost =
    cost !== undefined && cost !== null && cost !== ''
      ? Number(cost)
      : mode === 'redeem'
        ? Number(settings.points_redemption_cost) || 0
        : 0;

  const minCost = mode === 'redeem' ? 1 : 0;
  if (!Number.isInteger(rawCost) || rawCost < minCost || rawCost > 10000000) {
    return sendError(
      res,
      400,
      'INVALID_COST',
      mode === 'redeem'
        ? 'Point Cost Must Be A Positive Integer Between 1 And 10,000,000'
        : 'Point Cost Must Be An Integer Between 0 And 10,000,000'
    );
  }

  if (mode === 'redeem') {
    const { data: qualLookup, error: lookupErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('id, player_id')
      .eq('id', qualification_id)
      .eq('freeroll_id', freeroll.id)
      .maybeSingle();
    if (lookupErr) throw lookupErr;
    if (!qualLookup) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }
    if (qualLookup.player_id) {
      const verdict = await checkPlayerSelfExclusion(supabase, {
        playerId: qualLookup.player_id,
        venueId: freeroll.venue_id,
      });
      if (verdict?.unavailable) {
        return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
      }
      if (verdict?.excluded) {
        return sendError(res, 403, 'SELF_EXCLUDED', 'Player Is Self-Excluded Or Banned From This Venue');
      }
    }
  }

  const { data: rpcStatus, error: rpcErr } = await supabase.rpc('commander_freeroll_redeem_points', {
    p_venue_id: freeroll.venue_id,
    p_freeroll_id: freeroll.id,
    p_qualification_id: qualification_id,
    p_cost: rawCost,
    p_mode: mode,
  });
  if (rpcErr) throw rpcErr;

  if (rpcStatus !== 'ok') {
    const [status, code, message] = REDEEM_ERRORS[rpcStatus] || [400, 'INVALID_ACTION', 'Point Redemption Failed'];
    return sendError(res, status, code, message);
  }

  await safeAudit(mode === 'refund' ? 'freeroll_refund_points' : 'freeroll_redeem_points', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freeroll_qualifications',
    targetId: qualification_id,
    metadata: { freeroll_id: freeroll.id, mode, cost: rawCost },
    req,
  });

  return res.status(200).json({
    success: true,
    data: { status: 'ok', mode, cost: rawCost, qualification_id },
  });
}

async function handleRolloverNext(req, res, supabase, freeroll, guard) {
  const settings = normalizeFreerollSettings(freeroll.settings);
  const cadence = settings.recurring?.cadence || freeroll.qualification_period || 'weekly';
  const nextScheduledDate =
    req.body?.scheduled_date ||
    computeNextScheduledLocal(scheduleRuleForCadence(cadence), new Date());

  const clonedSettings = {
    ...settings,
    linked_tournament_id: null,
  };

  const nextName = req.body?.name ? String(req.body.name).trim().slice(0, 120) : freeroll.name;
  const { data: created, error: createErr } = await supabase
    .from('commander_freerolls')
    .insert({
      venue_id: freeroll.venue_id,
      name: nextName,
      description: freeroll.description || null,
      template_id: freeroll.template_id || null,
      qualification_type: freeroll.qualification_type,
      qualification_threshold: freeroll.qualification_threshold,
      qualification_period: freeroll.qualification_period,
      qualification_game_types: freeroll.qualification_game_types,
      qualification_min_stakes: freeroll.qualification_min_stakes,
      qualification_rules_text: freeroll.qualification_rules_text,
      qualification_start: req.body?.qualification_start || new Date().toISOString(),
      qualification_end: req.body?.qualification_end || null,
      scheduled_date: nextScheduledDate,
      prize_pool: freeroll.prize_pool,
      prize_description: freeroll.prize_description,
      max_qualifiers: freeroll.max_qualifiers,
      status: 'qualifying',
      is_public: Boolean(freeroll.is_public),
      frozen_at: null,
      rsvp_sent_at: null,
      parent_series_id: freeroll.parent_series_id || freeroll.id,
      settings: clonedSettings,
      created_by: guard?.id || null,
    })
    .select('*')
    .maybeSingle();
  if (createErr) throw createErr;

  let rolloverSeededCount = 0;
  let excludedBlockedCount = 0;
  if (created?.id && settings.hour_rollover?.enabled) {
    let excludedSet;
    try {
      const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
      excludedSet = new Set(excludedIds.map((id) => String(id)));
    } catch (exErr) {
      console.warn('[freerolls/operations] rollover self-exclusion lookup unavailable:', exErr?.message || exErr);
      return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    }

    const sourceQuals = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
    const nowIso = new Date().toISOString();
    const rolloverRows = [];

    for (const q of sourceQuals) {
      if (q.player_id && excludedSet.has(String(q.player_id))) {
        excludedBlockedCount += 1;
        continue;
      }
      const rolledHours = computeRolloverHours(
        q.hours_logged,
        freeroll.qualification_threshold,
        settings.hour_rollover
      );
      if (rolledHours <= 0) continue;

      const evalRes = evaluateQualification(created, {
        hours_logged: rolledHours,
        points_earned: 0,
      });

      rolloverRows.push({
        freeroll_id: created.id,
        player_id: q.player_id || null,
        player_name: q.player_name || 'Club Player',
        hours_logged: rolledHours,
        points_earned: 0,
        tier_label: evalRes.tierLabel || null,
        starting_chips: evalRes.startingChips || 0,
        bonus_chips: evalRes.bonusChips || 0,
        is_qualified: evalRes.isQualified,
        qualified_at: evalRes.isQualified ? nowIso : null,
        notes: `Excess Hour Rollover From ${freeroll.name}`,
        updated_at: nowIso,
      });
    }

    if (rolloverRows.length > 0) {
      const { error: rollErr } = await supabase
        .from('commander_freeroll_qualifications')
        .insert(rolloverRows);
      if (rollErr) throw rollErr;
      rolloverSeededCount = rolloverRows.length;
    }
  }

  await safeAudit('freeroll_rollover_next', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: created?.id || freeroll.id,
    targetName: nextName,
    metadata: {
      source_freeroll_id: freeroll.id,
      new_freeroll_id: created?.id || null,
      rollover_seeded_count: rolloverSeededCount,
      excluded_blocked_count: excludedBlockedCount,
    },
    req,
  });

  return res.status(201).json({
    success: true,
    data: {
      freeroll: created ? { ...created, settings: normalizeFreerollSettings(created.settings) } : null,
      rollover_seeded_count: rolloverSeededCount,
      excluded_blocked_count: excludedBlockedCount,
    },
  });
}

async function handleRecordTaxEvent(req, res, supabase, freeroll, guard) {
  if (denyUnlessRole(res, guard, W2G_WRITE_ROLES, 'Recording Promotional Tax Events')) return;

  const { player_id, gross_amount, event_date, notes } = req.body || {};
  const gross = Number(gross_amount);
  if (!Number.isFinite(gross) || gross <= 0 || gross > 10000000) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Gross Amount Must Be Between 0.01 And 10,000,000');
  }
  if (player_id !== undefined && player_id !== null && player_id !== '') {
    if (typeof player_id !== 'string' || !UUID_RE.test(player_id)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid player_id UUID Required');
    }
  }
  if (notes !== undefined && notes !== null && String(notes).length > 500) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Notes Must Be 500 Characters Or Fewer');
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  if (settings.linked_tournament_id) {
    const refError = await verifyVenueOwnedFreerollRefs(supabase, freeroll.venue_id, {
      linkedTournamentId: settings.linked_tournament_id,
    });
    if (refError) {
      return sendError(res, refError.status, refError.code, refError.message);
    }
  }

  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, freeroll.venue_id);
  const safeDate =
    event_date && isDateKey(String(event_date))
      ? String(event_date)
      : businessDateKey(new Date(), timeZone, rolloverHour);

  const roundedGross = Math.round((gross + Number.EPSILON) * 100) / 100;
  const withholdingRequired = roundedGross >= 5000;
  const safeNotes = notes
    ? String(notes).trim()
    : `Freeroll Prize Payout (${freeroll.name})`;

  const { data: taxEvent, error: taxErr } = await supabase
    .from('commander_tax_events')
    .insert({
      venue_id: freeroll.venue_id,
      player_id: player_id || null,
      tournament_id: settings.linked_tournament_id || null,
      event_type: 'promotion',
      gross_amount: roundedGross,
      buy_in: 0,
      net_amount: roundedGross,
      withholding_required: withholdingRequired,
      event_date: safeDate,
      notes: safeNotes,
    })
    .select('*')
    .maybeSingle();
  if (taxErr) throw taxErr;

  await safeAudit('freeroll_record_tax_event', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_tax_events',
    targetId: taxEvent?.id || null,
    targetName: freeroll.name || 'Freeroll Tax Event',
    metadata: {
      freeroll_id: freeroll.id,
      player_id: player_id || null,
      gross_amount: roundedGross,
      withholding_required: withholdingRequired,
      event_date: safeDate,
    },
    req,
  });

  return res.status(201).json({
    success: true,
    data: { tax_event: taxEvent },
  });
}
