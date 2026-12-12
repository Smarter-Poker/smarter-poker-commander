/**
 * Live Room Profitability, Rake/Seat-Hour Economics & VIP Win-Back Campaign Engine
 *
 * Pure deterministic calculation module (zero I/O, zero external dependencies).
 * Powers live table-hour margin tracking, dealer cost ratios, tonight's net
 * projections, and budget-capped VIP Win-Back campaign targeting.
 */

export const DEFAULT_ECONOMICS_ASSUMPTIONS = Object.freeze({
  avgRakePerTableHourUsd: 65,
  avgDealerHourlyCostUsd: 22,
  floorOverheadHourlyUsd: 45,
  plannedRemainingHours: 4,
});

const CLOSED_GAME_STATUSES = new Set([
  'closed',
  'ended',
  'cancelled',
  'canceled',
  'completed',
  'inactive',
]);

const EXCLUDED_MEMBER_STATUSES = new Set([
  'banned',
  'suspended',
  'self_excluded',
  'self-excluded',
  'excluded',
  'opted_out',
  'opted-out',
  'revoked',
]);

const BUYIN_TRANSACTION_TYPES = new Set([
  'buy_in',
  'buyin',
  'add_on',
  'addon',
  'rebuy',
  'chip_purchase',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

function safeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function safeNonNeg(value, fallback = 0) {
  const n = safeNumber(value, fallback);
  return n >= 0 ? n : fallback;
}

function roundTwo(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeAssumptions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    avgRakePerTableHourUsd: roundTwo(
      safeNonNeg(
        src.avgRakePerTableHourUsd ?? src.avg_rake_per_table_hour_usd,
        DEFAULT_ECONOMICS_ASSUMPTIONS.avgRakePerTableHourUsd
      )
    ),
    avgDealerHourlyCostUsd: roundTwo(
      safeNonNeg(
        src.avgDealerHourlyCostUsd ?? src.avg_dealer_hourly_cost_usd,
        DEFAULT_ECONOMICS_ASSUMPTIONS.avgDealerHourlyCostUsd
      )
    ),
    floorOverheadHourlyUsd: roundTwo(
      safeNonNeg(
        src.floorOverheadHourlyUsd ?? src.floor_overhead_hourly_usd,
        DEFAULT_ECONOMICS_ASSUMPTIONS.floorOverheadHourlyUsd
      )
    ),
    plannedRemainingHours: roundTwo(
      safeNonNeg(
        src.plannedRemainingHours ?? src.planned_remaining_hours,
        DEFAULT_ECONOMICS_ASSUMPTIONS.plannedRemainingHours
      )
    ),
  };
}

function isGameActive(game) {
  if (!game || typeof game !== 'object') return false;
  if (game.closed_at) return false;
  const status = String(game.status || 'running').trim().toLowerCase();
  return !CLOSED_GAME_STATUSES.has(status);
}

function normalizeGameType(raw) {
  const text = String(raw || '').trim();
  if (!text) return 'NLHE';
  const upper = text.toUpperCase();
  if (upper === 'NLH' || upper === 'NO LIMIT HOLDEM' || upper === "NO LIMIT HOLD'EM") return 'NLHE';
  return upper;
}

function normalizeStakes(raw) {
  const text = String(raw || '').trim();
  return text || 'Standard';
}

function resolveMemberDisplayName(member) {
  if (!member || typeof member !== 'object') return 'Club Member';
  const direct = String(member.display_name || member.name || '').trim();
  if (direct) return direct;
  const combined = [member.first_name, member.last_name]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');
  return combined || 'Club Member';
}

function isMemberExcluded(member) {
  if (!member || typeof member !== 'object') return true;
  if (
    member.opted_out === true ||
    member.sms_opt_out === true ||
    member.email_opt_out === true ||
    member.marketing_opt_out === true ||
    member.is_banned === true ||
    member.banned === true ||
    member.is_self_excluded === true ||
    member.self_excluded === true
  ) {
    return true;
  }

  const statusText = String(member.membership_status ?? member.status ?? '').trim().toLowerCase();
  if (statusText && EXCLUDED_MEMBER_STATUSES.has(statusText)) {
    return true;
  }

  const notesText = String(member.notes || '').toLowerCase();
  if (
    notesText.includes('[self_exclusion:') ||
    notesText.includes('[lawful-erasure-tombstone:') ||
    notesText.includes('self-excluded') ||
    notesText.includes('self excluded') ||
    notesText.includes('do not contact') ||
    notesText.includes('opted out') ||
    notesText.includes('banned')
  ) {
    return true;
  }

  return false;
}

function resolveDaysInactive(member, nowMs) {
  const rawTimestamp = member.last_visit ?? member.last_visit_at ?? member.last_seen_at;
  if (rawTimestamp !== undefined && rawTimestamp !== null && rawTimestamp !== '') {
    const visitMs = new Date(rawTimestamp).getTime();
    if (Number.isFinite(visitMs)) {
      return Math.max(0, Math.floor((nowMs - visitMs) / DAY_MS));
    }
  }
  if (member.days_inactive !== undefined && member.days_inactive !== null && member.days_inactive !== '') {
    const parsed = Number(member.days_inactive);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return null;
}

/**
 * Compute live room profitability, per-game economics, labor ratios, and tonight's projections.
 */
export function computeRoomEconomics({
  games = [],
  cashTransactions = [],
  activeDealersCount = 0,
  hoursElapsed = 4,
  assumptions = DEFAULT_ECONOMICS_ASSUMPTIONS,
} = {}) {
  const cfg = normalizeAssumptions(assumptions);
  const safeHoursElapsed = roundTwo(safeNonNeg(hoursElapsed, 4));
  const activeGames = (Array.isArray(games) ? games : []).filter(isGameActive);
  const txns = (Array.isArray(cashTransactions) ? cashTransactions : []).filter(
    (t) => t && typeof t === 'object' && !t.voided_at && String(t.type || '').toLowerCase() !== 'void'
  );

  const buckets = new Map();
  let totalSeatedPlayers = 0;

  for (const game of activeGames) {
    const gameType = normalizeGameType(game.game_type);
    const stakes = normalizeStakes(game.stakes);
    const key = `${gameType}::${stakes}`;
    const seated = Math.max(
      0,
      Math.round(safeNonNeg(game.current_players ?? game.seated_players ?? game.players_count, 0))
    );
    totalSeatedPlayers += seated;

    const customRake = safeNumber(game.settings?.hourly_rake_usd ?? game.hourly_rake_usd, NaN);
    const tableHourlyRev = Number.isFinite(customRake) && customRake >= 0
      ? customRake
      : cfg.avgRakePerTableHourUsd;

    const prev = buckets.get(key) || {
      game_type: gameType,
      stakes,
      tables: 0,
      seated_players: 0,
      est_hourly_revenue_usd: 0,
      est_hourly_dealer_cost_usd: 0,
      est_hourly_net_usd: 0,
    };

    prev.tables += 1;
    prev.seated_players += seated;
    prev.est_hourly_revenue_usd = roundTwo(prev.est_hourly_revenue_usd + tableHourlyRev);
    prev.est_hourly_dealer_cost_usd = roundTwo(prev.tables * cfg.avgDealerHourlyCostUsd);
    prev.est_hourly_net_usd = roundTwo(prev.est_hourly_revenue_usd - prev.est_hourly_dealer_cost_usd);
    buckets.set(key, prev);
  }

  const breakdown = [...buckets.values()].sort((a, b) => {
    if (b.est_hourly_net_usd !== a.est_hourly_net_usd) {
      return b.est_hourly_net_usd - a.est_hourly_net_usd;
    }
    if (b.tables !== a.tables) return b.tables - a.tables;
    return `${a.game_type} ${a.stakes}`.localeCompare(`${b.game_type} ${b.stakes}`);
  });

  const activeTables = activeGames.length;
  const parsedDealers = Math.round(safeNonNeg(activeDealersCount, 0));
  const effectiveDealers = parsedDealers > 0 ? parsedDealers : activeTables;

  const hourlyGrossRevenueUsd = roundTwo(
    breakdown.reduce((sum, row) => sum + row.est_hourly_revenue_usd, 0)
  );
  const hourlyDealerCostUsd = roundTwo(effectiveDealers * cfg.avgDealerHourlyCostUsd);
  const hourlyOverheadCostUsd =
    activeTables > 0 || effectiveDealers > 0 ? cfg.floorOverheadHourlyUsd : 0;
  const hourlyLaborCostUsd = roundTwo(hourlyDealerCostUsd + hourlyOverheadCostUsd);
  const hourlyNetMarginUsd = roundTwo(hourlyGrossRevenueUsd - hourlyLaborCostUsd);

  const netMarginPct =
    hourlyGrossRevenueUsd > 0
      ? roundTwo((hourlyNetMarginUsd / hourlyGrossRevenueUsd) * 100)
      : 0;
  const dealerCostRatioPct =
    hourlyGrossRevenueUsd > 0
      ? roundTwo((hourlyDealerCostUsd / hourlyGrossRevenueUsd) * 100)
      : 0;

  const revenuePerTableHourUsd =
    activeTables > 0 ? roundTwo(hourlyGrossRevenueUsd / activeTables) : 0;
  const revenuePerSeatHourUsd =
    totalSeatedPlayers > 0 ? roundTwo(hourlyGrossRevenueUsd / totalSeatedPlayers) : 0;

  let cashierBuyinVolumeUsd = 0;
  for (const txn of txns) {
    const type = String(txn.type || '').trim().toLowerCase();
    const amount = safeNonNeg(txn.amount, 0);
    if (BUYIN_TRANSACTION_TYPES.has(type)) {
      cashierBuyinVolumeUsd += amount;
    }
  }
  cashierBuyinVolumeUsd = roundTwo(cashierBuyinVolumeUsd);

  const totalProjectedHours = roundTwo(safeHoursElapsed + cfg.plannedRemainingHours);
  const projectedTonightGrossUsd = roundTwo(hourlyGrossRevenueUsd * totalProjectedHours);
  const projectedTonightNetUsd = roundTwo(hourlyNetMarginUsd * totalProjectedHours);

  return {
    active_tables: activeTables,
    total_seated_players: totalSeatedPlayers,
    active_dealers_count: effectiveDealers,
    hours_elapsed: safeHoursElapsed,
    planned_remaining_hours: cfg.plannedRemainingHours,
    hourly_gross_revenue_usd: hourlyGrossRevenueUsd,
    hourly_dealer_cost_usd: hourlyDealerCostUsd,
    hourly_overhead_cost_usd: hourlyOverheadCostUsd,
    hourly_labor_cost_usd: hourlyLaborCostUsd,
    hourly_net_margin_usd: hourlyNetMarginUsd,
    net_margin_pct: netMarginPct,
    dealer_cost_ratio_pct: dealerCostRatioPct,
    revenue_per_table_hour_usd: revenuePerTableHourUsd,
    revenue_per_seat_hour_usd: revenuePerSeatHourUsd,
    cashier_buyin_volume_usd: cashierBuyinVolumeUsd,
    projected_tonight_gross_usd: projectedTonightGrossUsd,
    projected_tonight_net_usd: projectedTonightNetUsd,
    breakdown,
    assumptions: cfg,
  };
}

/**
 * Segment eligible inactive members into At-Risk VIPs and Lapsed Regulars,
 * enforce budget caps, strip sensitive PII, and generate a Title Case message template.
 */
export function buildWinBackCampaign({
  members = [],
  inactiveDaysMin = 14,
  lapsedDaysMin = 30,
  vipMinHours = 20,
  compOfferUsd = 25,
  maxBudgetUsd = 2500,
  nowMs = Date.now(),
} = {}) {
  const minInactiveDays = Math.max(1, Math.round(safeNonNeg(inactiveDaysMin, 14)));
  const minLapsedDays = Math.max(minInactiveDays, Math.round(safeNonNeg(lapsedDaysMin, 30)));
  const minVipHours = roundTwo(safeNonNeg(vipMinHours, 20));
  const offerUsd = Math.max(1, roundTwo(safeNonNeg(compOfferUsd, 25)));
  const budgetCapUsd = roundTwo(safeNonNeg(maxBudgetUsd, 2500));
  const referenceNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  const list = Array.isArray(members) ? members : [];
  const eligible = [];

  for (const member of list) {
    if (isMemberExcluded(member)) continue;

    const daysInactive = resolveDaysInactive(member, referenceNowMs);
    if (daysInactive === null || daysInactive < minInactiveDays) continue;

    const lifetimeHours = roundTwo(
      safeNonNeg(
        member.total_hours_played ?? member.lifetime_hours ?? member.total_hours,
        0
      )
    );

    let segment = null;
    if (daysInactive >= minLapsedDays) {
      segment = 'lapsed_regulars';
    } else if (lifetimeHours >= minVipHours) {
      segment = 'at_risk_vips';
    }

    if (!segment) continue;

    eligible.push({
      member_id: String(member.id ?? member.member_id ?? ''),
      display_name: resolveMemberDisplayName(member),
      days_inactive: daysInactive,
      lifetime_hours: lifetimeHours,
      segment,
      offer_usd: offerUsd,
    });
  }

  // Prioritize At-Risk VIPs first, then highest lifetime hours, then longest inactivity
  eligible.sort((a, b) => {
    const rankA = a.segment === 'at_risk_vips' ? 0 : 1;
    const rankB = b.segment === 'at_risk_vips' ? 0 : 1;
    if (rankA !== rankB) return rankA - rankB;
    if (b.lifetime_hours !== a.lifetime_hours) return b.lifetime_hours - a.lifetime_hours;
    if (b.days_inactive !== a.days_inactive) return b.days_inactive - a.days_inactive;
    return a.member_id.localeCompare(b.member_id);
  });

  const maxRecipients = offerUsd > 0 ? Math.floor(budgetCapUsd / offerUsd) : 0;
  const recipients = maxRecipients > 0 ? eligible.slice(0, maxRecipients) : [];

  let atRiskVipCount = 0;
  let lapsedRegularCount = 0;
  for (const recipient of recipients) {
    if (recipient.segment === 'at_risk_vips') atRiskVipCount += 1;
    else lapsedRegularCount += 1;
  }

  const estimatedBudgetUsd = roundTwo(recipients.length * offerUsd);
  const formattedOffer = Number.isInteger(offerUsd) ? String(offerUsd) : offerUsd.toFixed(2);
  const messageTemplate = `We Miss You At The Tables! Return Within 7 Days To Claim Your $${formattedOffer} VIP Come-Back Comp Credit At The Desk.`;

  return {
    total_targeted: recipients.length,
    total_eligible: eligible.length,
    budget_capped: eligible.length > recipients.length,
    at_risk_vip_count: atRiskVipCount,
    lapsed_regular_count: lapsedRegularCount,
    comp_offer_usd: offerUsd,
    max_budget_usd: budgetCapUsd,
    inactive_days_min: minInactiveDays,
    lapsed_days_min: minLapsedDays,
    vip_min_hours: minVipHours,
    estimated_budget_usd: estimatedBudgetUsd,
    recipients,
    message_template: messageTemplate,
  };
}

export default {
  DEFAULT_ECONOMICS_ASSUMPTIONS,
  computeRoomEconomics,
  buildWinBackCampaign,
};
