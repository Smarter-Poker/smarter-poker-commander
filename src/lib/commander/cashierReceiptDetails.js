// @ts-check
// Render the ledger's exact transaction ID on every copy and in reconciliation.
export function cashierReceiptReference(tx) {
  return typeof tx?.id === 'string' ? tx.id : '';
}

function recordedAmount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function cashierTenderFields(tx) {
  const tender = recordedAmount(tx?.amount_collected);
  const change = recordedAmount(tx?.change_due);
  return [
    ...(tender === null ? [] : [{ label: 'Amount Tendered', amount: tender }]),
    ...(change === null ? [] : [{ label: 'Change Due', amount: change }]),
  ];
}

/**
 * The two payments of a split sale, each with its own method, amount and
 * receipt number, or [] for a sale paid one way (2026-12-23: the receipt
 * printed the whole total under the first payment's method).
 */
export function splitTenderLegs(tx) {
  const legs = Array.isArray(tx?.split_transactions) ? tx.split_transactions : [];
  if (legs.length !== 2) return [];
  return legs.map((leg) => ({
    method: leg.payment_method || leg.method || 'cash', amount: Number(leg.amount) || 0, id: leg.id || null,
  }));
}
