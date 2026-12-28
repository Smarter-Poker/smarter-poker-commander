// @ts-check
export function buildTimeBillingThermalPayload({
  receipt, venueName, venueLogoUrl, durationText, rate, amount, methodLabel,
}) {
  const isPayment = receipt.type === 'time_payment';
  return {
    venueName,
    venueLogoUrl,
    title: isPayment ? 'TIME BILLING PAYMENT RECEIPT' : 'TIME BILLING SESSION SUMMARY',
    lines: [
      { label: 'Player', value: receipt.player_name || 'Guest' },
      { label: 'Table / Seat', value: `T${receipt.table_number || '-'} S${receipt.seat_number || '-'}` },
      { label: 'Duration', value: durationText },
      { label: 'Rate', value: `$${rate.toFixed(2)}/hr` },
      ...(isPayment ? [{ label: 'Method', value: methodLabel }] : []),
      { label: 'Time', value: new Date(receipt.timestamp || Date.now()).toLocaleString() },
    ],
    total: `$${amount.toFixed(2)}`,
    footer: [
      isPayment ? 'AMOUNT PAID' : 'AMOUNT DUE',
      receipt.transaction_id ? `Transaction #: ${receipt.transaction_id}` : '',
      receipt.employee_name || receipt.staff_name ? `Employee: ${receipt.employee_name || receipt.staff_name}` : '',
      receipt.authorized_by ? `Authorized By: ${receipt.authorized_by}` : '',
      'Club Commander',
    ].filter(Boolean),
  };
}
