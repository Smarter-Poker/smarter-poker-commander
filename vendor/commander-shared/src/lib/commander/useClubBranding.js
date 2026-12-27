/**
 * useClubBranding - Canonical shared hook for club logo + name (P3-08 unified).
 *
 * Reads from commander_venue_settings (via /api/commander/settings)
 * with venue-namespaced localStorage cache so switching clubs never leaks
 * Venue A's logo onto Venue B, resolves `venue_profile.name` cleanly so rooms
 * never get stuck on the 'Poker Room' placeholder, and parses active venue state
 * safely inside `refresh()` with zero ReferenceError on cold cache.
 */
import { useState, useEffect, useCallback } from 'react';
import { commanderFetch } from './commanderFetch';
import {
  LEGACY_BRANDING_CACHE_KEY,
  brandingCacheKeyForVenue,
} from './brandingCacheKey';
import {
  PLACEHOLDER_CLUB_NAME,
  resolveClubName as resolveClubDisplayName,
} from './clubBrandingHelpers';

export {
  brandingCacheKeyForVenue,
  PLACEHOLDER_CLUB_NAME,
};

export function sanitizeLogoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function resolveClubName(settingsData, cachedVenue) {
  return resolveClubDisplayName(settingsData, cachedVenue);
}

const CACHE_KEY = LEGACY_BRANDING_CACHE_KEY;
const CACHE_VERSION = 2;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function readCachedVenue() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return JSON.parse(localStorage.getItem('commander_venue') || 'null');
  } catch {
    return null;
  }
}

function readActiveVenueId() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const staff = JSON.parse(localStorage.getItem('commander_staff') || 'null');
    if (staff?.venue_id) return staff.venue_id;
    const venue = readCachedVenue();
    return venue?.id || null;
  } catch {
    return null;
  }
}

export default function useClubBranding() {
  const [logoUrl, setLogoUrl] = useState(null);
  const [clubName, setClubName] = useState(PLACEHOLDER_CLUB_NAME);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    try {
      const venueKey = brandingCacheKeyForVenue(readActiveVenueId());
      const cached = JSON.parse(localStorage.getItem(venueKey) || localStorage.getItem(CACHE_KEY) || '{}');
      const currentCache = cached.cache_version === CACHE_VERSION;
      setClubName((currentCache && cached.club_name) || resolveClubName(null, readCachedVenue()) || PLACEHOLDER_CLUB_NAME);
      if (currentCache && cached.logo_url !== undefined) {
        setLogoUrl(sanitizeLogoUrl(cached.logo_url));
      }
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      if (typeof localStorage === 'undefined') {
        setIsLoading(false);
        return;
      }
      const activeVenueId = readActiveVenueId();
      const venueKey = brandingCacheKeyForVenue(activeVenueId);
      const cached = JSON.parse(localStorage.getItem(venueKey) || '{}');
      const now = Date.now();

      if (cached.cache_version === CACHE_VERSION && cached.fetched_at && (now - cached.fetched_at) < CACHE_TTL && cached.club_name) {
        if (cached.logo_url !== undefined) {
          setLogoUrl(sanitizeLogoUrl(cached.logo_url));
          setIsLoading(false);
          return;
        }
      }

      const staffSession = localStorage.getItem('commander_staff') || '';
      if (!staffSession) {
        setIsLoading(false);
        return;
      }

      const res = await commanderFetch('/api/commander/settings');
      const json = await res.json();

      if (json.success && json.data) {
        const url = sanitizeLogoUrl(json.data.club_logo_url);
        setLogoUrl(url);
        const name = resolveClubName(json.data, readCachedVenue()) || PLACEHOLDER_CLUB_NAME;
        setClubName(name);

        if (json.data.theme_config) {
          import('./themeMode')
            .then((m) => m.writeCachedVenueTheme(json.data.theme_config, json.data?.venue_profile?.timezone || null))
            .catch(() => {});
        }

        const writeKey = brandingCacheKeyForVenue(activeVenueId || json.data?.venue_id);
        localStorage.setItem(
          writeKey,
          JSON.stringify({
            cache_version: CACHE_VERSION,
            venue_id: activeVenueId || json.data?.venue_id || null,
            logo_url: url,
            club_name: name === PLACEHOLDER_CLUB_NAME ? null : name,
            fetched_at: now,
          })
        );
        if (writeKey !== CACHE_KEY) {
          localStorage.removeItem(CACHE_KEY);
        }
      }
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
    }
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

  const invalidateCache = useCallback(() => {
    try {
      localStorage.removeItem(brandingCacheKeyForVenue(readActiveVenueId()));
      localStorage.removeItem(CACHE_KEY);
    } catch { /* ignore */ }
    refresh();
  }, [refresh]);

  return { clubName, logoUrl, isLoading, invalidateCache };
}
