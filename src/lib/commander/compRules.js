// @ts-check
/**
 * Comp rules shared by the Comp System page and its API routes
 * (2026-12-11 comps and high-hands audit). Pure functions, no I/O.
 */

const MEMBERSHIP_LABEL_DAYS = {
  '1 day': 1,
  '1 week': 7,
  '1 month': 30,
  '3 months': 90,
  '6 months': 180,
  '1 year': 365,
};

/** What a membership comp writes at the start of its ledger notes. */
export function membershipCompNotes(days, notes) {
  const n = parseInt(days, 10) || 0;
  const extra = typeof notes === 'string' ? notes.trim() : '';
  return `${n} days${extra ? ` - ${extra}` : ''}`;
}

/**
 * How many membership days a comp-log row granted. New rows carry the number
 * at the start of their notes; older rows only have it in the reason, as
 * "Free Membership - 30 Days" or one of the page's duration labels.
 * Returns 0 when the row does not say.
 */
export function membershipCompDays(entry) {
  const notes = String(entry?.notes || '');
  const fromNotes = notes.match(/^(\d+)\s*days\b/i);
  if (fromNotes) return parseInt(fromNotes[1], 10) || 0;

  const reason = String(entry?.reason || '');
  const numbered = reason.match(/Free Membership\s*-\s*(\d+)\s*Days\b/i);
  if (numbered) return parseInt(numbered[1], 10) || 0;
  const labelled = reason.match(/Free Membership\s*-\s*(1 Day|1 Week|1 Month|3 Months|6 Months|1 Year)\b/i);
  if (labelled) return MEMBERSHIP_LABEL_DAYS[labelled[1].toLowerCase()] || 0;
  return 0;
}

/**
 * The membership a member is left with when a membership comp is voided.
 * Only the comped days come off. A member who still has time left after that
 * (they paid for it, or hold another comp) keeps it through the earlier
 * date; otherwise the membership ends now. When the row does not say how many
 * days it granted, the membership ends now, as it always did.
 */
export function membershipAfterCompVoid(currentExpires, days, now = new Date()) {
  const ended = { membership_status: 'expired', membership_expires: now.toISOString() };
  const n = parseInt(days, 10) || 0;
  if (n <= 0 || !currentExpires) return ended;
  const current = new Date(currentExpires);
  if (Number.isNaN(current.getTime()) || current <= now) return ended;
  const next = new Date(current);
  next.setDate(next.getDate() - n);
  if (next <= now) return ended;
  // The status is left alone: a suspended member stays suspended.
  return { membership_expires: next.toISOString() };
}

/**
 * Table minutes a Cash Time redemption buys at the room's hourly rate.
 * 0 when the room has no rate, which means the redemption cannot be made.
 */
export function cashTimeMinutes(amount, hourlyRate) {
  const dollars = Number(amount);
  const rate = Number(hourlyRate);
  if (!Number.isFinite(dollars) || dollars <= 0 || !Number.isFinite(rate) || rate <= 0) return 0;
  return Math.max(1, Math.round((dollars / rate) * 60));
}

/**
 * The sign a comp-log row shows. A redemption takes comps away. A void row
 * carries the signed change it made: negative when it took an award back,
 * positive when it gave a redemption back.
 */
export function compLogSign(entry) {
  if (!entry) return '+';
  if (entry.type === 'redeem' || entry.type === 'expired') return '-';
  if (entry.type === 'void') return (Number(entry.amount) || 0) < 0 ? '-' : '+';
  return '+';
}

const RATE_UNIT_LABELS = {
  hourly: 'hr',
  session: 'session',
  tournament: 'entry',
  buyin: 'buy-in',
  manual: 'award',
  tier: 'hr',
  bonus: 'bonus',
};

/** The unit a comp rate of this type is quoted in ("$2.00/hr", "$5.00/session"). */
export function unitLabelForRateType(rateType) {
  return RATE_UNIT_LABELS[rateType] || 'hr';
}
