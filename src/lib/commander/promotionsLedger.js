/**
 * Promotions ledger and daily report for the cage (2026-12-11, lane 3).
 * Pure; pages/api/promotions/ledger.js reads the rows.
 *
 * Sources, all existing tables:
 *  - commander_promotion_awards: an award recorded, approved, paid, voided.
 *  - commander_cash_transactions rows keyed `promo-payout:*` (cageTags.js):
 *    the cash that left the drawer for a promotion (award, high hand, Bad
 *    Beat Jackpot), and its void. These are the money figures.
 *  - commander_high_hands paid in the range (the hand itself).
 *  - the jackpot pool ledger (commander_jackpot_ledger, or its mirror in
 *    desk_customization.tc_config.jackpot_pools.entries): drops, seeds,
 *    payouts and transfers of the pool funds.
 *  - the progressive jackpot cards' rows in commander_jackpot_ledger
 *    (pool_key progressive:<jackpot id>, progressiveJackpotLedger.js, since
 *    2026-12-11): seed, drop, payout, reset, adjust, close, reopen, listed
 *    with the jackpot's name. Drops made before that change wrote no row; the
 *    report says from which day they are itemized (itemized_since) rather
 *    than inventing them.
 * A progressive payout also wrote cage rows (promo-payout:bbj:..., one per
 * recipient since 2026-12-23). Its ledger row names them (Cage Ref), so the
 * money is counted once: from the cage rows (which know about a void), and
 * from the ledger row for any part with no cage row.
 */
import { cageKeyFromNotes, jackpotIdFromPoolKey } from './progressiveJackpotLedger';
import { splitPayoutBase } from './splitPayoutKey';
import { extractProofPhotoTag } from './handScore';

/**
 * Pure solvency and burn-rate guardrail calculator for the Promotions Ledger.
 * Safe on both server and browser.
 */
export function computePromoFundSolvency({ dropsCollected = 0, totalPayouts = 0, reservesHeld = 0 } = {}) {
  const drops = round2(Math.max(0, Number(dropsCollected) || 0));
  const payouts = round2(Math.max(0, Number(totalPayouts) || 0));
  const reserves = round2(Math.max(0, Number(reservesHeld) || 0));
  const netFlow = round2(drops - payouts);
  const reserveRatio = payouts > 0 ? round2(reserves / payouts) : null;
  const coverageRatio = payouts > 0 ? round2(drops / payouts) : null;
  const burnRatePct = drops > 0
    ? round2((payouts / drops) * 100)
    : (payouts > 0 ? 100 : 0);
  const burnWarning = payouts > drops;

  let status = 'healthy';
  let warningMessage = null;
  if (burnWarning) {
    status = reserves < Math.abs(netFlow) ? 'critical' : 'deficit';
    warningMessage = `Payouts ($${payouts.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) Exceed Jackpot Drops ($${drops.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) By $${Math.abs(netFlow).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} In This Window`;
  } else if (burnRatePct >= 85 && payouts > 0) {
    status = 'watch';
    warningMessage = `Burn Rate Is ${burnRatePct}% Of Drops Collected In This Window`;
  }

  return {
    drops_collected: drops,
    total_payouts: payouts,
    net_flow: netFlow,
    reserves_held: reserves,
    reserve_ratio: reserveRatio,
    coverage_ratio: coverageRatio,
    burn_rate_pct: burnRatePct,
    burn_warning: burnWarning,
    status,
    warning_message: warningMessage,
  };
}

const PROGRESSIVE_EVENT = {
  seed: 'Jackpot Seed',
  seed_in: 'Backup Seed In',
  drop: 'Jackpot Drop',
  payout: 'Jackpot Payout',
  reset: 'Jackpot Reset',
  adjust: 'Jackpot Adjustment',
  transfer_out: 'Backup Transfer Out',
  transfer_in: 'Backup Transfer In',
  close: 'Jackpot Closed',
  reopen: 'Jackpot Reopened',
};

const SOURCE_KEY_RE = /\[Source:\s*([^\]]+)\]/i;
const RECORD_ID_RE = /\[RECORD_ID:\s*([^\]]+)\]/i;

function unfiledTaxIndex(taxEvents = []) {
  const bySource = new Map();
  const byRecordId = new Map();
  const unfiledList = [];
  for (const ev of taxEvents || []) {
    if (!ev || ev.w2g_generated === true) continue;
    unfiledList.push({
      id: ev.id,
      event_type: ev.event_type,
      event_date: ev.event_date,
      gross_amount: round2(ev.gross_amount),
      notes: ev.notes || '',
    });
    const notesStr = String(ev.notes || '');
    const m = notesStr.match(SOURCE_KEY_RE);
    if (m && m[1]) {
      const src = m[1].trim();
      bySource.set(src, ev.id);
      // Also map base key before :loser / :winner so cage payout rows link cleanly
      const base = src.replace(/:(loser|winner)$/i, '');
      if (base !== src && !bySource.has(base)) bySource.set(base, ev.id);
    }
    const mRec = notesStr.match(RECORD_ID_RE);
    if (mRec && mRec[1]) {
      byRecordId.set(mRec[1].trim(), ev.id);
    }
  }
  return { bySource, byRecordId, unfiledList };
}

export function payoutSource(idempotencyKey) {
  const k = String(idempotencyKey || '');
  if (k.startsWith('promo-payout:bbj:')) return 'bad_beat';
  if (k.startsWith('promo-payout:pool-payout:')) return 'jackpot_pool';
  if (k.startsWith('promo-payout:high-hand:')) return 'high_hand';
  if (k.startsWith('promo-payout:award:')) return 'award';
  return 'other';
}

const SOURCE_LABEL = {
  bad_beat: 'Bad Beat Jackpot',
  jackpot_pool: 'Jackpot Pool',
  high_hand: 'High Hand',
  award: 'Promotion Award',
  other: 'Promotion',
};

function inRange(iso, startIso, endIso) {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return t >= new Date(startIso).getTime() && t < new Date(endIso).getTime();
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Builds the ledger rows and the report.
 * @returns {{ rows: Array, totals: object, report: object }}
 */
export function buildPromotionsLedger({
  startIso, endIso, awards = [], payouts = [], highHands = [], poolEntries = [],
  jackpots = [], pools = {}, staffNames = new Map(), promoNames = new Map(),
  progressiveEntries = [], taxEvents = [], itemizedSince = null,
}) {
  const who = (id, fallback = '') => (id && staffNames.get(id)) || fallback;
  const {
    bySource: unfiledTaxBySource,
    byRecordId: unfiledTaxByRecordId,
    unfiledList: unfiledW2gEvents,
  } = unfiledTaxIndex(taxEvents);
  const rows = [];

  for (const a of awards) {
    const promo = promoNames.get(a.promotion_id) || a.prize_description || 'Promotion';
    const proofPhoto = a.metadata?.proof_photo_url || a.game_details?.proof_photo_url || null;
    const taxEventId = unfiledTaxBySource.get(`award:${a.id}`) || unfiledTaxByRecordId.get(String(a.id)) || null;
    const base = {
      player: a.player_name || '',
      source: `Award: ${promo}`,
      ref: a.id,
      ...(proofPhoto ? { proof_photo_url: proofPhoto } : {}),
    };
    if (inRange(a.created_at, startIso, endIso)) {
      rows.push({ ...base, at: a.created_at, event: 'Award Recorded', amount: round2(a.prize_value), by: who(a.approved_by) });
    }
    if (a.approved_at && a.approved_at !== a.created_at && a.approved_at !== a.paid_at && inRange(a.approved_at, startIso, endIso)) {
      rows.push({ ...base, at: a.approved_at, event: 'Award Approved', amount: round2(a.prize_value), by: who(a.approved_by) });
    }
    if (a.paid_at && inRange(a.paid_at, startIso, endIso)) {
      rows.push({
        ...base,
        at: a.paid_at,
        event: 'Award Paid',
        amount: round2(a.prize_value),
        by: who(a.approved_by),
        ...(taxEventId ? { w2g_unfiled: true, tax_event_id: taxEventId } : {}),
      });
    }
    const voidAt = a.status === 'void' ? (a.metadata?.updated_at || null) : null;
    if (voidAt && inRange(voidAt, startIso, endIso)) {
      rows.push({ ...base, at: voidAt, event: 'Award Voided', amount: round2(a.prize_value), by: who(a.metadata?.updated_by) });
    }
  }

  for (const p of payouts) {
    const src = payoutSource(p.idempotency_key);
    const label = String(p.notes || '').replace(/^\[PROMO PAYOUT\]\s*/, '') || SOURCE_LABEL[src];
    const sourceKey = String(p.idempotency_key || '').replace(/^promo-payout:/, '');
    const taxEventId = !p.voided_at ? (unfiledTaxBySource.get(sourceKey) || null) : null;
    if (inRange(p.created_at, startIso, endIso)) {
      rows.push({
        at: p.created_at,
        event: 'Cage Payout',
        source: label,
        player: p.player_name || '',
        amount: round2(p.amount),
        by: who(p.processed_by),
        ref: p.id,
        kind: src,
        voided: Boolean(p.voided_at),
        ...(taxEventId ? { w2g_unfiled: true, tax_event_id: taxEventId } : {}),
      });
    }
    if (p.voided_at && inRange(p.voided_at, startIso, endIso)) {
      rows.push({ at: p.voided_at, event: 'Cage Payout Voided', source: label, player: p.player_name || '', amount: round2(p.amount), by: who(p.voided_by), ref: p.id, kind: src });
    }
  }

  for (const h of highHands) {
    const at = h.paid_at || h.updated_at;
    if (!inRange(at, startIso, endIso)) continue;
    const proofPhoto = h.proof_photo_url || extractProofPhotoTag(h.notes);
    const taxEventId = unfiledTaxBySource.get(`high-hand:${h.id}`) || unfiledTaxByRecordId.get(String(h.id)) || null;
    rows.push({
      at,
      event: 'High Hand Paid',
      source: 'High Hand',
      player: h.player_name || '',
      amount: round2(h.prize_amount),
      by: who(h.verified_by),
      ref: h.id,
      ...(proofPhoto ? { proof_photo_url: proofPhoto } : {}),
      ...(taxEventId ? { w2g_unfiled: true, tax_event_id: taxEventId } : {}),
    });
  }

  for (const e of poolEntries) {
    if (!inRange(e.at, startIso, endIso)) continue;
    const t = String(e.entry_type || '');
    const label = t === 'drop'
      ? 'Jackpot Drop'
      : t === 'seed'
        ? 'Jackpot Seed'
        : t === 'seed_in'
          ? 'Backup Seed In'
          : t === 'transfer_out'
            ? 'Backup Transfer Out'
            : t === 'payout'
              ? 'Jackpot Pool Payout'
              : 'Jackpot Transfer';
    const taxEventId = t === 'payout'
      ? (unfiledTaxBySource.get(`pool-payout:${e.id}`) || unfiledTaxByRecordId.get(String(e.id)) || null)
      : null;
    rows.push({
      at: e.at,
      event: label,
      source: `Pool: ${e.pool_label || e.pool}`,
      player: '',
      amount: round2(e.amount),
      by: e.actor || '',
      ref: e.id,
      note: e.note || '',
      ...(taxEventId ? { w2g_unfiled: true, tax_event_id: taxEventId } : {}),
    });
  }

  const jackpotName = new Map(jackpots.map((j) => [String(j.id), j.name]));
  const progressive = progressiveEntries.filter((e) => inRange(e.created_at, startIso, endIso));
  for (const e of progressive) {
    const id = jackpotIdFromPoolKey(e.pool_key);
    const name = jackpotName.get(String(id)) || 'Progressive Jackpot';
    const type = String(e.entry_type || '');
    rows.push({
      at: e.created_at,
      event: PROGRESSIVE_EVENT[type] || 'Jackpot Entry',
      source: `Jackpot: ${name}`,
      player: '',
      amount: round2((Number(e.amount_cents) || 0) / 100),
      balance_after: round2((Number(e.balance_after_cents) || 0) / 100),
      by: e.created_by || '',
      ref: String(e.id),
      note: String(e.notes || '').replace(/\s*\|?\s*Cage Ref \S+/, '').trim(),
      kind: 'progressive',
    });
  }

  rows.sort((x, y) => new Date(y.at) - new Date(x.at));

  const livePayouts = payouts.filter((p) => !p.voided_at && inRange(p.created_at, startIso, endIso));
  const sumKind = (k) => round2(livePayouts.filter((p) => payoutSource(p.idempotency_key) === k).reduce((s, p) => s + (Number(p.amount) || 0), 0));
  const poolPaid = round2(poolEntries.filter((e) => e.entry_type === 'payout' && inRange(e.at, startIso, endIso)).reduce((s, e) => s + (Number(e.amount) || 0), 0));
  const poolDrops = round2(poolEntries.filter((e) => e.entry_type === 'drop' && inRange(e.at, startIso, endIso)).reduce((s, e) => s + (Number(e.amount) || 0), 0));
  const sumProgressive = (types) => round2(progressive.filter((e) => types.includes(e.entry_type)).reduce((s, e) => s + (Number(e.amount_cents) || 0), 0) / 100);
  const progressiveDrops = sumProgressive(['drop']);
  const progressiveAdjust = sumProgressive(['adjust', 'reset']);
  // A progressive payout's money is its cage rows (in any state, since a
  // voided one gave the money back): one row, or one per recipient for a bad
  // beat jackpot (`<key>:loser|winner|table`, since 2026-12-23). Whatever part
  // of the payout has no cage row is counted from its own amount.
  const cageCents = new Map();
  for (const p of payouts) {
    const base = splitPayoutBase(String(p.idempotency_key || '').replace(/^promo-payout:/, ''));
    cageCents.set(base, (cageCents.get(base) || 0) + Math.round((Number(p.amount) || 0) * 100));
  }
  const progressivePaidWithoutCage = round2(progressive
    .filter((e) => e.entry_type === 'payout')
    .reduce((s, e) => s + Math.max(0, (Number(e.amount_cents) || 0) - (cageCents.get(cageKeyFromNotes(e.notes)) || 0)), 0) / 100);
  const awardsPaid = awards.filter((a) => a.paid_at && a.status === 'paid' && inRange(a.paid_at, startIso, endIso));
  const awardsVoided = awards.filter((a) => a.status === 'void' && inRange(a.metadata?.updated_at || a.created_at, startIso, endIso));
  const heldProgressive = round2(jackpots.filter((j) => String(j.status || 'active').toLowerCase() === 'active').reduce((s, j) => s + (Number(j.current_amount) || 0), 0));
  const heldPools = round2(Object.values(pools || {}).reduce((s, v) => s + (Number(v) || 0), 0));

  const totalDrops = round2(poolDrops + progressiveDrops);
  const cagePaidOut = round2(livePayouts.reduce((s, p) => s + (Number(p.amount) || 0), 0));
  const totalPayoutsForSolvency = round2(cagePaidOut + poolPaid + progressivePaidWithoutCage);
  const jackpotHeldTotal = round2(heldProgressive + heldPools);
  const solvency = computePromoFundSolvency({
    dropsCollected: totalDrops,
    totalPayouts: totalPayoutsForSolvency,
    reservesHeld: jackpotHeldTotal,
  });

  const report = {
    jackpot_held: jackpotHeldTotal,
    jackpot_held_progressive: heldProgressive,
    jackpot_held_pools: heldPools,
    jackpot_paid_out: round2(sumKind('bad_beat') + poolPaid + progressivePaidWithoutCage),
    jackpot_drops: totalDrops,
    jackpot_drops_progressive: progressiveDrops,
    jackpot_drops_pools: poolDrops,
    jackpot_adjustments: progressiveAdjust,
    jackpot_paid_without_cage_row: progressivePaidWithoutCage,
    progressive_itemized_since: itemizedSince,
    high_hand_paid: sumKind('high_hand'),
    awards_paid_count: awardsPaid.length,
    awards_paid_amount: round2(awardsPaid.reduce((s, a) => s + (Number(a.prize_value) || 0), 0)),
    awards_voided_count: awardsVoided.length,
    awards_voided_amount: round2(awardsVoided.reduce((s, a) => s + (Number(a.prize_value) || 0), 0)),
    cage_paid_out: cagePaidOut,
    cage_voided: round2(payouts.filter((p) => p.voided_at && inRange(p.voided_at, startIso, endIso)).reduce((s, p) => s + (Number(p.amount) || 0), 0)),
    unfiled_w2g_count: unfiledW2gEvents.length,
    unfiled_w2g_events: unfiledW2gEvents,
    solvency,
  };

  const totals = {
    rows: rows.length,
    cage_paid_out: report.cage_paid_out,
    cage_voided: report.cage_voided,
  };
  return { rows, totals, report };
}

export const LEDGER_CSV_HEADERS = ['When', 'Event', 'Source', 'Player', 'Amount', 'By', 'Reference'];

export function ledgerCsvRows(rows, formatWhen = (iso) => iso) {
  return (rows || []).map((r) => [formatWhen(r.at), r.event, r.source, r.player, (Number(r.amount) || 0).toFixed(2), r.by, r.ref]);
}
