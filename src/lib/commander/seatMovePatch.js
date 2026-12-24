/**
 * What changes on a tournament entry when the Director puts it in another chair.
 *
 * A player who arrives at a table is not there yet: they show on that table's
 * tablet at once and the dealer verifies them when they sit down. Until
 * 2026-12-23 only move-player.js did this. Balance, table breaks, the final
 * table and four other paths wrote the chair alone, so the new dealer saw
 * "Verified" for somebody still walking across the room.
 *
 * Every path that moves an entry uses this one function. Law:
 * tests/unit/seat-moves-reach-the-tablet.law.test.js.
 */
const DEALER_CHECK_KEYS = [
  'verified_at', 'verified_by', 'verified_by_staff_id', 'verified_method',
  'absent_marked_at', 'absent_marked_by', 'blinded_off',
];

const plainObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/** The metadata without any dealer check or absence left over from another chair. */
export function withoutDealerCheck(metadata) {
  const next = { ...plainObject(metadata) };
  for (const key of DEALER_CHECK_KEYS) delete next[key];
  delete next.incoming_move;
  return next;
}

/**
 * @param entry      the row as read: status, table_number, seat_number, metadata
 * @param to         { table, seat }
 * @param options.actor        who moved them, shown to the dealer
 * @param options.at           ISO time of the move
 * @param options.metadata     extra keys for this path (move_reason, audit)
 * @param options.newChair     verify again even when the table is the same
 * @param options.verifiedBy   { name, staffId }: staff vouch for the player now
 * @returns { table_number, seat_number, status, metadata }
 */
export function seatMovePatch(entry, to, { actor = null, at = new Date().toISOString(), metadata = {}, newChair = false, verifiedBy = null } = {}) {
  const table = Number(to.table);
  const seat = Number(to.seat);
  const fromTable = entry.table_number ?? null;
  const fromSeat = entry.seat_number ?? null;
  const arriving = newChair || fromTable == null || Number(fromTable) !== table;

  const base = arriving ? withoutDealerCheck(entry.metadata) : { ...plainObject(entry.metadata) };
  if (arriving && verifiedBy) {
    base.verified_at = at;
    base.verified_by = verifiedBy.name;
    base.verified_by_staff_id = verifiedBy.staffId || null;
    base.verified_method = 'staff_move_auto_verify';
  }
  if (arriving && fromTable != null) {
    base.incoming_move = {
      from_table: Number(fromTable),
      from_seat: fromSeat != null ? Number(fromSeat) : null,
      to_table: table,
      to_seat: seat,
      moved_at: at,
      moved_by: actor,
      verified_at: verifiedBy ? at : null,
    };
  }
  return {
    table_number: table,
    seat_number: seat,
    // 'active' is what a dealer check means. Everybody else in a chair is 'seated'.
    status: arriving ? (verifiedBy ? 'active' : 'seated') : (entry.status === 'active' ? 'active' : 'seated'),
    metadata: { ...base, last_moved_at: at, last_moved_from: { table: fromTable, seat: fromSeat }, ...metadata },
  };
}
