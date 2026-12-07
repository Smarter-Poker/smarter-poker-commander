/**
 * Normalizes the typed columns of commander_promotions before a write.
 *
 * The promotion editor sends '' for every empty date, time and number field.
 * Postgres rejects '' for date/time/integer/numeric columns, so a promotion
 * saved without a start time (the common case) came back as a 500.
 * Blank becomes null; integer columns are rounded; anything that is not a
 * value of the right shape is reported so the route can answer 400.
 */
const DATE_FIELDS = ['start_date', 'end_date'];
const TIME_FIELDS = ['start_time', 'end_time'];
const INTEGER_FIELDS = ['prize_value', 'min_buyin'];
const NUMERIC_FIELDS = ['min_hours_played'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

function isBlank(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

export function normalizePromotionFields(input) {
  const out = { ...input };
  for (const f of DATE_FIELDS) {
    if (!(f in out)) continue;
    if (isBlank(out[f])) { out[f] = null; continue; }
    const v = String(out[f]).trim().slice(0, 10);
    if (!DATE_RE.test(v)) return { error: `Invalid ${f === 'start_date' ? 'Start' : 'End'} Date` };
    out[f] = v;
  }
  for (const f of TIME_FIELDS) {
    if (!(f in out)) continue;
    if (isBlank(out[f])) { out[f] = null; continue; }
    const v = String(out[f]).trim();
    if (!TIME_RE.test(v)) return { error: `Invalid ${f === 'start_time' ? 'Start' : 'End'} Time` };
    out[f] = v;
  }
  for (const f of INTEGER_FIELDS) {
    if (!(f in out)) continue;
    if (isBlank(out[f])) { out[f] = null; continue; }
    const n = Number(out[f]);
    if (!Number.isFinite(n) || n < 0) return { error: f === 'prize_value' ? 'Invalid Prize Value' : 'Invalid Minimum Buy-In' };
    out[f] = Math.round(n);
  }
  for (const f of NUMERIC_FIELDS) {
    if (!(f in out)) continue;
    if (isBlank(out[f])) { out[f] = null; continue; }
    const n = Number(out[f]);
    if (!Number.isFinite(n) || n < 0) return { error: 'Invalid Minimum Hours' };
    out[f] = n;
  }
  if (out.start_date && out.end_date && out.end_date < out.start_date) {
    return { error: 'End Date Must Be On Or After Start Date' };
  }
  return { value: out };
}
