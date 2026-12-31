/**
 * ClubJaqkDemoSandboxBar - Sleek Single-Row Collapsible 8-Surface Sample Switcher Dock
 *
 * Renders ONLY post-mount on `/commander/*` surfaces (excluding `/commander/login`
 * and `/commander/demo`) when the active signed staff session is on Club JAQK
 * (`venue_id === 1996`), is NOT the real venue owner (`daniel@bekavactrading.com`),
 * and either `commander_demo_mode === 'jaqk'` or `staff.email === 'demo@clubjaqk.com'`.
 *
 * Single-row horizontal layout (`overflow-x-auto` surface pills so it never wraps
 * into multiple tall stacked rows) with a clearly labeled `Hide` collapse toggle
 * (`Escape` shortcut + persisted in `localStorage` and `sessionStorage`), collapsing
 * cleanly to a compact bottom-right floating pill. Zero emojis (Lucide icons only,
 * #SMARTERDESIGN Cobalt palette).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import {
  LayoutDashboard,
  Users,
  Activity,
  Trophy,
  Tv,
  Tablet,
  DollarSign,
  Monitor,
  RotateCcw,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Sparkles,
  CheckCircle2,
  X,
} from 'lucide-react';
import { readStaffSession, currentAccessToken } from '../../../lib/commander/staffSession';
import {
  PROSPECT_CONTEXT_SESSION_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  normalizeProspectContactEmail,
  extractProspectContextFromQuery,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
} from '../../../lib/commander/clubJaqkDemoProspect';

export {
  PROSPECT_CONTEXT_SESSION_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  extractProspectContextFromQuery,
};

export const JAQK_VENUE_ID = 1996;
export const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
export const JAQK_OWNER_EMAIL = 'daniel@bekavactrading.com';
export const COLLAPSED_STORAGE_KEY = 'jaqk_demo_bar_collapsed';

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
      [...(Array.isArray(base.exploredSurfaces) ? base.exploredSurfaces : []), ...(Array.isArray(ctx?.exploredSurfaces) ? ctx.exploredSurfaces : [])],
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
 * Builds the 1-click pre-filled World Hub onboarding URL for `"Use In My Room"`.
 */
export function buildUseInMyRoomHref(prospectCtx) {
  const baseUrl = 'https://smarter.poker/start/poker-club';
  const clean = sanitizeProspectContext(prospectCtx);
  if (!clean) {
    return `${baseUrl}?demo=jaqk`;
  }
  const params = new URLSearchParams();
  params.set('demo', 'jaqk');
  if (clean.outreachToken) params.set('outreach', clean.outreachToken);
  if (clean.organizationName) params.set('org', clean.organizationName);
  if (clean.city) params.set('city', clean.city);
  if (clean.state) params.set('state', clean.state);
  if (clean.venueSlug) params.set('venue', clean.venueSlug);
  if (clean.venueId) params.set('venueId', String(clean.venueId));
  if (clean.pokerTables) params.set('tables', String(clean.pokerTables));
  return `${baseUrl}?${params.toString()}`;
}

export function formatShortMirrorOrgLabel(organizationName, maxChars = 22) {
  if (typeof organizationName !== 'string') return '';
  const trimmed = organizationName.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(8, maxChars - 3)).trimEnd()}...`;
}

const DEMO_SURFACES = Object.freeze([
  { label: 'Main Menu', href: '/commander/dashboard', Icon: LayoutDashboard },
  { label: 'Waitlist Desk', href: '/commander/waitlist/desk', Icon: Users },
  { label: 'Cash Floor', href: '/commander/tables', Icon: Activity },
  { label: 'Tournaments', href: '/commander/tournaments', Icon: Trophy },
  { label: 'Lobby TV', href: '/commander/displays/waitlist', Icon: Tv },
  { label: 'Table iPad', href: '/commander/table-tablets', Icon: Tablet },
  { label: 'Cashier', href: '/commander/cashier', Icon: DollarSign },
  { label: 'Player Kiosk', href: '/commander/kiosk', Icon: Monitor },
]);

export function evaluateDemoBarVisibility(pathname) {
  if (typeof window === 'undefined') return false;
  if (!pathname || !pathname.startsWith('/commander')) return false;
  if (pathname === '/commander/login' || pathname === '/commander/demo') return false;

  const staff = readStaffSession();
  if (!staff || Number(staff.venue_id) !== JAQK_VENUE_ID) return false;

  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (staffEmail === JAQK_OWNER_EMAIL) return false;
  if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
    return false;
  }

  let demoFlag = false;
  try {
    demoFlag = localStorage.getItem('commander_demo_mode') === 'jaqk';
  } catch {
    demoFlag = false;
  }

  return demoFlag || staffEmail === JAQK_DEMO_EMAIL || staff.is_demo === true;
}

function readSavedCollapsedState(pathname) {
  if (typeof window === 'undefined') return false;
  try {
    const localVal = window.localStorage?.getItem(COLLAPSED_STORAGE_KEY);
    if (localVal === '1') return true;
    if (localVal === '0') return false;
  } catch {
    /* ignore localStorage restriction */
  }
  try {
    const sessionVal = window.sessionStorage?.getItem(COLLAPSED_STORAGE_KEY);
    if (sessionVal === '1') return true;
    if (sessionVal === '0') return false;
  } catch {
    /* ignore sessionStorage restriction */
  }
  return Boolean(pathname && pathname.startsWith('/commander/displays/'));
}

function persistCollapsedState(nextValue) {
  const serialized = nextValue ? '1' : '0';
  try {
    window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
  try {
    window.sessionStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
}

export default function ClubJaqkDemoSandboxBar() {
  const router = useRouter();
  const [visible, setVisible] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [requestingMirror, setRequestingMirror] = useState(false);
  const [showInlineMirrorEmail, setShowInlineMirrorEmail] = useState(false);
  const [mirrorEmail, setMirrorEmail] = useState('');
  const [toastMsg, setToastMsg] = useState(null);
  const [prospectCtx, setProspectCtx] = useState(null);
  const trackedSurfacesRef = useRef(new Set());
  const mirrorEmailInputRef = useRef(null);

  const syncVisibility = useCallback(() => {
    setVisible(evaluateDemoBarVisibility(router.pathname));
    setProspectCtx(readTabProspectContext());
  }, [router.pathname]);

  useEffect(() => {
    syncVisibility();
    setCollapsed(readSavedCollapsedState(router.pathname));

    const onRefresh = () => syncVisibility();
    window.addEventListener('storage', onRefresh);
    window.addEventListener('commander:staff-session-refreshed', onRefresh);
    return () => {
      window.removeEventListener('storage', onRefresh);
      window.removeEventListener('commander:staff-session-refreshed', onRefresh);
    };
  }, [router.pathname, router.asPath, syncVisibility]);

  // Lightweight once-per-surface fire-and-forget surface exploration telemetry (#5b)
  useEffect(() => {
    if (!visible) return;
    const ctx = readTabProspectContext();
    if (!ctx?.outreachToken || !JAQK_OUTREACH_TOKEN_RE.test(ctx.outreachToken)) return;

    if (Array.isArray(ctx.exploredSurfaces)) {
      for (const s of ctx.exploredSurfaces) {
        trackedSurfacesRef.current.add(s);
      }
    }

    const surfaceKey = resolveJaqkDemoSurfaceKey(router.pathname, null);
    if (!surfaceKey || trackedSurfacesRef.current.has(surfaceKey)) return;

    trackedSurfacesRef.current.add(surfaceKey);
    const updatedCtx = saveTabProspectContext({
      ...ctx,
      exploredSurfaces: Array.from(trackedSurfacesRef.current).slice(0, 12),
    });
    if (updatedCtx) {
      setProspectCtx(updatedCtx);
    }

    (async () => {
      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        await fetch('/api/commander/demo/jaqk-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            trackSurface: surfaceKey,
            outreachToken: ctx.outreachToken,
          }),
        });
      } catch {
        /* never block demo navigation on telemetry */
      }
    })();
  }, [visible, router.pathname, router.asPath]);

  const toggleCollapsed = useCallback((nextValue) => {
    setCollapsed(nextValue);
    persistCollapsedState(nextValue);
  }, []);

  // Allow pressing Escape to close the inline email prompt or collapse the dock
  useEffect(() => {
    if (!visible || collapsed) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) {
        return;
      }
      if (showInlineMirrorEmail) {
        setShowInlineMirrorEmail(false);
        return;
      }
      toggleCollapsed(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, collapsed, showInlineMirrorEmail, toggleCollapsed]);

  const submitCustomMirrorRequest = useCallback(
    async (explicitEmail = null) => {
      if (requestingMirror) return;
      const activeCtx = prospectCtx || readTabProspectContext();
      const validOutreachToken =
        activeCtx?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(activeCtx.outreachToken)
          ? activeCtx.outreachToken
          : null;
      const cleanEmail = explicitEmail ? normalizeProspectContactEmail(explicitEmail) : null;

      if (!validOutreachToken && !cleanEmail) {
        setToastMsg('Enter A Valid Work Email Address To Request Your Custom Room Mirror.');
        return;
      }

      setRequestingMirror(true);
      setToastMsg(null);

      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            requestCustomMirror: true,
            outreachToken: validOutreachToken,
            organizationName: activeCtx?.organizationName || null,
            city: activeCtx?.city || null,
            state: activeCtx?.state || null,
            venueId: activeCtx?.venueId || null,
            venueSlug: activeCtx?.venueSlug || null,
            pokerTables: activeCtx?.pokerTables || null,
            ...(cleanEmail ? { contactEmail: cleanEmail } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data?.ok || !data?.mirrorRequested) {
          setToastMsg(data?.error || 'Could Not Request Custom Room Mirror. Please Try Again.');
          setRequestingMirror(false);
          return;
        }

        const updated = saveTabProspectContext({
          ...(activeCtx || {}),
          organizationName: data.organizationName || activeCtx?.organizationName || null,
          mirrorRequested: true,
        });
        setProspectCtx(updated || { ...(activeCtx || {}), mirrorRequested: true });
        setShowInlineMirrorEmail(false);
        setMirrorEmail('');
        setToastMsg(
          data.organizationName
            ? `Custom Room Mirror Requested For ${data.organizationName}`
            : 'Custom Room Mirror Requested. Check Your Inbox Shortly.',
        );
      } catch {
        setToastMsg('Network Error Requesting Custom Room Mirror.');
      } finally {
        setRequestingMirror(false);
      }
    },
    [prospectCtx, requestingMirror],
  );

  const handleMirrorButtonClick = useCallback(() => {
    const activeCtx = prospectCtx || readTabProspectContext();
    if (activeCtx?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(activeCtx.outreachToken)) {
      submitCustomMirrorRequest(null);
      return;
    }
    setShowInlineMirrorEmail(true);
    setToastMsg(null);
    setTimeout(() => {
      mirrorEmailInputRef.current?.focus?.();
    }, 30);
  }, [prospectCtx, submitCustomMirrorRequest]);

  const handleInlineMirrorEmailSubmit = useCallback(
    (event) => {
      event.preventDefault();
      submitCustomMirrorRequest(mirrorEmail);
    },
    [mirrorEmail, submitCustomMirrorRequest],
  );

  const handleResetFloor = useCallback(async () => {
    if (resetting) return;
    setResetting(true);
    setToastMsg(null);

    try {
      const token = await currentAccessToken();
      const staff = readStaffSession();
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (staff) headers['x-staff-session'] = JSON.stringify(staff);

      const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
        method: 'POST',
        headers,
        body: JSON.stringify({ forceReset: true }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.ok) {
        setToastMsg(data?.error || 'Could Not Reset Sample Floor. Try Again Shortly.');
        setResetting(false);
        return;
      }

      setToastMsg('Sample Floor Reset To 6 Cash Games, Active Waitlist, And Live Clock');
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      }, 700);
    } catch {
      setToastMsg('Network Error Resetting Sample Floor');
      setResetting(false);
    }
  }, [resetting]);

  if (!visible) return null;

  if (collapsed) {
    return (
      <div
        data-testid="jaqk-demo-sandbox-pill"
        className="fixed bottom-3 right-3 z-[9990]"
      >
        <button
          type="button"
          onClick={() => toggleCollapsed(false)}
          aria-expanded="false"
          aria-label="Expand Club JAQK 24/7 Sample Switcher"
          title="Expand Club JAQK 24/7 Sample Switcher"
          className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-blue-400/50 bg-slate-950/95 px-3.5 py-1.5 text-xs font-bold tracking-wide text-slate-100 shadow-2xl backdrop-blur-md hover:border-blue-300"
        >
          <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
          <span>CLUB JAQK SAMPLE</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-blue-300">
            PIN: 1234
          </span>
          <span className="inline-flex items-center gap-0.5 text-blue-300">
            <span>Show</span>
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside
      data-testid="jaqk-demo-sandbox-bar"
      aria-label="Club JAQK 24/7 Sample Surface Switcher"
      className="fixed inset-x-0 bottom-0 z-[9990] pointer-events-none px-2 pb-2 sm:px-3 sm:pb-2.5"
    >
      <div className="pointer-events-auto mx-auto max-w-7xl rounded-xl border border-slate-700/90 bg-slate-950/95 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
        {toastMsg && (
          <div
            role="status"
            className="mb-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-200"
          >
            {toastMsg}
          </div>
        )}

        {/* Single sleek horizontal row: badge + horizontally scrollable surface pills + actions + explicit Hide toggle */}
        <div className="flex flex-nowrap items-center gap-2">
          {/* Left Compact Identity Badge */}
          <div className="hidden md:flex shrink-0 items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-[11px] font-extrabold tracking-wider text-blue-300 whitespace-nowrap">
              <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
              <span>JAQK 24/7</span>
            </span>
            <span className="rounded-md border border-slate-700 bg-slate-800/90 px-2 py-1 text-[11px] font-mono font-bold text-blue-300 whitespace-nowrap">
              PIN: 1234
            </span>
          </div>

          {/* Center 8-Surface Horizontal Strip (scrolls smoothly on smaller viewports instead of wrapping into 3 rows) */}
          <nav
            aria-label="Sample Poker Room Surfaces"
            className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5"
            style={{ scrollbarWidth: 'none' }}
          >
            {DEMO_SURFACES.map(({ label, href, Icon }) => {
              const isActive = router.pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
                    isActive
                      ? 'border-blue-400 bg-blue-500/20 text-white'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Reset + Custom Mirror + CTA + Labeled Collapse Button */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetFloor}
              disabled={resetting}
              title="Reset Sample Floor"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 whitespace-nowrap hover:border-slate-400 hover:text-white disabled:opacity-60"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden lg:inline">{resetting ? 'Resetting...' : 'Reset Floor'}</span>
            </button>

            {prospectCtx?.mirrorRequested === true ? (
              <span
                data-testid="jaqk-mirror-requested-pill"
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE]/50 bg-[#1054AE]/15 px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                <span>Custom Mirror Requested</span>
              </span>
            ) : (prospectCtx?.outreachToken || prospectCtx?.organizationName) ? (
              showInlineMirrorEmail && !prospectCtx?.outreachToken ? (
                <form
                  onSubmit={handleInlineMirrorEmailSubmit}
                  data-testid="jaqk-mirror-inline-email-form"
                  className="inline-flex shrink-0 flex-nowrap items-center gap-1"
                >
                  <input
                    ref={mirrorEmailInputRef}
                    type="email"
                    required
                    value={mirrorEmail}
                    onChange={(e) => setMirrorEmail(e.target.value)}
                    placeholder="Work Email"
                    aria-label="Work Email For Custom Room Mirror"
                    data-testid="jaqk-mirror-email-input"
                    className="h-[32px] w-36 sm:w-44 rounded-lg border border-blue-400/60 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-300 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={requestingMirror}
                    data-testid="jaqk-mirror-email-submit"
                    className="inline-flex min-h-[32px] shrink-0 items-center justify-center rounded-lg border border-blue-400/60 bg-blue-600 px-2.5 py-1 text-xs font-bold text-white whitespace-nowrap hover:bg-blue-500 disabled:opacity-60"
                  >
                    <span>{requestingMirror ? 'Sending...' : 'Send'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowInlineMirrorEmail(false);
                      setToastMsg(null);
                    }}
                    aria-label="Close Mirror Email Input"
                    title="Close Email Input"
                    className="inline-flex min-h-[32px] shrink-0 items-center justify-center rounded-lg border border-slate-600 bg-slate-900 px-1.5 py-1 text-xs font-semibold text-slate-300 hover:border-slate-400 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={handleMirrorButtonClick}
                  disabled={requestingMirror}
                  data-testid="jaqk-request-mirror-btn"
                  title={
                    prospectCtx?.organizationName
                      ? `Request Custom Room Mirror For ${prospectCtx.organizationName}`
                      : 'Request Custom Room Mirror'
                  }
                  className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE]/50 bg-[#1054AE]/20 px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap hover:border-[#1054AE] hover:text-white disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                  <span>
                    {requestingMirror
                      ? 'Requesting Mirror...'
                      : prospectCtx?.organizationName
                        ? `Mirror For ${formatShortMirrorOrgLabel(prospectCtx.organizationName)}`
                        : 'Request Custom Mirror'}
                  </span>
                </button>
              )
            ) : null}

            <a
              href={buildUseInMyRoomHref(prospectCtx)}
              title={
                prospectCtx?.organizationName
                  ? `Launch Club Commander For ${prospectCtx.organizationName}`
                  : 'Use Club Commander In My Room'
              }
              data-testid="jaqk-use-in-my-room-link"
              className="hidden sm:inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-blue-500/50 bg-blue-600/30 px-2.5 py-1 text-xs font-bold text-blue-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <span>Use In My Room</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>

            <button
              type="button"
              data-testid="jaqk-demo-collapse-btn"
              onClick={() => toggleCollapsed(true)}
              aria-expanded="true"
              aria-label="Hide Sample Bar"
              title="Collapse Sample Bar (Esc)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-slate-600 bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <ChevronDown className="h-3.5 w-3.5 text-blue-300" aria-hidden="true" />
              <span>Hide</span>
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
