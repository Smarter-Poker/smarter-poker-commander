/**
 * Progressive jackpot money rows (2026-12-11, lane wt-jackpot).
 *
 * Every money movement on a progressive jackpot card (commander_progressive_jackpots,
 * pages/api/promotions/index.js) writes ONE row to the existing
 * commander_jackpot_ledger table, under pool_key `progressive:<jackpot id>`:
 *
 *   seed    a pool created with money in it         amount > 0
 *   drop    Add Drop and the quick +$ buttons       amount > 0
 *   payout  a Bad Beat payout (split in notes)      amount > 0, the total paid
 *   reset   the pool set to its reset amount after
 *           a payout, when that is not what was left  amount signed
 *   adjust  a manual edit of the amount             amount signed (new - old)
 *   close   the pool closed                         amount 0, notes say the balance left
 *   reopen  a closed pool made live again           amount 0
 *
 * amount_cents is in cents; balance_after_cents is the pool after the change.
 * The reserve pools (primary_bbj, backup_bbj, ...) of JackpotPoolLedgerPanel
 * share the table and never use this prefix; their readers filter to their
 * own keys (isProgressivePoolKey).
 *
 * There is no transaction across the jackpot update and this insert without a
 * schema change (no RPC), so the order is: the guarded jackpot update first,
 * then this row. When the row fails the money change stands and the caller
 * returns a warning the page shows; nothing is retried or invented later.
 */
import { insertDedicatedRow, toCents, toVenueIdInt } from './dedicatedLedgerAdapter';

export const PROGRESSIVE_POOL_PREFIX = 'progressive:';
export const PROGRESSIVE_ENTRY_TYPES = Object.freeze(['seed', 'drop', 'payout', 'reset', 'adjust', 'close', 'reopen']);

export function progressivePoolKey(jackpotId) {
  return `${PROGRESSIVE_POOL_PREFIX}${jackpotId}`;
}

export function isProgressivePoolKey(key) {
  return typeof key === 'string' && key.startsWith(PROGRESSIVE_POOL_PREFIX);
}

export function jackpotIdFromPoolKey(key) {
  return isProgressivePoolKey(key) ? key.slice(PROGRESSIVE_POOL_PREFIX.length) : null;
}

/** The text the page shows when the money change saved and its row did not. */
export const LEDGER_WARNINGS = Object.freeze({
  seed: 'Jackpot Saved; Ledger Entry Not Recorded',
  drop: 'Drop Saved; Ledger Entry Not Recorded',
  payout: 'Payout Saved; Ledger Entry Not Recorded',
  reset: 'Payout Saved; Ledger Entry Not Recorded',
  adjust: 'Amount Saved; Ledger Entry Not Recorded',
  close: 'Pool Closed; Ledger Entry Not Recorded',
  reopen: 'Pool Reopened; Ledger Entry Not Recorded',
});

export function staffActor(staff) {
  if (!staff || staff === true) return 'Manager';
  return staff.display_name || staff.name || staff.email || staff.id || 'Manager';
}

/** The cage row a payout wrote, so the report counts that money once. */
export function cageKeyNote(sourceKey) {
  return `Cage Ref ${sourceKey}`;
}

export function cageKeyFromNotes(notes) {
  const m = /Cage Ref (\S+)/.exec(String(notes || ''));
  return m ? m[1] : null;
}

/**
 * Writes one row. Never throws.
 * @returns {Promise<{ recorded: boolean, row: object|null, warning: string|null }>}
 */
export async function recordProgressiveEntry(supabase, {
  jackpot, entryType, amount = 0, balanceAfter, notes = '', staff, at,
}) {
  const warning = LEDGER_WARNINGS[entryType] || 'Saved; Ledger Entry Not Recorded';
  try {
    if (!jackpot?.id || !PROGRESSIVE_ENTRY_TYPES.includes(entryType)) {
      console.error('[progressiveJackpotLedger] refused row:', entryType, jackpot?.id);
      return { recorded: false, row: null, warning };
    }
    const result = await insertDedicatedRow(supabase, 'jackpot_ledger', {
      venue_id: toVenueIdInt(jackpot.venue_id),
      pool_key: progressivePoolKey(jackpot.id),
      entry_type: entryType,
      amount_cents: toCents(amount),
      balance_after_cents: toCents(balanceAfter),
      notes: String(notes || '').trim().slice(0, 500) || null,
      created_by: staffActor(staff),
      created_at: at || new Date().toISOString(),
    });
    if (result.available && result.row) return { recorded: true, row: result.row, warning: null };
    console.error('[progressiveJackpotLedger] row not recorded:', entryType, jackpot.id, result.error?.message || result.error || 'table unavailable');
    return { recorded: false, row: null, warning };
  } catch (err) {
    console.error('[progressiveJackpotLedger] row not recorded:', entryType, jackpot?.id, err?.message || err);
    return { recorded: false, row: null, warning };
  }
}

/** Joins the warnings of several rows written by one request into one line. */
export function combineWarnings(results) {
  const list = [...new Set((results || []).map((r) => r && r.warning).filter(Boolean))];
  return list.length ? list.join(' ') : null;
}
