/**
 * The room visits (commander_player_sessions) of players who have no seat clock
 * (commander_table_sessions) among `tableSessions`.
 *
 * A visit and a seat clock record the same hours. A visit names the player's
 * account, a clock names their room card, so comparing the two ids never
 * matched. It did not show while no visit could complete (2026-12-23); a total
 * that adds both now counts a linked player twice, and a total that uses only
 * visits leaves out everyone without an account. Totals are every clock plus
 * these visits.
 */
export async function visitsWithoutSeatClock(client, venueId, visits, tableSessions) {
  const rows = Array.isArray(visits) ? visits : [];
  const cards = [...new Set((tableSessions || []).map((s) => s?.member_id).filter(Boolean).map(String))];
  if (rows.length === 0 || cards.length === 0) return rows;
  const clocked = new Set(cards);
  for (let i = 0; i < cards.length; i += 200) {
    const { data, error } = await client
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', venueId)
      .in('id', cards.slice(i, i + 200));
    if (error) throw error;
    (data || []).forEach((m) => { if (m.user_id) clocked.add(String(m.user_id)); });
  }
  return rows.filter((v) => !v.player_id || !clocked.has(String(v.player_id)));
}
