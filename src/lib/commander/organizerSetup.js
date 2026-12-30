// The URL carries only a lookup key. The database binds it to the accepted
// invitation and the user verified by auth.getUser, including on reservation.
export function organizerId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

const venueId = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' ? value.trim() : '';

export async function organizerSetup(db, user, id, reserve = false) {
  if (!organizerId(id) || !user?.id || !user.email_confirmed_at || !text(user.email)) return null;
  const args = { p_id: id, p_user: user.id };
  const request = reserve
    ? db.rpc('organizer_invite_begin', args)
    : db.rpc('organizer_invite_setup', args);
  const { data, error } = await request;
  if (error) throw new Error('Organizer Setup Unavailable');
  if (!data || data.id !== id || text(data.email).toLowerCase() !== text(user.email).toLowerCase()
      || !['home_game', 'charity', 'club'].includes(data.tier)
      || !(data.venueId === null || venueId(data.venueId))
      || !(data.completedVenueId === null || venueId(data.completedVenueId))
      || typeof data.started !== 'boolean' || !data.listing) return null;

  const fields = ['name', 'city', 'state', 'country', 'game', 'stakes', 'frequency', 'type'];
  if (data.tier !== 'home_game') fields.push('address', 'zip', 'website');
  const listing = Object.fromEntries(fields.map(key => [key, text(data.listing[key])]));
  if (data.kind === 'group') {
    if (!organizerId(data.listing.groupId) || data.tier !== 'home_game') return null;
    listing.groupId = data.listing.groupId;
  }
  const tables = Number(data.listing.tableCount);
  if (data.tier !== 'home_game' && Number.isInteger(tables) && tables > 0 && tables <= 200) listing.tableCount = tables;
  return {
    id, email: user.email, name: text(data.name), phone: text(data.phone), listing,
    venueId: data.venueId, tier: data.tier, started: data.started, completedVenueId: data.completedVenueId,
  };
}

export function matchesOrganizer(setup, body) {
  return !!setup && !setup.completedVenueId && setup.venueId === body.venue_id
    && body.venueId === undefined && body.clubInfo?.venue_id === undefined
    && setup.tier === body.selectedTier;
}

export async function finishOrganizer(db, id, userId, venue) {
  const { data, error } = await db.rpc('organizer_invite_finish', {
    p_id: id, p_user: userId, p_venue: venue,
  });
  return !error && data === true;
}
