import { getStaffData } from './clientAuth';
import { commanderFetch } from './commanderFetch';

/** Resolve the active venue's branding at the print action. A club switch or
 * stale view cannot attach one room's logo to another room's receipts. */
export async function readActiveReceiptVenueBrand(expectedVenueId) {
  const venueId = String(expectedVenueId ?? getStaffData()?.venue_id ?? '').trim();
  if (!venueId || String(getStaffData()?.venue_id ?? '') !== venueId) return {};
  try {
    const res = await commanderFetch('/api/commander/settings', { cache: 'no-store' });
    if (!res.ok) return {};
    const { success, data } = await res.json();
    if (!success || String(data?.venue_id ?? data?.venue_profile?.id ?? '') !== venueId ||
        String(getStaffData()?.venue_id ?? '') !== venueId) return {};
    return { venueName: data?.venue_profile?.name, venueLogoUrl: data?.club_logo_url };
  } catch {
    return {};
  }
}
