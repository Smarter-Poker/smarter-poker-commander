// @ts-check
/**
 * Period comparisons for owner reports (2026-12-11, round 3 lane owner-reports).
 *
 * "The previous equal period" is the same number of BUSINESS DAYS immediately
 * before the period on screen: the last 7 business days are compared with the
 * 7 before them, one closed day with the day before it, a Monday-to-Sunday
 * week with the week before. Windows are counted in venue business-day keys
 * (YYYY-MM-DD) and turned into instants with businessDayRange, so DST days
 * and the room's rollover hour are honoured; the old millisecond arithmetic
 * (end minus start, shifted back) drifted by an hour across a DST change and
 * by most of a day when the window started mid-day.
 *
 * Pure functions. Used by the Reports Hub summary route and its Shift Packet
 * CSV / Print, the weekly owner email and the scheduled report emails.
 */
import { addDaysToKey, businessDayRange, diffDaysKeys, isDateKey } from './businessDate';

/** Business days in each preset window, today included: the "7 Days", "30 Days" and "90 Days" buttons. */
export const REPORT_WINDOW_DAYS = Object.freeze({ today: 1, week: 7, month: 30, quarter: 90 });

/** Number of business days from startKey to endKey inclusive, or 0 for a bad or reversed pair. */
export function businessDaysInPeriod(startKey, endKey) {
  if (!isDateKey(startKey) || !isDateKey(endKey)) return 0;
  const n = diffDaysKeys(startKey, endKey);
  return Number.isFinite(n) && n >= 0 ? n + 1 : 0;
}

/** The preset window ending on `todayKey` as business-day keys, or null for an unknown preset. */
export function presetPeriodKeys(range, todayKey) {
  const days = REPORT_WINDOW_DAYS[range];
  if (!days || !isDateKey(todayKey)) return null;
  return { startKey: addDaysToKey(todayKey, -(days - 1)), endKey: todayKey, days };
}

/** The same number of business days immediately before startKey..endKey. Null for a bad period. */
export function previousEqualPeriod(startKey, endKey) {
  const days = businessDaysInPeriod(startKey, endKey);
  if (!days) return null;
  return { startKey: addDaysToKey(startKey, -days), endKey: addDaysToKey(startKey, -1), days };
}

/**
 * Business-day keys as an instant window: start is when the first day began,
 * end is when the last day ends (exclusive), endInclusive the instant before.
 */
export function periodInstants(startKey, endKey, timeZone, rolloverHour = 0) {
  const first = businessDayRange(startKey, timeZone, rolloverHour);
  const last = businessDayRange(endKey, timeZone, rolloverHour);
  if (!first || !last) return null;
  return {
    start: first.start,
    end: last.end,
    endInclusive: new Date(new Date(last.end).getTime() - 1).toISOString(),
  };
}

function finite(v) {
  // A missing figure is unknown, not zero: Number(null) is 0.
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(n, places) {
  const f = 10 ** places;
  return Math.round((n + Number.EPSILON) * f) / f;
}

/** Plain text for one figure: money, count, hours, minutes or percent. */
export function formatFigure(value, kind = 'count') {
  const n = finite(value);
  if (n === null) return 'Unavailable';
  if (kind === 'money') {
    const v = round(n, 2);
    return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (kind === 'hours') return `${round(n, 1).toLocaleString('en-US')}h`;
  if (kind === 'minutes') return `${Math.round(n).toLocaleString('en-US')} Min`;
  if (kind === 'percent') return `${Math.round(n)}%`;
  if (kind === 'decimal') return round(n, 1).toLocaleString('en-US');
  return Math.round(n).toLocaleString('en-US');
}

function formatAmount(n, kind) {
  if (kind === 'percent') return `${Math.round(Math.abs(n))} Pts`;
  return formatFigure(Math.abs(n), kind);
}

/**
 * One figure against the previous equal period.
 * Returns { current, previous, change, change_pct, direction, text } where
 * `change` is current minus previous, `change_pct` is null when the previous
 * period was zero (a percentage of nothing is not a number), and `text` reads
 * "Up $250.10 (+25%)", "Down 3 (-50%)", "Up 4 (None Before)", "No Change" or
 * "Unavailable" when either side could not be read. A percent figure changes
 * in points, never in a percentage of a percentage.
 */
export function compareFigure(current, previous, kind = 'count') {
  const c = finite(current);
  const p = finite(previous);
  if (c === null || p === null) {
    return { current: c, previous: p, change: null, change_pct: null, direction: 'unavailable', text: 'Unavailable' };
  }
  const places = kind === 'money' ? 2 : 1;
  const change = round(c - p, places);
  const changePct = kind === 'percent' || p === 0 ? null : Math.round(((c - p) / Math.abs(p)) * 100);
  if (change === 0) {
    return { current: c, previous: p, change: 0, change_pct: p === 0 ? null : 0, direction: 'same', text: 'No Change' };
  }
  const direction = change > 0 ? 'up' : 'down';
  const word = direction === 'up' ? 'Up' : 'Down';
  const tail = kind === 'percent'
    ? ''
    : p === 0
      ? ' (None Before)'
      : ` (${changePct !== null && changePct > 0 ? '+' : ''}${changePct}%)`;
  return { current: c, previous: p, change, change_pct: changePct, direction, text: `${word} ${formatAmount(change, kind)}${tail}` };
}

/**
 * Rows for a comparison table: [label, current, previous, change] strings.
 * `figures` is [{ label, kind, current, previous }].
 */
export function comparisonRows(figures) {
  return (Array.isArray(figures) ? figures : []).map((f) => {
    const cmp = compareFigure(f.current, f.previous, f.kind);
    return [f.label, formatFigure(f.current, f.kind), formatFigure(f.previous, f.kind), cmp.text];
  });
}

/**
 * The headline figures every owner report compares, read from a
 * computePeriodMetrics result (src/lib/commander/periodMetrics.js).
 *
 * @param {Record<string, any>} [current]
 * @param {Record<string, any>} [previous]
 */
export function headlineFigures(current = {}, previous = {}) {
  /** @type {Record<string, any>} */
  const cur = current && typeof current === 'object' ? current : {};
  /** @type {Record<string, any>} */
  const prev = previous && typeof previous === 'object' ? previous : {};
  /** @type {Record<string, any>} */
  const cb = cur.revenue_breakdown && typeof cur.revenue_breakdown === 'object' ? cur.revenue_breakdown : {};
  /** @type {Record<string, any>} */
  const pb = prev.revenue_breakdown && typeof prev.revenue_breakdown === 'object' ? prev.revenue_breakdown : {};
  return [
    { key: 'total_players', label: 'Total Players', kind: 'count', current: cur.total_players, previous: prev.total_players },
    { key: 'cash_players', label: 'Cash Game Players', kind: 'count', current: cur.cash_players, previous: prev.cash_players },
    { key: 'tournament_entries', label: 'Tournament Entries', kind: 'count', current: cur.tournament_entries, previous: prev.tournament_entries },
    { key: 'table_hours', label: 'Table-Open Hours', kind: 'hours', current: cur.table_hours, previous: prev.table_hours },
    { key: 'seat_hours', label: 'Seat Hours', kind: 'hours', current: cur.seat_hours, previous: prev.seat_hours },
    { key: 'tournaments_run', label: 'Tournaments Run', kind: 'count', current: cur.tournaments_run, previous: prev.tournaments_run },
    { key: 'revenue', label: 'House Revenue', kind: 'money', current: cur.revenue, previous: prev.revenue },
    { key: 'time_revenue', label: 'Time Sales', kind: 'money', current: cb.time_revenue, previous: pb.time_revenue },
    { key: 'membership_revenue', label: 'Membership Sales', kind: 'money', current: cb.membership_revenue, previous: pb.membership_revenue },
    { key: 'tournament_fees', label: 'Tournament House Fees', kind: 'money', current: cb.tournament_fees, previous: pb.tournament_fees },
    { key: 'tournament_prize_pools', label: 'Tournament Prize Pools (Player Funds)', kind: 'money', current: cb.tournament_prize_pools, previous: pb.tournament_prize_pools },
  ];
}
