export const LEGACY_BRANDING_CACHE_KEY = 'commander_branding';

export function brandingCacheKeyForVenue(venueId) {
    const id = venueId != null && String(venueId).trim() !== '' ? String(venueId).trim() : null;
    return id ? `${LEGACY_BRANDING_CACHE_KEY}:${id}` : LEGACY_BRANDING_CACHE_KEY;
}
