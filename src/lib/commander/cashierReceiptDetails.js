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
