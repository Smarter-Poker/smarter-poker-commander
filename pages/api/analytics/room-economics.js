/**
 * Live Room Profitability, Rake/Seat-Hour Economics & VIP Win-Back Campaign API
 * GET  /api/commander/analytics/room-economics - Live room economics + VIP win-back preview
 * POST /api/commander/analytics/room-economics - Queue audited VIP win-back campaign
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  businessDateKey,
  businessDayStartISO,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  DEFAULT_ECONOMICS_ASSUMPTIONS,
  computeRoomEconomics,
  buildWinBackCampaign,
} from '../../../src/lib/commander/roomEconomics';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { runInBatches } from '../../../src/lib/commander/batchAsync';
import {
  getExcludedPlayerIdsForVenue,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  denyUnlessPermission,
  denyUnlessRole,
  hasPermission,
  hasRole,
  MANAGER_ROLES,
  SUPERVISOR_ROLES,
} from '../../../src/lib/commander/roleGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/room-economics');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseOptionalBoundedNumber(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function parseAssumptionsFromInput(input) {
  const src = input && typeof input === 'object' ? input : {};
  const avgRake = parseOptionalBoundedNumber(
    src.avg_rake_per_table_hour_usd ?? src.avgRakePerTableHourUsd,
    DEFAULT_ECONOMICS_ASSUMPTIONS.avgRakePerTableHourUsd,
    0,
    5000
  );
  const avgDealer = parseOptionalBoundedNumber(
    src.avg_dealer_hourly_cost_usd ?? src.avgDealerHourlyCostUsd,
    DEFAULT_ECONOMICS_ASSUMPTIONS.avgDealerHourlyCostUsd,
    0,
    1000
  );
  const floorOverhead = parseOptionalBoundedNumber(
    src.floor_overhead_hourly_usd ?? src.floorOverheadHourlyUsd,
    DEFAULT_ECONOMICS_ASSUMPTIONS.floorOverheadHourlyUsd,
    0,
    10000
  );
  const remainingHours = parseOptionalBoundedNumber(
    src.planned_remaining_hours ?? src.plannedRemainingHours,
    DEFAULT_ECONOMICS_ASSUMPTIONS.plannedRemainingHours,
    0,
    24
  );

  if (avgRake === null || avgDealer === null || floorOverhead === null || remainingHours === null) {
    return null;
  }

  return {
    avgRakePerTableHourUsd: avgRake,
    avgDealerHourlyCostUsd: avgDealer,
    floorOverheadHourlyUsd: floorOverhead,
    plannedRemainingHours: remainingHours,
  };
}

function computeElapsedBusinessHours(todayStartIso) {
  const startMs = todayStartIso ? new Date(todayStartIso).getTime() : NaN;
  if (!Number.isFinite(startMs)) return 4;
  const diffHours = (Date.now() - startMs) / 3600000;
  if (!Number.isFinite(diffHours) || diffHours <= 0) return 1;
  return Math.max(1, Math.min(24, Math.round(diffHours * 100) / 100));
}

async function resolveAuditActor(sb, staff) {
  let staffId = null;
  let userId = staff?.user_id || staff?.linked_user_id || null;
  if (staff?.id) {
    const { data: staffRow, error: staffErr } = await sb
      .from('commander_staff')
      .select('id')
      .eq('id', staff.id)
      .maybeSingle();
    if (staffErr) {
      console.error('[analytics/room-economics] Staff lookup error:', staffErr.message || staffErr);
    }
    if (staffRow?.id) {
      staffId = staffRow.id;
    } else if (!userId) {
      userId = staff.id;
    }
  }
  return { staffId, userId };
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? req.query?.venue_id
      : (req.body?.venue_id ?? req.query?.venue_id);
    const venueId = rawVenueId || staff.venue_id;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const now = new Date();
    const todayKey = businessDateKey(now, timeZone, rolloverHour);
    const todayStartIso = businessDayStartISO(now, timeZone, rolloverHour);

    if (req.method === 'GET') {
      // 2026-12-10 route audit (CMD-B): the room's revenue per table hour,
      // labor cost, margin, cage buy-in volume and the lapsed-member list
      // answered any staff session. The panel that reads this is on the
      // Analytics, Churn and Promotions pages: owner and manager, plus dual
      // rate and floor on Promotions. Anyone granted View Analytics also reads it.
      if (!hasRole(staff, SUPERVISOR_ROLES) && !hasPermission(staff, 'view_analytics')) {
        return res.status(403).json({ success: false, error: 'Room Economics Is Not Available For Your Role' });
      }
      return handleGetRoomEconomics(req, res, sb, {
        venueId,
        timeZone,
        todayKey,
        todayStartIso,
      });
    }

    return handleQueueWinBackCampaign(req, res, sb, {
      venueId,
      staff,
      timeZone,
      todayKey,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.error('[analytics/room-economics] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.error('[analytics/room-economics] Unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

async function handleGetRoomEconomics(req, res, sb, { venueId, timeZone, todayKey, todayStartIso }) {
  const assumptions = parseAssumptionsFromInput(req.query);
  if (!assumptions) {
    return res.status(400).json({ success: false, error: 'Invalid Economics Assumptions' });
  }

  const inactiveDaysMin = parseOptionalBoundedNumber(req.query?.inactive_days_min, 14, 1, 365);
  const lapsedDaysMin = parseOptionalBoundedNumber(req.query?.lapsed_days_min, 30, 1, 730);
  const vipMinHours = parseOptionalBoundedNumber(req.query?.vip_min_hours, 20, 0, 10000);
  const compOfferUsd = parseOptionalBoundedNumber(req.query?.comp_offer_usd, 25, 1, 5000);
  const maxBudgetUsd = parseOptionalBoundedNumber(req.query?.max_budget_usd, 2500, 0, 100000);

  if (
    inactiveDaysMin === null ||
    lapsedDaysMin === null ||
    vipMinHours === null ||
    compOfferUsd === null ||
    maxBudgetUsd === null
  ) {
    return res.status(400).json({ success: false, error: 'Invalid Win-Back Parameters' });
  }

  const paged = (build) => readAllPages(build, { maxRows: 50000 })
    .then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));
  const [gamesRes, cashRes, dealersRes, membersRes] = await Promise.all([
    sb
      .from('commander_games')
      .select('id, venue_id, table_id, game_type, stakes, status, current_players, max_players, started_at, settings')
      .eq('venue_id', venueId)
      .in('status', ['running', 'waiting']),
    paged(() => sb
      .from('commander_cash_transactions')
      .select('id, venue_id, type, amount, voided_at, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', todayStartIso)),
    sb
      .from('commander_dealers')
      .select('id, venue_id, name, current_status, is_active')
      .eq('venue_id', venueId)
      .neq('is_active', false),
    paged(() => sb
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, membership_tier, total_hours_played, total_visits, last_visit, notes')
      .eq('venue_id', venueId)),
  ]);

  if (gamesRes.error) {
    console.error('[analytics/room-economics] Games query error:', gamesRes.error.message || gamesRes.error);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }
  if (cashRes.error) {
    console.error('[analytics/room-economics] Cash transactions query error:', cashRes.error.message || cashRes.error);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }
  if (dealersRes.error) {
    console.error('[analytics/room-economics] Dealers query error:', dealersRes.error.message || dealersRes.error);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }
  if (membersRes.error) {
    console.error('[analytics/room-economics] Members query error:', membersRes.error.message || membersRes.error);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }

  let excludedIds;
  try {
    excludedIds = new Set(await getExcludedPlayerIdsForVenue(sb, venueId));
  } catch (exErr) {
    console.error('[analytics/room-economics] Self-exclusion lookup failed:', exErr?.message || exErr);
    return res.status(503).json({
      success: false,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    });
  }

  const games = Array.isArray(gamesRes.data) ? gamesRes.data : [];
  const cashTransactions = Array.isArray(cashRes.data) ? cashRes.data : [];
  const dealers = Array.isArray(dealersRes.data) ? dealersRes.data : [];
  const nowMs = Date.now();
  const members = (Array.isArray(membersRes.data) ? membersRes.data : []).filter((m) => {
    if (!m) return false;
    if (excludedIds.has(String(m.id))) return false;
    if (m.user_id && excludedIds.has(String(m.user_id))) return false;
    if (evaluateMemberExclusionRecord({ member: m, nowMs }).excluded) return false;
    return true;
  });

  const activeDealersCount = dealers.filter((d) => {
    const status = String(d?.current_status || '').trim().toLowerCase();
    return status === 'dealing' || status === 'active' || status === 'on_duty' || status === 'available';
  }).length || dealers.length;

  const hoursElapsed = computeElapsedBusinessHours(todayStartIso);

  const economics = computeRoomEconomics({
    games,
    cashTransactions,
    activeDealersCount,
    hoursElapsed,
    assumptions,
  });

  const winBackPreview = buildWinBackCampaign({
    members,
    inactiveDaysMin,
    lapsedDaysMin,
    vipMinHours,
    compOfferUsd,
    maxBudgetUsd,
  });

  return res.status(200).json({
    success: true,
    data: {
      economics,
      win_back_preview: winBackPreview,
      assumptions: economics.assumptions,
      business_date: todayKey,
      timezone: timeZone,
    },
  });
}

async function handleQueueWinBackCampaign(req, res, sb, { venueId, staff, timeZone, todayKey }) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || '').trim();

  if (action !== 'queue_win_back_campaign') {
    return res.status(400).json({ success: false, error: 'Unsupported Campaign Action' });
  }

  const compOfferUsd = parseOptionalBoundedNumber(body.comp_offer_usd, 25, 1, 5000);
  const inactiveDaysMin = parseOptionalBoundedNumber(body.inactive_days_min, 14, 1, 365);
  const lapsedDaysMin = parseOptionalBoundedNumber(body.lapsed_days_min, 30, 1, 730);
  const vipMinHours = parseOptionalBoundedNumber(body.vip_min_hours, 20, 0, 10000);
  const maxBudgetUsd = parseOptionalBoundedNumber(body.max_budget_usd, 2500, 0, 100000);

  if (
    compOfferUsd === null ||
    inactiveDaysMin === null ||
    lapsedDaysMin === null ||
    vipMinHours === null ||
    maxBudgetUsd === null
  ) {
    return res.status(400).json({ success: false, error: 'Invalid Win-Back Campaign Parameters' });
  }

  const issueComps = body.issue_comps !== false;

  // 2026-12-10 route audit: this action credits comp dollars to every
  // recipient (up to 5,000 each) and messages them, and any staff session
  // could send it. Issuing comps and messaging players are permissions the
  // staff page already defines; the campaign now needs the one it uses.
  const needed = issueComps && compOfferUsd > 0 ? 'issue_comps' : 'send_notifications';
  if (denyUnlessPermission(res, staff, needed, 'Queueing A Win-Back Campaign')) return;
  const { data: membersData, error: membersErr } = await readAllPages(
    () => sb
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, membership_tier, total_hours_played, total_visits, last_visit, notes, comp_balance, comp_lifetime_earned')
      .eq('venue_id', venueId),
    { maxRows: 50000 }
  ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));

  if (membersErr) {
    console.error('[analytics/room-economics] Members fetch for campaign failed:', membersErr.message || membersErr);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }

  let excludedIds;
  try {
    excludedIds = new Set(await getExcludedPlayerIdsForVenue(sb, venueId));
  } catch (exErr) {
    console.error('[analytics/room-economics] Self-exclusion lookup failed for campaign:', exErr?.message || exErr);
    return res.status(503).json({
      success: false,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    });
  }

  const nowMs = Date.now();
  const members = (Array.isArray(membersData) ? membersData : []).filter((m) => {
    if (!m) return false;
    if (isLawfullyErasedMember(m)) return false;
    if (excludedIds.has(String(m.id))) return false;
    if (m.user_id && excludedIds.has(String(m.user_id))) return false;
    if (evaluateMemberExclusionRecord({ member: m, nowMs }).excluded) return false;
    return true;
  });
  const memberById = new Map(members.map((m) => [String(m.id), m]));
  const campaign = buildWinBackCampaign({
    members,
    inactiveDaysMin,
    lapsedDaysMin,
    vipMinHours,
    compOfferUsd,
    maxBudgetUsd,
  });

  const campaignKey = `${venueId}:${todayKey}`;

  // Idempotency: check which members already received a win-back comp for this campaignKey today.
  const { data: existingTx, error: existingErr } = await readAllPages(
    () => sb
      .from('commander_comp_transactions')
      .select('id, metadata')
      .eq('venue_id', venueId)
      .eq('source_type', 'win_back_campaign')
      .eq('source_id', campaignKey),
    { maxRows: 50000 }
  ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));
  if (existingErr) {
    console.error('[analytics/room-economics] Existing win-back check failed:', existingErr.message || existingErr);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }
  const alreadyCredited = new Set(
    (existingTx || [])
      .map((row) => row?.metadata?.member_id)
      .filter(Boolean)
      .map(String)
  );

  let compsCredited = 0;
  let notificationsCreated = 0;
  let skippedDuplicate = 0;
  let totalCompAwardedUsd = 0;

  const eligibleRecipients = [];
  for (const recipient of campaign.recipients) {
    const mid = String(recipient.member_id || '');
    if (!mid) continue;
    if (alreadyCredited.has(mid)) {
      skippedDuplicate += 1;
      continue;
    }
    eligibleRecipients.push({ recipient, mid, memberRow: memberById.get(mid) || null });
  }

  const offerUsd = Number(campaign.comp_offer_usd) || 0;
  const compTxRowsToInsert = [];
  const notifRowsToInsert = [];

  const outcomes = await runInBatches(eligibleRecipients, 10, async ({ recipient, mid, memberRow }) => {
    const personalizedMsg = String(campaign.message_template || '')
      .replace(/\{\{first_name\}\}/gi, memberRow?.first_name || recipient.display_name || 'Player')
      .replace(/\{\{comp_offer\}\}/gi, `$${offerUsd}`);

    let compTxRow = null;
    if (issueComps && offerUsd > 0 && memberRow) {
      // 2026-12-10 route audit (CMD-I): this read the balance, added the
      // offer and wrote the sum back, with the once-per-day check done as a
      // read before it. Two submits (or a comp awarded at the desk in
      // between) lost or doubled money. The credit now goes through the
      // comp ledger's own atomic function, keyed once per member per
      // campaign day, so a repeat is a replay and the balance moves once.
      const { data: award, error: awardErr } = await sb.rpc('commander_txn_award_comp', {
        p_member_id: mid,
        p_venue_id: Number(venueId),
        p_log_amount: offerUsd,
        p_comp_delta: offerUsd,
        p_time_delta: 0,
        p_earned_delta: offerUsd,
        p_redeemed_delta: 0,
        p_type: 'award',
        p_reason: `VIP Win-Back Offer ($${offerUsd})`,
        p_authorized_by: staff?.display_name || staff?.name || 'Staff',
        p_authorized_pin: false,
        p_processed_by: staff?.id || null,
        p_comp_category: 'win_back',
        p_notes: `Win-Back Campaign ${campaignKey}`,
        p_idempotency_key: `win_back:${campaignKey}:${mid}`,
      });

      if (awardErr) {
        console.error('[analytics/room-economics] Member comp award failed:', mid, awardErr.message || awardErr);
        return { status: 'failed' };
      }
      if (award && award.replayed) {
        return { status: 'replayed' };
      }

      const after = Number(award?.member?.comp_balance);
      compTxRow = {
        venue_id: venueId,
        player_id: memberRow?.user_id || null,
        transaction_type: 'bonus',
        amount: offerUsd,
        balance_before: Number.isFinite(after) ? Math.round((after - offerUsd) * 100) / 100 : null,
        balance_after: Number.isFinite(after) ? after : null,
        source_type: 'win_back_campaign',
        source_id: campaignKey,
        description: `VIP Win-Back Offer ($${offerUsd})`,
        metadata: {
          member_id: mid,
          business_date: todayKey,
          segment: recipient.segment || null,
        },
      };
    }

    const notifRow = {
      venue_id: venueId,
      player_id: memberRow?.user_id || null,
      notification_type: 'promotion',
      channel: 'in_app',
      status: memberRow?.user_id ? 'sent' : 'pending',
      title: `VIP Win-Back Offer ($${offerUsd} Comp)`,
      message: personalizedMsg || `We miss you at the tables! Enjoy a $${offerUsd} comp offer on your next visit.`,
      metadata: {
        member_id: mid,
        campaign_key: campaignKey,
        business_date: todayKey,
        comp_offer_usd: offerUsd,
        segment: recipient.segment || null,
      },
    };
    return { status: 'ok', compTxRow, notifRow };
  });

  for (const outcome of outcomes) {
    if (outcome.status === 'replayed') {
      skippedDuplicate += 1;
      continue;
    }
    if (outcome.status !== 'ok') continue;
    if (outcome.compTxRow) {
      compTxRowsToInsert.push(outcome.compTxRow);
      compsCredited += 1;
      totalCompAwardedUsd = Math.round((totalCompAwardedUsd + offerUsd) * 100) / 100;
    }
    if (outcome.notifRow) {
      notifRowsToInsert.push(outcome.notifRow);
    }
  }

  const BULK_CHUNK_SIZE = 200;
  for (let i = 0; i < compTxRowsToInsert.length; i += BULK_CHUNK_SIZE) {
    const chunk = compTxRowsToInsert.slice(i, i + BULK_CHUNK_SIZE);
    const { error: txErr } = await sb.from('commander_comp_transactions').insert(chunk);
    if (txErr) {
      console.error('[analytics/room-economics] Bulk comp tx insert failed:', txErr.message || txErr);
    }
  }

  for (let i = 0; i < notifRowsToInsert.length; i += BULK_CHUNK_SIZE) {
    const chunk = notifRowsToInsert.slice(i, i + BULK_CHUNK_SIZE);
    const { error: notifErr } = await sb.from('commander_notifications').insert(chunk);
    if (notifErr) {
      console.error('[analytics/room-economics] Bulk notification insert failed:', notifErr.message || notifErr);
    } else {
      notificationsCreated += chunk.length;
    }
  }

  const { staffId, userId } = await resolveAuditActor(sb, staff);

  const { error: auditErr } = await sb.from('commander_audit_logs').insert({
    venue_id: venueId,
    staff_id: staffId,
    user_id: userId,
    actor_type: 'staff',
    actor_name: staff?.display_name || staff?.name || 'Floor Staff',
    action: 'vip_win_back_campaign_queued',
    action_category: normalizeAuditCategory('marketing'),
    target_type: 'win_back_campaign',
    target_id: campaignKey,
    target_name: `VIP Win-Back Campaign (${todayKey})`,
    status: 'success',
    metadata: {
      category_detail: 'marketing',
      delivery_status: notificationsCreated > 0 || compsCredited > 0 ? 'applied' : 'queued',
      business_date: todayKey,
      timezone: timeZone,
      comp_offer_usd: campaign.comp_offer_usd,
      inactive_days_min: campaign.inactive_days_min,
      lapsed_days_min: campaign.lapsed_days_min,
      vip_min_hours: campaign.vip_min_hours,
      max_budget_usd: campaign.max_budget_usd,
      total_targeted: campaign.total_targeted,
      at_risk_vip_count: campaign.at_risk_vip_count,
      lapsed_regular_count: campaign.lapsed_regular_count,
      estimated_budget_usd: campaign.estimated_budget_usd,
      comps_credited: compsCredited,
      total_comp_awarded_usd: totalCompAwardedUsd,
      notifications_created: notificationsCreated,
      skipped_duplicate: skippedDuplicate,
      recipient_ids: campaign.recipients.map((r) => r.member_id),
      message_template: campaign.message_template,
      staff_role: staff?.role || 'staff',
    },
  });

  if (auditErr) {
    console.error('[analytics/room-economics] Campaign audit log insert failed:', auditErr.message || auditErr);
    return res.status(500).json({ success: false, error: 'Database Error' });
  }

  return res.status(200).json({
    success: true,
    data: {
      queued: true,
      applied: compsCredited > 0 || notificationsCreated > 0,
      comps_credited: compsCredited,
      total_comp_awarded_usd: totalCompAwardedUsd,
      notifications_created: notificationsCreated,
      skipped_duplicate: skippedDuplicate,
      campaign,
      business_date: todayKey,
      timezone: timeZone,
    },
  });
}
