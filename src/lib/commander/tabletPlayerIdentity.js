// A seat number is a position. It is never sufficient to identify the player
// an already-open menu is authorized to update.
export function sameCashSitting(candidate, selected) {
  if (!candidate || !selected || Number(candidate.seat_number) !== Number(selected.seat_number)) return false;
  if (selected.is_untimed_seat === true || selected.occupancy_id) {
    return Boolean(selected.occupancy_id && candidate.occupancy_id === selected.occupancy_id);
  }
  return Boolean(selected.session_id && candidate.session_id === selected.session_id);
}
