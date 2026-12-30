/**
 * Club JAQK 24/7 Sample Sandbox - Client-Safe Isomorphic Prospect & Surface Helpers
 *
 * Pure browser + Node ESM module (zero Node built-in imports, zero server/DB dependencies)
 * so client pages (`pages/commander/demo.js`) and UI components
 * (`src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx`) never pull
 * server-only modules into webpack client chunks.
 */

export const PROSPECT_CONTEXT_SESSION_KEY = 'jaqk_prospect_context';
export const JAQK_OUTREACH_COOKIE_NAME = 'sp_jaqk_outreach';
export const JAQK_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{24,40}$/i;

const ALLOWED_DEMO_SURFACE_KEYS = new Set([
  'dashboard',
  'waitlist',
  'tables',
  'tournaments',
  'tv',
  'ipad',
  'cashier',
  'kiosk',
  'members',
  'promotions',
  'reports',
  'analytics',
  'settings',
  'staff',
  'floor',
  'dealers',
]);

/**
 * Normalizes a `/commander/*` route or surface alias into a canonical surface key
 * (`'dashboard'`, `'waitlist'`, `'tables'`, `'tournaments'`, `'tv'`, `'ipad'`,
 * `'cashier'`, `'kiosk'`, etc.) for `growth_auto_outreach_queue.demo_surfaces_explored`.
 */
export function resolveJaqkDemoSurfaceKey(rawSurface, fallback = null) {
  if (!rawSurface || typeof rawSurface !== 'string') return fallback;
  const cleaned = rawSurface.split('?')[0].split('#')[0].trim().toLowerCase();
  if (!cleaned) return fallback;

  if (cleaned === 'dashboard' || cleaned === 'menu' || cleaned === '/commander' || cleaned === '/commander/dashboard') {
    return 'dashboard';
  }
  if (cleaned === 'waitlist' || cleaned === 'desk' || cleaned.startsWith('/commander/waitlist')) {
    return 'waitlist';
  }
  if (cleaned === 'tables' || cleaned === 'cash' || cleaned.startsWith('/commander/tables')) {
    return 'tables';
  }
  if (
    cleaned === 'tournaments'
    || cleaned === 'clock'
    || cleaned === 'controls'
    || cleaned.startsWith('/commander/tournament')
  ) {
    return 'tournaments';
  }
  if (cleaned === 'tv' || cleaned === 'displays' || cleaned.startsWith('/commander/displays')) {
    return 'tv';
  }
  if (cleaned === 'ipad' || cleaned === 'tablets' || cleaned.startsWith('/commander/table-tablets')) {
    return 'ipad';
  }
  if (cleaned === 'cashier' || cleaned.startsWith('/commander/cashier')) {
    return 'cashier';
  }
  if (cleaned === 'kiosk' || cleaned.startsWith('/commander/kiosk')) {
    return 'kiosk';
  }

  if (ALLOWED_DEMO_SURFACE_KEYS.has(cleaned)) {
    return cleaned;
  }

  if (cleaned.startsWith('/commander/')) {
    const seg = cleaned.slice('/commander/'.length).split('/')[0];
    if (ALLOWED_DEMO_SURFACE_KEYS.has(seg)) {
      return seg;
    }
  }

  return fallback;
}

/**
 * Appends `nextSurfaceKey` into `demo_surfaces_explored` (`text[]`), preserving
 * insertion order, deduplicating entries, and capping at `maxItems` (default 12).
 */
export function mergeExploredDemoSurfaces(existingList, nextSurfaceKey, maxItems = 12) {
  const cap = Math.max(1, Number(maxItems) || 12);
  const seen = new Set();
  const merged = [];

  if (Array.isArray(existingList)) {
    for (const item of existingList) {
      const norm = resolveJaqkDemoSurfaceKey(typeof item === 'string' ? item : '', null);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        merged.push(norm);
        if (merged.length >= cap) return merged;
      }
    }
  }

  const normalizedNext = resolveJaqkDemoSurfaceKey(nextSurfaceKey, null);
  if (normalizedNext && !seen.has(normalizedNext) && merged.length < cap) {
    seen.add(normalizedNext);
    merged.push(normalizedNext);
  }

  return merged;
}
