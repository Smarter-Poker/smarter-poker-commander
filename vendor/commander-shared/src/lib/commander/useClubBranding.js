/**
 * useClubBranding - Central hook for club logo + name
 *
 * Reads from commander_venue_settings (via /api/commander/settings)
 * with venue-namespaced localStorage cache so switching clubs never leaks
 * Venue A's logo onto Venue B.
 */
import { useState, useEffect, useCallback } from 'react';
import { commanderFetch } from './commanderFetch';
import { LEGACY_BRANDING_CACHE_KEY as LEGACY_CACHE_KEY, brandingCacheKeyForVenue } from './brandingCacheKey';

export { brandingCacheKeyForVenue };
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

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

function readStaffSnapshot() {
    try {
        if (typeof localStorage === 'undefined') return {};
        return JSON.parse(localStorage.getItem('commander_staff') || '{}') || {};
    } catch {
        return {};
    }
}

export default function useClubBranding() {
    const [logoUrl, setLogoUrl] = useState(null);
    const [clubName, setClubName] = useState('Poker Room');
    const [isLoading, setIsLoading] = useState(true);

    // Read cached data instantly for the active venue
    useEffect(() => {
        try {
            const staff = readStaffSnapshot();
            setClubName(staff.venue_name || 'Poker Room');

            const key = brandingCacheKeyForVenue(staff.venue_id);
            const cached = JSON.parse(localStorage.getItem(key) || '{}');
            if (cached.logo_url !== undefined) {
                setLogoUrl(sanitizeLogoUrl(cached.logo_url));
            } else {
                setLogoUrl(null);
            }
        } catch (e) { console.warn('[App] Handled exception:', e); }
    }, []);

    // Fetch fresh from API (with per-venue TTL cache)
    const refresh = useCallback(async (force = false) => {
        try {
            const staffSession = typeof localStorage !== 'undefined'
                ? (localStorage.getItem('commander_staff') || '')
                : '';
            if (!staffSession) { setIsLoading(false); return; }

            let staff = {};
            try { staff = JSON.parse(staffSession) || {}; } catch { staff = {}; }
            const key = brandingCacheKeyForVenue(staff.venue_id);
            const cached = JSON.parse(localStorage.getItem(key) || '{}');
            const now = Date.now();

            if (!force && cached.fetched_at && (now - cached.fetched_at) < CACHE_TTL) {
                if (cached.logo_url !== undefined) {
                    setLogoUrl(sanitizeLogoUrl(cached.logo_url));
                    setClubName(staff.venue_name || cached.venue_name || 'Poker Room');
                    setIsLoading(false);
                    return;
                }
            }

            const res = await commanderFetch('/api/commander/settings');
            const json = await res.json();

            if (json.success && json.data) {
                const url = sanitizeLogoUrl(json.data.club_logo_url);
                const resolvedName = staff.venue_name || json.data.venue_name || 'Poker Room';
                const writeKey = brandingCacheKeyForVenue(staff.venue_id || json.data.venue_id);
                setLogoUrl(url);
                setClubName(resolvedName);

                localStorage.setItem(writeKey, JSON.stringify({
                    venue_id: staff.venue_id || json.data.venue_id || null,
                    venue_name: resolvedName,
                    logo_url: url,
                    fetched_at: now
                }));
                if (writeKey !== LEGACY_CACHE_KEY) {
                    localStorage.removeItem(LEGACY_CACHE_KEY);
                }
            }
        } catch (e) { console.warn('[App] Handled exception:', e); }
        setIsLoading(false);
    }, []);

    useEffect(() => { refresh(); }, [refresh]);

    // Expose a manual refresh for after logo upload or club switch
    const invalidateCache = useCallback(() => {
        try {
            const staff = readStaffSnapshot();
            localStorage.removeItem(brandingCacheKeyForVenue(staff.venue_id));
            localStorage.removeItem(LEGACY_CACHE_KEY);
        } catch { /* ignore storage errors */ }
        refresh(true);
    }, [refresh]);

    return { clubName, logoUrl, isLoading, invalidateCache };
}
