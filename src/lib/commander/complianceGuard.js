/**
 * W-2G & Title 31 (MTL / CTR) Compliance Threshold Evaluator & Summary Builder
 *
 * Pure, deterministic, zero-dependency compliance engine:
 *  - IRS Form W-2G: flags tournament payouts with net win >= $5,000
 *    (gross payout minus entry buy-in; also notes IRS strict > $5,000 boundary
 *    and 24% backup withholding only when the winner refused a TIN).
 *  - FinCEN Title 31, per player per business (gaming) day, cash in and cash
 *    out aggregated SEPARATELY (31 CFR 1021.313; in and out are never added
 *    together or netted):
 *      * cash in OR cash out of MORE THAN $10,000 -> CTR (31 CFR 1021.311),
 *        due 15 days after the day of the transaction (31 CFR 1010.306(a)(1))
 *      * a side at or above $3,000 -> MTL (Multiple Transaction Log) entry
 *        (house recordkeeping practice under 31 CFR 1021.410; not a federal
 *        filing threshold)
 *      * a side from $8,000 up to $10,000 made of two or more transactions ->
 *        structuring review (house policy for 31 CFR 1021.320 SAR review)
 *
 * 2026-12-11: the CTR boundary was ">= $10,000" on the combined in + out
 * total. Both halves were wrong: exactly $10,000 is not reportable, and a
 * player who buys in $6,000 and cashes out $5,000 has no reportable side.
 */

import { addDaysToKey, isDateKey } from './businessDate';
import { memberTagOf } from './cashMemberTag';
import {
  POKER_TOURNAMENT_NET_THRESHOLD,
  backupWithholdingAmount as backupWithholdingFor,
  backupWithholdingRequired as tinRequiresBackupWithholding,
  normalizeTinStatus,
} from './w2gRules';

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
 *
 * 2026-12-11 (r3 sweep): backup withholding follows the winner's recorded
 * taxpayer-ID answer, the same rule as w2gRules.backupWithholdingRequired:
 * only `tinStatus: 'refused'` withholds. An unrecorded answer withholds
 * nothing (`backup_withholding_usd: 0`, `tin_status: 'unrecorded'`) and the
 * amount the cage would take if the winner refuses is reported separately as
 * `backup_withholding_if_refused_usd`. It used to default to "no TIN on
 * file", so every W-2G row in the regulatory packet stated 24% withheld even
 * when the winner had furnished a TIN.
 */
export function evaluateW2GTournamentPayout({
  grossPayout = 0,
  buyIn = 0,
  playerName = 'Player',
  playerId = null,
  entryId = null,
  position = null,
  tinStatus = null,
} = {}) {
  const gross = Math.max(0, roundCents(grossPayout));
  const wager = Math.max(0, roundCents(buyIn));
  const netWin = Math.max(0, roundCents(gross - wager));

  const w2gRequired = netWin >= W2G_NET_WIN_THRESHOLD;
  const irsStrictAbove5000 = netWin > W2G_NET_WIN_THRESHOLD;
  const recordedTin = normalizeTinStatus(tinStatus);
  const withholdingIfRefused = w2gRequired ? backupWithholdingFor('tournament_win', gross, netWin) : 0;
  const backupWithholdingRequired = w2gRequired && tinRequiresBackupWithholding(recordedTin);
  const backupWithholdingAmount = backupWithholdingRequired ? withholdingIfRefused : 0;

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
    tin_status: recordedTin || 'unrecorded',
    backup_withholding_rate: backupWithholdingRequired ? BACKUP_WITHHOLDING_RATE : 0,
    backup_withholding_usd: backupWithholdingAmount,
    backup_withholding_if_refused_usd: withholdingIfRefused,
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
      tinStatus: row?.tin_status ?? null,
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

/** Cash-ledger types that put currency into the house (31 CFR 1021.311(a)). */
export const TITLE31_CASH_IN_TYPES = Object.freeze(['buy_in', 'add_on', 'time_purchase', 'membership']);
/** Cash-ledger types that pay currency out of the house (31 CFR 1021.311(b)). */
export const TITLE31_CASH_OUT_TYPES = Object.freeze(['cash_out', 'payout']);
export const TITLE31_CTR_DUE_DAYS = 15;

/**
 * The ledger type a row really is. Chip fills and table credits were once
 * written as buy_in rows marked only in notes; they move chips between the
 * cage and a table, not currency with a customer.
 */
export function title31EffectiveType(tx) {
  if (!tx) return '';
  const type = String(tx.type || '').toLowerCase();
  if (type === 'chip_fill' || type === 'table_credit') return type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  return type || 'buy_in';
}

/**
 * Flags for one player's business-day cash totals. Each side is judged on
 * its own; in and out are never added together.
 */
export function classifyTitle31Flags({ cashIn = 0, cashOut = 0, cashInCount = 0, cashOutCount = 0 } = {}) {
  const inAmt = Math.max(0, roundCents(cashIn));
  const outAmt = Math.max(0, roundCents(cashOut));
  const ctrIn = inAmt > TITLE31_CTR_THRESHOLD;
  const ctrOut = outAmt > TITLE31_CTR_THRESHOLD;
  const ctr = ctrIn || ctrOut;
  const mtl = inAmt >= TITLE31_MTL_THRESHOLD || outAmt >= TITLE31_MTL_THRESHOLD;
  const nearIn = !ctrIn && inAmt >= TITLE31_STRUCTURING_MIN && Number(cashInCount) >= 2;
  const nearOut = !ctrOut && outAmt >= TITLE31_STRUCTURING_MIN && Number(cashOutCount) >= 2;
  const structuring = !ctr && (nearIn || nearOut);
  return {
    ctr,
    ctr_cash_in: ctrIn,
    ctr_cash_out: ctrOut,
    mtl,
    structuring_review: structuring,
    tier: ctr ? 'ctr' : (mtl ? 'mtl' : 'standard'),
  };
}

/** Business date (YYYY-MM-DD) plus the 15-day CTR filing window. */
export function ctrDueDate(businessDate) {
  if (!isDateKey(String(businessDate || ''))) return null;
  return addDaysToKey(businessDate, TITLE31_CTR_DUE_DAYS);
}

/** Names the desk types when it does not know who the person is. Never one person. */
const NOBODY_IN_PARTICULAR = new Set(['walk-in', 'walk in', 'walkin', 'unknown', 'unknown player', 'player', 'guest', 'cash', 'n/a']);

const title31Name = (tx) => String(tx.player_name || 'Walk-In').trim() || 'Walk-In';

/**
 * The person key for each row: Map(row -> key).
 *
 * Rows used to be grouped by the typed name alone, so a member rung up as
 * "Bob Smith" at the cage and "Robert Smith" at the tournament desk was two
 * people, and $7,000 on each side of that never reached a CTR. Rows are one
 * person when they carry the same member tag OR the same name; joining only
 * ever adds to a total, so nothing the name rule caught is lost. A name that
 * means nobody in particular does not join two different members.
 *
 * The key stays `name:<name>`, taken from the person's first transaction, so
 * the day's CTR record keeps its key as later rows arrive.
 */
function title31PersonKeys(rows) {
  const parent = new Map();
  const find = (k) => { let r = k; while (parent.get(r) !== r) r = parent.get(r); return r; };
  const join = (a, b) => {
    for (const k of [a, b]) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(b), find(a));
  };
  const nodes = rows.map((tx) => {
    if (tx.player_id) return `id:${String(tx.player_id)}`;
    const name = title31Name(tx).toLowerCase();
    const member = memberTagOf(tx.notes);
    if (!member) { join(`name:${name}`, `name:${name}`); return `name:${name}`; }
    const node = `member:${member}`;
    join(node, NOBODY_IN_PARTICULAR.has(name) ? node : `name:${name}`);
    return node;
  });
  const first = new Map();
  const keys = new Map();
  rows.forEach((tx, i) => {
    if (tx.player_id) return;
    const root = find(nodes[i]);
    const held = first.get(root);
    const generic = NOBODY_IN_PARTICULAR.has(title31Name(tx).toLowerCase());
    if (!held || (held.generic && !generic) || (held.generic === generic && String(tx.created_at || '') < held.at)) {
      first.set(root, { at: String(tx.created_at || ''), generic, tx, member: memberTagOf(tx.notes) });
    }
  });
  rows.forEach((tx, i) => {
    if (tx.player_id) { keys.set(tx, { key: nodes[i], name: title31Name(tx) }); return; }
    const { tx: lead, generic, member } = first.get(find(nodes[i]));
    const name = title31Name(lead);
    keys.set(tx, { key: generic && member ? `member:${member}` : `name:${name.toLowerCase()}`, name });
  });
  return keys;
}

/**
 * Aggregate one business day's cash transactions per player for Title 31:
 * CTR (cash in or cash out > $10,000), MTL (a side >= $3,000) and the
 * structuring review (a side of $8,000-$10,000 built from 2+ transactions).
 */
export function evaluateTitle31DailyCash(transactions = []) {
  const rows = (Array.isArray(transactions) ? transactions : []).filter((tx) => {
    if (!tx || tx.voided_at) return false;
    const type = title31EffectiveType(tx);
    if (!TITLE31_CASH_IN_TYPES.includes(type) && !TITLE31_CASH_OUT_TYPES.includes(type)) return false;
    return String(tx.payment_method || 'cash').trim().toLowerCase() === 'cash' && roundCents(tx.amount) > 0;
  });
  const people = title31PersonKeys(rows);
  const byPlayer = new Map();

  for (const tx of rows) {
    const isCashOut = TITLE31_CASH_OUT_TYPES.includes(title31EffectiveType(tx));
    const amount = roundCents(tx.amount);
    const { key: playerKey, name: displayName } = people.get(tx);

    if (!byPlayer.has(playerKey)) {
      byPlayer.set(playerKey, {
        player_key: playerKey,
        player_name: displayName,
        cash_in_usd: 0,
        cash_out_usd: 0,
        cash_in_count: 0,
        cash_out_count: 0,
        transaction_count: 0,
        first_transaction_at: tx.created_at || null,
        last_transaction_at: tx.created_at || null,
      });
    }
    const agg = byPlayer.get(playerKey);
    if (isCashOut) {
      agg.cash_out_usd = roundCents(agg.cash_out_usd + amount);
      agg.cash_out_count += 1;
    } else {
      agg.cash_in_usd = roundCents(agg.cash_in_usd + amount);
      agg.cash_in_count += 1;
    }
    agg.transaction_count += 1;
    if (tx.created_at) {
      if (!agg.first_transaction_at || tx.created_at < agg.first_transaction_at) agg.first_transaction_at = tx.created_at;
      if (!agg.last_transaction_at || tx.created_at > agg.last_transaction_at) agg.last_transaction_at = tx.created_at;
    }
  }

  const players = [];
  const mtlEntries = [];
  const ctrEntries = [];
  const structuringAlerts = [];

  for (const agg of byPlayer.values()) {
    const flags = classifyTitle31Flags({
      cashIn: agg.cash_in_usd,
      cashOut: agg.cash_out_usd,
      cashInCount: agg.cash_in_count,
      cashOutCount: agg.cash_out_count,
    });
    const row = { ...agg, ...flags };
    players.push(row);

    if (flags.ctr) {
      ctrEntries.push({
        ...row,
        filing_level: 'CTR_REQUIRED',
        threshold_usd: TITLE31_CTR_THRESHOLD,
        action_required: 'File FinCEN Currency Transaction Report (CTR) Within 15 Days.',
      });
    } else if (flags.mtl) {
      mtlEntries.push({
        ...row,
        filing_level: 'MTL_LOG',
        threshold_usd: TITLE31_MTL_THRESHOLD,
        action_required: 'Record On Multiple Transaction Log (MTL) And Monitor For A CTR Over $10,000.',
      });
    }
    if (flags.structuring_review) {
      structuringAlerts.push({
        ...row,
        alert_code: 'POTENTIAL_STRUCTURING',
        action_required: 'Review Multiple Cash Transactions Just Under The CTR Threshold For SAR Assessment.',
      });
    }
  }

  players.sort((a, b) => Math.max(b.cash_in_usd, b.cash_out_usd) - Math.max(a.cash_in_usd, a.cash_out_usd)
    || a.player_name.localeCompare(b.player_name));

  return {
    thresholds: {
      w2g_net_win_usd: W2G_NET_WIN_THRESHOLD,
      title31_mtl_usd: TITLE31_MTL_THRESHOLD,
      title31_ctr_usd: TITLE31_CTR_THRESHOLD,
      title31_structuring_min_usd: TITLE31_STRUCTURING_MIN,
      title31_ctr_rule: 'more_than_per_side',
    },
    players_evaluated: byPlayer.size,
    mtl_count: mtlEntries.length,
    ctr_count: ctrEntries.length,
    structuring_alert_count: structuringAlerts.length,
    players,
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
    `Thresholds: W-2G >= $${W2G_NET_WIN_THRESHOLD.toLocaleString()} Net Win | Title 31 MTL >= $${TITLE31_MTL_THRESHOLD.toLocaleString()} | CTR > $${TITLE31_CTR_THRESHOLD.toLocaleString()} Cash In Or Cash Out`,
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
  TITLE31_CTR_DUE_DAYS,
  evaluateTitle31DailyCash,
  classifyTitle31Flags,
  title31EffectiveType,
  ctrDueDate,
  buildComplianceSummary,
};
