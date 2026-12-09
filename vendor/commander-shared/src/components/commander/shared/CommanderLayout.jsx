/**
 * Commander Layout - Global Header Component
 * Provides the consistent Club Commander top bar across ALL pages:
 *   [☰ Hamburger] [← Back] .............. [CLUB COMMANDER / Venue Name]
 * 
 * Tier-gated sidebar: items show 🔒 when locked for current tier.
 * 
 * Props:
 *   title       - page title for <Head> tag
 *   children    - page content
 *   renderGlobalHeader - optional renderer receiving { profileAvatar, onOpenMenu }
 */
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { X, Users, Clock, Layout, Map, Bell, Trophy,
  Monitor, DollarSign, Gift, Calendar, Tv, Activity, BarChart3,
  AlertTriangle, PlusCircle, Lock, Upload, QrCode, Settings, LogOut, Globe, Crown, FileText, Shield, AlertCircle, Timer
, ChevronDown, LayoutGrid, Printer } from 'lucide-react';
import CommanderErrorBoundary from './CommanderErrorBoundary';
import PageHeaderSlot from './PageHeaderSlot';
import FloorCallAlert from './FloorCallAlert';
import { canAccessRoute, getTierConfig, getMinimumTier, hasFeature, NAV_ROUTE_FEATURES } from '../../../lib/commander/tierConfig';
import { saveStaffOverride, readStaffOverride, clearStaffOverride } from '../../../lib/commander/staffOverride';
import { canRoleAccessRoute, isSensitiveRoute, sensitiveRootFor } from '../../../lib/commander/roleAccess';
import { pinGateOutcome } from '../../../lib/commander/pinGateResponse';
import useClubBranding from '../../../lib/commander/useClubBranding';
import { supabase } from '../../../lib/supabase';
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import CommanderEffectsProvider from './CommanderEffectsProvider';
import PushNotificationProvider from './PushNotificationProvider';
import useBusBridge from '../../../lib/commander/useBusBridge';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { mintStaffSession, refreshStaffSession, readStaffSession, isStaffSessionHealthy, currentAccessToken } from '../../../lib/commander/staffSession';

// Commander-only WebP header artwork must resolve to commander.smarter.poker
// in production even when this page is proxied through smarter.poker/commander/*.
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

const NAV_ITEMS = [
  { label: 'Dashboard', href: '/commander/dashboard', essential: true, icon: Layout },
  { divider: true },
  { label: 'Waitlist Desk', href: '/commander/waitlist/desk', essential: true, icon: Clock },
  { label: 'Members', href: '/commander/members', essential: true, icon: Users },
  { label: 'Tables', href: '/commander/tables', essential: true, icon: Layout },
  { label: 'Floor Map', href: '/commander/floor', essential: true, icon: Map },
  { label: 'Floor Calls', href: '/commander/floor-calls', essential: true, icon: Bell },
  { divider: true },
  { label: 'Tournaments', href: '/commander/tournaments', essential: true, icon: Trophy },
  { label: 'Tournament Director', href: '/commander/tournament-controls', icon: Timer },
  { label: 'Print Station', href: '/commander/print-station', icon: Printer },
  { label: 'Dealers', href: '/commander/dealers', icon: Users },
  { label: 'Kiosk', href: '/commander/kiosk', icon: Monitor },
  { divider: true },
  { label: 'Comps', href: '/commander/comps', icon: DollarSign },
  { label: 'Promotions', href: '/commander/promotions', icon: Gift },
  { label: 'Staff Schedule', href: '/commander/schedule', icon: Calendar },
  { label: 'TV Displays', href: '/commander/displays', icon: Tv },
  { label: 'Activity Feed', href: '/commander/activity', icon: Activity },
  { label: 'Reports', href: '/commander/reports', essential: true, icon: BarChart3 },
  { label: 'Incidents', href: '/commander/incidents', icon: AlertTriangle },
  { divider: true },
  { label: 'Open Cash Game', href: '/commander/open-game', essential: true, icon: PlusCircle },
  { label: 'Close Day', href: '/commander/close-day', essential: true, icon: Lock },
  { label: 'Live Arena Ledger', href: '/commander/arena-ledger', icon: Shield },
  { label: 'Member Import', href: '/commander/member-import', icon: Upload },
  { label: 'Membership Plans', href: '/commander/membership-plans', icon: Crown },
  { label: 'QR Code', href: '/commander/qr-code', icon: QrCode },
  { label: 'Settings', href: '/commander/settings', essential: true, icon: Settings },
];

// A room that lives in a handful of screens can shorten its menu. Nothing is
// hidden unless staff choose it on this device, and one tap brings it all back.
const MENU_ESSENTIALS_KEY = 'commander_menu_essentials_only';
const STAFF_LANG_KEY = 'commander_staff_lang';

// club-page-reminder:start
// Offered to whoever runs the room, on the dashboard only, at most weekly.
function shouldOfferClubPageReminder({ role, pathname, lastDismissed, now }) {
  return /^(owner|manager|admin)$/i.test(role || '')
    && /\/dashboard\/?$/.test(pathname || '')
    && !(now - new Date(lastDismissed || 0).getTime() < 6048e5);
}
// club-page-reminder:end

export default function CommanderLayout({ children, title, renderGlobalHeader }) {
  // ── Cross-tab EventBus bridge ──
  useBusBridge();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [essentialsOnly, setEssentialsOnly] = useState(false);
  useEffect(() => {
    try { setEssentialsOnly(localStorage.getItem(MENU_ESSENTIALS_KEY) === '1'); } catch (e) { /* storage unavailable */ }
  }, []);
  // Staff screen language (English or Spanish). The page-level translator
  // (StaffLanguageBridge in the consumer app) listens for the event below.
  const [staffLang, setStaffLang] = useState('en');
  useEffect(() => {
    try { setStaffLang(localStorage.getItem(STAFF_LANG_KEY) === 'es' ? 'es' : 'en'); } catch (e) { /* storage unavailable */ }
  }, []);
  const toggleStaffLang = () => {
    setStaffLang((prev) => {
      const next = prev === 'es' ? 'en' : 'es';
      try { localStorage.setItem(STAFF_LANG_KEY, next); } catch (e) { /* storage unavailable */ }
      try { window.dispatchEvent(new Event('commander:staff-lang')); } catch (e) { /* no window */ }
      return next;
    });
  };
  const toggleEssentialsOnly = () => {
    setEssentialsOnly((prev) => {
      const next = !prev;
      try { localStorage.setItem(MENU_ESSENTIALS_KEY, next ? '1' : '0'); } catch (e) { /* storage unavailable */ }
      return next;
    });
  };
  const [commanderAccounts, setCommanderAccounts] = useState([]);
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);


  const [staff, setStaff] = useState(null);
  // Same profile row and rule as the hub header (2026-11-27) - see
  // lib/commander/headerPortrait.js for why the storage guesses were wrong.
  const profileAvatar = useHeaderPortrait(supabase);

  // Multi-club account switcher. Declared AFTER `staff` on purpose: this
  // effect reads staff?.user_id in its dependency array, which is evaluated
  // during render, so placing it above the useState hit the temporal dead
  // zone and threw "Cannot access 'staff' before initialization" on every
  // Commander page (2026-08-20 fix).
  useEffect(() => {
    if (!staff?.user_id) return;
    const fetchAccounts = async () => {
      try {
        const CACHE_KEY = 'commander_accounts_v2_cache';
        const cached = sessionStorage.getItem(CACHE_KEY);
        if (cached) {
          try {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) {
              setCommanderAccounts(parsed);
              return;
            }
          } catch (e) { /* ignore */ }
        }
        
        // 2026-09-03: commanderFetch adds the Bearer token (this route needs it)
        // and self-heals the staff session on 401.
        // The /api/commander/ prefix resolves on BOTH origins (next.config.js
        // rewrite here, vercel.json forward on the hub). The bare /api/ path
        // 404'd whenever Commander was reached through smarter.poker, so
        // `Switch Account` never appeared for multi-club owners there.
        // Never write that prefix with a trailing wildcard here.
        // loginBridge.law.test.js strips comments with a naive block-comment
        // regex, so a slash-asterisk pair inside a line comment reads as a
        // block-comment opener and silently deletes the next sixty lines of
        // source before any pin is checked. Two pins failed that way on
        // 2026-09-04 while the code they guard was correct.
        const res = await commanderFetch('/api/commander/my-commander-accounts');
        if (res.ok) {
          const json = await res.json();
          // The API returns { clubs, staff_venues, home_groups } directly on the root of the response, NOT inside json.data.accounts
          const combined = [];
          
          if (json.clubs) {
            json.clubs.forEach(club => {
              combined.push({
                venue_id: club.venue_id,
                venue_name: club.venue?.name || 'My Venue',
                role: 'owner',
                sub_tier: club.tier,
                club_logo: club.logo_url
              });
            });
          }
          
          if (json.staff_venues) {
            json.staff_venues.forEach(sv => {
              combined.push({
                venue_id: sv.venue_id,
                venue_name: sv.venue?.name || 'Venue',
                role: sv.role || 'staff',
                sub_tier: sv.tier,
                club_logo: sv.logo_url
              });
            });
          }
          
          setCommanderAccounts(combined);
          sessionStorage.setItem(CACHE_KEY, JSON.stringify(combined));
        }
      } catch (err) {
        console.warn('Failed to fetch commander accounts', err);
      }
    };
    fetchAccounts();
  }, [staff?.user_id]);

  const [switchingAccount, setSwitchingAccount] = useState(false);
  // Inline notice for a refused club switch. Was a window.alert(): a modal the
  // user must dismiss, invisible to screen readers as a state, and it froze
  // the page behind it. Auto-clears; the next attempt replaces it.
  const [switchNotice, setSwitchNotice] = useState('');
  const switchAccount = async (account) => {
    // 2026-09-03 FIX: this used to spread the stored `commander_staff` and
    // overwrite venue_id/role client-side. That session is HMAC-signed over
    // exactly those fields, so the edited copy failed signature verification
    // on the very next API call -> every panel 401'd -> "Your Session Is Not
    // Valid For This Data" -> a login page that could not complete. The only
    // thing that can issue a session for another venue is the server: ask
    // check-subscription for one, scoped to the venue the user picked
    // (`preferred_venue_id`, still filtered by ownership server-side).
    if (switchingAccount) return;
    setSwitchingAccount(true);
    setSwitchNotice('');
    try {
      try { localStorage.setItem('commander_active_venue_id', String(account.venue_id)); } catch (_) { /* ignore */ }

      // Refreshed on demand - the cached token may be an hour stale.
      const token = await currentAccessToken();
      const current = readStaffSession() || {};
      const result = await mintStaffSession(token, {
        user: current.user_id ? { id: current.user_id, email: current.email } : undefined,
        preferredVenueId: account.venue_id,
      });

      if (!result.ok) {
        // Staff (non-owner) accounts have no subscription of their own to
        // switch to via check-subscription; the PIN terminal flow covers them.
        console.warn('[Commander] account switch rejected:', result.error);
        setSwitchNotice(result.error || 'Could Not Switch Clubs. Please Sign In To That Club Directly.');
        setSwitchingAccount(false);
        return;
      }

      // Cosmetic fields the server does not know about
      try {
        const venue = JSON.parse(localStorage.getItem('commander_venue') || '{}');
        if (account.club_logo && !(venue.images || []).length) {
          venue.images = [account.club_logo];
          localStorage.setItem('commander_venue', JSON.stringify(venue));
        }
      } catch (_) { /* ignore */ }
      try { localStorage.removeItem('commander_branding'); } catch (_) { /* ignore */ }

      window.location.href = '/commander/dashboard';
    } catch (err) {
      console.warn('[Commander] account switch failed:', err);
      setSwitchingAccount(false);
    }
  };
  const [showClubPagePopup, setShowClubPagePopup] = useState(false);
  const [clubPageId, setClubPageId] = useState(null); // Set when venue has an existing club page
  const [showUpgradeModal, setShowUpgradeModal] = useState(null); // null or { label, requiredTier }
  const [currentTier, setCurrentTier] = useState('home_game');
  // False until this device has a recorded plan. A room whose plan is not
  // recorded keeps every page (never lock a paying room out on a guess).
  const [tierKnown, setTierKnown] = useState(false);
  // Manager override active on this page (see lib/commander/staffOverride.js).
  const [override, setOverride] = useState(null);

  // ── PIN SECURITY GATE STATE ──
  const [routeBlocked, setRouteBlocked] = useState(true); // Default BLOCKED until verified
  const [staffLoaded, setStaffLoaded] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinLoading, setPinLoading] = useState(false);
  const [gateGranted, setGateGranted] = useState(false);
  const [pinAttempts, setPinAttempts] = useState(0);
  const [pinLockout, setPinLockout] = useState(false);

  // Session expiry warning
  const [sessionExpiring, setSessionExpiring] = useState(null); // null or { minutesLeft }
  useEffect(() => {
    const handler = (e) => {
      setSessionExpiring(e.detail);
      // Auto-logout when session has already expired (0 min left)
      if (e.detail?.minutesLeft <= 0 && typeof window !== 'undefined') {
        try { sessionStorage.setItem('commander_return_url', window.location.pathname); } catch (e) { console.warn('[App] Handled exception:', e); }
        window.location.href = '/commander/login?expired=1';
      }
    };
    window.addEventListener('commander:session-expiring', handler);
    return () => window.removeEventListener('commander:session-expiring', handler);
  }, []);

  // ── UNAUTHORIZED BANNER ──
  // commanderFetch used to swallow every 401 and hand callers a fabricated
  // HTTP 200, so an expired session painted a plausible but invented screen.
  // It now passes the 401 through and announces it once; this turns that into
  // something the floor can actually see and act on.
  //
  // 2026-09-03: commanderFetch now re-mints the signed staff session from the
  // live Smarter.Poker session and retries before it ever announces a 401, so
  // this banner only appears when the platform session itself is gone (or the
  // account has no subscription). We still make one last forced attempt here
  // - it covers 401s from callers that bypass commanderFetch (raw fetch with
  // x-staff-session) - and reload on success so the panels repaint with data
  // instead of asking a signed-in user to sign in.
  const [unauthorized, setUnauthorized] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const onUnauthorized = async () => {
      let healed = false;
      try { healed = await refreshStaffSession({ force: true }); } catch (_) { healed = false; }
      if (cancelled) return;
      if (healed) {
        try {
          const k = 'commander_401_heal_reload_ts';
          const last = Number(sessionStorage.getItem(k) || 0);
          if (Date.now() - last > 30000) {
            sessionStorage.setItem(k, String(Date.now()));
            window.location.reload();
            return;
          }
        } catch (_) { /* ignore */ }
      }
      setUnauthorized(true);
    };
    const onRefreshed = () => {
      try {
        const stored = localStorage.getItem('commander_staff');
        if (stored) setStaff(JSON.parse(stored));
      } catch (_) { /* ignore */ }
      setUnauthorized(false);
    };
    window.addEventListener('commander:unauthorized', onUnauthorized);
    window.addEventListener('commander:staff-session-refreshed', onRefreshed);
    return () => {
      cancelled = true;
      window.removeEventListener('commander:unauthorized', onUnauthorized);
      window.removeEventListener('commander:staff-session-refreshed', onRefreshed);
    };
  }, []);

  // ── OFFLINE DETECTION ──
  const [isOffline, setIsOffline] = useState(false);
  useEffect(() => {
    const goOffline = () => setIsOffline(true);
    const goOnline = () => setIsOffline(false);
    // Check initial state
    if (typeof navigator !== 'undefined' && !navigator.onLine) setIsOffline(true);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('commander_staff');
      if (stored) setStaff(JSON.parse(stored));
      // 2026-09-03: an owner session that is unsigned, hand-edited, or inside
      // the last 12h of its 7-day TTL will 401 on the first request. Re-mint it
      // now, before any panel asks for data, so the floor never sees the
      // "Session Is Not Valid" banner for a session the platform still honours.
      if (stored && !isStaffSessionHealthy()) {
        refreshStaffSession().catch(() => {});
      }
    } catch (e) { console.warn('[App] Handled exception:', e); }
    try {
      const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}');
      if (sub.tier) { setCurrentTier(sub.tier); setTierKnown(true); }
    } catch (e) { console.warn('[App] Handled exception:', e); }
    setStaffLoaded(true);

    // Track Commander navigation history in sessionStorage
    try {
      const path = window.location.pathname;
      if (path.startsWith('/commander')) {
        const hist = JSON.parse(sessionStorage.getItem('commander_nav_history') || '[]');
        // Only add if different from the last entry
        if (hist[hist.length - 1] !== path) {
          hist.push(path);
          // Keep only last 20 entries
          if (hist.length > 20) hist.shift();
          sessionStorage.setItem('commander_nav_history', JSON.stringify(hist));
        }
      }
    } catch (e) { console.warn('[App] Handled exception:', e); }
  }, []);

  // ── ROUTE GUARD: Check if staff role can access this page ──
  useEffect(() => {
    if (!staffLoaded) return; // Wait until localStorage read completes
    const path = router.asPath.split('?')[0]; // Strip query params
    // Skip guard for dashboard, login, index
    if (path === '/commander/dashboard' || path === '/commander/login' || path === '/commander') {
      setRouteBlocked(false);
      return;
    }
    // If no staff session exists, block and require PIN
    if (!staff || !staff.role) {
      setRouteBlocked(true);
      setPinInput('');
      setPinError('');
      return;
    }
    const role = staff.role;
    const hasAccess = canRoleAccessRoute(role, path);
    const sensitiveRoot = sensitiveRootFor(path);
    const liveOverride = readStaffOverride(path);
    setOverride(liveOverride);
    // A role that cannot open this page on its own is only let in while a
    // manager override for this page is live; the old sessionStorage flag
    // alone let the screen open with the terminal's own (refused) session.
    const unlockFlag = sessionStorage.getItem(`pin_unlock_${path}`)
      || (sensitiveRoot ? sessionStorage.getItem(`pin_unlock_${sensitiveRoot}`) : null);
    const unlocked = (hasAccess || liveOverride) ? unlockFlag : null;
    const sensitive = isSensitiveRoute(path);

    // Check if security gate is enabled (defaults to ON if not set)
    const securityGateSetting = localStorage.getItem('commander_security_gate');
    const securityGateOn = securityGateSetting !== 'off';

    // For SENSITIVE routes: require PIN unlock only if security gate is ON.
    // When gate is OFF (owner disabled it), fall through to standard role check.
    if (sensitive && securityGateOn) {
      if (unlocked === 'true') {
        setRouteBlocked(false);
        setGateGranted(true);
      } else {
        setRouteBlocked(true);
        setGateGranted(false);
        setPinInput('');
        setPinError('');
      }
      return;
    }

    // For NON-sensitive routes: standard role-based check
    if (hasAccess || liveOverride) {
      setRouteBlocked(false);
      setGateGranted(true);
    } else {
      setRouteBlocked(true);
      setGateGranted(false);
      setPinInput('');
      setPinError('');
    }
  }, [staff, staffLoaded, router.asPath]);

  // The override ends on time even if nobody touches the screen: drop it and
  // reload, which puts the PIN gate back in front of the page.
  useEffect(() => {
    if (!override?.expires_at) return undefined;
    const ms = Math.max(0, Number(override.expires_at) - Date.now());
    const t = setTimeout(() => {
      clearStaffOverride();
      window.location.reload();
    }, ms + 250);
    return () => clearTimeout(t);
  }, [override?.expires_at]);

  const endOverride = () => {
    clearStaffOverride();
    window.location.reload();
  };

  // Plan lock on the PAGE, not only in the menu (2026-12-07 QA, D-13). A room
  // with no recorded plan keeps every page.
  const planFeature = NAV_ROUTE_FEATURES[router.pathname];
  const planLocked = tierKnown && Boolean(planFeature) && !canAccessRoute(currentTier, router.pathname);
  const planNames = planLocked
    ? ['home_game', 'charity', 'club'].filter(t => hasFeature(t, planFeature)).map(t => getTierConfig(t)?.name).filter(Boolean)
    : [];
  const planPageLabel = (NAV_ITEMS.find(i => i.href === router.pathname) || {}).label
    || String(title || '').split('|')[0].replace(/^Commander\s*-\s*/, '').trim()
    || 'This Page';

  // Club Page creation reminder popup
  useEffect(() => {
    if (!staff || !staff.venue_id) return;

    const checkClubPageReminder = async () => {
      try {
        // The reminder is a full-screen dialog. It used to open on every
        // screen for every role, so a cashier mid-transaction or a floor
        // person on the map got a marketing prompt over their work. It is a
        // decision for whoever runs the room, asked on the dashboard only,
        // and "Remind Me Later" means a week, not tomorrow.
        const reminderAllowed = shouldOfferClubPageReminder({
          role: staff.role,
          pathname: router.pathname,
          lastDismissed: localStorage.getItem('club_page_popup_dismissed'),
          now: Date.now(),
        });

        // Check if account is at least 1 hour old (use subscription created_at if available)
        try {
          const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}');
          if (sub.created_at) {
            const createdAt = new Date(sub.created_at);
            const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
            if (createdAt > hourAgo) return; // Less than 1 hour old, skip
          }
        } catch (e) { console.warn('[App] Handled exception:', e); }

        // Check if user already has a club page
        const res = await fetch(`/api/social/pages?linked_venue_id=${staff.venue_id}`);
        const json = await res.json();
        if (json.success && json.data && json.data.length > 0) {
          // Already has a page, no need to remind - store the page ID for hamburger link
          setClubPageId(json.data[0].id);
          return;
        }

        // Show the popup
        if (reminderAllowed) setShowClubPagePopup(true);
      } catch (e) {
        console.warn('[Commander] Club page popup check error:', e);
      }
    };

    // Delay check to not interfere with page load
    const timer = setTimeout(checkClubPageReminder, 2000);
    return () => clearTimeout(timer);
  }, [staff, router.pathname]);

  const dismissClubPagePopup = () => {
    setShowClubPagePopup(false);
    localStorage.setItem('club_page_popup_dismissed', new Date().toISOString());
  };

  /**
   * SIGN OUT — the redirect always fired; the sign-out did not.
   *
   * 2026-09-04, "Sign Out silently fails". The old body looked bulletproof and
   * was not, for four reasons:
   *
   * 1. `try { await supabase.auth.signOut(); } catch {}` CANNOT SEE FAILURE.
   *    GoTrue resolves with { error } instead of throwing for everything that
   *    is not 401/403/404 — offline, 5xx, and the GoTrue 429 saturation this
   *    repo hit on 2026-09-01. On that path it returns BEFORE _removeSession(),
   *    so the session in localStorage survives. The catch never ran and the
   *    return value was never read.
   * 2. IT NEVER REMOVED THE SUPABASE SESSION ITSELF. Seven `commander_*` keys
   *    were cleared; `smarter-poker-auth` and the `sb-*-auth-token` keys were
   *    not. So after (1), the platform session was still on the device.
   * 3. THE LOGIN PAGE THEN SIGNED THE USER STRAIGHT BACK IN. login.js does a
   *    deliberate silent sign-in whenever a Supabase session exists. With the
   *    session surviving and `commander_staff` freshly deleted, it re-minted
   *    the staff session and bounced to the dashboard. The user saw a flash of
   *    the login page and landed back where they started — the clearest
   *    possible "nothing happened". `commander_explicit_logout` below tells
   *    that page to stand down exactly once.
   * 4. THE SERVER-SIDE PIN COOKIE OUTLIVED THE LOGOUT. `commander_admin_session`
   *    is HttpOnly with a 30-minute TTL, so only the server can clear it, and
   *    /api/admin/pin-logout — written for this — had no caller anywhere in the
   *    repo. On a shared floor terminal the next person walked into
   *    /commander/admin/* with no PIN. That is a security defect, not a
   *    cosmetic one.
   *
   * The API path is /api/commander/* on purpose: next.config.js rewrites it to
   * /api/* on this origin, and the World Hub forwards the same prefix from
   * smarter.poker. A bare /api/* 404s when Commander is served through the hub.
   */
  const signingOutRef = useRef(false);
  const handleLogout = async () => {
    if (signingOutRef.current) return; // second tap while the first is in flight
    signingOutRef.current = true;

    // Kill the server-side PIN grant first — it is the only piece the client
    // cannot clear on its own, and it must die even if everything below throws.
    try {
      await fetch('/api/commander/admin/pin-logout', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
      });
    } catch { /* best effort — the local clear below still runs */ }

    try {
      const { error } = (await supabase.auth.signOut()) || {};
      if (error) console.warn('[CommanderLayout] signOut reported:', error?.message || error);
    } catch (e) {
      console.warn('[CommanderLayout] signOut threw:', e?.message || e);
    }

    // Local clear runs unconditionally. This — not signOut — is what makes the
    // sign-out real.
    try {
      // The platform session itself, plus whatever GoTrue left behind.
      localStorage.removeItem('smarter-poker-auth');
      localStorage.removeItem('sp-cached-header-user');
      Object.keys(localStorage || {})
        .filter(k => k.startsWith('sb-') && k.endsWith('-auth-token'))
        .forEach(k => localStorage.removeItem(k));
    } catch (e) { console.warn('[App] Handled exception:', e); }

    [
      'commander_staff',
      'commander_venue',
      'commander_subscription',
      'commander_remember',
      'commander_security_gate',
      'commander_login_origin',
      'commander_branding',
      // Left behind before: the next operator on this terminal inherited the
      // previous one's venue and recovery state.
      'commander_active_venue_id',
      'commander_expired_recovery_ts',
      'club_page_popup_dismissed',
    ].forEach(k => { try { localStorage.removeItem(k); } catch { /* private mode */ } });

    try {
      Object.keys(sessionStorage || {}).forEach(k => {
        if (k.startsWith('pin_unlock_')) sessionStorage.removeItem(k);
      });
      // The Switch Account drawer read this cache before any auth check, so the
      // next user saw the previous user's club list.
      sessionStorage.removeItem('commander_accounts_v2_cache');
      sessionStorage.removeItem('commander_nav_history');
      // Read once by login.js, which then deletes it. Without this the silent
      // sign-in undoes the logout — see (3) above.
      sessionStorage.setItem('commander_explicit_logout', '1');
    } catch (e) { console.warn('[App] Handled exception:', e); }

    window.location.href = '/commander/login';
  };

  // ── PIN GATE VERIFICATION ──
  const handlePinSubmit = async () => {
    if (pinLockout) {
      setPinError('Too Many Attempts - Wait 30 Seconds');
      return;
    }
    if (!pinInput || pinInput.length < 4) {
      setPinError('Enter At Least 4 Digits');
      return;
    }
    // Get venue_id from staff session or localStorage fallback
    let venueId = staff?.venue_id;
    if (!venueId) {
      try {
        const stored = JSON.parse(localStorage.getItem('commander_staff') || '{}');
        venueId = stored.venue_id;
      } catch (e) { console.warn('[App] Handled exception:', e); }
    }
    if (!venueId) {
      setPinError('No Venue Session - Please Log In First');
      return;
    }
    setPinLoading(true);
    setPinError('');
    try {
      const res = await fetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          pin_code: pinInput,
          ...(canRoleAccessRoute(staff?.role, router.asPath.split('?')[0]) ? {} : { purpose: 'override' }),
        }),
      });
      const data = await res.json().catch(() => ({}));
      // A wrong PIN, a rate limit and a server fault each say what they are
      // (lib/commander/pinGateResponse.js); only a wrong PIN counts.
      const verdict = pinGateOutcome(res.status, data);
      if (verdict.outcome === 'throttled' || verdict.outcome === 'error') {
        setPinError(verdict.message);
        setPinLoading(false);
        return;
      }
      if (verdict.outcome !== 'granted') {
        const nextAttempts = pinAttempts + 1;
        setPinAttempts(nextAttempts);
        if (nextAttempts >= 5) {
          setPinLockout(true);
          setPinError('Too Many Failed Attempts - Locked For 30 Seconds');
          setTimeout(() => { setPinLockout(false); setPinAttempts(0); setPinError(''); }, 30000);
        } else {
          setPinError(`Invalid PIN (${5 - nextAttempts} Attempts Remaining)`);
        }
        setPinLoading(false);
        return;
      }
      // Reset attempts on success
      setPinAttempts(0);
      const verifiedRole = data.data.staff.role;
      const path = router.asPath.split('?')[0];
      if (canRoleAccessRoute(verifiedRole, path)) {
        // Grant access for this session
        sessionStorage.setItem(`pin_unlock_${path}`, 'true');
        const unlockedRoot = sensitiveRootFor(path);
        if (unlockedRoot) sessionStorage.setItem(`pin_unlock_${unlockedRoot}`, 'true');
        setPinInput('');
        if (!canRoleAccessRoute(staff?.role, path)) {
          // Manager override at a lower-role terminal: this page's calls must
          // go out as the verified manager, not as the terminal. Reload so the
          // page reads its data again with that session from the start.
          if (!saveStaffOverride(data.data.staff, path)) {
            setPinError('Could Not Start The Override On This Device');
            return;
          }
          window.location.reload();
          return;
        }
        setRouteBlocked(false);
        setGateGranted(true);
      } else {
        setPinError(`Access Denied - The ${verifiedRole} Role Does Not Have Permission For This Page`);
      }
    } catch (e) {
      setPinError('Verification Failed - Try Again');
    } finally {
      setPinLoading(false);
    }
  };

  const handleNavClick = (item) => {
    const allowed = canAccessRoute(currentTier, item.href);
    if (allowed) {
      setMenuOpen(false);
      router.push(item.href);
    } else {
      // Name the cheapest plan that includes the page (the old code named the
      // room's CURRENT plan: "Dealers Requires The Home Game Plan").
      const upgradeTo = getMinimumTier(NAV_ROUTE_FEATURES[item.href]);
      const upgradeConfig = upgradeTo ? getTierConfig(upgradeTo) : null;
      setShowUpgradeModal({
        label: item.label,
        upgradeTierName: upgradeConfig?.name || 'a higher tier',
        upgradePrice: upgradeConfig?.price || '',
      });
    }
  };

  const venueName = staff?.venue_name || 'Poker Room';
  const currentTierConfig = getTierConfig(currentTier);
  const currentTierLabel = currentTierConfig?.name || 'Home Game';
  const { logoUrl: clubLogoUrl } = useClubBranding();

  return (
    <>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
        {title && <title>{title} | Club Commander</title>}
      </Head>

      <style dangerouslySetInnerHTML={{ __html: `
        /* Fonts self-hosted via next/font CSS vars: --font-orbitron, --font-inter */

        /* ── GLOBAL COMMANDER HEADER ── */
        .cmd-global-header {
          display: flex;
          align-items: center;
          padding: 10px 16px;
          background: linear-gradient(180deg, #1a1a1a 0%, #0f0f0f 100%);
          border-bottom: 2px solid #333;
          position: sticky;
          top: 0;
          z-index: 50;
          gap: 10px;
        }
        .cmd-global-left {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .cmd-global-center {
          flex: 1;
          text-align: center;
          min-width: 0;
        }
        .cmd-global-page-title {
          font-family: 'Orbitron', sans-serif;
          font-size: 11px;
          font-weight: 700;
          color: #FFFFFF;
          letter-spacing: 1.5px;
          text-transform: capitalize;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        @media (min-width: 640px) {
          .cmd-global-page-title { font-size: 13px; }
        }
        .cmd-global-right {
          text-align: right;
          flex-shrink: 0;
        }
        .cmd-global-title {
          font-family: 'Orbitron', sans-serif;
          font-size: 14px;
          font-weight: 700;
          color: #fff;
          letter-spacing: 2px;
          text-transform: uppercase;
        }
        @media (min-width: 640px) {
          .cmd-global-title { font-size: 16px; }
        }
        .cmd-global-venue {
          font-family: 'Orbitron', sans-serif;
          font-size: 14px;
          color: #888;
          letter-spacing: 1.5px;
        }
        @media (min-width: 640px) {
          .cmd-global-venue { font-size: 16px; }
        }

        /* ── HAMBURGER BUTTON ── */
        .cmd-hamburger {
          background: none;
          border: none;
          padding: 0;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.2s;
        }
        .cmd-hamburger:hover {
          transform: scale(1.1);
          filter: brightness(1.2);
        }
        .cmd-hamburger img {
          height: 48px;
          width: auto;
          display: block;
        }

        /* ── BACK IMAGE BUTTON ── */
        .cmd-back-img-btn {
          background: none;
          border: none;
          padding: 0;
          cursor: pointer;
          display: flex;
          align-items: center;
          transition: all 0.2s;
        }
        .cmd-back-img-btn:hover {
          transform: scale(1.08);
          filter: brightness(1.3);
        }
        .cmd-back-img-btn img {
          height: 32px;
          width: auto;
          display: block;
        }

        /* ── SLIDE-OUT MENU ── */
        .cmd-menu-overlay {
          position: fixed;
          inset: 0;
          z-index: 200;
          background: rgba(0,0,0,0.5);
          animation: cmdMenuFade 0.15s ease;
        }
        @keyframes cmdMenuFade {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        .cmd-menu-panel {
          position: fixed;
          top: 0;
          left: 0;
          z-index: 201;
          width: 280px;
          max-height: 100vh;
          overflow-y: auto;
          background: linear-gradient(180deg, #1a1a1a 0%, #111 100%);
          border-right: 2px solid #444;
          padding: 16px 0;
          animation: cmdMenuSlide 0.2s ease;
        }
        @keyframes cmdMenuSlide {
          from { transform: translateX(-100%); }
          to { transform: translateX(0); }
        }
        .cmd-menu-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 16px 12px;
          border-bottom: 2px solid #333;
          margin-bottom: 8px;
        }
        .cmd-menu-header-text {
          font-family: 'Orbitron', sans-serif;
          font-size: 13px;
          font-weight: 700;
          color: #fff;
          letter-spacing: 1.5px;
          text-transform: uppercase;
        }
        .cmd-menu-close {
          background: none;
          border: none;
          color: #666;
          cursor: pointer;
          padding: 4px;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: color 0.2s;
        }
        .cmd-menu-close:hover {
          color: #fff;
        }
        .cmd-menu-item {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 10px 16px;
          background: none;
          border: none;
          color: #ccc;
          font-size: 14px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.15s;
          text-align: left;
        }
        .cmd-menu-item:hover {
          background: rgba(255,255,255,0.05);
          color: #fff;
        }
        .cmd-menu-item.active {
          color: #22D3EE;
          background: rgba(34,211,238,0.05);
        }
        .cmd-menu-item.locked {
          color: #555;
        }
        .cmd-menu-item.locked:hover {
          color: #777;
          background: rgba(255,255,255,0.02);
        }
        .cmd-menu-item.danger {
          color: #EF4444;
        }
        .cmd-menu-item.danger:hover {
          background: rgba(239,68,68,0.1);
        }
        .cmd-menu-divider {
          height: 2px;
          background: #333;
          margin: 8px 16px;
        }
        .cmd-menu-lock-badge {
          margin-left: auto;
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 10px;
          color: #22D3EE;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.5px;
        }
        .cmd-menu-tier-badge {
          padding: 4px 10px 6px;
          margin: 4px 16px 8px;
          border-radius: 8px;
          font-size: 11px;
          font-weight: 600;
          color: #22D3EE;
          background: rgba(34,211,238,0.08);
          border: 2px solid rgba(34,211,238,0.2);
          text-align: center;
          letter-spacing: 0.5px;
          text-transform: uppercase;
        }

        /* ── HUB BUTTON (dashboard only) ── */
        .cmd-hub-btn {
          background: none;
          border: none;
          padding: 0;
          cursor: pointer;
          display: flex;
          align-items: center;
          transition: all 0.2s;
        }
        .cmd-hub-btn:hover {
          transform: scale(1.08);
          filter: brightness(1.2);
        }
        .cmd-hub-btn img {
          height: 32px;
          width: auto;
          display: block;
        }

        /* ── MANAGER OVERRIDE BAR + PAGE PLAN LOCK (2026-12-07) ── */
        .cmd-override-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          flex-wrap: wrap; margin: 8px 16px 0; padding: 10px 14px; border-radius: 12px;
          background: #0C2A4A; border: 1px solid #22D3EE; color: #F2F7FF;
          font-size: 13px; font-weight: 700;
        }
        .cmd-override-end {
          min-height: 36px; padding: 0 14px; border-radius: 10px; border: 1px solid #86DAFF;
          background: #040D18; color: #F2F7FF; font-weight: 700; font-size: 13px; cursor: pointer;
        }
        .cmd-plan-lock { display: flex; justify-content: center; padding: 32px 16px 48px; }
        .cmd-plan-lock__card { width: 100%; max-width: 440px; padding: 28px 24px; text-align: center; }
        .cmd-plan-lock__icon {
          width: 56px; height: 56px; border-radius: 14px; margin: 0 auto 14px;
          display: flex; align-items: center; justify-content: center; background: #0C55C0;
        }
        .cmd-plan-lock__title { margin: 0 0 8px; font-size: 20px; font-weight: 800; color: #F2F7FF; }
        .cmd-plan-lock__body { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #BDD0E2; }
        .cmd-plan-lock__actions { display: flex; flex-direction: column; gap: 10px; }

        /* ── PIN GATE MODAL ── */
        .cmd-pin-gate-overlay {
          position: fixed;
          inset: 0;
          z-index: 9999;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(0,0,0,0.85);
          backdrop-filter: blur(8px);
        }
        .cmd-pin-gate-modal {
          position: relative;
          background: linear-gradient(135deg, #0f0f0f 0%, #1a1a2e 100%);
          border-radius: 16px;
          width: 90%;
          max-width: 380px;
          padding: 32px 28px;
          box-shadow: 0 12px 48px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.1);
          border: 2px solid rgba(239,68,68,0.3);
          text-align: center;
        }
        .cmd-pin-gate-icon {
          width: 64px;
          height: 64px;
          border-radius: 16px;
          background: linear-gradient(135deg, #EF4444, #DC2626);
          display: flex;
          align-items: center;
          justify-content: center;
          margin: 0 auto 16px;
        }
        .cmd-pin-gate-title {
          font-family: 'Orbitron', sans-serif;
          font-size: 18px;
          font-weight: 700;
          color: #fff;
          margin: 0 0 6px;
          letter-spacing: 1px;
        }
        .cmd-pin-gate-subtitle {
          font-family: 'Inter', sans-serif;
          font-size: 13px;
          color: #888;
          margin: 0 0 20px;
          line-height: 1.4;
        }
        .cmd-pin-gate-input {
          width: 100%;
          padding: 14px 16px;
          border-radius: 10px;
          border: 2px solid rgba(255,255,255,0.15);
          background: rgba(0,0,0,0.4);
          color: #fff;
          font-size: 24px;
          font-weight: 700;
          text-align: center;
          letter-spacing: 12px;
          font-family: 'Orbitron', sans-serif;
          outline: none;
          transition: border-color 0.2s;
        }
        .cmd-pin-gate-input:focus {
          border-color: #22D3EE;
        }
        .cmd-pin-gate-input::placeholder {
          color: #444;
          font-size: 14px;
          letter-spacing: 2px;
        }
        .cmd-pin-gate-error {
          color: #EF4444;
          font-size: 12px;
          margin-top: 8px;
          font-family: 'Inter', sans-serif;
        }
        .cmd-pin-gate-btn {
          width: 100%;
          margin-top: 16px;
          padding: 12px;
          border-radius: 10px;
          border: none;
          background: linear-gradient(135deg, #22D3EE, #06B6D4);
          color: #000;
          font-size: 14px;
          font-weight: 700;
          cursor: pointer;
          font-family: 'Inter', sans-serif;
          transition: all 0.2s;
        }
        .cmd-pin-gate-btn:hover {
          filter: brightness(1.1);
          transform: scale(1.02);
        }
        .cmd-pin-gate-btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .cmd-pin-gate-back {
          margin-top: 12px;
          padding: 10px;
          border-radius: 10px;
          border: 2px solid rgba(255,255,255,0.12);
          background: transparent;
          color: #888;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          font-family: 'Inter', sans-serif;
          width: 100%;
        }
        .cmd-pin-gate-back:hover {
          color: #ccc;
          border-color: rgba(255,255,255,0.25);
        }
        .cmd-hamburger img {
          width: 24px;
          height: 24px;
        }

        /* Approved global header: one complete desktop row, uniformly scaled at every width. */
        .cmd-approved-header {
          position: sticky;
          top: 0;
          z-index: 50;
          width: 100%;
          box-sizing: border-box;
          padding-top: env(safe-area-inset-top, 0px);
          overflow: hidden;
          background: #000;
          line-height: 0;
          isolation: isolate;
        }
        .cmd-approved-header__picture {
          display: block;
          width: calc(100% - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
          margin-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
          aspect-ratio: 1648 / 168;
          overflow: hidden;
        }
        .cmd-approved-header__art {
          display: block;
          width: 100%;
          height: 100%;
          aspect-ratio: 1648 / 168;
          object-fit: contain;
          object-position: center;
          user-select: none;
          pointer-events: none;
        }
        .cmd-approved-header__controls {
          position: absolute;
          top: env(safe-area-inset-top, 0px);
          right: env(safe-area-inset-right, 0px);
          left: env(safe-area-inset-left, 0px);
          aspect-ratio: 1648 / 168;
        }
        .cmd-approved-header__button {
          position: absolute;
          top: 13%;
          height: 74%;
          margin: 0;
          padding: 0;
          appearance: none;
          border: 0;
          border-radius: 8px;
          background: transparent;
          cursor: pointer;
          -webkit-tap-highlight-color: transparent;
          touch-action: manipulation;
        }
        .cmd-approved-header__button:focus-visible {
          outline: 3px solid #20a9ff;
          outline-offset: -3px;
          box-shadow: 0 0 0 2px #000;
        }
        .cmd-approved-header__button:active { opacity: .76; }
        .cmd-approved-header__menu { left: 1.7%; width: 7%; }
        .cmd-approved-header__back { left: 8%; width: 12%; }
        .cmd-approved-header__hub { left: 19.1%; width: 12.9%; }
        /* 2026-11-27 (Dan: "the header and profile pic aren't the same as how
           they are for every other global header"): same artwork as the hub
           (images/global-header/global-header-desktop.png, byte-identical), so
           the same geometry as World Hub UniversalHeader - an opaque black disc
           centred on the baked ornament (r 56 of 1648x168) masks the ring, and
           the photo's only frame is the 0.5px hairline on the slot (hub
           GLOBAL_HEADER_PROFILE_FRAME_LAW.md). The old 7.5% box with a 58% x .78
           slot painted an oval photo inside the visible chrome ring. */
        .cmd-approved-header .cmd-approved-header__button { min-height: 0; }
        .cmd-approved-header__profile {
          top: 14.58%;
          left: 66.98%;
          width: 6.8%;
          height: auto;
          aspect-ratio: 1;
          position: absolute !important;
          box-sizing: border-box;
          overflow: hidden;
          contain: layout paint;
          isolation: isolate;
          border: 0;
          border-radius: 50%;
          background: #000;
        }
        .cmd-approved-header__profile:focus-visible {
          background: radial-gradient(closest-side, rgba(54, 186, 255, 0.32), rgba(54, 186, 255, 0) 78%), #000;
        }
        .cmd-approved-header__wallet { left: 73.2%; width: 7.1%; }
        .cmd-approved-header__vip { left: 79.9%; width: 6.5%; }
        .cmd-approved-header__messenger { left: 86%; width: 6.9%; }
        .cmd-approved-header__notifications { left: 92.3%; width: 6.2%; }
        .cmd-approved-header__avatar-slot {
          position: absolute !important;
          top: 50% !important;
          left: 50% !important;
          z-index: 1;
          display: block;
          width: 72%;
          height: auto;
          aspect-ratio: 1;
          transform: translate(-50%, -50%) !important;
          overflow: hidden;
          box-sizing: border-box;
          border: 0.5px solid rgba(0, 0, 0, 0.94);
          border-radius: 50%;
          background: transparent;
          max-width: 100%;
          max-height: 100%;
          pointer-events: none;
        }
        .cmd-approved-header__avatar-slot > .cmd-approved-header__avatar {
          position: absolute !important;
          inset: 0 !important;
          display: block !important;
          width: 100% !important;
          height: 100% !important;
          max-width: none !important;
          aspect-ratio: auto !important;
          transform: none !important;
          border: 0 !important;
          border-radius: 50% !important;
          background: transparent !important;
          object-fit: cover !important;
          object-position: center !important;
          opacity: 1 !important;
          pointer-events: none;
        }
        @media (display-mode: standalone), (display-mode: fullscreen) {
          .cmd-approved-header { padding-top: max(env(safe-area-inset-top, 0px), 24px); }
          .cmd-approved-header__controls { top: max(env(safe-area-inset-top, 0px), 24px); }
        }
      ` }} />

      <CommanderErrorBoundary>

        {typeof renderGlobalHeader === 'function' ? renderGlobalHeader({
          profileAvatar,
          onOpenMenu: () => setMenuOpen(true),
        }) : (
        <header className="cmd-approved-header" data-artwork="approved-global-header">
        {/* 2026-11-28: the same approved artwork as WebP (41 KB at 1648w, 16 KB at 824w,
            against 302 KB of PNG); the PNG stays as the fallback source. */}
        <picture className="cmd-approved-header__picture">
          <source type="image/webp" srcSet={`${ASSET_PREFIX}/images/global-header/global-header-824.webp 824w, ${ASSET_PREFIX}/images/global-header/global-header-desktop.webp 1648w`} sizes="100vw" />
          <img src={`${ASSET_PREFIX}/images/global-header/global-header-desktop.png`} alt="" width="1648" height="168" className="cmd-approved-header__art" aria-hidden="true" fetchpriority="high" decoding="sync" />
        </picture>
          <div className="cmd-approved-header__controls">
            <button type="button" className="cmd-approved-header__button cmd-approved-header__menu" onClick={() => setMenuOpen(true)} aria-label="Open Menu" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__back" onClick={() => router.back()} aria-label="Go Back" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__hub" onClick={() => router.push('/hub')} aria-label="Go To The Hub" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__profile" onClick={() => router.push('/hub/profile')} aria-label="My Profile">
              <span className="cmd-approved-header__avatar-slot" aria-hidden="true">
                <img
                  src={profileAvatar}
                  alt=""
                  className="cmd-approved-header__avatar"
                  onError={(event) => { event.currentTarget.src = '/default-avatar.png'; }}
                />
              </span>
            </button>
            <button type="button" className="cmd-approved-header__button cmd-approved-header__wallet" onClick={() => router.push('/hub/diamond-store')} aria-label="Diamond Wallet" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__vip" onClick={() => router.push('/hub/vip-membership')} aria-label="VIP" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__messenger" onClick={() => router.push('/hub/messenger')} aria-label="Messages" />
            <button type="button" className="cmd-approved-header__button cmd-approved-header__notifications" onClick={() => router.push('/hub/notifications')} aria-label="Notifications" />
          </div>
        </header>
        )}

        {/* ── GLOBAL HEADER BAR ── */}
        {/* ── OFFLINE DETECTION BANNER ── */}
        {isOffline && (
          <div style={{
            background: 'linear-gradient(90deg, #EF444422, #DC262622)',
            borderBottom: '1px solid #EF444444',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <AlertCircle size={16} color="#EF4444" />
            <span style={{ fontSize: 12, color: '#EF4444', fontWeight: 600 }}>
              You Are Offline - Entries Queue And Send On Reconnect; Some Actions Need A Connection
            </span>
          </div>
        )}

        {/* ── CLUB SWITCH NOTICE (inline; replaces a window.alert) ── */}
        {switchNotice && (
          <div
            role="status"
            aria-live="polite"
            style={{
              background: 'linear-gradient(90deg, #22D3EE22, #0EA5C622)',
              borderBottom: '1px solid #22D3EE44',
              padding: '8px 16px',
              display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={16} color="#22D3EE" />
              <span style={{ fontSize: 12, color: '#22D3EE', fontWeight: 600 }}>{switchNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setSwitchNotice('')}
              aria-label="Dismiss"
              style={{
                background: 'transparent', color: '#22D3EE', border: '1px solid #22D3EE66', borderRadius: 6,
                padding: '4px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ── UNAUTHORIZED BANNER ── */}
        {unauthorized && !isOffline && (
          <div style={{
            background: 'linear-gradient(90deg, #EF444422, #DC262622)',
            borderBottom: '1px solid #EF444444',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={16} color="#EF4444" />
              <span style={{ fontSize: 12, color: '#EF4444', fontWeight: 600 }}>
                Your Session Is Not Valid For This Data. Some Panels May Be Empty.
              </span>
            </div>
            <button
              onClick={() => { window.location.href = '/commander/login?expired=1'; }}
              style={{
                background: '#EF4444', color: '#fff', border: 'none', borderRadius: 6,
                padding: '6px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
              }}
            >
              Sign In Again
            </button>
          </div>
        )}

        {/* ── SESSION EXPIRY WARNING BANNER ── */}
        {sessionExpiring && !isOffline && (
          <div style={{
            background: 'linear-gradient(90deg, #22D3EE22, #EF444422)',
            borderBottom: '1px solid #22D3EE44',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={16} color="#22D3EE" />
              <span style={{ fontSize: 12, color: '#22D3EE', fontWeight: 600 }}>
                Session Expires In ~{sessionExpiring.minutesLeft} Min - Save Your Work
              </span>
            </div>
            <button onClick={() => setSessionExpiring(null)} style={{
              background: 'none', border: 'none', color: '#22D3EE', cursor: 'pointer', padding: 4,
              fontSize: 16, lineHeight: 1,
            }}>×</button>
          </div>
        )}

        {/* ── HAMBURGER SLIDE-OUT MENU ── */}
        {menuOpen && (
          <>
            <div className="cmd-menu-overlay" onClick={() => setMenuOpen(false)} />
            <div className="cmd-menu-panel">
              <div className="cmd-menu-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {clubLogoUrl ? (
                    <div style={{
                      width: 28, height: 28, borderRadius: 6, overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.15)', flexShrink: 0,
                    }}>
                      <img src={clubLogoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                  ) : null}
                  <span className="cmd-menu-header-text">{venueName}</span>
                </div>
                <button className="cmd-menu-close" onClick={() => setMenuOpen(false)}>
                  <X size={18} />
                </button>
              </div>
              {/* Tier badge */}
              <div className="cmd-menu-tier-badge">
                {currentTierLabel} Plan
              </div>
              {Array.isArray(commanderAccounts) && commanderAccounts.length > 1 && (
                <>
                  <button
                    type="button"
                    className="cmd-menu-item"
                    onClick={() => setShowAccountSwitcher((open) => !open)}
                  >
                    <LayoutGrid size={18} /> Switch Account <ChevronDown size={14} />
                  </button>
                  {showAccountSwitcher && commanderAccounts.map((account) => (
                    <button
                      type="button"
                      className="cmd-menu-item"
                      key={account.venue_id}
                      onClick={() => switchAccount(account)}
                    >
                      {account.venue_name}
                    </button>
                  ))}
                  <div className="cmd-menu-divider" />
                </>
              )}
              <button
                className="cmd-menu-item"
                style={{ color: '#22D3EE', fontWeight: 600 }}
                onClick={() => { setMenuOpen(false); router.push('/hub'); }}
              >
                <Globe size={18} /> Back To Hub
              </button>
              <div className="cmd-menu-divider" />
              {NAV_ITEMS.map((item, idx) => {
                if (item.divider) return essentialsOnly ? null : <div key={`d-${idx}`} className="cmd-menu-divider" />;
                const Icon = item.icon;
                const isActive = router.asPath === item.href;
                const isLocked = !canAccessRoute(currentTier, item.href);
                // Role-based filtering: hide items the current role can't access
                const staffRole = staff?.role || 'dealer';
                const isRoleBlocked = !canRoleAccessRoute(staffRole, item.href);
                if (isRoleBlocked) return null; // Don't show in menu at all
                if (essentialsOnly && !item.essential && !isActive) return null;
                return (
                  <button
                    key={item.href}
                    className={`cmd-menu-item ${isActive ? 'active' : ''} ${isLocked ? 'locked' : ''}`}
                    onClick={() => handleNavClick(item)}
                  >
                    <Icon size={18} /> {item.label}
                    {isLocked && (
                      <span className="cmd-menu-lock-badge">
                        <Lock size={12} /> Upgrade
                      </span>
                    )}
                  </button>
                );
              })}
              <div className="cmd-menu-divider" />
              <button type="button" className="cmd-menu-item" onClick={toggleEssentialsOnly}>
                <Layout size={18} />
                {essentialsOnly ? 'Show All Screens' : 'Show Essentials Only'}
              </button>
              <button type="button" className="cmd-menu-item" onClick={toggleStaffLang}>
                <Globe size={18} />
                <span data-no-translate="true">{staffLang === 'es' ? 'English' : 'Español'}</span>
              </button>
              {/* Dynamic Club Page Link */}
              <button
                className="cmd-menu-item"
                style={{ color: clubPageId ? '#1981EC' : '#31A24C', fontWeight: 600 }}
                onClick={() => {
                  setMenuOpen(false);
                  if (clubPageId) {
                    window.location.href = `/hub/social-media?viewPage=${clubPageId}`;
                  } else {
                    window.location.href = '/hub/social-media?createPage=true';
                  }
                }}
              >
                {clubPageId ? <Globe size={18} /> : <FileText size={18} />}
                {clubPageId ? 'My Club Page' : 'Create Club Page'}
              </button>
              <button className="cmd-menu-item danger" onClick={handleLogout}>
                <LogOut size={18} /> Sign Out
              </button>
            </div>
          </>
        )}

        {/* ── UPGRADE MODAL ── */}
        {showUpgradeModal && (
          <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div onClick={() => setShowUpgradeModal(null)} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.7)' }} />
            <div style={{
              position: 'relative', background: 'linear-gradient(135deg, #0f0f0f 0%, #1a1a2e 100%)',
              borderRadius: 16, width: '90%', maxWidth: 400, padding: 28,
              boxShadow: '0 12px 48px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.1)',
              border: '2px solid rgba(255,255,255,0.12)'
            }}>
              <div style={{ width: 56, height: 56, borderRadius: 14, background: 'linear-gradient(135deg, #22D3EE, #EF4444)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                <Crown size={28} color="#fff" />
              </div>
              <h2 style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 800, color: '#fff', textAlign: 'center', fontFamily: 'Inter, sans-serif' }}>
                Upgrade Required
              </h2>
              <p style={{ margin: '0 0 20px', fontSize: 14, color: '#999', textAlign: 'center', lineHeight: 1.5, fontFamily: 'Inter, sans-serif' }}>
                <strong style={{ color: '#22D3EE' }}>{showUpgradeModal.label}</strong> requires the{' '}
                <strong style={{ color: '#22D3EE' }}>{showUpgradeModal.upgradeTierName}</strong> plan
                {showUpgradeModal.upgradePrice && <> (${showUpgradeModal.upgradePrice}/mo)</>}.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  onClick={() => {
                    setShowUpgradeModal(null);
                    setMenuOpen(false);
                    router.push('/commander/settings?tab=subscription');
                  }}
                  style={{
                    padding: '12px 24px', borderRadius: 10, border: 'none',
                    background: 'linear-gradient(135deg, #22D3EE, #EF4444)', color: '#fff',
                    fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: 'Inter, sans-serif',
                    boxShadow: '0 4px 16px rgba(34, 211, 238,0.4)'
                  }}
                >
                  Upgrade Plan
                </button>
                <button
                  onClick={() => setShowUpgradeModal(null)}
                  style={{
                    padding: '10px 20px', borderRadius: 10, border: '2px solid rgba(255,255,255,0.15)',
                    background: 'transparent', color: '#888',
                    fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'Inter, sans-serif'
                  }}
                >
                  Maybe Later
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── CLUB PAGE CREATION POPUP (#SMARTERDESIGN, 2026-11-27) ── */}
        {showClubPagePopup && (
          <div className="cmd-clubpage" role="presentation">
            <div className="cmd-clubpage__scrim" onClick={dismissClubPagePopup} />
            <div className="sd-panel cmd-clubpage__card" role="dialog" aria-modal="true" aria-labelledby="cmd-clubpage-title">
              <div className="cmd-clubpage__icon" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
                  <rect x="2" y="3" width="20" height="18" rx="2" />
                  <path d="M8 21V3" />
                  <path d="M16 3v18" />
                </svg>
              </div>
              <h2 id="cmd-clubpage-title" className="cmd-clubpage__title">Create Your Club Page</h2>
              <p className="cmd-clubpage__body">
                Set Up A Public Page For <strong>{venueName}</strong> On Smarter.Poker Social. Attract New Players And Keep Your Regulars Updated.
              </p>
              <div className="cmd-clubpage__actions">
                <button type="button" className="sd-button sd-primary" onClick={() => { dismissClubPagePopup(); window.location.href = '/hub/social-media?createPage=true'; }}>Create Club Page</button>
                <button type="button" className="sd-button" onClick={dismissClubPagePopup}>Remind Me Later</button>
              </div>
            </div>
          </div>
        )}

        {/* ── PIN SECURITY GATE ── */}
        {routeBlocked && (
          <div className="cmd-pin-gate-overlay">
            <div className="cmd-pin-gate-modal">
              <div className="cmd-pin-gate-icon">
                <Lock size={32} color="#fff" />
              </div>
              <h2 className="cmd-pin-gate-title">Access Restricted</h2>
              <p className="cmd-pin-gate-subtitle">
                This Page Requires Elevated Permissions.<br />
                Enter An Authorized PIN To Continue.
              </p>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                className="cmd-pin-gate-input"
                placeholder="• • • •"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, ''));
                  setPinError('');
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') handlePinSubmit(); }}
                autoFocus
              />
              {pinError && <div className="cmd-pin-gate-error">{pinError}</div>}
              <button
                className="cmd-pin-gate-btn"
                onClick={handlePinSubmit}
                disabled={pinLoading || pinInput.length < 4}
              >
                {pinLoading ? 'Verifying...' : 'Unlock'}
              </button>
              <button
                className="cmd-pin-gate-back"
                onClick={() => router.push('/commander/dashboard')}
              >
                ← Back To Dashboard
              </button>
            </div>
          </div>
        )}

        {/* ── FLOOR CALL REAL-TIME ALERT ── */}
        {staff?.venue_id && <FloorCallAlert venueId={staff.venue_id} />}

        {/* ── PAGE CONTENT (hidden when route is blocked) ── */}
        {routeBlocked ? null : (
          <PushNotificationProvider>
            <CommanderEffectsProvider>
              {/* #SMARTERDESIGN page image header (2026-11-27), filled by the app. */}
              <PageHeaderSlot title={title} />
              {override && (
                <div className="cmd-override-bar" role="status">
                  <span>
                    Manager Override: {override.session?.display_name || 'Manager'}
                    {' '}({String(override.session?.role || '').replace(/^./, c => c.toUpperCase())}) Until{' '}
                    {new Date(override.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  </span>
                  <button type="button" className="cmd-override-end" onClick={endOverride}>End Override</button>
                </div>
              )}
              {planLocked ? (
                <div className="cmd-plan-lock" data-plan-lock="">
                  <div className="sd-panel cmd-plan-lock__card">
                    <div className="cmd-plan-lock__icon" aria-hidden="true"><Crown size={28} color="#fff" /></div>
                    <h2 className="cmd-plan-lock__title">{planPageLabel} Is Not In Your Plan</h2>
                    <p className="cmd-plan-lock__body">
                      {planNames.length
                        ? <>{planPageLabel} Is Included In The <strong>{planNames.join(' And ')}</strong> {planNames.length > 1 ? 'Plans' : 'Plan'}. Change Your Plan In Plan &amp; Billing.</>
                        : <>Change Your Plan In Plan &amp; Billing To Use {planPageLabel}.</>}
                    </p>
                    <div className="cmd-plan-lock__actions">
                      <button type="button" className="sd-button sd-primary" onClick={() => router.push('/commander/settings#plan-billing')}>Plan &amp; Billing</button>
                      <button type="button" className="sd-button" onClick={() => router.push('/commander/dashboard')}>Back To Dashboard</button>
                    </div>
                  </div>
                </div>
              ) : children}
            </CommanderEffectsProvider>
          </PushNotificationProvider>
        )}
      </CommanderErrorBoundary>
    </>
  );
}
