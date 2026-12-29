/**
 * Final-Table ICM / Chip-Chop Deal Contract & Auto-Recalculated IRS Form W-2G Engine (P4-13)
 *
 * Enforces:
 *  1. Penny-exact pool conservation: sum(payout_vector) + left_to_play === distributable_pool
 *  2. 100% unanimous finalist digital consent validated against active remaining entries
 *  3. Automatic IRS Form W-2G net-winnings recalculation (chop_payout_usd - total_invested_usd > $5,000)
 *     against each finalist's actual chopped payout rather than the original unchopped payout ladder.
 */

export const IRS_W2G_NET_WINNINGS_THRESHOLD_USD = 5000;
export const IRS_W2G_NET_WINNINGS_THRESHOLD_CENTS = 500000;

const INACTIVE_ENTRY_STATUSES = new Set([
  'eliminated',
  'cancelled',
  'voided',
  'refunded',
  'surrendered',
  'surrendered_multi_bag',
]);

/** @param {unknown} amount */
export function toUsdCents(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

/** @param {unknown} cents */
export function fromUsdCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

/**
 * Verify penny-exact chop pool conservation:
 *   sum(payouts) + left_to_play === distributable_pool
 * @param {{ payoutVector?: Array<any>, leftToPlayAmount?: number | null, distributablePool?: number | null }} [opts]
 */
export function verifyChopPoolConservation({
  payoutVector = [],
  leftToPlayAmount = 0,
  distributablePool = undefined,
} = {}) {
  if (!Array.isArray(payoutVector) || payoutVector.length < 2) {
    return {
      ok: false,
      code: 'INVALID_PAYOUT_VECTOR',
      message: 'Payout Vector Requires At Least Two Finalists',
    };
  }

  let payoutSumCents = 0;
  for (const row of payoutVector) {
    const rowCents = row?.amount_cents !== undefined && row?.amount_cents !== null
      ? toUsdCents(fromUsdCents(row.amount_cents))
      : toUsdCents(row?.amount);
    if (rowCents === null) {
      return {
        ok: false,
        code: 'INVALID_PAYOUT_AMOUNT',
        message: 'Every Finalist Share Must Be A Non-Negative Dollar Amount',
      };
    }
    payoutSumCents += rowCents;
  }

  const leftCents = toUsdCents(leftToPlayAmount ?? 0);
  if (leftCents === null) {
    return {
      ok: false,
      code: 'INVALID_LEFT_TO_PLAY',
      message: 'Left To Play Amount Must Be Non-Negative',
    };
  }

  const distCents = distributablePool !== undefined && distributablePool !== null
    ? toUsdCents(distributablePool)
    : payoutSumCents + leftCents;

  if (distCents === null || distCents <= 0) {
    return {
      ok: false,
      code: 'INVALID_DISTRIBUTABLE_POOL',
      message: 'Positive Distributable Pool Is Required',
    };
  }

  const conservedTotalCents = payoutSumCents + leftCents;
  if (conservedTotalCents !== distCents) {
    return {
      ok: false,
      code: 'POOL_MISMATCH',
      payoutSumCents,
      leftToPlayCents: leftCents,
      distributablePoolCents: distCents,
      message: `Payout Sum ($${fromUsdCents(payoutSumCents).toFixed(2)}) Plus Left To Play ($${fromUsdCents(leftCents).toFixed(2)}) Must Equal Distributable Pool ($${fromUsdCents(distCents).toFixed(2)}) To The Penny`,
    };
  }

  return {
    ok: true,
    payoutSumCents,
    leftToPlayCents: leftCents,
    distributablePoolCents: distCents,
  };
}

/** @param {any} entry */
export function isActiveFinalistEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const status = String(entry.status || 'active').trim().toLowerCase();
  if (INACTIVE_ENTRY_STATUSES.has(status)) return false;
  return true;
}

/**
 * Validate finalist consents against the payout vector and active remaining tournament entries.
 * @param {{ payoutVector?: Array<any>, playerConsents?: Array<any>, activeEntries?: Array<any>, agreementHash?: string }} [opts]
 */
export function validateFinalistConsents({
  payoutVector = [],
  playerConsents = [],
  activeEntries = [],
  agreementHash = '',
} = {}) {
  const slots = Array.isArray(payoutVector) ? payoutVector : [];
  const consents = Array.isArray(playerConsents) ? playerConsents : [];
  const liveEntries = (Array.isArray(activeEntries) ? activeEntries : []).filter(isActiveFinalistEntry);

  if (slots.length < 2) {
    return {
      ok: false,
      code: 'INVALID_PAYOUT_VECTOR',
      message: 'At Least Two Finalists Are Required For A Chop Deal',
      missingFinalists: [],
    };
  }

  const slotIdSet = new Set(slots.map((s) => String(s?.entry_id || '').trim()).filter(Boolean));

  if (liveEntries.length > 0) {
    const liveIdSet = new Set(
      liveEntries.map((e) => String(e?.id || e?.entry_id || '').trim()).filter(Boolean)
    );
    const missingActiveFromVector = liveEntries.filter(
      (e) => !slotIdSet.has(String(e?.id || e?.entry_id || '').trim())
    );
    if (missingActiveFromVector.length > 0) {
      return {
        ok: false,
        code: 'ACTIVE_FINALISTS_EXCLUDED',
        message: `All Active Remaining Entries Must Be Included In Chop Vector (${missingActiveFromVector.map((e) => e.player_name || e.id).join(', ')} Missing)`,
        missingFinalists: missingActiveFromVector,
      };
    }

    const inactiveInVector = slots.filter((s) => !liveIdSet.has(String(s?.entry_id || '').trim()));
    if (inactiveInVector.length > 0) {
      return {
        ok: false,
        code: 'INACTIVE_ENTRY_IN_CHOP',
        message: `Eliminated Or Inactive Entries Cannot Participate In Chop (${inactiveInVector.map((s) => s.player_name || s.entry_id).join(', ')})`,
        missingFinalists: inactiveInVector,
      };
    }
  }

  const missingConsents = slots.filter((slot) => {
    const entryId = String(slot?.entry_id || '').trim();
    return !consents.some((c) => {
      if (!c || String(c.entry_id || '').trim() !== entryId) return false;
      if (!c.consented_at) return false;
      if (agreementHash && c.agreement_hash && String(c.agreement_hash) !== String(agreementHash)) {
        return false;
      }
      return true;
    });
  });

  if (missingConsents.length > 0) {
    return {
      ok: false,
      code: 'UNANIMOUS_CONSENT_REQUIRED',
      message: `Unanimous Player Consent Required Before Locking (${missingConsents.map((m) => m.player_name || m.entry_id).join(', ')} Missing)`,
      missingFinalists: missingConsents,
    };
  }

  return {
    ok: true,
    consentedCount: slots.length,
    missingFinalists: [],
  };
}

/**
 * Compute a finalist's total tournament buy-in investment in cents (buy-in + fee + rebuys + add-on).
 * @param {any} [entry]
 * @param {any} [tournament]
 */
export function computeEntryTotalInvestedCents(entry = {}, tournament = {}) {
  if (entry && typeof entry === 'object') {
    if (entry.total_invested_cents !== undefined && entry.total_invested_cents !== null) {
      const explicitCents = Number(entry.total_invested_cents);
      if (Number.isFinite(explicitCents) && explicitCents >= 0) return Math.round(explicitCents);
    }
    const explicitUsd = entry.total_invested_usd ?? entry.total_invested ?? entry?.metadata?.total_invested_usd;
    if (explicitUsd !== undefined && explicitUsd !== null) {
      const converted = toUsdCents(explicitUsd);
      if (converted !== null) return converted;
    }
    const settlement = entry?.metadata?.buyin_settlement;
    if (settlement && typeof settlement === 'object' && Array.isArray(settlement.legs) && settlement.legs.length > 0) {
      let legsCents = 0;
      for (const leg of settlement.legs) {
        const legCents = toUsdCents(leg?.amount ?? 0);
        if (legCents !== null) legsCents += legCents;
      }
      if (legsCents > 0) return legsCents;
    }
  }

  const buyinCents = (toUsdCents(tournament?.buyin_amount ?? 0) || 0)
    + (toUsdCents(tournament?.buyin_fee ?? 0) || 0);
  const rebuyUnitCents = (toUsdCents(tournament?.rebuy_amount ?? 0) || 0)
    + (toUsdCents(tournament?.rebuy_fee ?? 0) || 0);
  const addonUnitCents = (toUsdCents(tournament?.addon_amount ?? 0) || 0)
    + (toUsdCents(tournament?.addon_fee ?? 0) || 0);

  const rebuyCount = Math.max(0, Math.trunc(Number(entry?.rebuy_count) || 0));
  const addonCount = entry?.addon_taken ? 1 : 0;

  return buyinCents + (rebuyCount * rebuyUnitCents) + (addonCount * addonUnitCents);
}

/**
 * @param {any} [entry]
 * @param {any} [tournament]
 */
export function computeEntryTotalInvestedUsd(entry = {}, tournament = {}) {
  return fromUsdCents(computeEntryTotalInvestedCents(entry, tournament));
}

/**
 * Recalculate IRS Form W-2G reporting obligations for every finalist in a locked chop deal.
 * IRS rule for poker tournaments: Form W-2G is required when net winnings
 * (chop_payout_usd - total_invested_usd) strictly exceed $5,000.00.
 * @param {{ payoutVector?: Array<any>, entries?: Array<any>, tournament?: any, thresholdUsd?: number }} [opts]
 */
export function recalculateChopW2gObligations({
  payoutVector = [],
  entries = [],
  tournament = {},
  thresholdUsd = IRS_W2G_NET_WINNINGS_THRESHOLD_USD,
} = {}) {
  const thresholdCents = toUsdCents(thresholdUsd) ?? IRS_W2G_NET_WINNINGS_THRESHOLD_CENTS;
  const entryMap = new Map();
  for (const row of Array.isArray(entries) ? entries : []) {
    if (!row || typeof row !== 'object') continue;
    const key = String(row.id || row.entry_id || '').trim();
    if (key) entryMap.set(key, row);
  }

  const reportable_entries = [];
  const cleared_entries = [];
  const evaluated = [];

  for (const slot of Array.isArray(payoutVector) ? payoutVector : []) {
    if (!slot || typeof slot !== 'object') continue;
    const entryId = String(slot.entry_id || slot.id || '').trim();
    const matchedEntry = entryMap.get(entryId) || slot;
    const chopPayoutCents = slot.amount_cents !== undefined && slot.amount_cents !== null
      ? Math.round(Number(slot.amount_cents) || 0)
      : (toUsdCents(slot.amount ?? 0) || 0);
    const investedCents = computeEntryTotalInvestedCents(matchedEntry, tournament);
    const netWinningsCents = chopPayoutCents - investedCents;
    const w2gRequired = netWinningsCents > thresholdCents;

    const record = {
      entry_id: entryId,
      player_id: slot.player_id ?? matchedEntry?.player_id ?? null,
      player_name: String(slot.player_name || matchedEntry?.player_name || 'Finalist'),
      position: Number(slot.position) || null,
      chop_payout_usd: fromUsdCents(chopPayoutCents),
      total_invested_usd: fromUsdCents(investedCents),
      net_winnings_usd: Math.round(netWinningsCents) / 100,
      threshold_usd: fromUsdCents(thresholdCents),
      w2g_required: w2gRequired,
    };

    evaluated.push(record);
    if (w2gRequired) {
      reportable_entries.push(record);
    } else {
      cleared_entries.push(record);
    }
  }

  return {
    threshold_usd: fromUsdCents(thresholdCents),
    reportable_entries,
    cleared_entries,
    entries: evaluated,
  };
}
