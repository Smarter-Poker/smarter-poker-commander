import { recordedRebuyFees } from '../../../../src/lib/commander/tournamentMoney';
/**
 * Per-Tournament Cash Drawer Reconciliation
 * GET /api/commander/tournaments/:id/reconciliation
 *
 * The one number a cage manager actually needs at the end of an event: does the
 * money in the drawer match the money the tournament says it took, and if not,
 * exactly which row is wrong.
 *
 * Four buckets, each with an expected and an actual figure:
 *
 *   EXPECTED IN   derived from the tournament configuration and the entry rows
 *                 (entries x (buyin + fee), rebuys x rebuy_amount,
 *                 addons x addon_amount), split into the prize slice, the
 *                 bounty slice and the house fee using the SHARED helpers in
 *                 payout.js. This file re-derives none of that math.
 *   ACTUAL IN     summed from commander_cash_transactions, grouped by type and
 *                 by payment method.
 *   EXPECTED OUT  payout_amount recorded on the entries plus bounty_winnings.
 *   ACTUAL OUT    cash_out transactions for this tournament.
 *
 * MATCHING CASH TO THE TOURNAMENT
 * -------------------------------
 * Registration writes commander_cash_transactions.tournament_id, so buy-ins
 * link directly. The rebuy and add-on RPCs (commander_txn_tournament_rebuy /
 * commander_txn_tournament_addon) do NOT: verified against the live function
 * bodies 2026-08-20, both insert type 'buy_in' with tournament_id left NULL and
 * the entry id only in the notes string
 * ("Tournament Rebuy: NAME (ID: <entry uuid>)"). Rather than lose that cash
 * from the report, this endpoint also sweeps the venue's drawer over the
 * event's time window and claims any row whose notes carry an entry id
 * belonging to this tournament. Those rows are reported as `linked_by: notes`
 * so nobody mistakes the heuristic for a real foreign key, and migration
 * 20260821170000_commander_txn_tournament_link.sql fixes the RPCs at source.
 *
 * Auth: STAFF, venue-scoped.
 */
import { noteBody } from '../../../../src/lib/commander/cashMemberTag';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
// Shared money math. Every figure below that touches the prize pool, the
// bounty slice or the payout ladder comes out of these, so this report can
// never disagree with the payouts screen.
import {
  collectedPrizePool,
  collectedBountyPool,
  effectivePrizePool,
  bountyPortionPerEntry,
  buildPayoutTable
} from './payout';
import { entryBountyWinnings, hasBounties } from '../../../../src/lib/commander/tournamentBounty';
import { assessEntryW2G } from '../../../../src/lib/commander/taxEvents';
import { isSameVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readTournamentRows } from '../../../../src/lib/commander/readTournamentRows';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import {
  computeMultiDayEscrowLedger,
  reconcilePhysicalBountyTokens,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  reconcileCageShiftHandoff,
  auditPhysicalChipInventory,
  forecastGuaranteeOverlayAndFeeders,
  computeOwnerEventPnlScorecard,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  buildFestivalAuditBinderManifest,
  detectTournamentIntegrityAnomalies,
  summarizePlayerSatisfactionPulse,
} from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  buildHendonMobResultsExport,
  computeForm5754StakingSplit,
  computeTournamentStaffTokePool,
  formatTournamentCurrencyAndFx,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { DEALER_BONUS_NOTE, dealerBonusFiled, entryMoneyDue } from '../../../../src/lib/commander/tournamentBuyInSettlement';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';
import { prizePoolCounts, tournamentEntryTotal } from '../../../../src/lib/commander/prizePoolCounts';
import { isReportable } from '../../../../src/lib/commander/w2gRules';
import { summarizeEscrowLiability, reconcileCloseoutWithEscrow } from '../../../../src/lib/commander/unclaimedPrizeEscrow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/reconciliation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Rounded to cents. Every money figure in the response goes through this. */
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** A cent of drift is float noise, not a cash discrepancy. */
const VARIANCE_EPSILON = 0.01;

// commander_cash_transactions.type CHECK, verified live 2026-08-20:
// buy_in | cash_out | add_on | time_purchase | membership | void.
// There is no 'rebuy' and no 'payout' value; a rebuy is filed as 'buy_in' and
// a payout is filed as 'cash_out'.
const MONEY_IN_TYPES = ['buy_in', 'add_on', 'time_purchase', 'membership'];
const MONEY_OUT_TYPES = ['cash_out'];

const ENTRY_ID_IN_NOTES = /\(ID:\s*([0-9a-fA-F-]{36})\)/;

/** Entries that are still money in the drawer (a cancellation is refunded). */
const CANCELLED_STATUSES = ['cancelled'];

/** payout_status values that mean the cage has physically handed money over. */
const PAID_STATUSES = ['paid', 'settled', 'complete', 'completed'];

function isPaidOut(entry) {
  if (entry?.paid_at) return true;
  const status = String(entry?.payout_status || '').toLowerCase();
  return PAID_STATUSES.includes(status);
}

/**
 * Names have to be matched across two tables that were written by different
 * code paths: an entry carries profiles.display_name OR a typed-in
 * player_name, while the ledger row carries whatever registration resolved at
 * the time (display name, or "first last"). Case, punctuation and double
 * spaces differ constantly. Normalizing to lowercase alphanumerics is what
 * stops the report crying discrepancy over "O'Brien" vs "OBrien".
 */
function normName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Every name an entry might have been ledgered under. */
function entryNameKeys(entry) {
  const parts = [entry?.profiles?.display_name, entry?.player_name];
  return parts.map(normName).filter(Boolean);
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): tournament money and tax figures are for the roles that see cage records
    // (owner, manager, admin, dual rate, floor, cashier). This route answered any staff session.
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tournament Money Reports')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament Id Required' }
      });
    }

    const built = await buildReconciliation(id, staff, { includeStandings: req.query.view === 'closeout' });
    if (built.error) return res.status(built.status).json({ success: false, error: built.error });

    return res.status(200).json({ success: true, data: built.data });
  } catch (err) {
    try { reportApiError(err, req); } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    console.warn('[reconciliation] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

/**
 * Build the whole money picture for one tournament.
 *
 * Exported so the end-of-event export packet embeds the identical figures
 * rather than recomputing them and drifting.
 *
 * @param {string} tournamentId
 * @param {object} staff  the verified staff session (venue scoping)
 * @returns {Promise<{status?:number, error?:object, data?:object}>}
 */
export function closeoutStandings(entries) {
  return entries
    .filter(entry => Number(entry.finish_position) > 0 || Number(entry.payout_amount) > 0)
    .map(entry => ({
      entry_id: entry.id,
      player_name: entryPlayerName(entry),
      finish_position: Number(entry.finish_position) || null,
      payout_amount: money(entry.payout_amount),
      paid: isPaidOut(entry)
    }))
    .sort((left, right) => (left.finish_position ?? Infinity) - (right.finish_position ?? Infinity));
}

export async function buildReconciliation(tournamentId, staff, { includeStandings = false } = {}) {
  const { data: tournament, error: tErr } = await getSupabase()
    .from('commander_tournaments')
    .select('*, poker_venues:venue_id (id, name)')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tErr) {
    console.warn('[reconciliation] tournament read failed:', tErr.message || tErr);
    return { status: 500, error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament' } };
  }
  if (!tournament) {
    return { status: 404, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } };
  }
  // One shared check. This spelling fell OPEN on a null venue_id.
  // 2026-09-03: this helper has no `res` in scope - the old
  // `denyCrossVenue(res, ...)` line threw ReferenceError on EVERY request that
  // reached it (i.e. every request for a tournament that exists), which the
  // handler's catch turned into a 500. Return the refusal as data instead; the
  // handler already knows how to send { status, error }.
  if (!isSameVenue(staff, tournament)) {
    return { status: 403, error: { code: 'WRONG_VENUE', message: 'Tournament Belongs To A Different Venue' } };
  }

  // ── Entries ──────────────────────────────────────────────────────────────
  const BASE_ENTRY_COLUMNS = `
    id, player_id, player_name, status, registration_method, payment_method,
    cashier_staff_id, rebuy_count, rebuy_fees, addon_taken, total_invested,
    finish_position, payout_amount, payout_position, payout_status, paid_at,
    bounties_collected, registered_at, eliminated_at, metadata,
    profiles (id, display_name, city, state, country)`;

  const entriesQuery = (columns) => readTournamentRows(options => getSupabase()
    .from('commander_tournament_entries')
    .select(columns, options)
    .eq('tournament_id', tournamentId));

  // bounty_value / bounty_winnings / is_reentry arrived in later migrations;
  // fall back so a deploy that lands first still reconciles.
  let { data: entries, error: eErr } = await entriesQuery(
    `${BASE_ENTRY_COLUMNS}, bounty_value, bounty_winnings, is_reentry, reentry_of`
  );
  if (eErr && (eErr.code === '42703' || eErr.code === 'PGRST204' ||
    /column .* does not exist/i.test(String(eErr.message || '')))) {
    ({ data: entries, error: eErr } = await entriesQuery(BASE_ENTRY_COLUMNS));
  }
  if (eErr) {
    console.warn('[reconciliation] entries read failed:', eErr.message || eErr);
    return { status: 500, error: { code: 'DB_ERROR', message: 'Failed To Read The Entries' } };
  }

  const allEntries = entries.sort((left, right) => String(left.registered_at ?? '\uffff')
    .localeCompare(String(right.registered_at ?? '\uffff')));
  const live = allEntries.filter(e => !CANCELLED_STATUSES.includes(e.status));
  const cancelled = allEntries.filter(e => CANCELLED_STATUSES.includes(e.status));
  const entryById = new Map(allEntries.map(e => [String(e.id), e]));
  const nameOf = (e) => entryPlayerName(e);

  const totalEntries = live.length;
  const totalRebuys = live.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0);
  const totalAddons = live.filter(e => e.addon_taken).length;
  const totalReentries = live.filter(e => e.is_reentry === true || e?.metadata?.is_reentry === true).length;

  // Dealer bonus toke pool — tracked separately from the prize pool
  const defaultDealerBonusCost = Math.max(
    0,
    Number(
      tournament.settings?.dealer_bonus?.cost
      ?? tournament.settings?.dealer_bonus?.price
      ?? tournament.settings?.dealer_bonus?.amount
    ) || 0
  );
  const dealerBonusEntries = live.filter(e => e?.metadata?.dealer_bonus_paid === true);
  const dealerBonusCount = dealerBonusEntries.length;
  const dealerBonusTokePool = money(
    dealerBonusEntries.reduce((s, e) => s + Math.max(0, Number(e?.metadata?.dealer_bonus_cost ?? defaultDealerBonusCost) || 0), 0)
  );

  // ── Expected in ──────────────────────────────────────────────────────────
  const buyinAmount = Math.max(0, Number(tournament.buyin_amount) || 0);
  const buyinFee = Math.max(0, Number(tournament.buyin_fee) || 0);
  const rebuyAmount = Math.max(0, Number(tournament.rebuy_amount) || 0);
  const addonAmount = Math.max(0, Number(tournament.addon_amount) || 0);

  // What the field would pay at the listed price, and what each entry actually
  // owed the cage after its discount or seat voucher (tournamentBuyInSettlement.js).
  const listedBuyins = money(totalEntries * (buyinAmount + buyinFee));
  const expectedBuyins = money(live.reduce((s, e) => s + entryMoneyDue(e, tournament), 0));
  const paidEntryCount = live.filter(e => entryMoneyDue(e, tournament) > 0).length;
  const expectedDealerBonus = money(live.reduce((s, e) => s + dealerBonusFiled(e), 0));
  const expectedRebuys = money(totalRebuys * rebuyAmount + recordedRebuyFees(live));
  const expectedAddons = money(totalAddons * addonAmount);
  const expectedInTotal = money(expectedBuyins + expectedRebuys + expectedAddons + expectedDealerBonus);
  const listedInTotal = money(listedBuyins + expectedRebuys + expectedAddons);

  // The cash above includes an alternate's money while they wait; the pool does not.
  const counts = prizePoolCounts(live);
  const collectedPool = money(collectedPrizePool(tournament, counts));
  const bountyPool = money(collectedBountyPool(tournament, counts));
  const houseFees = money(totalEntries * buyinFee + recordedRebuyFees(live));
  const prizePool = money(effectivePrizePool(tournament, collectedPool));
  const overlay = money(Math.max(0, (Number(tournament.guaranteed_pool) || 0) - collectedPool));

  const payoutTable = buildPayoutTable(tournament, prizePool, tournamentEntryTotal(counts));
  const paidPlaces = payoutTable.rows.filter(r => Number(r.amount) > 0).length;

  // ── Cash transactions ────────────────────────────────────────────────────
  const { transactions, error: drawerError } = await loadTransactions(tournament, tournamentId, entryById);
  if (drawerError) {
    console.warn('[reconciliation] drawer read failed:', drawerError.message || drawerError);
    return { status: 500, error: { code: 'DB_ERROR', message: 'Failed To Read The Complete Tournament Cash Drawer' } };
  }

  const inRows = transactions.filter(t => MONEY_IN_TYPES.includes(t.type));
  const outRows = transactions.filter(t => MONEY_OUT_TYPES.includes(t.type));

  const actualIn = summarize(inRows);
  const actualOut = summarize(outRows);

  // ── Expected out ─────────────────────────────────────────────────────────
  const expectedPayouts = money(live.reduce((s, e) => s + (Number(e.payout_amount) || 0), 0));
  const expectedBountyWinnings = money(
    hasBounties(tournament) || tournament.tournament_type === 'mystery_bounty'
      ? live.reduce((s, e) => s + entryBountyWinnings(e), 0) : 0
  );
  // 2026-08-22: bounty money is handed over AT THE TABLE from the dealer's
  // rack the moment a knockout happens, not from the cage drawer at the end,
  // so no cash_out row is ever written for it and none should be. Including it
  // in the drawer's expected-out made every bounty and PKO event report as
  // permanently short by exactly the bounty total, which trains the cage to
  // ignore the variance, which is worse than not showing one.
  //
  // The drawer therefore balances on CAGE payouts only. Bounty cash is
  // reported alongside as its own reconciliation line so it is still visible
  // and still checked against the bounty pool below.
  //
  // 2026-08-22, Dan: this is SETTLED, not a gap awaiting a ledger. A dedicated
  // bounty event table and a 'bounty_payout' cash-transaction type were both
  // considered and rejected. Reasoning, and the one condition that would
  // reopen it (a venue that pays bounties from the cage instead of the table):
  //   .agent/audits/2026-08-22-bounty-cash-is-not-a-drawer-variance.md
  // Please read that before proposing a bounty ledger again.
  const expectedOutTotal = money(expectedPayouts);
  const expectedOutIncludingBounties = money(expectedPayouts + expectedBountyWinnings);

  // P5-02: Unclaimed Prize Escrow Liability — prizes formally transferred into
  // `commander_unclaimed_prize_escrow` (status = 'escrowed') count as accounted-for
  // closeout liability so a winner leaving before cage pickup does not trigger a
  // phantom CASH_OUT_VARIANCE / OVER_SHORT error.
  let unclaimedEscrowRows = [];
  try {
    const { data: escData, error: escErr } = await getSupabase()
      .from('commander_unclaimed_prize_escrow')
      .select('id, entry_id, amount_dollars, status')
      .eq('tournament_id', tournamentId)
      .eq('venue_id', tournament.venue_id);
    if (!escErr && Array.isArray(escData)) unclaimedEscrowRows = escData;
  } catch {
    // Non-fatal if table is unavailable in legacy test mocks
  }
  const unclaimedEscrowSummary = summarizeEscrowLiability(unclaimedEscrowRows);
  const escrowCloseout = reconcileCloseoutWithEscrow({
    expectedOut: expectedOutTotal,
    actualOut: actualOut.total,
    escrowedTotal: unclaimedEscrowSummary.escrowedTotal,
    epsilon: VARIANCE_EPSILON,
  });

  // ── Variance ─────────────────────────────────────────────────────────────
  // Sign convention, stated once: variance = ACTUAL - EXPECTED.
  //   cash_in  positive  the drawer took more than the tournament says it should.
  //   cash_out positive  the cage paid out more than it owed.
  //   over_short = net actual - net expected. Positive is OVER, negative SHORT.
  const cashInVariance = money(actualIn.total - expectedInTotal);
  const cashOutVariance = money(escrowCloseout.cashOutVariance);
  const netExpected = money(expectedInTotal - expectedOutTotal);
  const netActual = money(actualIn.total - escrowCloseout.effectiveAccountedOut);
  const overShort = money(netActual - netExpected);

  // ── Discrepancies ────────────────────────────────────────────────────────
  const discrepancies = [];
  const add = (code, severity, message, extra) => {
    discrepancies.push({ code, severity, message, ...(extra || {}) });
  };

  // The three slices must reconstruct the gross charge exactly. If they do not,
  // a price is configured so the bounty exceeds the buy-in and the shared
  // helper is clamping it, which would silently hide money.
  const sliceSum = money(collectedPool + bountyPool + houseFees);
  if (Math.abs(sliceSum - listedInTotal) > VARIANCE_EPSILON) {
    add('PRIZE_SLICE_MISMATCH', 'error',
      `Prize Pool Plus Bounty Pool Plus House Fees Is ${sliceSum.toLocaleString()} But The Gross Charge Is ${listedInTotal.toLocaleString()}. Check The Bounty Amount Against The Buy-In.`,
      { expected: listedInTotal, actual: sliceSum, difference: money(sliceSum - listedInTotal) });
  }

  // Buy-in row count against the field.
  // An entry paid in several ways has a row for each, all naming that entry: the
  // rows its own settlement wrote are one buy-in. A row beyond those is extra.
  const buyinRows = inRows.filter(t => t.kind === 'buyin');
  const rowsByEntry = new Map();
  for (const t of buyinRows) if (t.entry_id) rowsByEntry.set(t.entry_id, (rowsByEntry.get(t.entry_id) || 0) + 1);
  let buyinCount = buyinRows.length;
  for (const [entryId, rows] of rowsByEntry) {
    const legs = (entryById.get(entryId)?.metadata?.buyin_settlement?.legs || []).filter(leg => leg.kind === 'entry').length || 1;
    buyinCount -= Math.min(rows, legs) - 1;
  }
  if (buyinCount !== paidEntryCount) {
    add('BUYIN_COUNT_MISMATCH', buyinCount < paidEntryCount ? 'error' : 'warning',
      `${paidEntryCount} Entr${paidEntryCount === 1 ? 'y' : 'ies'} Recorded But ${buyinCount} Buy-In Cash Transaction${buyinCount === 1 ? '' : 's'} Found.`,
      { expected: paidEntryCount, actual: buyinCount });
  }

  const rebuyRows = inRows.filter(t => t.kind === 'rebuy');
  if (rebuyRows.length !== totalRebuys) {
    add('REBUY_COUNT_MISMATCH', rebuyRows.length < totalRebuys ? 'error' : 'warning',
      `${totalRebuys} Rebuy${totalRebuys === 1 ? '' : 's'} Recorded On Entries But ${rebuyRows.length} Rebuy Cash Transaction${rebuyRows.length === 1 ? '' : 's'} Found.`,
      { expected: totalRebuys, actual: rebuyRows.length });
  }

  const addonRows = inRows.filter(t => t.kind === 'addon');
  if (addonRows.length !== totalAddons) {
    add('ADDON_COUNT_MISMATCH', addonRows.length < totalAddons ? 'error' : 'warning',
      `${totalAddons} Add-On${totalAddons === 1 ? '' : 's'} Recorded On Entries But ${addonRows.length} Add-On Cash Transaction${addonRows.length === 1 ? '' : 's'} Found.`,
      { expected: totalAddons, actual: addonRows.length });
  }

  // An entry the cage has marked paid must have money leaving the drawer.
  //
  // 2026-08-20: matched by ENTRY ID first. entries/[entryId]/pay.js is now the
  // only thing that pays a finisher, and it writes the entry id into the ledger
  // row's notes in the format ENTRY_ID_IN_NOTES parses, so the link is exact.
  // The name match is kept as the fallback for any cash_out row written by hand
  // at the cashier screen, which carries a name and no entry id. Name matching
  // alone mis-attributed money whenever one player held two entries (a re-entry
  // that also cashed) or two players shared a normalized name.
  const outByEntryId = new Map();
  const payoutEntriesByName = new Map();
  for (const entry of live) {
    if (!(Number(entry.payout_amount) > 0)) continue;
    for (const key of entryNameKeys(entry)) {
      if (!payoutEntriesByName.has(key)) payoutEntriesByName.set(key, new Set());
      payoutEntriesByName.get(key).add(String(entry.id));
    }
  }
  for (const t of outRows) {
    let id = t.entry_id ? String(t.entry_id) : null;
    if (!id) {
      const candidates = payoutEntriesByName.get(normName(t.player_name));
      if (candidates?.size > 1) {
        add('CASH_OUT_ENTRY_AMBIGUOUS', 'error',
          `Multiple Tournament Entries Match A Cash-Out For ${t.player_name}. Review The Drawer Record Against The Entry Ticket.`,
          { transaction_id: t.id, player_name: t.player_name, amount: money(t.amount) });
      }
      if (candidates?.size !== 1) continue;
      [id] = candidates;
    }
    if (entryById.has(id)) outByEntryId.set(id, (outByEntryId.get(id) || 0) + t.amount);
  }
  for (const e of live) {
    const owed = Number(e.payout_amount) || 0;
    if (owed <= 0 || !isPaidOut(e)) continue;
    const paid = outByEntryId.get(String(e.id)) || 0;
    if (paid + VARIANCE_EPSILON < owed) {
      add('PAID_ENTRY_NO_CASH_TX', 'error',
        `${nameOf(e)} Is Marked Paid For ${owed.toLocaleString()} But Only ${paid.toLocaleString()} Was Recorded Leaving The Drawer.`,
        { entry_id: e.id, player_name: nameOf(e), expected: money(owed), actual: money(paid) });
    }
  }

  // A cash row that belongs to nobody in the field.
  const liveNames = new Set(live.flatMap(entryNameKeys));
  for (const t of transactions) {
    if (t.entry_id && entryById.has(String(t.entry_id))) continue;
    const key = normName(t.player_name);
    if (key && liveNames.has(key)) continue;
    add('CASH_TX_NO_ENTRY', 'warning',
      `A ${t.type.replace(/_/g, ' ')} Transaction For ${t.player_name || 'An Unnamed Player'} (${money(t.amount).toLocaleString()}) Has No Matching Entry In This Tournament.`,
      { transaction_id: t.id, player_name: t.player_name || null, amount: money(t.amount), type: t.type });
  }

  if (Math.abs(cashInVariance) > VARIANCE_EPSILON) {
    add('CASH_IN_VARIANCE', 'error',
      `Cash In Is ${cashInVariance > 0 ? 'Over' : 'Short'} By ${Math.abs(cashInVariance).toLocaleString()}.`,
      { expected: expectedInTotal, actual: actualIn.total, difference: cashInVariance });
  }
  if (Math.abs(cashOutVariance) > VARIANCE_EPSILON) {
    add('CASH_OUT_VARIANCE', 'error',
      `Cash Out Is ${cashOutVariance > 0 ? 'Over' : 'Short'} By ${Math.abs(cashOutVariance).toLocaleString()}.`,
      { expected: expectedOutTotal, actual: actualOut.total, difference: cashOutVariance });
  }

  if (expectedPayouts > prizePool + VARIANCE_EPSILON) {
    add('PAYOUTS_EXCEED_PRIZE_POOL', 'error',
      `Recorded Payouts Of ${expectedPayouts.toLocaleString()} Exceed The Prize Pool Of ${prizePool.toLocaleString()}.`,
      { expected: prizePool, actual: expectedPayouts, difference: money(expectedPayouts - prizePool) });
  }
  if (hasBounties(tournament) && expectedBountyWinnings > bountyPool + VARIANCE_EPSILON) {
    add('BOUNTY_WINNINGS_EXCEED_POOL', 'error',
      `Recorded Bounty Winnings Of ${expectedBountyWinnings.toLocaleString()} Exceed The Bounty Pool Of ${bountyPool.toLocaleString()}.`,
      { expected: bountyPool, actual: expectedBountyWinnings, difference: money(expectedBountyWinnings - bountyPool) });
  }

  // ── Unpaid In-The-Money finishers ────────────────────────────────────────
  const unpaidItm = live
    .filter(e => {
      const inMoney = (Number(e.payout_amount) || 0) > 0 ||
        (paidPlaces > 0 && Number(e.finish_position) > 0 && Number(e.finish_position) <= paidPlaces);
      return inMoney && !isPaidOut(e);
    })
    .sort((a, b) => (Number(a.finish_position) || 9999) - (Number(b.finish_position) || 9999))
    .map(e => {
      const position = Number(e.finish_position) || null;
      const scheduled = position
        ? Number(payoutTable.rows.find(r => Number(r.position) === position)?.amount) || 0
        : 0;
      return {
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: nameOf(e),
        finish_position: position,
        payout_amount: money(Number(e.payout_amount) || 0),
        scheduled_amount: money(scheduled),
        bounty_winnings: money(entryBountyWinnings(e)),
        payout_status: e.payout_status || null,
        paid_at: e.paid_at || null
      };
    });

  if (unpaidItm.length > 0) {
    add('UNPAID_ITM_FINISHERS', 'warning',
      `${unpaidItm.length} In-The-Money Finisher${unpaidItm.length === 1 ? ' Has' : 's Have'} Not Been Marked Paid.`,
      { count: unpaidItm.length });
  }

  // ── W-2G ─────────────────────────────────────────────────────────────────
  // Net of that entry's own buy-in, per the IRS poker tournament rule. The cage
  // needs this BEFORE the player walks out of the building.
  const w2gCandidates = live
    .map(e => ({ entry: e, assessment: assessEntryW2G(tournament, e) }))
    .filter(x => x.assessment.reportable)
    .sort((a, b) => b.assessment.net - a.assessment.net)
    .map(({ entry, assessment }) => ({
      entry_id: entry.id,
      player_id: entry.player_id || null,
      player_name: nameOf(entry),
      finish_position: Number(entry.finish_position) || null,
      gross_amount: assessment.gross,
      buy_in: assessment.buy_in,
      net_amount: assessment.net,
      threshold: assessment.threshold,
      withholding_required: assessment.withholding_required,
      withholding_amount: assessment.withholding_amount,
      tin_status: assessment.tin_status,
      note: assessment.note
    }));

  if (w2gCandidates.length > 0) {
    add('W2G_REQUIRED', 'warning',
      `${w2gCandidates.length} Finisher${w2gCandidates.length === 1 ? '' : 's'} Net ${(5000).toLocaleString()} Or More And Require A W-2G. Collect The Taxpayer Identification Number Before They Leave.`,
      { count: w2gCandidates.length });
  }

  // Flagged W-2G payouts using the one W-2G rule (w2gRules.js)
  const w2gFlaggedPayouts = live
    .filter(e => Number(e.payout_amount) > 0)
    .map(e => {
      const gross = money(e.payout_amount);
      const storedInvested = Number(e.total_invested);
      const buyinCost = Number.isFinite(storedInvested) && storedInvested > 0
        ? money(storedInvested)
        : money(buyinAmount + buyinFee + (Number(e.rebuy_count) || 0) * rebuyAmount + (Number(e.rebuy_fees) || 0) + (e.addon_taken ? addonAmount : 0));
      const netProfit = money(gross - buyinCost);
      return {
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: nameOf(e),
        finish_position: Number(e.finish_position) || null,
        payout_amount: gross,
        buyin_cost: buyinCost,
        net_profit: netProfit,
        w2g_required: isReportable('tournament_win', netProfit)
      };
    })
    .filter(r => r.w2g_required)
    .sort((a, b) => b.net_profit - a.net_profit);

  const standings = includeStandings ? closeoutStandings(live) : null;
  if (standings) {
    const unrankedPayouts = standings.filter(entry => entry.payout_amount > 0 && entry.finish_position == null);
    if (unrankedPayouts.length) {
      add('PAYOUT_WITHOUT_FINISH', 'warning',
        'One Or More Recorded Payouts Have No Finishing Position.',
        { entry_ids: unrankedPayouts.map(entry => entry.entry_id) });
    }
    if (tournament.status === 'completed' && live.length && !standings.some(entry => entry.finish_position === 1)) {
      add('FIRST_PLACE_UNRECORDED', 'warning', 'No First-Place Finisher Is Recorded For This Completed Event.');
    }
  }

  const balanced = Math.abs(overShort) <= VARIANCE_EPSILON &&
    Math.abs(cashInVariance) <= VARIANCE_EPSILON &&
    Math.abs(cashOutVariance) <= VARIANCE_EPSILON &&
    !discrepancies.some(item => item.code === 'CASH_OUT_ENTRY_AMBIGUOUS');

  // ── Wave 4: Physical Bounty Token / Lammer Custody Reconciliation ────────
  const bountyPerToken = money(bountyPortionPerEntry(tournament));
  const isBountyEvent = Boolean(hasBounties(tournament) && bountyPerToken > 0);
  const rebuyCarriesBounty = isBountyEvent && Math.min(bountyPerToken, rebuyAmount) > 0;
  const totalPaidBountyEntries = isBountyEvent
    ? totalEntries + (rebuyCarriesBounty ? totalRebuys : 0)
    : 0;
  const totalBountiesCollected = live.reduce((s, e) => s + Math.max(0, Number(e.bounties_collected) || 0), 0);
  const activeSurvivingBountyHolders = isBountyEvent
    ? live.filter((e) => {
        const st = String(e.status || '').toLowerCase();
        return !['eliminated', 'cashed'].includes(st);
      }).length
    : 0;
  const explicitCageRedeemed = tournament.settings?.bounty_tokens_redeemed_at_cage;
  const redeemedTokensAtCage = explicitCageRedeemed !== undefined && explicitCageRedeemed !== null
    ? Math.max(0, Number(explicitCageRedeemed) || 0)
    : (isBountyEvent ? totalBountiesCollected : 0);
  const unredeemedPlayerHeldTokens = Math.max(
    0,
    Number(tournament.settings?.bounty_tokens_player_held ?? 0) || 0
  );
  const bountyTokenAudit = reconcilePhysicalBountyTokens({
    totalPaidBountyEntries,
    redeemedTokensAtCage,
    activeSurvivingPlayers: activeSurvivingBountyHolders,
    unredeemedPlayerHeldTokens,
    bountyPerToken,
  });

  // ── Wave 4: Multi-Day Prize Pool Escrow Sub-Ledger Across Sibling Flights ─
  let flightRowsForEscrow = [
    {
      id: tournament.id,
      flight_label: tournament.flight_label || tournament.name || 'Flight',
      entries: totalEntries,
      buyin_amount: buyinAmount,
      buyin_fee: buyinFee,
      prize_pool_collected: collectedPool,
      payouts_paid: Number(tournament.current_day) >= 2 ? 0 : actualOut.total,
    },
  ];
  if (tournament.schedule_group_id || tournament.parent_tournament_id || tournament.is_multi_day) {
    try {
      let sibQuery = getSupabase()
        .from('commander_tournaments')
        .select('id, name, flight_label, current_entries, buyin_amount, buyin_fee, current_day, guaranteed_pool, settings, status')
        .eq('venue_id', tournament.venue_id)
        .neq('status', 'cancelled');
      if (tournament.schedule_group_id) {
        sibQuery = sibQuery.eq('schedule_group_id', tournament.schedule_group_id);
      } else {
        const rootId = tournament.parent_tournament_id || tournament.id;
        sibQuery = sibQuery.or(`id.eq.${rootId},parent_tournament_id.eq.${rootId}`);
      }
      const { data: sibTournaments, error: sibErr } = await sibQuery.limit(50);
      if (sibErr) {
        console.warn('[reconciliation] sibling flights lookup warning:', sibErr.message || sibErr);
      } else if (Array.isArray(sibTournaments) && sibTournaments.length > 0) {
        flightRowsForEscrow = sibTournaments.map((f) => {
          if (String(f.id) === String(tournament.id)) {
            return {
              id: tournament.id,
              flight_label: tournament.flight_label || tournament.name || 'Flight',
              entries: totalEntries,
              buyin_amount: buyinAmount,
              buyin_fee: buyinFee,
              prize_pool_collected: collectedPool,
              payouts_paid: Number(tournament.current_day) >= 2 ? 0 : actualOut.total,
            };
          }
          return {
            id: f.id,
            flight_label: f.flight_label || f.name || 'Flight',
            entries: Math.max(0, Number(f.current_entries) || 0),
            buyin_amount: Math.max(0, Number(f.buyin_amount) || 0),
            buyin_fee: Math.max(0, Number(f.buyin_fee) || 0),
            payouts_paid: Math.max(0, Number(f.settings?.day1_payouts_paid) || 0),
          };
        });
      }
    } catch (sibCatchErr) {
      console.warn('[reconciliation] sibling flights escrow lookup skipped:', sibCatchErr?.message || sibCatchErr);
    }
  }
  const multiDayEscrow = computeMultiDayEscrowLedger({
    flights: flightRowsForEscrow,
    day2PayoutsPaid: Number(tournament.current_day) >= 2 ? actualOut.total : 0,
    seriesGuarantee: Number(tournament.guaranteed_pool) || 0,
  });

  // ── Wave 4: Inter-Venue Satellite Voucher Settlements ────────────────────
  const interVenueVoucherSettlements = Array.isArray(tournament.settings?.redeemed_cross_venue_vouchers)
    ? tournament.settings.redeemed_cross_venue_vouchers
    : [];

  // ── Wave 5: Cage Shift Handoff, Physical Chip Inventory, Overlay Forecast & Owner P&L ──
  const tSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
  const shiftCfg = (tSettings.wave5_cage_shift && typeof tSettings.wave5_cage_shift === 'object')
    ? tSettings.wave5_cage_shift
    : {};
  const wave5CageShiftHandoff = reconcileCageShiftHandoff({
    openingCash: Number(shiftCfg.opening_cash) || 0,
    buyinsCash: actualIn.total,
    payoutsCash: actualOut.total,
    bountyLammersIssued: Number(shiftCfg.bounty_lammers_issued ?? bountyTokenAudit?.issuedTokens ?? bountyTokenAudit?.issued_tokens ?? 0) || 0,
    bountyLammersRedeemed: Number(shiftCfg.bounty_lammers_redeemed ?? bountyTokenAudit?.redeemedAtCage ?? bountyTokenAudit?.redeemed_tokens ?? 0) || 0,
    promoVouchersValue: Number(shiftCfg.promo_vouchers_value) || 0,
    physicalCountedCash: shiftCfg.physical_counted_cash != null
      ? Number(shiftCfg.physical_counted_cash)
      : money((Number(shiftCfg.opening_cash) || 0) + actualIn.total - actualOut.total),
    outgoingCashier: String(shiftCfg.outgoing_cashier || ''),
    incomingCashier: String(shiftCfg.incoming_cashier || ''),
    varianceThreshold: Number(shiftCfg.variance_threshold ?? 5) || 5,
  });

  const chipCfg = (tSettings.wave5_chip_inventory && typeof tSettings.wave5_chip_inventory === 'object')
    ? tSettings.wave5_chip_inventory
    : {};
  const wave5ChipInventory = auditPhysicalChipInventory({
    projectedEntries: Number(chipCfg.projected_entries) || Math.max(totalEntries, Number(tournament.max_entries) || totalEntries || 100),
    projectedReentries: Number(chipCfg.projected_reentries) || (totalReentries + totalRebuys),
    projectedAddons: Number(chipCfg.projected_addons) || totalAddons,
    startingStackBreakdown: (chipCfg.starting_stack_breakdown && typeof chipCfg.starting_stack_breakdown === 'object')
      ? chipCfg.starting_stack_breakdown
      : undefined,
    addonBreakdown: (chipCfg.addon_breakdown && typeof chipCfg.addon_breakdown === 'object')
      ? chipCfg.addon_breakdown
      : {},
    vaultInventory: (chipCfg.vault_inventory && typeof chipCfg.vault_inventory === 'object')
      ? chipCfg.vault_inventory
      : {},
    colorUpBufferPct: Number(chipCfg.color_up_buffer_pct ?? 15) || 15,
  });

  const overlayCfg = (tSettings.wave5_overlay_forecast && typeof tSettings.wave5_overlay_forecast === 'object')
    ? tSettings.wave5_overlay_forecast
    : {};
  const wave5OverlayForecast = forecastGuaranteeOverlayAndFeeders({
    guaranteedPool: Number(tournament.guaranteed_pool) || 0,
    buyinPrizeContribution: Math.max(1, buyinAmount - money(bountyPortionPerEntry(tournament))),
    currentEntries: totalEntries,
    flightsCompleted: Number(overlayCfg.flights_completed) || Math.max(1, flightRowsForEscrow.length),
    totalFlights: Number(overlayCfg.total_flights) || Math.max(1, flightRowsForEscrow.length),
    satelliteSeatRatio: Number(overlayCfg.satellite_seat_ratio) || 10,
  });

  const pnlCfg = (tSettings.wave5_owner_pnl && typeof tSettings.wave5_owner_pnl === 'object')
    ? tSettings.wave5_owner_pnl
    : {};
  const startMsPnl = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
  const endMsPnl = tournament.ended_at ? Date.parse(tournament.ended_at) : NaN;
  const durHours = (Number.isFinite(startMsPnl) && Number.isFinite(endMsPnl) && endMsPnl > startMsPnl)
    ? (endMsPnl - startMsPnl) / 3600000
    : 4;
  const estTableHours = Number(pnlCfg.total_table_hours)
    || Math.max(1, Math.round(durHours * Math.max(1, Math.ceil(totalEntries / 9)) * 0.55 * 10) / 10);
  const wave5OwnerPnl = computeOwnerEventPnlScorecard({
    totalEntries,
    adminFeePerEntry: buyinFee,
    overlayAbsorbed: overlay,
    addedMoney: Number(pnlCfg.added_money ?? tSettings.added_money ?? 0) || 0,
    dealerDownCost: Number(pnlCfg.dealer_down_cost ?? 0) || 0,
    floorCageLaborCost: Number(pnlCfg.floor_cage_labor_cost ?? 0) || 0,
    estimatedCashCrossoverRake: Number(pnlCfg.estimated_cash_crossover_rake ?? 0) || 0,
    totalTableHours: estTableHours,
  });

  // ── Wave 6: Festival Audit Binder, BSF Forfeitures, Integrity Anomalies & Satisfaction Pulse ──
  const wave6BsfForfeitures = Array.isArray(tSettings.wave6_bsf_forfeitures) ? tSettings.wave6_bsf_forfeitures : [];
  const wave6IntegrityAnomalies = detectTournamentIntegrityAnomalies({
    entries: live,
    eliminations: Array.isArray(tSettings.wave6_eliminations) ? tSettings.wave6_eliminations : [],
    manualEdits: Array.isArray(tSettings.wave6_manual_chip_edits) ? tSettings.wave6_manual_chip_edits : [],
    bountyClaims: Array.isArray(tSettings.wave6_bounty_claims) ? tSettings.wave6_bounty_claims : [],
  });
  const wave6SatisfactionPulse = summarizePlayerSatisfactionPulse({
    responses: Array.isArray(tSettings.wave6_satisfaction_pulse) ? tSettings.wave6_satisfaction_pulse : [],
  });
  const wave8State = (tSettings.wave8_state && typeof tSettings.wave8_state === 'object' && !Array.isArray(tSettings.wave8_state))
    ? tSettings.wave8_state
    : {};
  const wave6AuditBinder = buildFestivalAuditBinderManifest({
    festivalName: tSettings.festival_name || tournament.name || 'Tournament Festival',
    venueName: tournament.poker_venues?.name || 'Poker Room',
    events: [
      {
        id: tournament.id,
        name: tournament.name || 'Tournament',
        total_entries: tournamentEntryTotal(counts),
        prize_pool: prizePool,
        tax_forms_count: w2gFlaggedPayouts.length,
        tda_rulings_count: (Array.isArray(tSettings.wave5_floor_dispatch)
          ? tSettings.wave5_floor_dispatch.filter((t) => t?.ruling_code || t?.ruling_summary).length
          : 0)
          + (Array.isArray(tSettings.wave5_penalties) ? tSettings.wave5_penalties.length : 0)
          + (Array.isArray(wave8State.tda_penalties) ? wave8State.tda_penalties.length : 0),
        cage_handoffs_count: tSettings.wave5_cage_shift ? 1 : 0,
        closeout_verified: Boolean(balanced && tournament.status === 'completed'),
      },
    ],
  });

  // ── Wave 8: Hendon Mob Export, IRS Form 5754 Splits, Staff Toke Pool & FX Summary ──
  const wave8Currency = String(wave8State.currency_fx?.source_currency || tSettings.currency || 'USD').toUpperCase();
  const wave8TargetCurrency = String(wave8State.currency_fx?.target_currency || wave8Currency).toUpperCase();
  const wave8HendonMob = buildHendonMobResultsExport(
    {
      name: tournament.name || 'Tournament',
      scheduled_start: tournament.scheduled_start || tournament.created_at,
      buyin_amount: buyinAmount,
      buyin_fee: buyinFee,
      total_entries: tournamentEntryTotal(counts),
      currency: wave8Currency,
      venue_name: tournament.poker_venues?.name || 'Poker Room',
    },
    live.map((e) => ({
      finish_position: Number(e.finish_position) || 0,
      player_name: (e?.metadata?.privacy_opt_out || e?.metadata?.anonymous_results) ? 'Anonymous Player' : nameOf(e),
      city: e?.profiles?.city || '',
      state: e?.profiles?.state || '',
      country: e?.profiles?.country || 'US',
      payout_amount: money(e.payout_amount),
      bounty_payout: money(entryBountyWinnings(e)),
      deal_made: Boolean(e?.metadata?.deal_made || (Array.isArray(tournament.final_payouts) && tournament.final_payouts.length > 0)),
    })),
    { currency: wave8Currency, venue_name: tournament.poker_venues?.name || 'Poker Room' }
  );
  const wave8Form5754Splits = live
    .filter((e) => Number(e.payout_amount) > 0)
    .sort((a, b) => (Number(a.finish_position) || 9999) - (Number(b.finish_position) || 9999))
    .map((e) => {
      const grossPayout = money(e.payout_amount);
      const storedInv = Number(e.total_invested);
      const buyinBasis = Number.isFinite(storedInv) && storedInv > 0
        ? money(storedInv)
        : money(buyinAmount + buyinFee + (Number(e.rebuy_count) || 0) * rebuyAmount + (Number(e.rebuy_fees) || 0) + (e.addon_taken ? addonAmount : 0));
      const recipients = Array.isArray(e?.metadata?.tax_split_recipients) && e.metadata.tax_split_recipients.length > 0
        ? e.metadata.tax_split_recipients
        : [{ name: nameOf(e), pct: 100, tin_provided: e?.metadata?.tin_provided !== false, role: 'player' }];
      return {
        entry_id: e.id,
        player_name: nameOf(e),
        finish_position: Number(e.finish_position) || null,
        ...computeForm5754StakingSplit(grossPayout, buyinBasis, recipients),
      };
    });
  const wave8StaffTokePool = computeTournamentStaffTokePool(
    dealerBonusTokePool,
    Array.isArray(wave8State.staff_toke_logs) ? wave8State.staff_toke_logs : [],
    { dealer_pool_pct: Number(wave8State.dealer_pool_pct ?? 0.75) }
  );
  const wave8FxSummary = formatTournamentCurrencyAndFx(
    prizePool,
    wave8Currency,
    wave8TargetCurrency,
    { fx_rate: Number(wave8State.currency_fx?.fx_rate) || 0 }
  );

  return {
    data: {
      tournament: {
        id: tournament.id,
        venue_id: tournament.venue_id,
        name: tournament.name,
        status: tournament.status,
        tournament_type: tournament.tournament_type || null,
        scheduled_start: tournament.scheduled_start,
        actual_start: tournament.actual_start,
        ended_at: tournament.ended_at
      },
      counts: {
        entries: totalEntries,
        cancelled_entries: cancelled.length,
        rebuys: totalRebuys,
        addons: totalAddons,
        reentries: totalReentries,
        paid_places: paidPlaces,
        dealer_bonus_count: dealerBonusCount
      },
      expected_in: {
        buyins: { count: totalEntries, unit: money(buyinAmount + buyinFee), amount: expectedBuyins, listed: listedBuyins },
        rebuys: { count: totalRebuys, unit: money(rebuyAmount), fees: recordedRebuyFees(live), amount: expectedRebuys },
        addons: { count: totalAddons, unit: money(addonAmount), amount: expectedAddons },
        dealer_bonus: expectedDealerBonus,
        total: expectedInTotal
      },
      derivation: {
        buyin_amount: money(buyinAmount),
        buyin_fee: money(buyinFee),
        rebuy_amount: money(rebuyAmount),
        addon_amount: money(addonAmount),
        bounty_per_entry: money(bountyPortionPerEntry(tournament)),
        prize_pool_collected: collectedPool,
        bounty_pool_collected: bountyPool,
        house_fees: houseFees,
        guaranteed_pool: money(Number(tournament.guaranteed_pool) || 0),
        actual_prizepool: money(Number(tournament.actual_prizepool) || 0),
        effective_prize_pool: prizePool,
        overlay,
        payout_denomination: payoutTable.denomination,
        is_satellite: payoutTable.is_satellite,
        seat_value: payoutTable.seat_value,
        seats_awarded: payoutTable.seats_awarded,
        dealer_bonus_toke_pool: dealerBonusTokePool
      },
      actual_in: actualIn,
      expected_out: {
        payouts: expectedPayouts,
        bounty_winnings: expectedBountyWinnings,
        // The drawer total deliberately EXCLUDES bounty winnings: that cash
        // leaves the dealer's rack at the table, not the cage, so it never
        // produces a cash_out row and must not make the drawer look short.
        total: expectedOutTotal,
        total_including_bounties: expectedOutIncludingBounties,
        bounty_paid_at_table: expectedBountyWinnings > 0
      },
      actual_out: actualOut,
      variance: {
        cash_in: { expected: expectedInTotal, actual: actualIn.total, variance: cashInVariance },
        cash_out: { expected: expectedOutTotal, actual: actualOut.total, variance: cashOutVariance },
        net: { expected: netExpected, actual: netActual, variance: overShort },
        over_short: overShort,
        // Plain words for the sheet, so nobody has to remember the sign.
        over_short_label: Math.abs(overShort) <= VARIANCE_EPSILON
          ? 'Balanced'
          : (overShort > 0 ? 'Over' : 'Short')
      },
      balanced,
      ...(includeStandings && {
        standings,
        eliminations: live.filter(entry => entry.status === 'eliminated' || entry.eliminated_at).length
      }),
      discrepancies,
      unpaid_itm: unpaidItm,
      w2g_candidates: w2gCandidates,
      w2g_flagged_payouts: w2gFlaggedPayouts,
      dealer_bonus_count: dealerBonusCount,
      dealer_bonus_toke_pool: dealerBonusTokePool,
      multi_day_escrow: multiDayEscrow,
      unclaimed_prize_escrow: {
        escrowed_total: unclaimedEscrowSummary.escrowedTotal,
        escrowed_count: unclaimedEscrowSummary.escrowedCount,
        claimed_total: unclaimedEscrowSummary.claimedTotal,
        claimed_count: unclaimedEscrowSummary.claimedCount,
        effective_accounted_out: escrowCloseout.effectiveAccountedOut,
        unescrowed_unpaid: escrowCloseout.unescrowedUnpaid,
      },
      bounty_token_audit: bountyTokenAudit,
      inter_venue_voucher_settlements: interVenueVoucherSettlements,
      wave5_cage_shift_handoff: wave5CageShiftHandoff,
      wave5_chip_inventory: wave5ChipInventory,
      wave5_overlay_forecast: wave5OverlayForecast,
      wave5_owner_pnl: wave5OwnerPnl,
      // What the room typed, so the form reopens with it (the two above are results).
      wave5_saved_inputs: { cage_shift: shiftCfg, owner_pnl: pnlCfg },
      wave6_audit_binder: wave6AuditBinder,
      wave6_bsf_forfeitures: wave6BsfForfeitures,
      wave6_integrity_anomalies: wave6IntegrityAnomalies,
      wave6_satisfaction_pulse: wave6SatisfactionPulse,
      wave8_hendon_mob: wave8HendonMob,
      wave8_form_5754_splits: wave8Form5754Splits,
      wave8_staff_toke_pool: wave8StaffTokePool,
      wave8_fx_summary: wave8FxSummary,
      transactions: transactions.map(t => ({
        id: t.id,
        type: t.type,
        kind: t.kind,
        amount: money(t.amount),
        payment_method: t.payment_method,
        player_name: t.player_name,
        entry_id: t.entry_id,
        linked_by: t.linked_by,
        created_at: t.created_at
      })),
      generated_at: new Date().toISOString()
    }
  };
}

/**
 * Group a set of transactions into a total plus a by-type and by-payment-method
 * breakdown. Shared by the in and out sides so the two are shaped identically.
 */
function summarize(rows) {
  const byType = {};
  const byPaymentMethod = {};
  let total = 0;
  let linkedByNotes = 0;

  for (const t of rows) {
    total += t.amount;
    const type = t.kind || t.type || 'other';
    if (!byType[type]) byType[type] = { count: 0, amount: 0 };
    byType[type].count += 1;
    byType[type].amount = money(byType[type].amount + t.amount);

    const method = t.payment_method || 'unrecorded';
    if (!byPaymentMethod[method]) byPaymentMethod[method] = { count: 0, amount: 0 };
    byPaymentMethod[method].count += 1;
    byPaymentMethod[method].amount = money(byPaymentMethod[method].amount + t.amount);

    if (t.linked_by === 'notes') linkedByNotes += 1;
  }

  return {
    total: money(total),
    count: rows.length,
    by_type: byType,
    by_payment_method: byPaymentMethod,
    linked_by_notes: linkedByNotes
  };
}

/**
 * Every cash row that belongs to this tournament.
 *
 * Two passes:
 *   1. tournament_id = the tournament. Written by registration.
 *   2. the venue's drawer over the event window, claimed when the notes carry
 *      an entry id belonging to this tournament. This is what recovers the
 *      rebuy and add-on rows the RPCs file with a NULL tournament_id.
 *
 * Voided rows (voided_at set, or type 'void') are excluded from both: a voided
 * transaction is money that never moved.
 */
async function loadTransactions(tournament, tournamentId, entryById) {
  const seen = new Map();
  const columns = 'id, type, amount, payment_method, player_name, notes, created_at, voided_at';
  const drawer = options => getSupabase()
    .from('commander_cash_transactions')
    .select(columns, options)
    .is('voided_at', null)
    .neq('type', 'void');

  const shape = (row, linkedBy) => {
    const notes = String(row.notes || '');
    const idMatch = notes.match(ENTRY_ID_IN_NOTES);
    const entryId = idMatch ? idMatch[1] : null;
    let kind = row.type;
    if (/^Tournament Rebuy/i.test(noteBody(notes))) kind = 'rebuy';
    else if (/^Tournament Add-?on/i.test(noteBody(notes))) kind = 'addon';
    else if (noteBody(notes).startsWith(DEALER_BONUS_NOTE)) kind = 'dealer_bonus';
    else if (row.type === 'buy_in') kind = 'buyin';
    else if (row.type === 'add_on') kind = 'addon';
    else if (row.type === 'cash_out') kind = 'payout';
    return {
      id: row.id,
      type: row.type,
      kind,
      amount: money(row.amount),
      payment_method: row.payment_method || null,
      player_name: row.player_name || null,
      notes,
      entry_id: entryId,
      linked_by: linkedBy,
      created_at: row.created_at
    };
  };

  const { data: linked, error: linkedErr } = await readTournamentRows(options => drawer(options)
    .eq('tournament_id', tournamentId));

  if (linkedErr) return { error: linkedErr };
  for (const row of linked) seen.set(String(row.id), shape(row, 'tournament_id'));

  // Pass 2: the notes sweep. Bounded by the venue and by the event window so a
  // busy room's whole ledger is never pulled into a single report.
  if (tournament.venue_id != null && entryById.size > 0) {
    const startRaw = tournament.actual_start || tournament.scheduled_start || tournament.registration_opens;
    const endRaw = tournament.ended_at;
    const start = startRaw ? new Date(startRaw) : null;
    const end = endRaw ? new Date(endRaw) : null;
    const from = start && !Number.isNaN(start.getTime())
      ? new Date(start.getTime() - 12 * 3600 * 1000).toISOString()
      : null;
    const to = end && !Number.isNaN(end.getTime())
      ? new Date(end.getTime() + 12 * 3600 * 1000).toISOString()
      : null;

    const sweep = (pattern) => readTournamentRows(options => {
      let query = drawer(options)
        .eq('venue_id', tournament.venue_id)
        .is('tournament_id', null)
        .ilike('notes', pattern);
      if (from) query = query.gte('created_at', from);
      if (to) query = query.lte('created_at', to);
      return query;
    });

    const [rebuys, addons] = await Promise.all([sweep('Tournament Rebuy:%'), sweep('Tournament Add-on:%')]);
    if (rebuys.error || addons.error) return { error: rebuys.error || addons.error };

    for (const row of [...rebuys.data, ...addons.data]) {
      if (seen.has(String(row.id))) continue;
      const shaped = shape(row, 'notes');
      // Only claim it when the entry id in the notes really is one of ours.
      if (shaped.entry_id && entryById.has(String(shaped.entry_id))) {
        seen.set(String(row.id), shaped);
      }
    }
  }

  return {
    transactions: [...seen.values()].sort((left, right) => String(left.created_at ?? '\uffff')
      .localeCompare(String(right.created_at ?? '\uffff')))
  };
}
