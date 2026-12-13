// Capture the selected occupant before a request can be delayed or queued.
// Timed sessions already own a durable identity. Coordinates alone never do.
export function playerUnseatIdentity(player) {
  const id = player?.session_id;
  if (id && !player?.is_untimed_seat && !/^(seat-|tournament-)/i.test(String(id))) return {session_id:id};
  const selected = player?.unseat_occupancy || player;
  return {expected_occupancy:{member_id:selected?.member_id ?? null,player_name:selected?.player_name ?? null,seated_at:selected?.seated_at || selected?.started_at || null}};
}
