import { formatCurrency } from './cashierUtils';

export const DUAL_SIGNOFF_THRESHOLD = 1000;

export function buildFillReceiptConfig(ticket, venueName, typeLabel, statusLabel) {
  const lines = [
    { label: 'Ticket', value: ticket.ticket_number || String(ticket.id || '').slice(0, 8) },
    { label: 'Type', value: typeLabel },
    { label: 'Table', value: `Table ${ticket.table_number}` },
  ];
  if (ticket.seat_number) {
    lines.push({ label: 'Seat', value: `Seat ${ticket.seat_number}` });
  }
  if (ticket.player_name) {
    lines.push({ label: 'Player', value: ticket.player_name });
  }
  if (ticket.runner_name) {
    lines.push({ label: 'Runner', value: ticket.runner_name });
  }
  lines.push({ label: 'Status', value: statusLabel });
  lines.push({ label: 'Requested By', value: ticket.requested_by || 'Staff' });
  if (ticket.co_sign_verified) {
    lines.push({ label: 'Dual Co-Sign', value: ticket.co_sign_actor || 'Manager Verified' });
  } else if (Number(ticket.amount) >= DUAL_SIGNOFF_THRESHOLD) {
    lines.push({ label: 'Dual Co-Sign', value: 'Manager PIN Required' });
  }
  if (ticket.note) {
    lines.push({ label: 'Notes', value: ticket.note });
  }
  lines.push({
    label: 'Time',
    value: ticket.updated_at ? new Date(ticket.updated_at).toLocaleString() : new Date().toLocaleString(),
  });

  return {
    venueName: venueName || 'Club Commander',
    title: `${typeLabel.toUpperCase()} SLIP`,
    lines,
    total: formatCurrency(ticket.amount || 0),
    footer: [
      'Cage Sig: ________________________',
      'Floor / Dealer Sig: ______________',
      'Retain For Cage Reconciliation',
    ],
  };
}

