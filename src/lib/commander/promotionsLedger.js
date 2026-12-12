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
 * A progressive payout also wrote a cage row (promo-payout:bbj:...). Its
 * ledger row names that cage row (Cage Ref), so the money is counted once:
 * from the cage row (which knows about a void), or from the ledger row when
 * the cage row was never written.
 */
import { cageKeyFromNotes, jackpotIdFromPoolKey } from './progressiveJackpotLedger';

const PROGRESSIVE_EVENT = {
  seed: 'Jackpot Seed',
  drop: 'Jackpot Drop',
  payout: 'Jackpot Payout',
  reset: 'Jackpot Reset',
  adjust: 'Jackpot Adjustment',
  close: 'Jackpot Closed',
  reopen: 'Jackpot Reopened',
};

export function payoutSource(idempotencyKey) {
  const k = String(idempotencyKey || '');
  if (k.startsWith('promo-payout:bbj:')) return 'bad_beat';
  if (k.startsWith('promo-payout:high-hand:')) return 'high_hand';
  if (k.startsWith('promo-payout:award:')) return 'award';
  return 'other';
}

const SOURCE_LABEL = {
  bad_beat: 'Bad Beat Jackpot',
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
  progressiveEntries = [], itemizedSince = null,
}) {
  const who = (id, fallback = '') => (id && staffNames.get(id)) || fallback;
  const rows = [];

  for (const a of awards) {
    const promo = promoNames.get(a.promotion_id) || a.prize_description || 'Promotion';
    const base = { player: a.player_name || '', source: `Award: ${promo}`, ref: a.id };
    if (inRange(a.created_at, startIso, endIso)) {
      rows.push({ ...base, at: a.created_at, event: 'Award Recorded', amount: round2(a.prize_value), by: who(a.approved_by) });
    }
    if (a.approved_at && a.approved_at !== a.created_at && a.approved_at !== a.paid_at && inRange(a.approved_at, startIso, endIso)) {
      rows.push({ ...base, at: a.approved_at, event: 'Award Approved', amount: round2(a.prize_value), by: who(a.approved_by) });
    }
    if (a.paid_at && inRange(a.paid_at, startIso, endIso)) {
      rows.push({ ...base, at: a.paid_at, event: 'Award Paid', amount: round2(a.prize_value), by: who(a.approved_by) });
    }
    const voidAt = a.status === 'void' ? (a.metadata?.updated_at || null) : null;
    if (voidAt && inRange(voidAt, startIso, endIso)) {
      rows.push({ ...base, at: voidAt, event: 'Award Voided', amount: round2(a.prize_value), by: who(a.metadata?.updated_by) });
    }
  }

  for (const p of payouts) {
    const src = payoutSource(p.idempotency_key);
    const label = String(p.notes || '').replace(/^\[PROMO PAYOUT\]\s*/, '') || SOURCE_LABEL[src];
    if (inRange(p.created_at, startIso, endIso)) {
      rows.push({ at: p.created_at, event: 'Cage Payout', source: label, player: p.player_name || '', amount: round2(p.amount), by: who(p.processed_by), ref: p.id, kind: src, voided: Boolean(p.voided_at) });
    }
    if (p.voided_at && inRange(p.voided_at, startIso, endIso)) {
      rows.push({ at: p.voided_at, event: 'Cage Payout Voided', source: label, player: p.player_name || '', amount: round2(p.amount), by: who(p.voided_by), ref: p.id, kind: src });
    }
  }

  for (const h of highHands) {
    const at = h.paid_at || h.updated_at;
    if (!inRange(at, startIso, endIso)) continue;
    rows.push({ at, event: 'High Hand Paid', source: 'High Hand', player: h.player_name || '', amount: round2(h.prize_amount), by: who(h.verified_by), ref: h.id });
  }

  for (const e of poolEntries) {
    if (!inRange(e.at, startIso, endIso)) continue;
    const t = String(e.entry_type || '');
    const label = t === 'drop' ? 'Jackpot Drop' : t === 'seed' ? 'Jackpot Seed' : t === 'payout' ? 'Jackpot Pool Payout' : 'Jackpot Transfer';
    rows.push({ at: e.at, event: label, source: `Pool: ${e.pool_label || e.pool}`, player: '', amount: round2(e.amount), by: e.actor || '', ref: e.id, note: e.note || '' });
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
  // A progressive payout's money is its cage row when that row exists (in
  // any state, since a voided one gave the money back); else its own amount.
  const cageKeys = new Set(payouts.map((p) => String(p.idempotency_key || '').replace(/^promo-payout:/, '')));
  const progressivePaidWithoutCage = round2(progressive
    .filter((e) => e.entry_type === 'payout' && !cageKeys.has(cageKeyFromNotes(e.notes)))
    .reduce((s, e) => s + (Number(e.amount_cents) || 0), 0) / 100);
  const awardsPaid = awards.filter((a) => a.paid_at && a.status === 'paid' && inRange(a.paid_at, startIso, endIso));
  const awardsVoided = awards.filter((a) => a.status === 'void' && inRange(a.metadata?.updated_at || a.created_at, startIso, endIso));
  const heldProgressive = round2(jackpots.filter((j) => String(j.status || 'active').toLowerCase() === 'active').reduce((s, j) => s + (Number(j.current_amount) || 0), 0));
  const heldPools = round2(Object.values(pools || {}).reduce((s, v) => s + (Number(v) || 0), 0));

  const report = {
    jackpot_held: round2(heldProgressive + heldPools),
    jackpot_held_progressive: heldProgressive,
    jackpot_held_pools: heldPools,
    jackpot_paid_out: round2(sumKind('bad_beat') + poolPaid + progressivePaidWithoutCage),
    jackpot_drops: round2(poolDrops + progressiveDrops),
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
    cage_paid_out: round2(livePayouts.reduce((s, p) => s + (Number(p.amount) || 0), 0)),
    cage_voided: round2(payouts.filter((p) => p.voided_at && inRange(p.voided_at, startIso, endIso)).reduce((s, p) => s + (Number(p.amount) || 0), 0)),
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
