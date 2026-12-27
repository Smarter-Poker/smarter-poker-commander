/**
 * Floor-vs-Cage Exception Radar input normalizer.
 *
 * The radar engine (evaluateFloorCageExceptions) flags an ITM bust as unpaid unless
 * the row carries `payout_paid`. commander_tournament_entries has no such column;
 * the cage records a payout with payout_status = 'paid' and paid_at / paid_by.
 * Every caller runs rows through this first so a paid winner is never flagged.
 */
export function isEntryPayoutPaid(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const status = String(entry.payout_status || '').toLowerCase();
  if (status === 'voided' || entry.payout_voided) return false;
  return entry.payout_paid === true || ['paid', 'settled', 'complete', 'completed'].includes(status) || Boolean(entry.paid_at) || Boolean(entry.paid_by);
}

export function toFloorCageRadarEntries(entries) {
  return (Array.isArray(entries) ? entries : [])
    .filter(Boolean)
    .map((e) => ({
      ...e,
      id: e.id ?? e.entry_id,
      created_at: e.created_at ?? e.registered_at,
      // The shared exception evaluator only considers eliminated rows. A winner
      // can still have a prize to collect. A revoked slip needs review, never Pay.
      status: e.status === 'winner' ? 'eliminated' : e.status,
      payout_amount: e.seat_award || e.payout_voided || e.payout_status === 'voided' ? 0 : e.payout_amount,
      payout_paid: isEntryPayoutPaid(e),
    }));
}
