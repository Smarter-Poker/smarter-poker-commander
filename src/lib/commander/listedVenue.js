/**
 * Is this room publicly listed? (2026-12-08)
 *
 * A hidden (unlisted) room has no public surface: no public waiting list and
 * no public display content. One read decides it, and a read that fails is
 * "could not tell", which the caller must treat as a refusal, never as listed.
 *
 * Returns { listed: true } | { listed: false } | { error }.
 */
export async function readVenueListing(supabase, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return { listed: false };
  try {
    const { data, error } = await supabase
      .from('poker_venues')
      .select('id')
      .eq('id', venueId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) return { error };
    return { listed: Boolean(data) };
  } catch (error) {
    return { error };
  }
}

export default { readVenueListing };
