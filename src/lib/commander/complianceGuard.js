/**
 * W-2G & Title 31 (MTL / CTR) Compliance Threshold Evaluator & Summary Builder
 *
 * Pure, deterministic, zero-dependency compliance engine:
 *  - IRS Form W-2G: flags tournament payouts with net win >= $5,000
 *    (gross payout minus entry buy-in; also notes IRS strict > $5,000 boundary
 *    and 24% backup withholding if TIN is not furnished).
 *  - FinCEN Title 31: aggregates daily cash-in / cash-out transactions per player:
 *      * >= $3,000  -> MTL (Multiple Transaction Log) required
 *      * >= $10,000 -> CTR (Currency Transaction Report) required
 *      * Multiple cash transactions summing >= $8,000 and < $10,000 -> Structuring review flag
 */

import { POKER_TOURNAMENT_NET_THRESHOLD, backupWithholdingAmount as backupWithholdingFor } from './w2gRules';

export const W2G_NET_WIN_THRESHOLD = POKER_TOURNAMENT_NET_THRESHOLD;
export const TITLE31_MTL_THRESHOLD = 3000;
export const TITLE31_CTR_THRESHOLD = 10000;
export const TITLE31_STRUCTURING_MIN = 8000;
export const BACKUP_WITHHOLDING_RATE = 0.24;

function roundCents(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Evaluate a single tournament payout against W-2G thresholds.
 */
export function evaluateW2GTournamentPayout({
  grossPayout = 0,
  buyIn = 0,
  playerName = 'Player',
  playerId = null,
  entryId = null,
  position = null,
  hasTinOnFile = false,
} = {}) {
  const gross = Math.max(0, roundCents(grossPayout));
  const wager = Math.max(0, roundCents(buyIn));
  const netWin = Math.max(0, roundCents(gross - wager));

  const w2gRequired = netWin >= W2G_NET_WIN_THRESHOLD;
  const irsStrictAbove5000 = netWin > W2G_NET_WIN_THRESHOLD;
  const backupWithholdingRequired = w2gRequired && !hasTinOnFile;
  const backupWithholdingAmount = backupWithholdingRequired
    ? backupWithholdingFor('tournament_win', gross, netWin)
    : 0;

  return {
    entry_id: entryId,
    player_id: playerId,
    player_name: playerName,
    position,
    gross_payout_usd: gross,
    buy_in_usd: wager,
    net_win_usd: netWin,
    threshold_usd: W2G_NET_WIN_THRESHOLD,
    w2g_required: w2gRequired,
    irs_strict_gt_5000: irsStrictAbove5000,
    filing_code: w2gRequired ? 'W2G_REQUIRED' : 'BELOW_THRESHOLD',
    tin_required: w2gRequired,
    backup_withholding_rate: backupWithholdingRequired ? BACKUP_WITHHOLDING_RATE : 0,
    backup_withholding_usd: backupWithholdingAmount,
    action_required: w2gRequired
      ? 'Collect Photo ID & TIN / SSN At Cage Window Before Releasing Payout; Issue Form W-2G.'
      : null,
  };
}

/**
 * Evaluate a batch of tournament payouts and return all compliance flags.
 */
export function evaluateTournamentPayoutCompliance(payoutRows = [], defaultBuyIn = 0) {
  const list = Array.isArray(payoutRows) ? payoutRows : [];
  const assessments = list.map((row) =>
    evaluateW2GTournamentPayout({
      grossPayout: row?.gross_payout ?? row?.payout_amount ?? row?.amount ?? 0,
      buyIn: row?.total_invested ?? row?.buy_in ?? defaultBuyIn ?? 0,
      playerName: row?.player_name || 'Player',
      playerId: row?.player_id || null,
      entryId: row?.entry_id || row?.id || null,
      position: row?.finish_position ?? row?.position ?? null,
      hasTinOnFile: Boolean(row?.has_tin_on_file),
    })
  );

  const flagged = assessments.filter((a) => a.w2g_required);
  return {
    total_evaluated: assessments.length,
    w2g_flagged_count: flagged.length,
    has_compliance_flags: flagged.length > 0,
    flagged,
    assessments,
  };
}

/**
 * Aggregate daily cash transactions per player for Title 31 MTL ($3,000) and CTR ($10,000).
 */
export function evaluateTitle31DailyCash(transactions = []) {
  const rows = Array.isArray(transactions) ? transactions : [];
  const byPlayer = new Map();

  for (const tx of rows) {
    if (!tx || tx.voided_at || String(tx.type || '').toLowerCase() === 'void') continue;
    const method = String(tx.payment_method || 'cash').trim().toLowerCase();
    if (method !== 'cash') continue;

    const amount = Math.max(0, roundCents(tx.amount));
    if (amount <= 0) continue;

    const playerKey = String(tx.player_id || tx.player_name || 'Walk-In').trim();
    const displayName = String(tx.player_name || 'Walk-In').trim();
    const txType = String(tx.type || '').toLowerCase();
    const isCashOut = txType === 'cash_out' || txType === 'payout';

    if (!byPlayer.has(playerKey)) {
      byPlayer.set(playerKey, {
        player_key: playerKey,
        player_name: displayName,
        cash_in_usd: 0,
        cash_out_usd: 0,
        total_cash_usd: 0,
        transaction_count: 0,
      });
    }
    const agg = byPlayer.get(playerKey);
    if (isCashOut) agg.cash_out_usd = roundCents(agg.cash_out_usd + amount);
    else agg.cash_in_usd = roundCents(agg.cash_in_usd + amount);
    agg.total_cash_usd = roundCents(agg.cash_in_usd + agg.cash_out_usd);
    agg.transaction_count += 1;
  }

  const mtlEntries = [];
  const ctrEntries = [];
  const structuringAlerts = [];

  for (const agg of byPlayer.values()) {
    const peakSide = Math.max(agg.cash_in_usd, agg.cash_out_usd);
    const evaluatedTotal = Math.max(peakSide, agg.total_cash_usd);

    if (evaluatedTotal >= TITLE31_CTR_THRESHOLD) {
      ctrEntries.push({
        ...agg,
        filing_level: 'CTR_REQUIRED',
        threshold_usd: TITLE31_CTR_THRESHOLD,
        action_required: 'File FinCEN Currency Transaction Report (CTR) Within 15 Calendar Days.',
      });
    } else if (evaluatedTotal >= TITLE31_MTL_THRESHOLD) {
      mtlEntries.push({
        ...agg,
        filing_level: 'MTL_LOG',
        threshold_usd: TITLE31_MTL_THRESHOLD,
        action_required: 'Record On Multiple Transaction Log (MTL) And Monitor For $10,000 CTR Crossing.',
      });
      if (evaluatedTotal >= TITLE31_STRUCTURING_MIN && agg.transaction_count >= 2) {
        structuringAlerts.push({
          ...agg,
          alert_code: 'POTENTIAL_STRUCTURING',
          action_required: 'Review Multiple Sub-$10,000 Cash Transactions For SAR Assessment.',
        });
      }
    }
  }

  return {
    thresholds: {
      w2g_net_win_usd: W2G_NET_WIN_THRESHOLD,
      title31_mtl_usd: TITLE31_MTL_THRESHOLD,
      title31_ctr_usd: TITLE31_CTR_THRESHOLD,
    },
    players_evaluated: byPlayer.size,
    mtl_count: mtlEntries.length,
    ctr_count: ctrEntries.length,
    structuring_alert_count: structuringAlerts.length,
    mtl_entries: mtlEntries,
    ctr_entries: ctrEntries,
    structuring_alerts: structuringAlerts,
  };
}

/**
 * Build a complete regulatory compliance summary object (suitable for
 * `compliance-thresholds.json` inside the regulatory ZIP packet AND printable cage sheets).
 */
export function buildComplianceSummary({
  venueId = null,
  businessDate = null,
  cashTransactions = [],
  tournamentPayouts = [],
  defaultBuyIn = 0,
} = {}) {
  const title31 = evaluateTitle31DailyCash(cashTransactions);
  const w2g = evaluateTournamentPayoutCompliance(tournamentPayouts, defaultBuyIn);

  const lines = [
    `COMMANDER COMPLIANCE SUMMARY${businessDate ? ` (${businessDate})` : ''}`,
    `Thresholds: W-2G >= $${W2G_NET_WIN_THRESHOLD.toLocaleString()} Net Win | Title 31 MTL >= $${TITLE31_MTL_THRESHOLD.toLocaleString()} | CTR >= $${TITLE31_CTR_THRESHOLD.toLocaleString()}`,
    `W-2G Flagged Payouts: ${w2g.w2g_flagged_count}`,
    `Title 31 CTR Required: ${title31.ctr_count}`,
    `Title 31 MTL Logged: ${title31.mtl_count}`,
    `Potential Structuring Reviews: ${title31.structuring_alert_count}`,
  ];

  return {
    schema: 'commander-compliance-thresholds-v1',
    venue_id: venueId,
    business_date: businessDate,
    generated_at: new Date().toISOString(),
    thresholds: {
      w2g_net_win_usd: W2G_NET_WIN_THRESHOLD,
      title31_mtl_usd: TITLE31_MTL_THRESHOLD,
      title31_ctr_usd: TITLE31_CTR_THRESHOLD,
      backup_withholding_rate: BACKUP_WITHHOLDING_RATE,
    },
    w2g,
    title31,
    printable_summary: lines.join('\n'),
  };
}

export default {
  W2G_NET_WIN_THRESHOLD,
  TITLE31_MTL_THRESHOLD,
  TITLE31_CTR_THRESHOLD,
  TITLE31_STRUCTURING_MIN,
  BACKUP_WITHHOLDING_RATE,
  evaluateW2GTournamentPayout,
  evaluateTournamentPayoutCompliance,
  evaluateTitle31DailyCash,
  buildComplianceSummary,
};
