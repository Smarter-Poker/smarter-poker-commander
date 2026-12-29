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
 *   - rollover_next        : Clone next series freeroll + carry over excess hours
 *   - record_tax_event     : Record validated 1099-MISC / W-2G promotional tax event
 *   - sync_tournament_results : Sync paid tournament winners, close freeroll & debit promo fund
 *   - merge_flights        : Consolidate Day 1 multi-flight bagged stacks into Day 2 finale
 *   - link_promo_fund      : Link freeroll to promo/jackpot pool key & optional accrual entry
 */
import { buildRolloverRows } from '../../../../src/lib/commander/freerollSyncEngine';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, hasRole, SUPERVISOR_ROLES, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { OWNER_MANAGER_ADMIN } from '../../../../src/lib/commander/promotionRoles';
import { isReservedJackpotPoolKey } from '../../../../src/lib/commander/freerollSecurity';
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
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { businessDateKey, isDateKey } from '../../../../src/lib/commander/businessDate';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import {
  normalizeFreerollSettings,
  computeNextScheduledLocal,
  evaluateQualification,
  computePayoutBreakdown,
} from '../../../../src/lib/commander/freerollTemplates';
import {
  computePreFlightReadiness,
  computeFreerollRoi,
  computeSeriesTrendMetrics,
  computeMultiFlightBagMerge,
  computeFreerollChop,
  computeProgressivePool,
} from '../../../../src/lib/commander/freerollOperations';
import {
  createSignedRsvpToken,
  buildRsvpDeepLink,
  createDualSignedRsvpLinks,
  deliverFreerollNotifications,
} from '../../../../src/lib/commander/freerollDelivery';
import { buildWinnerSpotlightRecap } from '../../../../src/lib/commander/freerollPhase5Engine';
import { isMissingTableError } from '../../../../src/lib/commander/dedicatedLedgerAdapter';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const W2G_WRITE_ROLES = ['owner', 'manager', 'admin', 'gm', 'cashier'];
const FINAL_TABLE_CHOP_ROLES = ['owner', 'manager', 'admin', 'gm'];
const FREEROLL_FINANCE_VIEW_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'cashier'];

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
  const cols = `${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`;
  const { rows: list } = await readAllPages(() =>
    supabase
      .from('commander_freeroll_qualifications')
      .select(cols)
      .eq('freeroll_id', freerollId),
  );
  return (list || []).map((r) => {
    const att = Array.isArray(r.attendance) ? r.attendance[0] : r.attendance;
    return { ...r, attendance: att || null };
  });
}

async function recordPromoLedgerEntry(
  supabase,
  { venueId, poolKey, entryType, amountDollars, notes, createdBy, idempotencyKey = null }
) {
  if (!poolKey || !Number.isFinite(amountDollars) || amountDollars <= 0) {
    return { recorded: false, duplicate: false };
  }
  const amountCents = Math.round((amountDollars + Number.EPSILON) * 100);
  const signedCents = entryType === 'payout' ? -amountCents : amountCents;

  if (idempotencyKey) {
    const { data: existingRow, error: existErr } = await supabase
      .from('commander_jackpot_ledger')
      .select('id')
      .eq('venue_id', venueId)
      .eq('idempotency_key', idempotencyKey)
      .limit(1)
      .maybeSingle();
    if (existErr) {
      if (isMissingTableError(existErr)) return { recorded: false, duplicate: false };
      throw existErr;
    }
    if (existingRow?.id) {
      return { recorded: false, duplicate: true };
    }
  }

  const { data: latestRow, error: latestErr } = await supabase
    .from('commander_jackpot_ledger')
    .select('balance_after_cents')
    .eq('venue_id', venueId)
    .eq('pool_key', poolKey)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestErr) {
    if (isMissingTableError(latestErr)) return { recorded: false, duplicate: false };
    throw latestErr;
  }

  const prevBalance = Number(latestRow?.balance_after_cents) || 0;
  const nextBalance = Math.max(0, prevBalance + signedCents);

  const { error: insErr } = await supabase.from('commander_jackpot_ledger').insert({
    venue_id: venueId,
    pool_key: poolKey,
    entry_type: entryType,
    amount_cents: signedCents,
    balance_after_cents: nextBalance,
    notes: notes ? String(notes).slice(0, 300) : null,
    created_by: createdBy ? String(createdBy).slice(0, 120) : 'Staff',
    idempotency_key: idempotencyKey || null,
  });

  if (insErr) {
    if (String(insErr.code || '') === '23505') return { recorded: false, duplicate: true };
    if (isMissingTableError(insErr)) return { recorded: false, duplicate: false };
    throw insErr;
  }

  return { recorded: true, duplicate: false, balance_after_cents: nextBalance };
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

    const rawFreerollId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const freerollId = typeof rawFreerollId === 'string' ? rawFreerollId.trim() : '';
    if (!freerollId || !UUID_RE.test(freerollId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid Freeroll UUID Required');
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
      if (denyUnlessRole(res, guard, CASHIER_VIEW_ROLES, 'Viewing Freeroll Operations')) return;
      const requestedView = String(req.query?.view || '').trim().toLowerCase();
      if (
        ['roi', 'finance', 'tax', 'w2g', 'integrity'].includes(requestedView)
        && denyUnlessRole(res, guard, FREEROLL_FINANCE_VIEW_ROLES, 'Viewing Freeroll Financial ROI And Tax Data')
      ) {
        return;
      }
      return handleGetOperations(res, supabase, freeroll, guard);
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
    if (action === 'sync_tournament_results') return handleSyncTournamentResults(req, res, supabase, freeroll, guard);
    if (action === 'merge_flights') return handleMergeFlights(req, res, supabase, freeroll, guard);
    if (action === 'link_promo_fund') return handleLinkPromoFund(req, res, supabase, freeroll, guard);
    if (action === 'sync_day1_bags') return handleSyncDay1Bags(req, res, supabase, freeroll, guard);
    if (action === 'record_final_table_chop') return handleRecordFinalTableChop(req, res, supabase, freeroll, guard);
    if (action === 'advance_feeder_seats') return handleAdvanceFeederSeats(req, res, supabase, freeroll, guard);
    if (action === 'call_next_alternate') return handleCallNextAlternate(req, res, supabase, freeroll, guard);
    if (action === 'claim_called_alternate') return handleClaimCalledAlternate(req, res, supabase, freeroll, guard);
    if (action === 'expire_called_alternate') return handleExpireCalledAlternate(req, res, supabase, freeroll, guard);
    if (action === 'generate_winner_recap') return handleGenerateWinnerRecap(req, res, supabase, freeroll, guard);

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

async function loadSisterVenuesOptions(supabase, primaryVenueId) {
  const numericVenueId = parseInt(primaryVenueId, 10);
  if (!Number.isInteger(numericVenueId) || numericVenueId <= 0) return [];

  const [staffRes, subRes] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('user_id, linked_user_id')
      .eq('venue_id', numericVenueId)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(100),
    supabase
      .from('commander_subscriptions')
      .select('owner_id')
      .eq('venue_id', numericVenueId)
      .in('status', ['active', 'trialing'])
      .limit(100),
  ]);
  if (staffRes.error) throw staffRes.error;
  if (subRes.error) throw subRes.error;

  const ownerIds = new Set();
  for (const row of staffRes.data || []) {
    if (row.user_id) ownerIds.add(String(row.user_id));
    if (row.linked_user_id) ownerIds.add(String(row.linked_user_id));
  }
  for (const row of subRes.data || []) {
    if (row.owner_id) ownerIds.add(String(row.owner_id));
  }
  if (ownerIds.size === 0) return [];

  const ownerList = Array.from(ownerIds);
  const [peerStaffUserRes, peerStaffLinkedRes, peerSubRes] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('venue_id')
      .in('user_id', ownerList)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(200),
    supabase
      .from('commander_staff')
      .select('venue_id')
      .in('linked_user_id', ownerList)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(200),
    supabase
      .from('commander_subscriptions')
      .select('venue_id')
      .in('owner_id', ownerList)
      .in('status', ['active', 'trialing'])
      .limit(200),
  ]);
  if (peerStaffUserRes.error) throw peerStaffUserRes.error;
  if (peerStaffLinkedRes.error) throw peerStaffLinkedRes.error;
  if (peerSubRes.error) throw peerSubRes.error;

  const otherVenueIds = new Set();
  for (const row of [
    ...(peerStaffUserRes.data || []),
    ...(peerStaffLinkedRes.data || []),
    ...(peerSubRes.data || []),
  ]) {
    const vid = parseInt(row.venue_id, 10);
    if (Number.isInteger(vid) && vid > 0 && vid !== numericVenueId) {
      otherVenueIds.add(vid);
    }
  }
  if (otherVenueIds.size === 0) return [];

  const { data: venues, error: venueErr } = await supabase
    .from('poker_venues')
    .select('id, name')
    .in('id', Array.from(otherVenueIds).slice(0, 50))
    .eq('is_active', true)
    .order('name', { ascending: true })
    .limit(50);
  if (venueErr) throw venueErr;

  return (venues || []).map((v) => ({ id: v.id, name: v.name || `Venue #${v.id}` }));
}

async function loadSeriesTrend(supabase, freeroll, currentQualifications) {
  const rootSeriesId = freeroll.parent_series_id || freeroll.id;
  const { data: seriesRows, error: seriesErr } = await supabase
    .from('commander_freerolls')
    .select('id, name, scheduled_date, created_at, prize_pool, progressive_pool_accrued, parent_series_id')
    .eq('venue_id', freeroll.venue_id)
    .or(`id.eq.${rootSeriesId},parent_series_id.eq.${rootSeriesId}`)
    .order('scheduled_date', { ascending: true, nullsFirst: false })
    .limit(50);
  if (seriesErr) throw seriesErr;

  const events = seriesRows || [];
  if (!events.some((e) => e.id === freeroll.id)) {
    events.push({
      id: freeroll.id,
      name: freeroll.name,
      scheduled_date: freeroll.scheduled_date,
      created_at: freeroll.created_at,
      prize_pool: freeroll.prize_pool,
      progressive_pool_accrued: freeroll.progressive_pool_accrued,
    });
  }

  const otherIds = events.map((e) => e.id).filter((id) => id !== freeroll.id);
  const statsByEvent = new Map();

  const tallyEvent = (eventId, rows) => {
    let totalHours = 0;
    let qualifiedCount = 0;
    let checkedInCount = 0;
    let addonCollected = 0;
    for (const r of rows) {
      totalHours += Number(r.hours_logged) || 0;
      if (r.is_qualified && !r.is_alternate) qualifiedCount += 1;
      const att = Array.isArray(r.attendance) ? r.attendance[0] : r.attendance;
      if (att?.checked_in_at) checkedInCount += 1;
      if (r.dealer_addon_paid) addonCollected += Number(r.dealer_addon_amount) || 0;
    }
    statsByEvent.set(eventId, {
      total_hours_logged: Math.round(totalHours * 10) / 10,
      qualified_count: qualifiedCount,
      checked_in_count: checkedInCount,
      addon_collected: Math.round(addonCollected * 100) / 100,
    });
  };

  tallyEvent(freeroll.id, currentQualifications || []);

  if (otherIds.length > 0) {
    const grouped = new Map();
    const pageSize = 500;
    for (let from = 0; from < 5000; from += pageSize) {
      const { data: page, error: qErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select('freeroll_id, hours_logged, is_qualified, is_alternate, dealer_addon_paid, dealer_addon_amount, attendance:commander_freeroll_attendance(checked_in_at)')
        .in('freeroll_id', otherIds)
        .range(from, from + pageSize - 1);
      if (qErr) throw qErr;
      const list = page || [];
      for (const r of list) {
        const arr = grouped.get(r.freeroll_id) || [];
        arr.push(r);
        grouped.set(r.freeroll_id, arr);
      }
      if (list.length < pageSize) break;
    }
    for (const oid of otherIds) {
      tallyEvent(oid, grouped.get(oid) || []);
    }
  }

  const enriched = events.map((ev) => {
    const s = statsByEvent.get(ev.id) || {
      total_hours_logged: 0,
      qualified_count: 0,
      checked_in_count: 0,
      addon_collected: 0,
    };
    return { ...ev, ...s };
  });

  return computeSeriesTrendMetrics(enriched);
}

async function handleGetOperations(res, supabase, freeroll, guard) {
  const [snapRes, flightsRes, qualifications, sisterVenuesOptions] = await Promise.all([
    supabase
      .from('commander_freeroll_snapshots')
      .select('*')
      .eq('freeroll_id', freeroll.id)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('commander_freerolls')
      .select('id, name, status, scheduled_date')
      .eq('venue_id', freeroll.venue_id)
      .neq('id', freeroll.id)
      .order('scheduled_date', { ascending: false, nullsFirst: false })
      .limit(50),
    loadAllQualificationsWithAttendance(supabase, freeroll.id),
    loadSisterVenuesOptions(supabase, freeroll.venue_id),
  ]);
  if (snapRes.error) throw snapRes.error;
  if (flightsRes.error) throw flightsRes.error;

  const canSeeFinance = hasRole(guard, FREEROLL_FINANCE_VIEW_ROLES);
  const readiness = computePreFlightReadiness(freeroll, qualifications);
  const roi = canSeeFinance ? computeFreerollRoi(freeroll, qualifications) : null;
  const seriesTrend = canSeeFinance ? await loadSeriesTrend(supabase, freeroll, qualifications) : null;

  return res.status(200).json({
    success: true,
    data: {
      snapshots: snapRes.data || [],
      readiness,
      roi,
      series_trend: seriesTrend,
      sister_venues_options: sisterVenuesOptions,
      same_venue_flights: flightsRes.data || [],
      alternate_call_state: freeroll.alternate_call_state || null,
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

  const settings = normalizeFreerollSettings(freeroll.settings);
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
    const links = createDualSignedRsvpLinks({
      freerollId: freeroll.id,
      qualificationId: q.id,
      playerId: q.player_id,
      venueId: freeroll.venue_id,
      scheduledDate: freeroll.scheduled_date || null,
    });
    notifications.push({
      venue_id: freeroll.venue_id,
      player_id: q.player_id,
      notification_type: 'promotion',
      channel: 'in_app',
      title: `RSVP Required: ${freeroll.name}`,
      message:
        customMessage ||
        `You Have Qualified For ${freeroll.name}! Confirm Your Seat: ${links.confirmUrl} | Can't Make It: ${links.declineUrl}`,
      status: 'sent',
      sent_at: nowIso,
      metadata: {
        kind: 'freeroll_rsvp',
        requested_type: 'freeroll_rsvp',
        freeroll_id: freeroll.id,
        qualification_id: q.id,
        freeroll_name: freeroll.name,
        action_url: links.confirmUrl,
        confirm_url: links.confirmUrl,
        decline_url: links.declineUrl,
        expires_at_ms: links.expiresAtMs,
      },
    });
  }

  const {
    inAppCount: sentCount,
    pushSentCount,
    smsSentCount = 0,
    emailSentCount = 0,
  } = await deliverFreerollNotifications(supabase, notifications, {
    pushTag: 'freeroll-rsvp',
    smsEnabled: settings.messaging?.sms_enabled !== false,
    emailEnabled: Boolean(settings.messaging?.email_enabled),
  });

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
    metadata: {
      sent_count: sentCount,
      push_sent_count: pushSentCount,
      sms_sent_count: smsSentCount,
      email_sent_count: emailSentCount,
      excluded_blocked_count: excludedBlockedCount,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      sent_count: sentCount,
      push_sent_count: pushSentCount,
      sms_sent_count: smsSentCount,
      email_sent_count: emailSentCount,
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
        action_url: '/commander/my-promos',
      },
    });
  }

  const { inAppCount: sentCount, pushSentCount } = await deliverFreerollNotifications(
    supabase,
    notifications,
    { pushTag: 'freeroll-bubble' }
  );

  const { error: bubbleUpdErr } = await supabase
    .from('commander_freerolls')
    .update({ bubble_nudged_at: nowIso, updated_at: nowIso })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (bubbleUpdErr) throw bubbleUpdErr;

  await safeAudit('freeroll_bubble_nudges', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      sent_count: sentCount,
      push_sent_count: pushSentCount,
      excluded_blocked_count: excludedBlockedCount,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      sent_count: sentCount,
      push_sent_count: pushSentCount,
      excluded_blocked_count: excludedBlockedCount,
    },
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
      const rsvpToken = createSignedRsvpToken({
        freerollId: freeroll.id,
        qualificationId: alt.id,
        playerId: alt.player_id,
        venueId: freeroll.venue_id,
        status: 'confirmed',
      });
      const actionUrl = buildRsvpDeepLink(rsvpToken);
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
          action_url: actionUrl,
        },
      });
    }
  }

  let pushSentCount = 0;
  let sentCount = 0;
  if (promoteNotifs.length > 0) {
    const delivered = await deliverFreerollNotifications(supabase, promoteNotifs, {
      pushTag: 'freeroll-promoted',
    });
    sentCount = delivered.inAppCount;
    pushSentCount = delivered.pushSentCount;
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
      sent_count: sentCount,
      push_sent_count: pushSentCount,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      released_count: unclaimed.length,
      promoted_count: toPromote.length,
      sent_count: sentCount,
      push_sent_count: pushSentCount,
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
  const existingNextId =
    freeroll.recurrence_rule?.next_spawned_freeroll_id ||
    settings.recurring?.next_spawned_freeroll_id ||
    settings.next_spawned_freeroll_id ||
    null;

  if (existingNextId) {
    const { data: existingNext, error: existingNextErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', existingNextId)
      .eq('venue_id', freeroll.venue_id)
      .maybeSingle();

    if (existingNextErr) {
      console.warn('[freerolls/operations] rollover_next lookup warning:', existingNextErr.message);
    }

    return res.status(200).json({
      success: true,
      data: {
        already_spawned: true,
        next_freeroll_id: existingNextId,
        freeroll: existingNext
          ? { ...existingNext, settings: normalizeFreerollSettings(existingNext.settings) }
          : null,
        rollover_seeded_count: 0,
        excluded_blocked_count: 0,
      },
    });
  }

  // Run fail-closed self-exclusion lookup BEFORE inserting the new freeroll row.
  let excludedSet = null;
  if (settings.hour_rollover?.enabled) {
    try {
      const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
      excludedSet = new Set(excludedIds.map((id) => String(id)));
    } catch (exErr) {
      console.warn('[freerolls/operations] rollover self-exclusion lookup unavailable:', exErr?.message || exErr);
      return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    }
  }

  const cadence = settings.recurring?.cadence || freeroll.qualification_period || 'weekly';
  const nextScheduledDate =
    req.body?.scheduled_date ||
    computeNextScheduledLocal(scheduleRuleForCadence(cadence), new Date());

  const clonedSettings = {
    ...settings,
    linked_tournament_id: null,
    recurring: {
      ...settings.recurring,
      cadence,
      next_spawned_freeroll_id: null,
    },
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
  if (created?.id && settings.hour_rollover?.enabled && excludedSet) {
    const sourceQuals = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
    const nowIso = new Date().toISOString();
    const { rows: rolloverRows, excludedCount } = buildRolloverRows({
      created, source: freeroll, qualifications: sourceQuals, config: settings.hour_rollover, excludedSet, nowIso,
    });
    excludedBlockedCount = excludedCount;

    if (rolloverRows.length > 0) {
      const { error: rollErr } = await supabase
        .from('commander_freeroll_qualifications')
        .insert(rolloverRows);
      if (rollErr) throw rollErr;
      rolloverSeededCount = rolloverRows.length;
    }
  }

  if (created?.id) {
    const parentUpdatedSettings = {
      ...settings,
      next_spawned_freeroll_id: created.id,
      recurring: {
        ...settings.recurring,
        cadence,
        next_spawned_freeroll_id: created.id,
      },
    };
    const { error: parentStampErr } = await supabase
      .from('commander_freerolls')
      .update({
        settings: parentUpdatedSettings,
        updated_at: new Date().toISOString(),
      })
      .eq('id', freeroll.id)
      .eq('venue_id', freeroll.venue_id);
    if (parentStampErr) {
      console.warn('[freerolls/operations] rollover_next parent stamp warning:', parentStampErr.message);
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

async function handleSyncTournamentResults(req, res, supabase, freeroll, guard) {
  const settings = normalizeFreerollSettings(freeroll.settings);
  const tournamentId = settings.linked_tournament_id || null;
  if (!tournamentId) {
    return sendError(res, 400, 'TOURNAMENT_NOT_LINKED', 'Link A Tournament Before Syncing Results');
  }

  const refError = await verifyVenueOwnedFreerollRefs(supabase, freeroll.venue_id, {
    linkedTournamentId: tournamentId,
  });
  if (refError) {
    return sendError(res, refError.status, refError.code, refError.message);
  }

  const entries = [];
  const pageSize = 500;
  for (let from = 0; from < 5000; from += pageSize) {
    const { data: page, error: entryErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, finish_position, payout_amount, payout_position, status')
      .eq('tournament_id', tournamentId)
      .range(from, from + pageSize - 1);
    if (entryErr) throw entryErr;
    const list = page || [];
    entries.push(...list);
    if (list.length < pageSize) break;
  }

  const paidEntries = entries
    .filter((e) => Number(e.payout_amount) > 0)
    .sort((a, b) => {
      const posA = Number(a.finish_position ?? a.payout_position) || 999999;
      const posB = Number(b.finish_position ?? b.payout_position) || 999999;
      if (posA !== posB) return posA - posB;
      return (Number(b.payout_amount) || 0) - (Number(a.payout_amount) || 0);
    });

  const winners = paidEntries.map((e, idx) => ({
    entry_id: e.id,
    player_id: e.player_id || null,
    player_name: e.player_name || 'Winner',
    finish_position: Number(e.finish_position ?? e.payout_position) || idx + 1,
    payout_amount: Math.round((Number(e.payout_amount) + Number.EPSILON) * 100) / 100,
  }));

  const completedPayoutTotal =
    Math.round(
      (winners.reduce((sum, w) => sum + (Number(w.payout_amount) || 0), 0) + Number.EPSILON) * 100
    ) / 100;

  const thresh1099 = Math.max(0, Number(settings.tax_reporting?.flag_1099_threshold ?? 600));
  const threshW2g = Math.max(0, Number(settings.tax_reporting?.flag_w2g_threshold ?? 5000));
  const taxFlaggedWinners = winners
    .filter((w) => w.payout_amount >= thresh1099)
    .map((w) => ({
      ...w,
      form_type: w.payout_amount >= threshW2g ? 'W-2G' : '1099-MISC',
      withholding_required: w.payout_amount >= threshW2g,
    }));

  const promoPoolKey =
    String(freeroll.promo_fund_pool_key || settings.progressive_pool?.promo_fund_pool_key || '').trim();
  // Debiting a promo fund is a ledger post: same rule as /promotions/jackpot-ledger (jackpot.ledger_post).
  if (promoPoolKey && completedPayoutTotal > 0) {
    if (isReservedJackpotPoolKey(promoPoolKey)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Freeroll Promo Fund Cannot Be A Jackpot Pool');
    }
    if (denyUnlessRole(res, guard, OWNER_MANAGER_ADMIN, 'Posting A Freeroll Payout To The Promo Fund Ledger')) return;
  }
  const nowIso = new Date().toISOString();
  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({
      status: 'completed',
      completed_payout_total: completedPayoutTotal,
      completed_winners: winners,
      updated_at: nowIso,
    })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  let promoLedgerDebited = false;
  if (promoPoolKey && completedPayoutTotal > 0) {
    const ledgerRes = await recordPromoLedgerEntry(supabase, {
      venueId: freeroll.venue_id,
      poolKey: promoPoolKey,
      entryType: 'payout',
      amountDollars: completedPayoutTotal,
      notes: `Freeroll Payout: ${freeroll.name}`,
      createdBy: guard?.display_name || guard?.role || 'Staff',
      idempotencyKey: `freeroll-payout-${freeroll.id}`,
    });
    promoLedgerDebited = Boolean(ledgerRes.recorded);
  }

  let feederAdvancement = null;
  const autoFeederTargetId =
    freeroll.feeder_target_freeroll_id ||
    (settings.feeder_ladder?.enabled ? settings.feeder_ladder?.target_freeroll_id : null);
  if (autoFeederTargetId && winners.length > 0) {
    feederAdvancement = await advanceTopFinishersToFeeder({
      supabase,
      freeroll,
      winners,
      guard,
      req,
    });
  }

  await safeAudit('freeroll_sync_tournament_results', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      tournament_id: tournamentId,
      winners_count: winners.length,
      completed_payout_total: completedPayoutTotal,
      tax_flagged_count: taxFlaggedWinners.length,
      promo_fund_pool_key: promoPoolKey || null,
      promo_ledger_debited: promoLedgerDebited,
      feeder_advanced_count: feederAdvancement?.advanced_count || 0,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      completed_payout_total: completedPayoutTotal,
      winners,
      tax_flagged_winners: taxFlaggedWinners,
      promo_ledger_debited: promoLedgerDebited,
      ...(feederAdvancement ? { feeder_advancement: feederAdvancement } : {}),
    },
  });
}

async function handleMergeFlights(req, res, supabase, freeroll, guard) {
  const rawIds = req.body?.source_flight_ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 10) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Provide Between 1 And 10 source_flight_ids');
  }
  const sourceFlightIds = Array.from(
    new Set(
      rawIds.filter(
        (id) => typeof id === 'string' && UUID_RE.test(id) && String(id) !== String(freeroll.id)
      )
    )
  );
  if (sourceFlightIds.length === 0) {
    return sendError(res, 400, 'INVALID_ID', 'Valid Distinct source_flight_ids UUIDs Required');
  }

  const { data: flights, error: flightErr } = await supabase
    .from('commander_freerolls')
    .select('id, venue_id, name')
    .in('id', sourceFlightIds)
    .limit(20);
  if (flightErr) throw flightErr;

  const flightList = flights || [];
  if (flightList.length !== sourceFlightIds.length) {
    return sendError(res, 404, 'NOT_FOUND', 'One Or More Source Flights Were Not Found');
  }
  const expectedVenueId = parseInt(freeroll.venue_id, 10);
  for (const fl of flightList) {
    if (parseInt(fl.venue_id, 10) !== expectedVenueId) {
      return sendError(res, 403, 'FORBIDDEN', 'All Source Flights Must Belong To This Venue');
    }
  }

  // Fail-closed self-exclusion lookup before consolidating Day 2 qualifiers.
  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set(excludedIds.map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] merge_flights self-exclusion unavailable:', exErr?.message || exErr);
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
  }

  const flightRows = [];
  const pageSize = 500;
  for (let from = 0; from < 5000; from += pageSize) {
    const { data: page, error: qErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('id, freeroll_id, player_id, player_name, bagged_chips, starting_chips, tier_label, is_qualified')
      .in('freeroll_id', sourceFlightIds)
      .eq('is_qualified', true)
      .range(from, from + pageSize - 1);
    if (qErr) throw qErr;
    const list = page || [];
    flightRows.push(...list);
    if (list.length < pageSize) break;
  }

  let excludedBlockedCount = 0;
  const eligibleRows = [];
  for (const r of flightRows) {
    if (r.player_id && excludedSet.has(String(r.player_id))) {
      excludedBlockedCount += 1;
      continue;
    }
    eligibleRows.push(r);
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  const mergeMode = settings.multi_flight?.mode || 'best_stack_forward';
  const multiBagBonusAmount = Number(settings.multi_flight?.multi_bag_bonus_amount) || 0;
  const merged = computeMultiFlightBagMerge(eligibleRows, mergeMode, multiBagBonusAmount);

  const nowIso = new Date().toISOString();
  const upsertWithId = [];
  const insertWalkIns = [];

  for (let i = 0; i < merged.length; i += 1) {
    const m = merged[i];
    const rowPayload = {
      freeroll_id: freeroll.id,
      player_id: m.player_id || null,
      player_name: m.player_name || 'Flight Qualifier',
      bagged_chips: m.best_bag,
      starting_chips: m.best_bag,
      bonus_chips: m.multi_bag_bonus || 0,
      source_flight_id: m.source_flight_id || null,
      double_qual_count: m.bags_count || 1,
      tier_label: m.tier_label || 'Day 2 Bag',
      seat_priority: i + 1,
      is_qualified: true,
      is_alternate: false,
      qualified_at: nowIso,
      updated_at: nowIso,
    };
    if (m.player_id) {
      upsertWithId.push(rowPayload);
    } else {
      insertWalkIns.push(rowPayload);
    }
  }

  if (upsertWithId.length > 0) {
    const { error: upErr } = await supabase
      .from('commander_freeroll_qualifications')
      .upsert(upsertWithId, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });
    if (upErr) throw upErr;
  }
  if (insertWalkIns.length > 0) {
    const { error: insErr } = await supabase
      .from('commander_freeroll_qualifications')
      .insert(insertWalkIns);
    if (insErr) throw insErr;
  }

  await safeAudit('freeroll_merge_flights', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      source_flight_ids: sourceFlightIds,
      merged_count: merged.length,
      multi_bag_count: merged.filter((m) => m.bags_count > 1).length,
      excluded_blocked_count: excludedBlockedCount,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      merged_count: merged.length,
      multi_bag_count: merged.filter((m) => m.bags_count > 1).length,
      excluded_blocked_count: excludedBlockedCount,
      qualifiers: merged,
    },
  });
}

async function handleLinkPromoFund(req, res, supabase, freeroll, guard) {
  if (denyUnlessRole(res, guard, OWNER_MANAGER_ADMIN, 'Linking Or Posting To A Freeroll Promo Fund')) return;
  const rawKey = req.body?.promo_fund_pool_key;
  const poolKey = rawKey === null || rawKey === undefined ? '' : String(rawKey).trim();
  if (poolKey.length > 80) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Promo Fund Pool Key Must Be 80 Characters Or Fewer');
  }
  if (poolKey && !/^[a-zA-Z0-9_:-]{1,80}$/.test(poolKey)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Promo Fund Pool Key Contains Invalid Characters');
  }
  if (poolKey && isReservedJackpotPoolKey(poolKey)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Freeroll Promo Fund Cannot Be A Jackpot Pool');
  }

  const rawAccrual = req.body?.accrual_amount;
  let accrualAmount = 0;
  if (rawAccrual !== undefined && rawAccrual !== null && rawAccrual !== '') {
    accrualAmount = Number(rawAccrual);
    if (!Number.isFinite(accrualAmount) || accrualAmount < 0 || accrualAmount > 10000000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Accrual Amount Must Be Between 0 And 10,000,000');
    }
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  const updatedSettings = {
    ...settings,
    progressive_pool: {
      ...settings.progressive_pool,
      promo_fund_pool_key: poolKey,
    },
  };
  const nowIso = new Date().toISOString();

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({
      promo_fund_pool_key: poolKey || null,
      settings: updatedSettings,
      updated_at: nowIso,
    })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  let accrualRecorded = false;
  if (poolKey && accrualAmount > 0) {
    const idempKey = req.body?.idempotency_key
      ? String(req.body.idempotency_key).trim().slice(0, 120)
      : null;
    const ledgerRes = await recordPromoLedgerEntry(supabase, {
      venueId: freeroll.venue_id,
      poolKey,
      entryType: 'drop',
      amountDollars: accrualAmount,
      notes: req.body?.notes ? String(req.body.notes).trim() : `Freeroll Promo Accrual: ${freeroll.name}`,
      createdBy: guard?.display_name || guard?.role || 'Staff',
      idempotencyKey: idempKey,
    });
    accrualRecorded = Boolean(ledgerRes.recorded);
  }

  await safeAudit('freeroll_link_promo_fund', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      promo_fund_pool_key: poolKey || null,
      accrual_amount: accrualAmount,
      accrual_recorded: accrualRecorded,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      promo_fund_pool_key: poolKey || null,
      accrual_recorded: accrualRecorded,
    },
  });
}

function normalizeDayEndBagMap(rawDayEndCounts) {
  const byEntryId = new Map();
  const byName = new Map();
  if (Array.isArray(rawDayEndCounts)) {
    for (const row of rawDayEndCounts) {
      const chips = Math.max(0, Math.round(Number(row?.chips ?? row?.chip_count) || 0));
      if (chips <= 0) continue;
      if (row?.entry_id) byEntryId.set(String(row.entry_id), chips);
      const nameKey = String(row?.player_name || '').trim().toLowerCase();
      if (nameKey) byName.set(nameKey, Math.max(byName.get(nameKey) || 0, chips));
    }
  } else if (rawDayEndCounts && typeof rawDayEndCounts === 'object') {
    for (const [entryKey, val] of Object.entries(rawDayEndCounts)) {
      const chips = Math.max(
        0,
        Math.round(Number(typeof val === 'object' ? val?.chips ?? val?.chip_count : val) || 0)
      );
      if (chips <= 0) continue;
      byEntryId.set(String(entryKey), chips);
      const nameKey = String(val?.player_name || '').trim().toLowerCase();
      if (nameKey) byName.set(nameKey, Math.max(byName.get(nameKey) || 0, chips));
    }
  }
  return { byEntryId, byName };
}

async function handleSyncDay1Bags(req, res, supabase, freeroll, guard) {
  const settings = normalizeFreerollSettings(freeroll.settings);
  const tournamentId = req.body?.tournament_id || settings.linked_tournament_id || null;
  if (!tournamentId) {
    return sendError(res, 400, 'TOURNAMENT_NOT_LINKED', 'Link A Tournament Before Syncing Day 1 Chip Bags');
  }

  const refError = await verifyVenueOwnedFreerollRefs(supabase, freeroll.venue_id, {
    linkedTournamentId: tournamentId,
  });
  if (refError) {
    return sendError(res, refError.status, refError.code, refError.message);
  }

  const { data: tournament, error: tErr } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, status, day_end_chip_counts')
    .eq('id', tournamentId)
    .eq('venue_id', freeroll.venue_id)
    .maybeSingle();
  if (tErr) throw tErr;
  if (!tournament) {
    return sendError(res, 404, 'TOURNAMENT_NOT_FOUND', 'Linked Tournament Not Found');
  }

  const entries = [];
  const pageSize = 500;
  for (let from = 0; from < 5000; from += pageSize) {
    const { data: page, error: entryErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, status, current_chips, metadata')
      .eq('tournament_id', tournamentId)
      .range(from, from + pageSize - 1);
    if (entryErr) throw entryErr;
    const list = page || [];
    entries.push(...list);
    if (list.length < pageSize) break;
  }

  const { byEntryId: dayEndByEntry, byName: dayEndByName } = normalizeDayEndBagMap(
    tournament.day_end_chip_counts
  );

  const bagByEntryId = new Map(dayEndByEntry);
  const bagByQualId = new Map();
  const bagByPlayerId = new Map();
  const bagByName = new Map(dayEndByName);

  for (const e of entries) {
    if (!e || e.status === 'cancelled' || e.status === 'eliminated') continue;
    const entryId = String(e.id || '');
    const explicitDayEnd = entryId ? dayEndByEntry.get(entryId) : undefined;
    const metaBag = Number(e?.metadata?.bagged_chips);
    const liveChips = Number(e.current_chips);
    const resolvedChips =
      explicitDayEnd !== undefined
        ? explicitDayEnd
        : Number.isFinite(metaBag) && metaBag > 0
          ? Math.round(metaBag)
          : Number.isFinite(liveChips) && liveChips > 0
            ? Math.round(liveChips)
            : 0;

    if (resolvedChips <= 0) continue;
    if (entryId) bagByEntryId.set(entryId, resolvedChips);
    if (e?.metadata?.qualification_id) {
      const qid = String(e.metadata.qualification_id);
      bagByQualId.set(qid, Math.max(bagByQualId.get(qid) || 0, resolvedChips));
    }
    if (e.player_id) {
      const pid = String(e.player_id);
      bagByPlayerId.set(pid, Math.max(bagByPlayerId.get(pid) || 0, resolvedChips));
    }
    const nameKey = String(e.player_name || '').trim().toLowerCase();
    if (nameKey) {
      bagByName.set(nameKey, Math.max(bagByName.get(nameKey) || 0, resolvedChips));
    }
  }

  const qualifications = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
  const nowIso = new Date().toISOString();
  const syncedPlayers = [];
  let totalBaggedChips = 0;

  for (const q of qualifications) {
    const qId = String(q.id);
    const seededId = q.seeded_entry_id ? String(q.seeded_entry_id) : null;
    const pid = q.player_id ? String(q.player_id) : null;
    const nameKey = String(q.player_name || '').trim().toLowerCase();

    let baggedChips = 0;
    if (seededId && bagByEntryId.has(seededId)) {
      baggedChips = bagByEntryId.get(seededId);
    } else if (bagByQualId.has(qId)) {
      baggedChips = bagByQualId.get(qId);
    } else if (pid && bagByPlayerId.has(pid)) {
      baggedChips = bagByPlayerId.get(pid);
    } else if (!pid && nameKey && bagByName.has(nameKey)) {
      baggedChips = bagByName.get(nameKey);
    }

    if (baggedChips <= 0) continue;

    const { error: updErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        bagged_chips: baggedChips,
        updated_at: nowIso,
      })
      .eq('id', q.id)
      .eq('freeroll_id', freeroll.id);
    if (updErr) throw updErr;

    totalBaggedChips += baggedChips;
    syncedPlayers.push({
      qualification_id: q.id,
      player_id: q.player_id || null,
      player_name: q.player_name || 'Qualifier',
      bagged_chips: baggedChips,
    });
  }

  await safeAudit('freeroll_sync_day1_bags', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      tournament_id: tournamentId,
      synced_count: syncedPlayers.length,
      total_bagged_chips: totalBaggedChips,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_sync_day1_bags',
      targetType: 'commander_freerolls',
      targetId: freeroll.id,
      targetName: freeroll.name || 'Freeroll',
      message: `Synced ${syncedPlayers.length} Day 1 Chip Bag(s) For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        tournament_id: tournamentId,
        synced_count: syncedPlayers.length,
        total_bagged_chips: totalBaggedChips,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      tournament_id: tournamentId,
      synced_count: syncedPlayers.length,
      total_bagged_chips: totalBaggedChips,
      synced_players: syncedPlayers,
    },
  });
}

async function handleRecordFinalTableChop(req, res, supabase, freeroll, guard) {
  if (denyUnlessRole(res, guard, FINAL_TABLE_CHOP_ROLES, 'Approving Final Table Chop Payouts')) return;

  if (freeroll.status === 'cancelled') {
    return sendError(res, 409, 'UNAVAILABLE', 'Cannot Record Final Table Chop On A Cancelled Freeroll');
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  if (settings.payout_config?.chop_policy === 'no_chops' && !req.body?.override_no_chop_policy) {
    return sendError(
      res,
      409,
      'CHOP_NOT_PERMITTED',
      'House Rules For This Freeroll Prohibit Final Table Chops'
    );
  }

  const rawPlayers = req.body?.remaining_players ?? req.body?.players;
  if (!Array.isArray(rawPlayers) || rawPlayers.length < 2 || rawPlayers.length > 10) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'Final Table Chop Requires Between 2 And 10 Remaining Players'
    );
  }

  for (const p of rawPlayers) {
    const rawChips = p?.chips ?? p?.current_chips ?? p?.stack ?? p?.bagged_chips ?? 0;
    const c = Number(rawChips);
    if (!Number.isFinite(c) || c < 0 || c > 1000000000) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Each Remaining Player Must Have A Valid Non-Negative Chip Stack');
    }
  }

  let remainingPayouts = req.body?.remaining_payouts;
  if (Array.isArray(remainingPayouts) && remainingPayouts.length > 0) {
    for (const rp of remainingPayouts) {
      const amt = rp && typeof rp === 'object' ? Number(rp.amount ?? rp.payout) : Number(rp);
      if (!Number.isFinite(amt) || amt < 0 || amt > 10000000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Remaining Payout Amounts Must Be Between 0 And 10,000,000');
      }
    }
  } else {
    const prog = computeProgressivePool(freeroll, 0);
    const effectivePool = prog.enabled
      ? prog.effectivePrizePool
      : Math.max(0, (Number(freeroll.prize_pool) || 0) + Math.max(0, Number(freeroll.progressive_pool_accrued) || 0));
    const fullBreakdown = computePayoutBreakdown(effectivePool, settings.payout_config);
    remainingPayouts = fullBreakdown.slice(0, rawPlayers.length);
  }

  const chopResult = computeFreerollChop({
    remainingPlayers: rawPlayers,
    remainingPayouts,
    method: req.body?.method || 'icm',
    taxConfig: settings.tax_reporting,
    guaranteeFloor: Boolean(req.body?.guarantee_floor),
    capFirstPlace: Boolean(req.body?.cap_first_place),
  });

  if (chopResult.totalPool <= 0) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Remaining Chop Prize Pool Must Be Greater Than Zero');
  }

  const shouldDebitPromo = Boolean(req.body?.debit_promo_fund);
  const promoPoolKey = String(
    req.body?.promo_fund_pool_key ||
      freeroll.promo_fund_pool_key ||
      settings.progressive_pool?.promo_fund_pool_key ||
      ''
  ).trim();

  if (shouldDebitPromo && promoPoolKey) {
    if (isReservedJackpotPoolKey(promoPoolKey)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Freeroll Promo Fund Cannot Be A Jackpot Pool');
    }
    if (denyUnlessRole(res, guard, OWNER_MANAGER_ADMIN, 'Posting A Freeroll Chop Payout To The Promo Fund Ledger')) {
      return;
    }
  }

  const nowIso = new Date().toISOString();
  const completedWinners = chopResult.payouts.map((p) => ({
    finish_position: p.finish_position,
    player_id: p.player_id || null,
    player_name: p.player_name,
    qualification_id: p.qualification_id || null,
    entry_id: p.entry_id || null,
    chips: p.chips,
    payout_amount: p.payout_amount,
    chop_method: chopResult.method,
    requires_1099: p.requires1099,
    requires_w2g: p.requiresW2g,
    tax_form: p.tax_form,
  }));

  const chopAgreement = {
    method: chopResult.method,
    agreed_at: nowIso,
    approved_by: guard?.id || null,
    approved_by_name: guard?.display_name || guard?.role || 'Manager',
    total_pool: chopResult.totalPool,
    total_chips: chopResult.totalChips,
    remainder_distributed: chopResult.remainderDistributed,
    has_1099: chopResult.has1099,
    has_w2g: chopResult.hasW2g,
    notes: req.body?.notes ? String(req.body.notes).trim().slice(0, 500) : null,
    allocations: chopResult.payouts,
  };

  const updatePatch = {
    chop_agreement: chopAgreement,
    completed_winners: completedWinners,
    completed_payout_total: chopResult.totalPool,
    ...(req.body?.close_freeroll !== false ? { status: 'completed' } : {}),
    updated_at: nowIso,
  };

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update(updatePatch)
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  let promoLedgerDebited = false;
  if (shouldDebitPromo && promoPoolKey && chopResult.totalPool > 0) {
    const ledgerRes = await recordPromoLedgerEntry(supabase, {
      venueId: freeroll.venue_id,
      poolKey: promoPoolKey,
      entryType: 'payout',
      amountDollars: chopResult.totalPool,
      notes: `Freeroll Final Table Chop (${chopResult.method.toUpperCase()}): ${freeroll.name}`,
      createdBy: guard?.display_name || guard?.role || 'Manager',
      idempotencyKey: `freeroll-payout-${freeroll.id}`,
    });
    promoLedgerDebited = Boolean(ledgerRes.recorded);
  }

  let feederAdvancement = null;
  const autoFeederTargetId =
    freeroll.feeder_target_freeroll_id ||
    (settings.feeder_ladder?.enabled ? settings.feeder_ladder?.target_freeroll_id : null);
  if (autoFeederTargetId && completedWinners.length > 0) {
    feederAdvancement = await advanceTopFinishersToFeeder({
      supabase,
      freeroll,
      winners: completedWinners,
      guard,
      req,
    });
  }

  const taxFlaggedWinners = chopResult.payouts.filter((p) => p.requires1099 || p.requiresW2g);

  await safeAudit('freeroll_record_final_table_chop', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      method: chopResult.method,
      players_count: chopResult.payouts.length,
      completed_payout_total: chopResult.totalPool,
      tax_flagged_count: taxFlaggedWinners.length,
      promo_fund_pool_key: shouldDebitPromo && promoPoolKey ? promoPoolKey : null,
      promo_ledger_debited: promoLedgerDebited,
      feeder_advanced_count: feederAdvancement?.advanced_count || 0,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_record_final_table_chop',
      targetType: 'commander_freerolls',
      targetId: freeroll.id,
      targetName: freeroll.name || 'Freeroll',
      message: `Recorded ${chopResult.method.toUpperCase()} Final Table Chop ($${chopResult.totalPool.toLocaleString('en-US')}) For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        method: chopResult.method,
        players_count: chopResult.payouts.length,
        completed_payout_total: chopResult.totalPool,
        tax_flagged_count: taxFlaggedWinners.length,
        promo_ledger_debited: promoLedgerDebited,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      chop_agreement: chopAgreement,
      chop: chopResult,
      completed_winners: completedWinners,
      completed_payout_total: chopResult.totalPool,
      tax_flagged_winners: taxFlaggedWinners,
      promo_ledger_debited: promoLedgerDebited,
      ...(feederAdvancement ? { feeder_advancement: feederAdvancement } : {}),
    },
  });
}

async function advanceTopFinishersToFeeder({
  supabase,
  freeroll,
  winners = [],
  guard = null,
  req = null,
  targetFreerollIdOverride = null,
  topNOverride = null,
}) {
  const settings = normalizeFreerollSettings(freeroll.settings);
  const ladderCfg = settings.feeder_ladder || {};
  const targetFreerollId =
    targetFreerollIdOverride ||
    freeroll.feeder_target_freeroll_id ||
    (ladderCfg.enabled ? ladderCfg.target_freeroll_id : null);

  if (!targetFreerollId) {
    return {
      enabled: false,
      target_freeroll_id: null,
      advanced_count: 0,
      excluded_blocked_count: 0,
      advanced_players: [],
    };
  }

  if (typeof targetFreerollId !== 'string' || !UUID_RE.test(targetFreerollId)) {
    return {
      enabled: true,
      errorStatus: 400,
      errorCode: 'INVALID_ID',
      errorMessage: 'Valid Target Feeder Freeroll UUID Required',
    };
  }

  if (String(targetFreerollId) === String(freeroll.id)) {
    return {
      enabled: true,
      errorStatus: 400,
      errorCode: 'VALIDATION_ERROR',
      errorMessage: 'Feeder Target Freeroll Must Be Different From Source Freeroll',
    };
  }

  const { data: targetFr, error: targetErr } = await supabase
    .from('commander_freerolls')
    .select('id, venue_id, name, status, settings')
    .eq('id', targetFreerollId)
    .maybeSingle();
  if (targetErr) throw targetErr;
  if (!targetFr) {
    return {
      enabled: true,
      errorStatus: 404,
      errorCode: 'NOT_FOUND',
      errorMessage: 'Target Feeder Freeroll Not Found',
    };
  }
  if (parseInt(targetFr.venue_id, 10) !== parseInt(freeroll.venue_id, 10)) {
    return {
      enabled: true,
      errorStatus: 403,
      errorCode: 'FORBIDDEN',
      errorMessage: 'Target Feeder Freeroll Must Belong To The Same Venue',
    };
  }

  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set((excludedIds || []).map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] feeder self-exclusion lookup unavailable:', exErr?.message || exErr);
    return {
      enabled: true,
      errorStatus: 503,
      errorCode: 'EXCLUSION_CHECK_UNAVAILABLE',
      errorMessage: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    };
  }

  const topN = Math.max(1, Math.min(200, Number(topNOverride ?? ladderCfg.top_n_advance ?? 9) || 9));
  const advanceBonusChips = Math.max(0, Number(ladderCfg.advance_bonus_chips) || 0);
  const targetSettings = normalizeFreerollSettings(targetFr.settings);
  const targetBaseChips = Math.max(0, Number(targetSettings.stack_config?.base_chips) || 15000);

  const sortedWinners = [...(Array.isArray(winners) ? winners : [])]
    .sort((a, b) => (Number(a?.finish_position) || 999999) - (Number(b?.finish_position) || 999999))
    .slice(0, topN);

  const nowIso = new Date().toISOString();
  let excludedBlockedCount = 0;
  const upsertWithId = [];
  const insertWalkIns = [];
  const advancedPlayers = [];
  const advancedPlayerIds = [];

  for (let i = 0; i < sortedWinners.length; i += 1) {
    const w = sortedWinners[i];
    if (!w) continue;
    if (w.player_id && excludedSet.has(String(w.player_id))) {
      excludedBlockedCount += 1;
      continue;
    }

    const pos = Number(w.finish_position) || i + 1;
    const payload = {
      freeroll_id: targetFr.id,
      player_id: w.player_id || null,
      player_name: w.player_name || `Finisher #${pos}`,
      is_qualified: true,
      is_alternate: false,
      qualified_at: nowIso,
      starting_chips: targetBaseChips,
      bonus_chips: advanceBonusChips,
      tier_label: 'Feeder Qualifier',
      seat_priority: pos,
      notes: `Advanced (#${pos}) From ${freeroll.name || 'Feeder Freeroll'}`,
      updated_at: nowIso,
    };

    if (w.player_id) {
      upsertWithId.push(payload);
      advancedPlayerIds.push(w.player_id);
    } else {
      insertWalkIns.push(payload);
    }

    advancedPlayers.push({
      finish_position: pos,
      player_id: w.player_id || null,
      player_name: payload.player_name,
      advance_bonus_chips: advanceBonusChips,
    });
  }

  if (upsertWithId.length > 0) {
    const { error: upErr } = await supabase
      .from('commander_freeroll_qualifications')
      .upsert(upsertWithId, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });
    if (upErr) throw upErr;
  }

  if (insertWalkIns.length > 0) {
    const { error: insErr } = await supabase
      .from('commander_freeroll_qualifications')
      .insert(insertWalkIns);
    if (insErr) throw insErr;
  }

  if (advancedPlayerIds.length > 0) {
    const { error: markErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        advanced_to_freeroll_id: targetFr.id,
        updated_at: nowIso,
      })
      .eq('freeroll_id', freeroll.id)
      .in('player_id', advancedPlayerIds);
    if (markErr) {
      console.warn('[freerolls/operations] failed to stamp advanced_to_freeroll_id:', markErr.message || markErr);
    }
  }

  await safeAudit('freeroll_advance_feeder_seats', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: targetFr.id,
    targetName: targetFr.name || 'Target Freeroll',
    metadata: {
      source_freeroll_id: freeroll.id,
      target_freeroll_id: targetFr.id,
      top_n: topN,
      advanced_count: advancedPlayers.length,
      excluded_blocked_count: excludedBlockedCount,
      advance_bonus_chips: advanceBonusChips,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_advance_feeder_seats',
      targetType: 'commander_freerolls',
      targetId: targetFr.id,
      targetName: targetFr.name || 'Target Freeroll',
      message: `Advanced ${advancedPlayers.length} Finisher(s) From ${freeroll.name || 'Freeroll'} To ${targetFr.name || 'Target Freeroll'}`,
      metadata: {
        source_freeroll_id: freeroll.id,
        target_freeroll_id: targetFr.id,
        advanced_count: advancedPlayers.length,
        excluded_blocked_count: excludedBlockedCount,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return {
    enabled: true,
    target_freeroll_id: targetFr.id,
    target_freeroll_name: targetFr.name || null,
    advanced_count: advancedPlayers.length,
    excluded_blocked_count: excludedBlockedCount,
    advanced_players: advancedPlayers,
  };
}

async function handleAdvanceFeederSeats(req, res, supabase, freeroll, guard) {
  const targetOverride = req.body?.target_freeroll_id || null;
  const topNOverride =
    req.body?.top_n_advance !== undefined && req.body?.top_n_advance !== null
      ? Number(req.body.top_n_advance)
      : null;

  let winners = Array.isArray(req.body?.winners) && req.body.winners.length > 0
    ? req.body.winners
    : Array.isArray(freeroll.completed_winners) && freeroll.completed_winners.length > 0
      ? freeroll.completed_winners
      : [];

  if (winners.length === 0) {
    const quals = await loadAllQualificationsWithAttendance(supabase, freeroll.id);
    winners = quals
      .filter((q) => q.is_qualified && !q.is_alternate)
      .sort((a, b) => (Number(a.seat_priority) || 999999) - (Number(b.seat_priority) || 999999))
      .map((q, idx) => ({
        finish_position: idx + 1,
        player_id: q.player_id || null,
        player_name: q.player_name || `Qualifier #${idx + 1}`,
      }));
  }

  const result = await advanceTopFinishersToFeeder({
    supabase,
    freeroll,
    winners,
    guard,
    req,
    targetFreerollIdOverride: targetOverride,
    topNOverride,
  });

  if (result.errorStatus) {
    return sendError(res, result.errorStatus, result.errorCode, result.errorMessage);
  }
  if (!result.enabled) {
    return sendError(res, 400, 'FEEDER_NOT_CONFIGURED', 'Configure A Target Feeder Freeroll Before Advancing Seats');
  }

  return res.status(200).json({
    success: true,
    data: result,
  });
}

async function callNextWaitingAlternate({
  supabase,
  freeroll,
  guard,
  req,
  skippedIds = [],
  countdownMinutesOverride = null,
}) {
  let excludedSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
    excludedSet = new Set((excludedIds || []).map((id) => String(id)));
  } catch (exErr) {
    console.warn('[freerolls/operations] alternate call-up self-exclusion unavailable:', exErr?.message || exErr);
    return {
      errorStatus: 503,
      errorCode: 'EXCLUSION_CHECK_UNAVAILABLE',
      errorMessage: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    };
  }

  const { data: altRows, error: altErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select('id, freeroll_id, player_id, player_name, seat_priority, points_earned, hours_logged')
    .eq('freeroll_id', freeroll.id)
    .eq('is_alternate', true)
    .order('seat_priority', { ascending: true, nullsFirst: false })
    .order('points_earned', { ascending: false, nullsFirst: false })
    .order('hours_logged', { ascending: false, nullsFirst: false })
    .limit(100);
  if (altErr) throw altErr;

  const skippedSet = new Set((skippedIds || []).map((id) => String(id)));
  const eligible = (altRows || []).filter(
    (a) =>
      a &&
      !skippedSet.has(String(a.id)) &&
      !(a.player_id && excludedSet.has(String(a.player_id)))
  );

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const settings = normalizeFreerollSettings(freeroll.settings);
  const countdownMinutes = Math.max(
    1,
    Math.min(
      60,
      Number(countdownMinutesOverride ?? settings.alternate_callup?.claim_countdown_minutes ?? 5) || 5
    )
  );

  const nextAlt = eligible[0] || null;
  const nextState = nextAlt
    ? {
        active: true,
        qualification_id: nextAlt.id,
        player_id: nextAlt.player_id || null,
        player_name: nextAlt.player_name || 'Alternate',
        called_at: nowIso,
        expires_at: new Date(nowMs + countdownMinutes * 60000).toISOString(),
        claim_countdown_minutes: countdownMinutes,
        skipped_ids: Array.from(skippedSet),
      }
    : {
        active: false,
        qualification_id: null,
        player_id: null,
        player_name: null,
        called_at: null,
        expires_at: null,
        claim_countdown_minutes: countdownMinutes,
        skipped_ids: Array.from(skippedSet),
        updated_at: nowIso,
      };

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({
      alternate_call_state: nextState,
      updated_at: nowIso,
    })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  let notified = false;
  if (nextAlt && nextAlt.player_id) {
    const rsvpToken = createSignedRsvpToken({
      freerollId: freeroll.id,
      qualificationId: nextAlt.id,
      playerId: nextAlt.player_id,
      venueId: freeroll.venue_id,
      status: 'confirmed',
    });
    const actionUrl = buildRsvpDeepLink(rsvpToken);
    await deliverFreerollNotifications(
      supabase,
      [
        {
          venue_id: freeroll.venue_id,
          player_id: nextAlt.player_id,
          notification_type: 'promotion',
          channel: 'in_app',
          title: `Alternate Seat Open: ${freeroll.name}`,
          message: `You Are On The Clock For ${freeroll.name}! Report To The Podium Within ${countdownMinutes} Minutes To Claim Your Seat.`,
          status: 'sent',
          sent_at: nowIso,
          metadata: {
            kind: 'freeroll_alternate_callup',
            requested_type: 'freeroll_alternate_callup',
            freeroll_id: freeroll.id,
            qualification_id: nextAlt.id,
            expires_at: nextState.expires_at,
            action_url: actionUrl,
          },
        },
      ],
      {
        pushTag: 'freeroll-alternate-callup',
        smsEnabled: Boolean(settings?.alternate_callup?.auto_page_sms_push),
      }
    );
    notified = true;
  }

  return {
    alternate_call_state: nextState,
    called: nextAlt
      ? {
          qualification_id: nextAlt.id,
          player_id: nextAlt.player_id || null,
          player_name: nextAlt.player_name || 'Alternate',
        }
      : null,
    notified,
    remaining_alternates: Math.max(0, eligible.length - (nextAlt ? 1 : 0)),
  };
}

async function handleCallNextAlternate(req, res, supabase, freeroll, guard) {
  const prevState =
    freeroll.alternate_call_state && typeof freeroll.alternate_call_state === 'object'
      ? freeroll.alternate_call_state
      : {};
  const skippedIds =
    req.body?.reset_skipped === true
      ? []
      : Array.isArray(prevState.skipped_ids)
        ? prevState.skipped_ids
        : [];

  const result = await callNextWaitingAlternate({
    supabase,
    freeroll,
    guard,
    req,
    skippedIds,
    countdownMinutesOverride: req.body?.claim_countdown_minutes ?? null,
  });

  if (result.errorStatus) {
    return sendError(res, result.errorStatus, result.errorCode, result.errorMessage);
  }

  await safeAudit('freeroll_call_next_alternate', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      called_qualification_id: result.called?.qualification_id || null,
      called_player_name: result.called?.player_name || null,
      remaining_alternates: result.remaining_alternates,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_call_next_alternate',
      targetType: 'commander_freerolls',
      targetId: freeroll.id,
      targetName: freeroll.name || 'Freeroll',
      message: result.called
        ? `Called Alternate ${result.called.player_name} For ${freeroll.name || 'Freeroll'}`
        : `No Waiting Alternates Remaining For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        called_qualification_id: result.called?.qualification_id || null,
        remaining_alternates: result.remaining_alternates,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: result,
  });
}

async function handleClaimCalledAlternate(req, res, supabase, freeroll, guard) {
  const prevState =
    freeroll.alternate_call_state && typeof freeroll.alternate_call_state === 'object'
      ? freeroll.alternate_call_state
      : {};
  const activeQualId = prevState.qualification_id ? String(prevState.qualification_id) : null;
  const requestedQualId = req.body?.qualification_id ? String(req.body.qualification_id) : null;

  if (!prevState.active || !activeQualId) {
    return sendError(res, 409, 'NO_ACTIVE_CALL', 'No Active Alternate Call-Up To Claim');
  }
  if (requestedQualId && requestedQualId !== activeQualId) {
    return sendError(
      res,
      409,
      'CALL_MISMATCH',
      'Qualification ID Does Not Match The Currently Called Alternate'
    );
  }
  const qualId = activeQualId;

  // Fail-closed self-exclusion check before promoting called alternate
  let targetPlayerId = prevState.player_id || null;
  if (!targetPlayerId) {
    const { data: qRow, error: qLookupErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('id, player_id')
      .eq('id', qualId)
      .eq('freeroll_id', freeroll.id)
      .maybeSingle();
    if (qLookupErr) throw qLookupErr;
    targetPlayerId = qRow?.player_id || null;
  }
  if (targetPlayerId) {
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
  }

  const nowIso = new Date().toISOString();
  const { error: promErr } = await supabase
    .from('commander_freeroll_qualifications')
    .update({
      is_alternate: false,
      is_qualified: true,
      qualified_at: nowIso,
      rsvp_status: 'confirmed',
      rsvp_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', qualId)
    .eq('freeroll_id', freeroll.id)
    .eq('is_alternate', true);
  if (promErr) throw promErr;

  const nextState = {
    ...prevState,
    active: false,
    claimed_at: nowIso,
    claimed_qualification_id: qualId,
  };

  const { error: updErr } = await supabase
    .from('commander_freerolls')
    .update({
      alternate_call_state: nextState,
      updated_at: nowIso,
    })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (updErr) throw updErr;

  await safeAudit('freeroll_claim_called_alternate', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freeroll_qualifications',
    targetId: qualId,
    targetName: prevState.player_name || 'Alternate',
    metadata: {
      freeroll_id: freeroll.id,
      qualification_id: qualId,
      player_id: prevState.player_id || null,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_claim_called_alternate',
      targetType: 'commander_freeroll_qualifications',
      targetId: qualId,
      targetName: prevState.player_name || 'Alternate',
      message: `Promoted Called Alternate ${prevState.player_name || 'Player'} Into Active Seat For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        freeroll_id: freeroll.id,
        qualification_id: qualId,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      claimed_qualification_id: qualId,
      player_id: prevState.player_id || null,
      player_name: prevState.player_name || null,
      alternate_call_state: nextState,
    },
  });
}

async function handleExpireCalledAlternate(req, res, supabase, freeroll, guard) {
  const prevState =
    freeroll.alternate_call_state && typeof freeroll.alternate_call_state === 'object'
      ? freeroll.alternate_call_state
      : {};
  const skippedIds = Array.isArray(prevState.skipped_ids) ? [...prevState.skipped_ids] : [];
  const expiredQualId = req.body?.qualification_id || prevState.qualification_id || null;
  if (expiredQualId && !skippedIds.includes(String(expiredQualId))) {
    skippedIds.push(String(expiredQualId));
  }

  const result = await callNextWaitingAlternate({
    supabase,
    freeroll,
    guard,
    req,
    skippedIds,
    countdownMinutesOverride: req.body?.claim_countdown_minutes ?? null,
  });

  if (result.errorStatus) {
    return sendError(res, result.errorStatus, result.errorCode, result.errorMessage);
  }

  await safeAudit('freeroll_expire_called_alternate', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      expired_qualification_id: expiredQualId,
      next_called_qualification_id: result.called?.qualification_id || null,
      skipped_count: result.alternate_call_state?.skipped_ids?.length || 0,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_expire_called_alternate',
      targetType: 'commander_freerolls',
      targetId: freeroll.id,
      targetName: freeroll.name || 'Freeroll',
      message: result.called
        ? `Expired Alternate Call-Up And Called Next Alternate ${result.called.player_name}`
        : `Expired Alternate Call-Up With No Remaining Alternates For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        expired_qualification_id: expiredQualId,
        next_called_qualification_id: result.called?.qualification_id || null,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      expired_qualification_id: expiredQualId,
      ...result,
    },
  });
}

async function handleGenerateWinnerRecap(req, res, supabase, freeroll, guard) {
  const [venueRes, qualsRes, nextRes] = await Promise.all([
    supabase
      .from('poker_venues')
      .select('id, name, social_hub_page_id')
      .eq('id', freeroll.venue_id)
      .maybeSingle(),
    readAllPages(() =>
      supabase
        .from('commander_freeroll_qualifications')
        .select('id, hours_logged, is_qualified, is_alternate')
        .eq('freeroll_id', freeroll.id),
    ).then(
      (r) => ({ data: r.rows, error: null }),
      (error) => ({ data: null, error }),
    ),
    supabase
      .from('commander_freerolls')
      .select('id, name, scheduled_date, prize_pool')
      .eq('venue_id', freeroll.venue_id)
      .neq('id', freeroll.id)
      .in('status', ['upcoming', 'qualifying'])
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(1),
  ]);

  if (venueRes.error) {
    console.warn('[freerolls/operations] venue lookup warning for recap:', venueRes.error.message || venueRes.error);
  }
  if (qualsRes.error) {
    console.warn('[freerolls/operations] quals lookup warning for recap:', qualsRes.error.message || qualsRes.error);
  }
  if (nextRes.error) {
    console.warn('[freerolls/operations] next event lookup warning for recap:', nextRes.error.message || nextRes.error);
  }

  const venue = venueRes.data || null;
  const venuePageId = venue?.social_hub_page_id ? String(venue.social_hub_page_id).trim() : null;
  const requestedPageId =
    req.body?.page_id !== undefined && req.body?.page_id !== null && String(req.body.page_id).trim() !== ''
      ? String(req.body.page_id).trim()
      : null;
  if (requestedPageId && (!venuePageId || requestedPageId !== venuePageId)) {
    return sendError(res, 403, 'FORBIDDEN', 'Requested Social Page Does Not Belong To This Venue');
  }
  const qualList = Array.isArray(qualsRes.data) ? qualsRes.data : [];
  const nextEvent = Array.isArray(nextRes.data) && nextRes.data.length > 0 ? nextRes.data[0] : null;

  const computedHours = qualList.reduce((sum, r) => sum + (Number(r.hours_logged) || 0), 0);
  const totalHoursLogged =
    req.body?.total_hours_logged !== undefined && req.body?.total_hours_logged !== null
      ? Number(req.body.total_hours_logged) || 0
      : computedHours;
  const qualifiedField = qualList.filter((r) => r.is_qualified && !r.is_alternate).length;

  const winners =
    Array.isArray(req.body?.winners) && req.body.winners.length > 0
      ? req.body.winners
      : Array.isArray(freeroll.completed_winners)
        ? freeroll.completed_winners
        : [];

  const recap = buildWinnerSpotlightRecap({
    freeroll: {
      ...freeroll,
      total_field: qualifiedField || winners.length,
    },
    venueName: venue?.name || '',
    winners,
    chopAgreement: freeroll.chop_agreement || null,
    totalHoursLogged,
    nextEvent,
  });

  const nowIso = new Date().toISOString();
  const { error: saveErr } = await supabase
    .from('commander_freerolls')
    .update({
      winner_recap_payload: recap,
      updated_at: nowIso,
    })
    .eq('id', freeroll.id)
    .eq('venue_id', freeroll.venue_id);
  if (saveErr) throw saveErr;

  let socialDraftId = null;
  if (req.body?.queue_social_draft === true) {
    const pageId = venuePageId;
    if (pageId) {
      const { data: postRow, error: postErr } = await supabase
        .from('social_page_posts')
        .insert({
          page_id: pageId,
          author_id: guard?.user_id || guard?.id || null,
          content: recap.social_caption,
          content_type: 'text',
          post_type: 'announcement',
          is_approved: false,
          // Unapproved and for page admins only: the visibility CHECK has no 'draft'.
          visibility: 'admins',
          metadata: {
            source: 'freeroll_winner_recap',
            freeroll_id: freeroll.id,
            venue_id: freeroll.venue_id,
          },
        })
        .select('id')
        .maybeSingle();
      if (postErr) {
        console.warn('[freerolls/operations] social draft insert warning:', postErr.message || postErr);
      } else {
        socialDraftId = postRow?.id || null;
      }
    }
  }

  await safeAudit('freeroll_generate_winner_recap', {
    venueId: freeroll.venue_id,
    staffId: guard?.id || null,
    targetType: 'commander_freerolls',
    targetId: freeroll.id,
    targetName: freeroll.name || 'Freeroll',
    metadata: {
      champion_name: recap.champion_name,
      champion_payout: recap.champion_payout,
      social_draft_id: socialDraftId,
    },
    req,
  });

  try {
    await recordStaffAction({
      staff: guard,
      req,
      category: 'promotion',
      action: 'freeroll_generate_winner_recap',
      targetType: 'commander_freerolls',
      targetId: freeroll.id,
      targetName: freeroll.name || 'Freeroll',
      message: `Generated Winner Spotlight Recap For ${freeroll.name || 'Freeroll'}`,
      metadata: {
        champion_name: recap.champion_name,
        social_draft_id: socialDraftId,
      },
    });
  } catch {
    /* best-effort staff audit */
  }

  return res.status(200).json({
    success: true,
    data: {
      winner_recap_payload: recap,
      social_draft_id: socialDraftId,
    },
  });
}
