/**
 * One identity rule for "the same person" wherever a room counts players
 * (season boards, Leaderboard Builder boards, league standings).
 *
 *   p:<profile uuid>   a platform account (commander_*.player_id, FK to profiles)
 *   m:<member uuid>    a venue member card with no account (commander_members.id)
 *   n:<lower name>     a walk-in known only by the name typed at the cage
 *
 * 2026-12-07 (B-27/B-28): boards and leagues keyed on player_id only, which is
 * a foreign key to profiles, so walk-ins and venue members were never counted.
 * Pure and dependency free so it can be unit tested.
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
