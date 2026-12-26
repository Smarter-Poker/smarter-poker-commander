/**
 * useClubBranding - Commander-local override (2026-07-26 audit follow-up).
 *
 * Previously re-exported the shared package. The only consumer
 * (pages/commander/displays/promotions.js) already imports this local path,
 * so no call sites change.
 *
 * THE BUG THIS FIXES
 * ------------------
 * `refresh()` read `staff.venue_name`, but `staff` was declared inside a
 * DIFFERENT useEffect and was never in scope here. So on every cache-cold
 * fetch the hook threw a ReferenceError immediately after setLogoUrl(...),
 * which the surrounding try/catch swallowed. Two consequences:
 *   1. the localStorage cache write below it never ran, so every mount
 *      re-fetched /api/commander/settings instead of using the 5 minute TTL;
 *   2. the venue name coming back from settings was never applied.
 *
 * The staff blob is now parsed inside refresh(), and the cache write is no
 * longer downstream of a throwing expression.
 */
import { useState, useEffect, useCallback } from 'react';
import { commanderFetch } from './commanderFetch';
import {
  LEGACY_BRANDING_CACHE_KEY,
  brandingCacheKeyForVenue,
} from '@smarter-poker/commander-shared/lib/commander/brandingCacheKey';
import { sanitizeLogoUrl } from '@smarter-poker/commander-shared/lib/commander/useClubBranding';

export { brandingCacheKeyForVenue, sanitizeLogoUrl };

/**
 * 2026-12-08: the room name was ALWAYS the 'Poker Room' placeholder. This hook
 * read `staff.venue_name` (the signed staff session carries no venue name) and
 * `settings.venue_name` (settings returns it as `venue_profile.name`), so every
 * TV, the cage monitor, the kiosk, the lobby and the dealer tablet showed
 * "Poker Room" in every room. The name now comes from where it actually lives,
 * and it is cached with the logo so a warm cache shows it too.
 */
export const PLACEHOLDER_CLUB_NAME = 'Poker Room';

/** The room name from a settings payload or the cached venue, else null. */
export function resolveClubName(settingsData, cachedVenue) {
  const fromSettings = settingsData && settingsData.venue_profile && settingsData.venue_profile.name;
  const fromVenue = cachedVenue && cachedVenue.name;
  const name = String(fromSettings || fromVenue || '').trim();
  return name || null;
}

function readCachedVenue() {
  try {
    return JSON.parse(localStorage.getItem('commander_venue') || 'null');
  } catch {
    return null;
  }
}

function readActiveVenueId() {
  try {
    const staff = JSON.parse(localStorage.getItem('commander_staff') || 'null');
    if (staff?.venue_id) return staff.venue_id;
    const venue = readCachedVenue();
    return venue?.id || null;
  } catch {
    return null;
  }
}

const CACHE_KEY = LEGACY_BRANDING_CACHE_KEY; // Legacy shared key cleared on write/invalidate.
const CACHE_VERSION = 2;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export default function useClubBranding() {
  const [logoUrl, setLogoUrl] = useState(null);
  const [clubName, setClubName] = useState(PLACEHOLDER_CLUB_NAME);
  const [isLoading, setIsLoading] = useState(true);

  // Read cached data instantly
  useEffect(() => {
    try {
      const venueKey = brandingCacheKeyForVenue(readActiveVenueId());
      const cached = JSON.parse(localStorage.getItem(venueKey) || localStorage.getItem(CACHE_KEY) || '{}');
      const currentCache = cached.cache_version === CACHE_VERSION;
      setClubName((currentCache && cached.club_name) || resolveClubName(null, readCachedVenue()) || PLACEHOLDER_CLUB_NAME);
      if (currentCache && cached.logo_url !== undefined) {
        setLogoUrl(sanitizeLogoUrl(cached.logo_url));
      }
    } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
  }, []);

  // Fetch fresh from API (with TTL cache)
  const refresh = useCallback(async () => {
    try {
      const activeVenueId = readActiveVenueId();
      const venueKey = brandingCacheKeyForVenue(activeVenueId);
      const cached = JSON.parse(localStorage.getItem(venueKey) || '{}');
      const now = Date.now();

      // Skip if cached recently
      if (cached.cache_version === CACHE_VERSION && cached.fetched_at && (now - cached.fetched_at) < CACHE_TTL && cached.club_name) {
        if (cached.logo_url !== undefined) {
          setLogoUrl(sanitizeLogoUrl(cached.logo_url));
          setIsLoading(false);
          return;
        }
      }

      const staffSession = localStorage.getItem('commander_staff') || '';
      if (!staffSession) { setIsLoading(false); return; }

      const res = await commanderFetch('/api/commander/settings');
      const json = await res.json();

      if (json.success && json.data) {
        const url = sanitizeLogoUrl(json.data.club_logo_url);
        setLogoUrl(url);
        const name = resolveClubName(json.data, readCachedVenue()) || PLACEHOLDER_CLUB_NAME;
        setClubName(name);

        if (json.data.theme_config) {
          import('@smarter-poker/commander-shared/lib/commander/themeMode')
            .then((m) => m.writeCachedVenueTheme(json.data.theme_config, json.data?.venue_profile?.timezone || null))
            .catch(() => {});
        }

        const writeKey = brandingCacheKeyForVenue(activeVenueId || json.data?.venue_id);
        localStorage.setItem(writeKey, JSON.stringify({
          cache_version: CACHE_VERSION,
          venue_id: activeVenueId || json.data?.venue_id || null,
          logo_url: url,
          club_name: name === PLACEHOLDER_CLUB_NAME ? null : name,
          fetched_at: now
        }));
        if (writeKey !== CACHE_KEY) {
          localStorage.removeItem(CACHE_KEY);
        }
      }
    } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    refresh();
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
    let bc = null;
    try {
      bc = new BroadcastChannel('commander-sync');
      bc.onmessage = (event) => {
        const msg = event?.data;
        if (msg && msg.type === 'data-changed' && msg.entity === 'settings') {
          try {
            localStorage.removeItem(brandingCacheKeyForVenue(readActiveVenueId()));
            localStorage.removeItem(CACHE_KEY);
          } catch { /* ignore */ }
          refresh();
        }
      };
    } catch { /* ignore */ }
    return () => {
      try { bc?.close(); } catch { /* ignore */ }
    };
  }, [refresh]);

  // Expose a manual refresh for after logo upload
  const invalidateCache = useCallback(() => {
    try {
      localStorage.removeItem(brandingCacheKeyForVenue(readActiveVenueId()));
      localStorage.removeItem(CACHE_KEY);
    } catch { /* ignore */ }
    refresh();
  }, [refresh]);

  return { clubName, logoUrl, isLoading, invalidateCache };
}
