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
export const SHIFT_TRYOUT_SESSION_KEY = 'sp_jaqk_shift_tryout_v1';
export const JAQK_OUTREACH_COOKIE_NAME = 'sp_jaqk_outreach';
export const JAQK_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const REGISTER_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const JAQK_PROSPECT_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z0-9-]{2,}$/i;

const REDACTED_JAQK_EMAILS = new Set([
  'demo@clubjaqk.com',
  'daniel@bekavactrading.com',
]);

const JAQK_DEMO_VENUE_ID = 1996;
const JAQK_DEMO_EMAIL_LOWER = 'demo@clubjaqk.com';
const JAQK_REAL_OWNER_EMAIL_LOWER = 'daniel@bekavactrading.com';

/**
 * True ONLY when `storage` holds an active Club JAQK 24/7 sample staff session
 * (`venue_id === 1996`, `demo@clubjaqk.com` / `is_demo === true` / `commander_demo_mode === 'jaqk'`).
 * Strictly returns `false` for the real Club JAQK owner (`daniel@bekavactrading.com`
 * or any non-demo `owner` role) and `false` for every other venue.
 */
export function isClubJaqkDemoBrowserSession(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try {
    const rawStaff = storage.getItem('commander_staff');
    if (!rawStaff) return false;
    const staff = JSON.parse(rawStaff);
    if (!staff || typeof staff !== 'object') return false;
    if (Number(staff.venue_id) !== JAQK_DEMO_VENUE_ID) return false;

    const email = String(staff.email || '').trim().toLowerCase();
    if (email === JAQK_REAL_OWNER_EMAIL_LOWER) return false;
    if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
      return false;
    }

    return Boolean(
      staff.is_demo === true
      || email === JAQK_DEMO_EMAIL_LOWER
      || storage.getItem('commander_demo_mode') === 'jaqk',
    );
  } catch {
    return false;
  }
}

/**
 * Releases walk-up kiosk confinement (`commander_kiosk_locked` + `commander_kiosk_device_token`)
 * when an operator or sample visitor explicitly completes an authenticated sign-in
 * via `/commander/demo`, `/commander/login`, or `/auth/sso`, preventing a leftover
 * kiosk lock flag in the same browser profile from immediately bouncing `/commander/dashboard`
 * back to `/commander/kiosk?lock=1` and scrubbing the newly minted staff session.
 */
export function releaseKioskConfinementOnSignIn(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  if (storage && typeof storage.removeItem === 'function') {
    try {
      storage.removeItem('commander_kiosk_locked');
      storage.removeItem('commander_kiosk_device_token');
      storage.removeItem('commander_kiosk_venue');
    } catch {
      /* ignore restricted storage */
    }
  }
  if (sessionStore && typeof sessionStore.removeItem === 'function') {
    try {
      sessionStore.removeItem('commander_kiosk_pin_handoff');
    } catch {
      /* ignore restricted storage */
    }
  }
}

/**
 * Clears walk-up kiosk confinement and stale Venue-1996 paired device tokens for
 * the shared Club JAQK 24/7 sample sandbox so exploring `/commander/kiosk`,
 * `/commander/dealer/[tableNumber]`, `/commander/tablet/[tableNumber]`, or
 * `/commander/player/[tableNumber]` never traps or signs out the demo browser.
 */
export function releaseDemoKioskAndDeviceLocks(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  releaseKioskConfinementOnSignIn(storage, sessionStore);
  if (!storage || typeof storage.getItem !== 'function') return;
  try {
    const rawMap = storage.getItem('commander_device_credentials');
    if (rawMap) {
      const parsed = JSON.parse(rawMap);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        let changed = false;
        for (const slotKey of Object.keys(parsed)) {
          if (slotKey.startsWith('1996:')) {
            delete parsed[slotKey];
            changed = true;
          }
        }
        if (changed) {
          if (Object.keys(parsed).length === 0) {
            storage.removeItem('commander_device_credentials');
          } else {
            storage.setItem('commander_device_credentials', JSON.stringify(parsed));
          }
        }
      }
    }
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      const removeKeys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (
          k
          && (
            k.startsWith('commander_device_credential:1996:')
            || k === 'commander_device_credential:1996'
          )
        ) {
          removeKeys.push(k);
        }
      }
      for (const k of removeKeys) {
        storage.removeItem(k);
      }
    }
  } catch {
    /* ignore restricted storage */
  }
}

const CHARITY_VERTICAL_RE = /\b(?:charity|charities|charity_nights|nonprofit|non-profit|fundraiser|501c3|fraternal)\b/i;
const CHARITY_ORG_KEYWORD_RE = /\b(?:charity|charities|elks|vfw|rotary|lions|foundation|legion|knights|kiwanis|eagles|moose|shriners|nonprofit|non-profit|fundraiser|benefit)\b/i;
const DEMO_SYNTHETIC_PHONE_RE = /^\+?1?555(?:900\d{4}|01\d{2,5})$/;
const DEFAULT_WORLD_HUB_ORIGIN = 'https://smarter.poker';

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
  if (REDACTED_JAQK_EMAILS.has(trimmed)) return null;
  if (!JAQK_PROSPECT_EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Validates and normalizes a US or international prospect phone number into E.164
 * while strictly rejecting Club JAQK synthetic `555900xxxx` / `55501xx` numbers.
 */
export function normalizeProspectCallbackPhone(rawPhone) {
  if (typeof rawPhone !== 'string' && typeof rawPhone !== 'number') return null;
  const trimmed = String(rawPhone).trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (/^0+$/.test(digits)) return null;

  let e164 = '';
  if (digits.length === 10) {
    if (digits[0] === '0' || digits[0] === '1') return null;
    e164 = `+1${digits}`;
  } else if (digits.length === 11 && digits.startsWith('1')) {
    if (digits[1] === '0' || digits[1] === '1') return null;
    e164 = `+${digits}`;
  } else if (trimmed.startsWith('+')) {
    e164 = `+${digits}`;
  } else {
    return null;
  }

  if (DEMO_SYNTHETIC_PHONE_RE.test(e164) || DEMO_SYNTHETIC_PHONE_RE.test(digits)) {
    return null;
  }
  return e164;
}

/**
 * Normalizes any prospect vertical label or charity organization hint into
 * canonical `'charity'` or `'poker_club'`.
 */
export function normalizeProspectVertical(rawVertical, orgName = '') {
  const v = typeof rawVertical === 'string' ? rawVertical.trim().toLowerCase() : '';
  const org = typeof orgName === 'string' ? orgName.trim() : '';
  if ((v && CHARITY_VERTICAL_RE.test(v)) || (org && CHARITY_ORG_KEYWORD_RE.test(org))) {
    return 'charity';
  }
  return 'poker_club';
}

function parseProspectTableCountNumber(rawTables) {
  if (typeof rawTables === 'number' && Number.isFinite(rawTables) && rawTables > 0) {
    return Math.min(300, Math.round(rawTables));
  }
  if (typeof rawTables !== 'string') return NaN;
  const trimmed = rawTables.trim();
  if (!trimmed) return NaN;
  const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
  if (rangeMatch) {
    const low = Number(rangeMatch[1]);
    const high = Number(rangeMatch[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && high >= low) {
      return Math.round((low + high) / 2);
    }
  }
  const plusMatch = trimmed.match(/^(\d+)\s*\+$/);
  if (plusMatch) {
    const base = Number(plusMatch[1]);
    if (Number.isFinite(base) && base > 0) return Math.min(300, base);
  }
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && numeric > 0 ? Math.min(300, Math.round(numeric)) : NaN;
}

/**
 * Maps a numeric table count into `onboarding.js` `<select name="tableCount">` range values.
 */
export function mapTablesToOnboardingRange(rawTables) {
  if (typeof rawTables === 'string') {
    const t = rawTables.trim();
    if (['1-5', '6-10', '11-20', '21-40', '40+'].includes(t)) return t;
  }
  const count = parseProspectTableCountNumber(rawTables);
  if (!Number.isFinite(count) || count < 1) return '';
  if (count <= 5) return '1-5';
  if (count <= 10) return '6-10';
  if (count <= 20) return '11-20';
  if (count <= 40) return '21-40';
  return '40+';
}

/**
 * Pure isomorphic mapper returning the best-fit `ROOM_STARTER_BLUEPRINTS` key in `onboarding.js`:
 *   - Charity / nonprofit prospects (`charity` / `elks` / `vfw` / `rotary` / `lions` / `foundation`)
 *     or small `< 6`-table rooms -> `'social_club_6'`
 *   - `6-15` table clubs -> `'texas_club_18'`
 *   - `16+` table card rooms -> `'casino_room_40'`
 */
export function resolveStarterBlueprintKey({ vertical = '', tables = null, orgName = '' } = {}) {
  if (normalizeProspectVertical(vertical, orgName) === 'charity') {
    return 'social_club_6';
  }
  const count = parseProspectTableCountNumber(tables);
  if (!Number.isFinite(count) || count < 6) {
    return 'social_club_6';
  }
  if (count <= 15) {
    return 'texas_club_18';
  }
  return 'casino_room_40';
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

  const rawOutreach = readFirstQueryParam(source, ['outreach', 'outreachToken', 'trackingToken', 'tracking_token']);
  const outreachToken = JAQK_OUTREACH_TOKEN_RE.test(rawOutreach) ? rawOutreach : null;

  const organizationName = cleanProspectText(
    readFirstQueryParam(source, ['org', 'venue_name', 'venueName', 'organizationName', 'organization_name']),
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

export const JAQK_SHIFT_TRYOUT_SURFACES = Object.freeze([
  'shift_step_1_waitlist',
  'shift_step_2_clock',
  'shift_step_3_completed',
]);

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
  'trial_started',
  'roi_modeled',
  'callback_requested',
  'setup_call_booked',
  'shift_step_1_waitlist',
  'shift_step_2_clock',
  'shift_step_3_completed',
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
  if (
    cleaned === 'trial_started'
    || cleaned === 'register'
    || cleaned === 'onboarding'
    || cleaned.startsWith('/commander/register')
    || cleaned.startsWith('/commander/onboarding')
  ) {
    return 'trial_started';
  }
  if (cleaned === 'roi_modeled' || cleaned === 'roi') {
    return 'roi_modeled';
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
 * `state`, `tables`, `vertical`, `email`, and `outreach` (`ao_...`) when present.
 */
export function buildSelfServeTrialRegisterHref(ctx) {
  const params = new URLSearchParams();
  const explicitTier =
    ctx && typeof ctx === 'object' && !Array.isArray(ctx) && typeof ctx.tier === 'string'
      ? ctx.tier.trim().toLowerCase()
      : '';
  params.set(
    'tier',
    explicitTier === 'charity' || explicitTier === 'home_game' || explicitTier === 'club'
      ? explicitTier
      : 'club',
  );

  let resolvedToken = '';

  if (ctx && typeof ctx === 'object' && !Array.isArray(ctx)) {
    const rawVenueId = Number(ctx.venueId ?? ctx.venue_id);
    if (Number.isInteger(rawVenueId) && rawVenueId > 0 && rawVenueId !== 1996) {
      params.set('venue_id', String(rawVenueId));
    }

    const rawOrgSource =
      typeof ctx.organizationName === 'string' && ctx.organizationName.trim()
        ? ctx.organizationName
        : typeof ctx.organization_name === 'string' && ctx.organization_name.trim()
          ? ctx.organization_name
          : typeof ctx.org === 'string' && ctx.org.trim()
            ? ctx.org
            : typeof ctx.venue_name === 'string' && ctx.venue_name.trim()
              ? ctx.venue_name
              : typeof ctx.venueName === 'string' && ctx.venueName.trim()
                ? ctx.venueName
                : '';
    const org = cleanProspectText(rawOrgSource, 120);
    if (org) params.set('org', org);

    const city = cleanProspectText(typeof ctx.city === 'string' ? ctx.city : '', 80);
    if (city) params.set('city', city);

    const rawState = typeof ctx.state === 'string' ? ctx.state.trim().toUpperCase() : '';
    if (VALID_US_STATES.has(rawState)) {
      params.set('state', rawState);
    }

    const rawTables = Number(
      ctx.pokerTables ?? ctx.poker_tables ?? ctx.tables ?? ctx.tableCount ?? ctx.table_count,
    );
    if (Number.isFinite(rawTables) && rawTables >= 1) {
      params.set('tables', String(Math.min(300, Math.round(rawTables))));
    }

    if (typeof ctx.vertical === 'string' && ctx.vertical.trim()) {
      params.set('vertical', normalizeProspectVertical(ctx.vertical, org || ''));
    }

    const rawEmailSource =
      ctx.email ?? ctx.contactEmail ?? ctx.prospectEmail ?? ctx.prospect_email ?? ctx.ownerEmail;
    const cleanEmail = normalizeProspectContactEmail(rawEmailSource);
    if (cleanEmail) {
      params.set('email', cleanEmail);
    }

    const rawToken =
      typeof ctx.outreachToken === 'string' && ctx.outreachToken.trim()
        ? ctx.outreachToken.trim()
        : typeof ctx.outreach === 'string' && ctx.outreach.trim()
          ? ctx.outreach.trim()
          : typeof ctx.trackingToken === 'string' && ctx.trackingToken.trim()
            ? ctx.trackingToken.trim()
            : typeof ctx.tracking_token === 'string' && ctx.tracking_token.trim()
              ? ctx.tracking_token.trim()
              : '';
    if (JAQK_OUTREACH_TOKEN_RE.test(rawToken)) {
      resolvedToken = rawToken;
    } else if (!rawToken && typeof ctx.cookie === 'string') {
      resolvedToken = readOutreachCookieToken(ctx.cookie);
    }
  }

  if (!resolvedToken) {
    const cookieFallback = readOutreachCookieToken();
    if (JAQK_OUTREACH_TOKEN_RE.test(cookieFallback)) {
      resolvedToken = cookieFallback;
    }
  }

  if (resolvedToken) {
    params.set('outreach', resolvedToken);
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

  const rawQueryOutreach = readFirstQueryParam(source, [
    'outreach',
    'outreachToken',
    'trackingToken',
    'tracking_token',
  ]);
  const queryOutreach = REGISTER_OUTREACH_TOKEN_RE.test(rawQueryOutreach) ? rawQueryOutreach : null;

  const cleanTab = sanitizeProspectContext(tabCtx);
  const tabOutreach =
    cleanTab?.outreachToken && REGISTER_OUTREACH_TOKEN_RE.test(cleanTab.outreachToken)
      ? cleanTab.outreachToken
      : null;

  const cookieOutreachRaw = readOutreachCookieToken();
  const cookieOutreach =
    cookieOutreachRaw && REGISTER_OUTREACH_TOKEN_RE.test(cookieOutreachRaw)
      ? cookieOutreachRaw
      : null;

  const isDifferentProspect = Boolean(
    queryOutreach && tabOutreach && queryOutreach.toLowerCase() !== tabOutreach.toLowerCase(),
  );
  const fallback = isDifferentProspect ? null : cleanTab;
  const outreachToken =
    queryOutreach || (!rawQueryOutreach ? tabOutreach || cookieOutreach : null);

  const queryOrg = cleanProspectText(
    readFirstQueryParam(source, ['org', 'venue_name', 'venueName', 'organizationName', 'organization_name']),
    120,
  );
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

const VALID_BLUEPRINT_KEYS = new Set([
  'social_club_6',
  'texas_club_18',
  'casino_room_40',
]);

/**
 * Resolves full zero-touch pre-fill context for `/commander/register` and
 * `/commander/onboarding`, hydrating `name`, `city`, `state`, `tables`,
 * `tableCountRange`, `venueId`, `vertical`, `email`, `phone`, `website`,
 * `outreachToken`, and best-fit `blueprintKey` from URL query params,
 * `readTabProspectContext()`, or `readOutreachCookieToken()`.
 */
export function resolveTrialFastTrackPrefill(query = {}, tabCtx = null, cookieSource = null) {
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

  const base = resolveRegisterProspectPrefill(source, tabCtx);
  const rawQueryOutreach = readFirstQueryParam(source, [
    'outreach',
    'outreachToken',
    'trackingToken',
    'tracking_token',
  ]);
  const explicitCookieToken =
    typeof cookieSource === 'string' ? readOutreachCookieToken(cookieSource) : '';
  const outreachToken =
    base.outreachToken
    || (!rawQueryOutreach && REGISTER_OUTREACH_TOKEN_RE.test(explicitCookieToken)
      ? explicitCookieToken
      : null);

  const cleanTab = sanitizeProspectContext(tabCtx);
  const isDifferentProspect = Boolean(
    base.outreachToken
      && cleanTab?.outreachToken
      && base.outreachToken.toLowerCase() !== cleanTab.outreachToken.toLowerCase(),
  );
  const fallback = isDifferentProspect ? null : cleanTab;

  const rawQueryVenueIdStr = readFirstQueryParam(source, ['venue_id', 'venueId']);
  const parsedQueryVenueId = rawQueryVenueIdStr ? Number(rawQueryVenueIdStr) : NaN;
  const queryVenueId =
    Number.isInteger(parsedQueryVenueId) && parsedQueryVenueId > 0 && parsedQueryVenueId !== 1996
      ? parsedQueryVenueId
      : null;
  const fallbackVenueId =
    !rawQueryVenueIdStr
    && Number.isInteger(fallback?.venueId)
    && fallback.venueId > 0
    && fallback.venueId !== 1996
      ? fallback.venueId
      : null;
  const venueId = queryVenueId || fallbackVenueId || null;

  const rawVertical =
    readFirstQueryParam(source, ['vertical']) || (fallback?.vertical ? String(fallback.vertical) : '');
  const vertical = normalizeProspectVertical(rawVertical, base.name);

  const email = normalizeProspectContactEmail(readFirstQueryParam(source, ['email', 'contactEmail'])) || '';
  const phone = normalizeProspectCallbackPhone(readFirstQueryParam(source, ['phone', 'contactPhone'])) || '';

  const rawBlueprint = readFirstQueryParam(source, ['blueprint', 'blueprintKey']);
  const blueprintKey = VALID_BLUEPRINT_KEYS.has(rawBlueprint)
    ? rawBlueprint
    : resolveStarterBlueprintKey({
        vertical: rawVertical || vertical,
        tables: base.tables || readFirstQueryParam(source, ['tables', 'tableCount']),
        orgName: base.name,
      });

  const tableCountRange = mapTablesToOnboardingRange(
    base.tables || readFirstQueryParam(source, ['tableCount', 'tables']),
  );

  return {
    ...base,
    outreachToken,
    venueId,
    vertical,
    email,
    phone,
    tableCountRange,
    blueprintKey,
    hasContactPrefill: Boolean(email || phone),
    hasBlueprintContext: Boolean(
      VALID_BLUEPRINT_KEYS.has(rawBlueprint)
      || base.hasClubPrefill
      || rawVertical
      || outreachToken
      || venueId,
    ),
  };
}

function scrubPiiFromOrgName(rawOrgName) {
  const cleaned = cleanProspectText(rawOrgName, 140);
  if (!cleaned) return null;
  const withoutEmails = cleaned.replace(/[^\s@<>]+@[^\s@<>]+\.[a-z0-9-]{2,}/gi, ' ');
  const withoutPhones = withoutEmails.replace(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, ' ');
  const normalized = withoutPhones.replace(/\s+/g, ' ').trim().slice(0, 120);
  return normalized || null;
}

/**
 * Fires a fault-isolated (2.5s timeout, non-blocking) `POST https://smarter.poker/api/growth/capture`
 * (`action: 'record_demo_engagement'`, `surface: 'trial_started'`) when a prospect submits
 * `/commander/register` or `/commander/onboarding` with an outreach attribution token.
 * Never writes directly to World Hub's `growth_*` tables and never throws or leaks PII.
 */
export async function notifyWorldHubTrialStarted({
  outreachToken = null,
  organizationName = '',
  surface = 'trial_started',
  cookieSource = null,
  hubOrigin = DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = typeof globalThis !== 'undefined' ? globalThis.fetch : null,
  timeoutMs = 2500,
} = {}) {
  const rawPassed = typeof outreachToken === 'string' ? outreachToken.trim() : '';
  const resolvedToken = rawPassed
    ? (JAQK_OUTREACH_TOKEN_RE.test(rawPassed) ? rawPassed : '')
    : readOutreachCookieToken(cookieSource);

  if (!resolvedToken || !JAQK_OUTREACH_TOKEN_RE.test(resolvedToken) || typeof fetchImpl !== 'function') {
    return { ok: false, skipped: true };
  }

  const surfaceKey = resolveJaqkDemoSurfaceKey(surface, 'trial_started') || 'trial_started';
  const cleanOrg = scrubPiiFromOrgName(organizationName);
  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const browserOrigin =
    typeof window !== 'undefined' && typeof window?.location?.origin === 'string'
      ? window.location.origin.replace(/\/+$/, '')
      : '';
  const isCrossOriginBrowser = Boolean(browserOrigin && browserOrigin !== cleanOrigin);
  const endpoint = isCrossOriginBrowser
    ? '/api/commander/demo/jaqk-heartbeat'
    : `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'record_demo_engagement',
        outreachToken: resolvedToken,
        surface: surfaceKey,
        ...(cleanOrg ? { organizationName: cleanOrg } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!response || !response.ok) {
      return { ok: false };
    }
    const data = await response.json().catch(() => null);
    return { ok: Boolean(data && data.ok !== false), surface: surfaceKey };
  } catch {
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
