// @ts-check
/**
 * Cashier capabilities follow the room's operating type, never its paid plan.
 * The canonical poker_venues type wins over the old Texas/Charity billing field.
 * Until settings are known, club-only sales stay out of the interface.
 */
export function normalizeCashierVenueType(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

const NON_CLUB_TYPES = new Set([
  'casino', 'casino_poker_room', 'charity', 'charitable', 'charity_event',
  'charity_room', 'home', 'home_group', 'home_game', 'home_games', 'homegame',
]);
const CLUB_TYPES = new Set([
  'club', 'poker_club', 'private_club', 'social_club', 'card_club',
  'cardroom', 'card_room', 'poker_room', 'texas', 'texas_club',
]);

export function resolveCashierVenueMode(settings) {
  const canonicalType = normalizeCashierVenueType(settings?.venue_profile?.venue_type);
  const venueType = canonicalType || normalizeCashierVenueType(settings?.venue_type);
  const showClubFeatures = CLUB_TYPES.has(venueType);
  const known = showClubFeatures || NON_CLUB_TYPES.has(venueType);
  return {
    kind: showClubFeatures ? 'club' : known ? 'standard' : 'unknown',
    venueType,
    showClubFeatures,
    known,
  };
}

/** Hide paid-access/time hints without hiding ID, exclusion or account restrictions. */
export function cashierPlayerAlerts(alerts, showClubFeatures) {
  if (showClubFeatures) return alerts;
  return (alerts || [])
    .filter(alert => !['MEMBERSHIP_EXPIRED', 'NO_TIME', 'LOW_TIME', 'VIP'].includes(alert.code))
    .map(alert => alert.code === 'SUSPENDED' ? { ...alert, label: 'Player Suspended' } : alert);
}
