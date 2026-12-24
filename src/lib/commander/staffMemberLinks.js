/**
 * Each staff row with `linked_member_number`: the player or employee card that
 * belongs to that person at this venue. One copy, used by every staff roster
 * endpoint. It lived only in GET /api/staff, while the Staff page reads
 * GET /api/staff/venue/[venueId], so the card number was never shown.
 *
 * Asks for the cards of the people on the list instead of the venue's first
 * 500 members, so a large club does not lose links. Best effort: a failed
 * lookup leaves the number null and never fails the roster.
 */
const clean = (v) => String(v || '').trim();

export async function attachLinkedMemberNumbers(sb, rows, venueId) {
  const staff = Array.isArray(rows) ? rows : [];
  const uidOf = (r) => clean(r.user_id || r.linked_user_id);
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  const lookups = [
    ['id', uniq(staff.map((r) => clean(r.member_id)))],
    ['user_id', uniq(staff.map(uidOf))],
    ['email', uniq(staff.flatMap((r) => [clean(r.email), clean(r.email).toLowerCase()]))],
  ].filter(([, values]) => values.length > 0);

  const maps = { id: new Map(), user_id: new Map(), email: new Map() };
  await Promise.all(lookups.map(async ([column, values]) => {
    try {
      const { data, error } = await sb
        .from('commander_members')
        .select('id, user_id, email, member_number, member_type')
        .eq('venue_id', venueId)
        .in(column, values);
      if (error) {
        console.warn('[staff] linked card lookup warning:', error.message || error);
        return;
      }
      for (const m of Array.isArray(data) ? data : []) {
        const key = clean(m?.[column]).toLowerCase();
        if (!key || !m.member_number) continue;
        const prev = maps[column].get(key);
        // A personal player card wins over an employee-only row.
        if (!prev || (prev.member_type === 'employee' && m.member_type !== 'employee')) maps[column].set(key, m);
      }
    } catch (err) {
      console.warn('[staff] linked card lookup exception (non-fatal):', err?.message || err);
    }
  }));

  return staff.map((row) => {
    const card = maps.user_id.get(uidOf(row).toLowerCase())
      || maps.id.get(clean(row.member_id).toLowerCase())
      || maps.email.get(clean(row.email).toLowerCase());
    return { ...row, linked_member_number: card?.member_number || null };
  });
}
