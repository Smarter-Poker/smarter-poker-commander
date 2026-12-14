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
  if (status === 'voided') return false;
  return entry.payout_paid === true || status === 'paid' || Boolean(entry.paid_at) || Boolean(entry.paid_by);
}

export function toFloorCageRadarEntries(entries) {
  return (Array.isArray(entries) ? entries : [])
    .filter(Boolean)
    .map((e) => ({ ...e, payout_paid: isEntryPayoutPaid(e) }));
}
