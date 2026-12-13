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
 *   - VIP, when the member's tier is "vip" (shown as Legacy VIP Access) or
 *     earned via venue play rewards;
 *   - Happy Hour, when the rate configures one or more schedule windows in
 *     settings.happy_hour_windows ({ days: [0..6], start_time: 'HH:MM',
 *     end_time: 'HH:MM' }) and the session or entry overlaps an active window
 *     in the venue's timezone.
 *   A multiplier that is missing, not a number, or not above 0 counts as 1.
 *
 * Tournament rates: tournamentRateComp() is the rule for one entry, called
 * idempotently from tournament registration via awardTournamentEntryComp().
 */
import {
  addDaysToKey,
  businessDateKey,
  dayOfWeekOfKey,
  zonedTimeToDate,
} from './businessDate';

export const VIP_TIERS = Object.freeze(['vip']);
export const MAX_HAPPY_HOUR_WINDOWS = 14;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_SHORT_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const round2 = (n) => Math.round(n * 100) / 100;

function num(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

const GAME_TYPE_ALIASES = Object.freeze({
  holdem: 'nlh',
  nlh: 'nlh',
  nlhe: 'nlh',
  nolimitholdem: 'nlh',
  texas: 'nlh',
  texasholdem: 'nlh',
  omaha: 'plo',
  plo: 'plo',
  plo4: 'plo',
  potlimitomaha: 'plo',
  plo5: 'plo5',
  omaha5: 'plo5',
  '5cardplo': 'plo5',
  fivecardplo: 'plo5',
  stud: 'stud',
  '7cardstud': 'stud',
  sevencardstud: 'stud',
  mixed: 'mixed',
  horse: 'horse',
});

/** "nlh", "NLH", "holdem", "Texas Hold'em" all canonicalize to "nlh". '' for nothing. */
export function normalizeGame(value) {
  const raw = String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!raw) return '';
  return GAME_TYPE_ALIASES[raw] || raw;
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

/** Parse a 24-hour "HH:MM" time string into { hour, minute, totalMinutes }, or null. */
export function parseTimeHHMM(value) {
  if (typeof value !== 'string') return null;
  const m = HHMM_RE.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

/**
 * Normalize happy-hour schedule windows from a rate object or raw array.
 * Each valid entry has { days: number[] (0=Sun..6=Sat), start_time: 'HH:MM', end_time: 'HH:MM' }.
 */
export function normalizeHappyHourWindows(rawOrRate) {
  const list = Array.isArray(rawOrRate)
    ? rawOrRate
    : Array.isArray(rawOrRate?.settings?.happy_hour_windows)
      ? rawOrRate.settings.happy_hour_windows
      : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawDays = Array.isArray(item.days) ? item.days : [];
    const days = [...new Set(
      rawDays
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    )].sort((a, b) => a - b);
    const start = parseTimeHHMM(item.start_time);
    const end = parseTimeHHMM(item.end_time);
    if (!days.length || !start || !end || start.totalMinutes === end.totalMinutes) continue;
    out.push({
      days,
      start_time: String(item.start_time).trim(),
      end_time: String(item.end_time).trim(),
    });
    if (out.length >= MAX_HAPPY_HOUR_WINDOWS) break;
  }
  return out;
}

/** Validate user-supplied happy_hour_windows. Returns a Title Case error message or null. */
export function validateHappyHourWindows(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return 'Happy Hour Windows Must Be A List';
  if (raw.length > MAX_HAPPY_HOUR_WINDOWS) {
    return `At Most ${MAX_HAPPY_HOUR_WINDOWS} Happy Hour Windows Are Allowed`;
  }
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return 'Each Happy Hour Window Must Be An Object';
    }
    if (!Array.isArray(item.days) || item.days.length === 0) {
      return 'Select At Least One Day For Each Happy Hour Window';
    }
    for (const d of item.days) {
      const n = Number(d);
      if (!Number.isInteger(n) || n < 0 || n > 6) {
        return 'Happy Hour Days Must Be Integers Between 0 And 6';
      }
    }
    const start = parseTimeHHMM(item.start_time);
    const end = parseTimeHHMM(item.end_time);
    if (!start || !end) {
      return 'Happy Hour Start And End Times Must Use HH:MM Format';
    }
    if (start.totalMinutes === end.totalMinutes) {
      return 'Happy Hour Start And End Times Must Be Different';
    }
  }
  return null;
}

/**
 * True when a session interval (or instant when minutes/endedAt are absent)
 * overlaps any active happy-hour schedule window on `rate` in the venue timezone.
 * Handles overnight windows (e.g. 22:00 to 02:00) and DST transitions safely.
 */
export function isInHappyHourWindow(rate, ctx = {}) {
  const windows = normalizeHappyHourWindows(rate);
  if (windows.length === 0) return false;

  const start = ctx.startedAt instanceof Date ? ctx.startedAt : new Date(ctx.startedAt);
  if (Number.isNaN(start.getTime())) return false;
  const startMs = start.getTime();

  let endMs = null;
  if (ctx.endedAt !== undefined && ctx.endedAt !== null) {
    const parsedEnd = ctx.endedAt instanceof Date ? ctx.endedAt : new Date(ctx.endedAt);
    if (!Number.isNaN(parsedEnd.getTime()) && parsedEnd.getTime() > startMs) {
      endMs = parsedEnd.getTime();
    }
  }
  if (endMs === null && Number.isFinite(Number(ctx.minutes)) && Number(ctx.minutes) > 0) {
    endMs = startMs + Number(ctx.minutes) * 60000;
  }

  const tz = ctx.timeZone;
  const startDayKey = businessDateKey(start, tz, 0);
  if (!startDayKey) return false;
  const endDayKey = endMs !== null ? businessDateKey(new Date(endMs), tz, 0) || startDayKey : startDayKey;

  // Step from one day before startDayKey (catches overnight windows that began
  // the evening before and run past midnight) through endDayKey (max 8 days).
  let curKey = addDaysToKey(startDayKey, -1);
  for (let i = 0; i < 10 && curKey; i += 1) {
    const dow = dayOfWeekOfKey(curKey);
    for (const w of windows) {
      if (!w.days.includes(dow)) continue;
      const sp = parseTimeHHMM(w.start_time);
      const ep = parseTimeHHMM(w.end_time);
      if (!sp || !ep) continue;
      const winStart = zonedTimeToDate(curKey, tz, sp.hour, sp.minute);
      const winEndKey = ep.totalMinutes > sp.totalMinutes ? curKey : addDaysToKey(curKey, 1);
      const winEnd = zonedTimeToDate(winEndKey, tz, ep.hour, ep.minute);
      if (!winStart || !winEnd) continue;
      const ws = winStart.getTime();
      const we = winEnd.getTime();
      if (endMs === null) {
        if (startMs >= ws && startMs < we) return true;
      } else if (startMs < we && endMs > ws) {
        return true;
      }
    }
    if (curKey >= endDayKey) break;
    curKey = addDaysToKey(curKey, 1);
  }
  return false;
}

/** Human-readable Title Case summary of happy-hour windows for the Rates tab. */
export function formatHappyHourWindows(rawOrRate) {
  const windows = normalizeHappyHourWindows(rawOrRate);
  if (windows.length === 0) return '';
  return windows
    .map((w) => {
      const daysKey = w.days.join(',');
      let dayLabel;
      if (daysKey === '0,1,2,3,4,5,6') dayLabel = 'Daily';
      else if (daysKey === '1,2,3,4,5') dayLabel = 'Mon-Fri';
      else if (daysKey === '0,6') dayLabel = 'Sat-Sun';
      else dayLabel = w.days.map((d) => DAY_SHORT_NAMES[d]).join(', ');
      return `${dayLabel} ${w.start_time} - ${w.end_time}`;
    })
    .join('; ');
}

/**
 * The one multiplier a rate pays at: the largest of the day multiplier
 * (weekday or weekend), the VIP multiplier (for a VIP member), the Happy Hour
 * multiplier (when inside a configured happy-hour window), and any structured
 * member tier comp multiplier (Earned Venue Rewards or active paid plan).
 * Non-stacking: returns the single highest { value, label } with label
 * 'Weekday' | 'Weekend' | 'VIP' | 'Happy Hour' | 'Tier'.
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
  if (isInHappyHourWindow(rate, ctx)) {
    const hh = multiplierValue(rate.happy_hour_multiplier);
    if (hh > best.value) best = { value: hh, label: 'Happy Hour' };
  }
  const tierComp = Number(ctx.tierCompMultiplier);
  if (Number.isFinite(tierComp) && tierComp > best.value) {
    best = { value: round2(tierComp), label: 'Tier' };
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
 * Awarded idempotently per tournament entry via awardTournamentEntryComp().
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

  if (type !== 'hourly' && type !== 'session' && type !== 'tournament') {
    return {
      applied: false,
      usedFor,
      example: 'Not Paid Automatically. Award With Issue Comp.',
      shadowedBy: null,
    };
  }
  if (rate.is_active === false) {
    return { applied: false, usedFor, example: 'Inactive. Enable It To Use It.', shadowedBy: null };
  }

  const value = num(rate.comp_value);
  const probeHours = Math.max(3, Number.isFinite(minHours) ? minHours : 0);
  const probe = type === 'tournament'
    ? { gameType: games[0] || 'tournament', stakes: null, hours: Infinity }
    : { gameType: games[0] || '', stakes: rate.min_stakes || '', hours: probeHours };
  if (!rateMatches(rate, probe)) {
    let reason;
    if (type === 'tournament' && rate.min_stakes && String(rate.min_stakes).trim()) {
      reason = 'Tournament Rates Cannot Use Min Stakes. Clear Min Stakes To Enable This Rate.';
    } else if (rate.min_stakes && String(rate.min_stakes).trim() && !parseStakes(rate.min_stakes)) {
      reason = 'Min Stakes Format Could Not Be Read. Use Formats Like 1/2 Or 2/5.';
    } else if (!Number.isFinite(value) || value < 0) {
      reason = 'Comp Value Must Be 0 Or Greater.';
    } else {
      reason = 'Conditions Do Not Match Any Eligible Play.';
    }
    return { applied: false, usedFor, example: reason, shadowedBy: null };
  }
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
  } else if (type === 'session') {
    example = `Example: Each Finished Session Earns ${money(round2(value * weekday))} On A Weekday, ${money(round2(value * weekend))} On A Weekend`;
  } else {
    example = `Example: Each Tournament Entry Earns ${money(round2(value * weekday))} On A Weekday, ${money(round2(value * weekend))} On A Weekend`;
  }
  const vip = multiplierValue(rate.vip_multiplier);
  if (vip > Math.max(weekday, weekend)) example += `, Up To ${round2(vip)}x For VIP`;
  const hhWindows = normalizeHappyHourWindows(rate);
  const hh = multiplierValue(rate.happy_hour_multiplier);
  if (hhWindows.length > 0 && hh > 1) {
    example += `, ${round2(hh)}x During Happy Hour (${formatHappyHourWindows(hhWindows)})`;
  }
  if (type === 'hourly' && !shadowedBy && Number(autoCompRate) > 0) example += '. Never Less Than The Auto Rake-Back Rate';
  return { applied: !shadowedBy, usedFor, example, shadowedBy };
}
