export function priorCorrectionRequest(row) {
  if (!row.entry_id) return null;

  if (row.action === 'ticket_correction' && row.correction_id &&
      row.changes?.ticket_name?.old && row.changes?.ticket_name?.new) {
    return {
      endpoint: 'ticket',
      fields: {
        expected_correction_id: row.correction_id,
        expected_name: row.changes.ticket_name.new,
        ticket_name: row.changes.ticket_name.old
      }
    };
  }

  const table = row.changes?.table_number;
  const seat = row.changes?.seat_number;
  if (row.action === 'seat_correction' && row.move_id && row.can_restore_seat && row.current_status &&
      [table?.old, table?.new, seat?.old, seat?.new].every(value => Number.isInteger(value) && value > 0)) {
    return {
      endpoint: 'seat',
      fields: {
        expected_move_id: row.move_id,
        expected_status: row.current_status,
        expected_seat: { table: table.new, seat: seat.new },
        table_number: table.old,
        seat_number: seat.old
      }
    };
  }

  return null;
}

export function latestEntryCorrections(rows) {
  const seen = new Set();
  const latest = new Set();
  for (const row of rows) {
    if (!row.entry_id) continue;
    const key = `${row.entry_id}:${row.action}`;
    if (seen.has(key)) continue;
    seen.add(key);
    latest.add(row.id);
  }
  return latest;
}
