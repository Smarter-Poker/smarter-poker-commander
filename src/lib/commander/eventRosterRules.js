/** Pure rules of the cage's list of one event's players (rebuy, add-on, re-entry). A row is picked by its entry id. */
export const ROSTER_STATUS = { registered: 'Registered', seated: 'Seated', active: 'Playing', alternate: 'Alternate', eliminated: 'Out' };

/** The entry as the player the window charges: its member card and account when it has them. */
export function rosterPlayer(entry) {
  const memberId = entry?.metadata?.member_id || null;
  return { id: memberId, member_id: memberId, user_id: entry?.player_id || null, player_name: entry?.player_name || 'Player', phone: entry?.player_phone || '' };
}

/** Entries that can still buy chips. A busted entry counts only while it can re-enter. */
export function rosterRows(entries, { reentryOpen = false, filter = '' } = {}) {
  const needle = String(filter).trim().toLowerCase();
  const reentered = new Set((entries || []).filter((e) => e?.status !== 'cancelled').map((e) => String(e?.reentry_of || e?.metadata?.reentry_of || '')));
  return (entries || [])
    .filter((e) => e?.id && ROSTER_STATUS[e.status] && (e.status !== 'eliminated' || (reentryOpen && !reentered.has(String(e.id)))))
    .filter((e) => !needle || String(e.player_name || '').toLowerCase().includes(needle))
    .sort((a, b) => String(a.player_name || '').localeCompare(String(b.player_name || '')));
}
