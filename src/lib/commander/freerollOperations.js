/**
 * Club Commander Free Rolls Phase 2 Pure Operations Engine
 *
 * Pure, deterministic helpers shared by API routes, staff UI, TV displays,
 * and unit/law tests:
 *  - Dealer Staffing Forecast from 24-Hr RSVP confirmations
 *  - Event-Day Pre-Flight Readiness Checklist
 *  - 1099-MISC ($600+) & W-2G ($5,000+) Tax Threshold Flagging
 *  - Consolation Raffle Tickets & Excess Hour Rollover
 *  - Off-Peak Happy Hour Window Detection
 *  - Anti-Stalling / Micro-Session Audit Detection
 *  - Balanced Table & Seat Draw Generator
 *  - Promotion ROI & Lift Summary Calculator
 */
import { computePayoutBreakdown, normalizeFreerollSettings } from './freerollTemplates';

/**
 * Predicts expected turnout, tables needed, and recommended dealers (tables + 1 brush/string relief).
 */
export function calculateDealerStaffingForecast({
  qualifiedCount = 0,
  confirmedRsvpCount = 0,
  declinedRsvpCount = 0,
  pendingRsvpCount = null,
  seatsPerTable = 9,
} = {}) {
  const qual = Math.max(0, Number(qualifiedCount) || 0);
  const confirmed = Math.max(0, Number(confirmedRsvpCount) || 0);
  const declined = Math.max(0, Number(declinedRsvpCount) || 0);
  const pending =
    pendingRsvpCount !== null && pendingRsvpCount !== undefined
      ? Math.max(0, Number(pendingRsvpCount) || 0)
      : Math.max(0, qual - confirmed - declined);
  const seats = Math.max(6, Math.min(10, Number(seatsPerTable) || 9));

  // Industry cardroom heuristic: 92% of confirmed RSVPs + 55% of unconfirmed pendings show up
  const expectedPlayers =
    confirmed > 0 || declined > 0
      ? Math.min(qual, Math.round(confirmed * 0.92 + pending * 0.55))
      : Math.round(qual * 0.78);

  const tablesNeeded = expectedPlayers > 0 ? Math.ceil(expectedPlayers / seats) : 0;
  // Standard live poker room ratio: 1 dealer per table + 1 relief dealer per 4 tables (min +1 relief)
  const reliefDealers = tablesNeeded > 0 ? Math.max(1, Math.ceil(tablesNeeded / 4)) : 0;
  const dealersRecommended = tablesNeeded + reliefDealers;

  return {
    qualifiedCount: qual,
    confirmedRsvpCount: confirmed,
    declinedRsvpCount: declined,
    pendingRsvpCount: pending,
    expectedPlayers,
    tablesNeeded,
    dealersRecommended,
  };
}

/**
 * Computes event-day Pre-Flight Readiness status bar for floor supervisors.
 */
export function computePreFlightReadiness(freeroll, rows = []) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const list = Array.isArray(rows) ? rows : [];
  const qualified = list.filter((r) => r.is_qualified && !r.is_alternate);
  const alternates = list.filter((r) => r.is_alternate);
  const confirmedRsvp = qualified.filter((r) => r.rsvp_status === 'confirmed').length;
  const declinedRsvp = qualified.filter((r) => r.rsvp_status === 'declined').length;
  const checkedIn = list.filter((r) => Boolean(r.attendance?.checked_in_at)).length;
  const registered = list.filter((r) => Boolean(r.attendance?.registered_at)).length;
  const seeded = list.filter((r) => Boolean(r.seeded_entry_id)).length;
  const flagged = list.filter((r) => Boolean(r.audit_flag)).length;
  const addonPaidCount = list.filter((r) => Boolean(r.dealer_addon_paid)).length;
  const addonTotalCollected = list.reduce((sum, r) => sum + (r.dealer_addon_paid ? Number(r.dealer_addon_amount) || 0 : 0), 0);

  const staffing = calculateDealerStaffingForecast({
    qualifiedCount: qualified.length,
    confirmedRsvpCount: confirmedRsvp,
    declinedRsvpCount: declinedRsvp,
    seatsPerTable: settings.rsvp?.seats_per_table || 9,
  });

  const payouts = computePayoutBreakdown(Number(freeroll?.prize_pool) || 0, settings.payout_config);
  const payoutSum = payouts.reduce((s, r) => s + r.amount, 0);
  const payoutsVerified = Number(freeroll?.prize_pool || 0) === 0 || payoutSum === Math.round(Number(freeroll?.prize_pool || 0));
  const taxFlags = computeTaxThresholdFlags(Number(freeroll?.prize_pool) || 0, settings.payout_config, settings.tax_reporting);

  return {
    qualifiedCount: qualified.length,
    alternateCount: alternates.length,
    registeredCount: registered,
    checkedInCount: checkedIn,
    seededCount: seeded,
    flaggedCount: flagged,
    addonPaidCount,
    addonTotalCollected,
    tournamentLinked: Boolean(settings.linked_tournament_id),
    snapshotFrozen: Boolean(freeroll?.frozen_at),
    payoutsVerified,
    taxFlags,
    staffing,
    readyToDeal: Boolean(settings.linked_tournament_id) && payoutsVerified && flagged === 0 && qualified.length > 0,
  };
}

/**
 * Flags finishing places crossing US promotional 1099-MISC ($600+) or W-2G ($5,000+) thresholds.
 */
export function computeTaxThresholdFlags(prizePool, payoutConfig = {}, taxConfig = {}) {
  const rows = computePayoutBreakdown(prizePool, payoutConfig);
  const thresh1099 = Math.max(0, Number(taxConfig?.flag_1099_threshold ?? 600));
  const threshW2g = Math.max(0, Number(taxConfig?.flag_w2g_threshold ?? 5000));

  const places1099 = rows.filter((r) => r.amount >= thresh1099 && r.amount < threshW2g);
  const placesW2g = rows.filter((r) => r.amount >= threshW2g);

  return {
    has1099: places1099.length > 0 || placesW2g.length > 0,
    hasW2g: placesW2g.length > 0,
    places1099Count: places1099.length + placesW2g.length,
    placesW2gCount: placesW2g.length,
    maxSinglePayout: rows.length ? rows[0].amount : 0,
  };
}

/**
 * Consolation raffle tickets for players who logged hours below threshold.
 */
export function computeConsolationTickets(hoursLogged, threshold, config = {}) {
  if (!config?.enabled) return 0;
  const hrs = Math.max(0, Number(hoursLogged) || 0);
  const thr = Math.max(0, Number(threshold) || 0);
  if (hrs <= 0 || (thr > 0 && hrs >= thr)) return 0;
  const step = Math.max(0.5, Number(config.hours_per_ticket) || 2);
  const maxTickets = Math.max(1, Number(config.max_tickets) || 10);
  return Math.min(maxTickets, Math.floor(hrs / step));
}

/**
 * Excess hours carried over into the next weekly/monthly series freeroll.
 */
export function computeRolloverHours(hoursLogged, threshold, config = {}) {
  if (!config?.enabled) return 0;
  const hrs = Math.max(0, Number(hoursLogged) || 0);
  const thr = Math.max(0, Number(threshold) || 0);
  if (hrs <= thr) return 0;
  const excess = hrs - thr;
  const pct = Math.max(0, Math.min(100, Number(config.percent) || 25));
  const cap = Math.max(0, Number(config.max_hours_cap) || 10);
  const rolled = Math.round(((excess * pct) / 100) * 10) / 10;
  return cap > 0 ? Math.min(cap, rolled) : rolled;
}

/**
 * Deterministic check whether a session start timestamp falls inside an off-peak weekday window
 * (e.g. Mon-Thu 10:00-16:00 or Late Night 01:00-06:00).
 */
export function isWithinOffPeakWindow(isoTimestamp, scheduleText = '') {
  if (!isoTimestamp) return false;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return false;
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const hour = d.getUTCHours();
  const text = String(scheduleText || '').toLowerCase();

  // Default Mon-Thu 10AM-4PM window when schedule mentions weekday/mon-thu or is unspecified
  const isWeekdayMonThu = day >= 1 && day <= 4;
  if (text.includes('late') && hour >= 1 && hour < 6) return true;
  if (isWeekdayMonThu && hour >= 10 && hour < 16) return true;
  return false;
}

/**
 * Flags suspicious hour-padding / anti-stalling patterns across a player's cash sessions.
 */
export function detectAntiStallingFlag(sessions = []) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length === 0) return null;

  let microSessions = 0;
  let totalMinutes = 0;
  let totalPaused = 0;

  for (const s of list) {
    const mins = Math.max(0, Number(s.duration_minutes ?? s.total_time_minutes ?? 0));
    const paused = Math.max(0, Number(s.total_paused_minutes ?? 0));
    totalMinutes += mins;
    totalPaused += paused;
    if (mins > 0 && mins < 10) microSessions += 1;
  }

  if (microSessions >= 4) {
    return `Review: ${microSessions} Micro-Sessions (<10m)`;
  }
  if (totalMinutes >= 120 && totalPaused / totalMinutes >= 0.35) {
    return `Review: High Away Ratio (${Math.round((totalPaused / totalMinutes) * 100)}%)`;
  }
  return null;
}

/**
 * Generates balanced random-style table & seat draw assignments for checked-in players.
 */
export function generateSeatDrawAssignments(rows = [], seatsPerTable = 9) {
  const seats = Math.max(6, Math.min(10, Number(seatsPerTable) || 9));
  const list = [...(rows || [])];
  if (!list.length) return [];

  const tableCount = Math.ceil(list.length / seats);
  // Deterministic Fisher-Yates shuffle seeded cleanly using player id hashes + timestamp
  const scored = list
    .map((row, i) => ({
      row,
      key: `${row.id || i}:${row.player_name || ''}`.split('').reduce((h, ch) => ((h * 31 + ch.charCodeAt(0)) >>> 0), 7),
    }))
    .sort((a, b) => a.key - b.key);

  const assignments = [];
  for (let idx = 0; idx < scored.length; idx += 1) {
    const tableNumber = (idx % tableCount) + 1;
    const seatNumber = Math.floor(idx / tableCount) + 1;
    assignments.push({
      qualification_id: scored[idx].row.id,
      player_name: scored[idx].row.player_name,
      seat_draw_table: tableNumber,
      seat_draw_seat: seatNumber,
    });
  }
  return assignments;
}

/**
 * Computes Promo ROI & lift metrics for owners.
 */
export function computeFreerollRoi(freeroll, rows = [], { estimatedHourlyRoomRevenue = 12 } = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const list = Array.isArray(rows) ? rows : [];
  const prizePool = Math.max(0, Number(freeroll?.prize_pool) || 0);
  const sponsorContrib = settings.sponsor?.enabled ? Math.max(0, Number(settings.sponsor.contribution_amount) || 0) : 0;
  const netHouseCost = Math.max(0, prizePool - sponsorContrib);

  const totalHoursLogged = Math.round(list.reduce((s, r) => s + (Number(r.hours_logged) || 0), 0) * 10) / 10;
  const qualifiedCount = list.filter((r) => r.is_qualified && !r.is_alternate).length;
  const checkedInCount = list.filter((r) => Boolean(r.attendance?.checked_in_at)).length;
  const showUpRatePct = qualifiedCount > 0 ? Math.round((checkedInCount / qualifiedCount) * 100) : 0;
  const dealerAddonCount = list.filter((r) => Boolean(r.dealer_addon_paid)).length;
  const dealerAddonRevenue = list.reduce((s, r) => s + (r.dealer_addon_paid ? Number(r.dealer_addon_amount) || 0 : 0), 0);

  const estimatedRoomRevenue = Math.round(totalHoursLogged * estimatedHourlyRoomRevenue);
  const roiRatio = netHouseCost > 0 ? Math.round((estimatedRoomRevenue / netHouseCost) * 100) / 100 : null;

  return {
    prizePool,
    sponsorContribution: sponsorContrib,
    netHouseCost,
    totalHoursLogged,
    qualifiedCount,
    checkedInCount,
    showUpRatePct,
    dealerAddonCount,
    dealerAddonRevenue,
    estimatedRoomRevenue,
    roiRatio,
  };
}

/**
 * Computes progressive live prize pool accrued from logged cash hours.
 */
export function computeProgressivePool(freeroll, totalHoursLogged = 0) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const basePool = Math.max(0, Number(freeroll?.prize_pool) || 0);
  const cfg = settings.progressive_pool || {};
  if (!cfg.enabled) {
    return {
      enabled: false,
      basePool,
      accruedAmount: Math.max(0, Number(freeroll?.progressive_pool_accrued) || 0),
      effectivePrizePool: basePool,
    };
  }
  const rate = Math.max(0, Number(cfg.rate_per_hour) || 0);
  const cap = Math.max(0, Number(cfg.cap) || 0);
  const rawAccrued = Math.round(Math.max(0, Number(totalHoursLogged) || 0) * rate * 100) / 100;
  const accruedAmount = cap > 0 ? Math.min(cap, rawAccrued) : rawAccrued;
  return {
    enabled: true,
    basePool,
    accruedAmount,
    effectivePrizePool: Math.round((basePool + accruedAmount) * 100) / 100,
  };
}

/**
 * Computes player show-up reliability and repeat no-show flags across freeroll history.
 */
export function computeNoShowReliability(historyRows = [], noShowConfig = {}) {
  const rows = Array.isArray(historyRows) ? historyRows : [];
  const qualifiedEvents = rows.filter((r) => Boolean(r.is_qualified || r.checked_in_at || r.rsvp_status === 'no_show'));
  const checkedInEvents = rows.filter((r) => Boolean(r.checked_in_at || r.attendance?.checked_in_at));
  const noShowEvents = rows.filter((r) => r.rsvp_status === 'no_show');

  // Count consecutive no-shows from most recent event backward
  let consecutiveNoShows = 0;
  const ordered = [...rows].sort((a, b) => {
    const ta = new Date(a.scheduled_date || a.created_at || 0).getTime();
    const tb = new Date(b.scheduled_date || b.created_at || 0).getTime();
    return tb - ta;
  });
  for (const r of ordered) {
    if (r.rsvp_status === 'no_show') {
      consecutiveNoShows += 1;
    } else if (r.checked_in_at || r.attendance?.checked_in_at) {
      break;
    }
  }

  const showUpRatePct =
    qualifiedEvents.length > 0 ? Math.round((checkedInEvents.length / qualifiedEvents.length) * 100) : 100;
  const maxAllowed = Math.max(1, Number(noShowConfig?.max_consecutive_no_shows) || 2);
  const flaggedRepeatNoShow = Boolean(noShowConfig?.enabled && consecutiveNoShows >= maxAllowed);

  return {
    totalQualified: qualifiedEvents.length,
    totalCheckedIn: checkedInEvents.length,
    totalNoShows: noShowEvents.length,
    consecutiveNoShows,
    showUpRatePct,
    flaggedRepeatNoShow,
  };
}

/**
 * Computes series-over-series lift & benchmark trend across a parent_series_id chain.
 */
export function computeSeriesTrendMetrics(seriesEvents = []) {
  const list = [...(Array.isArray(seriesEvents) ? seriesEvents : [])].sort((a, b) => {
    const ta = new Date(a.scheduled_date || a.created_at || 0).getTime();
    const tb = new Date(b.scheduled_date || b.created_at || 0).getTime();
    return ta - tb;
  });

  const points = list.map((ev, idx) => {
    const pool = Math.max(0, Number(ev.prize_pool) || 0) + Math.max(0, Number(ev.progressive_pool_accrued) || 0);
    const hours = Math.round((Number(ev.total_hours_logged) || 0) * 10) / 10;
    const qualified = Number(ev.qualified_count) || 0;
    const checkedIn = Number(ev.checked_in_count) || 0;
    const addonCollected = Number(ev.addon_collected) || 0;
    const showUpRatePct = qualified > 0 ? Math.round((checkedIn / qualified) * 100) : 0;
    const hoursPerDollar = pool > 0 ? Math.round((hours / pool) * 1000) / 1000 : 0;
    return {
      index: idx + 1,
      id: ev.id,
      name: ev.name || `Event ${idx + 1}`,
      scheduled_date: ev.scheduled_date || null,
      prize_pool: pool,
      total_hours_logged: hours,
      qualified_count: qualified,
      checked_in_count: checkedIn,
      show_up_rate_pct: showUpRatePct,
      addon_collected: addonCollected,
      hours_per_dollar: hoursPerDollar,
    };
  });

  const latest = points.length > 0 ? points[points.length - 1] : null;
  const previous = points.length > 1 ? points[points.length - 2] : null;
  const hoursDeltaPct =
    latest && previous && previous.total_hours_logged > 0
      ? Math.round(((latest.total_hours_logged - previous.total_hours_logged) / previous.total_hours_logged) * 100)
      : null;

  return {
    eventCount: points.length,
    points,
    latest,
    previous,
    hoursDeltaPct,
  };
}

/**
 * Consolidates Day 1A / 1B / 1C bagged stacks for multi-flight freeroll finales.
 * Supports `best_stack_forward` (keeps highest bag) and `multi_bag_bonus` (tracks extra bags).
 */
export function computeMultiFlightBagMerge(flightRows = [], mode = 'best_stack_forward', multiBagBonusAmount = 0) {
  const byPlayer = new Map();
  for (const r of Array.isArray(flightRows) ? flightRows : []) {
    const key = r.player_id ? `id:${r.player_id}` : `name:${String(r.player_name || '').trim().toLowerCase()}`;
    if (!key || key === 'name:') continue;
    const bag = Math.max(0, Number(r.bagged_chips ?? r.starting_chips) || 0);
    if (bag <= 0) continue;
    const existing = byPlayer.get(key);
    if (!existing) {
      byPlayer.set(key, {
        player_id: r.player_id || null,
        player_name: r.player_name || 'Flight Qualifier',
        best_bag: bag,
        bags_count: 1,
        source_flight_id: r.freeroll_id || r.source_flight_id || null,
        tier_label: r.tier_label || 'Day 2 Bag',
        multi_bag_bonus: 0,
      });
    } else {
      existing.bags_count += 1;
      if (bag > existing.best_bag) {
        existing.best_bag = bag;
        existing.source_flight_id = r.freeroll_id || r.source_flight_id || existing.source_flight_id;
      }
      if (mode === 'multi_bag_bonus' && Number(multiBagBonusAmount) > 0) {
        existing.multi_bag_bonus = (existing.bags_count - 1) * Number(multiBagBonusAmount);
      }
    }
  }
  return Array.from(byPlayer.values()).sort((a, b) => b.best_bag - a.best_bag);
}

/**
 * Builds a structured Official Promotional House Rules spec from live freeroll settings
 * for 1-page printable cage/podium regulatory posting.
 */
export function buildOfficialHouseRulesSpec(freeroll = {}, venueName = '') {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const reg = settings.registration_rules || {};
  const tc = settings.tournament_config || {};
  const bc = settings.bonus_chips || {};
  const pc = settings.payout_config || {};
  const prog = computeProgressivePool(freeroll, 0);
  const payouts = computePayoutBreakdown(prog.effectivePrizePool, pc);
  const taxFlags = computeTaxThresholdFlags(prog.effectivePrizePool, pc, settings.tax_reporting);

  return {
    venueName: String(venueName || freeroll?.venue_name || 'Poker Room').trim(),
    eventName: String(freeroll?.name || 'Club Promotional Free Roll').trim(),
    scheduledDate: freeroll?.scheduled_date || null,
    qualificationStart: freeroll?.qualification_start || null,
    qualificationEnd: freeroll?.qualification_end || null,
    qualificationType: freeroll?.qualification_type || 'cash_hours',
    qualificationThreshold: Number(freeroll?.qualification_threshold) || 0,
    prizePool: prog.effectivePrizePool,
    basePrizePool: prog.basePool,
    progressiveEnabled: prog.enabled,
    progressiveRatePerHour: Number(settings.progressive_pool?.rate_per_hour) || 0,
    maxQualifiers: Number(freeroll?.max_qualifiers) || 0,
    eligibleGames: Array.isArray(freeroll?.qualification_game_types) ? freeroll.qualification_game_types : ['nlhe'],
    minStakes: freeroll?.qualification_min_stakes || 'All Eligible Cash Stakes',
    excludedTables: Array.isArray(settings.table_eligibility?.excluded_table_numbers)
      ? settings.table_eligibility.excluded_table_numbers
      : [],
    offPeakMultiplier: Number(settings.off_peak_multiplier) || 1,
    offPeakSchedule: settings.off_peak_schedule || '',
    stackConfig: settings.stack_config,
    bonusChips: bc,
    tournamentConfig: tc,
    registrationRules: reg,
    doubleQualifierPolicy: settings.double_qualifier_policy,
    doubleQualifierBonusChips: Number(settings.double_qualifier_bonus_chips) || 0,
    doubleQualifierVoucherValue: Number(settings.double_qualifier_voucher_value) || 0,
    payouts,
    chopPolicy: pc.chop_policy || 'icm_allowed',
    taxFlags,
    sponsor: settings.sponsor?.enabled && settings.sponsor?.name ? settings.sponsor : null,
    customRulesText: freeroll?.qualification_rules_text || '',
  };
}
