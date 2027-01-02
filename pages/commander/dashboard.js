/**
 * Commander Staff Dashboard - /commander/dashboard
 *
 * Cobalt Edge: image-led room categories, with Live Room Pulse first.
 * The complete existing tool catalog and permission gates are retained.
 * Wave 5A: Fixed upgrade tier modal & free-mode pricing, deduplicated feature
 * links, venue-timezone Hard Stop countdown, and lazy-loaded Live Room Pulse
 * Bar + '/' Quick-Jump Feature Search (keeping First Load JS under budget).
 * NO EMOJIS - Lucide icons only.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { homeHostEnabled } from '../../src/lib/home-games/hostSummary';
const HomeHost = dynamic(() => import('../../src/components/commander/dashboard/HomeHost'), {
  ssr: false, loading: () => <p role="status">Loading Home Game...</p>
});
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { ArrowRight, ChevronRight, Info, Lock, ShieldAlert, Sparkles, Home, Layers, Users, Monitor, ChartNoAxesColumn, Settings, BadgeHelp } from 'lucide-react';
import PokerToolArtwork from '../../src/components/commander/dashboard/PokerToolArtwork';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { canAccessRoute, hasFeature } from '../../src/lib/commander/tierConfig';
import { SUBSCRIPTION_UPDATED_EVENT } from '../../src/lib/commander/routeGate';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { isStaffSessionHealthy } from '../../src/lib/commander/staffSession';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import styles from '../../src/components/commander/dashboard/CobaltDashboard.module.css';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { scopedVenueName, venueKey } from '../../src/lib/commander/venueDisplayName';
// Rendered on the server as before; its script is not part of the first load.
const PageHelp = dynamic(() => import('../../src/components/commander/shared/PageHelp'));
const VenueDeskArtwork = dynamic(() => import('../../src/components/commander/dashboard/DashboardLive').then(module => module.VenueDeskArtwork), {
  ssr: false,
  loading: () => <picture className={styles.artwork}><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/waitlist-480.webp?v=venue-20261209`} alt="" width="960" height="400" /></picture>,
});

// The TV wall card's drawn screens arrive after first paint (2026-12-11, first
// load headroom); until then the card shows the same wall photo, same size.
const DisplayWallArtwork = dynamic(() => import('../../src/components/commander/dashboard/DisplayWallArtwork'), {
  ssr: false,
  loading: () => <div className={styles.artwork} aria-hidden="true" data-display-wall=""><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/displays-approved-480.webp`} width="960" height="400" alt="" loading="lazy" decoding="async" draggable={false} /></div>,
});

const TvOfflineAlert = dynamic(() => import('../../src/components/commander/dashboard/TvOfflineAlert'), { ssr: false });
const DashboardPulseBar = dynamic(
  () => import('../../src/components/commander/dashboard/DashboardLive').then(module => module.DashboardPulseBar),
  { ssr: false }
);

const OpenRoomWizardModal = dynamic(
  () => import('../../src/components/commander/ops/OpenRoomWizardModal'),
  { ssr: false }
);

const AnomalyRadarPanel = dynamic(
  () => import('../../src/components/commander/reports/AnomalyRadarPanel'),
  { ssr: false }
);
const GoLiveReadinessChecklist = dynamic(
  () => import('../../src/components/commander/system/GoLiveReadinessChecklist'),
  { ssr: false }
);

const EmergencyPaperSheet = dynamic(
  () => import('../../src/components/commander/EmergencyPaperSheet'),
  { ssr: false }
);

const DashboardUpgradeModal = dynamic(
  () => import('../../src/components/commander/dashboard/DashboardUpgradeModal'),
  { ssr: false }
);

const DashboardToolsDialog = dynamic(() => import('../../src/components/commander/dashboard/DashboardToolsDialog'), { ssr: false });
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const noImageHeader = () => null;
const dashboardHelp = <PageHelp title="Dashboard" embedded summary="The Room At A Glance: Open Tables, Seated Players, The Waitlist And The Business Day. Open A Room Card To Access All Its Tools. Day Not Opened Means Games Are Running Before The Day Was Opened." />;

// The Pages Router gives each pushed entry its own key. Keep the key across
// an in-app tool visit so Close can undo the open without duplicating history.
// Full-document visits and bookmarks have no recorded opener in this module.
let openedToolsHistoryKey;

const PIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export function isValidPinStaffSession(sessionData) {
  if (!sessionData || typeof sessionData !== 'object') return false;
  const hasSignedStaffId = Boolean(
    sessionData.id &&
    sessionData.sig &&
    sessionData.venue_id !== undefined &&
    sessionData.venue_id !== null &&
    sessionData.venue_id !== ''
  );
  if (!hasSignedStaffId) return false;
  if (sessionData.session_ts) {
    const ageMs = Date.now() - Number(sessionData.session_ts);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > PIN_SESSION_TTL_MS) return false;
  }
  return sessionData.auth_type === 'pin' || sessionData.pin_verified === true || !sessionData.user_id;
}

function stripQuery(href) {
  return String(href || '').split('?')[0];
}

/* ─────────────────────────────────────────────────
   CARD DEFINITIONS - each card has sub-features
   that link to pages within Club Commander
   ───────────────────────────────────────────────── */
export const CARDS = [
  {
    id: 'waitlist',
    image: 'waitlist',
    title: 'Waiting List & Player Management',
    subtitle: 'Players, Memberships, Kiosk',
    seal: '/images/smarterdesign/headers/players-seal.webp',
    features: [
      { label: 'Desk View', href: '/commander/waitlist/desk', art: 'waitlist-desk' },
      { label: 'Player Maintenance', href: '/commander/members', art: 'members' },
      { label: 'Player Kiosk', href: '/commander/kiosk', art: 'kiosk' },
      { label: 'Member Import', href: '/commander/member-import', art: 'member-import' },
      { label: 'Membership Plans', href: '/commander/membership-plans', art: 'membership-plans' },
      { label: 'Player Display', href: '/commander/displays/waitlist', art: 'displays-waitlist' },
    ] },
  {
    id: 'tournaments',
    image: 'tournaments',
    title: 'Tournaments & Events',
    subtitle: 'Tournaments, Leagues & Free Rolls, Clock',
    seal: '/images/smarterdesign/headers/poker_mtt-seal.webp',
    features: [
      { label: 'Tournament Manager', href: '/commander/tournaments', art: 'tournaments' },
      { label: 'Tournament Templates', href: '/commander/tournament-settings', art: 'tournament-settings' },
      { label: 'Tournament Clocks', href: '/commander/displays?filter=clock', art: 'displays-filter-clock' },
      { label: 'Leagues', href: '/commander/leagues', art: 'leagues' },
      { label: 'Free Rolls', href: '/commander/freerolls', art: 'leagues-tab-freerolls' },
      { label: 'Tournament Calendar', href: '/commander/tournament-maintenance', art: 'tournament-maintenance' },
      { label: 'Tournament Director', href: '/commander/tournament-controls', art: 'tournament-controls' },
    ] },
  {
    id: 'floor',
    image: 'floor',
    title: 'Tables & Floor',
    subtitle: 'Tables, Dealers, Floor Ops',
    seal: '/images/smarterdesign/headers/commander-tables-seal.webp',
    features: [
      { label: 'Tables & Floor', href: '/commander/tables', art: 'tables' },
      { label: 'Table Assignments', href: '/commander/table-assignments', art: 'table-assignments' },
      { label: 'Floor Map', href: '/commander/floor', art: 'floor' },
      { label: 'Floor Calls', href: '/commander/floor-calls', art: 'floor-calls' },
      { label: 'Dealer Rotation', href: '/commander/dealer-rotation', art: 'dealer-rotation' },
      { label: 'Table Tablets', href: '/commander/table-tablets', art: 'table-tablets' },
    ] },
  {
    id: 'staff',
    image: 'operations',
    title: 'Staff & Operations',
    subtitle: 'Employees, Schedule, Config',
    seal: '/images/smarterdesign/headers/pnm-more-seal.webp',
    features: [
      { label: 'Cashier', href: '/commander/cashier', art: 'cashier' },
      { label: 'Employee Maintenance', href: '/commander/staff', art: 'staff' },
      { label: 'Clock-In / Out', href: '/commander/time-clock', art: 'time-clock' },
      { label: 'Poker Room Functions', href: '/commander/poker-room', art: 'poker-room' },
      { label: 'Staff Schedule', href: '/commander/schedule', art: 'schedule' },
      { label: 'Shift Handoff', href: '/commander/shift-handoff', art: 'shift-handoff' },
      { label: 'Time Billing', href: '/commander/time-billing', art: 'time-billing' },
      { label: 'Incidents', href: '/commander/incidents', art: 'incidents' },
      { label: 'Daily Presets', href: '/commander/room-presets', art: 'room-presets' },
    ] },
  {
    id: 'displays',
    image: 'displays',
    title: 'Promotions & Displays',
    subtitle: 'TV Screens, Streaming, Alerts',
    seal: '/images/smarterdesign/headers/training-scenario-demo-seal.webp',
    features: [
      { label: 'TV Displays', href: '/commander/displays', art: 'displays' },
      { label: 'Comps', href: '/commander/comps', art: 'comps' },
      { label: 'Display: Announcements', href: '/commander/displays/announcements?manage=1', art: 'displays-announcements' },
      { label: 'Display: Promotions', href: '/commander/displays/promotions?preview=1', art: 'displays-promotions' },
      { label: 'Leaderboard Builder', href: '/commander/leaderboard-builder', art: 'leaderboard-builder' },
      { label: 'Display: Leaderboard', href: '/commander/displays/leaderboard?preview=1', art: 'displays-leaderboard' },
      { label: 'Display: Combined', href: '/commander/displays/combined?preview=1', art: 'displays-combined' },
      { label: 'Streaming', href: '/commander/streaming', art: 'streaming' },
      { label: 'Notifications', href: '/commander/notifications', art: 'notifications' },
      { label: 'Promotions', href: '/commander/promotions', art: 'promotions' },
      { label: 'Dealer Rotation', href: '/commander/displays/dealers?preview=1', art: 'displays-dealers' },
      { label: 'High Hands', href: '/commander/high-hands', art: 'high-hands' },
    ] },
  {
    id: 'reports',
    image: 'reports',
    title: 'Reports & System',
    subtitle: 'Analytics, Settings, Data',
    seal: '/images/smarterdesign/headers/reports-seal.webp',
    features: [
      { label: 'Reports Hub', href: '/commander/reports', art: 'reports' },
      { label: 'Tournament Results', href: '/commander/reports/tournament-results', art: 'reports-tournament-results' },
      { label: 'Daily Summary', href: '/commander/reports/daily-summary', art: 'reports-daily-summary' },
      { label: 'Revenue Report', href: '/commander/reports/revenue', art: 'reports-revenue' },
      { label: 'Staff Activity', href: '/commander/reports/staff-activity', art: 'reports-staff-activity' },
      { label: 'Player Activity', href: '/commander/reports/player-activity', art: 'reports-player-activity' },
      { label: 'Analytics', href: '/commander/analytics', art: 'analytics' },
      { label: 'Analytics Daily', href: '/commander/reports/analytics-daily', art: 'reports-analytics-daily' },
      { label: 'Table Utilization', href: '/commander/reports/table-utilization', art: 'reports-table-utilization' },
      { label: 'Waitlist Metrics', href: '/commander/reports/waitlist-metrics', art: 'reports-waitlist-metrics' },
      { label: 'Tax / W-2G', href: '/commander/reports/tax-compliance', art: 'reports-tax-compliance' },
      { label: 'Activity Feed', href: '/commander/activity', art: 'activity' },
      { label: 'Churn Prediction', href: '/commander/churn-prediction', art: 'churn-prediction' },
      { label: 'Settings', href: '/commander/settings', art: 'settings' },
      { label: 'System Info', href: '/commander/system-info', art: 'system-info' },
      { label: 'Close Day', href: '/commander/close-day', art: 'close-day' },
      { label: 'Exports', href: '/commander/exports', art: 'exports' },
      { label: 'Downloads', href: '/commander/downloads', art: 'downloads' },
      { label: 'Responsible Gaming', href: '/commander/responsible-gaming', art: 'responsible-gaming' },
      { label: 'Reputation', href: '/commander/reputation', art: 'reputation' },
    ] },
];

export default function CommanderDashboard() {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();

  useEffect(() => {
    busEmit.sessionStart('commander-dashboard');
    document.body.classList.add('cmd-cobalt-dashboard');
    return () => document.body.classList.remove('cmd-cobalt-dashboard');
  }, []);
  const [staff, setStaff] = useState(null);
  const [venueIdentity, setVenueIdentity] = useState({ id: '', name: '' });
  const settingsRequest = useRef(0);
  const activeVenueId = staff?.venue_id ?? null;
  const activeVenueKey = venueKey(activeVenueId);
  const resolvedVenueName = activeVenueKey && venueIdentity.id === activeVenueKey ? venueIdentity.name : '';
  const venueName = resolvedVenueName || 'Club Commander';
  const activeCard = typeof router.query.card === 'string' && CARDS.some(card => card.id === router.query.card) ? router.query.card : null;
  const [currentTier, setCurrentTier] = useState('home_game');
  const [tierKnown, setTierKnown] = useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(null);
  const [hardStop, setHardStop] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [tileBadges, setTileBadges] = useState({});
  const [showOpenRoomWizard, setShowOpenRoomWizard] = useState(false);
  const [showAnomalyRadar, setShowAnomalyRadar] = useState(false);
  const [showGoLiveChecklist, setShowGoLiveChecklist] = useState(false);
  const [showEmergencyPaper, setShowEmergencyPaper] = useState(false);
  const closingTools = useRef(false);
  useEffect(() => { closingTools.current = false; }, [activeCard]);

  // Old ?card=<id> links (and bookmarks) land on that section.
  useEffect(() => {
    if (!activeCard || !staff) return;
    const el = document.getElementById(`dashboard-${activeCard}`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
  }, [activeCard, staff]);

  // A single query source keeps bookmarks, repeated opens and browser Back coherent.
  const openTools = useCallback(async (cardId) => {
    const previousKey = window.history.state?.key;
    try {
      const opened = await router.push({ pathname: router.pathname, query: { ...router.query, card: cardId } }, undefined, { shallow: true, scroll: false });
      const key = window.history.state?.key;
      if (opened && key && key !== previousKey && new URLSearchParams(window.location.search).get('card') === cardId) {
        openedToolsHistoryKey = key;
      }
    } catch (error) {
      console.warn('[Dashboard] Tool navigation failed:', error?.message || error);
    }
  }, [router]);
  const closeTools = useCallback(async () => {
    const { card, ...query } = router.query;
    if (card === undefined || closingTools.current) return;
    closingTools.current = true;
    const key = window.history.state?.key;
    if (key && key === openedToolsHistoryKey) {
      router.back();
      return;
    }
    try {
      if (!await router.replace({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false })) {
        closingTools.current = false;
      }
    } catch (error) {
      closingTools.current = false;
      console.warn('[Dashboard] Closing tools failed:', error?.message || error);
    }
  }, [router]);

  const syncSubscriptionTier = useCallback((expectedVenueId) => {
    try {
      const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}') || {};
      const matchesVenue = !expectedVenueId || !sub.venue_id || venueKey(sub.venue_id) === venueKey(expectedVenueId);
      if (matchesVenue && sub.tier) {
        setCurrentTier(sub.tier);
        setTierKnown(true);
      } else {
        setTierKnown(false);
      }
    } catch {
      setTierKnown(false);
    }
  }, []);

  // Auth guard - validate localStorage AND Supabase session
  useEffect(() => {
    const controller = new AbortController();
    if (!router.isReady) return;
    const login = (expired = false) => {
      if (controller.signal.aborted) return;
      if (activeCard) {
        try { sessionStorage.setItem('commander_return_url', '/commander/dashboard?card=' + encodeURIComponent(activeCard)); } catch { /* Storage can be unavailable. */ }
      }
      router.replace(expired ? '/commander/login?expired=1' : '/commander/login')
        .catch(error => console.warn('[Dashboard] Login navigation failed:', error));
    };
    async function validateSession() {
      const stored = getStaffSession();
      if (!stored) {
        login();
        return;
      }
      let parsedStaff = null;
      try {
        const data = JSON.parse(stored);
        if (!data || (!data.id && !data.user_id)) {
          login();
          return;
        }
        parsedStaff = data;
        // Read subscription tier BEFORE setStaff so the first rendered frame
        // never flashes home_game lock icons on paid Charity/Club rooms.
        syncSubscriptionTier(data.venue_id);
        setStaff(data);
      } catch {
        login();
        return;
      }

      // Signed PIN-only floor terminal sessions authenticate via HMAC x-staff-session
      // without a Supabase Auth JWT; do not wipe them when getSession() returns null.
      // Likewise, the shared Club JAQK 24/7 sample manager session (`is_demo: true` on
      // `venue_id: 1996`) must not kick active prospects off the dashboard if another
      // concurrent visitor triggers a global GoTrue signOut; silently self-heal the
      // browser's demo Supabase token in the background while keeping `commander_staff` live.
      const isHealthyJaqkDemoStaff = Boolean(
        parsedStaff?.is_demo === true
        && Number(parsedStaff?.venue_id) === 1996
        && String(parsedStaff?.email || '').toLowerCase() !== 'daniel@bekavactrading.com'
        && isStaffSessionHealthy(parsedStaff),
      );
      if (isHealthyJaqkDemoStaff) {
        try {
          localStorage.removeItem('commander_kiosk_locked');
          localStorage.removeItem('commander_kiosk_device_token');
          localStorage.removeItem('commander_kiosk_venue');
        } catch { /* ignore */ }
      }
      if (!isValidPinStaffSession(parsedStaff)) {
        try {
          const { supabase } = await import('../../src/lib/supabase');
          if (!supabase || controller.signal.aborted) return;
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) {
            const { data: { session: refreshed } } = await supabase.auth.refreshSession();
            if (!refreshed && !controller.signal.aborted) {
              if (isHealthyJaqkDemoStaff) {
                commanderFetch('/api/commander/demo/jaqk-launch', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify({ surface: '/commander/dashboard' }),
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d) => {
                    if (d?.access_token && d?.refresh_token && !controller.signal.aborted) {
                      return supabase.auth.setSession({
                        access_token: d.access_token,
                        refresh_token: d.refresh_token,
                      });
                    }
                    return null;
                  })
                  .catch(() => {});
                return;
              }
              localStorage.removeItem('commander_venue');
              localStorage.removeItem('commander_subscription');
              const remembered = localStorage.getItem('commander_remember');
              if (!remembered) {
                localStorage.removeItem('commander_staff');
                login();
              } else {
                login(true);
              }
            }
          }
        } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
      }
    }
    validateSession();
    return () => controller.abort();
  }, [router, activeCard, syncSubscriptionTier]);

  // A cached display name is useful only for this session's actual venue.
  useEffect(() => {
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem('commander_venue') || 'null'); } catch { /* unavailable cache */ }
    setVenueIdentity({ id: activeVenueKey, name: scopedVenueName(activeVenueKey, cached) });
  }, [activeVenueKey]);

  // Existing session refreshes and another tab's club switch can change the
  // current venue. Read that authority; never mint or edit a session here.
  useEffect(() => {
    const onSessionChange = (event) => {
      if (event.type === 'storage' && event.key !== null && event.key !== 'commander_staff' && event.key !== 'commander_subscription') return;
      if (event.type === SUBSCRIPTION_UPDATED_EVENT || (event.type === 'storage' && event.key === 'commander_subscription')) {
        syncSubscriptionTier(activeVenueId);
        return;
      }
      settingsRequest.current += 1;
      try {
        const current = JSON.parse(getStaffSession() || 'null');
        if (current && (current.id || current.user_id)) {
          if (venueKey(current.venue_id) !== activeVenueKey) {
            syncSubscriptionTier(current.venue_id);
            setTileBadges({});
          } else {
            syncSubscriptionTier(current.venue_id);
          }
          setStaff(current);
        }
        else setVenueIdentity({ id: '', name: '' });
      } catch { setVenueIdentity({ id: '', name: '' }); }
    };
    window.addEventListener('storage', onSessionChange);
    window.addEventListener('commander:staff-session-refreshed', onSessionChange);
    window.addEventListener(SUBSCRIPTION_UPDATED_EVENT, onSessionChange);
    return () => {
      window.removeEventListener('storage', onSessionChange);
      window.removeEventListener('commander:staff-session-refreshed', onSessionChange);
      window.removeEventListener(SUBSCRIPTION_UPDATED_EVENT, onSessionChange);
    };
  }, [activeVenueKey, activeVenueId, syncSubscriptionTier]);

  const canHardStop = tierKnown && hasFeature(currentTier, 'hard_stop');

  // Hard Stop countdown logic (Charity accounts only, venue timezone aware)
  const fetchHardStop = useCallback(async (signal) => {
    const venueId = staff?.venue_id;
    if (!venueId) return;
    const request = ++settingsRequest.current;
    try {
      const res = await commanderFetch(`/api/commander/settings?venue_id=${venueId}`, signal ? { signal } : {});
      if (!res.ok) return;
      const json = await readJson(res);
      if (!json || json.success === false) return;
      const current = JSON.parse(getStaffSession() || 'null');
      if (signal?.aborted || request !== settingsRequest.current || venueKey(current?.venue_id) !== venueKey(venueId)) return;
      const settings = apiData(json);
      if (venueKey(settings.venue_profile?.id) === venueKey(venueId)) {
        setVenueIdentity({ id: venueKey(venueId), name: scopedVenueName(venueId, settings.venue_profile) });
      }
      if (canHardStop && settings.hard_stop_available !== false && settings.hard_stop_enabled && settings.hard_stop_time) {
        // Charity rooms only, so it travels with the live panel that shows it.
        const { computeHardStopCountdown } = await import('../../src/components/commander/dashboard/DashboardLive');
        if (signal?.aborted || request !== settingsRequest.current) return;
        const countdown = computeHardStopCountdown(settings.hard_stop_time, venueTimeZone);
        setHardStop(countdown ? { ...countdown, venueId: venueKey(venueId) } : null);
      } else {
        setHardStop(null);
      }
      if (settings.security_gate_enabled !== undefined) {
        localStorage.setItem('commander_security_gate', settings.security_gate_enabled === false ? 'off' : 'on');
      }
    } catch (e) {
      if (e?.name !== 'AbortError') console.warn('[App] Hard stop fetch failed:', e?.message || e);
    }
  }, [staff, venueTimeZone, canHardStop]);

  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const ctrl = new AbortController();
    fetchHardStop(ctrl.signal);
    return () => {
      settingsRequest.current += 1;
      ctrl.abort();
    };
  }, [staff?.venue_id, fetchHardStop]);

  useVisibilityPolling(() => fetchHardStop(), 60000, { enabled: Boolean(staff?.venue_id) });

  // Unified Real-Time Sync via Singleton WebSocket
  useCommanderSync(staff?.venue_id || null, () => fetchHardStop(), { entities: ['settings'] });

  const handleFeatureClick = useCallback((feat) => {
    if (feat?.themeCommand) {
      import('@smarter-poker/commander-shared/lib/commander/themeMode')
        .then((m) => {
          m.triggerThemeTransition();
          if (feat.themeCommand === 'reset') {
            m.clearStoredThemeOverride();
          } else if (feat.themeCommand === 'high_contrast') {
            m.writeHighContrast(!m.readHighContrast());
          } else if (feat.themeCommand === 'night_dim') {
            m.writeNightDim(!m.readNightDim());
          } else {
            m.writeStoredThemeMode(feat.themeCommand);
          }
          m.syncCurrentDocumentTheme();
          setSearchQuery('');
        })
        .catch(() => {});
      return;
    }
    const baseHref = stripQuery(feat.href);
    const allowed = !tierKnown || canAccessRoute(currentTier, baseHref);
    if (allowed) {
      router.push(feat.href);
    } else {
      setShowUpgradeModal({ href: baseHref, label: feat.label });
    }
  }, [currentTier, tierKnown, router]);

  const staffRole = staff?.role || 'dealer';
  const canOpenRoom = ['owner', 'manager', 'dualrate', 'floor', 'admin'].includes(String(staffRole).toLowerCase());
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCards = useMemo(() => {
    return CARDS.map((card) => {
      const roleAllowed = card.features.filter((f) => canRoleAccessRoute(staffRole, stripQuery(f.href)));
      if (!normalizedQuery) {
        return { ...card, features: roleAllowed };
      }
      const sectionMatches =
        card.id.toLowerCase().includes(normalizedQuery) ||
        card.title.toLowerCase().includes(normalizedQuery) ||
        card.subtitle.toLowerCase().includes(normalizedQuery);
      const matchedFeatures = roleAllowed.filter(
        (f) => sectionMatches || f.label.toLowerCase().includes(normalizedQuery)
      );
      return { ...card, features: matchedFeatures };
    }).filter((card) => card.features.length > 0);
  }, [staffRole, normalizedQuery]);

  const flatMatches = useMemo(() => {
    const base = filteredCards.flatMap((c) => c.features);
    if (!normalizedQuery) return base;
    const themeQuickItems = [
      { label: 'Switch To Light Mode', href: '/commander/settings#floor', themeCommand: 'light', keywords: 'light mode theme appearance bright day silver' },
      { label: 'Switch To Dark Mode', href: '/commander/settings#floor', themeCommand: 'dark', keywords: 'dark mode theme appearance night navy' },
      { label: 'Use Auto Theme Schedule', href: '/commander/settings#floor', themeCommand: 'auto', keywords: 'auto theme appearance schedule system' },
      { label: 'Use Room Default Theme', href: '/commander/settings#floor', themeCommand: 'reset', keywords: 'reset room default theme appearance' },
      { label: 'Toggle Daylight High Contrast', href: '/commander/settings#floor', themeCommand: 'high_contrast', keywords: 'high contrast glare daylight accessibility' },
      { label: 'Toggle Overnight Night Shift Dim', href: '/commander/settings#floor', themeCommand: 'night_dim', keywords: 'night shift dim glare overnight dark' },
    ].filter((item) => {
      const hay = `${item.label} ${item.keywords}`.toLowerCase();
      return normalizedQuery.split(/\s+/).every((tok) => hay.includes(tok));
    });
    return [...themeQuickItems, ...base];
  }, [filteredCards, normalizedQuery]);

  const handleQuickJump = useCallback(() => {
    if (flatMatches.length > 0) {
      handleFeatureClick(flatMatches[0]);
    }
  }, [flatMatches, handleFeatureClick]);

  const availableCardIds = useMemo(() => CARDS.filter(card => card.features.some(feature => canRoleAccessRoute(staffRole, stripQuery(feature.href)))).map(card => card.id), [staffRole]);
  const selectedCard = useMemo(() => {
    const card = CARDS.find(item => item.id === activeCard);
    if (!card) return null;
    const features = card.features.filter(feature => canRoleAccessRoute(staffRole, stripQuery(feature.href)));
    return features.length ? { ...card, features } : null;
  }, [activeCard, staffRole]);
  const featureIsLocked = feature => tierKnown && !canAccessRoute(currentTier, stripQuery(feature.href));
  const renderFeature = (feature, extraClass = '') => {
    const locked = !feature.themeCommand && featureIsLocked(feature);
    const count = feature.themeCommand ? 0 : (tileBadges[stripQuery(feature.href)] || 0);
    return (
      <button key={feature.themeCommand ? `theme-${feature.themeCommand}` : feature.href} type="button" className={`${styles.feature} ${extraClass}`} onClick={() => handleFeatureClick(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
        <PokerToolArtwork feature={feature} className={styles.featureArtwork} /><span className={styles.featureLabel}>{feature.label}</span>
        {locked ? <Lock size={14} aria-hidden="true" /> : count > 0 ? <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}</span> : <ChevronRight size={16} aria-hidden="true" />}
      </button>
    );
  };

  if (!staff) {
    return (
      <PageHeaderSlotContext.Provider value={noImageHeader}>
        <CommanderLayout dashboardHelp={dashboardHelp} dashboardVenueName={venueName} title="Club Commander | Dashboard" backHref="/commander/dashboard" hideBack={true} dashboardCardIds={availableCardIds} dashboardOpenTools={openTools}>
          <div className={styles.loading} role="status">Loading Dashboard...</div>
        </CommanderLayout>
      </PageHeaderSlotContext.Provider>
    );
  }

  if (homeHostEnabled(staff, tierKnown, currentTier)) {
    return (
      <PageHeaderSlotContext.Provider value={noImageHeader}>
        <CommanderLayout homeHost dashboardVenueName={venueName} title="Home Game" hideBack
          dashboardHelp={<PageHelp title="Home Game" embedded summary="Choose Your Group To Schedule Games, Share A Join Link And Review Reservations. Reserved Seats Include Guests. Open The Lineup To See Who Is Playing." />}>
          <SEOHead title="Home Game | Club Commander" noindex={true} />
          <HomeHost key={staff.user_id + '/' + activeVenueKey} staff={staff} />
        </CommanderLayout>
      </PageHeaderSlotContext.Provider>
    );
  }

  return (
    <PageHeaderSlotContext.Provider value={noImageHeader}>
      <CommanderLayout dashboardHelp={dashboardHelp} dashboardVenueName={venueName} title="Club Commander | Dashboard" backHref="/commander/dashboard" hideBack={true} dashboardCardIds={availableCardIds} dashboardOpenTools={openTools}>
        <SEOHead title="Commander Dashboard - Room Overview" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className={styles.dashboard} data-cobalt-dashboard="">
          <aside className={styles.sidebar} aria-label="Room Navigation">
            <button type="button" className={styles.sidebarActive} onClick={() => { if (activeCard) closeTools(); setSearchQuery(''); }}><Home size={20} />Dashboard</button>
            {availableCardIds.some(id => ['waitlist','tournaments','floor'].includes(id)) && <details className={styles.roomNav}><summary><Layers size={20} />Room Tools<ChevronRight size={16} /></summary>{filteredCards.filter(card => ['waitlist','tournaments','floor'].includes(card.id)).map(card => <button key={card.id} type="button" onClick={() => openTools(card.id)}>{card.title}</button>)}</details>}
            {[[ 'staff', Users, 'Staff & Operations'], ['displays', Monitor, 'Promotions & Displays'], ['reports', ChartNoAxesColumn, 'Reports & System']].map(([id, Icon, title]) => availableCardIds.includes(id) && <button key={id} type="button" onClick={() => openTools(id)}><Icon size={20} />{title}<ChevronRight size={16} /></button>)}
            {canRoleAccessRoute(staffRole, '/commander/settings') && <button type="button" onClick={() => router.push('/commander/settings')}><Settings size={20} />Settings<ChevronRight size={16} /></button>}
            <button type="button" onClick={() => document.querySelector('[data-dashboard-help] button')?.click()}><BadgeHelp size={20} />Help &amp; Support<ChevronRight size={16} /></button>
            <div className={styles.sidebarBrand} aria-hidden="true"><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/sidebar-brand-approved.webp`} alt="" width="86" height="95" /><strong>Club Commander</strong><small>Powered By Smarter.Poker</small></div>
          </aside>
          <main className={styles.workspace}>
          {!staff.venue_id && <div className={styles.onboarding} role="status"><Info size={17} aria-hidden="true" /><span>No Venue Assigned Yet. Complete Venue Setup To Unlock Live Floor Tools.</span><button type="button" onClick={() => router.push('/commander/onboarding')}>Set Up Venue</button></div>}
          <DashboardPulseBar
            key={activeVenueKey}
            venueId={staff.venue_id || null}
            staffRole={staffRole}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onQuickJump={handleQuickJump}
            matchCount={flatMatches.length}
            topMatchLabel={flatMatches[0]?.label || ''}
            onPulseUpdate={setTileBadges}
            hardStop={canHardStop && hardStop?.venueId === activeVenueKey ? hardStop : null}
            roomControls={<>{staff.user_id && <button type="button" onClick={() => router.push('/commander/choose-club?settings=1')}>Sign-In Club</button>}<button type="button" data-testid="dashboard-training-simulator-link" onClick={() => router.push('/commander/training-simulator')}><Sparkles size={16} aria-hidden="true" /><span>Training Simulator</span></button>{staff.venue_id && <button type="button" data-testid="dashboard-emergency-paper-btn" aria-expanded={showEmergencyPaper} onClick={() => setShowEmergencyPaper(value => !value)}><ShieldAlert size={16} aria-hidden="true" /><span>Emergency Paper Sheet</span></button>}{staff.venue_id && canOpenRoom ? <><button type="button" aria-expanded={showGoLiveChecklist} data-testid="dashboard-toggle-golive-checklist" onClick={() => setShowGoLiveChecklist(value => !value)}><span>Go-Live Checklist</span></button><button type="button" aria-expanded={showAnomalyRadar} onClick={() => setShowAnomalyRadar(value => !value)}><ShieldAlert size={16} aria-hidden="true" /><span>Anomaly Radar</span></button><button type="button" onClick={() => setShowOpenRoomWizard(true)}><Sparkles size={16} aria-hidden="true" /><span>Open Room Wizard</span></button></> : null}</>}
          />
          {staff.venue_id && showEmergencyPaper && <div className={styles.radar} data-testid="dashboard-emergency-paper-panel"><EmergencyPaperSheet venueId={staff.venue_id} /></div>}
          {staff.venue_id && canRoleAccessRoute(staffRole, '/commander/displays') && <TvOfflineAlert venueId={staff.venue_id} />}
          {staff.venue_id && showGoLiveChecklist && <div className={styles.radar}><GoLiveReadinessChecklist venueId={staff.venue_id} compact /></div>}
          {staff.venue_id && showAnomalyRadar && <div className={styles.radar}><AnomalyRadarPanel venueId={staff.venue_id} compact /></div>}
          <h2 className={styles.sectionHeading}>{normalizedQuery ? 'Search Results' : 'Explore Your Room'}</h2>
          {normalizedQuery ? (
            <div className={styles.searchResults}>{flatMatches.length ? flatMatches.map(feature => renderFeature(feature, styles.searchFeature)) : <p className={styles.empty}>No Tools Match Your Search.</p>}</div>
          ) : (
            <div className={styles.cards}>
              {filteredCards.map((card, index) => {
                return (
                  <section key={card.id} id={`dashboard-${card.id}`} className={`${styles.card} ${activeCard === card.id ? styles.target : ''}`} aria-labelledby={`dashboard-${card.id}-title`} data-room-card={card.id} style={{ '--room-icon': `url("${ASSET_PREFIX}/images/commander/cobalt-edge/${card.id}-approved-icon.webp")` }}>
                    <button type="button" className={styles.cardCover} aria-label={`Open ${card.title} Tools`} onClick={() => openTools(card.id)}>
                      {card.id === 'displays' ? <DisplayWallArtwork landing assetPrefix={ASSET_PREFIX} className={styles.artwork} /> : card.id === 'waitlist' ? <VenueDeskArtwork venueId={activeVenueId} venueName={resolvedVenueName} assetPrefix={ASSET_PREFIX} className={styles.artwork} artRevision="venue-20261209" /> : <picture className={styles.artwork}><source srcSet={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-approved-480.webp?v=20261215 480w, ${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-approved-960.webp?v=20261215 960w`} sizes="(min-width: 1600px) 500px, (min-width: 1100px) 31vw, (min-width: 768px) 47vw, (max-width: 359px) 94vw, 47vw" /><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-approved-480.webp?v=20261215`} alt="" width="960" height="400" fetchPriority="high" loading={index < 2 ? 'eager' : 'lazy'} decoding="async" /></picture>}
                      <h3 id={`dashboard-${card.id}-title`} className={styles.cardTitle} data-room-card-title="">{card.title}</h3>
                    </button>
                    <button type="button" className={styles.allTools} onClick={() => openTools(card.id)} aria-label={`All ${card.title} Tools`}>All Tools<ArrowRight size={17} aria-hidden="true" /></button>
                  </section>
                );
              })}
            </div>
          )}
          </main>
          {selectedCard && !showUpgradeModal && <DashboardToolsDialog card={selectedCard} staff={staff} tier={currentTier} onClose={closeTools} onSelect={handleFeatureClick} isLocked={featureIsLocked} badges={tileBadges} />}
          {showUpgradeModal && <DashboardUpgradeModal feature={showUpgradeModal} onClose={() => setShowUpgradeModal(null)} onViewPlans={() => { setShowUpgradeModal(null); router.push('/commander/settings?tab=subscription'); }} />}
          {showOpenRoomWizard && <OpenRoomWizardModal venueId={staff.venue_id || null} onClose={() => setShowOpenRoomWizard(false)} onOpened={() => fetchHardStop()} />}
        </div>
      </CommanderLayout>
    </PageHeaderSlotContext.Provider>
  );
}
