/**
 * Club JAQK 24/7 Universal `?demo=jaqk` Deep-Link Auto-Sign-In & Persona Helper
 *
 * Lazy-loaded ONLY when `?demo=jaqk` (or a fresh single-hop `jaqk_dl` marker)
 * is present so staff First-Load JS budgets pay zero bytes on normal visits.
 *
 * Security & Isolation Guarantees:
 *   1. Open-redirect & loop guard (`sanitizeJaqkNextPath`): allows ONLY internal
 *      `/commander/...` paths (`!startsWith('//')`), blocks `/commander/login` and
 *      `/commander/demo`, strips `demo=jaqk` so landing never loops, and falls
 *      back to `/commander/dashboard`.
 *   2. Real-owner protection (`shouldBlockRealOwnerHijack`): never hijacks an
 *      active `daniel@bekavactrading.com` or real venue owner session when
 *      `?demo=jaqk` was not explicitly requested.
 *   3. Player-site isolation: on `smarter.poker` / `www.smarter.poker`, hops to
 *      `https://commander.smarter.poker/commander/demo?fast=1&next=...` so a
 *      player's World Hub localStorage session is never overwritten.
 *   4. Single staff-session authority (Law 3.3): completes login strictly via
 *      `completeCommanderLogin` from `src/lib/commander/staffSession`.
 */
import {
  completeCommanderLogin,
  isStaffSessionHealthy,
  readStaffSession,
} from './staffSession';
import {
  JAQK_OUTREACH_TOKEN_RE,
  PROSPECT_CONTEXT_SESSION_KEY,
  extractProspectContextFromQuery,
  readOutreachCookieToken,
  readTabProspectContext,
  releaseDemoKioskAndDeviceLocks,
  resolveJaqkDemoSurfaceKey,
  saveTabProspectContext,
} from './clubJaqkDemoProspect';
import {
  isClubJaqkDemoBrowserSession,
  syncClubJaqkBrowserResetEpoch,
} from './clubJaqkDemoSession';

export const JAQK_DEEPLINK_SHORT_KEY = 'jaqk_dl';
export const JAQK_DEMO_ROLE_SESSION_KEY = 'jaqk_demo_role_v1';
export const JAQK_DEEPLINK_TTL_MS = 30 * 1000;

const JAQK_REAL_OWNER_EMAIL = 'daniel@bekavactrading.com';
const PLAYER_SITE_HOSTS = new Set(['smarter.poker', 'www.smarter.poker']);
const COMMANDER_ORIGIN = 'https://commander.smarter.poker';

export const JAQK_ROLE_PERSONAS = Object.freeze([
  Object.freeze({
    id: 'owner',
    label: 'Owner / GM',
    actionLabel: 'Preview 80mm Z-Tape',
    actionKind: 'preview_ztape',
    priorityHrefs: Object.freeze([
      '/commander/dashboard',
      '/commander/cashier',
      '/commander/tables',
      '/commander/tournaments',
    ]),
  }),
  Object.freeze({
    id: 'floor',
    label: 'Floor / Brush',
    actionLabel: 'Inspect Must-Move',
    actionKind: 'navigate',
    actionHref: '/commander/must-move',
    priorityHrefs: Object.freeze([
      '/commander/waitlist/desk',
      '/commander/tables',
      '/commander/displays/waitlist',
      '/commander/table-tablets',
    ]),
  }),
  Object.freeze({
    id: 'td',
    label: 'Tournament Director',
    actionLabel: 'Open Live Clock TV',
    actionKind: 'clock_tv',
    priorityHrefs: Object.freeze([
      '/commander/tournaments',
      '__td_console__',
      '__clock_tv__',
      '/commander/displays/waitlist',
    ]),
  }),
  Object.freeze({
    id: 'cashier',
    label: 'Cashier Cage',
    actionLabel: 'Preview Member Card',
    actionKind: 'preview_member_card',
    priorityHrefs: Object.freeze([
      '/commander/cashier',
      '/commander/kiosk',
      '/commander/tournaments',
      '/commander/dashboard',
    ]),
  }),
  Object.freeze({
    id: 'tablets',
    label: 'Table iPad & TVs',
    actionLabel: 'Open Table 1 iPad',
    actionKind: 'navigate',
    actionHref: '/commander/tablet/1',
    priorityHrefs: Object.freeze([
      '/commander/table-tablets',
      '/commander/displays/waitlist',
      '__clock_tv__',
      '/commander/kiosk',
    ]),
  }),
]);

const ROLE_ALIAS_MAP = Object.freeze({
  owner: 'owner',
  gm: 'owner',
  general_manager: 'owner',
  admin: 'owner',
  manager: 'owner',
  floor: 'floor',
  brush: 'floor',
  desk: 'floor',
  host: 'floor',
  waitlist: 'floor',
  td: 'td',
  tournament: 'td',
  tournaments: 'td',
  tournament_director: 'td',
  director: 'td',
  clock: 'td',
  cashier: 'cashier',
  cage: 'cashier',
  vault: 'cashier',
  tablets: 'tablets',
  tablet: 'tablets',
  ipad: 'tablets',
  tv: 'tablets',
  tvs: 'tablets',
  displays: 'tablets',
  dealer: 'tablets',
});

export function normalizeJaqkRolePersona(rawRole, fallback = 'owner') {
  if (typeof rawRole !== 'string') return fallback;
  const key = rawRole.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return fallback;
  return ROLE_ALIAS_MAP[key] || fallback;
}

export function getJaqkRolePersonaConfig(roleId) {
  const norm = normalizeJaqkRolePersona(roleId, 'owner');
  return JAQK_ROLE_PERSONAS.find((p) => p.id === norm) || JAQK_ROLE_PERSONAS[0];
}

export function readTabJaqkDemoRole(
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  if (!sessionStore || typeof sessionStore.getItem !== 'function') return 'owner';
  try {
    const saved = sessionStore.getItem(JAQK_DEMO_ROLE_SESSION_KEY);
    return normalizeJaqkRolePersona(saved || '', 'owner');
  } catch {
    return 'owner';
  }
}

export function saveTabJaqkDemoRole(
  rawRole,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  const normalized = normalizeJaqkRolePersona(rawRole, 'owner');
  if (sessionStore && typeof sessionStore.setItem === 'function') {
    try {
      sessionStore.setItem(JAQK_DEMO_ROLE_SESSION_KEY, normalized);
    } catch {
      /* ignore sessionStorage restriction */
    }
  }
  return normalized;
}

function extractQueryString(urlOrSearch) {
  if (typeof urlOrSearch !== 'string') return '';
  const hashStripped = urlOrSearch.split('#')[0];
  const qIdx = hashStripped.indexOf('?');
  if (qIdx >= 0) return hashStripped.slice(qIdx + 1);
  if (hashStripped.startsWith('/')) return '';
  return hashStripped;
}

export function hasExplicitJaqkDemoParam(source) {
  if (!source) return false;
  if (typeof URLSearchParams !== 'undefined' && source instanceof URLSearchParams) {
    return String(source.get('demo') || '').trim().toLowerCase() === 'jaqk';
  }
  if (typeof source === 'string') {
    const qs = extractQueryString(source);
    if (!qs) return false;
    try {
      const params = new URLSearchParams(qs);
      return String(params.get('demo') || '').trim().toLowerCase() === 'jaqk';
    } catch {
      return /(?:^|&)demo=jaqk(?:&|$)/i.test(qs);
    }
  }
  if (typeof source === 'object' && !Array.isArray(source)) {
    const raw = Array.isArray(source.demo) ? source.demo[0] : source.demo;
    return String(raw || '').trim().toLowerCase() === 'jaqk';
  }
  return false;
}

const SURFACE_SHORTCUT_MAP = Object.freeze({
  dashboard: '/commander/dashboard',
  menu: '/commander/dashboard',
  waitlist: '/commander/waitlist/desk',
  desk: '/commander/waitlist/desk',
  tables: '/commander/tables',
  cash: '/commander/tables',
  tournaments: '/commander/tournaments',
  clock: '/commander/tournament-controls',
  controls: '/commander/tournament-controls',
  tv: '/commander/displays/waitlist',
  displays: '/commander/displays',
  ipad: '/commander/table-tablets',
  tablets: '/commander/table-tablets',
  cashier: '/commander/cashier',
  kiosk: '/commander/kiosk',
});

export function resolveDemoSurfaceTarget(rawTarget) {
  if (!rawTarget || typeof rawTarget !== 'string') return null;
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;
  const mapped = SURFACE_SHORTCUT_MAP[trimmed.toLowerCase()] || trimmed;
  return sanitizeJaqkNextPath(mapped, null);
}

/**
 * Sanitizes a `?next=` / `?surface=` or deep-link path strictly to an internal
 * `/commander/...` route (never `//`, never external origin, never `/commander/login`
 * or `/commander/demo`) and strips `demo=jaqk` so the destination never loops.
 */
export function sanitizeJaqkNextPath(rawNext, fallback = '/commander/dashboard') {
  if (typeof rawNext !== 'string') return fallback;
  const trimmed = rawNext.trim();
  if (!trimmed) return fallback;
  if (/[\u0000-\u001F\u007F\\]/.test(trimmed)) return fallback;
  if (trimmed.startsWith('//')) return fallback;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return fallback;

  let parsed;
  try {
    parsed = new URL(trimmed, 'https://commander.local');
  } catch {
    return fallback;
  }
  if (parsed.origin !== 'https://commander.local') return fallback;

  let pathname = parsed.pathname.replace(/\/{2,}/g, '/');
  if (pathname === '/commander' || pathname === '/commander/') {
    pathname = '/commander/dashboard';
  }
  if (!pathname.startsWith('/commander/')) return fallback;

  const lowerPath = pathname.toLowerCase();
  if (
    lowerPath === '/commander/login'
    || lowerPath.startsWith('/commander/login/')
    || lowerPath === '/commander/demo'
    || lowerPath.startsWith('/commander/demo/')
  ) {
    return fallback;
  }

  const cleanParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    if (k.toLowerCase() === 'demo' && String(v || '').trim().toLowerCase() === 'jaqk') {
      continue;
    }
    cleanParams.append(k, v);
  }

  const qs = cleanParams.toString();
  const hash = parsed.hash && !/javascript:/i.test(parsed.hash) ? parsed.hash : '';
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}

export function shouldBlockRealOwnerHijack({
  staff = typeof window !== 'undefined' ? readStaffSession() : null,
  explicitDemoRequested = false,
} = {}) {
  if (!staff || typeof staff !== 'object') return false;
  const email = String(staff.email || '').trim().toLowerCase();
  if (email === JAQK_REAL_OWNER_EMAIL) {
    return true;
  }
  const isHealthyRealOwner =
    String(staff.role || '').trim().toLowerCase() === 'owner'
    && staff.is_demo !== true
    && isStaffSessionHealthy(staff);

  if (isHealthyRealOwner && !explicitDemoRequested) {
    return true;
  }
  return false;
}

export function capturePendingJaqkDeepLink(
  rawUrl,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
  nowMs = Date.now(),
) {
  if (!sessionStore || typeof sessionStore.setItem !== 'function') return false;
  if (typeof rawUrl !== 'string' || !hasExplicitJaqkDemoParam(rawUrl)) return false;
  try {
    sessionStore.setItem(JAQK_DEEPLINK_SHORT_KEY, JSON.stringify({ u: rawUrl, t: nowMs }));
    return true;
  } catch {
    return false;
  }
}

export function peekPendingJaqkDeepLink(
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
  nowMs = Date.now(),
) {
  if (!sessionStore || typeof sessionStore.getItem !== 'function') return null;
  let raw = null;
  try {
    raw = sessionStore.getItem(JAQK_DEEPLINK_SHORT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.u === 'string') {
      const age = nowMs - Number(parsed.t || 0);
      if (!Number.isFinite(age) || age < -5000 || age > JAQK_DEEPLINK_TTL_MS) {
        clearPendingJaqkDeepLink(sessionStore);
        return null;
      }
      return hasExplicitJaqkDemoParam(parsed.u) ? parsed.u : null;
    }
  } catch {
    if (hasExplicitJaqkDemoParam(raw)) return raw;
  }
  return null;
}

export function clearPendingJaqkDeepLink(
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  if (!sessionStore || typeof sessionStore.removeItem !== 'function') return;
  try {
    sessionStore.removeItem(JAQK_DEEPLINK_SHORT_KEY);
  } catch {
    /* ignore sessionStorage restriction */
  }
}

export function consumePendingJaqkDeepLink(
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
  nowMs = Date.now(),
) {
  const found = peekPendingJaqkDeepLink(sessionStore, nowMs);
  clearPendingJaqkDeepLink(sessionStore);
  return found;
}

function readRoleParamFromSource(source) {
  if (!source) return '';
  if (typeof source === 'string') {
    const qs = extractQueryString(source);
    if (!qs) return '';
    try {
      return String(new URLSearchParams(qs).get('role') || '').trim();
    } catch {
      return '';
    }
  }
  if (typeof source === 'object' && !Array.isArray(source)) {
    const raw = Array.isArray(source.role) ? source.role[0] : source.role;
    return typeof raw === 'string' ? raw.trim() : '';
  }
  return '';
}

function readParamKeysFromSource(source, keys) {
  if (!source) return '';
  if (typeof source === 'string') {
    const qs = extractQueryString(source);
    if (!qs) return '';
    try {
      const params = new URLSearchParams(qs);
      for (const k of keys) {
        const val = params.get(k);
        if (val && val.trim()) return val.trim();
      }
    } catch {
      return '';
    }
    return '';
  }
  if (typeof source === 'object' && !Array.isArray(source)) {
    for (const k of keys) {
      const raw = Array.isArray(source[k]) ? source[k][0] : source[k];
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    }
  }
  return '';
}

function readExplicitDemoTargetFromSource(source) {
  return readParamKeysFromSource(source, ['next', 'surface']);
}

function readExplicitAuthRedirectFromSource(source) {
  return readParamKeysFromSource(source, ['redirect', 'returnTo']);
}

export function hydrateJaqkDeepLinkContextFromSources(
  sources = [],
  {
    cookieStr = typeof document !== 'undefined' ? document.cookie : '',
    sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
  } = {},
) {
  let mergedProspectInput = null;
  let explicitRole = '';

  for (const src of sources) {
    if (!src) continue;
    if (!explicitRole) {
      const r = readRoleParamFromSource(src);
      if (r) explicitRole = r;
    }
    const extracted = extractProspectContextFromQuery(src);
    if (extracted) {
      mergedProspectInput = {
        ...(extracted || {}),
        ...(mergedProspectInput || {}),
        outreachToken: mergedProspectInput?.outreachToken || extracted.outreachToken || null,
        organizationName: mergedProspectInput?.organizationName || extracted.organizationName || null,
        city: mergedProspectInput?.city || extracted.city || null,
        state: mergedProspectInput?.state || extracted.state || null,
        venueId: mergedProspectInput?.venueId || extracted.venueId || null,
        venueSlug: mergedProspectInput?.venueSlug || extracted.venueSlug || null,
        pokerTables: mergedProspectInput?.pokerTables || extracted.pokerTables || null,
        vertical:
          (mergedProspectInput?.vertical && mergedProspectInput.vertical !== 'poker_clubs'
            ? mergedProspectInput.vertical
            : extracted.vertical) || 'poker_clubs',
      };
    }
  }

  const cookieToken = readOutreachCookieToken(cookieStr || '');
  if (cookieToken && JAQK_OUTREACH_TOKEN_RE.test(cookieToken)) {
    mergedProspectInput = {
      ...(mergedProspectInput || {}),
      outreachToken: mergedProspectInput?.outreachToken || cookieToken,
    };
  }

  let savedProspect = readTabProspectContext();
  if (mergedProspectInput) {
    savedProspect = saveTabProspectContext(mergedProspectInput) || mergedProspectInput;
  }

  const rolePersona = explicitRole
    ? saveTabJaqkDemoRole(explicitRole, sessionStore)
    : readTabJaqkDemoRole(sessionStore);

  return {
    prospectCtx: savedProspect,
    rolePersona,
    explicitRole: Boolean(explicitRole),
  };
}

export function buildCommanderOriginDemoRedirectUrl(locationLike, safeNext, sources = []) {
  const host = String(locationLike?.hostname || '').toLowerCase();
  if (!PLAYER_SITE_HOSTS.has(host)) return null;

  const params = new URLSearchParams();
  params.set('fast', '1');
  if (safeNext) params.set('next', safeNext);

  for (const src of sources) {
    if (!src) continue;
    const roleVal = readRoleParamFromSource(src);
    if (roleVal && !params.has('role')) params.set('role', normalizeJaqkRolePersona(roleVal));
    const parsed = extractProspectContextFromQuery(src);
    if (parsed) {
      if (parsed.organizationName && !params.has('org')) params.set('org', parsed.organizationName);
      if (parsed.outreachToken && !params.has('outreach')) params.set('outreach', parsed.outreachToken);
      if (parsed.city && !params.has('city')) params.set('city', parsed.city);
      if (parsed.state && !params.has('state')) params.set('state', parsed.state);
      if (parsed.pokerTables && !params.has('tables')) params.set('tables', String(parsed.pokerTables));
      if (parsed.vertical && parsed.vertical !== 'poker_clubs' && !params.has('vertical')) {
        params.set('vertical', parsed.vertical);
      }
    }
  }

  return `${COMMANDER_ORIGIN}/commander/demo?${params.toString()}`;
}

let _inFlightDeepLinkPromise = null;

export function isJaqkDeepLinkInFlight() {
  return Boolean(_inFlightDeepLinkPromise);
}

export async function runJaqkDeepLinkAutoSignIn({
  routerQuery = null,
  currentUrl = null,
  fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null,
  loadSupabaseClient = () => import('../supabase').then((m) => m.supabase),
  completeLoginFn = completeCommanderLogin,
  navigateFn = null,
  onContextHydrated = null,
} = {}) {
  if (_inFlightDeepLinkPromise) return _inFlightDeepLinkPromise;

  _inFlightDeepLinkPromise = (async () => {
    const win = typeof window !== 'undefined' ? window : null;
    const sessionStore = win?.sessionStorage || null;
    const localStore = win?.localStorage || null;
    const activeUrl =
      typeof currentUrl === 'string' && currentUrl
        ? currentUrl
        : win?.location
          ? `${win.location.pathname || ''}${win.location.search || ''}${win.location.hash || ''}`
          : '';

    // Peek without removing `jaqk_dl` so concurrent SPA redirects (e.g. a protected
    // staff route bouncing to `/commander/login` while `/api/commander/demo/jaqk-launch`
    // is still in flight) still detect `jaqk_dl` and join `_inFlightDeepLinkPromise`
    // instead of falling through to `autoBridgeThroughHub()`.
    const pendingDeepLink = peekPendingJaqkDeepLink(sessionStore);
    let storedReturnUrl = '';
    try {
      storedReturnUrl = sessionStore?.getItem('commander_return_url') || '';
    } catch {
      storedReturnUrl = '';
    }

    const explicitOnActive =
      hasExplicitJaqkDemoParam(activeUrl) || hasExplicitJaqkDemoParam(routerQuery);
    const explicitOnPending = hasExplicitJaqkDemoParam(pendingDeepLink);
    const explicitOnReturn = hasExplicitJaqkDemoParam(storedReturnUrl);
    const explicitDemoRequested = explicitOnActive || explicitOnPending || explicitOnReturn;

    if (!explicitDemoRequested) {
      return { triggered: false };
    }

    if (shouldBlockRealOwnerHijack({ explicitDemoRequested })) {
      return { triggered: false, blockedRealOwner: true };
    }

    const activePathname = (activeUrl.split('?')[0].split('#')[0] || '').trim();
    const onAuthEntry =
      activePathname === '/commander/login' || activePathname === '/commander/demo';

    const explicitDemoTarget =
      readExplicitDemoTargetFromSource(routerQuery)
      || readExplicitDemoTargetFromSource(activeUrl)
      || readExplicitDemoTargetFromSource(pendingDeepLink);

    const explicitAuthRedirect =
      readExplicitAuthRedirectFromSource(routerQuery)
      || readExplicitAuthRedirectFromSource(activeUrl)
      || readExplicitAuthRedirectFromSource(pendingDeepLink);

    const rawCandidateTarget = onAuthEntry
      ? (explicitDemoTarget || pendingDeepLink || explicitAuthRedirect || storedReturnUrl || '/commander/dashboard')
      : (explicitDemoTarget || activeUrl || pendingDeepLink || explicitAuthRedirect || '/commander/dashboard');

    const safeNext = sanitizeJaqkNextPath(rawCandidateTarget, '/commander/dashboard');

    const sources = [routerQuery, activeUrl, pendingDeepLink, storedReturnUrl];
    const { prospectCtx, rolePersona } = hydrateJaqkDeepLinkContextFromSources(sources, {
      sessionStore,
    });

    const navigate =
      typeof navigateFn === 'function'
        ? navigateFn
        : (dest) => {
            if (win?.location) {
              win.location.replace(dest);
            }
          };

    const offPlayerSiteUrl = win?.location
      ? buildCommanderOriginDemoRedirectUrl(win.location, safeNext, sources)
      : null;
    if (offPlayerSiteUrl) {
      clearPendingJaqkDeepLink(sessionStore);
      navigate(offPlayerSiteUrl);
      return { triggered: true, redirectedOffPlayerSite: true, redirectTo: offPlayerSiteUrl };
    }

    // Already signed into a healthy Club JAQK 24/7 demo session: clean URL & sync context in place
    if (isClubJaqkDemoBrowserSession(localStore) && isStaffSessionHealthy()) {
      clearPendingJaqkDeepLink(sessionStore);
      try {
        releaseDemoKioskAndDeviceLocks(localStore, sessionStore);
        if (explicitOnReturn) {
          sessionStore?.setItem('commander_return_url', safeNext);
        }
      } catch {
        /* ignore storage restrictions */
      }
      if (typeof onContextHydrated === 'function') {
        onContextHydrated({ prospectCtx, rolePersona, safeNext });
      } else if (onAuthEntry || activeUrl !== safeNext) {
        navigate(safeNext);
      }
      return {
        triggered: true,
        alreadySignedIn: true,
        redirectTo: safeNext,
        prospectCtx,
        rolePersona,
      };
    }

    if (typeof fetchImpl !== 'function') {
      return { triggered: false, error: 'Fetch Unavailable' };
    }

    const outreachToken =
      prospectCtx?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(prospectCtx.outreachToken)
        ? prospectCtx.outreachToken
        : '';

    const res = await fetchImpl('/api/commander/demo/jaqk-launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ surface: safeNext, outreachToken }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data?.ok || !data?.access_token || !data?.user) {
      clearPendingJaqkDeepLink(sessionStore);
      return {
        triggered: true,
        signedIn: false,
        error: data?.error || 'Could Not Launch Club JAQK Sample Session.',
      };
    }

    if (data.refresh_token && typeof loadSupabaseClient === 'function') {
      try {
        const supabase = await loadSupabaseClient();
        if (supabase?.auth?.setSession) {
          await supabase.auth.setSession({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
          });
        }
      } catch {
        /* continue with server-minted access_token */
      }
    }

    try {
      releaseDemoKioskAndDeviceLocks(localStore, sessionStore);
      localStore?.setItem('commander_demo_mode', 'jaqk');
      localStore?.setItem('commander_active_venue_id', '1996');
      const launchedTid = String(data?.floor?.liveTournament?.id || '').trim();
      syncClubJaqkBrowserResetEpoch(
        {
          resetEpoch: data?.resetEpoch ?? data?.floor?.resetEpochToken ?? data?.floor?.resetEpoch ?? null,
          lastDailyResetCtDate: data?.lastDailyResetCtDate ?? data?.floor?.lastDailyResetCtDate ?? null,
          liveTournamentId: launchedTid,
        },
        { sessionStore, localStore },
      );
    } catch {
      /* ignore localStorage restrictions */
    }

    let finalProspect = prospectCtx;
    try {
      const initialSurfaceKey = resolveJaqkDemoSurfaceKey(safeNext, 'dashboard');
      const prefill =
        data?.prospectPrefill && typeof data.prospectPrefill === 'object'
          ? data.prospectPrefill
          : null;
      if (prefill || prospectCtx) {
        finalProspect =
          saveTabProspectContext({
            outreachToken: prospectCtx?.outreachToken || prefill?.outreachToken || null,
            organizationName: prospectCtx?.organizationName || prefill?.organizationName || null,
            city: prospectCtx?.city || prefill?.city || null,
            state: prospectCtx?.state || prefill?.state || null,
            venueId: prospectCtx?.venueId || prefill?.venueId || null,
            venueSlug: prospectCtx?.venueSlug || prefill?.venueSlug || null,
            pokerTables: prospectCtx?.pokerTables || prefill?.pokerTables || null,
            vertical:
              (prospectCtx?.vertical && prospectCtx.vertical !== 'poker_clubs'
                ? prospectCtx.vertical
                : prefill?.vertical)
              || prospectCtx?.vertical
              || 'poker_clubs',
            ...(prospectCtx?.mirrorRequested ? { mirrorRequested: true } : {}),
            exploredSurfaces: [
              ...(Array.isArray(prospectCtx?.exploredSurfaces) ? prospectCtx.exploredSurfaces : []),
              ...(initialSurfaceKey ? [initialSurfaceKey] : []),
            ],
          }) || prospectCtx;
        if (finalProspect) {
          sessionStore?.setItem(PROSPECT_CONTEXT_SESSION_KEY, JSON.stringify(finalProspect));
        }
      }
      sessionStore?.setItem('commander_return_url', safeNext);
    } catch {
      /* ignore sessionStorage restrictions */
    }

    clearPendingJaqkDeepLink(sessionStore);
    const completed = await completeLoginFn(data.user, data.access_token, {
      preferredVenueId: 1996,
      remember: true,
      redirectTo: safeNext,
    });

    if (completed !== true) {
      return {
        triggered: true,
        signedIn: false,
        error: completed?.error || 'Could Not Complete Sample Floor Sign-In.',
      };
    }

    return {
      triggered: true,
      signedIn: true,
      redirectTo: safeNext,
      prospectCtx: finalProspect,
      rolePersona,
    };
  })().finally(() => {
    _inFlightDeepLinkPromise = null;
  });

  return _inFlightDeepLinkPromise;
}
