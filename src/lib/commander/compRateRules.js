/**
 * Comp rate rules (2026-12-11, lane comp-rates-applied). Pure functions, no I/O.
 *
 * The Comps page "Rates" tab stores earn rules in commander_comp_rates. These
 * functions decide which rule a finished seat session earns under and how
 * much. The routes that end a session (time-billing stop, dealer session end,
 * dealer player unseat) read the rows and pass them in; see
 * src/lib/commander/compRateEarning.js. The rule, in full:
 *
 * Hourly rates
 *   A rate matches a session when it is active, belongs to the room, has a
 *   comp value of 0 or more, and:
 *     - its Game Types list is empty, or holds the table's game
 *       (case-insensitive, spaces and punctuation ignored: "NLH" = "nlh");
 *     - its Min Stakes is empty, or the table's stakes are at or above it
 *       (the big blind decides, then the small blind: 2/5 >= 1/3 >= 1/2);
 *       a rate with Min Stakes never matches a table whose stakes cannot be
 *       read as "small/big";
 *     - its Minimum Session Hours is empty, or the session lasted at least
 *       that long.
 *   When several match, the most specific wins, in this order: the highest
 *   Min Stakes; a rate naming games over one for every game; the highest
 *   Minimum Session Hours; the rate marked Default For Type; the oldest rate;
 *   the lowest id. The result never depends on the order rows were read.
 *   Earned = hours / per_unit x comp value x one multiplier (below).
 *   The room's Auto Rake-Back Rate is the floor: the session earns the
 *   higher of the matching rate and the rake-back (chooseSeatAward in
 *   compRateEarning.js), so a rate never lowers what a player earned before
 *   rates applied. With no match, or when rates cannot be read, rake-back pays
 *   exactly as before; a session is never paid both.
 *
 * Per Session rates
 *   The Rates form quotes them "$X/session": a flat comp per finished session.
 *   Same matching and tie-break as hourly; the comp value times one
 *   multiplier is paid once per session, alongside whichever hourly award the
 *   session earned (the room configured both on purpose).
 *
 * Multipliers (never stacked: the single largest that applies is used)
 *   - Weekday or Weekend, by the venue-local calendar day the session started
 *     (Saturday and Sunday are the weekend), always applies;
 *   - VIP, when the member's tier is "vip" (shown as Legacy VIP Access);
 *   - Happy Hour is NOT applied: no screen stores happy hour times (the
 *     promotion editor has no start or end time), so a session cannot be
 *     known to overlap one.
 *   A multiplier that is missing, not a number, or not above 0 counts as 1.
 *
 * Tournament rates: tournamentRateComp() is the rule for one entry. No route
 * calls it yet (see the changelog for why).
 */
import { businessDateKey, dayOfWeekOfKey } from './businessDate';

export const VIP_TIERS = Object.freeze(['vip']);

const round2 = (n) => Math.round(n * 100) / 100;

function num(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** "nlh", "NLH", "N.L.H." all read the same. '' for nothing. */
export function normalizeGame(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** "1/2", "$2/$5", "1/2 Test", "100/200 (200a)" -> { sb, bb }; null when unreadable. */
export function parseStakes(value) {
  const m = /\$?\s*(\d+(?:\.\d+)?)\s*\/\s*\$?\s*(\d+(?:\.\d+)?)/.exec(String(value ?? ''));
  if (!m) return null;
  const sb = Number(m[1]);
  const bb = Number(m[2]);
  if (!Number.isFinite(sb) || !Number.isFinite(bb)) return null;
  return { sb, bb };
}

/** Sign of a - b: the big blind decides, then the small blind. */
function compareStakes(a, b) {
  if (a.bb !== b.bb) return a.bb < b.bb ? -1 : 1;
  if (a.sb !== b.sb) return a.sb < b.sb ? -1 : 1;
  return 0;
}

function gameList(rate) {
  return Array.isArray(rate?.game_types)
    ? rate.game_types.map(normalizeGame).filter(Boolean)
    : [];
}

/** True when the rate is usable at all and the session meets every condition it sets. */
export function rateMatches(rate, ctx) {
  if (!rate || rate.is_active === false) return false;
  const value = num(rate.comp_value);
  if (!Number.isFinite(value) || value < 0) return false;

  const games = gameList(rate);
  if (games.length > 0 && !games.includes(normalizeGame(ctx.gameType))) return false;

  const minStakesRaw = rate.min_stakes ? String(rate.min_stakes).trim() : '';
  if (minStakesRaw) {
    const min = parseStakes(minStakesRaw);
    const at = parseStakes(ctx.stakes);
    if (!min || !at) return false;
    if (compareStakes(at, min) < 0) return false;
  }

  const minHours = num(rate.min_session_hours);
  if (Number.isFinite(minHours) && minHours > 0) {
    if (!(Number(ctx.hours) >= minHours)) return false;
  }
  return true;
}

/** Sort key pieces: higher is more specific. */
function specificity(rate) {
  const min = rate.min_stakes ? parseStakes(rate.min_stakes) : null;
  const minHours = num(rate.min_session_hours);
  return {
    stakes: min || { sb: -1, bb: -1 },
    games: gameList(rate).length > 0 ? 1 : 0,
    hours: Number.isFinite(minHours) ? minHours : 0,
    isDefault: rate.is_default ? 1 : 0,
  };
}

/** Negative when a should win over b. */
export function compareRates(a, b) {
  const sa = specificity(a);
  const sb = specificity(b);
  const st = compareStakes(sa.stakes, sb.stakes);
  if (st !== 0) return -st;
  if (sa.games !== sb.games) return sb.games - sa.games;
  if (sa.hours !== sb.hours) return sb.hours - sa.hours;
  if (sa.isDefault !== sb.isDefault) return sb.isDefault - sa.isDefault;
  const ca = a.created_at ? Date.parse(a.created_at) : NaN;
  const cb = b.created_at ? Date.parse(b.created_at) : NaN;
  if (Number.isFinite(ca) && Number.isFinite(cb) && ca !== cb) return ca - cb;
  if (Number.isFinite(ca) !== Number.isFinite(cb)) return Number.isFinite(ca) ? -1 : 1;
  return String(a.id ?? '').localeCompare(String(b.id ?? ''));
}

/** The single best matching active rate of `rateType`, or null. */
export function pickRate(rates, rateType, ctx) {
  const candidates = (Array.isArray(rates) ? rates : [])
    .filter((r) => r && r.rate_type === rateType && rateMatches(r, ctx));
  if (candidates.length === 0) return null;
  return candidates.slice().sort(compareRates)[0];
}

/** True when the session started on a Saturday or Sunday at the venue. */
export function startedOnWeekend(startedAt, timeZone) {
  const d = startedAt instanceof Date ? startedAt : new Date(startedAt);
  if (Number.isNaN(d.getTime())) return false;
  const dow = dayOfWeekOfKey(businessDateKey(d, timeZone, 0));
  return dow === 0 || dow === 6;
}

function multiplierValue(v) {
  const n = num(v);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/**
 * The one multiplier a rate pays at: the largest of the day multiplier
 * (weekday or weekend) and, for a VIP member, the VIP multiplier.
 * Returns { value, label } with label 'Weekday' | 'Weekend' | 'VIP'.
 */
export function rateMultiplier(rate, ctx) {
  const weekend = startedOnWeekend(ctx.startedAt, ctx.timeZone);
  let best = {
    value: multiplierValue(weekend ? rate.weekend_multiplier : rate.weekday_multiplier),
    label: weekend ? 'Weekend' : 'Weekday',
  };
  const tier = String(ctx.memberTier ?? '').toLowerCase();
  if (VIP_TIERS.includes(tier)) {
    const vip = multiplierValue(rate.vip_multiplier);
    if (vip > best.value) best = { value: vip, label: 'VIP' };
  }
  return best;
}

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

function hoursText(hours) {
  return String(round2(hours));
}

function multText(mult) {
  return mult.value === 1 ? '' : ` × ${round2(mult.value)} ${mult.label}`;
}

/**
 * What an hourly rate pays for `minutes` of play. Null when no rate matches
 * (the caller then pays the Auto Rake-Back Rate as before).
 * { amount, rate, multiplier, hours, reason }
 */
export function hourlyRateComp(rates, ctx) {
  const minutes = Number(ctx.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const hours = minutes / 60;
  const rate = pickRate(rates, 'hourly', { ...ctx, hours });
  if (!rate) return null;
  const value = num(rate.comp_value);
  const perUnit = multiplierValue(rate.per_unit);
  const mult = rateMultiplier(rate, ctx);
  const raw = (hours / perUnit) * value * mult.value;
  const amount = Number.isFinite(raw) && raw > 0 ? round2(raw) : 0;
  const per = perUnit === 1 ? '' : ` Per ${round2(perUnit)} Hr`;
  const reason = `Hourly Rate: ${rate.name || 'Comp Rate'} · ${hoursText(hours)} Hr × ${money(value)}${per}${multText(mult)}`;
  return { amount, rate, multiplier: mult, hours, reason };
}

/** What a Per Session rate pays for one finished session, or null. */
export function sessionRateComp(rates, ctx) {
  const minutes = Number(ctx.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const hours = minutes / 60;
  const rate = pickRate(rates, 'session', { ...ctx, hours });
  if (!rate) return null;
  const value = num(rate.comp_value);
  const mult = rateMultiplier(rate, ctx);
  const raw = value * mult.value;
  const amount = Number.isFinite(raw) && raw > 0 ? round2(raw) : 0;
  const reason = `Session Rate: ${rate.name || 'Comp Rate'} · 1 Session × ${money(value)}${multText(mult)}`;
  return { amount, rate, multiplier: mult, hours, reason };
}

/**
 * What a Tournament rate pays for one entry (quoted "$X/entry"). The rate
 * matches when its Game Types list is empty or names the event's game or the
 * word "tournament". Same tie-break and multipliers as the seat rates.
 * Not called by any route yet.
 */
export function tournamentRateComp(rates, ctx) {
  const games = [normalizeGame(ctx.gameType), 'tournament'].filter(Boolean);
  let best = null;
  for (const g of games) {
    const r = pickRate(rates, 'tournament', { ...ctx, gameType: g, stakes: null, hours: Infinity });
    if (r && (!best || compareRates(r, best) < 0)) best = r;
  }
  if (!best) return null;
  const value = num(best.comp_value);
  const mult = rateMultiplier(best, ctx);
  const raw = value * mult.value;
  const amount = Number.isFinite(raw) && raw > 0 ? round2(raw) : 0;
  const reason = `Tournament Rate: ${best.name || 'Comp Rate'} · 1 Entry × ${money(value)}${multText(mult)}`;
  return { amount, rate: best, multiplier: mult, reason };
}

/** "nlh" -> "NLH", "mixed games" -> "Mixed Games": game codes read as staff type them. */
export function gameLabel(value) {
  const v = String(value ?? '').trim();
  if (/^[a-z0-9]{2,5}$/i.test(v) && !/^(mixed|stud|razz|draw)$/i.test(v)) return v.toUpperCase();
  return v.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

/**
 * For the Rates tab: what one rate is used for, in words, and whether
 * another rate always wins over it.
 * { applied: boolean, usedFor: string, example: string, shadowedBy: rate|null }
 */
export function describeRate(rate, allRates, { autoCompRate = 0 } = {}) {
  const type = rate?.rate_type;
  const games = Array.isArray(rate?.game_types) ? rate.game_types.filter(Boolean) : [];
  const gameText = games.length ? games.map(gameLabel).join(', ') : 'Every Game';
  const stakesText = type === 'tournament' ? '' : (rate?.min_stakes ? ` At ${rate.min_stakes} And Up` : ' At Any Stakes');
  const minHours = num(rate?.min_session_hours);
  const minHoursText = Number.isFinite(minHours) && minHours > 0 ? `, ${round2(minHours)} Hr Or Longer` : '';
  const usedFor = `${gameText}${stakesText}${minHoursText}`;

  if (type !== 'hourly' && type !== 'session') {
    return {
      applied: false,
      usedFor,
      example: type === 'tournament'
        ? 'Not Paid Automatically Yet. Award Tournament Comps With Issue Comp.'
        : 'Not Paid Automatically. Award With Issue Comp.',
      shadowedBy: null,
    };
  }
  if (rate.is_active === false) {
    return { applied: false, usedFor, example: 'Inactive. Enable It To Use It.', shadowedBy: null };
  }

  const value = num(rate.comp_value);
  const probeHours = Math.max(3, Number.isFinite(minHours) ? minHours : 0);
  const probe = {
    gameType: games[0] || '',
    stakes: rate.min_stakes || '',
    hours: probeHours,
  };
  const winner = pickRate(allRates, type, probe);
  const shadowedBy = winner && winner.id !== rate.id ? winner : null;

  const weekday = multiplierValue(rate.weekday_multiplier);
  const weekend = multiplierValue(rate.weekend_multiplier);
  const perUnit = multiplierValue(rate.per_unit);
  let example;
  if (type === 'hourly') {
    const base = (probeHours / perUnit) * value;
    // A session earns the higher of the rate and the room's rake-back.
    const floor = Number(autoCompRate) > 0 ? probeHours * Number(autoCompRate) : 0;
    example = `Example: ${round2(probeHours)} Hr On A Weekday Earns ${money(round2(Math.max(base * weekday, floor)))}, On A Weekend ${money(round2(Math.max(base * weekend, floor)))}`;
  } else {
    example = `Example: Each Finished Session Earns ${money(round2(value * weekday))} On A Weekday, ${money(round2(value * weekend))} On A Weekend`;
  }
  const vip = multiplierValue(rate.vip_multiplier);
  if (vip > Math.max(weekday, weekend)) example += `, Up To ${round2(vip)}x For VIP`;
  if (type === 'hourly' && !shadowedBy && Number(autoCompRate) > 0) example += '. Never Less Than The Auto Rake-Back Rate';
  return { applied: !shadowedBy, usedFor, example, shadowedBy };
}
