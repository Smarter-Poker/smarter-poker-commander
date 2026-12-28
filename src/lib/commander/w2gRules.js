// @ts-check
/**
 * W-2G reporting and backup-withholding rules, in one place (2026-12-11).
 *
 * Checked against the IRS Instructions for Forms W-2G and 5754 (Rev. January
 * 2026, now continuous-use) and the Treasury proposed regulations
 * REG-113229-25 (91 FR 20599, April 17, 2026):
 *
 * POKER TOURNAMENTS
 *   File a W-2G when the winnings from one tournament, reduced by that
 *   entry's buy-in, meet or exceed the threshold. The threshold stays $5,000
 *   for 2026; the One Big Beautiful Bill Act's $2,000 figure applies to the
 *   general minimum (slots, bingo, keno, other wagering), not poker. The 2025
 *   instructions said "more than $5,000"; the January 2026 instructions say
 *   "meeting or exceeding", so a net of exactly $5,000 is reported. Reporting
 *   at the boundary is the safe side: an unneeded form costs nothing, a
 *   missing one is a penalty.
 *   Regular gambling withholding does not apply. Backup withholding at 24%
 *   applies when the winner does not furnish a TIN, and it is taken on the
 *   FULL amount of the tournament winnings, not the net. Box 4 is zero
 *   otherwise.
 *
 * ROOM PROMOTIONS (high hand, bad beat, cash-game jackpots, other)
 *   Commander reports these at the general minimum for the year the prize is
 *   paid: $600 through 2025, $2,000 for 2026 (OBBBA section 70433). The
 *   amount is indexed for inflation after 2026; until the IRS publishes the
 *   2027 figure, later years use the last published amount and say so
 *   (`confirmed: false`), so the screen can tell the manager to check it.
 *   Backup withholding for these uses the winnings net of any wager, which
 *   the instructions allow.
 *
 * Commander prepares worksheets and forms; the room's tax adviser confirms
 * them before filing. That warning stays on the Tax Compliance page.
 */

export const POKER_TOURNAMENT_NET_THRESHOLD = 5000;
export const BACKUP_WITHHOLDING_RATE = 0.24;

/** General minimum reporting amount by payment year (IRC 6041 as amended). */
export const MINIMUM_REPORTING_AMOUNT_BY_YEAR = Object.freeze({ 2025: 600, 2026: 2000 });

const FIRST_YEAR = 2025;
const LAST_PUBLISHED_YEAR = 2026;

function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/** The payment year of a 'YYYY-MM-DD' key, a Date, a number, or now. */
export function paymentYear(when) {
  if (typeof when === 'number' && Number.isInteger(when)) return when;
  if (typeof when === 'string' && /^\d{4}/.test(when)) return Number(when.slice(0, 4));
  const d = when instanceof Date ? when : new Date();
  return Number.isNaN(d.getTime()) ? new Date().getUTCFullYear() : d.getUTCFullYear();
}

/**
 * The general minimum for a payment year: `{ amount, year, confirmed }`.
 * `confirmed` is false for a year after the last published figure.
 */
export function minimumReportingAmount(when) {
  const year = paymentYear(when);
  if (year <= FIRST_YEAR) return { amount: MINIMUM_REPORTING_AMOUNT_BY_YEAR[FIRST_YEAR], year, confirmed: true };
  if (MINIMUM_REPORTING_AMOUNT_BY_YEAR[year] !== undefined) {
    return { amount: MINIMUM_REPORTING_AMOUNT_BY_YEAR[year], year, confirmed: true };
  }
  return { amount: MINIMUM_REPORTING_AMOUNT_BY_YEAR[LAST_PUBLISHED_YEAR], year, confirmed: false };
}

export function isTournamentEvent(eventType) {
  return !eventType || eventType === 'tournament_win';
}

/** The reporting threshold for a tax event type paid on `when`. */
export function reportingThreshold(eventType, when) {
  if (isTournamentEvent(eventType)) {
    return { amount: POKER_TOURNAMENT_NET_THRESHOLD, year: paymentYear(when), confirmed: true };
  }
  return minimumReportingAmount(when);
}

/** True when `net` (winnings less wager) needs a W-2G for this event type and year. */
export function isReportable(eventType, net, when) {
  const n = money(net);
  return n > 0 && n >= reportingThreshold(eventType, when).amount;
}

/** The amount backup withholding is taken on: full winnings for a tournament, net otherwise. */
export function backupWithholdingBase(eventType, gross, net) {
  return money(Math.max(0, isTournamentEvent(eventType) ? Number(gross) || 0 : Number(net) || 0));
}

/**
 * Backup withholding applies when the winner did not furnish a TIN
 * (tin_status 'refused'). 'on_file' and an unrecorded status do not withhold:
 * money is never withheld on a guess, and an unrecorded status blocks the form
 * instead (pages/api/tax/w2g.js).
 */
export const TIN_STATUSES = Object.freeze(['on_file', 'refused']);
export function normalizeTinStatus(value) {
  return TIN_STATUSES.includes(value) ? value : null;
}
export function backupWithholdingRequired(tinStatus) {
  return normalizeTinStatus(tinStatus) === 'refused';
}

/** 24% of the base, rounded to the cent. */
export function backupWithholdingAmount(eventType, gross, net) {
  return money(backupWithholdingBase(eventType, gross, net) * BACKUP_WITHHOLDING_RATE);
}
