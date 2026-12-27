import { payoutCode } from './payoutScan';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function investmentLine(value) {
  return {
    label: 'Total Invested In Event',
    value: value != null && Number.isFinite(Number(value))
      ? currency.format(Number(value))
      : 'Complete Record Unavailable',
  };
}

export function buildTournamentPayoutDueReceipt({
  tournamentId, entryId, venueName, venueLogoUrl, tournamentName, playerName, position, amount, recordedAt, reference, totalInvested,
}) {
  return {
    receipt_kind: 'cashier_receipt',
    venue_name: venueName,
    venue_logo_url: venueLogoUrl,
    title: 'TOURNAMENT PAYOUT DUE',
    payout_lookup: payoutCode(tournamentId, entryId),
    copyLabel: 'PLAYER COPY',
    lines: [
      { label: 'Tournament', value: tournamentName || 'Tournament' },
      { label: 'Player', value: playerName },
      { label: 'Finish', value: `#${position}` },
      { label: 'Payout Due', value: currency.format(amount) },
      investmentLine(totalInvested),
      { label: 'Recorded', value: new Date(recordedAt).toISOString() },
      { label: 'Reference', value: reference },
    ],
    footer: ['PAYOUT DUE AT CAGE', 'Cage Must Verify The Current Payout Record Before Payment.'],
  };
}

export function buildTournamentPaidReceipt({
  tournamentId, entryId, venueName, venueLogoUrl, payment, fallbackTournamentName, fallbackPlayerName,
  fallbackPosition, reprint, receiptNote,
}) {
  const staffName = payment.staff_name;
  return {
    venue_name: venueName,
    venue_logo_url: venueLogoUrl,
    tournament_name: payment.tournament_name || fallbackTournamentName || 'Tournament',
    action_type: 'Tournament Payout',
    payout_lookup: payoutCode(tournamentId, entryId || payment.entry_id),
    player_name: payment.player_name || fallbackPlayerName || 'Player',
    amount: payment.amount,
    timestamp: payment.paid_at,
    isReprint: reprint,
    lines: [
      ...(payment.position || fallbackPosition ? [{ label: 'Finish', value: `#${payment.position || fallbackPosition}` }] : []),
      investmentLine(payment.total_invested),
      ...(payment.payment_method ? [{ label: 'Method', value: String(payment.payment_method).toUpperCase() }] : []),
      ...(payment.transaction_id ? [{ label: 'Receipt #', value: payment.transaction_id }] : []),
      ...(receiptNote ? [{ label: 'Note', value: receiptNote }] : []),
      ...(staffName ? [{ label: 'Paid By', value: staffName }] : []),
    ],
  };
}
