// @ts-check
/**
 * Dynamic Off-Peak Seat-Fee & Comp-Multiplier Yield Pricing Engine (Phase 3 - Item #17)
 *
 * Evaluates `commander_venue_settings.yield_pricing_rules` ("Happy Hour / Game-Starter Pricing"):
 *   - Day-of-week mask (`days_of_week`: array of `0..6` where `0 = Sun .. 6 = Sat`, or 7-bit integer mask `1..127`)
 *   - Local start/end hour in the venue's IANA timezone (supports overnight spans such as `23` -> `6`)
 *   - Maximum table-occupancy threshold `%` (`0..100`) so discounts automatically turn off when the room fills
 *   - `seat_fee_discount_pct` (`0..100`)
 *   - `early_bird_free_seats` (`0..10`, waiving 100% of hourly seat fee for the first N game-starter seats)
 *   - `comp_multiplier` (`1.0..5.0`)
 *   - `badge_label` (ASCII-clean label for World Hub venue cards & Lobby TVs)
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */

/**
 * @typedef {object} VenueLocalClock
 * @property {string} timezone
 * @property {number} dayOfWeek
 * @property {number} hour
 * @property {number} minute
 * @property {number} decimalHour
 */

/**
 * @typedef {object} YieldPricingRuleInput
 * @property {string} [id]
 * @property {string} [name]
 * @property {boolean} [enabled]
 * @property {ReadonlyArray<number | string> | number} [days_of_week]
 * @property {number | null} [day_of_week_mask]
 * @property {number | string} [start_hour]
 * @property {number | string} [end_hour]
 * @property {number | string} [max_occupancy_pct]
 * @property {number | string} [seat_fee_discount_pct]
 * @property {number | string} [early_bird_free_seats]
 * @property {number | string} [comp_multiplier]
 * @property {ReadonlyArray<string>} [game_types]
 * @property {string | null} [badge_label]
 */

/**
 * @typedef {object} SanitizedYieldPricingRule
 * @property {string} id
 * @property {string} name
 * @property {boolean} enabled
 * @property {number[]} days_of_week
 * @property {number} day_of_week_mask
 * @property {number} start_hour
 * @property {number} end_hour
 * @property {number} max_occupancy_pct
 * @property {number} seat_fee_discount_pct
 * @property {number} early_bird_free_seats
 * @property {number} comp_multiplier
 * @property {string[]} game_types
 * @property {string} badge_label
 */

/**
 * @typedef {object} EvaluateActiveYieldInput
 * @property {ReadonlyArray<YieldPricingRuleInput>} [rules]
 * @property {number | string} [occupancyPct]
 * @property {string} [timezone]
 * @property {string | null} [gameType]
 * @property {number} [nowMs]
 */

/**
 * @typedef {object} ResolveEffectiveSeatRateInput
 * @property {number | string} [baseHourlyRate]
 * @property {number | string} [baseCompRate]
 * @property {number | string | null} [seatedOrderIndex]
 * @property {number | string} [occupancyPct]
 * @property {ReadonlyArray<YieldPricingRuleInput>} [rules]
 * @property {string} [timezone]
 * @property {string | null} [gameType]
 * @property {number} [nowMs]
 */

/** @type {Readonly<Record<string, number>>} */
const DAY_NAME_TO_INDEX = Object.freeze({
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
});

/**
 * @param {number | string | null | undefined} val
 * @returns {number}
 */
function roundCurrency(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * @param {unknown} raw
 * @param {string} fallback
 * @returns {string}
 */
function scrubLabel(raw, fallback) {
  const cleaned = String(raw ?? '')
    .replace(/\u2014/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Normalize day-of-week specification into an array of unique `0..6` integers (`0 = Sun .. 6 = Sat`)
 * plus a 7-bit bitmask (`bit d = 1 << d`).
 *
 * @param {unknown} rawDays
 * @param {number | null | undefined} [rawMask]
 * @returns {number[]}
 */
export function normalizeDaysOfWeek(rawDays, rawMask = null) {
  if (typeof rawMask === 'number' && Number.isInteger(rawMask) && rawMask > 0 && rawMask <= 127) {
    const out = [];
    for (let d = 0; d <= 6; d += 1) {
      if ((rawMask & (1 << d)) !== 0) out.push(d);
    }
    return out;
  }
  if (typeof rawDays === 'number' && Number.isInteger(rawDays) && rawDays > 0 && rawDays <= 127) {
    const out = [];
    for (let d = 0; d <= 6; d += 1) {
      if ((rawDays & (1 << d)) !== 0) out.push(d);
    }
    return out;
  }
  if (Array.isArray(rawDays) && rawDays.length > 0) {
    /** @type {Set<number>} */
    const set = new Set();
    for (const item of rawDays) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) {
        set.add(item);
      } else if (typeof item === 'string') {
        const trimmed = item.trim().toLowerCase();
        if (/^[0-6]$/.test(trimmed)) {
          set.add(Number(trimmed));
        } else {
          const prefix = trimmed.slice(0, 3);
          if (Object.prototype.hasOwnProperty.call(DAY_NAME_TO_INDEX, prefix)) {
            set.add(DAY_NAME_TO_INDEX[prefix]);
          }
        }
      }
    }
    if (set.size > 0) return Array.from(set).sort((a, b) => a - b);
  }
  return [0, 1, 2, 3, 4, 5, 6];
}

/**
 * @param {ReadonlyArray<number>} [days]
 * @returns {number}
 */
export function daysArrayToMask(days = []) {
  let mask = 0;
  for (const d of days) {
    if (Number.isInteger(d) && d >= 0 && d <= 6) {
      mask |= (1 << d);
    }
  }
  return mask || 127;
}

/**
 * Extract local `{ dayOfWeek, hour, minute, decimalHour }` in the venue's IANA timezone.
 *
 * @param {number | string | Date} [nowMs]
 * @param {string} [timezone]
 * @returns {VenueLocalClock}
 */
export function resolveVenueLocalClock(nowMs = Date.now(), timezone = 'America/Chicago') {
  const date = new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  let tz = String(timezone || 'America/Chicago').trim() || 'America/Chicago';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    tz = 'America/Chicago';
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  }

  /** @type {Record<string, string>} */
  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const wkKey = String(map.weekday || 'sun').slice(0, 3).toLowerCase();
  const dayOfWeek = Object.prototype.hasOwnProperty.call(DAY_NAME_TO_INDEX, wkKey)
    ? DAY_NAME_TO_INDEX[wkKey]
    : date.getUTCDay();
  const rawHour = Number(map.hour);
  const hour = Number.isFinite(rawHour) ? (rawHour === 24 ? 0 : rawHour) : date.getUTCHours();
  const rawMinute = Number(map.minute);
  const minute = Number.isFinite(rawMinute) ? rawMinute : date.getUTCMinutes();

  return {
    timezone: tz,
    dayOfWeek,
    hour,
    minute,
    decimalHour: hour + minute / 60,
  };
}

/**
 * Sanitize and validate an array of `yield_pricing_rules` before storing on `commander_venue_settings`.
 *
 * @param {unknown} rawRules
 * @returns {{ ok: true, rules: SanitizedYieldPricingRule[] } | { ok: false, error: string }}
 */
export function sanitizeYieldPricingRules(rawRules) {
  if (!Array.isArray(rawRules)) {
    return { ok: false, error: 'yield_pricing_rules Must Be An Array' };
  }
  if (rawRules.length > 25) {
    return { ok: false, error: 'Maximum Of 25 Yield Pricing Rules Allowed Per Venue' };
  }

  /** @type {SanitizedYieldPricingRule[]} */
  const sanitized = [];
  for (let i = 0; i < rawRules.length; i += 1) {
    const r = rawRules[i];
    if (!r || typeof r !== 'object') {
      return { ok: false, error: `Rule At Index ${i} Must Be An Object` };
    }

    const startHour = Number(r.start_hour ?? 0);
    const endHour = Number(r.end_hour ?? 24);
    if (!Number.isFinite(startHour) || startHour < 0 || startHour > 23) {
      return { ok: false, error: `Rule ${i + 1}: start_hour Must Be Between 0 And 23` };
    }
    if (!Number.isFinite(endHour) || endHour < 0 || endHour > 24) {
      return { ok: false, error: `Rule ${i + 1}: end_hour Must Be Between 0 And 24` };
    }

    const maxOccupancyPct = Number(r.max_occupancy_pct ?? 100);
    if (!Number.isFinite(maxOccupancyPct) || maxOccupancyPct < 0 || maxOccupancyPct > 100) {
      return { ok: false, error: `Rule ${i + 1}: max_occupancy_pct Must Be Between 0 And 100` };
    }

    const discountPct = Number(r.seat_fee_discount_pct ?? 0);
    if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {
      return { ok: false, error: `Rule ${i + 1}: seat_fee_discount_pct Must Be Between 0 And 100` };
    }

    const earlyBirdSeats = Math.trunc(Number(r.early_bird_free_seats ?? 0));
    if (!Number.isFinite(earlyBirdSeats) || earlyBirdSeats < 0 || earlyBirdSeats > 10) {
      return { ok: false, error: `Rule ${i + 1}: early_bird_free_seats Must Be Between 0 And 10` };
    }

    const compMultiplier = Number(r.comp_multiplier ?? 1.0);
    if (!Number.isFinite(compMultiplier) || compMultiplier < 1.0 || compMultiplier > 5.0) {
      return { ok: false, error: `Rule ${i + 1}: comp_multiplier Must Be Between 1.0 And 5.0` };
    }

    const days = normalizeDaysOfWeek(r.days_of_week, r.day_of_week_mask);
    const defaultBadge = discountPct > 0
      ? `${Math.round(discountPct)}% Off Seat Fee`
      : (compMultiplier > 1 ? `${compMultiplier}x Comps` : 'Game-Starter Yield');

    const gameTypes = Array.isArray(r.game_types)
      ? r.game_types.map((g) => String(g || '').trim().toUpperCase()).filter(Boolean).slice(0, 12)
      : [];

    sanitized.push({
      id: String(r.id || `yield_rule_${i + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || `yield_rule_${i + 1}`,
      name: scrubLabel(r.name, `Yield Rule ${i + 1}`),
      enabled: r.enabled !== false,
      days_of_week: days,
      day_of_week_mask: daysArrayToMask(days),
      start_hour: Math.trunc(startHour),
      end_hour: Math.trunc(endHour),
      max_occupancy_pct: Math.round(maxOccupancyPct * 10) / 10,
      seat_fee_discount_pct: Math.round(discountPct * 10) / 10,
      early_bird_free_seats: earlyBirdSeats,
      comp_multiplier: Math.round(compMultiplier * 100) / 100,
      game_types: gameTypes,
      badge_label: scrubLabel(r.badge_label, defaultBadge),
    });
  }

  return { ok: true, rules: sanitized };
}

/**
 * @param {YieldPricingRuleInput} rule
 * @param {VenueLocalClock} clock
 * @returns {boolean}
 */
function isRuleWithinLocalWindow(rule, clock) {
  const days = normalizeDaysOfWeek(rule.days_of_week, rule.day_of_week_mask);
  const start = Number(rule.start_hour ?? 0);
  const end = Number(rule.end_hour ?? 24);
  const cur = clock.decimalHour;

  if (start === end) {
    // Full 24-hour window on allowed days
    return days.includes(clock.dayOfWeek);
  }
  if (start < end) {
    // Same-day window: e.g. 10:00 -> 16:00 (`[10, 16)`)
    return days.includes(clock.dayOfWeek) && cur >= start && cur < end;
  }
  // Overnight window: e.g. 22:00 -> 04:00
  // Evening portion belongs to `dayOfWeek`; post-midnight portion belongs to previous day `(dayOfWeek + 6) % 7`
  if (cur >= start) {
    return days.includes(clock.dayOfWeek);
  }
  if (cur < end) {
    const prevDay = (clock.dayOfWeek + 6) % 7;
    return days.includes(prevDay) || days.includes(clock.dayOfWeek);
  }
  return false;
}

/**
 * Return all currently active yield rules for the venue's local time and floor occupancy %.
 *
 * @param {EvaluateActiveYieldInput} [options]
 * @returns {{ active_rules: YieldPricingRuleInput[], local_clock: VenueLocalClock, occupancy_pct: number }}
 */
export function evaluateActiveYieldRules({
  rules = [],
  occupancyPct = 0,
  timezone = 'America/Chicago',
  gameType = null,
  nowMs = Date.now(),
} = {}) {
  const safeRules = Array.isArray(rules) ? rules : [];
  const occ = Math.max(0, Math.min(100, Number(occupancyPct) || 0));
  const clock = resolveVenueLocalClock(nowMs, timezone);
  const targetGame = gameType ? String(gameType).trim().toUpperCase() : null;

  /** @type {YieldPricingRuleInput[]} */
  const active = [];
  for (const raw of safeRules) {
    if (!raw || typeof raw !== 'object' || raw.enabled === false) continue;
    const maxOcc = Number(raw.max_occupancy_pct ?? 100);
    if (occ > maxOcc) continue;
    if (targetGame && Array.isArray(raw.game_types) && raw.game_types.length > 0) {
      const normalizedAllowed = raw.game_types.map((g) => String(g).trim().toUpperCase());
      if (!normalizedAllowed.includes(targetGame)) continue;
    }
    if (!isRuleWithinLocalWindow(raw, clock)) continue;
    active.push(raw);
  }

  return {
    active_rules: active,
    local_clock: clock,
    occupancy_pct: occ,
  };
}

/**
 * Resolve effective hourly seat-rental rate and comp accrual rate for a seated player.
 *
 * @param {ResolveEffectiveSeatRateInput} [options]
 */
export function resolveEffectiveSeatRateAndComps({
  baseHourlyRate = 12,
  baseCompRate = 1,
  seatedOrderIndex = null,
  occupancyPct = 0,
  rules = [],
  timezone = 'America/Chicago',
  gameType = null,
  nowMs = Date.now(),
} = {}) {
  const safeBaseHourly = Math.max(0, roundCurrency(baseHourlyRate));
  const safeBaseComp = Math.max(0, roundCurrency(baseCompRate));
  const orderIdx = seatedOrderIndex !== null && seatedOrderIndex !== undefined && seatedOrderIndex !== ''
    ? Math.trunc(Number(seatedOrderIndex))
    : null;

  const { active_rules: activeRules, local_clock: localClock } = evaluateActiveYieldRules({
    rules,
    occupancyPct,
    timezone,
    gameType,
    nowMs,
  });

  if (activeRules.length === 0) {
    return {
      is_yield_active: false,
      base_hourly_rate: safeBaseHourly,
      effective_hourly_rate: safeBaseHourly,
      base_comp_rate: safeBaseComp,
      effective_comp_rate: safeBaseComp,
      discount_pct_applied: 0,
      early_bird_applied: false,
      comp_multiplier: 1.0,
      badge_label: null,
      active_rule: null,
      local_clock: localClock,
    };
  }

  // Pick the rule delivering the strongest combined player benefit
  /**
   * @type {{
   *   benefitScore: number,
   *   rule: YieldPricingRuleInput,
   *   isEarlyBird: boolean,
   *   effectiveDiscountPct: number,
   *   mult: number,
   *   effectiveHourly: number,
   *   effectiveComp: number,
   * } | null}
   */
  let bestChoice = null;
  for (const rule of activeRules) {
    const earlyBirdLimit = Math.max(0, Math.trunc(Number(rule.early_bird_free_seats) || 0));
    const isEarlyBird = orderIdx !== null && Number.isFinite(orderIdx) && orderIdx >= 0 && orderIdx < earlyBirdLimit;
    const rawDiscountPct = Math.max(0, Math.min(100, Number(rule.seat_fee_discount_pct) || 0));
    const effectiveDiscountPct = isEarlyBird ? 100 : rawDiscountPct;
    const mult = Math.max(1.0, Math.min(5.0, Number(rule.comp_multiplier) || 1.0));

    const effectiveHourly = roundCurrency(safeBaseHourly * (1 - effectiveDiscountPct / 100));
    const effectiveComp = roundCurrency(safeBaseComp * mult);
    const benefitScore = (safeBaseHourly - effectiveHourly) * 100 + (effectiveComp - safeBaseComp) * 25 + effectiveDiscountPct + mult;

    if (!bestChoice || benefitScore > bestChoice.benefitScore) {
      bestChoice = {
        benefitScore,
        rule,
        isEarlyBird,
        effectiveDiscountPct,
        mult,
        effectiveHourly,
        effectiveComp,
      };
    }
  }

  if (!bestChoice) {
    return {
      is_yield_active: false,
      base_hourly_rate: safeBaseHourly,
      effective_hourly_rate: safeBaseHourly,
      base_comp_rate: safeBaseComp,
      effective_comp_rate: safeBaseComp,
      discount_pct_applied: 0,
      early_bird_applied: false,
      comp_multiplier: 1.0,
      badge_label: null,
      active_rule: null,
      local_clock: localClock,
    };
  }

  const chosen = bestChoice.rule;
  const defaultBadge = bestChoice.isEarlyBird
    ? 'Early-Bird Free Seat'
    : (bestChoice.effectiveDiscountPct > 0
        ? `${Math.round(bestChoice.effectiveDiscountPct)}% Off Happy Hour`
        : `${bestChoice.mult}x Comps`);

  return {
    is_yield_active: true,
    base_hourly_rate: safeBaseHourly,
    effective_hourly_rate: bestChoice.effectiveHourly,
    base_comp_rate: safeBaseComp,
    effective_comp_rate: bestChoice.effectiveComp,
    discount_pct_applied: bestChoice.effectiveDiscountPct,
    early_bird_applied: bestChoice.isEarlyBird,
    comp_multiplier: bestChoice.mult,
    badge_label: scrubLabel(chosen.badge_label, defaultBadge),
    active_rule: chosen,
    local_clock: localClock,
  };
}

export default {
  normalizeDaysOfWeek,
  daysArrayToMask,
  resolveVenueLocalClock,
  sanitizeYieldPricingRules,
  evaluateActiveYieldRules,
  resolveEffectiveSeatRateAndComps,
};
