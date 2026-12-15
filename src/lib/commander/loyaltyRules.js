/**
 * Validation for Phase 3 loyalty settings (2026-12-14): bonus windows, game
 * multipliers, streak, referral and birthday bonuses. Days are ISO weekdays
 * (1 = Monday ... 7 = Sunday), times are the club's local HH:MM, and a window
 * whose end is not after its start runs past midnight.
 */

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DAY_LABELS = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };

function minutes(hhmm) {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function mult(v, min) {
  const n = Math.round(Number(v) * 100) / 100;
  return Number.isFinite(n) && n >= min && n <= 5 ? n : null;
}

/** Minute ranges a window covers, keyed by ISO day, with overnight spill to the next day. */
function windowRanges(w) {
  const s = minutes(w.start);
  const e = minutes(w.end);
  const out = [];
  for (const d of w.days) {
    if (e > s) out.push([d, s, e]);
    else {
      out.push([d, s, 1440]);
      if (e > 0) out.push([(d % 7) + 1, 0, e]);
    }
  }
  return out;
}

/** Returns { value } or { error }. */
export function parsePromoSchedule(input) {
  if (!Array.isArray(input)) return { error: 'Bonus Windows Must Be A List' };
  if (input.length > 14) return { error: 'Up To 14 Bonus Windows' };
  const value = [];
  for (const raw of input) {
    const days = [...new Set((Array.isArray(raw?.days) ? raw.days : []).map(Number))].sort();
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return { error: 'Pick At Least One Day For Each Window' };
    if (minutes(raw?.start) === null || minutes(raw?.end) === null || raw.start === raw.end) return { error: 'Enter A Start And End Time For Each Window' };
    const m = mult(raw?.multiplier, 1.1);
    if (m === null) return { error: 'Window Multipliers Must Be 1.1x To 5x' };
    value.push({ days, start: raw.start, end: raw.end, multiplier: m, label: String(raw?.label || '').trim().slice(0, 40) });
  }
  const taken = [];
  for (const w of value) {
    for (const [d, s, e] of windowRanges(w)) {
      if (taken.some(([d2, s2, e2]) => d2 === d && s < e2 && s2 < e)) return { error: 'Bonus Windows Cannot Overlap' };
      taken.push([d, s, e]);
    }
  }
  return { value };
}

export function parseGameMultipliers(input) {
  if (!Array.isArray(input)) return { error: 'Game Multipliers Must Be A List' };
  if (input.length > 20) return { error: 'Up To 20 Game Multipliers' };
  const value = [];
  for (const raw of input) {
    const gameType = String(raw?.game_type || '').trim().slice(0, 20);
    const stakes = String(raw?.stakes || '').replace(/\s+/g, '').slice(0, 20);
    if (!gameType && !stakes) return { error: 'Each Multiplier Needs A Game Or Stakes' };
    const m = mult(raw?.multiplier, 1.05);
    if (m === null) return { error: 'Game Multipliers Must Be 1.05x To 5x' };
    value.push({ ...(gameType ? { game_type: gameType } : {}), ...(stakes ? { stakes } : {}), multiplier: m });
  }
  return { value };
}

function bonus(v, max = 100000) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
}

/** Full settings body -> { changes } or { error }. Only fields present are changed. */
export function parseLoyaltySettings(body) {
  const changes = {};
  if (body.promo_schedule !== undefined) {
    const r = parsePromoSchedule(body.promo_schedule);
    if (r.error) return r;
    changes.promo_schedule = r.value;
  }
  if (body.game_multipliers !== undefined) {
    const r = parseGameMultipliers(body.game_multipliers);
    if (r.error) return r;
    changes.game_multipliers = r.value;
  }
  for (const [key, max] of [
    ['streak_days', 7],
    ['streak_bonus', 100000],
    ['referral_bonus', 100000],
    ['birthday_bonus', 100000],
    ['anniversary_bonus', 100000],
    ['carryover_pct', 50],
    ['points_inactivity_expiry_months', 36],
  ]) {
    if (body[key] === undefined) continue;
    const n = bonus(body[key], max);
    if (n === null) return { error: `Enter A Whole Number For ${key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}` };
    changes[key] = n;
  }
  if (body.soft_landing_mode !== undefined) {
    const mode = String(body.soft_landing_mode || '').trim().toLowerCase();
    if (!['none', 'drop_one_tier', 'carryover_pct'].includes(mode)) {
      return { error: 'Soft Landing Mode Must Be None, Drop One Tier, Or Carryover Percentage' };
    }
    changes.soft_landing_mode = mode;
  }
  if (body.store_enabled !== undefined) {
    if (typeof body.store_enabled !== 'boolean') return { error: 'Invalid Store Setting' };
    changes.store_enabled = body.store_enabled;
  }
  if (!Object.keys(changes).length) return { error: 'Nothing To Save' };
  return { changes };
}

export function parseStoreItem(raw) {
  const name = String(raw?.name || '').trim().slice(0, 80);
  if (!name) return { error: 'Name The Reward' };
  const cost = Number(raw?.cost_points);
  if (!Number.isInteger(cost) || cost < 1 || cost > 10000000) return { error: 'Cost Must Be A Whole Number Of Points' };
  let stock = null;
  if (raw?.stock !== undefined && raw?.stock !== null && raw?.stock !== '') {
    stock = Number(raw.stock);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) return { error: 'Stock Must Be A Whole Number' };
  }
  let fmv = null;
  if (raw?.fair_market_value_usd !== undefined && raw?.fair_market_value_usd !== null && raw?.fair_market_value_usd !== '') {
    fmv = Math.round(Number(raw.fair_market_value_usd) * 100) / 100;
    if (!Number.isFinite(fmv) || fmv < 0 || fmv > 1000000) return { error: 'Fair Market Value Must Be Between $0 And $1,000,000' };
  }
  return {
    value: {
      name,
      description: String(raw?.description || '').trim().slice(0, 200),
      cost_points: cost,
      stock,
      ...(fmv !== null ? { fair_market_value_usd: fmv } : {}),
    },
  };
}

/** "Mon-Thu 10:00-14:00 2x" style summary for lists and the kiosk. */
export function describeWindow(w) {
  const days = (w.days || []).map((d) => DAY_LABELS[d]).join(', ');
  return `${w.label ? `${w.label}: ` : ''}${days} ${w.start}-${w.end} ${w.multiplier}x`;
}
