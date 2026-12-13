// Enrollment records tender/change in a best-effort audit event associated with
// the original ledger transaction. Stay within the authorized venue and return
// only these two fields. Cash-game sales do not persist either amount.
export async function readCashierTenderDetails(db, venueId, transactions) {
  const memberships = new Map(transactions
    .filter((tx) => tx?.type === 'membership' && tx.id)
    .map((tx) => [tx.id, tx]));
  const ids = [...memberships.keys()];
  const details = new Map();
  const ambiguous = new Set();
  const batchSize = 100;

  for (let offset = 0; offset < ids.length; offset += batchSize) {
    try {
      const { data, error } = await db.from('commander_audit_logs')
        .select('target_id, metadata')
        .eq('venue_id', venueId)
        .eq('action', 'cashier_membership')
        .eq('target_type', 'commander_cash_transactions')
        .contains('metadata', { enrollment: true })
        .in('target_id', ids.slice(offset, offset + batchSize));
      if (error) throw error;
      for (const row of data || []) {
        const tx = memberships.get(row.target_id);
        const meta = row.metadata;
        if (!tx || meta?.enrollment !== true ||
            typeof meta.amount !== 'number' || meta.amount !== Number(tx.amount) ||
            meta.method !== tx.payment_method ||
            typeof meta.amountCollected !== 'number' || !Number.isFinite(meta.amountCollected) || meta.amountCollected < meta.amount ||
            typeof meta.changeDue !== 'number' || !Number.isFinite(meta.changeDue) || meta.changeDue < 0) continue;
        const recorded = details.get(tx.id);
        if (recorded && (recorded.amount_collected !== meta.amountCollected || recorded.change_due !== meta.changeDue)) {
          ambiguous.add(tx.id);
        }
        details.set(tx.id, { amount_collected: meta.amountCollected, change_due: meta.changeDue });
      }
    } catch (error) {
      console.warn('[cashier receipt] enrollment tender lookup failed:', error?.message || error);
    }
  }
  for (const id of ambiguous) details.delete(id);
  return details;
}
