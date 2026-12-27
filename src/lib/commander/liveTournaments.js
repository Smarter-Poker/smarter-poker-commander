/**
 * Which tournaments the cage can work on right now (2026-12-24). One answer for
 * the Cashier's Live Tournaments board, the scanned player's card and the
 * Tournament Registration window. Pure: no React, no requests.
 *
 * Live today means: in play now, or starting on this business day. An event left
 * in scheduled, registration, running or paused from an earlier day is not live:
 * the Tournament Director closes it out, the cage never sells into it. A finished
 * event stays only while a prize is still owed.
 */
import { rebuyPrice } from './rebuyPrice';
import { displayPlayLevelNumber, parseBlindStructure } from '../parseBlindStructure';
import { registrationRefusal } from './registrationWindow';
import { isEntryPaid } from './payoutPayments';

/** A night event keeps its place after the business day turns over. */
export const LIVE_CARRY_MS = 24 * 60 * 60 * 1000;
/** A multi-day event untouched this long was left behind. */
export const MULTI_DAY_MAX_MS = 14 * LIVE_CARRY_MS;

const ms = (value) => {
  const at = Date.parse(value || '');
  return Number.isFinite(at) ? at : null;
};
const inProgress = (t) => t?.status === 'running' || t?.status === 'paused';

/** `dayStart` and `dayEnd` are the business day's bounds in milliseconds. */
export function isLiveToday(t, { dayStart, dayEnd }) {
  if (!t) return false;
  const scheduled = ms(t.scheduled_start);
  if (inProgress(t)) {
    const started = ms(t.actual_start) ?? scheduled;
    if (started === null) return true;
    if (!t.is_multi_day) return started >= dayStart - LIVE_CARRY_MS;
    const resumes = ms(t.resume_time);
    if (t.status === 'paused' && resumes !== null) return resumes >= dayStart - LIVE_CARRY_MS && resumes < dayEnd;
    return started >= dayStart - MULTI_DAY_MAX_MS;
  }
  if (t.status === 'scheduled' || t.status === 'registration') return scheduled !== null && scheduled >= dayStart && scheduled < dayEnd;
  if (t.status === 'completed') return (ms(t.ended_at) ?? 0) >= dayStart - LIVE_CARRY_MS;
  return false;
}

/** The playing level the clock is on, counted as the rebuy route counts it. */
function playLevel(t) {
  const index = Number(t.current_level) || 0;
  const rows = parseBlindStructure(t.blind_structure);
  return rows.length > 0 && index >= rows.length
    ? displayPlayLevelNumber(rows, rows.length - 1) + (index - (rows.length - 1))
    : displayPlayLevelNumber(t.blind_structure, index);
}

/** Somebody is paid for each knockout, so a busted player only comes back as a new entry, with a new bounty. */
export const hasKnockoutPrize = (t) => ['bounty', 'pko', 'mystery_bounty'].includes(String(t?.tournament_type || '').trim().toLowerCase());

/** The rebuy route's own window (it stays the authority): a level cap of null is no cap, 0 is never. */
export function rebuyIsOpen(t) {
  if (!inProgress(t) || hasKnockoutPrize(t) || !t.allows_rebuys || (t.max_rebuys != null && Number(t.max_rebuys) <= 0)) return false;
  return t.rebuy_end_level == null || playLevel(t) <= Number(t.rebuy_end_level);
}

/** The two ways back in, each open or not. A re-entry is a new entry while late registration lasts. */
export const buyBackWindows = (t) => ({
  rebuy_open: rebuyIsOpen(t),
  reentry_open: inProgress(t) && !registrationRefusal(t) && t.settings?.allows_reentry !== false,
});

/** `payouts` are this event's entries with a recorded prize, or null when they could not be read. */
export function liveTournamentRow(t, payouts) {
  const { settings: _settings, blind_structure: _blinds, payout_structure: _payouts, break_schedule: _breaks, day_end_chip_counts: _bags, final_payouts: _final, ...row } = t;
  const refusal = registrationRefusal(t);
  return {
    ...row,
    play_level: inProgress(t) ? playLevel(t) : null,
    registration_open: !refusal,
    registration_message: refusal?.message || '',
    ...buyBackWindows(t),
    unpaid_prizes: payouts ? payouts.filter((e) => Number(e.payout_amount) > 0 && e.status !== 'cancelled' && !isEntryPaid(e)).length : null,
  };
}

const RANK = { running: 0, paused: 0, registration: 1, scheduled: 1, completed: 2 };

/** In play first, then today's starts, soonest first; finished events last. */
export function liveTournamentRows(tournaments, payoutsById, day) {
  return (tournaments || [])
    .filter((t) => isLiveToday(t, day))
    .map((t) => liveTournamentRow(t, payoutsById ? payoutsById.get(String(t.id)) || [] : null))
    .filter((t) => t.status !== 'completed' || t.unpaid_prizes !== 0)
    .sort((a, b) => (RANK[a.status] - RANK[b.status]) || ((ms(a.scheduled_start) ?? 0) - (ms(b.scheduled_start) ?? 0)));
}

const CAN_REBUY = ['registered', 'seated', 'active', 'eliminated'];

/**
 * How this player buys back in, or null when they cannot: `rebuy` at the rebuy price
 * while the event sells them, else `reentry`, a new entry at the full buy-in, for a
 * player who is out. The cashier presses one key, Rebuy, either way.
 */
export function buyBack(t, entry) {
  const status = String(entry?.status || '').toLowerCase();
  if (!t || !CAN_REBUY.includes(status)) return null;
  const left = t.max_rebuys == null || (Number(entry.rebuy_count) || 0) < Number(t.max_rebuys);
  if (t.rebuy_open && left) return { kind: 'rebuy', price: rebuyPrice(t) };
  return t.reentry_open && status === 'eliminated' ? { kind: 'reentry', price: totalBuyIn(t) } : null;
}
/** The event is selling a way back in, for somebody. */
export const sellsBuyBack = (t) => Boolean(t?.rebuy_open || t?.reentry_open);

export const totalBuyIn = (t) => (Number(t?.buyin_amount) || 0) + (Number(t?.buyin_fee) || 0);
export const dollars = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** One line of plain status for a live event. */
export function liveTournamentStatus(t, locale = []) {
  if (t.status === 'completed') return 'Finished';
  if (inProgress(t)) return `${t.status === 'paused' ? 'Paused' : 'Running'}${t.play_level ? ` · Level ${t.play_level}` : ''}`;
  const start = ms(t.scheduled_start);
  return start === null ? 'Registration Open' : `Starts ${new Date(start).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`;
}
