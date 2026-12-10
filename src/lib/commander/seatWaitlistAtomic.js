export function seatTakenError(tableNumber, seatNumber) {
  const label = tableNumber == null ? `Seat ${seatNumber}` : `Table ${tableNumber} Seat ${seatNumber}`;
  return { code: 'SEAT_TAKEN', table_number: tableNumber, seat_number: seatNumber, message: `${label} Is Already Occupied` };
}

// The row lock, both seat mirrors, source-seat release and recount all belong
// to the same database transaction for both staff seating endpoints.
export async function seatWaitlistAtomic(db, res, { entry, gameId, tableId, tableNumber, seatNumber, buyin, moving }) {
  const { data, error } = await db.rpc('commander_seat_waitlist_atomic', {
    p_venue: entry.venue_id, p_entry: entry.id, p_game: gameId, p_table: tableId || null,
    p_seat: seatNumber, p_buyin: buyin ?? null, p_move_table: moving?.table_number ?? null,
    p_move_seat: moving?.seat_number ?? null, p_seen_status: entry.status || 'waiting',
    p_seen_called_at: entry.last_called_at || null,
  });
  if (!error && data?.entry?.status === 'seated' && Number.isInteger(data?.current_players) && data.seated_at) return data;
  const messages = {
    PLAYER_ALREADY_SEATED: 'This Player Is Already Seated',
    TIMED_SEAT: 'Unseat The Player From Their Timed Seat First',
    INVALID_SEAT: 'Invalid Seat Number',
    GAME_CHANGED: 'The Game Changed. Refresh The Table.',
    WAITLIST_CHANGED: 'This Waitlist Entry Changed Or Expired. Refresh The List.',
    WAITLIST_DEADLINE_ELAPSED: 'This Waitlist Entry Expired. Refresh The List.',
  };
  const code = error?.message;
  if (code === 'SEAT_TAKEN') {
    res.status(409).json({ success: false, error: seatTakenError(tableNumber, seatNumber) });
  } else if (Object.hasOwn(messages, code)) {
    let previous = {};
    if (code === 'PLAYER_ALREADY_SEATED' && error.details) {
      try { previous = JSON.parse(error.details); } catch { /* Optional old-seat coordinates. */ }
    }
    res.status(409).json({ success: false, error: { ...previous, code, message: messages[code] } });
  } else {
    console.warn('Waitlist seating transaction unconfirmed:', error?.code || 'missing_receipt');
    res.status(503).json({ success: false, error: { code: 'SEAT_UNCONFIRMED', message: 'Seat Assignment Unconfirmed. Refresh The Table.' } });
  }
  return null;
}
