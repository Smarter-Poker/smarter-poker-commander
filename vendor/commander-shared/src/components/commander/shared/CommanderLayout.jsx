/**
 * Commander Layout - Global Header Component
 * Provides the consistent Club Commander top bar across ALL pages:
 *   [☰ Hamburger] [← Back] .............. [CLUB COMMANDER / Venue Name]
 * 
 * Tier-gated sidebar: items show 🔒 when locked for current tier.
 * 
 * Props:
 *   title            - page title for <Head> tag
 *   children         - page content
 *   renderGlobalHeader - optional renderer receiving { profileAvatar, onOpenMenu }
 *   renderAccountMenu  - optional personal account menu actions receiving { role, closeMenu }
 *   headerExtra      - optional node or render function rendered directly above <PageHeaderSlot />
 *   headerStatusSlot - alias for headerExtra
 *   onChangeOwnPin   - optional callback rendering 'Change My PIN' in the slide-out menu for signed-in staff
 */
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { X, Users, Clock, Layout, Map, Bell, Trophy,
  Monitor, DollarSign, Gift, Calendar, Tv, Activity, BarChart3,
  AlertTriangle, PlusCircle, Lock, Upload, QrCode, Settings, LogOut, Globe, Crown, FileText, Shield, AlertCircle, Timer
, Printer } from 'lucide-react';
import CommanderErrorBoundary from './CommanderErrorBoundary';
import PageHeaderSlot from './PageHeaderSlot';
import FloorCallAlert from './FloorCallAlert';
import ThemeModeToggle from './ThemeModeToggle';
import { isPersonalHomeHost, homeHostMenuItem, canAccessRoute, getTierConfig, getMinimumTier, hasFeature, NAV_ROUTE_FEATURES, evaluateSubscriptionLiveShiftAccess } from '../../../lib/commander/tierConfig';
import { saveStaffOverride, readStaffOverride, clearStaffOverride } from '../../../lib/commander/staffOverride';
import { canRoleAccessRoute, sensitiveRootFor } from '../../../lib/commander/roleAccess';
import { resolveRouteGate, isPublicDocOrSetupRoute, SECURITY_GATE_STORAGE_KEY, SUBSCRIPTION_UPDATED_EVENT } from '../../../lib/commander/routeGate';
import { pinGateOutcome } from '../../../lib/commander/pinGateResponse';
import useClubBranding from '../../../lib/commander/useClubBranding';
// The Supabase browser client (supabase-js + GoTrue + Realtime, ~50 kB gzip) is
// only needed for the header photo and Sign Out, so it loads after the page has
// painted instead of riding on every staff screen's first load (2026-12-14).
const loadSupabase = () => import('../../../lib/supabase').then((m) => m.supabase);
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import CommanderEffectsProvider from './CommanderEffectsProvider';
import PushNotificationProvider from './PushNotificationProvider';
import useBusBridge from '../../../lib/commander/useBusBridge';
import dynamic from 'next/dynamic';
import { refreshStaffSession, isStaffSessionHealthy, readAccessToken } from '../../../lib/commander/staffSession';
import { broadcastAuthSyncEvent, subscribeAuthSyncEvents } from '../../../lib/commander/crossTabAuthSync';
import { ClubButtonsSurface, ClubButton, ClubIconButton, ClubNavItem } from '../../club-buttons/ClubButtons';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const AccountSwitcher = dynamic(() => import('./AccountSwitcher'));

// Create the lazy type per opening so the existing error boundary's Retry
// remounts it with a fresh import after a failed chunk request.
function UpgradePlanDialog(props) {
  const [Dialog] = useState(() => lazy(() => import('./UpgradePlanDialog')));
  const cancelLoading = () => {
    props.onClose();
    const opener = props.upgrade.opener;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  return (
    <Suspense fallback={
      <div className="sd-panel cmd-upgrade-loading" role="status">
        <span>Loading Upgrade Options...</span>
        <button type="button" className="sd-button" onClick={cancelLoading}>Cancel</button>
      </div>
    }>
      <Dialog {...props} />
    </Suspense>
  );
}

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
const PIN_DIGITS_REGEX = /^\d{4}$/;

// club-page-reminder:start
// Offered to whoever runs the room, on the dashboard only, at most weekly.
function shouldOfferClubPageReminder({ role, pathname, lastDismissed, now }) {
  return /^(owner|manager|admin)$/i.test(role || '')
    && /\/dashboard\/?$/.test(pathname || '')
    && !(now - new Date(lastDismissed || 0).getTime() < 6048e5);
}
// club-page-reminder:end

export default function CommanderLayout({
  children,
  title,
  renderGlobalHeader,
  renderAccountMenu,
  headerExtra,
  headerStatusSlot,
  onChangeOwnPin,
}) {
  // ── Cross-tab EventBus bridge ──
  useBusBridge();
  const router = useRouter();
  const returnFromGate = () => {
    if (window.history.length > 1) router.back();
    else router.replace('/commander/dashboard');
  };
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
  const [staff, setStaff] = useState(null);
  // Same profile row and rule as the hub header (2026-11-27) - see
  // lib/commander/headerPortrait.js for why the storage guesses were wrong.
  const profileAvatar = useHeaderPortrait(loadSupabase);

  const [showClubPagePopup, setShowClubPagePopup] = useState(false);
  const [clubPageId, setClubPageId] = useState(null); // Set when venue has an existing club page
  const [showUpgradeModal, setShowUpgradeModal] = useState(null); // null or { label, requiredTier }
  const [currentTier, setCurrentTier] = useState('home_game');
  const [subStatus, setSubStatus] = useState('active');
  const [subPastDueSince, setSubPastDueSince] = useState(null);
  // False until this device has a recorded plan. A room whose plan is not
  // recorded keeps every page (never lock a paying room out on a guess).
  const [tierKnown, setTierKnown] = useState(false);
  // Manager override active on this page (see lib/commander/staffOverride.js).
  const [override, setOverride] = useState(null);

  // ── PIN SECURITY GATE STATE ──
  // 'checking' on SSR + initial pre-check render hides BOTH the PIN gate modal
  // (preventing it from flashing on every page when Security Gate is off or on
  // non-sensitive/unlocked routes) AND page children (fail-closed).
  const [gateStatus, setGateStatus] = useState('checking');
  const [staffLoaded, setStaffLoaded] = useState(false);
  const [gateSyncTick, setGateSyncTick] = useState(0);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinLoading, setPinLoading] = useState(false);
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

  // An expired Commander session must remain visible rather than painting
  // plausible but unauthorized empty data after commanderFetch reports a 401.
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

  const syncTier = () => {
    try {
      const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}');
      if (sub.tier) { setCurrentTier(sub.tier); setTierKnown(true); }
      else { setTierKnown(false); }
      setSubStatus(sub.status || 'active');
      setSubPastDueSince(sub.past_due_since || sub.updated_at || null);
    } catch (e) { console.warn('[App] Handled exception:', e); }
  };

  useIsomorphicLayoutEffect(() => {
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
    syncTier();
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

  // Keep Security Gate and subscription tier synchronized across tabs and in-tab upgrades.
  useEffect(() => {
    const onStorage = (e) => {
      if (!e || e.key === null || e.key === 'commander_subscription') {
        syncTier();
      }
      if (!e || e.key === null || e.key === SECURITY_GATE_STORAGE_KEY || e.key === 'commander_staff') {
        if (e?.key === 'commander_staff' || e?.key === null) {
          try {
            const stored = localStorage.getItem('commander_staff');
            setStaff(stored ? JSON.parse(stored) : null);
          } catch (_) { /* ignore */ }
        }
        setGateSyncTick((n) => n + 1);
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(SUBSCRIPTION_UPDATED_EVENT, syncTier);
    window.addEventListener('commander:staff-session-refreshed', syncTier);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SUBSCRIPTION_UPDATED_EVENT, syncTier);
      window.removeEventListener('commander:staff-session-refreshed', syncTier);
    };
  }, []);

  // ── ROUTE GUARD: Check if staff role can access this page ──
  // Runs in useIsomorphicLayoutEffect so mount and client-side navigations
  // settle synchronously BEFORE browser paint (zero PIN-gate flash).
  useIsomorphicLayoutEffect(() => {
    if (!staffLoaded) return undefined; // Wait until localStorage read completes
    const blockRoute = () => { setGateStatus('blocked'); setPinInput(''); setPinError(''); };
    // Strip the query AND the fragment. Until 2026-12-11 only the query was
    // stripped, so '/commander/settings#x' matched no sensitive route and the
    // PIN gate never asked: any gated page opened by adding a hash.
    const path = router.asPath.split(/[?#]/)[0];
    // Kiosk confinement: while a walk-up player kiosk lock is active on this
    // browser, refuse every route outside /commander/kiosk and bounce back.
    try {
      if (localStorage.getItem('commander_kiosk_locked') === '1' && path !== '/commander/kiosk') {
        blockRoute();
        router.replace('/commander/kiosk?lock=1').catch(() => {});
        return undefined;
      }
    } catch (_) { /* storage unavailable */ }
    if (path === '/commander/dashboard' || path === '/commander/login' || path === '/commander') {
      setGateStatus('allowed');
      return undefined;
    }
    if (!staff || !staff.role) {
      if (isPublicDocOrSetupRoute(path)) {
        setGateStatus('allowed');
        return undefined;
      }
      // Keep page content AND dead-end PIN keypad hidden while redirecting
      // unauthenticated visitors straight to sign-in with return URL preserved.
      setGateStatus('checking');
      try {
        if (path.startsWith('/commander/') && path !== '/commander/login') {
          sessionStorage.setItem('commander_return_url', router.asPath);
        }
      } catch (_) { /* storage unavailable */ }
      router.replace('/commander/login').catch(() => {});
      return undefined;
    }
    const hasAccess = canRoleAccessRoute(staff.role, path);
    const sensitiveRoot = sensitiveRootFor(path);
    const liveOverride = readStaffOverride(path);
    setOverride(liveOverride);
    // A role that cannot open this page on its own is only let in while a
    // manager override for this page is live; the old sessionStorage flag
    // alone let the screen open with the terminal's own (refused) session.
    let unlockFlag = null;
    let securityGateSetting = null;
    try {
      unlockFlag = sessionStorage.getItem(`pin_unlock_${path}`)
        || (sensitiveRoot ? sessionStorage.getItem(`pin_unlock_${sensitiveRoot}`) : null);
      securityGateSetting = localStorage.getItem(SECURITY_GATE_STORAGE_KEY);
    } catch (_) { /* storage unavailable */ }
    const unlocked = (hasAccess || liveOverride) ? unlockFlag : null;

    const verdict = resolveRouteGate({
      path,
      staff,
      securityGateSetting,
      unlocked: unlocked === 'true',
      liveOverride,
    });

    if (verdict.status === 'allowed') {
      if (hasAccess || liveOverride) {
        setGateStatus('allowed');
      } else {
        blockRoute();
      }
      return undefined;
    }

    if (verdict.status === 'blocked') blockRoute();
    else setGateStatus('checking');

    if (!verdict.needsSettingsSync) return undefined;

    let cancelled = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch (_) {} }, 4000);
    const headers = {};
    try {
      const rawStaff = localStorage.getItem('commander_staff');
      if (rawStaff) headers['x-staff-session'] = rawStaff;
      const token = readAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch (_) {}

    fetch('/api/commander/settings', { headers, signal: ctrl?.signal })
      .then((res) => (res.ok ? res.json().catch(() => ({})) : null))
      .then((json) => {
        if (cancelled) return;
        if (json?.data?.theme_config) {
          import('../../../lib/commander/themeMode')
            .then((m) => m.writeCachedVenueTheme(json.data.theme_config, json.data?.venue_profile?.timezone || null))
            .catch(() => {});
        }
        const enabled = json?.data?.security_gate_enabled;
        if (enabled === false) {
          try { localStorage.setItem(SECURITY_GATE_STORAGE_KEY, 'off'); } catch (_) {}
          setGateStatus('allowed');
        } else {
          if (enabled === true) {
            try { localStorage.setItem(SECURITY_GATE_STORAGE_KEY, 'on'); } catch (_) {}
          }
          // Only transition to blocked if we were still holding in 'checking';
          // when already blocked ('sensitive_gate_on'), do not wipe pinInput
          // mid-typing or re-block a session the operator just unlocked.
          if (verdict.status === 'checking') blockRoute();
        }
      })
      .catch(() => { if (!cancelled && verdict.status === 'checking') blockRoute(); })
      .finally(() => clearTimeout(timer));

    return () => {
      cancelled = true;
      clearTimeout(timer);
      try { ctrl?.abort(); } catch (_) {}
    };
  }, [staff, staffLoaded, router.asPath, gateSyncTick]);

  const signingOutRef = useRef(false);
  const overrideReloadingRef = useRef(false);
  const pinLockoutTimerRef = useRef(null);

  useEffect(() => () => {
    if (pinLockoutTimerRef.current) {
      clearTimeout(pinLockoutTimerRef.current);
      pinLockoutTimerRef.current = null;
    }
  }, []);

  const clearOverridePinCaches = () => {
    try {
      Object.keys(sessionStorage || {}).forEach((k) => {
        if (
          k.startsWith('cmd_verified_pin_') ||
          k.startsWith('commander.card_adj.') ||
          k.startsWith('commander.bulk_time_credit.') ||
          k.startsWith('pin_unlock_')
        ) {
          sessionStorage.removeItem(k);
        }
      });
    } catch (_) { /* storage unavailable */ }
  };

  const hasOverrideOrCachedPins = () => {
    try {
      if (sessionStorage.getItem('commander_staff_override')) return true;
      return Object.keys(sessionStorage || {}).some((k) => (
        k.startsWith('cmd_verified_pin_') ||
        k.startsWith('commander.card_adj.') ||
        k.startsWith('commander.bulk_time_credit.') ||
        k.startsWith('pin_unlock_')
      ));
    } catch (_) {
      return false;
    }
  };

  const clearClientAuthAndSessionStorage = () => {
    try {
      localStorage.removeItem('smarter-poker-auth');
      localStorage.removeItem('smarter-poker-auth-backup');
      localStorage.removeItem('sp-cached-header-user');
      localStorage.removeItem('sp-vip-status');
      localStorage.removeItem('sp-vip-tier');
      localStorage.removeItem('sp-vip-proof');
      const localSensitivePrefixes = [
        'commander_cashier_customer_snapshot:',
        'commander_payer_ein_',
        'commander_offline_receipts:',
        'commander_offline_qr_cache_v1_',
        'commander_offline_',
        'commander_branding:',
        'commander_closeout_',
        'commander_colorup_denoms_',
        'commander_schedule_targets_',
        'commander_seat_timers_',
        'commander_house_rules_',
        'commander_floor_phone_',
        'cmd_push_interval_',
        'commander_device_club:',
      ];
      Object.keys(localStorage || {})
        .filter(
          (k) =>
            (k.startsWith('sb-') && k.endsWith('-auth-token')) ||
            localSensitivePrefixes.some((p) => k.startsWith(p)),
        )
        .forEach((k) => localStorage.removeItem(k));
    } catch (e) { console.warn('[App] Handled exception:', e); }

    [
      'commander_staff',
      'commander_token',
      'commander_kiosk_locked',
      'commander_kiosk_device_token',
      'commander_venue',
      'commander_subscription',
      'commander_remember',
      'commander_security_gate',
      'commander_login_origin',
      'commander_branding',
      'commander_active_venue_id',
      'commander_expired_recovery_ts',
      'club_page_popup_dismissed',
      'commander_header_portrait',
      'commander_offline_write_queue',
      'commander_offline_idb_queue',
      'commander_offline_actions',
      'commander_offline_queue',
      'commander_offline_outbox',
      'commander_offline_mutations',
      'commander_conflict_bus_v1',
      'commander_sandbox_mode',
      'commander_venue_tz',
    ].forEach((k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } });

    try {
      const sessionSensitivePrefixes = [
        'pin_unlock_',
        'cmd_verified_pin_',
        'commander.card_adj.',
        'commander.bulk_time_credit.',
        'commander.prepaid.',
        'commander.membership.',
        'cmd_cage_bank_',
        'commander_tournament_list_',
        'commander_op_key_',
        'commander_director_',
        'commander_ticket_',
      ];
      Object.keys(sessionStorage || {}).forEach((k) => {
        if (sessionSensitivePrefixes.some((p) => k.startsWith(p))) sessionStorage.removeItem(k);
      });
      [
        'commander_accounts_v2_cache',
        'commander_nav_history',
        'commander_staff_override',
        'commander_return_url',
        'commander_auto_bridge_ts',
        'commander_expired_recovery_ts',
        'commander_last_confirmed_clock',
        'commander_starter_blueprint',
        'commander_club_switch_notice',
        'commander_first_party_perf_v1',
        'sp_auth_confirmed',
      ].forEach((k) => sessionStorage.removeItem(k));
      sessionStorage.setItem('commander_explicit_logout', '1');
    } catch (e) { console.warn('[App] Handled exception:', e); }
  };

  // Cross-tab logout & override-end synchronization (BroadcastChannel + localStorage fallback).
  useEffect(() => {
    return subscribeAuthSyncEvents((evt) => {
      if (evt?.type === 'logout') {
        if (signingOutRef.current) return;
        signingOutRef.current = true;
        clearStaffOverride();
        clearOverridePinCaches();
        clearClientAuthAndSessionStorage();
        setOverride(null);
        setStaff(null);
        window.location.href = '/commander/login';
        return;
      }

      if (evt?.type === 'override_ended') {
        if (overrideReloadingRef.current) return;
        const shouldReload = hasOverrideOrCachedPins();
        clearStaffOverride();
        clearOverridePinCaches();
        setOverride(null);
        if (!shouldReload) return;
        overrideReloadingRef.current = true;
        window.location.reload();
      }
    });
  }, []);

  // The override ends on time even if nobody touches the screen: drop it,
  // broadcast to other tabs, and reload, which puts the PIN gate back in front of the page.
  useEffect(() => {
    if (!override?.expires_at) return undefined;
    const ms = Math.max(0, Number(override.expires_at) - Date.now());
    const t = setTimeout(() => {
      clearStaffOverride();
      clearOverridePinCaches();
      broadcastAuthSyncEvent('override_ended');
      window.location.reload();
    }, ms + 250);
    return () => clearTimeout(t);
  }, [override?.expires_at]);

  const endOverride = () => {
    clearStaffOverride();
    clearOverridePinCaches();
    broadcastAuthSyncEvent('override_ended');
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
   * HARDENED SIGN OUT:
   * 1. Revoke the HttpOnly server-side PIN cookie via /api/commander/admin/pin-logout.
   * 2. Call supabase?.auth?.signOut() and inspect { error } (GoTrue resolves with
   *    { error } instead of throwing on offline/5xx/429 and skips _removeSession).
   * 3. Unconditionally remove platform auth tokens (smarter-poker-auth, backup,
   *    sb-*-auth-token) and all Commander localStorage/sessionStorage sensitive state.
   * 4. Set commander_explicit_logout = '1' so login.js stands down once instead of
   *    silently re-authenticating, broadcast cross-tab logout, then best-effort purge
   *    IndexedDB & SW caches.
   */
  const handleLogout = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;

    try {
      await fetch('/api/commander/admin/pin-logout', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
      });
    } catch { /* best effort - local clear still runs */ }

    try {
      const supabase = await loadSupabase().catch(() => null);
      const { error } = (await supabase?.auth?.signOut()) || {};
      if (error) console.warn('[CommanderLayout] signOut reported:', error?.message || error);
    } catch (e) {
      console.warn('[CommanderLayout] signOut threw:', e?.message || e);
    }

    clearStaffOverride();
    clearOverridePinCaches();
    clearClientAuthAndSessionStorage();

    broadcastAuthSyncEvent('logout');

    // Best-effort purge of offline IndexedDB and Service Worker caches so shared
    // floor tablets retain zero cage/player/venue state across shifts.
    try {
      await Promise.allSettled([
        new Promise((resolve) => {
          if (typeof window === 'undefined' || !window.indexedDB?.deleteDatabase) return resolve();
          const timer = setTimeout(resolve, 1200);
          const done = () => { clearTimeout(timer); resolve(); };
          try {
            const req = window.indexedDB.deleteDatabase('commander_offline_v1');
            if (req) { req.onsuccess = done; req.onerror = done; req.onblocked = done; }
            else done();
          } catch { done(); }
        }),
        (async () => {
          if (typeof window !== 'undefined' && window.caches?.keys) {
            const keys = await window.caches.keys().catch(() => []);
            await Promise.allSettled((keys || []).map((k) => window.caches.delete(k)));
          }
          if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'COMMANDER_PURGE_CACHES' });
          }
        })(),
      ]);
    } catch { /* private mode or unsupported browser */ }

    window.location.href = '/commander/login';
  };

  // ── PIN GATE VERIFICATION ──
  const handlePinSubmit = async () => {
    if (pinLockout) {
      setPinError('Too Many Attempts - Wait 30 Seconds');
      return;
    }
    if (!PIN_DIGITS_REGEX.test(pinInput) || pinInput.length !== 4) {
      setPinError('Enter 4-Digit PIN');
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
      const pinHeaders = { 'Content-Type': 'application/json' };
      try {
        const rawStaff = localStorage.getItem('commander_staff');
        if (rawStaff) pinHeaders['x-staff-session'] = rawStaff;
      } catch (_) { /* storage unavailable */ }
      const res = await fetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: pinHeaders,
        body: JSON.stringify({
          venue_id: venueId,
          pin_code: pinInput,
          purpose: 'override',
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
        setPinInput('');
        const nextAttempts = pinAttempts + 1;
        setPinAttempts(nextAttempts);
        if (nextAttempts >= 5) {
          setPinLockout(true);
          setPinError('Too Many Failed Attempts - Locked For 30 Seconds');
          if (pinLockoutTimerRef.current) clearTimeout(pinLockoutTimerRef.current);
          pinLockoutTimerRef.current = setTimeout(() => {
            pinLockoutTimerRef.current = null;
            setPinLockout(false);
            setPinAttempts(0);
            setPinError('');
          }, 30000);
        } else {
          setPinError(`Invalid PIN (${5 - nextAttempts} Attempts Remaining)`);
        }
        setPinLoading(false);
        return;
      }
      // Reset attempts on success
      setPinAttempts(0);
      const verifiedRole = data.data.staff.role;
      const path = router.asPath.split(/[?#]/)[0];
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
        setGateStatus('allowed');
      } else {
        setPinInput('');
        setPinError(`Access Denied - The ${verifiedRole} Role Does Not Have Permission For This Page`);
      }
    } catch (e) {
      setPinError('Verification Failed - Try Again');
    } finally {
      setPinLoading(false);
    }
  };

  const handleNavClick = (item) => {
    const allowed = !tierKnown || canAccessRoute(currentTier, item.href);
    if (allowed) {
      setMenuOpen(false);
      router.push(item.href);
    } else {
      // Name the cheapest plan that includes the page (the old code named the
      // room's CURRENT plan: "Dealers Requires The Home Game Plan").
      const upgradeTo = getMinimumTier(NAV_ROUTE_FEATURES[item.href]);
      const upgradeConfig = upgradeTo ? getTierConfig(upgradeTo) : null;
      setShowUpgradeModal({
        opener: document.activeElement,
        label: item.label,
        upgradeTierName: upgradeConfig?.name || 'a higher tier',
        upgradePrice: upgradeConfig?.price || '',
      });
    }
  };

  const venueName = staff?.venue_name || 'Poker Room';
  const currentTierConfig = getTierConfig(currentTier);
  const homeHost = isPersonalHomeHost(staff, tierKnown, currentTier);
  const currentTierLabel = currentTierConfig?.name || 'Home Game';
  const { logoUrl: clubLogoUrl } = useClubBranding();
  const resolvedHeaderExtra = headerExtra ?? headerStatusSlot ?? null;
  const headerExtraContent = typeof resolvedHeaderExtra === 'function'
    ? resolvedHeaderExtra({ staff, override, gateStatus, pathname: router.pathname })
    : resolvedHeaderExtra;

  return (
    <>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content" />
        {title && <title>{title} | Club Commander</title>}
      </Head>

      <style dangerouslySetInnerHTML={{ __html: `
        /* Fonts self-hosted via next/font CSS vars: --font-orbitron, --font-inter */

        .cmd-upgrade-loading {
          position: fixed; right: 16px; bottom: 16px; z-index: 10001;
          display: flex; align-items: center; gap: 12px; padding: 12px;
          max-width: calc(100vw - 32px); border-radius: 12px;
          background: var(--sd-navy, #102238); color: var(--sd-text, #f2f7ff);
          border: 1px solid var(--sd-line, #445e77);
          box-shadow: var(--sd-panel-depth, 0 4px 12px #0009);
        }
        .cmd-upgrade-loading button { min-height: 44px; padding: 8px 14px; }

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
          color: #F2F7FF;
          background: rgba(16, 84, 174,0.05);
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
          color: #F2F7FF;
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
          color: #F2F7FF;
          background: rgba(16, 84, 174,0.08);
          border: 2px solid rgba(16, 84, 174,0.2);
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
          background: var(--sd-surface, #0C2A4A); border: 1px solid var(--sd-blue, #1054AE); color: var(--sd-text, #F2F7FF);
          font-size: 13px; font-weight: 700;
        }
        .cmd-override-end {
          min-height: 36px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--sd-blue, #1054AE);
          background: var(--sd-control, #040D18); color: var(--sd-text, #F2F7FF); font-weight: 700; font-size: 13px; cursor: pointer;
        }
        .cmd-plan-lock { display: flex; justify-content: center; padding: 32px 16px 48px; }
        .cmd-plan-lock__card { width: 100%; max-width: 440px; padding: 28px 24px; text-align: center; }
        .cmd-plan-lock__icon {
          width: 56px; height: 56px; border-radius: 14px; margin: 0 auto 14px;
          display: flex; align-items: center; justify-content: center; background: #0C55C0;
        }
        .cmd-plan-lock__title { margin: 0 0 8px; font-size: 20px; font-weight: 800; color: var(--sd-text, #F2F7FF); }
        .cmd-plan-lock__body { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: var(--sd-silver, #BDD0E2); }
        .cmd-plan-lock__actions { display: flex; flex-direction: column; gap: 10px; }

        /* ── PIN GATE MODAL ── */
        .cmd-pin-gate-overlay {
          position: relative;
          min-height: 70vh;
          padding: 16px;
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
          border-color: #1054AE;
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
          background: linear-gradient(180deg, #3C82E0 0%, #1054AE 45%, #0B3672 100%);
          color: #FFFFFF;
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

        /* #ClubButtons Commander mode: denser hardware, same shared material DNA. */
        .cmd-clubbuttons .cmd-global-header {
          background: linear-gradient(180deg, #171b20 0%, #080a0d 68%, #030405 100%);
          border-bottom: 1px solid #777e85;
          box-shadow: inset 0 -3px 0 #050607, 0 8px 20px rgba(0,0,0,.42);
        }
        .cmd-clubbuttons .cmd-hamburger,
        .cmd-clubbuttons .cmd-hub-btn,
        .cmd-clubbuttons .cmd-back-img-btn,
        .cmd-clubbuttons .cmd-menu-close {
          width: 48px;
          min-width: 48px;
          height: 48px;
          padding: 12px;
        }
        .cmd-clubbuttons .cmd-menu-panel {
          width: min(320px, 88vw);
          padding: 12px 8px;
          background: linear-gradient(145deg, #22282e 0, #080a0d 7%, #030405 92%, #171b20 100%);
          border-right: 1px solid #a9afb5;
          box-shadow: 16px 0 38px rgba(0,0,0,.66), inset -4px 0 0 #11151a;
        }
        .cmd-clubbuttons .cmd-menu-item.cb-nav-item {
          background: var(--club-shell-nav) center / 100% 100% no-repeat;
          border: 0;
          min-height: 48px;
          margin: 2px 0;
          padding: 10px 18px;
          color: #d7dbdf;
        }
        .cmd-clubbuttons .cmd-menu-item.cb-nav-item:hover,
        .cmd-clubbuttons .cmd-menu-item.cb-nav-item.active {
          background: var(--club-shell-nav) center / 100% 100% no-repeat;
          color: #fff;
        }
        .cmd-clubbuttons .cmd-menu-item.cb-nav-item.active {
          filter: brightness(1.12) drop-shadow(0 0 7px rgba(0,168,255,.24));
        }
        .cmd-clubbuttons .cmd-pin-gate-modal {
          border-radius: 0;
          border: 1px solid rgba(215,219,223,.58);
          background: linear-gradient(145deg, #22282e, #050607 12% 88%, #171b20);
          box-shadow: inset 0 0 0 4px #050607, inset 0 0 0 5px rgba(215,219,223,.28), 0 18px 56px rgba(0,0,0,.72);
          clip-path: polygon(12px 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0 calc(100% - 12px), 0 12px);
        }

        /* The approved desktop artwork is the single header at every width.
           Portrait and landscape mobile only scale this complete one-row image. */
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
        .cmd-approved-header__art {
          display: block;
          width: calc(100% - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
          height: auto;
          margin-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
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
          outline: 3px solid #f2f7ff;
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

      <ClubButtonsSurface mode="commander" className="cmd-clubbuttons">
      <CommanderErrorBoundary>
        {typeof renderGlobalHeader === 'function' ? renderGlobalHeader({
          profileAvatar,
          onOpenMenu: () => setMenuOpen(true),
        }) : (
        <header className="cmd-approved-header" data-artwork="approved-global-header">
          <img
            src="/images/global-header/global-header-desktop.png"
            alt=""
            width="1648"
            height="168"
            className="cmd-approved-header__art"
            aria-hidden="true"
            fetchpriority="high"
            decoding="sync"
          />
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
        {/* ── 72-HOUR LIVE-SHIFT BILLING GRACE BANNER ── */}
        {(() => {
          const shiftBilling = evaluateSubscriptionLiveShiftAccess({
            subscriptionStatus: subStatus,
            pastDueSince: subPastDueSince,
            route: router.pathname,
          });
          if (!shiftBilling.showBillingBanner) return null;
          const hrsLeft = Math.max(0, Math.ceil((shiftBilling.graceRemainingMs || 0) / 3600000));
          const canManageBilling = /^(owner|manager|admin)$/i.test(staff?.role || '');
          return (
            <div
              className="cmd-status-banner"
              data-testid="live-shift-billing-grace-banner"
              style={{
                background: 'var(--sd-navy, #102238)',
                borderBottom: '1px solid var(--sd-line, #445e77)',
                padding: '8px 16px',
                display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={16} style={{ color: 'var(--sd-danger-ink, #EF4444)', flexShrink: 0 }} />
                <span style={{ fontSize: 12, color: 'var(--sd-text, #F2F7FF)', fontWeight: 600 }}>
                  {shiftBilling.inGrace
                    ? `Subscription Past Due - 72h Live-Shift Protection Active (${hrsLeft}h Remaining). Cashier, Tournaments, And Close-Day Stay Open.`
                    : 'Subscription Renewal Required - Protected Live-Shift Surfaces Remain Accessible Until Shift Close.'}
                </span>
              </div>
              {canManageBilling && (
                <ClubButton
                  compact
                  onClick={() => router.push('/commander/settings?tab=subscription')}
                >
                  Update Billing
                </ClubButton>
              )}
            </div>
          );
        })()}

        {/* ── OFFLINE DETECTION BANNER ── */}
        {isOffline && (
          <div className="cmd-status-banner cmd-status-banner--danger" data-offline-banner="" style={{
            background: 'linear-gradient(90deg, #EF444422, #DC262622)',
            borderBottom: '1px solid #EF444444',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <AlertCircle size={16} style={{ color: 'var(--sd-danger-ink, #EF4444)', flexShrink: 0 }} />
            <span style={{ fontSize: 12, color: 'var(--sd-danger-ink, #EF4444)', fontWeight: 600 }}>
              You Are Offline - Entries Queue And Send On Reconnect; Some Actions Need A Connection
            </span>
          </div>
        )}

        {/* ── UNAUTHORIZED BANNER ── */}
        {unauthorized && !isOffline && (
          <div className="cmd-status-banner cmd-status-banner--danger" style={{
            background: 'linear-gradient(90deg, #EF444422, #DC262622)',
            borderBottom: '1px solid #EF444444',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={16} style={{ color: 'var(--sd-danger-ink, #EF4444)', flexShrink: 0 }} />
              <span style={{ fontSize: 12, color: 'var(--sd-danger-ink, #EF4444)', fontWeight: 600 }}>
                Your Session Is Not Valid For This Data. Some Panels May Be Empty.
              </span>
            </div>
            <ClubButton
              variant="danger"
              compact
              onClick={() => { window.location.href = '/commander/login?expired=1'; }}
            >
              Sign In Again
            </ClubButton>
          </div>
        )}

        {/* ── SESSION EXPIRY WARNING BANNER ── */}
        {sessionExpiring && !isOffline && (
          <div className="cmd-status-banner cmd-status-banner--warning" style={{
            background: 'linear-gradient(90deg, #1054AE22, #EF444422)',
            borderBottom: '1px solid #1054AE44',
            padding: '8px 16px',
            display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={16} style={{ color: 'var(--sd-text, #F2F7FF)', flexShrink: 0 }} />
              <span style={{ fontSize: 12, color: 'var(--sd-text, #F2F7FF)', fontWeight: 600 }}>
                Session Expires In ~{sessionExpiring.minutesLeft} Min - Save Your Work
              </span>
            </div>
            <button onClick={() => setSessionExpiring(null)} style={{
              background: 'none', border: 'none', color: 'var(--sd-text, #F2F7FF)', cursor: 'pointer', padding: 4,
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
                    <div className="cmd-menu-logo-frame" style={{
                      width: 28, height: 28, borderRadius: 6, overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.15)', flexShrink: 0,
                    }}>
                      <img src={clubLogoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                  ) : null}
                  <span className="cmd-menu-header-text">{venueName}</span>
                </div>
                <ClubIconButton label="Close Menu" className="cmd-menu-close" onClick={() => setMenuOpen(false)}>
                  <X size={18} />
                </ClubIconButton>
              </div>
              {/* Tier badge */}
              {tierKnown && (
                <div className="cmd-menu-tier-badge">
                  {currentTierLabel} Plan
                </div>
              )}
              <ThemeModeToggle />
              <AccountSwitcher />
              <ClubNavItem
                className="cmd-menu-item"
                style={{ color: 'var(--sd-text, #F2F7FF)', fontWeight: 600 }}
                onClick={() => { setMenuOpen(false); router.push('/hub'); }}
                icon={<Globe size={18} />}
              >
                Back To Hub
              </ClubNavItem>
              <div className="cmd-menu-divider" />
              {NAV_ITEMS.map((item, idx) => {
                if (homeHost && !homeHostMenuItem(item.href)) return null;
                if (item.divider) return essentialsOnly ? null : <div key={`d-${idx}`} className="cmd-menu-divider" />;
                const Icon = item.icon;
                const isActive = router.asPath === item.href;
                const isLocked = tierKnown && !canAccessRoute(currentTier, item.href);
                // Role-based filtering: hide items the current role can't access
                const staffRole = staff?.role || 'dealer';
                const isRoleBlocked = !canRoleAccessRoute(staffRole, item.href);
                if (isRoleBlocked) return null; // Don't show in menu at all
                if (!homeHost) if (essentialsOnly && !item.essential && !isActive) return null;
                return (
                  <ClubNavItem
                    key={item.href}
                    className={`cmd-menu-item ${isActive ? 'active' : ''} ${isLocked ? 'locked' : ''}`}
                    onClick={() => handleNavClick(item)}
                    active={isActive}
                    icon={<Icon size={18} />}
                  >
                    {item.label}
                    {isLocked && (
                      <span className="cmd-menu-lock-badge">
                        <Lock size={12} /> Upgrade
                      </span>
                    )}
                  </ClubNavItem>
                );
              })}
              {staff?.role && typeof renderAccountMenu === 'function' && renderAccountMenu({
                role: staff.role,
                closeMenu: () => setMenuOpen(false),
              })}
              <div className="cmd-menu-divider" />
              {!homeHost && <ClubNavItem
                className="cmd-menu-item"
                onClick={toggleEssentialsOnly}
                icon={<Layout size={18} />}
              >
                {essentialsOnly ? 'Show All Screens' : 'Show Essentials Only'}
              </ClubNavItem>}
              <ClubNavItem
                onClick={toggleStaffLang}
                icon={<Globe size={18} />}
              >
                <span data-no-translate="true">{staffLang === 'es' ? 'English' : 'Español'}</span>
              </ClubNavItem>
              {/* Dynamic Club Page Link */}
              {homeHost ? <a className="cmd-menu-item" href="https://smarter.poker/hub/commander/home-games"><Globe size={18} /> My Home Games</a> : <ClubNavItem
                className="cmd-menu-item"
                style={{ color: 'var(--sd-text, #F2F7FF)', fontWeight: 600 }}
                onClick={() => {
                  setMenuOpen(false);
                  if (clubPageId) {
                    window.location.href = `/hub/social-media?viewPage=${clubPageId}`;
                  } else {
                    window.location.href = '/hub/social-media?createPage=true';
                  }
                }}
                icon={clubPageId ? <Globe size={18} /> : <FileText size={18} />}
              >
                {clubPageId ? 'My Club Page' : 'Create Club Page'}
              </ClubNavItem>}
              {typeof onChangeOwnPin === 'function' && staff && (
                <ClubNavItem
                  className={override ? 'cmd-menu-item locked' : 'cmd-menu-item'}
                  data-testid="cmd-change-own-pin-btn"
                  disabled={Boolean(override)}
                  aria-disabled={override ? 'true' : undefined}
                  title={override ? 'End Manager Override To Change Your PIN' : 'Change My PIN'}
                  onClick={() => {
                    if (override) return;
                    setMenuOpen(false);
                    onChangeOwnPin(staff);
                  }}
                  icon={<Lock size={18} />}
                >
                  {override ? 'Change My PIN (End Override First)' : 'Change My PIN'}
                </ClubNavItem>
              )}
              <ClubNavItem className="cmd-menu-item danger" onClick={handleLogout} icon={<LogOut size={18} />}>
                Sign Out
              </ClubNavItem>
            </div>
          </>
        )}

        {/* ── UPGRADE MODAL ── */}
        {showUpgradeModal && (
          <UpgradePlanDialog
            upgrade={showUpgradeModal}
            onClose={() => setShowUpgradeModal(null)}
            onUpgrade={() => {
              setShowUpgradeModal(null);
              setMenuOpen(false);
              router.push('/commander/settings?tab=subscription');
            }}
          />
        )}

        {/* ── CLUB PAGE CREATION POPUP ── */}
        {showClubPagePopup && !homeHost && (
          <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div onClick={dismissClubPagePopup} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.7)' }} />
            <div className="cmd-club-page-modal" style={{
              position: 'relative', background: 'var(--sd-surface, linear-gradient(135deg, #0f0f0f 0%, #1a1a2e 100%))',
              borderRadius: 16, width: '90%', maxWidth: 440, padding: 28,
              boxShadow: '0 12px 48px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.1)',
              border: '2px solid var(--sd-border, rgba(255,255,255,0.12))'
            }}>
              {/* Header icon */}
              <div style={{ width: 56, height: 56, borderRadius: 14, background: 'linear-gradient(135deg, #1054AE, #1054AE)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
                  <rect x="2" y="3" width="20" height="18" rx="2" />
                  <path d="M8 21V3" />
                  <path d="M16 3v18" />
                </svg>
              </div>
              <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 800, color: 'var(--sd-text, #fff)', textAlign: 'center', fontFamily: 'Inter, sans-serif' }}>Create Your Club Page</h2>
              <p style={{ margin: '0 0 20px', fontSize: 14, color: 'var(--sd-silver, #999)', textAlign: 'center', lineHeight: 1.5, fontFamily: 'Inter, sans-serif' }}>
                Set up a public page for <strong style={{ color: 'var(--sd-text, #ddd)' }}>{venueName}</strong> on Smarter.Poker Social. Attract new players and keep your regulars updated.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button onClick={() => { dismissClubPagePopup(); window.location.href = '/hub/social-media?createPage=true'; }} style={{
                  padding: '12px 24px', borderRadius: 10, border: 'none',
                  background: 'linear-gradient(135deg, #1054AE, #1054AE)', color: '#fff',
                  fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: 'Inter, sans-serif',
                  boxShadow: '0 4px 16px rgba(16, 84, 174,0.4)'
                }}>Create Club Page</button>
                <button onClick={dismissClubPagePopup} style={{
                  padding: '10px 20px', borderRadius: 10, border: '2px solid var(--sd-border, rgba(255,255,255,0.15))',
                  background: 'transparent', color: 'var(--sd-silver, #888)',
                  fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'Inter, sans-serif'
                }}>Remind Me Later</button>
              </div>
            </div>
          </div>
        )}

        {/* ── PIN SECURITY GATE ── */}
        {gateStatus === 'blocked' && (
          <div className="cmd-pin-gate-overlay">
            <div className="cmd-pin-gate-modal">
              <div className="cmd-pin-gate-icon">
                <Lock size={32} color="#fff" />
              </div>
              <h2 className="cmd-pin-gate-title">Access Restricted</h2>
              <p className="cmd-pin-gate-subtitle">
                This Page Requires Elevated Permissions.<br />
                Enter An Authorized 4-Digit PIN To Continue.
              </p>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={4}
                className="cmd-pin-gate-input"
                placeholder="• • • •"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4));
                  setPinError('');
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') handlePinSubmit(); }}
                autoFocus
              />
              {pinError && <div className="cmd-pin-gate-error">{pinError}</div>}
              <ClubButton
                className="cmd-pin-gate-btn"
                onClick={handlePinSubmit}
                disabled={pinLoading || pinInput.length !== 4}
                loading={pinLoading}
              >
                Unlock
              </ClubButton>
              <ClubButton
                className="cmd-pin-gate-back"
                variant="secondary"
                onClick={returnFromGate}
              >
                ← Back
              </ClubButton>
            </div>
          </div>
        )}

        {/* ── FLOOR CALL REAL-TIME ALERT ── */}
        {staff?.venue_id && <FloorCallAlert venueId={staff.venue_id} />}

        {/* ── PAGE CONTENT (hidden while checking or when route is blocked) ── */}
        {gateStatus !== 'allowed' ? null : (
          <PushNotificationProvider>
            <CommanderEffectsProvider>
              {headerExtraContent}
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
                      <button type="button" className="sd-button" onClick={returnFromGate}>Back</button>
                    </div>
                  </div>
                </div>
              ) : children}
            </CommanderEffectsProvider>
          </PushNotificationProvider>
        )}
      </CommanderErrorBoundary>
      </ClubButtonsSurface>
    </>
  );
}
