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
export const JAQK_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const JAQK_PROSPECT_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z0-9-]{2,}$/i;

function readFirstQueryParam(source, keys) {
  if (!source) return '';
  if (typeof URLSearchParams !== 'undefined' && source instanceof URLSearchParams) {
    for (const key of keys) {
      const val = source.get(key);
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return '';
  }
  if (typeof source === 'object') {
    for (const key of keys) {
      const raw = source[key];
      if (Array.isArray(raw)) {
        const first = raw.find((item) => item !== null && item !== undefined && String(item).trim() !== '');
        if (first !== undefined) return String(first).trim();
      } else if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
        return String(raw).trim();
      }
    }
  }
  return '';
}

function cleanProspectText(val, maxLen) {
  if (typeof val !== 'string') return null;
  const cleaned = val.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : null;
}

/**
 * Validates and normalizes an organic room manager work email for custom mirror requests.
 * Rejects malformed addresses and the shared Club JAQK sample login address.
 */
export function normalizeProspectContactEmail(rawEmail) {
  if (typeof rawEmail !== 'string') return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (trimmed === 'demo@clubjaqk.com') return null;
  if (!JAQK_PROSPECT_EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Pure isomorphic parser extracting sanitized `jaqk_prospect_context` fields from
 * Next.js `router.query`, `URLSearchParams`, or a raw query string
 * (`?org=&city=&state=&venue=&venueId=&tables=&outreach=`).
 * Returns `null` when no valid prospect fields are present.
 */
export function extractProspectContextFromQuery(query) {
  if (!query) return null;

  let source = query;
  if (typeof query === 'string') {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const rawSearch = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1) : trimmed;
    const hashIdx = rawSearch.indexOf('#');
    const cleanSearch = hashIdx >= 0 ? rawSearch.slice(0, hashIdx) : rawSearch;
    if (!cleanSearch || typeof URLSearchParams === 'undefined') return null;
    source = new URLSearchParams(cleanSearch);
  } else if (typeof query !== 'object' || Array.isArray(query)) {
    return null;
  }

  const rawOutreach = readFirstQueryParam(source, ['outreach', 'outreachToken']);
  const outreachToken = JAQK_OUTREACH_TOKEN_RE.test(rawOutreach) ? rawOutreach : null;

  const organizationName = cleanProspectText(
    readFirstQueryParam(source, ['org', 'organizationName']),
    140,
  );
  const city = cleanProspectText(readFirstQueryParam(source, ['city']), 80);

  const rawState = readFirstQueryParam(source, ['state']).toUpperCase();
  const state = /^[A-Z]{2}$/.test(rawState) ? rawState : null;

  const rawVenueIdStr = readFirstQueryParam(source, ['venueId', 'venue_id']);
  const parsedVenueId = rawVenueIdStr ? Number(rawVenueIdStr) : NaN;
  const venueId =
    Number.isInteger(parsedVenueId) && parsedVenueId > 0 ? parsedVenueId : null;

  const venueSlug = cleanProspectText(
    readFirstQueryParam(source, ['venue', 'venueSlug']),
    120,
  );

  const rawTablesStr = readFirstQueryParam(source, ['tables', 'pokerTables']);
  const parsedTables = rawTablesStr ? Number(rawTablesStr) : NaN;
  const pokerTables =
    Number.isFinite(parsedTables) && parsedTables >= 1
      ? Math.min(300, Math.round(parsedTables))
      : null;

  const vertical =
    cleanProspectText(readFirstQueryParam(source, ['vertical']), 40) || 'poker_clubs';

  if (
    !outreachToken
    && !organizationName
    && !city
    && !state
    && !venueId
    && !venueSlug
    && !pokerTables
  ) {
    return null;
  }

  return {
    outreachToken,
    organizationName,
    city,
    state,
    venueId,
    venueSlug,
    pokerTables,
    vertical,
  };
}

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
