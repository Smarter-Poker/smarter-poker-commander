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
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { ArrowRight, ChevronRight, CircleHelp, Lock, ClipboardList, FileBarChart, FileText, Gift, Info, Landmark, Map, ShieldAlert, Shuffle, Sparkles, Trophy, Tv, UserCog, Users } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import { supabase } from '../../src/lib/supabase';
import {
  canAccessRoute,
  getMinimumTier,
  getTierConfig,
  NAV_ROUTE_FEATURES,
  COMMANDER_FREE_MODE,
  COMMANDER_FREE_TAGLINE,
  displayTierPrice,
  displayTierPeriod,
} from '../../src/lib/commander/tierConfig';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import styles from '../../src/components/commander/dashboard/CobaltDashboard.module.css';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import { browserTimeZone, zonedParts } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { scopedVenueName, venueKey } from '../../src/lib/commander/venueDisplayName';
const VenueDeskArtwork = dynamic(() => import('../../src/components/commander/dashboard/DashboardLive').then(module => module.VenueDeskArtwork), {
  ssr: false,
  loading: () => <picture className={styles.artwork}><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/waitlist-480.webp?v=venue-20261209`} alt="" width="960" height="400" /></picture>,
});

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

const DashboardUpgradeModal = dynamic(
  () => import('../../src/components/commander/dashboard/DashboardUpgradeModal'),
  { ssr: false }
);

const DashboardToolsDialog = dynamic(() => import('../../src/components/commander/dashboard/DashboardToolsDialog'), { ssr: false });
const CobaltDashboardHeader = dynamic(() => import('../../src/components/commander/dashboard/CobaltDashboardHeader'), {
  ssr: false,
  loading: () => <div className={styles.headerLoading} role="status" aria-label="Loading Navigation">Smarter<span>.Poker</span></div>,
});
// Search and role-specific preview rows may use any tool icon. Only the
// featured icons belong in the initial Dashboard bundle.
const DashboardFeatureIcon = dynamic(() => import('../../src/components/commander/dashboard/DashboardFeatureIcon'), {
  ssr: false,
  loading: () => <span aria-hidden="true" style={{ width: 18, height: 18, flexShrink: 0 }} />,
});
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const noImageHeader = () => null;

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

function formatClock24To12(h, m) {
  const hour = Number(h) || 0;
  const min = Number(m) || 0;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${h12}:${String(min).padStart(2, '0')} ${ampm}`;
}

export function computeHardStopCountdown(hardStopTime, timeZone, nowDate = new Date()) {
  if (!hardStopTime || typeof hardStopTime !== 'string') return null;
  const parts = hardStopTime.split(':').map(Number);
  const h = parts[0];
  const m = parts[1];
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const tz = timeZone || browserTimeZone();
  const zp = zonedParts(nowDate, tz);
  if (!zp) return null;
  const nowMinutes = zp.hour * 60 + zp.minute;
  const stopMinutes = h * 60 + m;
  let diff = stopMinutes - nowMinutes;
  if (diff <= 0) diff += 24 * 60;
  return {
    enabled: true,
    time: hardStopTime,
    minutesLeft: diff,
    timeFormatted: formatClock24To12(h, m),
  };
}

export function resolveUpgradeInfo(featHref, featLabel) {
  const baseHref = stripQuery(featHref);
  const featureKey = NAV_ROUTE_FEATURES[baseHref];
  const requiredTier = getMinimumTier(featureKey) || 'club';
  const tierConfig = getTierConfig(requiredTier);
  const priceLabel = displayTierPrice(requiredTier);
  const periodLabel = displayTierPeriod(requiredTier);
  return {
    label: featLabel,
    requiredTier,
    upgradeTierName: tierConfig?.name || 'Higher Tier',
    freeMode: COMMANDER_FREE_MODE || priceLabel === 'Free',
    freeTagline: COMMANDER_FREE_TAGLINE,
    priceLabel,
    periodLabel,
  };
}

/* ─────────────────────────────────────────────────
   CARD DEFINITIONS - each card has sub-features
   that link to pages within Club Commander
   ───────────────────────────────────────────────── */
export const CARDS = [
  {
    id: 'waitlist',
    image: 'waitlist',
    featuredHrefs: ['/commander/waitlist/desk', '/commander/members'],
    title: 'Waitlist',
    subtitle: 'Players, Memberships, Kiosk',
    seal: '/images/smarterdesign/headers/players-seal.webp',
    features: [
      { label: 'Desk View', href: '/commander/waitlist/desk', Icon: ClipboardList },
      { label: 'Player Maintenance', href: '/commander/members', Icon: UserCog },
      { label: 'Player Kiosk', href: '/commander/kiosk', iconName: 'Tablet' },
      { label: 'Member Import', href: '/commander/member-import', iconName: 'Upload' },
      { label: 'Membership Plans', href: '/commander/membership-plans', iconName: 'BadgeCheck' },
      { label: 'Player Display', href: '/commander/displays/waitlist', iconName: 'Monitor' },
    ] },
  {
    id: 'tournaments',
    image: 'tournaments',
    featuredHrefs: ['/commander/tournaments', '/commander/displays?filter=clock'],
    title: 'Tournaments & Events',
    subtitle: 'Tournaments, Leagues & Free Rolls, Clock',
    seal: '/images/smarterdesign/headers/poker_mtt-seal.webp',
    features: [
      { label: 'Tournament Manager', href: '/commander/tournaments', Icon: Trophy },
      { label: 'Tournament Templates', href: '/commander/tournament-settings', iconName: 'LayoutTemplate' },
      { label: 'Tournament Clocks', href: '/commander/displays?filter=clock', Icon: Tv },
      { label: 'Leagues', href: '/commander/leagues', iconName: 'Medal' },
      { label: 'Clock Setup', href: '/commander/clock-setup', iconName: 'Timer' },
      { label: 'Free Rolls', href: '/commander/leagues?tab=freerolls', iconName: 'Ticket' },
      { label: 'Tournament Calendar', href: '/commander/tournament-maintenance', iconName: 'CalendarDays' },
      { label: 'Tournament Director', href: '/commander/tournament-controls', iconName: 'Gavel' },
    ] },
  {
    id: 'floor',
    image: 'floor',
    featuredHrefs: ['/commander/floor', '/commander/table-assignments'],
    title: 'Tables & Floor',
    subtitle: 'Tables, Dealers, Floor Ops',
    seal: '/images/smarterdesign/headers/commander-tables-seal.webp',
    features: [
      { label: 'Tables & Floor', href: '/commander/tables', iconName: 'LayoutGrid' },
      { label: 'Table Assignments', href: '/commander/table-assignments', Icon: Shuffle },
      { label: 'Floor Map', href: '/commander/floor', Icon: Map },
      { label: 'Open Cash Game', href: '/commander/open-game', iconName: 'PlusCircle' },
      { label: 'Floor Calls', href: '/commander/floor-calls', iconName: 'BellRing' },
      { label: 'Dealer Rotation', href: '/commander/dealer-rotation', iconName: 'RotateCw' },
      { label: 'Table Tablets', href: '/commander/table-tablets', iconName: 'Tablet' },
    ] },
  {
    id: 'staff',
    image: 'operations',
    featuredHrefs: ['/commander/cashier', '/commander/staff'],
    title: 'Staff & Operations',
    subtitle: 'Employees, Schedule, Config',
    seal: '/images/smarterdesign/headers/pnm-more-seal.webp',
    features: [
      { label: 'Cashier', href: '/commander/cashier', Icon: Landmark },
      { label: 'Employee Maintenance', href: '/commander/staff', Icon: Users },
      { label: 'Clock-In / Out', href: '/commander/time-clock', iconName: 'Clock' },
      { label: 'Poker Room Functions', href: '/commander/poker-room', iconName: 'Building2' },
      { label: 'Staff Schedule', href: '/commander/schedule', iconName: 'CalendarClock' },
      { label: 'Shift Handoff', href: '/commander/shift-handoff', iconName: 'Repeat' },
      { label: 'Time Billing', href: '/commander/time-billing', iconName: 'Hourglass' },
      { label: 'Incidents', href: '/commander/incidents', iconName: 'ShieldAlert' },
      { label: 'Daily Presets', href: '/commander/room-presets', iconName: 'SlidersHorizontal' },
    ] },
  {
    id: 'displays',
    image: 'displays',
    featuredHrefs: ['/commander/displays', '/commander/comps'],
    title: 'Promotions & Displays',
    subtitle: 'TV Screens, Streaming, Alerts',
    seal: '/images/smarterdesign/headers/training-scenario-demo-seal.webp',
    features: [
      { label: 'TV Displays', href: '/commander/displays', Icon: Tv },
      { label: 'Comps', href: '/commander/comps', Icon: Gift },
      { label: 'Display: Announcements', href: '/commander/displays/announcements', iconName: 'Megaphone' },
      { label: 'Display: Promotions', href: '/commander/displays/promotions', iconName: 'Sparkles' },
      { label: 'Display: Leaderboard', href: '/commander/displays/leaderboard', iconName: 'ListOrdered' },
      { label: 'Leaderboard Builder', href: '/commander/leaderboard-builder', iconName: 'Wrench' },
      { label: 'Display: Combined', href: '/commander/displays/combined', iconName: 'LayoutDashboard' },
      { label: 'Streaming', href: '/commander/streaming', iconName: 'Video' },
      { label: 'Notifications', href: '/commander/notifications', iconName: 'Bell' },
      { label: 'Promotions', href: '/commander/promotions', iconName: 'Tag' },
      { label: 'Display: Dealers', href: '/commander/displays/dealers', iconName: 'UserSquare' },
      { label: 'High Hands', href: '/commander/high-hands', iconName: 'Spade' },
    ] },
  {
    id: 'reports',
    image: 'reports',
    featuredHrefs: ['/commander/reports', '/commander/reports/daily-summary'],
    title: 'Reports & System',
    subtitle: 'Analytics, Configuration, Data',
    seal: '/images/smarterdesign/headers/reports-seal.webp',
    features: [
      { label: 'Reports Hub', href: '/commander/reports', Icon: FileBarChart },
      { label: 'Tournament Results', href: '/commander/reports/tournament-results', iconName: 'Award' },
      { label: 'Daily Summary', href: '/commander/reports/daily-summary', Icon: FileText },
      { label: 'Revenue Report', href: '/commander/reports/revenue', iconName: 'DollarSign' },
      { label: 'Staff Activity', href: '/commander/reports/staff-activity', iconName: 'UserCheck' },
      { label: 'Player Activity', href: '/commander/reports/player-activity', iconName: 'Activity' },
      { label: 'Analytics', href: '/commander/analytics', iconName: 'BarChart3' },
      { label: 'Analytics Daily', href: '/commander/reports/analytics-daily', iconName: 'LineChart' },
      { label: 'Table Utilization', href: '/commander/reports/table-utilization', iconName: 'PieChart' },
      { label: 'Waitlist Metrics', href: '/commander/reports/waitlist-metrics', iconName: 'Gauge' },
      { label: 'Tax / W-2G', href: '/commander/reports/tax-compliance', iconName: 'Receipt' },
      { label: 'Activity Feed', href: '/commander/activity', iconName: 'Rss' },
      { label: 'Churn Prediction', href: '/commander/churn-prediction', iconName: 'TrendingDown' },
      { label: 'Configuration', href: '/commander/settings', iconName: 'Settings' },
      { label: 'System Info', href: '/commander/system-info', iconName: 'Info' },
      { label: 'Close Day', href: '/commander/close-day', iconName: 'Moon' },
      { label: 'Exports', href: '/commander/exports', iconName: 'Download' },
      { label: 'Downloads', href: '/commander/downloads', iconName: 'HardDriveDownload' },
      { label: 'Responsible Gaming', href: '/commander/responsible-gaming', iconName: 'HeartHandshake' },
      { label: 'Marketplace', href: '/commander/marketplace', iconName: 'Store' },
      { label: 'Reputation', href: '/commander/reputation', iconName: 'Star' },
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
  const [showUpgradeModal, setShowUpgradeModal] = useState(null);
  const [hardStop, setHardStop] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [tileBadges, setTileBadges] = useState({});
  const [showOpenRoomWizard, setShowOpenRoomWizard] = useState(false);
  const [showAnomalyRadar, setShowAnomalyRadar] = useState(false);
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
        setStaff(data);
      } catch {
        login();
        return;
      }

      // Signed PIN-only floor terminal sessions authenticate via HMAC x-staff-session
      // without a Supabase Auth JWT; do not wipe them when getSession() returns null.
      if (!isValidPinStaffSession(parsedStaff)) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) {
            const { data: { session: refreshed } } = await supabase.auth.refreshSession();
            if (!refreshed && !controller.signal.aborted) {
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

      try {
        const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}');
        if (sub.tier) setCurrentTier(sub.tier);
      } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }
    }
    validateSession();
    return () => controller.abort();
  }, [router, activeCard]);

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
      if (event.type === 'storage' && event.key !== null && event.key !== 'commander_staff') return;
      settingsRequest.current += 1;
      try {
        const current = JSON.parse(getStaffSession() || 'null');
        if (current && (current.id || current.user_id)) {
          if (venueKey(current.venue_id) !== activeVenueKey) {
            let subscription = {};
            try { subscription = JSON.parse(localStorage.getItem('commander_subscription') || '{}') || {}; } catch { /* unavailable subscription cache */ }
            setCurrentTier(venueKey(subscription.venue_id) === venueKey(current.venue_id) ? subscription.tier || 'home_game' : 'home_game');
          }
          if (venueKey(current.venue_id) !== activeVenueKey) setTileBadges({});
          setStaff(current);
        }
        else setVenueIdentity({ id: '', name: '' });
      } catch { setVenueIdentity({ id: '', name: '' }); }
    };
    window.addEventListener('storage', onSessionChange);
    window.addEventListener('commander:staff-session-refreshed', onSessionChange);
    return () => {
      window.removeEventListener('storage', onSessionChange);
      window.removeEventListener('commander:staff-session-refreshed', onSessionChange);
    };
  }, [activeVenueKey]);

  // Hard Stop countdown logic (venue timezone aware)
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
      if (settings.hard_stop_enabled && settings.hard_stop_time) {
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
  }, [staff, venueTimeZone]);

  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const ctrl = new AbortController();
    fetchHardStop(ctrl.signal);
    const interval = setInterval(() => fetchHardStop(), 60000);
    return () => {
      settingsRequest.current += 1;
      ctrl.abort();
      clearInterval(interval);
    };
  }, [staff?.venue_id, fetchHardStop]);

  // Unified Real-Time Sync via Singleton WebSocket
  useCommanderSync(staff?.venue_id || null, () => fetchHardStop(), { entities: ['settings'] });

  const handleFeatureClick = useCallback((feat) => {
    const baseHref = stripQuery(feat.href);
    const allowed = canAccessRoute(currentTier, baseHref);
    if (allowed) {
      router.push(feat.href);
    } else {
      setShowUpgradeModal(resolveUpgradeInfo(feat.href, feat.label));
    }
  }, [currentTier, router]);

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
        card.title.toLowerCase().includes(normalizedQuery) ||
        card.subtitle.toLowerCase().includes(normalizedQuery);
      const matchedFeatures = roleAllowed.filter(
        (f) => sectionMatches || f.label.toLowerCase().includes(normalizedQuery)
      );
      return { ...card, features: matchedFeatures };
    }).filter((card) => card.features.length > 0);
  }, [staffRole, normalizedQuery]);

  const flatMatches = useMemo(() => {
    return filteredCards.flatMap((c) => c.features);
  }, [filteredCards]);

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
  const featureIsLocked = feature => !canAccessRoute(currentTier, stripQuery(feature.href));
  const renderFeature = (feature, extraClass = '') => {
    const { Icon } = feature;
    const locked = featureIsLocked(feature);
    const count = tileBadges[stripQuery(feature.href)] || 0;
    return (
      <button key={feature.href} type="button" className={`${styles.feature} ${extraClass}`} onClick={() => handleFeatureClick(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
        {Icon ? <Icon size={18} aria-hidden="true" /> : <DashboardFeatureIcon name={feature.iconName} />}<span className={styles.featureLabel}>{feature.label}</span>
        {locked ? <Lock size={14} aria-hidden="true" /> : count > 0 ? <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}</span> : <ChevronRight size={16} aria-hidden="true" />}
      </button>
    );
  };

  if (!staff) return <div className={styles.loading} role="status">Loading Dashboard...</div>;

  return (
    <PageHeaderSlotContext.Provider value={noImageHeader}>
      <CommanderLayout title="Club Commander | Dashboard" backHref="/commander/dashboard" hideBack={true} renderGlobalHeader={props => <CobaltDashboardHeader {...props} availableCardIds={availableCardIds} onOpenTools={openTools} />}>
        <SEOHead title="Commander Dashboard - Room Overview" description="Club Commander Poker Room Management Tool." noindex={true} />
        <div className={styles.dashboard} data-cobalt-dashboard="">
          <div className={styles.pageHeading} data-cobalt-page-header="">
            <div><p>Club Commander</p><h1>{venueName}</h1></div>
            <PageHelp title="Dashboard" inline Icon={CircleHelp} className={styles.help} summary="The Room At A Glance: Open Tables, Seated Players, The Waitlist And The Business Day. Open A Room Card To Access All Its Tools. Day Not Opened Means Games Are Running Before The Day Was Opened." />
          </div>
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
            hardStop={hardStop?.venueId === activeVenueKey ? hardStop : null}
            roomControls={<>{staff.user_id && <button type="button" onClick={() => router.push('/commander/choose-club?settings=1')}>Sign-In Club</button>}{staff.venue_id && canOpenRoom ? <><button type="button" aria-expanded={showAnomalyRadar} onClick={() => setShowAnomalyRadar(value => !value)}><ShieldAlert size={16} aria-hidden="true" /><span>Anomaly Radar</span></button><button type="button" onClick={() => setShowOpenRoomWizard(true)}><Sparkles size={16} aria-hidden="true" /><span>Open Room Wizard</span></button></> : null}</>}
          />
          {staff.venue_id && showAnomalyRadar && <div className={styles.radar}><AnomalyRadarPanel venueId={staff.venue_id} compact /></div>}
          <h2 className={styles.sectionHeading}>{normalizedQuery ? 'Search Results' : 'Explore Your Room'}</h2>
          {normalizedQuery ? (
            <div className={styles.searchResults}>{flatMatches.length ? flatMatches.map(feature => renderFeature(feature, styles.searchFeature)) : <p className={styles.empty}>No Tools Match Your Search.</p>}</div>
          ) : (
            <div className={styles.cards}>
              {filteredCards.map((card, index) => {
                const selected = card.featuredHrefs.map(href => card.features.find(feature => feature.href === href)).filter(Boolean);
                const featured = [...selected, ...card.features.filter(feature => !selected.includes(feature))].slice(0, 2);
                return (
                  <section key={card.id} id={`dashboard-${card.id}`} className={`${styles.card} ${activeCard === card.id ? styles.target : ''}`} aria-labelledby={`dashboard-${card.id}-title`} data-room-card={card.id}>
                    <button type="button" className={styles.cardCover} aria-label={`Open ${card.title} Tools`} onClick={() => openTools(card.id)}>
                      {card.id === 'waitlist' ? <VenueDeskArtwork venueId={activeVenueId} venueName={resolvedVenueName} assetPrefix={ASSET_PREFIX} className={styles.artwork} artRevision="venue-20261209" /> : <picture className={styles.artwork}><source srcSet={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-480.webp?v=venue-20261209 480w, ${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-960.webp?v=venue-20261209 960w`} sizes="(min-width: 1600px) 500px, (min-width: 1100px) 31vw, (min-width: 768px) 47vw, (max-width: 359px) 94vw, 47vw" /><img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-480.webp?v=venue-20261209`} alt="" width="960" height="400" loading={index < 2 ? 'eager' : 'lazy'} decoding="async" /></picture>}
                      <h3 id={`dashboard-${card.id}-title`} className={styles.cardTitle} data-room-card-title="">{card.title}</h3>
                    </button>
                    <div className={styles.featurePreview}>{featured.map(feature => renderFeature(feature))}</div>
                    <button type="button" className={styles.allTools} onClick={() => openTools(card.id)} aria-label={`All ${card.title} Tools`}>All Tools<ArrowRight size={17} aria-hidden="true" /></button>
                  </section>
                );
              })}
            </div>
          )}
          {selectedCard && !showUpgradeModal && <DashboardToolsDialog card={selectedCard} staff={staff} tier={currentTier} onClose={closeTools} onSelect={handleFeatureClick} isLocked={featureIsLocked} badges={tileBadges} />}
          {showUpgradeModal && <DashboardUpgradeModal modalInfo={showUpgradeModal} onClose={() => setShowUpgradeModal(null)} onViewPlans={() => { setShowUpgradeModal(null); router.push('/commander/settings?tab=subscription'); }} />}
          {showOpenRoomWizard && <OpenRoomWizardModal venueId={staff.venue_id || null} onClose={() => setShowOpenRoomWizard(false)} onOpened={() => fetchHardStop()} />}
        </div>
      </CommanderLayout>
    </PageHeaderSlotContext.Provider>
  );
}
