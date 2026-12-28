// @ts-check
/**
 * Comps spent at the cashier, on the comp ledger (2026-12-23).
 *
 * A comp buy-in used to write commander_members.comp_balance directly. The
 * money left the balance with no line in commander_member_comp_log, so the
 * member's comp history, the liability report and the day's redemptions never
 * saw it. It is now a redemption like any other: commander_txn_award_comp moves
 * the balance and writes the line in one transaction, under the cash row's own
 * id, and a void is that line's paired entry.
 */
import { noteBody } from '../cashMemberTag';
import { recordFinancialRollbackFailure } from '../rollbackAudit';

const COMP_DEDUCTED_PARSE_RE = /\[COMP_DEDUCTED:([0-9]+(?:\.[0-9]{1,2})?)\]/i;
const MEMBER_TAG_PARSE_RE = /\[MEMBER:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;
// The Comps page's own name for chips given on comps.
const COMP_CATEGORY = 'free_chips';

/**
 * @param {unknown} value
 * @returns {number}
 */
const cents = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
};

/**
 * @param {number} status
 * @param {string} code
 * @param {string} error
 * @returns {{ ok: false, status: number, body: { success: false, code: string, error: string } }}
 */
const refusal = (status, code, error) => ({ ok: /** @type {const} */ (false), status, body: { success: /** @type {const} */ (false), code, error } });

/**
 * One keyed ledger call. The key makes asking a second time after a lost answer safe.
 * @param {any} supabase
 * @param {Record<string, any>} args
 * @returns {Promise<{ data?: any, error?: any }>}
 */
async function compLedger(supabase, args) {
  /** @type {any} */
  let result = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      result = await supabase.rpc('commander_txn_award_comp', args);
    } catch (thrown) {
      result = { data: null, error: thrown };
    }
    // An error the database named is an answer. One with no code is a lost answer.
    if (!result?.error || result.error.code) break;
  }
  if (result?.error) return { error: result.error };
  return result?.data?.transaction ? { data: result.data } : { error: { message: 'No Comp Ledger Answer' } };
}

/**
 * Takes `amount` off the member's comps for the cash row `txId`, before that row
 * is written. The key is the row's id, so a later try (a new row) pays again.
 *
 * @param {any} supabase
 * @param {{ venueId: number | string, memberId: string | null | undefined, amount: number | string, txId: string, actor?: Record<string, any> | null }} params
 */
export async function redeemMemberComp(supabase, { venueId, memberId, amount, txId, actor }) {
  const value = cents(amount);
  if (!memberId) return refusal(400, 'COMP_REQUIRES_MEMBER', 'Select A Member Card Before Redeeming Comps');
  const { data, error } = await compLedger(supabase, {
    p_member_id: memberId,
    p_venue_id: Number(venueId),
    p_log_amount: -value,
    p_comp_delta: -value,
    p_time_delta: 0,
    p_earned_delta: 0,
    p_redeemed_delta: value,
    p_type: 'redeem',
    p_reason: 'Cashier Buy-In Paid With Comps',
    p_authorized_by: actor?.display_name || 'Staff',
    p_authorized_pin: false,
    p_processed_by: actor?.id || null,
    p_comp_category: COMP_CATEGORY,
    p_notes: `Cashier Transaction ${txId}`,
    p_idempotency_key: `cashier_comp:${txId}`,
  });
  if (error?.code === 'P0001') return refusal(409, 'INSUFFICIENT_COMP_BALANCE', 'Insufficient Comp Balance For This Transaction');
  if (error?.code === 'P0002') return refusal(404, 'MEMBER_NOT_FOUND', 'Member Not Found For This Room');
  if (error) {
    console.error('[cashier/comp] redemption error:', error.message || error);
    return refusal(503, 'COMP_LEDGER_UNAVAILABLE', 'Could Not Redeem The Comps, Try Again');
  }
  return {
    ok: /** @type {const} */ (true), deductedAmount: value, logId: data.transaction.id, memberId, txId,
    newBalance: cents(data.member?.comp_balance),
  };
}

/**
 * The paired entry of one redemption. However often it runs, it lands once.
 * @param {any} supabase
 * @param {{ venueId: number | string, memberId: string, amount: number, logId: string, actor?: Record<string, any> | null, reason: string }} params
 * @returns {Promise<{ ok: true, memberId: string, restoredAmount: number, newBalance: number } | { ok: false, error: any }>}
 */
async function returnRedemption(supabase, { venueId, memberId, amount, logId, actor, reason }) {
  const { data, error } = await compLedger(supabase, {
    p_member_id: memberId,
    p_venue_id: Number(venueId),
    p_log_amount: amount,
    p_comp_delta: amount,
    p_time_delta: 0,
    p_earned_delta: 0,
    p_redeemed_delta: -amount,
    p_type: 'void',
    p_reason: 'VOIDED: Cashier Buy-In Paid With Comps',
    p_authorized_by: actor?.display_name || 'Staff',
    p_authorized_pin: false,
    p_processed_by: actor?.id || null,
    p_comp_category: COMP_CATEGORY,
    p_notes: `VOID-REF:${logId} | ${reason}`,
    p_idempotency_key: `void:${logId}`,
  });
  return error
    ? { ok: /** @type {const} */ (false), error }
    : { ok: /** @type {const} */ (true), memberId, restoredAmount: amount, newBalance: cents(data.member?.comp_balance) };
}

/**
 * The cash row was not written after all: its redemption goes back.
 * @param {any} supabase
 * @param {{ venueId: number | string, redemption?: Record<string, any> | null, actor?: Record<string, any> | null }} params
 */
export async function undoCompRedemption(supabase, { venueId, redemption, actor }) {
  if (!redemption?.logId) return;
  const result = await returnRedemption(supabase, {
    venueId, memberId: redemption.memberId, amount: redemption.deductedAmount, logId: redemption.logId, actor,
    reason: 'Cashier Transaction Was Not Recorded',
  });
  if (result.ok === true) return;
  await recordFinancialRollbackFailure(supabase, {
    route: 'cashier', action: 'cashier_comp_rollback_failed', venueId, staffId: actor?.id || null,
    actorName: actor?.display_name || null, memberId: redemption.memberId, amount: redemption.deductedAmount,
    idempotencyKey: `void:${redemption.logId}`, error: result.error,
  });
}

/**
 * Gives back what a comp-paid cash row took: null when it took none, else
 * `{ ok, memberId, newBalance }`. Runs BEFORE the row is marked void, so a
 * return that fails stops the void instead of being reported as a success, and
 * a second try repeats it without crediting twice.
 *
 * @param {any} supabase
 * @param {Record<string, any> | null | undefined} row
 * @param {{ actor?: Record<string, any> | null, reason: string }} params
 * @returns {Promise<{ ok: true, memberId: string, restoredAmount: number, newBalance: number } | { ok: false, error: any } | null>}
 */
async function restoreCompForVoid(supabase, row, { actor, reason }) {
  if (!row || (row.type !== 'buy_in' && row.type !== 'add_on')) return null;
  const notes = String(row.notes || '');
  const compMatch = notes.match(COMP_DEDUCTED_PARSE_RE);
  const memberMatch = notes.match(MEMBER_TAG_PARSE_RE);
  if (!compMatch || !memberMatch) return null;
  const tagged = cents(compMatch[1]);
  const amount = cents(row.amount) > 0 ? Math.min(tagged, cents(row.amount)) : tagged;
  if (!(amount > 0)) return null;

  const { data: redeemed, error: lookupErr } = await supabase
    .from('commander_member_comp_log')
    .select('id, member_id, amount')
    .eq('idempotency_key', `cashier_comp:${row.id}`)
    .maybeSingle();
  if (lookupErr) return { ok: /** @type {const} */ (false), error: lookupErr };
  if (redeemed) {
    return returnRedemption(supabase, {
      venueId: row.venue_id, memberId: redeemed.member_id, amount: Math.abs(cents(redeemed.amount)), logId: redeemed.id, actor, reason,
    });
  }
  // A sale from before 2026-12-23 took the balance with no ledger line. The
  // return moves the balance under its own key and writes a line of $0, so the
  // ledger does not show a credit for a redemption it never held.
  const memberId = memberMatch[1].toLowerCase();
  const { data, error } = await compLedger(supabase, {
    p_member_id: memberId,
    p_venue_id: Number(row.venue_id),
    p_log_amount: 0,
    p_comp_delta: amount,
    p_time_delta: 0,
    p_earned_delta: 0,
    p_redeemed_delta: 0,
    p_type: 'void',
    p_reason: `Returned $${amount.toFixed(2)} From A Cashier Buy-In Posted Before The Comp Ledger`,
    p_authorized_by: actor?.display_name || 'Staff',
    p_authorized_pin: false,
    p_processed_by: actor?.id || null,
    p_comp_category: COMP_CATEGORY,
    p_notes: `Cashier Transaction ${row.id} | ${reason}`,
    p_idempotency_key: `void:cashier_comp:${row.id}`,
  });
  return error
    ? { ok: /** @type {const} */ (false), error }
    : { ok: /** @type {const} */ (true), memberId, restoredAmount: amount, newBalance: cents(data.member?.comp_balance) };
}

/**
 * Voids any other cage row. The comps go back first, under their own key: if
 * they cannot, nothing is voided and the cashier is told so.
 *
 * @param {any} supabase
 * @param {{ row: Record<string, any>, actor: Record<string, any>, reason: string }} params
 */
export async function voidLedgerRow(supabase, { row, actor, reason }) {
  const comp = await restoreCompForVoid(supabase, row, { actor, reason });
  if (comp && comp.ok === false) {
    console.error('[cashier] comp return failed, void stopped:', comp.error?.message || comp.error);
    return refusal(503, 'COMP_RESTORE_FAILED', 'The Comps Could Not Be Returned. The Transaction Was Not Voided, Try Again');
  }
  // Conditional `.is('voided_at', null)` closes concurrent double-void races
  const { data, error } = await supabase
    .from('commander_cash_transactions')
    .update({ voided_at: new Date().toISOString(), voided_by: actor.id, void_reason: reason })
    .eq('id', row.id)
    .eq('venue_id', row.venue_id)
    .is('voided_at', null)
    .select()
    .maybeSingle();
  if (error) throw error;
  if (!data) return refusal(409, 'ALREADY_VOIDED', 'Transaction Already Voided');
  return {
    ok: /** @type {const} */ (true),
    transaction: data,
    extras: comp && comp.ok === true
      ? { comp_restored_member_id: comp.memberId, comp_restored_balance: comp.newBalance }
      : {},
  };
}

/**
 * The cash row of a tournament rebuy or add-on.
 * @param {Record<string, any> | null | undefined} row
 * @returns {boolean}
 */
export const isTournamentCharge = (row) => row?.type === 'buy_in' && Boolean(row.tournament_id)
  && /^Tournament (Rebuy|Add-?on):/i.test(noteBody(row.notes));

/**
 * Voids a rebuy or an add-on: the money, and the seat, the chips and the finishing
 * place that came with it, in one transaction or not at all (2026-12-24).
 *
 * @param {any} supabase
 * @param {{ row: Record<string, any>, actor: Record<string, any>, reason: string }} params
 */
export async function voidTournamentCharge(supabase, { row, actor, reason }) {
  const { data, error } = await supabase.rpc('commander_void_tournament_charge', { p_venue: row.venue_id, p_tx: row.id, p_actor: actor.id, p_reason: reason });
  if (error?.code === 'P0409') return refusal(409, 'ALREADY_VOIDED', 'Transaction Already Voided');
  if (error?.code === 'P0001') return refusal(409, 'CHARGE_NOT_VOIDED', error.message);
  if (error || !data?.transaction) {
    console.error('[cashier] tournament charge void failed:', error?.message || error || 'no answer');
    return refusal(503, 'VOID_UNCONFIRMED', 'The Void Could Not Be Confirmed. Check The Original Transaction, Then Try Again');
  }
  return {
    ok: true,
    transaction: data.transaction,
    extras: { tournament_charge: {
      kind: data.kind, undone: data.undone === true, tournament_id: row.tournament_id, player_name: data.entry?.player_name || row.player_name || 'Player',
      status: data.entry?.status || null, table_number: data.entry?.table_number ?? null, seat_number: data.entry?.seat_number ?? null,
    } },
  };
}

/**
 * A Time Billing payment row (payment.js claims its key as tb_pay:...).
 * @param {Record<string, any> | null | undefined} row
 * @returns {boolean}
 */
export const isSessionPayment = (row) => row?.type === 'time_purchase' && Boolean(row.session_id)
  && String(row.idempotency_key || '').startsWith('tb_pay:');

/**
 * Voids a Time Billing payment: the row, the amount on the session, and the
 * comps or prepaid minutes it took, all in one transaction or not at all.
 *
 * @param {any} supabase
 * @param {{ row: Record<string, any>, actor: Record<string, any>, reason: string }} params
 */
export async function voidSessionPayment(supabase, { row, actor, reason }) {
  const { data, error } = await supabase.rpc('commander_void_session_payment', {
    p_venue: row.venue_id, p_tx: row.id, p_actor: actor.id, p_actor_name: actor.display_name || 'Staff', p_reason: reason,
  });
  if (error?.code === 'P0409') return refusal(409, 'ALREADY_VOIDED', 'Transaction Already Voided');
  if (error?.code === '22023') return refusal(409, 'PAYMENT_NOT_VOIDED', error.message);
  if (error || !data?.transaction) {
    console.error('[cashier] time billing payment void failed:', error?.message || error || 'no answer');
    return refusal(503, 'VOID_UNCONFIRMED', 'The Void Could Not Be Confirmed. Check The Original Transaction, Then Try Again');
  }
  return {
    ok: true,
    transaction: data.transaction,
    extras: {
      session_amount_paid: Number(data.amount_paid) || 0,
      ...(Number(data.comp_restored) > 0 ? { comp_restored_member_id: data.member_id, comp_restored_balance: Number(data.comp_balance) || 0 } : {}),
      ...(Number(data.minutes_returned) > 0 ? {
        time_returned_member_id: data.member_id, time_returned_minutes: data.minutes_returned, time_returned_balance: Number(data.time_balance_minutes) || 0,
      } : {}),
    },
  };
}
