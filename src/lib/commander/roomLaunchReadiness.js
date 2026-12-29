// @ts-check
/**
 * Pure New-Room Launch Readiness Pre-Flight Evaluator (Phase 7 - P7-14)
 *
 * Evaluates 7 operational gates required before a poker room goes live:
 *  1. venue_profile_complete
 *  2. owner_pin_configured
 *  3. tables_and_games_active
 *  4. opening_bank_configured
 *  5. printer_online
 *  6. tv_display_paired
 *  7. comms_or_billing_ready
 *
 * Zero external I/O so it can be unit-tested deterministically and reused
 * by both `/api/system/launch-readiness` and UI preview modes.
 */

export const LAUNCH_READINESS_GATES = Object.freeze([
  'venue_profile_complete',
  'owner_pin_configured',
  'tables_and_games_active',
  'opening_bank_configured',
  'printer_online',
  'tv_display_paired',
  'comms_or_billing_ready',
]);

/**
 * @typedef {Object} LaunchReadinessSnapshot
 * @property {{ name?: string | null, timezone?: string | null, city?: string | null, state?: string | null, address?: string | null } | null} [venue]
 * @property {boolean} [venue_profile_complete]
 * @property {boolean} [owner_pin_configured]
 * @property {number} [staff_with_pin_count]
 * @property {number} [active_tables_count]
 * @property {number} [active_games_count]
 * @property {number} [game_types_count]
 * @property {boolean} [tables_and_games_active]
 * @property {boolean} [opening_bank_configured]
 * @property {boolean} [cage_vault_configured]
 * @property {number} [opening_bank_cents]
 * @property {boolean} [printer_online]
 * @property {number} [printers_online_count]
 * @property {boolean} [tv_display_paired]
 * @property {number} [displays_online_count]
 * @property {number} [displays_paired_count]
 * @property {boolean} [comms_or_billing_ready]
 * @property {boolean} [twilio_configured]
 * @property {boolean} [email_configured]
 * @property {boolean} [billing_active]
 */

/**
 * @typedef {Object} LaunchReadinessCheck
 * @property {string} key
 * @property {string} label
 * @property {boolean} passed
 * @property {'blocking' | 'recommended'} severity
 * @property {string} detail
 * @property {string} action_href
 */

/**
 * @param {unknown} value
 * @returns {number}
 */
function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Evaluate all 7 New-Room Launch Readiness pre-flight gates from a venue snapshot.
 *
 * @param {LaunchReadinessSnapshot} [snapshot]
 * @returns {{
 *   ready: boolean,
 *   passed_count: number,
 *   total_gates: number,
 *   score_pct: number,
 *   blocking_gates: string[],
 *   checks: LaunchReadinessCheck[],
 * }}
 */
export function evaluateRoomLaunchReadiness(snapshot = {}) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const venue = snap.venue && typeof snap.venue === 'object' ? snap.venue : null;

  const venueProfilePassed = snap.venue_profile_complete === true || Boolean(
    venue
    && nonEmptyString(venue.name)
    && nonEmptyString(venue.timezone)
    && (nonEmptyString(venue.city) || nonEmptyString(venue.address)),
  );

  const staffPinCount = toCount(snap.staff_with_pin_count);
  const ownerPinPassed = snap.owner_pin_configured === true || staffPinCount > 0;

  const activeTablesCount = toCount(snap.active_tables_count);
  const activeGamesCount = toCount(snap.active_games_count) || toCount(snap.game_types_count);
  const tablesAndGamesPassed = snap.tables_and_games_active === true
    || (activeTablesCount > 0 && activeGamesCount > 0);

  const openingBankCents = toCount(snap.opening_bank_cents);
  const openingBankPassed = snap.opening_bank_configured === true
    || snap.cage_vault_configured === true
    || openingBankCents > 0;

  const printersOnlineCount = toCount(snap.printers_online_count);
  const printerOnlinePassed = snap.printer_online === true || printersOnlineCount > 0;

  const displaysPairedCount = Math.max(
    toCount(snap.displays_online_count),
    toCount(snap.displays_paired_count),
  );
  const tvDisplayPassed = snap.tv_display_paired === true || displaysPairedCount > 0;

  const commsOrBillingPassed = snap.comms_or_billing_ready === true
    || snap.twilio_configured === true
    || snap.email_configured === true
    || snap.billing_active === true;

  /** @type {LaunchReadinessCheck[]} */
  const checks = [
    {
      key: 'venue_profile_complete',
      label: 'Venue Profile & Time Zone',
      passed: venueProfilePassed,
      severity: 'blocking',
      detail: venueProfilePassed
        ? 'Venue Name, Time Zone, And Location Are Configured.'
        : 'Add Venue Name, Time Zone, And City Or Street Address In Settings.',
      action_href: '/commander/settings#business-day',
    },
    {
      key: 'owner_pin_configured',
      label: 'Owner / Manager Staff PIN',
      passed: ownerPinPassed,
      severity: 'blocking',
      detail: ownerPinPassed
        ? 'At Least One Owner Or Manager PIN Is Active For Sensitive Operations.'
        : 'Configure An Owner Or Manager Staff PIN Before Opening The Room.',
      action_href: '/commander/staff',
    },
    {
      key: 'tables_and_games_active',
      label: 'Tables & Games Configured',
      passed: tablesAndGamesPassed,
      severity: 'blocking',
      detail: tablesAndGamesPassed
        ? `${activeTablesCount || 1} Active Table(s) And ${activeGamesCount || 1} Game Configuration(s) Ready.`
        : 'Configure At Least One Active Table And One Game/Stakes Type.',
      action_href: '/commander/tables',
    },
    {
      key: 'opening_bank_configured',
      label: 'Opening Cage Bank / Vault',
      passed: openingBankPassed,
      severity: 'blocking',
      detail: openingBankPassed
        ? 'Opening Cage Bank Or Vault Denomination Ledger Is Initialized.'
        : 'Record An Opening Cage Bank Count Before Seating Cash Games.',
      action_href: '/commander/cashier',
    },
    {
      key: 'printer_online',
      label: 'CloudPRNT Receipt Printer',
      passed: printerOnlinePassed,
      severity: 'blocking',
      detail: printerOnlinePassed
        ? `${printersOnlineCount || 1} Receipt Printer(s) Reporting Online And Ready.`
        : 'Connect At Least One Star CloudPRNT Or Thermal Receipt Printer.',
      action_href: '/commander/system-info',
    },
    {
      key: 'tv_display_paired',
      label: 'Room TV Display Paired',
      passed: tvDisplayPassed,
      severity: 'blocking',
      detail: tvDisplayPassed
        ? `${displaysPairedCount || 1} Lobby Or Floor TV Display(s) Paired.`
        : 'Pair At Least One Lobby Waitlist Or Tournament Clock TV Display.',
      action_href: '/commander/displays',
    },
    {
      key: 'comms_or_billing_ready',
      label: 'SMS / Email Or Billing Ready',
      passed: commsOrBillingPassed,
      severity: 'blocking',
      detail: commsOrBillingPassed
        ? 'Player Notifications Or Active Venue Billing Subscription Verified.'
        : 'Enable SMS/Email Notifications Or Verify Active Billing In Settings.',
      action_href: '/commander/settings#notifications',
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const totalGates = checks.length;
  const blockingGates = checks.filter((c) => !c.passed).map((c) => c.key);
  const scorePct = Math.round((passedCount / totalGates) * 100);

  return {
    ready: blockingGates.length === 0,
    passed_count: passedCount,
    total_gates: totalGates,
    score_pct: scorePct,
    blocking_gates: blockingGates,
    checks,
  };
}

export default evaluateRoomLaunchReadiness;
