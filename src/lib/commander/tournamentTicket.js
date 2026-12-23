/**
 * The one name a tournament player goes by on staff screens, receipts, payouts
 * and tax forms: the ticket correction, else the name they registered with (the
 * name on their card or ID). A Smarter.Poker profile name is only a last resort.
 * Before 2026-12-22 the floor view and every payout screen put the profile name
 * first, so one player was Lucas Rivera on the tablet and receipt and Kayla
 * Griffin on the floor map and the tax form.
 */
export function entryPlayerName(entry, profileName = entry?.profiles?.display_name, fallback = 'Player') {
  return entry?.metadata?.ticket_name || entry?.player_name || profileName || fallback;
}

export function ticketNumber(entryId) {
  return String(entryId || '').slice(0, 8).toUpperCase();
}

export function assignmentLabel(table, seat) {
  return table != null && seat != null ? `Table ${table}, Seat ${seat}` : 'Unassigned';
}

// Old clients omit expected_seat. Their writes still compare against the row
// read by the server, protecting two requests which overlap in flight.
export function seatHasChanged(entry, expected) {
  return expected !== undefined && (!expected ||
    expected.table !== entry.table_number || expected.seat !== entry.seat_number);
}

export function matchEntrySnapshot(write, entry) {
  let query = write.eq('status', entry.status);
  for (const field of ['table_number', 'seat_number', 'metadata']) {
    const value = entry[field];
    if (value == null) query = query.is(field, null);
    else query = query.eq(field, field === 'metadata' ? JSON.stringify(value) : value);
  }
  return query;
}

export function rejectChangedEntry(res, entry) {
  const detail = entry ? ` Current Assignment: ${assignmentLabel(entry.table_number, entry.seat_number)}.` : '';
  return res.status(409).json({ success: false, error: {
    code: 'ENTRY_CHANGED', message: `This Entry Changed On Another Device.${detail} Reopen The Player To Review The Latest Record.`
  } });
}

// A lost response, page reload, or reopening the player in this tab must
// reuse the original registration UUID. Keep names out of browser storage.
export async function registrationAttempt(tournamentId, identity, priorEntry) {
  const material = JSON.stringify([tournamentId, identity, priorEntry || null]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const key = `commander_pending_tournament_ticket_${fingerprint}`;
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
  }
  return { id, acknowledge() { if (!priorEntry) sessionStorage.removeItem(key); } };
}
