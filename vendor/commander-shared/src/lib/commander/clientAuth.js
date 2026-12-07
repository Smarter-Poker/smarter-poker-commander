/**
 * Commander Client-Side Auth Helpers
 * Centralized helpers for reading auth tokens & staff session from localStorage.
 * Used by Commander page components for API calls.
 *
 * Previously these 3-line helpers were copy-pasted into 41+ pages.
 * Import from here instead of re-declaring them in every file.
 *
 * Usage (from pages or other components):
 *   import { getToken, getStaffSession, getAuthHeaders } from '@/lib/commander/clientAuth';
 */
import { overrideSessionHeader } from './staffOverride.js';

/**
 * Get the current access token from localStorage.
 * Checks storage locations in freshness priority order:
 *   1. smarter-poker-auth (unified live auth key — JSON blob with access_token)
 *   2. sb-<project>-auth-token (Supabase default storage — JSON blob with access_token)
 *   3. commander_token (legacy fallback key — may not be set)
 * Returns the raw JWT access token string, or '' if none found.
 */
export function getToken() {
    if (typeof window === 'undefined') return '';
    try {
        // 1. Unified live auth key (always takes priority over legacy keys)
        const unified = localStorage.getItem('smarter-poker-auth');
        if (unified) {
            try {
                const p = JSON.parse(unified);
                if (typeof p?.access_token === 'string' && p.access_token.trim()) {
                    return p.access_token.trim();
                }
            } catch (e) { console.warn('[App] Handled exception:', e); }
        }

        // 2. Supabase default storage: sb-<projectRef>-auth-token (JSON with access_token)
        const sbKeys = Object.keys(localStorage || {}).filter(
            k => k.startsWith('sb-') && k.endsWith('-auth-token')
        );
        for (const k of sbKeys) {
            const raw = localStorage.getItem(k);
            if (!raw) continue;
            try {
                const p = JSON.parse(raw);
                if (typeof p?.access_token === 'string' && p.access_token.trim()) {
                    return p.access_token.trim();
                }
            } catch (e) { console.warn('[App] Handled exception:', e); }
        }

        // 3. Legacy key fallback (only when no live Supabase session exists)
        const legacy = localStorage.getItem('commander_token');
        if (typeof legacy === 'string' && legacy.trim()) return legacy.trim();
    } catch (e) { console.warn('[App] Handled exception:', e); }
    return '';
}

/**
 * Get the staff session JSON string from localStorage.
 * This is passed as the `x-staff-session` header for API calls requiring staff auth.
 */
export function getStaffSession() {
    if (typeof window === 'undefined') return '';
    // A manager override granted on THIS page (PIN at a lower-role terminal)
    // speaks for the page until it expires; see ./staffOverride.js.
    const override = overrideSessionHeader();
    if (override) return override;
    return localStorage.getItem('commander_staff') || '';
}

/**
 * Get a complete headers object for authenticated Commander API calls.
 * Omits `Authorization` when no JWT token exists (PIN-only terminals).
 */
export function getAuthHeaders() {
    const headers = {};
    const token = getToken();
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    const staffSession = getStaffSession();
    if (staffSession) {
        headers['x-staff-session'] = staffSession;
    }
    return headers;
}

/**
 * Get the parsed staff session object. Returns {} if not found or invalid.
 */
export function getStaffData() {
    try {
        return JSON.parse(getStaffSession() || '{}');
    } catch {
        return {};
    }
}

/**
 * Get the venue_id from the staff session.
 */
export function getVenueId() {
    return getStaffData().venue_id || null;
}
