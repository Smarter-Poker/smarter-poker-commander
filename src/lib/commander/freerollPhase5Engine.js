/**
 * Club Commander Free Rolls Phase 5 Pure Growth, Simulation & Operations Engine
 *
 * Pure, deterministic helpers shared by API routes, staff UI, and unit/law tests:
 *  - parseFreerollSmsReply: two-way SMS reply command parser (YES/NO/DEFER/STOP)
 *  - computeReferralAndIronmanBonuses: Bring-a-Friend referral chips & Consecutive-Week Ironman streaks
 *  - simulateFreerollEventDay: zero-DB-mutation dry-run event-day simulator
 *  - computeHistoricalTurnoutAndOptimizer: club-calibrated turnout curve & threshold ROI optimizer
 *  - buildWinnerSpotlightRecap: structured post-event winner spotlight & social recap payload
 */
import {
  normalizeFreerollSettings,
  evaluateQualification,
  computePayoutBreakdown,
} from './freerollTemplates';
import {
  calculateDealerStaffingForecast,
  computeTaxThresholdFlags,
  computeFreerollRoi,
  computeProgressivePool,
} from './freerollOperations';

const CONFIRM_TOKENS = new Set([
  'YES',
  'Y',
  'CONFIRM',
  'CONFIRMED',
  'IN',
  'COUNT ME IN',
  'RSVP',
  'FREEROLL',
  'CONFIRM FREEROLL',
  'CONFIRM RSVP',
  'RSVP YES',
  'FREEROLL YES',
]);
const DECLINE_TOKENS = new Set([
  'NO',
  'N',
  'DECLINE',
  'DECLINED',
  'OUT',
  'DROP',
  'CANCEL',
  'PASS',
  'DECLINE FREEROLL',
  'CANCEL FREEROLL',
  'CANCEL RSVP',
  'DECLINE RSVP',
  'RSVP NO',
  'FREEROLL NO',
]);
const DEFER_TOKENS = new Set([
  'DEFER',
  'NEXT',
  'POSTPONE',
  'ROLLOVER',
  'SKIP',
  'DEFER FREEROLL',
  'FREEROLL DEFER',
  'RSVP DEFER',
]);
const STOP_TOKENS = new Set(['STOP', 'UNSUBSCRIBE', 'QUIT', 'END', 'OPT OUT', 'OPTOUT']);
const START_TOKENS = new Set(['START', 'UNSTOP', 'SUBSCRIBE', 'RESUBSCRIBE', 'OPT IN', 'OPTIN']);

/** @param {unknown} n */
function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

/** @param {unknown} n */
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** @param {any} dateInput */
function formatUtcDate(dateInput) {
  if (!dateInput) return '';
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parses an inbound player SMS reply into a normalized freeroll RSVP command.
 * Returns { command: 'confirmed' | 'declined' | 'defer' | 'stop' | 'unknown', raw }.
 * @param {unknown} bodyText
 */
export function parseFreerollSmsReply(bodyText) {
  const raw = String(bodyText ?? '').trim();
  const normalized = raw
    .replace(/[!.,?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

  if (!normalized) {
    return { command: 'unknown', raw };
  }

  const firstToken = normalized.split(' ')[0];

  if (STOP_TOKENS.has(normalized) || STOP_TOKENS.has(firstToken)) {
    return { command: 'stop', raw };
  }
  if (START_TOKENS.has(normalized) || START_TOKENS.has(firstToken)) {
    return { command: 'start', raw };
  }
  if (DECLINE_TOKENS.has(normalized)) {
    return { command: 'declined', raw };
  }
  if (DEFER_TOKENS.has(normalized)) {
    return { command: 'defer', raw };
  }
  if (CONFIRM_TOKENS.has(normalized)) {
    return { command: 'confirmed', raw };
  }
  if (DECLINE_TOKENS.has(firstToken)) {
    return { command: 'declined', raw };
  }
  if (DEFER_TOKENS.has(firstToken)) {
    return { command: 'defer', raw };
  }
  if (CONFIRM_TOKENS.has(firstToken)) {
    return { command: 'confirmed', raw };
  }

  return { command: 'unknown', raw };
}

/**
 * Computes Bring-a-Friend Referral Bonus chips and Consecutive-Week Ironman Streak chips
 * for a single player's qualification row.
 * @param {Record<string, any>} [opts]
 */
export function computeReferralAndIronmanBonuses({
  qualificationRow = null,
  allRows = [],
  priorSeriesRows = [],
  priorSeriesEventIds = null,
  settings = {},
} = {}) {
  const normalized = normalizeFreerollSettings(settings);
  const playerId = qualificationRow?.player_id ? String(qualificationRow.player_id) : '';

  if (!playerId) {
    return {
      referral_count: 0,
      referral_bonus_chips: 0,
      streak_weeks: 0,
      ironman_bonus_chips: 0,
      total_phase5_bonus_chips: 0,
    };
  }

  // 1. Bring-a-Friend Referral Bonus
  const refCfg = normalized.referral_bonus || {};
  let referralCount = 0;
  let referralBonusChips = 0;

  if (refCfg.enabled) {
    const minRefereeHours = Math.max(0, Number(refCfg.min_referee_hours) || 0);
    const chipsPerRef = Math.max(0, Number(refCfg.bonus_chips_per_referral) || 0);
    const maxRefChips = Math.max(0, Number(refCfg.max_bonus_chips) || 0);

    const countedReferees = new Set();
    for (const row of Array.isArray(allRows) ? allRows : []) {
      if (!row || !row.referred_by_player_id) continue;
      if (String(row.referred_by_player_id) !== playerId) continue;
      const refereeKey = row.player_id ? String(row.player_id) : String(row.id || row.player_name || '');
      if (!refereeKey || refereeKey === playerId) continue; // Prevent self-referral
      if (countedReferees.has(refereeKey)) continue;
      if (Number(row.hours_logged) >= minRefereeHours) {
        countedReferees.add(refereeKey);
      }
    }

    referralCount = countedReferees.size;
    const rawRefBonus = referralCount * chipsPerRef;
    referralBonusChips = maxRefChips > 0 ? Math.min(maxRefChips, rawRefBonus) : rawRefBonus;
  }

  // 2. Consecutive-Week Ironman Streak
  const ironCfg = normalized.ironman_streak || {};
  let streakWeeks = 0;
  let ironmanBonusChips = 0;

  if (ironCfg.enabled) {
    const minConsecutive = Math.max(1, Number(ironCfg.min_consecutive_weeks) || 3);
    const chipsPerStreak = Math.max(0, Number(ironCfg.bonus_chips_per_streak) || 0);
    const maxIronChips = Math.max(0, Number(ironCfg.max_bonus_chips) || 0);

    const priorList = Array.isArray(priorSeriesRows) ? priorSeriesRows : [];
    const byEvent = new Map();

    for (let i = 0; i < priorList.length; i += 1) {
      const r = priorList[i];
      if (!r) continue;
      const evId = String(r.freeroll_id || r.event_id || `event-${i}`);
      const ts = new Date(r.scheduled_date || r.event_date || r.created_at || 0).getTime();
      const entry = byEvent.get(evId) || {
        eventId: evId,
        sortMs: Number.isFinite(ts) ? ts : 0,
        orderIndex: i,
        participated: false,
      };
      if (Number.isFinite(ts) && ts > entry.sortMs) {
        entry.sortMs = ts;
      }
      if (String(r.player_id || '') === playerId) {
        const checkedIn = Boolean(r.checked_in_at || r.attendance?.checked_in_at);
        const qualified = Boolean(r.is_qualified && !r.is_alternate);
        if (checkedIn || qualified) {
          entry.participated = true;
        }
      }
      byEvent.set(evId, entry);
    }

    let orderedEvents;
    if (Array.isArray(priorSeriesEventIds) && priorSeriesEventIds.length > 0) {
      orderedEvents = priorSeriesEventIds.map((id, idx) => {
        const found = byEvent.get(String(id));
        return found || { eventId: String(id), sortMs: 0, orderIndex: idx, participated: false };
      });
    } else {
      orderedEvents = Array.from(byEvent.values()).sort((a, b) => {
        if (b.sortMs !== a.sortMs) return b.sortMs - a.sortMs;
        return a.orderIndex - b.orderIndex;
      });
    }

    let priorConsecutive = 0;
    for (const ev of orderedEvents) {
      if (ev.participated) {
        priorConsecutive += 1;
      } else {
        break;
      }
    }

    const currentQualified = Boolean(
      (qualificationRow.is_qualified && !qualificationRow.is_alternate) ||
        qualificationRow.checked_in_at ||
        qualificationRow.attendance?.checked_in_at
    );

    streakWeeks = currentQualified ? priorConsecutive + 1 : priorConsecutive;

    if (streakWeeks >= minConsecutive && chipsPerStreak > 0) {
      const streaksEarned = Math.floor(streakWeeks / minConsecutive);
      const rawIronBonus = streaksEarned * chipsPerStreak;
      ironmanBonusChips = maxIronChips > 0 ? Math.min(maxIronChips, rawIronBonus) : rawIronBonus;
    }
  }

  return {
    referral_count: referralCount,
    referral_bonus_chips: Math.round(referralBonusChips),
    streak_weeks: streakWeeks,
    ironman_bonus_chips: Math.round(ironmanBonusChips),
    total_phase5_bonus_chips: Math.round(referralBonusChips + ironmanBonusChips),
  };
}

/** @param {any} freeroll */
function buildSampleCohort(freeroll) {
  const threshold = Math.max(4, Number(freeroll?.qualification_threshold) || 20);
  const multipliers = [
    1.85, 1.7, 1.55, 1.45, 1.35, 1.28, 1.22, 1.18,
    1.12, 1.08, 1.05, 1.02, 1.0, 0.96, 0.92, 0.88,
    0.82, 0.75, 0.68, 0.6, 0.5, 0.4, 0.3, 0.2,
  ];
  const rsvpCycle = ['confirmed', 'confirmed', 'confirmed', 'pending', 'pending', 'declined'];

  return multipliers.map((mult, idx) => {
    const hrs = round1(threshold * mult);
    const pts = Math.round(hrs * 10);
    return {
      id: `sample-${idx + 1}`,
      player_id: `sample-player-${idx + 1}`,
      player_name: `Sample Player ${idx + 1}`,
      hours_logged: hrs,
      points_earned: pts,
      rsvp_status: rsvpCycle[idx % rsvpCycle.length],
      dealer_addon_paid: idx % 3 === 0,
      dealer_addon_amount: idx % 3 === 0 ? 20 : 0,
    };
  });
}

/**
 * Zero-DB-mutation dry-run event-day simulator.
 * Re-evaluates qualifications with optional overrides (or generates a realistic
 * 24-player sample cohort if rows is empty) and forecasts staffing, payouts,
 * tax flags, total chips in play, and projected ROI.
 * @param {Record<string, any>} [opts]
 */
export function simulateFreerollEventDay({ freeroll = {}, rows = [], overrides = {} } = {}) {
  const baseSettings = normalizeFreerollSettings(freeroll?.settings);
  /** @type {Record<string, any>} */
  const ov = overrides && typeof overrides === 'object' ? overrides : {};

  const resolvedThreshold =
    ov.qualification_threshold !== undefined && ov.qualification_threshold !== null && ov.qualification_threshold !== ''
      ? Math.max(0, Number(ov.qualification_threshold) || 0)
      : Math.max(0, Number(freeroll?.qualification_threshold) || 0);

  const resolvedPrizePool =
    ov.prize_pool !== undefined && ov.prize_pool !== null && ov.prize_pool !== ''
      ? Math.max(0, Number(ov.prize_pool) || 0)
      : Math.max(0, Number(freeroll?.prize_pool) || 0);

  const resolvedOffPeakMult =
    ov.off_peak_multiplier !== undefined && ov.off_peak_multiplier !== null && ov.off_peak_multiplier !== ''
      ? Math.max(1, Number(ov.off_peak_multiplier) || 1)
      : Math.max(1, Number(baseSettings.off_peak_multiplier) || 1);

  const resolvedSeatsPerTable =
    ov.seats_per_table !== undefined && ov.seats_per_table !== null && ov.seats_per_table !== ''
      ? Math.max(6, Math.min(10, Number(ov.seats_per_table) || 9))
      : Math.max(6, Math.min(10, Number(baseSettings.rsvp?.seats_per_table) || 9));

  const resolvedBaseChips =
    ov.base_chips !== undefined && ov.base_chips !== null && ov.base_chips !== ''
      ? Math.max(0, Number(ov.base_chips) || 0)
      : Math.max(0, Number(baseSettings.stack_config?.base_chips) || 15000);

  const resolvedMaxQualifiers =
    ov.max_qualifiers !== undefined && ov.max_qualifiers !== null && ov.max_qualifiers !== ''
      ? Math.max(0, Number(ov.max_qualifiers) || 0)
      : Math.max(0, Number(freeroll?.max_qualifiers) || 0);

  const simSettings = normalizeFreerollSettings({
    ...baseSettings,
    off_peak_multiplier: resolvedOffPeakMult,
    stack_config: {
      ...baseSettings.stack_config,
      base_chips: resolvedBaseChips,
    },
    rsvp: {
      ...baseSettings.rsvp,
      seats_per_table: resolvedSeatsPerTable,
    },
  });

  const simFreeroll = {
    ...freeroll,
    qualification_threshold: resolvedThreshold,
    prize_pool: resolvedPrizePool,
    max_qualifiers: resolvedMaxQualifiers || null,
    settings: simSettings,
  };

  const sampleUsed = !Array.isArray(rows) || rows.length === 0;
  const sourceRows = sampleUsed ? buildSampleCohort(simFreeroll) : rows;

  const baseOffPeakMult = Math.max(1, Number(baseSettings.off_peak_multiplier) || 1);
  const offPeakRatio = resolvedOffPeakMult / baseOffPeakMult;

  const sortedSource = [...sourceRows].sort(
    (a, b) => (Number(b.hours_logged) || 0) - (Number(a.hours_logged) || 0) || (Number(b.points_earned) || 0) - (Number(a.points_earned) || 0)
  );

  const maxSeats = resolvedMaxQualifiers > 0 ? resolvedMaxQualifiers : Infinity;
  let qualifiedSlots = 0;
  let qualifiedCount = 0;
  let alternateCount = 0;
  let totalChipsInPlay = 0;
  let confirmedRsvpCount = 0;
  let declinedRsvpCount = 0;

  const evaluatedRows = sortedSource.map((r, idx) => {
    const adjustedHours = round1((Number(r.hours_logged) || 0) * (offPeakRatio !== 1 ? 1 + (offPeakRatio - 1) * 0.25 : 1));
    const adjustedPoints = Math.round((Number(r.points_earned) || 0) * offPeakRatio);

    const evalRes = evaluateQualification(simFreeroll, {
      ...r,
      hours_logged: adjustedHours,
      points_earned: adjustedPoints,
      seat_priority: idx + 1,
    });

    let isAlternate = false;
    let isQualified = Boolean(evalRes.isQualified);

    if (isQualified) {
      if (qualifiedSlots >= maxSeats) {
        if (simSettings.registration_rules?.alternates_allowed) {
          isAlternate = true;
          alternateCount += 1;
        } else {
          isQualified = false;
        }
      } else {
        qualifiedCount += 1;
        totalChipsInPlay += (Number(evalRes.startingChips) || 0) + (Number(evalRes.bonusChips) || 0);
        if (r.rsvp_status === 'confirmed') confirmedRsvpCount += 1;
        else if (r.rsvp_status === 'declined') declinedRsvpCount += 1;
      }
      qualifiedSlots += 1;
    }

    return {
      ...r,
      hours_logged: adjustedHours,
      points_earned: adjustedPoints,
      is_qualified: isQualified,
      is_alternate: isAlternate,
      starting_chips: evalRes.startingChips || 0,
      bonus_chips: evalRes.bonusChips || 0,
      tier_label: evalRes.tierLabel || null,
    };
  });

  const totalHoursLogged = round1(
    evaluatedRows.reduce((sum, r) => sum + (Number(r.hours_logged) || 0), 0)
  );
  const progressivePool = computeProgressivePool(simFreeroll, totalHoursLogged);
  const effectivePrizePool = progressivePool.enabled ? progressivePool.effectivePrizePool : resolvedPrizePool;

  const staffingForecast = calculateDealerStaffingForecast({
    qualifiedCount,
    confirmedRsvpCount,
    declinedRsvpCount,
    seatsPerTable: resolvedSeatsPerTable,
  });

  const payoutBreakdown = computePayoutBreakdown(effectivePrizePool, simSettings.payout_config);
  const taxFlags = computeTaxThresholdFlags(effectivePrizePool, simSettings.payout_config, simSettings.tax_reporting);
  const projectedRoi = computeFreerollRoi(
    { ...simFreeroll, prize_pool: effectivePrizePool },
    evaluatedRows,
    { estimatedHourlyRoomRevenue: Number(ov.estimated_hourly_room_revenue) || 12 }
  );

  return {
    is_dry_run: true,
    sample_used: sampleUsed,
    tracked_count: evaluatedRows.length,
    qualified_count: qualifiedCount,
    alternate_count: alternateCount,
    total_chips_in_play: totalChipsInPlay,
    effective_prize_pool: effectivePrizePool,
    progressive_pool: progressivePool,
    staffing_forecast: staffingForecast,
    payout_breakdown: payoutBreakdown,
    tax_flags: taxFlags,
    projected_roi: projectedRoi,
    applied_overrides: {
      qualification_threshold: resolvedThreshold,
      prize_pool: resolvedPrizePool,
      off_peak_multiplier: resolvedOffPeakMult,
      seats_per_table: resolvedSeatsPerTable,
      base_chips: resolvedBaseChips,
      max_qualifiers: resolvedMaxQualifiers || null,
    },
  };
}

/**
 * Computes the club's calibrated historical show-up rate from completed events & snapshots
 * (falling back to 92%/55% with calibrated: false when < 2 past events exist), projects
 * expected turnout/tables/dealers, and evaluates -20%, current, +20% (+ optional custom)
 * qualification threshold scenarios for cash hours and ROI.
 * @param {Record<string, any>} [opts]
 */
export function computeHistoricalTurnoutAndOptimizer({
  freeroll = {},
  historicalSnapshots = [],
  historicalEvents = [],
  currentRows = [],
  scenarioThreshold = null,
  estimatedHourlyRoomRevenue = 12,
} = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const seatsPerTable = Math.max(6, Math.min(10, Number(settings.rsvp?.seats_per_table) || 9));
  const hourlyRev = Math.max(1, Number(estimatedHourlyRoomRevenue) || 12);

  // Build per-event historical turnout ratios from snapshots & completed events
  const eventMetrics = new Map();

  for (const snap of Array.isArray(historicalSnapshots) ? historicalSnapshots : []) {
    if (!snap || !snap.freeroll_id) continue;
    const fid = String(snap.freeroll_id);
    if (eventMetrics.has(fid)) continue;
    const roster = Array.isArray(snap.roster_snapshot) ? snap.roster_snapshot : [];
    const qualCount =
      Number(snap.qualified_count) ||
      roster.filter((/** @type {any} */ r) => r && r.is_qualified && !r.is_alternate).length;
    if (qualCount <= 0) continue;

    let checkedIn = 0;
    let confirmed = 0;
    let confirmedCheckedIn = 0;
    let pending = 0;
    let pendingCheckedIn = 0;

    for (const r of roster) {
      if (!r || !r.is_qualified || r.is_alternate) continue;
      const didShow = Boolean(r.checked_in_at || r.attendance?.checked_in_at);
      if (didShow) checkedIn += 1;
      if (r.rsvp_status === 'confirmed') {
        confirmed += 1;
        if (didShow) confirmedCheckedIn += 1;
      } else if (r.rsvp_status !== 'declined') {
        pending += 1;
        if (didShow) pendingCheckedIn += 1;
      }
    }

    if (checkedIn > 0) {
      eventMetrics.set(fid, {
        qualified: qualCount,
        checkedIn,
        confirmed,
        confirmedCheckedIn,
        pending,
        pendingCheckedIn,
      });
    }
  }

  for (const ev of Array.isArray(historicalEvents) ? historicalEvents : []) {
    if (!ev || !ev.id) continue;
    const fid = String(ev.id);
    const qualCount = Number(ev.qualified_count) || 0;
    const checkedIn =
      Number(ev.checked_in_count ?? ev.actual_turnout) ||
      (Array.isArray(ev.completed_winners) ? ev.completed_winners.length : 0);

    if (qualCount > 0 && checkedIn > 0 && !eventMetrics.has(fid)) {
      eventMetrics.set(fid, {
        qualified: qualCount,
        checkedIn: Math.min(qualCount, checkedIn),
        confirmed: Number(ev.confirmed_rsvp_count) || 0,
        confirmedCheckedIn: Number(ev.confirmed_checked_in_count) || 0,
        pending: Number(ev.pending_rsvp_count) || 0,
        pendingCheckedIn: Number(ev.pending_checked_in_count) || 0,
      });
    }
  }

  const samples = Array.from(eventMetrics.values());
  const sampleEventCount = samples.length;
  const calibrated = sampleEventCount >= 2;

  let confirmedShowRate = 0.92;
  let pendingShowRate = 0.55;
  let overallShowRate = 0.78;

  if (calibrated) {
    const totalQual = samples.reduce((s, m) => s + m.qualified, 0);
    const totalShow = samples.reduce((s, m) => s + m.checkedIn, 0);
    overallShowRate = Math.max(0.35, Math.min(1.0, totalQual > 0 ? totalShow / totalQual : 0.78));

    const totalConf = samples.reduce((s, m) => s + m.confirmed, 0);
    const totalConfShow = samples.reduce((s, m) => s + m.confirmedCheckedIn, 0);
    const totalPend = samples.reduce((s, m) => s + m.pending, 0);
    const totalPendShow = samples.reduce((s, m) => s + m.pendingCheckedIn, 0);

    if (totalConf >= 5) {
      confirmedShowRate = Math.max(0.5, Math.min(0.99, totalConfShow / totalConf));
    } else {
      confirmedShowRate = Math.max(0.5, Math.min(0.99, overallShowRate * (0.92 / 0.78)));
    }
    if (totalPend >= 5) {
      pendingShowRate = Math.max(0.2, Math.min(0.85, totalPendShow / totalPend));
    } else {
      pendingShowRate = Math.max(0.2, Math.min(0.85, overallShowRate * (0.55 / 0.78)));
    }
  }

  confirmedShowRate = round2(confirmedShowRate);
  pendingShowRate = round2(pendingShowRate);
  overallShowRate = round2(overallShowRate);

  const list = Array.isArray(currentRows) ? currentRows : [];
  const qualifiedRows = list.filter((r) => r && r.is_qualified && !r.is_alternate);
  const confirmedCount = qualifiedRows.filter((r) => r.rsvp_status === 'confirmed').length;
  const declinedCount = qualifiedRows.filter((r) => r.rsvp_status === 'declined').length;
  const pendingCount = Math.max(0, qualifiedRows.length - confirmedCount - declinedCount);

  const expectedPlayers =
    confirmedCount > 0 || declinedCount > 0
      ? Math.min(
          qualifiedRows.length,
          Math.round(confirmedCount * confirmedShowRate + pendingCount * pendingShowRate)
        )
      : Math.round(qualifiedRows.length * overallShowRate);

  const tablesNeeded = expectedPlayers > 0 ? Math.ceil(expectedPlayers / seatsPerTable) : 0;
  const reliefDealers = tablesNeeded > 0 ? Math.max(1, Math.ceil(tablesNeeded / 4)) : 0;
  const dealersRecommended = tablesNeeded + reliefDealers;

  // Threshold Optimizer Scenarios (-20%, current, +20%, + optional custom scenarioThreshold)
  const currentThreshold = Math.max(1, Number(freeroll?.qualification_threshold) || 10);
  const prizePool = Math.max(0, Number(freeroll?.prize_pool) || 0);
  const sponsorContrib = settings.sponsor?.enabled
    ? Math.max(0, Number(settings.sponsor.contribution_amount) || 0)
    : 0;
  const netHouseCost = Math.max(0, prizePool - sponsorContrib);

  const evalCohort = list.length > 0 ? list : buildSampleCohort(freeroll);
  const baselineHours = round1(
    evalCohort.reduce((sum, r) => sum + (Number(r.hours_logged) || 0), 0)
  );

  const candidateThresholds = [
    { label: '-20% Threshold', delta_pct: -20, threshold: Math.max(1, round1(currentThreshold * 0.8)) },
    { label: 'Current Threshold', delta_pct: 0, threshold: currentThreshold },
    { label: '+20% Threshold', delta_pct: 20, threshold: round1(currentThreshold * 1.2) },
  ];

  const customThr =
    scenarioThreshold !== null && scenarioThreshold !== undefined && scenarioThreshold !== ''
      ? Number(scenarioThreshold)
      : NaN;
  if (Number.isFinite(customThr) && customThr > 0) {
    const roundedCustom = round1(customThr);
    const alreadyExists = candidateThresholds.some((c) => c.threshold === roundedCustom);
    if (!alreadyExists) {
      const deltaPct = Math.round(((roundedCustom - currentThreshold) / currentThreshold) * 100);
      candidateThresholds.push({
        label: 'Custom Scenario',
        delta_pct: deltaPct,
        threshold: roundedCustom,
      });
    }
  }

  const scenarios = candidateThresholds.map((sc) => {
    const thr = sc.threshold;
    const ratio = thr / currentThreshold;
    let projectedQualifiers = 0;
    let projectedHours = 0;

    for (const r of evalCohort) {
      const hrs = Math.max(0, Number(r.hours_logged) || 0);
      // Players near the new threshold (75%..100%) respond elastically to chase qualification;
      // players already far above a lower threshold ease off slightly.
      let adjustedHrs = hrs;
      if (ratio > 1 && hrs >= currentThreshold * 0.75 && hrs < thr) {
        const gap = thr - hrs;
        adjustedHrs = hrs + Math.min(gap, gap * 0.65);
      } else if (ratio < 1 && hrs > thr) {
        adjustedHrs = thr + (hrs - thr) * 0.85;
      }
      projectedHours += adjustedHrs;
      if (adjustedHrs >= thr) {
        projectedQualifiers += 1;
      }
    }

    projectedHours = round1(projectedHours);
    const incrementalCashHours = round1(projectedHours - baselineHours);
    const projectedExpectedTurnout = Math.round(projectedQualifiers * overallShowRate);
    const projectedTables =
      projectedExpectedTurnout > 0 ? Math.ceil(projectedExpectedTurnout / seatsPerTable) : 0;
    const projectedRoomRevenue = Math.round(projectedHours * hourlyRev);
    const projectedRoiRatio =
      netHouseCost > 0 ? round2(projectedRoomRevenue / netHouseCost) : null;

    return {
      label: sc.label,
      threshold: thr,
      delta_pct: sc.delta_pct,
      projected_qualifiers: projectedQualifiers,
      projected_expected_turnout: projectedExpectedTurnout,
      projected_tables_needed: projectedTables,
      projected_total_hours: projectedHours,
      incremental_cash_hours: incrementalCashHours,
      projected_room_revenue: projectedRoomRevenue,
      projected_roi_ratio: projectedRoiRatio,
    };
  });

  const viable = scenarios.filter((s) => s.projected_qualifiers > 0);
  const recommendedScenario =
    (viable.length > 0 ? viable : scenarios).reduce((/** @type {any} */ best, cur) => {
      if (!best) return cur;
      const bestScore = best.projected_roi_ratio ?? best.projected_total_hours;
      const curScore = cur.projected_roi_ratio ?? cur.projected_total_hours;
      return curScore > bestScore ? cur : best;
    }, null) || scenarios[1];

  return {
    calibration: {
      calibrated,
      sample_event_count: sampleEventCount,
      confirmed_show_rate: confirmedShowRate,
      pending_show_rate: pendingShowRate,
      overall_show_rate: overallShowRate,
      confirmed_show_rate_pct: Math.round(confirmedShowRate * 100),
      pending_show_rate_pct: Math.round(pendingShowRate * 100),
      overall_show_rate_pct: Math.round(overallShowRate * 100),
    },
    turnout_projection: {
      qualified_count: qualifiedRows.length,
      confirmed_rsvp_count: confirmedCount,
      declined_rsvp_count: declinedCount,
      pending_rsvp_count: pendingCount,
      expected_players: expectedPlayers,
      tables_needed: tablesNeeded,
      dealers_recommended: dealersRecommended,
      seats_per_table: seatsPerTable,
    },
    scenarios,
    recommended_scenario: recommendedScenario,
  };
}

/**
 * Builds a structured post-event Winner Spotlight & Social Recap payload.
 * @param {Record<string, any>} [opts]
 */
export function buildWinnerSpotlightRecap({
  freeroll = {},
  venueName = '',
  winners = [],
  chopAgreement = null,
  totalHoursLogged = 0,
  nextEvent = null,
} = {}) {
  const safeVenue = String(venueName || freeroll?.venue_name || 'Our Poker Room').trim();
  const eventName = String(freeroll?.name || 'Club Free Roll').trim();
  const sortedWinners = [...(Array.isArray(winners) ? winners : [])].sort((a, b) => {
    const posA = Number(a?.finish_position) || 999999;
    const posB = Number(b?.finish_position) || 999999;
    if (posA !== posB) return posA - posB;
    return (Number(b?.payout_amount) || 0) - (Number(a?.payout_amount) || 0);
  });

  const champion = sortedWinners[0] || null;
  const championName = String(champion?.player_name || 'Tournament Champion').trim();
  const championPayout = round2(Number(champion?.payout_amount) || 0);

  const winnersSum = round2(
    sortedWinners.reduce((sum, w) => sum + Math.max(0, Number(w?.payout_amount) || 0), 0)
  );
  const totalPrizePool = round2(
    Number(freeroll?.completed_payout_total) || winnersSum || Number(freeroll?.prize_pool) || 0
  );
  const totalField = Math.max(
    sortedWinners.length,
    Number(freeroll?.total_field ?? freeroll?.qualified_count ?? 0) || 0
  );
  const safeHours = round1(Math.max(0, Number(totalHoursLogged) || 0));
  const chopMethod = chopAgreement?.method ? String(chopAgreement.method).toUpperCase() : null;

  const formattedChampPayout = championPayout.toLocaleString('en-US');
  const formattedPool = totalPrizePool.toLocaleString('en-US');

  const headline = chopMethod
    ? `${championName} Leads ${chopMethod} Final Table Chop In ${eventName} ($${formattedChampPayout})`
    : `${championName} Wins ${eventName} For $${formattedChampPayout}`;

  let nextEventTeaser = `Stay Tuned At ${safeVenue} For Our Next Promotional Free Roll!`;
  if (nextEvent && nextEvent.name) {
    const nextDate = formatUtcDate(nextEvent.scheduled_date);
    const nextPool = Number(nextEvent.prize_pool) || 0;
    const poolPart = nextPool > 0 ? ` ($${nextPool.toLocaleString('en-US')} Prize Pool)` : '';
    const datePart = nextDate ? ` on ${nextDate}` : '';
    nextEventTeaser = `Next Up: ${nextEvent.name}${poolPart}${datePart}. Start Logging Your Cash Hours Today!`;
  }

  const captionParts = [
    `Congratulations To ${championName} For Taking Down ${eventName} At ${safeVenue} For $${formattedChampPayout}!`,
    `Total Prize Pool: $${formattedPool}${totalField > 0 ? ` | Field: ${totalField} Players` : ''}${safeHours > 0 ? ` | Qualifying Cash Hours: ${safeHours}` : ''}.`,
  ];
  if (chopMethod) {
    captionParts.push(`Final Table Agreed To An Official ${chopMethod} Chop.`);
  }
  captionParts.push(nextEventTeaser);

  return {
    headline,
    champion_name: championName,
    champion_payout: championPayout,
    total_field: totalField,
    total_prize_pool: totalPrizePool,
    total_hours_logged: safeHours,
    chop_method: chopMethod,
    winners_summary: sortedWinners.slice(0, 9).map((w, idx) => ({
      finish_position: Number(w?.finish_position) || idx + 1,
      player_name: String(w?.player_name || `Finisher ${idx + 1}`).trim(),
      payout_amount: round2(Number(w?.payout_amount) || 0),
    })),
    next_event_teaser: nextEventTeaser,
    social_caption: captionParts.join(' '),
    generated_at: new Date().toISOString(),
  };
}

export default {
  parseFreerollSmsReply,
  computeReferralAndIronmanBonuses,
  simulateFreerollEventDay,
  computeHistoricalTurnoutAndOptimizer,
  buildWinnerSpotlightRecap,
};
