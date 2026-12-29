/**
 * Multi-Currency FX Cage Support & Title 31 USD-Equivalent Aggregation (P5-12)
 *
 * Supports USD, CAD, EUR, GBP with deterministic locked-rate validation,
 * exact 2-decimal USD conversion, and BSA/Title 31 ($10,000+) aggregation.
 */

export const SUPPORTED_FX_CURRENCIES = Object.freeze(['USD', 'CAD', 'EUR', 'GBP']);

export const TITLE31_CTR_THRESHOLD_USD = 10000;

/**
 * Sanity bounds for USD-per-unit FX rates (1 unit of foreign currency = X USD)
 * so a cashier typo (e.g. typing 72 instead of 0.72) is rejected fail-closed.
 *
 * @type {Readonly<Record<string, { min: number, max: number }>>}
 */
export const FX_RATE_BOUNDS = Object.freeze({
  USD: { min: 1.0, max: 1.0 },
  CAD: { min: 0.4, max: 1.3 },
  EUR: { min: 0.7, max: 1.8 },
  GBP: { min: 0.8, max: 2.2 },
});

/**
 * Validates currency code and locked FX rate.
 *
 * @param {string} currency
 * @param {number | string | null} [fxRate]
 */
export function validateFxRate(currency, fxRate) {
  const code = String(currency || 'USD').trim().toUpperCase();
  if (!SUPPORTED_FX_CURRENCIES.includes(code)) {
    return {
      ok: false,
      currency: code,
      rate: null,
      error: `Unsupported Currency '${code}'. Supported: ${SUPPORTED_FX_CURRENCIES.join(', ')}.`,
    };
  }
  if (code === 'USD') {
    if (fxRate !== undefined && fxRate !== null && fxRate !== '') {
      const n = Number(fxRate);
      if (!Number.isFinite(n) || Math.abs(n - 1) > 1e-6) {
        return {
          ok: false,
          currency: 'USD',
          rate: null,
          error: 'USD FX Rate Must Be 1.0.',
        };
      }
    }
    return { ok: true, currency: 'USD', rate: 1, error: null };
  }

  const rate = Number(fxRate);
  const bounds = FX_RATE_BOUNDS[code];
  if (!Number.isFinite(rate) || rate < bounds.min || rate > bounds.max) {
    return {
      ok: false,
      currency: code,
      rate: null,
      error: `FX Rate For ${code} Must Be Between ${bounds.min} And ${bounds.max} USD Per Unit.`,
    };
  }
  return {
    ok: true,
    currency: code,
    rate: Math.round(rate * 1000000) / 1000000,
    error: null,
  };
}

/**
 * Converts a foreign or USD amount to USD equivalent with exact 2-decimal rounding.
 *
 * @param {number} amount - Native currency amount (positive)
 * @param {string} currency - USD | CAD | EUR | GBP
 * @param {number} [fxRate] - Locked USD-per-unit rate (ignored/1 for USD)
 * @returns {number}
 */
export function convertToUsd(amount, currency = 'USD', fxRate = 1) {
  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount < 0) {
    throw new Error('Amount Must Be A Non-Negative Finite Number.');
  }
  const check = validateFxRate(currency, fxRate);
  if (!check.ok || check.rate === null) {
    throw new Error(check.error || 'Invalid FX Rate.');
  }
  return Math.round(numAmount * check.rate * 100) / 100;
}

/**
 * Aggregates USD-equivalent totals across front-money / FX ledger entries
 * for BSA Title 31 CTR ($10,000+ / >$10,000) monitoring.
 *
 * @param {Array<{ amount_usd?: number, usd_amount?: number, usd_equivalent?: number, counts_toward_title31?: boolean }>} entries
 */
export function aggregateTitle31Usd(entries = []) {
  let totalUsd = 0;
  let countedEntries = 0;
  for (const row of Array.isArray(entries) ? entries : []) {
    if (!row || typeof row !== 'object') continue;
    if (row.counts_toward_title31 === false) continue;
    const usd = Number(row.usd_equivalent ?? row.usd_amount ?? row.amount_usd ?? 0);
    if (!Number.isFinite(usd) || usd <= 0) continue;
    totalUsd = Math.round((totalUsd + usd) * 100) / 100;
    countedEntries += 1;
  }
  return {
    totalUsd,
    countedEntries,
    requiresDualCustody: totalUsd >= TITLE31_CTR_THRESHOLD_USD,
    requiresCtr: totalUsd > TITLE31_CTR_THRESHOLD_USD,
    thresholdUsd: TITLE31_CTR_THRESHOLD_USD,
  };
}
