/**
 * Server reads for the Rewards Economics & Membership report and the owner
 * digest block (2026-12-14, Phase 5). Every list read is paged
 * (readAllPages, 1,000 rows a request, bounded by a ceiling that is reported
 * when reached); the membership and points totals are computed in the
 * database (commander_membership_economics, commander_reward_points_outstanding).
 */
import { readAllPages } from './pagedRead';
import {
  ANOMALY_DEFAULTS, summarizeEconomics, seatDiscountCostByTier, compMultiplierCostByTier,
  monthlyLiabilityRows, detectRewardAnomalies, summarizeTax1099Fmv, computePromoWindowRoi,
} from './rewardsEconomics';

export const ECONOMICS_ROW_LIMIT = 20000;
const DAY_MS = 24 * 3600 * 1000;

async function rpc(sb, name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}

function paged(buildQuery, maxRows = ECONOMICS_ROW_LIMIT) {
  return readAllPages(buildQuery, { maxRows });
}

async function readMembersByIds(sb, venueId, ids) {
  const map = new Map();
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await sb.from('commander_members')
      .select('id, membership_tier, membership_status, membership_expires')
      .eq('venue_id', venueId)
      .in('id', list.slice(i, i + 200))
      .limit(200);
    if (error) throw error;
    for (const m of data || []) map.set(m.id, m);
  }
  return map;
}

async function countExpiringSoon(sb, venueId, nowMs) {
  const { count, error } = await sb.from('commander_members')
    .select('id', { count: 'exact', head: true })
    .eq('venue_id', venueId)
    .eq('membership_status', 'active')
    .gt('membership_expires', new Date(nowMs).toISOString())
    .lte('membership_expires', new Date(nowMs + 7 * DAY_MS).toISOString());
  if (error) throw error;
  return count || 0;
}

/**
 * Everything the report shows for one venue and period.
 * @param {object} sb service-role client
 * @param {number} venueId
 * @param {{start: string, endInclusive: string, timeZone: string, nowMs?: number, full?: boolean}} window
 *   `full` false skips the liability months and perk costs (the owner digest).
 */
export async function gatherRewardsEconomics(sb, venueId, { start, endInclusive, timeZone, nowMs = Date.now(), full = true } = {}) {
  const vid = Number(venueId);
  const startMs = Date.parse(start);
  const endMs = Date.parse(endInclusive);
  const lookbackStart = new Date(Math.min(startMs, endMs - ANOMALY_DEFAULTS.lookbackDays * DAY_MS)).toISOString();
  const truncated = [];
  const note = (name, r) => { if (r.truncated) truncated.push(name); return r.rows; };

  const [economics, points, adjustmentsRes, sessionsRes, tierEventsRes, expiringSoon] = await Promise.all([
    rpc(sb, 'commander_membership_economics', { p_venue: vid, p_from: start, p_to: endInclusive }),
    rpc(sb, 'commander_reward_points_outstanding', { p_venue: vid }),
    paged(() => sb.from('commander_reward_point_adjustments')
      .select('id, member_id, points_delta, floor_tier, source, created_by_name, created_at')
      .eq('venue_id', vid).gte('created_at', lookbackStart).lte('created_at', endInclusive)),
    paged(() => sb.from('commander_table_sessions')
      .select('id, member_id, membership_tier, started_at, ended_at, status, table_number, total_charge, duration_minutes, applied_seat_discount_pct')
      .eq('venue_id', vid).not('member_id', 'is', null)
      .gte('started_at', new Date(startMs - DAY_MS).toISOString()).lte('started_at', endInclusive)),
    paged(() => sb.from('commander_reward_tier_events')
      .select('id, member_id, new_tier, created_at')
      .eq('venue_id', vid).gte('created_at', start).lte('created_at', endInclusive)),
    countExpiringSoon(sb, vid, nowMs),
  ]);
  const adjustments = note('reward adjustments', adjustmentsRes);
  const sessions = note('table sessions', sessionsRes);
  const tierEvents = note('tier events', tierEventsRes);
  const summary = summarizeEconomics(economics);
  const anomalies = detectRewardAnomalies({ adjustments, sessions, periodStartMs: startMs, nowMs });

  const result = {
    economics,
    summary,
    points,
    anomalies,
    tier_ups: { earned: tierEvents.length, plan_upgrades: summary.upgrades, total: tierEvents.length + summary.upgrades },
    expiring_this_week: expiringSoon,
    truncated,
  };
  if (!full) return result;

  const [redemptionsRes, compsRes, plansRes, rulesRes] = await Promise.all([
    paged(() => sb.from('commander_reward_redemptions')
      .select('id, member_id, cost_points, fair_market_value_usd, voided_at, created_at')
      .eq('venue_id', vid).gte('created_at', start).lte('created_at', endInclusive)),
    paged(() => sb.from('commander_member_comp_log')
      .select('id, member_id, type, amount, applied_comp_multiplier, created_at')
      .eq('venue_id', vid).gte('created_at', start).lte('created_at', endInclusive)),
    sb.from('commander_membership_plans')
      .select('id, name, tier, seat_fee_discount_pct, comp_multiplier')
      .eq('venue_id', vid).limit(200),
    sb.from('commander_venue_reward_rules')
      .select('promo_schedule')
      .eq('venue_id', vid).maybeSingle(),
  ]);
  if (plansRes.error) throw plansRes.error;
  const redemptions = note('store redemptions', redemptionsRes);
  const comps = note('comp log', compsRes);
  const plans = plansRes.data || [];
  const periodAdjustments = adjustments.filter((a) => Date.parse(a.created_at) >= startMs);
  const awardMemberIds = comps.filter((c) => c.member_id && (!c.type || c.type === 'award' || c.type === 'auto_hourly')).map((c) => c.member_id);
  const members = await readMembersByIds(sb, vid, awardMemberIds);

  result.liability_rows = monthlyLiabilityRows({ adjustments: periodAdjustments, redemptions, comps, timeZone });
  const periodSessions = sessions.filter((s) => Date.parse(s.started_at) >= startMs);
  result.perk_costs = {
    seat_fee_discount: seatDiscountCostByTier(periodSessions, plans),
    comp_multiplier: compMultiplierCostByTier(comps, members, plans),
  };
  result.points_redeemed_in_period = redemptions.filter((r) => !r.voided_at).reduce((s, r) => s + (Number(r.cost_points) || 0), 0);
  result.tax_1099_fmv = summarizeTax1099Fmv(redemptions);
  result.promo_window_roi = computePromoWindowRoi(periodSessions, rulesRes?.data?.promo_schedule || []);
  return result;
}

/** The owner digest block's figures, or null when any read failed. */
export async function gatherMembershipDigest(sb, venueId, window) {
  try {
    const r = await gatherRewardsEconomics(sb, venueId, { ...window, full: false });
    return {
      new_signups: r.summary.new_sales,
      renewals: r.summary.renewals,
      lapses: r.summary.lapses,
      expiring_this_week: r.expiring_this_week,
      tier_ups: r.tier_ups.total,
      promo_discount: r.summary.promo_discount,
      upgrade_credit: r.summary.upgrade_credit,
      anomalies: r.anomalies.length,
    };
  } catch (err) {
    console.warn('[rewardsEconomics] digest unavailable:', err?.code || err?.message || err);
    return null;
  }
}
