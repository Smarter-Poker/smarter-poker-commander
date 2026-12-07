/**
 * Shared player identity helpers across Commander:
 * - Boards & leagues (B-27/B-28): `p:<profile>`, `m:<member>`, `n:<name>`.
 * - Waitlist & seating dedupe (A13): `normalizePlayerName`, `isSamePlayer`,
 *   `findSeatedElsewhere`.
 */

export function normalizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function profileKey(id) { return id ? `p:${id}` : null; }
export function memberKey(id) { return id ? `m:${id}` : null; }
export function nameKey(name) {
  const n = normalizeName(name);
  return n ? `n:${n}` : null;
}

/** Identity of a commander_tournament_entries row. */
export function entryIdentity(entry) {
  if (!entry) return null;
  const memberId = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata.member_id : null;
  const name = String(entry.player_name || '').trim() || null;
  if (entry.player_id) {
    return { player_key: profileKey(entry.player_id), player_id: entry.player_id, member_id: memberId || null, player_name: name };
  }
  if (memberId) {
    return { player_key: memberKey(memberId), player_id: null, member_id: memberId, player_name: name };
  }
  const key = nameKey(name);
  if (!key) return null;
  return { player_key: key, player_id: null, member_id: null, player_name: name };
}

/** Split a player_key back into the column it came from. */
export function parsePlayerKey(key) {
  const s = String(key || '');
  const kind = s.slice(0, 2);
  const rest = s.slice(2);
  if (!rest) return null;
  if (kind === 'p:') return { kind: 'profile', player_id: rest, member_id: null };
  if (kind === 'm:') return { kind: 'member', player_id: null, member_id: rest };
  if (kind === 'n:') return { kind: 'name', player_id: null, member_id: null };
  return null;
}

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
    if (known.length === 0 || known.some((r) => isSamePlayer(r, entry))) {
      return { seat: { table_number: seat.table_number, seat_number: seat.seat_number, player_name: seat.player_name }, error: null };
    }
  }
  return { seat: null, error: null };
}
