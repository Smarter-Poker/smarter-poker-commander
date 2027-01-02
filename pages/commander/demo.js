/**
 * Club Commander 24/7 Live Sample Launcher - Club JAQK (Venue 1996)
 *
 * 1-click interactive sandbox entry point:
 *   - Displays live Club JAQK 24/7 floor telemetry (6 cash games, live ticking
 *     tournament clock, active waitlist, and sample credentials).
 *   - Auto-launches 1-click sign-in on mount (unless `?manual=1` is passed).
 *   - Stores optional safe `?surface=` / `?next=` deep-link in
 *     `sessionStorage.setItem('commander_return_url', safeTarget)` BEFORE
 *     calling `completeCommanderLogin(data.user, data.access_token)` from
 *     `src/lib/commander/staffSession` (single staff-session authority, Law 3.3).
 *   - Zero emojis (Lucide icons only, #SMARTERDESIGN Cobalt palette).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import {
  Play,
  Activity,
  Clock,
  Users,
  KeyRound,
  LayoutDashboard,
  Tv,
  Tablet,
  DollarSign,
  Monitor,
  Trophy,
  RefreshCw,
  ArrowRight,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import { completeCommanderLogin } from '../../src/lib/commander/staffSession';
import {
  JAQK_OUTREACH_TOKEN_RE,
  PROSPECT_CONTEXT_SESSION_KEY,
  demoUrlOffPlayerSite,
  extractProspectContextFromQuery,
  releaseDemoKioskAndDeviceLocks,
  resolveJaqkDemoSurfaceKey,
} from '../../src/lib/commander/clubJaqkDemoProspect';
import {
  readOutreachCookieToken,
  readTabProspectContext,
  saveTabProspectContext,
  buildUseInMyRoomHref,
  resolveDemoSurfaceTarget,
  saveTabJaqkDemoRole,
} from '../../src/components/commander/demo/ClubJaqkDemoSandboxBar';

export { resolveDemoSurfaceTarget };

const SAMPLE_SURFACES = Object.freeze([
  { label: 'Main Menu', path: '/commander/dashboard', Icon: LayoutDashboard },
  { label: 'Waitlist Desk', path: '/commander/waitlist/desk', Icon: Users },
  { label: 'Cash Floor', path: '/commander/tables', Icon: Activity },
  { label: 'Tournaments', path: '/commander/tournaments', Icon: Trophy },
  { label: 'Lobby TV', path: '/commander/displays/waitlist', Icon: Tv },
  { label: 'Table iPad', path: '/commander/table-tablets', Icon: Tablet },
  { label: 'Cashier', path: '/commander/cashier', Icon: DollarSign },
  { label: 'Player Kiosk', path: '/commander/kiosk', Icon: Monitor },
]);

const DEFAULT_FLOOR_SNAPSHOT = Object.freeze({
  runningCashGamesCount: 6,
  activeWaitlistCount: 16,
  liveTournament: {
    name: 'Club JAQK 24/7 Live Deepstack Championship',
    currentLevel: 3,
    levelTimeRemaining: 540,
    entries: 54,
    playersRemaining: 41,
    prizePool: 10800,
  },
  registeringTournament: {
    name: 'Club JAQK Nightly $5K GTD Bounty Turbo',
    entries: 22,
    guaranteedPool: 5000,
  },
});

function formatClockMmSs(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function extractDemoQueryProspect(query = {}, cookieSource = null) {
  const parsed = extractProspectContextFromQuery(query);
  const cookieOutreach = readOutreachCookieToken(
    typeof cookieSource === 'string' ? cookieSource : '',
  );
  const outreachToken = parsed?.outreachToken
    ? parsed.outreachToken
    : JAQK_OUTREACH_TOKEN_RE.test(cookieOutreach)
      ? cookieOutreach
      : '';

  return {
    outreachToken,
    organizationName: parsed?.organizationName || null,
    city: parsed?.city || null,
    state: parsed?.state || null,
    venueId: parsed?.venueId || null,
    venueSlug: parsed?.venueSlug || null,
    pokerTables: parsed?.pokerTables || null,
    vertical: parsed?.vertical || 'poker_clubs',
  };
}

export function resolveBrowserQueryProspect(routerQuery = {}, cookieSource = null) {
  const fromRouter = extractProspectContextFromQuery(routerQuery);
  const fromWindowSearch =
    !fromRouter && typeof window !== 'undefined' && window.location?.search
      ? extractProspectContextFromQuery(window.location.search)
      : null;
  const active = fromRouter || fromWindowSearch;
  const cookieOutreach = readOutreachCookieToken(
    typeof cookieSource === 'string' ? cookieSource : '',
  );
  const outreachToken = active?.outreachToken
    ? active.outreachToken
    : JAQK_OUTREACH_TOKEN_RE.test(cookieOutreach)
      ? cookieOutreach
      : '';

  return {
    outreachToken,
    organizationName: active?.organizationName || null,
    city: active?.city || null,
    state: active?.state || null,
    venueId: active?.venueId || null,
    venueSlug: active?.venueSlug || null,
    pokerTables: active?.pokerTables || null,
    vertical: active?.vertical || 'poker_clubs',
  };
}

export function mergeDemoProspectPrefill(
  queryProspect = null,
  existingTabProspect = null,
  serverPrefill = null,
  options = {},
) {
  const prefill =
    serverPrefill && typeof serverPrefill === 'object' ? serverPrefill : null;
  const query =
    queryProspect && typeof queryProspect === 'object' ? queryProspect : null;
  const existing =
    existingTabProspect && typeof existingTabProspect === 'object'
      ? existingTabProspect
      : null;

  const resolvedToken =
    (query?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(query.outreachToken)
      ? query.outreachToken
      : '')
    || (prefill?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(prefill.outreachToken)
      ? prefill.outreachToken
      : '')
    || (existing?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(existing.outreachToken)
      ? existing.outreachToken
      : '')
    || null;

  const canUseExisting =
    !existing?.outreachToken
    || !resolvedToken
    || existing.outreachToken === resolvedToken;
  const safeExisting = canUseExisting ? existing : null;

  const explicitQueryVertical =
    typeof options.explicitVertical === 'string' && options.explicitVertical.trim()
      ? options.explicitVertical.trim()
      : null;

  const merged = {
    outreachToken: resolvedToken,
    organizationName:
      query?.organizationName
      || safeExisting?.organizationName
      || prefill?.organizationName
      || null,
    city:
      query?.city
      || safeExisting?.city
      || prefill?.city
      || null,
    state:
      query?.state
      || safeExisting?.state
      || prefill?.state
      || null,
    venueId:
      query?.venueId
      || safeExisting?.venueId
      || prefill?.venueId
      || null,
    venueSlug:
      query?.venueSlug
      || safeExisting?.venueSlug
      || prefill?.venueSlug
      || null,
    pokerTables:
      query?.pokerTables
      || safeExisting?.pokerTables
      || prefill?.pokerTables
      || null,
    vertical:
      explicitQueryVertical
      || prefill?.vertical
      || (safeExisting?.vertical && safeExisting.vertical !== 'poker_clubs'
        ? safeExisting.vertical
        : null)
      || query?.vertical
      || safeExisting?.vertical
      || 'poker_clubs',
  };

  if (safeExisting?.mirrorRequested === true) {
    merged.mirrorRequested = true;
  }

  const surfaces = [];
  if (Array.isArray(safeExisting?.exploredSurfaces)) {
    for (const s of safeExisting.exploredSurfaces) {
      if (s && !surfaces.includes(s)) surfaces.push(s);
    }
  }
  if (options.initialSurfaceKey && !surfaces.includes(options.initialSurfaceKey)) {
    surfaces.push(options.initialSurfaceKey);
  }
  if (surfaces.length > 0) {
    merged.exploredSurfaces = surfaces.slice(0, 12);
  }

  const hasAnyProspectField = Boolean(
    merged.outreachToken
    || merged.organizationName
    || merged.city
    || merged.state
    || merged.venueId
    || merged.venueSlug
    || merged.pokerTables,
  );

  return hasAnyProspectField ? merged : null;
}

function loadSupabase() {
  return import('../../src/lib/supabase').then((m) => m.supabase);
}

export default function ClubJaqkDemoLauncherPage() {
  const router = useRouter();
  const [floor, setFloor] = useState(DEFAULT_FLOOR_SNAPSHOT);
  const [clockSeconds, setClockSeconds] = useState(DEFAULT_FLOOR_SNAPSHOT.liveTournament.levelTimeRemaining);
  const [launching, setLaunching] = useState(false);
  const [statusMessage, setStatusMessage] = useState('Connecting To Club JAQK 24/7 Live Floor...');
  const [error, setError] = useState(null);
  const [prospectCtx, setProspectCtx] = useState(null);
  const autoLaunchedRef = useRef(false);

  // Hydrate tab-isolated prospect context from URL query / sp_jaqk_outreach cookie immediately on mount
  useEffect(() => {
    const cookieStr = typeof document !== 'undefined' ? document.cookie : null;
    const fromQuery = resolveBrowserQueryProspect(router.query, cookieStr);
    const existing = readTabProspectContext();
    const rawQueryVertical = Array.isArray(router.query?.vertical)
      ? router.query.vertical[0]
      : router.query?.vertical;
    const explicitVertical =
      typeof rawQueryVertical === 'string' && rawQueryVertical.trim()
        ? rawQueryVertical.trim()
        : typeof window !== 'undefined' && window.location?.search
          ? new URLSearchParams(window.location.search).get('vertical')
          : null;

    const rawQueryRole = Array.isArray(router.query?.role)
      ? router.query.role[0]
      : router.query?.role;
    const explicitRole =
      typeof rawQueryRole === 'string' && rawQueryRole.trim()
        ? rawQueryRole.trim()
        : typeof window !== 'undefined' && window.location?.search
          ? new URLSearchParams(window.location.search).get('role')
          : null;
    if (explicitRole) {
      saveTabJaqkDemoRole(explicitRole);
    }

    if (
      fromQuery.outreachToken
      || fromQuery.organizationName
      || fromQuery.city
      || fromQuery.state
      || fromQuery.venueId
      || fromQuery.venueSlug
      || fromQuery.pokerTables
    ) {
      const mergedMount = mergeDemoProspectPrefill(fromQuery, existing, null, {
        explicitVertical,
      });
      if (mergedMount) {
        const saved = saveTabProspectContext(mergedMount);
        setProspectCtx(saved || mergedMount);
      }
    } else if (router.isReady) {
      setProspectCtx(existing);
    }
  }, [router.isReady, router.query]);

  // Fetch live floor snapshot for display cards (skipped during ?fast=1 instant redirect to cut pre-launch overhead)
  useEffect(() => {
    if (router.isReady && router.query.fast === '1' && router.query.manual !== '1') {
      return undefined;
    }
    let cancelled = false;
    async function fetchFloorStatus() {
      try {
        const res = await fetch('/api/commander/demo/jaqk-status');
        if (!res.ok) return;
        const payload = await res.json().catch(() => null);
        if (!cancelled && payload && typeof payload === 'object' && payload.floor && typeof payload.floor === 'object') {
          setFloor({
            runningCashGamesCount: Number(payload.floor.runningCashGamesCount) || 6,
            activeWaitlistCount: Number(payload.floor.activeWaitlistCount) || 16,
            liveTournament: payload.floor.liveTournament || DEFAULT_FLOOR_SNAPSHOT.liveTournament,
            registeringTournament: payload.floor.registeringTournament || DEFAULT_FLOOR_SNAPSHOT.registeringTournament,
          });
          if (payload.floor.liveTournament?.levelTimeRemaining) {
            setClockSeconds(Number(payload.floor.liveTournament.levelTimeRemaining) || 540);
          }
          const fetchedTid = String(payload.floor.liveTournament?.id || '').trim();
          if (fetchedTid && typeof window !== 'undefined') {
            try { window.sessionStorage?.setItem('jaqk_live_tournament_id', fetchedTid); } catch { /* ignore */ }
          }
        }
      } catch {
        /* Resilient fallback to DEFAULT_FLOOR_SNAPSHOT */
      }
    }
    fetchFloorStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  // 1-second live tournament clock ticker on launcher preview
  useEffect(() => {
    const interval = setInterval(() => {
      setClockSeconds((prev) => (prev > 1 ? prev - 1 : 900));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const handleLaunch = useCallback(
    async (explicitSurface = null) => {
      if (launching) return;
      setLaunching(true);
      setError(null);
      // Never sign the demo in on the player site: it would replace the
      // visitor's own Smarter.Poker login. Go to Commander's origin first.
      const offPlayerSite = demoUrlOffPlayerSite(window.location, explicitSurface);
      if (offPlayerSite) {
        window.location.replace(offPlayerSite);
        return;
      }
      setStatusMessage('Opening Club JAQK 24/7 Live Sample Floor...');

      try {
        const rawQueryTarget =
          explicitSurface
          || (Array.isArray(router.query.surface) ? router.query.surface[0] : router.query.surface)
          || (Array.isArray(router.query.next) ? router.query.next[0] : router.query.next)
          || null;
        const safeTarget = resolveDemoSurfaceTarget(rawQueryTarget);
        const cookieStr = typeof document !== 'undefined' ? document.cookie : null;
        const queryProspect = resolveBrowserQueryProspect(router.query, cookieStr);
        const rawQueryVertical = Array.isArray(router.query?.vertical)
          ? router.query.vertical[0]
          : router.query?.vertical;
        const explicitVertical =
          typeof rawQueryVertical === 'string' && rawQueryVertical.trim()
            ? rawQueryVertical.trim()
            : typeof window !== 'undefined' && window.location?.search
              ? new URLSearchParams(window.location.search).get('vertical')
              : null;
        const hasQueryProspect = Boolean(
          queryProspect.outreachToken
          || queryProspect.organizationName
          || queryProspect.city
          || queryProspect.state
          || queryProspect.venueId
          || queryProspect.venueSlug
          || queryProspect.pokerTables,
        );

        const rawQueryRole = Array.isArray(router.query?.role)
          ? router.query.role[0]
          : router.query?.role;
        const explicitRole =
          typeof rawQueryRole === 'string' && rawQueryRole.trim()
            ? rawQueryRole.trim()
            : typeof window !== 'undefined' && window.location?.search
              ? new URLSearchParams(window.location.search).get('role')
              : null;
        if (explicitRole) {
          saveTabJaqkDemoRole(explicitRole);
        }

        // Immediately persist query/cookie prospect context into tab sessionStorage BEFORE launch & redirect
        let existingTabProspect = readTabProspectContext();
        if (hasQueryProspect) {
          const preLaunchMerged = mergeDemoProspectPrefill(
            queryProspect,
            existingTabProspect,
            null,
            { explicitVertical },
          );
          if (preLaunchMerged) {
            existingTabProspect = saveTabProspectContext(preLaunchMerged) || preLaunchMerged;
            setProspectCtx(existingTabProspect);
          }
        }

        const outreachToken =
          queryProspect.outreachToken || existingTabProspect?.outreachToken || '';
        const launchSurface = safeTarget || '/commander/dashboard';

        const res = await fetch('/api/commander/demo/jaqk-launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ surface: launchSurface, outreachToken }),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data?.ok || !data?.access_token || !data?.user) {
          throw new Error(data?.error || 'Could Not Launch Club JAQK Sample Session. Please Try Again.');
        }

        const supabase = await loadSupabase();
        if (data.refresh_token) {
          await supabase.auth.setSession({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
          });
        }

        try {
          releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage);
          localStorage.setItem('commander_demo_mode', 'jaqk');
          localStorage.setItem('commander_active_venue_id', '1996');
          const launchedTid = String(data?.floor?.liveTournament?.id || '').trim();
          if (launchedTid) {
            window.sessionStorage.setItem('jaqk_live_tournament_id', launchedTid);
          }
        } catch {
          /* localStorage unavailable in restricted private mode */
        }

        try {
          const serverPrefill =
            data?.prospectPrefill && typeof data.prospectPrefill === 'object'
              ? data.prospectPrefill
              : null;
          const initialSurfaceKey = resolveJaqkDemoSurfaceKey(launchSurface, 'dashboard');
          const mergedPayload = mergeDemoProspectPrefill(
            queryProspect,
            existingTabProspect,
            serverPrefill,
            { explicitVertical, initialSurfaceKey },
          );
          if (mergedPayload) {
            const mergedProspect = saveTabProspectContext(mergedPayload);
            if (mergedProspect) {
              window.sessionStorage.setItem(
                PROSPECT_CONTEXT_SESSION_KEY,
                JSON.stringify(mergedProspect),
              );
              setProspectCtx(mergedProspect);
            } else {
              setProspectCtx(mergedPayload);
            }
          }
          if (safeTarget) {
            sessionStorage.setItem('commander_return_url', safeTarget);
          }
        } catch {
          /* Storage unavailable in restricted private mode */
        }

        setStatusMessage('Minting Verified Staff Session For Club JAQK...');
        const completed = await completeCommanderLogin(data.user, data.access_token, {
          preferredVenueId: 1996,
          remember: true,
          redirectTo: safeTarget || '/commander/dashboard',
        });

        if (completed !== true) {
          throw new Error(completed?.error || 'Could Not Complete Sample Floor Sign-In. Please Try Again.');
        }
      } catch (err) {
        setError(err?.message || 'Sample Floor Launch Failed. Please Try Again.');
        setLaunching(false);
      }
    },
    [launching, router.query],
  );

  // Auto-trigger 1-click sign-in on mount unless ?manual=1 is requested
  useEffect(() => {
    if (!router.isReady) return;
    if (router.query.manual === '1') {
      setStatusMessage('Select Any Poker Room Surface Below Or Launch Instant Full Access.');
      return;
    }
    if (autoLaunchedRef.current) return;
    autoLaunchedRef.current = true;
    handleLaunch();
  }, [router.isReady, router.query.manual, handleLaunch]);

  const isFastDirectLaunch = Boolean(router.query.fast === '1' && router.query.manual !== '1' && !error);
  const liveTourney = floor.liveTournament || DEFAULT_FLOOR_SNAPSHOT.liveTournament;

  if (isFastDirectLaunch) {
    return (
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex items-center justify-center px-4">
        <SEOHead
          title="Club Commander 24/7 Live Sample - Club JAQK"
          description="Opening Club JAQK 24/7 Live Sample Poker Room."
          noindex={true}
        />
        <main className="w-full max-w-md rounded-2xl border border-[#445E77] bg-[#0A1829] p-6 text-center shadow-2xl space-y-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#1054AE]/50 bg-[#1054AE]/15 px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            <span className="h-2 w-2 rounded-full bg-[#1054AE] animate-pulse" aria-hidden="true" />
            <span>Club JAQK 24/7 Live Sample</span>
          </div>
          <h1 className="text-xl font-extrabold text-white">Opening Live Sample Floor</h1>
          <p className="text-sm text-[#BDD0E2]" role="status" aria-live="polite">{statusMessage}</p>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between px-4 py-8 sm:px-6 lg:px-8">
      <SEOHead
        title="Club Commander 24/7 Live Sample - Club JAQK"
        description="Explore Club Commander Live 24/7 With 6 Running Cash Games, Active Waitlist, And Live Ticking Tournaments At Club JAQK."
        noindex={true}
      />

      <main className="mx-auto w-full max-w-4xl my-auto">
        <div className="rounded-2xl border border-slate-700/80 bg-slate-900 p-6 sm:p-8 shadow-2xl">
          {/* Top live badge */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-slate-800">
            <div className="inline-flex items-center gap-2.5 rounded-full border border-blue-500/40 bg-blue-500/15 px-3.5 py-1.5 text-xs font-bold tracking-wider text-blue-300 uppercase">
              <span className="h-2.5 w-2.5 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
              <span>Club JAQK 24/7 Live Sample Room</span>
            </div>
            <div className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-300">
              <KeyRound className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
              <span>Sample Login: demo@clubjaqk.com / ClubJAQK247! / PIN: 1234</span>
            </div>
          </div>

          {/* Headline & Status */}
          <div className="mt-6">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Experience Club Commander Live Inside Club JAQK
            </h1>
            <p className="mt-2 text-sm sm:text-base text-slate-400">
              {statusMessage}
            </p>
          </div>

          {/* Live Telemetry Grid */}
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-blue-400">
                <Activity className="h-4 w-4" aria-hidden="true" />
                <span>6 Cash Games Running</span>
              </div>
              <p className="mt-2 text-2xl font-extrabold text-white">
                {floor.runningCashGamesCount} Active Tables
              </p>
              <p className="mt-1 text-xs text-slate-400">
                1/2, 1/3, 2/5, 5/10 NLH + 1/2/5 &amp; 2/5/10 PLO
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-blue-300">
                <Clock className="h-4 w-4" aria-hidden="true" />
                <span>Live Tournament Clock Ticking</span>
              </div>
              <p className="mt-2 text-2xl font-extrabold text-white font-mono">
                Level {liveTourney.currentLevel || 3} · {formatClockMmSs(clockSeconds)}
              </p>
              <p className="mt-1 text-xs text-slate-400 truncate">
                {liveTourney.playersRemaining || 41}/{liveTourney.entries || 54} Players · ${(liveTourney.prizePool || 10800).toLocaleString()} Pool
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                <Users className="h-4 w-4 text-blue-400" aria-hidden="true" />
                <span>Active Waitlist</span>
              </div>
              <p className="mt-2 text-2xl font-extrabold text-white">
                {floor.activeWaitlistCount} Players Queued
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Live Desk, Lobby TV, And Kiosk Synced
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-200"
            >
              {error}
            </div>
          )}

          {/* Primary 1-Click Action */}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => handleLaunch()}
              disabled={launching}
              aria-busy={launching}
              className="cmd-btn cmd-btn-primary inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-xl px-6 py-3 text-sm font-bold text-white"
            >
              {launching ? (
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{launching ? 'Signing Into Club JAQK...' : 'Enter Live Sample Floor Now'}</span>
            </button>

            <Link
              href="/commander/login?manual=1"
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:border-slate-500 hover:text-white transition-colors"
            >
              <span>Back To Operator Sign-In</span>
            </Link>

            <a
              href={buildUseInMyRoomHref(prospectCtx)}
              title={
                prospectCtx?.organizationName
                  ? `Launch Club Commander For ${prospectCtx.organizationName}`
                  : 'Use Club Commander In My Room'
              }
              data-testid="jaqk-use-in-my-room-link"
              className="ml-auto inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-blue-500/50 px-4 py-3 text-sm font-bold text-blue-300 hover:border-blue-400 hover:text-white transition-colors"
            >
              <span>Use In My Room</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>

          {/* Direct Surface Deep-Links */}
          <div className="mt-7 pt-6 border-t border-slate-800">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Jump Straight To Any Live Surface
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {SAMPLE_SURFACES.map(({ label, path, Icon }) => (
                <button
                  key={path}
                  type="button"
                  disabled={launching}
                  onClick={() => handleLaunch(path)}
                  className="cmd-satin-btn flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-700/80 px-3 py-2 text-left text-xs font-semibold text-slate-200 hover:border-blue-500/60 transition-colors"
                >
                  <Icon className="h-4 w-4 shrink-0 text-blue-400" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
