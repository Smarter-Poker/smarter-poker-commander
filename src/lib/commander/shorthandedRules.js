/**
 * Automated Short-Handed Dynamic Time-Drop & Comp Multipliers (P2-21)
 *
 * When a live cash game has `1 <= occupiedSeats <= shorthandedMaxSeats` (default 5),
 * players keeping the game alive receive the venue's configured short-handed
 * seat-fee / time-billing discount percentage (`shorthanded_rate_discount_pct`,
 * default 50%) and comp multiplier (`shorthanded_comp_multiplier`, default 2.0x).
 *
 * Automatically reverts to full room rates (`discountPctApplied = 0`,
 * `compMultiplierApplied = 1`) the instant seat `shorthandedMaxSeats + 1` scans in.
 */

/** @param {unknown} val */
function roundCurrency(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * @param {{
 *   occupiedSeats?: number,
 *   shorthandedMaxSeats?: number,
 *   rateDiscountPct?: number,
 *   compMultiplier?: number,
 *   baseTimeRate?: number,
 *   baseCompRate?: number
 * }} [params]
 */
export function computeShorthandedRates({
  occupiedSeats,
  shorthandedMaxSeats = 5,
  rateDiscountPct = 50,
  compMultiplier = 2.0,
  baseTimeRate = 0,
  baseCompRate = 0,
} = {}) {
  const seats = Math.max(0, Math.floor(Number(occupiedSeats) || 0));
  const maxSeats = Number.isFinite(Number(shorthandedMaxSeats))
    ? Math.max(2, Math.min(7, Math.floor(Number(shorthandedMaxSeats))))
    : 5;
  const cleanDiscountPct = Number.isFinite(Number(rateDiscountPct))
    ? Math.max(0, Math.min(100, Number(rateDiscountPct)))
    : 50;
  const cleanCompMult = Number.isFinite(Number(compMultiplier))
    ? Math.max(1, Math.min(10, Number(compMultiplier)))
    : 2.0;

  const cleanBaseTime = roundCurrency(baseTimeRate);
  const cleanBaseComp = roundCurrency(baseCompRate);

  const isShorthanded = seats >= 1 && seats <= maxSeats && (cleanDiscountPct > 0 || cleanCompMult > 1);
  const discountPctApplied = isShorthanded ? cleanDiscountPct : 0;
  const compMultiplierApplied = isShorthanded ? cleanCompMult : 1;

  const effectiveTimeRate = isShorthanded
    ? roundCurrency(cleanBaseTime * (1 - discountPctApplied / 100))
    : cleanBaseTime;
  const effectiveCompRate = isShorthanded
    ? roundCurrency(cleanBaseComp * compMultiplierApplied)
    : cleanBaseComp;

  return {
    isShorthanded,
    occupiedSeats: seats,
    shorthandedMaxSeats: maxSeats,
    effectiveTimeRate,
    effectiveCompRate,
    discountPctApplied,
    compMultiplierApplied,
  };
}

/**
 * Extract venue short-handed settings from a `commander_venue_settings` row
 * with safe schema defaults (`maxSeats = 5`, `rateDiscountPct = 50`, `compMultiplier = 2.0`).
 * @param {any} settingsRow
 */
export function extractVenueShorthandedConfig(settingsRow) {
  if (!settingsRow || typeof settingsRow !== 'object') {
    return {
      enabled: false,
      shorthandedMaxSeats: 5,
      rateDiscountPct: 50,
      compMultiplier: 2.0,
    };
  }
  const hasExplicitColumns =
    settingsRow.shorthanded_max_seats !== undefined
    || settingsRow.shorthanded_rate_discount_pct !== undefined
    || settingsRow.shorthanded_comp_multiplier !== undefined;
  const tcOpt = settingsRow.desk_customization?.tc_config?.shorthanded_rules;
  const explicitlyDisabled = tcOpt && tcOpt.enabled === false;

  const shorthandedMaxSeats = Number.isFinite(Number(settingsRow.shorthanded_max_seats))
    ? Math.max(2, Math.min(7, Math.floor(Number(settingsRow.shorthanded_max_seats))))
    : 5;
  const rateDiscountPct = Number.isFinite(Number(settingsRow.shorthanded_rate_discount_pct))
    ? Math.max(0, Math.min(100, Number(settingsRow.shorthanded_rate_discount_pct)))
    : 50;
  const compMultiplier = Number.isFinite(Number(settingsRow.shorthanded_comp_multiplier))
    ? Math.max(1, Math.min(10, Number(settingsRow.shorthanded_comp_multiplier)))
    : 2.0;

  return {
    enabled: Boolean(hasExplicitColumns && !explicitlyDisabled),
    shorthandedMaxSeats,
    rateDiscountPct,
    compMultiplier,
  };
}
