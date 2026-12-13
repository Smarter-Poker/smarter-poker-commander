/** Venue policy belongs to poker_venues.venue_type, not a kiosk request.
 * Unknown venue types fail closed to the paid club flow.
 */
export function kioskMembershipNeedsPayment(venueType) {
  return !['casino', 'home_group', 'home_game', 'home_games', 'homegame', 'charity', 'charitable', 'charity_event'].includes(String(venueType || '').trim().toLowerCase().replace(/[ -]/g, '_'));
}
export function isPendingKioskMembership(member) {
  return member?.membership_active === false && member?.membership_status === 'expired';
}
