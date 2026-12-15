/**
 * Rewards Economics & Membership (2026-12-14, Phase 5). Pure functions: the
 * route that reads the rows is pages/api/reports/memberships-rewards.js, the
 * owner digest block is built by membershipDigestRows for
 * src/lib/commander/weeklyOwnerReport.js.
 *
 * The membership figures come from commander_membership_economics and the
 * points figures from commander_reward_points_outstanding (migration
 * 20261214190538). Seat-fee discount cost is estimated from what was
 * recorded: each table session keeps the membership tier it started on and
 * the discounted rate it was charged, so the discount given is the charge
 * times pct / (100 - pct). Comp multiplier cost is estimated from comps
 * awarded to members whose current paid plan multiplies comps: the extra is
 * amount x (m - 1) / m. Both are labelled as estimates.
 */
import { buildCsvString } from './reportExport';

export const ANOMALY_DEFAULTS = Object.freeze({
  grantThreshold: 1000,
  medianMultiple: 5,
  minMedianSamples: 5,
  overlapMinutes: 2,
  statusMatchRepeat: 2,
  lookbackDays: 90,
});

const round2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Venue-wide totals from the economics RPC result. */
export function summarizeEconomics(econ) {
  const plans = Array.isArray(econ?.plans) ? econ.plans : [];
  const sum = (k) => plans.reduce((s, p) => s + num(p?.[k]), 0);
  return {
    active_members: sum('active_members'),
    monthly_recurring: round2(sum('monthly_recurring')),
    grandfathered_members: sum('grandfathered_members'),
    grandfathered_monthly_recurring: round2(sum('grandfathered_monthly_recurring')),
    grandfathered_monthly_gap: round2(sum('grandfathered_monthly_gap')),
    current_price_members: sum('current_price_members'),
    unrecorded_members: sum('unrecorded_members'),
    sales: sum('sales'),
    sales_paid: round2(sum('sales_paid')),
    new_sales: sum('new_sales'),
    renewals: sum('renewals'),
    upgrades: sum('upgrades'),
    changes: sum('changes'),
    upgrade_credit: round2(sum('upgrade_credit')),
    promo_discount: round2(sum('promo_discount')),
    lapses: num(econ?.lapses),
    unmatched_active_members: num(econ?.unmatched_active_members),
    comp_balance_outstanding: round2(econ?.comp_balance_outstanding),
  };
}

/** Seat-fee discount given, by the paid plan tier each session started on. */
export function seatDiscountCostByTier(sessions, plans) {
  const pctByTier = new Map();
  for (const p of Array.isArray(plans) ? plans : []) {
    const tier = String(p?.tier || '').toLowerCase();
    const pct = num(p?.seat_fee_discount_pct);
    if (!tier || pct <= 0) continue;
    pctByTier.set(tier, Math.max(pctByTier.get(tier) || 0, pct));
  }
  const out = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const tier = String(s?.membership_tier || '').toLowerCase();
    const hasExact = s?.applied_seat_discount_pct !== null && s?.applied_seat_discount_pct !== undefined && num(s.applied_seat_discount_pct) > 0;
    const pct = hasExact ? num(s.applied_seat_discount_pct) : pctByTier.get(tier);
    if (!pct) continue;
    const key = tier || 'tier_perk';
    const row = out.get(key) || { tier: key, seat_fee_discount_pct: pct, sessions: 0, exact_sessions: 0, charged: 0, estimated_discount: 0, free_sessions: 0 };
    const charged = Math.max(0, num(s?.total_charge));
    row.sessions += 1;
    if (hasExact) row.exact_sessions += 1;
    row.charged += charged;
    if (pct >= 100) row.free_sessions += 1;
    else row.estimated_discount += (charged * pct) / (100 - pct);
    out.set(key, row);
  }
  return [...out.values()].map((r) => {
    const base = { tier: r.tier, seat_fee_discount_pct: r.seat_fee_discount_pct, sessions: r.sessions, charged: round2(r.charged), estimated_discount: round2(r.estimated_discount), free_sessions: r.free_sessions };
    return r.exact_sessions > 0 ? { ...base, exact_sessions: r.exact_sessions } : base;
  }).sort((a, b) => b.estimated_discount - a.estimated_discount);
}

const COMP_AWARD_TYPES = new Set(['award', 'auto_hourly']);

/** Extra comp dollars from paid plan comp multipliers, by plan tier. */
export function compMultiplierCostByTier(compRows, membersById, plans) {
  const multByTier = new Map();
  for (const p of Array.isArray(plans) ? plans : []) {
    const tier = String(p?.tier || '').toLowerCase();
    const m = num(p?.comp_multiplier);
    if (!tier || m <= 1) continue;
    multByTier.set(tier, Math.max(multByTier.get(tier) || 1, m));
  }
  const out = new Map();
  for (const c of Array.isArray(compRows) ? compRows : []) {
    if (!c || !(COMP_AWARD_TYPES.has(c.type) || !c.type)) continue;
    const member = membersById?.get?.(c.member_id) || membersById?.[c.member_id];
    const tier = String(member?.membership_tier || '').toLowerCase();
    const hasExact = c?.applied_comp_multiplier !== null && c?.applied_comp_multiplier !== undefined && num(c.applied_comp_multiplier) > 1;
    const m = hasExact ? num(c.applied_comp_multiplier) : multByTier.get(tier);
    if (!m || m <= 1) continue;
    const amount = Math.abs(num(c.amount));
    const key = tier || 'tier_perk';
    const row = out.get(key) || { tier: key, comp_multiplier: m, awards: 0, exact_awards: 0, awarded: 0, estimated_extra: 0 };
    row.awards += 1;
    if (hasExact) row.exact_awards += 1;
    row.awarded += amount;
    row.estimated_extra += (amount * (m - 1)) / m;
    out.set(key, row);
  }
  return [...out.values()].map((r) => {
    const base = { tier: r.tier, comp_multiplier: r.comp_multiplier, awards: r.awards, awarded: round2(r.awarded), estimated_extra: round2(r.estimated_extra) };
    return r.exact_awards > 0 ? { ...base, exact_awards: r.exact_awards } : base;
  }).sort((a, b) => b.estimated_extra - a.estimated_extra);
}

/** Calendar month of an instant in the venue's zone: '2026-12'. */
export function monthKeyOf(iso, timeZone = 'America/Chicago') {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(d);
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}`;
}

const MANUAL_SOURCES = new Set(['manager_bonus', 'promo_bonus', 'status_match', 'correction']);

/**
 * One row per calendar month: points granted (manual, automatic), removed,
 * redeemed in the store; comps issued, reversed, redeemed, expired; and the
 * month's net change in comp dollars owed.
 */
export function monthlyLiabilityRows({ adjustments = [], redemptions = [], comps = [], timeZone } = {}) {
  const months = new Map();
  const row = (iso) => {
    const key = monthKeyOf(iso, timeZone);
    if (!key) return null;
    if (!months.has(key)) {
      months.set(key, {
        month: key, manual_points: 0, auto_points: 0, points_removed: 0, points_redeemed: 0,
        comps_issued: 0, comps_reversed: 0, comps_redeemed: 0, comps_expired: 0, comp_net_change: 0,
      });
    }
    return months.get(key);
  };
  for (const a of adjustments) {
    const r = row(a?.created_at);
    if (!r) continue;
    const pts = Math.round(num(a.points_delta));
    if (pts < 0) r.points_removed += -pts;
    else if (String(a.source || '').startsWith('auto:')) r.auto_points += pts;
    else if (MANUAL_SOURCES.has(a.source) || pts > 0) r.manual_points += pts;
  }
  for (const d of redemptions) {
    if (d?.voided_at) continue;
    const r = row(d?.created_at);
    if (r) r.points_redeemed += Math.round(num(d.cost_points));
  }
  for (const c of comps) {
    const r = row(c?.created_at);
    if (!r) continue;
    const amt = num(c.amount);
    if (!c.type || COMP_AWARD_TYPES.has(c.type)) r.comps_issued += Math.abs(amt);
    else if (c.type === 'void' && amt < 0) r.comps_reversed += Math.abs(amt);
    else if (c.type === 'redeem') r.comps_redeemed += Math.abs(amt);
    else if (c.type === 'expired') r.comps_expired += Math.abs(amt);
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((r) => ({
    ...r,
    comps_issued: round2(r.comps_issued),
    comps_reversed: round2(r.comps_reversed),
    comps_redeemed: round2(r.comps_redeemed),
    comps_expired: round2(r.comps_expired),
    comp_net_change: round2(r.comps_issued - r.comps_reversed - r.comps_redeemed - r.comps_expired),
  }));
}

export const LIABILITY_CSV_HEADERS = Object.freeze([
  'Month', 'Manual Points Granted', 'Automatic Bonus Points', 'Points Removed', 'Points Redeemed',
  'Comps Issued', 'Comps Reversed', 'Comps Redeemed', 'Comps Expired', 'Net Comp Liability Change',
]);

/** The exportable monthly points and comp liability CSV. */
export function liabilityCsv(rows, { pointsOutstanding = null, compOutstanding = null, period = null, asOf = null } = {}) {
  const body = (Array.isArray(rows) ? rows : []).map((r) => [
    r.month, r.manual_points, r.auto_points, r.points_removed, r.points_redeemed,
    r.comps_issued.toFixed(2), r.comps_reversed.toFixed(2), r.comps_redeemed.toFixed(2), r.comps_expired.toFixed(2),
    r.comp_net_change.toFixed(2),
  ]);
  const totals = [
    ['Period', period ? `${period.start_key} to ${period.end_key}` : ''],
    ['Points Outstanding (Spendable Now)', pointsOutstanding === null ? 'Unavailable' : String(pointsOutstanding)],
    ['Comp Balance Outstanding Now', compOutstanding === null ? 'Unavailable' : Number(compOutstanding).toFixed(2)],
    ['As Of', asOf || ''],
  ];
  return buildCsvString({ sections: [
    { title: 'Monthly Points And Comp Liability', headers: [...LIABILITY_CSV_HEADERS], rows: body },
    { title: 'Outstanding', headers: ['Figure', 'Value'], rows: totals },
  ] });
}

function median(values) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Anti-abuse signals:
 *  - large_manual_grant: a manager_bonus above the fixed threshold, or above
 *    `medianMultiple` x the venue's median manager grant (when there are at
 *    least `minMedianSamples` grants to judge by);
 *  - repeated_status_match: the same member given `statusMatchRepeat` or more
 *    status-match floors in the lookback;
 *  - overlapping_sessions: one member in two table sessions at once for more
 *    than `overlapMinutes` (a table move closes one seat as the next opens).
 * `periodStartMs` limits which grants and sessions are flagged; the median
 * and the status-match count use everything passed in (the lookback).
 */
export function detectRewardAnomalies({ adjustments = [], sessions = [], periodStartMs = 0, nowMs = Date.now(), options = {} } = {}) {
  const o = { ...ANOMALY_DEFAULTS, ...options };
  const out = [];
  const grants = adjustments.filter((a) => a?.source === 'manager_bonus' && num(a.points_delta) > 0);
  const med = median(grants.map((a) => num(a.points_delta)));
  const useMedian = grants.length >= o.minMedianSamples && med > 0;
  for (const a of grants) {
    const at = Date.parse(a.created_at);
    if (!(at >= periodStartMs)) continue;
    const pts = num(a.points_delta);
    const overThreshold = pts > o.grantThreshold;
    const overMedian = useMedian && pts > med * o.medianMultiple;
    if (!overThreshold && !overMedian) continue;
    out.push({
      kind: 'large_manual_grant', severity: overThreshold && overMedian ? 'high' : 'medium',
      member_id: a.member_id, adjustment_id: a.id, at: a.created_at, points: pts,
      median: useMedian ? med : null, by: a.created_by_name || null,
    });
  }
  const matches = new Map();
  for (const a of adjustments) {
    if (!a?.floor_tier) continue;
    const list = matches.get(a.member_id) || [];
    list.push(a);
    matches.set(a.member_id, list);
  }
  for (const [memberId, list] of matches) {
    if (list.length < o.statusMatchRepeat) continue;
    const sorted = list.slice().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    const last = sorted[sorted.length - 1];
    if (!(Date.parse(last.created_at) >= periodStartMs)) continue;
    out.push({
      kind: 'repeated_status_match', severity: list.length >= o.statusMatchRepeat + 1 ? 'high' : 'medium',
      member_id: memberId, at: last.created_at, count: list.length,
      tiers: [...new Set(sorted.map((x) => x.floor_tier))], by: [...new Set(sorted.map((x) => x.created_by_name).filter(Boolean))],
    });
  }
  const byMember = new Map();
  for (const s of sessions) {
    if (!s?.member_id || !s.started_at) continue;
    const start = Date.parse(s.started_at);
    const end = s.ended_at ? Date.parse(s.ended_at) : (s.status === 'active' || s.status === 'paused' ? nowMs : NaN);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const list = byMember.get(s.member_id) || [];
    list.push({ id: s.id, start, end, table: s.table_number ?? null });
    byMember.set(s.member_id, list);
  }
  const slackMs = o.overlapMinutes * 60000;
  for (const [memberId, list] of byMember) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    let open = list[0];
    for (let i = 1; i < list.length; i += 1) {
      const cur = list[i];
      const overlap = Math.min(open.end, cur.end) - cur.start;
      if (overlap > slackMs && Math.max(open.start, cur.start) >= periodStartMs) {
        out.push({
          kind: 'overlapping_sessions', severity: overlap > 30 * 60000 ? 'high' : 'medium',
          member_id: memberId, session_ids: [open.id, cur.id], tables: [open.table, cur.table],
          at: new Date(cur.start).toISOString(), overlap_minutes: Math.round(overlap / 60000),
        });
      }
      if (cur.end > open.end) open = cur;
    }
  }
  const rank = { high: 0, medium: 1 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || String(b.at).localeCompare(String(a.at)));
}

export const ANOMALY_LABELS = Object.freeze({
  large_manual_grant: 'Large Manual Point Grant',
  repeated_status_match: 'Repeated Status Match',
  overlapping_sessions: 'Overlapping Play Sessions',
  ghost_clock_session: 'Ghost Clock On Closed Or Empty Table',
});

/**
 * Flag sessions accruing >30 minutes while their table was marked closed/inactive
 * or had zero concurrent players recorded (ghost-clock anti-fraud).
 */
export function detectGhostClockAnomalies(sessions = [], closedTableNumbers = new Set()) {
  const closedSet = closedTableNumbers instanceof Set ? closedTableNumbers : new Set(closedTableNumbers || []);
  const out = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s?.member_id || !s.started_at) continue;
    const mins = num(s.duration_minutes);
    const tableNum = s.table_number ?? null;
    if (mins >= 30 && tableNum !== null && closedSet.has(Number(tableNum))) {
      out.push({
        kind: 'ghost_clock_session',
        severity: mins >= 120 ? 'high' : 'medium',
        member_id: s.member_id,
        session_id: s.id || null,
        table_number: Number(tableNum),
        duration_minutes: Math.round(mins),
        at: s.ended_at || s.started_at,
      });
    }
  }
  return out;
}

/**
 * Aggregate calendar-year Rewards Store prize FMV per member for IRS 1099-MISC
 * ($600 threshold) compliance. Voided redemptions are excluded.
 */
export function summarizeTax1099Fmv(redemptions = [], year = new Date().getUTCFullYear()) {
  const byMember = new Map();
  for (const r of Array.isArray(redemptions) ? redemptions : []) {
    if (!r || r.voided_at || !r.member_id) continue;
    const d = new Date(r.created_at || '');
    if (!Number.isFinite(d.getTime()) || d.getUTCFullYear() !== year) continue;
    const fmv = Math.max(0, num(r.fair_market_value_usd));
    if (fmv <= 0) continue;
    const row = byMember.get(r.member_id) || { member_id: r.member_id, redemptions: 0, total_fmv_usd: 0 };
    row.redemptions += 1;
    row.total_fmv_usd += fmv;
    byMember.set(r.member_id, row);
  }
  const members = [...byMember.values()]
    .map((m) => ({ ...m, total_fmv_usd: round2(m.total_fmv_usd), requires_1099: m.total_fmv_usd >= 600 }))
    .sort((a, b) => b.total_fmv_usd - a.total_fmv_usd);
  return {
    year,
    total_fmv_usd: round2(members.reduce((s, m) => s + m.total_fmv_usd, 0)),
    members_over_600: members.filter((m) => m.requires_1099).length,
    members,
  };
}

/**
 * Compare average session duration & unique players during scheduled promo
 * multiplier windows vs baseline non-promo sessions (Incremental ROI).
 */
export function computePromoWindowRoi(sessions = [], promoSchedule = []) {
  const hasSchedule = Array.isArray(promoSchedule) && promoSchedule.length > 0;
  let promoMins = 0; let promoCount = 0; const promoPlayers = new Set();
  let baseMins = 0; let baseCount = 0; const basePlayers = new Set();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s?.started_at) continue;
    const d = new Date(s.started_at);
    if (!Number.isFinite(d.getTime())) continue;
    const mins = Math.max(0, num(s.duration_minutes));
    const isoDay = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    const hhmm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    const inPromo = hasSchedule && promoSchedule.some((w) => Array.isArray(w?.days) && w.days.includes(isoDay) && hhmm >= w.start && hhmm < w.end);
    if (inPromo) {
      promoCount += 1;
      promoMins += mins;
      if (s.member_id) promoPlayers.add(String(s.member_id));
    } else {
      baseCount += 1;
      baseMins += mins;
      if (s.member_id) basePlayers.add(String(s.member_id));
    }
  }
  const promoAvgHours = promoCount > 0 ? round2((promoMins / promoCount) / 60) : 0;
  const baseAvgHours = baseCount > 0 ? round2((baseMins / baseCount) / 60) : 0;
  const liftPct = baseAvgHours > 0 ? round2(((promoAvgHours - baseAvgHours) / baseAvgHours) * 100) : 0;
  return {
    promo_sessions: promoCount,
    promo_unique_players: promoPlayers.size,
    promo_avg_hours: promoAvgHours,
    baseline_sessions: baseCount,
    baseline_unique_players: basePlayers.size,
    baseline_avg_hours: baseAvgHours,
    avg_session_lift_pct: liftPct,
  };
}

/**
 * The "Memberships & Rewards" rows of the weekly owner email, as
 * [label, value] pairs. `digest` is null when the read failed: the section
 * then says Unavailable, never zero.
 */
export function membershipDigestRows(digest) {
  if (!digest) return [['Memberships And Rewards', 'Unavailable This Week']];
  const money = (v) => `$${round2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return [
    ['New Signups', String(num(digest.new_signups))],
    ['Renewals', String(num(digest.renewals))],
    ['Lapsed', String(num(digest.lapses))],
    ['Expiring In The Next 7 Days', String(num(digest.expiring_this_week))],
    ['Tier-Ups', String(num(digest.tier_ups))],
    ['Promo Code Discounts', money(digest.promo_discount)],
    ['Upgrade Credits', money(digest.upgrade_credit)],
    ['Rewards Anomalies', String(num(digest.anomalies))],
  ];
}
