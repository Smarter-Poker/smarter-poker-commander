/**
 * Club JAQK 24/7 Sample Sandbox - Client-Safe Isomorphic Prospect & Surface Helpers
 *
 * Pure browser + Node ESM module (zero Node built-in imports, zero server/DB dependencies)
 * so client pages (`pages/commander/demo.js`) and UI components
 * (`src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx`) never pull
 * server-only modules into webpack client chunks.
 */

export const PROSPECT_CONTEXT_SESSION_KEY = 'jaqk_prospect_context';
export const GM_TOUR_SESSION_KEY = 'jaqk_gm_tour_v1';
export const JAQK_OUTREACH_COOKIE_NAME = 'sp_jaqk_outreach';
export const JAQK_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const REGISTER_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{20,40}$/i;
export const JAQK_PROSPECT_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z0-9-]{2,}$/i;

/** The player site's origins. Commander pages are proxied onto them. */
const PLAYER_SITE_HOSTS = new Set(['smarter.poker', 'www.smarter.poker']);
const COMMANDER_ORIGIN = 'https://commander.smarter.poker';

/**
 * Where the demo has to run instead, or null when it may run here.
 *
 * The demo signs itself in, and on smarter.poker its login lands in the same
 * localStorage key ('smarter-poker-auth') as the player's own. Opening it there
 * signed a paying VIP out and left them on the Hub as the demo account
 * (2026-12-31). commander.smarter.poker keeps its own storage.
 *
 * Pass `surface` only when the visitor picked one: it replaces the query's.
 */
export function demoUrlOffPlayerSite(location, surface = null) {
  const host = String(location?.hostname || '').toLowerCase();
  if (!PLAYER_SITE_HOSTS.has(host)) return null;
  const params = new URLSearchParams(location.search || '');
  if (typeof surface === 'string' && surface) {
    params.set('surface', surface);
    params.delete('next');
    params.delete('manual');
  }
  const query = params.toString();
  return `${COMMANDER_ORIGIN}/commander/demo${query ? `?${query}` : ''}`;
}

export const JAQK_GM_TOUR_STEPS = Object.freeze([
  { key: 'waitlist', label: 'Waitlist Desk', path: '/commander/waitlist/desk' },
  { key: 'tournaments', label: 'Tournaments', path: '/commander/tournaments' },
  { key: 'displays', label: 'Lobby TV', path: '/commander/displays' },
  { key: 'trial', label: 'Start Free Trial', isCta: true },
]);

const GM_TOUR_TRACKABLE_KEYS = Object.freeze(['waitlist', 'tournaments', 'displays']);

const VALID_US_STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
]);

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

export function readOutreachCookieToken(cookieSource = null) {
  const rawCookie =
    typeof cookieSource === 'string'
      ? cookieSource
      : typeof document !== 'undefined' && typeof document.cookie === 'string'
        ? document.cookie
        : '';
  if (!rawCookie) return '';
  const parts = rawCookie.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx < 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== JAQK_OUTREACH_COOKIE_NAME) continue;
    let val = part.slice(eqIdx + 1).trim();
    try {
      val = decodeURIComponent(val);
    } catch {
      /* keep raw value */
    }
    if (JAQK_OUTREACH_TOKEN_RE.test(val)) {
      return val;
    }
  }
  return '';
}

export function sanitizeProspectContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawToken = typeof raw.outreachToken === 'string' ? raw.outreachToken.trim() : '';
  const outreachToken = JAQK_OUTREACH_TOKEN_RE.test(rawToken) ? rawToken : null;
  const organizationName =
    typeof raw.organizationName === 'string' && raw.organizationName.trim()
      ? raw.organizationName.trim().slice(0, 140)
      : null;
  const city =
    typeof raw.city === 'string' && raw.city.trim() ? raw.city.trim().slice(0, 80) : null;
  const rawState = typeof raw.state === 'string' ? raw.state.trim().toUpperCase() : '';
  const state = /^[A-Z]{2}$/.test(rawState) ? rawState : null;
  const rawVenueId = Number(raw.venueId);
  const venueId = Number.isInteger(rawVenueId) && rawVenueId > 0 ? rawVenueId : null;
  const venueSlug =
    typeof raw.venueSlug === 'string' && raw.venueSlug.trim()
      ? raw.venueSlug.trim().slice(0, 120)
      : null;
  const rawTables = Number(raw.pokerTables);
  const pokerTables =
    Number.isFinite(rawTables) && rawTables >= 1 ? Math.min(300, Math.round(rawTables)) : null;
  const vertical =
    typeof raw.vertical === 'string' && raw.vertical.trim()
      ? raw.vertical.trim().slice(0, 40)
      : 'poker_clubs';
  const exploredSurfaces = Array.isArray(raw.exploredSurfaces)
    ? mergeExploredDemoSurfaces(raw.exploredSurfaces, null, 12)
    : [];
  const mirrorRequested = raw.mirrorRequested === true;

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
    exploredSurfaces,
    ...(mirrorRequested ? { mirrorRequested: true } : {}),
  };
}

/**
 * Reads tab-isolated prospect context strictly from `window.sessionStorage`
 * (`jaqk_prospect_context`), falling back ONLY to the `sp_jaqk_outreach` cookie
 * when present on that browser's redirect. Never reads or writes `localStorage`.
 */
export function readTabProspectContext() {
  if (typeof window === 'undefined') return null;
  try {
    const rawJson = window.sessionStorage?.getItem(PROSPECT_CONTEXT_SESSION_KEY);
    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      const clean = sanitizeProspectContext(parsed);
      if (clean) return clean;
    }
  } catch {
    /* ignore restricted sessionStorage or malformed payload */
  }

  const cookieToken = readOutreachCookieToken();
  if (cookieToken) {
    return sanitizeProspectContext({ outreachToken: cookieToken });
  }
  return null;
}

/**
 * Persists tab-isolated prospect context strictly into `window.sessionStorage`
 * (`jaqk_prospect_context`) with zero `localStorage` or cross-visitor bleed.
 */
export function saveTabProspectContext(ctx) {
  const existing = typeof window !== 'undefined' ? readTabProspectContext() : null;
  const incomingToken =
    typeof ctx?.outreachToken === 'string' && JAQK_OUTREACH_TOKEN_RE.test(ctx.outreachToken.trim())
      ? ctx.outreachToken.trim()
      : null;
  const isDifferentProspect =
    Boolean(incomingToken && existing?.outreachToken && incomingToken !== existing.outreachToken);
  const base = isDifferentProspect ? {} : existing || {};
  const merged = sanitizeProspectContext({
    ...base,
    ...(ctx && typeof ctx === 'object' ? ctx : {}),
    exploredSurfaces: mergeExploredDemoSurfaces(
      [
        ...(Array.isArray(base.exploredSurfaces) ? base.exploredSurfaces : []),
        ...(Array.isArray(ctx?.exploredSurfaces) ? ctx.exploredSurfaces : []),
      ],
      null,
      12,
    ),
  });

  if (typeof window !== 'undefined' && merged) {
    try {
      window.sessionStorage?.setItem(PROSPECT_CONTEXT_SESSION_KEY, JSON.stringify(merged));
    } catch {
      /* ignore sessionStorage quota/restriction */
    }
  }
  return merged;
}

/**
 * Maps a `/commander/*` route or surface key to one of the 3 interactive
 * GM Tour exploration step keys (`'waitlist'`, `'tournaments'`, `'displays'`).
 */
export function resolveGmTourStepKey(rawPathname) {
  if (!rawPathname || typeof rawPathname !== 'string') return null;
  const cleaned = rawPathname.split('?')[0].split('#')[0].trim().toLowerCase();
  if (!cleaned) return null;

  if (cleaned === 'waitlist' || cleaned === 'desk' || cleaned.startsWith('/commander/waitlist')) {
    return 'waitlist';
  }
  if (
    cleaned === 'tournaments'
    || cleaned === 'clock'
    || cleaned === 'controls'
    || cleaned.startsWith('/commander/tournament')
    || cleaned.startsWith('/commander/td')
  ) {
    return 'tournaments';
  }
  if (
    cleaned === 'displays'
    || cleaned === 'tv'
    || cleaned === '/commander/tv'
    || cleaned.startsWith('/commander/displays')
  ) {
    return 'displays';
  }
  return null;
}

function normalizeVisitedTourKeys(rawList) {
  const seen = new Set();
  const visited = [];
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      const key = typeof entry === 'string' ? resolveGmTourStepKey(entry) : null;
      if (key && GM_TOUR_TRACKABLE_KEYS.includes(key) && !seen.has(key)) {
        seen.add(key);
        visited.push(key);
      }
    }
  }
  return visited;
}

/**
 * Reads per-tab 60-Second GM Tour progress strictly from `window.sessionStorage`
 * (`jaqk_gm_tour_v1`), returning `{ visited, completedCount, totalSteps, allExplored }`.
 */
export function readTabGmTourProgress() {
  let visited = [];
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage?.getItem(GM_TOUR_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.visited)
            ? parsed.visited
            : [];
        visited = normalizeVisitedTourKeys(list);
      }
    } catch {
      visited = [];
    }
  }
  return {
    visited,
    completedCount: visited.length,
    totalSteps: GM_TOUR_TRACKABLE_KEYS.length,
    allExplored: visited.length >= GM_TOUR_TRACKABLE_KEYS.length,
  };
}

/**
 * Marks a GM Tour step visited in per-tab `window.sessionStorage` (`jaqk_gm_tour_v1`)
 * whenever `pathname` matches Waitlist Desk, Tournaments, or Displays / Lobby TV.
 */
export function markTabGmTourStepVisited(pathname) {
  const current = readTabGmTourProgress();
  const stepKey = resolveGmTourStepKey(pathname);
  if (!stepKey || current.visited.includes(stepKey)) {
    return current;
  }

  const visited = [...current.visited, stepKey];
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.setItem(GM_TOUR_SESSION_KEY, JSON.stringify({ visited }));
    } catch {
      /* ignore sessionStorage quota/restriction */
    }
  }

  return {
    visited,
    completedCount: visited.length,
    totalSteps: GM_TOUR_TRACKABLE_KEYS.length,
    allExplored: visited.length >= GM_TOUR_TRACKABLE_KEYS.length,
  };
}

/**
 * Builds the 1-click self-serve 14-day Club trial registration URL
 * (`/commander/register?tier=club`) pre-filled with `venue_id`, `org`, `city`,
 * `state`, `tables`, and `outreach` (`ao_...`) when present.
 */
export function buildSelfServeTrialRegisterHref(ctx) {
  const params = new URLSearchParams();
  params.set('tier', 'club');

  if (ctx && typeof ctx === 'object' && !Array.isArray(ctx)) {
    const rawVenueId = Number(ctx.venueId ?? ctx.venue_id);
    if (Number.isInteger(rawVenueId) && rawVenueId > 0 && rawVenueId !== 1996) {
      params.set('venue_id', String(rawVenueId));
    }

    const org = cleanProspectText(
      typeof ctx.organizationName === 'string'
        ? ctx.organizationName
        : typeof ctx.org === 'string'
          ? ctx.org
          : '',
      120,
    );
    if (org) params.set('org', org);

    const city = cleanProspectText(typeof ctx.city === 'string' ? ctx.city : '', 80);
    if (city) params.set('city', city);

    const rawState = typeof ctx.state === 'string' ? ctx.state.trim().toUpperCase() : '';
    if (VALID_US_STATES.has(rawState)) {
      params.set('state', rawState);
    }

    const rawTables = Number(ctx.pokerTables ?? ctx.tables);
    if (Number.isFinite(rawTables) && rawTables >= 1) {
      params.set('tables', String(Math.min(300, Math.round(rawTables))));
    }

    const rawToken =
      typeof ctx.outreachToken === 'string'
        ? ctx.outreachToken.trim()
        : typeof ctx.outreach === 'string'
          ? ctx.outreach.trim()
          : '';
    if (JAQK_OUTREACH_TOKEN_RE.test(rawToken)) {
      params.set('outreach', rawToken);
    }
  }

  return `/commander/register?${params.toString()}`;
}

function sanitizeProspectWebsite(rawWebsite) {
  const cleaned = cleanProspectText(rawWebsite, 300);
  if (!cleaned) return '';
  if (/\s|[<>]/.test(cleaned)) return '';
  if (/^(?:javascript|data|vbscript|file):/i.test(cleaned)) return '';
  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(cleaned)) return cleaned;
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(cleaned)) {
    return `https://${cleaned}`;
  }
  return '';
}

/**
 * Resolves sanitized `/commander/register` venue pre-fill fields and `outreachToken`
 * from `router.query` with per-tab `readTabProspectContext()` fallback.
 */
export function resolveRegisterProspectPrefill(query = {}, tabCtx = null) {
  let source = query;
  if (typeof query === 'string') {
    const trimmed = query.trim();
    const rawSearch = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1) : trimmed;
    const hashIdx = rawSearch.indexOf('#');
    const cleanSearch = hashIdx >= 0 ? rawSearch.slice(0, hashIdx) : rawSearch;
    source =
      cleanSearch && typeof URLSearchParams !== 'undefined'
        ? new URLSearchParams(cleanSearch)
        : {};
  } else if (!query || typeof query !== 'object' || Array.isArray(query)) {
    source = {};
  }

  const rawQueryOutreach = readFirstQueryParam(source, ['outreach', 'outreachToken']);
  const queryOutreach = REGISTER_OUTREACH_TOKEN_RE.test(rawQueryOutreach) ? rawQueryOutreach : null;

  const cleanTab = sanitizeProspectContext(tabCtx);
  const tabOutreach =
    cleanTab?.outreachToken && REGISTER_OUTREACH_TOKEN_RE.test(cleanTab.outreachToken)
      ? cleanTab.outreachToken
      : null;

  const isDifferentProspect = Boolean(
    queryOutreach && tabOutreach && queryOutreach.toLowerCase() !== tabOutreach.toLowerCase(),
  );
  const fallback = isDifferentProspect ? null : cleanTab;
  const outreachToken = queryOutreach || (!rawQueryOutreach ? tabOutreach : null);

  const queryOrg = cleanProspectText(readFirstQueryParam(source, ['org', 'organizationName']), 120);
  const fallbackOrg = fallback?.organizationName ? cleanProspectText(fallback.organizationName, 120) : null;
  const name = queryOrg || fallbackOrg || '';

  const queryCity = cleanProspectText(readFirstQueryParam(source, ['city']), 80);
  const fallbackCity = fallback?.city ? cleanProspectText(fallback.city, 80) : null;
  const city = queryCity || fallbackCity || '';

  const rawQueryState = readFirstQueryParam(source, ['state']).toUpperCase();
  const queryState = VALID_US_STATES.has(rawQueryState) ? rawQueryState : '';
  const fallbackState = fallback?.state && VALID_US_STATES.has(fallback.state) ? fallback.state : '';
  const state = queryState || (!rawQueryState ? fallbackState : '');

  const rawQueryTablesStr = readFirstQueryParam(source, ['tables', 'pokerTables']);
  const parsedQueryTables = rawQueryTablesStr ? Number(rawQueryTablesStr) : NaN;
  const queryTables =
    rawQueryTablesStr !== ''
    && Number.isFinite(parsedQueryTables)
    && parsedQueryTables >= 1
    && parsedQueryTables <= 300
      ? String(Math.round(parsedQueryTables))
      : '';
  const fallbackTables =
    !rawQueryTablesStr
    && Number.isFinite(fallback?.pokerTables)
    && fallback.pokerTables >= 1
    && fallback.pokerTables <= 300
      ? String(Math.round(fallback.pokerTables))
      : '';
  const tables = queryTables || fallbackTables || '';

  const website = sanitizeProspectWebsite(readFirstQueryParam(source, ['website']));

  return {
    name,
    city,
    state,
    tables,
    website,
    outreachToken,
    hasClubPrefill: Boolean(name || city || state || tables || website),
  };
}
