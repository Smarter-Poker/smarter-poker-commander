/**
 * Receipts for Add Member bundle checkout (2026-12-13).
 *
 * One combined payment receipt (the Cashier's own thermal receipt, itemised),
 * plus the tournament entry ticket that the Cashier's Tournament tab prints
 * for a cage buy-in. The member QR sticker is printed by the enrollment flow.
 */
import { resolveConfiguredReceiptCopies } from './receiptCopyPolicy';

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function minutesLabel(minutes) {
  const m = Math.max(0, Number(minutes) || 0);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/**
 * The combined receipt for a bundle: amount is the total collected for both
 * purchases; line_items show each part as the drawer records it.
 */
export function buildBundleReceiptTx(receiptTx, bundle, { planName = '', expires = '', seatLabel = '' } = {}) {
  if (!bundle || !receiptTx) return receiptTx;
  const membershipAmount = money(bundle.membership_amount ?? receiptTx.amount);
  const addonAmount = money(bundle.amount);
  const items = [{
    label: `Membership${planName ? ` - ${planName}` : ''}`,
    amount: membershipAmount,
    detail: expires ? `Expires ${expires}` : '',
  }];
  if (bundle.kind === 'seat_time') {
    items.push({
      label: `Seat Time${seatLabel ? ` - ${seatLabel}` : ''}`,
      amount: addonAmount,
      detail: Number.isFinite(Number(bundle.balance_minutes)) && bundle.balance_minutes !== null
        ? `Card Balance ${minutesLabel(bundle.balance_minutes)}`
        : `${minutesLabel(bundle.minutes)} Added`,
    });
  } else if (bundle.kind === 'tournament') {
    const seat = bundle.seat_assignment;
    items.push({
      label: `Tournament Entry${bundle.tournament?.name ? ` - ${bundle.tournament.name}` : ''}`,
      amount: addonAmount,
      detail: seat?.table_number && seat?.seat_number ? `Table ${seat.table_number}, Seat ${seat.seat_number}` : (bundle.is_alternate ? 'Alternates List' : 'Registered'),
    });
  }
  return {
    ...receiptTx,
    effective_type: 'member_bundle',
    amount: money(membershipAmount + addonAmount),
    line_items: items,
    receipt_transaction_ids: [receiptTx.id, bundle.transaction?.id].filter(Boolean),
  };
}

/** Entry ticket data in the shape the Cashier's Tournament tab prints. */
export function buildBundleEntryTicket(bundle, { playerName, memberNumber, venueName, venueLogoUrl, staffName, paymentMethod } = {}) {
  if (bundle?.kind !== 'tournament' || !bundle.entry) return null;
  const t = bundle.tournament || {};
  const seat = bundle.seat_assignment || {};
  const entry = bundle.entry;
  return {
    venue_name: venueName, venueName, venueLogoUrl: venueLogoUrl || '',
    tournament_name: t.name || 'Tournament', tournamentName: t.name || 'Tournament',
    flightName: t.flight_label || '',
    scheduledStart: t.scheduled_start || null,
    startingChips: Number(t.starting_chips) || 0,
    player_name: playerName, playerName,
    player_id: memberNumber || '', playerId: memberNumber || '',
    table_number: seat.table_number || '', tableNumber: seat.table_number || '',
    seat_number: seat.seat_number || '', seatNumber: seat.seat_number || '',
    buyin_amount: Number(t.buyin_amount) || 0, buyinAmount: Number(t.buyin_amount) || 0,
    buyin_fee: Number(t.buyin_fee) || 0, buyinFee: Number(t.buyin_fee) || 0,
    dealerAddon: 0,
    isAlternate: Boolean(bundle.is_alternate),
    seatTicket: bundle.seat_ticket || '',
    entryId: entry.id || '',
    entryNumber: entry.entry_number || (entry.id ? String(entry.id).slice(-5).toUpperCase() : ''),
    buyinMethod: String(paymentMethod || 'CASH').toUpperCase(),
    staffName: staffName || '',
    timestamp: new Date().toISOString(),
  };
}

/** Prints the entry ticket exactly as a cage buy-in does. Best effort. */
export async function printBundleEntryTicket(ticket) {
  if (!ticket) return { printed: false, method: 'none' };
  try {
    const { autoPrintReceipt, buildBuyinReceiptsHtml, buildBuyinThermalPayload } = await import('./receiptTemplates');
    const copies = resolveConfiguredReceiptCopies('tournament', ['CUSTOMER COPY']);
    const receipts = copies.map((copyLabel) => ({ ...ticket, copyLabel }));
    const html = buildBuyinReceiptsHtml(receipts, { title: 'Tournament Entry', disableDualCopy: true });
    if (!html) return { printed: false, method: 'none' };
    return await autoPrintReceipt({
      html,
      thermalReceipts: receipts.map((r) => buildBuyinThermalPayload(r, r.copyLabel)),
      title: `Tournament Entry - ${ticket.playerName}`,
      role: 'cage',
      receiptKind: 'buyin',
      disableDualCopy: true,
      playerName: ticket.playerName,
      dedupeKey: ticket.entryId ? `cage-buyin:${ticket.entryId}` : '',
    });
  } catch {
    return { printed: false, method: 'none' };
  }
}
