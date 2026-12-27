/**
 * The receipt of a rebuy, the same from every desk (owner, 2026-12-24): it always
 * prints. The player's copy carries the new table and seat, and the code the
 * dealer scans there. When this desk's printer does not take it, the receipt goes
 * to the room printer, so a player is never sent to a table with nothing in hand.
 */
import { resolveConfiguredReceiptCopies } from './receiptCopyPolicy';

export const REBUY_RECEIPT = 'tournament_rebuy';

const stored = (key) => {
  try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
};

/** Who, where and which event: the part every tournament receipt shares, from any desk. */
export function tournamentReceiptBase({ tournament, venueName, venueLogoUrl, playerName, playerId = '', paidWith = 'cash' }) {
  const staff = stored('commander_staff');
  const venue = stored('commander_venue');
  const name = venueName || staff.venue_name || venue.name || 'Poker Room';
  const event = tournament?.name || 'Tournament';
  return {
    venue_name: name, venueName: name,
    venueLogoUrl: venueLogoUrl || venue.logo_url || staff.venue_logo_url || '',
    venueCity: staff.venue_city || venue.city || '',
    venueState: staff.venue_state || venue.state || '',
    tournament_name: event, tournamentName: event,
    flightName: tournament?.flight_label || tournament?.flight_name || '',
    scheduledStart: tournament?.scheduled_start || null,
    player_name: playerName, playerName,
    player_id: playerId, playerId,
    buyinMethod: String(paidWith || 'cash').toUpperCase(),
    staffName: staff.name || staff.display_name || '',
  };
}

/**
 * What the paper says. `saved` is the server's answer: the rebuy route's, or the
 * register route's when the player came back as a new entry at the full buy-in.
 */
export function rebuyReceiptFields(saved, base, tournament) {
  const entry = saved?.entry || null;
  const seat = saved?.seat_assignment || entry || {};
  const id = String(entry?.id || saved?.entry_id || '').slice(-5).toUpperCase();
  return {
    ...base,
    receipt_kind: REBUY_RECEIPT,
    ...(entry ? {
      startingChips: Number(entry.current_chips ?? tournament?.starting_chips) || 0,
      buyinAmount: Number(tournament?.buyin_amount) || 0,
      buyinFee: Number(tournament?.buyin_fee) || 0,
      dealerAddon: Number(tournament?.dealer_addon || tournament?.staff_bonus) || 0,
      entryNumber: id,
    } : {
      startingChips: Number(saved?.chips_added) || 0,
      buyinAmount: Math.round(((Number(saved?.cost) || 0) - (Number(saved?.rebuy_fee) || 0)) * 100) / 100,
      buyinFee: Number(saved?.rebuy_fee) || 0,
      dealerAddon: 0,
      entryNumber: `${id}-R${Number(saved?.rebuy_number) || 1}`,
    }),
    buyinMethod: String(saved?.payment_method || base.buyinMethod || 'cash').toUpperCase(),
    tableNumber: seat.table_number ?? '',
    seatNumber: seat.seat_number ?? '',
    isAlternate: Boolean(saved?.is_alternate),
    alternateNumber: entry?.queue_position ?? saved?.alternate_number ?? '',
    seatTicket: saved?.seat_ticket || '',
    timestamp: new Date().toISOString(),
  };
}

/** The new seat in words, for the desk that pressed Rebuy. */
export function rebuySeatText(saved) {
  const seat = saved?.seat_assignment;
  if (seat?.table_number && seat?.seat_number) return `Table ${seat.table_number}, Seat ${seat.seat_number}`;
  return saved?.is_alternate ? 'No Seat Is Open. Added To The Alternates List' : 'Seat Will Be Drawn By The Tournament Director';
}

/** Where the paper is, in words. */
export const REBUY_PRINT_TEXT = {
  here: 'Receipt Printed',
  room: 'This Printer Did Not Take The Receipt. It Was Sent To The Room Printer',
  waiting: 'No Printer Took The Receipt. It Is Waiting For The Room Printer, Which Is Not On',
  none: 'The Receipt Did Not Print. Check The Printer And Press Print Rebuy Receipt',
};

/**
 * Print every configured copy here, or at the room printer when this desk cannot.
 * A second copy of one already printed says so: `isReprint` stamps it and counts it.
 * @returns {{ where: 'here'|'room'|'waiting'|'none', receipts: object[] }}
 */
export async function printRebuyReceipt(fields, { role = 'cage', tournamentId = null, fetchImpl, dedupeKey = '', isReprint = false } = {}) {
  const receipts = resolveConfiguredReceiptCopies('tournament').map((copyLabel) => ({ ...fields, copyLabel, ...(isReprint ? { isReprint: true } : {}) }));
  const title = `Rebuy - ${fields.playerName || 'Player'}`;
  try {
    const { autoPrintReceipt, buildBuyinReceiptsHtml, buildBuyinThermalPayload } = await import('./receiptTemplates');
    const res = await autoPrintReceipt({
      html: buildBuyinReceiptsHtml(receipts, { title, disableDualCopy: true }),
      thermalReceipts: receipts.map((receipt) => buildBuyinThermalPayload(receipt, receipt.copyLabel)),
      title, role, receiptKind: 'buyin', disableDualCopy: true, playerName: fields.playerName, dedupeKey, isReprint,
    });
    if (res?.printed) return { where: 'here', receipts };
  } catch (err) {
    console.warn('[rebuyReceipt] this desk could not print:', err?.message || err);
  }
  try {
    const res = await fetchImpl('/api/commander/print-jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job_type: 'rebuy', tournament_id: tournamentId, receipts, title, source: 'rebuy_desk' }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) return { where: json.data?.room_printer_online === false ? 'waiting' : 'room', receipts };
  } catch (err) {
    console.warn('[rebuyReceipt] the room printer was not reached:', err?.message || err);
  }
  return { where: 'none', receipts };
}
