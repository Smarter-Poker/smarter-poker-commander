/**
 * One rule for "is this the same player" across the waitlist desk
 * (QA wave 2 A13, 2026-12-07).
 *
 * Used both to refuse seating a player who already holds a seat and to clear
 * a seated player's other lists, so the two can never disagree.
 *
 *   - Both rows carry a platform player_id: same player when the ids match.
 *   - Otherwise the normalized names must match, and the phones must not
 *     contradict each other (equal, or at least one side has no phone).
 *
 * A walk-in typed in by name alone therefore matches the same name. Two
 * different people who share a name are told apart by phone or account.
 */
export function normalizePlayerName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizePlayerPhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits || raw.toLowerCase();
}

export function isSamePlayer(a, b) {
  if (!a || !b) return false;
  if (a.player_id && b.player_id) return String(a.player_id) === String(b.player_id);
  const nameA = normalizePlayerName(a.player_name);
  if (!nameA || nameA !== normalizePlayerName(b.player_name)) return false;
  const phoneA = normalizePlayerPhone(a.player_phone);
  const phoneB = normalizePlayerPhone(b.player_phone);
  return !phoneA || !phoneB || phoneA === phoneB;
}

/**
 * Where this waitlist entry's player already sits in the venue, if anywhere.
 * Reads commander_table_seats (every seated player has one) and, for the
 * phone, the waitlist rows that seated that name today. Returns
 * { table_number, seat_number, player_name } or null.
 */
export async function findSeatedElsewhere(supabase, { venueId, entry }) {
  const name = normalizePlayerName(entry?.player_name);
  if (!name) return { seat: null, error: null };
  const { data: seats, error } = await supabase
    .from('commander_table_seats')
    .select('table_number, seat_number, player_name, member_id')
    .eq('venue_id', venueId)
    .eq('status', 'occupied')
    .limit(500);
  if (error) return { seat: null, error };
  const sameName = (seats || []).filter((s) => normalizePlayerName(s.player_name) === name);
  if (sameName.length === 0) return { seat: null, error: null };

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: seatedRows, error: rowsErr } = await supabase
    .from('commander_waitlist')
    .select('id, player_id, player_name, player_phone, seated_at')
    .eq('venue_id', venueId)
    .eq('status', 'seated')
    .gte('seated_at', since)
    .limit(500);
  if (rowsErr) return { seat: null, error: rowsErr };
  const known = (seatedRows || []).filter((r) => normalizePlayerName(r.player_name) === name && String(r.id) !== String(entry.id));

  for (const seat of sameName) {
    // No record of how this seat was filled (floor map, tablet): the name is
    // all there is, so it counts as the same player.
    if (known.length === 0 || known.some((r) => isSamePlayer(r, entry))) {
      return { seat: { table_number: seat.table_number, seat_number: seat.seat_number, player_name: seat.player_name }, error: null };
    }
  }
  return { seat: null, error: null };
}
