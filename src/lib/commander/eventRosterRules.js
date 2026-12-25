/** Pure rules of the cage's list of one event's players (rebuy). A row is picked by its entry id. */
import { buyBack } from './liveTournaments';

export const ROSTER_STATUS = { registered: 'Registered', seated: 'Seated', active: 'Playing', alternate: 'Alternate', eliminated: 'Out' };

/** The entry as the player the window charges: its member card and account when it has them. */
export function rosterPlayer(entry) {
  const memberId = entry?.metadata?.member_id || null;
  return { id: memberId, member_id: memberId, user_id: entry?.player_id || null, player_name: entry?.player_name || 'Player', phone: entry?.player_phone || '' };
}

/** Who can buy back in, the players who are out first. */
export function rosterRows(entries, { tournament = null, filter = '' } = {}) {
  const needle = String(filter).trim().toLowerCase();
  const reentered = new Set((entries || []).filter((e) => e?.status !== 'cancelled').map((e) => String(e?.reentry_of || e?.metadata?.reentry_of || '')));
  return (entries || [])
    .filter((e) => e?.id && ROSTER_STATUS[e.status] && buyBack(tournament, e) && !(e.status === 'eliminated' && reentered.has(String(e.id))))
    .filter((e) => !needle || String(e.player_name || '').toLowerCase().includes(needle))
    .sort((a, b) => (b.status === 'eliminated') - (a.status === 'eliminated') || String(a.player_name || '').localeCompare(String(b.player_name || '')));
}
