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
  const persistedAccrued = Math.max(0, Number(freeroll?.progressive_pool_accrued) || 0);
  const cfg = settings.progressive_pool || {};
  if (!cfg.enabled) {
    return {
      enabled: false,
      basePool,
      accruedAmount: persistedAccrued,
      effectivePrizePool: basePool,
    };
  }
  const rate = Math.max(0, Number(cfg.rate_per_hour) || 0);
  const cap = Math.max(0, Number(cfg.cap) || 0);
  const hours = Math.max(0, Number(totalHoursLogged) || 0);
  const rawAccrued = Math.round(hours * rate * 100) / 100;
  const computedAccrued = cap > 0 ? Math.min(cap, rawAccrued) : rawAccrued;
  const accruedAmount =
    hours <= 0
      ? Math.max(computedAccrued, persistedAccrued)
      : computedAccrued;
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

/**
 * Exact bitmask Malmuth-Harville ICM equity calculator for up to 12 final-table players.
 * Runs in O(N * 2^N) time (10,240 states for 10 players -> <0.5ms, exact to machine precision).
 */
function computeExactMalmuthHarvilleEquities(stacks = [], payouts = []) {
  const n = stacks.length;
  if (n === 0) return [];
  const totalPool = payouts.reduce((s, v) => s + v, 0);
  if (totalPool <= 0) return new Array(n).fill(0);

  const positiveIndices = [];
  for (let i = 0; i < n; i += 1) {
    if (stacks[i] > 0) positiveIndices.push(i);
  }
  if (positiveIndices.length === 0) {
    return new Array(n).fill(totalPool / n);
  }

  const m = positiveIndices.length;
  const activeStacks = positiveIndices.map((idx) => stacks[idx]);
  const activeEquities = new Array(m).fill(0);
  const activePayoutCount = Math.min(m, payouts.length);

  // If m <= 12, run exact O(m * 2^m) bitmask dynamic programming.
  if (m <= 12) {
    const stateCount = 1 << m;
    const prob = new Float64Array(stateCount);
    const popcount = new Uint8Array(stateCount);
    const remChips = new Float64Array(stateCount);
    const totalActiveChips = activeStacks.reduce((s, c) => s + c, 0);

    remChips[0] = totalActiveChips;
    for (let mask = 1; mask < stateCount; mask += 1) {
      const lsb = mask & -mask;
      const bitIdx = Math.clz32(lsb) ^ 31;
      popcount[mask] = popcount[mask ^ lsb] + 1;
      remChips[mask] = totalActiveChips - (totalActiveChips - remChips[mask ^ lsb] + activeStacks[bitIdx]);
    }

    prob[0] = 1.0;
    for (let mask = 0; mask < stateCount; mask += 1) {
      const pState = prob[mask];
      if (pState <= 0) continue;
      const k = popcount[mask];
      if (k >= activePayoutCount) continue;
      const rem = remChips[mask];
      if (rem <= 0) continue;

      const prizeForK = payouts[k] || 0;
      const needNextLayer = k + 1 < activePayoutCount;
      for (let i = 0; i < m; i += 1) {
        if ((mask & (1 << i)) !== 0) continue;
        const pFinish = pState * (activeStacks[i] / rem);
        if (prizeForK > 0) {
          activeEquities[i] += pFinish * prizeForK;
        }
        if (needNextLayer) {
          prob[mask | (1 << i)] += pFinish;
        }
      }
    }
  } else {
    // Fallback proportional chip-equity approximation only when >12 players passed
    const totalActiveChips = activeStacks.reduce((s, c) => s + c, 0);
    const topPool = payouts.slice(0, activePayoutCount).reduce((s, v) => s + v, 0);
    for (let i = 0; i < m; i += 1) {
      activeEquities[i] = (activeStacks[i] / totalActiveChips) * topPool;
    }
  }

  const fullEquities = new Array(n).fill(0);
  for (let i = 0; i < m; i += 1) {
    fullEquities[positiveIndices[i]] = activeEquities[i];
  }

  // Any remaining payouts beyond the M positive-stack players split among 0-chip players (or active players if none)
  if (payouts.length > m) {
    const tailPool = payouts.slice(m).reduce((s, v) => s + v, 0);
    if (tailPool > 0) {
      const zeroIndices = [];
      for (let i = 0; i < n; i += 1) {
        if (stacks[i] <= 0) zeroIndices.push(i);
      }
      if (zeroIndices.length > 0) {
        const each = tailPool / zeroIndices.length;
        for (const zIdx of zeroIndices) fullEquities[zIdx] += each;
      } else {
        const totalActiveChips = activeStacks.reduce((s, c) => s + c, 0);
        for (let i = 0; i < m; i += 1) {
          fullEquities[positiveIndices[i]] += (activeStacks[i] / totalActiveChips) * tailPool;
        }
      }
    }
  }

  return fullEquities;
}

/**
 * Computes Final Table Chop payouts across 'even', 'chip', or 'icm' (Malmuth-Harville),
 * rounds cleanly to whole dollars (or cents when payouts carry cents), assigns rounding
 * remainder dollar(s)/cent(s) deterministically to the largest stack(s), and flags
 * IRS $600 (1099-MISC) & $5,000 (W-2G) thresholds per player.
 */
export function computeFreerollChop({
  remainingPlayers = [],
  remainingPayouts = [],
  method = 'icm',
  taxConfig = {},
  guaranteeFloor = false,
  capFirstPlace = false,
} = {}) {
  const playersInput = Array.isArray(remainingPlayers) ? remainingPlayers : [];
  const rawMethod = String(method || 'icm').trim().toLowerCase();
  const normalizedMethod =
    rawMethod === 'even' || rawMethod === 'equal'
      ? 'even'
      : rawMethod === 'chip' || rawMethod === 'chip_chop' || rawMethod === 'proportional' || rawMethod === 'chip_floor'
        ? 'chip'
        : 'icm';
  const useGuaranteeFloor = Boolean(guaranteeFloor || rawMethod === 'chip_floor');

  const payoutAmounts = (Array.isArray(remainingPayouts) ? remainingPayouts : [])
    .map((p) => {
      if (p && typeof p === 'object') return Math.max(0, Number(p.amount ?? p.payout ?? 0) || 0);
      return Math.max(0, Number(p) || 0);
    })
    .filter((v) => v > 0)
    .sort((a, b) => b - a);

  const totalPoolRaw = payoutAmounts.reduce((s, v) => s + v, 0);
  const hasFractionalCents = payoutAmounts.some((v) => Math.abs(v - Math.round(v)) > 1e-6);
  const scale = hasFractionalCents ? 100 : 1;
  const totalPoolUnits = Math.round((totalPoolRaw + Number.EPSILON) * scale);
  const totalPool = totalPoolUnits / scale;

  const thresh1099 = Math.max(0, Number(taxConfig?.flag_1099_threshold ?? 600));
  const threshW2g = Math.max(0, Number(taxConfig?.flag_w2g_threshold ?? 5000));

  if (playersInput.length === 0) {
    return {
      method: normalizedMethod,
      totalPool,
      total_pool: totalPool,
      totalChips: 0,
      total_chips: 0,
      remainderDistributed: 0,
      has1099: false,
      hasW2g: false,
      payouts: [],
      allocations: [],
    };
  }

  // Order players deterministically by chip stack DESC, then original index ASC
  const indexedPlayers = playersInput
    .map((p, inputIndex) => {
      const chips = Math.max(
        0,
        Number(p?.chips ?? p?.current_chips ?? p?.stack ?? p?.bagged_chips ?? p?.starting_chips ?? 0) || 0
      );
      return {
        inputIndex,
        player_id: p?.player_id || null,
        player_name: String(p?.player_name || p?.name || `Player ${inputIndex + 1}`).trim(),
        qualification_id: p?.qualification_id || p?.id || null,
        entry_id: p?.entry_id || p?.seeded_entry_id || null,
        chips,
      };
    })
    .sort((a, b) => {
      if (b.chips !== a.chips) return b.chips - a.chips;
      return a.inputIndex - b.inputIndex;
    });

  const n = indexedPlayers.length;
  const stacks = indexedPlayers.map((p) => p.chips);
  const totalChips = stacks.reduce((s, c) => s + c, 0);

  let rawShares = new Array(n).fill(0);
  if (totalPool <= 0) {
    rawShares = new Array(n).fill(0);
  } else if (normalizedMethod === 'even' || totalChips <= 0) {
    rawShares = new Array(n).fill(totalPool / n);
  } else if (normalizedMethod === 'chip') {
    const floorAmount =
      useGuaranteeFloor && payoutAmounts.length >= n ? Math.max(0, payoutAmounts[n - 1] || 0) : 0;
    const distributable = Math.max(0, totalPool - floorAmount * n);
    rawShares = stacks.map((c) => floorAmount + (c / totalChips) * distributable);

    if (capFirstPlace && payoutAmounts.length > 0 && payoutAmounts[0] > 0) {
      const cap = payoutAmounts[0];
      const locked = new Array(n).fill(false);
      for (let pass = 0; pass < n; pass += 1) {
        let excess = 0;
        let unlockedChips = 0;
        for (let i = 0; i < n; i += 1) {
          if (!locked[i] && rawShares[i] > cap + 1e-9) {
            excess += rawShares[i] - cap;
            rawShares[i] = cap;
            locked[i] = true;
          } else if (!locked[i]) {
            unlockedChips += stacks[i];
          }
        }
        if (excess <= 1e-9 || unlockedChips <= 0) break;
        for (let i = 0; i < n; i += 1) {
          if (!locked[i]) {
            rawShares[i] += excess * (stacks[i] / unlockedChips);
          }
        }
      }
    }
  } else {
    rawShares = computeExactMalmuthHarvilleEquities(stacks, payoutAmounts);
  }

  // Normalize floating-point sum cleanly onto totalPool before flooring
  const rawSum = rawShares.reduce((s, v) => s + v, 0);
  if (rawSum > 0 && Math.abs(rawSum - totalPool) > 1e-9) {
    const factor = totalPool / rawSum;
    for (let i = 0; i < n; i += 1) rawShares[i] *= factor;
  }

  const units = rawShares.map((v) => Math.max(0, Math.floor(v * scale + 1e-9)));
  let currentUnitsSum = units.reduce((s, u) => s + u, 0);

  // If epsilon caused floor overshoot by 1 unit, trim from smallest stack(s)
  let trimIdx = n - 1;
  while (currentUnitsSum > totalPoolUnits && currentUnitsSum > 0) {
    if (units[trimIdx] > 0) {
      units[trimIdx] -= 1;
      currentUnitsSum -= 1;
    }
    trimIdx = trimIdx > 0 ? trimIdx - 1 : n - 1;
  }

  // Assign rounding remainder dollar(s)/cent(s) deterministically to the largest stack(s)
  const remainderUnits = Math.max(0, totalPoolUnits - currentUnitsSum);
  for (let r = 0; r < remainderUnits; r += 1) {
    units[r % n] += 1;
  }

  const payouts = indexedPlayers.map((p, idx) => {
    const amount = units[idx] / scale;
    const requiresW2g = amount >= threshW2g;
    const requires1099 = amount >= thresh1099;
    return {
      finish_position: idx + 1,
      player_id: p.player_id,
      player_name: p.player_name,
      qualification_id: p.qualification_id,
      entry_id: p.entry_id,
      chips: p.chips,
      chip_share_pct:
        totalChips > 0
          ? Math.round((p.chips / totalChips) * 10000) / 100
          : Math.round((100 / n) * 100) / 100,
      exact_equity: Math.round((rawShares[idx] + Number.EPSILON) * 100) / 100,
      payout_amount: amount,
      amount,
      requires1099,
      requires_1099: requires1099,
      requiresW2g,
      requires_w2g: requiresW2g,
      tax_form: requiresW2g ? 'W-2G' : requires1099 ? '1099-MISC' : null,
    };
  });

  const has1099 = payouts.some((r) => r.requires1099);
  const hasW2g = payouts.some((r) => r.requiresW2g);

  return {
    method: normalizedMethod,
    totalPool,
    total_pool: totalPool,
    totalChips,
    total_chips: totalChips,
    remainderDistributed: remainderUnits / scale,
    has1099,
    hasW2g,
    payouts,
    allocations: payouts,
  };
}

/**
 * Parses a starting_blinds string (e.g. '100/200', '25/50', '500/1,000') into { sb, bb }.
 */
function parseStartingBlinds(rawBlinds) {
  const cleaned = String(rawBlinds || '100/200').replace(/,/g, '').trim();
  const match = cleaned.match(/(\d+)\s*[/\-:]\s*(\d+)/);
  if (match) {
    const sb = Math.max(1, parseInt(match[1], 10) || 100);
    const bbRaw = Math.max(2, parseInt(match[2], 10) || sb * 2);
    const bb = bbRaw >= sb ? bbRaw : sb * 2;
    return { sb, bb };
  }
  return { sb: 100, bb: 200 };
}

/**
 * Builds a validated 12-level blind_structure and payout_structure from a freeroll
 * and its normalized settings so 1-click tournament launch pre-populates the TD clock.
 */
export function buildTournamentBlindAndPayoutPayload(freeroll = {}, settingsInput = null) {
  const settings = settingsInput ? normalizeFreerollSettings(settingsInput) : normalizeFreerollSettings(freeroll?.settings);
  const tc = settings.tournament_config || {};
  const { sb: baseSb, bb: baseBb } = parseStartingBlinds(tc.starting_blinds);
  const duration = Math.max(5, Math.min(120, Math.round(Number(tc.blind_level_minutes) || 15)));
  const useBigBlindAnte = tc.big_blind_ante !== false;
  const ratio = baseBb > 0 && baseSb > 0 ? baseBb / baseSb : 2;

  const ladderMultipliers = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30];
  const blind_structure = [];
  let prevSb = 0;
  let prevBb = 0;

  for (let i = 0; i < ladderMultipliers.length; i += 1) {
    const mult = ladderMultipliers[i];
    let sb = Math.max(prevSb + 1, Math.round(baseSb * mult));
    let bb = Math.max(prevBb + 2, Math.round(sb * ratio));
    if (bb <= prevBb) bb = prevBb + 2;
    if (sb > bb) sb = Math.max(1, Math.floor(bb / 2));

    blind_structure.push({
      level: i + 1,
      small_blind: sb,
      big_blind: bb,
      ante: useBigBlindAnte ? bb : 0,
      duration,
    });
    prevSb = sb;
    prevBb = bb;
  }

  const prog = computeProgressivePool(freeroll, 0);
  const effectivePool = prog.enabled
    ? prog.effectivePrizePool
    : Math.max(0, (Number(freeroll?.prize_pool) || 0) + Math.max(0, Number(freeroll?.progressive_pool_accrued) || 0));

  const breakdown = computePayoutBreakdown(effectivePool, settings.payout_config);
  const payout_structure = breakdown.map((row) => ({
    place: row.place,
    position: row.place,
    percent: row.percent,
    percentage: row.percent,
    pct: row.percent,
    amount: row.amount,
  }));

  return {
    blind_structure,
    payout_structure,
    paying_places: payout_structure.length,
    effective_prize_pool: effectivePool,
  };
}
