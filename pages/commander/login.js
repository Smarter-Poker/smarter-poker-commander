/**
 * Commander Owner/Manager Login Page
 * Email + Password for venue owners
 * SmarterPoker color scheme
 *
 * [2026-08-19] Added SSO bridge: if user is already signed in on smarter.poker
 * (detected via shared 'smarter-poker-auth' localStorage key), a
 * "Continue as [email]" button appears so they never need to re-enter credentials.
 *
 * [2026-09-03] ROOT-CAUSE FIX. Every sign-in path on this page (password,
 * Google, silent restore, ?expired=1 recovery, SSO) ended in a call to
 * `completeLogin()`, which no longer existed in this file. Supabase accepted
 * the credentials and then the page threw `completeLogin is not defined` -
 * shown to the user as the login error. Login completion now lives in the
 * shared staffSession module (same code the /auth/sso page uses).
 *
 * Also fixed here:
 *   - "Continue As Smarter.Poker" was a dead button whenever this page was
 *     opened directly on commander.smarter.poker (no hub session in THIS
 *     origin's localStorage => onClick was undefined). It now bridges through
 *     the smarter.poker origin (?bridge=1), which holds the hub session and
 *     hands back a one-time SSO token - no second login.
 *   - When a Supabase session already exists on this origin, "Continue"
 *     completes the login directly instead of a needless SSO round-trip.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import SEOHead from '../../src/components/seo/SEOHead';
import Link from 'next/link';
import {
  completeCommanderLogin,
  consumeReturnUrl,
  isStaffSessionHealthy,
  readStaffSession,
} from '../../src/lib/commander/staffSession';
import {
  extractSafeRedirectParam,
  resolvePlayerLoginTarget,
  safeAllowedOriginUrl,
  safeRedirectPath,
} from '../../src/lib/commander/safeRedirectPath';
export { resolvePlayerLoginTarget };
import CommanderEntryShell from '../../src/components/commander/auth/CommanderEntryShell';
import entryStyles from '../../src/components/commander/auth/CommanderEntryShell.module.css';

// Lazy-loaded Forgot Password & Staff Quick-PIN modals + auth helpers so
// /commander/login stays well under its first-load JS budget (P6-14).
const LoginAuthModals = dynamic(
  () => import('../../src/components/commander/auth/LoginAuthModals'),
  { ssr: false }
);

let loginHelpersPromise = null;
function loadLoginHelpers() {
  if (!loginHelpersPromise) {
    loginHelpersPromise = import('../../src/lib/commander/loginLazyHelpers');
  }
  return loginHelpersPromise;
}

function SpinnerIcon({ className }) {
  return (
    <svg
      className={className}
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="6 3 20 12 6 21 6 3" />
    </svg>
  );
}

const HUB_ORIGIN = process.env.NEXT_PUBLIC_MAIN_HUB_URL || 'https://smarter.poker';

function loadSupabase() {
  return import('../../src/lib/supabase').then((m) => m.supabase);
}

function isHubOrigin() {
  if (typeof window === 'undefined') return false;
  try { return window.location.origin === new URL(HUB_ORIGIN).origin; } catch { return false; }
}

// 2026-11-27 root cause (Dan: "its making you log in again when you click to
// open it"): localStorage is origin-scoped, so commander.smarter.poker only
// holds a platform session after a bridge. When that local copy is missing
// (first visit, cleared storage, Safari ITP eviction, an expired refresh
// token) this page used to show the password form and wait for a click on
// "Continue As Smarter.Poker". It now takes that hop itself, once: it goes to
// the hub origin, which still has the platform session, and comes straight
// back signed in through /auth/sso. The tab-scoped marker below is the loop
// breaker - if we are back within AUTO_BRIDGE_WINDOW_MS the hop already ran
// and failed (or the hub has no session), so the form is shown instead.
const AUTO_BRIDGE_KEY = 'commander_auto_bridge_ts';
const AUTO_BRIDGE_WINDOW_MS = 2 * 60 * 1000;
let pendingBridgeQuery = '';

function autoBridgeThroughHub() {
  if (typeof window === 'undefined' || isHubOrigin()) return false;
  // Never kick an installed standalone/fullscreen Home Screen PWA out of its
  // origin into an OS In-App Browser sheet with a permanent domain bar.
  try {
    if (
      window.navigator?.standalone === true
      || window.matchMedia?.('(display-mode: standalone)')?.matches
      || window.matchMedia?.('(display-mode: fullscreen)')?.matches
    ) {
      return false;
    }
  } catch { /* ignore restricted matchMedia */ }
  try {
    const last = Number(sessionStorage.getItem(AUTO_BRIDGE_KEY) || 0);
    if (Date.now() - last < AUTO_BRIDGE_WINDOW_MS) return false;
    sessionStorage.setItem(AUTO_BRIDGE_KEY, String(Date.now()));
  } catch {
    // No sessionStorage means no loop breaker - never auto-redirect blind.
    return false;
  }
  window.location.replace(`${HUB_ORIGIN}/commander/login?bridge=1${pendingBridgeQuery}`);
  return true;
}

export default function CommanderLogin() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [rememberMe, setRememberMe] = useState(true);
  const [checkingSession, setCheckingSession] = useState(true);
  const [showReset, setShowReset] = useState(false);
  const [activeAuthModal, setActiveAuthModal] = useState(null); // null | 'forgot' | 'pin'

  // SSO bridge state - set when a smarter.poker session is readable from
  // THIS origin's localStorage (same-origin /commander/* rewrite path).
  const [ssoEmail, setSsoEmail] = useState(null);
  const [ssoLoading, setSsoLoading] = useState(false);

  /**
   * Finish a Commander login for an authenticated Supabase user. Resolves
   * `true` when we are navigating away, `false` when the form should stay
   * (the specific reason is already in `error`).
   */
  const completeLogin = useCallback(async (user, accessToken, remember = true) => {
    const helpers = await loadLoginHelpers();
    // Always release any leftover walk-up kiosk confinement flag when a user
    // completes an authenticated login, even if a prior locked kiosk session had
    // already scrubbed `commander_staff` to null.
    try {
      localStorage.removeItem('commander_kiosk_locked');
      localStorage.removeItem('commander_kiosk_device_token');
      localStorage.removeItem('commander_kiosk_venue');
      sessionStorage.removeItem('commander_kiosk_pin_handoff');
    } catch { /* storage unavailable */ }
    // If another operator was previously signed in on this terminal, wipe
    // their cached cage/player/EIN/IndexedDB/SW state before switching sessions.
    const previousStaff = readStaffSession();
    if (
      previousStaff &&
      ((previousStaff.user_id && String(previousStaff.user_id) !== String(user?.id || '')) ||
        (!previousStaff.user_id && previousStaff.id))
    ) {
      await helpers.purgeSensitiveOperatorState({ preserveReturnUrl: true });
    }
    const result = await helpers.loginWithDeviceClub(user, options => completeCommanderLogin(user, accessToken, { ...options, remember }), remember);
    if (result === true) return true;
    helpers.reportLoginFailure('login', result?.error || 'completion failed', { status: result?.status });
    setError(result?.error || 'Sign-In Could Not Be Completed. Please Try Again.');
    return false;
  }, []);

  // Pre-fill email from stored staff data if available (remember me)
  useEffect(() => {
    try {
      const staffData = JSON.parse(localStorage.getItem('commander_staff') || '{}');
      if (staffData.email) setEmail(staffData.email);
    } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    // NOTE: the ?expired=1 message is set by checkExistingSession only when
    // silent recovery fails - setting it here flashed 'Session Expired' at
    // users who were about to be signed straight back in.
    // Show 'no subscription' message for OAuth users who signed in but don't have a Commander account
    if (router.query.no_sub === '1') {
      setError('No Active Club Commander Subscription Found. Please Sign Up Below To Create Your Venue.');
    }

    // -- SSO Bridge Detection ----------------------------------------------
    // Both apps use the storage key 'smarter-poker-auth', so when this page
    // is served through the smarter.poker/commander/* rewrite the hub session
    // is right here in localStorage. On commander.smarter.poker it is not
    // (localStorage is origin-scoped) - that case is handled by the
    // cross-origin bridge in handleSSOContinue.
    try {
      const authRaw = localStorage.getItem('smarter-poker-auth');
      if (authRaw) {
        const auth = JSON.parse(authRaw);
        const userEmail = auth?.user?.email;
        if (userEmail) {
          setSsoEmail(userEmail);
        }
      }
    } catch (e) { /* localStorage may be unavailable */ }
  }, [router.query.expired, router.query.no_sub]); // eslint-disable-line react-hooks/exhaustive-deps

  // -- Cross-origin bridge: hand a hub session to commander.smarter.poker --
  // Runs on the smarter.poker origin (where the hub session lives). Calls the
  // hub SSO endpoint with the local access token and redirects to
  // commander.smarter.poker/auth/sso?token=... which completes the login
  // there. Returns false when there is no local session to bridge.
  const bridgeToCommanderOrigin = useCallback(async () => {
    // getSession() refreshes an expired access token before handing it over;
    // the raw localStorage copy may be an hour stale.
    const supabase = await loadSupabase();
    const { data: { session } } = await supabase.auth.getSession();
    const accessToken = session?.access_token || null;
    if (!accessToken) return false;

    const ssoRes = await fetch(`${HUB_ORIGIN}/api/auth/commander-sso`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`,
      },
      credentials: 'include',
    });
    const ssoData = await ssoRes.json().catch(() => ({}));
    const safeSsoUrl = safeAllowedOriginUrl(
      ssoData.url,
      typeof window !== 'undefined' ? [window.location.origin] : [],
      null
    );
    if (!ssoRes.ok || !safeSsoUrl) {
      throw new Error(ssoData.error || 'SSO Failed. Please Sign In With Your Email And Password Below.');
    }
    window.location.href = safeSsoUrl;
    return true;
  }, []);

  // Auto-restore session - silently sign in whenever a Supabase session exists
  useEffect(() => {
    // 2026-08-20: wait for the router so ?expired=1 is actually readable -
    // running before isReady could miss the expired branch, redirect to the
    // dashboard with the stale staff session, and re-enter the bounce loop.
    if (!router.isReady) return;
    // Validate any explicit ?next= / ?redirect= / ?returnTo= query parameter
    // strictly before stashing it; unsafe or external targets are dropped.
    const explicitReturn = extractSafeRedirectParam(router.query, null, {
      allowedPrefixes: ['/commander'],
      disallowPrefixes: ['/commander/login'],
    });
    const playerReturnTarget = resolvePlayerLoginTarget(router.query);
    let priorReturnDemoUrl = '';
    try {
      priorReturnDemoUrl = sessionStorage.getItem('commander_return_url') || '';
      if (/[?&]demo=jaqk(?:&|$)/i.test(priorReturnDemoUrl) && !sessionStorage.getItem('jaqk_dl')) {
        sessionStorage.setItem('jaqk_dl', priorReturnDemoUrl);
      }
    } catch { /* Storage may be unavailable. */ }
    if (explicitReturn) {
      try { sessionStorage.setItem('commander_return_url', explicitReturn); } catch { /* Storage may be unavailable. */ }
    }
    // Show a manual reset button if stuck for > 4s
    const stuckTimeout = setTimeout(() => setShowReset(true), 4000);
    // Force stop checking if stuck for > 8s
    const safetyTimeout = setTimeout(() => setCheckingSession(false), 8000);
    const stopTimers = () => { clearTimeout(safetyTimeout); clearTimeout(stuckTimeout); };

    async function checkExistingSession() {
      try {
        const hasJaqkDeepLink =
          String(router.query.demo || '').toLowerCase() === 'jaqk'
          || /[?&]demo=jaqk(?:&|$)/i.test(priorReturnDemoUrl)
          || (typeof window !== 'undefined'
            && (/[?&]demo=jaqk(?:&|$)/i.test(window.location.search || '')
              || Boolean(window.sessionStorage?.getItem('jaqk_dl'))
              || /[?&]demo=jaqk(?:&|$)/i.test(window.sessionStorage?.getItem('commander_return_url') || '')));
        if (hasJaqkDeepLink) {
          const { runJaqkDeepLinkAutoSignIn } = await import('../../src/components/commander/demo/ClubJaqkDemoSandboxBar');
          const dlOutcome = await runJaqkDeepLinkAutoSignIn({ routerQuery: router.query });
          if (dlOutcome?.triggered && !dlOutcome?.error) {
            stopTimers();
            return;
          }
          if (dlOutcome?.error) {
            setError(dlOutcome.error);
            stopTimers();
            setCheckingSession(false);
            return;
          }
        }
        const helpers = await loadLoginHelpers();
        helpers.restoreDashboardCategory(window.sessionStorage, document.referrer, window.location.origin);
        pendingBridgeQuery = helpers.dashboardBridgeQuery(window.sessionStorage);
        if (router.query.manual === '1' || router.query.demo === '1') {
          if (router.query.demo === '1') {
            setEmail((prev) => prev || 'demo@clubjaqk.com');
          }
          stopTimers();
          setCheckingSession(false);
          return;
        }
        // -- ?bridge=1: we were sent here from commander.smarter.poker to pick
        // up the hub session that only exists on THIS origin. If it is here,
        // hop straight back with a one-time SSO token. If it is not, the user
        // is signed out of the platform entirely - show the form.
        if (router.query.bridge === '1' && isHubOrigin()) {
          const category = router.query.card;
          if (typeof category === 'string' && /^[a-z]{1,32}$/.test(category)) {
            try { sessionStorage.setItem('commander_return_url', '/commander/dashboard?card=' + category); } catch { /* Storage may be unavailable. */ }
          }
          try {
            const bridged = await bridgeToCommanderOrigin();
            if (bridged) { stopTimers(); return; }
          } catch (e) {
            console.warn('[SSO] bridge failed:', e?.message || e);
            setError(e?.message || 'SSO Failed. Please Sign In With Your Email And Password Below.');
          }
          stopTimers();
          setCheckingSession(false);
          return;
        }

        // -- ?expired=1: the server rejected the commander staff session --
        // 2026-08-20 FIX: this handler previously wiped 'smarter-poker-auth'
        // (the SHARED hub session) and called supabase.auth.signOut(), logging
        // the user out of the ENTIRE platform whenever the commander staff
        // session lapsed. Only the commander_* state is cleared; if the
        // Supabase session is still valid we silently mint a FRESH signed
        // staff session instead of demanding credentials.
        if (router.query.expired === '1') {
          localStorage.removeItem('commander_staff');
          localStorage.removeItem('commander_venue');
          localStorage.removeItem('commander_subscription');

          // Loop breaker: if a silent recovery was already attempted in the
          // last 60s and we are back here, the server is rejecting even
          // fresh sessions - stop retrying and show the form instead of
          // bouncing dashboard<->login forever.
          let recentAttempt = false;
          try {
            const last = Number(sessionStorage.getItem('commander_expired_recovery_ts') || 0);
            recentAttempt = Date.now() - last < 60 * 1000;
          } catch { /* ignore */ }

          const supabase = await loadSupabase();
          const { data: { session } } = await supabase.auth.getSession();
          let recoveryTried = false;
          if (session?.user && !recentAttempt) {
            try { sessionStorage.setItem('commander_expired_recovery_ts', String(Date.now())); } catch { /* ignore */ }
            stopTimers();
            if (playerReturnTarget) {
              window.location.href = playerReturnTarget;
              return;
            }
            recoveryTried = true;
            const ok = await completeLogin(session.user, session.access_token).catch(() => false);
            if (ok) return; // redirecting to dashboard with a fresh session
          }
          // No platform session on THIS origin: the hub may still hold one.
          if (!session?.user && !playerReturnTarget && autoBridgeThroughHub()) { stopTimers(); return; }
          stopTimers();
          // completeLogin sets its own, more specific error when it fails -
          // only show the generic expiry message when we could not even try
          if (!recoveryTried) setError('Your Session Has Expired. Please Sign In Again.');
          setCheckingSession(false);
          return;
        }

        // -- An explicit Sign Out outranks the silent sign-in --
        // 2026-09-04: Sign Out clears the staff session, so an unhealthy staff
        // session plus a surviving Supabase session (the exact state a failed
        // signOut leaves behind) made the block below re-mint the login and
        // bounce back to the dashboard. The user saw a flash and no logout.
        // CommanderLayout.handleLogout sets this marker; it is honoured once
        // and deleted, so it can never wedge a user out of a working session.
        try {
          if (sessionStorage.getItem('commander_explicit_logout')) {
            sessionStorage.removeItem('commander_explicit_logout');
            stopTimers();
            setCheckingSession(false);
            return;
          }
        } catch { /* private mode - fall through to the normal path */ }

        // -- Silent sign-in whenever a Supabase session exists --
        // If a valid Supabase session exists, complete the commander login
        // automatically - the user should NEVER be asked to re-authenticate
        // while their platform session is alive. A healthy (signed, unexpired)
        // staff session goes straight to the dashboard; anything else is
        // re-minted from the live session first.
        const supabase = await loadSupabase();
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          stopTimers();
          if (playerReturnTarget) {
            window.location.href = playerReturnTarget;
            return;
          }
          if (String(session.user.email || '').trim().toLowerCase() === 'demo@clubjaqk.com') {
            try {
              localStorage.removeItem('commander_kiosk_locked');
              localStorage.removeItem('commander_kiosk_device_token');
              localStorage.removeItem('commander_kiosk_venue');
              localStorage.setItem('commander_demo_mode', 'jaqk');
              localStorage.setItem('commander_active_venue_id', '1996');
              localStorage.setItem('club_page_popup_dismissed', new Date().toISOString());
            } catch { /* ignore storage restrictions */ }
          }
          // A healthy staff session is only reusable when it belongs to THIS
          // Supabase user - a different account signed in on the same device
          // must get its own session, not the previous owner's venue.
          if (isStaffSessionHealthy() && readStaffSession()?.user_id === session.user.id && !helpers.readDeviceClubPreference(session.user.id)) {
            try {
              localStorage.removeItem('commander_kiosk_locked');
              localStorage.removeItem('commander_kiosk_device_token');
            } catch { /* ignore */ }
            window.location.href = safeRedirectPath(consumeReturnUrl(), '/commander/dashboard', {
              allowedPrefixes: ['/commander'],
              disallowPrefixes: ['/commander/login'],
            });
            return;
          }
          const ok = await completeLogin(session.user, session.access_token).catch(() => false);
          if (ok) return;
          setCheckingSession(false);
          return;
        }

        // No session - try to refresh (works when a refresh token survives)
        const { data: { session: refreshed } } = await supabase.auth.refreshSession();
        if (refreshed?.user) {
          stopTimers();
          if (playerReturnTarget) {
            window.location.href = playerReturnTarget;
            return;
          }
          if (isStaffSessionHealthy() && readStaffSession()?.user_id === refreshed.user.id && !helpers.readDeviceClubPreference(refreshed.user.id)) {
            window.location.href = safeRedirectPath(consumeReturnUrl(), '/commander/dashboard', {
              allowedPrefixes: ['/commander'],
              disallowPrefixes: ['/commander/login'],
            });
            return;
          }
          const ok = await completeLogin(refreshed.user, refreshed.access_token).catch(() => false);
          if (ok) return;
          setCheckingSession(false);
          return;
        }

        // Refresh failed - keep commander_remember and staff email for pre-fill
        localStorage.removeItem('commander_venue');
        localStorage.removeItem('commander_subscription');

        // Nothing on this origin: pick the platform session up from the hub
        // before ever asking for a password (skip for player-only routes so
        // players never bounce through staff /auth/sso -> check-subscription).
        if (!playerReturnTarget && autoBridgeThroughHub()) { stopTimers(); return; }

        // A staff session is still stored (a PIN terminal session, or one the
        // server refused): ask the server. An expired or forged one used to
        // land here with no word of why (D-18).
        if (await helpers.staleStaffSessionRejected()) {
          setError('Your Session Has Expired. Please Sign In Again.');
        }
      } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }

      stopTimers();
      setCheckingSession(false);
    }

    checkExistingSession();
    return stopTimers;
  }, [router.isReady]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email || !password) return;

    setLoading(true);
    setError(null);

    try {
      // The shared demo login never signs in on the player site, where it would
      // replace the visitor's own Smarter.Poker login. Its page opens it.
      if (email.trim().toLowerCase() === 'demo@clubjaqk.com') {
        const { demoUrlOffPlayerSite } = await import('../../src/lib/commander/clubJaqkDemoProspect');
        const offPlayerSite = demoUrlOffPlayerSite({ hostname: window.location.hostname, search: '?fast=1' });
        if (offPlayerSite) {
          window.location.href = offPlayerSite;
          return;
        }
      }

      // Sign in with Supabase
      const supabase = await loadSupabase();
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password
      });

      if (authError) throw authError;

      const playerReturnTarget = resolvePlayerLoginTarget(router.query);
      if (playerReturnTarget) {
        window.location.href = playerReturnTarget;
        return;
      }

      if (email.trim().toLowerCase() === 'demo@clubjaqk.com') {
        try {
          localStorage.removeItem('commander_kiosk_locked');
          localStorage.removeItem('commander_kiosk_device_token');
          localStorage.removeItem('commander_kiosk_venue');
          localStorage.setItem('commander_demo_mode', 'jaqk');
          localStorage.setItem('commander_active_venue_id', '1996');
          localStorage.setItem('club_page_popup_dismissed', new Date().toISOString());
        } catch {
          /* ignore storage restrictions */
        }
        // Pulse 24/7 Club JAQK live floor heartbeat & mint commander_admin_session PIN cookie
        // without creating a second competing GoTrue password session (`pulseOnly: true`).
        await fetch('/api/commander/demo/jaqk-launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ surface: '/commander/dashboard', pulseOnly: true }),
        }).catch(() => null);
      }

      const ok = await completeLogin(data.user, data.session.access_token, rememberMe);
      if (ok) return; // navigating
    } catch (err) {
      console.warn('Login error:', err);
      // Wrong password is not an incident; anything else after Supabase
      // answered is (that is exactly what the missing-completeLogin bug was).
      if (!/invalid login credentials/i.test(err?.message || '')) {
        loadLoginHelpers().then((h) => h.reportLoginFailure('login', err)).catch(() => {});
      }
      if (err.name === 'AbortError') {
        setError('Login Timed Out. Please Check Your Connection And Try Again.');
      } else {
        setError(err.message || 'Invalid Email Or Password');
      }
    } finally {
      setLoading(false);
    }
  }

  // -- SSO Continue handler ---------------------------------------------
  // "Continue As Smarter.Poker". Three situations:
  //   1. A Supabase session is readable on THIS origin -> complete the
  //      Commander login directly (no round-trip needed).
  //   2. We are on commander.smarter.poker with no local session -> send the
  //      browser to smarter.poker/commander/login?bridge=1, where the hub
  //      session lives; that page mints a one-time SSO token and returns to
  //      commander.smarter.poker/auth/sso to finish.
  //   3. We are already on the hub origin with no session -> nothing to
  //      bridge; the user is signed out of the platform.
  const handleSSOContinue = async () => {
    setError(null);
    setSsoLoading(true);
    try {
      const supabase = await loadSupabase();
      const { data: { session } } = await supabase.auth.getSession();
      const playerReturnTarget = resolvePlayerLoginTarget(router.query);
      if (session?.user && session?.access_token) {
        if (playerReturnTarget) {
          window.location.href = playerReturnTarget;
          return;
        }
        const ok = await completeLogin(session.user, session.access_token);
        if (ok) return;
        setSsoLoading(false);
        return;
      }

      if (!isHubOrigin()) {
        // Inside an installed standalone/fullscreen Home Screen PWA on commander.smarter.poker,
        // never jump cross-origin to smarter.poker (iPadOS opens an out-of-scope URL top bar).
        const inStandalonePwa =
          window.navigator?.standalone === true
          || window.matchMedia?.('(display-mode: standalone)')?.matches
          || window.matchMedia?.('(display-mode: fullscreen)')?.matches;
        if (inStandalonePwa) {
          setError('Please Sign In With Your Email And Password Below.');
          setSsoLoading(false);
          return;
        }
        const helpers = await loadLoginHelpers();
        window.location.href = `${HUB_ORIGIN}/commander/login?bridge=1${helpers.dashboardBridgeQuery(sessionStorage)}`;
        return;
      }

      // Hub origin, no session anywhere: the user really is signed out.
      setError('You Are Not Signed In To Smarter.Poker. Please Sign In Below.');
      setSsoLoading(false);
    } catch (err) {
      console.warn('[SSO] Continue error:', err);
      setError('SSO Sign-In Failed. Please Use Email And Password Below.');
      setSsoLoading(false);
    }
  };


  // OAuth return path (/auth/callback redirects here with ?oauth=1 once the
  // Supabase session is established) - finish the subscription check.
  useEffect(() => {
    if (router.query.oauth !== '1') return;
    (async () => {
      try {
        setLoading(true);
        const supabase = await loadSupabase();
        const { data: { session } } = await supabase.auth.getSession();
        const playerReturnTarget = resolvePlayerLoginTarget(router.query);
        if (session?.user) {
          if (playerReturnTarget) {
            window.location.href = playerReturnTarget;
            return;
          }
          const ok = await completeLogin(session.user, session.access_token);
          if (ok) return;
        } else {
          setError('Sign-In Could Not Be Completed. Please Try Again.');
        }
      } catch (err) {
        console.warn('OAuth completion error:', err);
        setError(err.message || 'Sign-In Could Not Be Completed.');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query.oauth]);

  async function handleOAuthSignIn(provider) {
    try {
      setLoading(true);
      setError(null);
      const supabase = await loadSupabase();
      const playerReturnTarget = resolvePlayerLoginTarget(router.query);
      const oauthRedirect = playerReturnTarget
        ? `${window.location.origin}/commander/login?oauth=1&mode=player&redirect=${encodeURIComponent(playerReturnTarget)}`
        : `${window.location.origin}/commander/login?oauth=1`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: oauthRedirect,
        },
      });
      if (error) throw error;
    } catch (err) {
      console.warn('OAuth Error:', err);
      setError(err.message || `Failed To Sign In With ${provider}`);
      setLoading(false);
    }
  }

  // Every entry state shares the responsive landing presentation. The
  // existing session recovery and authentication handlers above remain the
  // sole owners of signing in; artwork never supplies labels or hit targets.
  if (checkingSession) {
    return (
      <CommanderEntryShell variant="status">
        <SEOHead
          title="Club Commander - Signing In"
          description="Opening Your Club Commander Poker Room."
          noindex={true}
        />
        <section className={entryStyles.panel} aria-labelledby="commander-checking-title">
          <div role="status" aria-live="polite" aria-atomic="true">
            <SpinnerIcon className={`${entryStyles.statusIcon} ${entryStyles.loadingIcon}`} />
            <h2 id="commander-checking-title" className={entryStyles.panelHeading}>Checking Your Session</h2>
            <p className={entryStyles.panelDescription}>Getting Your Poker Room Ready.</p>
          </div>
          {showReset && (
            <button
              type="button"
              onClick={() => setCheckingSession(false)}
              className={entryStyles.secondaryAction}
            >
              Taking Too Long? Sign In Manually
            </button>
          )}
        </section>
      </CommanderEntryShell>
    );
  }

  return (
    <>
      <CommanderEntryShell variant="login">
        <SEOHead
          title="Club Commander - Sign In"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <section className={entryStyles.panel} aria-labelledby="commander-login-title">
          <h2 id="commander-login-title" className={entryStyles.panelHeading}>Welcome To Club Commander</h2>
          <p className={entryStyles.panelDescription}>Use Your Smarter.Poker Account To Open Your Room.</p>

          <button
            type="button"
            onClick={handleSSOContinue}
            disabled={ssoLoading || loading}
            aria-busy={ssoLoading}
            className={entryStyles.primaryAction}
            title="Continue With SSO"
          >
            {ssoLoading && <SpinnerIcon className={entryStyles.inlineSpinner} />}
            <span>{ssoLoading ? 'Signing In...' : 'Continue As ' + (ssoEmail || 'Smarter.Poker')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleOAuthSignIn('google')}
            disabled={loading || ssoLoading}
            className={entryStyles.oauthAction}
            title="Continue With Google"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path fill="currentColor" d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-1.99 3.02v2.51h3.22c1.88-1.73 2.99-4.28 2.99-7.36Z" />
              <path fill="currentColor" d="M12 22c2.7 0 4.96-.9 6.61-2.41l-3.22-2.51c-.9.6-2.05.97-3.39.97-2.61 0-4.82-1.76-5.61-4.12H3.07v2.59A9.99 9.99 0 0 0 12 22Z" />
              <path fill="currentColor" d="M6.39 13.93A6 6 0 0 1 6.07 12c0-.67.12-1.32.32-1.93V7.48H3.07A10 10 0 0 0 2 12c0 1.61.38 3.14 1.07 4.52l3.32-2.59Z" />
              <path fill="currentColor" d="M12 5.95c1.47 0 2.79.51 3.83 1.51l2.87-2.87A9.62 9.62 0 0 0 12 2a9.99 9.99 0 0 0-8.93 5.48l3.32 2.59C7.18 7.71 9.39 5.95 12 5.95Z" />
            </svg>
            <span>Continue With Google</span>
          </button>

          <div className={entryStyles.divider}>Or Sign In With Email</div>

          {error && <p className={entryStyles.error} role="alert">{error}</p>}

          <form onSubmit={handleSubmit} className={entryStyles.form} aria-labelledby="commander-login-title">
            <div className={entryStyles.field}>
              <label htmlFor="commander-login-email" className={entryStyles.fieldLabel}>Email</label>
              <input
                id="commander-login-email"
                name="email"
                type="email"
                inputMode="email"
                aria-label="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="username"
                disabled={loading || ssoLoading}
                className={entryStyles.input}
                placeholder="Your Email Address"
              />
            </div>

            <div className={entryStyles.field}>
              <label htmlFor="commander-login-password" className={entryStyles.fieldLabel}>Password</label>
              <div className={entryStyles.passwordField}>
                <input
                  id="commander-login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  aria-label="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  disabled={loading || ssoLoading}
                  className={entryStyles.input}
                  placeholder="Your Password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className={entryStyles.passwordToggle}
                  aria-label={showPassword ? 'Hide Password' : 'Show Password'}
                  aria-pressed={showPassword}
                  title="Toggle Password Visibility"
                >
                  {showPassword ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="m1 1 22 22" /></svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" /><circle cx="12" cy="12" r="3" /></svg>
                  )}
                </button>
              </div>
            </div>

            <div className={entryStyles.formOptions}>
              <label className={entryStyles.rememberLabel}>
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  aria-label="Remember Me"
                />
                <span>Remember Me</span>
              </label>
              <button
                type="button"
                onClick={() => setActiveAuthModal('forgot')}
                className={entryStyles.textLink}
                aria-label="Forgot Password"
                title="Forgot Password"
              >
                Forgot Password?
              </button>
            </div>

            <button
              type="submit"
              disabled={loading || ssoLoading}
              aria-busy={loading}
              className={entryStyles.formSubmit}
              title="Sign In"
            >
              {loading && <SpinnerIcon className={entryStyles.inlineSpinner} />}
              {loading ? 'Signing In...' : 'Sign In'}
            </button>
          </form>

          <div className={entryStyles.formLinks}>
            <Link
              href="/commander/demo?fast=1"
              className={entryStyles.secondaryAction}
              title="Explore Live Sample Room (Club JAQK 24/7)"
            >
              <PlayIcon />
              <span>Explore Live Sample Room (Club JAQK 24/7)</span>
            </Link>
            <button
              type="button"
              onClick={() => setActiveAuthModal('pin')}
              className={entryStyles.secondaryAction}
            >
              Staff Quick-PIN Login
            </button>
            <p className={entryStyles.smallPrint}>New To Club Commander?</p>
            <Link href="/commander/register" className={entryStyles.textLink} title="Sign Up">
              Create Your Commander Account
            </Link>
          </div>
        </section>
      </CommanderEntryShell>

      {activeAuthModal && (
        <LoginAuthModals
          mode={activeAuthModal}
          initialEmail={email}
          onClose={() => setActiveAuthModal(null)}
        />
      )}
    </>
  );
}
