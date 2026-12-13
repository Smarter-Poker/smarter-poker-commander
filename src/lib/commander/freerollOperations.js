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
